import type { Chat, NotifyRecord } from '../shared/types'
import * as push from './push'
import { getCharacter, getSettings } from './store'

/**
 * Telling the owner that something is done, when they are not looking at it: a reply in a chat, or a
 * turn of the lab. And, while a reply is being made, what it is doing.
 *
 * Two questions are answered here. Is it on screen somewhere? Every open page says what it shows (a
 * chat, or a lab session), and says it again every few seconds while it is visible; a page that is
 * hidden, closed, or on a phone that went to sleep stops saying it, and its word runs out. And: is
 * it done? A reply is its text, then perhaps a picture, then perhaps a video, each started by the one
 * before. The pipeline says when each begins and ends; when the last one ends, the reply is done. A
 * lab turn is done when the lab hands it back (lab/session.ts).
 *
 * Then, if no page shows it, every device that has notifications on is sent one (push.ts). What was
 * decided each time is kept for the Notifications tab (recent), so that "why did nothing arrive?"
 * has an answer.
 *
 * Between the start of a reply and that last notification there is one more, which stays: what the
 * reply is doing now (writing, directing, its picture, its video) and how far that is (doing). It
 * has the chat's tag, so each one takes the place of the one before it on the device, and the
 * notification that says the reply is ready takes the place of the last.
 */

// ---------- what is on screen ----------

/** What a page shows, as it is asked about here: a chat by its id, a lab session as "lab:<id>". */
export const labKey = (sessionId: string): string => `lab:${sessionId}`

/**
 * By page (an id each page makes for itself): what it shows ('' = the app, but no chat or lab
 * session: the gallery, a dialog), what it calls itself, the push address of its browser when that
 * has notifications on, and when it last said so. Only pages that are visible are in here.
 */
const pages = new Map<string, { shows: string; label: string; device: string; at: number }>()
/** A page repeats itself every 20 seconds (renderer presence.ts): two missed turns and it no longer counts. */
const FRESH = 50_000

/**
 * A page says that it is visible and what it shows, or that it is not (hidden, closing). label: the
 * browser and the device, for the record. device: the push address of that browser (PushDevice.endpoint).
 */
export function setPresence(page: unknown, shows: unknown, visible: unknown, label?: unknown, device?: unknown): void {
  if (typeof page !== 'string' || !page || page.length > 64) return
  const what = typeof shows === 'string' && shows.length <= 80 ? shows : ''
  const before = pages.get(page)
  if (visible === true) pages.set(page, { shows: what, label: typeof label === 'string' ? label.slice(0, 80) : '', device: typeof device === 'string' ? device.slice(0, 1000) : '', at: Date.now() })
  else pages.delete(page)
  // a page was put away, or turned to something else: a reply it was showing may now have nobody looking at it
  if (before && (visible !== true || before.shows !== what)) catchUp()
  // pages that went away without a word
  if (pages.size > 200) for (const [id, p] of pages) if (Date.now() - p.at > FRESH) pages.delete(id)
}

const fresh = (): { shows: string; label: string; device: string }[] => [...pages.values()].filter((p) => Date.now() - p.at < FRESH)

/** The pages that show it now. */
const showing = (key: string): { label: string }[] => fresh().filter((p) => p.shows === key)

export const onScreen = (key: string): boolean => showing(key).length > 0

/** The devices (by push address) that have the app on screen right now, whatever it shows. */
const devicesInTheApp = (): Set<string> => new Set(fresh().flatMap((p) => (p.device ? [p.device] : [])))

// ---------- telling ----------

/**
 * Notifications are sent by the app's server only. The same code runs from the command line (the
 * lab's one-shot runs, test scripts), where nobody is to be notified: there this stays off.
 */
let serving = false
export const serve = (): void => void (serving = true)

const kept: NotifyRecord[] = []
/** What became of the last notifications, newest first: sent, or why not. Since the server started. */
export const recent = (): NotifyRecord[] => [...kept]

function record(r: Omit<NotifyRecord, 'at'>): void {
  kept.unshift({ at: Date.now(), ...r })
  kept.length = Math.min(kept.length, 20)
}

/**
 * Something is done. about: whose it is (a character, a lab session), for the heading when Settings
 * allow names. key: what a page would be showing if the owner were looking at it.
 */
async function tell(o: { key: string; about: string; text: string; tag: string; url: string }): Promise<void> {
  if (!serving) return
  const settings = await getSettings()
  const said = { about: o.about, text: o.text }
  if (!settings.notifications.enabled) return record({ ...said, outcome: 'off' })
  const seen = showing(o.key)
  if (seen.length) return record({ ...said, outcome: 'on-screen', detail: [...new Set(seen.map((p) => p.label).filter(Boolean))].join(', ') || undefined })
  if (!(await push.devices()).length) return record({ ...said, outcome: 'no-devices' })
  // the same topic as the running ones before it: a device that was out of reach gets this, not them
  const { sent, failed } = await push.send({ title: (settings.notifications.names && o.about) || 'Scene Chat', body: o.text, tag: o.tag, url: o.url }, undefined, { topic: push.topicOf(o.tag) })
  record({ ...said, outcome: sent ? 'sent' : 'failed', devices: sent, detail: failed.join(' ') || undefined })
}

