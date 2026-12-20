/**
 * The screen: what a moderated reader is handed of the owner's content.
 *
 * Two readers are moderated by whoever runs them and are not to be shown what the owner keeps private: the engineer
 * (the coding agent that works on this repository, in live mode) and a lab model whose provider
 * moderates it. Everything either of them reads of the owner's library goes through one gate
 * (server/gate.ts), which hands over a piece of content only when it carries the rating public
 * (server/ratings.ts) and its character or chat is not hidden from that reader. Anything else
 * arrives as a note saying that something was withheld, why, and how large it is. What is not
 * content (ids, counts, times, costs, states, the names of models and files) is always handed over.
 */

export const RATINGS = ['public', 'private'] as const
export type Rating = (typeof RATINGS)[number]

/**
 * A rating as it was stored or given: public or private, however it is cased. The two words the
 * ratings had before 2026-12-17 ('sfw' and 'nsfw') read as public and private, so a tag kept on disk
 * before then (the ledger, a chat's picture, a lab session, a saved trial) and a tool call that still
 * says them keep their meaning. Anything else is no rating.
 */
export function asRating(v: unknown): Rating | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim().toLowerCase()
  return s === 'public' || s === 'sfw' ? 'public' : s === 'private' || s === 'nsfw' ? 'private' : undefined
}

/**
 * Who gave a rating. words: a text holds one of the owner's terms (ScreenCriteria; no model was asked).
 * model: the decision model, asked the owner's questions. everything: the owner counts nothing as private (ScreenCriteria.unrestricted). direction: the picture or the video was made as an alternate whose media are private (AlternateSpec.private).
 * picture: a video of a picture that is rated private. frames: frames taken evenly along the video itself.
 * owner: the owner's own tag, which nothing overrides. style: it was made in a style the owner marked private (Style.privacy).
 */
export type RatedBy = 'words' | 'model' | 'direction' | 'picture' | 'frames' | 'owner' | 'everything' | 'style'

/**
 * A picture of a character (its thumbnail, its reference, a turned view, the persona's pictures with
 * it) and the tag it carries. A chat's pictures keep their tag in the chat; a character's are
 * looked up by the file. No rating: nothing has rated it yet, and it is withheld until something has.
 */
export interface PictureTag {
  /** Which picture of the card: 'thumbnail', 'reference', 'reference-back', 'reference-side', 'persona-reference', 'persona-scene'. */
  what: string
  /** Its file name inside the character's folder. */
  file: string
  rating?: Rating
  ratedBy?: RatedBy
  /** The checking model's highest yes to the owner's questions, when it was the one that rated. */
  p?: number
}

/** Which picture of a character a PictureTag.what names, in words. */
export const PICTURE_LABEL: Record<string, string> = {
  thumbnail: 'Thumbnail',
  reference: 'Reference',
  'reference-back': 'Reference, from behind',
  'reference-side': 'Reference, side profile',
  'persona-reference': 'Your reference with this character',
  'persona-scene': 'You in the scenario'
}

/**
 * One set of what makes content private ("Private when…"), in the owner's own words. The app holds
 * none of its own: what is private is the owner's to say, and an app that has not been told rates
 * nothing, so a moderated reader is handed no content at all.
 */
export interface PrivateWhen {
  /** A short name of its own (letters, digits, - and _): the keys of its answers go by it. */
  name: string
  /** Asked of every text, about "the text": a yes at or above the limit makes it private. */
  text?: string
  /** Asked of every picture and of a video's frames, one yes/no question each: a yes at or above the limit makes it private. */
  picture?: string[]
  /** Words or phrases that make a text private at once, without asking: whole words, case aside; one ending in * also takes any ending ("walk*": walks, walked). */
  terms?: string[]
}

/**
 * What the screen goes by: the owner's sets of what is private (any number; the Settings page shows
 * one), or their word that nothing is. Kept in the library as screen/criteria-private.json, which the
 * audit API never serves and no lab tool reads; the rating questions quote it.
 */
