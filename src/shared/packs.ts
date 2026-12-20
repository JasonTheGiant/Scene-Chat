/**
 * Model packs: a model as the app uses it, and everything that is true because of that model.
 *
 * Before 2026-12-09 what a checkpoint needs was spread over the settings (its files and numbers),
 * the rule blocks (how it is prompted, one wording for every model of a stage), the rulesets
 * (workflows and add-ons, named by story tags) and the presets (a copy of some of it). Putting
 * another checkpoint in meant rewriting texts that were tuned to the one before, and nothing said
 * which of them belonged to which model.
 *
 * A pack is the one place for it. It holds:
 * - what it is: a name, a line on what it does, its family, its main model file;
 * - how it runs: the workflows that load this model (the one that starts a video from a picture,
 *   the ones for an end picture and for continuing a video, and further ones of the same model,
 *   such as one with an add-on in its graph). The numbers of a workflow stay where they are kept
 *   already, with the workflow (VideoWorkflowInfo.numbers);
 * - how it is told: its own version of the rule blocks that are worded for a model (PACK_BLOCKS).
 *   A block the pack has no version of is the shared block, as before;
 * - what is known of it and from where: statements with an origin (the model's author, a
 *   community guide, a test made here).
 *
 * Nothing points at a pack. What renders decides: the pack of a video is the pack that owns the
 * workflow that makes it (packOfWorkflow), whoever picked that workflow (a profile of Settings, a
 * ruleset, the lab). So switching a job to another model is switching its workflow, as before, and
 * the wording follows by itself.
 *
 * The app names no model here either. A pack is data: the lab drafts it, the owner reads and
 * switches it, and a pack is a file that can be handed on.
 *
 * Picture packs (slice 2 of styles, docs/styles.md): a picture pack names one adopted picture
 * workflow. The pack of a picture is the one whose
 * workflow is in force (settings.comfy.workflow). Its workflow is picked in Settings or by a style and
 * not put on a job, and it is not made into a pack file yet. A video pack's workflows are video
 * workflows only.
 *
 * The levels of the wording (slice 3 of styles): a block worded for a model is said at up to three
 * levels. The shared wording (rules.ts) is every model's; a family's (ModelFamily: the pack's family
 * label become a record) is every pack of that family's; a pack's is its own. Each of the two lower
 * levels either stands in place of everything above it or is said after it (PackText.after), and a
 * level with nothing written is not there. A picture pack's blocks are the caption step's blocks.
 *
 * Rule isolation (docs/rule-isolation.md, slice A) retired those levels for the blocks worded for a
 * model (the generator blocks): a model is told its pack's own text for the input type of the
 * workflow that runs and nothing else. The shared texts of these blocks and the family texts stay
 * where they are kept, as the archive: readable and copyable, told to no turn. A pack's text of a
 * block is kept per input type (textKey): <block> for the main input type, <block>#end and
 * <block>#extend for a video workflow of those roles.
 */

import { cleanFiles, type PresetFile, type PresetFileStatus } from './presets'
import type { RuleTag } from './rulesets'
import type { PictureNumbers, VideoNumbers } from './types'

export const PACK_FORMAT = 'scene-chat-pack'
export const PACK_VERSION = 1

/** What a pack's model makes. */
export type PackKind = 'video' | 'picture'
export const PACK_KINDS: PackKind[] = ['video', 'picture']

/**
 * The rule blocks (server/rules.ts) that are worded for a model, by the kind of model: a pack of
 * that kind can hold its own version of each. A block that is not here says what the story asks
 * for, whatever model draws it, and no pack has a version of it.
 */
