/**
 * Fills an empty scratch data folder with made-up, harmless data for looking at the pages of rule
 * isolation, slice D (docs/rule-isolation.md): the Rules page's rules for each model and its archive,
 * the Styles page's models in one place, and the chat's mark on a picture made with no rules for its
 * model. It keeps a stand-in ComfyUI and a stand-in text model running for the app's server to talk to
 * while it is looked at. Nothing here is a real service, and every text is a made-up, harmless line
 * about an apple on a table.
 *
 * What it makes, through the server's own functions (only library/settings.json is written by hand, before
 * anything else, so that the stand-in ComfyUI is the only one the folder knows; it is read back before
 * anything runs):
 * - two picture models (A, a made-up picture workflow of scripts/picturefixtures.ts, with its rules;
 *   picture workflow X with none) and three video
 *   models: A with workflows for all three kinds of input (from a picture, first-and-last, continue) and
 *   a fourth of the same model for the videos of the alternate night, B and C;
 * - per input type: A's texts for "from a picture" (tested), its first-and-last texts copied from them
 *   (untested), none for continue; one of A's texts is the owner's own edit (untested); B's rules copied
 *   from the archive (untested); C none; A's test scenes named; picture model A's rules tested;
 * - the archive: the shared texts as the app ships them, and a family's text from before;
 * - styles: the default one ("Everyday": the night profile of the same video model, which applies) and
 *   Style A (picture model X, video model C, and video model B as its alternate video model, its own);
 *   a ruleset of a moment with add-ons and a picture model it keeps but which is not applied;
 * - a character and two chats with a picture turn each: one in the default style (guided), one in
 *   Style A, whose picture model has no rules, so its picture carries the mark.
 * The screen (the rating of texts) is off, as in a new folder.
 *
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/isolationdemo.ts <comfy port> <text model port>
 * It prints READY when the folder is filled and the stand-ins are up, and runs until it is stopped.
 * Run again on a filled folder, it only starts the stand-ins.
 */
import { createServer } from 'node:http'
import { adoptPictureFixtures, fixtureComfy, PICTURE_FIXTURE } from './picturefixtures'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import type { Chat } from '../src/shared/types'

const data = process.env.SCENECHAT_DATA
if (!data || !/scratchpad/i.test(data)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA, a path with "scratchpad" in it).')
const comfyPort = Number(process.argv[2])
const modelPort = Number(process.argv[3])
if (!comfyPort || !modelPort) throw new Error('Name the two ports: npx tsx scripts/isolationdemo.ts <comfy port> <text model port>')
const fresh = !existsSync(data) || readdirSync(data).length === 0

// ---- a drawn picture: a red ball on a light table under a soft sky, so a screenshot has something to show
const CRC = new Int32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})
const crc32 = (b: Buffer): number => {
  let c = -1
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}
const chunk = (type: string, body: Buffer): Buffer => {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length, 0)
  head.write(type, 4, 'latin1')
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0)
  return Buffer.concat([head, body, tail])
}
function drawn(w: number, h: number, hue: number): Buffer {
  const rows: Buffer[] = []
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 3)
    for (let x = 0; x < w; x++) {
      const table = y > h * 0.62
      const t = y / h
      let r = table ? 196 - t * 40 : 150 + t * 60
      let g = table ? 160 - t * 40 : 170 + t * 50
      let b = table ? 120 - t * 30 : 205 + t * 20
      const dx = (x - w * 0.5) / (w * 0.16)
      const dy = (y - h * 0.55) / (w * 0.16)
      const d = dx * dx + dy * dy
      if (d < 1) {
        const shade = 1 - 0.45 * Math.max(0, dx * 0.6 + dy * 0.8)
        r = (200 + hue) * shade
        g = 40 * shade
        b = 50 * shade
      } else if (table && Math.abs(dy - 0.95) < 0.12 && Math.abs(dx) < 1.1) {
        r *= 0.8
        g *= 0.8
        b *= 0.8
      }
      row[1 + x * 3] = Math.max(0, Math.min(255, r))
      row[2 + x * 3] = Math.max(0, Math.min(255, g))
      row[3 + x * 3] = Math.max(0, Math.min(255, b))
    }
    rows.push(row)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
}
const PICTURES = [drawn(768, 768, 0), drawn(768, 768, 40)]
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
  UnetLoaderGGUF: { unet_name: [['model-x-q4.gguf', 'model-x-q8.gguf'], {}] },
  CLIPLoaderGGUF: { clip_name: ['COMBO', { options: ['encoder-x.gguf'] }], type: [['one'], {}] },
  LoraLoaderX: { lora_name: [['addon-x1.safetensors', 'addon-x2.safetensors'], {}] },
  SamplerX: { sampler_name: [['sampler-x'], {}], scheduler: [['schedule-x', 'simple'], {}] }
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
      const n = Number((url.searchParams.get('filename') ?? 'p1').replace(/\D/g, '')) || 1
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(PICTURES[n % PICTURES.length])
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
    if (job === 'writer') return say('The apple rolls slowly toward the white cup, and stops at its rim.')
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
    if (job === 'caption') return say('A red apple on a light wooden table, soft daylight from the left, plain blue wall behind.')
    if (job === 'motion') return say('The apple rolls to the cup.')
    return say('{}')
  })
})

