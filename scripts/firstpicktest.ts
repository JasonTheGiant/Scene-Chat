/**
 * The app names no model of its own (docs/recommendations.md): the shipped settings name
 * no writer, director or picture files; at the first start the first model of OpenRouter's roleplay
 * list is taken for both text jobs and the owner is asked once (the first-time question
 * "models.picked"), and nothing is picked when either is set already or the list cannot be read; an
 * empty text model is refused in plain words before any request, and so is a picture with no picture
 * workflow set up (pictures.NO_WORKFLOW), and one on a made-up workflow with no file chosen; the lab's
 * models folder, left empty, is the one ComfyUI reports, and an empty one is never written to the
 * lab's file. Checked on a scratch data folder against a made-up OpenRouter and a made-up ComfyUI.
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/firstpicktest.ts
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { adoptPictureFixtures, fixtureComfy } from './picturefixtures'

const DATA = process.env.SCENECHAT_DATA ?? ''
if (!DATA || !/scratchpad/i.test(DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}`}`)
}

/** What the made-up services answer, changed as the test goes. */
let roleplay: unknown = {
  data: [
    { id: 'made-up/image-maker', name: 'Pictures only', pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['image'] } },
    { id: 'made-up/storyteller', name: 'Made-up Storyteller', pricing: { prompt: '0.0000002', completion: '0.0000008' }, architecture: { output_modalities: ['text'] } },
    { id: 'made-up/second', name: 'Second', pricing: { prompt: '0', completion: '0' } }
  ]
}
let roleplayStatus = 200
let programming: unknown = {
  data: [
    { id: 'made-up/no-tools', name: 'No tools', supported_parameters: ['temperature'], architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } },
    { id: 'made-up/tools-blind', name: 'Tools, no pictures', supported_parameters: ['tools'], architecture: { input_modalities: ['text'], output_modalities: ['text'] } },
    { id: 'made-up/coder', name: 'Made-up Coder', pricing: { prompt: '0.000001', completion: '0.000004' }, supported_parameters: ['tools', 'temperature'], architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } }
  ]
}
let programmingStatus = 200
let asked = 0
let chatCalls = 0
let comfyCalls = 0
const MODELS = join(DATA, 'comfy', 'models')

function serve(handle: (url: string) => { status: number; body: unknown }): Promise<Server> {
  const s = createServer((req, res) => {
    const r = handle(req.url ?? '')
    res.writeHead(r.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(r.body))
  })
  return new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(s)))
}
const port = (s: Server): number => (s.address() as AddressInfo).port