export const PACK_BLOCKS: Record<PackKind, readonly string[]> = {
  // director.video: the director's sheet of the video model; video.opening and video.dialogue: the templates of a put-together video prompt (slice B defines them)
  video: ['video.rules', 'video.default', 'director.video', 'video.opening', 'video.dialogue'],
  // the blocks the caption writer is given that are written for a picture model: not the fixed lines after them (CAPTION_FLOOR); and the director's sheet of the picture model
  picture: ['caption.rules', 'caption.extra', 'caption.standard', 'caption.alternate', 'director.picture']
}
export const packKindOfBlock = (block: string): PackKind | undefined => PACK_KINDS.find((k) => PACK_BLOCKS[k].includes(block))

/**
 * The input type a pack's text is for (rule isolation): main is text-to-picture for a picture pack and
 * image-to-video for a video pack (the workflows of the roles main and more); end is first-and-last (a
 * video that ends on a picture), extend continues a video.
 */
export type PackInput = 'main' | 'end' | 'extend'
export const PACK_INPUTS: Record<PackKind, readonly PackInput[]> = { video: ['main', 'end', 'extend'], picture: ['main'] }
export const PACK_INPUT_ABOUT: Record<PackInput, string> = {
  main: 'the main input type: text-to-picture for a picture model, image-to-video for a video model',
  end: 'first-and-last: a video that ends on a picture (a workflow of the role end)',
  extend: 'continue: a video that goes on from the last frames of the one before (a workflow of the role extend)'
}
/** The input type a workflow of a role is given its texts for. */
export const inputOfRole = (role: PackRole | undefined): PackInput => (role === 'end' ? 'end' : role === 'extend' ? 'extend' : 'main')
/** The key a pack's text of a block is kept under for an input type: <block> for main, <block>#<input> for the others. */
export const textKey = (block: string, input?: PackInput): string => (!input || input === 'main' ? block : `${block}#${input}`)
/** A key of a pack's text read back: its block and input type. undefined for what is no such key. */
export function keyParts(key: string): { block: string; input: PackInput } | undefined {
  const at = key.indexOf('#')
  const block = at < 0 ? key : key.slice(0, at)
  const input = at < 0 ? 'main' : (['end', 'extend'] as const).find((i) => i === key.slice(at + 1))
  if (!input || !packKindOfBlock(block)) return undefined
  return { block, input }
}
/** The keys a pack of a kind can hold texts under: every generator block of its kind, for every input type of its kind. */
export const packKeys = (kind: PackKind): string[] => PACK_BLOCKS[kind].flatMap((b) => PACK_INPUTS[kind].map((i) => textKey(b, i)))
/** An input type as it was given ('' or absent: main); undefined for what is none. */
export const inputOf = (raw: unknown): PackInput | undefined => (raw === undefined || raw === null || raw === '' ? 'main' : (['main', 'end', 'extend'] as const).find((i) => i === String(raw).trim().toLowerCase()))
/** Where a copied text came from: a pack's id, the archive (the shared text of the block), or a family's archived text (archive:family:<id>). */
export const ARCHIVE = 'archive'

/** Where a text of a block worded for a model is kept: every model's (the shared block), a family's, or one pack's. */
export type WordingLevel = 'shared' | 'family' | 'pack'

/** A lower level's text: in place of everything above it (the default, and what every pack text before slice 3 is), or said after it. */
export type WordingMode = 'in place' | 'after'
export const WORDING_MODES: WordingMode[] = ['in place', 'after']
export const modeOf = (t: { after?: boolean } | undefined): WordingMode => (t?.after ? 'after' : 'in place')

/** A family's text of a block: the text, whether it is said after the shared wording, and who wrote it and when. */
export interface FamilyText {
  text: string
  /** Said after the level above. Absent: it stands in its place. */
  after?: true
  changedAt?: string
  changedBy?: string
}

/**
 * A family of models: what is true of every model of one make, kept once for all of its packs. It is
 * the family label of packs (ModelPack.family) become a record: its id is the label as a slug, and a
 * pack is of the family whose id is its label's slug and whose kind is its kind. A family is there as
 * soon as a pack names it or wording is written for it; only one with wording is kept (packs.json,
 * families), the others are read off the packs.
 */
