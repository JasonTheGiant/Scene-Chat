import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { missingNodes, placeholdersOf, type Graph } from '../lab/graph'
import {
  MAX_PACKS,
  MAX_PACK_WORKFLOWS,
  PACK_BLOCKS,
  PACK_FILE_FORMAT,
  PACK_FILE_ROLES,
  PACK_FILE_VERSION,
  PACK_FORMAT,
  PACK_ROLES,
  familyId,
  modeOf,
  packRoleOf,
  packWorkflows,
  type ModelFamily,
  type ModelPack,
  type PackBundle,
  type PackFile,
  type PackFileView,
  type PackFileWorkflow,
  type PackImportCheck,
  type PackImportChoices,
  type PackRole
} from '../shared/packs'
import { bytesText, sourceFromLink, sourceLink } from '../shared/presets'
import { clampMegapixels } from '../shared/size'
import { cleanStyleImage } from '../shared/styles'
import { PICTURE_NUMBER_KEYS, type PictureNumbers, type VideoNumbers } from '../shared/types'
import * as packs from './packs'
import * as pictures from './pictures'
import { freshNumbers, keptNumbers, numbersOf, pictureFile, readRecord, writeRecord, type PictureRecord } from './picturerecords'
import * as presets from './presets'
import * as rulesets from './rulesets'
import { dataDir, getSettings, savedSettings } from './store'
import * as videos from './video'

/**
 * A model pack as a file that can be handed to someone else, and the list of model files a pack's
 * workflows load (shared/packs.ts: PackBundle, PackFile).
 *
 * A pack in the library names its workflows; the file carries their graphs, so it works on a PC
 * that has none of them. It also carries every model file the graphs load, with size, SHA-256 and
 * the place it can be fetched from (read and fetched by the code that does it for a preset:
 * presets.ts), and the video parts of rulesets that are worded for the pack, with the tags they are
 * of.
 *
 * Reading a file is all or nothing. Everything in it is checked first, against what this PC has, and
 * the account of that (check) is what a reader sees before anything is written: what is new, what is
 * here already, and what meets something of the same name and needs a choice. Nothing is decided for
 * the reader, and a file never changes the general wording of a ruleset, another pack, or which
 * model has which job.
 *
 * A file is someone else's text. Its wording and statements are kept as text; its graphs are run by
 * ComfyUI like any adopted workflow; its files are fetched only from Civitai or Hugging Face, under
 * the rules of every download of the lab (safetensors, the site's scans passed, the hash as given).
 *
 * Since slice 6 of styles (file version 2) a file is whole for both kinds of pack: a picture pack comes
 * with its picture workflow and the values kept with it (picturerecords.ts), and either kind with its
 * family's text of the blocks of its kind and with the caption parts of rulesets and the parts worded
 * for its family. A family here that words a block otherwise is the reader's choice, as everything else
 * the file meets is.
 */

/** Where pack files are written, and where the lab reads one from: a folder the owner can put a file into. */
export const folder = (): string => join(dataDir(), 'packs')

const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,80}\.json$/
/** The most a pack file holds: a few graphs and texts. Anything larger is not one. */
const MAX_FILE_CHARACTERS = 12_000_000

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x as Record<string, unknown>)
            .sort()
            .map((k) => [k, (x as Record<string, unknown>)[k]])
        )
      : x
  )

const nodesOf = (graph: Graph): string[] => [...new Set(Object.values(graph).map((n) => String(n?.class_type ?? '')).filter(Boolean))].sort()

// ---------- a picture pack's workflow (slice 6 of styles) ----------

/**
 * The values kept with an adopted picture workflow, as a picture made under it reads them: Settings'
 * while it is the one in force there, else its record's (or what it starts with).
 */
async function keptOf(name: string): Promise<PictureNumbers> {
  const saved = await savedSettings()
  return (saved.comfy.workflow ?? '') === name ? numbersOf(saved.comfy) : keptNumbers(name)
}

/**
 * The model files a picture workflow's kept values name, as a graph of loaders: the files of a picture
 * pack are those its graph loads by itself and those it is given (its model, text encoder, decoder and
 * add-ons), and both are read by the same code (presets.filesOfGraphs), each from the folder it is in.
 */
const keptGraph = (n: PictureNumbers): Record<string, unknown> => ({
  unet: { class_type: 'UNETLoader', inputs: { unet_name: n.unet } },
  clip: { class_type: 'CLIPLoader', inputs: { clip_name: n.clip } },
  vae: { class_type: 'VAELoader', inputs: { vae_name: n.vae } },
  ...Object.fromEntries((n.loras ?? []).map((l, i) => [`lora${i}`, { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: l.name } }]))
})

/** The graphs whose model files are a pack's: its video workflows, or its picture workflow with the values kept with it. */
async function graphsOf(pack: ModelPack): Promise<{ graphs: { name: string; graph: Record<string, unknown> }[]; notAdopted: string[] }> {
  const graphs: { name: string; graph: Record<string, unknown> }[] = []
  const notAdopted: string[] = []
  if (pack.kind === 'picture') {
    const name = pack.picture?.workflow ?? ''
    if (!name) return { graphs, notAdopted }
    const r = readRecord(name)
    if (!r) return { graphs, notAdopted: [name] }
    graphs.push({ name, graph: r.graph }, { name, graph: keptGraph(await keptOf(name)) })
    return { graphs, notAdopted }
  }
  for (const name of packWorkflows(pack)) {
    const wf = await videos.loadVideoWorkflow(name).catch(() => undefined)
    if (wf) graphs.push({ name, graph: wf.graph })
    else notAdopted.push(name)
  }
  return { graphs, notAdopted }
}

