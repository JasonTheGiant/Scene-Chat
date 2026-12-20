import type { LabDownload } from './lab'
import type { Settings, VideoSettings } from './types'

/**
 * A model preset: the models the app runs with and the settings that belong to them, saved under a
 * name. It is a file that can be handed to someone else, so it says for every model file where it
 * can be fetched from, and carries the video workflows it names. See server/presets.ts.
 */

export const PRESET_FORMAT = 'scene-chat-preset'
export const PRESET_VERSION = 1

/** A preset holds any of these; applying it changes the ones it holds and nothing else. */
export type PresetSection = 'text' | 'image' | 'video'
export const PRESET_SECTIONS: PresetSection[] = ['text', 'image', 'video']
export const PRESET_SECTION_NAMES: Record<PresetSection, string> = { text: 'Text models', image: 'Image models', video: 'Video' }

/** Of the text settings: which model does which job, and how it is run. Keys, history length and the like are the owner's own. */
export const PRESET_TEXT_KEYS = ['directorModel', 'writerModel', 'imagePromptModel', 'directorTemperature', 'writerTemperature', 'writerMaxTokens', 'directorThinking', 'writerThinking', 'captionThinking'] as const
export type PresetText = Pick<Settings['openrouter'], (typeof PRESET_TEXT_KEYS)[number]>

/** Of the image settings: the model files and how they are sampled. Where ComfyUI runs, the image size and when a picture is made stay as they are. */
export const PRESET_IMAGE_KEYS = [
  'unet',
  'clip',
  'vae',
  'steps',
  'cfg',
  'sampler',
  'scheduler',
  'negative',
  'standardNegative',
  'alternateNegatives',
  'loras',
  'loraLibrary',
  'modelNeeds'
] as const
export type PresetImage = Pick<Settings['comfy'], (typeof PRESET_IMAGE_KEYS)[number]>

/**
 * The instruction wording that goes with the models: the blocks the lab may rewrite (the caption
 * rules, further rules to the director, the video rules; see server/rules.ts).
 * It is in a preset only when the owner asked for it, since it puts that text into a file meant to
 * be handed on. Applying it puts every block named here into the state it had: the text given, or
 * the wording the app ships when none is given.
 */
export interface PresetWording {
  /** The blocks whose state is recorded: those that belong to the parts the preset holds. */
  blocks: string[]
  /** Of those, the ones that were rewritten, with their text. */
  rewritten: { id: string; text: string }[]
}

/** Which part of a preset a block's wording goes with: the video rules with the video models, everything else with the image models. */
export const wordingSection = (blockId: string): PresetSection => (blockId.startsWith('video.') ? 'video' : 'image')

/** A video workflow as the app runs it: a ComfyUI graph in API format with the app's placeholders. */
export interface PresetWorkflow {
  name: string
  description: string
  graph: Record<string, unknown>
}

export interface PresetVideo {
  settings: VideoSettings
  /** The workflows the settings name, so that the preset works where they were never adopted. */
  workflows: PresetWorkflow[]
}

/**
 * Where a model file is fetched from. Only these two sites: both list a SHA-256 for each file, which
 * the download is checked against, and the app takes safetensors files from them and nothing else.
 */
export type PresetSource = { site: 'civitai'; versionId: number; modelId?: number } | { site: 'huggingface'; repo: string; path: string }

/** The folders of ComfyUI's models folder a preset's files live in. */
export const PRESET_FOLDERS = [
  'diffusion_models',
  'text_encoders',
  'vae',
  'loras',
  'checkpoints',
  'clip_vision',
  'upscale_models',
  'latent_upscale_models',
  'audio_encoders',
  'model_patches',
  'controlnet',
  'frame_interpolation',
  'embeddings'
] as const
export type PresetFolder = (typeof PRESET_FOLDERS)[number]

export interface PresetFile {
  folder: PresetFolder
  /** As ComfyUI lists it: the file name, with its subfolder when it is in one. */
  name: string
  /** What the preset uses it for, in words. */
  uses: string[]
  bytes?: number
  /** Upper case. Tells the file apart from another of the same name, and finds it under another name. */
  sha256?: string
  source?: PresetSource
  /** On this PC the file is here under this name. Not part of an exported preset. */
  local?: string
}