export interface ModelFamily {
  id: string
  kind: PackKind
  /** The label as it was written. */
  name: string
  /** Its wording, by block id (PACK_BLOCKS of its kind). */
  wording: Record<string, FamilyText>
  createdAt: string
  changedAt?: string
  changedBy?: string
}

/** A family as the pages and the lab read it: the record, or one read off its packs' label, with the packs of it. */
export interface FamilyView {
  id: string
  kind: PackKind
  name: string
  packs: { id: string; name: string }[]
  wording: Record<string, FamilyText>
}

/** The key a family is named by where a pack's id would stand (a ruleset's video or caption text, a trial's rule:<block>@<key>): family:<id>. */
export const FAMILY_PREFIX = 'family:'
export const familyKey = (id: string): string => `${FAMILY_PREFIX}${id}`
/** The id of a family from its label as written ("Family A" → family-a). '' for what cannot be one. */
export const familyId = (raw: unknown): string => packId(typeof raw === 'string' ? raw.replace(/^family:/i, '') : raw)
/** A key of a lower level as it is stored: family:<id> for a family, else a pack id. '' for what cannot be one. */
export function layerKey(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const t = raw.trim()
  if (/^family:/i.test(t)) {
    const id = familyId(t)
    return id ? familyKey(id) : ''
  }
  return packId(t)
}
/** The family id of a key, or undefined for a pack's key. */
export const familyOfKey = (key: string): string | undefined => (key.startsWith(FAMILY_PREFIX) ? key.slice(FAMILY_PREFIX.length) : undefined)

/**
 * Where something a pack says comes from.
 * - author: the people who made the model say so (its page, its repository, its own examples).
 * - community: someone else's guide, workflow or write-up.
 * - tested: found on this PC, by a comparison the lab or the owner made.
 * - carried: taken over from the settings as they stood when the pack was made. Nobody has checked it.
 * - copied: a copy of another model's text or of the archive (rule isolation), untested on this model until a trial passed with it.
 * - owner: a pack's text the owner wrote on the Rules page (rule isolation, slice D). The owner is not
 *   held to the lab's proof, so it is written without a trial and marked untested until one passes.
 *   Only a pack's text has it: it is no origin of a fact, and no origin the lab gives (PACK_ORIGINS).
 */
export type PackOrigin = 'author' | 'community' | 'tested' | 'carried' | 'copied' | 'owner'
export const PACK_ORIGINS: PackOrigin[] = ['author', 'community', 'tested', 'carried', 'copied']
/** The origins a pack's text can have as it is kept: the lab's, and the owner's own edit. */
export const PACK_TEXT_ORIGINS: PackOrigin[] = [...PACK_ORIGINS, 'owner']
export const PACK_ORIGIN_LABEL: Record<PackOrigin, string> = {
  author: "the model's author",
  community: 'a community guide',
  tested: 'tested here',
  carried: 'carried over from the settings, unchecked',
  copied: 'a copy of other wording',
  owner: "the owner's own edit on the Rules page, untested"
}

/** A pack's own version of a rule block. */
export interface PackText {
  text: string
  origin: PackOrigin
  /** The page it was taken or adapted from. */
  link?: string
  /** What was done to it, in a line ("the author's system instruction, shortened to our inputs"). */
  note?: string
  /** Said after the levels above it (the shared wording, the family's). Absent: it stands in place of them, as every pack text did before. Since rule isolation it is kept and not acted on: a pack's text is all its model is told. */
  after?: true
  /** A copy (origin copied, or a copy the owner then edited, origin owner): where it was copied from, a pack's id, 'archive' (the shared text of the block) or 'archive:family:<id>'. */
  copiedFrom?: string
  /** Copied and not yet tried on this model: cleared when the text is next written through a trial (trial_adopt, or pack_write with its proof). */
  untested?: true
  changedAt?: string
  changedBy?: string
}

/**
 * One thing that is known of the model: what it is about ("sampler", "clip length", "negative
 * prompt"), what is said, and who says it. One statement per subject and origin, so that what the
 * author says and what was found here can stand side by side.
 */
