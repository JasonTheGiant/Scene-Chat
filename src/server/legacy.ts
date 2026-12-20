import { isConditional, rulesetOf, tagNamed, tagText, type RulesetLora, type RulesetUses } from '../shared/rulesets'
import { MAX_HIGH_LENGTH, VIDEO_VARIANT_KEYS, type Settings, type VideoProfile, type VideoSettings } from '../shared/types'
import * as rulesets from './rulesets'
import { saveSettings, savedSettings } from './store'
import { cleanVideoSettings } from './video'

/**
 * Settings that named a model for one kind of turn, moved to where that is said now: the rulesets
 * (shared/rulesets.ts RulesetUses).
 *
 * Until 2026-12-07 two settings each had a condition of their own:
 * - `comfy.loraLibrary`: add-ons with a condition in words, picked by the director picture by picture;
 * - `variants` of a video profile: workflows with a condition in words, picked by a call of their own.
 *
 * They become rulesets: each add-on with a condition a conditional tag (its condition is the tag's)
 * and the ruleset of it; each variant likewise, with the built-in tag of its profile (`high-quality`)
 * beside its own tag, so that it stays a variant of that profile. The settings are then emptied.
 * (What was kept for marked pictures then, a model, add-ons and a second pair of profiles, is not
 * carried: the library it belonged to was wiped on 2026-12-17, before alternates replaced the mark.)
 *
 * Until 2026-12-13 high quality was whole video profiles (`video.high`, and one for marked pictures), each
 * with a workflow and a length of its own, so that a workflow made for one kind of video needed a
 * second ruleset for the same video in high quality. High quality is now a number, how many times
 * as long such a video is (`video.highLength`), laid over whichever workflow makes the video. A high
 * profile that ran the workflow of the profile it stood beside becomes that number: its length
 * divided by the other's. One that ran another workflow becomes that number too, and its workflow
 * the video workflow of the ruleset of `high-quality`, with the values that differed; what such a profile had for a video that ends on a picture
 * or continues one is not carried, since those are the profile's.
 *
 * It runs whenever something is in those settings: at the start, after settings are saved, after a
 * preset is applied. So a preset from before this, a page that was open during the update and saves
 * its old form, or a file changed by hand all end in the same place. Moving the same thing twice
 * changes nothing. The fields stay in the types for that reason only: nothing else reads them.
 */

const BY = 'the app (moved from Settings)'

/** A name for a tag out of a file or workflow name: lower case, hyphens, at most 30 characters. */
function nameFrom(raw: string, fallback: string): string {
  const base = (raw.replace(/\\/g, '/').split('/').pop() ?? raw).replace(/\.(safetensors|sft|gguf|ckpt|pt)$/i, '')
  const name = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30)
    .replace(/-+$/, '')
  return name || fallback
}

