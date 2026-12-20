import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import * as privatefiles from './privatefiles'
import { notInTrial } from './trialinputs'
import {
  MAX_FACT_QUOTE,
  MAX_FACT_SAYS,
  MAX_PACK_FACTS,
  MAX_PACK_TEXT,
  MAX_PACK_WORKFLOWS,
  MAX_PACKS,
  OPENING_SOURCE_ABOUT,
  OPENING_SOURCES,
  OPENING_SOURCES_BUILT,
  PACK_BLOCKS,
  ARCHIVE,
  PACK_FORMAT,
  PACK_INPUTS,
  PACK_INPUT_ABOUT,
  PACK_KINDS,
  PACK_ORIGINS,
  PACK_TEXT_ORIGINS,
  PACK_ROLES,
  PACK_VERSION,
  WORDING_MODES,
  cleanPackFiles,
  familyId,
  modeOf,
  packId,
  inputOf,
  keyParts,
  packKeys,
  packKindOfBlock,
  packNamed,
  textKey,
  packOfWorkflow,
  packRoleOf,
  packWorkflows,
  picturePackOf,
  type FamilyText,
  type FamilyView,
  type ModelFamily,
  type ModelPack,
  type OpeningSource,
  type WordingMode,
  type PackFact,
  type PackFile,
  type PackInput,
  type PackJob,
  type PackKind,
  type PackList,
  type PackOrigin,
  type PackRole,
  type PackText,
  type PackVideo,
  type PackView,
  type PackWorkflowView
} from '../shared/packs'
import { PRESET_FOLDERS } from '../shared/presets'
import { tagText, type RulesetLibrary } from '../shared/rulesets'
import type { Settings, VideoProfile } from '../shared/types'
import { libraryDir } from './store'
import { PICTURE_NAME, readRecord } from './picturerecords'
import { listPictureWorkflows, pictureInfo } from './pictures'
import * as videos from './video'
import { templateProblem } from './videoassembly'

/**
 * The library of model packs (shared/packs.ts says what one is). Kept in the library folder like
 * the rewritten rule blocks and the rulesets (packs.json, every change logged in
 * packs-history.jsonl), so it survives updates and a change can be put back by hand.
 *
 * The lab drafts packs (its pack tools) and the app makes one for every model that has a job and no
 * pack yet (ensure). Reading is cheap and without waiting, because the wording of a prompt asks for
 * a pack's text while it is being put together (rules.ts).
 */

const file = (): string => join(libraryDir(), 'packs.json')
const historyFile = (): string => join(libraryDir(), 'packs-history.jsonl')

// Kept in two files by what the screen has rated each pack (privatefiles.ts): packs.json holds the packs rated
// public, packs-private.json the others. Here they are read and written as one. The families with
// wording (slice 3 of styles) are a second list of the same file, each rated by itself; a library with
// none has no such list, and its file is as it was.
const SPLIT: privatefiles.Container[] = [
  { path: ['packs'], key: (p: { id?: string }) => String(p?.id ?? '') },
  { path: ['families'], key: (f: { id?: string; kind?: string }) => `${String(f?.kind ?? '')}:${String(f?.id ?? '')}` }
]
privatefiles.kept.stores.push({ file: () => file(), containers: SPLIT })
privatefiles.kept.logs.push(() => historyFile())

let cache: { mtime: string; packs: ModelPack[]; families: ModelFamily[] } | undefined

const WORKFLOW = /^[a-z0-9][a-z0-9-]{1,40}$/
const line = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const body = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, max) : '')
/** A short text that keeps its lines: spaces at line ends and runs of empty lines go, nothing else. */
const tidy = (v: unknown): string =>
  typeof v === 'string'
    ? v
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((l) => l.trimEnd())
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    : ''
const lines = (v: unknown, max: number): string => tidy(v).slice(0, max)
const workflowName = (v: unknown): string => (typeof v === 'string' && WORKFLOW.test(v.trim()) ? v.trim() : '')
const originOf = (v: unknown): PackOrigin | undefined => PACK_ORIGINS.find((o) => o === v)
/** The origin of a pack's text as it is kept: the lab's origins, and the owner's own edit (rule isolation, slice D). */
const textOriginOf = (v: unknown): PackOrigin | undefined => PACK_TEXT_ORIGINS.find((o) => o === v)
/** The name a saved trial can have (lab/savedtrials.ts). */
const SAVED_TRIAL_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/
const whole = (v: unknown, min: number, max: number): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(max, Math.max(min, v))) : undefined)

/** A link as it is kept: https, to a page. Anything else is left out. */
function linkOf(v: unknown): string | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined
  try {
    const url = new URL(v.trim())
    return url.protocol === 'https:' ? url.toString().slice(0, 500) : undefined
  } catch {
    return undefined
  }
}

function cleanVideo(raw: unknown, taken: Set<string>): PackVideo {
  const v = (raw && typeof raw === 'object' ? raw : {}) as PackVideo
  // a workflow is in one pack, and in one place of it: the first that names it keeps it
  const take = (name: unknown): string => {
    const n = workflowName(name)
    if (!n || taken.has(n)) return ''
    taken.add(n)
    return n
  }
  const workflow = take(v.workflow)
  const endWorkflow = take(v.endWorkflow)
  const extendWorkflow = take(v.extendWorkflow)
  const more = (Array.isArray(v.more) ? v.more : []).map(take).filter(Boolean).slice(0, MAX_PACK_WORKFLOWS)
  const extendContext = whole(v.extendContext, 1, 128)
  const extendOverlap = whole(v.extendOverlap, 0, 128)
  // the caption is the default and is not kept; a source not built yet (staging) is not kept either
  const opening = OPENING_SOURCES_BUILT.find((s) => s === v.opening && s !== 'caption')
  return {
    ...(opening ? { opening } : {}),
    workflow,
    ...(endWorkflow ? { endWorkflow } : {}),
    ...(extendWorkflow ? { extendWorkflow } : {}),
    ...(extendWorkflow && extendContext !== undefined ? { extendContext } : {}),
    ...(extendWorkflow && extendOverlap !== undefined ? { extendOverlap } : {}),
    ...(more.length ? { more } : {})
  }
}

/**
 * Packs as they were read, with everything that is not one left out: a file edited by hand, or one
 * that came from someone else, must not break a turn. Texts are kept as text and nothing in them is
 * acted on: a pack's wording only ever goes into the instructions of a model that writes a prompt.
 */
export function clean(raw: unknown): ModelPack[] {
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as { packs?: unknown })?.packs) ? (raw as { packs: unknown[] }).packs : []
  const out: ModelPack[] = []
  const taken = new Set<string>()
  for (const item of list) {
    const p = (item && typeof item === 'object' ? item : {}) as Partial<ModelPack>
    const id = packId(p.id)
    const kind = PACK_KINDS.find((k) => k === p.kind)
    if (!id || !kind || out.some((x) => x.id === id)) continue
    // a picture pack names one picture workflow, and no two packs the same one: one that names none, or no name a workflow can have, is not one
    const named = p.picture?.workflow
    if (kind === 'picture' && !(typeof named === 'string' && PICTURE_NAME.test(named))) continue
    const picture = kind === 'picture' ? (named as string) : undefined
    if (picture !== undefined && out.some((x) => x.kind === 'picture' && (x.picture?.workflow ?? '') === picture)) continue
    const wording: Record<string, PackText> = {}
    // every generator block of its kind, for every input type of its kind (rule isolation: <block>, <block>#end, <block>#extend)
    for (const key of packKeys(kind)) {
      const t = (p.wording as Record<string, Partial<PackText>> | undefined)?.[key]
      const text = body(t?.text, MAX_PACK_TEXT)
      if (!text) continue
      const link = linkOf(t?.link)
      const note = line(t?.note, 300)
      const origin = textOriginOf(t?.origin) ?? 'carried'
      // a copy says where it came from, and so does a copy the owner edited since
      const copiedFrom = origin === 'copied' || origin === 'owner' ? line(t?.copiedFrom, 80) : ''
      wording[key] = {
        text,
        origin,
        ...(link ? { link } : {}),
        ...(note ? { note } : {}),
        ...(t?.after === true ? { after: true as const } : {}),
        ...(copiedFrom ? { copiedFrom } : {}),
        ...(t?.untested === true ? { untested: true as const } : {}),
        ...(line(t?.changedAt, 40) ? { changedAt: line(t?.changedAt, 40) } : {}),
        ...(line(t?.changedBy, 80) ? { changedBy: line(t?.changedBy, 80) } : {})
      }
    }
    // the regression set per input type: a saved trial's name
    const regression: Partial<Record<PackInput, string>> = {}
    for (const input of PACK_INPUTS[kind]) {
      const name = line((p.regression as Record<string, unknown> | undefined)?.[input], 48)
      if (name && SAVED_TRIAL_NAME.test(name)) regression[input] = name
    }
    const facts: PackFact[] = []
    for (const f of Array.isArray(p.facts) ? p.facts : []) {
      const about = line(f?.about, 60).toLowerCase()
      // lines and bullets are kept: a recommendation, its numbers and the conditions of a test do not fit one run of words (T-0034)
      const says = lines(f?.says, MAX_FACT_SAYS)
      const origin = originOf(f?.origin)
      if (!about || !says || !origin || facts.some((x) => x.about === about && x.origin === origin)) continue
      const link = linkOf(f.link)
      const quote = lines(f.quote, MAX_FACT_QUOTE)
      facts.push({ about, says, ...(quote ? { quote } : {}), origin, ...(link ? { link } : {}), at: line(f.at, 40) || new Date(0).toISOString(), ...(line(f.by, 80) ? { by: line(f.by, 80) } : {}) })
      if (facts.length >= MAX_PACK_FACTS) break
    }
    const family = line(p.family, 60)
    const model = line(p.model, 300)
    const notes = body(p.notes, 2000)
    const files = Array.isArray(p.files) ? cleanPackFiles(p.files) : undefined
    out.push({
      format: PACK_FORMAT,
      version: PACK_VERSION,
      id,
      name: line(p.name, 80) || id,
      kind,
      about: line(p.about, 400),
      ...(family ? { family } : {}),
      ...(model ? { model } : {}),
      video: picture !== undefined ? { workflow: '' } : cleanVideo(p.video, taken),
      ...(picture !== undefined ? { picture: { workflow: picture } } : {}),
      wording,
      ...(Object.keys(regression).length ? { regression } : {}),
      facts,
      ...(notes ? { notes } : {}),
      ...(files ? { files } : {}),
      ...(files && line(p.filesAt, 40) ? { filesAt: line(p.filesAt, 40) } : {}),
      createdAt: line(p.createdAt, 40) || new Date(0).toISOString(),
      ...(line(p.changedAt, 40) ? { changedAt: line(p.changedAt, 40) } : {}),
      ...(line(p.changedBy, 80) ? { changedBy: line(p.changedBy, 80) } : {})
    })
    if (out.length >= MAX_PACKS) break
  }
  return out
}