export interface PackFact {
  about: string
  /** The statement, as whoever records it puts it: lines and bullets are kept. */
  says: string
  /** The source's own words for it, exactly as they stand there, apart from the reading of them in says. */
  quote?: string
  origin: PackOrigin
  link?: string
  at: string
  by?: string
}

/** What a workflow is to its pack. */
export type PackRole = 'main' | 'end' | 'extend' | 'more'
export const PACK_ROLES: PackRole[] = ['main', 'end', 'extend', 'more']
export const PACK_ROLE_ABOUT: Record<PackRole, string> = {
  main: 'starts a video from a picture: the workflow a job is given when the pack is put on it',
  end: 'makes a video that ends on a picture ({{lastImage}})',
  extend: 'continues a video from its last frames ({{previous}})',
  more: 'a further workflow of the same model, for some videos only: one with an add-on in its graph, or other fixed values'
}

/**
 * Where the opening of a motion prompt (the first frame, put in by the video.opening template) comes
 * from, for a video pack's model:
 * - caption: the picture prompt the first frame was made from, word for word (the default);
 * - converted: that picture prompt rewritten by one model call into this video model's format, by the
 *   rules of video.opening (for a pair of models whose formats differ);
 * - staging: the director's staging, extended with looks, clothing and light. An experiment that waits
 *   on the owner: it is named so the seam is there, and refused in words if picked.
 */
export type OpeningSource = 'caption' | 'converted' | 'staging'
export const OPENING_SOURCES: OpeningSource[] = ['caption', 'converted', 'staging']
/** The sources that can be picked now. */
export const OPENING_SOURCES_BUILT: OpeningSource[] = ['caption', 'converted']
export const OPENING_SOURCE_ABOUT: Record<OpeningSource, string> = {
  caption: 'the picture prompt the first frame was made from, word for word',
  converted: "the picture prompt rewritten into this video model's format by one model call, by the rules of video.opening, leaving no element out",
  staging: "the director's staging extended with looks, clothing and light (not built: it waits on the owner)"
}

/** The workflows of a video pack, by the names they are adopted under. */
export interface PackVideo {
  /** Where the opening of its motion prompts comes from. Absent: caption. */
  opening?: OpeningSource
  /** '' while the pack has none that starts a video. */
  workflow: string
  endWorkflow?: string
  extendWorkflow?: string
  /** What the extension workflow needs of the part before (VideoProfile.extendContext, extendOverlap). */
  extendContext?: number
  extendOverlap?: number
  more?: string[]
}

export interface ModelPack {
  format: typeof PACK_FORMAT
  version: number
  /** Lower case, letters, digits and hyphens. */
  id: string
  name: string
  kind: PackKind
  /** What it is and what it is for, in a sentence, for someone who does not know how the models work. */
  about: string
  /** The family of models it belongs to, as its page says it ("LTXV 2.3"). Told to the reader; the app does nothing by it. */
  family?: string
  /** The main model file its workflows load, as ComfyUI lists it. How a new workflow of the same model finds its pack. */
  model?: string
  /** A video pack's workflows. A picture pack has none ({ workflow: '' }). */
  video: PackVideo
  /** A picture pack's workflow: an adopted picture workflow by name. Only on a picture pack. */
  picture?: { workflow: string }
  /** Its own texts of the generator blocks, by key (textKey: <block>, <block>#end, <block>#extend; PACK_BLOCKS of its kind). */
  wording: Record<string, PackText>
  /** Its regression set per input type: the name of a saved trial whose bases a trial has to include to prove a write of its rules (rule isolation). */
  regression?: Partial<Record<PackInput, string>>
  facts: PackFact[]
  /** Anything else worth knowing, in a few sentences: what it is good and bad at. */
  notes?: string
  /**
   * Every model file its workflows load, with what tells the file apart and where it can be fetched
   * from: read from the graphs and from the files on this PC (server/packfile.ts), put right by the
   * lab where the reading is wrong. Absent until the files were read once.
   */
  files?: PackFile[]
  /** When the files were last read from the graphs. */
  filesAt?: string
  createdAt: string
  changedAt?: string
  changedBy?: string
}

