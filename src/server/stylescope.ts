import { AsyncLocalStorage } from 'node:async_hooks'
import type { Settings, VideoProfile, VideoSettings } from '../shared/types'
import { STYLE_PROFILE_KEYS, WHOLE_IMAGE_KEYS, WHOLE_VIDEO_TOP_KEYS, type Style, type StyleImage, type StyleProfile, type StyleVideo } from '../shared/styles'
import { comfyFor, numbersOf } from './picturerecords'

/**
 * The style a turn is made in (docs/styles.md, shared/styles.ts), for the calls of that turn only.
 *
 * A style's values stand in place of the saved settings' (its image over settings.comfy, its video over
 * settings.video). A style other than the default one holds every one of them (wholeValues; styles.put,
 * stylepin.ts), so Settings show through only where a style from before was not made whole yet, and for
 * what a style never holds (the PC's own settings, modelNeeds, the text models). The many places that
 * read the settings read them where they are needed
 * (store.getSettings), so a turn does not hand its style down through every function: it runs inside
 * withStyle, and getSettings asks here. An AsyncLocalStorage keeps two turns of two chats in two
 * styles apart while they run side by side, and work a turn leaves running after it returns (its
 * picture, its video) stays in the turn's style.
 *
 * It is a scope of its own beside the lab trial's (trialinputs.ts), and not that one: a trial refuses
 * every write, and a chat's turn has to save its chat. Nothing is refused here. Where both are in
 * force, the settings are the saved ones, then the style's, then the trial's (store.getSettings), so a
 * trial's own setting wins inside a style.
 *
 * Nothing of a style is ever written into the settings: store.saveSettings merges a change into the
 * saved settings (store.savedSettings), never into the ones read here.
 */

interface Scope {
  style: Style
  /** The chat it was entered for: an entry point of that chat inside it keeps it (pipeline.ts inStyleOf). None: a lab base with no chat. */
  chat?: string
}

const scopes = new AsyncLocalStorage<Scope>()

/** Runs work in a style. Entered again inside, the inner one holds for the inner work. */
export function withStyle<T>(style: Style, run: () => Promise<T>, chat?: string): Promise<T> {
  return scopes.run({ style, chat }, run)
}

/** The style the work running here is made in; undefined outside any turn. */
export const styleNow = (): Style | undefined => scopes.getStore()?.style

/** The chat the style in force was entered for. */
export const styleChat = (): string | undefined => scopes.getStore()?.chat

/**
 * The settings as the style in force has them: the saved ones with its image laid over settings.comfy
 * and its video over settings.video (each alternate's profile key by key). The saved object is
 * not touched; a style that lays nothing over (the default style) gives the saved object itself.
 */
export function styleSettings(saved: Settings): Settings {
  const s = scopes.getStore()?.style
  return s ? laidOver(saved, s) : saved
}

/**
 * A style's values made whole (docs/styles.md, "Every style owns its values"): every key a style other
 * than the default one holds (WHOLE_IMAGE_KEYS; each key of both video profiles; parts and highLength),
 * as a turn in it reads them once the change is written.
 *
 * - from: the values the style holds now; undefined for a new style, which starts from Settings (the
 *   default style's values at this moment). A style from before that held some values only is read as
 *   it was made (its values laid over Settings), so making it whole changes nothing it makes.
 * - change: what a write gives, put over them key by key (an alternate's profile keys under byAlternate likewise);
 *   image or video null: the default style's values at this moment, copied.
 * - A change that names another picture workflow than the style has brings back the values kept with
 *   that workflow (picturerecords.comfyFor), with the values the change gives laid over them: a caller
 *   that switches a style's workflow gives only what is meant for the new one (set_app_settings and
 *   trial_adopt leave the old workflow's values out).
 *
 * modelNeeds is a style's own only when it held or is given a list (WHOLE_IMAGE_KEYS leaves it to Settings).
 */
