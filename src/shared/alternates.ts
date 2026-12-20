/**
 * Alternates: kinds of picture the owner defines, which the app then makes another way.
 *
 * An alternate is a tag of the ruleset library (RuleTag) with `alternate` set beside its `when`. The
 * director answers, for every picture, whether each alternate holds of it (a key named after it); the
 * first that holds in the library's order is the picture's alternate, and none is the standard path.
 * What an alternate changes is the owner's to say and lives in the library and the settings, by its
 * name: rulesets of its tag (models, add-ons, wording), a video profile of its own (video.byAlternate,
 * a style's too), a negative of its own (comfy.alternateNegatives), the caption.alternate block. The
 * app names no alternate and ships with none: without one, no picture is ever anything but standard.
 */

import type { RuleTag, RulesetLibrary } from './rulesets'
import type { Settings } from './types'

/** What an alternate tag holds beyond the condition every conditional tag has (RuleTag.when, the picture's). */
export interface AlternateSpec {
  /**
   * When the video of a turn sent with video is of this alternate: the condition as it holds of the
   * whole video, from the picture's instant to the end of the reply. Empty: the picture's condition,
   * holding at the picture's instant or coming to hold before the reply ends.
   */
  video?: string
  /**
   * A line for the writer of a motion prompt when the video is not of this alternate: what a standard
   * video keeps to. Empty: nothing is said.
   */
  otherwise?: string
  /**
   * Its pictures and videos are held by the screen at once, without a check (docs/screen.md): what is
   * made this other way is what the owner wants held. Absent: they are checked like any other.
   */
  private?: boolean
  /**
   * A yes/no question about a finished picture, for the picture check (server/picturecheck.ts): yes
   * when the picture looks like one of this alternate. A picture made as it is wanted a yes, any other
   * a no. Empty: no picture is asked about it.
   */
  check?: string
}

/** One alternate as the steps read it. */
export interface Alternate {
  name: string
  /** The picture's condition (the tag's when). */
  when: string
  video?: string
  otherwise?: string
  private?: boolean
  check?: string
}

/**
 * The fact that holds when no alternate does ("@when standard"). A tag cannot take this name (it is a
 * fact), nor can an alternate take a key the director already answers under image.
 */
export const STANDARD = 'standard'

/** Keys of the director's image object that are not alternates: an alternate named like one would be answered twice. */
export const DIRECTOR_IMAGE_KEYS = [
  'generate', 'aspect', 'view', 'character', 'background', 'cast', 'user', 'loras', 'figures', 'prompt', 'brief', 'outfit', 'motion',
  'beats', 'shots', 'shot', 'camera', 'last', 'tags', 'opening', 'line', 'standard', 'alternate'
] as const

/** Why a tag cannot be an alternate under this name, or undefined when it can. */
export function alternateNameProblem(name: string): string | undefined {
  if ((DIRECTOR_IMAGE_KEYS as readonly string[]).includes(name)) return `"${name}" is a key the director already answers; an alternate needs a name of its own`
  if (name.startsWith('video_') || name.startsWith('video-')) return `an alternate's name cannot start with "video": the director answers its video under image.video_<name>`
  return undefined
}

export const isAlternate = (tag: RuleTag | undefined): boolean => !!tag?.alternate && !!tag.when?.trim()

/** The library's alternates, in its order (the first that holds of a picture is its alternate). */
export const alternatesIn = (lib: Pick<RulesetLibrary, 'tags'> | undefined): Alternate[] =>
  (lib?.tags ?? [])
    .filter(isAlternate)
    .map((t) => ({
      name: t.name,
      when: t.when!.trim(),
      ...(t.alternate?.video?.trim() ? { video: t.alternate.video.trim() } : {}),
      ...(t.alternate?.otherwise?.trim() ? { otherwise: t.alternate.otherwise.trim() } : {}),
      ...(t.alternate?.private === true ? { private: true } : {}),
      ...(t.alternate?.check?.trim() ? { check: t.alternate.check.trim() } : {})
    }))

/**
 * The settings a picture of an alternate is made with: its picture profile (comfy.byAlternate) laid over
 * the picture settings, when it names a workflow; else the settings as they are. Its reference workflow
 * is its own: none when it names none, so its pictures are never built on another model's. Laid over
 * again, it gives the same.
 */
export function pictureSettingsFor<S extends Pick<Settings, 'comfy'>>(settings: S, alternate: string | undefined): S {
  const p = alternate ? settings.comfy.byAlternate?.[alternate] : undefined
  if (!p?.workflow?.trim()) return settings
  return { ...settings, comfy: { ...settings.comfy, ...p, referenceWorkflow: p.referenceWorkflow ?? '' } }
}

/** The director's key for an alternate's video. */
export const videoKey = (name: string): string => `video_${name}`

/** The alternate of a picture from the director's answers by key: the first in the library's order whose key is true. */
export const firstHolding = (alternates: Alternate[], answers: Record<string, unknown> | undefined, key: (name: string) => string = (n) => n): string | undefined =>
  answers ? alternates.find((a) => answers[key(a.name)] === true)?.name : undefined
