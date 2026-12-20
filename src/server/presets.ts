import { alternateNegatives } from '../shared/styles'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as civitai from '../lab/civitai'
import { loadConfig, type LabConfig } from '../lab/config'
import * as hf from '../lab/huggingface'
import {
  bytesText,
  cleanFiles,
  modelFileName,
  PRESET_FOLDERS,
  PRESET_FORMAT,
  PRESET_SECTIONS,
  PRESET_TEXT_KEYS,
  PRESET_VERSION,
  sourceFromLink,
  sourceLink,
  type ModelPreset,
  type PresetFetch,
  type PresetFile,
  type PresetFolder,
  type PresetImage,
  type PresetJob,
  type PresetSection,
  type PresetSource,
  type PresetStatus,
  type PresetText,
  type PresetTextStatus,
  type PresetVideo,
  type PresetView,
  type PresetWording,
  type PresetWorkflow,
  wordingSection
} from '../shared/presets'
import type { PackFile } from '../shared/packs'
import type { PresetFileStatus } from '../shared/presets'
import { COMFY_PREFIX, isComfyModel, isLocalModel, type ComfyModelLists, type ConditionalLora, type LoraUse, type ModelNeeds, type ORModel, type Settings, THINKING_CHOICES, type Thinking } from '../shared/types'
import * as comfy from './comfy'
import { broadcast } from './events'
import { listModels } from './openrouter'
import './prompts' // declares the instruction blocks (rules.ts) a preset can carry the wording of
import * as rules from './rules'
import { DEFAULT_SETTINGS, libraryDir, saveSettings, savedSettings, uid } from './store'
import * as videos from './video'

/**
 * Model presets: the models the app runs with and the settings that belong to them, saved under a
 * name, so that a setup can be put back, switched to, and handed to someone else.
 *
 * A preset is one JSON file (library/presets/<id>.json; exported, the same without what only this
 * PC knows). It holds up to three sections, each a slice of the settings: the text models, the image
 * models with their LoRAs and sampler settings, and the video profiles together with the workflows
 * they name. Beside them it lists every model file those sections need: folder, name, size, SHA-256
 * and, where one is known, the place it can be fetched from.
 *
 * A file that is not on this PC is fetched from that place: a Civitai version or a file of a Hugging
 * Face repository, and nothing else. The download goes through the lab's own download code
 * (src/lab/civitai.ts, huggingface.ts), so the same rules hold as for anything the lab fetches:
 * safetensors only, checked against the hash the site lists, nothing Civitai flags as a real person
 * or a minor. On top of that the hash has to be the one the preset names. That is what makes a preset
 * from someone else safe to fetch for: it can point at a file, not make the app take another one.
 *
 * A preset can also carry the instruction wording that was written for its models (the blocks of
 * rules.ts the lab rewrites), but only when the owner ticks it: that text is then in the file. It
 * goes with the image and video sections, and is applied with them unless the owner leaves it out.
 *
 * What cannot be fetched (no place named, or the place no longer has the file) is handed to the lab's
 * orchestrator as a message (labRequest), which looks for it with its own tools and records what it
 * found with preset_file.
 */

const dir = (): string => join(libraryDir(), 'presets')
const ID = /^[a-f0-9]{16}$/
const fileOf = (id: string): string => {
  if (typeof id !== 'string' || !ID.test(id)) throw new Error('No such preset')
  return join(dir(), `${id}.json`)
}

async function writeJson(file: string, data: unknown): Promise<void> {
  await mkdir(dir(), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
  await rename(tmp, file)
}

// ---------- reading a preset: nothing in it is taken on trust ----------

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').slice(0, max) : '')
const line = (v: unknown, max: number): string => text(v, max).replace(/[\u0000-\u001f]/g, ' ').trim()
const within = (v: unknown, min: number, max: number, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback)
const optional = (v: unknown, min: number, max: number): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined)
const record = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)
const array = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : [])

/** A model file as ComfyUI names it; what could lead out of the models folder is refused (shared/presets.ts, where a model pack's files are read the same way). */
const modelName = modelFileName
/** A sampler or scheduler name. */
const optionName = (v: unknown, fallback: string): string => (typeof v === 'string' && /^[A-Za-z0-9_ .+-]{1,60}$/.test(v) ? v : fallback)

/** A job's thinking choice; anything else (a preset from before there was one) is the model's default. */
const thinkingOf = (v: unknown): Thinking => (THINKING_CHOICES.includes(v as Thinking) ? (v as Thinking) : 'default')

function cleanText(v: unknown): PresetText | undefined {
  const o = record(v)
  if (!o) return undefined
  const d = DEFAULT_SETTINGS.openrouter
  const directorModel = line(o.directorModel, 200)
  const writerModel = line(o.writerModel, 200)
  if (!directorModel || !writerModel) throw new Error('The text part of the preset names no director or no writer model.')
  return {
    directorModel,
    writerModel,
    imagePromptModel: line(o.imagePromptModel, 200),
    directorTemperature: within(o.directorTemperature, 0, 2, d.directorTemperature),
    writerTemperature: within(o.writerTemperature, 0, 2, d.writerTemperature),
    writerMaxTokens: Math.round(within(o.writerMaxTokens, 50, 32_000, d.writerMaxTokens)),
    directorThinking: thinkingOf(o.directorThinking),
    writerThinking: thinkingOf(o.writerThinking),
    captionThinking: thinkingOf(o.captionThinking)
  }
}

const cleanLoras = (v: unknown): LoraUse[] =>
  array(v, 40).flatMap((x) => {
    const o = record(x)
    const name = modelName(o?.name)
    return name ? [{ name, strength: within(o?.strength, -4, 4, 1) }] : []
  })

function cleanNeeds(v: unknown): ModelNeeds[] {
  return array(v, 120).flatMap((x) => {
    const o = record(x)
    const name = modelName(o?.name)
    if (!o || !name) return []
    const n: ModelNeeds = { name }
    const steps = optional(o.steps, 1, 200)
    if (steps !== undefined) n.steps = Math.round(steps)
    const cfg = optional(o.cfg, 0, 30)
    if (cfg !== undefined) n.cfg = cfg
    if (optionName(o.sampler, '')) n.sampler = optionName(o.sampler, '')
    if (optionName(o.scheduler, '')) n.scheduler = optionName(o.scheduler, '')
    const strength = optional(o.strength, -4, 4)
    if (strength !== undefined) n.strength = strength
    if (text(o.trigger, 400).trim()) n.trigger = text(o.trigger, 400).trim()
    if (text(o.note, 600).trim()) n.note = text(o.note, 600).trim()
    return [n]
  })
}

