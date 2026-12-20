/**
 * Fills an empty scratch data folder with made-up, harmless data for looking at the Styles page and
 * Settings, Images (slice 5 of styles), and keeps a stand-in ComfyUI and a stand-in text model running
 * for the app's server to talk to while it is looked at. Nothing here is a real service.
 *
 * What it makes, through the server's own functions (only library/settings.json is written by hand, before
 * anything else, so that the stand-in ComfyUI is the only one the folder knows):
 * - two adopted picture workflows beside picture workflow A, a made-up one of scripts/picturefixtures.ts
 *   (one that takes its files from the page,
 *   one whose files are fixed in its graph) and three adopted video workflows, with their model packs,
 *   in two picture families and two video families;
 * - wording at every level: the shared blocks as shipped, a family's text said after the shared one
 *   and another said in its place, a pack's own text, and each style's own rules (one worded for a
 *   family);
 * - three styles: the default one under another name, Style A (the second picture family and another
 *   video workflow) and Style B, a duplicate of it;
 * - two characters (a still life, a walk in a park), one starting in Style A, and three chats in
 *   different styles, one with a turn.
 * The screen (the rating of texts) is off, as in a new folder.
 *
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/styledemo.ts <comfy port> <text model port>
 * It prints READY when the folder is filled and the stand-ins are up, and runs until it is stopped.
 * Run again on a filled folder, it only starts the stand-ins.
 */
import { createServer } from 'node:http'
import { adoptPictureFixtures, fixtureComfy, PICTURE_FIXTURE } from './picturefixtures'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Chat } from '../src/shared/types'

const data = process.env.SCENECHAT_DATA
if (!data || !/scratchpad/i.test(data)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA, a path with "scratchpad" in it).')
const comfyPort = Number(process.argv[2])
const modelPort = Number(process.argv[3])
if (!comfyPort || !modelPort) throw new Error('Name the two ports: npx tsx scripts/styledemo.ts <comfy port> <text model port>')
const fresh = !existsSync(data) || readdirSync(data).length === 0

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
let lastAsked = Date.now()

// ---- a ComfyUI that renders at once and answers node info for the loaders the workflows use
type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>
const graphs: Graph[] = []
const NODES: Record<string, Record<string, unknown>> = {
  UNETLoader: { unet_name: [['model-a.safetensors', 'model-b.safetensors'], {}], weight_dtype: [['default', 'fp8'], {}] },
  CLIPLoader: { clip_name: [['encoder-a.safetensors'], {}], type: [['one', 'two'], {}] },
  VAELoader: { vae_name: [['decoder-a.safetensors'], {}] },
  KSampler: { sampler_name: [['euler', 'heun'], {}], scheduler: [['simple', 'normal'], {}] },
  LoraLoaderModelOnly: { lora_name: [['addon-a.safetensors', 'addon-b.safetensors'], {}] },
  // the loaders of the second family's workflow: other node classes, other files
  UnetLoaderGGUF: { unet_name: [['model-x-q4.gguf', 'model-x-q8.gguf'], {}] },
  CLIPLoaderGGUF: { clip_name: ['COMBO', { options: ['encoder-x.gguf'] }], type: [['one'], {}] },
  LoraLoaderX: { lora_name: [['addon-x1.safetensors', 'addon-x2.safetensors'], {}] },
  SamplerX: { sampler_name: [['sampler-x'], {}], scheduler: [['schedule-x', 'simple'], {}] },
  CheckpointLoaderSimple: { ckpt_name: [['fixed-one.safetensors'], {}] }
}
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
    if (url.pathname === '/system_stats') return json({ devices: [{ name: 'stand-in', vram_free: 6 * 2 ** 30, vram_total: 8 * 2 ** 30 }], system: { argv: [] } })
    if (url.pathname === '/queue') return json({ queue_running: [], queue_pending: [] })
    if (url.pathname.startsWith('/object_info/')) {
      const node = decodeURIComponent(url.pathname.split('/')[2])
      return json(NODES[node] ? { [node]: { input: { required: NODES[node] } } } : {})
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
    if (url.pathname === '/free' || url.pathname === '/interrupt') return json({})
    res.writeHead(404)
    res.end()
  })
})

