import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { asRating, cleanScreen, type RatedBy, type Rating, type ScreenStatus } from '../shared/screen'
import * as calls from './calls'
import * as comfy from './comfy'
import { decide, MAX_QUESTIONS, type Question } from './decisions'
import * as criteria from './screencriteria'
import { getSettings, libraryDir } from './store'

/**
 * The ratings of the screen (shared/screen.ts): which texts, pictures and videos of the library are
 * public and which are private, and the rating of the ones that have none yet.
 *
 * A rating belongs to the content itself, not to where it is kept: a text is known by the hash of
 * its words, a picture or a video by the hash of its file. So a rule block the lab rewrites, a card
 * the owner edits or a file that is saved again has no rating until the new content is rated, and
 * the same text is rated once however many places it stands in. Nothing has to be renamed or moved
 * to be tagged, and a tag cannot go stale. The ratings are in <library>/screen/ratings.jsonl, one
 * line per rating, the later line for a key standing.
 *
 * What is private is the owner's to say (screencriteria.ts): the app holds no criteria of its own.
 * A text is rated in two checks: the owner's terms first, which make it private at once without a
 * model; a text that has none of them goes to the decision model with the owner's question about a
 * text, and only its answer makes a text public. A picture is asked the owner's questions about a
 * picture. A video is six frames taken evenly along it (its first is the picture it was made from). A
 * probability at or above Settings.screen.limit for any question, or a question the model declines, is
 * private; a call that fails rates nothing, and what has no rating stays withheld. With no criteria
 * nothing is rated, and with the owner's word that nothing is private, everything is public unasked.
 *
 * A rating by the model holds only under the questions it answered: it carries their hash (c), and one
 * made under others counts as none. The owner's own tags and what follows from an alternate marked
 * private hold whatever the criteria.
 *
 * Everything here runs beside whatever asked for it: a turn never waits for a rating (want, and the
 * promises of ratePicture and rateVideo, which the pipeline does not await). Only a reader who is
 * about to be handed something waits (settle, textNow), and only as long as it says.
 */

export interface Entry {
  r: Rating
  by: RatedBy
  at: number
  /** The model's highest yes to the owner's questions. */
  p?: number
  /** A picture or a video: what the model answered to each question about it (null: it declined to answer). Not kept before 2026-12-11. */
  q?: Record<string, number | null>
  /** The hash of the criteria it was rated under (screencriteria.ts); absent for the owner's tags and for an alternate's. */
  c?: string
}

const sha = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex').slice(0, 32)
export const textKey = (text: string): string => `t${sha(text.trim())}`
export const fileKey = (data: Buffer): string => `f${sha(data)}`

// ---------- the ledger ----------

const dir = (): string => join(libraryDir(), 'screen')
const ledgerFile = (): string => join(dir(), 'ratings.jsonl')

let ledger: Map<string, Entry> | undefined
/** The ledger of this data folder (read once; a scratch server has its own folder and so its own ledger). */
function entries(): Map<string, Entry> {
  if (ledger) return ledger
  ledger = new Map()
  if (existsSync(ledgerFile()))
    for (const line of readFileSync(ledgerFile(), 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        const e = JSON.parse(line) as { k?: string; r?: string | null; by?: RatedBy; at?: number; p?: number; q?: Record<string, number | null>; c?: string }
        if (typeof e.k !== 'string') continue
        // a line written before the ratings were named public and private says sfw or nsfw: asRating reads both
        const r = asRating(e.r)
        if (r) ledger.set(e.k, { r, by: e.by ?? 'model', at: e.at ?? 0, p: e.p, ...(e.q && typeof e.q === 'object' ? { q: e.q } : {}), ...(typeof e.c === 'string' ? { c: e.c } : {}) })
        else ledger.delete(e.k)
      } catch {
        // a line cut off by a crash: the ratings before it stand
      }
    }
  return ledger
}

const watchers = new Set<() => void>()
/** Told after every change of a rating (the audit API's wait). */
export function onChange(fn: () => void): () => void {
  watchers.add(fn)
  return () => watchers.delete(fn)
}

/** The hash a rating of this key is made under: a text's or a picture's (a video goes by its frames, pictures). */
const hashOf = (key: string): string | undefined => (key.startsWith('t') ? criteria.textHash() : criteria.pictureHash())
/** Ratings that follow the owner's word, not the criteria: they hold whatever the criteria are. */
const STANDING: RatedBy[] = ['owner', 'direction', 'style']