/** A picture workflow's kept values as a file gives them: each checked as a style's picture values are, the rest as a workflow starts with. */
function cleanKept(raw: unknown): PictureNumbers | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>
  const image = cleanStyleImage(Object.fromEntries(PICTURE_NUMBER_KEYS.filter((k) => k !== 'megapixels' && o[k] !== undefined).map((k) => [k, o[k]]))) ?? {}
  const values = Object.fromEntries(Object.entries(image).filter(([k]) => (PICTURE_NUMBER_KEYS as readonly string[]).includes(k)))
  return { ...freshNumbers('file'), ...values, ...(typeof o.megapixels === 'number' && Number.isFinite(o.megapixels) ? { megapixels: clampMegapixels(o.megapixels) } : {}) } as PictureNumbers
}

/** A picture workflow's kept values with its model files under the names they have here. */
const keptRenamed = (n: PictureNumbers, names: Map<string, string>): PictureNumbers => ({
  ...n,
  unet: names.get(n.unet) ?? n.unet,
  clip: names.get(n.clip) ?? n.clip,
  vae: names.get(n.vae) ?? n.vae,
  loras: (n.loras ?? []).map((l) => ({ ...l, name: names.get(l.name) ?? l.name }))
})

// ---------- the model files of a pack ----------

/** A pack's files with what this PC has of each. */
export async function filesView(pack: ModelPack): Promise<PackFileView[]> {
  const files = pack.files ?? []
  const status = await presets.filesHere(files, `pack:${pack.id}`)
  return files.map((f, i) => ({ ...f, ...status[i], canFetch: !!f.source }))
}

/**
 * Reads the model files of a pack from the graphs of its workflows and from the files on this PC,
 * and records the list in the pack. A file that is here gets its size and SHA-256 (read through once
 * and remembered: many GB take a while the first time) and, where nothing says it yet, the place it
 * came from. What was put right by hand before (a source, a role, "optional") stays with its file.
 */
export async function readFiles(
  raw: unknown,
  by: string,
  tell?: (text: string, fraction: number) => void
): Promise<{ pack: ModelPack; files: PackFileView[]; unplaced: string[]; changed: string[]; notAdopted: string[] }> {
  const pack = packs.get(raw)
  const { graphs, notAdopted } = await graphsOf(pack)
  const { files, unplaced, changed } = await presets.filesOfGraphs(graphs, pack.files ?? [], tell)
  for (const f of files) f.role ??= PACK_FILE_ROLES[f.folder]
  const next = packs.setFiles(pack.id, files, by)
  return { pack: next, files: await filesView(next), unplaced, changed, notAdopted }
}

/**
 * Puts right what the list says of one file. link: a Civitai link that names the version or a
 * Hugging Face link to the file itself; '' takes the place away.
 */
export async function correctFile(raw: unknown, name: unknown, o: { link?: unknown; role?: unknown; optional?: unknown; folder?: unknown }, by: string): Promise<{ pack: ModelPack; file: PackFileView; before: PackFile }> {
  let source: PackFile['source'] | null | undefined
  if (typeof o.link === 'string') {
    if (!o.link.trim()) source = null
    else {
      source = sourceFromLink(o.link)
      if (!source)
        throw new Error(
          'That link does not name a file: give a Civitai link that names the version (…/models/123?modelVersionId=456) or a Hugging Face link to the file itself (…/blob/main/…/file.safetensors). Nothing was changed.'
        )
    }
  }
  const { pack, file, before } = packs.setFile(raw, name, { source, role: o.role, optional: o.optional, folder: o.folder }, by)
  const view = (await filesView(pack)).find((f) => f.folder === file.folder && f.name === file.name)!
  return { pack, file: view, before }
}

/** A file of a pack in a few words, for an account of what is here and what is not. */
export const fileLine = (f: PackFileView): Record<string, unknown> => ({
  file: `${f.folder}/${f.name}`,
  role: f.role,
  ...(f.optional ? { optional: true } : {}),
  usedBy: f.uses,
  size: f.bytes ? bytesText(f.bytes) : undefined,
  sha256: f.sha256,
  from: f.source ? sourceLink(f.source) : undefined,
  here: f.state === 'here' ? (f.as ? `yes, as ${f.as}` : f.differs ? 'a file of this name is here, and it is not the file the list means (its size or hash differs)' : 'yes') : 'no',
  ...(f.state === 'missing' ? { canBeFetched: f.canFetch ? 'yes (pack_fetch)' : 'no: nothing says where it comes from (pack_file with a link)' } : {}),
  ...(f.fetch ? { download: f.fetch.state === 'error' ? `failed: ${f.fetch.error}` : f.fetch.state } : {})
})