function cleanImage(v: unknown): PresetImage | undefined {
  const o = record(v)
  if (!o) return undefined
  const d = DEFAULT_SETTINGS.comfy
  const unet = modelName(o.unet)
  const clip = modelName(o.clip)
  const vae = modelName(o.vae)
  // the values a picture workflow takes from the app ({{model}}, {{clip}}, {{vae}}): a workflow that loads its own files takes none
  return {
    unet,
    clip,
    vae,
    steps: Math.round(within(o.steps, 1, 200, d.steps)),
    cfg: within(o.cfg, 0, 30, d.cfg),
    sampler: optionName(o.sampler, d.sampler),
    scheduler: optionName(o.scheduler, d.scheduler),
    negative: text(o.negative, 4000),
    standardNegative: text(o.standardNegative, 4000),
    alternateNegatives: alternateNegatives(o.alternateNegatives) ?? {},
    loras: cleanLoras(o.loras),
    loraLibrary: array(o.loraLibrary, 60).flatMap((x): ConditionalLora[] => {
      const l = record(x)
      const name = modelName(l?.name)
      const trigger = text(l?.trigger, 400).trim()
      return l && name ? [{ name, strength: within(l.strength, -4, 4, 1), when: text(l.when, 600).trim(), ...(trigger ? { trigger } : {}) }] : []
    }),
    modelNeeds: cleanNeeds(o.modelNeeds)
  }
}

const WORKFLOW_NAME = /^[a-z0-9][a-z0-9-]{1,40}$/
const workflowName = (v: unknown): string => (typeof v === 'string' && WORKFLOW_NAME.test(v) ? v : '')

function cleanVideo(v: unknown): PresetVideo | undefined {
  const o = record(v)
  const s = record(o?.settings)
  if (!o || !s) return undefined
  const settings = videos.cleanVideoSettings(s as Partial<Settings['video']>)
  for (const p of videos.profilesOf(settings)) {
    p.workflow = workflowName(p.workflow)
    p.endWorkflow = workflowName(p.endWorkflow)
    p.extendWorkflow = workflowName(p.extendWorkflow)
    p.interpolation = modelName(p.interpolation)
    p.negative = text(p.negative, 4000)
    // a variant's workflow name is checked where the settings are (video.ts); what it has of its own, here like the profile's
    for (const variant of p.variants ?? []) {
      if (variant.interpolation !== undefined) variant.interpolation = modelName(variant.interpolation)
      if (variant.negative !== undefined) variant.negative = text(variant.negative, 4000)
    }
  }
  // four profiles with up to three workflows each, and their variants
  const workflows = array(o.workflows, 36).flatMap((x): PresetWorkflow[] => {
    const w = record(x)
    const name = workflowName(w?.name)
    if (!w || !name) return []
    // the same check as for a workflow the lab adopts: a graph the app can fill in and run
    return [{ name, description: text(w.description, 400).trim(), graph: videos.checkVideoWorkflow(w.graph) }]
  })
  return { settings, workflows }
}

const BLOCK_ID = /^[a-z][a-z0-9.-]{1,60}$/

function cleanWording(v: unknown): PresetWording | undefined {
  const o = record(v)
  if (!o) return undefined
  const blocks = [...new Set(array(o.blocks, 80).filter((x): x is string => typeof x === 'string' && BLOCK_ID.test(x)))]
  const rewritten: PresetWording['rewritten'] = []
  for (const x of array(o.rewritten, 80)) {
    const r = record(x)
    const body = text(r?.text, 30_000).trim()
    if (r && typeof r.id === 'string' && blocks.includes(r.id) && body && !rewritten.some((y) => y.id === r.id)) rewritten.push({ id: r.id, text: body })
  }
  return blocks.length ? { blocks, rewritten } : undefined
}

/** A preset from a file: every value checked, or an error that says what is wrong with it. */
function cleanPreset(raw: unknown): ModelPreset {
  const o = record(raw)
  if (!o || o.format !== PRESET_FORMAT) throw new Error('That is not a Scene Chat model preset.')
  if (typeof o.version === 'number' && o.version > PRESET_VERSION) throw new Error('That preset was saved by a newer version of Scene Chat than this one.')
  const p: ModelPreset = {
    format: PRESET_FORMAT,
    version: PRESET_VERSION,
    id: typeof o.id === 'string' && ID.test(o.id) ? o.id : uid(),
    name: line(o.name, 80) || 'Preset',
    description: text(o.description, 1000).trim(),
    savedAt: typeof o.savedAt === 'string' && !Number.isNaN(Date.parse(o.savedAt)) ? new Date(o.savedAt).toISOString() : new Date().toISOString(),
    files: cleanFiles(o.files)
  }
  if (typeof o.importedAt === 'string' && !Number.isNaN(Date.parse(o.importedAt))) p.importedAt = new Date(o.importedAt).toISOString()
  const t = cleanText(o.text)
  const i = cleanImage(o.image)
  const v = cleanVideo(o.video)
  if (t) p.text = t
  if (i) p.image = i
  if (v) p.video = v
  // wording goes with the image and video models: without either there is nothing for it to go with
  const w = i || v ? cleanWording(o.wording) : undefined
  if (w) p.wording = w
  if (!t && !i && !v) throw new Error('That preset is empty: it holds no text, image or video models.')
  return p
}

async function load(id: string): Promise<ModelPreset> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(fileOf(id), 'utf8'))
  } catch {
    throw new Error('That preset no longer exists')
  }
  return { ...cleanPreset(raw), id }
}

/** By id, or by name as the owner knows it (the lab's tools). */
async function find(nameOrId: string): Promise<ModelPreset> {
  const wanted = String(nameOrId ?? '').trim()
  if (ID.test(wanted) && existsSync(fileOf(wanted))) return load(wanted)
  const all = await all_()
  const hits = all.filter((p) => p.name.toLowerCase() === wanted.toLowerCase())
  if (hits.length === 1) return hits[0]
  throw new Error(hits.length ? `${hits.length} presets are named "${wanted}": use the id.` : `No preset "${wanted}". Presets: ${all.map((p) => `${p.name} (${p.id})`).join(', ') || 'none'}`)
}

/** Every preset as it is saved, without asking what of it this PC has (the Models view reads which files and models they name). */
export const saved = (): Promise<ModelPreset[]> => all_()

async function all_(): Promise<ModelPreset[]> {
  let names: string[] = []
  try {
    names = (await readdir(dir())).filter((n) => /^[a-f0-9]{16}\.json$/.test(n))
  } catch {
    return []
  }
  const out: ModelPreset[] = []
  for (const n of names) {
    try {
      out.push(await load(n.slice(0, -5)))
    } catch {
      /* not a preset file */
    }
  }
  return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt))
}

