/**
 * A check of styles, slice 6 (docs/styles.md, docs/architecture.md "A style as a file"): a style written
 * to a file on one scratch data folder and read on another, empty one is told the same rules level by
 * level and step by step, names the same workflows, values and files, and a turn made in it on stand-ins
 * sends the caption writer and the motion-prompt writer the same system text as on the folder it came
 * from (the reading side runs in a child process of this script, on its own folder and stand-ins). Then,
 * on the first folder: the default style as a file; every conflict a style file meets here with each of
 * its choices (a style of the same name, its tag with other rulesets, a pack of the same id, a family
 * worded otherwise, a workflow of the same name with another graph); a missing model file reported with
 * where it comes from; a pack file of the previous version still read; a picture pack and its family
 * through a pack file; a file of a newer version refused in words; a style made of a model preset
 * (picture part, video part, both, with the workflow here, not here and here with another graph; twice;
 * a preset of text models alone); settings.json not changed by a style file brought in or a preset made
 * a style; the lab's tools refused without their main argument; the audit API's reads through the gate.
 * The default style here has no picture workflow set up (the app has no picture graph of its own): its
 * file names none, and the pictures are made in the style with a made-up picture workflow.
 * Made-up, harmless data (marker words only); ComfyUI and the text models are stand-ins on ports of this
 * script, Civitai a port nothing listens on.
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/stylefiletest.ts
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { basename, join, resolve } from 'node:path'
import type { Chat } from '../src/shared/types'

const DATA = process.env.SCENECHAT_DATA ?? ''
if (!DATA || !/scratchpad/i.test(DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA, a path with "scratchpad" in it).')
/** Set in the child that reads the file on a folder of its own (which holds that file and nothing else). */
const READS = process.env.STYLEFILETEST_READS
if (!READS && existsSync(DATA) && readdirSync(DATA).length) throw new Error('SCENECHAT_DATA has something in it already: give an empty folder.')
const OUT = process.env.STYLEFILETEST_OUT

let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)?.slice(0, 1600)}`}`)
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
const bytes = (seed: string, n: number): Buffer => Buffer.from(Array.from({ length: n }, (_v, i) => (seed.charCodeAt(i % seed.length) * (i + 7)) % 251))

// ---------- stand-ins: a ComfyUI and a text-model service of this process ----------

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const box = (type: string, ...body: Buffer[]): Buffer => {
  const b = Buffer.concat(body)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(8 + b.length, 0)
  head.write(type, 4, 'latin1')
  return Buffer.concat([head, b])
}
const words = (...n: number[]): Buffer => {
  const b = Buffer.alloc(n.length * 4)
  n.forEach((v, i) => b.writeUInt32BE(v, i * 4))
  return b
}
const MP4 = Buffer.concat([
  box('ftyp', Buffer.from('isom', 'latin1'), words(0)),
  box('moov', box('trak', box('mdia', box('mdhd', words(0, 0, 0, 24, 24)), box('hdlr', words(0, 0), Buffer.from('vide', 'latin1'), words(0, 0, 0)), box('minf', box('stbl', box('stts', words(0, 1, 24, 1)))))))
])

let lastAsked = Date.now()
type Graph = Record<string, { class_type?: string; inputs?: Record<string, unknown> }>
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
    if (url.pathname.startsWith('/object_info')) return json({})
    if (url.pathname === '/internal/logs/raw') return json({ entries: [] })
    if (url.pathname === '/upload/image') return json({ name: `upload-${graphs.length}.png`, subfolder: '' })
    if (url.pathname === '/prompt' && req.method === 'POST') {
      graphs.push((JSON.parse(Buffer.concat(chunks).toString('utf8')) as { prompt: Graph }).prompt)
      return json({ prompt_id: `p${graphs.length}` })
    }
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.split('/')[2]
      const video = Object.values(graphs[Number(id.slice(1)) - 1] ?? {}).some((n) => n.class_type === 'SaveVideo')
      return json({ [id]: { status: { completed: true, status_str: 'success' }, outputs: { '9': { images: [{ filename: `${id}.${video ? 'mp4' : 'png'}`, subfolder: '', type: 'temp' }] } } } })
    }
    if (url.pathname === '/view') {
      const video = /\.mp4$/.test(url.searchParams.get('filename') ?? '')
      res.writeHead(200, { 'content-type': video ? 'video/mp4' : 'image/png' })
      return res.end(video ? MP4 : PNG)
    }
    res.writeHead(404)
    res.end()
  })
})

const JOBS: [RegExp, string][] = [
  [/You are the DIRECTOR/, 'director'],
  [/You write the image caption/, 'caption'],
  [/You write the motion prompt/, 'motion'],
  [/You direct a short video/, 'video direction'],
  [/immersive roleplay/, 'writer']
]
const calls: { job: string; system: string }[] = []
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
    calls.push({ job, system })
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
    if (job === 'caption') return say('Caption: a red apple beside a white cup on a wooden table.')
    if (job === 'motion') return say('The apple rolls to the cup.')
    if (job === 'video direction') return say(JSON.stringify({ motion: 'The apple rolls to the cup.', shots: 'take' }))
    return say('{}')
  })
})
const listen = (s: Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)))

// ---------- made-up graphs and model files ----------

const pictureGraph = (): Graph => ({
  '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '{{model}}' } },
  '2': { class_type: 'LoraLoader', inputs: { model: ['1', 0], clip: ['1', 1], lora_name: '{{lora}}', strength_model: '{{loraStrength}}', strength_clip: '{{loraStrength}}' } },
  '3': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 1], text: '{{prompt}}' } },
  '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 1], text: '{{negative}}' } },
  '5': { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}', batch_size: 1 } },
  '6': { class_type: 'KSampler', inputs: { model: ['2', 0], positive: ['3', 0], negative: ['4', 0], latent_image: ['5', 0], seed: '{{seed}}', steps: '{{steps}}', cfg: '{{cfg}}', sampler_name: '{{sampler}}', scheduler: '{{scheduler}}', denoise: 1 } },
  '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['1', 2] } },
  '9': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: 'made' } }
})
const videoGraph = (unet: string, extra = 1): Graph => ({
  '1': { class_type: 'UNETLoader', inputs: { unet_name: unet } },
  '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
  '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
  '5': { class_type: 'EmptyVideoLatent', inputs: { width: '{{width}}', height: '{{height}}', length: '{{frames}}', batch_size: extra } },
  '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
})
const FILES = {
  picture: { at: ['checkpoints', 'pic-model.safetensors'], data: bytes('picture', 2500) },
  addon: { at: ['loras', 'pic-addon.safetensors'], data: bytes('addon', 900) },
  video: { at: ['diffusion_models', 'vid-model.safetensors'], data: bytes('video', 3100) }
}