/**
 * Where a graph names a file of the pack that is here under another name, the graph is given the
 * name it has here, so ComfyUI finds it. Called after a pack came in and after its files were fetched.
 */
export async function repoint(raw: unknown): Promise<string[]> {
  const pack = packs.get(raw)
  const names = await presets.localNames(pack.files ?? [])
  if (!names.size) return []
  const changed: string[] = []
  // a picture pack's workflow, and the files named in the values kept with it
  const picture = pack.kind === 'picture' ? readRecord(pack.picture?.workflow ?? '') : undefined
  if (picture) {
    const next: PictureRecord = { ...picture, graph: renamed(picture.graph, names), ...(picture.numbers ? { numbers: keptRenamed(picture.numbers, names) } : {}) }
    if (stable(next) !== stable(picture)) {
      writeRecord(next)
      changed.push(picture.name)
    }
  }
  for (const name of packWorkflows(pack)) {
    const wf = await videos.loadVideoWorkflow(name).catch(() => undefined)
    if (!wf) continue
    const graph = renamed(wf.graph, names)
    if (stable(graph) === stable(wf.graph)) continue
    await videos.adoptVideoWorkflow({ name: wf.name, description: wf.description ?? '', graph })
    changed.push(name)
  }
  return changed
}

function renamed<T>(graph: T, names: Map<string, string>): T {
  if (!names.size) return graph
  const out = structuredClone(graph) as Record<string, { inputs?: Record<string, unknown> }>
  for (const node of Object.values(out)) for (const [k, v] of Object.entries(node?.inputs ?? {})) if (typeof v === 'string' && names.has(v)) node.inputs![k] = names.get(v)
  return out as T
}

/**
 * Starts fetching the files of a pack that are missing here and name a place to fetch them from.
 * It returns once the downloads are under way.
 */
export async function fetchMissing(raw: unknown): Promise<{ pack: ModelPack; started: PackFile[]; cannot: PackFileView[] }> {
  const pack = packs.get(raw)
  if (!pack.files) throw new Error(`The files of the pack ${pack.id} were not read yet: pack_files reads them from its workflows. Nothing was started.`)
  const view = await filesView(pack)
  const started = await presets.fetchFiles(`pack:${pack.id}`, pack.files, {
    // the site's name for the file, when it is not the list's: remembered, and the graphs are given it when the downloads are over
    gotAs: async (f, name) => {
      packs.setFile(pack.id, `${f.folder}/${f.name}`, { local: name }, 'the app')
    },
    done: async () => {
      await repoint(pack.id)
    }
  })
  return { pack, started, cannot: view.filter((f) => f.state === 'missing' && !f.canFetch) }
}

// ---------- out ----------

/**
 * The pack as a file to hand on: the pack, the graph of every workflow it names, the model files they
 * load as they were read on this PC just now, and the video parts of rulesets worded for it.
 */
export async function exportBundle(raw: unknown, by: string, tell?: (text: string, fraction: number) => void): Promise<PackBundle> {
  const was = packs.get(raw)
  const workflows: PackFileWorkflow[] = []
  if (was.kind === 'picture') {
    const name = was.picture?.workflow ?? ''
    if (!name)
      throw new Error(
        `The pack ${was.id} names no picture workflow, so there is nothing to put in a file. Nothing was written.`
      )
    const r = readRecord(name)
    if (!r) throw new Error(`The pack ${was.id} names the picture workflow "${name}", which is not in the library any more: a file of the pack would not work anywhere. Adopt it again. Nothing was written.`)
    workflows.push({ name, role: 'main', description: r.description ?? '', placeholders: placeholdersOf(r.graph), kept: await keptOf(name), nodes: nodesOf(r.graph), graph: r.graph })
  }
  for (const name of packWorkflows(was)) {
    const wf = await videos.loadVideoWorkflow(name).catch(() => undefined)
    if (!wf) throw new Error(`The pack ${was.id} names the workflow "${name}", which is not in the library any more: a file of the pack would not work anywhere. Take it out of the pack (pack_workflow with role "remove") or adopt it again. Nothing was written.`)
    workflows.push({ name, role: packRoleOf(was, name)!, description: wf.description ?? '', placeholders: placeholdersOf(wf.graph), ...(wf.numbers ? { numbers: wf.numbers } : {}), nodes: nodesOf(wf.graph), graph: wf.graph })
  }
  if (!workflows.length) throw new Error(`The pack ${was.id} has no workflow: there is nothing a file of it could run. Nothing was written.`)
  const { pack } = await readFiles(was.id, by, tell)
  const out = structuredClone(pack)
  // what only this PC knows is not part of a file: where a model file is here, and the regression set (a saved trial of this PC)
  for (const f of out.files ?? []) delete f.local
  delete out.regression
  const fam = pack.family ? familyId(pack.family) : ''
  const record = fam ? packs.familyRecords().find((f) => f.id === fam && f.kind === pack.kind && Object.keys(f.wording).length) : undefined
  const texts = rulesets.ofPack(pack.id, fam || undefined)
  return {
    format: PACK_FILE_FORMAT,
    version: PACK_FILE_VERSION,
    exportedAt: new Date().toISOString(),
    pack: out,
    workflows,
    ...(record ? { family: structuredClone(record) } : {}),
    ...(texts ? { rulesets: texts } : {})
  }
}

