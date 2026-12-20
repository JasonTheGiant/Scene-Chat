import { hiddenFrom, wordsOf, type Audience, type ScreenCount, type Withheld } from '../shared/screen'
import * as ratings from './ratings'
import { termWord } from './screencriteria'
import { VOCABULARY } from './screenvocab'
import { styleIdFor, type Style } from '../shared/styles'
import type { Chat } from '../shared/types'
import { getChat, listCharacters, listChats, savedSettingsNow } from './store'

/**
 * The gate of the screen (shared/screen.ts): turns anything the app would answer into what a
 * moderated reader is handed of it.
 *
 * It goes by the shape of the data and not by a list of what is known to be harmless, so that a
 * field added tomorrow is withheld until it is rated, without anyone having to remember the gate:
 *
 * - A number, a true or false, a missing value: handed over. These are the counts, sizes, times,
 *   prices and switches of the app, never content.
 * - A text: content, whatever field it stands in. It is handed over only when its rating is public
 *   (ratings.ts). One rated private, one not rated yet, and any text of something hidden from the
 *   reader is replaced by a note saying which of the three it is and how long the text is.
 * - The one exception: a text under a key that names an identifier (NEUTRAL: ids, states, kinds,
 *   the names of models, workflows and files) is handed over without a rating when it is one token
 *   (no spaces, the characters of an id or a file name), and every word in it is one of the app's
 *   own and none a word of the owner's terms (screenvocab.ts: "running", "repo_search", "img-007").
 *   Without this a reader could not tell which chat or which state an answer is about. A token with
 *   any other word in it (a model's or a file's name, a label) is content again and waits for its
 *   rating like any text, and so does a value under such a key that is not one token. In a list,
 *   short names are rated together as one text, so that a sentence cannot arrive word by word.
 * - A key is handed over without a rating on the same condition: no spaces, and only the app's own
 *   words. A key that is a text of its own (a record kept by a title or a tag) is content.
 * - An object that names a hidden character or chat by its id (HIDDEN_BY) is hidden with everything
 *   in it.
 * - An object that names a chat in a style the owner marked private (privateChatIds), and a style's
 *   own record marked so (privacy: "private"), is private with everything in it, whatever its texts
 *   are rated: nothing of it is asked about.
 * - A text that is itself JSON (the arguments and results of the lab's tool calls) is opened and
 *   gone through value by value, so that the ids and numbers in it are kept.
 */

/** Keys whose values are identifiers: ids, states, kinds, and the names of models, workflows and files. */
const NEUTRAL = new Set([
  'id', 'characterId', 'chatId', 'sessionId', 'swipeId', 'imageId', 'videoId', 'messageId', 'itemId', 'message', 'chat', 'session', 'character',
  'role', 'status', 'kind', 'mode', 'view', 'aspect', 'pov', 'povOverride', 'defaultPov', 'defaultAspect', 'state', 'tone', 'type', 'step', 'source', 'slot',
  'model', 'unet', 'clip', 'vae', 'sampler', 'scheduler', 'interpolation',
  'directorModel', 'writerModel', 'imagePromptModel', 'orchestratorModel', 'visionModel', 'clerkModel', 'modelId', 'voiceId',
  'workflow', 'endWorkflow', 'extendWorkflow', 'file', 'avatar', 'reference', 'sample', 'ext', 'mime', 'from',
  'provider', 'offer', 'precision', 'quality', 'videoQuality', 'rating', 'ratedBy', 'verdict', 'unit', 'how', 'output', 'by', 'about', 'key', 'want',
  'sentAs', 'viewpoint', 'retry', 'kept', 'audioStatus', 'url', 'narration', 'replyLength', 'replyPlan', 'pictures', 'startWith', 'origin', 'folder',
  'directorThinking', 'writerThinking', 'captionThinking', 'toolList', 'changedAt', 'changedBy', 'closedBy', 'withheld', 'end', 'endImage', 'called',
  // a trial's card: the trial and the media of a tile by their ids
  'trial', 'image', 'media',
  // a style's mark (Style.privacy): private, public
  'privacy',
  // the levels of a style's rules (styles:rules): shared, family, pack, style, tags
  'level'
])