// ---------- where a model file is on this PC ----------

/** ComfyUI reads some kinds of model from two folders: the current one, and the one it used to have. */
const ALIASES: Record<PresetFolder, string[]> = {
  diffusion_models: ['diffusion_models', 'unet'],
  text_encoders: ['text_encoders', 'clip'],
  vae: ['vae'],
  loras: ['loras'],
  checkpoints: ['checkpoints'],
  clip_vision: ['clip_vision'],
  upscale_models: ['upscale_models'],
  latent_upscale_models: ['latent_upscale_models'],
  audio_encoders: ['audio_encoders'],
  model_patches: ['model_patches'],
  controlnet: ['controlnet'],
  frame_interpolation: ['frame_interpolation'],
  embeddings: ['embeddings']
}
/** The lists ComfyUI gives of what it can load: a file in one of them is there, wherever ComfyUI keeps it. */
const LISTED: Partial<Record<PresetFolder, keyof ComfyModelLists>> = { diffusion_models: 'unet', text_encoders: 'clip', vae: 'vae', loras: 'loras', frame_interpolation: 'interpolation' }

interface Ctx {
  config: LabConfig
  settings: Settings
  lists?: ComfyModelLists
  /** Per folder: the files the lab downloaded, by the hash it recorded for each. */
  records: Map<PresetFolder, Promise<{ name: string; sha256: string }[]>>
  models?: Promise<ORModel[] | undefined>
}

async function context(): Promise<Ctx> {
  // the settings as saved: a preset is captured from them and applied over them, never with a style's values (stylescope.ts)
  const [config, settings] = await Promise.all([loadConfig(), savedSettings()])
  return { config, settings, lists: await comfy.modelLists(settings).catch(() => undefined), records: new Map() }
}

const sameName = (a: string, b: string): boolean => a.replace(/\\/g, '/') === b.replace(/\\/g, '/')

function pathOf(ctx: Ctx, folder: PresetFolder, name: string): string | undefined {
  return ALIASES[folder].map((a) => join(ctx.config.modelsDir, a, name)).find((p) => existsSync(p))
}

function recordsOf(ctx: Ctx, folder: PresetFolder): Promise<{ name: string; sha256: string }[]> {
  let hit = ctx.records.get(folder)
  if (!hit) {
    hit = (async () => {
      const out: { name: string; sha256: string }[] = []
      for (const alias of ALIASES[folder]) {
        const names = await readdir(join(ctx.config.modelsDir, alias)).catch(() => [] as string[])
        for (const n of names) {
          if (!n.endsWith('.civitai.json')) continue
          const name = n.slice(0, -'.civitai.json'.length)
          const side = await civitai.readSidecar(join(ctx.config.modelsDir, alias, name))
          if (side?.sha256 && existsSync(join(ctx.config.modelsDir, alias, name))) out.push({ name, sha256: side.sha256.toUpperCase() })
        }
      }
      return out
    })()
    ctx.records.set(folder, hit)
  }
  return hit
}

interface Found {
  /** On disk under the models folder. */
  path?: string
  /** ComfyUI lists it, from a folder of its own. */
  listed?: boolean
  /** The name it is here under, when that is not the preset's. */
  as?: string
  differs?: boolean
}

/** By its name; else by the name it was recorded to have here; else by its hash among the files the lab downloaded. */
async function locate(ctx: Ctx, f: PresetFile): Promise<Found> {
  const path = pathOf(ctx, f.folder, f.name)
  if (path) {
    const side = f.sha256 ? await civitai.readSidecar(path) : undefined
    return { path, differs: !!side?.sha256 && side.sha256.toUpperCase() !== f.sha256 }
  }
  const list = LISTED[f.folder] && ctx.lists?.[LISTED[f.folder]!]
  if (list?.some((n) => sameName(n, f.name))) return { listed: true }
  if (f.local) {
    const at = pathOf(ctx, f.folder, f.local)
    if (at) return { path: at, as: f.local }
    if (list?.some((n) => sameName(n, f.local!))) return { listed: true, as: f.local }
  }
  if (f.sha256) {
    const hit = (await recordsOf(ctx, f.folder)).find((r) => r.sha256 === f.sha256)
    if (hit) return { path: pathOf(ctx, f.folder, hit.name), as: hit.name }
  }
  return {}
}

const here = (at: Found): boolean => !!at.path || !!at.listed

// ---------- what this PC has of a preset ----------

interface Job {
  abort: AbortController
  files: Map<number, PresetFetch>
  running: boolean
}
/** The download of a preset's files: the one in progress, or how the last one ended (so a failure stays on screen). */
const jobs = new Map<string, Job>()

/** Key order does not make two graphs different. */
const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x))

const JOBS: [PresetJob, keyof PresetText][] = [
  ['director', 'directorModel'],
  ['writer', 'writerModel'],
  ['caption', 'imagePromptModel']
]

async function textStatus(ctx: Ctx, p: ModelPreset): Promise<PresetTextStatus[]> {
  if (!p.text) return []
  ctx.models ??= listModels().then(
    (m) => m,
    () => undefined
  )
  const models = await ctx.models
  const out: PresetTextStatus[] = []
  for (const [job, key] of JOBS) {
    const id = String(p.text[key] ?? '')
    if (!id) continue
    if (isComfyModel(id)) {
      // the image model's text encoder, run by ComfyUI: there when the file is
      const name = id.slice(COMFY_PREFIX.length)
      const f = p.files.find((x) => x.folder === 'text_encoders' && x.name === name) ?? { folder: 'text_encoders' as const, name, uses: [] }
      const found = here(await locate(ctx, f))
      out.push({ job, id, state: found ? 'here' : 'missing', note: found ? undefined : 'the text encoder file is not on this PC' })
    } else if (isLocalModel(id)) {
      const found = !!models?.some((m) => m.id === id)
      const why = ctx.settings.local?.url?.trim() ? 'your local model server does not list it (or is not running)' : 'no local model server is set (Settings → Accounts & connections)'
      out.push({ job, id, state: found ? 'here' : 'missing', note: found ? undefined : why })
    } else if (!models?.some((m) => !m.local && !m.comfy)) out.push({ job, id, state: 'unknown', note: "OpenRouter's model list could not be read" })
    else {
      const found = models.some((m) => m.id === id)
      out.push({ job, id, state: found ? 'here' : 'missing', note: found ? undefined : 'OpenRouter does not list it (any more)' })
    }
  }
  return out
}