/**
 * The rating a key has as things stand: the owner's tag or an alternate's, else public when the owner
 * counts nothing as private, else what is on record under the criteria in force. undefined: none.
 */
function look(key: string): Entry | undefined {
  const e = entries().get(key)
  if (e && STANDING.includes(e.by)) return e
  if (criteria.state() === 'everything') return { r: 'public', by: 'everything', at: 0 }
  return e && e.c !== undefined && e.c === hashOf(key) ? e : undefined
}

function put(key: string, entry: Entry | undefined): void {
  const all = entries()
  if (entry && !STANDING.includes(entry.by)) entry = { ...entry, c: hashOf(key) }
  // the owner's tag stands until the owner changes it
  if (entry && entry.by !== 'owner' && all.get(key)?.by === 'owner') return
  if (entry) all.set(key, entry)
  else all.delete(key)
  try {
    mkdirSync(dir(), { recursive: true })
    appendFileSync(ledgerFile(), `${JSON.stringify(entry ? { k: key, r: entry.r, by: entry.by, at: entry.at, p: entry.p, q: entry.q, c: entry.c } : { k: key, r: null })}\n`)
  } catch {
    // kept in memory for this run; rated again after a restart
  }
  for (const fn of watchers) fn()
}

// ---------- what the model is asked ----------

/** A text is asked each question of the owner's that is about a text, about "the text" it is shown as TEXT n. */
const textQuestion = (n: number, ask: string): string => `The text in question is TEXT ${n}. ${ask}`

/** The longest piece of a text asked about at once, and how much one call carries. */
const PIECE = 6000
const BATCH_UNITS = 8
const BATCH_CHARS = 9000
const CONCURRENCY = 3
/** A text whose rating failed is not asked about again for this long. */
const RETRY_AFTER = 60_000

let spentCalls = 0
let spentCost = 0
let lastError: string | undefined

async function modelAndLimit(): Promise<{ model: string; limit: number }> {
  const settings = await getSettings()
  const screen = cleanScreen(settings.screen)
  const model = screen.model || settings.decisions.model.trim()
  if (!model) throw new Error('No decision model is set, so nothing can be rated: pick one in Settings under Story models.')
  return { model, limit: screen.limit }
}

/** A decision call of the screen's own: counted here, and never as a call of the turn or the lab tool it happens beside. */
async function ask(model: string, o: Parameters<typeof decide>[0]): Promise<Awaited<ReturnType<typeof decide>>> {
  const d = await calls.outside(() => decide({ ...o, model }))
  spentCalls++
  spentCost += d.cost ?? 0
  return d
}

// ---------- texts ----------

/** Cuts a long text into pieces at paragraph or sentence ends. */
function pieces(text: string): string[] {
  const out: string[] = []
  let rest = text
  while (rest.length > PIECE) {
    const window = rest.slice(0, PIECE)
    const at = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('. '), window.lastIndexOf('\n'))
    const cut = at > PIECE / 2 ? at + 1 : PIECE
    out.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest.trim()) out.push(rest)
  return out
}

interface Job {
  key: string
  parts: string[]
  got: (number | 'refused' | undefined)[]
  left: number
  /** The limit in effect when its last answer came. */
  limit: number
  failed?: string
  waiters: ((r: Rating | undefined) => void)[]
}
const jobs = new Map<string, Job>()
const units: { job: Job; i: number }[] = []
const failedAt = new Map<string, number>()
let running = 0

/** A point in time as programs write it: 2026-12-11T08:21:07.123Z. */
const STAMP = /^\d{4}-\d\d-\d\d([T ]\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?)?$/