export function wholeValues(saved: Settings, from: Pick<Style, 'image' | 'video'> | undefined, change: { image?: StyleImage | null; video?: StyleVideo | null } = {}): { image: StyleImage; video: StyleVideo } {
  const now = from ? laidOver(saved, from) : saved
  let comfy: Settings['comfy'] = change.image === null ? saved.comfy : now.comfy
  if (change.image) {
    const given = { ...change.image } as Record<string, unknown>
    const was = comfy.workflow ?? ''
    const to = typeof given.workflow === 'string' ? given.workflow : was
    // another picture workflow: its values come back (Settings' when it is the one Settings have in force, as laidOver reads it; else those kept with it), and those given are laid over them
    if (to !== was) comfy = { ...comfy, ...numbersOf(comfyFor(saved.comfy, to)), workflow: to }
    // the alternates' picture profiles: each one given laid over the one held of that alternate
    const by = given.byAlternate as Settings['comfy']['byAlternate'] | undefined
    delete given.byAlternate
    comfy = { ...comfy, ...given } as Settings['comfy']
    if (by) comfy = { ...comfy, byAlternate: { ...(comfy.byAlternate ?? {}), ...Object.fromEntries(Object.entries(by).map(([name, p]) => [name, { ...(comfy.byAlternate?.[name] ?? {}), ...p }])) } }
  }
  let video: VideoSettings = change.video === null ? saved.video : now.video
  if (change.video) {
    const { byAlternate, ...top } = change.video
    video = { ...video, ...top, ...(byAlternate ? { byAlternate: alternatesOver(video, byAlternate) } : {}) } as VideoSettings
  }
  const c = comfy as unknown as Record<string, unknown>
  const image: Record<string, unknown> = Object.fromEntries(WHOLE_IMAGE_KEYS.map((k) => [k, k === 'workflow' || k === 'referenceWorkflow' ? (c[k] ?? '') : structuredClone(c[k])]))
  // a style holds its alternates' picture profiles too (none is none: Settings' never show through)
  if (comfy.byAlternate && Object.keys(comfy.byAlternate).length) image.byAlternate = structuredClone(comfy.byAlternate)
  const needs = change.image === null ? undefined : (change.image?.modelNeeds ?? from?.image?.modelNeeds)
  if (needs) image.modelNeeds = structuredClone(needs)
  const profile = (p: VideoProfile): Record<string, unknown> => Object.fromEntries(STYLE_PROFILE_KEYS.map((k) => [k, structuredClone(p[k])]))
  const v: Record<string, unknown> = { ...profile(video), byAlternate: Object.fromEntries(Object.entries(video.byAlternate ?? {}).map(([name, p]) => [name, profile(p)])) }
  for (const k of WHOLE_VIDEO_TOP_KEYS) v[k] = video[k]
  return { image: image as StyleImage, video: v as StyleVideo }
}

/**
 * The settings with a style's values laid over them. A style that names another picture workflow than
 * the saved settings have (image.workflow) is laid over the values kept with that workflow
 * (picturerecords.ts), never over the ones the saved settings hold for theirs; its own keys win over
 * both. A style that names none is laid over the saved settings as they are.
 */
export function laidOver(saved: Settings, s: Pick<Style, 'image' | 'video'>): Settings {
  const image = s.image && Object.keys(s.image).length ? s.image : undefined
  const video = s.video && Object.keys(s.video).length ? s.video : undefined
  if (!image && !video) return saved
  const { byAlternate, ...top } = video ?? {}
  return {
    ...saved,
    // a style with picture values of its own holds its alternates' picture profiles as well: one it holds none of has none, whatever Settings have
    ...(image ? { comfy: { ...(image.workflow === undefined ? saved.comfy : comfyFor(saved.comfy, image.workflow)), ...image, ...(image.byAlternate || saved.comfy.byAlternate ? { byAlternate: image.byAlternate ?? {} } : {}) } } : {}),
    ...(video ? { video: { ...saved.video, ...top, ...(byAlternate ? { byAlternate: alternatesOver(saved.video, byAlternate) } : {}) } } : {})
  }
}

/**
 * A style's alternate profiles laid over those of the settings: each it holds over the one of the
 * same alternate, and only those. An alternate it holds no profile for makes its videos with the
 * style's standard profile, never with the profile Settings have for it. Where Settings have no
 * profile for an alternate the style holds one of, its values are laid over the standard profile's
 * values with no workflow of its own, so the profile is whole either way.
 */
function alternatesOver(under: VideoSettings, over: Record<string, StyleProfile>): Record<string, VideoProfile> {
  const standard = (): VideoProfile => ({ ...(Object.fromEntries(STYLE_PROFILE_KEYS.map((k) => [k, structuredClone(under[k])])) as unknown as VideoProfile), workflow: '', endWorkflow: '', extendWorkflow: '' })
  return Object.fromEntries(Object.entries(over).map(([name, p]) => [name, { ...(under.byAlternate?.[name] ?? standard()), ...p } as VideoProfile]))
}