/** For each block the preset records: whether it is in that state now. */
function wordingStatus(p: ModelPreset): PresetStatus['wording'] {
  if (!p.wording) return []
  const now = new Map(rules.listRules().map((b) => [b.id, b]))
  return p.wording.blocks.map((id) => {
    const mine = now.get(id)
    const theirs = p.wording!.rewritten.find((r) => r.id === id)
    return { id, about: mine?.about, rewritten: !!theirs, known: !!mine, same: !!mine && (theirs ? mine.text.trim() === theirs.text : !mine.overridden) }
  })
}

/**
 * Puts the blocks a preset records into the state it has them in, for the sections being applied:
 * its text where it has one, the app's own wording where it has none. A block this version of the
 * app does not have is left out. Every change is logged like any other rewrite (rules-history.jsonl).
 */
function applyWording(p: ModelPreset, sections: PresetSection[]): void {
  for (const w of wordingStatus(p)) {
    if (!w.known || w.same || !sections.includes(wordingSection(w.id))) continue
    const theirs = p.wording!.rewritten.find((r) => r.id === w.id)
    if (theirs) rules.setRule(w.id, theirs.text, 'preset', `the preset "${p.name}"`)
    else rules.resetRule(w.id, 'preset')
  }
}

async function statusOf(ctx: Ctx, p: ModelPreset): Promise<PresetStatus> {
  const job = jobs.get(p.id)
  const files = await Promise.all(
    p.files.map(async (f, i) => {
      const at = await locate(ctx, f)
      return { state: here(at) ? ('here' as const) : ('missing' as const), as: at.as, differs: at.differs || undefined, fetch: job?.files.get(i) }
    })
  )
  const workflows = await Promise.all(
    (p.video?.workflows ?? []).map(async (w) => {
      const mine = await videos.loadVideoWorkflow(w.name).catch(() => undefined)
      return { name: w.name, state: !mine ? ('new' as const) : stable(mine.graph) === stable(w.graph) ? ('same' as const) : ('differs' as const) }
    })
  )
  return { files, text: await textStatus(ctx, p), workflows, wording: wordingStatus(p), fetching: !!job?.running }
}

const view = async (ctx: Ctx, preset: ModelPreset): Promise<PresetView> => ({ preset, status: await statusOf(ctx, preset) })

export async function list(): Promise<PresetView[]> {
  const presets = await all_()
  if (!presets.length) return []
  const ctx = await context()
  return Promise.all(presets.map((p) => view(ctx, p)))
}

// ---------- saving what is set now ----------

const MODEL_FILE = /\.(safetensors|sft|gguf|ckpt|pt|pth|bin|onnx)$/i

/** Which folder a loader node reads its file from, by the node and the input: a first guess, checked against the disk. */
function folderHint(classType: string, input: string): PresetFolder | undefined {
  const c = classType.toLowerCase()
  const i = input.toLowerCase()
  if (/lora/.test(i) || /lora/.test(c)) return 'loras'
  if (/clip_?vision/.test(c) || /clip_?vision/.test(i)) return 'clip_vision'
  // a latent upscaler (LTX's spatial and temporal ones) has a folder of its own, apart from the pixel upscalers
  if (/latent_?upscale/.test(c)) return 'latent_upscale_models'
  if (/upscale/.test(c)) return 'upscale_models'
  if (/audio_?encoder/.test(c) || /audio_?encoder/.test(i)) return 'audio_encoders'
  if (/model_?patch/.test(c)) return 'model_patches'
  if (/interpolat|rife|vfi/.test(c)) return 'frame_interpolation'
  if (/control_?net/.test(c) || /control_?net/.test(i)) return 'controlnet'
  if (/vae/.test(i) || /vaeloader/.test(c)) return 'vae'
  if (/unet|diffusion/.test(i) || /unet|diffusionmodel/.test(c)) return 'diffusion_models'
  if (/clip|text_encoder|t5|llm/.test(i) || /cliploader|textencoder/.test(c)) return 'text_encoders'
  if (/ckpt|checkpoint/.test(i) || /checkpoint/.test(c)) return 'checkpoints'
  return undefined
}

/** The model files a graph loads: every input that is a file name of a model. */
function graphFiles(graph: Record<string, unknown>): { name: string; hint?: PresetFolder }[] {
  const out: { name: string; hint?: PresetFolder }[] = []
  for (const node of Object.values(graph)) {
    const n = record(node)
    const inputs = record(n?.inputs)
    if (!n || !inputs) continue
    for (const [input, v] of Object.entries(inputs)) {
      if (typeof v !== 'string' || !MODEL_FILE.test(v)) continue
      const name = modelName(v)
      if (name && !out.some((x) => x.name === name)) out.push({ name, hint: folderHint(String(n.class_type ?? ''), input) })
    }
  }
  return out
}

/** SHA-256 of files read before, by path: reading a model of many GB again takes as long as the first time. */
interface Hashed {
  size: number
  mtimeMs: number
  sha256: string
}
const hashesFile = (): string => join(dir(), 'hashes.json')

/** The hash of a file as it was read before, if the file is still the same one. */
const hashedBefore = (known: Record<string, Hashed>, file: string, info: { size: number; mtimeMs: number }): string | undefined => {
  const hit = known[file]
  return hit && hit.size === info.size && hit.mtimeMs === info.mtimeMs ? hit.sha256 : undefined
}

async function hashOf(file: string, known: Record<string, Hashed>, onBytes: (n: number) => void): Promise<string> {
  const info = await stat(file)
  const before = hashedBefore(known, file, info)
  if (before) return before
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file, { highWaterMark: 4 * 1024 * 1024 })) {
    hash.update(chunk as Buffer)
    onBytes((chunk as Buffer).length)
  }
  const sha256 = hash.digest('hex').toUpperCase()
  known[file] = { size: info.size, mtimeMs: info.mtimeMs, sha256 }
  return sha256
}

/** Where the lab's record of a download says the file came from. */
function sourceOfRecord(side: civitai.Sidecar): PresetSource | undefined {
  if (side.versionId > 0) return { site: 'civitai', versionId: side.versionId, ...(side.modelId > 0 ? { modelId: side.modelId } : {}) }
  const s = sourceFromLink(side.source ?? '')
  return s?.site === 'huggingface' ? s : undefined
}

let capturing = false

/**
 * Saves the models that are set now, and their settings, as a preset. Every model file is given its
 * size, its hash and, where one can be found, the place it came from: the lab's record of the
 * download, or Civitai's answer to the file's hash. A file nothing is known about keeps its hash,
 * and the owner can paste a link for it.
 */