export const MAX_PACKS = 60
export const MAX_PACK_TEXT = 30_000
export const MAX_PACK_FACTS = 40
export const MAX_FACT_SAYS = 1500
export const MAX_FACT_QUOTE = 1000
export const MAX_PACK_WORKFLOWS = 24
export const MAX_PACK_FILES = 80

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/

/** A pack id as it is stored: lower case, anything else as hyphens. '' for what cannot be one. */
export function packId(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const id = raw
    .trim()
    .toLowerCase()
    .replace(/\.(safetensors|sft|gguf|ckpt|pt|pth|bin)$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '')
  return ID.test(id) ? id : ''
}

/** Every workflow of a pack, the main one first. */
export const packWorkflows = (p: Pick<ModelPack, 'video'>): string[] => [p.video.workflow, p.video.endWorkflow, p.video.extendWorkflow, ...(p.video.more ?? [])].filter((n): n is string => !!n)

/** What a workflow is to a pack; undefined when the pack does not hold it. */
export function packRoleOf(p: Pick<ModelPack, 'video'>, workflow: string): PackRole | undefined {
  if (!workflow) return undefined
  if (p.video.workflow === workflow) return 'main'
  if (p.video.endWorkflow === workflow) return 'end'
  if (p.video.extendWorkflow === workflow) return 'extend'
  return p.video.more?.includes(workflow) ? 'more' : undefined
}

/** The pack a workflow belongs to. A workflow is in one pack at most. */
export const packOfWorkflow = (packs: ModelPack[], workflow: string | undefined): ModelPack | undefined => (workflow ? packs.find((p) => packRoleOf(p, workflow)) : undefined)

/** The picture pack of a picture workflow: the pack of every picture it makes. */
export const picturePackOf = (packs: ModelPack[], workflow: string): ModelPack | undefined => packs.find((p) => p.kind === 'picture' && (p.picture?.workflow ?? '') === workflow)

/** A pack by its id, or by its name as someone typed it. */
export function packNamed(packs: ModelPack[], raw: unknown): ModelPack | undefined {
  const want = typeof raw === 'string' ? raw.trim() : ''
  if (!want) return undefined
  return packs.find((p) => p.id === want) ?? packs.find((p) => p.id === packId(want)) ?? packs.find((p) => p.name.toLowerCase() === want.toLowerCase())
}

// ---------- a pack as the pages and the lab read it ----------

/** A workflow of a pack with what is known of it. */
export interface PackWorkflowView {
  name: string
  role: PackRole
  /** Not in the library: adopted under another name since, or removed. */
  missing?: boolean
  about?: string
  /** What the workflow is handed of a spoken line: its sound, its words, or nothing. */
  speech?: 'sound' | 'text'
  /** The numbers kept with it, as it was last used in a job. */
  numbers?: Record<string, unknown>
}

/** A job a pack has now: a profile of the video settings, or the videos of a ruleset. */
export interface PackJob {
  /** "standard", an alternate's name, or the tags of a ruleset as "{a, b}". */
  where: string
  /** What that is for the owner, in words. */
  what: string
  workflow: string
}

export interface PackView {
  pack: ModelPack
  workflows: PackWorkflowView[]
  jobs: PackJob[]
  /** Per block of its kind: whether the pack has its own version (and whether it is said after the levels above), whether its family has one, and how long the text in effect is. */
  blocks: { id: string; own: boolean; characters: number; origin?: PackOrigin; after?: true; family?: 'in place' | 'after'; copiedFrom?: string; untested?: true }[]
  /** Its texts for the input types other than main (<block>#end, <block>#extend), when it has any. */
  inputs?: { key: string; characters: number; origin: PackOrigin; copiedFrom?: string; untested?: true }[]
  /** The family it is of (ModelPack.family as a slug), when it names one. */
  family?: string
}

