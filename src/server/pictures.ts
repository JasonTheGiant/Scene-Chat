import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { checkGraph, placeholdersOf, type Graph } from '../lab/graph'
import { modelNeedsOf, type LoraUse, type PictureWorkflowInfo, type Settings } from '../shared/types'
import type { RenderJob } from './comfy'
import type { PickedValue, PictureOptions } from '../shared/stylepage'
import { comfyFor, keptNumbers, pictureDir, PICTURE_NAME, readRecord, writeRecord, type PictureRecord } from './picturerecords'
import { libraryDir } from './store'
import { trialPictureWorkflow } from './trialinputs'
import { negativeFloorNote, withNegativeFloor } from './floors'

/**
 * Pictures from any model (docs/styles.md, slice 2): a picture workflow is a ComfyUI graph in API
 * format with placeholders, adopted into the library (library/picture-workflows) as a video workflow
 * is, and kept apart from the video workflows as the sound workflows are. The app fills in the values
 * below and takes the first picture the graph saves or previews. Which model the graph loads and how
 * it samples is the graph's business. The app has no graph of its own: with no picture workflow set
 * (settings.comfy.workflow ''), no picture is made, and the refusal says how to set one up.
 *
 * A picture built on a reference picture (a character's back and side views; scene pictures when
 * Settings say so) is made with the reference workflow (settings.comfy.referenceWorkflow): a picture
 * workflow whose graph loads the reference picture from {{reference}}, and a second one from
 * {{reference2}} when it has it. With none set, nothing is built on a reference picture.
 *
 * Add-ons go into a slot: the node whose LoRA file name is {{lora}} is copied once per add-on of the
 * picture and the copies are chained in order, each taking the links of the copy before (its first
 * output for its first link input, and so on). With no add-on the node is left out, and what read it
 * reads what it read. A graph without the slot makes its pictures without add-ons; a graph without
 * {{model}} makes them with the model its graph loads.
 *
 * The values that belong to a workflow (the model files, the sampling, the negative prompt, the size,
 * the add-ons) are kept with it: picturerecords.ts.
 */

/** The values the app fills in, by placeholder name. A picture workflow must use prompt; it may use any of the others. */
export const PICTURE_VALUES = {
  prompt: 'the caption of the picture: the positive prompt, as the app wrote it for this picture. Required.',
  negative: 'the negative prompt (Settings, Images: negative; then the negative of the standard path or of the alternate of the picture, and the facing terms after it)',
  seed: 'a whole number, new for each picture',
  width: 'picture width in pixels: the shape the picture is asked in (portrait, square, landscape...) at the size of Settings (megapixels)',
  height: 'picture height in pixels, likewise',
  steps: "sampling steps: the job's own (a trial, a replay), else what the model file needs (Settings, model needs), else Settings",
  cfg: 'guidance scale, likewise',
  sampler: 'sampler name, likewise',
  scheduler: 'scheduler name, likewise',
  model: "the diffusion model file, as ComfyUI lists it: the one a ruleset names for this workflow's pack, else Settings (unet). A graph without it loads its own model, and no other can be given.",
  clip: 'the text encoder file in force (Settings: clip)',
  vae: 'the VAE file in force (Settings: vae)',
  lora: 'the slot for add-ons: the LoRA file name of one loader node. The node is copied once per add-on of the picture and the copies are chained in order, each copy taking its link inputs from the outputs of the copy before (its first output for its first link input, and so on); with no add-on the node is left out and what read it reads what it read. A graph without the slot makes its pictures without add-ons.',
  loraStrength: 'the strength of the add-on of that copy: in the slot node only (in each of its strength inputs that should follow the add-on)',
  reference:
    "the reference picture the picture is built on, as the image input of a LoadImage node (a character's reference picture, or the view of it the shot needs; the user's own when only they are in it). A workflow with it is a reference workflow: it is only run with a reference picture, and pictures from their caption alone are made with another.",
  reference2:
    'a second reference picture, as the image input of another LoadImage node: the user\'s own when both the character and the user are in the picture. Optional: a picture with one reference leaves that LoadImage node out, and every input that reads it, so it has to feed an optional input (an extra image of an edit node).'
} as const

