/**
 * A check of styles, slice 2 (docs/styles.md): pictures from any model. On a scratch data folder with
 * made-up text models, a made-up ComfyUI and made-up graphs of a made-up second family, with made-up,
 * harmless chats.
 * What it is for: a picture workflow is adopted, checked and kept apart from the video workflows; its
 * placeholders are filled and its slot for add-ons is copied once per add-on or left out; with no
 * picture workflow set up no picture is made (pictures.NO_WORKFLOW); a reference workflow ({{reference}},
 * {{reference2}}) makes the pictures built on reference pictures, the second reference left out of its
 * graph when only one is given, and each kind of workflow is refused where the other belongs; the
 * values that belong to a workflow are kept with it when another is picked and come back with it; a
 * style can name a picture workflow, and a chat in it is made with that workflow and its kept values
 * while a chat in the default style beside it is made with the default's; a card's pictures are made
 * in the card's default style, its turned views with the reference workflow; a ruleset's model and
 * add-ons per picture pack; a chat drops what the workflow cannot take and records it, the lab refuses
 * it; picture packs; the lab's set_app_settings (workflow, referenceWorkflow), render,
 * chat_replay_with, trial and trial_adopt with a picture workflow, one with {{reference}} standing in
 * for the reference workflow; the audit API lists them. The default style is made with a made-up
 * picture workflow (scripts/picturefixtures.ts).
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/pictureworkflowtest.ts
 */
import { createServer, type Server } from 'node:http'
import { NEGATIVE_FLOOR } from '../src/server/floors'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Chat, Settings, Swipe } from '../src/shared/types'
import { adoptPictureFixtures, fixtureComfy, PICTURE_FIXTURE, REFERENCE_FIXTURE, referenceFixtureGraph } from './picturefixtures'

const data = process.env.SCENECHAT_DATA
if (!data || !/scratchpad/i.test(data)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA, a path with "scratchpad" in it).')
if (existsSync(data) && readdirSync(data).length) throw new Error('SCENECHAT_DATA has something in it already: give an empty folder.')

let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)?.slice(0, 1600)}`}`)
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

let lastAsked = Date.now()
type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>
const graphs: Graph[] = []
const comfy = createServer((req, res) => {
  lastAsked = Date.now()
  const url = new URL(req.url ?? '/', 'http://x')
  const json = (v: unknown): void => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(v))
  }
  const chunks: Buffer[] = []
  req.on('data', (d: Buffer) => chunks.push(d))
  req.on('end', () => {
    if (url.pathname === '/system_stats') return json({ devices: [{ name: 'test', vram_free: 1, vram_total: 2 }], system: { argv: [] } })
    if (url.pathname === '/queue') return json({ queue_running: [], queue_pending: [] })
    if (url.pathname.startsWith('/object_info/')) {
      const node = url.pathname.split('/')[2]
      const lists: Record<string, Record<string, unknown>> = {
        UNETLoader: { unet_name: [['model-a.safetensors', 'model-b.safetensors', 'model-c.safetensors', 'family-one.safetensors', 'family-two.safetensors'], {}] },
        CheckpointLoaderSimple: { ckpt_name: [['family-one.safetensors', 'family-two.safetensors', 'fixed-one.safetensors'], {}] },
        CLIPLoader: { clip_name: [['clip.safetensors', 'family-clip.safetensors'], {}] },
        VAELoader: { vae_name: [['vae.safetensors', 'family-vae.safetensors'], {}] },
        LoraLoader: { lora_name: [['addon-a.safetensors', 'addon-b.safetensors'], {}] },
        KSampler: { sampler_name: [['euler', 'heun'], {}], scheduler: [['simple', 'karras'], {}] }
      }
      return json(lists[node] ? { [node]: { input: { required: lists[node] } } } : {})
    }
    if (url.pathname === '/internal/logs/raw') return json({ entries: [] })
    if (url.pathname === '/upload/image') return json({ name: `upload-${graphs.length}.png`, subfolder: '' })
    if (url.pathname === '/prompt' && req.method === 'POST') {
      graphs.push((JSON.parse(Buffer.concat(chunks).toString('utf8')) as { prompt: Graph }).prompt)
      return json({ prompt_id: `p${graphs.length}` })
    }
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.split('/')[2]
      return json({ [id]: { status: { completed: true, status_str: 'success' }, outputs: { '9': { images: [{ filename: `${id}.png`, subfolder: '', type: 'temp' }] } } } })
    }
    if (url.pathname === '/view') {
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(PNG)
    }
    res.writeHead(404)
    res.end()
  })
})