export interface ScreenCriteria {
  /** The owner counts nothing as private: everything is public without asking. An alternate marked private and the owner's own tags still count. */
  unrestricted?: boolean
  sets: PrivateWhen[]
}

/** unset: nothing says what is private, so nothing is rated and a moderated reader is handed no content. set: rated by the owner's sets. everything: all is public. */
export type CriteriaState = 'unset' | 'set' | 'everything'

const SET_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/
const lines = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === 'string' ? v.split('\n') : []).map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean)

export function cleanCriteria(raw: unknown): ScreenCriteria {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const sets: PrivateWhen[] = []
  for (const [i, x] of (Array.isArray(o.sets) ? o.sets : []).entries()) {
    if (!x || typeof x !== 'object') continue
    const s = x as Record<string, unknown>
    let name = typeof s.name === 'string' ? s.name.trim().toLowerCase() : ''
    if (!SET_NAME.test(name) || sets.some((t) => t.name === name)) name = `set${i + 1}`
    const text = typeof s.text === 'string' ? s.text.trim() : ''
    const picture = lines(s.picture)
    const terms = [...new Set(lines(s.terms).flatMap((t) => t.split(',')).map((t) => t.trim().toLowerCase()).filter(Boolean))]
    // a set that asks nothing and names no term says nothing: it is not kept
    if (!text && !picture.length && !terms.length) continue
    sets.push({ name, ...(text ? { text } : {}), ...(picture.length ? { picture } : {}), ...(terms.length ? { terms } : {}) })
  }
  return { ...(o.unrestricted === true ? { unrestricted: true } : {}), sets }
}

export const criteriaState = (c: ScreenCriteria): CriteriaState =>
  c.unrestricted ? 'everything' : c.sets.some((s) => s.text || s.picture?.length || s.terms?.length) ? 'set' : 'unset'

/** What was said about one picture or video: its tag, and the answer to each question (highest first; null: the model declined). */
export interface SaidOfFile {
  label: string
  rating?: Rating
  ratedBy?: RatedBy
  p?: number
  /** ask: the owner's question it answers, when it is one of the criteria in force. */
  answers?: { key: string; p: number | null; ask?: string }[]
}

/** A text that is over the limit: where it stands, how it begins, how long it is, and who said so. */
export interface SaidOfText {
  where: string
  excerpt: string
  characters: number
  ratedBy: RatedBy
  p?: number
}

/**
 * What the screen holds on one thing of the owner's (the turn in view, or a character): for the
 * owner alone, in the scene panel and the character editor. It quotes the owner's texts, so it is
 * not part of the audit API and no lab tool reads it.
 */
export interface ScreenSaid {
  /** A probability at or above this makes a thing private. */
  limit: number
  files: SaidOfFile[]
  /** The texts over the limit, the surest first: at most five. */
  texts: SaidOfText[]
  /** How many texts are over the limit, how many are rated safe, and how many nothing has rated. */
  textsOver: number
  textsSafe: number
  textsUnrated: number
}

/** The readers the screen stands in front of. */
export type Audience = 'engineer' | 'moderated'

/**
 * The owner's switches on a character and on a chat: all of its content is withheld from that
 * reader, whatever it is rated. The engineer is a moderated reader too, so what is hidden from
 * moderated models is hidden from the engineer as well.
 */
export interface HideFrom {
  engineer?: boolean
  moderated?: boolean
}

export const hiddenFrom = (who: Audience, ...of: (HideFrom | undefined)[]): boolean => of.some((h) => !!h && (!!h.moderated || (who === 'engineer' && !!h.engineer)))

/** A HideFrom as it is saved: only the switches that are on, and nothing at all when none is. */
export function cleanHide(raw: unknown): HideFrom | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const h = raw as Record<string, unknown>
  const out: HideFrom = {}
  if (h.engineer === true) out.engineer = true
  if (h.moderated === true) out.moderated = true
  return out.engineer || out.moderated ? out : undefined
}

/**
 * What stands where a piece of content was not handed over. private: it is rated private. unrated: nothing
 * has rated it yet (it has been asked for now, so a later read may have it). hidden: its character or
 * chat is hidden from this reader.
 */