export type PictureValue = keyof typeof PICTURE_VALUES

/** What a picture workflow is, in a few lines: for the lab's guides and descriptions, from PICTURE_VALUES. */
export const PICTURE_VALUES_TEXT = Object.entries(PICTURE_VALUES)
  .map(([k, v]) => `{{${k}}}: ${v}`)
  .join(' ')

const PLACEHOLDER = /^\{\{([a-z][A-Za-z0-9_]{0,30})\}\}$/
const isLink = (v: unknown): v is [string, number] => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'number'
/** A node that saves or previews a picture: what the app takes the picture from. */
const IMAGE_OUTPUT = /^(Save|Preview)Image/

/** The slot for add-ons of a graph: the node with {{lora}}, and its link inputs in order (output k of a copy stands for link input k). */
interface Slot {
  id: string
  links: [string, [string, number]][]
}

function slotOf(graph: Graph): Slot | undefined {
  for (const [id, n] of Object.entries(graph)) if (Object.values(n.inputs).some((v) => v === '{{lora}}')) return { id, links: Object.entries(n.inputs).filter((e): e is [string, [string, number]] => isLink(e[1])) }
  return undefined
}

/** Whether the app can run this graph as a picture workflow; the error says what to change. */
export function checkPictureWorkflow(raw: unknown): Graph {
  const graph = checkGraph(raw)
  const used = placeholdersOf(graph)
  if (!used.includes('prompt')) throw new Error('A picture workflow needs the placeholder "{{prompt}}" as the text of the node that encodes the caption (CLIPTextEncode or the like).')
  const unknown = used.filter((p) => !(p in PICTURE_VALUES))
  if (unknown.length) throw new Error(`The app has no value for: ${unknown.join(', ')}. A picture workflow is given ${Object.keys(PICTURE_VALUES).join(', ')}. Anything else has to be a fixed value in the graph.`)
  if (used.includes('reference2') && !used.includes('reference')) throw new Error('"{{reference2}}" is the second reference picture: a workflow with it needs "{{reference}}" for the first.')
  for (const r of ['reference', 'reference2'])
    for (const [id, n] of Object.entries(graph))
      for (const [k, v] of Object.entries(n.inputs))
        if (v === `{{${r}}}` && (k !== 'image' || !/LoadImage/.test(n.class_type))) throw new Error(`"{{${r}}}" is in node ${id} input "${k}" (${n.class_type}): a reference picture is given as the image input of a LoadImage node, as ComfyUI loads an uploaded picture.`)
  if (!Object.values(graph).some((n) => IMAGE_OUTPUT.test(n.class_type)))
    throw new Error('A picture workflow needs a node that saves or previews its picture (SaveImage or PreviewImage): the app takes the first picture it puts out. This graph has none.')
  // the slot for add-ons: one input of one node
  const slots = Object.entries(graph).flatMap(([id, n]) => Object.entries(n.inputs).filter(([, v]) => v === '{{lora}}').map(([k]) => `${id}.${k}`))
  if (slots.length > 1) throw new Error(`"{{lora}}" is in ${slots.join(' and ')}: it marks the one loader node that add-ons are chained from, so it is in one input of one node.`)
  const strengths = Object.entries(graph).filter(([, n]) => Object.values(n.inputs).some((v) => v === '{{loraStrength}}'))
  const slot = slotOf(graph)
  if (strengths.some(([id]) => id !== slot?.id))
    throw new Error(`"{{loraStrength}}" is in node ${strengths.map(([id]) => id).join(', ')}, which is not the slot for add-ons${slot ? ` (node ${slot.id})` : ' (there is none: no node has "{{lora}}")'}: it is the strength of the add-on of the slot node, and nowhere else.`)
  if (slot) {
    if (!slot.links.length) throw new Error(`The slot for add-ons (node ${slot.id}, ${graph[slot.id].class_type}) takes no link from another node: add-ons are chained from what it is given (the model, and the text encoder), so it needs them as links.`)
    for (const [id, n] of Object.entries(graph))
      for (const [k, v] of Object.entries(n.inputs))
        if (isLink(v) && v[0] === slot.id && v[1] >= slot.links.length)
          throw new Error(`Node ${id} input "${k}" reads output ${v[1]} of the slot for add-ons (node ${slot.id}), which takes ${slot.links.length} link input${slot.links.length === 1 ? '' : 's'}: a picture with no add-on leaves the slot out, and what read its output ${v[1]} would read nothing. Output k of the slot stands for its link input k.`)
  }
  return graph
}

