import { modelFileName, PRESET_IMAGE_KEYS } from './presets'
import { tagName } from './rulesets'
import { clampMegapixels } from './size'
import { MAX_VIDEO_SECONDS, PICTURE_NUMBER_KEYS, type AlternatePicture, type LoraUse, type ModelNeeds, type Settings, type VideoProfile, type VideoSettings } from './types'

/**
 * Styles (docs/styles.md): one named way of making a chat's turns. A chat is in exactly one style; a
 * turn keeps the style it was made in (Swipe.style), and what is made again of it later is made in
 * that style.
 *
 * A style is what it is made with, as values put in place of the settings for the turns made in it
 * (server/stylescope.ts): image, keys of settings.comfy; video, keys of settings.video, its video
 * profiles (the standard one, and one per alternate it has a video model for: byAlternate, which may
 * be another checkpoint). Every style other than the default one holds all of them (holdsAll; styles.put makes
 * them whole, the start of the app pinned the styles from before: server/stylepin.ts), so a change of
 * Settings or of another style never moves it. What it is told is the rulesets of its tag: an
 * always-on tag of the ruleset library that every turn made in the style carries. Nothing of a style's
 * wording is kept here.
 *
 * The default style is always there (DEFAULT_STYLE). It holds no values: it is made with what Settings
 * has, and the Images and Video pages of Settings are what edit it. It can be renamed and given a tag,
 * and not removed.
 *
 * The app names no model or look here either: a style is data, made and named by the owner or the lab.
 */

export const DEFAULT_STYLE = 'default'
export const DEFAULT_STYLE_NAME = 'Default Public'
/** What the built-in default style was called before 2026-12-19, when it became Default Public (styles.ensure renames it once). */
export const OLD_DEFAULT_STYLE_NAME = 'Default'
/**
 * The other built-in style: marked private, with models of its own. The app makes it once per library
 * (styles.ensure); while it has no picture model or no video model, it takes Settings' when Settings gets
 * one (styles.fillDefaultPrivate), and keeps its own after that. It cannot be removed (styles.remove).
 */
export const DEFAULT_PRIVATE_STYLE = 'default-private'
export const DEFAULT_PRIVATE_STYLE_NAME = 'Default Private'
export const MAX_STYLES = 40

/**
 * The image settings a style can lay over settings.comfy: the model keys a preset carries
 * (PRESET_IMAGE_KEYS), without the one that was moved to rulesets (legacy.ts empties it in
 * Settings, and nothing reads it for a picture any more), the picture workflow (slice 2: an adopted
 * picture workflow's name, '' none), and the reference workflow with whether scene pictures are built
 * on reference pictures. A style that names another picture workflow than Settings has is laid over
 * the values kept with that workflow (stylescope.laidOver).
 */
const LEGACY_IMAGE_KEYS = ['loraLibrary'] as const
export const STYLE_IMAGE_KEYS: (Exclude<(typeof PRESET_IMAGE_KEYS)[number], (typeof LEGACY_IMAGE_KEYS)[number]> | 'megapixels' | 'workflow' | 'referenceWorkflow' | 'useReference')[] = [
  ...PRESET_IMAGE_KEYS.filter((k): k is Exclude<(typeof PRESET_IMAGE_KEYS)[number], (typeof LEGACY_IMAGE_KEYS)[number]> => !(LEGACY_IMAGE_KEYS as readonly string[]).includes(k)),
  // the size of its pictures: a preset leaves it to the PC, a style has to say it, since another model family is made for another size
  'megapixels',
  'workflow',
  // a style owns its models: the one it builds a picture on a reference picture with as well
  'referenceWorkflow',
  'useReference'
]
export type StyleImageKey = (typeof STYLE_IMAGE_KEYS)[number]
/**
 * The picture keys every style other than the default one holds, all of them (its own values, not an
 * overlay: docs/styles.md, "Every style owns its values"). modelNeeds is not among them: what a model
 * file needs is a fact of that file, one list by file name in Settings, read by every style that uses
 * the file (a list a style held from before still lays over it).
 */
export const WHOLE_IMAGE_KEYS = STYLE_IMAGE_KEYS.filter((k): k is Exclude<StyleImageKey, 'modelNeeds'> => k !== 'modelNeeds')
/**
 * What a style holds of settings.comfy: the keys above, and a picture profile per alternate whose
 * pictures it makes with a model of its own (byAlternate, by the alternate's name; another checkpoint
 * allowed). A style that holds none makes every picture with its own picture values, never with the
 * profiles Settings have (stylescope.laidOver).
 */
