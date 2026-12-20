import { createHash } from 'node:crypto'
import { isModelPart, RULESET_PARTS, tagKey, type RulesetPart } from '../shared/rulesets'
import { familyOfKey, inputOf, PACK_INPUTS, textKey } from '../shared/packs'
import { TURN_STAGES, type TrialRender, type TurnStage } from '../shared/lab'
import { highLengthOf, MAX_VIDEO_PARTS, TURN_KINDS, turnKindOf, type Aspect, type DirectorOutput, type LoraUse, type SceneImage, type Swipe, type TurnKind, type VideoNumbers, type VideoQuality, type VideoShots } from '../shared/types'
import * as comfy from '../server/comfy'
import * as pipeline from '../server/pipeline'
import * as rules from '../server/rules'
import * as rulesets from '../server/rulesets'
import * as packs from '../server/packs'
import * as videos from '../server/video'
import * as pictures from '../server/pictures'
import * as sounds from '../server/sound'
import { getCharacter, getChat, getSettings } from '../server/store'
import { withTrialInputs, type DeepPartial, type TrialInputs, type TrialRulesetText } from '../server/trialinputs'
import { withStyle } from '../server/stylescope'
import type { Style } from '../shared/styles'
import type { Chat, Settings, TurnGuide } from '../shared/types'
import * as graphs from './graph'
import type { Graph } from './graph'

/**
 * The stages of a lab trial (docs/trial-tool.md): the steps of a turn in the order they are made, which
 * input (a `what` of a change) belongs to which of them, and how each is made through pipeline.ts.
 *
 * What the app holds equal lives here too, as prints. Every stage result a trial needs has a print:
 * what the stage is given (the changes that bear on it, its own result's edit), the print of the
 * stage it is made from, and the run. Two variants that need a result of the same print share it, and
 * it is made once. From the prints follow the three rules:
 * - before the earliest change nothing is made again: those stages are the record of the turn (the
 *   chat's reply as it is, or the turn the session kept), and their print is the record's text;
 * - a stage result is made once per print, so run r of every variant shares what it has in common;
 * - renders follow a change, and written texts stay: a written stage after a rendered one that a
 *   change made again is the baseline's result for the same run (kept), unless a change bears on it,
 *   it is what the trial makes, or `rewrite` lists it.
 *
 * The plan (trial.ts) and the runner know no stage by name. A stage is made by its maker
 * (registerStage): this file registers every stage of a turn, the video, its sound and the voice
 * included, and a saved workflow's output as the stage it puts out (a base of { workflow, values }).
 * A rendered stage's maker hands the trial's render line (StageHost.render) a thunk that settles its
 * work when its turn has come (a picture's job, a video's job with its prompts and picture, a filled
 * graph, a voice's job); the line runs one at a time in the order that loads each model once, and
 * the thunk runs in the maker's own context (the variant's trial inputs, its metering).
 */

// ---------- the ladder ----------

/** Where a stage stands in the line: earlier stages are made first. */
export const orderOf = (s: TurnStage): number => TURN_STAGES.indexOf(s)
const before = (a: TurnStage, b: TurnStage): boolean => orderOf(a) < orderOf(b)

/** What each stage is made from: the line is one chain (the voice hangs off the reply). */
export const MADE_FROM: Record<TurnStage, TurnStage | undefined> = {
  reply: undefined,
  direction: 'reply',
  caption: 'direction',
  picture: 'caption',
  motion_prompt: 'picture',
  video: 'motion_prompt',
  sound: 'video',
  voice: 'reply'
}

/** A text model writes it; the others ComfyUI renders. */
export const WRITTEN: readonly TurnStage[] = ['reply', 'direction', 'caption', 'motion_prompt']
export const isWritten = (s: TurnStage): boolean => WRITTEN.includes(s)

/** The stages from the start of the line up to make: for the voice, the reply and the voice. */
export const ladderTo = (make: TurnStage): TurnStage[] => (make === 'voice' ? ['reply', 'voice'] : TURN_STAGES.filter((s) => s !== 'voice' && !before(make, s)))
/** A stage is made on the way to make. */
export const inLine = (make: TurnStage, s: TurnStage): boolean => ladderTo(make).includes(s)

// ---------- a change ----------

/** One change of a trial as the plan read it (trial.ts): serializable, kept with the trial. */
export interface Change {
  /** Its name in the call: a variant is a list of names. A value of a sweep is named "name=value". */
  name: string
  what: string
  find?: string
  put?: string
  text?: string
  to?: unknown
  /** What the plan made of it: the whole text after the change, the value checked, and where find found its words. */
  resolved?: { text?: string; value?: unknown; edit?: EditView }
}

/** Where find found its words, as the answer shows it: the place before and after, and how often. */
export interface EditView {
  in: string
  count: number
  before: string
  after: string
}

/** What a variant is given that is not a model's wording or a setting: the values a stage hands to pipeline.ts. */
export interface StageValues {
  sentAs?: TurnKind
  quality?: VideoQuality
  tags?: string[]
  shots?: VideoShots
  camera?: string
  happens?: string
  line?: string
  /** The owner's message in other words. */
  said?: string
  /** How the picture is rendered: what a variant changes of it (the render settings, as a replay takes them). */
  render?: RenderValues
  /** How the video is made: what a variant changes of it (as chat_video takes them). */
  video?: VideoValues
  /** The sound prompt of the video's sound, in place of the written one. */
  soundPrompt?: string
  /** A sound workflow (a saved one, or one adopted for videos) in place of the one set. */
  sound?: string
  /** A voice workflow (a saved one, or one adopted for voices) in place of the one set. */
  voice?: string
}

/** The video values a variant changes. What it leaves out is what the app makes the video with now (the profile, the quality). */
export interface VideoValues {
  /** A saved workflow of the lab or an adopted video workflow, in place of the one that would run. */
  workflow?: string
  extendWorkflow?: string
  numbers?: Partial<Pick<VideoNumbers, 'fps' | 'seconds' | 'megapixels' | 'frameStep' | 'sizeStep'>>
  parts?: number
  /** A session picture the video ends on (the profile's end workflow, or the workflow named). */
  end?: string
}

/** The render settings a variant changes. What it leaves out is the picture's on record, or what the app renders with. */
export interface RenderValues {
  negative?: string
  references?: 'same' | 'none'
  unet?: string
  loras?: LoraUse[]
  steps?: number
  cfg?: number
  sampler?: string
  scheduler?: string
  width?: number
  height?: number
  aspect?: Aspect
  /** A saved workflow's placeholders ({ workflow } base: value:<placeholder>). */
  values?: Record<string, unknown>
  /** Single inputs of its graph ("<node id>.<input>": graph:<node id>.<input>). */
  set?: Record<string, unknown>
}


/** What the calls of one stage of one variant are given. */
export interface StageInputs {
  trial: Omit<TrialInputs, 'label'>
  values: StageValues
}

/** What the plan knows of a variant while it reads a `what`. */
export interface VariantView {
  /** The caption has a writer of its own (a caption model): with none, the director writes it in its own call. */
  separate: boolean
  /** The base settings have one: a change of the caption model that changes this changes the director's call too. */
  separateSet: boolean
  /** The stage whose graph graph:<node>.<input> changes: a saved workflow's output, or for a turn the video. */
  graphStage?: TurnStage
}

/** A `what`: which input it is, the stages it bears on, and how a change of it reaches their calls. */
export interface WhatSpec {
  /** As it is written in a call: "caption", "rule:<block id>", "ruleset:<tags>.<part>". */
  what: string
  kind: 'text' | 'value'
  /** The stages whose input it is. Stages after make are left out by the plan. */
  reads(v: VariantView): TurnStage[]
  /** A text that is a stage's own result (reply, caption, motion_prompt): that stage. Its edit is the stage's result, and the stages after it are made from it. */
  owns?: TurnStage
  /** Why a trial with it cannot be made yet, when it cannot. */
  notBuilt?: string
  /** The text before the change, for find and put. undefined: the base has none. */
  textOf?(base: BaseRecord): string | undefined
  /** What the base has of a value now: a change to the same is no change. */
  current?(base: BaseRecord): Promise<unknown>
  /** A value as the call gave it, checked; throws in words. */
  value?(to: unknown, host: PlanHost): Promise<unknown>
  /** A text: checked as the stage will take it (a rule block's @ lines); throws in words. */
  checkText?(text: string): void
  /** Lays the change over what a stage's calls are given. */
  apply?(into: StageInputs, change: Change): void
}

/** What the plan needs of the lab around it. */
export interface PlanHost {
  /** A model id the app can call, or a refusal in words. */
  knownModel(id: string): Promise<string>
  /** What this ComfyUI has to render with: its diffusion models, add-ons, samplers and schedulers. Throws in words when ComfyUI does not answer. */
  comfyLists(): Promise<{ unet: string[]; loras: string[]; samplers: string[]; schedulers: string[] }>
  /** A picture of the session by its id (an end picture), or a refusal in words. */
  sessionImage(id: string): Promise<string>
}

const RULE_PREFIX = 'rule:'
const RULESET_PREFIX = 'ruleset:'

/** Which stage reads a part of a ruleset. */
const PART_STAGE: Record<RulesetPart, TurnStage> = { writer: 'reply', picture: 'direction', account: 'direction', camera: 'direction', video: 'motion_prompt', line: 'motion_prompt', caption: 'caption', director: 'direction' }

/** Without a caption writer of its own the caption is written in the director's call. */
export const folded = (s: TurnStage, v: VariantView): TurnStage => (s === 'caption' && !v.separate ? 'direction' : s)

const settingsPatch = (into: StageInputs, patch: DeepPartial<Settings>): void => {
  const was = into.trial.settings ?? {}
  into.trial.settings = { ...was, openrouter: { ...was.openrouter, ...patch.openrouter } }
}

const asText = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

const renderPatch = (into: StageInputs, patch: RenderValues): void => void (into.values.render = { ...into.values.render, ...patch })

/** A choice of a few words: refused in words when it is none of them. */
const choice =
  <T extends string>(name: string, options: readonly T[]) =>
  async (to: unknown): Promise<T> => {
    const said = String(to ?? '')
      .trim()
      .toLowerCase()
    const found = options.find((o) => o === said)
    if (!found) throw new Error(`${name} is "${String(to)}", which is none of its choices (${options.join(', ')}).`)
    return found
  }

const textWhat = (what: string, stage: TurnStage, textOf: (b: BaseRecord) => string | undefined, o: Partial<WhatSpec> = {}): WhatSpec => ({ what, kind: 'text', reads: () => [stage], textOf, ...o })

const WHATS = new Map<string, WhatSpec>()

/** Adds a `what` (a later build: the inputs of a picture, a video, a sound). */
export function registerWhat(spec: WhatSpec): void {
  WHATS.set(spec.what, spec)
}

// the texts
registerWhat(textWhat('message', 'reply', (b) => b.said, { apply: (into, c) => (into.values.said = c.resolved?.text) }))
registerWhat({ what: 'reply', kind: 'text', reads: () => [], owns: 'reply', textOf: (b) => b.texts.reply })
registerWhat({ what: 'caption', kind: 'text', reads: () => [], owns: 'caption', textOf: (b) => b.texts.caption })
registerWhat({ what: 'motion_prompt', kind: 'text', reads: () => [], owns: 'motion_prompt', textOf: (b) => b.texts.motion_prompt })
registerWhat(textWhat('line', 'motion_prompt', (b) => b.line, { apply: (into, c) => (into.values.line = c.resolved?.text ?? '') }))
registerWhat(textWhat('negative', 'picture', (b) => b.negative, { apply: (into, c) => renderPatch(into, { negative: c.resolved?.text ?? '' }) }))
// the prompt of a prompt on its own is its caption (and a chat's caption is its picture's prompt)
registerWhat({ what: 'prompt', kind: 'text', reads: () => [], owns: 'caption', textOf: (b) => b.texts.caption })
registerWhat(textWhat('sound_prompt', 'sound', (b) => b.turn?.swipe.image?.video?.sound?.prompt, { apply: (into, c) => (into.values.soundPrompt = c.resolved?.text ?? '') }))