export async function capture(o: { name?: unknown; description?: unknown; sections?: unknown; wording?: unknown }): Promise<PresetView> {
  const name = line(o?.name, 80)
  if (!name) throw new Error('Give the preset a name')
  const sections = PRESET_SECTIONS.filter((s) => !Array.isArray(o?.sections) || o.sections.includes(s))
  if (!sections.length) throw new Error('Pick at least one part to save: text, image or video models')
  if (capturing) throw new Error('A preset is being saved already')
  capturing = true
  try {
    const ctx = await context()
    const s = ctx.settings
    const files: PresetFile[] = []
    const need = (folder: PresetFolder, file: string | undefined, use: string): void => {
      const n = modelName(file)
      if (!n) return
      let f = files.find((x) => x.folder === folder && x.name === n)
      if (!f) files.push((f = { folder, name: n, uses: [] }))
      if (!f.uses.includes(use)) f.uses.push(use)
    }
    const preset: ModelPreset = { format: PRESET_FORMAT, version: PRESET_VERSION, id: uid(), name, description: text(o?.description, 1000).trim(), savedAt: new Date().toISOString(), files }

    if (sections.includes('text')) {
      preset.text = Object.fromEntries(PRESET_TEXT_KEYS.map((k) => [k, s.openrouter[k]])) as unknown as PresetText
      for (const [job, key] of JOBS) {
        const id = String(preset.text[key] ?? '')
        if (isComfyModel(id)) need('text_encoders', id.slice(COMFY_PREFIX.length), `the ${job}'s text model`)
      }
    }
    if (sections.includes('image')) {
      const c = s.comfy
      need('diffusion_models', c.unet, 'diffusion model')
      need('text_encoders', c.clip, 'text encoder')
      need('vae', c.vae, 'VAE')
      for (const l of c.loras ?? []) need('loras', l.name, 'LoRA on every picture')
      for (const l of c.loraLibrary ?? []) need('loras', l.name, 'conditional LoRA')
      const named = new Set(files.map((f) => f.name))
      // through the same reading as a preset from a file: one shape, whatever the settings hold
      preset.image = cleanImage({ ...c, modelNeeds: (c.modelNeeds ?? []).filter((n) => named.has(n.name)) })
    }
    if (sections.includes('video')) {
      const v = videos.cleanVideoSettings(s.video)
      const workflows: PresetWorkflow[] = []
      for (const wfName of new Set(videos.profilesOf(v).flatMap((p) => [p.workflow, p.endWorkflow, p.extendWorkflow, ...(p.variants ?? []).map((variant) => variant.workflow)]).filter(Boolean))) {
        const wf = await videos.loadVideoWorkflow(wfName)
        workflows.push({ name: wf.name, description: wf.description ?? '', graph: wf.graph })
        for (const ref of graphFiles(wf.graph)) {
          // where the file is decides; the node is only a guess, for a file that is not here
          const folder = [ref.hint, ...PRESET_FOLDERS].find((f) => f && pathOf(ctx, f, ref.name)) ?? ref.hint
          if (folder) need(folder, ref.name, `video workflow ${wf.name}`)
        }
      }
      for (const p of videos.profilesOf(v)) {
        if (!p.workflow) continue
        need('frame_interpolation', p.interpolation, 'frame interpolation')
        for (const variant of p.variants ?? []) if (variant.interpolation) need('frame_interpolation', variant.interpolation, 'frame interpolation')
      }
      preset.video = { settings: v, workflows }
    }

    // only when asked for: the wording of the blocks that go with the parts being saved, as it stands
    if (o?.wording === true) {
      const blocks = rules.listRules().filter((b) => sections.includes(wordingSection(b.id)))
      if (blocks.length) preset.wording = { blocks: blocks.map((b) => b.id), rewritten: blocks.filter((b) => b.overridden).map((b) => ({ id: b.id, text: b.text.trim() })) }
    }

    await measure(ctx, files, (text, fraction) => broadcast('presets:progress', { text, fraction }))
    await writeJson(fileOf(preset.id), preset)
    return view(ctx, preset)
  } finally {
    capturing = false
  }
}

/**
 * Size, hash and source of each file of a list that is here, written into the list. The hash is the
 * lab's record of the download where there is one, and read from the file otherwise (once: it is
 * remembered by path, size and date). A source that is in the list already stays; one is looked for
 * only where there is none: the lab's record, then Civitai's answer to the hash.
 */
async function measure(ctx: Ctx, files: PresetFile[], tell: (text: string, fraction: number) => void): Promise<void> {
  const paths = files.map((f) => pathOf(ctx, f.folder, f.name))
  const sides = await Promise.all(paths.map((p) => (p ? civitai.readSidecar(p) : undefined)))
  const infos = await Promise.all(paths.map((p) => (p ? stat(p) : undefined)))
  const known = ((await readFile(hashesFile(), 'utf8').then(JSON.parse, () => ({}))) ?? {}) as Record<string, Hashed>
  // what has to be read through for its hash: files the lab has no record of, and that were not read before
  const toRead = infos.reduce((sum, info, i) => sum + (info && !sides[i]?.sha256 && !hashedBefore(known, paths[i]!, info) ? info.size : 0), 0)
  let read = 0
  let told = 0
  let lookUp = true
  for (const [i, f] of files.entries()) {
    const path = paths[i]
    if (!path) continue
    f.bytes = infos[i]!.size
    const side = sides[i]
    if (side?.sha256) {
      f.sha256 = side.sha256.toUpperCase()
      f.source ??= sourceOfRecord(side)
      continue
    }
    f.sha256 = await hashOf(path, known, (n) => {
      read += n
      if (Date.now() - told < 250) return
      told = Date.now()
      tell(`Reading ${f.name}`, toRead ? read / toRead : 1)
    })
    // a file from somewhere unknown: Civitai knows its files by hash
    if (!f.source && lookUp && /\.safetensors$/i.test(f.name)) {
      try {
        const hit = await civitai.byHash(ctx.config, f.sha256)
        if (hit) f.source = { site: 'civitai', ...hit }
      } catch {
        lookUp = false // not reachable: the other files would only wait for the same answer
      }
    }
  }
  await mkdir(dir(), { recursive: true })
  await writeJson(hashesFile(), known)
}

// ---------- the same reading for a list of files that is not a preset's (a model pack: server/packfile.ts) ----------

/**
 * The model files a set of graphs load, each with what this PC knows of it: its folder, size, hash
 * and where it came from. before is the list as it stood: a role, a source or an "optional" that was
 * put right there stays with its file. A file whose hash is no longer the one recorded is another
 * file now, and the place the old one came from is not kept for it (changed names those). unplaced:
 * files that are not here and whose folder the graph does not tell.
 */