/** The families with wording as they were read, with everything that is not one left out. Texts are kept as text, as a pack's are. */
export function cleanFamilies(raw: unknown): ModelFamily[] {
  const list = Array.isArray((raw as { families?: unknown })?.families) ? (raw as { families: unknown[] }).families : []
  const out: ModelFamily[] = []
  for (const item of list) {
    const f = (item && typeof item === 'object' ? item : {}) as Partial<ModelFamily>
    const id = familyId(f.id)
    const kind = PACK_KINDS.find((k) => k === f.kind)
    if (!id || !kind || out.some((x) => x.id === id && x.kind === kind)) continue
    const wording: Record<string, FamilyText> = {}
    for (const block of PACK_BLOCKS[kind]) {
      const t = (f.wording as Record<string, Partial<FamilyText>> | undefined)?.[block]
      const text = body(t?.text, MAX_PACK_TEXT)
      if (!text) continue
      wording[block] = { text, ...(t?.after === true ? { after: true as const } : {}), ...(line(t?.changedAt, 40) ? { changedAt: line(t?.changedAt, 40) } : {}), ...(line(t?.changedBy, 80) ? { changedBy: line(t?.changedBy, 80) } : {}) }
    }
    // a family with no wording is not kept: it is read off its packs, or it is not there
    if (!Object.keys(wording).length) continue
    out.push({
      id,
      kind,
      name: line(f.name, 60) || id,
      wording,
      createdAt: line(f.createdAt, 40) || new Date(0).toISOString(),
      ...(line(f.changedAt, 40) ? { changedAt: line(f.changedAt, 40) } : {}),
      ...(line(f.changedBy, 80) ? { changedBy: line(f.changedBy, 80) } : {})
    })
    if (out.length >= MAX_PACKS) break
  }
  return out
}

function read(): { packs: ModelPack[]; families: ModelFamily[] } {
  const mtime = privatefiles.stamp(file())
  if (cache && cache.mtime === mtime) return cache
  // unreadable or not there: there are no packs, and every video is told by the shared blocks
  const raw = privatefiles.readSplit(file(), SPLIT)
  cache = { mtime, packs: raw === undefined ? [] : clean(raw), families: raw === undefined ? [] : cleanFamilies(raw) }
  return cache
}

/** The packs. Read again when the file changes, so a change made by another process (the lab's command line) is picked up. */
export const library = (): ModelPack[] => read().packs

/** The families that have wording of their own. */
export const familyRecords = (): ModelFamily[] => read().families

function write(next: ModelPack[], entry: Record<string, unknown>, families: ModelFamily[] = familyRecords()): void {
  // a lab trial changes no pack (trialinputs.ts)
  notInTrial('pack')
  mkdirSync(libraryDir(), { recursive: true })
  // the list of families only when there is one: a library without family wording keeps the file it had
  privatefiles.writeSplit(file(), { packs: next, ...(families.length ? { families } : {}) }, SPLIT)
  cache = undefined
  privatefiles.appendLog(historyFile(), JSON.stringify({ at: new Date().toISOString(), ...entry }), entry)
}

const copy = (packs: ModelPack[]): ModelPack[] => JSON.parse(JSON.stringify(packs)) as ModelPack[]

const namesList = (packs: ModelPack[]): string => (packs.length ? packs.map((p) => `${p.id} (${p.name})`).join(', ') : 'none yet')

/** A pack of the library by id or name; the error names the ones there are. */
export function get(raw: unknown): ModelPack {
  const packs = library()
  const p = packNamed(packs, raw)
  if (!p) throw new Error(`There is no pack "${String(raw ?? '')}". The packs: ${namesList(packs)}.`)
  return p
}

/** The pack a workflow belongs to: the pack of every video that workflow makes. */
export const ofWorkflow = (workflow: string | undefined): ModelPack | undefined => packOfWorkflow(library(), workflow)

/**
 * A pack's own version of a rule block, for a model call that is being put together: undefined when
 * the pack has none, and the shared block then stands (rules.ts).
 */
export const textFor = (pack: string | undefined, block: string): string | undefined => (pack ? library().find((p) => p.id === pack)?.wording[block]?.text : undefined)

/** A pack's own version of a block with how it is said (in place, or after the levels above): undefined when it has none. */
export const packTextOf = (pack: string | undefined, block: string): PackText | undefined => (pack ? library().find((p) => p.id === pack)?.wording[block] : undefined)

/** The packs that have their own version of a block. */
export const withOwn = (block: string): { id: string; name: string; characters: number; after?: true }[] =>
  library()
    .filter((p) => p.wording[block])
    .map((p) => ({ id: p.id, name: p.name, characters: p.wording[block].text.length, ...(p.wording[block].after ? { after: true as const } : {}) }))

// ---------- families (slice 3 of styles) ----------

/** The family a pack is of: its label as a slug, of the pack's kind. undefined for a pack that names none, or no pack. */
export function familyOf(pack: string | undefined): { id: string; kind: PackKind } | undefined {
  const p = pack ? library().find((x) => x.id === pack) : undefined
  const id = p?.family ? familyId(p.family) : ''
  return p && id ? { id, kind: p.kind } : undefined
}

/** A family's text of a block, for a model call being put together: undefined when it has none. */
export const familyTextOf = (family: { id: string; kind: PackKind } | undefined, block: string): FamilyText | undefined =>
  family ? familyRecords().find((f) => f.id === family.id && f.kind === family.kind)?.wording[block] : undefined

/** Every family: the ones with wording and the ones packs name, each with its packs. kind: of that kind only. */
export function families(kind?: PackKind): FamilyView[] {
  const out: FamilyView[] = []
  const at = (id: string, k: PackKind, name: string): FamilyView => {
    let f = out.find((x) => x.id === id && x.kind === k)
    if (!f) out.push((f = { id, kind: k, name, packs: [], wording: {} }))
    return f
  }
  for (const r of familyRecords()) at(r.id, r.kind, r.name).wording = r.wording
  for (const p of library()) {
    const id = p.family ? familyId(p.family) : ''
    if (id) at(id, p.kind, p.family!).packs.push({ id: p.id, name: p.name })
  }
  return out.filter((f) => !kind || f.kind === kind).sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id))
}

/** A family by its id, its label or family:<id>; kind: of that kind (a label two kinds share). */
export function familyNamed(raw: unknown, kind?: PackKind): FamilyView | undefined {
  const id = familyId(raw)
  return id ? families(kind).find((f) => f.id === id) : undefined
}

const familiesList = (kind?: PackKind): string => families(kind).map((f) => `${f.id} (${f.kind}${f.packs.length ? `: ${f.packs.map((p) => p.id).join(', ')}` : ''})`).join('; ') || 'none yet'

/** The families that have their own text of a block. */
export const familiesWithOwn = (block: string): { id: string; name: string; characters: number; after?: true }[] =>
  familyRecords()
    .filter((f) => f.wording[block])
    .map((f) => ({ id: f.id, name: f.name, characters: f.wording[block].text.length, ...(f.wording[block].after ? { after: true as const } : {}) }))

