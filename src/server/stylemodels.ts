import type { Graph } from '../lab/graph'
import { tagKey, tagSet, tagText, type Ruleset, type UsesStack } from '../shared/rulesets'
import { cleanStyleVideo, DEFAULT_STYLE, styleId, styleIdFor, type Style } from '../shared/styles'
import type { AlternateModel, NotAppliedReport, StyleCondition, StyleModels } from '../shared/stylepage'
import type { Settings, VideoProfile, VideoSettings } from '../shared/types'
import { pictureSettingsFor } from '../shared/alternates'
import * as packs from './packs'
import * as pictures from './pictures'
import * as rulesets from './rulesets'
import { DEFAULT_SETTINGS, getChat, getSettings, listCharacters, listChats, savedSettings } from './store'
import * as styles from './styles'
import { laidOver, wholeValues, withStyle } from './stylescope'
import * as videos from './video'

/**
 * A style's models (rule isolation; docs/rule-isolation.md "A style's models" and "The style owns its
 * models": no model swaps by condition).
 *
 * A style names its models itself: one picture checkpoint, its video model (the standard profile) and
 * a video model per alternate (that alternate's profile), which may be another checkpoint than the video
 * model (a finetune of its own file). An alternate's video model makes the style's videos of that
 * alternate, with its own workflows for an end picture and for continuing a video; it is part of what the
 * style is, not a swap.
 *
 * What may vary by condition (a ruleset's tags) is add-ons, included or left out: a ruleset's LoRAs, or
 * a video workflow of the same checkpoint (the same pack: shared/packs.ts packOfWorkflow) as the one it
 * stands in for, whose graph holds them. A ruleset's model or a workflow of another checkpoint is never
 * swapped in:
 *
 * - at turn time it is not applied, and the picture's or the video's record says so in words
 *   (SceneImage.leftOut, the note of a video): pictureModelSwap, videoFits; and so is a workflow of the
 *   alternate's video model for an end picture or for continuing that is of another checkpoint than its own
 *   workflow (videoInForce): one video is made by one model;
 * - writing one is refused in words, naming what is allowed instead: checkUsesWrite (ruleset_uses and
 *   rulesets:setUses), checkAlternateWrite (set_video, style_write, styles:save, settings:save, pack_use);
 * - what is kept in the library and not applied is listed by notApplied (counts and ids); modelsOf says
 *   what one style is made with.
 *
 * Nothing is deleted: what was written before stays where it is.
 */

// ---------- which checkpoint a video workflow is of ----------

/**
 * The checkpoint of a video workflow, as a key: its pack (pack:<id>) when one holds it; else the pack of
 * its graph's main model file, or that file (model:<file>), as packs.ensure would place it; else the
 * workflow itself. graph: a saved workflow's graph that is not adopted yet (a write checked before it adopts).
 */
export async function checkpointOf(workflow: string, graph?: Graph): Promise<{ key: string; pack?: string }> {
  const pack = packs.ofWorkflow(workflow)
  if (pack && !graph) return { key: `pack:${pack.id}`, pack: pack.id }
  const g = graph ?? (await videos.loadVideoWorkflow(workflow).catch(() => undefined))?.graph
  const model = g ? packs.mainModelOf(g as Parameters<typeof packs.mainModelOf>[0]) : undefined
  // a graph given for a name a pack holds already: the graph decides (it may be another model under the old name)
  if (pack && (!model || pack.model === model)) return { key: `pack:${pack.id}`, pack: pack.id }
  if (model) {
    const same = packs.library().find((p) => p.kind === 'video' && p.model === model)
    return same ? { key: `pack:${same.id}`, pack: same.id } : { key: `model:${model}` }
  }
  return { key: `workflow:${workflow}` }
}

/** In words: a workflow and the checkpoint it is of. */
const named = (workflow: string, c: { key: string; pack?: string }): string => `"${workflow}" (${c.pack ? `pack ${c.pack}` : c.key.startsWith('model:') ? `model ${c.key.slice(6)}, in no pack yet` : 'in no pack'})`

