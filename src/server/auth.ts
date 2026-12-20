import { randomInt, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { libraryDir } from './store'

/**
 * LAN access control. Requests from this machine are always allowed. Other devices need the
 * access key once (typed in, or carried by the QR-code link); it is then kept in a cookie.
 */

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789' // no look-alikes (i/l/1, o/0)
let accessKey: string | undefined

export async function getAccessKey(): Promise<string> {
  if (accessKey) return accessKey
  const file = join(libraryDir(), 'access.json')
  if (existsSync(file)) {
    try {
      accessKey = (JSON.parse(await readFile(file, 'utf8')) as { key: string }).key
    } catch {
      /* regenerate below */
    }
  }
  if (!accessKey) {
    accessKey = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')
    await writeFile(file, JSON.stringify({ key: accessKey }, null, 2))
  }
  return accessKey
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/**
 * The real client address. The dev UI server proxies requests, so X-Forwarded-For counts, but only
 * from loopback and only read from the right: every proxy on this machine appends the address it was
 * called from, so the last address in the list that is not this machine is the device. Whatever
 * stands before it was sent by that device and proves nothing. (Read from the left, as this did
 * until 2026-12-05, a device on the network could put "127.0.0.1" first, name the host "localhost",
 * and be taken for this PC's own browser, with no access key.)
 */
export function clientAddress(req: IncomingMessage): string {
  const peer = req.socket.remoteAddress ?? ''
  const fwd = req.headers['x-forwarded-for']
  if (!LOOPBACK.has(peer) || typeof fwd !== 'string' || !fwd) return peer
  const hops = fwd
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean)
  for (let i = hops.length - 1; i >= 0; i--) if (!LOOPBACK.has(hops[i])) return hops[i]
  return peer
}

/**
 * This machine's own browser, addressed as localhost. The Host check matters: a hostile web page can
 * point its own domain at 127.0.0.1 (DNS rebinding) and would otherwise be trusted as "local".
 */
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i
export const isLocal = (req: IncomingMessage): boolean => LOOPBACK.has(clientAddress(req)) && LOCAL_HOST.test(req.headers.host ?? '')

function cookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === name) return decodeURIComponent(v.join('='))
  }
  return undefined
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

export async function isAuthorized(req: IncomingMessage): Promise<boolean> {
  if (isLocal(req)) return true
  const given = cookie(req, 'sc_key')
  return !!given && same(given, await getAccessKey())
}

/** Checks a submitted key and, if right, remembers this device. */
export async function login(res: ServerResponse, key: string): Promise<boolean> {
  if (!same(key.trim().toLowerCase(), await getAccessKey())) return false
  res.setHeader('Set-Cookie', `sc_key=${encodeURIComponent(key.trim().toLowerCase())}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`)
  return true
}