const MODEL_FILE = /\.(safetensors|sft|gguf|ckpt|pt|pth|bin)$/i

/** The model files a graph loads, by kind, as its inputs name them. */
export function graphModels(graph: Graph): { kind: 'diffusion_model' | 'checkpoint' | 'text_encoder' | 'vae' | 'lora'; name: string }[] {
  const out: { kind: 'diffusion_model' | 'checkpoint' | 'text_encoder' | 'vae' | 'lora'; name: string }[] = []
  for (const n of Object.values(graph)) {
    const c = n.class_type.toLowerCase()
    for (const [input, v] of Object.entries(n.inputs)) {
      if (typeof v !== 'string' || !MODEL_FILE.test(v)) continue
      const i = input.toLowerCase()
      const kind = /lora/.test(i) || /lora/.test(c) ? 'lora' : /vae/.test(i) ? 'vae' : /clip|text_encoder|t5/.test(i) ? 'text_encoder' : /ckpt|checkpoint/.test(i) || /checkpoint/.test(c) ? 'checkpoint' : /unet|diffusion|model_name/.test(i) || /unet|diffusionmodel/.test(c) ? 'diffusion_model' : undefined
      if (kind && !out.some((m) => m.kind === kind && m.name === v)) out.push({ kind, name: v })
    }
  }
  return out
}

/** The diffusion model (or checkpoint) a graph loads by itself, when it is fixed in it. */
const fixedModel = (graph: Graph): string | undefined => graphModels(graph).find((m) => m.kind === 'diffusion_model' || m.kind === 'checkpoint')?.name

/** A picture workflow as the app reads it: the library's, or one a trial tries without adopting it. */
function recordOf(name: string): PictureRecord | undefined {
  const tried = trialPictureWorkflow(name)
  if (tried) return { name, description: tried.description, adoptedAt: '', placeholders: placeholdersOf(tried.graph), graph: tried.graph }
  return readRecord(name)
}

/** An adopted picture workflow; the error says what there is. */
export function loadPictureWorkflow(name: string): PictureRecord {
  const r = recordOf(name)
  if (r) return r
  const have = listPictureWorkflows().map((w) => w.name)
  throw new Error(`The picture workflow "${name}" is not in the library: nothing can be made with it. ${have.length ? `The adopted picture workflows: ${have.join(', ')}.` : 'No picture workflow is adopted.'} Adopt it again, or pick another in Settings → Pictures.`)
}

const infoOf = (r: PictureRecord): PictureWorkflowInfo => {
  const used = placeholdersOf(r.graph)
  const model = used.includes('model') ? undefined : fixedModel(r.graph)
  const floor = negativeFloorNote(r.name, r.graph)
  return { name: r.name, description: r.description ?? '', adoptedAt: r.adoptedAt ?? '', placeholders: used, addOns: used.includes('lora'), takesModel: used.includes('model'), ...(model ? { model } : {}), ...(r.numbers ? { numbers: r.numbers } : {}), ...(floor ? { noNegative: floor } : {}), ...(used.includes('reference') ? { reference: true } : {}) }
}

