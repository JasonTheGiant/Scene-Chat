import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as ledger from '../server/ledger'
import * as local from '../server/local'
import * as pictures from '../server/pictures'
import * as presets from '../server/presets'
import * as rulesets from '../server/rulesets'
import * as sounds from '../server/sound'
import { dataDir, DEFAULT_SETTINGS, getChat, getSettings, keyStatus, listChats } from '../server/store'
import * as videos from '../server/video'
import { isKept, RESOURCE_AREAS, resourceKind, type Resource, type ResourceArea, type ResourceDrive, type ResourceList, type ResourceMark, type ResourceSet, type ResourceStatus } from '../shared/resources'
import { hasUses, tagKey, tagText } from '../shared/rulesets'
import { isComfyModel, isLocalModel } from '../shared/types'
import { loadConfig, noModelsDir, workflowsDir } from './config'
import * as disk from './disk'
import * as ollama from './ollama'

/**
 * Every model on this PC with what is known about it: the list behind the Models view and the lab's
 * `resources` tool, and what a delete is checked against before the owner is asked.
 *
 * Whether a model is in use cannot be seen from the model. It is worked out from what names it:
 * - the settings (the image models, the LoRA lists, the text encoder and VAE, the jobs of the
 *   language models, the lab's own models) and the workflows that are in a slot: a job now, `active`;
 * - the owner's presets and the adopted workflows that are in no slot: `reserve`;
 * - a use on record (ledger.ts: graphs sent to ComfyUI, calls of local models, the pictures of
 *   chats, ComfyUI's own history) or a place in the list of models used earlier: `dormant`;
 * - none of these: `unreferenced`, which is as far as "orphan" can be said. A workflow the lab saved
 *   while trying things names many files it then rejected, so that alone is only mentioned.
 * The owner's mark stands above all of it (keep: never offered for deletion).
 *
 * A file is told apart by its file name, without folder: a graph and a setting name a file as
 * ComfyUI lists it, and nothing says which folder that was. Two files of one name in different
 * folders are both taken to be meant, which errs on the side of keeping.
 */

const MODEL_FILE = /\.(safetensors|sft|gguf|ckpt|pt|pth|bin|onnx)$/i
const baseOf = (name: string): string => (name.replace(/\\/g, '/').split('/').pop() ?? name).toLowerCase()

/** The model files a graph, a setting or a preset names: every text in it that reads as one. */
function namedFiles(value: unknown, out = new Set<string>(), depth = 0): Set<string> {
  if (typeof value === 'string') {
    if (value.length < 300 && MODEL_FILE.test(value)) out.add(baseOf(value))
  } else if (value && typeof value === 'object' && depth < 12) for (const v of Array.isArray(value) ? value : Object.values(value)) namedFiles(v, out, depth + 1)
  return out
}

/** The workflow names that are in a slot of these settings (workflow, endWorkflow, extendWorkflow, a variant's). */
function slotted(value: unknown, out = new Set<string>(), depth = 0): Set<string> {
  if (value && typeof value === 'object' && depth < 8)
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === 'string' && v && /workflow$/i.test(k)) out.add(v)
      else slotted(v, out, depth + 1)
    }
  return out
}

interface Refs {
  roles: string[]
  named: string[]
  mentions: string[]
}
class RefMap {
  private map = new Map<string, Refs>()
  of(key: string): Refs {
    let r = this.map.get(key)
    if (!r) this.map.set(key, (r = { roles: [], named: [], mentions: [] }))
    return r
  }
  add(kind: keyof Refs, key: string | undefined, what: string): void {
    if (!key) return
    const list = this.of(key)[kind]
    if (!list.includes(what)) list.push(what)
  }
}

/** What the settings, the adopted workflows, the presets and the lab's saved workflows say about files, by file name. */
/** The model files a picture workflow's graph loads by itself (fixed in it, not given by the app): none for '' or one not adopted. */
function workflowFiles(name: string | undefined): string[] {
  if (!name || !pictures.pictureInfo(name)) return []
  return pictures.graphModels(pictures.loadPictureWorkflow(name).graph).map((m) => m.name)
}