/** The roles of a profile beside its own workflow: they belong to the model of its own workflow. */
const ROLE_SLOTS = ['endWorkflow', 'extendWorkflow'] as const
type RoleSlot = (typeof ROLE_SLOTS)[number]
const SLOT_WORDS: Record<RoleSlot, string> = { endWorkflow: 'workflow for videos that end on a picture (first-and-last)', extendWorkflow: 'workflow for making a video longer (continue)' }

/** In words, for the lab and the notes: an alternate's profile is that alternate's video model in the style. */
const altModel = (name: string): string => `the profile of the alternate "${name}" (its video model in the style)`

type Stray = { alternate: string; slot: RoleSlot; workflow: string; pack?: string; own: string; ownPack?: string }

/**
 * The workflows of an alternate's profile for an end picture and for continuing that are of another checkpoint
 * than the profile's own workflow, by slot, with the packs. None when the profile names no workflow of its
 * own (the standard profile then makes that alternate's videos, and these are not read).
 */
async function alternateStrays(v: VideoSettings, alternate: string): Promise<Stray[]> {
  const p = v.byAlternate[alternate]
  const own = p?.workflow
  if (!p || !own) return []
  const ownAt = await checkpointOf(own)
  const out: Stray[] = []
  for (const slot of ROLE_SLOTS) {
    const wf = p[slot]
    if (!wf) continue
    const at = await checkpointOf(wf)
    if (at.key !== ownAt.key) out.push({ alternate, slot, workflow: wf, pack: at.pack, own, ownPack: ownAt.pack })
  }
  return out
}

/**
 * The video settings as a video is made with them. An alternate's profile (its video model in the style)
 * makes that alternate's videos whenever it names a workflow of its own, whatever checkpoint that is of, with
 * its own workflows for an end picture and for continuing. Where it has none of those, nothing of
 * another model stands in: a video that ends on a picture is refused in words (pipeline.ts makeVideo),
 * and the later parts of a video are made by its own workflow again, from the last frame (as the
 * standard profile's are without an extension workflow). One of those of another checkpoint than its own
 * workflow is not used, and notApplied says so, by alternate (for a video of it): one video is made by one model.
 * continuing: the workflow of a video that is being made longer; a video goes on with the profile whose
 * workflow made it (a continuation is not a new choice), so a video of an alternate made by the standard
 * profile before the style had a video model for it goes on with the standard one. end: the video is to
 * end on a picture (the note of a workflow for that which is not used is said only then).
 */
export async function videoInForce(v: VideoSettings, o: { continuing?: string; end?: boolean } = {}): Promise<{ video: VideoSettings; notApplied: Record<string, string[]> }> {
  const byAlternate: Record<string, VideoProfile> = {}
  const notApplied: Record<string, string[]> = {}
  for (const [name, profile] of Object.entries(v.byAlternate)) {
    if (o.continuing && profile.workflow && o.continuing !== profile.workflow && o.continuing === v.workflow) {
      byAlternate[name] = { ...profile, workflow: '' }
      continue
    }
    const p: VideoProfile = { ...profile }
    for (const s of await alternateStrays(v, name)) {
      p[s.slot] = ''
      const own = named(s.own, { key: '', pack: s.ownPack })
      if (s.slot === 'endWorkflow' && !o.end) continue
      ;(notApplied[name] ??= []).push(
        s.slot === 'endWorkflow'
          ? `The ${SLOT_WORDS[s.slot]} ${named(s.workflow, { key: '', pack: s.pack })} of ${altModel(name)} was not used: it is of another model than its own workflow ${own}, and a video of that alternate is made by its video model alone. Without such a workflow of that model, a video of it cannot end on a picture.`
          : `The ${SLOT_WORDS[s.slot]} ${named(s.workflow, { key: '', pack: s.pack })} of ${altModel(name)} was not used: it is of another model than its own workflow ${own}, and one video is made by one model. Its own workflow makes the later parts of a longer video, each from the last frame of the part before.`
      )
    }
    byAlternate[name] = p
  }
  return { video: { ...v, byAlternate }, notApplied }
}