export interface PackList {
  packs: PackView[]
  /** Adopted video workflows that no pack holds: a video they make is told by the shared blocks. */
  loose: { name: string; about?: string; jobs: string[] }[]
  /** The families: the ones with wording, and the ones packs name. */
  families?: FamilyView[]
}

// ---------- the model files of a pack ----------

/**
 * A model file a pack's workflows load. It is a preset's file (shared/presets.ts: folder, name,
 * size, SHA-256, where it can be fetched from), so the same code finds it on this PC and fetches it;
 * uses names the workflows that load it.
 */
export interface PackFile extends PresetFile {
  /** What it is to the model, in a few words ("diffusion model", "distillation LoRA"). */
  role?: string
  /** The workflows run without it too. Absent: it is required. */
  optional?: boolean
}

/** A pack's list of files as it was read from a file: a preset's files, each with its role and whether the workflows run without it. */
export function cleanPackFiles(v: unknown): PackFile[] {
  const list = (Array.isArray(v) ? v.slice(0, MAX_PACK_FILES) : []) as (Partial<PackFile> | undefined)[]
  return cleanFiles(list, MAX_PACK_FILES).map((f) => {
    const o = list.find((x) => x?.folder === f.folder && typeof x?.name === 'string' && x.name.trim() === f.name)
    const role = typeof o?.role === 'string' ? o.role.replace(/\s+/g, ' ').trim().slice(0, 80) : ''
    return { ...f, ...(role ? { role } : {}), ...(o?.optional === true ? { optional: true } : {}) }
  })
}

/** What a folder of the models folder holds, as the role a file is given until someone says it better. */
export const PACK_FILE_ROLES: Record<PresetFile['folder'], string> = {
  diffusion_models: 'diffusion model',
  text_encoders: 'text encoder',
  vae: 'VAE',
  loras: 'LoRA',
  checkpoints: 'checkpoint',
  clip_vision: 'vision encoder',
  upscale_models: 'upscaler',
  latent_upscale_models: 'latent upscaler',
  audio_encoders: 'audio encoder',
  model_patches: 'model patch',
  controlnet: 'ControlNet',
  frame_interpolation: 'frame interpolation',
  embeddings: 'embedding'
}

/** A file of a pack with what this PC has of it. */
export interface PackFileView extends PackFile, PresetFileStatus {
  /** It names a place it can be fetched from. */
  canFetch: boolean
}

// ---------- a pack as a file to hand on ----------

/**
 * A pack with everything it needs to work on another PC: the graphs of its workflows (a pack in the
 * library names them only), the model files they load, and the video parts of rulesets that are
 * worded for it. server/packfile.ts writes and reads it.
 */
export const PACK_FILE_FORMAT = 'scene-chat-pack-file'
/**
 * 2 (styles, slice 6): a picture pack with its picture workflow and the values kept with it, the pack's
 * family with its text of the blocks of the pack's kind, and the caption parts of rulesets and the parts
 * worded for the family beside the video parts worded for the pack. A file of version 1 is read as it was.
 */
/**
 * 3 (rule isolation, docs/rule-isolation.md): the pack's texts are kept per input type (<block>,
 * <block>#end, <block>#extend), a copied text says where it was copied from and whether it is untested,
 * and the generator blocks include the director's sheets. A pack's text is all its model is told; the
 * family's wording a file carries is archive on the PC it comes to. The pack's regression set names a
 * saved trial of the PC it was made on, which a file does not carry, so it is left out. A file of
 * version 2 or 1 is read as it was: its texts are the pack's texts for the main input type.
 */
export const PACK_FILE_VERSION = 3

