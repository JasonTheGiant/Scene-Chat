/**
 * A check of an alternate's own picture model (T-0002, docs/architecture.md "A style's models"): an
 * alternate can have a picture profile of its own in a style (comfy.byAlternate, a style's
 * image.byAlternate), and every picture of that alternate is made with it while every other picture is
 * made as before; the lab sets it with set_alternate_picture, which says when the look changes; a style
 * never shows Settings' profiles; a trial's picture values reach the profile; a style's mark is
 * privacy alone (the style tools refuse other ways of saying it). On a scratch data folder with a made-up ComfyUI, made-up text
 * models, a made-up alternate and made-up, harmless chats.
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/alternatepicturetest.ts
 */
import { createServer, type Server } from 'node:http'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Chat, Swipe } from '../src/shared/types'
import { adoptPictureFixtures, fixtureComfy, PICTURE_FIXTURE } from './picturefixtures'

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
        UNETLoader: { unet_name: [['model-a.safetensors', 'model-b.safetensors', 'family-one.safetensors', 'family-two.safetensors'], {}] },
        CheckpointLoaderSimple: { ckpt_name: [['family-one.safetensors', 'family-two.safetensors'], {}] },
        CLIPLoader: { clip_name: [['clip.safetensors', 'family-clip.safetensors'], {}] },
        VAELoader: { vae_name: [['vae.safetensors', 'family-vae.safetensors'], {}] },
        LoraLoader: { lora_name: [['addon-a.safetensors'], {}] },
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

/** Whether the made-up director finds the alternate "night" to hold of the next picture. */
let nightNow = false
const captionSystems: string[] = []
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
    if (job === 'writer') return say('The lantern glows beside the window.')
    if (job === 'director')
      return say(
        JSON.stringify({
          analysis: 'The lantern is lit.',
          scene: { location: 'a cabin', time: 'evening', present: 'nobody', mood: 'calm', description: 'A wooden table.' },
          scene_changed: false,
          look: '',
          look_changed: false,
          outfit: [],
          memory: [],
          beat: 'The lantern glows.',
          guidance: '',
          image: { generate: true, aspect: 'square', character: 'absent', figures: [], prompt: 'A lantern on a wooden table by a window.', motion: 'The flame flickers.', shots: 'take', night: nightNow, video_night: nightNow }
        })
      )
    if (job === 'caption') {
      captionSystems.push(system)
      return say('Caption: a lantern on a wooden table by a window.')
    }
    return say('A plain still life of a pear on a plate.')
  })
})

const listen = (s: Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)))
const nodesOf = (g: Graph, type: string): Graph[string][] => Object.values(g).filter((n) => n.class_type === type)
const modelOf = (g: Graph): string => String(nodesOf(g, 'CheckpointLoaderSimple')[0]?.inputs.ckpt_name ?? nodesOf(g, 'UNETLoader')[0]?.inputs.unet_name ?? '')
const stepsOf = (g: Graph): unknown => nodesOf(g, 'KSampler')[0]?.inputs.steps

/** A made-up second family: one file holds model, text encoder and VAE. */
const familyGraph = (): Graph => ({
  '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '{{model}}' } },
  '3': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: '{{prompt}}' } },
  '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: '{{negative}}' } },
  '5': { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}', batch_size: 1 } },
  '6': { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['3', 0], negative: ['4', 0], latent_image: ['5', 0], seed: '{{seed}}', steps: '{{steps}}', cfg: '{{cfg}}', sampler_name: '{{sampler}}', scheduler: '{{scheduler}}', denoise: 1 } },
  '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['1', 2] } },
  '9': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: 'made' } }
})