// ---- text models that do each job with a fixed, harmless answer
const JOBS: [RegExp, string][] = [
  [/You are the DIRECTOR/, 'director'],
  [/You write the image caption/, 'caption'],
  [/You write the motion prompt/, 'motion'],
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
      return json({ data: ['standin/writer', 'standin/director', 'standin/caption'].map((id) => ({ id, name: id, context_length: 200000, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: [], pricing: { prompt: '0', completion: '0' } })) })
    if (!url.pathname.endsWith('/chat/completions')) {
      // balances, voices and anything else: nothing here
      res.writeHead(404)
      return res.end()
    }
    const asked = JSON.parse(body) as { stream?: boolean; messages: { role: string; content: unknown }[] }
    const say = (content: string): void => {
      if (asked.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ provider: 'Stand-in', choices: [{ delta: { content } }] })}\n\n`)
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
    if (job === 'caption') return say('A red apple beside a white cup on a wooden table.')
    if (job === 'motion') return say('The apple rolls to the cup.')
    return say('{}')
  })
})

const listen = (s: ReturnType<typeof createServer>, port: number): Promise<void> => new Promise((r) => s.listen(port, '127.0.0.1', () => r()))

async function fill(): Promise<void> {
  // the only file written by hand: the stand-in ComfyUI, and nothing that starts one
  // (the settings live in the library folder: store.ts reads library/settings.json)
  mkdirSync(join(data!, 'library'), { recursive: true })
  writeFileSync(join(data!, 'library', 'settings.json'), JSON.stringify({ comfy: { url: `http://127.0.0.1:${comfyPort}`, autoStart: false, launcherPath: '', backgroundCommand: '' }, screen: { auto: false, lab: false } }, null, 2))

  const store = await import('../src/server/store')
  const videos = await import('../src/server/video')
  const pictures = await import('../src/server/pictures')
  const pipeline = await import('../src/server/pipeline')
  const notify = await import('../src/server/notify')
  const rulesets = await import('../src/server/rulesets')
  const packs = await import('../src/server/packs')
  const styles = await import('../src/server/styles')

  mkdirSync(store.libraryDir(), { recursive: true })
  const first = await store.getSettings()
  // nothing goes on unless the app reads the stand-in's address: a turn below would otherwise reach a real ComfyUI
  if (first.comfy.url !== `http://127.0.0.1:${comfyPort}` || first.comfy.autoStart) throw new Error(`The settings do not name the stand-in ComfyUI (they name ${first.comfy.url}). Nothing was made.`)
  await store.setKey('openrouter', 'a-stand-in-key')
  // picture model A: a made-up picture workflow (the app has no picture graph of its own)
  adoptPictureFixtures(await import('../src/server/pictures'))
  await store.saveSettings({
    comfy: { ...first.comfy, url: `http://127.0.0.1:${comfyPort}`, ...fixtureComfy(), unet: 'model-a.safetensors', clip: 'encoder-a.safetensors', vae: 'decoder-a.safetensors', sampler: 'euler', scheduler: 'simple', loras: [], livePreview: false },
    openrouter: { ...first.openrouter, writerModel: 'standin/writer', directorModel: 'standin/director', imagePromptModel: 'standin/caption', modelHistory: ['standin/writer', 'standin/director', 'standin/caption'] }
  })
  styles.ensure('the demo')

  // ---- the workflows
  const videoGraph = (unet: string): Graph => ({
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unet } },
    '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
    '5': { class_type: 'EmptyVideoLatent', inputs: { width: '{{width}}', height: '{{height}}', length: '{{frames}}' } },
    '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
  })
  for (const w of ['a', 'b', 'c']) await videos.adoptVideoWorkflow({ name: `video-wf-${w}`, description: `Made-up video workflow ${w.toUpperCase()}.`, graph: videoGraph(`video-${w}.safetensors`) })
  const vbase = videos.cleanVideoSettings((await store.getSettings()).video)
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'video-wf-a', seconds: 5, fps: 24 }), parts: 1, highLength: 2 }) })
  // a picture workflow of another family, whose loaders are other node classes; and one whose files are fixed in its graph
  pictures.adoptPictureWorkflow({
    name: 'picture-wf-x',
    description: 'Made-up picture workflow X.',
    graph: {
      '1': { class_type: 'UnetLoaderGGUF', inputs: { unet_name: '{{model}}' } },
      '2': { class_type: 'LoraLoaderX', inputs: { model: ['1', 0], lora_name: '{{lora}}', strength_model: '{{loraStrength}}' } },
      '10': { class_type: 'CLIPLoaderGGUF', inputs: { clip_name: '{{clip}}', type: 'one' } },
      '3': { class_type: 'CLIPTextEncode', inputs: { clip: ['10', 0], text: '{{prompt}}' } },
      '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['10', 0], text: '{{negative}}' } },
      '5': { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}', batch_size: 1 } },
      '6': { class_type: 'SamplerX', inputs: { model: ['2', 0], positive: ['3', 0], negative: ['4', 0], latent_image: ['5', 0], seed: '{{seed}}', steps: '{{steps}}', cfg: '{{cfg}}', sampler_name: '{{sampler}}', scheduler: '{{scheduler}}' } },
      '11': { class_type: 'VAELoader', inputs: { vae_name: '{{vae}}' } },
      '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['11', 0] } },
      '9': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: 'made' } }
    }
  })
  pictures.adoptPictureWorkflow({
    name: 'picture-wf-fixed',
    description: 'Made-up picture workflow with its files fixed in the graph.',
    graph: {
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'fixed-one.safetensors' } },
      '3': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: '{{prompt}}' } },
      '5': { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}', batch_size: 1 } },
      '6': { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['3', 0], negative: ['3', 0], latent_image: ['5', 0], seed: '{{seed}}', steps: 8, cfg: 2, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
      '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['1', 2] } },
      '9': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: 'made' } }
    }
  })

  // the values kept with workflow X: it was in force once, with its own files (store.saveSettings keeps them with it), and workflow A came back
  const before = (await store.savedSettings()).comfy
  await store.saveSettings({ comfy: { ...before, workflow: 'picture-wf-x', unet: 'model-x-q4.gguf', clip: 'encoder-x.gguf', vae: 'decoder-a.safetensors', sampler: 'sampler-x', scheduler: 'schedule-x', steps: 12, cfg: 3, loras: [{ name: 'addon-x1.safetensors', strength: 0.8 }] } })
  await store.saveSettings({ comfy: { ...(await store.savedSettings()).comfy, workflow: PICTURE_FIXTURE } })
  if ((await store.savedSettings()).comfy.unet !== 'model-a.safetensors') throw new Error('picture workflow A did not get its values back')

  // ---- the packs and their families
  await packs.ensure(await store.getSettings(), rulesets.library(), 'the demo')
  packs.ensurePictures('the demo')
  packs.describe(packs.ofWorkflow('video-wf-a')!.id, { name: 'Video model A', family: 'Video family one' }, 'the demo')
  const packB = (await packs.create({ name: 'Video model B', workflow: 'video-wf-b', about: 'A made-up video model.', family: 'Video family one' }, 'the demo')).id
  const packC = (await packs.create({ name: 'Video model C', workflow: 'video-wf-c', about: 'A made-up video model.', family: 'Video family two' }, 'the demo')).id
  const pictureOf = (workflow: string): string => packs.library().find((p) => p.kind === 'picture' && (p.picture?.workflow ?? '') === workflow)!.id
  packs.describe(pictureOf(PICTURE_FIXTURE), { name: 'Picture model A', family: 'Picture family one' }, 'the demo')
  packs.describe(pictureOf('picture-wf-x'), { name: 'Picture model X', family: 'Picture family two' }, 'the demo')
  packs.describe(pictureOf('picture-wf-fixed'), { name: 'Picture model F', family: 'Picture family two' }, 'the demo')

  // ---- wording at every level: a family's text after the shared one, another in its place, a pack's own
  packs.writeFamilyText('picture-family-one', 'caption.extra', '- Keep the light soft and even.\n- Name the time of day.', 'after', 'the demo')
  packs.writeFamilyText(
    'picture-family-two',
    'caption.rules',
    [
      'Describe the picture for a model of picture family two:',
      '- Start with the main object and where it stands.',
      '- Then the surface it stands on, then the background.',
      '- Name each colour plainly: red, white, light brown.',
      '- Say the light: where it comes from and how soft it is.',
      '- Keep to what is seen. No feelings, no story.',
      '- One paragraph, at most eighty words.',
      '- Write it as one flowing description, not as a list.',
      '- End with the view: from the front, from above, from the side.'
    ].join('\n'),
    'in place',
    'the demo'
  )
  packs.writeFamilyText('video-family-one', 'video.rules', '- Keep the camera steady unless the scene asks for a move.', 'after', 'the demo')
  packs.writeText(pictureOf('picture-wf-x'), 'caption.extra', '- Name the material of each object: wood, glass, cloth.', { origin: 'tested', mode: 'after' }, 'the demo')
  void packB
  void packC

  // ---- the styles: the default one under another name, Style A, and Style B duplicated from it
  styles.put({ id: 'default', name: 'Everyday', about: 'Plain pictures and calm videos, as Settings has them.' }, 'the demo')
  const a = styles.create('Style A', 'the demo')
  styles.put({ id: a.id, about: 'Picture model X and video model C: brighter, closer views.', image: { workflow: 'picture-wf-x' }, video: { workflow: 'video-wf-c' } }, 'the demo')
  styles.writeOwn(a.id, 'writer', '- Keep each reply to three short paragraphs.', undefined, 'the demo')
  styles.writeOwn(a.id, 'director', '- Prefer close views of the objects on the table.\n- Keep the background simple.', undefined, 'the demo')
  styles.writeOwn(a.id, 'caption', '- Describe the light before anything else.', 'family:picture-family-two', 'the demo')
  styles.writeOwn('default', 'writer', '- Use plain, everyday words.', undefined, 'the demo')
  styles.writeOwn('default', 'caption', '- Mention the table in every picture.', undefined, 'the demo')
  const b = styles.duplicate(a.id, 'Style B', 'the demo', '', true)
  styles.put({ id: b.id, about: 'Style A with its own direction.' }, 'the demo')
  styles.writeOwn(b.id, 'director', '- Prefer wide views of the whole room.', undefined, 'the demo')
  // a tag of a moment with rules of its own, for looking at a style with it
  rulesets.saveTag({ name: 'evening', about: 'The scene is in the evening.', kind: 'always-on' }, 'the demo')
  rulesets.createRuleset(['evening'], 'Evening scenes.', 'the demo')
  rulesets.writePart(['evening'], 'caption', '- The light is warm and low.', undefined, 'the demo')

  // ---- characters and chats
  const still = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life', scenario: 'A kitchen table at noon.', firstMessage: 'A red apple lies on the kitchen table beside a white cup.' })
  const walk = await store.saveCharacter({ ...store.blankCharacter(), name: 'Park walk', scenario: 'A path through a park in spring.', firstMessage: 'The path winds between green lawns and a small pond.', style: a.id })
  const idle = async (chatId: string): Promise<Chat> => {
    for (let i = 0; i < 2400; i++) {
      await new Promise((r) => setTimeout(r, 50))
      const chat = await store.getChat(chatId)
      if (!chat) throw new Error('the chat is gone')
      const busy = chat.establishing || chat.messages.some((m) => m.swipes.some((s) => s.status === 'writing' || s.status === 'directing' || notify.isWorking(s.id) || ['queued', 'running'].includes(s.image?.status ?? '')))
      if (!busy && Date.now() - lastAsked > 2000) return chat
    }
    throw new Error('the chat was still busy after two minutes')
  }
  const c1 = await pipeline.createChat(still.id)
  await idle(c1.id)
  await pipeline.send(c1.id, 'Look at the table.', { kind: 'text' })
  await idle(c1.id)
  const c2 = await pipeline.createChat(walk.id)
  await idle(c2.id)
  const c3 = await pipeline.createChat(still.id, b.id)
  await idle(c3.id)
  console.log(`filled: styles ${styles.list().map((s) => s.id).join(', ')}; chats ${[c1.id, c2.id, c3.id].join(', ')}`)
}

async function main(): Promise<void> {
  await listen(comfy, comfyPort)
  await listen(model, modelPort)
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  if (fresh) await fill()
  console.log(`READY comfy=${comfyPort} model=${modelPort} pid=${process.pid}`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