export interface PackFileWorkflow {
  name: string
  role: PackRole
  description: string
  /** The values the app fills in ({{prompt}}, {{image}}, …), as the graph names them: for the reader, the graph decides. */
  placeholders: string[]
  /** What the model needs, as the workflow was last used in a job. */
  numbers?: VideoNumbers
  /** A picture workflow's values kept with it (picturerecords.ts: model files, add-ons, sampling, negative prompt, size), as they were on the PC it comes from. */
  kept?: PictureNumbers
  /** The node classes the graph is made of: a custom node among them has to be installed in ComfyUI on the PC the file is read on. */
  nodes?: string[]
  /** The API graph. Absent in a file that names its workflows only: they then have to be adopted on the PC it is read on. */
  graph?: Record<string, unknown>
}

/** A part of a ruleset as it is worded for the pack, or for the pack's family. */
export interface PackFileRuleset {
  tags: string[]
  /** What the ruleset is for, for a PC that has none of these tags yet. */
  about?: string
  text: string
  replace?: boolean
  /** The caption part (Ruleset.captionFor). Absent: the video part (Ruleset.videoFor), as in every file of version 1. */
  part?: 'caption'
  /** Worded for the pack's family (family:<id>). Absent: for the pack itself. */
  family?: true
}

export interface PackBundle {
  format: typeof PACK_FILE_FORMAT
  version: number
  exportedAt: string
  /** The pack, with its files (ModelPack.files) as they were read on the PC it comes from. */
  pack: ModelPack
  workflows: PackFileWorkflow[]
  /** The pack's family (its family label as a record), with its own text of the blocks of the pack's kind: only when it has some. */
  family?: ModelFamily
  rulesets?: {
    /** The tags those rulesets are of, as they are defined where the file comes from. */
    tags: RuleTag[]
    texts: PackFileRuleset[]
  }
}

/** What to do where a pack file meets something of the same name on this PC. Nothing is decided for the reader. */
export interface PackImportChoices {
  /** A pack of this id is here: put the file's in its place, or bring it in beside it under an id of its own. */
  pack?: 'replace' | 'copy'
  /** A workflow of the same name is here with another graph, or in another pack: put the file's in its place, bring it in under a new name, or use the one that is here. */
  workflows?: 'replace' | 'rename' | 'mine'
  /** A tag of the same name is defined otherwise here: word the file's texts for the tag as it is here, or leave the texts of such tags out. */
  tags?: 'mine' | 'skip'
  /** The pack's family is here and words a block otherwise than the file (or a ruleset text for the family): keep the family as it is here, or put the file's wording in its place. */
  family?: 'mine' | 'replace'
}

/** What a pack file would do on this PC, before anything is written. */
export interface PackImportCheck {
  pack: { id: string; name: string; about: string; kind?: PackKind; model?: string; wording: string[]; facts: number; state: 'new' | 'here'; becomes?: string }
  workflows: { name: string; role: PackRole; state: 'new' | 'same' | 'differs' | 'in another pack' | 'not in the file'; inPack?: string; becomes?: string }[]
  files: PackFileView[]
  /** The pack's family as the file has it, and what is here of it: new (nothing here names it or words it), same, or differs (the blocks whose wording is not the same); becomes says what is done. */
  family?: { id: string; name: string; kind: PackKind; blocks: string[]; state: 'new' | 'same' | 'differs'; differs?: string[]; becomes?: string }
  tags: { name: string; state: 'new' | 'same' | 'differs' | 'built in'; here?: string; inTheFile?: string }[]
  rulesets: { tags: string[]; part?: 'video' | 'caption'; for?: string; state: 'new ruleset' | 'added to a ruleset here' | 'replaces the text for this pack' | 'same' | 'left out'; why?: string }[]
  /** What needs a choice before the file can come in, each with the choices there are. */
  conflicts: string[]
  /** What is wrong with the file itself: nothing comes in while one of these stands. */
  problems: string[]
  /** What does not stand in the way, and is worth knowing before a video is made: node classes this ComfyUI lacks, files that are missing. */
  notes: string[]
}