// ---------- when a reply is done ----------

/** What a reply can take: its text and direction, its picture, its video. */
export type Work = 'reply' | 'picture' | 'video'

/** By message variant: how much of its reply is still going, and what there was of it. */
const working = new Map<string, { n: number; kinds: Set<Work>; failed?: Work }>()

/**
 * Something of a reply begins. Without a kind it only holds the reply open: between its text and the
 * picture that is about to be started, the reply is not done.
 */
export function began(swipeId: string, what?: Work): void {
  const w = working.get(swipeId) ?? { n: 0, kinds: new Set<Work>() }
  w.n++
  if (what) w.kinds.add(what)
  working.set(swipeId, w)
}

/** Whether something of a reply is still going: also the moment between its text and its picture, which no record shows (lab/testchats.ts). */
export const isWorking = (swipeId: string): boolean => (working.get(swipeId)?.n ?? 0) > 0

/**
 * It ended. When nothing of the reply is left going, the owner is told, unless what ended last was
 * stopped by them (cancelled), which they know. failed: this part did not come out.
 */
export function ended(chat: Chat, swipeId: string, how: { cancelled?: boolean; failed?: Work } = {}): void {
  const w = working.get(swipeId)
  if (!w) return
  if (how.failed) w.failed = how.failed
  if (--w.n > 0) return
  working.delete(swipeId)
  // nothing more is said of what it is doing; what was said is replaced by the notification below, or taken back
  const was = running.get(swipeId)
  running.delete(swipeId)
  if (was?.timer) clearTimeout(was.timer)
  watch()
  if (how.cancelled || !w.kinds.size) {
    if (was?.shown) void withdraw(chat).catch(() => undefined)
    return
  }
  const text = wording(w.kinds, w.failed)
  void getCharacter(chat.characterId)
    .catch(() => undefined)
    .then((char) => tell({ key: chat.id, about: char?.name?.trim() ?? '', text, tag: tagOf(chat), url: urlOf(chat) }))
    .catch(() => undefined)
}

const tagOf = (chat: Chat): string => `chat-${chat.id}`
const urlOf = (chat: Chat): string => `/#/chat/${chat.id}`

function wording(kinds: Set<Work>, failed?: Work): string {
  if (failed === 'video') return kinds.has('reply') ? 'The reply is ready, but its video could not be made.' : 'The video could not be made.'
  if (failed === 'picture') return kinds.has('reply') ? 'The reply is ready, but its picture could not be rendered.' : 'The picture could not be rendered.'
  if (failed === 'reply') return 'The reply could not be written.'
  if (kinds.has('video')) return kinds.has('reply') ? 'The reply and its video are ready.' : 'The video is ready.'
  if (kinds.has('reply')) return 'The reply is ready.'
  return 'The picture is ready.'
}

// ---------- while a reply is being made ----------

/**
 * How often a device is sent what a reply is doing. Each message wakes the device, so they are few:
 * a new stage (writing, directing, the picture, the video and its steps) soon after it begins, and
 * within a stage only now and then, when the bar has moved. Changed by tests only.
 */
export const PACE = { stage: 2_000, progress: 15_000 }

interface Running {
  chat: Chat
  /** What it is doing now, and how far that is (0 to 1), when that is known. */
  text: string
  fraction?: number
  /** What the devices were last sent, and when. */
  sentText?: string
  sentPercent?: number
  sentAt: number
  /** The next message, when one is due. */
  timer?: ReturnType<typeof setTimeout>
  due?: number
  /** A device was sent one: there is something to replace when the reply ends, or to take back when it is stopped. */
  shown: boolean
  /** What it is doing now has reached a device. Not so while the chat is on screen: then it is said again once nobody looks. */
  told?: boolean
  /** A message about it is on its way out: no second one beside it. */
  sending?: boolean
}
/** By message variant, for the replies that are under way (between began and the last ended). */
const running = new Map<string, Running>()

/**
 * A reply whose state reached no device, because its chat was on screen or the device had the app
 * open, is said as soon as that is over: when a page says that it was put away, and (for a phone
 * that went to sleep without a word, whose page runs out after FRESH) every few seconds while a
 * reply is under way.
 */
let sweep: ReturnType<typeof setInterval> | undefined
function catchUp(): void {
  for (const [swipeId, r] of running) if (!r.told && !r.timer && !r.sending) void update(swipeId, r, true).catch(() => undefined)
}
function watch(): void {
  if (running.size && !sweep) {
    sweep = setInterval(catchUp, 10_000)
    sweep.unref?.()
  } else if (!running.size && sweep) {
    clearInterval(sweep)
    sweep = undefined
  }
}

/** "Rendering the picture · 40%" with a bar under it; without a number, the words alone. */
function bodyOf(text: string, percent?: number): string {
  if (percent === undefined) return `${text}…`
  const cells = 12
  const full = Math.min(cells, Math.max(0, Math.round((percent / 100) * cells)))
  return `${text} · ${percent}%\n${'█'.repeat(full)}${'░'.repeat(cells - full)}`
}