export type StyleImage = Partial<Pick<Settings['comfy'], StyleImageKey>> & { byAlternate?: Record<string, AlternatePicture> }

/** The keys of an alternate's picture profile. */
export const ALTERNATE_PICTURE_KEYS = ['workflow', 'referenceWorkflow', ...PICTURE_NUMBER_KEYS] as const

/** The keys of a video profile a style can lay over one (the variants of a profile are not among them: they were moved to rulesets). */
export const STYLE_PROFILE_KEYS = [
  'workflow',
  'endWorkflow',
  'extendWorkflow',
  'extendContext',
  'extendOverlap',
  'megapixels',
  'sizeStep',
  'seconds',
  'fps',
  'frameStep',
  'negative',
  'timeoutMinutes',
  'interpolation',
  'interpolationFactor'
] as const
export type StyleProfile = Partial<Pick<VideoProfile, (typeof STYLE_PROFILE_KEYS)[number]>>
/**
 * What a style holds of settings.video: the standard profile's keys, a profile per alternate whose
 * videos it makes with a video model of its own (byAlternate, by the alternate's name), the parts and
 * the length of high quality. A style that holds byAlternate holds all of it: an alternate it has no
 * profile for makes its videos with the style's standard profile, never with Settings'.
 */
export type StyleVideo = StyleProfile & { byAlternate?: Record<string, StyleProfile> } & Partial<Pick<VideoSettings, 'parts' | 'highLength'>>
/** The video keys every style other than the default one holds, all of them: each of the standard profile, each of every alternate profile it holds, and these. */
export const WHOLE_VIDEO_TOP_KEYS = ['parts', 'highLength'] as const

/**
 * Whether a style holds every value it is made with (WHOLE_IMAGE_KEYS, every key of its standard
 * profile and of each alternate profile it holds, its byAlternate, parts and highLength), so that
 * nothing of it is read from Settings. The default style holds none: it is Settings.
 */
export function holdsAll(s: Pick<Style, 'image' | 'video'>): boolean {
  const image = (s.image ?? {}) as Record<string, unknown>
  const video = (s.video ?? {}) as Record<string, unknown>
  const byAlternate = record(video.byAlternate)
  const whole = (p: Record<string, unknown> | undefined): boolean => !!p && STYLE_PROFILE_KEYS.every((k) => p[k] !== undefined)
  return (
    WHOLE_IMAGE_KEYS.every((k) => image[k] !== undefined) &&
    whole(video) &&
    !!byAlternate &&
    Object.values(byAlternate).every((p) => whole(record(p))) &&
    WHOLE_VIDEO_TOP_KEYS.every((k) => video[k] !== undefined)
  )
}

export interface Style {
  /** Lower case letters, digits and dashes. DEFAULT_STYLE for the default one. */
  id: string
  name: string
  /** One sentence for the owner. */
  about: string
  /** An always-on tag of the ruleset library every turn of the style carries (its rulesets are the style's wording). */
  tag?: string
  /** Its picture values, in place of settings.comfy's for the turns of the style: every key of WHOLE_IMAGE_KEYS. Never on the default style. */
  image?: StyleImage
  /** Its video values, in place of settings.video's: every key of both profiles, parts and highLength. Never on the default style. */
  video?: StyleVideo
  /** The model preset it was made of (styles.fromPreset, slice 6 of styles), by the preset's id: a second call finds it here. */
  fromPreset?: string
  /**
   * The owner's mark (StylePrivacy). private: everything of a chat in it is private at once, without a
   * check: its pictures and videos when they are made, its text, and the style's own record. public:
   * what the style is for, a label; everything of its chats is still checked by the screen. Absent:
   * not marked, the screen decides as for anything else.
   */
  privacy?: StylePrivacy
  createdAt: string
  changedAt?: string
  changedBy?: string
}

/** A style's mark (Style.privacy). */
export const STYLE_PRIVACY = ['private', 'public'] as const
export type StylePrivacy = (typeof STYLE_PRIVACY)[number]
/** A mark as it was given: private or public, however it is cased; anything else is none. */
export const stylePrivacy = (raw: unknown): StylePrivacy | undefined => {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return (STYLE_PRIVACY as readonly string[]).includes(s) ? (s as StylePrivacy) : undefined
}
/** The style of this id is marked private. */
export const isPrivateStyle = (list: Pick<Style, 'id' | 'privacy'>[], id: string | undefined): boolean => !!id && list.some((s) => s.id === id && s.privacy === 'private')