/** One token: the characters of an id, a model name, a file name, an address or a time stamp. */
const TOKEN = /^[A-Za-z0-9_.:@/+#~=\-]{1,200}$/
const KEYLIKE = /^[A-Za-z0-9_.:@/+#~=\-$]{1,120}$/
/** The most words an identifier holds, and a key; and the most that the identifiers of one list hold together before they are rated as one text. */
const OWN_WORDS = 4
const KEY_WORDS = 6
const LIST_WORDS = 24

/** Every word of this token is one of the app's own (and none a word of the owner's terms), and there are no more of them than an identifier has. */
function ownWords(token: string, most: number): boolean {
  const words = wordsOf(token)
  return words.length <= most && words.every((w) => VOCABULARY.has(w) && !termWord(w))
}

/** The keys under which an object names the character or the chat it is about. */
const HIDDEN_BY = ['id', 'chat', 'chatId', 'character', 'characterId']

export interface GateOptions {
  /** Everything is of something hidden from the reader. */
  hidden?: boolean
  /** The ids of the characters and chats hidden from the reader. */
  hiddenIds?: ReadonlySet<string>
  /**
   * Only what is hidden is withheld, whatever anything is rated: for a reader that may read private
   * content but works for one that the owner hid something from (the orchestrator in a turn the
   * engineer asked for).
   */
  onlyHidden?: boolean
}

export interface Seen<T = unknown> {
  value: T
  withheld: ScreenCount
  /** The texts that were withheld because nothing has rated them yet. */
  unrated: string[]
}

/** A tag of the screen itself, under the key that carries it: also sfw and nsfw, its words for public and private before 2026-12-17, which records written before then still hold. */
const OWN_TAGS = new Set(['public', 'private', 'unrated', 'hidden', 'sfw', 'nsfw'])
const ownTag = (key: string | undefined, text: string): boolean => (key === 'rating' || key === 'withheld' || key === 'privacy') && OWN_TAGS.has(text)
const neutral = (key: string | undefined, text: string): boolean =>
  !!key && NEUTRAL.has(key) && TOKEN.test(text) && (ownTag(key, text) || (ownWords(text, OWN_WORDS) && ratings.rateOf(text) !== 'private'))

/** A text that is a JSON object or list, read; anything else is nothing. */
function jsonIn(text: string): unknown {
  const t = text.trim()
  if (t.length < 2 || !((t[0] === '{' && t[t.length - 1] === '}') || (t[0] === '[' && t[t.length - 1] === ']'))) return undefined
  try {
    const v: unknown = JSON.parse(t)
    return v && typeof v === 'object' ? v : undefined
  } catch {
    return undefined
  }
}

function walk(node: unknown, key: string | undefined, hidden: boolean, o: GateOptions, seen: Seen, priv = false): unknown {
  if (node === null || node === undefined || typeof node === 'number' || typeof node === 'boolean') return node
  if (typeof node === 'string') {
    if (!node.trim()) return node
    if (neutral(key, node)) return node
    const note = (why: Withheld['withheld']): Withheld => {
      seen.withheld[why]++
      return { withheld: why, characters: node.length }
    }
    if (hidden) return ratings.figures(node) ? node : note('hidden')
    // what is of a private style is private without a rating, as figures are handed over of what is hidden
    if (priv && !o.onlyHidden) return ratings.figures(node) ? node : note('private')
    // pixels and other packed data are not text: nothing rates them here
    if (/^data:/i.test(node)) return o.onlyHidden ? node : note('unrated')
    const inner = jsonIn(node)
    if (inner !== undefined) return JSON.stringify(walk(inner, undefined, hidden, o, seen, priv))
    if (o.onlyHidden) return node
    const rating = ratings.rateOf(node)
    if (rating === 'public') return node
    if (rating === 'private') return note('private')
    seen.unrated.push(node)
    return note('unrated')
  }
  if (Array.isArray(node)) {
    // The short names of a list under an identifier's key are rated together as one text: one by one
    // each might pass, and a list of single words is a sentence.
    if (key && NEUTRAL.has(key) && !hidden && !priv && !o.onlyHidden) {
      const short = node.filter((item): item is string => typeof item === 'string' && TOKEN.test(item) && !ownTag(key, item) && wordsOf(item).length <= 2)
      // the ones that would wait for a rating of their own (a word in them is not the app's): with three of them, or with
      // more words than a list of identifiers holds, all the short names of the list are one text
      const named = short.filter((item) => !neutral(key, item))
      const words = short.reduce((n, item) => n + wordsOf(item).length, 0)
      const together = words > LIST_WORDS || named.length >= 3 ? short : undefined
      if (together) {
        const group = new Set(together)
        const joined = [...group].join(' ')
        const rating = ratings.rateOf(joined)
        if (rating === undefined) seen.unrated.push(joined)
        return node.map((item) => {
          if (typeof item !== 'string' || !group.has(item)) return walk(item, key, hidden, o, seen, priv)
          const why = rating === 'public' && ratings.rateOf(item) !== 'private' ? undefined : rating === undefined ? 'unrated' : 'private'
          if (!why) return item
          seen.withheld[why]++
          return { withheld: why, characters: item.length } satisfies Withheld
        })
      }
    }
    return node.map((item) => walk(item, key, hidden, o, seen, priv))
  }
  if (typeof node === 'object') {
    const obj = node as Record<string, unknown>
    const here = hidden || (!!o.hiddenIds?.size && HIDDEN_BY.some((k) => typeof obj[k] === 'string' && o.hiddenIds!.has(obj[k] as string)))
    const privHere = !here && !o.onlyHidden && (priv || obj.privacy === 'private' || (!!privateChats.size && HIDDEN_BY.some((k) => typeof obj[k] === 'string' && privateChats.has(obj[k] as string))))
    const out: Record<string, unknown> = {}
    let n = 0
    for (const [k, v] of Object.entries(obj)) {
      // a key that is a text of its own (a record kept by a title or a phrase) is content like any other
      let name = k
      // a key of digits only (a node of a graph, a position) is a number
      if (!o.onlyHidden && !/^\d+$/.test(k) && (!KEYLIKE.test(k) || !ownWords(k, KEY_WORDS) || ratings.rateOf(k) === 'private')) {
        const rating = here ? undefined : privHere ? 'private' : ratings.rateOf(k)
        if (rating !== 'public') {
          if (!here && rating === undefined) seen.unrated.push(k)
          seen.withheld[here ? 'hidden' : rating === 'private' ? 'private' : 'unrated']++
          name = `withheld-key-${++n}`
        }
      }
      out[name] = walk(v, k, here, o, seen, privHere)
    }
    return out
  }
  return undefined
}

/** What a moderated reader is handed of this value, how much of it was withheld, and the texts that still want a rating. */
export function reveal<T>(value: T, o: GateOptions = {}): Seen {
  const seen: Seen = { value: undefined, withheld: { private: 0, unrated: 0, hidden: 0 }, unrated: [] }
  seen.value = walk(value, undefined, !!o.hidden, o, seen)
  seen.unrated = [...new Set(seen.unrated)]
  return seen
}

/**
 * The same, waiting for what is not rated yet: the unrated texts are rated first (at most ms), and
 * the value is gone through again. For a reader that is about to be handed the answer.
 */
export async function revealWhenRated<T>(value: T, o: GateOptions = {}, ms = 0): Promise<Seen> {
  let seen = reveal(value, o)
  if (!seen.unrated.length) return seen
  if (ms > 0) {
    await ratings.settle(seen.unrated, ms)
    seen = reveal(value, o)
  }
  // whatever is still unrated is asked for, so that the next read has it
  ratings.want(seen.unrated)
  return seen
}

/** Every text of a value that a reader would be handed only once it is rated, and is not rated yet. */
export const unratedIn = (value: unknown, o: GateOptions = {}): string[] => reveal(value, o).unrated

/**
 * The chats in a style the owner marked private (Style.privacy), as the last call of hiddenIds found
 * them: every reader's answer asks for hiddenIds first, so it is as fresh as that. What names one of
 * them is private with everything in it (walk).
 */
let privateChats: ReadonlySet<string> = new Set()
export const privateChatIds = (): ReadonlySet<string> => privateChats

/** The styles marked private, by id; read where it is wanted, since the styles read the store and the store this. */
const privateStyleIds = async (): Promise<{ ids: Set<string>; list: Style[] }> => {
  const styles = await import('./styles')
  return { ids: styles.privateStyles(), list: styles.list() }
}

/**
 * A chat is in a private style: the style it is in now (its own, its character's default, the app's)
 * is marked private, or a turn of it was made in one. Its branches are counted by hiddenIds.
 */
export function chatInPrivateStyle(chat: Pick<Chat, 'style' | 'messages'> | undefined, cardStyle: string | undefined, priv: { ids: Set<string>; list: Style[] }): boolean {
  if (!chat || !priv.ids.size) return false
  if (priv.ids.has(styleIdFor(priv.list, [chat.style, cardStyle, savedSettingsNow().style]))) return true
  return chat.messages.some((m) => m.swipes.some((s) => !!s.style && priv.ids.has(s.style)))
}

/** The same, for one chat, reading its character and the styles. */
export async function inPrivateStyle(chat: Pick<Chat, 'style' | 'messages' | 'characterId'> | undefined): Promise<boolean> {
  if (!chat) return false
  const priv = await privateStyleIds()
  if (!priv.ids.size) return false
  const card = (await listCharacters()).find((c) => c.id === chat.characterId)
  return chatInPrivateStyle(chat, card?.style, priv)
}

/**
 * The ids of every character and chat that is hidden from a reader: a character the owner hid, each
 * of its chats, a chat hidden by itself, and every branch made of a hidden chat. The chats in a
 * private style are found on the way (privateChatIds).
 */
export async function hiddenIds(who: Audience): Promise<Set<string>> {
  const out = new Set<string>()
  const cards = await listCharacters()
  for (const c of cards) if (hiddenFrom(who, c.hideFrom)) out.add(c.id)
  const priv = await privateStyleIds().catch(() => ({ ids: new Set<string>(), list: [] }))
  const privOut = new Set<string>()
  const branchOf = new Map<string, string>()
  for (const s of await listChats()) {
    const chat = await getChat(s.id)
    if (chat?.forkedFrom) branchOf.set(s.id, chat.forkedFrom)
    if (out.has(s.characterId) || hiddenFrom(who, chat?.hideFrom)) out.add(s.id)
    if (chatInPrivateStyle(chat, cards.find((c) => c.id === s.characterId)?.style, priv)) privOut.add(s.id)
  }
  // a branch holds the messages and pictures of the chat it was made from: hidden with it, also when the chat was hidden later
  for (const set of [out, privOut])
    for (let grew = true; grew; ) {
      grew = false
      for (const [id, source] of branchOf)
        if (!set.has(id) && set.has(source)) {
          set.add(id)
          grew = true
        }
    }
  privateChats = privOut
  return out
}