// the values a turn's text models are given
const modelPatch = (key: 'writerModel' | 'directorModel' | 'imagePromptModel', thinking: 'writerThinking' | 'directorThinking' | 'captionThinking') => (into: StageInputs, c: Change) =>
  // a model that is tried thinks as it does by default: the job's Thinking choice was made for the model that is set (as chat_rerun tries one)
  settingsPatch(into, { openrouter: { [key]: c.resolved?.value as string, [thinking]: 'default' } })
registerWhat({ what: 'writer', kind: 'value', reads: () => ['reply'], value: async (to, h) => h.knownModel(String(to ?? '').trim()), current: async () => (await getSettings()).openrouter.writerModel, apply: modelPatch('writerModel', 'writerThinking') })
registerWhat({ what: 'director', kind: 'value', reads: () => ['direction', 'motion_prompt'], value: async (to, h) => h.knownModel(String(to ?? '').trim()), current: async () => (await getSettings()).openrouter.directorModel, apply: modelPatch('directorModel', 'directorThinking') })
registerWhat({
  what: 'caption_model',
  kind: 'value',
  // a caption writer where there was none (or none where there was one) changes the director's own call: it writes a brief or the caption
  reads: (v) => (v.separate === v.separateSet ? ['caption', 'motion_prompt'] : ['direction', 'caption', 'motion_prompt']),
  value: async (to, h) => {
    const said = String(to ?? '').trim()
    return ['', 'none', 'director'].includes(said.toLowerCase()) ? '' : h.knownModel(said)
  },
  current: async () => (await getSettings()).openrouter.imagePromptModel?.trim() ?? '',
  apply: modelPatch('imagePromptModel', 'captionThinking')
})
registerWhat({ what: 'sent_as', kind: 'value', reads: () => ['reply', 'direction', 'caption'], value: choice('sent_as', TURN_KINDS), current: async (b) => (b.turn ? turnKindOf(b.turn.swipe) : undefined), apply: (into, c) => (into.values.sentAs = c.resolved?.value as TurnKind) })
registerWhat({
  what: 'quality',
  kind: 'value',
  // high quality is a length: the reply and its direction are written for it, and so are the motion prompt and the line, and the video is that long
  reads: () => ['reply', 'direction', 'caption', 'motion_prompt', 'video'],
  value: async (to) => {
    const q = await choice('quality', ['standard', 'high'] as const)(to)
    if (q === 'high' && highLengthOf(videos.cleanVideoSettings((await getSettings()).video)) <= 1) throw new Error('quality is high, and high quality is switched off: its length in Settings → Video ("High quality") is 1, that of a standard video.')
    return q
  },
  current: async (b) => (b.turn ? (b.turn.swipe.videoQuality ?? 'standard') : undefined),
  apply: (into, c) => (into.values.quality = c.resolved?.value as VideoQuality)
})
registerWhat({
  what: 'tags',
  kind: 'value',
  // the caption writer and the motion prompt's writer take tags in place of the turn's (as chat_recaption and chat_video do); without a caption writer the director's caption is not written by them; the video goes by them for the workflow a ruleset names
  reads: (v) => (v.separate ? ['caption', 'motion_prompt', 'video'] : ['motion_prompt', 'video']),
  value: async (to) => rulesets.checkTags(to, 12),
  apply: (into, c) => (into.values.tags = c.resolved?.value as string[])
})
registerWhat({ what: 'shots', kind: 'value', reads: () => ['motion_prompt'], value: choice('shots', ['take', 'cuts'] as const), apply: (into, c) => (into.values.shots = c.resolved?.value as VideoShots) })
registerWhat({
  what: 'camera',
  kind: 'value',
  reads: () => ['motion_prompt'],
  value: async (to) => {
    const t = asText(to)
    if (!t) throw new Error('camera is empty: it is "still", or the camera\'s one move in a sentence.')
    return t
  },
  apply: (into, c) => (into.values.camera = c.resolved?.value as string)
})
registerWhat({
  what: 'happens',
  kind: 'value',
  reads: () => ['motion_prompt'],
  value: async (to) => {
    const t = asText(to)
    if (!t) throw new Error('happens is empty: it is what happens in the video, in a sentence or two.')
    return t
  },
  apply: (into, c) => (into.values.happens = c.resolved?.value as string)
})

// the values of the picture's render: each checked against what this ComfyUI has, and what the base renders with now (current) is no change
const anyValue = async (to: unknown): Promise<unknown> => to
const ASPECT_NAMES = Object.keys(comfy.ASPECTS) as Aspect[]
/** What the base's picture renders with: its record's sampler settings as the workflow takes them, or the app's for a picture it has not got. */
const baseSampling = async (b: BaseRecord): Promise<{ steps?: number; cfg?: number; sampler?: string; scheduler?: string }> => comfy.samplingOf(await getSettings(), await baseJob(b))
const named = (what: string, list: 'unet' | 'samplers' | 'schedulers') => async (to: unknown, h: PlanHost): Promise<string> => {
  const name = asText(to)
  if (!name) throw new Error(`${what} is empty: it is a name of this ComfyUI's.`)
  return pickName(name, (await h.comfyLists())[list], what)
}
const numberIn = (what: string, min: number, max: number, whole: boolean) => async (to: unknown): Promise<number> => {
  const n = typeof to === 'number' ? to : typeof to === 'string' && to.trim() ? Number(to) : NaN
  if (!Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n))) throw new Error(`${what} is ${JSON.stringify(to)}: it is a ${whole ? 'whole ' : ''}number from ${min} to ${max}.`)
  return n
}
/** A side of the picture: ComfyUI's picture models take sizes in steps of 16, so a size is rounded to them. */
const side = (what: string) => async (to: unknown): Promise<number> => Math.max(256, Math.round((await numberIn(what, 256, 4096, false)(to)) / 16) * 16)

registerWhat({
  what: 'references',
  kind: 'value',
  reads: () => ['picture'],
  value: choice('references', ['same', 'none'] as const),
  current: async (b) => (b.kind === 'prompt' ? 'none' : b.image ? (b.image.mode === 'i2i' ? 'same' : 'none') : 'same'),
  apply: (into, c) => renderPatch(into, { references: c.resolved?.value as 'same' | 'none' })
})
registerWhat({ what: 'unet', kind: 'value', reads: () => ['picture'], value: named('diffusion model (unet)', 'unet'), current: async (b) => (await baseJob(b)).unet, apply: (into, c) => renderPatch(into, { unet: c.resolved?.value as string }) })
registerWhat({
  what: 'loras',
  kind: 'value',
  reads: () => ['picture'],
  value: async (to, h) => lorasOf(to, (await h.comfyLists()).loras),
  current: async (b) => ((await baseJob(b)).loras ?? []).filter((l) => l.strength),
  apply: (into, c) => renderPatch(into, { loras: c.resolved?.value as LoraUse[] })
})
registerWhat({ what: 'steps', kind: 'value', reads: () => ['picture'], value: numberIn('steps', 1, 200, true), current: async (b) => (await baseSampling(b)).steps, apply: (into, c) => renderPatch(into, { steps: c.resolved?.value as number }) })
registerWhat({ what: 'cfg', kind: 'value', reads: () => ['picture'], value: numberIn('cfg', 0, 30, false), current: async (b) => (await baseSampling(b)).cfg, apply: (into, c) => renderPatch(into, { cfg: c.resolved?.value as number }) })
registerWhat({ what: 'sampler', kind: 'value', reads: () => ['picture'], value: named('sampler', 'samplers'), current: async (b) => (await baseSampling(b)).sampler, apply: (into, c) => renderPatch(into, { sampler: c.resolved?.value as string }) })
registerWhat({ what: 'scheduler', kind: 'value', reads: () => ['picture'], value: named('scheduler', 'schedulers'), current: async (b) => (await baseSampling(b)).scheduler, apply: (into, c) => renderPatch(into, { scheduler: c.resolved?.value as string }) })
/**
 * The picture workflow a variant's picture is made with (styles, slice 2): an adopted picture workflow,
 * or a saved one of the lab tried as it is saved (nothing is adopted). The values kept with it are the
 * ones the picture is made with, the trial's own changes laid over them. A workflow that takes a
 * reference picture ({{reference}}) makes the pictures that are built on one; one that takes none, the
 * pictures made from their caption.
 */
/** The graphs of saved workflows a picture_workflow change names, as read when the change was checked: apply hands them to the variant's calls. */
const triedPictureGraphs = new Map<string, { description: string; graph: Graph }>()
/** A picture_workflow change's value: the workflow's name; refused in words when it is none. */
export async function pictureWorkflowNamed(to: unknown): Promise<string> {
  const name = asText(to)
  if (!name) throw new Error('picture_workflow is empty: it is the name of a picture workflow (a saved one, or one the app has adopted).')
  const saved = await graphs.loadWorkflow(name).catch(() => undefined)
  if (saved) {
    try {
      pictures.checkPictureWorkflow(saved.graph)
    } catch (e) {
      throw new Error(`the saved workflow "${name}" cannot make a picture of the app's: ${(e as Error).message}`)
    }
    triedPictureGraphs.set(name, { description: saved.description, graph: saved.graph })
    return name
  }
  triedPictureGraphs.delete(name)
  if (pictures.pictureInfo(name)) return name
  const have = pictures.listPictureWorkflows().map((w) => w.name)
  throw new Error(`there is no saved workflow and no adopted picture workflow named "${name}". workflows lists the saved ones${have.length ? `; the adopted picture workflows: ${have.join(', ')}` : '; no picture workflow is adopted'}.`)
}
/** The graph a picture_workflow value runs: a saved one tried, or the adopted one. */
export function pictureGraphOf(name: string): Graph | undefined {
  if (!name) return undefined
  return triedPictureGraphs.get(name)?.graph ?? (pictures.pictureInfo(name) ? pictures.loadPictureWorkflow(name).graph : undefined)
}
registerWhat({
  what: 'picture_workflow',
  kind: 'value',
  reads: () => ['picture'],
  value: pictureWorkflowNamed,
  current: async () => (await getSettings()).comfy.workflow ?? '',
  apply: (into, c) => {
    const name = c.resolved?.value as string
    const was = into.trial.settings ?? {}
    const graph = pictureGraphOf(name)
    const slot = graph && graphs.placeholdersOf(graph).includes('reference') ? { referenceWorkflow: name } : { workflow: name }
    into.trial.settings = { ...was, comfy: { ...was.comfy, ...slot } }
    const tried = name ? triedPictureGraphs.get(name) : undefined
    if (tried) into.trial.pictureWorkflows = { ...into.trial.pictureWorkflows, [name]: tried }
  }
})
registerWhat({ what: 'width', kind: 'value', reads: () => ['picture'], value: side('width'), current: async (b) => (await baseJob(b)).width, apply: (into, c) => renderPatch(into, { width: c.resolved?.value as number }) })
registerWhat({ what: 'height', kind: 'value', reads: () => ['picture'], value: side('height'), current: async (b) => (await baseJob(b)).height, apply: (into, c) => renderPatch(into, { height: c.resolved?.value as number }) })
registerWhat({
  what: 'aspect',
  kind: 'value',
  reads: () => ['picture'],
  value: choice('aspect', ASPECT_NAMES),
  // the aspect whose shape the base picture has (its size is width and height: an aspect is a shape at the image size of Settings)
  current: async (b) => {
    const settings = await getSettings()
    const j = await baseJob(b)
    return ASPECT_NAMES.find((a) => {
      const [w, h] = comfy.sizeOf(settings, a)
      return Math.abs(w / h - j.width / j.height) < 0.02
    })
  },
  apply: (into, c) => renderPatch(into, { aspect: c.resolved?.value as Aspect })
})
// the values of the video, as chat_video takes them: each checked, and what the video would be made with now is no change
/** The picture a video of the base is made of, as far as its size and alternate go: the one on record, or the one the app would render. */
async function pictureFacts(b: BaseRecord): Promise<Pick<SceneImage, 'width' | 'height' | 'alternate'>> {
  if (b.image) return b.image
  const j = await baseJob(b)
  return { width: j.width, height: j.height, alternate: b.turn?.swipe.director?.image.alternate }
}
/** What a new video of the base would be made with now (the profile of Settings, the quality on record). */
export const videoNowOf = async (b: BaseRecord): Promise<Awaited<ReturnType<typeof pipeline.videoNow>> | undefined> =>
  b.turn ? pipeline.videoNow(b.turn.swipe, await pictureFacts(b), { quality: b.turn.swipe.videoQuality === 'high' ? 'high' : undefined }) : undefined