/** The default style as it is when nobody has written it: what a library without a styles file has. */
export const defaultStyle = (): Style => ({ id: DEFAULT_STYLE, name: DEFAULT_STYLE_NAME, about: 'Made with what Settings has.', privacy: 'public', createdAt: new Date(0).toISOString() })

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/

/** A style id as it is stored: lower case, anything else as hyphens. '' for what cannot be one. */
export function styleId(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const id = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '')
  return ID.test(id) ? id : ''
}

/** A style of the list by id, or by its name as the owner wrote it. */
export function styleNamed(list: Style[], raw: unknown): Style | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined
  const id = styleId(raw)
  return list.find((s) => s.id === raw.trim()) ?? list.find((s) => s.id === id) ?? list.find((s) => s.name.toLowerCase() === raw.trim().toLowerCase())
}

/** Whether the style lays anything over the settings. */
export const laysOver = (s: Style | undefined): boolean => !!s && (!!s.image && Object.keys(s.image).length > 0 || (!!s.video && Object.keys(s.video).length > 0))

// ---------- reading a style from disk: nothing in it is taken on trust (as packs.clean reads a pack) ----------

const line = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').slice(0, max) : '')
const record = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)
const array = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : [])
const number = (v: unknown, min: number, max: number, whole = false): number | undefined => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined
  const n = Math.min(max, Math.max(min, v))
  return whole ? Math.round(n) : n
}
/** A picture workflow's name, as the library names one (picturerecords.PICTURE_NAME). */
const WORKFLOW_NAME = /^[a-z0-9][a-z0-9-]{1,40}$/
/** A sampler or scheduler name. */
const optionName = (v: unknown): string => (typeof v === 'string' && /^[A-Za-z0-9_ .+-]{1,60}$/.test(v) ? v : '')

const cleanLoras = (v: unknown): LoraUse[] =>
  array(v, 40).flatMap((x) => {
    const o = record(x)
    const name = modelFileName(o?.name)
    return name ? [{ name, strength: number(o?.strength, -4, 4) ?? 1 }] : []
  })

function cleanNeeds(v: unknown): ModelNeeds[] {
  return array(v, 120).flatMap((x) => {
    const o = record(x)
    const name = modelFileName(o?.name)
    if (!o || !name) return []
    const n: ModelNeeds = { name }
    const steps = number(o.steps, 1, 200, true)
    if (steps !== undefined) n.steps = steps
    const cfg = number(o.cfg, 0, 30)
    if (cfg !== undefined) n.cfg = cfg
    if (optionName(o.sampler)) n.sampler = optionName(o.sampler)
    if (optionName(o.scheduler)) n.scheduler = optionName(o.scheduler)
    const strength = number(o.strength, -4, 4)
    if (strength !== undefined) n.strength = strength
    if (text(o.trigger, 400).trim()) n.trigger = text(o.trigger, 400).trim()
    if (text(o.note, 600).trim()) n.note = text(o.note, 600).trim()
    return [n]
  })
}

/** The image part of a style: only the keys it may hold, each checked; a key that is not right is left out. undefined: nothing is laid over. */
export function cleanStyleImage(v: unknown): StyleImage | undefined {
  const o = record(v)
  if (!o) return undefined
  const out: Record<string, unknown> = {}
  for (const k of STYLE_IMAGE_KEYS) {
    if (!(k in o)) continue
    const x = o[k]
    let value: unknown
    switch (k) {
      case 'unet':
      case 'clip':
      case 'vae':
        // a file name that could lead out of the models folder is not one; '' is none (a workflow that loads its own), held as the style's own
        value = x === '' ? '' : modelFileName(x) || undefined
        break
      case 'steps':
        value = number(x, 1, 200, true)
        break
      case 'cfg':
        value = number(x, 0, 30)
        break
      case 'sampler':
      case 'scheduler':
        value = x === '' ? '' : optionName(x) || undefined
        break
      case 'negative':
      case 'standardNegative':
        value = typeof x === 'string' ? text(x, 4000) : undefined
        break
      case 'alternateNegatives':
        value = alternateNegatives(x)
        break
      case 'megapixels':
        value = typeof x === 'number' && x > 0 ? clampMegapixels(x) : undefined
        break
      case 'useReference':
        value = typeof x === 'boolean' ? x : undefined
        break
      case 'loras':
        value = Array.isArray(x) ? cleanLoras(x) : undefined
        break
      case 'modelNeeds':
        value = Array.isArray(x) ? cleanNeeds(x) : undefined
        break
      case 'workflow':
      case 'referenceWorkflow':
        // '' is none; anything else is a workflow's name (whether it is adopted is said when a picture is made)
        value = typeof x === 'string' && (x === '' || WORKFLOW_NAME.test(x)) ? x : undefined
        break
    }
    if (value !== undefined) out[k] = value
  }
  if ('byAlternate' in o) {
    const by = alternatePictures(o.byAlternate)
    if (by) out.byAlternate = by
  }
  return Object.keys(out).length ? (out as StyleImage) : undefined
}