/**
 * Whether a ruleset's video workflow may stand where it would, in place of standsFor (the workflow of the
 * profile that makes the video): only a workflow of the same checkpoint (shared/rulesets.ts usesOf
 * videoFits). Read once for every workflow the rulesets name, so the choice itself stays as it was.
 */
export async function videoFits(standsFor: string): Promise<{ fits: (workflow: string) => boolean; why: (workflow: string, tags: string[]) => string }> {
  const named_ = [...new Set(rulesets.library().rulesets.flatMap((r) => (r.uses?.video?.workflow ? [r.uses.video.workflow] : [])))]
  const main = standsFor ? await checkpointOf(standsFor) : undefined
  const at = new Map<string, { key: string; pack?: string }>()
  for (const wf of named_) at.set(wf, await checkpointOf(wf))
  return {
    fits: (wf) => !!main && at.get(wf)?.key === main.key,
    why: (wf, tags) =>
      main
        ? `The video workflow ${named(wf, at.get(wf) ?? { key: '' })} of the ruleset ${tagText(tags)} was not applied: it is of another checkpoint than "${standsFor}"${main.pack ? ` (pack ${main.pack})` : ''}, the one it would stand in for, and nothing swaps a model in by condition. A ruleset may name a workflow of that pack (with LoRAs in its graph); this one is kept, not applied.`
        : `The video workflow "${wf}" of the ruleset ${tagText(tags)} was not applied: the style has no video workflow of its own for it to stand in for, and a ruleset does not bring a video model of its own. It is kept, not applied.`
  }
}

// ---------- pictures ----------

/** The picture checkpoint a turn with these settings is made with: the model the workflow in force loads (its own when it fixes one), else the model of the settings. */
export function pictureCheckpoint(settings: Pick<Settings, 'comfy'>): string {
  const wf = pictures.workflowIn(settings)
  const info = wf ? pictures.pictureInfo(wf) : undefined
  if (info && !info.takesModel) return info.model ?? ''
  return settings.comfy.unet ?? ''
}

/**
 * A picture model a ruleset of the turn names, when it is another checkpoint than the style's: not applied
 * (a style has one picture checkpoint), in words for the picture's record. undefined: nothing to leave out.
 */
export function pictureModelSwap(uses: UsesStack, settings: Pick<Settings, 'comfy'>): string | undefined {
  const asked = uses.model?.trim()
  if (!asked) return undefined
  const own = pictureCheckpoint(settings)
  if (asked === own) return undefined
  return `the picture model ${asked} of the ruleset ${tagText(uses.from.model ?? [])}: a style has one picture checkpoint (${own || 'the one its workflow loads'}), and nothing swaps another in by condition. Its add-ons are applied; the model is kept, not applied`
}

/** A picture's uses with a model of another checkpoint taken out and said (notApplied). */
export function withoutPictureSwap(uses: UsesStack, settings: Pick<Settings, 'comfy'>): UsesStack {
  const swap = pictureModelSwap(uses, settings)
  return swap ? { ...uses, model: undefined, notApplied: [...(uses.notApplied ?? []), swap] } : uses
}

// ---------- which styles a ruleset reaches ----------

/** A ruleset reaches a style when every tag of it that is some style's tag is this style's: a turn carries no other style's tag (styles.tagsInStyle). */
function reaches(tags: string[], s: Style, all: Style[]): boolean {
  const styleTags = new Set(all.map((x) => x.tag).filter((t): t is string => !!t))
  return tags.filter((t) => styleTags.has(t)).every((t) => t === s.tag)
}

type Setup = { workflow: string; key: string; pack?: string }
/** Each style with the settings a turn in it reads, the checkpoint of its main video workflow and those of its alternates' video models (each profile's own workflow). */
async function styleSetups(): Promise<{ style: Style; settings: Settings; video: VideoSettings; main?: Setup; alternates: Setup[] }[]> {
  const out: { style: Style; settings: Settings; video: VideoSettings; main?: Setup; alternates: Setup[] }[] = []
  for (const s of styles.list()) {
    const settings = await withStyle(s, () => getSettings())
    const video = videos.cleanVideoSettings(settings.video)
    out.push({
      style: s,
      settings,
      video,
      ...(video.workflow ? { main: { workflow: video.workflow, ...(await checkpointOf(video.workflow)) } } : {}),
      alternates: await Promise.all(Object.values(video.byAlternate).filter((p) => p.workflow).map(async (p) => ({ workflow: p.workflow, ...(await checkpointOf(p.workflow)) })))
    })
  }
  return out
}