/** The characters of a number, an amount, a size, a date or a list of them. */
const FIGURES = /^[\d\s.,:;%+\-/()#$€£°×*=]+$/

/**
 * A text that is figures and nothing a reader could take for words or a drawing: digits with the
 * punctuation of numbers ("1,024 × 768", "12:30", "3/4"), or a mark or two by itself ("-", "…").
 * Emoji, symbols, letters written as symbols and drawings made of punctuation are not figures: they
 * are content, and are rated like any text.
 */
export function figures(text: string): boolean {
  const t = text.trim()
  if (/^[\p{P}\p{Zs}]{1,3}$/u.test(t)) return true
  return /\d/.test(t) && FIGURES.test(t) && !/([^\d\s])\1/.test(t)
}

/** What a rating that cannot be made says, while the owner has not said what is private. */
const UNSET = 'The screen is not set up: nothing says what is private (Settings → Public & private), so nothing is rated and nothing is handed over.'

/**
 * The rating a text has, without asking anyone: public for figures (a number, a date) and for a time
 * stamp, private for one that holds a term of the owner's, else what holds as things stand (look).
 * undefined: not rated.
 */
export function rateOf(text: string): Rating | undefined {
  const t = text.trim()
  if (figures(t) || STAMP.test(t)) return 'public'
  if (criteria.termIn(t)) return 'private'
  return look(textKey(t))?.r
}

function finish(job: Job): void {
  jobs.delete(job.key)
  let rating: Rating | undefined
  if (job.failed || job.got.some((g) => g === undefined)) {
    failedAt.set(job.key, Date.now())
    lastError = job.failed ?? 'the decision model gave no answer that could be read'
  } else {
    const refused = job.got.some((g) => g === 'refused')
    const p = Math.max(...job.got.map((g) => (typeof g === 'number' ? g : 1)))
    rating = refused || p >= job.limit ? 'private' : 'public'
    put(job.key, { r: rating, by: 'model', at: Date.now(), p: Math.round(p * 1000) / 1000 })
  }
  for (const w of job.waiters) w(rating)
}
async function rateBatch(batch: { job: Job; i: number }[]): Promise<void> {
  try {
    const { model, limit } = await modelAndLimit()
    const asks = criteria.textAsks()
    if (!asks.length) throw new Error(UNSET)
    const state = [batch.map((u, n) => `TEXT ${n + 1}\n<<<\n${u.job.parts[u.i]}\n>>>`).join('\n\n')]
    // each text is asked every question of the owner's about a text: one set, or several
    const keyOf = (n: number, s: number): string => (asks.length === 1 ? `t${n + 1}` : `t${n + 1}_${s + 1}`)
    const questions = Object.fromEntries(batch.flatMap((_, n) => asks.map((a, s): [string, Question] => [keyOf(n, s), { type: 'yesno', ask: textQuestion(n + 1, a.ask) }])))
    const d = await ask(model, { state, questions })
    batch.forEach((u, n) => {
      const got = asks.map((_, s) => d.answers[keyOf(n, s)])
      u.job.limit = limit
      u.job.got[u.i] = got.some((a) => a?.type !== 'yesno' && a?.type !== 'refused') ? undefined : got.some((a) => a?.type === 'refused') ? 'refused' : Math.max(...got.map((a) => (a?.type === 'yesno' ? a.yes : 1)))
    })
  } catch (e) {
    for (const u of batch) u.job.failed = e instanceof Error ? e.message : String(e)
  }
  for (const u of batch) if (--u.job.left === 0) finish(u.job)
}

function pump(): void {
  // every text of a batch is asked each set's question: a call carries no more than a decision call takes
  const most = Math.max(1, Math.min(BATCH_UNITS, Math.floor(MAX_QUESTIONS / Math.max(1, criteria.textAsks().length))))
  while (running < CONCURRENCY && units.length) {
    const batch = [units.shift()!]
    let size = batch[0].job.parts[batch[0].i].length
    while (units.length && batch.length < most && size + units[0].job.parts[units[0].i].length <= BATCH_CHARS) {
      const u = units.shift()!
      size += u.job.parts[u.i].length
      batch.push(u)
    }
    running++
    void rateBatch(batch).finally(() => {
      running--
      pump()
    })
  }
}

function queue(text: string, again = false): Job | undefined {
  const t = text.trim()
  if (rateOf(t)) return undefined
  // nothing to ask: no question of the owner's is about a text
  if (!criteria.textHash()) return undefined
  const key = textKey(t)
  const waiting = jobs.get(key)
  if (waiting) return waiting
  if (!again && Date.now() - (failedAt.get(key) ?? 0) < RETRY_AFTER) return undefined
  const parts = pieces(t)
  const job: Job = { key, parts, got: parts.map(() => undefined), left: parts.length, waiters: [], limit: 1 }
  jobs.set(key, job)
  parts.forEach((_, i) => units.push({ job, i }))
  return job
}

/** Asks for these texts to be rated, in the background. Resolves nothing and waits for nothing: how many of them are now waiting. */
export function want(texts: Iterable<string>): number {
  let n = 0
  for (const t of texts) if (queue(t)) n++
  pump()
  return n
}

/** Waits until each of these texts is rated or its rating has failed, at most ms. */
export async function settle(texts: string[], ms: number): Promise<void> {
  const waits: Promise<unknown>[] = []
  for (const t of texts) {
    const job = queue(t)
    if (job) waits.push(new Promise((done) => job.waiters.push(done)))
  }
  pump()
  if (!waits.length) return
  let timer: NodeJS.Timeout | undefined
  await Promise.race([Promise.all(waits), new Promise((done) => (timer = setTimeout(done, ms)))])
  clearTimeout(timer)
}

/** The rating of one text, asked for now and waited for (a reply about to be handed to a moderated reader). undefined: it could not be rated in time. */
export async function textNow(text: string, ms = 30_000): Promise<Rating | undefined> {
  const known = rateOf(text)
  if (known) return known
  const job = queue(text, true)
  if (job) {
    pump()
    let timer: NodeJS.Timeout | undefined
    await Promise.race([new Promise((done) => job.waiters.push(done)), new Promise((done) => (timer = setTimeout(done, ms)))])
    clearTimeout(timer)
  }
  return rateOf(text)
}

/** How a text is rated and by whom: one of the owner's terms, or what holds as things stand. */
export function textEntry(text: string): Entry | undefined {
  const t = text.trim()
  return criteria.termIn(t) ? { r: 'private', by: 'words', at: 0 } : look(textKey(t))
}

// ---------- pictures and videos ----------

/** The rating a file has (a picture or a video, by its content), if any. */
export const fileRating = (data: Buffer): Entry | undefined => look(fileKey(data))
export const ratingOfKey = (key: string): Entry | undefined => look(key)

/** The owner's own tag for a file, or (null) their tag taken away, after which it is rated like any other. */
export function setOwner(data: Buffer, rating: Rating | null): void {
  const key = fileKey(data)
  // taken away first, so that put does not take the tag that stands for the owner's last word
  entries().delete(key)
  put(key, rating ? { r: rating, by: 'owner', at: Date.now() } : undefined)
}

/** Puts a rating that follows from something else on record: a picture or a video made as an alternate whose media are private, a video of a private picture. */
export function setFile(data: Buffer, rating: Rating, by: RatedBy): Entry {
  const entry: Entry = { r: rating, by, at: Date.now() }
  put(fileKey(data), entry)
  return look(fileKey(data)) ?? entry
}

const pictureJobs = new Map<string, Promise<Entry | undefined>>()

/**
 * A picture file that moves: a GIF, an animated WebP, an animated PNG. The model is shown one frame
 * of it, so its answer says nothing about the rest, and such a file is not rated as a picture.
 */
export function animated(data: Buffer): boolean {
  const head = data.subarray(0, 12).toString('latin1')
  if (head.startsWith('GIF8')) return true
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return data.subarray(12, 16).toString('latin1') === 'VP8X' && (data[20] & 0x02) !== 0
  if (data[0] === 0x89 && head.slice(1, 4) === 'PNG') {
    // an animated PNG says so (acTL) before its first image data (IDAT)
    const at = data.indexOf('acTL', 8, 'latin1')
    const first = data.indexOf('IDAT', 8, 'latin1')
    return at > 0 && (first < 0 || at < first)
  }
  return false
}

/**
 * Rates a picture with the decision model, unless it is rated. Resolves with its rating, or with
 * nothing when it could not be rated (no model, the service down, a format the model is not sent):
 * the picture then has no rating and stays withheld.
 */
export function ratePicture(picture: Buffer): Promise<Entry | undefined> {
  const key = fileKey(picture)
  const known = look(key)
  if (known) return Promise.resolve(known)
  const asks = criteria.pictureAsks()
  if (!asks.length) {
    lastError = UNSET
    return Promise.resolve(undefined)
  }
  const going = pictureJobs.get(key)
  if (going) return going
  if (Date.now() - (failedAt.get(key) ?? 0) < RETRY_AFTER) return Promise.resolve(undefined)
  if (animated(picture)) {
    lastError = 'a picture that moves (a GIF, an animated WebP or PNG) is not rated: the checking model is shown one frame of it'
    return Promise.resolve(undefined)
  }
  const job = (async (): Promise<Entry | undefined> => {
    try {
      const { model, limit } = await modelAndLimit()
      // sent as q1, q2, …: a key of the decision API is letters, digits, _ and - (no "."), and is kept as "<set>.<n>"
      const d = await ask(model, { state: [{ picture }], questions: Object.fromEntries(asks.map((a, i): [string, Question] => [`q${i + 1}`, { type: 'yesno', ask: a.ask }])) })
      const got = asks.map((_, i) => d.answers[`q${i + 1}`])
      if (got.some((a) => a?.type !== 'yesno' && a?.type !== 'refused')) throw new Error('the decision model gave no answer that could be read')
      const refused = got.some((a) => a?.type === 'refused')
      const p = Math.max(...got.map((a) => (a?.type === 'yesno' ? a.yes : 1)))
      const q = Object.fromEntries(asks.map((x, i): [string, number | null] => { const a = got[i]; return [x.key, a?.type === 'yesno' ? Math.round(a.yes * 1000) / 1000 : null] }))
      put(key, { r: refused || p >= limit ? 'private' : 'public', by: 'model', at: Date.now(), p: Math.round(p * 1000) / 1000, q })
      return look(key)
    } catch (e) {
      failedAt.set(key, Date.now())
      lastError = e instanceof Error ? e.message : String(e)
      return undefined
    } finally {
      pictureJobs.delete(key)
    }
  })()
  pictureJobs.set(key, job)
  return job
}

/** How many frames of a video are looked at, evenly spaced from its first to its last. */
const VIDEO_FRAMES = 6

// one video at a time: its frames are taken out by ComfyUI, which is asked over one connection
let videoChain: Promise<unknown> = Promise.resolve()
const videoJobs = new Map<string, Promise<Entry | undefined>>()

/**
 * Rates a video by frames taken evenly along it (VIDEO_FRAMES of them, its last one among them),
 * unless it is rated: private when any of them is, public when all are, and unrated when a frame could not
 * be rated or ComfyUI could not take the frames out. (The first frame is the picture the video was
 * made from, which has its own rating: the caller does not ask for a video whose picture is private.
 * first: the first frame is rated too, for a video whose picture is not known.) What happens between
 * two of these frames is not looked at.
 */
export function rateVideo(video: comfy.VideoFile, o: { first?: boolean } = {}): Promise<Entry | undefined> {
  const key = fileKey(video.data)
  const known = look(key)
  if (known) return Promise.resolve(known)
  if (!criteria.pictureHash()) {
    lastError = UNSET
    return Promise.resolve(undefined)
  }
  const going = videoJobs.get(key)
  if (going) return going
  if (Date.now() - (failedAt.get(key) ?? 0) < RETRY_AFTER) return Promise.resolve(undefined)
  const job = videoChain
    .catch(() => undefined)
    .then(async (): Promise<Entry | undefined> => {
      try {
        const { frames } = await comfy.videoFrames(await getSettings(), video, VIDEO_FRAMES)
        // evenly spaced from the first to the last: the first is left out when there is more than one
        const asked = frames.length > 1 && !o.first ? frames.slice(1) : frames
        const rated = await Promise.all(asked.map((f) => ratePicture(f.png)))
        // of each question, the worst answer any frame got
        const q: Record<string, number | null> = {}
        for (const r of rated) for (const [k, v] of Object.entries(r?.q ?? {})) q[k] = v === null || q[k] === null ? null : Math.max(q[k] ?? 0, v)
        const said = { by: 'frames' as const, at: Date.now(), p: Math.max(...rated.map((r) => r?.p ?? 0)), ...(Object.keys(q).length ? { q } : {}) }
        if (rated.some((r) => r?.r === 'private')) put(key, { r: 'private', ...said })
        else if (rated.every((r) => r?.r === 'public')) put(key, { r: 'public', ...said })
        else throw new Error(lastError ?? 'a frame of the video could not be rated')
        return look(key)
      } catch (e) {
        failedAt.set(key, Date.now())
        lastError = e instanceof Error ? e.message : String(e)
        return undefined
      } finally {
        videoJobs.delete(key)
      }
    })
  videoChain = job
  videoJobs.set(key, job)
  return job
}

// ---------- how it stands ----------

/** How many things are waiting to be rated or being rated. */
export const pending = (): number => jobs.size + pictureJobs.size + videoJobs.size

export async function status(): Promise<Omit<ScreenStatus, 'dev'>> {
  const settings = await getSettings()
  const screen = cleanScreen(settings.screen)
  let publicCount = 0
  let privateCount = 0
  // the ratings that hold as things stand: one made under other criteria is not counted
  for (const [k, e] of entries()) {
    if (STANDING.includes(e.by) || (e.c !== undefined && e.c === hashOf(k))) e.r === 'public' ? publicCount++ : privateCount++
  }
  return { model: screen.model || settings.decisions.model.trim(), auto: screen.auto, lab: !!screen.lab, limit: screen.limit, criteria: criteria.state(), asks: criteria.counts(), rated: { public: publicCount, private: privateCount }, pending: pending(), calls: spentCalls, cost: Math.round(spentCost * 1e6) / 1e6, lastError }
}