/**
 * The picture profiles of the alternates by name, as read (comfy.byAlternate, a style's image.byAlternate):
 * a name no alternate can have, a profile with no workflow name, and a value that is not right are left out.
 */
export function alternatePictures(x: unknown): Record<string, AlternatePicture> | undefined {
  const o = record(x)
  if (!o) return undefined
  const out: Record<string, AlternatePicture> = {}
  for (const [name, raw] of Object.entries(o)) {
    if (!ALTERNATE_NAME.test(name) || name === 'standard') continue
    const p = record(raw)
    if (!p) continue
    const clean = cleanStyleImage(Object.fromEntries(ALTERNATE_PICTURE_KEYS.filter((k) => k in p).map((k) => [k, p[k]]))) as AlternatePicture | undefined
    if (clean && typeof clean.workflow === 'string') out[name] = clean
  }
  return out
}

/** The keys of the video part of a style that are there, as the raw value has them: what a cleaner of the video settings is to keep of its answer. */
export function styleVideoKeys(v: unknown): { top: string[]; byAlternate?: Record<string, string[]> } {
  const o = record(v)
  const by = record(o?.byAlternate)
  const profile = (r: Record<string, unknown> | undefined): string[] => (r ? STYLE_PROFILE_KEYS.filter((k) => k in r && r[k] !== undefined && r[k] !== null) : [])
  return {
    top: [...profile(o), ...(['parts', 'highLength'] as const).filter((k) => !!o && k in o && o[k] !== undefined && o[k] !== null)],
    ...(by ? { byAlternate: Object.fromEntries(Object.entries(by).filter(([name]) => ALTERNATE_NAME.test(name) && name !== 'standard').map(([name, p]) => [name, profile(record(p))])) } : {})
  }
}

/** A name an alternate can have (a tag's), as a key of byAlternate and alternateNegatives. */
const ALTERNATE_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/

/** The negatives of the alternates by name, as read: a name no alternate can have, or a value that is no text, is left out. */
export function alternateNegatives(x: unknown): Record<string, string> | undefined {
  const o = record(x)
  if (!o) return undefined
  return Object.fromEntries(Object.entries(o).filter(([name, v]) => ALTERNATE_NAME.test(name) && name !== 'standard' && typeof v === 'string').map(([name, v]) => [name, text(v as string, 4000)]))
}

const WORKFLOW = /^[a-z0-9][a-z0-9-]{1,40}$/
const workflowKeys = new Set(['workflow', 'endWorkflow', 'extendWorkflow'])

/**
 * The video part of a style: the keys that are there, as cleanVideo gives them (the server's cleaner of
 * the video settings, which knows the limits of every number: server/video.ts). A workflow name that
 * could not be one ('' is one: none) is left out.
 */