/** Whether a checkpoint is one of a style's video models (its video model, an alternate's). */
const ofStyle = (x: { main?: Setup; alternates: Setup[] }, key: string): boolean => x.main?.key === key || x.alternates.some((a) => a.key === key)

// ---------- writes that would swap a model in ----------

/**
 * A ruleset's uses as ruleset_uses or the page would write them, checked before anything is written. A
 * picture model is refused (a style has one picture checkpoint: add-ons are what a ruleset adds). A video
 * workflow is refused when it is of no checkpoint that is a video model of a style the ruleset reaches (its
 * video model or an alternate's: a ruleset's workflow stands in for the profile workflow of its own
 * model, videoFits); when it is of some of them, the answer names the styles where it is not applied. graph: the saved
 * workflow's graph when it is not adopted yet. What is allowed is said in the refusal.
 */
export async function checkUsesWrite(rawTags: unknown, change: { model?: unknown; video?: unknown; pack?: unknown }, graph?: Graph): Promise<{ notes: string[] }> {
  const tags = tagSet(rawTags)
  // what the ruleset holds now: a value sent back as it is (a page saving its other fields) is no new swap, and is kept as it was (not applied)
  const held = rulesets.library().rulesets.find((r) => tagKey(r.tags) === tagKey(tags))?.uses
  const heldModel = typeof change.pack === 'string' && change.pack ? held?.pictureFor?.[change.pack]?.model : held?.model
  if (typeof change.model === 'string' && change.model.trim() && change.model.trim() !== heldModel)
    throw new Error(
      `A ruleset names no picture model (rule isolation): a style has one picture checkpoint, and nothing swaps another in by condition. What a ruleset adds to the pictures of its turns is add-ons: loras (with pack for the pictures of a picture workflow), included when its tags are on the turn. A picture model is a style's own (style_write image.unet; for the default style set_app_settings with style "default"). A model written into a ruleset before stays there and is not applied; model: null takes it away. Nothing was written.`
    )
  const wf = change.video && typeof change.video === 'object' ? String((change.video as { workflow?: unknown }).workflow ?? '').trim() : ''
  if (!wf || (wf === held?.video?.workflow && !graph)) return { notes: [] }
  const all = styles.list()
  const setups = (await styleSetups()).filter((x) => reaches(tags, x.style, all))
  const at = await checkpointOf(wf, graph)
  const fits = setups.filter((x) => ofStyle(x, at.key))
  const models = [...new Map(setups.flatMap((x) => [x.main, ...x.alternates]).filter((m): m is Setup => !!m).map((m) => [m.key, m])).values()]
  if (!fits.length)
    throw new Error(
      `The video workflow ${named(wf, at)} is of another checkpoint than the video models of every style the ruleset ${tagText(tags)} reaches${models.length ? ` (${models.map((m) => `"${m.workflow}"${m.pack ? `, pack ${m.pack}` : ''}`).join('; ')})` : ' (none of them has a video workflow)'}: nothing swaps a model in by condition. What a ruleset may name for its videos is a workflow of one of those packs with the add-ons in its graph (LoRAs), or none; it stands in for the workflow of that model only. A model of its own is a style's (style_write video.workflow, or video.byAlternate.<name>.workflow for an alternate's video model; for the default style set_video with style "default"). Nothing was written.`
    )
  const not = setups.filter((x) => !ofStyle(x, at.key))
  return { notes: not.length ? [`It is applied in the styles ${fits.map((x) => x.style.id).join(', ')} and not in ${not.map((x) => x.style.id).join(', ')}, whose video models are of another checkpoint (or none).`] : [] }
}