export async function filesOfGraphs(
  graphs: { name: string; graph: Record<string, unknown> }[],
  before: PackFile[] = [],
  tell: (text: string, fraction: number) => void = () => undefined
): Promise<{ files: PackFile[]; unplaced: string[]; changed: string[] }> {
  const ctx = await context()
  const files: PackFile[] = []
  const unplaced: string[] = []
  for (const wf of graphs) {
    for (const ref of graphFiles(wf.graph)) {
      const was = before.find((b) => sameName(b.name, ref.name) || (b.local && sameName(b.local, ref.name)))
      // where the file is decides; then what was recorded; the node is only a guess, for a file that is not here
      const folder = [ref.hint, ...PRESET_FOLDERS].find((f) => f && pathOf(ctx, f, ref.name)) ?? was?.folder ?? ref.hint
      if (!folder) {
        if (!unplaced.includes(ref.name)) unplaced.push(ref.name)
        continue
      }
      let f = files.find((x) => x.folder === folder && x.name === ref.name)
      if (!f) {
        f = { folder, name: ref.name, uses: [] }
        if (was) Object.assign(f, { bytes: was.bytes, sha256: was.sha256, source: was.source, role: was.role, optional: was.optional })
        files.push(f)
      }
      if (!f.uses.includes(wf.name)) f.uses.push(wf.name)
    }
  }
  const recorded = new Map(files.map((f) => [f, f.sha256]))
  // a source that was recorded for another file is dropped before one is looked for again
  const sourced = new Map(files.map((f) => [f, f.source]))
  for (const f of files) delete f.source
  await measure(ctx, files, tell)
  const changed: string[] = []
  for (const f of files) {
    const was = recorded.get(f)
    if (was && f.sha256 && was !== f.sha256) changed.push(f.name)
    // the same file as before (or one that is not here to be read): what was said of its source stands
    else if (sourced.get(f)) f.source = sourced.get(f)
    for (const key of ['bytes', 'sha256', 'source', 'role', 'optional'] as const) if (f[key] === undefined) delete f[key]
  }
  return { files, unplaced, changed }
}

/**
 * What this PC has of a list of files. Beyond a preset's reading (by name, by the name it has here,
 * by its hash among the lab's downloads), a file that is here under its name is compared with what
 * the list says of it as far as that costs nothing: its size, and its hash where it was read before.
 * key: the name its downloads run under (fetchFiles), for their state.
 */
export async function filesHere(files: PresetFile[], key?: string): Promise<PresetFileStatus[]> {
  if (!files.length) return []
  const ctx = await context()
  const known = ((await readFile(hashesFile(), 'utf8').then(JSON.parse, () => ({}))) ?? {}) as Record<string, Hashed>
  const job = key ? jobs.get(key) : undefined
  return Promise.all(
    files.map(async (f, i) => {
      const at = await locate(ctx, f)
      let differs = at.differs
      if (at.path && !at.as && !differs) {
        const info = await stat(at.path).catch(() => undefined)
        const hash = info && hashedBefore(known, at.path, info)
        differs = !!info && ((!!f.bytes && info.size !== f.bytes) || (!!hash && !!f.sha256 && hash !== f.sha256))
      }
      return { state: here(at) ? ('here' as const) : ('missing' as const), as: at.as, differs: differs || undefined, fetch: job?.files.get(i) }
    })
  )
}

// ---------- in and out ----------

/** A preset from a file. It is kept as it came, under an id of its own; nothing is applied or fetched yet. */
export async function importPreset(raw: unknown): Promise<PresetView> {
  let data: unknown = raw
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw)
    } catch {
      throw new Error('That is not a preset file: it could not be read as JSON.')
    }
  }
  const preset = cleanPreset(data)
  preset.id = uid()
  preset.importedAt = new Date().toISOString()
  // what another PC called its files is of no use here
  for (const f of preset.files) delete f.local
  await writeJson(fileOf(preset.id), preset)
  return view(await context(), preset)
}

/** The preset as a file to hand on: without what only this PC knows. */
export async function exportPreset(id: string): Promise<ModelPreset> {
  const p = await load(id)
  delete p.importedAt
  for (const f of p.files) delete f.local
  return p
}

export async function remove(id: string): Promise<void> {
  jobs.get(id)?.abort.abort()
  jobs.delete(id)
  await rm(fileOf(id), { force: true })
}

/** Where a file of the preset can be fetched from: a pasted link, or '' to take the place away. */
export async function setSource(id: string, index: number, link: string): Promise<PresetView> {
  const p = await load(id)
  const f = p.files[index]
  if (!f) throw new Error('The preset has no such file')
  if (!String(link ?? '').trim()) delete f.source
  else {
    const source = sourceFromLink(String(link))
    if (!source) throw new Error('Paste a Civitai link that names the version (…/models/123?modelVersionId=456) or a Hugging Face link to the file itself (…/blob/main/…/file.safetensors).')
    f.source = source
  }
  await writeJson(fileOf(p.id), p)
  return view(await context(), p)
}

// ---------- applying ----------

/**
 * Switches to a preset: its sections replace those slices of the settings, its video workflows are
 * adopted. A file that is here under another name is used under that name. Nothing is checked for
 * being there: the caller has shown what is missing, and the owner decides. Instruction wording the
 * preset carries is applied with the image and video sections, unless wording is false.
 */
