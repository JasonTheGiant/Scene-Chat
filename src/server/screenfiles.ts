import { stat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { asRating, cleanScreen, isWithheld, PICTURE_LABEL, type HideFrom, type PictureTag, type SaidOfFile, type SaidOfText, type ScreenCount, type ScreenSaid } from '../shared/screen'
import type { Character, Chat } from '../shared/types'
import * as labConfig from '../lab/config'
import * as gate from './gate'
import * as privatefiles from './privatefiles'
import * as ratings from './ratings'
import * as screenCriteria from './screencriteria'
import * as savedTrialFiles from './savedtrialfiles'
import * as styleFileStore from './stylefilestore'
import * as store from './store'

/**
 * What decides the names of the library's files (privatefiles.ts): a file has its plain name only when
 * everything in it is rated public by the screen (ratings.ts), and the name with "-private" in
 * every other case: rated private, not rated yet, or hidden by its owner.
 *
 * Loading this module sets the judge. start() keeps the names right as ratings come in: a rule block
 * the lab has just written is in rules-private.json until the decision model has rated it, and moves
 * to rules.json by itself when it is rated safe.
 *
 * The names are for whoever looks at the folder from outside. Nothing in the app goes by them: every
 * store reads its two files as one, and the lab's tools work as they did.
 */

const none = (c: ScreenCount): boolean => !c.private && !c.unrated && !c.hidden
const hiddenBy = (h: HideFrom | undefined): boolean => !!(h?.engineer || h?.moderated)

// ---- ratings asked for: what the stores hold is rated like what a turn makes, when the owner has that on
const asked = new Set<string>()
let asking: NodeJS.Timeout | undefined
function ask(texts: string[]): void {
  if (!texts.length) return
  for (const t of texts) asked.add(t)
  asking ??= setTimeout(() => {
    asking = undefined
    const batch = [...asked]
    asked.clear()
    void store
      .getSettings()
      .then((s) => cleanScreen(s.screen).auto && ratings.want(batch))
      .catch(() => undefined)
  }, 800)
  asking.unref?.()
}

/** Everything in the value is rated safe. What is not rated yet is asked for. */
function clean(value: unknown): boolean {
  const seen = gate.reveal(value)
  ask(seen.unrated)
  return none(seen.withheld)
}
/** The same, asking for nothing: for records whose ratings are asked for elsewhere (a turn's, by the pipeline) or only on request (a lab session's). */
const cleanAsIs = (value: unknown): boolean => none(gate.reveal(value).withheld)

const MEDIA = /\.(png|jpe?g|webp|gif|mp4|webm|mov)$/i
/** No picture or video on record in the value is without a safe rating. */
function mediaClean(node: unknown): boolean {
  if (!node || typeof node !== 'object') return true
  if (Array.isArray(node)) return node.every(mediaClean)
  const o = node as Record<string, unknown>
  if (typeof o.file === 'string' && MEDIA.test(o.file) && asRating(o.rating) !== 'public') return false
  return Object.values(o).every(mediaClean)
}

// ---- a character's own pictures, by the rating of each file. The hash of a file is kept while the file does not change.
const hashes = new Map<string, { stamp: string; key: string }>()
async function picturesClean(card: Character, dir: string, rate: boolean): Promise<boolean> {
  let ok = true
  for (const v of Object.values(card)) {
    if (typeof v !== 'string' || !MEDIA.test(v) || /[\\/]/.test(v)) continue
    const file = join(dir, v)
    try {
      const s = await stat(file)
      const stamp = `${s.mtimeMs}:${s.size}`
      let hit = hashes.get(file)
      let data: Buffer | undefined
      if (hit?.stamp !== stamp) {
        data = await readFile(file)
        hit = { stamp, key: ratings.fileKey(data) }
        hashes.set(file, hit)
      }
      if (ratings.ratingOfKey(hit.key)?.r === 'public') continue
      ok = false
      if (rate && !ratings.ratingOfKey(hit.key)) void ratings.ratePicture(data ?? (await readFile(file))).catch(() => undefined)
    } catch {
      // named on the card and not there: nothing to rate
    }
  }
  return ok
}

// ---- a character's pictures with their tags: for the character editor and the audit API

const plainName = (v: unknown): v is string => typeof v === 'string' && MEDIA.test(v) && !/[\\/]/.test(v)

/** The pictures a card names, each with which picture of the card it is. */
export function pictureFiles(card: Character): { what: string; file: string }[] {
  const named: [string, unknown][] = [
    ['thumbnail', card.avatar],
    ['reference', card.reference],
    ['reference-back', card.views?.back?.file],
    ['reference-side', card.views?.side?.file],
    ['persona-reference', card.persona?.reference],
    ['persona-scene', card.personaScene?.file]
  ]
  return named.filter((n): n is [string, string] => plainName(n[1])).map(([what, file]) => ({ what, file }))
}

async function tagsOf(dir: string, files: { what: string; file: string }[]): Promise<{ tags: PictureTag[]; unrated: Buffer[] }> {
  const tags: PictureTag[] = []
  const unrated: Buffer[] = []
  for (const f of files) {
    const data = await readFile(join(dir, f.file)).catch(() => undefined)
    if (!data) continue
    const entry = ratings.fileRating(data)
    if (!entry) unrated.push(data)
    tags.push({ ...f, ...(entry ? { rating: entry.r, ratedBy: entry.by, ...(entry.by === 'model' && entry.p !== undefined ? { p: entry.p } : {}) } : {}) })
  }
  return { tags, unrated }
}

/**
 * The tags of a character's pictures. files: the pictures the editor shows now, which the saved card
 * may not name yet (a picture just taken over); without it, the ones the saved card names. rate: a
 * picture without a rating is put to the checking model now; wait: and waited for, at most that long.
 */
export async function pictureTags(characterId: string, o: { files?: unknown; rate?: boolean; wait?: number } = {}): Promise<PictureTag[]> {
  const card = await store.getCharacter(characterId).catch(() => undefined)
  const given = Array.isArray(o.files)
    ? o.files.flatMap((f) => {
        const file = (f as { file?: unknown })?.file
        return plainName(file) ? [{ what: String((f as { what?: unknown }).what ?? 'picture').slice(0, 40), file }] : []
      })
    : undefined
  const files = given ?? (card ? pictureFiles(card) : [])
  if (!files.length) return []
  const dir = store.charDir(characterId)
  const first = await tagsOf(dir, files)
  if (!o.rate || !first.unrated.length) return first.tags
  const jobs = Promise.all(first.unrated.map((data) => ratings.ratePicture(data).catch(() => undefined)))
  if (!o.wait) return first.tags
  let timer: NodeJS.Timeout | undefined
  await Promise.race([jobs, new Promise((done) => (timer = setTimeout(done, o.wait)))])
  clearTimeout(timer)
  return (await tagsOf(dir, files)).tags
}

/** The owner's own tag for one picture of a character, or (anything but public and private) their tag taken away, after which it is rated like any other. */
export async function tagPicture(characterId: string, file: unknown, rating: unknown): Promise<void> {
  if (!plainName(file)) throw new Error('That is not a picture of this character.')
  const data = await readFile(join(store.charDir(characterId), file)).catch(() => undefined)
  if (!data) throw new Error('That picture is not there any more.')
  const mine = asRating(rating) ?? null
  ratings.setOwner(data, mine)
  if (!mine) void ratings.ratePicture(data).catch(() => undefined)
  // the card's file is named by its pictures too
  void settleNames().catch(() => undefined)
}

// ---- what the screen holds on a turn or on a character: for the owner alone (shared/screen.ts ScreenSaid)

function fileSaid(label: string, data: Buffer | undefined, picture = true): SaidOfFile | undefined {
  if (!data) return undefined
  const e = ratings.fileRating(data)
  // the owner asked to see it: a picture nothing has rated is put to the model now (a video is not: its frames are taken out by ComfyUI)
  if (!e && picture) void ratings.ratePicture(data).catch(() => undefined)
  if (!e) return { label }
  // a declined question first, then the highest answer
  // each answer with the owner's question it answers (this is for the owner alone: screen:said, never the audit API)
  const asks = new Map(screenCriteria.pictureAsks().map((a) => [a.key, a.ask]))
  const answers = e.q ? Object.entries(e.q).map(([key, p]) => ({ key, p, ...(asks.has(key) ? { ask: asks.get(key) } : {}) })).sort((a, b) => (b.p ?? 2) - (a.p ?? 2)) : undefined
  return { label, rating: e.r, ratedBy: e.by, ...(e.p !== undefined ? { p: e.p } : {}), ...(answers ? { answers } : {}) }
}

/** The texts of a value as the gate sees them: which are over the limit (the surest first), and how many are safe or not rated. */
function textsSaid(value: unknown): Pick<ScreenSaid, 'texts' | 'textsOver' | 'textsSafe' | 'textsUnrated'> {
  const over = new Map<string, SaidOfText>()
  let textsSafe = 0
  let textsUnrated = 0
  const walk = (raw: unknown, seen: unknown, where: string): void => {
    if (typeof raw === 'string') {
      if (!isWithheld(seen)) {
        // handed over as it is: a text rated safe (ids, file names and the like are not counted)
        if (typeof seen === 'string' && raw.trim().length > 20 && ratings.textEntry(raw)?.r === 'public') textsSafe++
        return
      }
      if (seen.withheld === 'unrated') return void textsUnrated++
      const entry = ratings.textEntry(raw)
      if (seen.withheld !== 'private' || over.has(raw.trim())) return
      const flat = raw.trim().split(/\s+/).join(' ')
      over.set(raw.trim(), { where, excerpt: flat.length > 140 ? flat.slice(0, 140) + '…' : flat, characters: raw.length, ratedBy: entry?.by ?? 'model', ...(entry?.p !== undefined ? { p: entry.p } : {}) })
      return
    }
    if (!raw || typeof raw !== 'object' || !seen || typeof seen !== 'object' || isWithheld(seen)) return
    if (Array.isArray(raw)) return raw.forEach((v, i) => walk(v, (seen as unknown[])[i], where))
    for (const [k, v] of Object.entries(raw)) walk(v, (seen as Record<string, unknown>)[k], where ? where + '.' + k : k)
  }
  walk(value, gate.reveal(value, {}).value, '')
  // the owner's terms first (they are certain), then by how sure the model was
  const all = [...over.values()].sort((a, b) => (b.ratedBy === 'words' ? 2 : (b.p ?? 1)) - (a.ratedBy === 'words' ? 2 : (a.p ?? 1)))
  return { texts: all.slice(0, 5), textsOver: all.length, textsSafe, textsUnrated }
}

/**
 * What the screen holds on the turn in view of a chat (chatId, swipeId) or on a character (characterId).
 * What nothing has rated yet is asked for now, so that a second look a few seconds later has it.
 */
export async function said(o: { chatId?: unknown; swipeId?: unknown; characterId?: unknown }): Promise<ScreenSaid> {
  const limit = cleanScreen((await store.getSettings()).screen).limit
  const files: (SaidOfFile | undefined)[] = []
  let value: unknown
  if (typeof o.characterId === 'string' && o.characterId) {
    const card = await store.getCharacter(o.characterId)
    if (!card) throw new Error('That character is not there.')
    const dir = store.charDir(card.id)
    for (const f of pictureFiles(card)) files.push(fileSaid(PICTURE_LABEL[f.what] ?? 'Picture', await readFile(join(dir, f.file)).catch(() => undefined)))
    value = card
  } else {
    const chat = await store.getChat(String(o.chatId ?? ''))
    const swipe = chat?.messages.flatMap((m) => m.swipes).find((s) => s.id === o.swipeId)
    if (!chat || !swipe) throw new Error('That turn is not there.')
    const dir = store.chatDir(chat.id)
    const read = (file: string | undefined): Promise<Buffer | undefined> => (file ? readFile(join(dir, file)).catch(() => undefined) : Promise.resolve(undefined))
    files.push(fileSaid('Picture', await read(swipe.image?.file)), fileSaid('Last picture', await read(swipe.endImage?.file)), fileSaid('Video', await read(swipe.image?.video?.file), false))
    value = swipe
  }
  // and so are its texts
  ratings.want(gate.unratedIn(value, {}))
  return { limit, files: files.filter((f): f is SaidOfFile => !!f), ...textsSaid(value) }
}

// ---- whether a chat's character is hidden, remembered for a moment (a chat is saved many times a second while it is written)
const hiddenChars = new Map<string, { at: number; hidden: boolean }>()
async function characterHidden(id: string): Promise<boolean> {
  const hit = hiddenChars.get(id)
  if (hit && Date.now() - hit.at < 5000) return hit.hidden
  const hidden = hiddenBy((await store.getCharacter(id).catch(() => undefined))?.hideFrom)
  hiddenChars.set(id, { at: Date.now(), hidden })
  return hidden
}

/** What decides a name. Set when this module loads. */
export const judge: privatefiles.Judge = {
  clean,
  async record(kind, value, dir) {
    if (kind === 'text') return typeof value === 'string' && (!value.trim() || clean(value))
    // a saved trial of the lab: its wording (changes, a script's messages, its label) is rated like the brief's, and asked for
    if (kind === 'trial') return clean(value)
    // a style file (slice 6 of styles): its name, sentence, own rules and its packs' wording are rated like the rulesets', and asked for
    if (kind === 'style') return clean(value)
    if (kind === 'character') {
      const card = value as Character
      hiddenChars.set(card.id, { at: Date.now(), hidden: hiddenBy(card.hideFrom) })
      // what the owner hid is not sent to the decision model to be rated either
      if (hiddenBy(card.hideFrom)) return false
      const auto = cleanScreen((await store.getSettings()).screen).auto
      const texts = clean(card)
      return (await picturesClean(card, dir, auto)) && texts
    }
    if (kind === 'chat') {
      const chat = value as Chat
      if (hiddenBy(chat.hideFrom) || chat.establishing) return false
      // a reply that is still being written has no rating yet
      if (chat.messages.some((m) => m.swipes.some((s) => s.status === 'directing' || s.status === 'writing'))) return false
      if (!mediaClean(chat)) return false
      if (await characterHidden(chat.characterId)) return false
      // a chat in a style the owner marked private is private whole
      if (await gate.inPrivateStyle(chat)) return false
      return cleanAsIs(chat)
    }
    return mediaClean(value) && cleanAsIs(value)
  }
}
privatefiles.setJudge(judge)

export interface SettleOptions {
  /** The lab's sessions, which the lab keeps (lab/session.ts settleSessionNames). */
  sessions?: () => Promise<number>
}

let settling: Promise<number> | undefined
/** Gives every store, text and record the names the ratings call for now. How many files were written again or renamed. */
export function settleNames(o: SettleOptions = {}): Promise<number> {
  settling ??= (async () => {
    let n = privatefiles.settleStores()
    const brief = await labConfig.readBrief()
    if (await privatefiles.nameRecord('text', labConfig.briefFile(), brief).catch(() => false)) n++
    n += await store.settleRecordNames()
    n += await savedTrialFiles.settleSavedNames().catch(() => 0)
    n += await styleFileStore.settleNames().catch(() => 0)
    if (o.sessions) n += await o.sessions().catch(() => 0)
    return n
  })().finally(() => (settling = undefined))
  return settling
}

/** Keeps the names right from now on: once shortly after the start, and whenever ratings have come in. */
export function start(o: SettleOptions = {}): () => void {
  let timer: NodeJS.Timeout | undefined
  let sessionsAt = 0
  const run = (): void => {
    timer = undefined
    // the sessions are many and large: gone through at the start and then at most once a minute
    const withSessions = Date.now() - sessionsAt > 60_000
    if (withSessions) sessionsAt = Date.now()
    void settleNames(withSessions ? o : {}).catch(() => undefined)
  }
  const soon = (ms: number): void => {
    if (timer) return
    timer = setTimeout(run, ms)
    timer.unref?.()
  }
  soon(15_000)
  const off = ratings.onChange(() => soon(5000))
  return () => {
    off()
    if (timer) clearTimeout(timer)
  }
}