/** What the app knows of a picture workflow: its placeholders, whether it takes add-ons and a model. undefined when it is not there. */
export const pictureInfo = (name: string): PictureWorkflowInfo | undefined => {
  const r = recordOf(name)
  return r ? infoOf(r) : undefined
}

/** The adopted picture workflows. */
export function listPictureWorkflows(): PictureWorkflowInfo[] {
  let names: string[] = []
  try {
    names = readdirSync(pictureDir()).filter((n) => n.endsWith('.json')).sort()
  } catch {
    return []
  }
  return names.flatMap((n) => {
    const r = readRecord(n.slice(0, -5))
    return r ? [infoOf(r)] : []
  })
}

/**
 * Copies a workflow into the library, where the app runs it from. Adopting a name again replaces that
 * copy and keeps the values kept with it. A name is a picture workflow's or a video workflow's, never
 * both.
 */
export function adoptPictureWorkflow(wf: { name: string; description: string; graph: unknown }): PictureWorkflowInfo {
  if (!PICTURE_NAME.test(wf.name)) throw new Error('A workflow name is lowercase letters, digits and dashes, 2-41 characters. Nothing was adopted.')
  if (existsSync(join(libraryDir(), 'workflows', `${wf.name}.json`)))
    throw new Error(`"${wf.name}" is the name of an adopted video workflow: a name is a picture workflow's or a video workflow's, never both. Save the picture workflow under another name (save_workflow), and adopt that. Nothing was adopted.`)
  const graph = checkPictureWorkflow(wf.graph)
  const was = readRecord(wf.name)
  const r: PictureRecord = { name: wf.name, description: String(wf.description ?? '').trim().slice(0, 400), adoptedAt: new Date().toISOString(), placeholders: placeholdersOf(graph), graph, ...(was?.numbers ? { numbers: was.numbers } : {}) }
  writeRecord(r)
  return infoOf(r)
}

/** The placeholders a page offers a choice of files or names for, and the node input each one stands in. */
export const PICKED_VALUES: readonly PickedValue[] = ['model', 'clip', 'vae', 'lora', 'sampler', 'scheduler']

/**
 * Where an adopted picture workflow takes each value that is picked from a list: the class of the node
 * and the input that holds its placeholder (the first such node). For the Settings page (slice 5 of
 * styles), which asks ComfyUI for the choices of exactly these inputs, so that a picker offers what the
 * workflow's own loaders load.
 */
export function pickedInputs(name: string): { value: PickedValue; classType: string; input: string }[] {
  const r = recordOf(name)
  if (!r) return []
  const out: { value: PickedValue; classType: string; input: string }[] = []
  for (const value of PICKED_VALUES)
    for (const n of Object.values(r.graph)) {
      const input = Object.entries(n.inputs).find(([, v]) => v === `{{${value}}}`)?.[0]
      if (input) {
        out.push({ value, classType: n.class_type, input })
        break
      }
    }
  return out
}

/**
 * What the Settings page offers for a picture workflow: which values it takes, the choices for each
 * picked one as ComfyUI's node info gives them (asked one node class at a time), and the values kept
 * with it (what comes back when it is picked). '' is none: it takes nothing and offers nothing.
 */
export async function pictureOptions(
  raw: unknown,
  nodeOptions: (classType: string) => Promise<Record<string, string[]>>
): Promise<PictureOptions> {
  const name = typeof raw === 'string' ? raw.trim() : ''
  if (!name) return { workflow: '', takes: [], options: {}, comfy: true, kept: keptNumbers('') }
  const info = pictureInfo(name)
  if (!info) throw new Error(`There is no adopted picture workflow "${name}". The adopted ones: ${listPictureWorkflows().map((w) => w.name).join(', ') || 'none'}.`)
  const options: Partial<Record<PickedValue, string[]>> = {}
  let comfy = true
  const asked = new Map<string, Record<string, string[]>>()
  for (const p of pickedInputs(name)) {
    if (!comfy) break
    try {
      if (!asked.has(p.classType)) asked.set(p.classType, await nodeOptions(p.classType))
      const list = asked.get(p.classType)![p.input]
      if (list) options[p.value] = list
    } catch {
      // ComfyUI is not answering: the page says the lists are empty, and what is set stays as it is
      comfy = false
    }
  }
  return { workflow: name, takes: info.placeholders, options, comfy, kept: keptNumbers(name), ...(info.model ? { model: info.model } : {}) }
}

