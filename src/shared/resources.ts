/**
 * What is installed on this PC to run the app with, one entry per model: the files of ComfyUI's
 * models folder and the language models of the local model server. For each: how large it is, what
 * uses it now, what else names it, when it was last used, and what the owner said about it.
 * The Models view shows them, and the lab reads the same list before it calls anything unused.
 */

/**
 * Where a model stands, worked out from what refers to it. Best first:
 * - active: it has a job now. A setting names it, or a workflow that is in a slot does.
 * - reserve: nothing runs it now, but something of the owner's names it: a preset, an adopted
 *   workflow that is in no slot, a workflow the lab saved.
 * - dormant: nothing names it, but it was used before: by a picture of a chat, a render, a reply.
 * - unreferenced: nothing the app can see names it and there is no record of a use. That is not
 *   proof that it is unused: it may be used in ComfyUI directly, or have been used before records began.
 */
export type ResourceStatus = 'active' | 'reserve' | 'dormant' | 'unreferenced'
export const RESOURCE_STATUSES: ResourceStatus[] = ['active', 'reserve', 'dormant', 'unreferenced']
export const RESOURCE_STATUS_LABEL: Record<ResourceStatus, string> = { active: 'Active', reserve: 'In reserve', dormant: 'Dormant', unreferenced: 'No reference found' }
export const RESOURCE_STATUS_MEANING: Record<ResourceStatus, string> = {
  active: 'has a job now: a setting or a workflow in use names it',
  reserve: 'no job now, but a preset or a saved workflow names it',
  dormant: 'nothing names it, but it was used before',
  unreferenced: 'nothing the app can see names it, and no use is on record. It may still be used outside the app'
}

/**
 * The owner's word on a model, which outranks everything worked out about it.
 * keep: it stays, whatever its status; the lab cannot ask to delete it and is told not to propose it.
 * expendable: it may go when room is needed (the lab still has to ask before anything is deleted).
 */
export type ResourceMark = 'keep' | 'expendable'
export const RESOURCE_MARK_LABEL: Record<ResourceMark, string> = { keep: 'Keep', expendable: 'May go' }

export interface Resource {
  /** "file:<folder>/<name>" for a file of the models folder, "text:<name>" for a language model of the local server. */
  key: string
  kind: 'file' | 'text'
  /** Files: the folder of the models folder it is in. */
  folder?: string
  /** As ComfyUI lists it inside its folder; a language model by its name on the server (without "local:"). */
  name: string
  /** 0 where the server does not say (a language model of a server other than Ollama). */
  bytes: number
  status: ResourceStatus
  /** The jobs it has now ("Image model", "Director"). */
  roles: string[]
  /** What else names it ('preset "Fast video"', 'adopted video workflow wan-i2v (in no slot)'). */
  named: string[]
  /** The last use on record, and how many there are. Absent: none on record. */
  lastUsed?: number
  uses?: number
  /** Text models: it is in the list of models picked or used earlier (Settings → Accounts & connections). */
  inHistory?: boolean
  /** lab: the lab downloaded it. owner: it was here otherwise. */
  source: 'lab' | 'owner'
  /** For a lab download: the model page or repository it came from, and when. */
  from?: string
  downloadedAt?: string
  /** Files: when the file was last written. */
  modified?: number
  mark?: ResourceMark
  /** What was noted with the mark (who set it, why). */
  note?: string
  /** Text models: kept because a model of the same weights is marked keep (a context variant and its base). */
  keptWith?: string
  /** Text models: a context variant of this model (the same weights under a second name, almost no disk space of its own). */
  variantOf?: string
  /** Text models: in memory right now. */
  loaded?: boolean
}

/**
 * What kind of thing a model file is, for someone who knows prompting and not how the models work:
 * a name for it and a line on what it does. Told from the folder of ComfyUI's models folder it is in.
 */