// ---------- what both sides do ----------

async function setUp(modelsDir: string): Promise<{ comfyPort: number }> {
  const comfyPort = await listen(comfy)
  const modelPort = await listen(model)
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  const store = await import('../src/server/store')
  const { saveConfig } = await import('../src/lab/config')
  mkdirSync(store.libraryDir(), { recursive: true })
  mkdirSync(modelsDir, { recursive: true })
  // the model folder of this folder, and Civitai on a port nothing listens on
  await saveConfig({ modelsDir, civitaiHost: '127.0.0.1:5296' })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  await store.saveSettings({
    comfy: { ...first.comfy, url: `http://127.0.0.1:${comfyPort}`, loras: [], livePreview: false },
    openrouter: { ...first.openrouter, writerModel: 'fake/writer', directorModel: 'fake/director', imagePromptModel: 'fake/caption', modelHistory: ['fake/writer', 'fake/director', 'fake/caption'] }
  })
  // nothing goes anywhere but the stand-ins: read back, and stop if it is not
  const back = await store.savedSettings()
  if (back.comfy.url !== `http://127.0.0.1:${comfyPort}`) throw new Error(`The ComfyUI address is ${back.comfy.url}, not the stand-in: stopped.`)
  return { comfyPort }
}

/** What a style is on a folder: its rules step by step with every text, what it names, its values, its packs' files and wording. */
async function dumpOf(styleId: string): Promise<Record<string, unknown>> {
  const styles = await import('../src/server/styles')
  const packs = await import('../src/server/packs')
  const { styleRules } = await import('../src/server/stylerules')
  const { readRecord } = await import('../src/server/picturerecords')
  const videos = await import('../src/server/video')
  const s = styles.need(styleId)
  const r = await styleRules(styleId, { texts: true })
  const packOf = (id: string | undefined): unknown => {
    const p = id ? packs.library().find((x) => x.id === id) : undefined
    return p
      ? {
          id: p.id,
          kind: p.kind,
          family: p.family,
          wording: Object.fromEntries(Object.entries(p.wording).map(([k, v]) => [k, { text: v.text, after: !!v.after }])),
          files: (p.files ?? []).map((f) => ({ folder: f.folder, name: f.name, bytes: f.bytes, sha256: f.sha256, source: f.source, uses: f.uses })),
          familyWording: (() => {
            const fam = packs.familyOf(p.id)
            const rec = fam ? packs.familyRecords().find((x) => x.id === fam.id && x.kind === fam.kind) : undefined
            return rec ? Object.fromEntries(Object.entries(rec.wording).map(([k, v]) => [k, { text: v.text, after: !!v.after }])) : {}
          })()
        }
      : undefined
  }
  const pic = s.image?.workflow ? readRecord(s.image.workflow) : undefined
  const vid = s.video?.workflow ? await videos.loadVideoWorkflow(s.video.workflow).catch(() => undefined) : undefined
  return {
    rules: { tags: r.tags, picture: r.picture, video: r.video, steps: r.steps.map((x) => ({ step: x.step, texts: x.texts.map((t) => ({ level: t.level, of: t.of, key: t.key, mode: t.mode, told: t.told, text: t.text })) })) },
    style: { name: s.name, about: s.about, tag: s.tag, image: s.image, video: s.video },
    picturePack: packOf(r.picture.pack),
    videoPack: packOf(r.video.pack),
    pictureWorkflow: pic ? { name: pic.name, graph: pic.graph, numbers: pic.numbers } : undefined,
    videoWorkflow: vid ? { name: vid.name, graph: vid.graph } : undefined
  }
}

/** A turn sent with video in a chat in the style: what the caption writer and the motion-prompt writer were told. */
async function turnIn(styleId: string): Promise<{ caption?: string; motion?: string; workflow?: string; pictureModel?: string }> {
  const store = await import('../src/server/store')
  const pipeline = await import('../src/server/pipeline')
  const notify = await import('../src/server/notify')
  const idle = async (chatId: string): Promise<Chat> => {
    for (let i = 0; i < 2400; i++) {
      await new Promise((r) => setTimeout(r, 50))
      const chat = await store.getChat(chatId)
      if (!chat) throw new Error('the chat is gone')
      const busy =
        chat.establishing ||
        chat.messages.some((m) =>
          m.swipes.some((s) => s.status === 'writing' || s.status === 'directing' || notify.isWorking(s.id) || ['queued', 'running'].includes(s.image?.status ?? '') || ['queued', 'running'].includes(s.image?.video?.status ?? ''))
        )
      if (!busy && Date.now() - lastAsked > 1500) return chat
    }
    throw new Error('the chat was still busy after two minutes')
  }
  const card = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life', scenario: 'A kitchen at noon.', firstMessage: 'A red apple lies on the table.' })
  const chat = await pipeline.createChat(card.id, styleId)
  await idle(chat.id)
  const since = calls.length
  await pipeline.send(chat.id, 'Roll the apple.', { kind: 'video' })
  const done = await idle(chat.id)
  const turn = calls.slice(since)
  const last = [...done.messages].reverse().find((m) => m.role === 'assistant')!
  const swipe = last.swipes[last.sel]
  return {
    caption: turn.filter((c) => c.job === 'caption').at(-1)?.system,
    motion: turn.filter((c) => c.job === 'motion').at(-1)?.system,
    workflow: swipe.image?.video?.workflow,
    pictureModel: swipe.image?.unet
  }
}