async function fileRefs(): Promise<RefMap> {
  const refs = new RefMap()
  const settings = await getSettings()
  const c = settings.comfy
  const role = (name: string | undefined, what: string): void => refs.add('roles', name ? baseOf(name) : undefined, what)
  role(c.unet, 'Image model')
  role(c.clip, 'Text encoder of the image model')
  role(c.vae, 'VAE of the image model')
  // what the picture workflow and the reference workflow load by themselves (files fixed in their graphs)
  for (const [name, what] of [
    [c.workflow, 'Picture workflow'],
    [c.referenceWorkflow, 'Reference workflow']
  ] as const)
    for (const f of workflowFiles(name)) role(f, `${what} ${name}`)
  for (const l of c.loras ?? []) role(l.name, 'LoRA of every picture')
  // what a ruleset uses for turns of its kind (shared/rulesets.ts RulesetUses): a job like one a setting gives
  for (const r of rulesets.library().rulesets) {
    const kind = tagText(r.tags)
    role(r.uses?.model, `Image model for pictures of ${kind}`)
    for (const l of r.uses?.loras ?? []) role(l.name, `LoRA for pictures of ${kind}`)
    role(r.uses?.video?.interpolation, `Frame interpolation for videos of ${kind}`)
  }
  // what the video and sound settings name themselves (a frame interpolation model)
  for (const f of namedFiles(settings.video)) refs.add('roles', f, 'Video settings')
  for (const f of namedFiles(settings.sound)) refs.add('roles', f, 'Sound settings')

  const inSlot = slotted({ video: settings.video, sound: settings.sound })
  // a workflow a ruleset names makes videos, like one in a slot of a profile
  for (const r of rulesets.library().rulesets) if (r.uses?.video?.workflow) inSlot.add(r.uses.video.workflow)
  for (const w of await videos.listVideoWorkflows().catch(() => [])) {
    const wf = await videos.loadVideoWorkflow(w.name).catch(() => undefined)
    for (const f of namedFiles(wf?.graph)) refs.add(inSlot.has(w.name) ? 'roles' : 'named', f, inSlot.has(w.name) ? `Video workflow ${w.name}` : `adopted video workflow ${w.name} (in no slot)`)
  }
  for (const w of await sounds.listSoundWorkflows().catch(() => [])) {
    const wf = await sounds.loadSoundWorkflow(w.name).catch(() => undefined)
    for (const f of namedFiles(wf?.graph)) refs.add(inSlot.has(w.name) ? 'roles' : 'named', f, inSlot.has(w.name) ? `Sound workflow ${w.name}` : `adopted sound workflow ${w.name} (in no slot)`)
  }
  for (const p of await presets.saved().catch(() => [])) for (const f of p.files ?? []) for (const n of [f.name, f.local]) if (n) refs.add('named', baseOf(n), `preset "${p.name}"`)
  // the models the app is set up with when it is new: the ones its workflows and caption rules were written for
  const d = DEFAULT_SETTINGS.comfy
  for (const n of [d.unet, d.clip, d.vae]) if (n) refs.add('named', baseOf(n), "the app's own default")

  // what the lab saved while trying things: said, but not counted as a reason to call a file in use
  let saved: string[] = []
  try {
    saved = (await readdir(workflowsDir())).filter((n) => n.endsWith('.json'))
  } catch {
    /* none saved */
  }
  for (const n of saved) {
    try {
      for (const f of namedFiles(JSON.parse(await readFile(join(workflowsDir(), n), 'utf8')))) refs.add('mentions', f, n.slice(0, -5))
    } catch {
      /* not a workflow file */
    }
  }
  return refs
}

/** The jobs language models have, and the presets that name them, by model id ("local:<name>"). */
async function textRefs(): Promise<{ refs: RefMap; history: string[] }> {
  const refs = new RefMap()
  const settings = await getSettings()
  const config = await loadConfig()
  const o = settings.openrouter
  refs.add('roles', o.directorModel, 'Director')
  refs.add('roles', o.writerModel, 'Writer')
  refs.add('roles', o.imagePromptModel, 'Caption writer')
  refs.add('roles', config.orchestratorModel, 'Lab orchestrator')
  refs.add('roles', config.visionModel, "Lab's vision model")
  refs.add('roles', config.clerkModel, "Lab's clerk")
  for (const p of await presets.saved().catch(() => [])) for (const id of [p.text?.directorModel, p.text?.writerModel, p.text?.imagePromptModel]) refs.add('named', id, `preset "${p.name}"`)
  return { refs, history: o.modelHistory ?? [] }
}