export async function apply(id: string, only?: unknown, wording = true): Promise<Settings> {
  const p = await load(id)
  const sections = PRESET_SECTIONS.filter((s) => p[s] && (!Array.isArray(only) || only.includes(s)))
  if (!sections.length) throw new Error('The preset has none of the parts that were picked')
  const ctx = await context()
  const names = new Map<string, string>()
  for (const f of p.files) {
    const at = await locate(ctx, f)
    if (at.as) names.set(`${f.folder}|${f.name}`, at.as)
  }
  const sub = (folder: PresetFolder, name: string): string => names.get(`${folder}|${name}`) ?? name
  const patch: Partial<Settings> = {}

  if (p.text && sections.includes('text')) {
    const t = { ...p.text }
    for (const [, key] of JOBS) {
      const model = String(t[key] ?? '')
      if (isComfyModel(model)) (t as Record<string, unknown>)[key] = COMFY_PREFIX + sub('text_encoders', model.slice(COMFY_PREFIX.length))
    }
    patch.openrouter = { ...ctx.settings.openrouter, ...t }
  }
  if (p.image && sections.includes('image')) {
    const i = structuredClone(p.image)
    const lora = <T extends LoraUse>(l: T): T => ({ ...l, name: sub('loras', l.name) })
    const needs = i.modelNeeds.map((n) => ({ ...n, name: sub('diffusion_models', sub('loras', n.name)) }))
    patch.comfy = {
      ...ctx.settings.comfy,
      ...i,
      unet: sub('diffusion_models', i.unet),
      clip: sub('text_encoders', i.clip),
      vae: sub('vae', i.vae),
      loras: i.loras.map(lora),
      loraLibrary: i.loraLibrary.map(lora),
      // what the preset says about its own files, beside what is recorded for every other file
      modelNeeds: [...(ctx.settings.comfy.modelNeeds ?? []).filter((n) => !needs.some((x) => x.name === n.name)), ...needs]
    }
  }
  if (p.video && sections.includes('video')) {
    const renamed = new Map(p.files.flatMap((f) => (names.has(`${f.folder}|${f.name}`) ? [[f.name, names.get(`${f.folder}|${f.name}`)!] as const] : [])))
    for (const w of p.video.workflows) {
      const graph = structuredClone(w.graph) as Record<string, { inputs?: Record<string, unknown> }>
      for (const node of Object.values(graph)) for (const [k, v] of Object.entries(node?.inputs ?? {})) if (typeof v === 'string' && renamed.has(v)) node.inputs![k] = renamed.get(v)
      const mine = await videos.loadVideoWorkflow(w.name).catch(() => undefined)
      if (!mine || stable(mine.graph) !== stable(graph)) await videos.adoptVideoWorkflow({ name: w.name, description: w.description, graph })
    }
    const v = videos.cleanVideoSettings(p.video.settings)
    for (const profile of videos.profilesOf(v)) {
      if (profile.interpolation) profile.interpolation = sub('frame_interpolation', profile.interpolation)
      await videos.checkSlot('workflow', profile.workflow)
      await videos.checkSlot('endWorkflow', profile.endWorkflow)
      await videos.checkSlot('extendWorkflow', profile.extendWorkflow)
      for (const variant of profile.variants ?? []) {
        if (variant.interpolation) variant.interpolation = sub('frame_interpolation', variant.interpolation)
        await videos.checkSlot('workflow', variant.workflow)
      }
    }
    patch.video = v
  }
  if (p.wording && wording !== false) applyWording(p, sections)
  const saved = await saveSettings(patch)
  if (patch.video) await videos.rememberNumbers(saved.video).catch(() => undefined)
  // every open browser, so that a Settings dialog saved later does not put the old models back
  broadcast('settings:update', saved)
  return saved
}

// ---------- fetching what is missing ----------

/**
 * Downloads the missing files of a preset that name a place to fetch them from, one after the other.
 * It returns once the downloads are under way; their progress goes out as presets:fetching, and
 * presets:changed says when it is over.
 */
export async function fetchMissing(id: string): Promise<void> {
  const p = await load(id)
  const started = await fetchFiles(id, p.files, {
    // the site's name for the file, when it is not the preset's: remembered, so the preset finds it
    gotAs: async (f, name) => {
      const now = await load(id).catch(() => undefined)
      const same = now?.files.find((x) => x.folder === f.folder && x.name === f.name)
      if (now && same) {
        same.local = name
        await writeJson(fileOf(id), now)
      }
    }
  })
  if (!started.length && !jobs.get(id)?.running) throw new Error('Nothing to fetch: no missing file of this preset names a place it can be fetched from.')
}

/**
 * Downloads the files of a list that are missing here and name a place to fetch them from, one after
 * the other, each checked against the hash the list gives for it (a file that is another one than
 * was asked for is refused by the download). It returns once the downloads are under way, with the
 * files it started on. key: what the downloads run under (a preset's id; "pack:<id>" for a pack).
 * Their progress goes out as presets:fetching, and presets:changed says when it is over.
 */
export async function fetchFiles(
  key: string,
  files: PresetFile[],
  o: { gotAs?: (f: PresetFile, name: string) => Promise<void>; done?: () => Promise<void> } = {}
): Promise<PresetFile[]> {
  if (jobs.get(key)?.running) return []
  const ctx = await context()
  if (!existsSync(ctx.config.modelsDir)) throw new Error(`ComfyUI's models folder was not found at ${ctx.config.modelsDir}. Set it in the lab's settings.`)
  const todo: number[] = []
  for (const [i, f] of files.entries()) if (f.source && !here(await locate(ctx, f))) todo.push(i)
  if (!todo.length) return []
  const job: Job = { abort: new AbortController(), files: new Map(todo.map((i) => [i, { state: 'waiting' }])), running: true }
  jobs.set(key, job)
  const tell = (index: number, state: PresetFetch): void => {
    job.files.set(index, state)
    broadcast('presets:fetching', { id: key, index, ...state })
  }
  const config: LabConfig = ctx.config
  void (async () => {
    for (const index of todo) {
      const f = files[index]
      if (job.abort.signal.aborted) {
        job.files.delete(index)
        continue
      }
      tell(index, { state: 'downloading' })
      try {
        const onProgress = (download: PresetFetch['download']): void => tell(index, { state: 'downloading', download })
        const got =
          f.source!.site === 'civitai'
            ? await civitai.download(config, { versionId: f.source!.versionId, dest: f.folder, sha256: f.sha256 }, onProgress, job.abort.signal)
            : await hf.download(config, { repo: f.source!.repo, path: f.source!.path, dest: f.folder, sha256: f.sha256 }, onProgress, job.abort.signal)
        if (got.name !== f.name) await o.gotAs?.(f, got.name)
        tell(index, { state: 'done' })
      } catch (e) {
        tell(index, { state: 'error', error: job.abort.signal.aborted ? 'Stopped' : e instanceof Error ? e.message : String(e) })
      }
    }
    await o.done?.().catch(() => undefined)
  })().finally(() => {
    job.running = false
    broadcast('presets:changed', { id: key })
  })
  return todo.map((i) => files[i])
}

/** The files of a list as a graph has to name them here: the name each is here under, where that is not the list's. */
export async function localNames(files: PresetFile[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!files.length) return out
  const ctx = await context()
  for (const f of files) {
    const at = await locate(ctx, f)
    if (at.as) out.set(f.name, at.as)
  }
  return out
}

export function cancelFetch(id: string): void {
  jobs.get(id)?.abort.abort()
}

// ---------- what the app cannot fetch: for the lab ----------

/**
 * The message that sends the lab's orchestrator after what a preset lacks on this PC and the app
 * cannot fetch by itself: files with no place named, files whose download failed, and local text
 * models. It throws when there is nothing of the kind.
 */