export interface ModelPreset {
  format: typeof PRESET_FORMAT
  version: number
  id: string
  name: string
  description: string
  savedAt: string
  /** Set on a preset that came in as a file. */
  importedAt?: string
  text?: PresetText
  image?: PresetImage
  video?: PresetVideo
  /** The instruction wording for the image and video parts, when the owner chose to save it with them. */
  wording?: PresetWording
  /** Every model file the sections above name. */
  files: PresetFile[]
}

// ---------- what this PC has of a preset ----------

export interface PresetFetch {
  state: 'waiting' | 'downloading' | 'done' | 'error'
  download?: LabDownload
  error?: string
}

export interface PresetFileStatus {
  state: 'here' | 'missing'
  /** Here, under this name instead of the preset's. */
  as?: string
  /** A file of this name is here, and it is recorded as another file than the one the preset means. */
  differs?: boolean
  /** The download of it: in progress, or how the last one ended. */
  fetch?: PresetFetch
}

export type PresetJob = 'director' | 'writer' | 'caption'

export interface PresetTextStatus {
  job: PresetJob
  id: string
  /** unknown: the list it would be in could not be read (no connection, no key). */
  state: 'here' | 'missing' | 'unknown'
  note?: string
}

export interface PresetStatus {
  /** One per file of the preset, in the same order. */
  files: PresetFileStatus[]
  text: PresetTextStatus[]
  /** new: not adopted here yet. differs: one of that name is adopted here with another graph, and applying the preset replaces it. */
  workflows: { name: string; state: 'same' | 'new' | 'differs' }[]
  /**
   * One per block the preset records. rewritten: the preset has a text for it (else it stands for the
   * app's own wording). known: this version of the app has such a block. same: the block is in that
   * state now, so applying changes nothing about it.
   */
  wording: { id: string; about?: string; rewritten: boolean; known: boolean; same: boolean }[]
  /** Files are being downloaded for it right now. */
  fetching: boolean
}

export interface PresetView {
  preset: ModelPreset
  status: PresetStatus
}

/** A download of a preset's file as it stands (about once a second), and each change of its state. */
export interface PresetFetchEvent extends PresetFetch {
  id: string
  index: number
}

/** While a preset is being saved: which model file is being read, and how far the whole job is. */
export interface PresetProgressEvent {
  text: string
  fraction: number
}

// ---------- links ----------

const CIVITAI_HOST = /(^|\.)civitai\.(com|red)$/
const HF_REPO_PART = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/

/**
 * Reads a pasted link as a place to fetch a file from: a Civitai link that names a version, or a
 * Hugging Face link to a file. undefined for anything else.
 */