export function cleanStyleVideo(v: unknown, cleanVideo: (v: Partial<VideoSettings>) => VideoSettings, base: VideoSettings): StyleVideo | undefined {
  const o = record(v)
  if (!o) return undefined
  const keys = styleVideoKeys(o)
  if (!keys.top.length && !keys.byAlternate) return undefined
  const by = record(o.byAlternate) ?? {}
  // laid over a whole profile and read back, so that every number is one the video settings take
  const whole = cleanVideo({
    ...base,
    ...o,
    byAlternate: Object.fromEntries(Object.keys(keys.byAlternate ?? {}).map((name) => [name, { ...profileFields(base), ...(base.byAlternate?.[name] ?? {}), ...(record(by[name]) ?? {}) }]))
  } as Partial<VideoSettings>)
  const out: Record<string, unknown> = {}
  const keep = (into: Record<string, unknown>, from: Record<string, unknown>, k: string, raw: unknown): void => {
    if (workflowKeys.has(k) || k === 'negative' || k === 'interpolation') {
      if (typeof raw !== 'string') return
      if (workflowKeys.has(k) && raw.trim() && !WORKFLOW.test(raw.trim())) return
      if (k === 'interpolation' && raw.trim() && !modelFileName(raw)) return
      into[k] = k === 'negative' ? text(raw, 4000) : raw.trim()
      return
    }
    // a number that is none is left out, not replaced by the one it is laid over
    // a clip length is what the model makes in one go: no more than MAX_VIDEO_SECONDS (cleanVideo lets a clip made longer through)
    if (typeof raw === 'number' && Number.isFinite(raw) && from[k] !== undefined) into[k] = k === 'seconds' ? Math.min(MAX_VIDEO_SECONDS, from[k] as number) : from[k]
  }
  for (const k of keys.top) keep(out, whole as unknown as Record<string, unknown>, k, o[k])
  if (keys.byAlternate) {
    const byAlternate: Record<string, Record<string, unknown>> = {}
    for (const [name, ks] of Object.entries(keys.byAlternate)) {
      const p: Record<string, unknown> = {}
      for (const k of ks) keep(p, whole.byAlternate[name] as unknown as Record<string, unknown>, k, record(by[name])?.[k])
      byAlternate[name] = p
    }
    out.byAlternate = byAlternate
  }
  return Object.keys(out).length ? (out as StyleVideo) : undefined
}

/** A profile's own fields out of the video settings (without byAlternate and the keys of the settings as a whole). */
const profileFields = (v: VideoSettings): VideoProfile => {
  const { byAlternate: _by, parts: _parts, split: _split, highLength: _high, high: _old, ...p } = v
  return p
}

/**
 * Styles as they were read, with everything that is not one left out: a file edited by hand must not
 * break a turn. The default style is always among them, first, and never lays anything over.
 * cleanVideo: the server's cleaner of the video settings, and the video settings a style's are laid over to be checked.
 */
export function cleanStyles(raw: unknown, video: { clean: (v: Partial<VideoSettings>) => VideoSettings; base: VideoSettings }): Style[] {
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as { styles?: unknown })?.styles) ? (raw as { styles: unknown[] }).styles : []
  const out: Style[] = []
  for (const item of list) {
    const s = record(item)
    const id = styleId(s?.id)
    if (!s || !id || out.some((x) => x.id === id)) continue
    const tag = tagName(s.tag)
    const own = id !== DEFAULT_STYLE
    const image = own ? cleanStyleImage(s.image) : undefined
    const vid = own ? cleanStyleVideo(s.video, video.clean, video.base) : undefined
    out.push({
      id,
      name: line(s.name, 80) || (own ? id : DEFAULT_STYLE_NAME),
      about: line(s.about, 400),
      ...(tag ? { tag } : {}),
      ...(image ? { image } : {}),
      ...(vid ? { video: vid } : {}),
      ...(own && line(s.fromPreset, 80) ? { fromPreset: line(s.fromPreset, 80) } : {}),
      ...(stylePrivacy(s.privacy) ? { privacy: stylePrivacy(s.privacy) } : {}),
      createdAt: line(s.createdAt, 40) || new Date(0).toISOString(),
      ...(line(s.changedAt, 40) ? { changedAt: line(s.changedAt, 40) } : {}),
      ...(line(s.changedBy, 80) ? { changedBy: line(s.changedBy, 80) } : {})
    })
    if (out.length >= MAX_STYLES) break
  }
  const def = out.find((s) => s.id === DEFAULT_STYLE)
  return def ? [def, ...out.filter((s) => s !== def)] : [defaultStyle(), ...out.slice(0, MAX_STYLES - 1)]
}

/**
 * Which style a chat is in, by id: its own, else its character's default, else the app's, else the
 * default style. An id that names no style (it was removed) falls through to the next.
 */
export function styleIdFor(list: Style[], chosen: (string | undefined)[]): string {
  for (const id of chosen) if (id && list.some((s) => s.id === id)) return id
  return DEFAULT_STYLE
}