/**
 * A write of video settings (Settings' for the default style, a style's own) checked for one model per
 * video: an alternate's profile (its video model in the style) may be of any checkpoint, its own; but a
 * workflow of it for an end picture or for continuing that the write sets, of another checkpoint than the
 * profile's own workflow, is refused in words (one video would be made by two models). One the write does
 * not set (it was there before, or the profile's own workflow moved to another checkpoint) is written and
 * said in a note: it is not used. graphs: saved graphs of workflows this write adopts, by name, so a check
 * needs no adoption first.
 */
export async function checkAlternateWrite(before: VideoSettings, after: VideoSettings, graphs: Record<string, Graph> = {}): Promise<{ notes: string[] }> {
  const notes: string[] = []
  for (const [name, p] of Object.entries(after.byAlternate)) {
    const own = p.workflow
    if (!own) continue
    const ownAt = await checkpointOf(own, graphs[own])
    const refused: string[] = []
    const kept: string[] = []
    for (const slot of ROLE_SLOTS) {
      const wf = p[slot]
      if (!wf) continue
      const at = await checkpointOf(wf, graphs[wf])
      if (at.key === ownAt.key) continue
      if (wf !== before.byAlternate[name]?.[slot]) refused.push(`${SLOT_WORDS[slot]} ${named(wf, at)}`)
      else kept.push(`${SLOT_WORDS[slot]} ${named(wf, at)}`)
    }
    const ownWords = `its own workflow ${named(own, ownAt)}`
    if (refused.length)
      throw new Error(
        `The ${refused.join(' and the ')} of ${altModel(name)} ${refused.length > 1 ? 'are' : 'is'} of another checkpoint than ${ownWords}: one video is made by one model, so that alternate's workflows for each kind of video are of its model (pack_use with slot "${name}" puts a pack's workflows on it together). Give a workflow of that model, or "" for none (then a video of that alternate cannot end on a picture, and its later parts are made by its own workflow from the last frame). Nothing was written.`
      )
    if (kept.length) notes.push(`The ${kept.join(' and the ')} of ${altModel(name)} ${kept.length > 1 ? 'are' : 'is'} of another checkpoint than ${ownWords}: kept, and not used for videos of that alternate until it is a workflow of that model or none.`)
  }
  return { notes }
}

/**
 * A change of a style's video values (style_write, style_create, styles:save) checked as checkAlternateWrite
 * checks Settings': the style's video as a turn reads it before and after, the change put over the values
 * it holds (stylescope.wholeValues, as styles.put writes it). Nothing to check when the change names no
 * video values, or names the default style (whose values are Settings: styles.put refuses them). graphs: as checkAlternateWrite.
 */
export async function checkStyleWrite(change: { id?: unknown; name?: unknown; video?: unknown }, graphs: Record<string, Graph> = {}): Promise<{ notes: string[] }> {
  if (change.video === undefined || change.video === null) return { notes: [] }
  const id = styleId(change.id) || styleId(change.name)
  if (id === DEFAULT_STYLE) return { notes: [] }
  const was = styles.list().find((s) => s.id === id)
  const saved = await savedSettings()
  const video = cleanStyleVideo(change.video, videos.cleanVideoSettings, videos.cleanVideoSettings(DEFAULT_SETTINGS.video)) ?? {}
  const from = was ? { image: was.image, video: was.video } : undefined
  const before = videos.cleanVideoSettings((from ? laidOver(saved, from) : saved).video)
  const after = videos.cleanVideoSettings(laidOver(saved, { image: undefined, video: wholeValues(saved, from, { video }).video }).video)
  return checkAlternateWrite(before, after, graphs)
}

/**
 * A video model picked on the Styles page by its workflow alone (styles:save with video {workflow}, or
 * video {byAlternate: {<name>: {workflow}}} for an alternate's video model): the pack's workflows for an end picture and for
 * continuing come with it (none where the pack has none: those of the model before do not belong to this
 * one) and the numbers kept with the workflow, as pack_use puts a pack on a job, so that each profile is
 * one model's. An alternate's video model picked as '' is none: the video model makes those videos too. Any
 * other change is given back as it came.
 */
