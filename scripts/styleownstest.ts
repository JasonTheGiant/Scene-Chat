/**
 * A check of "every style owns its models" (docs/styles.md, docs/rule-isolation.md): a style's video
 * model for an alternate (here a made-up one, "night") may be another checkpoint, and every style holds all its picture and video values. On a scratch
 * data folder with made-up text models and a made-up ComfyUI, with made-up, harmless chats (an apple on a
 * table) and made-up model files of three video checkpoints (a, b and c).
 * What it is for: a style whose night profile is of another checkpoint makes its night videos with it
 * (its own end workflow included) and the motion prompt reads that pack's rules, while its other videos
 * are made with its video model and read that one's; the alternate model's end workflow of another model is
 * refused when written and not used when kept; a ruleset naming a workflow of another checkpoint than the
 * style's video models is still not applied; pinning at the start gives every style from before its
 * values as a turn read them, backs the styles file up, writes its record, and does nothing at a second
 * start; after it a change of Settings (set_video with style "default") moves no other style; a new and a
 * duplicated style hold every value (the reference workflow among them); a video model picked on the page
 * brings its pack's workflows. The default style's pictures are made with a made-up picture workflow
 * (scripts/picturefixtures.ts).
 * Run: SCENECHAT_DATA=<an empty scratch folder> node --import tsx scripts/styleownstest.ts
 */
import { createServer, type Server } from 'node:http'
import { adoptPictureFixtures, fixtureComfy } from './picturefixtures'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Chat, Swipe } from '../src/shared/types'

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
    if (url.pathname.startsWith('/object_info/')) {
      const node = url.pathname.split('/')[2]
      const lists: Record<string, Record<string, unknown>> = {
        UNETLoader: { unet_name: [['model-a.safetensors', 'model-b.safetensors'], {}] },
        CLIPLoader: { clip_name: [['clip.safetensors'], {}] },
        VAELoader: { vae_name: [['vae.safetensors'], {}] },
        KSampler: { sampler_name: [['euler'], {}], scheduler: [['simple'], {}] },
        LoraLoaderModelOnly: { lora_name: [['lora-x.safetensors'], {}] }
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

/** The alternate the director marks the next picture and its video as (made-up), or none: the standard path. */
let marked: string | undefined
/** What every text model was told during a turn (the system parts), to see which pack's rules a motion prompt read. */
let told: string[] = []
const JOBS: [RegExp, string][] = [
  [/You are the DIRECTOR/, 'director'],
  [/You write the image caption/, 'caption'],
  [/You write the motion prompt/, 'motion'],
  [/You direct a short video/, 'video direction'],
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
    if (job === 'motion' || job === 'video direction') told.push(system)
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
          image: { generate: true, aspect: 'square', ...(marked ? { [marked]: true, [`video_${marked}`]: true } : {}), character: 'absent', figures: [], prompt: 'A red apple beside a white cup on a wooden table.', motion: 'The apple rolls to the cup.', shots: 'take' }
        })
      )
    if (job === 'caption') return say('Caption: a red apple beside a white cup on a wooden table.')
    if (job === 'motion') return say('The apple rolls to the cup.')
    if (job === 'video direction') return say(JSON.stringify({ motion: 'The apple rolls to the cup.', shots: 'take' }))
    return say('{}')
  })
})

const listen = (s: Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)))
const unetOf = (g: Graph): string => String(Object.values(g).find((n) => n.class_type === 'UNETLoader')?.inputs?.unet_name ?? '')
const lorasOf = (g: Graph): string[] => Object.values(g).filter((n) => /lora/i.test(n.class_type ?? '')).map((n) => String(n.inputs?.lora_name ?? ''))
const isVideo = (g: Graph): boolean => Object.values(g).some((n) => n.class_type === 'SaveVideo')
/** JSON with its keys in order, so two objects built in another order compare equal. */
const sorted = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : x))