// ---------- read in once: what was used before records began ----------

/**
 * Uses from before uses were noted, read out of the chats: the image model and the LoRAs of every
 * picture, with the date of the picture, and the local language model that wrote each reply, with
 * the date of its message. Only those names and dates are read.
 */
async function usesInChats(): Promise<{ key: string; at: number; count: number }[]> {
  const found = new Map<string, { at: number; count: number }>()
  const add = (key: string, at: number): void => {
    const f = found.get(key)
    found.set(key, { at: Math.max(f?.at ?? 0, at), count: (f?.count ?? 0) + 1 })
  }
  // at: the date of the nearest thing around that has one (a reply has none of its own: its message does)
  const walk = (v: unknown, depth: number, around: number): void => {
    if (!v || typeof v !== 'object' || depth > 14) return
    if (Array.isArray(v)) return void v.forEach((x) => walk(x, depth + 1, around))
    const o = v as { unet?: unknown; loras?: unknown; createdAt?: unknown; model?: unknown; content?: unknown }
    const at = typeof o.createdAt === 'number' ? o.createdAt : around
    if (typeof o.unet === 'string' && o.unet && typeof o.createdAt === 'number') {
      add(ledger.fileUseKey(o.unet), at)
      if (Array.isArray(o.loras)) for (const l of o.loras) if (typeof (l as { name?: unknown } | null)?.name === 'string') add(ledger.fileUseKey((l as { name: string }).name), at)
    }
    if (typeof o.model === 'string' && o.model.startsWith('local:') && typeof o.content === 'string' && at) add(ledger.textUseKey(o.model), at)
    for (const x of Object.values(v)) walk(x, depth + 1, at)
  }
  for (const summary of await listChats().catch(() => [])) walk(await getChat(summary.id).catch(() => undefined), 0, 0)
  return [...found].map(([key, f]) => ({ key, ...f }))
}

/** What ComfyUI itself ran lately, whoever asked for it (its own window included): the files of those graphs, with the time of the run. */
async function usesInComfyHistory(): Promise<void> {
  try {
    const url = (await getSettings()).comfy.url.replace(/\/+$/, '')
    const res = await fetch(`${url}/history?max_items=150`, { signal: AbortSignal.timeout(4000) })
    const history = (await res.json()) as Record<string, { prompt?: unknown[]; status?: { messages?: [string, { timestamp?: number }][] } }>
    const found: { key: string; at: number; count: number }[] = []
    for (const entry of Object.values(history)) {
      const at = entry.status?.messages?.find((m) => typeof m?.[1]?.timestamp === 'number')?.[1].timestamp
      if (!at) continue
      for (const name of namedFiles(entry.prompt?.[2])) found.push({ key: name, at, count: 0 })
    }
    if (found.length) ledger.noteEarlier(found)
  } catch {
    /* ComfyUI is not running: nothing to add */
  }
}

// ---------- the sets: which models do a job together ----------

/** What a video profile's videos are called in a set's line on what it does. */
const slotVideos = (slot: videos.VideoSlot): string => (slot === videos.STANDARD_SLOT ? 'the video of a reply' : `videos of pictures of the alternate "${slot}"`)

/**
 * The sets of the Models view (shared/resources.ts ResourceSet): for every job the app has, the
 * models that do it together, and for every adopted workflow that has no job, the models it would
 * use. A model that runs at a service is a set with nothing on the disk.
 */