/** Writes the pack's file into the folder of pack files, and says where it is and what is in it. */
export async function writeBundle(raw: unknown, by: string, tell?: (text: string, fraction: number) => void): Promise<{ file: string; path: string; bundle: PackBundle }> {
  const bundle = await exportBundle(raw, by, tell)
  await mkdir(folder(), { recursive: true })
  const file = `${bundle.pack.id}.pack.json`
  await writeFile(join(folder(), file), JSON.stringify(bundle, null, 2), 'utf8')
  return { file, path: join(folder(), file), bundle }
}

/** The pack files in the folder of pack files. */
export async function listFiles(): Promise<string[]> {
  return (await readdir(folder()).catch(() => [] as string[])).filter((n) => FILE_NAME.test(n)).sort()
}

/** A pack file of that folder, by its name. */
export async function readFileNamed(rawName: unknown): Promise<string> {
  const name = typeof rawName === 'string' ? rawName.trim() : ''
  const there = await listFiles()
  if (!FILE_NAME.test(name) || !there.includes(name))
    throw new Error(`There is no pack file "${name}" in ${folder()}. The files there: ${there.join(', ') || 'none'}. A file from someone else has to be put into that folder first (the owner does that), or brought in through the app.`)
  return readFile(join(folder(), name), 'utf8')
}

// ---------- in ----------

interface Incoming {
  pack: ModelPack
  workflows: { name: string; role?: PackRole; description: string; numbers?: VideoNumbers; kept?: PictureNumbers; graph?: unknown }[]
  family?: ModelFamily
  rulesets?: unknown
}

/** The family a file gives for its pack: its id and kind must be the pack's, and only the blocks of that kind are read. */
function familyIn(raw: unknown, pack: ModelPack): ModelFamily | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !pack.family) return undefined
  const o = raw as Partial<ModelFamily>
  const id = familyId(pack.family)
  if (!id || familyId(o.id) !== id || o.kind !== pack.kind) return undefined
  const wording: ModelFamily['wording'] = {}
  for (const block of PACK_BLOCKS[pack.kind]) {
    const t = (o.wording as Record<string, { text?: unknown; after?: unknown }> | undefined)?.[block]
    const text = typeof t?.text === 'string' ? t.text.replace(/\r\n/g, '\n').trim() : ''
    if (text) wording[block] = { text, ...(t?.after === true ? { after: true as const } : {}) }
  }
  if (!Object.keys(wording).length) return undefined
  // its name is written as the family's label, so it has to be a label of that family
  const name = typeof o.name === 'string' && familyId(o.name.trim().slice(0, 60)) === id ? o.name.trim().slice(0, 60) : pack.family
  return { id, kind: pack.kind, name, wording, createdAt: typeof o.createdAt === 'string' ? o.createdAt : new Date().toISOString() }
}

/** Whether two families word their blocks alike (text and mode), and the blocks where they do not. */
function wordingDiffers(kind: ModelPack['kind'], a: ModelFamily['wording'], b: ModelFamily['wording']): string[] {
  return PACK_BLOCKS[kind].filter((block) => (a[block]?.text ?? '') !== (b[block]?.text ?? '') || modeOf(a[block]) !== modeOf(b[block]))
}

/** A pack file as it was given: nothing in it is taken on trust, and what is not a pack file is refused in words. */
function incoming(raw: unknown): Incoming {
  let data: unknown = raw
  if (typeof raw === 'string') {
    if (raw.length > MAX_FILE_CHARACTERS) throw new Error('That is not a pack file: it is far larger than one can be.')
    try {
      data = JSON.parse(raw)
    } catch {
      throw new Error('That is not a pack file: it could not be read as JSON.')
    }
  }
  const o = (data && typeof data === 'object' && !Array.isArray(data) ? data : {}) as Omit<Partial<PackBundle>, 'format'> & { format?: unknown }
  // a pack as the library keeps it, without graphs: readable, and its workflows have to be adopted here already
  const bare = o.format === PACK_FORMAT
  if (!bare && o.format !== PACK_FILE_FORMAT) throw new Error(`That is not a pack file (its format is ${JSON.stringify(o.format ?? null)}, a pack file says "${PACK_FILE_FORMAT}"). A model preset is brought in under Models, not here.`)
  if (!bare && typeof o.version === 'number' && o.version > PACK_FILE_VERSION) throw new Error(`The pack file was written by a newer version of the app (file version ${o.version}; this app reads up to ${PACK_FILE_VERSION}). Update the app first.`)
  const [pack] = packs.clean([bare ? o : o.pack])
  if (!pack) throw new Error('The pack in the file could not be read: it has no id or is of no kind this app knows.')
  const workflows: Incoming['workflows'] = []
  for (const w of bare || !Array.isArray(o.workflows) ? [] : o.workflows.slice(0, MAX_PACK_WORKFLOWS + 3)) {
    const name = typeof w?.name === 'string' ? w.name.trim() : ''
    if (!name || workflows.some((x) => x.name === name)) continue
    workflows.push({
      name,
      role: PACK_ROLES.find((r) => r === w.role),
      description: typeof w.description === 'string' ? w.description.trim().slice(0, 400) : '',
      numbers: videos.cleanNumbers(w.numbers),
      ...(pack.kind === 'picture' ? { kept: cleanKept(w.kept) } : {}),
      graph: w.graph && typeof w.graph === 'object' ? w.graph : undefined
    })
  }
  return { pack, workflows, family: bare ? undefined : familyIn(o.family, pack), rulesets: bare ? undefined : o.rulesets }
}

