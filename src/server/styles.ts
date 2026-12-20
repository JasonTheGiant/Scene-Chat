import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as privatefiles from './privatefiles'
import { notInTrial } from './trialinputs'
import {
  cleanStyleImage,
  cleanStyles,
  cleanStyleVideo,
  DEFAULT_PRIVATE_STYLE,
  DEFAULT_PRIVATE_STYLE_NAME,
  DEFAULT_STYLE,
  DEFAULT_STYLE_NAME,
  defaultStyle,
  OLD_DEFAULT_STYLE_NAME,
  holdsAll,
  MAX_STYLES,
  styleId,
  styleIdFor,
  styleNamed,
  stylePrivacy,
  type Style
} from '../shared/styles'
import { isBuiltIn, isConditional, isFact, isShot, rulesetOf, tagName, tagNamed } from '../shared/rulesets'
import { layerKey } from '../shared/packs'
import type { Character, Chat, Settings } from '../shared/types'
import * as rulesets from './rulesets'
import { afterSettingsSaved, chatStyles, DEFAULT_SETTINGS, libraryDir, listCharacters, savedSettings, savedSettingsNow } from './store'
import { wholeValues } from './stylescope'
import * as videos from './video'

/**
 * The library of styles (shared/styles.ts says what one is; docs/styles.md the plan). Kept in the
 * library folder like the rulesets and the packs (styles.json, every change logged in
 * styles-history.jsonl), and in two files by what the screen has rated each style's name and sentence
 * (privatefiles.ts): styles.json holds the styles rated public, styles-private.json the others. Here
 * they are read and written as one.
 *
 * Reading is cheap and without waiting: which style a chat is in is asked while a turn's prompts are
 * put together (pipeline.ts chatTagsOf). A library with no file has the default style alone, made with
 * what Settings has, so that nothing changes until a second style is made.
 */

const file = (): string => join(libraryDir(), 'styles.json')
const historyFile = (): string => join(libraryDir(), 'styles-history.jsonl')

const SPLIT: privatefiles.Container[] = [{ path: ['styles'], key: (s: { id?: string }) => String(s?.id ?? '') }]
privatefiles.kept.stores.push({ file: () => file(), containers: SPLIT })
privatefiles.kept.logs.push(() => historyFile())

let cache: { mtime: string; styles: Style[] } | undefined

/** What a style's video values are checked against: the video settings as the app ships them, cleaned (only their limits matter). */
const videoCheck = (): { clean: typeof videos.cleanVideoSettings; base: Settings['video'] } => ({ clean: videos.cleanVideoSettings, base: videos.cleanVideoSettings(DEFAULT_SETTINGS.video) })

/** Styles from a file, cleaned (shared/styles.ts cleanStyles): the default style first and always there. */
export const clean = (raw: unknown): Style[] => cleanStyles(raw, videoCheck())

/** The styles, the default one first. Read again when the file changes. */
export function library(): Style[] {
  const mtime = privatefiles.stamp(file())
  if (cache && cache.mtime === mtime) return cache.styles
  const read = privatefiles.readSplit(file(), SPLIT)
  const styles = read === undefined ? [defaultStyle()] : clean(read)
  cache = { mtime, styles }
  return styles
}

export const list = (): Style[] => library()

/** A style by id (or by its name); undefined when there is none. */
export const get = (raw: unknown): Style | undefined => styleNamed(library(), raw)

/** A style by id or name, or a refusal that names the styles there are. */
export function need(raw: unknown): Style {
  const s = get(raw)
  if (!s) throw new Error(`There is no style "${String(raw ?? '')}". The styles: ${names()}.`)
  return s
}

const names = (): string => library().map((s) => `${s.id} (${s.name})`).join(', ')

function write(next: Style[], entry: Record<string, unknown>): void {
  // a lab trial changes no style (trialinputs.ts)
  notInTrial('style')
  mkdirSync(libraryDir(), { recursive: true })
  privatefiles.writeSplit(file(), { styles: next }, SPLIT)
  cache = undefined
  privatefiles.appendLog(historyFile(), JSON.stringify({ at: new Date().toISOString(), ...entry }), entry)
}