const JOBS: [RegExp, string][] = [
  [/You are the DIRECTOR/, 'director'],
  [/You write the image caption/, 'caption'],
  [/immersive roleplay/, 'writer']
]
const model = createServer((req, res) => {
  lastAsked = Date.now()
  const url = new URL(req.url ?? '/', 'http://x')
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const json = (v: unknown): void => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(v))
    }
    if (url.pathname.endsWith('/models'))
      return json({ data: ['fake/writer', 'fake/director', 'fake/caption'].map((id) => ({ id, name: id, context_length: 200000, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: [], pricing: { prompt: '0', completion: '0' } })) })
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404)
      return res.end()
    }
    const asked = JSON.parse(body) as { stream?: boolean; messages: { role: string; content: unknown }[] }
    const say = (content: string): void => {
      if (asked.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ provider: 'Made-up', choices: [{ delta: { content } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } })}\n\n`)
        return void res.end('data: [DONE]\n\n')
      }
      json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } })
    }
    const system = asked.messages.filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
    const job = JOBS.find(([re]) => re.test(system))?.[1] ?? 'other'
    if (job === 'writer') return say('The apple rolls slowly toward the white cup.')
    if (job === 'director')
      return say(
        JSON.stringify({
          analysis: 'The apple moved.',
          scene: { location: 'a kitchen', time: 'noon', present: 'nobody', mood: 'calm', description: 'A wooden table.' },
          scene_changed: false,
          look: '',
          look_changed: false,
          outfit: [],
          memory: [],
          beat: 'The apple rolls.',
          guidance: '',
          image: { generate: true, aspect: 'square', character: 'absent', figures: [], prompt: 'A red apple beside a white cup on a wooden table.', motion: 'The apple rolls to the cup.', shots: 'take' }
        })
      )
    if (job === 'caption') {
      captionOpenings.push(system.slice(0, 200))
      return say('Caption: a red apple beside a white cup on a wooden table.')
    }
    return say('A plain still life of a pear on a plate.')
  })
})

const listen = (s: Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)))
const nodesOf = (g: Graph, type: string): Graph[string][] => Object.values(g).filter((n) => n.class_type === type)
/** The model file a graph loads: its single-file loader's, else its UNETLoader's. */
const modelOf = (g: Graph): string => String(nodesOf(g, 'CheckpointLoaderSimple')[0]?.inputs.ckpt_name ?? nodesOf(g, 'UNETLoader')[0]?.inputs.unet_name ?? '')
/** Made with the made-up picture workflow of the default style (or its reference workflow): the only graphs here that load a UNETLoader. */
const isFixture = (g: Graph): boolean => nodesOf(g, 'UNETLoader').length > 0

/** How each caption prompt the stand-in model was sent opens: the sentence that says which model the caption is for. */
const captionOpenings: string[] = []

/** A made-up second family: one file holds model, text encoder and VAE; two text encodes; an empty latent; a sampler; a decode; a save. Every value the app gives, and the slot for add-ons. */
const familyGraph = (): Graph => ({
  '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '{{model}}' } },
  '2': { class_type: 'LoraLoader', inputs: { model: ['1', 0], clip: ['1', 1], lora_name: '{{lora}}', strength_model: '{{loraStrength}}', strength_clip: '{{loraStrength}}' } },
  '3': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 1], text: '{{prompt}}' } },
  '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 1], text: '{{negative}}' } },
  '5': { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}', batch_size: 1 } },
  '6': { class_type: 'KSampler', inputs: { model: ['2', 0], positive: ['3', 0], negative: ['4', 0], latent_image: ['5', 0], seed: '{{seed}}', steps: '{{steps}}', cfg: '{{cfg}}', sampler_name: '{{sampler}}', scheduler: '{{scheduler}}', denoise: 1 } },
  '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['1', 2] } },
  '9': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: 'made' } }
})
/** The same family with its model, steps and sampler fixed in the graph, and no slot for add-ons. */
const fixedGraph = (): Graph => ({
  '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'fixed-one.safetensors' } },
  '3': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: '{{prompt}}' } },
  '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: '{{negative}}' } },
  '5': { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}', batch_size: 1 } },
  '6': { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['3', 0], negative: ['4', 0], latent_image: ['5', 0], seed: '{{seed}}', steps: 8, cfg: 2, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
  '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['1', 2] } },
  '9': { class_type: 'PreviewImage', inputs: { images: ['7', 0] } }
})

async function main(): Promise<void> {
  const comfyPort = await listen(comfy)
  const modelPort = await listen(model)
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  const store = await import('../src/server/store')
  const pictures = await import('../src/server/pictures')
  const records = await import('../src/server/picturerecords')
  const comfyApi = await import('../src/server/comfy')
  const videos = await import('../src/server/video')
  const pipeline = await import('../src/server/pipeline')
  const notify = await import('../src/server/notify')
  const rulesets = await import('../src/server/rulesets')
  const packs = await import('../src/server/packs')
  const styles = await import('../src/server/styles')
  const audit = await import('../src/server/audit')
  const { withStyle } = await import('../src/server/stylescope')
  const { withTrialInputs } = await import('../src/server/trialinputs')
  const labGraphs = await import('../src/lab/graph')
  const { callTool } = await import('../src/lab/tools')
  const { loadConfig } = await import('../src/lab/config')
  type Run = import('../src/lab/tools').Run

  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  const refuses = (f: () => unknown, re: RegExp): string => {
    try {
      f()
    } catch (e) {
      return re.test((e as Error).message) ? '' : (e as Error).message
    }
    return 'not refused'
  }
  // with no picture workflow set up nothing is made: checked before the default style gets the made-up one
  const unset = { ...first, comfy: { ...first.comfy, url: `http://127.0.0.1:${comfyPort}` } }
  check('a new library has no picture workflow and no reference workflow', !first.comfy.workflow && !first.comfy.referenceWorkflow && !pictures.referencesOn(first) && !pictures.takesReferences(first), first.comfy)
  const noneWhy = await comfyApi.render(unset, { prompt: 'a pear', negative: '', width: 512, height: 512, seed: 1 }, () => {}).then(() => 'made', (e: Error) => e.message)
  check('with none set up a picture is refused with NO_WORKFLOW, before anything is sent', noneWhy === pictures.NO_WORKFLOW && graphs.length === 0, noneWhy)
  check('and a picture built on a reference picture says no reference workflow is set up', refuses(() => comfyApi.renderGraph(unset, { prompt: 'a pear', negative: '', width: 512, height: 512, seed: 1, references: ['x.png'] }), /no reference workflow is set up/) === '')
  check('keys and labels made before a job is whole do not throw', comfyApi.imageKey(unset, { width: 512, height: 512 }) === 'image:none:512x512' && comfyApi.modelsOf(unset, { prompt: '', negative: '', width: 512, height: 512, seed: 1 }).length === 0 && Object.keys(comfyApi.samplingOf(unset, { prompt: '', negative: '', width: 512, height: 512, seed: 1 })).length === 0)
  adoptPictureFixtures(pictures, { reference: true })
  await store.saveSettings({
    comfy: { ...first.comfy, url: `http://127.0.0.1:${comfyPort}`, ...fixtureComfy({ reference: true }), unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors', useReference: true, loras: [], livePreview: false },
    openrouter: { ...first.openrouter, writerModel: 'fake/writer', directorModel: 'fake/director', imagePromptModel: 'fake/caption', modelHistory: ['fake/writer', 'fake/director', 'fake/caption'] }
  })
  const settingsFile = join(store.libraryDir(), 'settings.json')
  packs.ensurePictures('test')

  // ---- 1. adopting: what a picture workflow must be
  const base = familyGraph()
  check('a graph without {{prompt}} is refused', refuses(() => pictures.adoptPictureWorkflow({ name: 'no-prompt', description: '', graph: { ...base, '3': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 1], text: 'fixed words' } } } }), /needs the placeholder "\{\{prompt\}\}"/) === '')
  check('an unknown placeholder is refused, naming it', refuses(() => pictures.adoptPictureWorkflow({ name: 'odd-value', description: '', graph: { ...base, '5': { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}', batch_size: '{{batch}}' } } } }), /no value for: batch/) === '')
  const noSave: Graph = { ...base }
  delete noSave['9']
  check('a graph that saves no picture is refused', refuses(() => pictures.adoptPictureWorkflow({ name: 'no-save', description: '', graph: noSave }), /saves or previews its picture/) === '')
  check('two slots for add-ons are refused', refuses(() => pictures.adoptPictureWorkflow({ name: 'two-slots', description: '', graph: { ...base, '8': { class_type: 'LoraLoader', inputs: { model: ['1', 0], clip: ['1', 1], lora_name: '{{lora}}' } } } }), /in one input of one node/) === '')
  check('a strength outside the slot is refused', refuses(() => pictures.adoptPictureWorkflow({ name: 'stray-strength', description: '', graph: { ...base, '6': { ...base['6'], inputs: { ...base['6'].inputs, denoise: '{{loraStrength}}' } } } }), /not the slot for add-ons/) === '')
  check('a reader of an output of the slot that a graph without add-ons could not give is refused', refuses(() => pictures.adoptPictureWorkflow({ name: 'reads-past', description: '', graph: { ...base, '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['2', 2] } } } }), /reads output 2 of the slot/) === '')
  check('{{reference}} anywhere but the image input of a LoadImage node is refused', refuses(() => pictures.adoptPictureWorkflow({ name: 'odd-reference', description: '', graph: { ...base, '20': { class_type: 'VAEEncode', inputs: { pixels: '{{reference}}' } } } }), /image input of a LoadImage node/) === '')
  check('{{reference2}} without {{reference}} is refused', refuses(() => pictures.adoptPictureWorkflow({ name: 'second-only', description: '', graph: { ...base, '21': { class_type: 'LoadImage', inputs: { image: '{{reference2}}' } } } }), /needs "\{\{reference\}\}" for the first/) === '')
  const refInfo = pictures.pictureInfo(REFERENCE_FIXTURE)
  check('a workflow with {{reference}} is listed as a reference workflow, one without is not', refInfo?.reference === true && !pictures.pictureInfo(PICTURE_FIXTURE)?.reference, refInfo)
  const family = pictures.adoptPictureWorkflow({ name: 'family-x', description: 'a made-up family', graph: familyGraph() })
  const fixed = pictures.adoptPictureWorkflow({ name: 'fixed-x', description: 'the same, fixed', graph: fixedGraph() })
  check('a picture workflow is adopted, with what it takes', family.takesModel && family.addOns && family.placeholders.includes('loraStrength') && !fixed.takesModel && !fixed.addOns && fixed.model === 'fixed-one.safetensors', { family, fixed })
  check('it is kept apart from the video workflows', existsSync(join(store.libraryDir(), 'picture-workflows', 'family-x.json')) && !existsSync(join(store.libraryDir(), 'workflows', 'family-x.json')) && !(await videos.listVideoWorkflows()).some((w) => w.name === 'family-x'))
  check('it is listed', JSON.stringify(pictures.listPictureWorkflows().map((w) => w.name)) === JSON.stringify(['family-x', 'fixed-x', PICTURE_FIXTURE, REFERENCE_FIXTURE]), pictures.listPictureWorkflows().map((w) => w.name))
  let threw = ''
  try {
    await videos.adoptVideoWorkflow({ name: 'family-x', description: '', graph: { '1': { class_type: 'LoadImage', inputs: { image: '{{image}}' } }, '2': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } }, '3': { class_type: 'SaveVideo', inputs: { video: ['1', 0] } } } })
  } catch (e) {
    threw = (e as Error).message
  }
  check('a video workflow cannot take a picture workflow\'s name', /picture workflow/.test(threw), threw)

  // ---- 2. the graph a job runs: placeholders filled, the slot copied or left out
  const s0 = await store.getSettings()
  const job = { prompt: 'a pear', negative: 'blur', width: 512, height: 768, seed: 42, unet: 'family-one.safetensors', loras: [] as { name: string; strength: number }[] }
  const on = { ...s0, comfy: { ...s0.comfy, workflow: 'family-x', clip: 'family-clip.safetensors', vae: 'family-vae.safetensors' } }
  const g0 = pictures.pictureGraph(on, job, 'family-x')
  check('no add-on: the slot is left out and what read it reads what it read', !g0['2'] && JSON.stringify(g0['3'].inputs.clip) === '["1",1]' && JSON.stringify(g0['6'].inputs.model) === '["1",0]', g0)
  check('the placeholders are filled with the job\'s values', g0['1'].inputs.ckpt_name === 'family-one.safetensors' && g0['3'].inputs.text === 'a pear' && g0['4'].inputs.text === `blur, ${NEGATIVE_FLOOR}` && g0['5'].inputs.width === 512 && g0['6'].inputs.seed === 42 && g0['6'].inputs.steps === s0.comfy.steps && g0['6'].inputs.sampler_name === s0.comfy.sampler)
  const g2 = pictures.pictureGraph(on, { ...job, loras: [{ name: 'addon-a.safetensors', strength: 0.7 }, { name: 'addon-b.safetensors', strength: 0.4 }] }, 'family-x')
  const loaders = nodesOf(g2, 'LoraLoader')
  const second = Object.entries(g2).find(([id, n]) => n.class_type === 'LoraLoader' && id !== '2')
  check('two add-ons: the slot copied twice and chained in order, readers on the last', loaders.length === 2 && g2['2'].inputs.lora_name === 'addon-a.safetensors' && g2['2'].inputs.strength_model === 0.7 && second?.[1].inputs.lora_name === 'addon-b.safetensors' && second?.[1].inputs.strength_clip === 0.4 && JSON.stringify(second?.[1].inputs.model) === '["2",0]' && JSON.stringify(g2['6'].inputs.model) === JSON.stringify([second?.[0], 0]) && JSON.stringify(g2['3'].inputs.clip) === JSON.stringify([second?.[0], 1]), g2)
  check('the graph a job runs on a workflow without a slot, asked for add-ons, is refused in words', refuses(() => pictures.pictureGraph({ ...on, comfy: { ...on.comfy, workflow: 'fixed-x' } }, { ...job, loras: [{ name: 'addon-a.safetensors', strength: 1 }] }, 'fixed-x'), /no slot for add-ons/) === '')
  check('a reference picture is refused in words', refuses(() => pictures.pictureGraph(on, { ...job, references: ['x.png'] }, 'family-x'), /takes no reference picture/) === '')
  check('{{model}} with no model file set is refused in words', refuses(() => pictures.pictureGraph({ ...on, comfy: { ...on.comfy, unet: '' } }, { ...job, unet: '' }, 'family-x'), /diffusion model file/) === '')
  check('comfy.ts runs the adopted workflow the settings name', isFixture(comfyApi.renderGraph(s0, job) as Graph) && modelOf(comfyApi.renderGraph(on, job) as Graph) === 'family-one.safetensors' && !isFixture(comfyApi.renderGraph(on, job) as Graph))
  check('and refuses with NO_WORKFLOW when they name none', refuses(() => comfyApi.renderGraph({ ...s0, comfy: { ...s0.comfy, workflow: '' } }, job), /No picture workflow is set up yet/) === '')
  check('a job that names a workflow runs that one', modelOf(comfyApi.renderGraph(s0, { ...job, workflow: 'fixed-x' }) as Graph) === 'fixed-one.safetensors')
  check('what the sampler runs with and what files it loads are read from the graph', comfyApi.samplingOf({ ...on, comfy: { ...on.comfy, workflow: 'fixed-x' } }, job).steps === 8 && comfyApi.modelsOf({ ...on, comfy: { ...on.comfy, workflow: 'fixed-x' } }, job).some((m) => m.kind === 'checkpoint' && m.name === 'fixed-one.safetensors'))
  check('the time kept of a render names the workflow', /^image:workflow:fixed-x:fixed-one\.safetensors:512x768:8$/.test(comfyApi.imageKey({ ...on, comfy: { ...on.comfy, workflow: 'fixed-x' } }, job)), comfyApi.imageKey({ ...on, comfy: { ...on.comfy, workflow: 'fixed-x' } }, job))
  // references: the reference workflow makes the pictures built on them
  const noRef = { ...s0, comfy: { ...s0.comfy, referenceWorkflow: '' } }
  check('references are on when Settings say so and a reference workflow is set up, whatever the picture workflow', pictures.referencesOn(s0) && pictures.referencesOn(on) && !pictures.referencesOn(noRef) && !pictures.referencesOn({ ...s0, comfy: { ...s0.comfy, useReference: false } }) && pictures.takesReferences({ ...s0, comfy: { ...s0.comfy, useReference: false } }))
  check('a reference workflow that is not in the library takes no references', !pictures.takesReferences({ ...s0, comfy: { ...s0.comfy, referenceWorkflow: 'not-adopted' } }))
  check('the workflow a job runs on: the reference workflow for one with references, the one in force for one without, the one it names over both', pictures.jobWorkflow(on, {}) === 'family-x' && pictures.jobWorkflow(on, { references: ['x.png'] }) === REFERENCE_FIXTURE && pictures.jobWorkflow(on, { workflow: 'fixed-x', references: ['x.png'] }) === 'fixed-x')
  check('a job with references and no reference workflow is refused in words', refuses(() => pictures.jobWorkflow(noRef, { references: ['x.png'] }), /no reference workflow is set up/) === '' && refuses(() => comfyApi.renderGraph(noRef, { ...job, references: ['x.png'] }), /no reference workflow is set up/) === '')
  const one = comfyApi.renderGraph(on, { ...job, references: ['ref-one.png'] }) as Graph
  check('a job with one reference runs on the reference workflow, its {{reference}} filled', modelOf(one) === 'family-one.safetensors' && nodesOf(one, 'LoadImage').length === 1 && one['20']?.inputs.image === 'ref-one.png' && nodesOf(one, 'CLIPTextEncode').some((n) => n.inputs.text === 'a pear'), one)
  check('and the LoadImage of {{reference2}} is left out, with the input that read it', !one['21'] && !('image2' in (one['22']?.inputs ?? {})) && JSON.stringify(one['22']?.inputs.image) === '["20",0]', one['22'])
  const two = comfyApi.renderGraph(on, { ...job, references: ['ref-one.png', 'ref-two.png'] }) as Graph
  check('a job with two references fills {{reference}} and {{reference2}}', two['20']?.inputs.image === 'ref-one.png' && two['21']?.inputs.image === 'ref-two.png' && JSON.stringify(two['22']?.inputs.image2) === '["21",0]', two)
  check('a reference workflow given a job without references is refused in words', refuses(() => pictures.pictureGraph(on, job, REFERENCE_FIXTURE), /builds a picture on a reference picture/) === '')
  // ---- 3. the values that belong to a workflow are kept with it
  const fixtureBefore = (await store.savedSettings()).comfy
  const onFamily = await store.saveSettings({ comfy: { ...fixtureBefore, workflow: 'family-x' } })
  check('picking an adopted workflow the first time: no model files of the one before, no add-ons', onFamily.comfy.workflow === 'family-x' && onFamily.comfy.unet === '' && onFamily.comfy.clip === '' && onFamily.comfy.vae === '' && (onFamily.comfy.loras ?? []).length === 0, onFamily.comfy)
  check('the values of the one before are kept with it', records.keptNumbers(PICTURE_FIXTURE).unet === 'model-a.safetensors' && records.keptNumbers(PICTURE_FIXTURE).clip === 'clip.safetensors')
  check('the reference workflow stays as it was', onFamily.comfy.referenceWorkflow === REFERENCE_FIXTURE)
  await store.saveSettings({ comfy: { ...onFamily.comfy, unet: 'family-one.safetensors', clip: 'family-clip.safetensors', vae: 'family-vae.safetensors', steps: 30, loras: [{ name: 'addon-a.safetensors', strength: 0.5 }] } })
  check('a change while it is in force is kept with it', records.keptNumbers('family-x').unet === 'family-one.safetensors' && records.keptNumbers('family-x').steps === 30)
  const back = await store.saveSettings({ comfy: { ...(await store.savedSettings()).comfy, workflow: PICTURE_FIXTURE } })
  check('switching back brings the values of the one before back', back.comfy.unet === 'model-a.safetensors' && back.comfy.clip === 'clip.safetensors' && back.comfy.steps === fixtureBefore.steps && (back.comfy.loras ?? []).length === 0 && back.comfy.workflow === PICTURE_FIXTURE, back.comfy)
  const again = await store.saveSettings({ comfy: { ...back.comfy, workflow: 'family-x' } })
  check('and switching again brings the workflow\'s own back', again.comfy.unet === 'family-one.safetensors' && again.comfy.steps === 30 && again.comfy.loras?.[0]?.name === 'addon-a.safetensors', again.comfy)
  const given = await store.saveSettings({ comfy: { ...again.comfy, workflow: PICTURE_FIXTURE, steps: 11 } })
  check('a value given in the same save as the switch is for the new one', given.comfy.steps === 11 && given.comfy.unet === 'model-a.safetensors', given.comfy)
  // the page's form: it shows the picked workflow's values, so one of them that equals the value of the workflow it leaves is still its own
  const form = await store.saveSettingsForm({ comfy: { ...again.comfy, steps: given.comfy.steps } })
  check('a form that names another workflow is that workflow\'s own, a value equal to the old one\'s too', form.comfy.workflow === 'family-x' && form.comfy.steps === 11 && form.comfy.unet === 'family-one.safetensors', form.comfy)
  await store.saveSettings({ comfy: { ...form.comfy, steps: 30 } })
  const left = await store.saveSettings({ comfy: { workflow: PICTURE_FIXTURE } as Settings['comfy'] })
  check('and leaving it again brings the values of the one before back as they were', left.comfy.steps === 11 && left.comfy.unet === 'model-a.safetensors' && left.comfy.workflow === PICTURE_FIXTURE, left.comfy)
  await store.saveSettings({ comfy: { ...given.comfy, steps: fixtureBefore.steps } })
  const onDisk = JSON.parse(readFileSync(settingsFile, 'utf8')) as { comfy: Record<string, unknown> }
  check('settings.json has the values of the default style\'s workflow again', onDisk.comfy.unet === 'model-a.safetensors' && onDisk.comfy.steps === fixtureBefore.steps && onDisk.comfy.workflow === PICTURE_FIXTURE && onDisk.comfy.referenceWorkflow === REFERENCE_FIXTURE)

  // ---- 4. a style with a picture workflow, and a chat in the default style beside it
  rulesets.saveTag({ name: 'still', about: 'Quiet still pictures.', kind: 'always-on' }, 'test')
  rulesets.saveTag({ name: 'calm', about: 'Calm pictures.', kind: 'always-on' }, 'test')
  rulesets.createRuleset(['calm'], 'calm pictures', 'test')
  const fixturePack = packs.library().find((p) => p.kind === 'picture' && p.picture?.workflow === PICTURE_FIXTURE)
  await rulesets.writeUses(['calm'], { loras: [{ name: 'addon-b.safetensors', strength: 0.6 }], pack: fixturePack?.id }, 'test')
  styles.put({ id: 'family', name: 'Family style', about: 'Made with the made-up family.', tag: 'still', image: { workflow: 'family-x' } }, 'test')
  styles.put({ id: 'fixed', name: 'Fixed style', about: 'Made with the fixed graph.', image: { workflow: 'fixed-x' } }, 'test')
  check('a style keeps the picture workflow it names', styles.get('family')?.image?.workflow === 'family-x')
  const inFamily = await withStyle(styles.need('family'), () => store.getSettings())
  check('inside it the settings are the workflow\'s kept values, not the saved model files or add-ons', inFamily.comfy.workflow === 'family-x' && inFamily.comfy.unet === 'family-one.safetensors' && inFamily.comfy.clip === 'family-clip.safetensors' && inFamily.comfy.steps === 30, inFamily.comfy)
  const inFixed = await withStyle(styles.need('fixed'), () => store.getSettings())
  check('a workflow never in force has no model files of the saved settings and no add-ons', inFixed.comfy.unet === '' && inFixed.comfy.clip === '' && (inFixed.comfy.loras ?? []).length === 0, inFixed.comfy)

  const idle = async (chatId: string): Promise<Chat> => {
    for (let i = 0; i < 2400; i++) {
      await new Promise((r) => setTimeout(r, 50))
      const chat = await store.getChat(chatId)
      if (!chat) throw new Error('the chat is gone')
      const busy = chat.establishing || chat.messages.some((m) => m.swipes.some((s) => s.status === 'writing' || s.status === 'directing' || notify.isWorking(s.id) || ['queued', 'running'].includes(s.image?.status ?? '')))
      if (!busy && Date.now() - lastAsked > 1500) return chat
    }
    throw new Error('the chat was still busy after two minutes')
  }
  const lastReply = (chat: Chat): { id: string; swipe: Swipe } => {
    const m = [...chat.messages].reverse().find((x) => x.role === 'assistant')!
    return { id: m.id, swipe: m.swipes[m.sel] }
  }
  // the default tags of a new chat: the ruleset of "calm" is open for every chat made from here on
  await store.saveSettings({ chatTags: ['calm'] })
  const card = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life', appearance: 'A plain wooden bowl.', scenario: 'A kitchen at noon.', firstMessage: 'A red apple lies on the table.' })
  const chatA = await pipeline.createChat(card.id)
  const chatB = await pipeline.createChat(card.id, 'family')
  const chatF = await pipeline.createChat(card.id, 'fixed')
  await Promise.all([idle(chatA.id), idle(chatB.id), idle(chatF.id)])
  // Settings' default chat tags are the default style's (rule isolation, slice C): the chats of the other styles are given the tag as their own
  await pipeline.setTags(chatB.id, ['calm'])
  await pipeline.setTags(chatF.id, ['calm'])
  // the fixed opening of a caption prompt names no model of its own: a pack that names no family gets "the image model"
  const plainOpening = 'for the image model. Output only'
  check('under every picture workflow whose pack names no family the caption writer is told it writes for the image model', captionOpenings.length >= 3 && captionOpenings.every((o) => o.includes(plainOpening)), captionOpenings.map((o) => o.slice(0, 130)))
  const settingsBefore = readFileSync(settingsFile)
  let mark = graphs.length
  await Promise.all([pipeline.send(chatA.id, 'Roll the apple.', { kind: 'image' }), pipeline.send(chatB.id, 'Roll the apple.', { kind: 'image' }), pipeline.send(chatF.id, 'Roll the apple.', { kind: 'image' })])
  const [a1, b1, f1] = await Promise.all([idle(chatA.id), idle(chatB.id), idle(chatF.id)])
  const ra = lastReply(a1).swipe
  const rb = lastReply(b1).swipe
  const rf = lastReply(f1).swipe
  const made = graphs.slice(mark)
  check('the chat in the default style is made with its workflow and the saved model', ra.image?.status === 'done' && ra.image?.unet === 'model-a.safetensors' && ra.image?.workflow === PICTURE_FIXTURE && made.some((g) => isFixture(g) && modelOf(g) === 'model-a.safetensors'), ra.image)
  check('the chat in the family style, at the same time: with its workflow and its kept model', rb.image?.status === 'done' && rb.image?.workflow === 'family-x' && rb.image?.unet === 'family-one.safetensors' && made.some((g) => !isFixture(g) && modelOf(g) === 'family-one.safetensors'), rb.image)
  const familyGraphMade = made.find((g) => modelOf(g) === 'family-one.safetensors')
  check('its kept add-on reached its slot, and the ruleset\'s add-on for the default workflow\'s pack did not', !!familyGraphMade && nodesOf(familyGraphMade, 'LoraLoader').map((n) => n.inputs.lora_name).join() === 'addon-a.safetensors', familyGraphMade && nodesOf(familyGraphMade, 'LoraLoader').map((n) => n.inputs.lora_name))
  check('the ruleset\'s add-on left out is recorded with the picture', (rb.image?.leftOut ?? []).some((l) => /calm/.test(l)), rb.image?.leftOut)
  const fixtureMade = made.find((g) => isFixture(g) && modelOf(g) === 'model-a.safetensors')
  check('the chat in the default style has the ruleset\'s add-on for its pack, in its slot', (ra.image?.loras ?? []).some((l) => l.name === 'addon-b.safetensors') && !!fixtureMade && nodesOf(fixtureMade, 'LoraLoaderModelOnly').map((n) => n.inputs.lora_name).join() === 'addon-b.safetensors', ra.image?.loras)
  check('no reference picture: the card has none', rb.image?.mode !== 'i2i' && ra.image?.mode !== 'i2i')
  check('the chat in the fixed style has no model of the app, and its picture is made with the graph\'s own', rf.image?.status === 'done' && rf.image?.unet === 'fixed-one.safetensors' && made.some((g) => modelOf(g) === 'fixed-one.safetensors' && nodesOf(g, 'LoraLoader').length === 0), rf.image)
  check('settings.json is as it was before the turns', withoutHistory(settingsBefore) === withoutHistory(readFileSync(settingsFile)))

  // ---- 5. a ruleset's model and add-ons for one picture pack
  packs.ensurePictures('test')
  const familyPack = packs.library().find((p) => p.kind === 'picture' && p.picture?.workflow === 'family-x')
  const nonePack = packs.library().find((p) => p.kind === 'picture' && !p.picture?.workflow)
  check('picture packs: one per adopted workflow, and none for no workflow', !!familyPack && !!fixturePack && !nonePack && !!packs.library().find((p) => p.picture?.workflow === 'fixed-x') && packs.ensurePictures('test').length === 0 && !packs.ofPicture({ comfy: { workflow: '' } } as Settings), packs.library().map((p) => p.id))
  await rulesets.writeUses(['calm'], { model: 'family-two.safetensors', loras: [{ name: 'addon-b.safetensors', strength: 0.3 }], pack: familyPack!.id }, 'test')
  await rulesets.writeUses(['calm'], { loras: [{ name: 'addon-a.safetensors', strength: 0.9 }], pack: packs.library().find((p) => p.picture?.workflow === 'fixed-x')!.id }, 'test')
  const uses = rulesets.library().rulesets.find((r) => r.tags.join() === 'calm')?.uses
  check('the ruleset keeps its uses per pack', uses?.pictureFor?.[fixturePack!.id]?.loras?.[0]?.name === 'addon-b.safetensors' && uses?.pictureFor?.[familyPack!.id]?.model === 'family-two.safetensors' && !uses?.loras?.length, uses)
  mark = graphs.length
  await Promise.all([pipeline.send(chatB.id, 'And the cup.', { kind: 'image' }), pipeline.send(chatF.id, 'And the cup.', { kind: 'image' })])
  const [b2, f2] = await Promise.all([idle(chatB.id), idle(chatF.id)])
  const rb2 = lastReply(b2).swipe
  const rf2 = lastReply(f2).swipe
  // rule isolation, slice C: a style has one picture checkpoint, so the ruleset's model for the pack is not applied (and recorded); its add-on is
  check('the family workflow\'s picture is made with the ruleset\'s add-on for its pack, and with the style\'s model, not the ruleset\'s', rb2.image?.unet === 'family-one.safetensors' && (rb2.image?.loras ?? []).some((l) => l.name === 'addon-b.safetensors' && l.strength === 0.3) && graphs.slice(mark).some((g) => modelOf(g) === 'family-one.safetensors') && !graphs.slice(mark).some((g) => modelOf(g) === 'family-two.safetensors'), rb2.image)
  check('and the picture records the ruleset\'s model as not applied', (rb2.image?.leftOut ?? []).some((l) => /family-two/.test(l) && /not applied/.test(l)), rb2.image?.leftOut)
  check('the fixed workflow, which has no slot, drops the add-on its pack is given and records it', rf2.image?.status === 'done' && !(rf2.image?.loras ?? []).some((l) => l.strength) && (rf2.image?.leftOut ?? []).some((l) => /addon-a/.test(l) && /no slot/.test(l)), rf2.image)

  // ---- 6. a card's pictures are made in the card's default style
  const styledCard = await store.saveCharacter({ ...store.blankCharacter(), name: 'Bowl', appearance: 'A bowl of pears.', scenario: 'A kitchen at noon.', firstMessage: 'A bowl stands on the table.', style: 'family' })
  mark = graphs.length
  const ref = await pipeline.renderCharacterImage(styledCard.id, 'reference')
  check('a card\'s reference picture is made in the card\'s default style', !!ref && graphs.slice(mark).some((g) => !isFixture(g) && modelOf(g) === 'family-one.safetensors'), graphs.slice(mark).map(modelOf))
  mark = graphs.length
  await pipeline.renderCharacterImage(card.id, 'reference')
  check('a card with no style: with the default style\'s workflow', graphs.slice(mark).some((g) => isFixture(g) && modelOf(g) === 'model-a.safetensors' && !nodesOf(g, 'LoadImage').length), graphs.slice(mark).map(modelOf))
  await store.saveCharacter({ ...(await store.getCharacter(styledCard.id))!, reference: 'reference.png', referencePrompt: 'a bowl' })
  writeFileSync(join(store.charDir(styledCard.id), 'reference.png'), PNG)
  mark = graphs.length
  const backWhy = await pipeline.renderCharacterImage(styledCard.id, 'reference-back').then(() => '', (e: Error) => e.message)
  const backGraph = graphs.slice(mark)[0]
  check('a turned view of a card is built on its front reference with the reference workflow, in the card\'s style', !backWhy && graphs.slice(mark).length === 1 && !!backGraph && nodesOf(backGraph, 'LoadImage').length === 1 && !backGraph['21'] && modelOf(backGraph) === 'family-one.safetensors', backWhy || graphs.slice(mark))
  styles.put({ id: 'no-ref', name: 'No references', about: 'Made with the family and no reference workflow.', image: { workflow: 'family-x', referenceWorkflow: '' } }, 'test')
  await store.saveCharacter({ ...(await store.getCharacter(styledCard.id))!, style: 'no-ref' })
  mark = graphs.length
  const refused = await pipeline.renderCharacterImage(styledCard.id, 'reference-back').then(() => '', (e: Error) => e.message)
  check('a turned view of a card whose style has no reference workflow is refused in words, and nothing is sent', /needs a reference picture/.test(refused) && /no reference workflow is set up/.test(refused) && graphs.length === mark, refused)
  await store.saveCharacter({ ...(await store.getCharacter(styledCard.id))!, style: 'family' })

  // ---- 7. the lab
  const run = {
    id: 'test-run',
    dir: join(data!, 'lab-run'),
    config: { ...(await loadConfig()), maxRenders: 50, trialAskMinutes: 100 },
    model: 'test',
    signal: new AbortController().signal,
    images: new Map(),
    renders: 0,
    seesImages: true,
    attach: (shown: string[]) => ({ shown, left: [], room: 5, limit: 5 }),
    confirm: async () => ''
  } as unknown as Run
  mkdirSync(run.dir, { recursive: true })
  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, any>> => {
    try {
      return (await callTool(name, JSON.stringify(args), run)) as Record<string, any>
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  const err = (r: Record<string, any>): string => String(r.threw ?? r.error ?? '')
  let r = await call('set_app_settings', { style: 'default' })
  check('set_app_settings with no value is refused in words, and nothing is set', /no value to set arrived/.test(err(r)) && /NOTHING WAS SET/.test(err(r)), err(r))
  await labGraphs.saveWorkflow('lab-family', 'the made-up family, saved by the lab', familyGraph(), 'test-run')
  await labGraphs.saveWorkflow('lab-broken', 'not a picture workflow', { '1': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } } }, 'test-run')
  r = await call('set_app_settings', { style: 'default', workflow: 'lab-broken' })
  check('a saved workflow that is no picture workflow is refused, and nothing is set', /cannot make the app's pictures/.test(err(r)) && (await store.savedSettings()).comfy.workflow === PICTURE_FIXTURE, err(r))
  r = await call('set_app_settings', { style: 'default', workflow: 'fixed-x', loras: [{ name: 'addon-a.safetensors', strength: 1 }] })
  check('a value the workflow has no input for is refused before anything is written', /takes no loras/.test(err(r)) && (await store.savedSettings()).comfy.workflow === PICTURE_FIXTURE, err(r))
  r = await call('set_app_settings', { style: 'default', workflow: 'lab-family', unet: 'family-one.safetensors', vae: 'family-vae.safetensors' })
  check('a file the workflow\'s graph loads by itself (no {{vae}}) is refused, and nothing is set', /takes no vae/.test(err(r)) && (await store.savedSettings()).comfy.workflow === PICTURE_FIXTURE, err(r))
  r = await call('set_app_settings', { style: 'default', workflow: 'lab-family', unet: 'family-one.safetensors', steps: 24 })
  const savedNow = (await store.savedSettings()).comfy
  check('set_app_settings adopts a saved picture workflow and sets it, with the values given', !err(r) && savedNow.workflow === 'lab-family' && savedNow.unet === 'family-one.safetensors' && savedNow.steps === 24 && !!pictures.pictureInfo('lab-family') && /adopted|lab-family/.test(String(r.adopted)), err(r) || r)
  check('its answer says what changed and what came back', r.changed?.workflow?.to === 'lab-family' && typeof r.cameBack === 'object' && r.cameBack.unet?.from === 'model-a.safetensors', r)
  check('and its picture pack is made', packs.library().some((p) => p.picture?.workflow === 'lab-family'))
  r = await call('set_app_settings', { style: 'default', workflow: PICTURE_FIXTURE })
  check('the workflow of before is set again, with its values back', !err(r) && (await store.savedSettings()).comfy.workflow === PICTURE_FIXTURE && (await store.savedSettings()).comfy.unet === 'model-a.safetensors' && r.cameBack?.unet?.to === 'model-a.safetensors', err(r) || r)
  r = await call('set_app_settings', { style: 'default', workflow: REFERENCE_FIXTURE })
  check('set_app_settings workflow refuses a reference workflow, and nothing is set', /is a reference workflow \(referenceWorkflow\)/.test(err(r)) && (await store.savedSettings()).comfy.workflow === PICTURE_FIXTURE, err(r))
  r = await call('set_app_settings', { style: 'default', referenceWorkflow: 'fixed-x' })
  check('set_app_settings referenceWorkflow refuses a workflow without {{reference}}, and nothing is set', /takes no reference picture/.test(err(r)) && (await store.savedSettings()).comfy.referenceWorkflow === REFERENCE_FIXTURE, err(r))
  r = await call('set_app_settings', { style: 'default', referenceWorkflow: 'lab-family' })
  check('a saved one without {{reference}} likewise, and it is not adopted as a reference workflow', /takes no reference picture/.test(err(r)) && (await store.savedSettings()).comfy.referenceWorkflow === REFERENCE_FIXTURE, err(r))
  await labGraphs.saveWorkflow('lab-refs', 'the made-up reference graph, saved by the lab', referenceFixtureGraph(), 'test-run')
  r = await call('set_app_settings', { style: 'default', referenceWorkflow: 'lab-refs', useReference: false })
  const refNow = (await store.savedSettings()).comfy
  check('set_app_settings adopts a saved reference workflow and sets it, and useReference with it', !err(r) && refNow.referenceWorkflow === 'lab-refs' && refNow.useReference === false && pictures.pictureInfo('lab-refs')?.reference === true && refNow.workflow === PICTURE_FIXTURE, err(r) || refNow)
  r = await call('set_app_settings', { style: 'default', referenceWorkflow: '' })
  check('referenceWorkflow "" is none: nothing is built on a reference picture', !err(r) && (await store.savedSettings()).comfy.referenceWorkflow === '' && !pictures.takesReferences(await store.getSettings()), err(r) || r)
  r = await call('set_app_settings', { style: 'default', referenceWorkflow: REFERENCE_FIXTURE, useReference: true })
  check('and the reference workflow of before is set again', !err(r) && (await store.savedSettings()).comfy.referenceWorkflow === REFERENCE_FIXTURE && (await store.savedSettings()).comfy.useReference === true, err(r) || r)
  r = await call('list_models', {})
  check('list_models shows the picture workflow and the reference workflow in force and the adopted ones', r.app?.pictureWorkflow === PICTURE_FIXTURE && r.app?.referenceWorkflow === REFERENCE_FIXTURE && (r.app?.pictureWorkflows ?? []).some((w: { name: string }) => w.name === 'family-x'), err(r) || r.app)

  mark = graphs.length
  r = await call('render', { prompt: 'a pear on a plate', picture_workflow: 'lab-family', seed: 3, rating: 'public' })
  check('render with picture_workflow uses that workflow and the values kept with it, for the call alone', !err(r) && r.pictureWorkflow === 'lab-family' && graphs.slice(mark).length === 1 && modelOf(graphs[mark]) === 'family-one.safetensors' && graphs[mark]['6'].inputs.steps === 24 && (await store.savedSettings()).comfy.workflow === PICTURE_FIXTURE, err(r) || r)
  const renderedId = String(r.images?.[0]?.id ?? '')
  r = await call('render', { prompt: 'a pear on a plate', picture_workflow: 'fixed-x', steps: 20, rating: 'public' })
  check('render with a value the workflow has no input for is refused in words', /takes no steps/.test(err(r)), err(r))
  r = await call('render', { prompt: 'a pear on a plate', picture_workflow: 'nothing-here', rating: 'public' })
  check('render with a picture_workflow that is none is refused, naming the adopted ones', /no adopted picture workflow named "nothing-here"/.test(err(r)) && /family-x/.test(err(r)), err(r))
  r = await call('render', { prompt: 'a pear on a plate', picture_workflow: 'built-in', rating: 'public' })
  check('render with picture_workflow "built-in" is refused: there is no such graph', !!err(r) && /built-in/.test(err(r)) && !/^undefined$/.test(err(r)), err(r) || r)
  mark = graphs.length
  r = await call('render', { prompt: 'a pear on a plate', references: [renderedId], picture_workflow: 'lab-refs', seed: 4, rating: 'public' })
  const refMade = graphs.slice(mark)[0]
  check('render with references and a picture_workflow with {{reference}}: it stands in for the reference workflow, the reference uploaded into its LoadImage', !err(r) && graphs.slice(mark).length === 1 && !!refMade && /^upload-/.test(String(refMade['20']?.inputs.image)) && !refMade['21'] && r.pictureWorkflow === 'lab-refs', err(r) || r)
  mark = graphs.length
  r = await call('render', { prompt: 'a pear on a plate', references: [renderedId], picture_workflow: 'fixed-x', rating: 'public' })
  // what it says differs: the job goes to the reference workflow in force with the files of fixed-x's values (none), so it is refused for its {{model}}
  check('render with references and a picture_workflow without {{reference}} is refused, and nothing is sent', !!err(r) && graphs.length === mark, err(r) || r)
  mark = graphs.length
  r = await call('render', { prompt: 'a pear on a plate', references: [renderedId], seed: 6, rating: 'public' })
  check('render with references and no picture_workflow runs on the reference workflow in force', !err(r) && r.pictureWorkflow === REFERENCE_FIXTURE && graphs.slice(mark).length === 1 && nodesOf(graphs[mark], 'LoadImage').length === 1, err(r) || r)
  mark = graphs.length
  r = await call('chat_replay_with', { chat: chatA.id, message: lastReply(a1).id, picture_workflow: 'family-x', rating: 'public' })
  check('chat_replay_with picture_workflow makes the picture of a turn of the default style\'s workflow with the workflow and its kept model', !err(r) && graphs.slice(mark).length === 1 && modelOf(graphs[mark]) === 'family-one.safetensors' && nodesOf(graphs[mark], 'LoraLoader').map((n) => n.inputs.lora_name).join() === 'addon-a.safetensors', err(r) || graphs.slice(mark).map(modelOf))
  r = await call('chat_replay_with', { chat: chatF.id, message: lastReply(f2).id, unet: 'model-c.safetensors', rating: 'public' })
  check('chat_replay_with a model on a turn of a workflow that takes none is refused in words', /takes no a model|takes no .*model/.test(err(r)), err(r))

  mark = graphs.length
  r = await call('trial', { changes: [{ name: 'other', what: 'picture_workflow', to: 'family-x' }, { name: 'back', what: 'picture_workflow', to: PICTURE_FIXTURE }], base: { chat: chatF.id, message: lastReply(f2).id }, make: 'picture', repeats: 1, seed: 5, rating: 'public' })
  const trialId = String(r.trial ?? '')
  const trialModels = graphs.slice(mark).map(modelOf).sort()
  check('a trial of picture workflows: the baseline with the style\'s, each variant with its own', !err(r) && JSON.stringify(trialModels) === JSON.stringify(['family-one.safetensors', 'fixed-one.safetensors', 'model-a.safetensors'].sort()), err(r) || trialModels)
  check('the variant of the default style\'s workflow made its picture with it', graphs.slice(mark).filter(isFixture).length === 1)
  r = await call('trial', { changes: [{ name: 'more', what: 'steps', to: 20 }], base: { chat: chatF.id, message: lastReply(f2).id }, make: 'picture', repeats: 1, seed: 5, rating: 'public' })
  check('a trial of a value the workflow has no input for is refused before anything is made', /takes none of/.test(err(r)) && /steps/.test(err(r)), err(r))
  for (const to of ['built-in', ''])
    check(`a trial of picture_workflow "${to}" is refused in words`, !!err(await call('trial', { changes: [{ name: 'v', what: 'picture_workflow', to }], base: { chat: chatF.id, message: lastReply(f2).id }, make: 'picture', repeats: 1, seed: 5, rating: 'public' })))
  const tryRef = await withTrialInputs({ label: 'test', settings: { comfy: { referenceWorkflow: 'lab-refs' } } }, () => store.getSettings())
  check('a trial\'s reference workflow stands in for the one in force, the picture workflow kept', tryRef.comfy.referenceWorkflow === 'lab-refs' && tryRef.comfy.workflow === PICTURE_FIXTURE, tryRef.comfy)
  r = await call('trial_adopt', { trial: trialId, variant: 'other', reason: 'a check' })
  const adopted = (r.changes ?? [])[0] ?? {}
  check('trial_adopt writes the picture workflow into the style of its base', adopted.outcome === 'adopted' && styles.get('fixed')?.image?.workflow === 'family-x', err(r) || r)
  check('and not into Settings', (await store.savedSettings()).comfy.workflow === PICTURE_FIXTURE)
  const tried = await withTrialInputs({ label: 'test', settings: { comfy: { workflow: 'fixed-x' } } }, () => store.getSettings())
  check('a trial\'s picture workflow brings its kept values, not those of the settings', tried.comfy.workflow === 'fixed-x' && tried.comfy.unet === '' && (tried.comfy.loras ?? []).length === 0, tried.comfy)

  // ---- 7b. the lab makes a style and changes one (T-0050): a call that lost its values is refused in words, and a style takes a
  // workflow saved in the lab without Settings changing
  await labGraphs.saveWorkflow('lab-second', 'the made-up family again, saved by the lab and not adopted', familyGraph(), 'test-run')
  const settingsAsWere = readFileSync(settingsFile, 'utf8')
  const stylesBefore = styles.list().length
  r = await call('style_write', { style: 'second-look', reason: 'a check' })
  check('style_write for a style that is not there is refused, naming style_create, and makes none', /There is no style "second-look"/.test(err(r)) && /style_create/.test(err(r)) && /NOTHING WAS WRITTEN/.test(err(r)) && !styles.get('second-look'), err(r))
  r = await call('style_write', { style: 'family', reason: 'a check' })
  check('style_write with the style and a reason alone is refused: it says what arrived and what a change is', /came with style, reason and with nothing that changes/.test(err(r)) && /name, about, tag, image, video/.test(err(r)) && /NOTHING WAS WRITTEN/.test(err(r)), err(r))
  r = await call('style_write', { style: 'family', image: 'lab-second', reason: 'a check' })
  check('style_write with image as a text is refused in words', /image arrived as/.test(err(r)) && styles.get('family')?.image?.workflow === 'family-x', err(r))
  r = await call('style_create', { reason: 'a check' })
  check('style_create without its name and sentence is refused, and makes none', /name and about did not arrive/.test(err(r)) && /NOTHING WAS MADE/.test(err(r)) && styles.list().length === stylesBefore, err(r))
  r = await call('style_create', { name: 'Second look', reason: 'a check' })
  check('style_create without its sentence is refused, and makes none', /about did not arrive/.test(err(r)) && styles.list().length === stylesBefore, err(r))
  r = await call('style_create', { name: 'Second look', about: 'A made-up second look.', image: { workflow: 'nothing-saved' }, reason: 'a check' })
  check('style_create with a picture workflow that is nowhere is refused, naming the adopted ones, and makes none', /There is no picture workflow "nothing-saved"/.test(err(r)) && /family-x/.test(err(r)) && styles.list().length === stylesBefore, err(r))
  r = await call('style_create', { name: 'Second look', about: 'A made-up second look.', image: { workflow: 'lab-broken' }, reason: 'a check' })
  check('with a saved workflow that is no picture workflow it is refused, and makes none', /cannot make the app's pictures/.test(err(r)) && styles.list().length === stylesBefore && !pictures.pictureInfo('lab-broken'), err(r))
  r = await call('style_create', { name: 'Second look', about: 'A made-up second look.', image: { workflow: 'lab-second', vae: 'family-vae.safetensors' }, reason: 'a check' })
  check('with a value the workflow has no input for it is refused, and nothing is made or adopted', /takes no vae/.test(err(r)) && styles.list().length === stylesBefore && !pictures.pictureInfo('lab-second'), err(r))
  const whole = { workflow: 'lab-second', unet: 'family-one.safetensors', steps: 18, cfg: 4.5, sampler: 'euler', scheduler: 'simple', negative: 'blurry', megapixels: 1 }
  r = await call('style_create', { name: 'Second look', about: 'A made-up second look.', image: whole, reason: 'a check' })
  const secondLook = styles.get('second-look')
  check('style_create makes the style with its name, its sentence and a tag of its own', !err(r) && r.made === 'second-look' && secondLook?.name === 'Second look' && secondLook?.about === 'A made-up second look.' && !!secondLook?.tag && rulesets.library().tags.some((t) => t.name === secondLook?.tag), err(r) || r)
  check('with every picture value that was given', !!secondLook && Object.entries(whole).every(([k, v]) => (secondLook.image as Record<string, unknown> | undefined)?.[k] === v), secondLook?.image)
  check('the saved workflow is copied into the app and has its picture pack', !!pictures.pictureInfo('lab-second') && packs.library().some((p) => p.picture?.workflow === 'lab-second') && /lab-second/.test(String(r.adopted)), r.adopted)
  check('and Settings are byte for byte what they were: the default style is made as before', readFileSync(settingsFile, 'utf8') === settingsAsWere)
  const inSecond = await withStyle(styles.need('second-look'), () => store.getSettings())
  check('a turn in the new style is made with that workflow and its values', inSecond.comfy.workflow === 'lab-second' && inSecond.comfy.unet === 'family-one.safetensors' && inSecond.comfy.steps === 18)
  r = await call('style_create', { name: 'second look', about: 'Once more.', reason: 'a check' })
  check('a style of that name is not made twice: style_write is named', /already/.test(err(r)) && /style_write/.test(err(r)) && styles.list().length === stylesBefore + 1, err(r))
  const changed = { workflow: 'family-x', steps: 22, cfg: 3, sampler: 'euler', scheduler: 'simple', negative: 'grainy', megapixels: 1 }
  r = await call('style_write', { style: 'second-look', name: 'Second look B', about: 'Changed.', tag: 'calm', image: changed, reason: 'a check' })
  const after = styles.get('second-look')
  check('style_write with name, about, tag and image: every one arrives and is written', !err(r) && after?.name === 'Second look B' && after?.about === 'Changed.' && after?.tag === 'calm' && Object.entries(changed).every(([k, v]) => (after?.image as Record<string, unknown> | undefined)?.[k] === v) && JSON.stringify(r.changed) === JSON.stringify(['name', 'about', 'tag', 'image']), err(r) || r)
  // every style holds its values (style-owns-models): the style's video values are compared, not looked for
  const videoHeld = JSON.stringify(styles.get('second-look')?.video)
  r = await call('style_write', { style: 'second-look', video: { workflow: 'no-video-here' }, reason: 'a check' })
  check('style_write with a video workflow that is nowhere is refused, and writes nothing', /There is no video workflow "no-video-here"/.test(err(r)) && JSON.stringify(styles.get('second-look')?.video) === videoHeld, err(r))
  r = await call('style_list', {})
  check('style_list says how many chats are made in a style now, beside those that name it', (r.styles ?? []).every((s: Record<string, unknown>) => typeof s.chatsMadeInItNow === 'number' && typeof s.chatsThatNameIt === 'number'), err(r) || r.styles)
  check('still nothing of it reached Settings', readFileSync(settingsFile, 'utf8') === settingsAsWere)

  // ---- 8. the audit API lists the picture workflows
  const listed = await audit.call('picture:workflows', [], 0, async (name) => (name === 'picture:workflows' ? pictures.listPictureWorkflows() : null))
  const rows = (Array.isArray(listed.result) ? listed.result : []) as Record<string, unknown>[]
  check('the audit API answers picture:workflows through its gate: a row per workflow, what it takes at once', rows.length === pictures.listPictureWorkflows().length && rows.every((w) => typeof w.takesModel === 'boolean' && typeof w.addOns === 'boolean'), listed)

  console.log(`\n${passed} passed, ${failed} failed`)
  comfy.close()
  model.close()
  process.exit(failed ? 1 : 0)
}

const withoutHistory = (b: Buffer): string => JSON.stringify({ ...JSON.parse(b.toString('utf8')), openrouter: { ...JSON.parse(b.toString('utf8')).openrouter, modelHistory: undefined } })

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