export async function withItsRoles<T extends { video?: unknown }>(change: T): Promise<T> {
  const record = (o: unknown): Record<string, unknown> | undefined => (o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : undefined)
  const v = record(change.video)
  if (!v) return change
  const roles = async (workflow: string): Promise<Record<string, unknown>> => {
    if (!workflow) return { workflow: '', endWorkflow: '', extendWorkflow: '' }
    const pack = packs.ofWorkflow(workflow)
    const numbers = (await videos.loadVideoWorkflow(workflow).catch(() => undefined))?.numbers ?? {}
    return {
      ...numbers,
      workflow,
      endWorkflow: pack?.video.endWorkflow ?? '',
      extendWorkflow: pack?.video.extendWorkflow ?? '',
      ...(pack?.video.extendWorkflow && pack.video.extendContext !== undefined ? { extendContext: pack.video.extendContext } : {}),
      ...(pack?.video.extendWorkflow && pack.video.extendOverlap !== undefined ? { extendOverlap: pack.video.extendOverlap } : {})
    }
  }
  const by = record(v.byAlternate)
  const topKeys = Object.keys(v).filter((k) => k !== 'byAlternate')
  const topAlone = topKeys.length === 1 && typeof v.workflow === 'string' && !!v.workflow
  // each alternate picked by its workflow alone
  const alone = Object.entries(by ?? {}).filter(([, p]) => {
    const r = record(p)
    return !!r && Object.keys(r).length === 1 && typeof r.workflow === 'string'
  })
  if (!topAlone && !alone.length) return change
  const out: Record<string, unknown> = { ...v }
  if (topAlone) Object.assign(out, await roles(v.workflow as string))
  if (alone.length) {
    const next: Record<string, unknown> = { ...by }
    for (const [name, p] of alone) next[name] = await roles((p as { workflow: string }).workflow)
    out.byAlternate = next
  }
  return { ...change, video: out }
}

// ---------- what a style is made with, in one answer ----------