// ---------- what a workflow in force takes ----------

/** The picture workflow in force: '' when none is set up. */
export const workflowIn = (settings: Pick<Settings, 'comfy'>): string => settings.comfy.workflow ?? ''

/** The reference workflow in force: '' when none is set up (nothing is built on a reference picture). */
export const referenceWorkflowIn = (settings: Pick<Settings, 'comfy'>): string => settings.comfy.referenceWorkflow ?? ''

/** Scene pictures are built on reference pictures when Settings say so and a reference workflow is set up. */
export const referencesOn = (settings: Pick<Settings, 'comfy'>): boolean => !!settings.comfy.useReference && takesReferences(settings)

/** Whether a picture can be built on a reference picture at all: a reference workflow is set up, and it is in the library. */
export const takesReferences = (settings: Pick<Settings, 'comfy'>): boolean => {
  const name = referenceWorkflowIn(settings)
  return !!name && !!recordOf(name)
}

/** The refusal of something that needs a reference picture, when no reference workflow is set up. */
export const noReference = (_settings: Pick<Settings, 'comfy'>, what: string): string =>
  `${what} needs a reference picture, and no reference workflow is set up: a picture workflow that builds a picture on a reference picture ({{reference}}), set in Settings → Pictures. Nothing was made. The lab can find and set one up for the model in use.`

/** The refusal of a picture when no picture workflow is set up. */
export const NO_WORKFLOW = 'No picture workflow is set up yet, so no picture can be made. Have the lab set up pictures (it finds a model that fits this PC and builds its workflow), or adopt a picture workflow in Settings → Pictures.'

/**
 * The picture workflow a job runs on: the one it names (a trial tries one), else the reference
 * workflow when it is built on reference pictures, else the one in force. Refused in words when there
 * is none, or when the one named cannot take what the job gives (a reference picture, or none).
 * quiet: '' instead of a refusal, for keys and labels made before a job is whole.
 */
export function jobWorkflow(settings: Pick<Settings, 'comfy'>, job: Pick<RenderJob, 'workflow' | 'references'>, o: { quiet?: boolean } = {}): string {
  const refs = !!job.references?.length
  const name = job.workflow || (refs ? referenceWorkflowIn(settings) : workflowIn(settings))
  if (o.quiet) return name
  if (!name) throw new Error(refs ? noReference(settings, 'This picture') : NO_WORKFLOW)
  return name
}

/**
 * The text encoders the picture workflow in force loads with a single-file loader (CLIPLoader), with
 * the type it loads each as: what ComfyUI can be asked to write with (comfy.textEncoders). A file
 * given as {{clip}} is the one in Settings.
 */
export function textEncodersOf(settings: Pick<Settings, 'comfy'>): { file: string; type: string }[] {
  const name = workflowIn(settings)
  const r = name ? recordOf(name) : undefined
  if (!r) return []
  const out: { file: string; type: string }[] = []
  for (const n of Object.values(r.graph)) {
    if (n.class_type !== 'CLIPLoader') continue
    const file = n.inputs.clip_name === '{{clip}}' ? settings.comfy.clip : n.inputs.clip_name
    const type = n.inputs.type
    if (typeof file === 'string' && file && typeof type === 'string' && type && !out.some((e) => e.file === file)) out.push({ file, type })
  }
  return out
}

/**
 * What the workflow in force does with a picture's model and add-ons: the model it is made with (the
 * one given, or the one its graph loads when it takes none), the add-ons it is made with, and what was
 * asked and is left out, in words. With none set up, what is asked is kept as it is (nothing is made).
 */