export interface ResourceKind {
  /** In the order a set is listed in: the model that does the work first, then what it needs. */
  rank: number
  label: string
  what: string
}
const MAIN: ResourceKind = { rank: 0, label: 'Main model', what: 'The model that does the actual work: it makes the picture or the video. Everything else in the set is there to serve it.' }
const KINDS: Record<string, ResourceKind> = {
  diffusion_models: MAIN,
  unet: MAIN,
  checkpoints: { ...MAIN, what: `${MAIN.what} A checkpoint can carry some of its helpers inside the same file.` },
  loras: { rank: 1, label: 'Add-on (LoRA)', what: 'A small file laid over a main model. It teaches the model one thing (a look, a subject, a kind of movement), or lets it finish in fewer steps. It only works with the model family it was made for.' },
  text_encoders: { rank: 2, label: 'Prompt reader', what: 'Turns the words of a prompt into what the main model understands. Each main model needs the one it was trained with.' },
  clip: { rank: 2, label: 'Prompt reader', what: 'Turns the words of a prompt into what the main model understands. Each main model needs the one it was trained with.' },
  vae: { rank: 3, label: 'Decoder (VAE)', what: 'The last step: turns what the main model worked out into a picture, a video or sound you can play. Each model family has its own.' },
  clip_vision: { rank: 4, label: 'Picture reader', what: 'Lets a model look at a picture it is given, such as the first frame of a video.' },
  audio_encoders: { rank: 4, label: 'Sound reader', what: 'Lets a video model listen to a spoken line, so that lips can move with it.' },
  latent_upscale_models: { rank: 5, label: 'Upscaler', what: 'Makes a result larger and sharper as part of making it.' },
  upscale_models: { rank: 5, label: 'Upscaler', what: 'Makes a finished picture or video larger and sharper.' },
  frame_interpolation: { rank: 5, label: 'Smoother', what: 'Draws the frames in between, so that a video plays more smoothly.' },
  controlnet: { rank: 4, label: 'Guide (ControlNet)', what: 'Lets a picture follow a given pose, outline or depth.' },
  model_patches: { rank: 4, label: 'Model patch', what: 'An extra part laid into a main model for one ability.' }
}
const TEXT_KIND: ResourceKind = { rank: 0, label: 'Language model', what: 'A model that writes text on your own PC, through your local model server: it can write replies, direct scenes, or run the lab.' }
const OTHER_KIND: ResourceKind = { rank: 6, label: 'Helper file', what: 'A file a workflow loads beside its main model.' }
export const resourceKind = (r: Pick<Resource, 'kind' | 'folder'>): ResourceKind => (r.kind === 'text' ? TEXT_KIND : (KINDS[(r.folder ?? '').toLowerCase()] ?? OTHER_KIND))

/** The parts of the app that models work for, in the order the Models view shows them. */
export const RESOURCE_AREAS = ['story', 'pictures', 'video', 'sound', 'lab'] as const
export type ResourceArea = (typeof RESOURCE_AREAS)[number]
export const RESOURCE_AREA_LABEL: Record<ResourceArea, string> = { story: 'Story', pictures: 'Pictures', video: 'Video', sound: 'Voice and sound', lab: 'Lab' }

/**
 * A set: the models that do one job together. A picture or a video is never made by one file; it
 * takes a main model, the prompt reader and decoder it was trained with, and often add-ons. The
 * Models view shows the sets, since "what makes my videos" is a set and not a file.
 */
export interface ResourceSet {
  /** "story:writer", "pictures", "video:<workflow>", "sound:<workflow>", "lab:orchestrator". */
  id: string
  area: ResourceArea
  /** What it is called: the job ("Writer") or the workflow's name. */
  title: string
  /** What it does for the owner now, one line each ("Makes the video of a reply"). None: it is set aside. */
  jobs: string[]
  /** in use: it has a job now. aside: an adopted workflow that is in no slot. */
  state: 'in use' | 'aside'
  /** What the lab wrote about a workflow when it adopted it. */
  about?: string
  /** It runs at a service, not on this PC: the service, and the model's name there. Nothing of it is on the disk. */
  online?: { service: string; model: string }
  /** The models of this PC it is made of (Resource.key), main model first. */
  parts: string[]
  /** Model files it names that are not on this PC: it cannot run until they are. */
  missing: string[]
}

export interface ResourceDrive {
  drive: string
  free: number
  total: number
  holds: string[]
}

export interface ResourceList {
  resources: Resource[]
  /** The sets the models work in: the ones with a job now first, then the ones set aside. */
  sets: ResourceSet[]
  drives: ResourceDrive[]
  modelsDir: string
  /** Since when uses are recorded as they happen. Earlier ones are known only from the pictures of chats. */
  recordsSince: number
  /** What could not be read, in words (the local model server did not answer, …). */
  problems: string[]
  at: number
}

/** A model the lab may not ask to delete: the owner marked it, or a model of the same weights. */
export const isKept = (r: Pick<Resource, 'mark' | 'keptWith'>): boolean => r.mark === 'keep' || !!r.keptWith