const sameWords = (a: string | undefined, b: string | undefined): boolean => (a ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === (b ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

/** The conditional tag with this condition: the one that has it already, or a new one named after what it is for. */
function tagFor(wanted: string, about: string, when: string): string {
  const lib = rulesets.library()
  const same = lib.tags.find((t) => isConditional(t) && sameWords(t.when, when))
  if (same) return same.name
  let name = wanted
  for (let n = 2; tagNamed(lib, name); n++) name = `${wanted.slice(0, 27)}-${n}`
  rulesets.saveTag({ name, about, kind: 'conditional', when }, BY)
  return name
}

/** The ruleset of these tags, made when there is none. */
function rulesetFor(tags: string[], about: string): void {
  if (!rulesetOf(rulesets.library(), tags)) rulesets.createRuleset(tags, about, BY)
}

/** Add-ons laid into what a ruleset has: one that is there keeps its place and takes the new strength. */
function withLoras(uses: RulesetUses | undefined, more: RulesetLora[]): RulesetLora[] {
  const out = [...(uses?.loras ?? [])]
  for (const l of more) {
    const at = out.findIndex((x) => x.name === l.name)
    if (at >= 0) out[at] = { ...out[at], ...l }
    else out.push(l)
  }
  return out
}

/** The profiles there were, with the built-in tags a variant of each is given beside its own. */
const OLD_SLOTS = ['standard', 'high'] as const
type OldSlot = (typeof OLD_SLOTS)[number]
const SLOT_TAGS: Record<OldSlot, string[]> = { standard: [], high: ['high-quality'] }
const oldProfile = (v: VideoSettings, slot: OldSlot): VideoProfile | undefined => (slot === 'standard' ? v : v[slot])

/** A high quality profile of before is still there: it names a workflow. */
const hasOldHigh = (v: VideoSettings | undefined): boolean => !!v?.high?.workflow?.trim()

/** Something is left in the settings that belongs to a ruleset now, or to the length of high quality. */
export function hasLegacy(settings: Settings): boolean {
  const c = settings.comfy
  return !!c.loraLibrary?.length || OLD_SLOTS.some((slot) => !!oldProfile(settings.video, slot)?.variants?.length) || hasOldHigh(settings.video)
}

/**
 * How many times as long a high quality video was than a standard one, for the number that says it
 * now: the lengths of the two profiles divided, in quarters. A high profile that was not clearly
 * longer says nothing of length: 2 then, the app's own.
 */
function timesAsLong(high: VideoProfile, beside: VideoProfile): number {
  const times = Math.round((high.seconds / beside.seconds) * 4) / 4
  return times >= 1.25 ? Math.min(MAX_HIGH_LENGTH, times) : 2
}

/**
 * A high quality profile as the video workflow of a ruleset: its workflow, and each value that
 * differs from the profile it stood beside. Its length and its time limit are given as those of a
 * standard video (divided by times), since high quality lengthens whatever a ruleset says.
 */
function asRulesetVideo(high: VideoProfile, beside: VideoProfile, times: number): Record<string, unknown> {
  const out: Record<string, unknown> = { workflow: high.workflow }
  for (const key of VIDEO_VARIANT_KEYS) {
    const value = key === 'seconds' ? Math.round((high.seconds / times) * 100) / 100 : key === 'timeoutMinutes' ? Math.max(1, Math.round(high.timeoutMinutes / times)) : high[key]
    // (a length that comes out within a twentieth of the other profile's is the same length: 10 s beside 4.8 s was "twice")
    const differs = key === 'seconds' ? Math.abs((value as number) - beside.seconds) > beside.seconds * 0.05 : value !== beside[key]
    if (differs) out[key] = value
  }
  return out
}

/**
 * Moves what is left of those settings into rulesets and empties them. Resolves with what was
 * moved, in words (nothing: an empty list).
 */
export async function move(): Promise<string[]> {
  // what is moved is in the settings as saved; a style's values are never written back (stylescope.ts)
  const settings = await savedSettings()
  if (!hasLegacy(settings)) return []
  const moved: string[] = []
  const c = settings.comfy
  const usesOf = (tags: string[]): RulesetUses | undefined => rulesetOf(rulesets.library(), tags)?.uses

  // ---- add-ons with a condition: each a kind of picture
  for (const l of c.loraLibrary ?? []) {
    if (!l.name || !l.when?.trim()) continue // one without a condition was never picked
    const short = nameFrom(l.name, 'add-on')
    const tag = tagFor(short, `Pictures the add-on ${short} is made for.`, l.when.trim())
    rulesetFor([tag], `Lays the add-on ${short} over pictures of this kind.`)
    await rulesets.writeUses([tag], { loras: withLoras(usesOf([tag]), [{ name: l.name, strength: l.strength, ...(l.trigger?.trim() ? { trigger: l.trigger.trim() } : {}) }]) }, BY, 'an add-on with a condition was a setting')
    moved.push(`${tagText([tag])}: the add-on ${short}`)
  }

  // ---- variants of the video profiles: each a kind of video
  let video = cleanVideoSettings(settings.video)
  for (const slot of OLD_SLOTS) {
    const profile = oldProfile(video, slot)
    if (!profile) continue
    for (const v of profile.variants ?? []) {
      if (!v.workflow || !v.when.trim()) continue
      const tag = tagFor(nameFrom(v.workflow, 'video'), `Videos the workflow ${v.workflow} is made for.`, v.when.trim())
      const tags = [...SLOT_TAGS[slot], tag].sort()
      rulesetFor(tags, `Makes videos of this kind with the workflow ${v.workflow}.`)
      const { when: _when, ...values } = v
      // a workflow the library does not hold any more cannot be named by a ruleset either: it is left behind, and said
      await rulesets.writeUses(tags, { video: values }, BY, `a variant of the ${slot} video profile was a setting`).then(
        () => moved.push(`${tagText(tags)}: the video workflow ${v.workflow}`),
        (e: unknown) => moved.push(`the variant ${v.workflow} of the ${slot} video profile was not moved (${e instanceof Error ? e.message : String(e)})`)
      )
    }
    if (profile.variants?.length) video = slot === 'standard' ? { ...video, variants: [] } : { ...video, [slot]: { ...profile, variants: [] } }
  }

  // ---- the two high quality profiles: the length of high quality, and a workflow of their own as a ruleset's
  if (hasOldHigh(video)) {
    const high = video.high
    const times = high?.workflow ? timesAsLong(high, video) : video.highLength
    video = { ...video, highLength: times }
    moved.push(`high quality: ${times} times the length of a standard video, with whichever workflow makes the video`)
    const toRuleset = async (profile: VideoProfile, beside: VideoProfile, tags: string[], what: string): Promise<void> => {
      // a ruleset of these tags that names a video workflow already was the more specific choice, and stays
      if (usesOf(tags)?.video) return void moved.push(`the workflow ${profile.workflow} of ${what} was not moved: the ruleset ${tagText(tags)} names a video workflow already`)
      rulesetFor(tags, `Makes ${what} with the workflow ${profile.workflow}.`)
      await rulesets.writeUses(tags, { video: asRulesetVideo(profile, beside, times) }, BY, `${what} had a video profile of their own in Settings`).then(
        () => moved.push(`${tagText(tags)}: the video workflow ${profile.workflow}`),
        (e: unknown) => moved.push(`the workflow ${profile.workflow} of ${what} was not moved (${e instanceof Error ? e.message : String(e)})`)
      )
    }
    const ownWorkflow = !!high?.workflow && high.workflow !== video.workflow
    if (high && ownWorkflow) await toRuleset(high, video, ['high-quality'], 'high quality videos')
  }
  // left without a workflow: a key cannot be taken out of the saved settings, and a profile without one is not read
  const emptied = (p: VideoProfile | undefined): VideoProfile | undefined => (p ? { ...p, workflow: '', endWorkflow: '', extendWorkflow: '', variants: [] } : undefined)
  if (video.high) video = { ...video, high: emptied(video.high) }

  await saveSettings({ comfy: { ...c, loraLibrary: [] }, video })
  return moved
}