/**
 * Writes a family's text of a block: from then on every pack of that family is told it, in place of
 * the shared wording or after it (mode), and a pack's own text of the block comes after that. The
 * kind is the block's: a family that no pack names yet comes to be with its first text. problems:
 * what is wrong with the text's @ lines (rules.ts problemsWith), checked by the caller; any refuses it.
 */
export function writeFamilyText(raw: unknown, rawBlock: unknown, rawText: unknown, rawMode: unknown, by: string, reason = ''): { family: FamilyView; block: string; before: string; beforeMode?: WordingMode } {
  const block = String(rawBlock ?? '').trim()
  const kind = packKindOfBlock(block)
  if (!kind)
    throw new Error(`"${block}" is not a block a family has its own text of. Those are the blocks worded for a model: ${PACK_KINDS.map((k) => `${k}: ${PACK_BLOCKS[k].join(', ')}`).join('; ')}. Every other block says what a story asks for, whatever model makes it, and is written with rules_write. Nothing was written.`)
  const id = familyId(raw)
  if (!id) throw new Error(`"${String(raw ?? '')}" is not a family's name. A family is the family label of packs (pack_describe family), as its id: lower case, letters, digits and hyphens. The families: ${familiesList()}. Nothing was written.`)
  const full = typeof rawText === 'string' ? rawText.replace(/\r\n/g, '\n').trim() : ''
  if (!full) throw new Error('No text was given. Nothing was written.')
  if (full.length > MAX_PACK_TEXT) throw new Error(`The text is ${full.length} characters; a block holds at most ${MAX_PACK_TEXT}. Nothing was written.`)
  const mode = WORDING_MODES.find((m) => m === rawMode)
  if (!mode) throw new Error(`Say how the family's text is said (mode): "in place", in place of the shared wording, or "after", after it. Nothing was written.`)
  const records = JSON.parse(JSON.stringify(familyRecords())) as ModelFamily[]
  const now = new Date().toISOString()
  const named = familyNamed(id, kind)
  let r = records.find((f) => f.id === id && f.kind === kind)
  if (!r) records.push((r = { id, kind, name: named?.name ?? ((typeof raw === 'string' ? line(raw.replace(/^family:/i, ''), 60) : '') || id), wording: {}, createdAt: now }))
  const was = r.wording[block]
  r.wording[block] = { text: full, ...(mode === 'after' ? { after: true as const } : {}), changedAt: now, changedBy: by }
  r.changedAt = now
  r.changedBy = by
  write(library(), { what: 'family wording written', by, reason, family: id, kind, block, mode, from: was?.text ?? '', to: full }, records)
  return { family: familyNamed(id, kind)!, block, before: was?.text ?? '', ...(was ? { beforeMode: modeOf(was) } : {}) }
}

/** Takes a family's text of a block away: its packs are told the shared wording (and their own) again. A family left with no text and no pack is not kept. */
export function clearFamilyText(raw: unknown, rawBlock: unknown, by: string): { family?: FamilyView; block: string; before: string } {
  const block = String(rawBlock ?? '').trim()
  const kind = packKindOfBlock(block)
  if (!kind) throw new Error(`"${block}" is not a block a family has its own text of. Those are: ${PACK_KINDS.map((k) => PACK_BLOCKS[k].join(', ')).join(', ')}.`)
  const id = familyId(raw)
  const records = JSON.parse(JSON.stringify(familyRecords())) as ModelFamily[]
  const r = records.find((f) => f.id === id && f.kind === kind)
  if (!r && !familyNamed(id, kind)) throw new Error(`There is no ${kind} family "${String(raw ?? '')}". The families: ${familiesList()}.`)
  const was = r?.wording[block]
  if (!r || !was) return { family: familyNamed(id, kind), block, before: '' }
  delete r.wording[block]
  r.changedAt = new Date().toISOString()
  r.changedBy = by
  write(library(), { what: 'family wording cleared', by, family: id, kind, block, from: was.text }, records.filter((f) => Object.keys(f.wording).length))
  return { family: familyNamed(id, kind), block, before: was.text }
}

// ---------- what a graph loads ----------

const MODEL_FILE = /\.(safetensors|sft|gguf|ckpt|pt|pth|bin)$/i

/**
 * The main model file of a graph: what its diffusion-model or checkpoint loader is given. An add-on,
 * a text encoder or a decoder is not it. For a model in two halves (a high and a low file) it is the
 * first, which is enough to tell two models apart.
 */
export function mainModelOf(graph: Record<string, { class_type?: unknown; inputs?: Record<string, unknown> }>): string | undefined {
  for (const node of Object.values(graph)) {
    const c = String(node?.class_type ?? '').toLowerCase()
    for (const [input, v] of Object.entries(node?.inputs ?? {})) {
      if (typeof v !== 'string' || !MODEL_FILE.test(v)) continue
      const i = input.toLowerCase()
      if (/lora|vae|clip|text_encoder|t5|upscale|control|audio|vision/.test(i) || /lora|vae|clip|textencoder|upscale|control|interpolat/.test(c)) continue
      if (/unet|diffusion|ckpt|checkpoint|model_name/.test(i) || /unet|diffusionmodel|checkpoint/.test(c)) return v.replace(/\\/g, '/')
    }
  }
  return undefined
}

const baseName = (file: string): string => (file.replace(/\\/g, '/').split('/').pop() ?? file).replace(MODEL_FILE, '')

// ---------- making and changing ----------

const stamp = (p: ModelPack, by: string): void => {
  p.changedAt = new Date().toISOString()
  p.changedBy = by
}

/** An id nobody has, from a name. */
function freeId(packs: ModelPack[], name: string): string {
  const base = packId(name) || 'pack'
  if (!packs.some((p) => p.id === base)) return base
  for (let n = 2; n < 100; n++) {
    const id = `${base.slice(0, 36)}-${n}`
    if (!packs.some((p) => p.id === id)) return id
  }
  throw new Error(`No free id for a pack named "${name}".`)
}

/** Which place of a pack a workflow goes to by what its graph takes: the one for an end picture, the one that continues a video, or one that starts a video. */
const placeOf = (wf: { end: boolean; continues: boolean }): 'end' | 'extend' | 'start' => (wf.continues ? 'extend' : wf.end ? 'end' : 'start')

/**
 * Makes a pack around a workflow that starts a video from a picture. The workflow has to be adopted
 * and in no pack yet.
 */
export async function create(o: { name: unknown; workflow: unknown; about?: unknown; family?: unknown }, by: string): Promise<ModelPack> {
  const name = line(o.name, 80)
  if (!name) throw new Error('A pack needs a name: what the model is called ("My video model v1.2"). Nothing was made.')
  const workflow = workflowName(o.workflow)
  if (!workflow) throw new Error('A pack is made around an adopted video workflow: give workflow, the name of one (list_models shows them under adoptedWorkflows). Nothing was made.')
  const wf = await videos.loadVideoWorkflow(workflow)
  if (placeOf(wf) !== 'start') throw new Error(`"${workflow}" ${wf.continues ? 'continues a video' : 'takes an end picture'}: a pack is made around the workflow that starts a video from a picture, and this one is added to it afterwards. Nothing was made.`)
  const packs = copy(library())
  const owner = packOfWorkflow(packs, workflow)
  if (owner) throw new Error(`"${workflow}" is in the pack ${owner.id} (${owner.name}) already. A workflow is in one pack. Nothing was made.`)
  if (packs.length >= MAX_PACKS) throw new Error(`There are ${MAX_PACKS} packs, which is the most. Remove one that has no job first.`)
  const model = mainModelOf(wf.graph)
  const family = line(o.family, 60)
  const pack: ModelPack = {
    format: PACK_FORMAT,
    version: PACK_VERSION,
    id: freeId(packs, name),
    name,
    kind: 'video',
    about: line(o.about, 400) || wf.description,
    ...(family ? { family } : {}),
    ...(model ? { model } : {}),
    video: { workflow },
    wording: {},
    facts: [],
    createdAt: new Date().toISOString(),
    changedBy: by
  }
  packs.push(pack)
  write(packs, { what: 'pack made', by, pack: pack.id, workflow })
  return pack
}

/** Changes what a pack says of itself, a picture pack's as a video pack's (its family label among it: slice 3 of styles). What is not given stays. */
export function describe(raw: unknown, o: { name?: unknown; about?: unknown; family?: unknown; notes?: unknown }, by: string): ModelPack {
  const packs = copy(library())
  const p = packNamed(packs, raw)
  if (!p) throw new Error(`There is no pack "${String(raw ?? '')}". The packs: ${namesList(packs)}. Nothing was changed.`)
  const before = { name: p.name, about: p.about, family: p.family, notes: p.notes }
  if (typeof o.name === 'string' && line(o.name, 80)) p.name = line(o.name, 80)
  if (typeof o.about === 'string') p.about = line(o.about, 400)
  if (typeof o.family === 'string') {
    if (line(o.family, 60)) p.family = line(o.family, 60)
    else delete p.family
  }
  if (typeof o.notes === 'string') {
    if (body(o.notes, 2000)) p.notes = body(o.notes, 2000)
    else delete p.notes
  }
  stamp(p, by)
  write(packs, { what: 'pack described', by, pack: p.id, from: before, to: { name: p.name, about: p.about, family: p.family, notes: p.notes } })
  return p
}