/** A style's models: its picture checkpoint, its video model and each alternate's (its profile) with their roles, and per condition what the rulesets add or name. */
export async function modelsOf(raw: unknown): Promise<StyleModels> {
  const style = styles.need(raw === undefined || raw === null || raw === '' ? DEFAULT_STYLE : raw)
  const settings = await withStyle(style, () => getSettings())
  const c = settings.comfy
  const wf = pictures.workflowIn(settings)
  const info = wf ? pictures.pictureInfo(wf) : undefined
  const picturePack = packs.ofPicture(settings)
  const v = videos.cleanVideoSettings(settings.video)
  const mainAt = v.workflow ? await checkpointOf(v.workflow) : undefined
  // each alternate's video model (its profile): the style's own, whatever checkpoint it is of; only its other roles may be of another one, and those are not used
  const notApplied: string[] = []
  const altModels: Record<string, AlternateModel> = {}
  for (const [name, p] of Object.entries(v.byAlternate)) {
    if (!(['workflow', ...ROLE_SLOTS] as const).some((k) => !!p[k])) continue
    const at = p.workflow ? await checkpointOf(p.workflow) : undefined
    const strays = await alternateStrays(v, name)
    const strayOf = (slot: RoleSlot): boolean => strays.some((s) => s.slot === slot)
    altModels[name] = {
      ...(p.workflow ? { workflow: p.workflow } : {}),
      ...(p.endWorkflow ? { endWorkflow: p.endWorkflow } : {}),
      ...(p.extendWorkflow ? { extendWorkflow: p.extendWorkflow } : {}),
      ...(at?.pack ? { pack: at.pack } : {}),
      ...(p.workflow ? { sameModel: !!mainAt && at?.key === mainAt.key } : {}),
      applies: !!p.workflow,
      ...(strays.length ? { notUsed: ROLE_SLOTS.filter(strayOf) } : {}),
      ...(strays.length
        ? { why: `${strays.map((s) => `its ${SLOT_WORDS[s.slot]} "${s.workflow}"`).join(' and ')} ${strays.length > 1 ? 'are' : 'is'} of another model than its own workflow, and not used` }
        : !p.workflow
          ? { why: 'it names no workflow of its own: the video model makes these videos too' }
          : {})
    }
    for (const s of strays) notApplied.push(`the ${SLOT_WORDS[s.slot]} "${s.workflow}"${s.pack ? ` (pack ${s.pack})` : ''} of ${altModel(name)}: another model than its own workflow "${s.own}"${s.ownPack ? ` (pack ${s.ownPack})` : ''}`)
  }
  // each alternate's own picture model, where it has one in this style
  const altPictures: NonNullable<StyleModels['picture']['alternates']> = {}
  for (const [name, p] of Object.entries(c.byAlternate ?? {})) {
    if (!p.workflow?.trim()) continue
    const as = pictureSettingsFor(settings, name)
    const model = pictureCheckpoint(as)
    altPictures[name] = { workflow: p.workflow, ...(packs.ofPicture(as) ? { pack: packs.ofPicture(as)!.id } : {}), model, loras: (p.loras ?? []).map((l) => ({ name: l.name, strength: l.strength })), sameModel: !!model && model === pictureCheckpoint(settings) }
  }
  // the rulesets a turn of the style can open: those whose style tags are this style's
  const all = styles.list()
  const lib = rulesets.library()
  // a ruleset's workflow stands in for the workflow of its own model: the video model's for standard videos, an alternate's for videos of it
  const fits = await videoFits(v.workflow)
  const altFits: [string, Awaited<ReturnType<typeof videoFits>>][] = []
  for (const [name, p] of Object.entries(v.byAlternate)) if (p.workflow) altFits.push([name, await videoFits(p.workflow)])
  const own = pictureCheckpoint(settings)
  const byCondition: StyleCondition[] = []
  for (const r of lib.rulesets as Ruleset[]) {
    if (!r.uses || !reaches(r.tags, style, all)) continue
    const u = r.uses
    const pic = wf ? u.pictureFor?.[picturePack?.id ?? ''] : { model: u.model, loras: u.loras }
    const row: StyleCondition = { tags: [...r.tags] }
    if (pic?.loras?.length) {
      row.loras = pic.loras.map((l) => ({ name: l.name, strength: l.strength }))
      row.lorasApply = !info || info.addOns
    }
    if (pic?.model && pic.model !== own) {
      row.model = { name: pic.model, applies: false, why: `a style has one picture checkpoint (${own || 'the one its workflow loads'})` }
      notApplied.push(`the picture model ${pic.model} of the ruleset ${tagText(r.tags)}`)
    }
    if (u.video?.workflow) {
      // the profiles it is for: the standard one, and each alternate's of its checkpoint
      const forAll = [...(v.workflow ? ['standard'] : []), ...altFits.map(([name]) => name)]
      const forThese = [...(fits.fits(u.video.workflow) ? ['standard'] : []), ...altFits.filter(([, f]) => f.fits(u.video!.workflow)).map(([name]) => name)]
      const ok = forThese.length > 0
      const pack = packs.ofWorkflow(u.video.workflow)?.id
      row.video = {
        workflow: u.video.workflow,
        ...(pack ? { pack } : {}),
        applies: ok,
        ...(ok && forThese.length < forAll.length ? { of: forThese } : {}),
        ...(ok ? {} : { why: forAll.length ? `another checkpoint than the style's video models` : 'the style has no video workflow of its own' })
      }
      if (!ok) notApplied.push(`the video workflow "${u.video.workflow}" of the ruleset ${tagText(r.tags)}`)
    }
    if (row.loras || row.model || row.video) byCondition.push(row)
  }
  return {
    picture: { workflow: wf, ...(picturePack ? { pack: picturePack.id } : {}), model: own, loras: (c.loras ?? []).map((l) => ({ name: l.name, strength: l.strength })), ...(Object.keys(altPictures).length ? { alternates: altPictures } : {}) },
    video: {
      workflow: v.workflow,
      ...(mainAt?.pack ? { pack: mainAt.pack } : {}),
      ...(v.endWorkflow ? { endWorkflow: v.endWorkflow } : {}),
      ...(v.extendWorkflow ? { extendWorkflow: v.extendWorkflow } : {}),
      ...(Object.keys(altModels).length ? { alternates: altModels } : {})
    },
    byCondition,
    notApplied
  }
}

