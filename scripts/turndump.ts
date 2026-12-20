/**
 * Writes down everything a chat sends out, for comparing two builds of the app: every message of every
 * call to a text model, in order, and every graph given to ComfyUI, as one JSON file.
 *
 * It plays a fixed run of made-up, harmless turns in one chat on a scratch data folder with made-up text
 * models and a made-up ComfyUI: the opening scene, a turn sent as text, one with a picture, one with a
 * video, one with a video from a first to a last picture, a second variant of a reply, the picture of a
 * turn made again, and in a lab session a single shot (chat_replay) and a small trial. Ids, seeds and
 * times come out the same from one run to the next (a fixed random sequence, and times masked), so two
 * runs of one build write the same file, and a build that changes nothing for a chat writes the file
 * the build before it wrote.
 *
 * It used only what the app had before styles (2026-12-13), so the same file ran on a copy of that build.
 * Since the app has no picture graph of its own, the pictures are made with a made-up picture workflow
 * (scripts/picturefixtures.ts), adopted first: a build from before adopted picture workflows cannot run it.
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/turndump.ts <the JSON file to write>
 *
 * Rule isolation (docs/rule-isolation.md): with SCENECHAT_DUMP_MIGRATE=1 the isolation migration
 * (scripts/isolationmigrate.ts) is applied to the scratch library once its styles are made, before the
 * chat; a build with isolation then writes the file a build before it wrote without the migration.
 *
 * Alternates (docs/content.md): after the run above come more chats, one per scenario,
 * that take the routes of an alternate (shared/alternates.ts): the director marking a picture, a video
 * and an end picture as the alternate (with a ruleset of its tag and a second video model of another
 * checkpoint), a video marked without its picture, and no alternate at all. The made-up models answer
 * by the scenario. (The blocking scenario went with the blocking step.)
 * SCENECHAT_DUMP_SETUP=<a .ts file outside the repo> is imported when set: its setup(ctx) runs once the
 * library is made, before any chat, and its before(scenario, ctx) before each chat; it makes the
 * alternate itself and names it (export alternate). Without one, a made-up alternate is made here.
 */
import { createServer, type Server } from 'node:http'
import { adoptPictureFixtures, fixtureComfy } from './picturefixtures'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Chat } from '../src/shared/types'

const data = process.env.SCENECHAT_DATA
if (!data || !/scratchpad/i.test(data)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA, a path with "scratchpad" in it).')
if (existsSync(data) && readdirSync(data).length) throw new Error('SCENECHAT_DATA has something in it already: give an empty folder, so that two runs start from the same place.')
const out = process.argv[2]
if (!out) throw new Error('Name the JSON file to write: npx tsx scripts/turndump.ts <file>')

// ---- the same ids and the same chance every run
let state = 0x2f6b1a9d
Math.random = (): number => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0
  return state / 2 ** 32
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const crypto = require('node:crypto') as typeof import('node:crypto')
let ids = 0
// the counter leads: the app's own ids are the first 16 characters of one (store.uid), and each must be its own
crypto.randomUUID = (() => {
  const n = (++ids).toString(16)
  return `${n.padStart(8, '0')}-0000-4000-8000-${n.padStart(12, '0')}`
}) as typeof crypto.randomUUID
// eslint-disable-next-line @typescript-eslint/no-require-imports
;(require('node:module') as { syncBuiltinESMExports: () => void }).syncBuiltinESMExports()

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
/** The smallest MP4 the app reads a frame count from: one picture track, 24 frames at 24 a second. */
const MP4 = Buffer.concat([
  box('ftyp', Buffer.from('isom', 'latin1'), words(0)),
  box('moov', box('trak', box('mdia', box('mdhd', words(0, 0, 0, 24, 24)), box('hdlr', words(0, 0), Buffer.from('vide', 'latin1'), words(0, 0, 0)), box('minf', box('stbl', box('stts', words(0, 1, 24, 1)))))))
])

/** What went out, in order. */
const sent: { to: 'text model' | 'ComfyUI'; what: unknown }[] = []
/** When either made-up service was last asked anything: a chat is idle only when nothing has asked for a while. */
let lastAsked = Date.now()