/** A saved workflow of the lab (its graph is run in place of an adopted one), or an adopted workflow of the kind: its name, or a refusal in words. */
async function workflowNamed(to: unknown, what: string, kind: 'video' | 'extension' | 'sound' | 'voice'): Promise<string> {
  const name = asText(to)
  if (!name) throw new Error(`${what} is empty: it is the name of a saved workflow (workflows lists them) or of one the app has adopted.`)
  const saved = await graphs.loadWorkflow(name).catch(() => undefined)
  const wants = (g: Graph): string | undefined => {
    const continues = graphs.placeholdersOf(g).includes('previous')
    if (kind === 'extension' && !continues) return `"${name}" has no {{previous}} placeholder, so it is not given the video it is to continue: an extension workflow loads the part before with LoadVideo, file "{{previous}}".`
    if (kind === 'video' && continues) return `"${name}" continues a video ({{previous}}): it cannot start one. Give it as extend_workflow.`
    return undefined
  }
  if (saved) {
    try {
      if (kind === 'sound' || kind === 'voice') sounds.checkSoundWorkflow(saved.graph, kind === 'sound' ? 'video' : 'voice')
      else videos.checkVideoWorkflow(saved.graph)
    } catch (e) {
      throw new Error(`the saved workflow "${name}" cannot run as a ${kind === 'extension' ? 'video' : kind} workflow: ${(e as Error).message}`)
    }
    const no = wants(saved.graph)
    if (no) throw new Error(no)
    return name
  }
  if (kind === 'sound' || kind === 'voice') {
    if (await sounds.loadSoundWorkflow(name, kind === 'sound' ? 'video' : 'voice').then(() => true, () => false)) return name
    throw new Error(`there is no saved workflow and no adopted ${kind} workflow named "${name}". workflows lists the saved ones.`)
  }
  const adopted = await videos.loadVideoWorkflow(name).catch(() => undefined)
  if (!adopted) throw new Error(`there is no saved workflow and no adopted video workflow named "${name}". workflows lists the saved ones.`)
  const no = wants(adopted.graph)
  if (no) throw new Error(no)
  return name
}
const videoPatch = (into: StageInputs, patch: VideoValues): void => void (into.values.video = { ...into.values.video, ...patch, numbers: { ...into.values.video?.numbers, ...patch.numbers } })
type NumberKey = keyof NonNullable<VideoValues['numbers']>
const videoNumber = (what: string, key: NumberKey, min: number, max: number, whole: boolean): WhatSpec => ({
  what,
  kind: 'value',
  // the length is what the motion prompt and the line are written for; the others are how the clip is sampled
  reads: () => (key === 'seconds' ? ['motion_prompt', 'video'] : ['video']),
  value: numberIn(what, min, max, whole),
  current: async (b) => (await videoNowOf(b))?.profile[key],
  apply: (into, c) => videoPatch(into, { numbers: { [key]: c.resolved?.value as number } })
})
registerWhat({
  what: 'workflow',
  kind: 'value',
  // another workflow with the same prompt: the motion prompt stays the baseline's unless rewrite lists it (then it is written for this workflow)
  reads: () => ['video'],
  value: (to) => workflowNamed(to, 'workflow', 'video'),
  current: async (b) => {
    const now = await videoNowOf(b)
    return now && !now.rulesets ? now.workflow : undefined
  },
  apply: (into, c) => videoPatch(into, { workflow: c.resolved?.value as string })
})
registerWhat({ what: 'extend_workflow', kind: 'value', reads: () => ['video'], value: (to) => workflowNamed(to, 'extend_workflow', 'extension'), current: async (b) => (await videoNowOf(b))?.extendWorkflow, apply: (into, c) => videoPatch(into, { extendWorkflow: c.resolved?.value as string }) })
registerWhat(videoNumber('fps', 'fps', 1, 60, false))
registerWhat(videoNumber('seconds', 'seconds', 0.5, 30, false))
registerWhat(videoNumber('megapixels', 'megapixels', 0.05, 4, false))
registerWhat(videoNumber('frame_step', 'frameStep', 1, 32, true))
registerWhat(videoNumber('size_step', 'sizeStep', 1, 128, true))
registerWhat({
  what: 'parts',
  kind: 'value',
  // a video in parts has a prompt per part
  reads: () => ['motion_prompt', 'video'],
  value: numberIn('parts', 1, MAX_VIDEO_PARTS, true),
  current: async (b) => (await videoNowOf(b))?.parts,
  apply: (into, c) => videoPatch(into, { parts: c.resolved?.value as number })
})
registerWhat({
  what: 'end_image',
  kind: 'value',
  // a video that ends on a picture is one part, made by the end workflow, and its prompt is written for that
  reads: () => ['motion_prompt', 'video'],
  value: async (to, h) => h.sessionImage(String(to ?? '').trim().toLowerCase()),
  apply: (into, c) => videoPatch(into, { end: c.resolved?.value as string })
})
registerWhat({
  what: 'sound',
  kind: 'value',
  reads: () => ['sound'],
  value: (to) => workflowNamed(to, 'sound', 'sound'),
  current: async () => sounds.cleanSoundSettings((await getSettings()).sound).video.workflow || undefined,
  apply: (into, c) => (into.values.sound = c.resolved?.value as string)
})
registerWhat({
  what: 'voice',
  kind: 'value',
  reads: () => ['voice'],
  value: (to) => workflowNamed(to, 'voice', 'voice'),
  current: async () => sounds.cleanSoundSettings((await getSettings()).sound).voice.workflow || undefined,
  apply: (into, c) => (into.values.voice = c.resolved?.value as string)
})

/** The `what`s a call can name, for an answer that lists them. */
export const whatNames = (): string[] => [
  ...WHATS.keys(),
  'rule:<block id>',
  'rule:<block id>@<pack id>',
  'rule:<block id>@family:<family id>',
  'ruleset:<tags joined by +>.<part>',
  'ruleset:<tags>.video@<pack id>',
  'ruleset:<tags>.caption@<pack id>',
  'ruleset:<tags>.<video or caption>@family:<family id>',
  'graph:<node id>.<input>',
  'value:<placeholder>'
]

export const GRAPH_PREFIX = 'graph:'
export const VALUE_PREFIX = 'value:'

/** A `what` as a call wrote it: its spec, or a refusal in words. */
export function whatOf(raw: string): WhatSpec {
  const what = raw.trim()
  const plain = WHATS.get(what.toLowerCase())
  if (plain) return plain
  if (what.toLowerCase().startsWith(RULE_PREFIX)) return ruleWhat(what.slice(RULE_PREFIX.length).trim())
  if (what.toLowerCase().startsWith(RULESET_PREFIX)) return rulesetWhat(what.slice(RULESET_PREFIX.length).trim())
  if (what.toLowerCase().startsWith(GRAPH_PREFIX)) {
    const key = what.slice(GRAPH_PREFIX.length).trim()
    const dot = key.indexOf('.')
    if (dot < 1 || dot === key.length - 1) throw new Error(`"${what}" names no input of a node: it is written graph:<node id>.<input>, e.g. graph:9.steps.`)
    const [node, input] = [key.slice(0, dot).replace(/\s+/g, ''), key.slice(dot + 1)]
    return {
      what: `${GRAPH_PREFIX}${node}.${input}`,
      kind: 'value',
      // the graph that runs: a saved workflow's (the base), or for a turn its video's workflow
      reads: (v) => [v.graphStage ?? 'video'],
      value: anyValue,
      current: async (b) => (b.workflow ? b.workflow.graph[node]?.inputs[input] : undefined),
      apply: (into, c) => renderPatch(into, { set: { ...into.values.render?.set, [`${node}.${input}`]: c.resolved?.value } })
    }
  }
  if (what.toLowerCase().startsWith(VALUE_PREFIX)) {
    const name = what.slice(VALUE_PREFIX.length).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`"${what}" names no placeholder: it is written value:<placeholder>, e.g. value:prompt, as the workflow writes {{prompt}}.`)
    return {
      what: `${VALUE_PREFIX}${name}`,
      kind: 'value',
      reads: (v) => [v.graphStage ?? 'video'],
      value: anyValue,
      current: async (b) => b.workflow?.values[name],
      apply: (into, c) => renderPatch(into, { values: { ...into.values.render?.values, [name]: c.resolved?.value } })
    }
  }
  throw new Error(`"${raw}" is no input a trial knows. The inputs: ${whatNames().join(', ')}. trial_options lists the ones of a turn with their texts.`)
}

/**
 * rule:<block id> for a block that is not worded for a model; rule:<block id>@<pack id> for a generator
 * block (PACK_BLOCKS), the pack's own text for the main input type, and rule:<block id>#<input>@<pack id>
 * for its text for another input type (end, extend). Since rule isolation a generator block has no level
 * a trial can word but one pack's text for one input type: rule:<block> and rule:<block>@family:<id> of
 * such a block are refused in words, since neither is told to any turn.
 */