export function sourceFromLink(link: string): PresetSource | undefined {
  let url: URL
  try {
    url = new URL(link.trim())
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:') return undefined
  const parts = url.pathname.split('/').filter(Boolean)
  const id = (v: string | null | undefined): number | undefined => (v && /^\d{1,12}$/.test(v) ? Number(v) : undefined)
  if (CIVITAI_HOST.test(url.hostname)) {
    // /models/<id>?modelVersionId=<version>, /model-versions/<version>, /api/download/models/<version>
    if (parts[0] === 'models') {
      const versionId = id(url.searchParams.get('modelVersionId'))
      return versionId ? { site: 'civitai', versionId, modelId: id(parts[1]) } : undefined
    }
    const versionId = parts[0] === 'model-versions' ? id(parts[1]) : parts[0] === 'api' && parts[1] === 'download' && parts[2] === 'models' ? id(parts[3]) : undefined
    return versionId ? { site: 'civitai', versionId } : undefined
  }
  if (url.hostname === 'huggingface.co' || url.hostname === 'hf.co') {
    // /<owner>/<repo>/blob|resolve/<revision>/<path to the file>
    if (parts.length < 5 || (parts[2] !== 'blob' && parts[2] !== 'resolve')) return undefined
    if (!HF_REPO_PART.test(parts[0]) || !HF_REPO_PART.test(parts[1])) return undefined
    const path = parts.slice(4).map(decodeURIComponent).join('/')
    if (!path || path.split('/').includes('..')) return undefined
    return { site: 'huggingface', repo: `${parts[0]}/${parts[1]}`, path }
  }
  return undefined
}

/** The page of a source, to show and to open. */
export function sourceLink(s: PresetSource): string {
  if (s.site === 'huggingface') return `https://huggingface.co/${s.repo}/blob/main/${s.path.split('/').map(encodeURIComponent).join('/')}`
  return s.modelId ? `https://civitai.com/models/${s.modelId}?modelVersionId=${s.versionId}` : `https://civitai.com/model-versions/${s.versionId}`
}

/** A source in a few words: "Civitai, version 12345" / "Hugging Face, owner/repo". */
export const sourceText = (s: PresetSource): string => (s.site === 'huggingface' ? `Hugging Face, ${s.repo}` : `Civitai, version ${s.versionId}`)

const GB = 1024 ** 3
/** "12.3 GB" / "412 MB". */
export const bytesText = (bytes: number): string => (bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`)

// ---------- a list of model files as it was read from a file ----------

const oneLine = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').slice(0, max).trim() : '')

/**
 * A model file as ComfyUI names it: a file name, with a subfolder in front when it is in one. It
 * becomes part of a path under the models folder, so anything that could lead out of it is refused
 * ('' is the answer for those).
 */
export function modelFileName(v: unknown): string {
  const s = oneLine(v, 240)
  if (!s || /[:*?"<>|]/.test(s) || /^[\\/]/.test(s)) return ''
  return s.split(/[\\/]/).every((part) => part && part !== '.' && part !== '..') ? s : ''
}

/** Where a file can be fetched from, as a file says it: a Civitai version or a file of a Hugging Face repository, and nothing else. */
export function cleanSource(v: unknown): PresetSource | undefined {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
  const id = (n: unknown): number | undefined => (typeof n === 'number' && Number.isFinite(n) && n >= 1 && n <= 1e12 ? Math.round(n) : undefined)
  if (o?.site === 'civitai') {
    const versionId = id(o.versionId)
    const modelId = id(o.modelId)
    return versionId ? { site: 'civitai', versionId, ...(modelId ? { modelId } : {}) } : undefined
  }
  // through the link and back: one place decides what a Hugging Face source may look like
  if (o?.site === 'huggingface' && typeof o.repo === 'string' && typeof o.path === 'string') {
    const s = sourceFromLink(`https://huggingface.co/${o.repo}/blob/main/${o.path.split('/').map(encodeURIComponent).join('/')}`)
    return s?.site === 'huggingface' ? s : undefined
  }
  return undefined
}

/** A list of model files with everything that is not one left out: each a folder of the models folder and a name inside it, once. */
export function cleanFiles(v: unknown, max = 300): PresetFile[] {
  const out: PresetFile[] = []
  for (const x of Array.isArray(v) ? v.slice(0, max) : []) {
    const o = x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : undefined
    const name = modelFileName(o?.name)
    const folder = PRESET_FOLDERS.find((f) => f === o?.folder)
    if (!o || !name || !folder || out.some((f) => f.folder === folder && f.name === name)) continue
    const f: PresetFile = {
      folder,
      name,
      uses: (Array.isArray(o.uses) ? o.uses.slice(0, 12) : []).map((u) => oneLine(u, 160)).filter(Boolean)
    }
    if (typeof o.bytes === 'number' && Number.isFinite(o.bytes) && o.bytes >= 1) f.bytes = Math.round(Math.min(1e13, o.bytes))
    if (typeof o.sha256 === 'string' && /^[0-9A-Fa-f]{64}$/.test(o.sha256)) f.sha256 = o.sha256.toUpperCase()
    const source = cleanSource(o.source)
    if (source) f.source = source
    if (modelFileName(o.local)) f.local = modelFileName(o.local)
    out.push(f)
  }
  return out
}