/** Where the opening of a video pack's motion prompts comes from (PackVideo.opening). staging is named and refused: it waits on the owner. */
export function setOpening(raw: unknown, rawSource: unknown, by: string): { pack: ModelPack; was: OpeningSource } {
  const packs = copy(library())
  const p = packNamed(packs, raw)
  if (!p) throw new Error(`There is no pack "${String(raw ?? '')}". The packs: ${namesList(packs)}. Nothing was changed.`)
  if (p.kind !== 'video') throw new Error(`The pack ${p.id} is a picture pack: the opening is the first frame of a video, and only a video pack has one. Nothing was changed.`)
  const source = OPENING_SOURCES.find((s) => s === String(rawSource ?? '').trim().toLowerCase())
  if (!source) throw new Error(`"${String(rawSource ?? '')}" is not a source of the opening. The sources: ${OPENING_SOURCES_BUILT.map((s) => `${s} (${OPENING_SOURCE_ABOUT[s]})`).join('; ')}. Nothing was changed.`)
  if (!OPENING_SOURCES_BUILT.includes(source))
    throw new Error(`"${source}" is not built: ${OPENING_SOURCE_ABOUT[source]}. The sources that can be picked: ${OPENING_SOURCES_BUILT.join(', ')}. Nothing was changed.`)
  const was = p.video.opening ?? 'caption'
  if (source === 'caption') delete p.video.opening
  else p.video.opening = source
  stamp(p, by)
  write(packs, { what: 'opening source set', by, pack: p.id, from: was, to: source })
  return { pack: p, was }
}

/** Where the opening of the motion prompts of a pack's model comes from: caption for no pack, or one that names none. */
export const openingSourceOf = (pack: string | undefined): OpeningSource => (pack ? (library().find((p) => p.id === pack)?.video.opening ?? 'caption') : 'caption')

/**
 * Puts a workflow into a pack, or takes it out (role 'remove'). The role has to fit what the
 * workflow's graph takes: one with an end picture is the end workflow, one that continues a video the
 * extension workflow, any other the main one or a further one. A workflow that another pack holds is
 * moved here.
 */
export async function setWorkflow(raw: unknown, rawWorkflow: unknown, rawRole: unknown, by: string, extend?: { context?: unknown; overlap?: unknown }): Promise<{ pack: ModelPack; movedFrom?: string }> {
  const workflow = workflowName(rawWorkflow)
  if (!workflow) throw new Error('No workflow was given: the name of an adopted video workflow. Nothing was changed.')
  const role = rawRole === 'remove' ? 'remove' : PACK_ROLES.find((r) => r === rawRole)
  if (!role) throw new Error(`"${String(rawRole ?? '')}" is not a role. The roles: ${PACK_ROLES.join(', ')}; or remove, to take the workflow out of the pack. Nothing was changed.`)
  const packs = copy(library())
  const p = packNamed(packs, raw)
  if (!p) throw new Error(`There is no pack "${String(raw ?? '')}". The packs: ${namesList(packs)}. Nothing was changed.`)
  const takeOut = (from: ModelPack): void => {
    const v = from.video
    if (v.workflow === workflow) v.workflow = ''
    if (v.endWorkflow === workflow) delete v.endWorkflow
    if (v.extendWorkflow === workflow) {
      delete v.extendWorkflow
      delete v.extendContext
      delete v.extendOverlap
    }
    if (v.more) v.more = v.more.filter((n) => n !== workflow)
    if (!v.more?.length) delete v.more
  }
  if (role === 'remove') {
    if (!packRoleOf(p, workflow)) throw new Error(`"${workflow}" is not in the pack ${p.id}. Its workflows: ${packWorkflows(p).join(', ') || 'none'}. Nothing was changed.`)
    takeOut(p)
    stamp(p, by)
    write(packs, { what: 'workflow taken out', by, pack: p.id, workflow })
    return { pack: p }
  }
  const wf = await videos.loadVideoWorkflow(workflow)
  const place = placeOf(wf)
  if (role === 'end' && place !== 'end') throw new Error(`"${workflow}" has no {{lastImage}} placeholder, so it cannot be the pack's workflow for videos that end on a picture. Nothing was changed.`)
  if (role === 'extend' && place !== 'extend') throw new Error(`"${workflow}" has no {{previous}} placeholder, so it cannot be the pack's workflow for continuing a video. Nothing was changed.`)
  if ((role === 'main' || role === 'more') && place !== 'start')
    throw new Error(`"${workflow}" ${place === 'extend' ? 'continues a video ({{previous}}): its role is extend' : 'takes an end picture ({{lastImage}}): its role is end'}. Nothing was changed.`)
  const owner = packOfWorkflow(packs, workflow)
  if (owner) takeOut(owner)
  if (role === 'main') {
    // the one it replaces stays in the pack, as a further workflow of the same model
    if (p.video.workflow && p.video.workflow !== workflow) p.video.more = [...(p.video.more ?? []), p.video.workflow]
    p.video.workflow = workflow
    p.model = mainModelOf(wf.graph) ?? p.model
  } else if (role === 'end') p.video.endWorkflow = workflow
  else if (role === 'extend') {
    p.video.extendWorkflow = workflow
    const context = whole(extend?.context, 1, 128)
    const overlap = whole(extend?.overlap, 0, 128)
    if (context !== undefined) p.video.extendContext = context
    if (overlap !== undefined) p.video.extendOverlap = overlap
  } else p.video.more = [...new Set([...(p.video.more ?? []), workflow])].slice(0, MAX_PACK_WORKFLOWS)
  stamp(p, by)
  if (owner && owner !== p) stamp(owner, by)
  write(packs, { what: 'workflow put in', by, pack: p.id, workflow, role, ...(owner && owner !== p ? { movedFrom: owner.id } : {}) })
  return { pack: p, ...(owner && owner !== p ? { movedFrom: owner.id } : {}) }
}

const blockOf = (p: ModelPack, raw: unknown): string => {
  const block = String(raw ?? '').trim()
  if (!PACK_BLOCKS[p.kind].includes(block))
    throw new Error(`"${block}" is not a block a ${p.kind} pack has its own text of. Those are: ${PACK_BLOCKS[p.kind].join(', ')}. Every other block says what a story asks for, whatever model makes it, and is written with rules_write. Nothing was written.`)
  return block
}

/** The input type of a pack's text as it was given, checked against the pack's kind: main, or for a video pack end or extend. */
const inputFor = (p: ModelPack, raw: unknown): PackInput => {
  const input = inputOf(raw)
  if (!input || !PACK_INPUTS[p.kind].includes(input))
    throw new Error(`"${String(raw)}" is not an input type of a ${p.kind} pack. Its input types: ${PACK_INPUTS[p.kind].map((i) => `${i} (${PACK_INPUT_ABOUT[i]})`).join('; ')}. Nothing was written.`)
  return input
}

/**
 * Writes a pack's own text of a generator block for an input type (main when none is given): from now
 * on it is all that pack's model is told of that block for that input type (rule isolation). tested:
 * the text was proven by a trial (pack_write with its proof, trial_adopt), which clears the untested
 * mark of a copy; the origin is then the one given. Kept: nothing of a mode, which since isolation means
 * nothing.
 */
export function writeText(
  raw: unknown,
  rawBlock: unknown,
  rawText: unknown,
  o: { origin?: unknown; link?: unknown; note?: unknown; input?: unknown; tested?: boolean },
  by: string,
  reason = ''
): { pack: ModelPack; block: string; key: string; input: PackInput; before: string; wasUntested: boolean } {
  const packs = copy(library())
  const p = packNamed(packs, raw)
  if (!p) throw new Error(`There is no pack "${String(raw ?? '')}". The packs: ${namesList(packs)}. Nothing was written.`)
  const block = blockOf(p, rawBlock)
  const input = inputFor(p, o.input)
  const key = textKey(block, input)
  const full = typeof rawText === 'string' ? rawText.replace(/\r\n/g, '\n').trim() : ''
  if (!full) throw new Error('No text was given. Nothing was written.')
  if (full.length > MAX_PACK_TEXT) throw new Error(`The text is ${full.length} characters; a block holds at most ${MAX_PACK_TEXT}. Nothing was written.`)
  const unusable = templateProblem(block, full)
  if (unusable) throw new Error(`${unusable} Nothing was written.`)
  const origin = originOf(o.origin)
  if (!origin || origin === 'copied')
    throw new Error(`Say where this wording comes from (origin): ${PACK_ORIGINS.filter((x) => x !== 'carried' && x !== 'copied').join(', ')}. author: the model's makers published it; community: someone else's guide; tested: you arrived at it by comparing results here. A copy is made with pack_copy. Nothing was written.`)
  const link = linkOf(o.link)
  const note = line(o.note, 300)
  const was = p.wording[key]
  // a copy keeps where it came from; the mark that it is untested goes once a trial has passed with the text
  const untested = !!was?.untested && !o.tested
  p.wording[key] = {
    text: full,
    origin,
    ...(link ? { link } : {}),
    ...(note ? { note } : {}),
    ...(was?.copiedFrom ? { copiedFrom: was.copiedFrom } : {}),
    ...(untested ? { untested: true as const } : {}),
    changedAt: new Date().toISOString(),
    changedBy: by
  }
  stamp(p, by)
  write(packs, { what: 'wording written', by, reason, pack: p.id, block, ...(input !== 'main' ? { input } : {}), origin, link, ...(o.tested ? { tested: true } : {}), from: was?.text ?? '', to: full })
  return { pack: p, block, key, input, before: was?.text ?? '', wasUntested: !!was?.untested }
}