async function buildSets(resources: Resource[]): Promise<ResourceSet[]> {
  const settings = await getSettings()
  const config = await loadConfig()
  const byBase = new Map<string, Resource[]>()
  for (const r of resources) if (r.kind === 'file') byBase.set(baseOf(r.name), [...(byBase.get(baseOf(r.name)) ?? []), r])
  const rank = new Map(resources.map((r) => [r.key, resourceKind(r).rank]))
  /** The models of this PC that these file names mean (main model first, then by size), and the names that mean none. */
  const partsOf = (names: Iterable<string | undefined>): { parts: string[]; missing: string[] } => {
    const parts = new Map<string, Resource>()
    const missing: string[] = []
    for (const n of new Set([...names].filter((x): x is string => !!x).map(baseOf))) {
      const hits = byBase.get(n)
      if (hits) for (const r of hits) parts.set(r.key, r)
      else missing.push(n)
    }
    return { parts: [...parts.values()].sort((a, b) => (rank.get(a.key) ?? 9) - (rank.get(b.key) ?? 9) || b.bytes - a.bytes).map((r) => r.key), missing }
  }
  const sets: ResourceSet[] = []

  // ---- the language models, each in its job
  const textJob = (id: string, area: ResourceArea, title: string, job: string, model: string | undefined): void => {
    if (!model) return
    if (isLocalModel(model)) {
      const name = model.slice('local:'.length)
      const here = resources.some((r) => r.key === textKey(name))
      sets.push({ id, area, title, jobs: [job], state: 'in use', parts: here ? [textKey(name)] : [], missing: here ? [] : [name] })
    } else if (isComfyModel(model)) sets.push({ id, area, title, jobs: [job], state: 'in use', ...partsOf([model.slice('comfy:'.length)]) })
    else sets.push({ id, area, title, jobs: [job], state: 'in use', online: { service: 'OpenRouter', model }, parts: [], missing: [] })
  }
  const o = settings.openrouter
  textJob('story:writer', 'story', 'Writer', "Writes the character's replies", o.writerModel)
  textJob('story:director', 'story', 'Director', 'Steers the story, keeps track of the scene, and decides what each picture shows', o.directorModel)
  textJob('story:captions', 'story', 'Caption writer', 'Writes the full description each picture is made from', o.imagePromptModel)
  textJob('lab:orchestrator', 'lab', 'Orchestrator', 'Runs the lab: finds, fetches and tries models for you', config.orchestratorModel)
  if (config.visionModel && config.visionModel !== 'local') textJob('lab:vision', 'lab', "The lab's eyes", 'Looks at the test pictures for the orchestrator', config.visionModel)

  // ---- pictures
  const c = settings.comfy
  const everyPicture = [c.clip, c.vae, ...(c.loras ?? []).map((l) => l.name), ...workflowFiles(c.workflow), ...(c.useReference ? workflowFiles(c.referenceWorkflow) : [])]
  sets.push({
    id: 'pictures',
    area: 'pictures',
    title: 'Pictures',
    jobs: ['Draws the picture of a reply, and the portraits of your characters'],
    state: 'in use',
    ...partsOf([c.unet, ...everyPicture])
  })
  // pictures of one kind: what the ruleset of that kind uses, a model of its own or add-ons over the standard one
  for (const r of rulesets.library().rulesets) {
    if (!r.uses?.model && !r.uses?.loras?.length) continue
    const addOns = (r.uses.loras ?? []).map((l) => l.name)
    sets.push({
      id: `pictures:${tagKey(r.tags)}`,
      area: 'pictures',
      title: `Pictures: ${r.tags.join(' + ')}`,
      // a model of its own is kept and not applied (rule isolation, slice C: a style has one picture checkpoint, nothing swaps another in by condition)
      jobs: [`Adds to the pictures of a turn tagged ${r.tags.join(' and ')}`, ...(r.uses.model ? [`Names the model ${r.uses.model}, which is kept and not applied: a style has one picture model`] : [])],
      state: addOns.length ? 'in use' : 'aside',
      about: r.about || undefined,
      ...partsOf(addOns)
    })
  }

  // ---- video: every adopted workflow, with the jobs the profiles give it
  // (a Map keeps the order things were first given in: the everyday profile's workflow comes first)
  const videoJobs = new Map<string, { jobs: string[]; extra: Set<string> }>()
  const give = (name: string, job: string, extra?: string): void => {
    if (!name) return
    const j = videoJobs.get(name) ?? { jobs: [], extra: new Set<string>() }
    if (!j.jobs.includes(job)) j.jobs.push(job)
    if (extra) j.extra.add(extra)
    videoJobs.set(name, j)
  }
  for (const slot of videos.slotsOf(videos.cleanVideoSettings(settings.video))) {
    const p = videos.profileOf(settings.video, slot)
    if (!p?.workflow) continue
    const what = slotVideos(slot)
    give(p.workflow, `Makes ${what}`, p.interpolation)
    give(p.endWorkflow, `Makes ${what} when you pick a picture for it to end on`, p.interpolation)
    give(p.extendWorkflow, `Continues ${what} past the first few seconds`, p.interpolation)
  }
  // videos of one kind: the workflow the ruleset of that kind names
  for (const r of rulesets.library().rulesets.filter(hasUses)) if (r.uses?.video?.workflow) give(r.uses.video.workflow, `Makes the videos of a turn tagged ${r.tags.join(' and ')}`, r.uses.video.interpolation)
  const inOrder = [...videoJobs.keys()]
  const adopted = (await videos.listVideoWorkflows().catch(() => [])).sort((a, b) => (inOrder.indexOf(a.name) + 1 || 99) - (inOrder.indexOf(b.name) + 1 || 99))
  for (const w of adopted) {
    const wf = await videos.loadVideoWorkflow(w.name).catch(() => undefined)
    if (!wf) continue
    const job = videoJobs.get(w.name)
    sets.push({ id: `video:${w.name}`, area: 'video', title: w.name, jobs: job?.jobs ?? [], state: job ? 'in use' : 'aside', about: w.description || undefined, ...partsOf([...namedFiles(wf.graph), ...(job?.extra ?? [])]) })
  }

  // ---- voice and sound
  const soundJob: Record<string, string> = {}
  if (settings.sound?.voice?.workflow) soundJob[settings.sound.voice.workflow] = 'Reads replies aloud, in the voice of the character'
  if (settings.sound?.video?.workflow) soundJob[settings.sound.video.workflow] = 'Gives videos their sound'
  for (const w of await sounds.listSoundWorkflows().catch(() => [])) {
    const wf = await sounds.loadSoundWorkflow(w.name).catch(() => undefined)
    if (!wf) continue
    const job = soundJob[w.name]
    sets.push({ id: `sound:${w.name}`, area: 'sound', title: w.name, jobs: job ? [job] : [], state: job ? 'in use' : 'aside', about: w.description || undefined, ...partsOf(namedFiles(wf.graph)) })
  }
  if (!settings.sound?.voice?.workflow && (await keyStatus().catch(() => undefined))?.eleven)
    sets.push({ id: 'sound:eleven', area: 'sound', title: 'Voice', jobs: ['Reads replies aloud, for characters that have a voice there'], state: 'in use', online: { service: 'ElevenLabs', model: settings.eleven.modelId }, parts: [], missing: [] })

  // the ones with a job first, in the order of the areas
  const order = (s: ResourceSet): number => (s.state === 'in use' ? 0 : 10) + RESOURCE_AREAS.indexOf(s.area)
  return sets.map((s, i) => ({ s, i })).sort((a, b) => order(a.s) - order(b.s) || a.i - b.i).map((x) => x.s)
}