function ruleWhat(rest: string): WhatSpec {
  const at = rest.indexOf('@')
  const head = (at < 0 ? rest : rest.slice(0, at)).trim()
  const level = at < 0 ? undefined : rest.slice(at + 1).trim()
  const hash = head.indexOf('#')
  const id = (hash < 0 ? head : head.slice(0, hash)).trim()
  const rawInput = hash < 0 ? undefined : head.slice(hash + 1).trim()
  const block = rules.listRules().find((b) => b.id === id)
  if (!block) throw new Error(`No rule block "${id}". The blocks: ${rules.listRules().map((b) => b.id).join(', ')}.`)
  const kind = block.model
  if (!kind || !rules.perModel(id)) {
    if (level !== undefined || rawInput !== undefined) throw new Error(`${id} is not worded per model, so no pack has a text of its own: write rule:${id}.`)
  } else {
    const ofKind = packs.library().filter((p) => p.kind === kind).map((p) => p.id)
    const how = `rule:${id}@<pack id> (the ${kind} packs: ${ofKind.join(', ') || 'none yet'}), or rule:${id}#<input>@<pack id> for an input type other than main (${PACK_INPUTS[kind].filter((i) => i !== 'main').join(', ') || 'none'})`
    if (level === undefined)
      throw new Error(`${id} is worded for a model: since rule isolation its shared text is the archive and is told to no turn, so a trial of rule:${id} would change nothing. Try one model's text: ${how}.`)
    if (/^family:/i.test(level)) throw new Error(`Families are retired: a family's text of ${id} is the archive and is told to no turn. Try one model's text: ${how}. pack_copy copies an archived text into a pack.`)
    if (!packs.library().some((p) => p.id === level && p.kind === kind)) throw new Error(`No ${kind} pack "${level}". The ${kind} packs: ${ofKind.join(', ') || 'none yet'} (packs lists them).`)
  }
  const pack = kind ? level : undefined
  const input = rawInput === undefined ? undefined : inputOf(rawInput)
  if (rawInput !== undefined && (!input || !kind || !PACK_INPUTS[kind].includes(input)))
    throw new Error(`"${rawInput}" is no input type of a ${kind ?? ''} pack. Its input types: ${kind ? PACK_INPUTS[kind].join(', ') : 'none'}; the main one is written without #: rule:${id}@<pack id>.`)
  const steps = rules.stepsOf(id)
  if (!steps.length) throw new Error(`No step of a chat turn reads ${id} (it is for other pictures than a turn's), so a trial cannot try it.`)
  const textKeyOf = textKey(id, input)
  const key = pack ? `${textKeyOf}@${pack}` : id
  return {
    what: `${RULE_PREFIX}${key}`,
    kind: 'text',
    reads: (v) => [...new Set(steps.map((s) => folded(s, v)))],
    // the text the change is of: the pack's own for that input type ('' when it has none: a trial's text then is its first); else the block in force
    textOf: () => (pack ? (packs.packTextOf(pack, textKeyOf)?.text ?? '') : rules.wordingFor(id)),
    checkText: (text) => {
      const problems = rules.problemsWith(id, text)
      if (problems.length) throw new Error(`The new wording of ${id} has lines the app cannot read: ${problems.join(' ')}`)
    },
    apply: (into, c) => (into.trial.rules = { ...into.trial.rules, [key]: c.resolved?.text ?? '' })
  }
}

/** ruleset:<tags joined by +>.<part>; ruleset:<tags>.video@<pack id> for the video part as worded for a pack (caption@<pack id> for the caption part); @family:<id> for a family's. */
function rulesetWhat(rest: string): WhatSpec {
  const at = rest.lastIndexOf('.')
  if (at < 1) throw new Error(`"ruleset:${rest}" names no part. It is written ruleset:<tags joined by +>.<part>, e.g. ruleset:fight+realistic.video. The parts: ${RULESET_PARTS.join(', ')}.`)
  const tail = rest.slice(at + 1)
  const amp = tail.indexOf('@')
  const rawPart = (amp < 0 ? tail : tail.slice(0, amp)).trim()
  const rawPack = amp < 0 ? undefined : tail.slice(amp + 1).trim()
  const part = RULESET_PARTS.find((p) => p === rawPart.toLowerCase())
  if (!part) throw new Error(`"${rawPart}" is no part of a ruleset. The parts: ${RULESET_PARTS.join(', ')}.`)
  const tags = rulesets.checkTags(rest.slice(0, at), 8)
  const pack = rawPack
  if (rawPack !== undefined) {
    if (!isModelPart(part)) throw new Error(`Only the video part and the caption part of a ruleset are worded per pack: ruleset:${tagKey(tags)}.video@${rawPack}, ruleset:${tagKey(tags)}.caption@${rawPack}.`)
    const kind = part === 'video' ? 'video' : 'picture'
    if (/^family:/i.test(rawPack)) throw new Error(`Families are retired: a ruleset's ${part} part as worded for a family is the archive and is told to no turn. Try it as worded for one pack: ruleset:${tagKey(tags)}.${part}@<pack id>.`)
    if (!packs.library().some((p) => p.id === rawPack && p.kind === kind)) throw new Error(`No ${kind} pack "${rawPack}". packs lists them.`)
  } else if (isModelPart(part))
    throw new Error(`Since rule isolation a ruleset's ${part} part is told only as worded for one ${part === 'video' ? 'video' : 'picture'} model: its general text is the archive and is told to no turn, so a trial of it would change nothing. Try ruleset:${tagKey(tags)}.${part}@<pack id>.`)
  const key = `${tagKey(tags)}.${part}${pack ? `@${pack}` : ''}`
  const stage = PART_STAGE[part]
  return {
    what: `${RULESET_PREFIX}${key}`,
    kind: 'text',
    // the caption part is read in the director's call when the director writes the caption itself
    reads: (v) => [folded(stage, v)],
    textOf: () => {
      const r = rulesets.library().rulesets.find((x) => tagKey(x.tags) === tagKey(tags))
      const byModel = part === 'video' ? r?.videoFor : part === 'caption' ? r?.captionFor : undefined
      // a generator part as worded for the pack, or nothing yet (a trial's text is then its first); another part's text
      return pack ? byModel?.[pack]?.text : r?.parts[part]?.text
    },
    apply: (into, c) => {
      const t: TrialRulesetText = { tags, part, ...(pack ? { pack } : {}), text: c.resolved?.text ?? '' }
      into.trial.rulesets = { ...into.trial.rulesets, [key]: t }
    }
  }
}

// ---------- the base ----------

/** What the trial starts from: a reply of a chat, a turn of the session, or a prompt on its own, with what is on record of it. */
export interface BaseRecord {
  /** prompt: a picture of a prompt alone on the app's picture workflow (as render makes one): no chat, no reply, no direction. workflow: a saved workflow with values for its placeholders (as run_graph runs one). */
  kind: 'chat' | 'turn' | 'prompt' | 'workflow'
  /** A saved workflow as the base: its graph, the values of its placeholders, and the stage its output is (picture, video or sound). */
  workflow?: { name: string; graph: Graph; values: Record<string, unknown>; output: TurnStage }
  /** The chat (none for a prompt). */
  chat: string
  character: string
  /** Where the reply stands in the chat. */
  index: number
  /** The reply of the chat it is (or was made in place of). None: the owner's latest message has no reply yet. */
  message?: string
  /** The turn of the session it is (trn-NNN). */
  turnId?: string
  /** The owner's message it answers. */
  said?: string
  /** A copy of the turn as it is on record. */
  turn?: pipeline.TurnMadeAgain
  picture?: Buffer
  /** The text of each stage on record. */
  texts: Partial<Record<TurnStage, string>>
  /** The line said in its video, when it has one. */
  line?: string
  /** The settings give the caption a writer of its own. */
  separate: boolean
  /** The picture on record (its caption, model, add-ons, size), when it has one. */
  image?: SceneImage
  /** The negative prompt its picture is rendered with: the record's, or the app's. */
  negative?: string
  /** A prompt on its own: the aspect it is rendered at (the size of Settings for it). */
  aspect?: Aspect
  /**
   * A script (slice 6): the owner's messages played as turns in a chat the trial holds in memory. The
   * base is its last turn, which no chat has: the turns before it are made by the trial, once per run
   * (and again for a variant whose change bears on them), and the chat they are played in is start with
   * them laid after it.
   */
  script?: { start: Chat; messages: ScriptMessage[] }
  /** How the turn is sent, and the owner's direction with it, when no reply on record says so (a script's last message). */
  sentAs?: TurnKind
  guide?: TurnGuide
}

/** One message of a script: what the owner says, how it is sent, and their direction for the turn. */
export interface ScriptMessage {
  text: string
  send: TurnKind
  guide?: TurnGuide
}

/** The most messages a script plays. */
export const MAX_SCRIPT = 8

/**
 * A script as a base: the chat it starts from (a chat as it stands after one of its messages, or a new
 * chat with a character as createChat starts one, neither saved nor directed), and its last message as
 * the turn that is made. Nothing is written: the chat is the trial's own, held in memory for its calls.
 */
export async function scriptBase(s: { chat?: string; message?: string; character?: string; messages: ScriptMessage[] }): Promise<BaseRecord> {
  let start: Chat
  if (s.character) start = await pipeline.chatOfCard(s.character, hashOf(['script', s.character]))
  else {
    const chat = await getChat(s.chat!)
    if (!chat) throw new Error(`there is no chat ${s.chat}.`)
    const end = s.message ? chat.messages.findIndex((m) => m.id === s.message) : chat.messages.length - 1
    if (end < 0 && s.message) throw new Error(`the chat ${s.chat} has no message ${s.message}.`)
    start = { ...structuredClone(chat), messages: structuredClone(chat.messages.slice(0, end + 1)) }
  }
  if (start.messages.at(-1)?.role === 'user') throw new Error('the chat ends on a message of the owner\'s that has no reply: a script starts after a reply (or the opening). Name the message to start after.')
  const card = await getCharacter(start.characterId)
  const last = s.messages.at(-1)!
  const index = start.messages.length + 2 * (s.messages.length - 1) + 1
  // the last turn as far as the script says it: how it is sent and the owner's direction (a reply has none yet)
  const swipe = { id: `script-${hashOf(s.messages)}`, content: '', status: 'done', createdAt: 0, kind: last.send, ...(last.send === 'video' ? { withVideo: true } : {}), ...(last.guide ? { guide: last.guide } : {}) } as unknown as Swipe
  return {
    kind: 'chat',
    chat: start.id,
    character: card?.name ?? '',
    index,
    said: last.text,
    turn: { chat: start.id, index, swipe },
    texts: {},
    separate: !!(await getSettings()).openrouter.imagePromptModel?.trim(),
    sentAs: last.send,
    guide: last.guide,
    script: { start, messages: s.messages }
  }
}

/**
 * The chat a script's turn k (from 1) is played in: the start, the turns before k as the trial made
 * them (each the owner's message and the reply with its direction), and the owner's message k. Its
 * id is the start's, so the pictures of the start's own messages are found where they are.
 */
export function scriptChat(b: BaseRecord, made: Swipe[], k: number): Chat {
  const s = b.script!
  const messages = [...structuredClone(s.start.messages)]
  for (let i = 0; i < k; i++) {
    const m = s.messages[i]
    messages.push({ id: `script-said-${i + 1}`, role: 'user', sel: 0, createdAt: i * 2 + 1, swipes: [{ id: `script-said-${i + 1}`, content: m.text, status: 'done', createdAt: i * 2 + 1 } as unknown as Swipe] })
    if (i < k - 1) messages.push({ id: `script-reply-${i + 1}`, role: 'assistant', sel: 0, createdAt: i * 2 + 2, swipes: [structuredClone(made[i])] })
  }
  return { ...s.start, messages } as Chat
}

/**
 * A change that holds for every turn of a script: one that sets a wording or a setting (a rule block,
 * a ruleset part, a model), not a value of one turn (its message, how it is sent, its texts, its
 * picture or video). Read off what the change puts into a stage's inputs.
 */
export function standing(c: Change): boolean {
  const into: StageInputs = { trial: {}, values: {} }
  whatOf(c.what).apply?.(into, c)
  return Object.keys(into.values).length === 0 && Object.values(into.trial).some((x) => x !== undefined)
}

/** The changes of a variant that bear on the turns of a script before its last: those that hold for every turn and bear on its reply or its direction. */
export function historyChanges(base: BaseRecord, v: Variant): Change[] {
  if (!base.script || base.script.messages.length < 2) return []
  const view = variantView(base, v)
  return v.changes.filter((c) => standing(c) && bearsOn(c, view, 'direction').reads.some((s) => s === 'reply' || s === 'direction'))
}