// ---- a ComfyUI that renders at once and keeps every graph it is given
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
        KSampler: { sampler_name: [['euler'], {}], scheduler: [['simple'], {}] }
      }
      return json(lists[node] ? { [node]: { input: { required: lists[node] } } } : {})
    }
    if (url.pathname === '/internal/logs/raw') return json({ entries: [] })
    if (url.pathname === '/upload/image') return json({ name: `upload-${graphs.length}.png`, subfolder: '' })
    if (url.pathname === '/prompt' && req.method === 'POST') {
      const g = (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { prompt: Graph }).prompt
      graphs.push(g)
      sent.push({ to: 'ComfyUI', what: g })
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

/** The scenario being played: what the made-up models answer goes by it. */
let scenario = 'standard'
/** The alternate the scenarios mark (the setup's, else a made-up one): its name is the key the director answers. */
let ALT = 'marked'
/** What the made-up director marks, by scenario: the picture, the video, the end picture. */
const MARKS: Record<string, { picture: boolean; video: boolean; last: boolean }> = {
  standard: { picture: false, video: false, last: false },
  marked: { picture: true, video: true, last: true },
  'video-only': { picture: false, video: true, last: false },
  'switch-off': { picture: true, video: true, last: true }
}
// ---- text models that do each job with a fixed, harmless answer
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
    const asked = JSON.parse(body) as { model: string; stream?: boolean; messages: { role: string; content: unknown }[]; [k: string]: unknown }
    sent.push({ to: 'text model', what: asked })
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
    const all = JSON.stringify(asked.messages)
    if (job === 'writer') return say('The apple rolls slowly toward the white cup.')
    const marks = MARKS[scenario] ?? MARKS.standard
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
          image: {
            generate: true,
            aspect: 'square',
            [ALT]: marks.picture,
            character: 'absent',
            figures: [],
            prompt: 'First picture: a red apple beside a white cup on a wooden table.',
            brief: 'A red apple beside a white cup on a wooden table, seen from the front.',
            motion: 'The apple rolls to the cup.',
            shots: 'take',
            [`video_${ALT}`]: marks.video,
            last: { prompt: 'Last picture: the apple at the cup.', figures: [], view: 'front', [ALT]: marks.last }
          }
        })
      )
    if (job === 'caption') return say(`${/Last picture/.test(all) ? 'Last caption' : 'Caption'}: a red apple beside a white cup on a wooden table.`)
    if (job === 'motion') return say('The apple rolls to the cup.')
    if (job === 'video direction') return say(JSON.stringify({ motion: 'The apple rolls to the cup.', shots: 'take' }))
    return say('{}')
  })
})

const listen = (s: Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)))

/** Masks what differs between two runs without being sent differently: the clock. */
function masked(v: unknown): unknown {
  return JSON.parse(
    JSON.stringify(v)
      // ISO times, and times in milliseconds
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, '<time>')
      .replace(/\b1[6-9]\d{11}\b/g, '<ms>')
  )
}