export function fitTo(settings: Pick<Settings, 'comfy'>, o: { unet: string; loras: LoraUse[]; askedModel?: string }): { unet: string; loras: LoraUse[]; leftOut: string[] } {
  const name = workflowIn(settings)
  if (!name) return { unet: o.unet, loras: o.loras, leftOut: [] }
  const r = recordOf(name)
  if (!r) return { unet: o.unet, loras: o.loras, leftOut: [] }
  const used = placeholdersOf(r.graph)
  const leftOut: string[] = []
  let loras = o.loras
  const asked = o.loras.filter((l) => l.strength !== 0)
  if (asked.length && !used.includes('lora')) {
    leftOut.push(`the add-ons ${asked.map((l) => l.name).join(', ')}: the picture workflow "${name}" has no slot for add-ons (no node with {{lora}})`)
    loras = []
  }
  let unet = o.unet
  if (!used.includes('model')) {
    const fixed = fixedModel(r.graph) ?? ''
    if (o.askedModel && o.askedModel !== fixed) leftOut.push(`the model ${o.askedModel}: the picture workflow "${name}" loads its own model${fixed ? ` (${fixed})` : ''} and takes none ({{model}})`)
    unet = fixed
  }
  return { unet, loras, leftOut }
}

/**
 * What a change of a picture's making asks of the workflow in force, refused in words when it has no
 * input for it (the lab: a render, a single shot, a trial). undefined: it can be made.
 */
export function cannotTake(settings: Pick<Settings, 'comfy'>, change: { unet?: string; loras?: LoraUse[]; steps?: number; cfg?: number; sampler?: string; scheduler?: string; references?: boolean }): string | undefined {
  const name = change.references ? referenceWorkflowIn(settings) : workflowIn(settings)
  if (!name) return change.references ? noReference(settings, 'This picture') : NO_WORKFLOW
  const r = recordOf(name)
  if (!r) return `The picture workflow "${name}" is not in the library. Nothing was made.`
  const used = placeholdersOf(r.graph)
  const no: string[] = []
  if (change.references && !placeholdersOf(r.graph).includes('reference')) no.push('a reference picture (it has no {{reference}}: the reference workflow, Settings → Pictures, builds a picture on one)')
  if (change.unet !== undefined && !used.includes('model')) no.push(`a model (it has no {{model}}: it loads ${fixedModel(r.graph) ?? 'its own'})`)
  if (change.loras?.some((l) => l.strength !== 0) && !used.includes('lora')) no.push('add-ons (it has no slot for them: no node with {{lora}})')
  for (const k of ['steps', 'cfg', 'sampler', 'scheduler'] as const) if (change[k] !== undefined && !used.includes(k)) no.push(`${k} (it has no {{${k}}}: the number is fixed in its graph)`)
  return no.length ? `The picture workflow "${name}" in force takes no ${no.join(', no ')}. Nothing was made: the same call fails the same way. Try it with a workflow that takes it (picture_workflow), or save a workflow whose graph has the placeholder.` : undefined
}

// ---------- the graph a job runs ----------

/**
 * The settings a job is made with: those for the workflow it names, when it names another than the
 * settings are for. The reference workflow is never in force on its own: it runs with the values of
 * the picture workflow in force (its model files, add-ons and sampling), as a second graph of the same
 * model, and its own graph fixes whatever differs.
 */
export const settingsForJob = (settings: Settings, job: Pick<RenderJob, 'workflow'>): Settings =>
  !job.workflow || job.workflow === workflowIn(settings) || job.workflow === referenceWorkflowIn(settings) ? settings : { ...settings, comfy: comfyFor(settings.comfy, job.workflow) }