/** What a graph puts out, by the nodes that save: a video, a picture or a sound (the first it finds, in that order), or nothing. */
export function outputOf(g: Graph): TurnStage | undefined {
  const types = Object.values(g).map((n) => n.class_type)
  if (types.some((t) => /^Save(Video|WEBM|AnimatedWEBP|AnimatedPNG)$|VideoCombine/i.test(t))) return 'video'
  if (types.some((t) => /^(Save|Preview)Image$/.test(t))) return 'picture'
  if (types.some((t) => /^(Save|Preview)Audio/.test(t))) return 'sound'
  return undefined
}

/** A saved workflow as a base: its graph and the values its placeholders are given (seed: the run's, when it is not given). */
export async function workflowBase(name: string, values: Record<string, unknown>): Promise<BaseRecord> {
  const wf = await graphs.loadWorkflow(name)
  const output = outputOf(wf.graph)
  if (!output) throw new Error(`the saved workflow "${name}" has no node that saves a picture, a video or a sound (SaveImage, SaveVideo, SaveAudio...), so it has nothing to compare.`)
  return { kind: 'workflow', chat: '', character: '', index: 0, texts: {}, separate: false, workflow: { name: wf.name, graph: wf.graph, values, output } }
}

/** A prompt on its own as a base: rendered on the app's picture workflow with the model and the negative prompt of Settings. */
export async function promptBase(prompt: string, o: { negative?: string; aspect?: Aspect }): Promise<BaseRecord> {
  const settings = await getSettings()
  return { kind: 'prompt', chat: '', character: '', index: 0, texts: { caption: prompt }, separate: false, negative: o.negative ?? settings.comfy.negative, aspect: o.aspect ?? 'portrait' }
}

/**
 * The render job of the base's picture as it stands, before any change (its seed is the record's or
 * 0): the picture on record, or a prompt on its own, or for a turn without a picture what the app
 * renders with now (the model of Settings, the aspect its direction asks for). For what a change of a
 * render setting would change it from.
 */
export async function baseJob(b: BaseRecord): Promise<comfy.RenderJob> {
  const settings = await getSettings()
  const i = b.image
  if (i) return { prompt: i.prompt, negative: i.negative, width: i.width, height: i.height, seed: i.seed, unet: i.unet || settings.comfy.unet, loras: i.loras ?? [], references: i.mode === 'i2i' ? ['(reference)'] : undefined }
  const aspect = b.kind === 'prompt' ? b.aspect : b.turn?.swipe.director?.image.aspect
  return comfy.jobOf(settings, { prompt: b.texts.caption ?? '', negative: b.negative, aspect, seed: 0 })
}

/** A name of this ComfyUI's lists, as the call wrote it (its file name alone, any case). */
function pickName(name: string, options: string[], what: string): string {
  // the name as it is, then in any case, then without its folder, then without its file type (model-b for model-b.safetensors)
  const bare = (o: string): string => (o.split(/[\\/]/).pop() ?? o).toLowerCase()
  const plain = (o: string): string => bare(o).replace(/\.[a-z0-9]+$/, '')
  const hit =
    options.find((o) => o === name) ??
    options.find((o) => o.toLowerCase() === name.toLowerCase()) ??
    options.find((o) => bare(o) === name.toLowerCase()) ??
    options.find((o) => plain(o) === plain(name))
  if (!hit) throw new Error(`there is no ${what} named "${name}" in this ComfyUI. It has: ${options.join(', ') || 'none'}.`)
  return hit
}

/** LoRAs as a call writes them: a list of {name, strength} (strength 1 when left out), of names, or "none" / [] for none. */
function lorasOf(to: unknown, options: string[]): LoraUse[] {
  let list = to
  if (typeof list === 'string' && list.trim().startsWith('[')) {
    try {
      list = JSON.parse(list)
    } catch {
      /* read as a name below */
    }
  }
  if (typeof list === 'string') list = ['none', ''].includes(list.trim().toLowerCase()) ? [] : [list]
  if (list && typeof list === 'object' && !Array.isArray(list)) list = [list]
  if (!Array.isArray(list)) throw new Error(`loras is ${JSON.stringify(to)}: it is a list of {"name": "<file>", "strength": 0.8}, or [] for none.`)
  return list.map((l) => {
    const o = typeof l === 'string' ? { name: l } : (l as { name?: unknown; strength?: unknown })
    const strength = o.strength === undefined || o.strength === null ? 1 : Number(o.strength)
    if (!Number.isFinite(strength) || strength < -4 || strength > 4) throw new Error(`the strength of a LoRA is ${JSON.stringify(o.strength)}: it is a number from -4 to 4.`)
    return { name: pickName(String(o.name ?? '').trim(), options, 'LoRA'), strength }
  })
}

/** The text of a direction, as the answer shows it and the measures read it: the parts that say what the picture and the video are. */
export function directionText(d: DirectorOutput | undefined): string {
  if (!d) return ''
  const i = d.image
  return [
    i.brief || i.prompt ? `picture: ${i.brief || i.prompt}` : '',
    i.figures?.length ? `staging: ${i.figures.map((f) => `${f.who}: ${f.place}; ${f.doing}`).join(' | ')}` : '',
    i.motion ? `motion: ${i.motion}` : '',
    i.beats?.length ? `beats: ${i.beats.join(' | ')}` : '',
    `${i.alternate ? `alternate: ${i.alternate}, ` : ''}${i.view ? `view: ${i.view}, ` : ''}aspect: ${i.aspect}`,
    d.look ? `look: ${d.look}` : '',
    d.outfit?.length ? `outfit: ${d.outfit.join(', ')}` : ''
  ]
    .filter(Boolean)
    .join('\n')
}

/** A copy of a turn as far as a stage: what comes after it (the picture, its render, its sound) is left out, as a kept turn of chat_rerun stopped there has it. The picture stage keeps its picture, without a video. */
export function swipeUpTo(s: Swipe, stage: TurnStage): Swipe {
  const c = structuredClone(s)
  const picture = stage === 'picture' && c.image ? { ...c.image, video: undefined } : undefined
  for (const k of ['image', 'endImage', 'audio', 'audioStatus', 'audioError'] as const) delete c[k]
  if (picture) c.image = picture
  if (stage === 'reply') for (const k of ['director', 'directorRaw', 'directorThinking', 'sceneAfter', 'tags'] as const) delete c[k]
  return c
}

/** The caption a turn has: its picture's, or the direction's. */
export const captionOf = (s: Swipe | undefined): string => s?.image?.prompt || s?.director?.image.prompt || ''

/** The texts of a turn by stage, as far as it has them. */
export function textsOf(s: Swipe | undefined): Partial<Record<TurnStage, string>> {
  if (!s) return {}
  const t: Partial<Record<TurnStage, string>> = {}
  if (s.content) t.reply = s.content
  if (s.director) t.direction = directionText(s.director)
  const caption = captionOf(s)
  if (caption) t.caption = caption
  const video = s.image?.video
  if (video?.prompt) t.motion_prompt = video.parts?.length ? video.parts.map((p) => p.prompt).join('\n\n') : video.prompt
  return t
}

/** A reply of a chat as a base: read from the chat, which is not touched. */
export async function chatBase(chat: string, message: string): Promise<BaseRecord> {
  const r = await pipeline.turnOnRecord(chat, message)
  const separate = !!(await getSettings()).openrouter.imagePromptModel?.trim()
  return {
    kind: 'chat',
    chat: r.chat,
    character: r.character,
    index: r.index,
    message: r.message,
    said: r.said,
    turn: r.turn,
    picture: r.turn && 'picture' in r.turn ? r.turn.picture : undefined,
    texts: textsOf(r.turn?.swipe),
    line: r.turn?.swipe.image?.video?.speech?.text,
    separate,
    image: r.turn && 'picture' in r.turn && r.turn.picture ? r.turn.swipe.image : undefined,
    negative: r.turn?.swipe.image?.negative
  }
}

/** A turn of the session as a base (the lab hands its record and picture). */
export async function turnBase(id: string, turn: pipeline.TurnMadeAgain, picture: Buffer | undefined): Promise<BaseRecord> {
  // the owner's message it answers, as the chat has it before the turn's place
  const r = await pipeline.turnOnRecord(turn.chat, { index: turn.index })
  const said = r.said
  const separate = !!(await getSettings()).openrouter.imagePromptModel?.trim()
  return {
    kind: 'turn',
    chat: turn.chat,
    character: r.character,
    index: turn.index,
    message: turn.message,
    turnId: id,
    said,
    turn: { ...turn, swipe: structuredClone(turn.swipe) },
    picture,
    texts: textsOf(turn.swipe),
    line: turn.swipe.image?.video?.speech?.text,
    separate,
    // a kept turn's picture is its record when the session has the picture
    image: picture ? turn.swipe.image : undefined,
    negative: turn.swipe.image?.negative
  }
}

// ---------- prints ----------

export const hashOf = (x: unknown): string => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 16)

/** A variant: its name and its changes (none: the baseline). */
export interface Variant {
  name: string
  changes: Change[]
}

/** How a stage result of one variant and run comes about. */
export interface Node {
  print: string
  stage: TurnStage
  /**
   * record: as the turn has it. made: written (or rendered) for this print. edited: the result it is
   * made from with a change's words in it. passed: the caption the director wrote in its own call (no
   * caption writer). kept: the baseline's result for the same run (a written text after a render).
   */
  how: 'record' | 'made' | 'edited' | 'passed' | 'kept'
  /** The changes that bear on it (made), or the one whose words it has (edited). */
  changes: Change[]
  /** The node it is made from (made, passed), or whose text it puts the words in (edited, kept). */
  from?: Node
  /** The nodes before it in its own line, the record included: what a maker is handed. */
  chain: Node[]
  run: number
  /** The variant whose calls make it, when made (any variant of the same print would make the same). */
  variant: string
  /** Made without a model call: no writing to count. */
  free?: boolean
  /**
   * A script's base (slice 6): the last turn before this one that the trial plays, whose results and
   * those before it are the chat this node is made in. Absent: the base's chat as it is.
   */
  history?: Node
  /** A turn of a script before its last (from 1): this node writes it whole, the reply and its direction, in one call of the turn. */
  script?: number
}

/** What the prints are worked out from. */
export interface Ladder {
  base: BaseRecord
  make: TurnStage
  from?: TurnStage
  rewrite: TurnStage[]
  /** The earliest stage that is made again: before it, everything is the record. Past make: nothing is written. */
  start: TurnStage | undefined
}

export const variantView = (base: BaseRecord, v: Variant): VariantView => {
  const caption = v.changes.find((c) => c.what === 'caption_model')
  return { separate: caption ? !!caption.resolved?.value : base.separate, separateSet: base.separate, graphStage: base.workflow?.output ?? 'video' }
}

/** The stages a change bears on for a variant (the ones up to make), and the stage after the text it edits. */
export function bearsOn(c: Change, v: VariantView, make: TurnStage): { reads: TurnStage[]; owns?: TurnStage; next?: TurnStage } {
  const spec = whatOf(c.what)
  const reads = spec.reads(v).map((s) => folded(s, v))
  const owns = spec.owns
  const next = owns ? TURN_STAGES.find((s) => MADE_FROM[s] === owns && inLine(make, s)) : undefined
  return { reads: [...new Set(reads)].filter((s) => inLine(make, s)), owns, next }
}