interface Plan {
  check: PackImportCheck
  /** The pack as it would be here: its id, the names its workflows have here, the names its files have here. */
  pack: ModelPack
  replace: boolean
  adopt: { name: string; description: string; graph: unknown; numbers?: VideoNumbers }[]
  /** A picture pack's workflow to adopt, with the values to keep with it. */
  picture?: { name: string; description: string; graph: unknown; kept?: PictureNumbers }
  /** The family's wording to put in place of what is here (every block of the pack's kind: one the file does not word is cleared). */
  family?: ModelFamily
  rulesets?: unknown
  /** The workflows that come in under another name than the file's: the file's name → the name here. */
  renamed: Record<string, string>
}

/** What the workflow of a role has to take, by its placeholders. */
function roleFits(role: PackRole, graph: Graph): string | undefined {
  const used = placeholdersOf(graph)
  const continues = used.includes('previous')
  const end = used.includes('lastImage')
  if (role === 'extend') return continues ? undefined : 'it is the pack\'s workflow for continuing a video, and its graph does not take the part before ({{previous}})'
  if (continues) return `it continues a video ({{previous}}), and the pack has it as "${role}"`
  if (role === 'end') return end ? undefined : 'it is the pack\'s workflow for videos with an end picture, and its graph takes none ({{lastImage}})'
  return end ? `it takes an end picture ({{lastImage}}), and the pack has it as "${role}"` : undefined
}