/** The values a job gives an adopted workflow's placeholders. */
function valuesOf(settings: Settings, job: RenderJob, r: PictureRecord): Record<string, unknown> {
  const c = settings.comfy
  const used = placeholdersOf(r.graph)
  const model = used.includes('model') ? job.unet || c.unet : fixedModel(r.graph)
  const needs = model ? modelNeedsOf(c.modelNeeds, model) : undefined
  for (const [k, v] of [
    ['model', model],
    ['clip', c.clip],
    ['vae', c.vae]
  ] as const)
    if (used.includes(k) && !v) throw new Error(`The picture workflow "${r.name}" takes the ${k === 'model' ? 'diffusion model' : k === 'clip' ? 'text encoder' : 'VAE'} file from the app ({{${k}}}), and none is set for it: set one in Settings, Images (${k === 'model' ? 'unet' : k}) while this workflow is in force. Nothing was made.`)
  return {
    prompt: job.prompt,
    negative: withNegativeFloor(job.negative),
    seed: job.seed,
    width: job.width,
    height: job.height,
    // what the job says, else what this diffusion model needs, else the general settings
    steps: job.steps ?? needs?.steps ?? c.steps,
    cfg: job.cfg ?? needs?.cfg ?? c.cfg,
    sampler: job.sampler || needs?.sampler || c.sampler,
    scheduler: job.scheduler || needs?.scheduler || c.scheduler,
    model,
    clip: c.clip,
    vae: c.vae,
    reference: job.references?.[0],
    reference2: job.references?.[1]
  }
}

/** A graph without the node that loads {{reference2}}, and without every input that reads it: a picture with one reference picture. */
function withoutSecondReference(graph: Graph): Graph {
  const gone = new Set(Object.entries(graph).filter(([, n]) => Object.values(n.inputs).includes('{{reference2}}')).map(([id]) => id))
  const out: Graph = {}
  for (const [id, n] of Object.entries(graph)) {
    if (gone.has(id)) continue
    out[id] = { class_type: n.class_type, inputs: Object.fromEntries(Object.entries(n.inputs).filter(([, v]) => !(isLink(v) && gone.has(v[0])))) }
  }
  return out
}

/** The slot of a graph with these add-ons: copied once per add-on and chained, or left out with what read it joined to what it read. */
function withAddOns(graph: Graph, slot: Slot, loras: LoraUse[]): Graph {
  const out: Graph = Object.fromEntries(Object.entries(graph).map(([id, n]) => [id, { class_type: n.class_type, inputs: { ...n.inputs } }]))
  const node = graph[slot.id]
  const linkIndex = new Map(slot.links.map(([k], i) => [k, i]))
  if (!loras.length) {
    delete out[slot.id]
    for (const n of Object.values(out)) for (const [k, v] of Object.entries(n.inputs)) if (isLink(v) && v[0] === slot.id) n.inputs[k] = [...slot.links[v[1]][1]]
    return out
  }
  // the copies: the slot node's own id for the first, then ids after the highest number in the graph
  let next = Math.max(0, ...Object.keys(graph).map((id) => (/^\d+$/.test(id) ? Number(id) : 0))) + 1
  const ids = loras.map((_, i) => {
    if (i === 0) return slot.id
    while (String(next) in graph) next++
    return String(next++)
  })
  loras.forEach((l, i) => {
    const inputs: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(node.inputs)) {
      if (v === '{{lora}}') inputs[k] = l.name
      else if (v === '{{loraStrength}}') inputs[k] = l.strength
      else if (i > 0 && linkIndex.has(k)) inputs[k] = [ids[i - 1], linkIndex.get(k)!]
      else inputs[k] = Array.isArray(v) ? [...v] : v
    }
    out[ids[i]] = { class_type: node.class_type, inputs }
  })
  const copies = new Set(ids)
  const last = ids[ids.length - 1]
  for (const [id, n] of Object.entries(out)) {
    if (copies.has(id)) continue
    for (const [k, v] of Object.entries(n.inputs)) if (isLink(v) && v[0] === slot.id) n.inputs[k] = [last, v[1]]
  }
  return out
}

/**
 * The graph a render job runs on an adopted picture workflow: its placeholders filled, its slot for
 * add-ons expanded. Synchronous: the workflow is read from the library with a stamp cache.
 */