// ---------- the reading side, in a child process on a folder of its own ----------

async function reader(): Promise<void> {
  await setUp(join(DATA, 'models'))
  const stylefile = await import('../src/server/stylefile')
  const store = await import('../src/server/store')
  const settingsFile = join(store.libraryDir(), 'settings.json')
  const before = readFileSync(settingsFile)
  const name = basename(READS!)
  const listed = await stylefile.listFiles()
  const c = await stylefile.check(await stylefile.readFileNamed(name))
  const r = await stylefile.importStyle(await stylefile.readFileNamed(name), {}, 'test')
  const settingsSame = Buffer.compare(before, readFileSync(settingsFile)) === 0
  const dump = await dumpOf(r.style.id)
  const turn = await turnIn(r.style.id)
  writeFileSync(OUT!, JSON.stringify({ listed, check: c, imported: { style: r.style, packs: r.packs, adopted: r.adopted, tag: r.tag }, settingsSame, dump, turn }, null, 1))
}

// ---------- the side the file comes from, and the checks ----------

async function main(): Promise<void> {
  const MODELS = join(DATA, 'models')
  await setUp(MODELS)
  const store = await import('../src/server/store')
  const videos = await import('../src/server/video')
  const pictures = await import('../src/server/pictures')
  const records = await import('../src/server/picturerecords')
  const packs = await import('../src/server/packs')
  const packfile = await import('../src/server/packfile')
  const rulesets = await import('../src/server/rulesets')
  const rules = await import('../src/server/rules')
  const styles = await import('../src/server/styles')
  const stylefile = await import('../src/server/stylefile')
  const presets = await import('../src/server/presets')
  const audit = await import('../src/server/audit')
  const { styleRules } = await import('../src/server/stylerules')
  const { sidecarOf } = await import('../src/lab/civitai')
  const { callTool } = await import('../src/lab/tools')
  const { loadConfig } = await import('../src/lab/config')
  type Run = import('../src/lab/tools').Run
  const { STYLE_FILE_FORMAT } = await import('../src/shared/stylefile')
  type PackBundle = import('../src/shared/packs').PackBundle
  type StyleBundle = import('../src/shared/stylefile').StyleBundle

  // ---- the source library: made-up model files, a picture workflow with its values, two video workflows
  for (const f of Object.values(FILES)) {
    mkdirSync(join(MODELS, ...f.at.slice(0, -1)), { recursive: true })
    writeFileSync(join(MODELS, ...f.at), f.data)
  }
  // the picture model is a file the lab downloaded: its record says where it came from
  writeFileSync(sidecarOf(join(MODELS, ...FILES.picture.at)), JSON.stringify({ modelId: 31, modelName: 'A made-up model', versionId: 301, versionName: 'v1', type: 'Checkpoint', trainedWords: [], sha256: sha(FILES.picture.data), source: 'https://example.invalid', downloadedAt: new Date().toISOString() }))
  pictures.adoptPictureWorkflow({ name: 'pic-one', description: 'a made-up picture workflow', graph: pictureGraph() })
  records.keepNumbers('pic-one', { ...records.freshNumbers('pic-one'), unet: 'pic-model.safetensors', loras: [{ name: 'pic-addon.safetensors', strength: 0.7 }], steps: 11, cfg: 3, sampler: 'euler', scheduler: 'simple', negative: 'blurry', megapixels: 1 })
  await videos.adoptVideoWorkflow({ name: 'wf-zero', description: 'the settings workflow', graph: videoGraph('vid-model.safetensors', 2) })
  await videos.adoptVideoWorkflow({ name: 'wf-one', description: 'the style workflow', graph: videoGraph('vid-model.safetensors') })
  const vbase = videos.cleanVideoSettings((await store.getSettings()).video)
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'wf-zero', seconds: 4, fps: 16 }), parts: 1 }) })
  await packs.ensure(await store.getSettings(), rulesets.library(), 'test')
  packs.ensurePictures('test')
  const picturePack = packs.library().find((p) => p.kind === 'picture' && p.picture?.workflow === 'pic-one')!.id
  packs.describe(picturePack, { family: 'Pic Family' }, 'test')
  const videoPack = (await packs.create({ name: 'Video One', workflow: 'wf-one', about: 'A made-up video model.', family: 'Vid Family' }, 'test')).id
  packs.writeText(picturePack, 'caption.extra', '- MARK-PICPACK-EXTRA', { origin: 'tested', mode: 'after' }, 'test')
  packs.writeFamilyText('pic-family', 'caption.rules', '- MARK-PICFAM-RULES', 'after', 'test')
  packs.writeText(videoPack, 'video.rules', '- MARK-VIDPACK-RULES', { origin: 'tested', mode: 'in place' }, 'test')
  packs.writeFamilyText('vid-family', 'video.default', '- MARK-VIDFAM-DEFAULT', 'after', 'test')
  const made = styles.create('Sample', 'test')
  styles.put({ id: made.id, about: 'A made-up style.', image: { workflow: 'pic-one', steps: 7 }, video: { workflow: 'wf-one', seconds: 5, fps: 24 } }, 'test')
  styles.writeOwn(made.id, 'writer', '- MARK-OWN-WRITER', undefined, 'test')
  styles.writeOwn(made.id, 'director', '- MARK-OWN-DIRECTOR', undefined, 'test')
  styles.writeOwn(made.id, 'caption', '- MARK-OWN-CAPTION', undefined, 'test')
  styles.writeOwn(made.id, 'caption', '- MARK-OWN-CAPTION-FAMILY', 'family:pic-family', 'test')
  styles.writeOwn(made.id, 'video', '- MARK-OWN-VIDEO', undefined, 'test')
  styles.writeOwn(made.id, 'video', '- MARK-OWN-VIDEO-PACK', videoPack, 'test')
  styles.writeOwn(made.id, 'line', '- MARK-OWN-LINE', undefined, 'test')
  rulesets.writePart([made.tag!], 'video', '- MARK-OWN-VIDEO-OTHERPACK', true, 'test', '', 'some-other-pack')
  // a ruleset of another tag worded for the style's video pack: not the style's, and not in its file
  rulesets.saveTag({ name: 'other-tone', about: 'A made-up kind of story.', kind: 'always-on' }, 'test')
  rulesets.createRuleset(['other-tone'], 'other', 'test')
  rulesets.writePart(['other-tone'], 'video', '- MARK-OTHER-VIDEO', undefined, 'test', '', videoPack)
  const settingsFile = join(store.libraryDir(), 'settings.json')

  // ---- 1. the file
  const written = await stylefile.writeStyleFile(made.id, 'test')
  const file = JSON.parse(readFileSync(written.path, 'utf8')) as StyleBundle
  check('the style file is written into the folder of style files, beside the packs folder', written.path.startsWith(join(DATA, 'styles')) && existsSync(written.path), written.path)
  check('named -private while its texts are not rated', /\.style-private\.json$/.test(written.file), written.file)
  check('it says it is a style file, of version 1', file.format === STYLE_FILE_FORMAT && file.version === 1)
  check('it holds the style with its values', file.style.id === made.id && file.style.image?.workflow === 'pic-one' && file.style.image?.steps === 7 && file.style.video?.workflow === 'wf-one' && file.style.video?.seconds === 5)
  check('the picture pack with its workflow, the values kept with it, its wording and its family', file.picture?.pack.id === picturePack && file.picture.workflows[0]?.name === 'pic-one' && file.picture.workflows[0]?.kept?.steps === 11 && !!file.picture.workflows[0]?.graph && !!file.picture.pack.wording['caption.extra'] && file.picture.family?.id === 'pic-family' && !!file.picture.family.wording['caption.rules'], { pack: file.picture?.pack.id, wf: file.picture?.workflows.map((w) => [w.name, w.kept]), fam: file.picture?.family?.id })
  check('the video pack with its workflow, wording and family', file.video?.pack.id === videoPack && file.video.workflows.map((w) => w.name).join() === 'wf-one' && !!file.video.pack.wording['video.rules'] && file.video.family?.id === 'vid-family')
  check('the packs carry no ruleset texts: those of other tags are left out, and said so', !file.picture?.rulesets && !file.video?.rulesets && file.leftOut.some((l) => /of other tags worded for the style's packs/.test(l)), file.leftOut)
  check('its own rules: the tag and the ruleset of the tag alone, with every part and the family and pack versions', file.rules?.tag.name === made.tag && Object.keys(file.rules?.ruleset?.parts ?? {}).sort().join() === 'caption,director,line,video,writer' && !!file.rules?.ruleset?.captionFor?.['family:pic-family'] && !!file.rules?.ruleset?.videoFor?.[videoPack], file.rules)
  check('a text worded for a pack that is not in the file is left out, and said so', !file.rules?.ruleset?.videoFor?.['some-other-pack'] && file.leftOut.some((l) => /worded for a pack that is not in the file/.test(l)))
  check('the file says what it does not carry', file.leftOut.some((l) => /saved trials/.test(l)) && file.leftOut.some((l) => /shared wording of the blocks/.test(l)))
  check('no model file, key or chat is in it', !JSON.stringify(file).includes('a-test-key') && !('chats' in file) && !('settings' in file))
  check('the model files of its packs, with where one comes from', (file.picture?.pack.files ?? []).some((f) => f.name === 'pic-model.safetensors' && f.source?.site === 'civitai' && f.sha256 === sha(FILES.picture.data)) && (file.picture?.pack.files ?? []).some((f) => f.name === 'pic-addon.safetensors') && (file.video?.pack.files ?? []).some((f) => f.name === 'vid-model.safetensors'), [file.picture?.pack.files, file.video?.pack.files])
  check('styles:files lists it with the style it holds', (await stylefile.listFiles()).some((f) => f.file === written.file && f.style?.id === made.id))

  // ---- 2. the round trip: read on another, empty folder, in a process of its own
  const source = await dumpOf(made.id)
  const sourceTurn = await turnIn(made.id)
  check('on the source, the turn was made with the style\'s workflows and told its rules (rule isolation: not the caption part worded for the family, which is archive)', sourceTurn.workflow === 'wf-one' && !!sourceTurn.caption?.includes('MARK-PICPACK-EXTRA') && !sourceTurn.caption?.includes('MARK-OWN-CAPTION-FAMILY') && !!sourceTurn.motion?.includes('MARK-OWN-VIDEO-PACK'), { wf: sourceTurn.workflow, cap: sourceTurn.caption?.match(/MARK-[A-Z-]+/g), mot: sourceTurn.motion?.match(/MARK-[A-Z-]+/g) })
  const READER = `${DATA}-reader`
  if (existsSync(READER) && readdirSync(READER).length) throw new Error(`${READER} has something in it already.`)
  mkdirSync(join(READER, 'styles'), { recursive: true })
  copyFileSync(written.path, join(READER, 'styles', written.file))
  const out = `${READER}-result.json`
  const child = spawnSync(process.execPath, [resolve(__dirname, '..', 'node_modules', 'tsx', 'dist', 'cli.mjs'), resolve(__filename)], {
    env: { ...process.env, SCENECHAT_DATA: READER, STYLEFILETEST_READS: join(READER, 'styles', written.file), STYLEFILETEST_OUT: out },
    stdio: 'inherit',
    timeout: 300_000
  })
  check('the reading side ran on its own folder', child.status === 0 && existsSync(out), { status: child.status, error: child.error?.message })
  const read = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as Record<string, any>) : {}
  check('there, the folder lists the file', (read.listed ?? []).some((f: { file: string }) => f.file === written.file))
  check('there, the check finds nothing that needs a choice', read.check && !read.check.conflicts.length && !read.check.problems.length, read.check && { c: read.check.conflicts, p: read.check.problems })
  const missing = (read.check?.files ?? []) as { name: string; state: string; source?: { site: string; versionId?: number }; pack: string }[]
  check('there, every model file is missing, and the one that names a place says where it comes from', missing.length === 3 && missing.every((f) => f.state === 'missing') && missing.find((f) => f.name === 'pic-model.safetensors')?.source?.versionId === 301, missing)
  check('the style came in under the same id there (it is free), with its tag', read.imported?.style?.id === made.id && read.imported?.tag === made.tag, read.imported)
  check('settings.json there is as it was before the style came in', read.settingsSame === true)
  const same = (what: string, a: unknown, b: unknown): void => check(what, JSON.stringify(a) === JSON.stringify(b), { here: a, there: b })
  same('styleRules there and here: the same texts, in the same order, at the same levels and modes, told alike', source.rules, read.dump?.rules)
  same('the same values', source.style, read.dump?.style)
  same('the same picture workflow, graph and kept values', source.pictureWorkflow, read.dump?.pictureWorkflow)
  same('the same video workflow and graph', source.videoWorkflow, read.dump?.videoWorkflow)
  same('the same picture pack: wording, family wording and files', source.picturePack, read.dump?.picturePack)
  same('the same video pack: wording, family wording and files', source.videoPack, read.dump?.videoPack)
  check('a turn there: the caption writer is sent the same system text as here', !!sourceTurn.caption && sourceTurn.caption === read.turn?.caption, { here: sourceTurn.caption?.length, there: read.turn?.caption?.length })
  check('and the motion-prompt writer the same system text', !!sourceTurn.motion && sourceTurn.motion === read.turn?.motion, { here: sourceTurn.motion?.length, there: read.turn?.motion?.length })
  check('and the turn was made with the same workflows and model', sourceTurn.workflow === read.turn?.workflow && sourceTurn.pictureModel === read.turn?.pictureModel, [sourceTurn, read.turn].map((t) => [t?.workflow, t?.pictureModel]))

  // ---- 3. the default style as a file
  const settingsBefore = readFileSync(settingsFile)
  const def = await stylefile.writeStyleFile('default', 'test')
  check('the default style is written too: what Settings has, with no picture workflow set up (none named, none carried)', def.bundle.fromDefault === true && def.bundle.style.image?.workflow === '' && !def.bundle.picture && def.bundle.video?.pack.video.workflow === 'wf-zero' && def.bundle.style.video?.seconds === 4, { image: def.bundle.style.image?.workflow, v: def.bundle.style.video?.workflow })
  check('it says so', def.bundle.leftOut.some((l) => /default style/.test(l) && /names no picture workflow/.test(l)) && def.bundle.leftOut.some((l) => /no picture workflow set up/.test(l)), def.bundle.leftOut)
  let c = await stylefile.check(def.path.endsWith('.json') ? readFileSync(def.path, 'utf8') : '')
  check('read here: a style named Default is here, and the video pack, each a choice', c.conflicts.some((x) => /named "Default Public"/.test(x)) && c.conflicts.some((x) => /^The video pack \(choices under video\)/.test(x)), c.conflicts)
  const defIn = await stylefile.importStyle(readFileSync(def.path, 'utf8'), { name: 'rename', video: { pack: 'copy', workflows: 'rename' } }, 'test')
  // every style holds its values (style-owns-models): '' (no picture workflow) held as the style's own; a part a preset leaves out is the default style's, copied (these three checks asserted the old shape)
  check('brought in: a style of its own, under a free name, that holds the values and names no picture workflow', defIn.style.id !== 'default' && defIn.style.name === 'Default Public 2' && defIn.style.image !== undefined && (defIn.style.image.workflow ?? '') === '' && defIn.style.video?.workflow === 'wf-zero-2', defIn.style)
  check('the copy of its video pack holds the workflow under its new name', packs.ofWorkflow('wf-zero-2')?.id === defIn.packs[0] && (await videos.loadVideoWorkflow('wf-zero-2')).graph['5']?.inputs?.batch_size === 2)
  check('settings.json is not changed by a style file brought in', Buffer.compare(settingsBefore, readFileSync(settingsFile)) === 0)

  // ---- 4. what a file meets here, with each choice
  const text = readFileSync(written.path, 'utf8')
  // the text for a pack that is not in the file is the one thing the tag here has more than the file: without it, they hold the same
  rulesets.clearPart([made.tag!], 'video', 'test', 'some-other-pack')
  c = await stylefile.check(text)
  check('the same file here: a style of the same name, a picture pack and a video pack of the same id, each a choice', c.conflicts.length === 3 && c.conflicts.some((x) => /named "Sample"/.test(x)) && c.conflicts.some((x) => /^The picture pack/.test(x)) && c.conflicts.some((x) => /^The video pack/.test(x)), c.conflicts)
  check('the tag here with the same rules: no choice, the style gets a tag of its own', c.tag?.state === 'same' && !!c.tag.becomes && c.tag.becomes !== made.tag, c.tag)
  check('nothing is written while a choice is open', /needs a choice/.test(await thrown(() => stylefile.importStyle(text, {}, 'test'))) && styles.list().length === 3)
  const listedBefore = styles.list().length
  const sameName = await stylefile.importStyle(text, { name: 'same', picture: { pack: 'copy', workflows: 'rename' }, video: { pack: 'copy', workflows: 'rename' } }, 'test')
  check('name "same": beside it under the same name, a free id; pack "copy" with workflows "rename": under ids and names of their own', sameName.style.name === 'Sample' && sameName.style.id !== made.id && sameName.style.image?.workflow === 'pic-one-2' && sameName.style.video?.workflow === 'wf-one-2' && styles.list().length === listedBefore + 1, sameName.style)
  check('the copied picture workflow keeps the file\'s values', records.readRecord('pic-one-2')?.numbers?.steps === 11 && records.readRecord('pic-one-2')?.numbers?.unet === 'pic-model.safetensors')
  check('its own rules are written under its tag, the pack versions under the copied packs\' ids', (() => {
    const r = rulesets.library().rulesets.find((x) => x.tags.length === 1 && x.tags[0] === sameName.tag)
    const vp = packs.ofWorkflow('wf-one-2')!.id
    return !!r && r.parts.writer?.text === '- MARK-OWN-WRITER' && r.videoFor?.[vp]?.text === '- MARK-OWN-VIDEO-PACK' && !!r.captionFor?.['family:pic-family'] && !r.videoFor?.[videoPack]
  })())
  const renamedIn = await stylefile.importStyle(text, { name: 'rename', picture: { pack: 'copy', workflows: 'rename' }, video: { pack: 'copy', workflows: 'rename' } }, 'test')
  check('name "rename": under a free name', renamedIn.style.name === 'Sample 2', renamedIn.style.name)

  // the tag here with other rules
  styles.writeOwn(made.id, 'writer', '- MARK-OWN-WRITER-CHANGED', undefined, 'test')
  c = await stylefile.check(text, { name: 'rename', picture: { pack: 'copy', workflows: 'rename' }, video: { pack: 'copy', workflows: 'rename' } })
  check('the tag here with other rules is a choice, never merged', c.tag?.state === 'differs' && c.conflicts.some((x) => /never merged/.test(x)), c.tag)
  const own = await stylefile.importStyle(text, { name: 'rename', tag: 'own', picture: { pack: 'copy', workflows: 'rename' }, video: { pack: 'copy', workflows: 'rename' } }, 'test')
  check('tag "own": a tag of its own under a free name, with the file\'s rules; the tag here is as it was', own.tag !== made.tag && rulesets.library().rulesets.find((x) => x.tags.join() === own.tag)?.parts.writer?.text === '- MARK-OWN-WRITER' && rulesets.library().rulesets.find((x) => x.tags.join() === made.tag)?.parts.writer?.text === '- MARK-OWN-WRITER-CHANGED', own.tag)
  const skip = await stylefile.importStyle(text, { name: 'rename', tag: 'skip', picture: { pack: 'copy', workflows: 'rename' }, video: { pack: 'copy', workflows: 'rename' } }, 'test')
  check('tag "skip": a tag of its own without rules', !!skip.tag && skip.tag !== made.tag && !rulesets.library().rulesets.some((x) => x.tags.includes(skip.tag)))

  // a pack of the same id: replace
  c = await stylefile.check(text, { name: 'rename', tag: 'own', picture: { pack: 'replace' }, video: { pack: 'replace' } })
  check('pack "replace": the packs here are replaced, their workflows the same', !c.conflicts.length && c.picture?.workflows[0]?.state === 'same' && c.video?.workflows[0]?.state === 'same', c.conflicts)

  // a family worded otherwise here
  packs.writeFamilyText('pic-family', 'caption.rules', '- MARK-PICFAM-CHANGED', 'in place', 'test')
  c = await stylefile.check(text, { name: 'rename', tag: 'own', picture: { pack: 'replace' }, video: { pack: 'replace' } })
  check('the picture family worded otherwise here is a choice', c.picture?.family?.state === 'differs' && c.conflicts.some((x) => /family pic-family/.test(x)), c.picture?.family)
  await stylefile.importStyle(text, { name: 'rename', tag: 'own', picture: { pack: 'replace', family: 'mine' }, video: { pack: 'replace' } }, 'test')
  check('family "mine": the wording here stays', packs.familyRecords().find((f) => f.id === 'pic-family')?.wording['caption.rules']?.text === '- MARK-PICFAM-CHANGED')
  await stylefile.importStyle(text, { name: 'rename', tag: 'own', picture: { pack: 'replace', family: 'replace' }, video: { pack: 'replace' } }, 'test')
  const fam = packs.familyRecords().find((f) => f.id === 'pic-family')?.wording['caption.rules']
  check('family "replace": the file\'s wording, with its mode', fam?.text === '- MARK-PICFAM-RULES' && fam.after === true, fam)

  // a workflow of the same name with another graph
  await videos.adoptVideoWorkflow({ name: 'wf-one', description: 'changed', graph: videoGraph('vid-model.safetensors', 3) })
  c = await stylefile.check(text, { name: 'rename', tag: 'own', picture: { pack: 'replace' }, video: { pack: 'replace' } })
  check('a video workflow of the same name with another graph is a choice', c.video?.workflows[0]?.state === 'differs' && c.conflicts.some((x) => /with another graph/.test(x)), c.conflicts)
  const mine = await stylefile.importStyle(text, { name: 'rename', tag: 'own', picture: { pack: 'replace' }, video: { pack: 'replace', workflows: 'mine' } }, 'test')
  check('workflows "mine": the one here is used, its graph as it was', mine.style.video?.workflow === 'wf-one' && (await videos.loadVideoWorkflow('wf-one')).graph['5']?.inputs?.batch_size === 3)
  const ren = await stylefile.importStyle(text, { name: 'rename', tag: 'own', picture: { pack: 'replace' }, video: { pack: 'copy', workflows: 'rename' } }, 'test')
  check('workflows "rename": the file\'s under a name of its own, and the style names that one', !!ren.style.video?.workflow && ren.style.video.workflow !== 'wf-one' && (await videos.loadVideoWorkflow(ren.style.video.workflow)).graph['5']?.inputs?.batch_size === 1, ren.style.video)
  await stylefile.importStyle(text, { name: 'rename', tag: 'own', picture: { pack: 'replace' }, video: { pack: 'replace', workflows: 'replace' } }, 'test')
  check('workflows "replace": the file\'s graph in place of the one here', (await videos.loadVideoWorkflow('wf-one')).graph['5']?.inputs?.batch_size === 1)
  // a picture workflow of the same name with other values
  records.keepNumbers('pic-one', { ...records.keptNumbers('pic-one'), steps: 30 })
  c = await stylefile.check(text, { name: 'rename', tag: 'own', picture: { pack: 'replace' }, video: { pack: 'replace' } })
  check('a picture workflow of the same name with other kept values is a choice too', c.picture?.workflows[0]?.state === 'differs', c.picture?.workflows)
  check('settings.json is still as it was', Buffer.compare(settingsBefore, readFileSync(settingsFile)) === 0)

  // a file that is not one, and a file of a newer version
  check('a style file of a newer version is refused in words', /written by a newer version of the app \(file version 9; this app reads up to 1\)/.test(await thrown(() => stylefile.check({ ...file, version: 9 }))))
  check('a pack file given as a style file is told so', /That is a pack file/.test(await thrown(() => stylefile.check(file.video))))
  check('a pack file of a newer version is refused in words', /newer version of the app \(file version 7; this app reads up to 3\)/.test(await thrown(() => packfile.check({ ...file.video!, version: 7 }))))

  // ---- 5. pack files: a picture pack and its family, and a file of the previous version
  const picBundle = await packfile.exportBundle(picturePack, 'test')
  check('a picture pack\'s file: version 3 (rule isolation), its workflow with the values kept with it, its family and its caption texts', picBundle.version === 3 && picBundle.workflows[0]?.kept?.steps === 30 && picBundle.family?.id === 'pic-family' && (picBundle.rulesets?.texts ?? []).some((t) => t.part === 'caption' && t.family), { v: picBundle.version, kept: picBundle.workflows[0]?.kept?.steps, fam: picBundle.family?.id, texts: picBundle.rulesets?.texts.map((t) => [t.tags, t.part, t.family]) })
  check('with no picture workflow there is no picture pack (and so no file of one)', !packs.ofPicture({ comfy: { workflow: '' } } as never) && !packs.library().some((p) => p.kind === 'picture' && !p.picture?.workflow))
  const picIn = await packfile.importBundle(picBundle, { pack: 'copy', workflows: 'rename' }, 'test')
  check('it comes in beside the one here: a picture workflow of its own with the same graph and values', picIn.pack.kind === 'picture' && picIn.pack.picture?.workflow !== 'pic-one' && JSON.stringify(records.readRecord(picIn.pack.picture!.workflow)?.graph) === JSON.stringify(records.readRecord('pic-one')?.graph) && records.readRecord(picIn.pack.picture!.workflow)?.numbers?.steps === 30, picIn.pack.picture)
  check('its family is the same here, so nothing of it is a choice', picIn.check.family?.state === 'same', picIn.check.family)
  const vidBundle = await packfile.exportBundle(videoPack, 'test')
  const old: PackBundle = { ...structuredClone(vidBundle), version: 1 }
  delete old.family
  old.rulesets = { tags: vidBundle.rulesets?.tags ?? [], texts: (vidBundle.rulesets?.texts ?? []).filter((t) => !t.part && !t.family) }
  const oldIn = await packfile.importBundle(old, { pack: 'copy', workflows: 'rename', tags: 'mine' }, 'test')
  check('a pack file of version 1 still comes in, its texts as the video part for the pack', oldIn.pack.id !== videoPack && rulesets.library().rulesets.find((r) => r.tags.join() === 'other-tone')?.videoFor?.[oldIn.pack.id]?.text === '- MARK-OTHER-VIDEO', oldIn.pack.id)

  // ---- 6. a style made of a model preset
  const settingsBeforePresets = readFileSync(settingsFile)
  const preset = async (o: Record<string, unknown>): Promise<string> => (await presets.importPreset({ format: 'scene-chat-preset', version: 1, files: [], ...o })).preset.id
  const imageOnly = await preset({ name: 'Look A', description: 'A made-up look.', image: { unet: 'u-a.safetensors', clip: 'c-a.safetensors', vae: 'v-a.safetensors', steps: 13, cfg: 4, loras: [{ name: 'l-a.safetensors', strength: 0.5 }], loraLibrary: [{ name: 'l-b.safetensors', strength: 1, when: 'A made-up moment.' }] }, wording: { blocks: ['caption.rules', 'director.extra'], rewritten: [{ id: 'caption.rules', text: 'PRESET WORDING' }, { id: 'director.extra', text: 'PRESET WORDING TWO' }] } })
  const captionRulesBefore = rules.sharedText('caption.rules')
  const a1 = await stylefile.fromPreset(imageOnly, 'test')
  check('a preset\'s picture part: a style with those values, naming no picture workflow, a tag of its own, the preset named', !a1.existed && a1.style.name === 'Look A' && a1.style.about === 'A made-up look.' && a1.style.image?.workflow === '' && a1.style.image?.steps === 13 && a1.style.image?.unet === 'u-a.safetensors' && !!a1.style.tag && a1.style.fromPreset === imageOnly && a1.style.video?.workflow === (await store.savedSettings()).video.workflow, a1.style)
  check('what a style does not take is said: the old picture keys; the saved wording is written nowhere, with the level it could go to', a1.notCarried.some((x) => /loraLibrary/.test(x)) && a1.wording.find((w) => w.block === 'caption.rules')?.level.includes('picture pack') === true && a1.wording.find((w) => w.block === 'director.extra')?.level.includes('shared block') === true && rules.sharedText('caption.rules') === captionRulesBefore, { n: a1.notCarried, w: a1.wording })
  const again = await stylefile.fromPreset(imageOnly, 'test')
  check('called twice: it says the style is there and makes none', again.existed && again.style.id === a1.style.id && styles.list().filter((s) => s.fromPreset === imageOnly).length === 1)
  const vs = videos.cleanVideoSettings({ ...videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'wf-new', seconds: 6, fps: 20 }) })
  const videoOnly = await preset({ name: 'Motion B', description: '', video: { settings: vs, workflows: [{ name: 'wf-new', description: 'not here yet', graph: videoGraph('vid-model.safetensors', 4) }] } })
  const b1 = await stylefile.fromPreset(videoOnly, 'test')
  check('a preset\'s video part with a workflow that is not here: it is adopted, and the style names it', b1.adopted.join() === 'wf-new' && b1.style.video?.workflow === 'wf-new' && b1.style.video?.seconds === 6 && b1.style.image?.steps === (await store.savedSettings()).comfy.steps && !!(await videos.loadVideoWorkflow('wf-new')), b1)
  const vs2 = videos.cleanVideoSettings({ ...videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'wf-zero', seconds: 3 }) })
  const bothHere = await preset({ name: 'Both C', description: '', image: { unet: 'u-c.safetensors', clip: 'c-c.safetensors', vae: 'v-c.safetensors' }, video: { settings: vs2, workflows: [{ name: 'wf-zero', description: 'the same graph', graph: videoGraph('vid-model.safetensors', 2) }] }, text: { writerModel: 'fake/writer', directorModel: 'fake/director' } })
  const c1 = await stylefile.fromPreset(bothHere, 'test')
  check('both parts, the workflow here with the same graph: nothing adopted, the style names it; the text models are said to stay', !c1.adopted.length && c1.style.video?.workflow === 'wf-zero' && c1.style.image?.unet === 'u-c.safetensors' && c1.notCarried.some((x) => /text models/.test(x)), c1)
  const otherGraph = await preset({ name: 'Both D', description: '', image: { unet: 'u-d.safetensors', clip: 'c-d.safetensors', vae: 'v-d.safetensors' }, video: { settings: vs2, workflows: [{ name: 'wf-zero', description: 'another graph', graph: videoGraph('vid-model.safetensors', 5) }] } })
  const d1 = await stylefile.fromPreset(otherGraph, 'test')
  const dName = d1.style.video?.workflow ?? ''
  check('the workflow here with another graph: the preset\'s comes in under a free name, the style names that one, the one here is as it was', d1.renamed['wf-zero'] === dName && dName !== 'wf-zero' && (await videos.loadVideoWorkflow(dName)).graph['5']?.inputs?.batch_size === 5 && (await videos.loadVideoWorkflow('wf-zero')).graph['5']?.inputs?.batch_size === 2, d1)
  const textOnly = await preset({ name: 'Words E', description: '', text: { writerModel: 'fake/writer', directorModel: 'fake/director' } })
  const count = styles.list().length
  check('a preset of text models alone makes no style, and says so', /text models alone/.test(await thrown(() => stylefile.fromPreset(textOnly, 'test'))) && styles.list().length === count)
  check('settings.json is not changed by a preset made a style', Buffer.compare(settingsBeforePresets, readFileSync(settingsFile)) === 0)
  check('the presets are as they were: they still apply', (await presets.list()).length === 5)

  // ---- 7. the lab's tools: refused without their main argument, and the check through the tool
  const run: Run = { id: 'lab-test', signal: new AbortController().signal, config: await loadConfig() } as unknown as Run
  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    try {
      const r = (await callTool(name, JSON.stringify(args), run, false)) as Record<string, unknown>
      // a refusal comes back as the tool's error, which the orchestrator reads
      return typeof r?.error === 'string' ? { threw: r.error } : r
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  const filesBefore = readdirSync(join(DATA, 'styles')).length
  const stylesBefore = styles.list().length
  for (const [tool, what] of [
    ['style_export', 'style'],
    ['style_import_check', 'file'],
    ['style_import', 'file'],
    ['style_from_preset', 'preset']
  ] as const) {
    const r = await call(tool, {})
    check(`${tool} without its ${what} is refused in words, and nothing is made`, typeof r.threw === 'string' && new RegExp(`The ${what} did not arrive`).test(r.threw as string), r)
  }
  check('nothing was written by those calls', readdirSync(join(DATA, 'styles')).length === filesBefore && styles.list().length === stylesBefore)
  const listedByTool = await call('style_files', {})
  check('style_files lists the files', Array.isArray(listedByTool.files) && (listedByTool.files as unknown[]).length === 2, listedByTool)
  const byTool = await call('style_import_check', { file: written.file, name: 'rename', tag: 'own', picture_pack: 'copy', picture_workflows: 'rename', video_pack: 'copy', video_workflows: 'rename' })
  check('style_import_check with the choices: it can come in, and nothing was changed', byTool.canComeIn === true && byTool.nothingWasChanged === true && styles.list().length === stylesBefore, byTool.needsAChoice ?? byTool.threw)
  const overByTool = await call('style_import', { file: written.file, name: 'rename', tag: 'own', picture_pack: 'replace', video_pack: 'copy', video_workflows: 'rename' })
  check('style_import does not replace: that is pack_import_over\'s, with the owner', /only adds/.test(String(overByTool.threw)), overByTool)
  const inByTool = await call('style_import', { file: written.file, name: 'rename', tag: 'own', picture_pack: 'copy', picture_workflows: 'rename', video_pack: 'copy', video_workflows: 'rename' })
  check('style_import brings it in', typeof inByTool.cameIn === 'string' && styles.list().length === stylesBefore + 1, inByTool.threw ?? inByTool.cameIn)
  const presetByTool = await call('style_from_preset', { preset: imageOnly })
  check('style_from_preset of a preset made a style before names that style', presetByTool.made === false && presetByTool.style === a1.style.id, presetByTool)

  // ---- 8. the audit API: the reads through the gate, with no text that is not rated
  const base = async (name: string, ...args: unknown[]): Promise<unknown> => {
    if (name === 'styles:files') return stylefile.listFiles()
    if (name === 'styles:check') return stylefile.check(await stylefile.readFileNamed(args[0]))
    throw new Error(`the test has no ${name}`)
  }
  const seenFiles = await audit.call('styles:files', [], 0, base)
  check('styles:files through the gate: the files listed, sizes as they are', Array.isArray(seenFiles.result) && (seenFiles.result as { bytes: number }[]).every((f) => typeof f.bytes === 'number'), seenFiles.result)
  const seenCheck = await audit.call('styles:check', [written.file], 0, base)
  const flat = JSON.stringify(seenCheck.result)
  check('styles:check through the gate: no wording that is not rated', !flat.includes('MARK-') && seenCheck.screen.withheld.unrated > 0, { unrated: seenCheck.screen.withheld.unrated })
  check('and its counts and states as they are', Array.isArray((seenCheck.result as Record<string, any>)?.rules) && (seenCheck.result as Record<string, any>).rules.every((x: { characters: unknown }) => typeof x.characters === 'number'))

  // the rules a style is told stay readable after all of it
  check('styleRules of the source style still reads', (await styleRules(made.id)).steps.length === 5)
  console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nall ${passed} passed`)
  process.exit(failed ? 1 : 0)
}

if (READS)
  reader()
    .then(() => process.exit(0))
    .catch((e) => {
      console.error(e)
      process.exit(1)
    })
else
  main().catch((e) => {
    console.error(e)
    process.exit(1)
  })