async function main(): Promise<void> {
  mkdirSync(join(DATA, 'library'), { recursive: true })
  const or = await serve((url) => {
    if (url.startsWith('/models?category=programming')) return { status: programmingStatus, body: programming }
    if (url.startsWith('/models?category=roleplay')) {
      asked++
      return { status: roleplayStatus, body: roleplay }
    }
    if (url.startsWith('/chat')) chatCalls++
    return { status: 404, body: { error: { message: 'not here' } } }
  })
  const comfyServer = await serve((url) =>
    ++comfyCalls && url.startsWith('/internal/folder_paths')
      ? { status: 200, body: { checkpoints: [join(MODELS, 'checkpoints'), join(DATA, 'other', 'checkpoints')], loras: [join(MODELS, 'loras')] } }
      : { status: 404, body: {} }
  )
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${port(or)}`
  const store = await import('../src/server/store')
  const firstpick = await import('../src/server/firstpick')
  const onboarding = await import('../src/server/onboarding')
  const openrouter = await import('../src/server/openrouter')
  const comfy = await import('../src/server/comfy')
  const pictures = await import('../src/server/pictures')
  const labConfig = await import('../src/lab/config')

  // ---- the shipped settings
  const shipped = store.DEFAULT_SETTINGS
  check('the shipped settings name no writer and no director', shipped.openrouter.writerModel === '' && shipped.openrouter.directorModel === '', shipped.openrouter)
  check('nor a picture workflow, a reference workflow or picture files', [shipped.comfy.workflow ?? '', shipped.comfy.referenceWorkflow ?? '', shipped.comfy.unet, shipped.comfy.clip, shipped.comfy.vae, shipped.comfy.negative].every((v) => v === ''), shipped.comfy)
  check("the lab's models folder is ComfyUI's own unless set", labConfig.DEFAULT_CONFIG.modelsDir === '')

  // ---- the first pick
  let said = await firstpick.atStart()
  let o = (await store.savedSettings()).openrouter
  check('the first start takes the first roleplay model that writes text, for both jobs', o.writerModel === 'made-up/storyteller' && o.directorModel === 'made-up/storyteller', { o: [o.writerModel, o.directorModel], said })
  const first = (await onboarding.state()).firsts['models.picked']
  check('and asks the owner once, with the name and the price', !!first && /Made-up Storyteller/.test(first.detail ?? '') && /\$0\.20 per million tokens read, \$0\.80 per million written/.test(first.detail ?? ''), first)
  said = await firstpick.atStart()
  check('a second start does nothing: the models are set', said === undefined && asked === 1, { said, asked })

  await store.saveSettings({ openrouter: { ...o, writerModel: '', directorModel: 'made-up/mine' } })
  said = await firstpick.atStart()
  o = (await store.savedSettings()).openrouter
  check('a director set by the owner is left alone, and the writer too', said === undefined && o.directorModel === 'made-up/mine' && o.writerModel === '' && asked === 1, { said, o: [o.writerModel, o.directorModel] })

  await store.saveSettings({ openrouter: { ...o, writerModel: '', directorModel: '' } })
  roleplayStatus = 503
  said = await firstpick.atStart()
  o = (await store.savedSettings()).openrouter
  check('a list that cannot be read leaves both empty and says where to pick them', o.writerModel === '' && o.directorModel === '' && /Settings → Story models/.test(said ?? ''), said)
  roleplayStatus = 200
  roleplay = { data: [{ id: 'made-up/image-maker', architecture: { output_modalities: ['image'] } }] }
  said = await firstpick.atStart()
  o = (await store.savedSettings()).openrouter
  check('and so does a list with no model that writes text', o.writerModel === '' && /could not be read/.test(said ?? ''), said)

  // ---- the lab's first pick
  said = await firstpick.labAtStart()
  let lab = { ...labConfig.DEFAULT_CONFIG, ...(await labConfig.savedConfig()) }
  check("the lab gets the first programming model that calls tools and reads pictures", lab.orchestratorModel === 'made-up/coder', { m: lab.orchestratorModel, said })
  const labFirst = (await onboarding.state()).firsts['lab.picked']
  check('and the owner is asked once, with the name and the price', !!labFirst && /Made-up Coder/.test(labFirst.detail ?? '') && /\$1\.00 per million tokens read, \$4\.00 per million written/.test(labFirst.detail ?? ''), labFirst)
  await labConfig.saveConfig({ orchestratorModel: 'made-up/mine' })
  said = await firstpick.labAtStart()
  lab = { ...labConfig.DEFAULT_CONFIG, ...(await labConfig.savedConfig()) }
  check("an orchestrator the owner set is left alone", said === undefined && lab.orchestratorModel === 'made-up/mine', { said, m: lab.orchestratorModel })
  await labConfig.saveConfig({ orchestratorModel: '' })
  programming = { data: [{ id: 'made-up/no-tools', supported_parameters: [] }, { id: 'made-up/tools-blind', supported_parameters: ['tools'], architecture: { input_modalities: ['text'] } }] }
  said = await firstpick.labAtStart()
  lab = { ...labConfig.DEFAULT_CONFIG, ...(await labConfig.savedConfig()) }
  check('with no model that reads pictures, the first that calls tools', lab.orchestratorModel === 'made-up/tools-blind', { said, m: lab.orchestratorModel })
  await labConfig.saveConfig({ orchestratorModel: '' })
  programming = { data: [{ id: 'made-up/no-tools', supported_parameters: ['temperature'] }] }
  said = await firstpick.labAtStart()
  lab = { ...labConfig.DEFAULT_CONFIG, ...(await labConfig.savedConfig()) }
  check('a list with no model that calls tools leaves it empty and says where to pick one', lab.orchestratorModel === '' && /Settings → Lab/.test(said ?? ''), said)
  programmingStatus = 503
  said = await firstpick.labAtStart()
  check('and so does a list that cannot be read', /could not be read/.test(said ?? ''), said)
  programmingStatus = 200

  // ---- an empty model is said in plain words, before any request
  const before = chatCalls
  const err = await openrouter
    .chat({ model: '', messages: [{ role: 'user', content: 'hello' }] } as Parameters<typeof openrouter.chat>[0])
    .then(() => 'answered', (e: unknown) => String((e as Error)?.message ?? e))
  check('a call with no text model chosen is refused in plain words and sends nothing', /No text model is chosen/.test(err) && chatCalls === before, err)

  // ---- no picture workflow, and empty picture files (against the made-up ComfyUI: nothing reaches it)
  await store.saveSettings({ comfy: { ...(await store.savedSettings()).comfy, url: `http://127.0.0.1:${port(comfyServer)}` } })
  const settings = await store.getSettings()
  const job = { prompt: 'A red apple on a table.', negative: '', width: 512, height: 512, seed: 1 } as Parameters<typeof comfy.render>[1]
  const madeBefore = comfyCalls
  const why = await comfy.render(settings, job, () => {}).then(
    () => 'made',
    (e: unknown) => String((e as Error)?.message ?? e)
  )
  check('a render with no picture workflow set up is refused in plain words (how to set one up) and sends nothing', why === pictures.NO_WORKFLOW && /Settings → Pictures/.test(why) && comfyCalls === madeBefore, why)
  check('a picture built on a reference picture with no reference workflow says so', /no reference workflow is set up/.test(await comfy.render(settings, { ...job, references: ['ref.png'] }, () => {}).then(() => 'made', (e: unknown) => String((e as Error)?.message ?? e))))
  let keyWhy = 'built'
  try {
    comfy.imageKey(settings, job)
    comfy.renderPrint(settings, job)
    comfy.modelsOf(settings, job)
  } catch (e) {
    keyWhy = (e as Error).message
  }
  check('keys, prints and labels are still made with no workflow', keyWhy === 'built', keyWhy)
  adoptPictureFixtures(pictures)
  const onFixture = { ...settings, comfy: { ...settings.comfy, ...fixtureComfy() } }
  const fileWhy = (() => {
    try {
      comfy.renderGraph(onFixture, job)
      return 'built'
    } catch (e) {
      return (e as Error).message
    }
  })()
  check('a workflow that takes its files from the app, with none chosen, says which is missing and where to pick it', /takes the diffusion model file from the app/.test(fileWhy) && /Settings/.test(fileWhy), fileWhy)
  const withFiles = { ...onFixture, comfy: { ...onFixture.comfy, unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors' } }
  const built = (() => {
    try {
      return Object.keys(comfy.renderGraph(withFiles, job)).length > 0
    } catch (e) {
      return (e as Error).message
    }
  })()
  check('and with them its graph is built', built === true, built)

  // ---- the lab's models folder
  await store.saveSettings({ comfy: { ...(await store.savedSettings()).comfy, url: `http://127.0.0.1:${port(comfyServer)}` } })
  const config = await labConfig.loadConfig()
  check("the lab's models folder, unset, is where ComfyUI keeps its first checkpoints", config.modelsDir === MODELS, config.modelsDir)
  await labConfig.saveConfig({ maxSteps: 12 })
  const file = JSON.parse(readFileSync(join(DATA, 'lab', 'config.json'), 'utf8')) as { modelsDir?: string; maxSteps?: number }
  check('a saved change keeps the folder unset in the file', file.modelsDir === '' && file.maxSteps === 12, file)
  await labConfig.saveConfig({ modelsDir: join(DATA, 'mine') })
  check('a folder set by the owner wins', (await labConfig.loadConfig()).modelsDir === join(DATA, 'mine'))
  check('no folder at all is said in words', /ComfyUI did not say where its models are/.test(labConfig.noModelsDir('')) && /Models folder not found: x/.test(labConfig.noModelsDir('x')))

  for (const server of [or, comfyServer]) {
    server.closeAllConnections()
    server.close()
  }
  console.log(failed ? `\n${failed} FAILED` : '\nall passed')
  process.exitCode = failed ? 1 : 0
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
