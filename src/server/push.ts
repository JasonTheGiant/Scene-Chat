import { createCipheriv, createECDH, createHmac, createPrivateKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dataDir, uid } from './store'
import type { PushDevice } from '../shared/types'

/**
 * Notifications that reach a device whose browser is closed or whose screen is off: Web Push.
 *
 * A browser that is allowed notifications gives the app a subscription: an address at the browser
 * maker's push service (Google for Chrome, Mozilla, Apple) and two keys. To notify the device, the
 * app posts a message to that address. The service delivers it to the browser, which wakes the app's
 * service worker to show it (the script the server hands out at /api/sw.js).
 *
 * Two things make that safe to do from a home server with no account anywhere:
 * - The message is encrypted for the browser with the subscription's keys (RFC 8291), so the push
 *   service carries bytes it cannot read.
 * - The app proves that it is the one the subscription was made for with a key pair of its own
 *   (VAPID, RFC 8292), made on first use and kept here. No sign-up, no API key.
 *
 * So this PC needs the internet to notify (it reaches out to the push service), and nothing needs to
 * reach in. Subscriptions and the key pair are in <data>/push.json.
 */

const b64 = (b: Buffer): string => b.toString('base64url')
const from64 = (s: string): Buffer => Buffer.from(s, 'base64url')
const hmac = (key: Buffer, data: Buffer): Buffer => createHmac('sha256', key).update(data).digest()

interface Stored {
  /** The app's own key pair for the push services: the private key (PKCS#8, base64url) and the public point browsers subscribe with. */
  privateKey: string
  publicKey: string
  devices: (PushDevice & { p256dh: string; auth: string })[]
}

const file = (): string => join(dataDir(), 'push.json')
let state: Stored | undefined
let writing: Promise<void> = Promise.resolve()

async function load(): Promise<Stored> {
  if (state) return state
  try {
    const read = JSON.parse(await readFile(file(), 'utf8')) as Stored
    if (read.privateKey && read.publicKey && Array.isArray(read.devices)) return (state = read)
  } catch {
    /* first use: made below */
  }
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string }
  state = {
    privateKey: b64(privateKey.export({ type: 'pkcs8', format: 'der' })),
    publicKey: b64(Buffer.concat([Buffer.from([4]), from64(jwk.x), from64(jwk.y)])),
    devices: []
  }
  await save()
  return state
}

function save(): Promise<void> {
  const snapshot = JSON.stringify(state, null, 2)
  writing = writing
    .then(async () => {
      await mkdir(dataDir(), { recursive: true })
      const tmp = `${file()}.${process.pid}.tmp`
      await writeFile(tmp, snapshot)
      await rename(tmp, file())
    })
    .catch(() => undefined)
  return writing
}

/** The key a browser subscribes with (applicationServerKey). */
export const publicKey = async (): Promise<string> => (await load()).publicKey

const view = (d: Stored['devices'][number]): PushDevice => ({ id: d.id, endpoint: d.endpoint, label: d.label, addedAt: d.addedAt, lastError: d.lastError })

export const devices = async (): Promise<PushDevice[]> => (await load()).devices.map(view)

/** The push services a subscription may point at. The app posts to this address, so it is not taken on trust. */
const SERVICE = /^https:\/\/([a-z0-9-]+\.)*(googleapis\.com|google\.com|mozilla\.com|mozaws\.net|push\.apple\.com|windows\.com|notify\.windows\.com)\//i

/** A device turned notifications on: its subscription is kept (one per address; subscribing again renews it). */
export async function subscribe(sub: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }, label: unknown): Promise<PushDevice> {
  const endpoint = String(sub?.endpoint ?? '')
  const p256dh = String(sub?.keys?.p256dh ?? '')
  const auth = String(sub?.keys?.auth ?? '')
  if (!SERVICE.test(endpoint)) throw new Error('This browser gave a push address the app does not know. Notifications need Chrome, Edge, Firefox or Safari.')
  if (from64(p256dh).length !== 65 || from64(auth).length !== 16) throw new Error('The browser gave a subscription without its keys.')
  const s = await load()
  const old = s.devices.find((d) => d.endpoint === endpoint)
  const device = { id: old?.id ?? uid(), endpoint, p256dh, auth, label: String(label ?? '').trim().slice(0, 80) || 'A browser', addedAt: old?.addedAt ?? Date.now() }
  s.devices = [...s.devices.filter((d) => d.endpoint !== endpoint), device]
  await save()
  return view(device)
}

/** A device turned them off (by its subscription's address), or the owner removed it from the list (by id). */
export async function unsubscribe(idOrEndpoint: string): Promise<void> {
  const s = await load()
  s.devices = s.devices.filter((d) => d.id !== idOrEndpoint && d.endpoint !== idOrEndpoint)
  await save()
}

// ---------- the message ----------

/**
 * Encrypts a message for a subscription (RFC 8291, content coding aes128gcm, one record). The keys of
 * this one message (an ECDH pair and a salt) are made here; they are parameters only so that the
 * RFC's example can be checked.
 */