export interface Withheld {
  withheld: 'private' | 'unrated' | 'hidden'
  /** How long the text is. */
  characters?: number
}

export const isWithheld = (v: unknown): v is Withheld => !!v && typeof v === 'object' && typeof (v as Withheld).withheld === 'string' && ['private', 'unrated', 'hidden'].includes((v as Withheld).withheld)

/** How much of an answer was withheld, by reason. */
export interface ScreenCount {
  private: number
  unrated: number
  hidden: number
}

export interface ScreenSettings {
  /** Every picture, video and text of a turn is rated as it is made, in the background. Off: things are rated only when a moderated reader asks for them. */
  auto: boolean
  /**
   * A lab model that its provider moderates reads the library through the screen (lab/screenfeed.ts).
   * Off: such a model is sent everything, as before there was a screen. Absent in settings from before it.
   */
  lab?: boolean
  /** The decision model that rates. '' = the one that checks pictures (Settings.decisions.model). */
  model: string
  /** A probability at or above this, for any question of the owner's criteria, makes a thing private; only below it is it public. */
  limit: number
}

export const DEFAULT_SCREEN: ScreenSettings = { auto: false, lab: false, model: '', limit: 0.25 }

export function cleanScreen(raw: Partial<ScreenSettings> | undefined): ScreenSettings {
  const limit = typeof raw?.limit === 'number' && Number.isFinite(raw.limit) ? Math.min(0.9, Math.max(0.02, raw.limit)) : DEFAULT_SCREEN.limit
  return { auto: raw?.auto === true, lab: raw?.lab === true, model: typeof raw?.model === 'string' ? raw.model.trim() : '', limit: Math.round(limit * 100) / 100 }
}

/** What the screen has done since the server started, and what it holds: for Settings and for the audit API. */
export interface ScreenStatus {
  /** Live mode: the audit API is served, and the switches for the engineer are shown. */
  dev: boolean
  /** The model that rates, or '' when none is set (then nothing new is rated, and what is unrated stays withheld). */
  model: string
  auto: boolean
  /** A moderated lab model reads the library through the screen. */
  lab: boolean
  limit: number
  /** Whether the owner has said what is private (ScreenCriteria), and how much: counts only, never their words. */
  criteria: CriteriaState
  asks: { text: number; picture: number; terms: number }
  /** Ratings on record that hold under the criteria in force. */
  rated: { public: number; private: number }
  /** Waiting to be rated, or being rated. */
  pending: number
  /** Calls to the decision model since the server started, and what they cost in dollars. */
  calls: number
  cost: number
  /** Why the last rating that failed did. */
  lastError?: string
}

// ---------- identifiers and their words ----------

/** Hex digits only: part of an id, not a word (the few words that the letters a to f spell are harmless). */
const HEX_RUN = /^[0-9a-f]+$/i
/** The ending of a file name. */
const FILE_ENDING = /\.[A-Za-z0-9]{1,11}$/

/**
 * A text with its compatibility characters made plain (circled, fullwidth and script letters become
 * ordinary ones) and its joined words taken apart: "soft_focus", "softFocus" and "soft/focus" read
 * "soft focus". For the owner's terms, which are looked for as whole words.
 */
export const plainOf = (text: string): string =>
  text
    .normalize('NFKC')
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2')
    .replace(/[_\-./\\:+=~#@|]+/g, ' ')

/**
 * The words in an identifier, in small letters: "imagePromptModel" is image, prompt, model;
 * "flux1-dev_fp8.safetensors" is flux, dev. A word is three letters or more; an ending of a file
 * name, a number and a run of hex digits ("f12d", "cafe") are not words.
 */
export function wordsOf(token: string): string[] {
  const out: string[] = []
  for (const part of token.replace(FILE_ENDING, '').split(/[^A-Za-z0-9]+/)) {
    if (!part || HEX_RUN.test(part)) continue
    for (const run of part.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^A-Za-z]+/)) if (run.length >= 3) out.push(run.toLowerCase())
  }
  return out
}