export async function labRequest(id: string): Promise<string> {
  const p = await load(id)
  const st = await statusOf(await context(), p)
  const files = p.files.flatMap((f, i) => {
    const s = st.files[i]
    if (s.state !== 'missing' || (f.source && s.fetch?.state !== 'error')) return []
    const facts = [f.bytes ? bytesText(f.bytes) : '', f.sha256 ? `SHA-256 ${f.sha256}` : ''].filter(Boolean).join(', ')
    const failed = f.source ? ` The preset says it is at ${sourceLink(f.source)}; fetching it from there failed: ${s.fetch?.error ?? 'unknown error'}` : ''
    return [`- ${f.folder} / ${f.name}${facts ? ` (${facts})` : ''}. Used as: ${f.uses.join('; ') || 'not said'}.${failed}`]
  })
  const models = st.text.filter((t) => t.state === 'missing' && isLocalModel(t.id)).map((t) => `- ${t.id} (the ${t.job}): ${t.note}`)
  if (!files.length && !models.length) throw new Error('There is nothing for the lab to look for: what is missing can be fetched from the places the preset names.')
  return [
    `The preset "${p.name}" (id ${p.id}) needs things that are not on this PC and that the app could not fetch by itself. Please find them.`,
    files.length
      ? `Model files, each with the folder of ComfyUI's models folder it belongs in:\n${files.join('\n')}\nFind the same file (the SHA-256 identifies it; Civitai shows a file's hash on its version page), download it into that folder, and record where it came from with preset_file (source), so that the preset can fetch it by itself from then on. When it is here under another name than the preset's, say so with preset_file (localName). If you cannot find the exact file, tell me what the closest equivalent is and what would differ, and wait for my answer before you download it.`
      : '',
    models.length ? `Text models of a local model server:\n${models.join('\n')}\nSet them up if you can (ollama, ollama_pull), and ask me before fetching many GB.` : '',
    'presets (with the preset\'s name) shows what is still missing. Report what you found and what is still open.'
  ]
    .filter(Boolean)
    .join('\n\n')
}

// ---------- for the lab's tools ----------

const brief = (v: PresetView): Record<string, unknown> => {
  const missing = v.preset.files.filter((_f, i) => v.status.files[i].state === 'missing')
  return {
    id: v.preset.id,
    name: v.preset.name,
    description: v.preset.description || undefined,
    saved: v.preset.savedAt.slice(0, 16).replace('T', ' '),
    imported: v.preset.importedAt ? true : undefined,
    holds: [...PRESET_SECTIONS.filter((s) => v.preset[s]), ...(v.preset.wording ? ['instruction wording'] : [])],
    files: v.preset.files.length,
    missingFiles: missing.length,
    missingTextModels: v.status.text.filter((t) => t.state === 'missing').map((t) => t.id)
  }
}

/** Every preset in a line each, or one of them in full: its models, its files and what this PC lacks of them. */
export async function overview(nameOrId?: string): Promise<unknown> {
  if (!nameOrId) return { presets: (await list()).map(brief) }
  const p = await find(nameOrId)
  const v = await view(await context(), p)
  return {
    ...brief(v),
    text: p.text && { ...p.text, status: v.status.text.map((t) => `${t.job}: ${t.id} is ${t.state === 'here' ? 'available' : t.state}${t.note ? ` (${t.note})` : ''}`) },
    image: p.image && { ...p.image, loraLibrary: p.image.loraLibrary.map((l) => ({ name: l.name, strength: l.strength })) },
    video: p.video && { settings: p.video.settings, workflows: v.status.workflows.map((w) => `${w.name}: ${w.state === 'same' ? 'adopted here, the same graph' : w.state === 'new' ? 'not adopted here yet (applying the preset adopts it)' : 'adopted here with another graph (applying the preset replaces it)'}`) },
    wording: p.wording && {
      about: 'Applying the preset puts these instruction blocks into the state recorded here (unless it is applied without its wording). rules_read shows the wording in effect.',
      blocks: v.status.wording.map((w) => `${w.id}: ${w.rewritten ? 'a rewrite' : 'the wording the app ships'}${!w.known ? ' (this version of the app has no such block)' : w.same ? ', as it is now' : ', which differs from what is in effect now'}`)
    },
    files: p.files.map((f, i) => {
      const s = v.status.files[i]
      return {
        folder: f.folder,
        name: f.name,
        usedAs: f.uses,
        size: f.bytes ? bytesText(f.bytes) : undefined,
        sha256: f.sha256,
        source: f.source ? sourceLink(f.source) : '(none recorded)',
        onThisPC: s.state === 'here' ? (s.as ? `yes, as ${s.as}` : s.differs ? 'a file of this name is here, but the lab downloaded it as another file (another hash)' : 'yes') : 'no',
        lastFetch: s.fetch?.state === 'error' ? `failed: ${s.fetch.error}` : undefined
      }
    })
  }
}

/** Records, for one file of a preset, where it can be fetched from and/or which file on this PC stands for it. */
export async function setFile(nameOrId: string, fileName: string, o: { source?: string; localName?: string }): Promise<unknown> {
  const p = await find(nameOrId)
  const f = p.files.find((x) => sameName(x.name, fileName)) ?? p.files.find((x) => x.name.toLowerCase().endsWith(fileName.toLowerCase()))
  if (!f) throw new Error(`The preset "${p.name}" has no file "${fileName}". Its files: ${p.files.map((x) => x.name).join(', ')}`)
  const ctx = await context()
  if (o.source !== undefined) {
    const source = o.source.trim() ? sourceFromLink(o.source) : undefined
    if (o.source.trim() && !source) throw new Error('source is a Civitai link that names the version (…/models/123?modelVersionId=456) or a Hugging Face link to the file (https://huggingface.co/<owner>/<repo>/blob/main/<path>).')
    if (source) f.source = source
    else delete f.source
  }
  if (o.localName !== undefined) {
    const local = modelName(o.localName)
    if (o.localName.trim() && !local) throw new Error('localName is a file name as list_models shows it.')
    const key = LISTED[f.folder]
    const listed = !!key && !!ctx.lists?.[key]?.some((n) => sameName(n, local))
    if (local && !pathOf(ctx, f.folder, local) && !listed) throw new Error(`There is no ${local} in ${f.folder}.`)
    if (local && local !== f.name) f.local = local
    else delete f.local
  }
  await writeJson(fileOf(p.id), p)
  broadcast('presets:changed', { id: p.id })
  return overview(p.id)
}

/** Switches to a preset, by name or id. */
export const applyNamed = async (nameOrId: string, sections?: PresetSection[], wording = true): Promise<Settings> => apply((await find(nameOrId)).id, sections, wording)