async function main(): Promise<void> {
  const comfyPort = await listen(comfy)
  const modelPort = await listen(model)
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  const store = await import('../src/server/store')
  const videos = await import('../src/server/video')
  const pipeline = await import('../src/server/pipeline')
  const notify = await import('../src/server/notify')
  const { callTool } = await import('../src/lab/tools')
  const { loadConfig } = await import('../src/lab/config')
  type Run = import('../src/lab/tools').Run

  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(await import('../src/server/pictures'))
  await store.saveSettings({
    comfy: { ...first.comfy, url: `http://127.0.0.1:${comfyPort}`, ...fixtureComfy(), unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors', loras: [], livePreview: false },
    openrouter: { ...first.openrouter, writerModel: 'fake/writer', directorModel: 'fake/director', imagePromptModel: 'fake/caption', modelHistory: ['fake/writer', 'fake/director', 'fake/caption'] }
  })
  const videoGraph = (end: boolean): Graph => ({
    '1': { class_type: 'UNETLoader', inputs: { unet_name: 'model-v.safetensors' } },
    '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
    ...(end ? { '6': { class_type: 'LoadImage', inputs: { image: '{{lastImage}}' } } } : {}),
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
    '5': { class_type: 'EmptyVideoLatent', inputs: { width: '{{width}}', height: '{{height}}', length: '{{frames}}' } },
    '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
  })
  await videos.adoptVideoWorkflow({ name: 'wf-a', description: 'test', graph: videoGraph(false) })
  await videos.adoptVideoWorkflow({ name: 'wf-end', description: 'test', graph: videoGraph(true) })
  // the second video model (of a marked picture or video), another checkpoint than the standard one
  const otherGraph = (end: boolean): Graph => ({ ...videoGraph(end), '1': { class_type: 'UNETLoader', inputs: { unet_name: 'model-w.safetensors' } } })
  await videos.adoptVideoWorkflow({ name: 'wf-b', description: 'test', graph: otherGraph(false) })
  await videos.adoptVideoWorkflow({ name: 'wf-b-end', description: 'test', graph: otherGraph(true) })
  // the private setup of a later build (outside the repo): today's code defaults as the user's own texts, and the alternate's name
  type Setup = { alternate?: string; setup?: (ctx: unknown) => Promise<void> | void; before?: (scenario: string, ctx: unknown) => Promise<void> | void }
  const setupFile = process.env.SCENECHAT_DUMP_SETUP
  const setup: Setup = setupFile ? ((await import(require('node:url').pathToFileURL(setupFile).href)) as Setup) : {}
  if (setup.alternate) ALT = setup.alternate
  const vbase = videos.cleanVideoSettings((await store.getSettings()).video)
  const vstandard = videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'wf-a', endWorkflow: 'wf-end', seconds: 5, fps: 24 })
  const vboth = videos.withProfile(vstandard, ALT, { ...videos.profileOf(vstandard, ALT), workflow: 'wf-b', endWorkflow: 'wf-b-end', seconds: 4, fps: 16, negative: 'blurry' })
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...vboth, parts: 1, highLength: 2 }) })

  // a build with styles writes its default style at the start, as the app does (index.ts); a build from before has none to write
  const styles = './../src/server/styles'
  await import(styles).then((m: { ensure?: () => unknown }) => m.ensure?.()).catch(() => undefined)
  // rule isolation: every model in use is given, as its own text, what it was told before
  if (process.env.SCENECHAT_DUMP_MIGRATE === '1') {
    const migration = './isolationmigrate'
    const r = await (import(migration) as Promise<typeof import('./isolationmigrate')>).then((m) => m.migrate({ apply: true }))
    console.log(`migration: ${r.texts.write} texts written to ${r.packs.picture} picture and ${r.packs.video} video packs, ${r.rulesetParts.write} ruleset parts`)
  }

  const rulesets = await import('../src/server/rulesets')
  const ctx = { store, videos, rules: await import('../src/server/rules'), rulesets, data: data! }
  await setup.setup?.(ctx)
  // without a setup, a made-up alternate
  if (!rulesets.library().tags.some((t) => t.name === ALT)) rulesets.saveTag({ name: ALT, about: 'Marked pictures (made-up).', kind: 'alternate', when: 'The picture is marked.' }, 'dump')
  await setup.before?.('standard', ctx)

  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life', scenario: 'A kitchen at noon.', firstMessage: 'A red apple lies on the kitchen table beside a white cup.' })

  /** Until the chat has nothing under way: no reply, picture, last picture or video being made. */
  const idle = async (chatId: string): Promise<Chat> => {
    for (let i = 0; i < 2400; i++) {
      await new Promise((r) => setTimeout(r, 50))
      const chat = await store.getChat(chatId)
      if (!chat) throw new Error('the chat is gone')
      const busy =
        chat.establishing ||
        chat.messages.some((m) =>
          m.swipes.some(
            (s) =>
              s.status === 'writing' ||
              s.status === 'directing' ||
              notify.isWorking(s.id) ||
              ['queued', 'running'].includes(s.image?.status ?? '') ||
              ['queued', 'running'].includes(s.endImage?.status ?? '') ||
              ['queued', 'running'].includes(s.image?.video?.status ?? '')
          )
        )
      // and nothing asked of either service for a while: the next part of a turn (a picture after its caption) can start a moment after the last one ended
      if (!busy && Date.now() - lastAsked > 2500) {
        const again = await store.getChat(chatId)
        if (again && JSON.stringify(again) === JSON.stringify(chat)) return chat
      }
    }
    throw new Error('the chat was still busy after two minutes')
  }
  const step = (name: string): void => void sent.push({ to: 'text model', what: { step: name } })
  const last = (chat: Chat) => {
    const m = chat.messages[chat.messages.length - 1]
    return { message: m, swipe: m.swipes[m.sel] }
  }

  step('a new chat and its opening scene')
  const made = await pipeline.createChat(char.id)
  let chat = await idle(made.id)
  step('a turn sent as text')
  await pipeline.send(chat.id, 'Look at the table.', { kind: 'text' })
  chat = await idle(chat.id)
  step('a turn sent with a picture')
  await pipeline.send(chat.id, 'Roll the apple.', { kind: 'image' })
  chat = await idle(chat.id)
  const pictured = last(chat)
  step('a turn sent with a video')
  await pipeline.send(chat.id, 'Roll it to the cup.', { kind: 'video' })
  chat = await idle(chat.id)
  step('a turn sent with a video from a first to a last picture')
  await pipeline.send(chat.id, 'Now roll it back.', { kind: 'video', guide: { firstLast: true } })
  chat = await idle(chat.id)
  step('a second variant of the last reply')
  await pipeline.regenerate(chat.id)
  chat = await idle(chat.id)
  step('the picture of the turn with a picture made again')
  await pipeline.redoMedia(chat.id, pictured.swipe.id, { image: true })
  chat = await idle(chat.id)

  // ---- the lab: a single shot and a small trial on the turn with a picture
  const run = {
    id: 'dump-run',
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
  const call = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    try {
      return await callTool(name, JSON.stringify(args), run)
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  step('lab: chat_replay of the turn with a picture')
  const shot = await call('chat_replay', { chat: chat.id, message: pictured.message.id, seed: 7, rating: 'public' })
  step('lab: a trial of the turn with a picture, one change of steps')
  const trial = await call('trial', { changes: [{ name: 'steps', what: 'steps', to: 7 }], base: { chat: chat.id, message: pictured.message.id }, make: 'picture', repeats: 1, seed: 100, rating: 'public' })

  // ---- the routes of an alternate, one chat each (docs/content.md)
  const play = async (name: string, turns: (id: string) => Promise<void>): Promise<void> => {
    scenario = name
    await setup.before?.(name, ctx)
    step(`scenario ${name}: a new chat and its opening scene`)
    const c = await pipeline.createChat(char.id)
    await idle(c.id)
    await turns(c.id)
  }
  const turn = async (id: string, what: string, text: string, opts: Parameters<typeof pipeline.send>[2]): Promise<void> => {
    step(`scenario ${scenario}: ${what}`)
    await pipeline.send(id, text, opts)
    await idle(id)
  }
  // a ruleset of the alternate's tag: an add-on for its pictures
  const altRuleset = async (): Promise<void> => {
    rulesets.createRuleset([ALT], 'Add-ons for marked pictures (made-up).', 'dump')
    await rulesets.writeUses([ALT], { loras: [{ name: 'lora-x.safetensors', strength: 0.8 }] }, 'dump')
  }
  await altRuleset()
  await play('marked', async (id) => {
    await turn(id, 'a turn sent with a picture', 'Roll the apple.', { kind: 'image' })
    await turn(id, 'a turn sent with a video', 'Roll it to the cup.', { kind: 'video' })
    await turn(id, 'a turn sent with a video from a first to a last picture', 'Now roll it back.', { kind: 'video', guide: { firstLast: true } })
  })
  await play('video-only', async (id) => {
    await turn(id, 'a turn sent with a video', 'Roll it to the cup.', { kind: 'video' })
  })
  // no alternate at all (what "mature content off" was): its ruleset and its tag taken away, then put back as they were
  const altTag = rulesets.library().tags.find((t) => t.name === ALT)!
  rulesets.removeRuleset([ALT], 'dump')
  rulesets.removeTag(ALT, 'dump')
  await play('switch-off', async (id) => {
    await turn(id, 'a turn sent with a picture', 'Roll the apple.', { kind: 'image' })
    await turn(id, 'a turn sent with a video', 'Roll it to the cup.', { kind: 'video' })
  })
  rulesets.saveTag({ name: ALT, about: altTag.about, kind: 'alternate', when: altTag.when, alternate: { ...altTag.alternate } }, 'dump')
  await altRuleset()

  const outcome = {
    textCalls: sent.filter((s) => s.to === 'text model' && !(s.what as { step?: string }).step).length,
    graphs: graphs.length,
    shot: (shot as { threw?: string; error?: string })?.threw ?? (shot as { error?: string })?.error ?? 'made',
    trial: (trial as { threw?: string; error?: string })?.threw ?? (trial as { error?: string })?.error ?? 'made'
  }
  writeFileSync(out!, JSON.stringify(masked({ outcome, sent }), null, 1))
  console.log(`${outcome.textCalls} text model calls, ${outcome.graphs} graphs; single shot: ${outcome.shot}; trial: ${outcome.trial}. Written to ${out}`)
  comfy.close()
  model.close()
  process.exit(0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