const copy = (styles: Style[]): Style[] => JSON.parse(JSON.stringify(styles)) as Style[]

/** A tag a style can carry: an always-on tag of the ruleset library (not a conditional one, not a kind of shot, not a built-in one). '' takes it away. */
function checkTag(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  const name = String(raw).trim().toLowerCase()
  const tag = tagNamed(rulesets.library(), name)
  if (!tag) throw new Error(`There is no tag "${name}" in the ruleset library: a style's tag is an always-on tag of it, which its rulesets word.`)
  if (isBuiltIn(name) || isConditional(tag) || isShot(tag)) throw new Error(`"${name}" is not an always-on tag (it is ${isBuiltIn(name) ? 'built in' : isShot(tag) ? 'a kind of shot' : 'conditional'}): a style's tag holds for every turn of the style.`)
  return name
}

/**
 * What put takes of a style: a name, a sentence or a tag given replaces what was there (tag null or ''
 * takes the tag away); image and video values given are put over the values the style holds, key by key
 * (stylescope.wholeValues), and null puts the default style's values of this moment in their place.
 */
export interface StyleChange {
  id?: unknown
  name?: unknown
  about?: unknown
  tag?: unknown
  image?: unknown
  video?: unknown
  /** The model preset a style is made of (fromPreset), by its id. Set when the style is made, and not changed after. */
  fromPreset?: unknown
  /** Its mark (Style.privacy): 'private' or 'public'; null or '' takes the mark away. Anything else is refused. */
  privacy?: unknown
}

const given = (v: unknown): boolean => v !== undefined

/**
 * Makes a style or changes one. A style that is not there is made (its id from the id given, else from
 * its name), with every value it is made with: those given, the rest the default style's at this moment.
 * A style that is there keeps all its values whole: what is given is put over them. The default style
 * takes a name, a sentence and a tag, and never image or video values: it is made with what Settings has.
 */