/**
 * The owner's own write of a pack's text, from the Rules page (rule isolation, slice D). The lab writes a
 * model's text only with a trial as its proof (pack_write, trial_adopt); the owner is not held to that,
 * so this writes without one, and says so: the origin is owner and the text is marked untested on this
 * model until a trial passes with it (a later pack_write with its proof, or trial_adopt, clears the mark).
 * Where a copy is edited, where it was copied from is kept. Lines starting with @ are checked by the caller.
 */
export function writeOwnerText(raw: unknown, rawBlock: unknown, rawText: unknown, rawInput: unknown, by: string): { pack: ModelPack; block: string; key: string; input: PackInput; before: string; after: string } {
  const packs = copy(library())
  const p = packNamed(packs, raw)
  if (!p) throw new Error(`There is no model "${String(raw ?? '')}". The models: ${namesList(packs)}. Nothing was written.`)
  const block = blockOf(p, rawBlock)
  const input = inputFor(p, rawInput)
  const key = textKey(block, input)
  const full = typeof rawText === 'string' ? rawText.replace(/\r\n/g, '\n').trim() : ''
  if (!full) throw new Error('No text was given. Nothing was written. To take a text away, use Take it away.')
  if (full.length > MAX_PACK_TEXT) throw new Error(`The text is ${full.length} characters; a text holds at most ${MAX_PACK_TEXT}. Nothing was written.`)
  const unusable = templateProblem(block, full)
  if (unusable) throw new Error(`${unusable} Nothing was written.`)
  const was = p.wording[key]
  if (was && was.text === full) return { pack: p, block, key, input, before: was.text, after: full }
  p.wording[key] = {
    text: full,
    origin: 'owner',
    ...(was?.copiedFrom ? { copiedFrom: was.copiedFrom } : {}),
    untested: true,
    changedAt: new Date().toISOString(),
    changedBy: by
  }
  stamp(p, by)
  write(packs, { what: 'wording written by the owner, untested', by, pack: p.id, block, ...(input !== 'main' ? { input } : {}), from: was?.text ?? '', to: full })
  return { pack: p, block, key, input, before: was?.text ?? '', after: full }
}

/** Takes a pack's own text of a block for an input type away: that model is told nothing of the block for it then (rule isolation). */
export function clearText(raw: unknown, rawBlock: unknown, by: string, rawInput?: unknown): { pack: ModelPack; block: string; key: string; before: string } {
  const packs = copy(library())
  const p = packNamed(packs, raw)
  if (!p) throw new Error(`There is no pack "${String(raw ?? '')}". The packs: ${namesList(packs)}.`)
  const block = blockOf(p, rawBlock)
  const key = textKey(block, inputFor(p, rawInput))
  const was = p.wording[key]
  if (!was) return { pack: p, block, key, before: '' }
  delete p.wording[key]
  stamp(p, by)
  write(packs, { what: 'wording cleared', by, pack: p.id, block, key, from: was.text })
  return { pack: p, block, key, before: was.text }
}

/**
 * Puts texts into a pack as they are given, by key (the isolation migration, scripts/isolationmigrate.ts):
 * nothing is checked but that each key is one of its kind. A key not given stays as it is.
 */
export function setTexts(raw: unknown, texts: Record<string, PackText>, by: string, reason = ''): ModelPack {
  const packs = copy(library())
  const p = packNamed(packs, raw)
  if (!p) throw new Error(`There is no pack "${String(raw ?? '')}".`)
  const keys = packKeys(p.kind)
  for (const [key, t] of Object.entries(texts)) if (keys.includes(key)) p.wording[key] = t
  stamp(p, by)
  write(clean(packs), { what: 'wording put in', by, reason, pack: p.id, keys: Object.keys(texts).filter((k) => keys.includes(k)) })
  return clean(library()).find((x) => x.id === p.id)!
}

/** An archived text of a generator block (rule isolation): the shared text of the block, or a family's. */
export interface ArchivedText {
  /** 'archive' for the shared text, 'archive:family:<id>' for a family's. */
  from: string
  /** The family's id, for a family's text. */
  family?: string
  text: string
  /** The shared text: whether it is the one the app ships, or rewritten. */
  rewritten?: boolean
  /** A family's text: it was said after the shared text, not in its place. */
  after?: true
  changedAt?: string
}

/**
 * The archive of a generator block: its shared text (shared: rules.ts sharedText, given by the caller,
 * which knows the blocks) and every family's text of it. Told to no turn; read and copied from.
 */
export function archiveOf(block: string, shared: { text: string; rewritten?: boolean } | undefined): ArchivedText[] {
  const out: ArchivedText[] = []
  if (shared?.text.trim()) out.push({ from: ARCHIVE, text: shared.text, ...(shared.rewritten ? { rewritten: true } : {}) })
  for (const f of familyRecords()) {
    const t = f.wording[block]
    if (t?.text.trim()) out.push({ from: `${ARCHIVE}:family:${f.id}`, family: f.id, text: t.text, ...(t.after ? { after: true as const } : {}), ...(t.changedAt ? { changedAt: t.changedAt } : {}) })
  }
  return out
}

/**
 * Copies texts into a pack (rule isolation: a model's first rules start from a copy). from: a pack's
 * id, 'archive' (the shared text of each block) or 'archive:family:<id>' (a family's archived text).
 * to: the pack that gets them. input: the input type of the texts written ('main' when none is given);
 * fromInput: the input type read from a pack (the same as input when none is given). blocks: the
 * generator blocks of the target's kind to copy, all of them when none is named. A block whose source
 * has no text is left out and said so. A text the pack has already for the key is not written over
 * unless overwrite is given, and the call then writes nothing. Each text written is origin copied,
 * copiedFrom the source, untested.
 */