/** The earliest stage a trial makes again: the first stage a change bears on, the stage after a text it edits, from, or the first one the record lacks. */
export function startOf(base: BaseRecord, variants: Variant[], make: TurnStage, from?: TurnStage): TurnStage | undefined {
  const candidates: TurnStage[] = []
  if (from) candidates.push(from)
  for (const v of variants) {
    const view = variantView(base, v)
    for (const c of v.changes) {
      const b = bearsOn(c, view, make)
      candidates.push(...b.reads)
      if (b.next) candidates.push(b.next)
    }
  }
  // a stage the record does not have is made: a text it lacks, a picture it lacks. A video, its sound and a voice are never taken from the record: the trial makes them
  const lacks = (s: TurnStage): boolean =>
    base.kind === 'workflow'
      ? s === base.workflow!.output
      : s === 'picture'
        ? !base.image
        : base.kind === 'prompt'
          ? false
          : s === 'video' || s === 'sound' || s === 'voice' || (isWritten(s) && base.texts[s] === undefined)
  const missing = ladderTo(make).find(lacks)
  if (missing) candidates.push(missing)
  return candidates.sort((a, b) => orderOf(a) - orderOf(b))[0]
}

/**
 * The nodes of one variant and run, stage by stage up to make: how each of its results comes about,
 * and its print. Pure: the same plan gives the same prints, in any call.
 */