export function encrypt(plain: Buffer, p256dh: string, auth: string, once: { privateKey?: Buffer; salt?: Buffer } = {}): Buffer {
  const theirs = from64(p256dh)
  const ecdh = createECDH('prime256v1')
  if (once.privateKey) ecdh.setPrivateKey(once.privateKey)
  else ecdh.generateKeys()
  const ours = ecdh.getPublicKey()
  const salt = once.salt ?? randomBytes(16)
  const secret = hmac(from64(auth), ecdh.computeSecret(theirs))
  const ikm = hmac(secret, Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ours, Buffer.from([1])]))
  const prk = hmac(salt, ikm)
  const key = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16)
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12)
  const cipher = createCipheriv('aes-128-gcm', key, nonce)
  // 0x02 ends the last (here the only) record
  const body = Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()])
  const header = Buffer.alloc(21)
  salt.copy(header, 0)
  header.writeUInt32BE(4096, 16)
  header[20] = ours.length
  return Buffer.concat([header, ours, body])
}

/**
 * Who the push service may write to about this sender. It is a contact for the service's operators,
 * not checked by anyone, and not the owner's: every installation gives the same reserved address.
 */
const CONTACT = 'mailto:scene-chat@example.com'

/** The signed claim that goes with a message (RFC 8292): valid for this push service, for the next twelve hours. */
export function vapid(endpoint: string, key: KeyObject, publicPoint: string, now = Date.now()): string {
  const part = (o: unknown): string => b64(Buffer.from(JSON.stringify(o)))
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: CONTACT })}`
  const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' })
  return `vapid t=${unsigned}.${b64(signature)}, k=${publicPoint}`
}

export interface PushMessage {
  title: string
  body: string
  /** Notifications with the same tag replace each other on the device: one per chat. */
  tag?: string
  /** Where a tap on it goes, as a path of the app. */
  url?: string
  /**
   * It says what is being done, not that something is done: the device shows it without a sound,
   * in place of the one before it, and keeps it until the next one comes (server/worker.ts).
   */
  running?: boolean
  /** Shown without a sound, in place of the one before it: for taking back what a running one said. */
  quiet?: boolean
}

/** How a message travels. */
export interface PushHow {
  /** Devices that are not sent it, by their push address. */
  except?: Set<string>
  /** Seconds the push service keeps it for a device it cannot reach. A message about progress is worth nothing later. */
  ttl?: number
  urgency?: 'normal' | 'high'
  /**
   * Messages with the same topic replace each other at the push service while they wait for a device
   * (RFC 8030): a phone that was out of reach gets the latest, not all of them.
   */
  topic?: string
}

/** A topic as the push services take it: at most 32 characters of the URL-safe base64 alphabet. */
export const topicOf = (tag: string): string => b64(hmac(Buffer.from('scene-chat topic'), Buffer.from(tag))).slice(0, 32)

/**
 * Sends a message to every subscribed device (or to the one named). A subscription the push service
 * says is gone (the browser's data was cleared, notifications were switched off there) is dropped.
 * Resolves with how many were delivered to their push service, and what went wrong with the others.
 */
export async function send(message: PushMessage, only?: string, how: PushHow = {}): Promise<{ sent: number; failed: string[] }> {
  const s = await load()
  const key = createPrivateKey({ key: from64(s.privateKey), format: 'der', type: 'pkcs8' })
  const payload = Buffer.from(JSON.stringify(message))
  const failed: string[] = []
  let sent = 0
  let changed = false
  await Promise.all(
    s.devices
      .filter((d) => (!only || d.id === only) && !how.except?.has(d.endpoint))
      .map(async (d) => {
        try {
          const res = await fetch(d.endpoint, {
            method: 'POST',
            headers: {
              Authorization: vapid(d.endpoint, key, s.publicKey),
              'Content-Encoding': 'aes128gcm',
              'Content-Type': 'application/octet-stream',
              TTL: String(how.ttl ?? 3600),
              Urgency: how.urgency ?? 'high',
              ...(how.topic ? { Topic: how.topic } : {})
            },
            body: new Uint8Array(encrypt(payload, d.p256dh, d.auth)),
            signal: AbortSignal.timeout(15_000)
          })
          if (res.status === 404 || res.status === 410) {
            s.devices = s.devices.filter((x) => x !== d)
            changed = true
            failed.push(`${d.label}: its subscription has ended (notifications were turned off there, or the browser's data was cleared). It was removed.`)
          } else if (!res.ok) {
            const why = `the push service answered ${res.status}${res.status === 403 || res.status === 401 ? ' (it did not accept the sender)' : ''}`
            d.lastError = why
            changed = true
            failed.push(`${d.label}: ${why}`)
          } else {
            sent++
            if (d.lastError) {
              d.lastError = undefined
              changed = true
            }
          }
        } catch (e) {
          failed.push(`${d.label}: the push service could not be reached (${e instanceof Error ? e.message : String(e)}). Notifications need this PC to be online.`)
        }
      })
  )
  if (changed) await save()
  return { sent, failed }
}