export function copyTexts(
  o: { from: unknown; to: unknown; input?: unknown; fromInput?: unknown; blocks?: unknown; overwrite?: boolean },
  archived: (block: string) => { text: string; rewritten?: boolean } | undefined,
  by: string,
  reason = ''
): { pack: ModelPack; from: string; input: PackInput; written: { key: string; characters: number; before?: number }[]; leftOut: { block: string; why: string }[] } {
  const packs = copy(library())
  const target = packNamed(packs, o.to)
  if (!target) throw new Error(`There is no pack "${String(o.to ?? '')}" to copy into. The packs: ${namesList(packs)}. Nothing was copied.`)
  const input = inputFor(target, o.input)
  const rawFrom = typeof o.from === 'string' ? o.from.trim() : ''
  if (!rawFrom) throw new Error(`Say where the texts come from (from): a pack's id, "${ARCHIVE}" (the shared text of each block) or "${ARCHIVE}:family:<id>" (a family's archived text). Nothing was copied.`)
  // the source: a pack, the archive, or a family's archived text
  let from: string
  let textOf: (block: string) => string | undefined
  const fam = /^archive:family:/i.test(rawFrom) ? familyId(rawFrom.slice(`${ARCHIVE}:`.length)) : undefined
  if (rawFrom.toLowerCase() === ARCHIVE) {
    from = ARCHIVE
    textOf = (b) => archived(b)?.text
  } else if (fam !== undefined) {
    const r = familyRecords().find((f) => f.id === fam && f.kind === target.kind)
    if (!r) throw new Error(`No ${target.kind} family "${fam}" has archived texts. The families with texts: ${familyRecords().filter((f) => f.kind === target.kind).map((f) => f.id).join(', ') || 'none'}. Nothing was copied.`)
    from = `${ARCHIVE}:family:${r.id}`
    textOf = (b) => r.wording[b]?.text
  } else {
    const source = packNamed(packs, rawFrom)
    if (!source) throw new Error(`"${rawFrom}" is neither a pack nor the archive. The packs: ${namesList(packs)}; the archive is "${ARCHIVE}", a family's archived texts "${ARCHIVE}:family:<id>". Nothing was copied.`)
    if (source.kind !== target.kind) throw new Error(`${source.id} is a ${source.kind} pack and ${target.id} a ${target.kind} pack: their blocks are not the same. Nothing was copied.`)
    const fromInput = o.fromInput === undefined || o.fromInput === null || o.fromInput === '' ? input : inputFor(source, o.fromInput)
    if (source.id === target.id && fromInput === input) throw new Error(`That is the same pack and the same input type: there is nothing to copy. Nothing was copied.`)
    from = source.id
    textOf = (b) => source.wording[textKey(b, fromInput)]?.text
  }
  // the blocks: the named ones (each of the target's kind), or every generator block of its kind
  const named = Array.isArray(o.blocks) ? o.blocks.map((b) => String(b).trim()).filter(Boolean) : typeof o.blocks === 'string' && o.blocks.trim() ? [o.blocks.trim()] : []
  const wrong = named.filter((b) => !PACK_BLOCKS[target.kind].includes(b))
  if (wrong.length) throw new Error(`${wrong.map((b) => `"${b}"`).join(', ')} ${wrong.length === 1 ? 'is' : 'are'} no block a ${target.kind} pack has a text of. Those are: ${PACK_BLOCKS[target.kind].join(', ')}. Nothing was copied.`)
  const blocks = named.length ? named : [...PACK_BLOCKS[target.kind]]
  const leftOut: { block: string; why: string }[] = []
  const take: { block: string; text: string }[] = []
  for (const b of blocks) {
    const text = textOf(b)?.trim()
    if (!text) leftOut.push({ block: b, why: `${from} has no text of it` })
    else take.push({ block: b, text: text.slice(0, MAX_PACK_TEXT) })
  }
  const taken = take.filter((t) => target.wording[textKey(t.block, input)])
  if (taken.length && !o.overwrite)
    throw new Error(
      `${target.id} has its own text of ${taken.map((t) => textKey(t.block, input)).join(', ')} already: a copy would write over it. Nothing was copied. To copy only the others, name the blocks (blocks); to write over it, give overwrite true (its text stays in the change log).`
    )
  const now = new Date().toISOString()
  const written: { key: string; characters: number; before?: number }[] = []
  for (const t of take) {
    const key = textKey(t.block, input)
    const was = target.wording[key]
    target.wording[key] = { text: t.text, origin: 'copied', copiedFrom: from, untested: true, changedAt: now, changedBy: by }
    written.push({ key, characters: t.text.length, ...(was ? { before: was.text.length } : {}) })
  }
  if (!written.length) return { pack: target, from, input, written, leftOut }
  stamp(target, by)
  write(packs, { what: 'wording copied', by, reason, pack: target.id, from, input, keys: written.map((w) => w.key) })
  return { pack: library().find((p) => p.id === target.id)!, from, input, written, leftOut }
}

/** Sets or clears a pack's regression set for an input type: the name of a saved trial (checked by the caller), or '' to take it away. */
export function setRegression(raw: unknown, rawInput: unknown, name: string, by: string): { pack: ModelPack; input: PackInput; before?: string } {
  const packs = copy(library())
  const p = packNamed(packs, raw)
  if (!p) throw new Error(`There is no pack "${String(raw ?? '')}". The packs: ${namesList(packs)}. Nothing was changed.`)
  const input = inputFor(p, rawInput)
  const before = p.regression?.[input]
  const next = { ...p.regression }
  if (name) {
    if (!SAVED_TRIAL_NAME.test(name)) throw new Error(`"${name}" is not the name of a saved trial. Nothing was changed.`)
    next[input] = name
  } else delete next[input]
  if (Object.keys(next).length) p.regression = next
  else delete p.regression
  stamp(p, by)
  write(packs, { what: name ? 'regression set' : 'regression set cleared', by, pack: p.id, input, ...(name ? { name } : {}), ...(before ? { before } : {}) })
  return { pack: library().find((x) => x.id === p.id)!, input, ...(before ? { before } : {}) }
}

/** What a key of a pack's text is, in words: its block and input type. */
export const keyWords = (key: string): string => {
  const k = keyParts(key)
  return k ? `${k.block}${k.input === 'main' ? '' : ` for the input type ${k.input}`}` : key
}

/** Records one thing known of the model. A statement on the same subject from the same origin is replaced. */
export function setFact(raw: unknown, o: { about: unknown; says: unknown; quote?: unknown; origin: unknown; link?: unknown }, by: string): { pack: ModelPack; fact: PackFact; replaced: boolean } {
  const packs = copy(library())
  const p = packNamed(packs, raw)
  if (!p) throw new Error(`There is no pack "${String(raw ?? '')}". The packs: ${namesList(packs)}. Nothing was recorded.`)
  const about = line(o.about, 60).toLowerCase()
  const says = tidy(o.says)
  const quote = tidy(o.quote)
  if (!about) throw new Error('Say what the statement is about (about): a word or two, such as "sampler", "clip length", "negative prompt", "prompt shape". Nothing was recorded.')
  if (!says) throw new Error('What is said did not arrive (says). Nothing was recorded.')
  if (says.length > MAX_FACT_SAYS) throw new Error(`says is ${says.length} characters; a statement holds at most ${MAX_FACT_SAYS}. Say it shorter, or record it under two subjects. Nothing was recorded.`)
  if (quote.length > MAX_FACT_QUOTE) throw new Error(`quote is ${quote.length} characters; it holds at most ${MAX_FACT_QUOTE}. Quote the sentences that carry the statement. Nothing was recorded.`)
  const origin = originOf(o.origin)
  if (!origin) throw new Error(`Say who says it (origin): ${PACK_ORIGINS.join(', ')}. Nothing was recorded.`)
  const link = linkOf(o.link)
  const fact: PackFact = { about, says, ...(quote ? { quote } : {}), origin, ...(link ? { link } : {}), at: new Date().toISOString(), by }
  const at = p.facts.findIndex((f) => f.about === about && f.origin === origin)
  if (at >= 0) p.facts[at] = fact
  else {
    if (p.facts.length >= MAX_PACK_FACTS) throw new Error(`The pack holds ${MAX_PACK_FACTS} statements, which is the most. Remove one first. Nothing was recorded.`)
    p.facts.push(fact)
  }
  stamp(p, by)
  write(packs, { what: 'fact recorded', by, pack: p.id, fact })
  return { pack: p, fact, replaced: at >= 0 }
}

/** Removes what is recorded on a subject: from one origin, or from every origin. */
export function removeFact(raw: unknown, rawAbout: unknown, rawOrigin: unknown, by: string): { pack: ModelPack; removed: PackFact[] } {
  const packs = copy(library())
  const p = packNamed(packs, raw)
  if (!p) throw new Error(`There is no pack "${String(raw ?? '')}". The packs: ${namesList(packs)}.`)
  const about = line(rawAbout, 60).toLowerCase()
  const origin = originOf(rawOrigin)
  const removed = p.facts.filter((f) => f.about === about && (!origin || f.origin === origin))
  if (!removed.length) throw new Error(`The pack ${p.id} records nothing about "${about}"${origin ? ` from ${origin}` : ''}. It records: ${[...new Set(p.facts.map((f) => f.about))].join(', ') || 'nothing'}.`)
  p.facts = p.facts.filter((f) => !removed.includes(f))
  stamp(p, by)
  write(packs, { what: 'fact removed', by, pack: p.id, removed })
  return { pack: p, removed }
}

/** Removes a pack. Its workflows stay adopted and keep their jobs: what they make is told by the shared blocks from then on. */
export function remove(raw: unknown, by: string): ModelPack {
  const packs = copy(library())
  const p = packNamed(packs, raw)
  if (!p) throw new Error(`There is no pack "${String(raw ?? '')}". The packs: ${namesList(packs)}.`)
  write(
    packs.filter((x) => x !== p),
    { what: 'pack removed', by, pack: p.id, from: p }
  )
  return p
}

// ---------- jobs ----------

const slotWhat = (slot: videos.VideoSlot): string => (slot === videos.STANDARD_SLOT ? 'the videos' : `the videos of pictures of the alternate "${slot}"`)

/** Every job a video workflow has now: the profiles that name it, and the rulesets that do. */
export function jobsOf(settings: Pick<Settings, 'video'>, rulesetLib: RulesetLibrary): PackJob[] {
  const v = videos.cleanVideoSettings(settings.video)
  const out: PackJob[] = []
  for (const slot of videos.slotsOf(v)) {
    const p = videos.profileOf(v, slot)
    if (p.workflow) out.push({ where: slot, what: `Makes ${slotWhat(slot)}`, workflow: p.workflow })
    if (p.endWorkflow) out.push({ where: slot, what: `Makes ${slotWhat(slot)} when a picture is picked for them to end on`, workflow: p.endWorkflow })
    if (p.extendWorkflow) out.push({ where: slot, what: `Continues ${slotWhat(slot)} past the first clip`, workflow: p.extendWorkflow })
  }
  for (const r of rulesetLib.rulesets) if (r.uses?.video?.workflow) out.push({ where: tagText(r.tags), what: `Makes the videos of a turn tagged ${r.tags.join(' and ')}`, workflow: r.uses.video.workflow })
  return out
}