export function nodesOf(l: Ladder, v: Variant, run: number, baseline: Variant): Node[] {
  const view = variantView(l.base, v)
  const out: Node[] = []
  // the first stage of the line where this variant differs from the baseline: after a render past it, written texts stay
  const firstDiff = v.changes.length
    ? v.changes
        .flatMap((c) => {
          const b = bearsOn(c, view, l.make)
          return [...b.reads, ...(b.owns ? [b.owns] : [])]
        })
        .sort((a, b) => orderOf(a) - orderOf(b))[0]
    : undefined
  const recordPrint = (stage: TurnStage): string => hashOf(['record', stage, l.base.kind, l.base.chat, l.base.index, l.base.texts[stage] ?? '', stage === 'picture' ? (l.base.image?.id ?? '') : ''])
  let prev: Node | undefined
  for (const stage of ladderTo(l.make)) {
    const edit = v.changes.find((c) => whatOf(c.what).owns === stage)
    let node: Node
    if (edit) {
      // the result as the variant has it without this change, with the change's words in it
      const without = nodesOf(l, { name: v.name, changes: v.changes.filter((c) => c !== edit) }, run, baseline).find((n) => n.stage === stage)!
      node = { stage, how: 'edited', changes: [edit], from: without, run, variant: v.name, chain: out.slice(), print: hashOf(['edited', stage, edit.what, edit.find, edit.put, edit.text, without.print]) }
    } else if (!l.start || before(stage, l.start)) node = { stage, how: 'record', changes: [], run, variant: v.name, chain: out.slice(), print: recordPrint(stage) }
    else if (stage === 'caption' && !view.separate) node = { stage, how: 'passed', changes: [], from: prev, run, variant: v.name, chain: out.slice(), print: hashOf(['passed', prev?.print]) }
    else {
      const changes = v.changes.filter((c) => bearsOn(c, view, l.make).reads.includes(stage))
      const rendered = !isWritten(stage)
      // a written text after a render the change brought about (the change at that render or before it) stays as the baseline has it
      const renderBetween = !!firstDiff && ladderTo(stage).some((s) => !isWritten(s) && !before(s, firstDiff) && before(s, stage))
      const keep = v !== baseline && !rendered && renderBetween && !changes.length && !l.rewrite.includes(stage)
      const caption = out.find((n) => n.stage === 'caption')
      if (keep) {
        const theirs = nodesOf(l, baseline, run, baseline).find((n) => n.stage === stage)!
        node = { stage, how: 'kept', changes: [], from: theirs, run, variant: v.name, chain: out.slice(), print: theirs.print }
      } else {
        // written again for each variant (rewrite): the variant's name makes the print its own
        const own = l.rewrite.includes(stage) && v !== baseline ? v.name : ''
        const said = changes.map((c) => [c.what, c.resolved?.text ?? null, c.resolved?.value ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
        // a picture is rendered from its caption;
        // a video from its picture as well as its motion prompt, which may be the baseline's (kept)
        const also = stage === 'picture' ? (caption?.print ?? '') : rendered ? out.filter((n) => !isWritten(n.stage)).map((n) => n.print).join('|') : ''
        // a motion prompt each variant writes for itself is written for its own video: told of the variant's workflow and numbers, which do not make it again by themselves
        const told = own && stage === 'motion_prompt' ? v.changes.filter((c) => !changes.includes(c) && bearsOn(c, view, l.make).reads.includes('video')) : []
        node = { stage, how: 'made', changes: [...changes, ...told], from: prev, run, variant: v.name, chain: out.slice(), print: hashOf(['made', stage, said, prev?.print ?? '', run, own, view.separate, also]) }
      }
    }
    out.push(node)
    prev = node
  }
  return out
}

// ---------- making ----------

/** A stage result: what the stage came to for one print. */
export interface StageResult {
  print: string
  stage: TurnStage
  how: Node['how']
  /** Its text: the reply, the direction as directionText gives it, the caption, the motion prompt. */
  text: string
  /** The turn as far as this stage (reply, direction, caption). */
  swipe?: Swipe
  /** The motion prompt: one per part, and what it was written by. */
  /** pieces, unguided: how the app put each prompt together and the generator blocks it had no text for (pipeline.videoPrompt); gone once the prompt is edited. */
  motion?: { prompts: string[]; line?: string; tags?: string[]; workflow?: string; toldAs?: unknown; direction?: unknown; model?: string; pieces?: unknown; unguided?: unknown }
  /** What the session keeps it as: a turn (trn-) or a written prompt (prm-). */
  id?: string
  /** The models that wrote it, what they were charged and how long it took. */
  models?: string[]
  charged?: number
  tokensRead?: number
  tokensWritten?: number
  calls?: number
  seconds?: number
  /** The @expect lines it was held to, as the pipeline checked them, and whether each is met. */
  expects?: { line: string; met: boolean }[]
  /** Where an edit's words went. */
  edit?: EditView
  /** A picture the trial rendered (or found rendered already): its session image and how it was made. */
  render?: TrialRender
  /** It could not be made: why, in words. */
  failed?: string
  /** The variant and run it was first needed for. */
  madeFor?: string
}

/**
 * What a rendered stage hands ComfyUI, settled when its turn on the render line has come: a picture
 * of the app's own workflow; a video (its job, its picture, the parts after the first, and the graphs
 * of saved workflows that run in place of adopted ones); a video given sound; a voice; or a saved
 * workflow's graph with its values filled in.
 */
export type RenderWork =
  | { kind: 'picture'; job: comfy.RenderJob }
  | { kind: 'video'; job: videos.VideoJob; picture: Buffer; more: videos.PartPlan[]; run: Pick<videos.VideoRun, 'template' | 'extendTemplate' | 'speech' | 'lastPicture'>; end?: string }
  | { kind: 'sound'; job: videos.VideoJob; video: comfy.VideoFile; soundTemplate?: Graph; of: string }
  | { kind: 'voice'; job: sounds.SpeakJob; template?: Graph }
  | { kind: 'graph'; graph: Graph; values: Record<string, unknown>; output: TurnStage; workflow: string; key: string }

/** What a maker needs of the trial around it. */
export interface StageHost {
  /**
   * Renders on the trial's render line: one at a time on the PC, in the order that loads each model
   * once (what loads the same models one after the other). work settles what is rendered when its
   * turn has come, in the maker's own context. It resolves when it is made; what this session made
   * already (the same job, value for value) is not made again. print: the stage result's; group:
   * what it has to load.
   */
  render(r: { print: string; group: string; work: () => Promise<RenderWork>; info: Record<string, unknown> }): Promise<TrialRender>
  /** A session picture's bytes. */
  imageBytes(id: string): Promise<Buffer>
  /** A session video as a file (vid-). */
  videoFile(id: string): Promise<comfy.VideoFile>
}

/** What a maker is handed to make one stage result. */
export interface StageJob {
  stage: TurnStage
  /** The print of the result it makes, and the words its session media are labelled with (trial, variant, run). */
  print: string
  label: string
  host: StageHost
  base: BaseRecord
  /** The result of the stage it is made from, and of every stage before that, by stage. */
  chain: Partial<Record<TurnStage, StageResult>>
  inputs: StageInputs
  view: VariantView
  /** The stage the trial makes: a maker that can stop early does not write past it. */
  make: TurnStage
  /** The call's rewrite lists this stage: it is written again for each variant, not kept. */
  rewrite: boolean
  seed: number
  signal: AbortSignal
}

/** What a maker gives back; the runner adds the print, the costs and the time. */
export type StageOutput = Omit<StageResult, 'print' | 'stage' | 'how' | 'id' | 'charged' | 'tokensRead' | 'tokensWritten' | 'calls' | 'seconds' | 'madeFor'>

/** How a stage is made: written by a text model, or rendered on the trial's render line. */
export interface StageMaker {
  stage: TurnStage
  kind: 'written' | 'rendered'
  make(job: StageJob): Promise<StageOutput>
}

const MAKERS = new Map<TurnStage, StageMaker>()
export const registerStage = (m: StageMaker): void => void MAKERS.set(m.stage, m)
export const makerOf = (s: TurnStage): StageMaker | undefined => MAKERS.get(s)

/** The stage's inputs for a node: the changes that bear on it, laid over nothing else. */
export function inputsOf(changes: Change[]): StageInputs {
  const into: StageInputs = { trial: {}, values: {} }
  for (const c of changes) whatOf(c.what).apply?.(into, c)
  return into
}

/**
 * Runs a stage's calls with its trial-only wording and settings, in the style of the base (docs/styles.md):
 * the trial's settings are laid over the style's (store.getSettings), so the trial's own win.
 */
export const withInputs = <T>(label: string, inputs: StageInputs, run: () => Promise<T>, chats?: Record<string, Chat>, base?: BaseRecord): Promise<T> => {
  const go = (): Promise<T> => withTrialInputs({ label, ...inputs.trial, ...(chats ? { chats } : {}) }, run)
  return base ? inBaseStyle(base, go) : go()
}

/**
 * The style a base is made in, as the rule of styles has it for a turn: the style its turn was made in,
 * when it has a turn that keeps one; else its chat's (a script's: the chat it starts from). A base with
 * no chat (a prompt on its own, a saved workflow): the app's default style.
 */
export async function styleOfBase(b: BaseRecord): Promise<Style> {
  const chat = b.script?.start ?? (b.chat ? await getChat(b.chat).catch(() => undefined) : undefined)
  if (!chat) return pipeline.styleOfCard(undefined)
  return pipeline.styleOfTurn(chat, b.turn?.swipe)
}

/** Runs work of a base (its plan, its stages) in the base's style. */
export async function inBaseStyle<T>(b: BaseRecord, run: () => Promise<T>): Promise<T> {
  return withStyle(await styleOfBase(b), run, b.chat || undefined)
}

/**
 * Turn k of a script, before its last (slice 6): the reply to the owner's message k and its direction,
 * as a turn of the chat makes them (pipeline.turnAgain, stopped after the direction), in the chat the
 * script has so far, which the caller holds for this call (scriptChat, withInputs). Nothing is rendered:
 * a later turn reads the reply, the scene after it and its tags.
 */
export async function scriptTurn(base: BaseRecord, k: number, seed: number, signal: AbortSignal): Promise<StageOutput> {
  const m = base.script!.messages[k - 1]
  const made = await pipeline.turnAgain(base.chat, 'last', { stopAfter: 'direction', seed, sentAs: m.send, guide: m.guide }, signal)
  const swipe = made.turn.swipe
  if (!swipe.content) throw new Error(`The writer wrote nothing for message ${k} of the script.`)
  if (!swipe.director) throw new Error(`The director gave no direction for message ${k} of the script: ${String(made.view.directorFailed ?? 'it failed')}`)
  const o = (await getSettings()).openrouter
  return { text: swipe.content, swipe, models: [o.writerModel, o.directorModel] }
}

/** Where in the chat the turn is made: at the base's place, whatever the chat has there now. */
const placeOf = (b: BaseRecord): { index: number; message?: string } => ({ index: b.index, message: b.message })

/** The latest turn the chain has: the swipe of the closest stage before this one that has one. */
function swipeBefore(job: StageJob, stage: TurnStage): Swipe | undefined {
  for (let s = MADE_FROM[stage]; s; s = MADE_FROM[s]) if (job.chain[s]?.swipe) return job.chain[s]!.swipe
  return undefined
}

/** reply, direction, caption: pipeline.turnAgain with the steps before them given, stopped after them. */
async function turnStage(job: StageJob, stage: 'reply' | 'direction' | 'caption'): Promise<StageOutput> {
  const given = stage === 'reply' ? undefined : swipeBefore(job, stage)
  if (stage !== 'reply' && !given) throw new Error(`There is no ${MADE_FROM[stage]} to make the ${stage} from.`)
  const upTo = stage === 'direction' ? 'reply' : 'direction'
  // without a caption writer the director's call writes the caption: the direction is taken up to it
  const stopAfter = stage === 'direction' && !job.view.separate ? 'caption' : stage
  const v = job.inputs.values
  const made = await pipeline.turnAgain(
    job.base.chat,
    job.base.message ?? 'last',
    { at: placeOf(job.base), stopAfter, seed: job.seed, sentAs: v.sentAs ?? job.base.sentAs, quality: v.quality, said: v.said, tags: v.tags, guide: job.base.guide, ...(given ? { given: { swipe: given, upTo } } : {}) },
    job.signal
  )
  const swipe = made.turn.swipe
  if (stage === 'reply' && !swipe.content) throw new Error('The writer wrote nothing.')
  if (stage !== 'reply' && !swipe.director) throw new Error(String(made.view.directorFailed ?? 'The director gave no direction.'))
  const failed = (made.view.captionFailed as string | undefined) ?? undefined
  const settings = await getSettings()
  const o = settings.openrouter
  const models = stage === 'reply' ? [o.writerModel] : stage === 'direction' ? [o.directorModel] : [o.imagePromptModel?.trim() || o.directorModel]
  return {
    text: stage === 'reply' ? swipe.content : stage === 'direction' ? directionText(swipe.director) : captionOf(swipe),
    swipe,
    models,
    expects: stage === 'direction' ? made.expects?.direction : stage === 'caption' ? made.expects?.caption : undefined,
    ...(stage === 'caption' && failed ? { failed: `The caption writer failed (${failed}): the brief stands in as the caption.` } : {})
  }
}

registerStage({ stage: 'reply', kind: 'written', make: (job) => turnStage(job, 'reply') })
registerStage({ stage: 'direction', kind: 'written', make: (job) => turnStage(job, 'direction') })
registerStage({ stage: 'caption', kind: 'written', make: (job) => turnStage(job, 'caption') })

/**
 * The turn a picture is made of, as the chain has it: its latest text stages, with the picture on
 * record as the template while the direction is the record's (its model, add-ons, size and reference
 * images, as a replay takes them). A direction written anew drafts its picture as a turn of the chat
 * does (pipeline.pictureAgain).
 */
function heldOf(job: StageJob, stage: TurnStage): pipeline.HeldTurn {
  const swipe = swipeBefore(job, stage) ?? job.base.turn?.swipe
  if (!swipe) throw new Error('There is no turn to make a picture of.')
  const fromRecord = !!job.base.image && job.chain.direction?.how === 'record'
  return { chat: job.base.chat, index: job.base.index, message: job.base.message, swipe: { ...structuredClone(swipe), image: fromRecord ? structuredClone(job.base.image) : undefined } }
}

/** What a render loads, for the order of the render line: the diffusion model, the add-ons, and whether reference images are encoded. */
const groupOf = (j: { unet?: string; loras?: LoraUse[]; mode?: string }): string =>
  [j.unet ?? '', ...(j.loras ?? []).filter((x) => x.strength).map((x) => `${x.name}@${x.strength}`), j.mode ?? 't2i'].join(' + ')

/** The picture: the turn's picture made again from the chain's caption with the variant's render settings, or a prompt on its own on the app's picture workflow; rendered on the trial's render line. */
registerStage({
  stage: 'picture',
  kind: 'rendered',
  make: async (job) => {
    const settings = await getSettings()
    const caption = job.chain.caption?.text ?? ''
    if (!caption.trim()) throw new Error('There is no caption to render the picture from.')
    const rv = job.inputs.values.render ?? {}
    // a size that is changed at all is whole: what the call left out of it is the base picture's
    let width: number | undefined
    let height: number | undefined
    if (rv.aspect || rv.width || rv.height) {
      const was = await baseJob(job.base)
      const [aw, ah] = rv.aspect ? comfy.sizeOf(settings, rv.aspect) : [was.width, was.height]
      width = rv.width ?? aw
      height = rv.height ?? ah
    }
    const sampling = { steps: rv.steps, cfg: rv.cfg, sampler: rv.sampler, scheduler: rv.scheduler }
    const info = infoOf(job)
    if (job.base.kind === 'prompt') {
      const j = comfy.jobOf(settings, { prompt: caption, negative: rv.negative ?? job.base.negative, aspect: job.base.aspect, width, height, seed: job.seed, unet: rv.unet, loras: rv.loras, ...sampling })
      const render = await job.host.render({ print: job.print, group: groupOf({ ...j, mode: 't2i' }), work: async () => ({ kind: 'picture', job: j }), info })
      return { text: render.image, render }
    }
    const held = heldOf(job, 'picture')
    const made = await pipeline.pictureAgain(job.base.chat, held, { caption, seed: job.seed, changes: { negative: rv.negative, references: rv.references, unet: rv.unet, loras: rv.loras, width, height, ...sampling } }, job.signal)
    const render = await job.host.render({ print: job.print, group: groupOf(made.image), work: async () => ({ kind: 'picture', job: await made.job() }), info })
    const swipe: Swipe = { ...held.swipe, image: { ...made.image, seed: render.seed, status: 'done' } }
    return { text: render.image, swipe, render }
  }
})

/** What the session keeps a trial's media with. */
const infoOf = (job: StageJob): Record<string, unknown> => ({ source: 'trial', label: job.label, chat: job.base.chat || undefined, message: job.base.message, turn: job.base.turnId })

/**
 * The turn a motion prompt, a video or its sound is made of, as the chain has it: its latest swipe
 * with the picture on record or the one the trial rendered for this chain, handed back to pipeline.ts
 * as a turn of the lab's. Written by the models of Settings and the variant's, as the other stages
 * are: not by those a kept turn was made with.
 */
async function turnWithPicture(job: StageJob, stage: TurnStage): Promise<pipeline.TurnWithPicture> {
  const swipe = swipeBefore(job, stage) ?? job.base.turn?.swipe
  const made = job.chain.picture
  const picture = made?.how === 'record' ? job.base.picture : made?.render ? await job.host.imageBytes(made.render.image) : undefined
  if (!swipe?.image || !job.base.turn || !picture) throw new Error(`The turn has no picture to ${stage === 'motion_prompt' ? 'write a motion prompt for' : 'make a video of'}.`)
  return { ...job.base.turn, models: undefined, swipe: structuredClone(swipe), picture }
}

/** The motion prompt the chain has: written or edited by the trial, or the one on record (with the line said in the video on record). */
function motionOf(job: StageJob): { prompts: string[]; line?: string; tags?: string[] } {
  const m = job.chain.motion_prompt
  if (m?.motion) return m.motion
  const v = job.base.turn?.swipe.image?.video
  const prompts = v?.parts?.length ? v.parts.map((p) => p.prompt) : v?.prompt ? [v.prompt] : []
  if (!prompts.length) throw new Error('There is no motion prompt to make the video from.')
  return { prompts, line: job.base.line, tags: job.base.turn?.swipe.tags }
}

/** The video's setup as chat_video hands it to pipeline.ts: the quality, the workflows, the numbers, the parts, the tags. */
function videoSetup(job: StageJob): { quality?: VideoQuality; workflow?: string; extendWorkflow?: string; numbers?: VideoValues['numbers']; tags?: string[] } {
  const v = job.inputs.values
  const quality = v.quality ?? (job.base.turn?.swipe.videoQuality === 'high' ? 'high' : undefined)
  return { quality: quality === 'high' ? 'high' : undefined, workflow: v.video?.workflow, extendWorkflow: v.video?.extendWorkflow, numbers: v.video?.numbers, tags: v.tags }
}

/** The motion prompt: pipeline.videoPrompt, on the turn as the chain has it and its picture, for the video the variant makes. */
registerStage({
  stage: 'motion_prompt',
  kind: 'written',
  make: async (job) => {
    const turn = await turnWithPicture(job, 'motion_prompt')
    const v = job.inputs.values
    const setup = videoSetup(job)
    // a saved workflow of the lab tried in place of an adopted one: what it wants of a spoken line is read from its graph, as chat_video reads it
    const saved = setup.workflow ? await graphs.loadWorkflow(setup.workflow).catch(() => undefined) : undefined
    const r = (await pipeline.videoPrompt(job.base.chat, job.base.message ?? 'last', job.signal, {
      turn,
      ...setup,
      ...(saved ? { speaks: videos.speechUse(saved.graph) ?? false } : {}),
      end: !!v.video?.end,
      parts: v.video?.parts,
      shots: v.shots,
      camera: v.camera,
      happens: v.happens,
      ...(v.line !== undefined ? { line: v.line } : {})
    })) as { prompt: string; parts?: { prompt: string }[]; line?: string; tags?: string[]; workflow?: string; toldAs?: unknown; direction?: unknown; model?: string; pieces?: unknown; unguided?: unknown }
    const prompts = r.parts?.length ? r.parts.map((p) => p.prompt) : [r.prompt]
    return {
      text: prompts.join('\n\n'),
      motion: { prompts, line: r.line, tags: r.tags, workflow: r.workflow, toldAs: r.toldAs, direction: r.direction, model: r.model, pieces: r.pieces, unguided: r.unguided },
      models: r.model ? [r.model] : undefined
    }
  }
})

/** What a saved workflow's graph loads, for the order of the render line: its name and the model files its values and changes name. */
const graphGroup = (name: string, ...values: (Record<string, unknown> | undefined)[]): string =>
  [name, ...values.flatMap((o) => Object.values(o ?? {}).filter((x): x is string => typeof x === 'string' && /\.(safetensors|gguf|ckpt|pt|pth|bin)$/i.test(x)))].join(' + ')

/** A saved workflow as the base: its graph with the variant's graph: changes, filled with its values and the variant's value: changes (seed: the run's, unless given). */
async function graphStage(job: StageJob): Promise<StageOutput> {
  const wf = job.base.workflow!
  const rv = job.inputs.values.render ?? {}
  const values = { ...wf.values, ...rv.values }
  const template = graphs.withChanges(wf.graph, rv.set)
  if (graphs.placeholdersOf(template).includes('seed') && (values.seed === undefined || values.seed === null)) values.seed = job.seed
  const render = await job.host.render({
    print: job.print,
    group: graphGroup(wf.name, values, rv.set),
    // the graph with its values in it, files of the session uploaded when its turn has come
    work: async () => ({ kind: 'graph', graph: template, values, output: wf.output, workflow: wf.name, key: comfy.graphKey(await graphs.fill(template, values, async (id) => id)) }),
    info: { ...infoOf(job), workflow: wf.name, values, set: rv.set }
  })
  return { text: render.image, render }
}

/** A saved workflow's output is the stage it puts out: its maker is the stage's own maker's when the base is a workflow. */
const orGraph = (m: StageMaker['make']): StageMaker['make'] => (job) => (job.base.kind === 'workflow' ? graphStage(job) : m(job))
const pictureMaker = makerOf('picture')!
registerStage({ ...pictureMaker, make: orGraph(pictureMaker.make) })

/**
 * The video: pipeline.videoJobFor with the motion prompt the chain has, word for word (nothing is
 * directed or written again), on the chain's picture, with the variant's workflow, numbers, parts,
 * quality, end picture and tags; the job is settled when its turn on the render line has come (the
 * line said in it is spoken then), and made by the host with videos.makeVideo, as chat_video makes
 * one. graph: changes are laid on the graph of the workflow that runs.
 */
registerStage({
  stage: 'video',
  kind: 'rendered',
  make: orGraph(async (job) => {
    const v = job.inputs.values
    const turn = await turnWithPicture(job, 'video')
    const motion = motionOf(job)
    const setup = videoSetup(job)
    const end = v.video?.end
    const now = await pipeline.videoNow(turn.swipe, turn.swipe.image!, { ...setup, parts: motion.prompts.length, end: !!end })
    const set = v.render?.set
    const info = { ...infoOf(job), prompts: motion.prompts }
    const render = await job.host.render({
      print: job.print,
      group: `video: ${setup.workflow ?? (now.rulesets ? 'the workflow the rulesets name for the turn' : now.workflow)}${set ? ` + ${Object.keys(set).join(', ')}` : ''}`,
      work: async () => {
        const saved = setup.workflow ? await graphs.loadWorkflow(setup.workflow).catch(() => undefined) : undefined
        const extend = setup.extendWorkflow ? await graphs.loadWorkflow(setup.extendWorkflow).catch(() => undefined) : undefined
        const made = await pipeline.videoJobFor(
          job.base.chat,
          job.base.message ?? 'last',
          {
            ...setup,
            turn,
            prompts: motion.prompts,
            // the parts after the first on the run's seeds: run r of every variant makes the same parts
            seeds: motion.prompts.slice(1).map((_, i) => job.seed + 1000 * (i + 1)),
            seed: job.seed,
            end: !!end,
            parts: motion.prompts.length,
            // the line the motion prompt was written with ('' for none): nobody picks it again
            line: motion.line ?? '',
            tags: setup.tags ?? motion.tags,
            ...(saved ? { speaks: videos.speechUse(saved.graph) ?? false } : {})
          },
          job.signal
        )
        // graph: changes on the graph of the workflow that runs (a saved one tried, else the adopted one)
        const template = set ? graphs.withChanges(saved?.graph ?? (await videos.loadVideoWorkflow(made.job.workflow)).graph, set) : saved?.graph
        return { kind: 'video', job: made.job, picture: made.picture, more: made.more, run: { template, extendTemplate: extend?.graph, speech: made.speech }, end }
      },
      info
    })
    return { text: render.image, render }
  })
})

/**
 * The sound of a video: the sound prompt the sound.rules wording gives for the video the chain made
 * (or the variant's own words), and the sound workflow (or the variant's) given that video; the video
 * is put together again with the sound under it (videos.resoundVideo), as chat_video's sound does.
 */
registerStage({
  stage: 'sound',
  kind: 'rendered',
  make: orGraph(async (job) => {
    const v = job.inputs.values
    const video = job.chain.video?.render
    if (!video) throw new Error('There is no video to give sound to.')
    const turn = await turnWithPicture(job, 'sound')
    const setup = videoSetup(job)
    const prompts = video.prompts ?? motionOf(job).prompts
    const render = await job.host.render({
      print: job.print,
      group: `sound: ${v.sound ?? sounds.cleanSoundSettings((await getSettings()).sound).video.workflow}`,
      work: async () => {
        const saved = v.sound ? await graphs.loadWorkflow(v.sound).catch(() => undefined) : undefined
        // the job as the video was made, with the sound asked for: its prompt written here unless the variant gives one
        const made = await pipeline.videoJobFor(
          job.base.chat,
          job.base.message ?? 'last',
          { ...setup, turn, prompts, seed: job.seed, line: '', tags: setup.tags ?? job.chain.motion_prompt?.motion?.tags, sound: v.sound ?? true, soundPrompt: v.soundPrompt },
          job.signal
        )
        if (made.job.sound) made.job.sound.seed = job.seed
        return { kind: 'sound', job: made.job, video: await job.host.videoFile(video.image), soundTemplate: saved?.graph, of: video.image }
      },
      info: { ...infoOf(job), of: video.image }
    })
    return { text: render.image, render }
  })
})

/** The voice: the reply as the chain has it, spoken by the voice workflow (or the variant's), as chat_voice speaks one (pipeline.voiceJobFor, sounds.speak). */
registerStage({
  stage: 'voice',
  kind: 'rendered',
  make: async (job) => {
    const v = job.inputs.values
    const reply = job.chain.reply
    if (!reply?.text) throw new Error('There is no reply to speak.')
    const render = await job.host.render({
      print: job.print,
      group: `voice: ${v.voice ?? sounds.cleanSoundSettings((await getSettings()).sound).voice.workflow}`,
      work: async () => {
        const saved = v.voice ? await graphs.loadWorkflow(v.voice).catch(() => undefined) : undefined
        const made = await pipeline.voiceJobFor(job.base.chat, job.base.message ?? 'last', { workflow: v.voice, reply: reply.text, seed: job.seed })
        return { kind: 'voice', job: made.job, template: saved?.graph }
      },
      info: infoOf(job)
    })
    return { text: render.image, render }
  }
})

// ---------- edits ----------

/** Puts a change's words into a text: find and put (every place find occurs), or the whole text. Throws in words when find is not there. */
export function edited(text: string, c: Pick<Change, 'find' | 'put' | 'text' | 'name'>, where: string): { text: string; view?: EditView } {
  if (c.text !== undefined) return { text: c.text }
  const find = c.find ?? ''
  const count = find ? text.split(find).length - 1 : 0
  if (!count) throw new Error(`The words of ${c.name} ("${clip(find, 80)}") are not in ${where}.`)
  const at = text.indexOf(find)
  const after = text.split(find).join(c.put ?? '')
  const around = 60
  return {
    text: after,
    view: {
      in: where,
      count,
      before: `${at > around ? '…' : ''}${text.slice(Math.max(0, at - around), at + find.length + around)}${at + find.length + around < text.length ? '…' : ''}`,
      after: `${at > around ? '…' : ''}${after.slice(Math.max(0, at - around), at + (c.put ?? '').length + around)}${at + (c.put ?? '').length + around < after.length ? '…' : ''}`
    }
  }
}

/** A stage result with a change's words in it: its text, and the turn or motion prompt it is part of. */
export function editResult(r: StageResult, c: Change, print: string): StageResult {
  const where = `the ${r.stage.replace('_', ' ')}${r.how === 'record' ? ' on record' : ''}`
  if (r.stage === 'motion_prompt' && r.motion) {
    // every part of the prompt takes the words; find has to be in one of them
    if (c.text !== undefined) return { ...r, print, how: 'edited', text: c.text, motion: { ...r.motion, prompts: [c.text], pieces: undefined }, edit: undefined }
    const joined = edited(r.motion.prompts.join('\n\n'), c, where)
    const prompts = r.motion.prompts.map((p) => p.split(c.find!).join(c.put ?? ''))
    return { ...r, print, how: 'edited', text: prompts.join('\n\n'), motion: { ...r.motion, prompts, pieces: undefined }, edit: joined.view }
  }
  const e = edited(r.text, c, where)
  const swipe = r.swipe ? structuredClone(r.swipe) : undefined
  if (swipe && r.stage === 'reply') swipe.content = e.text
  if (swipe && r.stage === 'caption') {
    if (swipe.director) swipe.director.image.prompt = e.text
    if (swipe.image) swipe.image.prompt = e.text
  }
  return { ...r, print, how: 'edited', text: e.text, swipe, edit: e.view }
}

export const clip = (t: string | undefined, max: number): string => ((t ?? '').length > max ? `${t!.slice(0, max)}…` : (t ?? ''))

/** The rule blocks each stage of a turn reads, by stage. */
export function blocksByStage(): Partial<Record<TurnStage, { id: string; characters: number; rewritten: boolean; packsWithOwn?: string[]; familiesWithOwn?: string[] }[]>> {
  const out: Partial<Record<TurnStage, { id: string; characters: number; rewritten: boolean; packsWithOwn?: string[]; familiesWithOwn?: string[] }[]>> = {}
  for (const b of rules.listRules())
    for (const s of rules.stepsOf(b.id)) {
      // a generator block (rule isolation) is tried as one pack's text: rule:<block>@<pack>, or rule:<block>#<input>@<pack>
      if (rules.perModel(b.id)) {
        // each pack's text of it, by its key; with none, the shape of the key alone
        const own = packs.library().flatMap((p) => Object.entries(p.wording).filter(([k]) => k === b.id || k.startsWith(`${b.id}#`)).map(([k, t]) => ({ id: `${RULE_PREFIX}${k}@${p.id}`, characters: t.text.length, rewritten: true })))
        ;(out[s] ??= []).push(...(own.length ? own : [{ id: `${RULE_PREFIX}${b.id}@<pack id>`, characters: 0, rewritten: false }]))
        continue
      }
      ;(out[s] ??= []).push({ id: `${RULE_PREFIX}${b.id}`, characters: b.text.length, rewritten: b.overridden })
    }
  return out
}

/** The parts of the rulesets that are open for a set of tags, as `what`s by the stage that reads them. */
export function rulesetsByStage(tags: string[]): Partial<Record<TurnStage, { what: string; characters: number }[]>> {
  const out: Partial<Record<TurnStage, { what: string; characters: number }[]>> = {}
  const lib = rulesets.library()
  for (const open of rulesets.openView(tags)) {
    const r = lib.rulesets.find((x) => tagKey(x.tags) === tagKey(open.tags))
    if (!r) continue
    for (const part of RULESET_PARTS) {
      const p = r.parts[part]
      // a generator part's general text is the archive (rule isolation): only its texts for packs are tried
      if (p && !isModelPart(part)) (out[PART_STAGE[part]] ??= []).push({ what: `${RULESET_PREFIX}${tagKey(r.tags)}.${part}`, characters: p.text.length })
      if (part === 'video') for (const [pack, t] of Object.entries(r.videoFor ?? {})) if (!familyOfKey(pack)) (out.motion_prompt ??= []).push({ what: `${RULESET_PREFIX}${tagKey(r.tags)}.video@${pack}`, characters: t.text.length })
      if (part === 'caption') for (const [pack, t] of Object.entries(r.captionFor ?? {})) if (!familyOfKey(pack)) (out.caption ??= []).push({ what: `${RULESET_PREFIX}${tagKey(r.tags)}.caption@${pack}`, characters: t.text.length })
    }
  }
  return out
}