async function plan(raw: unknown, choices: PackImportChoices = {}): Promise<Plan> {
  const file = incoming(raw)
  const check: PackImportCheck = {
    pack: { id: file.pack.id, name: file.pack.name, about: file.pack.about, kind: file.pack.kind, model: file.pack.model, wording: Object.keys(file.pack.wording), facts: file.pack.facts.length, state: 'new' },
    workflows: [],
    files: [],
    tags: [],
    rulesets: [],
    conflicts: [],
    problems: [],
    notes: []
  }
  const pack = structuredClone(file.pack)
  for (const f of pack.files ?? []) delete f.local

  // ----- the pack itself
  const library = packs.library()
  const here = library.find((p) => p.id === pack.id)
  let replace = false
  if (here) {
    check.pack.state = 'here'
    if (here.kind !== pack.kind && choices.pack === 'replace')
      check.problems.push(`The pack ${here.id} (${here.name}) here is a ${here.kind} pack and the file's is a ${pack.kind} pack: one cannot stand in place of the other. pack "copy" brings the file's in under an id of its own.`)
    if (choices.pack === 'replace') replace = true
    else if (choices.pack === 'copy') {
      pack.id = packs.freeIdFor(pack.name)
      if (library.some((p) => p.name.toLowerCase() === pack.name.toLowerCase())) pack.name = `${pack.name.slice(0, 73)} (copy)`
      check.pack.becomes = pack.id
    } else
      check.conflicts.push(
        `A pack ${here.id} (${here.name}) is here already. pack "replace" puts the file's in its place: its wording, statements, files and workflows (the pack here is the owner's, so that needs the owner's yes). pack "copy" brings the file's in beside it, under an id of its own.`
      )
  }
  // the workflows of the pack of this id are its own, unless the file's pack is to come in beside it
  const others = library.filter((p) => !(p === here && choices.pack !== 'copy'))
  if (!(here && choices.pack !== 'copy') && library.length >= MAX_PACKS) check.problems.push(`There are ${MAX_PACKS} packs here, which is the most. Remove one that has no job first.`)

  // ----- its files, as they are named on this PC
  const names = await presets.localNames(pack.files ?? [])
  for (const f of pack.files ?? []) if (names.has(f.name)) f.local = names.get(f.name)

  // ----- its workflows
  const adopted = new Set((await videos.listVideoWorkflows()).map((w) => w.name))
  // a name is a picture workflow's or a video workflow's, never both (pictures.ts)
  const pictureNames = new Set(pictures.listPictureWorkflows().map((w) => w.name))
  const taken = new Set([...adopted, ...pictureNames])
  const freeName = (name: string): string => {
    for (let n = 2; n < 200; n++) {
      const next = `${name.slice(0, 37)}-${n}`
      if (!taken.has(next)) return next
    }
    throw new Error(`No free name for the workflow "${name}".`)
  }
  const adopt: Plan['adopt'] = []
  const becomes = new Map<string, string>()
  const needRename: string[] = []
  const needChoice: string[] = []
  const classes: string[] = []
  let picture: Plan['picture']
  if (pack.kind === 'picture') {
    // ----- a picture pack's one workflow, with the values kept with it
    const name = pack.picture?.workflow ?? ''
    const entry = file.workflows.find((w) => w.name === name)
    const role: PackRole = 'main'
    const mine = name ? readRecord(name) : undefined
    const holder = adopted.has(name) ? `the video workflow ${name}` : others.find((p) => p.kind === 'picture' && (p.picture?.workflow ?? '') === name)
    const holderText = typeof holder === 'string' ? holder : holder ? `the pack ${holder.id}` : ''
    if (!name) check.problems.push('The picture pack in the file names no picture workflow: there is nothing to run.')
    else if (!entry?.graph) {
      if (!mine) check.problems.push(`The file names the picture workflow "${name}" without its graph, and no picture workflow of that name is adopted on this PC: there is nothing to run.`)
      else if (holder) check.problems.push(`The file names the picture workflow "${name}" without its graph; the one of that name here is ${holderText}'s, and a picture workflow has one pack.`)
      check.workflows.push({ name, role, state: 'not in the file', ...(holder && typeof holder !== 'string' ? { inPack: holder.id } : {}) })
    } else {
      let graph: Graph | undefined
      try {
        graph = renamed(pictures.checkPictureWorkflow(entry.graph), names)
      } catch (e) {
        check.problems.push(`The picture workflow "${name}" of the file cannot be run by the app: ${e instanceof Error ? e.message : String(e)}`)
        check.workflows.push({ name, role, state: 'new' })
      }
      if (graph) {
        classes.push(...nodesOf(graph))
        const kept = entry.kept ? keptRenamed(entry.kept, names) : undefined
        const item = { name, description: entry.description, graph, kept }
        // the same graph with other values kept with it is not the same workflow: the values are what its pictures are made with
        const same = !!mine && stable(mine.graph) === stable(graph) && (!kept || stable(await keptOf(name)) === stable(kept))
        const inPack = holder && typeof holder !== 'string' ? { inPack: holder.id } : {}
        if (holder) {
          if (choices.workflows === 'rename') {
            const next = freeName(name)
            taken.add(next)
            becomes.set(name, next)
            picture = { ...item, name: next }
            check.workflows.push({ name, role, state: 'in another pack', ...inPack, becomes: next })
          } else {
            needRename.push(`"${name}" (${holderText})`)
            check.workflows.push({ name, role, state: 'in another pack', ...inPack })
          }
        } else if (!mine) {
          picture = item
          check.workflows.push({ name, role, state: 'new' })
        } else if (same) check.workflows.push({ name, role, state: 'same' })
        else if (choices.workflows === 'replace') {
          picture = item
          check.workflows.push({ name, role, state: 'differs', becomes: `${name} (the file's graph and values in place of the ones here)` })
          if (((await savedSettings()).comfy.workflow ?? '') === name)
            check.notes.push(`The picture workflow "${name}" is the one in force in Settings: Settings keeps the values it has until another picture workflow is picked; the file's values are kept with the workflow.`)
        } else if (choices.workflows === 'rename') {
          const next = freeName(name)
          taken.add(next)
          becomes.set(name, next)
          picture = { ...item, name: next }
          check.workflows.push({ name, role, state: 'differs', becomes: next })
        } else if (choices.workflows === 'mine') check.workflows.push({ name, role, state: 'differs', becomes: `${name} (the one that is here, with its values; the file's graph and values are not used)` })
        else {
          needChoice.push(`"${name}"`)
          check.workflows.push({ name, role, state: 'differs' })
        }
      }
    }
  }
  for (const name of packWorkflows(pack)) {
    const role = packRoleOf(pack, name)!
    const entry = file.workflows.find((w) => w.name === name)
    const mine = adopted.has(name) ? await videos.loadVideoWorkflow(name).catch(() => undefined) : undefined
    const holder = others.find((p) => packRoleOf(p, name)) ?? (pictureNames.has(name) ? packs.library().find((p) => p.kind === 'picture' && p.picture?.workflow === name) ?? { id: `picture workflow ${name}`, name: 'a picture workflow' } : undefined)
    if (!entry?.graph) {
      if (!mine) check.problems.push(`The file names the workflow "${name}" without its graph, and no workflow of that name is adopted on this PC: there is nothing to run. A file written with pack_export carries its graphs.`)
      else if (holder) check.problems.push(`The file names the workflow "${name}" without its graph; the workflow of that name here is in the pack ${holder.id} (${holder.name}), and a workflow is in one pack.`)
      check.workflows.push({ name, role, state: 'not in the file', ...(holder ? { inPack: holder.id } : {}) })
      continue
    }
    let graph: Graph
    try {
      graph = renamed(videos.checkVideoWorkflow(entry.graph), names)
    } catch (e) {
      check.problems.push(`The workflow "${name}" of the file cannot be run by the app: ${e instanceof Error ? e.message : String(e)}`)
      check.workflows.push({ name, role, state: 'new' })
      continue
    }
    const unfit = roleFits(role, graph)
    if (unfit) check.problems.push(`The workflow "${name}" does not fit its place in the pack: ${unfit}.`)
    classes.push(...nodesOf(graph))
    const item = { name, description: entry.description, graph, numbers: entry.numbers }
    const same = !!mine && stable(mine.graph) === stable(graph)
    if (holder) {
      // the name is taken by a workflow of another pack, whatever its graph: this one can only come in under a name of its own
      if (choices.workflows === 'rename') {
        const next = freeName(name)
        taken.add(next)
        becomes.set(name, next)
        adopt.push({ ...item, name: next })
        check.workflows.push({ name, role, state: 'in another pack', inPack: holder.id, becomes: next })
      } else {
        needRename.push(`"${name}" (in the pack ${holder.id})`)
        check.workflows.push({ name, role, state: 'in another pack', inPack: holder.id })
      }
    } else if (!mine) {
      adopt.push(item)
      check.workflows.push({ name, role, state: 'new' })
    } else if (same) check.workflows.push({ name, role, state: 'same' })
    else if (choices.workflows === 'replace') {
      adopt.push(item)
      check.workflows.push({ name, role, state: 'differs', becomes: `${name} (the file's graph in place of the one here)` })
    } else if (choices.workflows === 'rename') {
      const next = freeName(name)
      taken.add(next)
      becomes.set(name, next)
      adopt.push({ ...item, name: next })
      check.workflows.push({ name, role, state: 'differs', becomes: next })
    } else if (choices.workflows === 'mine') check.workflows.push({ name, role, state: 'differs', becomes: `${name} (the one that is here; the file's graph is not used)` })
    else {
      needChoice.push(`"${name}"`)
      check.workflows.push({ name, role, state: 'differs' })
    }
  }
  if (needRename.length)
    check.conflicts.push(`${needRename.join(', ')}: a workflow of this name is here in another pack, and a workflow is in one pack. workflows "rename" brings the file's in under a name of its own (${needRename.length === 1 ? 'it is' : 'they are'} then two workflows).`)
  if (needChoice.length)
    check.conflicts.push(
      `${needChoice.join(', ')}: a workflow of this name is adopted here with another graph. workflows "rename" brings the file's in under a name of its own; workflows "replace" puts the file's graph in place of the one here (that one is the owner's, so it needs the owner's yes); workflows "mine" uses the one that is here and leaves the file's out.`
    )
  if (pack.kind !== 'picture' && !packWorkflows(pack).length) check.problems.push('The pack in the file names no workflow: there is nothing it could run.')
  const to = (name: string | undefined): string | undefined => (name ? (becomes.get(name) ?? name) : undefined)
  if (pack.picture) pack.picture = { workflow: to(pack.picture.workflow) ?? '' }
  pack.video = {
    ...pack.video,
    workflow: to(pack.video.workflow) ?? '',
    ...(pack.video.endWorkflow ? { endWorkflow: to(pack.video.endWorkflow) } : {}),
    ...(pack.video.extendWorkflow ? { extendWorkflow: to(pack.video.extendWorkflow) } : {}),
    ...(pack.video.more ? { more: pack.video.more.map((n) => to(n)!) } : {})
  }
  for (const f of pack.files ?? []) f.uses = f.uses.map((u) => becomes.get(u) ?? u)

  // ----- what this PC has of its files, and of the nodes its graphs are made of
  const status = await presets.filesHere(pack.files ?? [])
  check.files = (pack.files ?? []).map((f, i) => ({ ...f, ...status[i], canFetch: !!f.source }))
  const missing = check.files.filter((f) => f.state === 'missing')
  const required = missing.filter((f) => !f.optional)
  if (missing.length)
    check.notes.push(
      `${missing.length} of its ${check.files.length} model files ${missing.length === 1 ? 'is' : 'are'} not on this PC (${required.length} required). ${missing.filter((f) => f.canFetch).length} can be fetched once the pack is in (pack_fetch); ${missing.filter((f) => !f.canFetch).length} name no place to fetch them from.`
    )
  const wrong = check.files.filter((f) => f.differs)
  if (wrong.length) check.notes.push(`${wrong.map((f) => `${f.folder}/${f.name}`).join(', ')}: a file of this name is here and is not the file the pack means (its size or its hash differs). The workflows would load the file that is here.`)
  if (!pack.files) check.notes.push('The file does not list the model files its workflows load: pack_files reads them from the graphs once the pack is in.')
  const lacking = classes.length ? await missingNodes(await getSettings(), classes) : []
  if (lacking === undefined) check.notes.push('ComfyUI is not running, so it could not be asked whether it has every node the graphs are made of.')
  else if (lacking.length) check.notes.push(`This ComfyUI has no node ${lacking.map((c) => `"${c}"`).join(', ')}: a custom node has to be installed before the workflows that use ${lacking.length === 1 ? 'it' : 'them'} run. The owner installs custom nodes.`)

  // ----- its family, with its text of the blocks of the pack's kind
  const fam = pack.family ? familyId(pack.family) : ''
  let family: ModelFamily | undefined
  if (file.family) {
    const record = packs.familyRecords().find((f) => f.id === fam && f.kind === pack.kind)
    const mine = record?.wording ?? {}
    // packs here of that family other than the one the file's takes the place of: they are told what the family says
    const named = library.some((p) => p.kind === pack.kind && p.family && familyId(p.family) === fam && !(replace && p === here))
    const differs = wordingDiffers(pack.kind, mine, file.family.wording)
    const view = { id: fam, name: file.family.name, kind: pack.kind, blocks: Object.keys(file.family.wording) }
    if (!differs.length) check.family = { ...view, state: 'same' }
    else if (!record && !named) {
      family = file.family
      check.family = { ...view, state: 'new' }
    } else if (choices.family === 'replace') {
      family = file.family
      check.family = { ...view, state: 'differs', differs, becomes: "the file's wording in place of the family's here, for every pack of that family" }
    } else if (choices.family === 'mine') check.family = { ...view, state: 'differs', differs, becomes: "the family's wording that is here; the file's is not used" }
    else {
      check.family = { ...view, state: 'differs', differs }
      check.conflicts.push(
        `The family ${fam} is here and words ${differs.join(', ')} otherwise than the file (every pack of that family here is told the family's wording). family "mine" keeps the wording that is here; family "replace" puts the file's in its place (the family here is the owner's, so that needs the owner's yes).`
      )
    }
  }

  // ----- the parts of rulesets worded for it, and for its family
  if (file.rulesets) {
    const texts = rulesets.checkIn(pack.id, file.rulesets, choices.tags, { id: fam || undefined, choice: choices.family })
    check.tags = texts.tags
    check.rulesets = texts.rulesets
    check.conflicts.push(...texts.conflicts)
    check.problems.push(...texts.problems)
  }
  return { check, pack, replace, adopt, picture, family, rulesets: file.rulesets, renamed: Object.fromEntries(becomes) }
}