export function put(change: StyleChange, by: string, why?: string): Style {
  const styles = copy(library())
  const id = styleId(change.id) || styleId(change.name)
  if (!id) throw new Error('A style needs an id or a name (letters and digits).')
  let s = styles.find((x) => x.id === id)
  const made = !s
  // the values it holds before this write: what a change is put over (a new style starts from Settings)
  const from = s ? { image: s.image, video: s.video } : undefined
  if (!s) {
    if (styles.length >= MAX_STYLES) throw new Error(`There are ${MAX_STYLES} styles, the most there can be. Remove one first.`)
    s = { id, name: '', about: '', createdAt: new Date().toISOString() }
    styles.push(s)
  }
  if (id === DEFAULT_STYLE && ((given(change.image) && change.image !== null) || (given(change.video) && change.video !== null)))
    throw new Error('The default style is made with what Settings has: its picture and video values are set in Settings (Images, Video), not on the style.')
  if (given(change.name)) s.name = String(change.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
  if (given(change.about)) s.about = String(change.about ?? '').replace(/\s+/g, ' ').trim().slice(0, 400)
  if (given(change.privacy)) {
    const p = stylePrivacy(change.privacy)
    if (!p && change.privacy !== null && change.privacy !== '') throw new Error(`A style is marked "private" or "public", or not marked (null): "${String(change.privacy).slice(0, 40)}" is neither. Nothing was written.`)
    if (p) s.privacy = p
    else delete s.privacy
  }
  if (given(change.tag)) {
    const tag = checkTag(change.tag)
    if (tag) s.tag = tag
    else delete s.tag
  }
  if (id !== DEFAULT_STYLE) {
    // every style but the default one holds all its values (stylescope.wholeValues): a change is put over what it holds,
    // null copies the default style's at this moment, and a new style starts from them; Settings never show through again
    const image = !given(change.image) ? undefined : change.image === null ? null : (cleanStyleImage(change.image) ?? {})
    const video = !given(change.video) ? undefined : change.video === null ? null : (cleanStyleVideo(change.video, videoCheck().clean, videoCheck().base) ?? {})
    const whole = wholeValues(savedSettingsNow(), from, { image, video })
    s.image = whole.image
    s.video = whole.video
  }
  if (made && typeof change.fromPreset === 'string' && change.fromPreset.trim()) s.fromPreset = change.fromPreset.trim().slice(0, 80)
  if (!s.name) s.name = id
  if (!made) {
    s.changedAt = new Date().toISOString()
    s.changedBy = by
  }
  const next = clean({ styles })
  write(next, { by, what: made ? 'made' : 'changed', style: id, ...(why ? { why } : {}) })
  return next.find((x) => x.id === id)!
}

/** The ids of the styles the owner marked private (Style.privacy): everything of a chat in one is private at once. */
export const privateStyles = (): Set<string> => new Set(library().filter((s) => s.privacy === 'private').map((s) => s.id))

/** Makes an always-on tag of the ruleset library for a style: named after the style's id, free in the library, with this sentence. Its name. */
export function ownTagFor(id: string, about: string, by: string): string {
  const lib = rulesets.library()
  const base = tagName(id) || 'style'
  let tag = base
  for (let i = 2; tagNamed(lib, tag) || isFact(tag) || isBuiltIn(tag); i++) tag = `${base.slice(0, 26)}-${i}`
  rulesets.saveTag({ name: tag, about, kind: 'always-on' }, by)
  return tag
}

/** An id for a new style made from its name, free in the library. */
export function freeIdFor(name: string): string {
  const base = styleId(name) || 'style'
  let id = base
  for (let i = 2; library().some((x) => x.id === id); i++) id = `${base.slice(0, 36)}-${i}`
  return id
}

/**
 * A new style made on the Styles page (slice 5 of styles): a name and nothing else. It gets a tag of its
 * own at once (an always-on tag named after it), so that its own rules have a ruleset to live in without
 * the owner managing tags. It is made with the default style's values of this moment, as its own: a
 * later change of Settings does not reach it.
 */
export function create(rawName: unknown, by: string): Style {
  const name = String(rawName ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
  if (!name) throw new Error('A new style needs a name. Nothing was made.')
  if (library().length >= MAX_STYLES) throw new Error(`There are ${MAX_STYLES} styles, the most there can be. Remove one first.`)
  const id = freeIdFor(name)
  const tag = ownTagFor(id, `Every turn made in the style "${name}".`, by)
  return put({ id, name, about: '', tag }, by, 'made on the Styles page')
}

/** The parts of a ruleset that are a style's own rules, as the Styles page edits them: one per step of a turn. */
export const OWN_PARTS = ['writer', 'director', 'caption', 'video', 'line'] as const
export type OwnPart = (typeof OWN_PARTS)[number]
const ownPartOf = (raw: unknown): OwnPart => {
  const part = OWN_PARTS.find((p) => p === String(raw ?? '').trim().toLowerCase())
  if (!part) throw new Error(`"${String(raw ?? '')}" is not a part of a style's own rules. The parts: ${OWN_PARTS.join(', ')}. Nothing was written.`)
  return part
}
/** A key of a part worded for a model: a pack's id or family:<id>, for the caption and video parts only. */
function ownKeyOf(part: OwnPart, raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (part !== 'caption' && part !== 'video') throw new Error(`Only the caption and video parts are worded for a model family: the ${part} part is one text for every model. Nothing was written.`)
  const key = layerKey(raw)
  if (!key) throw new Error(`"${String(raw)}" is neither a pack's id nor a family (family:<id>). Nothing was written.`)
  return key
}

/**
 * Writes one part of a style's own rules (the ruleset of its tag, slice 5 of styles): the text the
 * owner wrote on the Styles page. A style with no tag (the default one, or one from before) is given a
 * tag of its own first, and the ruleset of that tag is made when there is none. key: the version of the
 * caption or video part for one family (family:<id>) or one pack; without it, the text for every model.
 * A part keeps the mark it had (in place or after); a new one is said after the levels above it.
 */
export function writeOwn(rawStyle: unknown, rawPart: unknown, rawText: unknown, rawKey: unknown, by: string): { style: Style; tag: string; part: OwnPart; key?: string; before: string; madeTag: boolean } {
  const s = need(rawStyle)
  const part = ownPartOf(rawPart)
  const text = typeof rawText === 'string' ? rawText.replace(/\r\n/g, '\n').trim() : ''
  if (!text) throw new Error('No text was given. Nothing was written. To take a rule away, clear it.')
  const key = ownKeyOf(part, rawKey)
  const madeTag = !s.tag || !tagNamed(rulesets.library(), s.tag)
  const tag = madeTag ? put({ id: s.id, tag: ownTagFor(s.id, `Every turn made in the style "${s.name}".`, by) }, by, 'its first own rule').tag! : s.tag!
  rulesets.createRuleset([tag], `The own rules of the style "${s.name}".`, by)
  const r = rulesets.writePart([tag], part, text, undefined, by, 'written on the Styles page', key)
  return { style: get(s.id)!, tag, part, ...(key ? { key } : {}), before: r.before, madeTag }
}

/** Takes one part of a style's own rules away (for one model or family with key). Nothing happens when the style has no such text. */
export function clearOwn(rawStyle: unknown, rawPart: unknown, rawKey: unknown, by: string): { style: Style; part: OwnPart; before: string } {
  const s = need(rawStyle)
  const part = ownPartOf(rawPart)
  const key = ownKeyOf(part, rawKey)
  if (!s.tag || !tagNamed(rulesets.library(), s.tag) || !rulesetOf(rulesets.library(), [s.tag])) return { style: s, part, before: '' }
  const r = rulesets.clearPart([s.tag], part, by, key)
  return { style: s, part, before: r.before }
}

/**
 * A copy of a style under a new name (and an id made from it), with everything it holds. ownTag (slice 3
 * of styles; the lab's style_duplicate and the styles:duplicate call): a style with a tag gets a tag of
 * its own for the copy, an always-on tag named after the copy with the source tag's sentence, and every
 * ruleset whose tags include the source's tag is copied with the new tag in its place, so the copy's
 * turns are told what the source's are, and either can be changed without the other; what was copied is
 * said with the style. Without it the copy carries the source's tag, as in slice 1.
 */
export function duplicate(raw: unknown, name: unknown, by: string, why = '', ownTag = false): Style & { copied?: { tag: string; from: string; rulesets: string[][] } } {
  const from = need(raw)
  const wanted = String(name ?? '').trim() || `${from.name} copy`
  let id = styleId(wanted) || `${from.id}-copy`
  for (let i = 2; library().some((x) => x.id === id); i++) id = `${(styleId(wanted) || from.id).slice(0, 36)}-${i}`
  const lib = rulesets.library()
  // a tag that is no longer one of the library's is dropped from the copy, as every chat tag filter drops it
  const source = from.tag ? tagNamed(lib, from.tag) : undefined
  // a copy keeps the source's mark: a copy of a private style is private too
  const privacy = from.privacy ?? null
  if (!ownTag || !from.tag || !source) return put({ id, name: wanted, about: from.about, tag: ownTag ? null : (from.tag ?? null), image: from.image ?? null, video: from.video ?? null, privacy }, by, why)
  // a tag of its own, free in the library: named after the copy, with the source tag's sentence
  if (library().length >= MAX_STYLES) throw new Error(`There are ${MAX_STYLES} styles, the most there can be. Remove one first.`)
  const tag = ownTagFor(id, source.about || `What the style ${wanted} is.`, by)
  const copied = rulesets.copyForTag(from.tag, tag, by, why || `the style ${from.id} duplicated as ${id}`)
  const style = put({ id, name: wanted, about: from.about, tag, image: from.image ?? null, video: from.video ?? null, privacy }, by, why)
  return { ...style, copied: { tag, from: from.tag, rulesets: copied } }
}

/** How many chats and character cards name a style as theirs, and whether Settings names it for a card that names none. */
export async function usesOf(raw: unknown): Promise<{ chats: number; cards: number; settings: boolean }> {
  const s = need(raw)
  const [chats, cards] = await Promise.all([chatStyles(), listCharacters()])
  return { chats: chats.filter((c) => c === s.id).length, cards: cards.filter((c) => c.style === s.id).length, settings: (await savedSettings()).style === s.id }
}

/** Takes a style away. Not the default one. A chat or a card that named it is not changed: it falls through to the next style in line (styleFor). */
export function remove(raw: unknown, by: string, undoing = false): void {
  const s = need(raw)
  if (s.id === DEFAULT_STYLE) throw new Error('The default style cannot be removed: it is what every chat falls back to.')
  // a step taken back (a style file brought in that failed half-way) may take away what it made, whatever its id
  if (s.id === DEFAULT_PRIVATE_STYLE && !undoing) throw new Error(`${DEFAULT_PRIVATE_STYLE_NAME} is built in and cannot be removed: it is where what you keep private is made. Its name, its models and its rules can be changed.`)
  write(
    copy(library()).filter((x) => x.id !== s.id),
    { by, what: 'removed', style: s.id }
  )
}

/**
 * Every style but the default one made whole, as it is made now (stylepin.ts runs it once, at the start):
 * a style from before that laid some values over Settings is given all of them, each as a turn in it
 * reads it at this moment (its own laid over Settings), so nothing it makes changes, and a later change
 * of Settings no longer reaches it. Written once, with one line in the change log; changedAt is left as
 * it was (nothing was chosen). The ids made whole and those that were whole already.
 */
export function makeWhole(saved: Settings, by: string): { pinned: string[]; already: string[] } {
  const all = copy(library())
  const pinned: string[] = []
  const already: string[] = []
  for (const s of all) {
    if (s.id === DEFAULT_STYLE) continue
    if (holdsAll(s)) {
      already.push(s.id)
      continue
    }
    const whole = wholeValues(saved, { image: s.image, video: s.video })
    s.image = whole.image
    s.video = whole.video
    pinned.push(s.id)
  }
  if (pinned.length) write(clean({ styles: all }), { by, what: 'made whole', styles: pinned, why: 'every style holds its own picture and video values: those it was made with at this moment' })
  return { pinned, already }
}

/** Which built-in steps this library has had (ensure): each is done once, so a built-in the owner removed or renamed stays so. */
const builtInsFile = (): string => join(libraryDir(), 'style-builtins.json')
function builtInsDone(): Set<string> {
  try {
    const v = JSON.parse(readFileSync(builtInsFile(), 'utf8')) as { done?: unknown }
    return new Set(Array.isArray(v?.done) ? v.done.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}
function builtInDone(step: string): void {
  const done = builtInsDone()
  done.add(step)
  mkdirSync(libraryDir(), { recursive: true })
  writeFileSync(builtInsFile(), JSON.stringify({ done: [...done] }, null, 2))
}

/**
 * The built-in styles (the start, as packs.ensure). The default style, Default Public, is written when the
 * file has none; once, one named as before (Default) is renamed and marked public. Default Private is made
 * once, marked private, with a tag of its own and a copy of Settings' models (fillDefaultPrivate fills in a
 * part it has none of later). What was done, in words.
 */
export function ensure(by = 'the app'): string[] {
  const said: string[] = []
  const read = privatefiles.readSplit(file(), SPLIT) as { styles?: { id?: unknown }[] } | undefined
  if (!(Array.isArray(read?.styles) && read.styles.some((s) => s?.id === DEFAULT_STYLE))) {
    write(clean(read ?? { styles: [] }), { by, what: 'made', style: DEFAULT_STYLE })
    said.push(`the style ${DEFAULT_STYLE}`)
  }
  const done = builtInsDone()
  if (!done.has('default-public')) {
    const def = need(DEFAULT_STYLE)
    const rename = def.name === OLD_DEFAULT_STYLE_NAME
    if (rename || !def.privacy) {
      put({ id: DEFAULT_STYLE, ...(rename ? { name: DEFAULT_STYLE_NAME } : {}), ...(def.privacy ? {} : { privacy: 'public' }) }, by, 'the built-in default style is Default Public')
      said.push(`the default style is ${rename ? `${DEFAULT_STYLE_NAME}, ` : ''}marked public`)
    }
    builtInDone('default-public')
  }
  if (!done.has(DEFAULT_PRIVATE_STYLE)) {
    const taken = library().some((s) => s.id === DEFAULT_PRIVATE_STYLE || s.name.toLowerCase() === DEFAULT_PRIVATE_STYLE_NAME.toLowerCase())
    if (!taken && library().length < MAX_STYLES) {
      const tag = ownTagFor(DEFAULT_PRIVATE_STYLE, `Every turn made in the style "${DEFAULT_PRIVATE_STYLE_NAME}".`, by)
      put(
        { id: DEFAULT_PRIVATE_STYLE, name: DEFAULT_PRIVATE_STYLE_NAME, about: 'For what you keep private: everything of a chat in it is private at once.', tag, privacy: 'private' },
        by,
        'the built-in private style'
      )
      said.push(`the style ${DEFAULT_PRIVATE_STYLE}, marked private`)
    }
    builtInDone(DEFAULT_PRIVATE_STYLE)
  }
  return said
}

/**
 * Default Private, while it has no picture model (or no video model), takes Settings' the moment Settings
 * gets one: a copy, its own from then on. Run after every write of the settings.
 */
export function fillDefaultPrivate(next: Pick<Settings, 'comfy' | 'video'>, by = 'the app'): string[] {
  const s = library().find((x) => x.id === DEFAULT_PRIVATE_STYLE)
  if (!s) return []
  const change: StyleChange = { id: s.id }
  const filled: string[] = []
  if (!s.image?.workflow?.trim() && next.comfy.workflow?.trim()) {
    change.image = null
    filled.push('picture')
  }
  if (!s.video?.workflow?.trim() && next.video?.workflow?.trim()) {
    change.video = null
    filled.push('video')
  }
  if (!filled.length) return []
  put(change, by, `its ${filled.join(' and ')} model from Settings, which it had none of`)
  return filled
}
afterSettingsSaved((next) => {
  fillDefaultPrivate(next)
})

// ---------- which style ----------

/** The style a new chat starts in, by id: the one picked, else its character's default, else the app's, else the default one. */
export const startStyle = (picked: string | undefined, card: Pick<Character, 'style'> | undefined, settings: Pick<Settings, 'style'>): string => styleIdFor(library(), [picked, card?.style, settings.style])

/** The style a chat is in: its own, else its character's default, else the app's, else the default. A style that is not there falls through. */
export const styleFor = (chat: Pick<Chat, 'style'> | undefined, card: Pick<Character, 'style'> | undefined, settings: Pick<Settings, 'style'>): Style => need(styleIdFor(library(), [chat?.style, card?.style, settings.style]))

/** A style id given by the owner or a call: the style's id when there is such a style, else undefined. */
export const known = (raw: unknown): string | undefined => (typeof raw === 'string' && raw.trim() ? get(raw)?.id : undefined)

/**
 * The tags a chat has before its style is laid on: its own, else the default chat tags of Settings,
 * which belong to the default style (rule isolation, slice C): a chat in another style that has no tags
 * of its own carries none of them, only its style's tag (tagsInStyle). A chat with tags of its own
 * (an empty list is a choice too) keeps them in any style.
 */
export const ownOrDefaultTags = (chatTags: string[] | undefined, style: Pick<Style, 'id'> | undefined, settings: Pick<Settings, 'chatTags'>): string[] =>
  chatTags ?? (!style || style.id === DEFAULT_STYLE ? (settings.chatTags ?? []) : [])

/**
 * The tags of a chat as a turn in this style carries them: the chat's own (or the default tags), less
 * any tag that is another style's, with this style's tag. With the default style and no tag on any
 * style, the list as it was given.
 */
export function tagsInStyle(tags: string[], style: Style | undefined): string[] {
  const all = library()
  const others = new Set(all.filter((s) => s.tag && s.id !== style?.id).map((s) => s.tag!))
  const out = others.size ? tags.filter((t) => !others.has(t) || t === style?.tag) : tags
  return style?.tag && !out.includes(style.tag) ? [...out, style.tag] : out
}