const listen = (s: ReturnType<typeof createServer>, port: number): Promise<void> => new Promise((r) => s.listen(port, '127.0.0.1', () => r()))

async function fill(): Promise<void> {
  // the only file written by hand: the stand-in ComfyUI, and nothing that starts one (store.ts reads library/settings.json)
  mkdirSync(join(data!, 'library'), { recursive: true })
  const settingsFile = join(data!, 'library', 'settings.json')
  writeFileSync(settingsFile, JSON.stringify({ comfy: { url: `http://127.0.0.1:${comfyPort}`, autoStart: false, launcherPath: '', backgroundCommand: '' }, screen: { auto: false, lab: false } }, null, 2))
  const readBack = JSON.parse(readFileSync(settingsFile, 'utf8')) as { comfy?: { url?: string } }
  if (readBack.comfy?.url !== `http://127.0.0.1:${comfyPort}`) throw new Error('library/settings.json does not name the stand-in ComfyUI. Nothing was made.')

  const store = await import('../src/server/store')
  const videos = await import('../src/server/video')
  const pictures = await import('../src/server/pictures')
  const pipeline = await import('../src/server/pipeline')
  const notify = await import('../src/server/notify')
  const rulesets = await import('../src/server/rulesets')
  const packs = await import('../src/server/packs')
  const styles = await import('../src/server/styles')
  const modelrules = await import('../src/server/modelrules')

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

  // ---- the workflows: video model A in four (from a picture, first-and-last, continue, one with an add-on for the videos of the alternate night), B and C
  const videoGraph = (unet: string, o: { end?: boolean; extend?: boolean; lora?: string } = {}): Graph => ({
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unet } },
    ...(o.lora ? { '6': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: o.lora, strength_model: 1 } } } : {}),
    '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
    ...(o.end ? { '7': { class_type: 'LoadImage', inputs: { image: '{{lastImage}}' } } } : {}),
    ...(o.extend ? { '8': { class_type: 'LoadVideo', inputs: { file: '{{previous}}' } } } : {}),
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
    '5': { class_type: 'EmptyVideoLatent', inputs: { width: '{{width}}', height: '{{height}}', length: '{{frames}}' } },
    '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
  })
  await videos.adoptVideoWorkflow({ name: 'video-wf-a', description: 'Made-up video workflow A.', graph: videoGraph('video-a.safetensors') })
  await videos.adoptVideoWorkflow({ name: 'video-wf-a-end', description: 'Made-up workflow A, first-and-last.', graph: videoGraph('video-a.safetensors', { end: true }) })
  await videos.adoptVideoWorkflow({ name: 'video-wf-a-ext', description: 'Made-up workflow A, continue.', graph: videoGraph('video-a.safetensors', { extend: true }) })
  await videos.adoptVideoWorkflow({ name: 'video-wf-a-more', description: 'Made-up workflow A with an add-on.', graph: videoGraph('video-a.safetensors', { lora: 'addon-a.safetensors' }) })
  for (const w of ['b', 'c']) await videos.adoptVideoWorkflow({ name: `video-wf-${w}`, description: `Made-up video workflow ${w.toUpperCase()}.`, graph: videoGraph(`video-${w}.safetensors`) })
  const vbase = videos.cleanVideoSettings((await store.getSettings()).video)
  const std = { ...videos.profileOf(vbase, 'standard'), workflow: 'video-wf-a', endWorkflow: 'video-wf-a-end', extendWorkflow: 'video-wf-a-ext', seconds: 5, fps: 24 }
  const withStd = videos.withProfile(vbase, 'standard', std)
  rulesets.saveTag({ name: 'night', about: 'Moonlit scenes', kind: 'alternate', when: 'The scene is lit only by moonlight.' }, 'the demo')
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...videos.withProfile(withStd, 'night', { ...videos.profileOf(withStd, 'night'), workflow: 'video-wf-a-more' }), parts: 1, highLength: 2 }) })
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
      // the decoder is named in the graph: a style keeps no decoder of its own
      '11': { class_type: 'VAELoader', inputs: { vae_name: 'decoder-a.safetensors' } },
      '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['11', 0] } },
      '9': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: 'made' } }
    }
  })
  const before = (await store.savedSettings()).comfy
  await store.saveSettings({ comfy: { ...before, workflow: 'picture-wf-x', unet: 'model-x-q4.gguf', clip: 'encoder-x.gguf', vae: 'decoder-a.safetensors', sampler: 'sampler-x', scheduler: 'schedule-x', steps: 12, cfg: 3, loras: [] } })
  await store.saveSettings({ comfy: { ...(await store.savedSettings()).comfy, workflow: PICTURE_FIXTURE } })

  // ---- the models (packs)
  await packs.ensure(await store.getSettings(), rulesets.library(), 'the demo')
  packs.ensurePictures('the demo')
  const packA = packs.ofWorkflow('video-wf-a')!.id
  packs.describe(packA, { name: 'Video model A', about: 'A made-up video model with a workflow for each kind of video.', family: 'Video family one' }, 'the demo')
  // ensure puts the workflows of Settings into the pack already; one it left out is put in by its role
  for (const [wf, role] of [
    ['video-wf-a-end', 'end'],
    ['video-wf-a-ext', 'extend'],
    ['video-wf-a-more', 'more']
  ] as const)
    if (packs.ofWorkflow(wf)?.id !== packA) await packs.setWorkflow(packA, wf, role, 'the demo')
  const packB = (await packs.create({ name: 'Video model B', workflow: 'video-wf-b', about: 'A made-up video model.', family: 'Video family one' }, 'the demo')).id
  const packC = (await packs.create({ name: 'Video model C', workflow: 'video-wf-c', about: 'A made-up video model.' }, 'the demo')).id
  const pictureOf = (workflow: string): string => packs.library().find((p) => p.kind === 'picture' && (p.picture?.workflow ?? '') === workflow)!.id
  const picA = pictureOf(PICTURE_FIXTURE)
  const picX = pictureOf('picture-wf-x')
  packs.describe(picA, { name: 'Picture model A', about: 'A made-up picture model.', family: 'Picture family one' }, 'the demo')
  packs.describe(picX, { name: 'Picture model X', about: 'A made-up picture model with no rules yet.' }, 'the demo')

  // ---- the archive: a family's text from before (the shared texts are the app's own)
  packs.writeFamilyText('video-family-one', 'video.rules', '- Keep the camera steady unless the scene asks for a move.', 'after', 'the demo')
  packs.writeFamilyText('picture-family-one', 'caption.extra', '- Keep the light soft and even.\n- Name the time of day.', 'after', 'the demo')

  // ---- the rules of each model, per input type
  const write = (pack: string, block: string, text: string): void => void packs.writeText(pack, block, text, { origin: 'tested', tested: true }, 'the demo')
  write(picA, 'caption.rules', 'Describe the picture for picture model A:\n- Start with the main object and where it stands.\n- Then the surface, then the background.\n- Name each colour plainly.\n- One paragraph, at most eighty words.')
  write(picA, 'caption.standard', '- Name what each figure wears in a few plain words.')
  write(picA, 'caption.alternate', '- Keep to what is seen, in plain words.')
  write(packA, 'video.rules', 'Describe the motion for video model A:\n- Say what moves first, then what follows.\n- One camera move at most, named plainly.\n- Keep to what changes from the first frame.')
  write(packA, 'video.opening', '{{first}}\n---\n- Keep the first frame to one sentence.')
  write(packA, 'video.dialogue', 'They say: "{{words}}"')
  write(packA, 'director.video', '- About one action fits in a five-second clip.')
  // first-and-last: copied from its texts for "from a picture" (untested on that input type)
  packs.copyTexts({ from: packA, to: packA, fromInput: 'main', input: 'end', blocks: ['video.rules', 'video.opening', 'video.dialogue'] }, (await import('../src/server/rules')).archivedShared, 'the lab (pack_copy)')
  // the owner's own edit of one of A's texts (untested)
  modelrules.ownerWrite(packA, 'video.default', 'main', 'The usual video prompt for model A:\n1. The first frame, in one sentence.\n2. What moves, in order.\n3. What the camera does.')
  // B: copied from the archive (untested); C: nothing
  modelrules.ownerCopy({ from: 'archive', to: packB, input: 'main', blocks: ['video.rules'] })
  // A's test scenes
  packs.setRegression(packA, 'main', 'apple-roll-set', 'the demo')
  packs.setRegression(picA, 'main', 'still-life-set', 'the demo')
  void packC

  // ---- the styles
  styles.put({ id: 'default', name: 'Everyday', about: 'Plain pictures and calm videos, as Settings has them.' }, 'the demo')
  const a = styles.create('Style A', 'the demo')
  styles.put({ id: a.id, about: 'Picture model X and video model C.', image: { workflow: 'picture-wf-x' }, video: { workflow: 'video-wf-c', byAlternate: { night: { workflow: 'video-wf-b' } } } }, 'the demo')
  styles.writeOwn(a.id, 'writer', '- Keep each reply to three short paragraphs.', undefined, 'the demo')
  styles.writeOwn('default', 'writer', '- Use plain, everyday words.', undefined, 'the demo')
  styles.writeOwn('default', 'video', '- Keep the apple in view the whole time.', packA, 'the demo')
  // a moment with add-ons, and a picture model it keeps from before which is not applied
  rulesets.saveTag({ name: 'evening', about: 'The scene is in the evening.', kind: 'always-on' }, 'the demo')
  rulesets.createRuleset(['evening'], 'Evening scenes.', 'the demo')
  rulesets.writePart(['evening'], 'writer', '- The light is warm and low.', undefined, 'the demo')
  rulesets.writePart(['evening'], 'video', '- Let the light change slowly.', undefined, 'the demo', '', packA)
  rulesets.writePart(['evening'], 'video', '- Let the evening light fall across the table.', undefined, 'the demo')
  await rulesets.writeUses(['evening'], { model: 'model-b.safetensors', loras: [{ name: 'addon-b.safetensors', strength: 0.7 }] }, 'the demo')

  // ---- a character and two chats with a picture turn each
  const still = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life', scenario: 'A kitchen table at noon.', firstMessage: 'A red apple lies on the kitchen table beside a white cup.' })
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
  await pipeline.send(c1.id, 'Look at the table.', { kind: 'image' })
  await idle(c1.id)
  const c2 = await pipeline.createChat(still.id, a.id)
  await idle(c2.id)
  await pipeline.send(c2.id, 'Look at the table.', { kind: 'image' })
  const done = await idle(c2.id)
  const last = [...done.messages].reverse().find((m) => m.role === 'assistant')
  const img = last?.swipes[last.sel].image
  console.log(`filled: models ${packs.library().map((p) => p.id).join(', ')}; styles ${styles.list().map((s) => s.id).join(', ')}; chats ${c1.id} (default), ${c2.id} (Style A, unguided: ${img?.unguided?.length ?? 0} blocks)`)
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