/** Adopts a picture workflow of a file with the values kept with it; undo puts back what was there (or takes it away). */
function adoptPicture(p: NonNullable<Plan['picture']>): { undo: () => Promise<void> } {
  const before = readRecord(p.name)
  const was = before ? structuredClone(before) : undefined
  pictures.adoptPictureWorkflow({ name: p.name, description: p.description, graph: p.graph })
  if (p.kept) writeRecord({ ...readRecord(p.name)!, numbers: p.kept })
  return { undo: async () => (was ? writeRecord(was) : await rm(pictureFile(p.name), { force: true })) }
}

/** Puts a family's wording in place of what it has here, block by block (with the change log of each); undo puts the blocks back. */
function writeFamily(f: ModelFamily, by: string): { undo: () => void } {
  const mine = structuredClone(packs.familyRecords().find((x) => x.id === f.id && x.kind === f.kind)?.wording ?? {})
  const put = (wording: ModelFamily['wording'], who: string): void => {
    for (const block of PACK_BLOCKS[f.kind]) {
      const t = wording[block]
      if (t) packs.writeFamilyText(f.name, block, t.text, modeOf(t), who, 'from a pack file')
      else packs.clearFamilyText(f.id, block, who)
    }
  }
  put(f.wording, by)
  return { undo: () => put(mine, by) }
}

