import type { Balance, BalanceUnit } from '../shared/types'
import { broadcast, clientCount } from './events'
import { getKey, type KeyName } from './store'

/**
 * What the accounts the app pays from have left: OpenRouter's credits, ElevenLabs' allowance for the
 * period. Shown in the sidebar under the ComfyUI status (`balances:list`, `balances:update`).
 *
 * A service is asked only while it has a key here. The answers are kept and looked up again every
 * two minutes while a device is connected, and a few seconds after the app spent something there
 * (spent), so that the number moves with a reply and not minutes later. A look that fails keeps the
 * numbers of the look before and says why it failed.
 *
 * A further service is one more entry in SOURCES: its key, where its account is topped up, and how to
 * read what is left of it.
 */

// the same addresses the calls themselves go to (openrouter.ts, eleven.ts), with their overrides for a mock
const OPENROUTER = process.env.SCENECHAT_OPENROUTER_BASE || 'https://openrouter.ai/api/v1'
const ELEVEN = process.env.SCENECHAT_ELEVEN_BASE || 'https://api.elevenlabs.io'

type Numbers = Pick<Balance, 'remaining' | 'total' | 'today' | 'resetsAt'>
interface Source {
  id: string
  name: string
  key: KeyName
  unit: BalanceUnit
  link: string
  read: (key: string) => Promise<Numbers>
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/** A GET that answers in JSON, or an error that says what the service said. */
async function ask(url: string, headers: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) })
  const body = (await res.json().catch(() => undefined)) as Record<string, unknown> | undefined
  if (!res.ok) {
    // OpenRouter: { error: { message } }. ElevenLabs: { detail: { message } } or { detail: "..." }.
    const e = body?.error as { message?: string } | undefined
    const d = body?.detail as { message?: string } | string | undefined
    throw new Error(`${res.status}: ${e?.message ?? (typeof d === 'string' ? d : d?.message) ?? res.statusText}`)
  }
  if (!body) throw new Error('The answer was not JSON.')
  return body
}

const SOURCES: Source[] = [
  {
    id: 'openrouter',
    name: 'OpenRouter',
    key: 'openrouter',
    unit: 'usd',
    link: 'https://openrouter.ai/settings/credits',
    /**
     * The account: everything bought less everything used (/credits). The key: what it used today,
     * and its own spending limit where it has one (/key), which can be less than the account has.
     * Either may be refused for a kind of key, so each is taken as far as it answers.
     */
    read: async (key) => {
      const headers = { Authorization: `Bearer ${key}` }
      const [account, own] = await Promise.allSettled([ask(`${OPENROUTER}/credits`, headers), ask(`${OPENROUTER}/key`, headers)])
      const a = account.status === 'fulfilled' ? (account.value.data as Record<string, unknown> | undefined) : undefined
      const k = own.status === 'fulfilled' ? (own.value.data as Record<string, unknown> | undefined) : undefined
      const bought = num(a?.total_credits)
      const used = num(a?.total_usage)
      const ofAccount = bought !== undefined && used !== undefined ? bought - used : undefined
      const ofKey = num(k?.limit_remaining)
      if (ofAccount === undefined && ofKey === undefined) throw account.status === 'rejected' ? account.reason : new Error('OpenRouter did not say what is left.')
      // the key's limit is what stops the app first when it is the smaller of the two
      const byKey = ofKey !== undefined && (ofAccount === undefined || ofKey < ofAccount)
      return { remaining: byKey ? ofKey : ofAccount, total: byKey ? num(k?.limit) : bought, today: num(k?.usage_daily) }
    }
  },
  {
    id: 'eleven',
    name: 'ElevenLabs',
    key: 'eleven',
    unit: 'credits',
    link: 'https://elevenlabs.io/app/subscription',
    /** The period's allowance less what was used of it. The field names say characters; a character is a credit (half of one on the fast models). */
    read: async (key) => {
      const s = await ask(`${ELEVEN}/v1/user/subscription`, { 'xi-api-key': key })
      const used = num(s.character_count)
      const limit = num(s.character_limit)
      if (used === undefined || limit === undefined) throw new Error('ElevenLabs did not say what is left.')
      const reset = num(s.next_character_count_reset_unix)
      return { remaining: limit - used, total: limit, resetsAt: reset ? reset * 1000 : undefined }
    }
  }
]

const known = new Map<string, Balance>()
let lookedAt = 0
let looking: Promise<void> | undefined
let sent = ''

const listed = (): Balance[] => SOURCES.flatMap((s) => known.get(s.id) ?? [])

async function lookAt(s: Source): Promise<void> {
  const key = await getKey(s.key)
  // no key, no account: the row goes
  if (!key) return void known.delete(s.id)
  const base = { id: s.id, name: s.name, unit: s.unit, link: s.link }
  try {
    known.set(s.id, { ...base, ...(await s.read(key)), at: Date.now() })
  } catch (e) {
    if (!(await getKey(s.key))) return void known.delete(s.id) // the key was taken away meanwhile
    const before = known.get(s.id)
    const error = e instanceof Error ? (e.name === 'TimeoutError' ? 'no answer within 15 seconds' : e.message) : String(e)
    known.set(s.id, { ...base, remaining: before?.remaining, total: before?.total, today: before?.today, resetsAt: before?.resetsAt, at: before?.at ?? Date.now(), error })
  }
}

/** Asks the services (all of them, or one) and tells the connected devices when an answer differs from the last one told. */
async function look(only?: string): Promise<void> {
  await Promise.all(SOURCES.filter((s) => !only || s.id === only).map(lookAt))
  const now = listed()
  const text = JSON.stringify(now.map((b) => ({ ...b, at: 0 })))
  if (text === sent) return
  sent = text
  broadcast('balances:update', now)
}

/** A key was set or removed: what was known was another account's, so it is forgotten and everything is asked again. */
export function keyChanged(key: string): Promise<void> {
  for (const s of SOURCES) if (s.key === key) known.delete(s.id)
  return refresh()
}

/** Everything again, now. */
export function refresh(): Promise<void> {
  lookedAt = Date.now()
  looking = (looking ?? Promise.resolve()).then(() => look()).catch(() => undefined)
  return looking
}

/** What is known, looked up first when that is more than a minute old. */
export async function list(): Promise<Balance[]> {
  if (Date.now() - lookedAt > 60_000) await refresh()
  else await looking
  return listed()
}

const due = new Map<string, NodeJS.Timeout>()
/**
 * The app just spent something at this service: its balance is read again in a few seconds (the
 * service needs a moment to book the call). With nobody connected it is only marked as out of date.
 */
export function spent(id: string): void {
  if (!clientCount()) return void (lookedAt = 0)
  if (due.has(id)) return
  due.set(
    id,
    setTimeout(() => {
      due.delete(id)
      void look(id).catch(() => undefined)
    }, 6000).unref()
  )
}

/** The app's server keeps the numbers fresh while a device is connected (not a run from the command line). */
export function serve(): void {
  setInterval(() => {
    if (clientCount()) void refresh()
  }, 120_000).unref()
}