// ---------- what is kept and not applied any more (the go-live's read) ----------

/**
 * Everything in the library that would swap a model in by condition and is no longer applied, by kind:
 * counts and ids (style ids, tag sets, workflow and pack names), never a text. And the chats that stop
 * carrying Settings' default chat tags (in a style other than the default one, with no tags of their own).
 */
export async function notApplied(): Promise<NotAppliedReport> {
  const all = styles.list()
  const setups = await styleSetups()
  const lib = rulesets.library()
  const report: NotAppliedReport = { pictureModels: { count: 0, items: [] }, videoWorkflows: { count: 0, items: [] }, alternateProfiles: { count: 0, items: [] }, chatsWithoutDefaultTags: { count: 0, defaultTags: 0 } }
  for (const r of lib.rulesets) {
    const u = r.uses
    if (!u) continue
    const reached = setups.filter((x) => reaches(r.tags, x.style, all))
    // a plain model (from before picture packs: applied to no picture workflow's pictures), and one per picture pack
    const models: { kind: string; model: string; pack?: string }[] = [...(u.model ? [{ kind: 'model', model: u.model }] : []), ...Object.entries(u.pictureFor ?? {}).flatMap(([pack, p]) => (p.model ? [{ kind: `pictureFor:${pack}`, model: p.model, pack }] : []))]
    for (const m of models) {
      const styleIds = reached.filter((x) => (m.pack ? packs.ofPicture(x.settings)?.id === m.pack : !pictures.workflowIn(x.settings)) && pictureCheckpoint(x.settings) !== m.model).map((x) => x.style.id)
      report.pictureModels.items.push({ tags: tagKey(r.tags), kind: m.kind, styles: styleIds })
    }
    const wf = u.video?.workflow
    if (wf) {
      const at = await checkpointOf(wf)
      const notIn = reached.filter((x) => !ofStyle(x, at.key)).map((x) => x.style.id)
      if (notIn.length) report.videoWorkflows.items.push({ tags: tagKey(r.tags), workflow: wf, ...(at.pack ? { pack: at.pack } : {}), notAppliedIn: notIn, appliedIn: reached.filter((x) => ofStyle(x, at.key)).map((x) => x.style.id) })
    }
  }
  report.pictureModels.count = report.pictureModels.items.length
  report.videoWorkflows.count = report.videoWorkflows.items.length
  // an alternate's profile is its own video model in the style, of any checkpoint: only its workflows for an end picture or continuing of another model are not used
  for (const x of setups)
    for (const name of Object.keys(x.video.byAlternate)) {
      const strays = await alternateStrays(x.video, name)
      if (strays.length) report.alternateProfiles.items.push({ id: x.style.id, alternate: name, slots: strays.map((s) => s.slot), ...(strays[0].pack ? { pack: strays[0].pack } : {}), ...(strays[0].ownPack ? { mainPack: strays[0].ownPack } : {}) })
    }
  report.alternateProfiles.count = report.alternateProfiles.items.length
  // the chats that no longer carry Settings' default tags: in another style than the default one, with none of their own
  const saved = await savedSettings()
  report.chatsWithoutDefaultTags.defaultTags = (saved.chatTags ?? []).length
  if (report.chatsWithoutDefaultTags.defaultTags) {
    const cards = new Map((await listCharacters()).map((c) => [c.id, c.style]))
    for (const x of await listChats()) {
      const chat = await getChat(x.id).catch(() => undefined)
      if (!chat || chat.tags !== undefined) continue
      if (styleIdFor(all, [chat.style, cards.get(chat.characterId), saved.style]) !== DEFAULT_STYLE) report.chatsWithoutDefaultTags.count++
    }
  }
  return report
}