export function pictureGraph(settings: Settings, job: RenderJob, name: string): Graph {
  const r = loadPictureWorkflow(name)
  const used = placeholdersOf(r.graph)
  const refs = job.references?.length ?? 0
  if (refs && !used.includes('reference'))
    throw new Error(`The picture workflow "${name}" takes no reference picture (it has no {{reference}}), and this picture is built on one. Nothing was made. Set a workflow that takes one as the reference workflow (Settings → Pictures).`)
  if (!refs && used.includes('reference'))
    throw new Error(`The picture workflow "${name}" builds a picture on a reference picture ({{reference}}), and this picture has none: it is a reference workflow, not one to make pictures from their caption with. Nothing was made.`)
  const values = valuesOf(settings, job, r)
  const loras = (job.loras ?? []).filter((l) => l.strength !== 0)
  const slot = slotOf(r.graph)
  if (loras.length && !slot) throw new Error(`The picture workflow "${name}" has no slot for add-ons (no node with {{lora}}), and this picture asks for ${loras.map((l) => l.name).join(', ')}. Nothing was made.`)
  const own = refs < 2 && used.includes('reference2') ? withoutSecondReference(r.graph) : r.graph
  const graph = slot ? withAddOns(own, slot, loras) : own
  const out: Graph = {}
  for (const [id, n] of Object.entries(graph)) {
    const inputs: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(n.inputs)) {
      const m = typeof v === 'string' ? PLACEHOLDER.exec(v) : null
      inputs[k] = m ? values[m[1]] : v
    }
    out[id] = { class_type: n.class_type, inputs }
  }
  return out
}

/** The sampler settings an adopted workflow's graph runs a job with, as far as its graph says them: a field it does not say is left out. */
export function pictureSampling(settings: Settings, job: RenderJob, name: string): { steps?: number; cfg?: number; sampler?: string; scheduler?: string } {
  const graph = pictureGraph(settings, job, name)
  const first = (key: string, type: 'number' | 'string'): unknown => {
    for (const n of Object.values(graph)) {
      const v = n.inputs[key]
      if (typeof v === type) return v
    }
    return undefined
  }
  const steps = first('steps', 'number') as number | undefined
  const cfg = first('cfg', 'number') as number | undefined
  const sampler = first('sampler_name', 'string') as string | undefined
  const scheduler = first('scheduler', 'string') as string | undefined
  return { ...(steps !== undefined ? { steps } : {}), ...(cfg !== undefined ? { cfg } : {}), ...(sampler !== undefined ? { sampler } : {}), ...(scheduler !== undefined ? { scheduler } : {}) }
}

/** The model files a job loads on an adopted workflow, read from its graph as it runs. */
export const pictureModels = (settings: Settings, job: RenderJob, name: string): { kind: 'diffusion_model' | 'checkpoint' | 'text_encoder' | 'vae' | 'lora'; name: string }[] => graphModels(pictureGraph(settings, job, name))

/**
 * What a render on an adopted workflow is, for the times kept of it (comfy.imageKey): the workflow, its
 * model, the size and the steps. It is asked before a job is whole (the bar of a turn), so nothing is
 * filled and nothing is refused here.
 */
export function pictureKey(settings: Settings, job: Pick<RenderJob, 'unet' | 'width' | 'height' | 'steps'>, name: string): string {
  const r = recordOf(name)
  if (!r) return `image:workflow:${name}:${job.width}x${job.height}`
  const c = settings.comfy
  const used = placeholdersOf(r.graph)
  const model = used.includes('model') ? job.unet || c.unet : (fixedModel(r.graph) ?? '')
  const fixedSteps = Object.values(r.graph).find((n) => typeof n.inputs.steps === 'number')?.inputs.steps
  const steps = used.includes('steps') ? (job.steps ?? modelNeedsOf(c.modelNeeds, model)?.steps ?? c.steps) : (fixedSteps ?? '')
  return `image:workflow:${name}:${model}:${job.width}x${job.height}:${steps}`
}
