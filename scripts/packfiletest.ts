/**
 * A check of a pack as a file (T-0031, T-0032, T-0033): its model files read from the graphs, the
 * file written, the library emptied, the file read back, and what happens where it meets something
 * of the same name. On a scratch data folder with made-up model files of a few KB; ComfyUI and
 * Civitai are pointed at ports nothing listens on.
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/packfiletest.ts
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as store from '../src/server/store'
import * as videos from '../src/server/video'
import * as packs from '../src/server/packs'
import * as packfile from '../src/server/packfile'
import * as pipeline from '../src/server/pipeline'
import * as rulesets from '../src/server/rulesets'
import { approvalNeeded, callTool, type Run } from '../src/lab/tools'
import { loadConfig, saveConfig } from '../src/lab/config'
import { sidecarOf } from '../src/lab/civitai'
import type { PackBundle } from '../src/shared/packs'
import type { Chat } from '../src/shared/types'

const DATA = process.env.SCENECHAT_DATA ?? ''
if (!DATA || !/scratchpad/i.test(DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}`}`)
}
const thrown = async (f: () => unknown): Promise<string> => {
  try {
    await f()
    return ''
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex').toUpperCase()

const MODELS = join(DATA, 'models')
const bytes = (seed: string, n: number): Buffer => Buffer.from(Array.from({ length: n }, (_v, i) => (seed.charCodeAt(i % seed.length) * (i + 7)) % 251))
const FILES = {
  unet: { at: ['diffusion_models', 'model-alpha.safetensors'], data: bytes('alpha', 3000) },
  clip: { at: ['text_encoders', 'enc-a.safetensors'], data: bytes('encoder', 2000) },
  vae: { at: ['vae', 'vae-a.safetensors'], data: bytes('vae', 1500) },
  lora: { at: ['loras', 'sub', 'add-on.safetensors'], data: bytes('lora', 1200) }
}
const pathOf = (f: { at: string[] }): string => join(MODELS, ...f.at)

const start = {
  '1': { class_type: 'UNETLoader', inputs: { unet_name: 'model-alpha.safetensors' } },
  '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'enc-a.safetensors' } },
  '3': { class_type: 'VAELoader', inputs: { vae_name: 'vae-a.safetensors' } },
  '4': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: 'sub\\add-on.safetensors', strength_model: 0.8 } },
  '5': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
  '6': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: '{{prompt}}' } },
  '7': { class_type: 'SaveVideo', inputs: { video: ['4', 0], fps: '{{fps}}', seed: '{{seed}}' } }
}
const end = { ...start, '8': { class_type: 'LoadImage', inputs: { image: '{{lastImage}}' } } }
const extend = {
  '1': { class_type: 'UNETLoader', inputs: { unet_name: 'model-alpha.safetensors' } },
  '2': { class_type: 'LoadVideo', inputs: { video: '{{previous}}' } },
  '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
  '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], context: '{{contextFrames}}' } }
}

const wipeLibrary = (): void => {
  for (const f of ['packs.json', 'packs-private.json', 'rulesets.json', 'rulesets-private.json']) rmSync(join(store.libraryDir(), f), { force: true })
  rmSync(join(store.libraryDir(), 'workflows'), { recursive: true, force: true })
}

async function main(): Promise<void> {
  mkdirSync(store.libraryDir(), { recursive: true })
  await saveConfig({ modelsDir: MODELS, civitaiHost: '127.0.0.1:5296' })
  for (const f of Object.values(FILES)) {
    mkdirSync(join(pathOf(f), '..'), { recursive: true })
    writeFileSync(pathOf(f), f.data)
  }
  // the VAE is a file the lab downloaded: its record says what it is and where it came from
  writeFileSync(sidecarOf(pathOf(FILES.vae)), JSON.stringify({ modelId: 22, modelName: 'A VAE', versionId: 111, versionName: 'v1', type: 'VAE', trainedWords: [], sha256: sha(FILES.vae.data), source: 'https://example.invalid', downloadedAt: new Date().toISOString() }))

  await videos.adoptVideoWorkflow({ name: 'wf-main', description: 'starts a video', graph: start })
  await videos.adoptVideoWorkflow({ name: 'wf-end', description: 'ends on a picture', graph: end })
  await videos.adoptVideoWorkflow({ name: 'wf-ext', description: 'continues a video', graph: extend })
  const base = videos.cleanVideoSettings((await store.getSettings()).video)
  const settings = await store.saveSettings({
    comfy: { ...(await store.getSettings()).comfy, url: 'http://127.0.0.1:5297' },
    video: videos.cleanVideoSettings({ ...videos.withProfile(base, 'standard', { ...videos.profileOf(base, 'standard'), workflow: 'wf-main', seconds: 6, fps: 25, frameStep: 8 }), parts: 1 })
  })
  await videos.rememberNumbers(settings.video)

  const made = await packs.create({ name: 'Alpha', workflow: 'wf-main', about: 'A made-up model.' }, 'test')
  await packs.setWorkflow(made.id, 'wf-end', 'end', 'test')
  await packs.setWorkflow(made.id, 'wf-ext', 'extend', 'test', { context: 9, overlap: 5 })
  packs.writeText(made.id, 'video.rules', 'ALPHA RULES: write one paragraph.', { origin: 'author', link: 'https://example.com/guide' }, 'test')
  packs.setFact(made.id, { about: 'sampler', says: 'LCM, 8 steps.\n- CFG 1', quote: 'Use LCM.', origin: 'author' }, 'test')
  rulesets.saveTag({ name: 'storm', about: 'A storm is on.', kind: 'conditional', when: 'There is a storm in the scene.' }, 'test')
  rulesets.createRuleset(['storm'], 'Videos in a storm', 'test')
  rulesets.writePart(['storm'], 'video', 'GENERAL STORM TEXT', false, 'test')
  rulesets.writePart(['storm'], 'video', 'ALPHA STORM TEXT', true, 'test', '', made.id)
  rulesets.writePart(['storm'], 'writer', 'WRITER STORM TEXT', false, 'test')

  // ---- T-0032: the model files, read from the graphs and from the disk
  const read = await packfile.readFiles(made.id, 'test')
  const by = (name: string): (typeof read.files)[number] | undefined => read.files.find((f) => f.name.replace(/\\/g, '/').endsWith(name))
  check('every model file the graphs load is listed, once', read.files.length === 4 && !read.unplaced.length, read.files.map((f) => `${f.folder}/${f.name}`))
  check('each in the folder it is in, a subfolder kept in its name', by('model-alpha.safetensors')?.folder === 'diffusion_models' && by('enc-a.safetensors')?.folder === 'text_encoders' && by('add-on.safetensors')?.folder === 'loras' && by('add-on.safetensors')?.name === 'sub\\add-on.safetensors')
  check('with its size and its SHA-256', by('model-alpha.safetensors')?.bytes === 3000 && by('model-alpha.safetensors')?.sha256 === sha(FILES.unet.data) && by('add-on.safetensors')?.sha256 === sha(FILES.lora.data), by('model-alpha.safetensors'))
  check('with the workflows that load it', by('model-alpha.safetensors')?.uses.join() === 'wf-main,wf-end,wf-ext' && by('add-on.safetensors')?.uses.join() === 'wf-main,wf-end', read.files.map((f) => f.uses))
  check('with a role by its folder, and required', by('vae-a.safetensors')?.role === 'VAE' && by('add-on.safetensors')?.role === 'LoRA' && !by('add-on.safetensors')?.optional)
  check('a file the lab downloaded has the place it came from; one nothing is known of has none', by('vae-a.safetensors')?.source?.site === 'civitai' && (by('vae-a.safetensors')?.source as { versionId: number }).versionId === 111 && !by('enc-a.safetensors')?.source, read.files.map((f) => f.source))
  check('all are here', read.files.every((f) => f.state === 'here' && !f.differs))

  let said = await thrown(() => packfile.correctFile(made.id, 'model-alpha.safetensors', { link: 'https://example.com/some/page' }, 'test'))
  check('a link that names no file is refused in words', /does not name a file/.test(said), said)
  await packfile.correctFile(made.id, 'diffusion_models/model-alpha.safetensors', { link: 'https://huggingface.co/someone/alpha/blob/main/model-alpha.safetensors', role: 'main model' }, 'test')
  const lora = await packfile.correctFile(made.id, 'add-on.safetensors', { optional: true, role: 'detail add-on' }, 'test')
  check('a file is put right by its name: its source, its role, optional', lora.file.optional === true && lora.file.role === 'detail add-on' && packs.get(made.id).files!.find((f) => f.folder === 'diffusion_models')?.source?.site === 'huggingface')
  said = await thrown(() => packfile.correctFile(made.id, 'nothing.safetensors', { optional: true }, 'test'))
  check('a file the pack does not list is refused, and the list is named', /lists no file "nothing.safetensors"/.test(said) && /diffusion_models\/model-alpha/.test(said), said)
  const again = await packfile.readFiles(made.id, 'test')
  check('what was put right stays when the files are read again', again.files.find((f) => f.folder === 'loras')?.optional === true && again.files.find((f) => f.folder === 'diffusion_models')?.role === 'main model' && again.files.find((f) => f.folder === 'diffusion_models')?.source?.site === 'huggingface' && !again.changed.length, again.files)

  // ---- T-0031, T-0033: the file
  const written = await packfile.writeBundle(made.id, 'test')
  const bundle = JSON.parse(readFileSync(written.path, 'utf8')) as PackBundle
  check('the file is written into the folder of pack files', written.file === 'alpha.pack.json' && existsSync(join(packfile.folder(), 'alpha.pack.json')) && bundle.format === 'scene-chat-pack-file')
  check('it carries the graph of every workflow, with its place in the pack', bundle.workflows.map((w) => `${w.name}:${w.role}:${Object.keys(w.graph ?? {}).length}`).join() === 'wf-main:main:7,wf-end:end:8,wf-ext:extend:4', bundle.workflows.map((w) => `${w.name}:${w.role}`))
  check('with its placeholders, its node classes and the numbers kept with it', bundle.workflows[0].placeholders.join() === 'image,prompt,fps,seed' && bundle.workflows[0].nodes!.includes('LoraLoaderModelOnly') && bundle.workflows[0].numbers?.fps === 25 && bundle.workflows[0].numbers?.frameStep === 8, bundle.workflows[0])
  check('what the extension needs of the part before', bundle.pack.video.extendContext === 9 && bundle.pack.video.extendOverlap === 5)
  check('the model files, with hash and source, and nothing of this PC in them', bundle.pack.files!.length === 4 && bundle.pack.files!.every((f) => f.sha256 && f.bytes && !('local' in f)) && JSON.stringify(bundle).indexOf(DATA.replace(/\\/g, '\\\\')) < 0)
  check('the video part worded for the pack, with its tag; not the general text, not the writer part', bundle.rulesets?.texts.length === 1 && bundle.rulesets.texts[0].text === 'ALPHA STORM TEXT' && bundle.rulesets.texts[0].replace === true && bundle.rulesets.tags.map((t) => t.name).join() === 'storm' && !JSON.stringify(bundle).includes('GENERAL STORM') && !JSON.stringify(bundle).includes('WRITER STORM'), bundle.rulesets)
  check('the wording and the statements', bundle.pack.wording['video.rules'].text === 'ALPHA RULES: write one paragraph.' && bundle.pack.facts[0].quote === 'Use LCM.')

  // on the PC it was written on, everything is here already: nothing comes in without a choice
  let c = await packfile.check(bundle)
  check('where the pack is here already, the check says so and asks', c.pack.state === 'here' && c.conflicts.length === 1 && /pack "replace"/.test(c.conflicts[0]) && /pack "copy"/.test(c.conflicts[0]), c.conflicts)
  said = await thrown(() => packfile.importBundle(bundle, undefined, 'test'))
  check('and bringing it in without a choice is refused, with nothing changed', /needs a choice/.test(said) && /Nothing was changed/.test(said) && packs.library().length === 1, said)
  c = await packfile.check(bundle, { pack: 'copy' })
  check('as a copy, its workflows meet the ones in the pack here: that needs a choice too', c.pack.becomes === 'alpha-2' && c.workflows.every((w) => w.state === 'in another pack') && c.conflicts.length === 1 && /workflows "rename"/.test(c.conflicts[0]), c)

  // ---- the acceptance of T-0031: the library emptied, the file read back
  wipeLibrary()
  rmSync(pathOf(FILES.lora))
  writeFileSync(pathOf(FILES.clip), bytes('another encoder', 2100)) // a file of the same name that is another file
  // a library begins with its kinds of shot (rulesets.ts withShots): those are the only rulesets there are
  check('the library is empty: no pack, no workflow, no ruleset but those of the kinds of shot it began with', packs.library().length === 0 && (await videos.listVideoWorkflows()).length === 0 && rulesets.library().rulesets.every((r) => r.changedBy === 'starter') && !rulesets.library().tags.some((t) => t.name === 'storm'))
  c = await packfile.check(bundle)
  check('the check: a new pack, three new workflows, nothing to choose', c.pack.state === 'new' && c.workflows.map((w) => w.state).join() === 'new,new,new' && !c.conflicts.length && !c.problems.length, c)
  check('the file that is gone is missing, and cannot be fetched because nothing says where it comes from', c.files.find((f) => f.folder === 'loras')?.state === 'missing' && c.files.find((f) => f.folder === 'loras')?.canFetch === false)
  check('the file of the same name that is another file is told apart by its size', c.files.find((f) => f.folder === 'text_encoders')?.differs === true && !c.files.find((f) => f.folder === 'vae')?.differs)
  check('the notes say what is missing, what differs, and that ComfyUI could not be asked for its nodes', c.notes.some((n) => /1 of its 4 model files is not on this PC \(0 required\)/.test(n)) && c.notes.some((n) => /text_encoders\/enc-a.safetensors/.test(n)) && c.notes.some((n) => /ComfyUI is not running/.test(n)), c.notes)
  check('the tag and the ruleset text would come in new', c.tags.map((t) => `${t.name}:${t.state}`).join() === 'storm:new' && c.rulesets.map((r) => r.state).join() === 'new ruleset', [c.tags, c.rulesets])
  check('the check wrote nothing', packs.library().length === 0 && (await videos.listVideoWorkflows()).length === 0)

  const came = await packfile.importBundle(readFileSync(written.path, 'utf8'), undefined, 'test')
  const pack = packs.get('alpha')
  check('the pack came in under its id, with its wording, statements and files', came.pack.id === 'alpha' && pack.wording['video.rules'].text === 'ALPHA RULES: write one paragraph.' && pack.wording['video.rules'].origin === 'author' && pack.facts[0].says === 'LCM, 8 steps.\n- CFG 1' && pack.files!.length === 4)
  check('its workflows are adopted, in their places, with what the extension needs', came.adopted.join() === 'wf-main,wf-end,wf-ext' && pack.video.workflow === 'wf-main' && pack.video.endWorkflow === 'wf-end' && pack.video.extendWorkflow === 'wf-ext' && pack.video.extendContext === 9 && pack.video.extendOverlap === 5, pack.video)
  const wf = await videos.loadVideoWorkflow('wf-main')
  check('a workflow is the graph of the file, with its numbers', JSON.stringify(wf.graph) === JSON.stringify(start) && wf.numbers?.fps === 25 && wf.numbers?.seconds === 6 && (await videos.loadVideoWorkflow('wf-ext')).continues === true)
  const lib = rulesets.library()
  const storm = lib.rulesets.find((r) => r.tags.join() === 'storm')
  check('the ruleset text is the video part worded for this pack, and nothing else of the ruleset was made up', storm?.videoFor?.alpha.text === 'ALPHA STORM TEXT' && storm.videoFor.alpha.replace === true && !storm.parts.video && !storm.parts.writer && lib.tags.find((t) => t.name === 'storm')?.when === 'There is a storm in the scene.', storm)
  check('a video of this kind made by the pack is told by it', rulesets.stack(['storm'], 'video', 'BASE', 'alpha').text.includes('ALPHA STORM TEXT') && !rulesets.stack(['storm'], 'video', 'BASE').text.includes('ALPHA STORM TEXT'))

  // a video job is built from the workflow that came in, with nothing restored by hand
  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life' })
  const chat = {
    id: store.uid(),
    characterId: char.id,
    title: 'test',
    initialScene: store.emptyScene(),
    tags: [],
    messages: [
      { id: 'user0001', role: 'user', sel: 0, createdAt: 1, swipes: [{ id: 's0', content: 'Look.', status: 'done', createdAt: 1 }] },
      { id: 'turn0001', role: 'assistant', sel: 0, createdAt: 2, swipes: [{ id: 's1', content: 'An apple.', status: 'done', createdAt: 2, image: { id: 'i1', file: 'i1.png', prompt: 'An apple.', negative: '', seed: 1, width: 512, height: 512, status: 'done' } }] }
    ],
    createdAt: 1,
    updatedAt: 2
  } as unknown as Chat
  mkdirSync(store.chatDir(chat.id), { recursive: true })
  writeFileSync(join(store.chatDir(chat.id), 'i1.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
  await store.saveChat(chat)
  const built = await pipeline.videoJobFor(chat.id, 'turn0001', { prompts: ['the apple rolls'], tags: [], line: '' })
  const toldBy = (built.rulesets as { toldAs?: { pack?: string } } | undefined)?.toldAs
  check('a video job is built from the workflow that came in, and is told as the pack', built.job.workflow === 'wf-main' && built.job.fps === 25 && String(toldBy?.pack).startsWith('alpha '), { workflow: built.job.workflow, fps: built.job.fps, toldBy })

  // ---- reading the files again on this PC: what is here now is what is described
  const here = await packfile.readFiles('alpha', 'test')
  check('read again here: the missing file keeps what the file said of it; the other file of the same name is named as changed and loses its old source', here.files.find((f) => f.folder === 'loras')?.sha256 === sha(FILES.lora.data) && here.files.find((f) => f.folder === 'loras')?.state === 'missing' && here.changed.join() === 'enc-a.safetensors' && here.files.find((f) => f.folder === 'text_encoders')?.bytes === 2100, { changed: here.changed, files: here.files.map((f) => [f.name, f.bytes, f.state]) })

  // ---- the same file once more: everything is here, and each meeting needs its choice
  c = await packfile.check(bundle, { pack: 'replace' })
  check('over the pack that is here, the same workflows are the same and nothing else is asked', c.workflows.map((w) => w.state).join() === 'same,same,same' && !c.conflicts.length && c.rulesets[0].state === 'same', c)
  await videos.adoptVideoWorkflow({ name: 'wf-end', description: 'changed here', graph: { ...end, '4': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: 'sub\\add-on.safetensors', strength_model: 0.3 } } } })
  rulesets.saveTag({ name: 'storm', when: 'Rain only.' }, 'test')
  c = await packfile.check(bundle, { pack: 'replace' })
  check('a workflow changed here and a tag redefined here are each named with their choices', c.workflows[1].state === 'differs' && c.tags[0].state === 'differs' && c.conflicts.length === 2 && /workflows "mine"/.test(c.conflicts.join(' ')) && /tags "skip"/.test(c.conflicts.join(' ')), c.conflicts)
  said = await thrown(() => packfile.importBundle(bundle, { pack: 'replace' }, 'test'))
  check('without them nothing comes in', /needs a choice/.test(said) && (await videos.loadVideoWorkflow('wf-end')).description === 'changed here', said)

  const copy = await packfile.importBundle(bundle, { pack: 'copy', workflows: 'rename', tags: 'skip' }, 'test')
  check('as a copy with renamed workflows: a second pack, its own workflows, the first untouched', copy.pack.id === 'alpha-2' && copy.pack.name === 'Alpha (copy)' && copy.pack.video.workflow === 'wf-main-2' && copy.pack.video.endWorkflow === 'wf-end-2' && copy.pack.video.extendWorkflow === 'wf-ext-2' && packs.get('alpha').video.endWorkflow === 'wf-end' && (await videos.loadVideoWorkflow('wf-end')).description === 'changed here' && JSON.stringify((await videos.loadVideoWorkflow('wf-end-2')).graph) === JSON.stringify(end), copy.pack.video)
  check('its files name the workflows as they are called here', copy.pack.files!.find((f) => f.folder === 'loras')?.uses.join() === 'wf-main-2,wf-end-2')
  check('tags "skip": the text of the tag that means something else here stayed out', copy.check.rulesets[0].state === 'left out' && !rulesets.library().rulesets.find((r) => r.tags.join() === 'storm')?.videoFor?.['alpha-2'] && rulesets.library().tags.find((t) => t.name === 'storm')?.when === 'Rain only.')

  const over = await packfile.importBundle(bundle, { pack: 'replace', workflows: 'mine', tags: 'mine' }, 'test')
  check('workflows "mine": the pack is replaced and the workflow that is here stays as it is', over.pack.id === 'alpha' && over.adopted.length === 0 && (await videos.loadVideoWorkflow('wf-end')).description === 'changed here')
  const over2 = await packfile.importBundle(bundle, { pack: 'replace', workflows: 'replace', tags: 'mine' }, 'test')
  check('workflows "replace": the graph of the file stands in place of the one here', over2.adopted.join() === 'wf-end' && JSON.stringify((await videos.loadVideoWorkflow('wf-end')).graph) === JSON.stringify(end))
  check('tags "mine": the text came in under the tag as it is here, and the general wording of the ruleset is still not the file\'s', rulesets.library().rulesets.find((r) => r.tags.join() === 'storm')?.videoFor?.alpha.text === 'ALPHA STORM TEXT' && rulesets.library().tags.find((t) => t.name === 'storm')?.when === 'Rain only.')

  // ---- all or nothing
  const before = { packs: packs.library().length, workflows: (await videos.listVideoWorkflows()).map((w) => w.name).join(), rulesets: JSON.stringify(rulesets.library()) }
  const same = async (): Promise<boolean> => packs.library().length === before.packs && (await videos.listVideoWorkflows()).map((w) => w.name).join() === before.workflows && JSON.stringify(rulesets.library()) === before.rulesets
  const other = (change: (b: PackBundle) => void): PackBundle => {
    const b = structuredClone(bundle)
    b.pack.id = 'beta'
    b.pack.name = 'Beta'
    b.workflows = b.workflows.map((w) => ({ ...w, name: w.name.replace('wf-', 'beta-') }))
    b.pack.video = { ...b.pack.video, workflow: 'beta-main', endWorkflow: 'beta-end', extendWorkflow: 'beta-ext' }
    change(b)
    return b
  }
  said = await thrown(() => packfile.importBundle(other((b) => ((b.workflows[2].graph as Record<string, unknown>)['9'] = { class_type: 'X', inputs: { a: '{{nonsense}}' } })), undefined, 'test'))
  check('one workflow the app cannot run: the file is refused whole, and the two good ones were not adopted', /"beta-ext" of the file cannot be run/.test(said) && (await same()), said)
  said = await thrown(() => packfile.importBundle(other((b) => (b.workflows[1].graph = start)), undefined, 'test'))
  check('a workflow that does not fit its place in the pack is refused', /"beta-end" does not fit its place/.test(said) && (await same()), said)
  said = await thrown(() => packfile.importBundle(other((b) => delete b.workflows[0].graph), undefined, 'test'))
  check('a workflow named without its graph that is not adopted here is refused in words', /"beta-main" without its graph/.test(said) && (await same()), said)
  said = await thrown(() => packfile.importBundle(other((b) => (b.rulesets!.texts[0].tags = ['fog'])), undefined, 'test'))
  check('a ruleset text of a tag that nobody defines is refused, and nothing of the file came in', /"fog", which is not a tag here/.test(said) && (await same()), said)
  const taken = await videos.adoptTogether([
    { name: 'wf-end', description: 'tried', graph: start },
    { name: 'gamma-new', description: 'tried', graph: start }
  ])
  await taken.undo()
  check('workflows that came in together go out together: the replaced one is back, the new one is gone', (await videos.loadVideoWorkflow('wf-end')).description !== 'tried' && JSON.stringify((await videos.loadVideoWorkflow('wf-end')).graph) === JSON.stringify(end) && (await same()))
  const good = await packfile.importBundle(other(() => undefined), { tags: 'mine' }, 'test')
  check('the same file with nothing wrong in it comes in beside the others', good.pack.id === 'beta' && packs.library().length === before.packs + 1 && Object.keys(rulesets.library().rulesets.find((r) => r.tags.join() === 'storm')!.videoFor!).sort().join() === 'alpha,beta')

  // ---- what is not a pack file, and a pack without graphs
  said = await thrown(() => packfile.check({ format: 'scene-chat-preset', version: 1 }))
  check('a preset is not a pack file, and is told so', /not a pack file/.test(said) && /preset/.test(said), said)
  said = await thrown(() => packfile.check('{ not json'))
  check('what is not JSON is told so', /could not be read as JSON/.test(said), said)
  said = await thrown(() => packfile.check({ ...bundle, version: 99 }))
  check('a file of a newer version is told so', /newer version/.test(said), said)
  await videos.adoptVideoWorkflow({ name: 'loose-one', description: 'in no pack', graph: start })
  const bare = { ...structuredClone(bundle.pack), id: 'delta', name: 'Delta', video: { workflow: 'loose-one' } }
  c = await packfile.check(bare)
  check('a pack as the library keeps it, without graphs, is read: its workflow has to be adopted here', c.pack.state === 'new' && c.workflows[0].state === 'not in the file' && !c.problems.length, c)
  check('and comes in around the workflow that is here', (await packfile.importBundle(bare, undefined, 'test')).pack.video.workflow === 'loose-one' && packs.ofWorkflow('loose-one')?.id === 'delta')
  c = await packfile.check({ ...bare, id: 'epsilon', video: { workflow: 'nowhere' } })
  check('one whose workflow is not here is refused in words', c.problems.some((p) => /"nowhere" without its graph/.test(p)), c.problems)
  const dirty = structuredClone(bundle)
  dirty.pack.id = 'zeta'
  dirty.pack.files = [
    { folder: 'loras', name: '..\\..\\outside.safetensors', uses: [] },
    { folder: 'loras', name: 'fine.safetensors', uses: [], source: { site: 'elsewhere', url: 'https://example.com/x' } as never },
    { folder: 'somewhere' as never, name: 'x.safetensors', uses: [] }
  ]
  c = await packfile.check(dirty, { workflows: 'rename' })
  check('a file name that leads out of the models folder, a folder that is none, and a source that is neither site are left out', c.files.length === 1 && c.files[0].name === 'fine.safetensors' && c.files[0].source === undefined && c.files[0].canFetch === false, c.files)

  // ---- the lab's tools
  const run = { id: 'test-run', dir: join(DATA, 'lab-run'), config: await loadConfig(), model: 'test', signal: new AbortController().signal, images: new Map(), renders: 0 } as unknown as Run
  const call = async (name: string, args: Record<string, unknown>, approved = false): Promise<Record<string, unknown>> => {
    try {
      return (await callTool(name, JSON.stringify(args), run, approved)) as Record<string, unknown>
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  const refused = (r: Record<string, unknown>): string => String(r.threw ?? r.error ?? '')
  let r = await call('pack_files', {})
  check('pack_files without its pack is refused in words', /The pack did not arrive/.test(refused(r)), r)
  r = await call('pack_files', { pack: 'alpha' })
  check('pack_files reads and shows the list', Array.isArray(r.files) && (r.files as unknown[]).length === 4 && r.here === 3 && /loras\/sub/.test(String((r.missing as string[])[0])), r)
  r = await call('pack_file', { pack: 'alpha', file: 'vae-a.safetensors' })
  check('pack_file with nothing to put right is refused in words', /Nothing to put right arrived/.test(refused(r)), r)
  r = await call('pack_file', { pack: 'alpha', link: 'https://civitai.com/models/5?modelVersionId=77' })
  check('pack_file without its file is refused in words', /Say which file of which pack/.test(refused(r)), r)
  r = await call('pack_file', { pack: 'alpha', file: 'loras/sub\\add-on.safetensors', link: 'https://civitai.com/models/5?modelVersionId=77' })
  check('pack_file records a link', /modelVersionId=77/.test(String((r.now as { from?: string })?.from)) && /pack_fetch/.test(String((r.now as { canBeFetched?: string })?.canBeFetched)), r)
  r = await call('pack_fetch', { pack: 'alpha' })
  check('pack_fetch in a run that ends with its answer starts nothing', /Nothing was started/.test(refused(r)), r)
  r = await call('pack_export', { pack: 'alpha' })
  check('pack_export writes the file and says what it holds and what cannot be fetched', r.file === 'alpha.pack.json' && (r.holds as { modelFiles: number }).modelFiles === 4 && !!r.cannotBeFetchedByWhoeverGetsIt, r)
  r = await call('pack_file_check', {})
  check('pack_file_check without a file lists the files there are', (r.packFiles as string[]).join() === 'alpha.pack.json', r)
  r = await call('pack_file_check', { file: '..\\..\\library\\packs.json' })
  check('a file outside the folder of pack files is refused', /There is no pack file/.test(refused(r)), r)
  r = await call('pack_file_check', { file: 'alpha.pack.json' })
  check('pack_file_check gives the account and says nothing was changed', r.canComeIn === false && Array.isArray(r.needsAChoice) && r.nothingWasChanged === true && typeof r.readAs === 'string', r)
  r = await call('pack_import', {})
  check('pack_import without its file is refused in words', /The file did not arrive/.test(refused(r)), r)
  r = await call('pack_import', { file: 'alpha.pack.json', pack: 'replace' })
  check('pack_import does not replace: that is the tool that asks the owner', /pack_import only adds/.test(refused(r)), r)
  r = await call('pack_import_over', { file: 'alpha.pack.json', reason: 'a newer version' })
  check('pack_import_over does not run without the owner\'s yes', /runs only after they have said yes/.test(refused(r)), r)
  const asked = await approvalNeeded('pack_import_over', JSON.stringify({ file: 'alpha.pack.json', reason: 'a newer version' }), run)
  check('and the owner is asked what would be replaced, with the reason', 'question' in asked && /replaces the model pack "Alpha"/.test(asked.question) && /a newer version/.test(asked.question), asked)
  r = await call('pack_import_over', { file: 'alpha.pack.json', reason: 'a newer version' }, true)
  check('with the yes it comes in over the pack', r.cameIn === 'alpha' && r.canComeIn === true, r)
  r = await call('pack_import', { file: 'alpha.pack.json', pack: 'copy', workflows: 'rename', tags: 'mine' })
  check('pack_import with its choices brings a copy in', typeof r.cameIn === 'string' && String(r.cameIn).startsWith('alpha-') && /pack_use/.test(String(r.next)), r)
  check('no file of the library was left half-written', !readdirSync(store.libraryDir()).some((n) => n.endsWith('.tmp')))

  console.log(failed ? `\n${failed} FAILED` : '\nall passed')
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