// ---------- the list ----------

const statusOf = (refs: Refs | undefined, usedBefore: boolean): ResourceStatus => (refs?.roles.length ? 'active' : refs?.named.length ? 'reserve' : usedBefore ? 'dormant' : 'unreferenced')

/** A file's key, as the Models view and the lab name it. */
export const fileKey = (folder: string, name: string): string => `file:${folder}/${name.replace(/\\/g, '/')}`
export const textKey = (name: string): string => `text:${name.replace(/^local:/, '')}`

export async function build(): Promise<ResourceList> {
  const config = await loadConfig()
  const problems: string[] = []
  const resources: Resource[] = []

  // ---- files of the models folder
  if (ledger.firstTime('chats')) ledger.noteEarlier(await usesInChats())
  await usesInComfyHistory()
  if (!config.modelsDir || !existsSync(config.modelsDir)) problems.push(noModelsDir(config.modelsDir))
  const refs = await fileRefs()
  for (const f of await disk.modelFiles(config.modelsDir)) {
    const key = fileKey(f.folder, f.name)
    const r = refs.of(baseOf(f.name))
    // a graph names a file with its subfolder or without: either is this file
    const use = ledger.useOf(ledger.fileUseKey(f.name)) ?? ledger.useOf(baseOf(f.name))
    const mark = ledger.markOf(key)
    resources.push({
      key,
      kind: 'file',
      folder: f.folder,
      name: f.name,
      bytes: f.bytes,
      status: statusOf(r, !!use),
      roles: r.roles,
      named: [...r.named, ...(r.mentions.length ? [`${r.mentions.length} workflow${r.mentions.length === 1 ? '' : 's'} the lab saved (${r.mentions.slice(0, 3).join(', ')}${r.mentions.length > 3 ? ', …' : ''})`] : [])],
      lastUsed: use?.last,
      uses: use?.count || undefined,
      source: f.lab ? 'lab' : 'owner',
      from: f.lab?.from,
      downloadedAt: f.lab?.downloadedAt,
      modified: f.modified,
      mark: mark?.mark,
      note: mark?.note
    })
  }

  // ---- language models of the local server
  const { refs: jobs, history } = await textRefs()
  const inOllama = await ollama.models()
  const settings = await getSettings()
  const server = settings.local?.url?.trim() ? await local.server(true).catch(() => undefined) : undefined
  if (settings.local?.url?.trim() && !server) problems.push(`The local model server at ${settings.local.url} does not answer, so its models are not listed.`)
  const text = new Map<string, { bytes: number; byLab: boolean; loaded: boolean }>()
  for (const m of inOllama ?? []) text.set(m.name, m)
  // a server that is not Ollama says which models it has, and not how large they are
  for (const m of server?.models ?? []) if (!text.has(m.id.replace(/^local:/, ''))) text.set(m.id.replace(/^local:/, ''), { bytes: 0, byLab: false, loaded: !!m.loaded })
  const names = [...text.keys()]
  // The language models that were here when marks were introduced are kept, once. Which of them the owner tried and
  // settled on was not on record anywhere (found 2026-12-06: none was in a job, in the list of models used earlier or in
  // a preset, and the lab took them for orphans), so none is offered for deletion until the owner says which may go.
  // Only when a server answered, so that the one time is not spent on nothing. A model fetched later is not marked.
  if (names.length && ledger.firstTime('installed-text-keep'))
    for (const name of names)
      if (!ledger.markOf(textKey(name)))
        ledger.setMark(textKey(name), 'keep', 'Set by the app when marks were introduced: it was installed then, and nothing on record said which language models you had tried and wanted. Take the mark away if it may go.')
  const family = (name: string): string => ollama.baseName(name)
  for (const name of names) {
    const m = text.get(name)!
    const id = `local:${name}`
    const key = textKey(name)
    const own = jobs.of(id)
    // the same weights under another name (a context variant and its base): a job of one keeps the weights in use
    const kin = names.filter((n) => n !== name && family(n) === family(name))
    const roles = [...own.roles, ...kin.flatMap((n) => jobs.of(`local:${n}`).roles.map((r) => `Weights of ${n} (${r})`))]
    const use = ledger.useOf(ledger.textUseKey(name))
    const mark = ledger.markOf(key)
    const keptWith = mark?.mark === 'keep' ? undefined : kin.find((n) => ledger.markOf(textKey(n))?.mark === 'keep')
    const inHistory = history.includes(id)
    resources.push({
      key,
      kind: 'text',
      name,
      bytes: m.bytes,
      status: statusOf({ roles, named: own.named, mentions: [] }, !!use || inHistory),
      roles,
      named: own.named,
      lastUsed: use?.last,
      uses: use?.count || undefined,
      inHistory: inHistory || undefined,
      source: m.byLab ? 'lab' : 'owner',
      mark: mark?.mark,
      note: mark?.note,
      keptWith,
      variantOf: family(name) !== name && names.includes(family(name)) ? family(name) : undefined,
      loaded: m.loaded || undefined
    })
  }

  // ---- the drives
  const ollamaDir = disk.ollamaModelsDir()
  const places: [string, string][] = [[await disk.driveOf(config.modelsDir), "ComfyUI's models folder"]]
  if (existsSync(ollamaDir)) places.push([await disk.driveOf(ollamaDir), "Ollama's models"])
  places.push([await disk.driveOf(dataDir()), "the app's data"])
  const drives: ResourceDrive[] = (await disk.drives([config.modelsDir, ollamaDir, dataDir()])).map((d) => ({ ...d, holds: places.filter(([drive]) => drive.toLowerCase() === d.drive.toLowerCase()).map(([, what]) => what) }))

  resources.sort((a, b) => b.bytes - a.bytes)
  return { resources, sets: await buildSets(resources).catch(() => []), drives, modelsDir: config.modelsDir, recordsSince: ledger.recordsSince(), problems, at: Date.now() }
}