async function main(): Promise<void> {
  const comfyPort = await listen(comfy)
  const modelPort = await listen(model)
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  const store = await import('../src/server/store')
  const videos = await import('../src/server/video')
  const pipeline = await import('../src/server/pipeline')
  const notify = await import('../src/server/notify')
  const rulesets = await import('../src/server/rulesets')
  const styles = await import('../src/server/styles')
  const stylepin = await import('../src/server/stylepin')
  const packs = await import('../src/server/packs')
  const stylemodels = await import('../src/server/stylemodels')
  const { laidOver } = await import('../src/server/stylescope')
  const { holdsAll } = await import('../src/shared/styles')
  const { callTool } = await import('../src/lab/tools')
  const { loadConfig } = await import('../src/lab/config')
  type Run = import('../src/lab/tools').Run

  // ---- the app as a scratch library has it: the address of the made-up ComfyUI written and read back before anything runs
  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(await import('../src/server/pictures'))
  await store.saveSettings({
    comfy: { ...first.comfy, url: `http://127.0.0.1:${comfyPort}`, ...fixtureComfy(), unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors', loras: [], livePreview: false, steps: 20 },
    openrouter: { ...first.openrouter, writerModel: 'fake/writer', directorModel: 'fake/director', imagePromptModel: 'fake/caption', modelHistory: ['fake/writer', 'fake/director', 'fake/caption'] }
  })
  const settingsFile = join(store.libraryDir(), 'settings.json')
  const readBack = JSON.parse(readFileSync(settingsFile, 'utf8')) as { comfy: { url: string } }
  if (readBack.comfy.url !== `http://127.0.0.1:${comfyPort}`) throw new Error(`settings.json holds the ComfyUI address ${readBack.comfy.url}, not the made-up one: stopped before anything ran.`)
  // a made-up alternate: a style may make its videos with a video model of its own
  rulesets.saveTag({ name: 'night', about: 'Moonlit scenes', kind: 'alternate', when: 'The scene is lit only by moonlight.' }, 'test')

  const videoGraph = (unet: string, lora?: string, end = false): Graph => ({
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unet } },
    ...(lora ? { '6': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: lora, strength_model: 1 } } } : {}),
    '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
    ...(end ? { '7': { class_type: 'LoadImage', inputs: { image: '{{lastImage}}' } } } : {}),
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
    '5': { class_type: 'EmptyVideoLatent', inputs: { width: '{{width}}', height: '{{height}}', length: '{{frames}}' } },
    '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
  })
  // made-up models: a (the video model), b (another checkpoint, a style's alternate video model), c (a third, named by a ruleset)
  for (const [name, unet, lora] of [
    ['wf-a', 'video-a.safetensors'],
    ['wf-a-end', 'video-a.safetensors'],
    ['wf-b', 'video-b.safetensors'],
    ['wf-b-end', 'video-b.safetensors'],
    ['wf-b-move', 'video-b.safetensors', 'lora-move.safetensors'],
    ['wf-c', 'video-c.safetensors']
  ] as [string, string, string?][])
    await videos.adoptVideoWorkflow({ name, description: 'test', graph: videoGraph(unet, lora, name.endsWith('-end')) })
  const vbase = videos.cleanVideoSettings((await store.getSettings()).video)
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'wf-a', endWorkflow: 'wf-a-end', seconds: 5, fps: 24 }), parts: 1, highLength: 2 }) })
  await packs.ensure(await store.getSettings(), rulesets.library(), 'test')
  const packA = packs.ofWorkflow('wf-a')!
  const packB = await packs.create({ name: 'Made-up B', workflow: 'wf-b' }, 'test')
  await packs.setWorkflow(packB.id, 'wf-b-end', 'end', 'test')
  packs.writeText(packA.id, 'video.rules', 'MARKER-A-MOTION', { origin: 'tested', tested: true }, 'test', 'test')
  packs.writeText(packB.id, 'video.rules', 'MARKER-B-MOTION', { origin: 'tested', tested: true }, 'test', 'test')
  check('scratch packs: the video model and another checkpoint, each with its end workflow', !!packA && packA.id !== packB.id && packA.video.endWorkflow === 'wf-a-end' && packs.get(packB.id).video.endWorkflow === 'wf-b-end', packs.library().map((p) => p.id))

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
  const inStyle = async (id: string) => laidOver(await store.savedSettings(), styles.need(id))

  // ---- 1. pinning at the start: styles from before, as they were kept (some values laid over Settings, or none)
  styles.ensure('test')
  const stylesFile = join(store.libraryDir(), 'styles.json')
  const kept = JSON.parse(readFileSync(stylesFile, 'utf8')) as { styles: Record<string, unknown>[] }
  kept.styles.push(
    { id: 'old-some', name: 'Old with some', about: '', createdAt: '2026-12-01T00:00:00.000Z', image: { steps: 7 }, video: { seconds: 3, byAlternate: { night: { workflow: 'wf-b' } } } },
    { id: 'old-none', name: 'Old with none', about: '', createdAt: '2026-12-01T00:00:00.000Z' }
  )
  writeFileSync(stylesFile, JSON.stringify(kept, null, 1))
  await new Promise((r) => setTimeout(r, 30))
  // the built-in Default Private (styles.ensure) is there too, whole already
  check('two styles from before, held as they were kept: not whole', styles.list().length === 4 && !!styles.get('default-private') && !holdsAll(styles.need('old-some')) && !holdsAll(styles.need('old-none')))
  const before = { some: await inStyle('old-some'), none: await inStyle('old-none') }
  const pinned = await stylepin.pinAtStart()
  check('pinning runs once at the start and records counts and ids', pinned.ran && pinned.record.styles.count === 3 && pinned.record.styles.pinned === 2 && pinned.record.styles.ids.sort().join() === 'old-none,old-some', pinned)
  check('every style from before now holds all its values', holdsAll(styles.need('old-some')) && holdsAll(styles.need('old-none')))
  const after = { some: await inStyle('old-some'), none: await inStyle('old-none') }
  // no workflow and '' are the same: none set up
  const pic = (c: { workflow?: string }): string => sorted({ ...c, workflow: c.workflow ?? '' })
  check('a turn in each reads the same picture values as before the switch', pic(after.some.comfy) === pic(before.some.comfy) && pic(after.none.comfy) === pic(before.none.comfy), (['some', 'none'] as const).flatMap((w) => Object.keys({ ...before[w].comfy, ...after[w].comfy }).filter((k) => sorted((before[w].comfy as any)[k]) !== sorted((after[w].comfy as any)[k])).map((k) => `${w}.${k}: ${sorted((before[w].comfy as any)[k])} / ${sorted((after[w].comfy as any)[k])}`)))
  check('and the same video values (both profiles)', sorted(after.some.video) === sorted(before.some.video) && sorted(after.none.video) === sorted(before.none.video), { before: before.some.video.seconds, after: after.some.video.seconds })
  check("the old style's own values are kept as they were (steps 7, seconds 3, its alternate video model)", after.some.comfy.steps === 7 && after.some.video.seconds === 3 && after.some.video.byAlternate.night?.workflow === 'wf-b')
  const backup = join(store.libraryDir(), 'before-style-pinning', 'styles.json')
  check('the styles file is backed up as it was, before any write', existsSync(backup) && sorted(JSON.parse(readFileSync(backup, 'utf8'))) === sorted(kept))
  check('the record is written', !!stylepin.pinningRecord() && stylepin.pinningRecord()!.backup.files.includes('styles.json'))
  const bytes = readFileSync(stylesFile, 'utf8')
  const again = await stylepin.pinAtStart()
  check('a second start does nothing', !again.ran && readFileSync(stylesFile, 'utf8') === bytes)
  const record = JSON.stringify(stylepin.pinningRecord())
  check('the record holds counts and ids, no text', !/apple|kitchen|cup|MARKER/i.test(record))
  const audit = await import('../src/server/audit')
  const seen = await audit.call('styles:pinning', [], 0, async (name: string) => (name === 'styles:pinning' ? (stylepin.pinningRecord() ?? { ran: false }) : undefined))
  // the counts arrive at once; the ids and file names are texts the screen rates first (withheld until then, as the record of isolation:migration)
  check('the audit API reads the record through its gate: the counts arrive', (seen.result as { styles?: { pinned?: number; count?: number } })?.styles?.pinned === 2 && (seen.result as { styles?: { count?: number } }).styles?.count === 3, seen)

  // ---- 2. after the switch a change of Settings reaches the default style only
  const settingsBefore = readFileSync(settingsFile, 'utf8')
  let r = await call('set_video', { style: 'default', seconds: 9 })
  check('set_video on the default style changes Settings', !err(r) && (await store.savedSettings()).video.seconds === 9 && readFileSync(settingsFile, 'utf8') !== settingsBefore, err(r) || r)
  check('and no other style: one that held none of its own before stays at the length it had', (await inStyle('old-none')).video.seconds === 5 && (await inStyle('old-some')).video.seconds === 3, { none: (await inStyle('old-none')).video.seconds })
  check("set_video's answer says Settings are the default style's alone", /alone/.test(String(r.inSettings ?? r.note ?? JSON.stringify(r))), r)
  r = await call('set_app_settings', { style: 'default', steps: 30 })
  check('set_app_settings on the default style moves no other style', !err(r) && (await inStyle('old-none')).comfy.steps === 20 && (await inStyle('old-some')).comfy.steps === 7, err(r) || (await inStyle('old-none')).comfy.steps)
  r = await call('set_video', { seconds: 4 })
  check('set_video without style is still refused in words, and writes nothing', /needs style/.test(err(r)) && (await store.savedSettings()).video.seconds === 9, err(r) || r)

  // ---- 3. new and duplicated styles hold every value
  r = await call('style_create', { name: 'Made new', about: 'A made-up style for a check.', video: { seconds: 6 } })
  const made = styles.list().find((s) => s.name === 'Made new')
  check('style_create makes a style that holds every value', !err(r) && !!made && holdsAll(made), err(r) || made)
  check("with the default style's values of that moment, and what it was given", !!made && made.video!.seconds === 6 && made.image!.steps === 30 && made.video!.workflow === 'wf-a', made && { seconds: made.video?.seconds, steps: made.image?.steps })
  const page = styles.create('Page made', 'test')
  check("a style made on the page holds every value, the default style's", holdsAll(page) && page.video!.seconds === 9 && page.image!.steps === 30)
  r = await call('style_duplicate', { style: 'old-some', name: 'Old copy', reason: 'test' })
  const copy = styles.list().find((s) => s.name === 'Old copy')
  check('style_duplicate makes a copy that holds every value, the source\'s', !err(r) && !!copy && holdsAll(copy) && sorted(copy.image) === sorted(styles.need('old-some').image) && sorted(copy.video) === sorted(styles.need('old-some').video), err(r) || copy)
  const dupDefault = styles.duplicate('default', 'Default copy', 'test')
  check("a copy of the default style holds Settings' values of that moment", holdsAll(dupDefault) && dupDefault.video!.seconds === 9 && dupDefault.image!.steps === 30)
  await call('set_video', { style: 'default', seconds: 8 })
  check('none of them follows a later change of Settings', [made!.id, page.id, copy!.id, dupDefault.id].every((id) => styles.need(id).video!.seconds !== 8))

  // ---- 4. a style's alternate video model of another checkpoint
  const own = styles.create('Own night', 'test')
  r = await call('style_write', { style: own.id, video: { byAlternate: { night: { workflow: 'wf-b', endWorkflow: 'wf-b-end' } } }, reason: 'test' })
  check('style_write takes an alternate video model of another checkpoint, with its own end workflow', !err(r) && styles.need(own.id).video!.byAlternate!.night!.workflow === 'wf-b' && styles.need(own.id).video!.byAlternate!.night!.endWorkflow === 'wf-b-end', err(r) || styles.need(own.id).video)
  let m = await stylemodels.modelsOf(own.id)
  check("modelsOf shows it as the style's own: applies, its pack, another model", m.video.alternates?.night?.applies === true && m.video.alternates?.night?.pack === packB.id && m.video.alternates?.night?.sameModel === false && !m.video.alternates?.night?.notUsed?.length, m.video.alternates)
  check('and nothing kept and not applied for it', !m.notApplied?.length || !JSON.stringify(m.notApplied).includes('wf-b'), m.notApplied)
  const card = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life', scenario: 'A kitchen at noon.', firstMessage: 'A red apple lies on the table.' })
  const chat = await pipeline.createChat(card.id, own.id)
  const idle = async (chatId: string): Promise<Chat> => {
    for (let i = 0; i < 2400; i++) {
      await new Promise((r) => setTimeout(r, 50))
      const c = await store.getChat(chatId)
      if (!c) throw new Error('the chat is gone')
      const busy =
        c.establishing ||
        c.messages.some((x) =>
          x.swipes.some(
            (s) =>
              s.status === 'writing' ||
              s.status === 'directing' ||
              notify.isWorking(s.id) ||
              ['queued', 'running'].includes(s.image?.status ?? '') ||
              ['queued', 'running'].includes(s.image?.video?.status ?? '')
          )
        )
      if (!busy && Date.now() - lastAsked > 1500) return c
    }
    throw new Error('the chat was still busy after two minutes')
  }
  await idle(chat.id)
  const turn = async (chatId: string, alternate?: string): Promise<{ made: Graph[]; swipe: Swipe; told: string }> => {
    marked = alternate
    told = []
    const mark = graphs.length
    await pipeline.send(chatId, 'Roll the apple.', { kind: 'video' })
    const c = await idle(chatId)
    marked = undefined
    const last = [...c.messages].reverse().find((x) => x.role === 'assistant')!
    return { made: graphs.slice(mark).filter(isVideo), swipe: last.swipes[last.sel], told: told.join('\n') }
  }
  let t = await turn(chat.id, 'night')
  check('a night video of the style is made by its alternate video model, the other checkpoint', t.made.length === 1 && unetOf(t.made[0]) === 'video-b.safetensors', t.made.map(unetOf))
  check("its motion prompt reads that model's rules, not the video model's", t.told.includes('MARKER-B-MOTION') && !t.told.includes('MARKER-A-MOTION'), { b: t.told.includes('MARKER-B-MOTION'), a: t.told.includes('MARKER-A-MOTION') })
  check('and its note says nothing was left out', !/not applied|not used/.test(t.swipe.image?.video?.error ?? ''), t.swipe.image?.video?.error)
  t = await turn(chat.id)
  check('a video that is not a night video is made by the video model', t.made.length === 1 && unetOf(t.made[0]) === 'video-a.safetensors', t.made.map(unetOf))
  check("and its motion prompt reads the video model's rules", t.told.includes('MARKER-A-MOTION') && !t.told.includes('MARKER-B-MOTION'))

  // ---- 5. the alternate model's end workflow of another model: refused when written, not used when kept
  const held = JSON.stringify(styles.need(own.id).video)
  r = await call('style_write', { style: own.id, video: { byAlternate: { night: { endWorkflow: 'wf-a-end' } } }, reason: 'test' })
  check('an end workflow of another model than the alternate model is refused in words, and nothing is written', /Nothing was written/.test(err(r)) && JSON.stringify(styles.need(own.id).video) === held, err(r) || r)
  r = await call('set_video', { style: own.id, slot: 'night', endWorkflow: 'wf-a-end' })
  check('set_video refuses it too', /Nothing was written/.test(err(r)) && JSON.stringify(styles.need(own.id).video) === held, err(r) || r)
  let threw = ''
  await stylemodels.checkStyleWrite({ id: own.id, video: { byAlternate: { night: { endWorkflow: 'wf-a-end' } } } }).catch((e: Error) => (threw = e.message))
  check("styles:save's check refuses it", /Nothing was written/.test(threw), threw)
  // one kept from before (written past the checks)
  styles.put({ id: own.id, video: { byAlternate: { night: { endWorkflow: 'wf-a-end' } } } }, 'test')
  const inForce = await stylemodels.videoInForce((await inStyle(own.id)).video, { end: true })
  check('one kept from before is not used for a night video that ends on a picture, and a note says so', inForce.video.byAlternate.night?.workflow === 'wf-b' && inForce.video.byAlternate.night?.endWorkflow === '' && Object.values(inForce.notApplied).flat().length === 1 && /wf-a-end/.test(inForce.notApplied.night?.[0] ?? ''), inForce)
  m = await stylemodels.modelsOf(own.id)
  check('modelsOf lists it as not used', m.video.alternates?.night?.applies === true && (m.video.alternates?.night?.notUsed ?? []).join() === 'endWorkflow', m.video.alternates)
  const report = await stylemodels.notApplied()
  check('notApplied lists it by style and slot', report.alternateProfiles.items.some((x) => x.id === own.id && x.alternate === 'night' && x.slots.join() === 'endWorkflow'), report.alternateProfiles)
  styles.put({ id: own.id, video: { byAlternate: { night: { endWorkflow: 'wf-b-end' } } } }, 'test')

  // ---- 6. a ruleset still swaps no model in: a workflow of another checkpoint than the style's video models is not applied
  rulesets.saveTag({ name: 'still', about: 'Quiet still pictures.', kind: 'always-on' }, 'test')
  rulesets.createRuleset(['still'], 'made-up', 'test')
  await pipeline.setTags(chat.id, ['still'])
  threw = ''
  await stylemodels.checkUsesWrite(['still'], { video: { workflow: 'wf-c' } }).catch((e: Error) => (threw = e.message))
  check('writing a ruleset video workflow of a checkpoint no style has is refused in words', /another checkpoint/.test(threw) && /Nothing was written/.test(threw), threw)
  await rulesets.writeUses(['still'], { video: { workflow: 'wf-c' } }, 'test')
  t = await turn(chat.id)
  check("one written before is not applied: the style's video model makes the video", t.made.length === 1 && unetOf(t.made[0]) === 'video-a.safetensors', t.made.map(unetOf))
  check("and the video's note says so", /wf-c/.test(t.swipe.image?.video?.error ?? '') && /not applied/.test(t.swipe.image?.video?.error ?? ''), t.swipe.image?.video?.error)
  t = await turn(chat.id, 'night')
  check('nor for a night video: its own model makes it', t.made.length === 1 && unetOf(t.made[0]) === 'video-b.safetensors' && /not applied/.test(t.swipe.image?.video?.error ?? ''), [t.made.map(unetOf), t.swipe.image?.video?.error])
  // a workflow of the alternate model's checkpoint stands in for that model's own, for night videos only
  await rulesets.writeUses(['still'], { video: { workflow: 'wf-b-move' } }, 'test')
  t = await turn(chat.id, 'night')
  check("a ruleset workflow of the alternate model's checkpoint makes the night videos", t.made.length === 1 && unetOf(t.made[0]) === 'video-b.safetensors' && lorasOf(t.made[0]).includes('lora-move.safetensors'), t.made.map((g) => [unetOf(g), lorasOf(g)]))
  t = await turn(chat.id)
  check('and not the other videos, which are made by the video model', t.made.length === 1 && unetOf(t.made[0]) === 'video-a.safetensors' && !lorasOf(t.made[0]).length, t.made.map((g) => [unetOf(g), lorasOf(g)]))
  m = await stylemodels.modelsOf(own.id)
  const cond = m.byCondition.find((c) => c.tags.join() === 'still')
  check("modelsOf says it applies for this style's night videos", cond?.video?.applies === true && JSON.stringify(cond.video.of) === '["night"]', cond)
  await rulesets.writeUses(['still'], { video: null }, 'test')

  // ---- 7. the page's pick of a video model by its workflow brings that pack's workflows
  const change = await stylemodels.withItsRoles({ id: page.id, video: { byAlternate: { night: { workflow: 'wf-b' } } } })
  check("a page pick of the alternate video model brings its pack's end workflow", (change.video as any)?.byAlternate?.night?.workflow === 'wf-b' && (change.video as any)?.byAlternate?.night?.endWorkflow === 'wf-b-end' && (change.video as any)?.byAlternate?.night?.extendWorkflow === '', change.video)
  const off = await stylemodels.withItsRoles({ id: page.id, video: { byAlternate: { night: { workflow: '' } } } })
  check('a pick of none clears its workflows together', (off.video as any)?.byAlternate?.night?.workflow === '' && (off.video as any)?.byAlternate?.night?.endWorkflow === '', off.video)
  const main = await stylemodels.withItsRoles({ id: page.id, video: { workflow: 'wf-b' } })
  check("a page pick of the video model brings its pack's end workflow too", (main.video as any)?.workflow === 'wf-b' && (main.video as any)?.endWorkflow === 'wf-b-end', main.video)
  const more = await stylemodels.withItsRoles({ id: page.id, video: { workflow: 'wf-b', seconds: 4 } })
  check('a change with more than the workflow is given back as it came', sorted(more.video) === sorted({ workflow: 'wf-b', seconds: 4 }), more.video)

  console.log(`\n${failed ? `${failed} FAILED, ` : ''}${passed} passed, ${failed} failed`)
  comfy.close()
  model.close()
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