async function main(): Promise<void> {
  const comfyPort = await listen(comfy)
  const modelPort = await listen(model)
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  const store = await import('../src/server/store')
  const pictures = await import('../src/server/pictures')
  const pipeline = await import('../src/server/pipeline')
  const notify = await import('../src/server/notify')
  const rulesets = await import('../src/server/rulesets')
  const packs = await import('../src/server/packs')
  const styles = await import('../src/server/styles')
  const stylemodels = await import('../src/server/stylemodels')
  const { laidOver, wholeValues } = await import('../src/server/stylescope')
  const { withTrialInputs } = await import('../src/server/trialinputs')
  const { pictureSettingsFor } = await import('../src/shared/alternates')
  const { callTool } = await import('../src/lab/tools')
  const { loadConfig } = await import('../src/lab/config')
  type Run = import('../src/lab/tools').Run

  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(pictures, {})
  pictures.adoptPictureWorkflow({ name: 'family-x', description: 'a made-up family', graph: familyGraph() })
  await store.saveSettings({
    comfy: { ...first.comfy, url: `http://127.0.0.1:${comfyPort}`, ...fixtureComfy({}), unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors', steps: 12, loras: [], livePreview: false },
    openrouter: { ...first.openrouter, writerModel: 'fake/writer', directorModel: 'fake/director', imagePromptModel: 'fake/caption', modelHistory: ['fake/writer', 'fake/director', 'fake/caption'] },
    decisions: { ...first.decisions, pictures: 'off' }
  })
  packs.ensurePictures('test')
  rulesets.saveTag({ name: 'night', about: 'Moonlit scenes', kind: 'alternate', when: 'The scene is lit only by moonlight.', alternate: { private: true } }, 'test')

  // ---- 1. the profile laid over the picture settings
  const s0 = await store.getSettings()
  check('an alternate with no profile: the settings as they are', pictureSettingsFor(s0, 'night') === s0 && pictureSettingsFor(s0, undefined) === s0)
  const withProfile = { ...s0, comfy: { ...s0.comfy, referenceWorkflow: 'some-ref', byAlternate: { night: { workflow: 'family-x', unet: 'family-two.safetensors', steps: 25 } } } }
  const laid = pictureSettingsFor(withProfile, 'night')
  check('a profile with a workflow is laid over: its workflow, model and numbers, the rest as it was', laid.comfy.workflow === 'family-x' && laid.comfy.unet === 'family-two.safetensors' && laid.comfy.steps === 25 && laid.comfy.cfg === s0.comfy.cfg, laid.comfy)
  check('and its reference workflow is its own: none when it names none', laid.comfy.referenceWorkflow === '')
  check('laid over again it gives the same', JSON.stringify(pictureSettingsFor(laid, 'night').comfy) === JSON.stringify(laid.comfy))
  check('another alternate, or none, is not touched', pictureSettingsFor(withProfile, 'other') === withProfile && pictureSettingsFor(withProfile, undefined) === withProfile)
  check('a profile without a workflow is none', pictureSettingsFor({ ...s0, comfy: { ...s0.comfy, byAlternate: { night: { workflow: '', unet: 'family-two.safetensors' } } } }, 'night').comfy.unet === 'model-a.safetensors')

  // ---- 2. the lab sets it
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
      return { error: (e as Error).message }
    }
  }
  const refused = (r: Record<string, any>): string => String(r.error ?? '')
  let r = await call('set_alternate_picture', { style: 'default', workflow: 'family-x' })
  check('without the alternate it is refused in words, naming the alternates', /needs alternate/.test(refused(r)) && /night/.test(refused(r)), r)
  r = await call('set_alternate_picture', { style: 'default', alternate: 'day', workflow: 'family-x' })
  check('an alternate that is not there is refused', /There is no alternate "day"/.test(refused(r)), r)
  r = await call('set_alternate_picture', { style: 'default', alternate: 'night' })
  check('with no value it is refused, and nothing is set', /NOTHING WAS SET/.test(refused(r)) && !(await store.savedSettings()).comfy.byAlternate?.night, r)
  r = await call('set_alternate_picture', { style: 'default', alternate: 'night', unet: 'family-two.safetensors' })
  check('the first time it needs a workflow', /no picture model of its own in this style yet/.test(refused(r)), r)
  r = await call('set_alternate_picture', { style: 'default', alternate: 'night', workflow: 'family-x', private: true })
  check('private is refused: a picture model is never private or public', /never private or public/.test(refused(r)), r)
  r = await call('set_alternate_picture', { style: 'default', alternate: 'night', workflow: PICTURE_FIXTURE, unet: 'family-one.safetensors', clip: 'family-clip.safetensors', steps: 25 })
  check('a value set under one workflow and taken by it is set', !r.error, r)
  r = await call('set_alternate_picture', { style: 'default', alternate: 'night', workflow: 'family-x', vae: 'family-vae.safetensors' })
  check('a value the workflow has no input for is refused, before anything is written', /takes no vae/.test(refused(r)) && (await store.savedSettings()).comfy.byAlternate?.night?.workflow === PICTURE_FIXTURE, r)
  r = await call('set_alternate_picture', { style: 'default', alternate: 'night', workflow: 'family-x', unet: 'family-two.safetensors', steps: 25 })
  const saved1 = await store.savedSettings()
  const p1 = saved1.comfy.byAlternate?.night
  check('it is set in Settings for the default style: its workflow, model and numbers', !r.error && p1?.workflow === 'family-x' && p1?.unet === 'family-two.safetensors' && p1?.steps === 25, { r, p1 })
  check('whole: every number of it is held', !!p1 && ['unet', 'clip', 'vae', 'steps', 'cfg', 'sampler', 'scheduler', 'negative', 'megapixels', 'loras'].every((k) => (p1 as Record<string, unknown>)[k] !== undefined) && p1.referenceWorkflow === '', p1)
  check('the standard pictures are as they were', saved1.comfy.workflow === PICTURE_FIXTURE && saved1.comfy.unet === 'model-a.safetensors' && saved1.comfy.steps === 12, saved1.comfy)
  check('its answer says the look changes (another checkpoint), and that the alternate is private', /Another checkpoint/.test(String(r.look)) && /style of its own/.test(String(r.look)) && /marked private/.test(String(r.private)), r)
  const same = await call('set_alternate_picture', { style: 'default', alternate: 'night', workflow: 'family-x', unet: 'family-two.safetensors', steps: 25 })
  check('the same values again change nothing', same.note && /Nothing to change/.test(same.note), same)
  const models = await stylemodels.modelsOf('default')
  const shown = models.picture.alternates?.night
  check('the style\'s models list it, as another model than the style\'s', shown?.workflow === 'family-x' && shown?.model === 'family-two.safetensors' && shown?.sameModel === false, models.picture)

  // ---- 3. real turns: a picture of the alternate is made with it, every other as before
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
  // the made-up family's own caption wording, so a caption written for it can be told from one for the standard model
  const familyPackId = packs.ofPicture({ comfy: { ...(await store.savedSettings()).comfy, workflow: 'family-x' } })?.id
  packs.writeOwnerText(familyPackId, 'caption.rules', 'FAMILY-X WORDING: name the lantern first.', undefined, 'test')
  const card = await store.saveCharacter({ ...store.blankCharacter(), name: 'Lantern', appearance: 'A brass lantern.', scenario: 'A cabin at evening.', firstMessage: 'A lantern stands on the table.' })
  const chat = await pipeline.createChat(card.id)
  await idle(chat.id)
  nightNow = false
  let mark = graphs.length
  let captions = captionSystems.length
  await pipeline.send(chat.id, 'Light the lantern.', { kind: 'image' })
  let after = await idle(chat.id)
  let reply = lastReply(after).swipe
  const dayGraph = graphs.slice(mark).at(-1)
  check('a picture of no alternate: the standard workflow and model', !!dayGraph && modelOf(dayGraph) === 'model-a.safetensors' && stepsOf(dayGraph) === 12 && !reply.image?.alternate && reply.image?.workflow === PICTURE_FIXTURE, { model: dayGraph && modelOf(dayGraph), image: reply.image })
  const dayCaption = captionSystems.slice(captions).at(-1) ?? ''
  nightNow = true
  mark = graphs.length
  captions = captionSystems.length
  await pipeline.send(chat.id, 'Put out the lamps.', { kind: 'image' })
  after = await idle(chat.id)
  reply = lastReply(after).swipe
  const nightGraph = graphs.slice(mark).at(-1)
  check('a picture of the alternate: its own workflow, model and numbers', !!nightGraph && nodesOf(nightGraph, 'CheckpointLoaderSimple').length === 1 && modelOf(nightGraph) === 'family-two.safetensors' && stepsOf(nightGraph) === 25, nightGraph)
  check('and its record names them', reply.image?.alternate === 'night' && reply.image?.workflow === 'family-x' && reply.image?.unet === 'family-two.safetensors', reply.image)
  const nightCaption = captionSystems.slice(captions).at(-1) ?? ''
  const familyPack = packs.ofPicture({ comfy: { ...(await store.savedSettings()).comfy, workflow: 'family-x' } })?.id
  const fixturePack = packs.ofPicture(await store.savedSettings())?.id
  check('the two workflows are in two picture packs', !!familyPack && !!fixturePack && familyPack !== fixturePack, { familyPack, fixturePack })
  check("its caption was written by its own model's wording, the other's without it", nightCaption.includes('FAMILY-X WORDING') && !!dayCaption && !dayCaption.includes('FAMILY-X WORDING'), { day: dayCaption.length, night: nightCaption.length })
  const replay = await pipeline.replayJob(chat.id, lastReply(after).id, {}, new AbortController().signal)
  check('made again, it runs with the alternate (the job carries it, the model is its own)', replay.job.alternate === 'night' && replay.job.unet === 'family-two.safetensors', replay.job)

  // ---- 4. styles: their own profiles only
  const saved2 = await store.savedSettings()
  const bare = laidOver(saved2, { image: { workflow: PICTURE_FIXTURE } })
  check("a style with picture values of its own and no profiles has none: Settings' never show through", JSON.stringify(bare.comfy.byAlternate) === '{}' && pictureSettingsFor(bare, 'night').comfy.unet === bare.comfy.unet, bare.comfy.byAlternate)
  const whole = wholeValues(saved2, undefined)
  check('a new style starts with a copy of the default style\'s profiles', whole.image.byAlternate?.night?.unet === 'family-two.safetensors', whole.image.byAlternate)
  styles.put({ id: 'plain', name: 'Plain', about: 'A made-up style.', image: whole.image, video: whole.video }, 'test')
  r = await call('set_alternate_picture', { style: 'plain', alternate: 'night', workflow: '' })
  const inPlain = laidOver(await store.savedSettings(), styles.need('plain'))
  check("taken away in a style: the alternate's pictures there are made with its own picture model, Settings' profile untouched", !r.error && pictureSettingsFor(inPlain, 'night').comfy.workflow === PICTURE_FIXTURE && (await store.savedSettings()).comfy.byAlternate?.night?.workflow === 'family-x', { r, by: inPlain.comfy.byAlternate })
  r = await call('set_alternate_picture', { style: 'plain', alternate: 'night', workflow: 'family-x', unet: 'family-one.safetensors' })
  const plainNow = styles.need('plain')
  check("set for another style: in that style's own values, Settings untouched", !r.error && plainNow.image?.byAlternate?.night?.unet === 'family-one.safetensors' && (await store.savedSettings()).comfy.byAlternate?.night?.unet === 'family-two.safetensors', { r, by: plainNow.image?.byAlternate })
  const plainModels = await stylemodels.modelsOf('plain')
  check('the Styles page reads it from the style', plainModels.picture.alternates?.night?.model === 'family-one.safetensors', plainModels.picture)

  // ---- 5. trials reach it
  const tried = await withTrialInputs({ label: 'trl-test', settings: { comfy: { unet: 'model-b.safetensors', steps: 7 } } }, () => store.getSettings())
  check('a trial\'s picture values reach the alternate\'s profile too', tried.comfy.unet === 'model-b.safetensors' && tried.comfy.byAlternate?.night?.unet === 'model-b.safetensors' && tried.comfy.byAlternate?.night?.steps === 7 && tried.comfy.byAlternate?.night?.workflow === 'family-x', tried.comfy.byAlternate)
  const named = await withTrialInputs({ label: 'trl-test', settings: { comfy: { unet: 'model-b.safetensors', byAlternate: { night: { workflow: 'family-x', unet: 'family-one.safetensors' } } } } }, () => store.getSettings())
  check('unless the trial names the profile itself', named.comfy.byAlternate?.night?.unet === 'family-one.safetensors', named.comfy.byAlternate)
  const untouched = await withTrialInputs({ label: 'trl-test', settings: { comfy: { negative: 'blurry' } } }, () => store.getSettings())
  check('a trial that tries something else leaves the profile as it is but for that', untouched.comfy.byAlternate?.night?.unet === 'family-two.safetensors' && untouched.comfy.byAlternate?.night?.negative === 'blurry', untouched.comfy.byAlternate)

  // ---- 6. taken away
  r = await call('set_alternate_picture', { style: 'default', alternate: 'night', workflow: '' })
  check('workflow "" takes it away', !r.error && (await store.savedSettings()).comfy.byAlternate?.night?.workflow === '', r)
  mark = graphs.length
  await pipeline.send(chat.id, 'Again in the dark.', { kind: 'image' })
  after = await idle(chat.id)
  const again = graphs.slice(mark).at(-1)
  check('then a picture of the alternate is made with the style\'s picture model again', !!again && modelOf(again) === 'model-a.safetensors' && lastReply(after).swipe.image?.alternate === 'night', again && modelOf(again))

  // ---- 7. a style's mark is privacy, and only that (scripts/styleprivacytest.ts checks what it does)
  r = await call('style_create', { name: 'Hidden', about: 'A made-up style.', private: true })
  check('style_create with private: true is refused in words, pointing at privacy, and no style is made', /privacy/.test(refused(r)) && !styles.list().some((s) => s.name === 'Hidden'), r)
  r = await call('style_write', { style: 'plain', image: { private: true } })
  check('style_write with image.private is refused', /image\.private/.test(refused(r)), r)
  r = await call('style_duplicate', { style: 'plain', name: 'Copy', public: true })
  check('style_duplicate with public is refused', /privacy/.test(refused(r)), r)

  console.log(`\n${passed} passed, ${failed} failed`)
  comfy.close()
  model.close()
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