/**
 * A reply that is under way says what it is doing now: "Writing the reply", "Rendering the picture"
 * with how far that is (0 to 1). The pipeline calls this as often as it likes; what reaches a device
 * is paced here (PACE). Said for a reply that is not under way (began was not called for it), it is
 * ignored.
 */
export function doing(chat: Chat, swipeId: string, text: string, fraction?: number): void {
  if (!serving || !working.has(swipeId)) return
  const r = running.get(swipeId) ?? { chat, text, sentAt: 0, shown: false }
  r.chat = chat
  r.text = text
  r.fraction = fraction
  running.set(swipeId, r)
  watch()
  // nothing a device would see has changed
  if (text === r.sentText && percentOf(fraction) === r.sentPercent) return
  const due = r.sentAt + (text !== r.sentText ? PACE.stage : PACE.progress)
  if (r.timer && r.due !== undefined && r.due <= due) return
  if (r.timer) clearTimeout(r.timer)
  r.due = due
  r.timer = setTimeout(() => void update(swipeId, r).catch(() => undefined), Math.max(0, due - Date.now()))
  // a reply that is waited for does not keep a script from ending
  r.timer.unref?.()
}

const percentOf = (fraction: number | undefined): number | undefined => (fraction === undefined ? undefined : Math.min(100, Math.max(0, Math.round(fraction * 100))))

/**
 * Sends what a reply is doing to the devices that are to know, when that has changed since they
 * were last told. again: also when it has not changed (it reached nobody the last time).
 */
async function update(swipeId: string, r: Running, again = false): Promise<void> {
  r.timer = undefined
  r.due = undefined
  if (running.get(swipeId) !== r) return
  const percent = percentOf(r.fraction)
  if (r.sending || (!again && r.text === r.sentText && percent === r.sentPercent)) return
  r.sentText = r.text
  r.sentPercent = percent
  r.sentAt = Date.now()
  r.told = false
  r.sending = true
  try {
    await send(swipeId, r, percent)
  } finally {
    r.sending = false
  }
}

async function send(swipeId: string, r: Running, percent: number | undefined): Promise<void> {
  const settings = await getSettings()
  if (!settings.notifications.enabled || settings.notifications.progress === false) return
  // on screen somewhere: the page says all of this itself
  if (onScreen(r.chat.id)) return
  // a device that has the app open is not told either: its owner is in the app, and opening it cleared what was shown
  const except = devicesInTheApp()
  if (!(await push.devices()).some((d) => !except.has(d.endpoint))) return
  const char = await getCharacter(r.chat.characterId).catch(() => undefined)
  // it ended meanwhile: what says so must not be followed by this
  if (running.get(swipeId) !== r) return
  const tag = tagOf(r.chat)
  const { sent } = await push.send(
    { title: (settings.notifications.names && char?.name?.trim()) || 'Scene Chat', body: bodyOf(r.text, percent), tag, url: urlOf(r.chat), running: true },
    undefined,
    { except, ttl: 120, urgency: 'normal', topic: push.topicOf(tag) }
  )
  if (sent) r.shown = r.told = true
}

/**
 * A reply that was stopped: the notification that said what it was doing is replaced by one that
 * says it was stopped, without a sound. The device the owner stopped it on has cleared its own
 * already (it is in the app); this is for the others. A push message cannot take a notification
 * away without showing one, so it is replaced, not removed.
 */
async function withdraw(chat: Chat): Promise<void> {
  if (!serving) return
  const settings = await getSettings()
  if (!settings.notifications.enabled) return
  const char = await getCharacter(chat.characterId).catch(() => undefined)
  const tag = tagOf(chat)
  await push.send({ title: (settings.notifications.names && char?.name?.trim()) || 'Scene Chat', body: 'Stopped.', tag, url: urlOf(chat), quiet: true }, undefined, { except: devicesInTheApp(), ttl: 600, urgency: 'normal', topic: push.topicOf(tag) })
}

// ---------- when the lab hands a turn back ----------

/** How a lab turn ended: it answered, it asks the owner something, it reached its step limit, or it broke off with an error. */
export type LabEnd = 'done' | 'asks' | 'paused' | 'failed'

const LAB_TEXT: Record<LabEnd, string> = {
  done: 'The lab has finished its turn.',
  asks: 'The lab has a question for you.',
  paused: 'The lab paused at its step limit. Reply to let it go on.',
  failed: "The lab's turn ended with an error."
}

/** The lab handed a turn back (not: the owner stopped it). */
export function labTurnEnded(session: { id: string; title: string }, how: LabEnd): void {
  const title = session.title.trim()
  void tell({ key: labKey(session.id), about: title ? `Lab: ${title}` : 'Lab', text: LAB_TEXT[how], tag: `lab-${session.id}`, url: `/#/lab/${session.id}` }).catch(() => undefined)
}