/**
 * A profile with a pack put on it: the pack's main workflow, its workflows for an end picture and
 * for continuing a video (none where the pack has none: those of the model before do not belong to
 * this one), and the numbers kept with the main workflow. What is a matter of the job and not of the
 * model stays as the profile has it: the time limit and frame interpolation.
 */
export async function profileWith(raw: unknown, before: VideoProfile): Promise<{ pack: ModelPack; profile: VideoProfile }> {
  const pack = get(raw)
  if (pack.kind === 'picture') throw new Error(`The pack ${pack.id} is a picture pack: it makes pictures, not a video job. Its workflow is put to use by picking it for pictures (set_app_settings workflow "${pack.picture?.workflow || ''}"), or in a style. Nothing was changed.`)
  if (!pack.video.workflow) throw new Error(`The pack ${pack.id} has no workflow that starts a video from a picture (role main), so it cannot make a job's videos yet. Give it one first.`)
  const main = await videos.loadVideoWorkflow(pack.video.workflow)
  const profile: VideoProfile = {
    ...before,
    ...(main.numbers ?? {}),
    workflow: pack.video.workflow,
    endWorkflow: pack.video.endWorkflow ?? '',
    extendWorkflow: pack.video.extendWorkflow ?? '',
    ...(pack.video.extendWorkflow && pack.video.extendContext !== undefined ? { extendContext: pack.video.extendContext } : {}),
    ...(pack.video.extendWorkflow && pack.video.extendOverlap !== undefined ? { extendOverlap: pack.video.extendOverlap } : {})
  }
  return { pack, profile }
}

// ---------- a pack for every model that has a job ----------

/**
 * Makes sure every video workflow that has a job is in a pack: one that is in none joins the pack of
 * its main model file, and when there is no such pack one is made, named after that file. A profile's
 * workflows for an end picture and for continuing a video go to the pack of that profile's own
 * workflow, whose model they belong to. Nothing a pack holds already is changed, and nothing is worded:
 * a pack made here has no version of any block, so its videos are told as before until someone writes
 * one. Run at the start and after the settings or the rulesets changed which workflows have a job;
 * doing it twice changes nothing.
 */
export async function ensure(settings: Pick<Settings, 'video'>, rulesetLib: RulesetLibrary, by = 'the app'): Promise<string[]> {
  const v = videos.cleanVideoSettings(settings.video)
  const packs = copy(library())
  const said: string[] = []
  const graphOf = async (name: string): Promise<{ model?: string; description: string; place: 'end' | 'extend' | 'start' } | undefined> => {
    const wf = await videos.loadVideoWorkflow(name).catch(() => undefined)
    return wf ? { model: mainModelOf(wf.graph), description: wf.description, place: placeOf(wf) } : undefined
  }
  /** The pack of a workflow that starts a video: the one it is in, the one of its model, or a new one. */
  const packFor = async (workflow: string): Promise<ModelPack | undefined> => {
    const owner = packOfWorkflow(packs, workflow)
    if (owner) return owner
    const info = await graphOf(workflow)
    if (!info || info.place !== 'start') return undefined
    const same = info.model ? packs.find((p) => p.kind === 'video' && p.model === info.model) : undefined
    if (same) {
      if (!same.video.workflow) same.video.workflow = workflow
      else same.video.more = [...(same.video.more ?? []), workflow].slice(0, MAX_PACK_WORKFLOWS)
      stamp(same, by)
      said.push(`${workflow} joined the pack ${same.id}`)
      return same
    }
    if (packs.length >= MAX_PACKS) return undefined
    const name = info.model ? baseName(info.model) : workflow
    const pack: ModelPack = {
      format: PACK_FORMAT,
      version: PACK_VERSION,
      id: freeId(packs, name),
      name,
      kind: 'video',
      about: info.description,
      ...(info.model ? { model: info.model } : {}),
      video: { workflow },
      wording: {},
      facts: [],
      createdAt: new Date().toISOString(),
      changedBy: by
    }
    packs.push(pack)
    said.push(`a pack ${pack.id} was made for ${workflow}`)
    return pack
  }
  for (const slot of videos.slotsOf(v)) {
    const p = videos.profileOf(v, slot)
    if (!p.workflow) continue
    const pack = await packFor(p.workflow)
    if (!pack || pack.video.workflow !== p.workflow) continue
    // the profile's other two workflows belong to its model: they go where its own workflow is, unless a pack has them
    if (p.endWorkflow && !pack.video.endWorkflow && !packOfWorkflow(packs, p.endWorkflow) && (await graphOf(p.endWorkflow))?.place === 'end') {
      pack.video.endWorkflow = p.endWorkflow
      said.push(`${p.endWorkflow} joined the pack ${pack.id} as its end workflow`)
    }
    if (p.extendWorkflow && !pack.video.extendWorkflow && !packOfWorkflow(packs, p.extendWorkflow) && (await graphOf(p.extendWorkflow))?.place === 'extend') {
      pack.video.extendWorkflow = p.extendWorkflow
      pack.video.extendContext = p.extendContext
      pack.video.extendOverlap = p.extendOverlap
      said.push(`${p.extendWorkflow} joined the pack ${pack.id} as its extension workflow`)
    }
  }
  for (const r of rulesetLib.rulesets) if (r.uses?.video?.workflow) await packFor(r.uses.video.workflow)
  if (said.length) write(clean(packs), { what: 'packs made for the models in use', by, changes: said })
  return said
}

// ---------- picture packs (slice 2 of styles) ----------

/**
 * Makes sure every adopted picture workflow has a picture pack: one that has none gets one, named
 * neutrally after its workflow, with no family, no wording and no statements. Nothing a pack holds is changed. Run at the start and
 * after a picture workflow is adopted; doing it twice changes nothing.
 */
export function ensurePictures(by = 'the app'): string[] {
  const packs = copy(library())
  const said: string[] = []
  const wanted: { workflow: string; name: string; about: string; model?: string }[] = listPictureWorkflows().map((w) => ({ workflow: w.name, name: w.name, about: w.description || `The pictures of the picture workflow ${w.name}.`, ...(w.model ? { model: w.model } : {}) }))
  for (const w of wanted) {
    if (picturePackOf(packs, w.workflow) || packs.length >= MAX_PACKS) continue
    const pack: ModelPack = {
      format: PACK_FORMAT,
      version: PACK_VERSION,
      id: freeId(packs, `${w.workflow}-pictures`),
      name: w.name,
      kind: 'picture',
      about: w.about,
      ...(w.model ? { model: w.model } : {}),
      video: { workflow: '' },
      picture: { workflow: w.workflow },
      wording: {},
      facts: [],
      createdAt: new Date().toISOString(),
      changedBy: by
    }
    packs.push(pack)
    said.push(`a picture pack ${pack.id} was made for the picture workflow ${w.workflow}`)
  }
  if (said.length) write(clean(packs), { what: 'picture packs made', by, changes: said })
  return said
}

/** The picture pack in use: the one whose workflow is in force (settings.comfy.workflow). None while no picture workflow is set up. */
export const ofPicture = (settings: Pick<Settings, 'comfy'>): ModelPack | undefined => (settings.comfy.workflow ? picturePackOf(library(), settings.comfy.workflow) : undefined)

// ---------- reading ----------

/**
 * The packs with their workflows, their jobs and their blocks, the adopted workflows that are in none,
 * and the families. blockText: the shared wording of a block (rules.ts); toldFor: what a pack's model is
 * told of a block, every level put together (rules.wordingFor), for the length of what is in effect.
 */