/** What a pack file would do on this PC. Nothing is written. */
export const check = async (raw: unknown, choices?: PackImportChoices): Promise<PackImportCheck> => (await plan(raw, choices)).check

/**
 * Brings a pack file in, whole or not at all: its workflows are adopted, the pack is added (or put in
 * the place of the one of its id), and its texts for rulesets are taken in. It throws, with nothing
 * changed, while the file has a problem or meets something here that no choice was made for; a step
 * that fails takes the steps before it back. The pack has no job afterwards: putting it on one is a
 * decision of its own (pack_use, Settings).
 */
export async function importBundle(
  raw: unknown,
  choices: PackImportChoices | undefined,
  by: string
): Promise<{ pack: ModelPack; check: PackImportCheck; adopted: string[]; renamed: Record<string, string>; undo: () => Promise<void> }> {
  const p = await plan(raw, choices)
  if (p.check.problems.length) throw new Error(`The pack file cannot be brought in. ${p.check.problems.join(' ')} Nothing was changed.`)
  if (p.check.conflicts.length) throw new Error(`The pack file meets something that is here already, and each of these needs a choice: ${p.check.conflicts.join(' ')} Nothing was changed.`)
  const undo: (() => void | Promise<void>)[] = []
  try {
    undo.push((await videos.adoptTogether(p.adopt)).undo)
    if (p.picture) undo.push(adoptPicture(p.picture).undo)
    undo.push((await packs.put(p.pack, by, p.replace)).undo)
    if (p.family) undo.push(writeFamily(p.family, by).undo)
    if (p.rulesets) undo.push(rulesets.takeIn(p.pack.id, p.rulesets, choices?.tags, by, { id: p.pack.family ? familyId(p.pack.family) : undefined, choice: choices?.family }).undo)
  } catch (e) {
    for (const back of undo.reverse()) await Promise.resolve(back()).catch(() => undefined)
    throw new Error(`${e instanceof Error ? e.message : String(e)} The pack did not come in, and what had been written of it was taken back.`)
  }
  return {
    pack: packs.get(p.pack.id),
    check: p.check,
    adopted: [...p.adopt.map((a) => a.name), ...(p.picture ? [p.picture.name] : [])],
    renamed: p.renamed,
    // for a caller that brings the pack in as one step of more (a style's file): the steps taken back, last first
    undo: async () => {
      for (const back of [...undo].reverse()) await Promise.resolve(back())
    }
  }
}