/** Sets the owner's mark on a model of the list, or takes it away. */
export async function mark(key: unknown, value: unknown): Promise<ResourceList> {
  const list = await build()
  const hit = list.resources.find((r) => r.key === key)
  if (!hit) throw new Error('That model is not on this PC any more.')
  const next: ResourceMark | undefined = value === 'keep' || value === 'expendable' ? value : undefined
  ledger.setMark(hit.key, next)
  return build()
}

/** What is known about one file of the models folder. */
export async function ofFile(folder: string, name: string): Promise<Resource | undefined> {
  const key = fileKey(folder, name)
  return (await build()).resources.find((r) => r.key === key)
}

/** What is known about one language model of the local server. */
export async function ofText(name: string): Promise<Resource | undefined> {
  const key = textKey(name)
  return (await build()).resources.find((r) => r.key === key)
}

/**
 * What the owner asks the lab from the Models view about a set or a single model: what it is, in
 * plain words. The orchestrator is the one who knows the models; this only words the question.
 */
export async function question(id: string): Promise<string> {
  const list = await build()
  const nameOf = (key: string): string => {
    const r = list.resources.find((x) => x.key === key)
    return r ? (r.kind === 'file' ? `${r.folder}/${r.name.replace(/\\/g, '/')}` : `local:${r.name}`) : key
  }
  const lead = 'Asked from the Models page. I know how to write prompts, but not how these models work inside. Answer briefly, in plain words and without jargon.'
  const tail = 'Only explain: change nothing, download nothing, delete nothing.'
  const set = list.sets.find((s) => s.id === id)
  if (set) {
    const what = set.online ? `${set.online.model}, which runs at ${set.online.service}` : `"${set.title}"`
    const job = set.jobs.length ? `Its job here: ${set.jobs.join('; ')}.` : 'It is set aside here, with no job now.'
    const files = set.parts.length ? ` Its files on this PC: ${set.parts.map(nameOf).join(', ')}.` : ''
    return `${lead} What is ${what}? ${job}${files} What is it good at, what is it weak at, what does it need to work, and is there anything I should watch out for? ${tail}`
  }
  const r = list.resources.find((x) => x.key === id)
  if (!r) throw new Error('That is not on the Models page any more.')
  return `${lead} What is ${nameOf(r.key)}? What is it for, and what here would stop working without it? As the app sees it: ${standing(r)} ${tail}`
}

/** One line on where a model stands, for the question the owner is asked before a delete and for the lab. */
export function standing(r: Resource): string {
  if (isKept(r)) return r.mark === 'keep' ? 'the owner marked it to be kept' : `kept with ${r.keptWith}, which the owner marked to be kept`
  const mark = r.mark === 'expendable' ? ' You marked it as one that may go.' : ''
  if (r.status === 'active') return `STILL IN USE as ${r.roles.join(', ')}: without it that stops working.${mark}`
  if (r.status === 'reserve') return `No job now, but named by ${r.named.join(', ')}.${mark}`
  const used = r.lastUsed ? `last used on ${new Date(r.lastUsed).toISOString().slice(0, 10)}` : r.inHistory ? 'in your list of models used earlier' : ''
  if (r.status === 'dormant') return `Dormant: nothing names it now, ${used || 'but it was used before'}.${mark}`
  return `Nothing the app can see names it, and no use is on record${r.named.length ? ` (only ${r.named.join(', ')})` : ''}.${mark}`
}