export async function list(settings: Pick<Settings, 'video'>, rulesetLib: RulesetLibrary, blockText: (id: string) => string, toldFor?: (id: string, pack: string) => string): Promise<PackList> {
  const packs = library()
  const jobs = jobsOf(settings, rulesetLib)
  const adopted = await videos.listVideoWorkflows().catch(() => [])
  const info = new Map(adopted.map((w) => [w.name, w]))
  const views: PackView[] = []
  // per block of the pack's kind: its own text for the main input type (rule isolation: all its model is told of it), whether it is a copy
  // not yet tried here, and whether its family has an archived text of it; blockText is no longer told for a block of a model
  void blockText
  const blocksOf = (pack: ModelPack): PackView['blocks'] => {
    const fam = familyOf(pack.id)
    return PACK_BLOCKS[pack.kind].map((id) => {
      const own = pack.wording[id]
      const ft = familyTextOf(fam, id)
      return {
        id,
        own: !!own,
        characters: (toldFor ? toldFor(id, pack.id) : (own?.text ?? '')).length,
        ...(own ? { origin: own.origin } : {}),
        ...(own?.copiedFrom ? { copiedFrom: own.copiedFrom } : {}),
        ...(own?.untested ? { untested: true as const } : {}),
        ...(ft ? { family: modeOf(ft) } : {})
      }
    })
  }
  // its texts for the other input types
  const inputsOf = (pack: ModelPack): { inputs?: PackView['inputs'] } => {
    const list = Object.entries(pack.wording)
      .filter(([key]) => key.includes('#'))
      .map(([key, t]) => ({ key, characters: t.text.length, origin: t.origin, ...(t.copiedFrom ? { copiedFrom: t.copiedFrom } : {}), ...(t.untested ? { untested: true as const } : {}) }))
    return list.length ? { inputs: list } : {}
  }
  const familyField = (pack: ModelPack): { family?: string } => (pack.family && familyId(pack.family) ? { family: familyId(pack.family) } : {})
  for (const pack of packs) {
    const workflows: PackWorkflowView[] = []
    if (pack.kind === 'picture') {
      // a picture pack: its one workflow
      const name = pack.picture?.workflow ?? ''
      const w = name ? pictureInfo(name) : undefined
      workflows.push(w ? { name, role: 'main', ...(w.description ? { about: w.description } : {}), ...(w.numbers ? { numbers: { ...w.numbers } } : {}) } : { name, role: 'main', missing: true })
      views.push({ pack, workflows, jobs: [], blocks: blocksOf(pack), ...inputsOf(pack), ...familyField(pack) })
      continue
    }
    for (const name of packWorkflows(pack)) {
      const role = packRoleOf(pack, name) as PackRole
      const w = info.get(name)
      if (!w) {
        workflows.push({ name, role, missing: true })
        continue
      }
      const full = await videos.loadVideoWorkflow(name).catch(() => undefined)
      const speech = full ? videos.speechUse(full.graph) : undefined
      workflows.push({ name, role, ...(w.description ? { about: w.description } : {}), ...(speech ? { speech } : {}), ...(w.numbers ? { numbers: { ...w.numbers } } : {}) })
    }
    const held = new Set(packWorkflows(pack))
    views.push({
      pack,
      workflows,
      jobs: jobs.filter((j) => held.has(j.workflow)),
      blocks: blocksOf(pack),
      ...inputsOf(pack),
      ...familyField(pack)
    })
  }
  const inPack = new Set(packs.flatMap(packWorkflows))
  const fams = families()
  return {
    packs: views,
    loose: adopted.filter((w) => !inPack.has(w.name)).map((w) => ({ name: w.name, ...(w.description ? { about: w.description } : {}), jobs: jobs.filter((j) => j.workflow === w.name).map((j) => j.what) })),
    ...(fams.length ? { families: fams } : {})
  }
}

export const kindOf = (raw: unknown): PackKind | undefined => PACK_KINDS.find((k) => k === raw)

// ---------- the model files of a pack, and a pack that comes in whole (server/packfile.ts) ----------

/** Writes the list of a pack's model files as it was read from its graphs. */
export function setFiles(raw: unknown, files: PackFile[], by: string): ModelPack {
  const packs = copy(library())
  const p = packNamed(packs, raw)
  if (!p) throw new Error(`There is no pack "${String(raw ?? '')}". The packs: ${namesList(packs)}.`)
  const before = (p.files ?? []).map((f) => `${f.folder}/${f.name}`)
  p.files = cleanPackFiles(files)
  p.filesAt = new Date().toISOString()
  stamp(p, by)
  const now = p.files.map((f) => `${f.folder}/${f.name}`)
  write(packs, { what: 'files read', by, pack: p.id, files: now.length, added: now.filter((n) => !before.includes(n)), gone: before.filter((n) => !now.includes(n)) })
  return p
}

/**
 * Puts right what is recorded of one model file of a pack: where it can be fetched from, what it is
 * to the model, whether the workflows run without it, which folder it belongs in, the name it is
 * here under. What is not given stays. The file is named as the list names it.
 */
export function setFile(
  raw: unknown,
  rawName: unknown,
  o: { source?: PackFile['source'] | null; role?: unknown; optional?: unknown; folder?: unknown; local?: string | null },
  by: string
): { pack: ModelPack; file: PackFile; before: PackFile } {
  const packs = copy(library())
  const p = packNamed(packs, raw)
  if (!p) throw new Error(`There is no pack "${String(raw ?? '')}". The packs: ${namesList(packs)}. Nothing was changed.`)
  const want = typeof rawName === 'string' ? rawName.trim().replace(/\\/g, '/') : ''
  const all = p.files ?? []
  const named = (f: PackFile): string => f.name.replace(/\\/g, '/')
  const hits = all.filter((f) => named(f) === want || `${f.folder}/${named(f)}` === want || named(f).split('/').pop() === want)
  if (hits.length !== 1)
    throw new Error(
      `${hits.length ? `${hits.length} files of the pack ${p.id} are named "${want}": name it with its folder (${hits.map((f) => `${f.folder}/${f.name}`).join(', ')})` : `The pack ${p.id} lists no file "${want}"`}. Its files: ${all.map((f) => `${f.folder}/${f.name}`).join(', ') || 'none read yet (pack_files reads them)'}. Nothing was changed.`
    )
  const f = hits[0]
  const before = { ...f }
  if (o.source === null) delete f.source
  else if (o.source) f.source = o.source
  if (typeof o.role === 'string') {
    if (line(o.role, 80)) f.role = line(o.role, 80)
    else delete f.role
  }
  if (o.optional === true) f.optional = true
  else if (o.optional === false) delete f.optional
  if (typeof o.folder === 'string') {
    const folder = PRESET_FOLDERS.find((x) => x === o.folder)
    if (!folder) throw new Error(`"${o.folder}" is not a folder of the models folder a file can be in. The folders: ${PRESET_FOLDERS.join(', ')}. Nothing was changed.`)
    if (all.some((x) => x !== f && x.folder === folder && x.name === f.name)) throw new Error(`The pack lists a file ${folder}/${f.name} already. Nothing was changed.`)
    f.folder = folder
  }
  if (o.local === null) delete f.local
  else if (o.local) f.local = o.local
  p.files = cleanPackFiles(all)
  stamp(p, by)
  write(packs, { what: 'file put right', by, pack: p.id, from: before, to: f })
  return { pack: p, file: p.files.find((x) => x.folder === f.folder && x.name === f.name) ?? f, before }
}

/** An id no pack has, from a name: for a pack that comes in beside one of the same id. */
export const freeIdFor = (name: string): string => freeId(library(), name)

/**
 * A whole pack, as a file gave it (already read by clean): added, or put in the place of the pack of
 * the same id (replace). Its workflows must be adopted and in no other pack. undo puts the library
 * back as it was (for a caller whose next step fails).
 */
export async function put(pack: ModelPack, by: string, replace: boolean): Promise<{ pack: ModelPack; replaced?: ModelPack; undo: () => void }> {
  const before = copy(library())
  const packs = copy(before)
  const at = packs.findIndex((p) => p.id === pack.id)
  if (at >= 0 && !replace) throw new Error(`A pack ${pack.id} is here already. Nothing was changed.`)
  if (at < 0 && packs.length >= MAX_PACKS) throw new Error(`There are ${MAX_PACKS} packs, which is the most. Remove one that has no job first. Nothing was changed.`)
  if (at >= 0 && packs[at].kind !== pack.kind) throw new Error(`The pack ${pack.id} here is a ${packs[at].kind} pack and the file's is a ${pack.kind} pack: one cannot stand in place of the other. Nothing was changed.`)
  if (pack.kind === 'picture') {
    // a picture pack (slice 6 of styles): its one picture workflow is adopted, and no other pack is that workflow's
    const workflow = pack.picture?.workflow ?? ''
    if (!workflow) throw new Error(`The pack ${pack.id} names no picture workflow. Nothing was changed.`)
    if (!readRecord(workflow)) throw new Error(`The picture workflow "${workflow}" of the pack ${pack.id} is not adopted here. Nothing was changed.`)
    const owner = packs.find((p) => p.id !== pack.id && p.kind === 'picture' && (p.picture?.workflow ?? '') === workflow)
    if (owner) throw new Error(`The picture workflow "${workflow}" has the pack ${owner.id} (${owner.name}) here: a picture workflow has one pack. Nothing was changed.`)
  }
  for (const name of packWorkflows(pack)) {
    const owner = packs.find((p) => p.id !== pack.id && packRoleOf(p, name))
    if (owner) throw new Error(`"${name}" is in the pack ${owner.id} (${owner.name}): a workflow is in one pack. Nothing was changed.`)
    await videos.loadVideoWorkflow(name)
  }
  const next: ModelPack = { ...pack, changedAt: new Date().toISOString(), changedBy: by }
  if (at >= 0) packs[at] = next
  else packs.push(next)
  const [read] = clean([next])
  if (!read || packWorkflows(read).join() !== packWorkflows(next).join()) throw new Error('The pack could not be read back as it was given. Nothing was changed.')
  write(packs, { what: at >= 0 ? 'pack replaced from a file' : 'pack taken in from a file', by, pack: next.id, workflows: packWorkflows(next), ...(at >= 0 ? { from: before[at] } : {}) })
  return { pack: next, replaced: at >= 0 ? before[at] : undefined, undo: () => write(before, { what: 'pack taken out again (it did not come in whole)', by, pack: next.id }) }
}
