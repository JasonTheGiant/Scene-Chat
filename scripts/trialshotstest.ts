/**
 * A check of slice 5 of the trial (docs/trial-tool.md): the single-shot tools on the trial's shared core
 * (lab/shots.ts), trial_adopt, and the fallback from a broken trial call to single shots.
 * What it is for:
 * - each of the nine single shots does through the core what it did on its own (runBare): the same
 *   model calls and ComfyUI jobs in the same order, every field of its answer still there, and the
 *   common facts beside them (made, runSeconds, textModels, charged, texts);
 * - the new argument names and the old ones both work, and both at once with different values is refused;
 * - every lost-argument refusal of the nine tools is in the common words, before anything is spent;
 * - a single shot's one-tile card (a trial of one) for a picture, a video and a text;
 * - trial_adopt: a rule word, a ruleset word, a model, a video workflow, a number, what is not
 *   adoptable, the baseline, a blind trial not revealed, the same adoption twice, its lost arguments;
 * - the fallback: two broken trial calls in a row give the instruction and the owner's pop-up notice, a
 *   call refused on its merits and a trial that is made set the count back, the record of broken calls
 *   has both, and the same-call guard still ends a turn of identical broken calls; through the session
 *   loop with a made-up orchestrator.
 * On a scratch data folder with made-up text models that sign what they write, and the made-up ComfyUI
 * of trialvideotest.ts (one job at a time, a picture, a skeleton MP4, a small MP3).
 * Pictures go through picturefixtures.ts's made-up picture workflow, adopted and set (the app has no built-in graph).
 * Run: SCENECHAT_DATA=<an empty scratch folder> node --import tsx scripts/trialshotstest.ts
 * (the made-up services listen on free ports of their own; nothing else is called)
 */
import { createServer, type Server } from 'node:http'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { AddressInfo, Socket } from 'node:net'
import type { Chat } from '../src/shared/types'
import { adoptPictureFixtures, fixtureComfy } from './picturefixtures'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA under a scratchpad path).')
if (existsSync(process.env.SCENECHAT_DATA) && readdirSync(process.env.SCENECHAT_DATA).length) throw new Error('SCENECHAT_DATA has to be an empty folder.')

let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  else passed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 2400)}`}`)
}

const listen = (s: Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)))
const GB = 1024 ** 3
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const sha1 = (b: Buffer | string): string => createHash('sha1').update(b).digest('hex')

// ---- a skeleton MP4: 24 frames at 24 per second, with what made it in a box of its own
const box = (type: string, ...body: Buffer[]): Buffer => {
  const b = Buffer.concat(body)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(b.length + 8, 0)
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
const FRAMES = 24

// ---- a made-up ComfyUI: one job at a time, in the order given
type Graph = Record<string, { class_type: string; inputs: Record<string, any> }>
type Kind = 'picture' | 'video' | 'join' | 'frames' | 'last' | 'sound' | 'voice' | 'marker'
interface Job {
  id: string
  graph: Graph
  kind: Kind
  started?: number
  done?: boolean
  cancelled?: boolean
}
const jobs: Job[] = []
const order: Job[] = []
let trialHeld = 0
let mostTrialHeld = 0
/** Jobs that do not finish while this says so. */
let holdIf: (j: Job) => boolean = () => false
/** A stop does not take this job out (ComfyUI goes on with a job when the server stops). */
let keepOnCancel = false
const DURATION = 120
let encode: (w: number, h: number, rgb: Uint8Array) => Buffer = () => Buffer.alloc(0)
const sockets = new Set<Socket>()
const nodesOf = (g: Graph, type: string) => Object.values(g).filter((n) => n.class_type === type)
const has = (g: Graph, type: string): boolean => nodesOf(g, type).length > 0
const kindOf = (g: Graph): Kind =>
  has(g, 'ChatMarker')
    ? 'marker'
    : has(g, 'CreateVideo')
      ? 'join'
      : has(g, 'LoadVideo') && has(g, 'ImageScale')
        ? 'frames'
        : has(g, 'LoadVideo') && has(g, 'ImageFromBatch')
          ? 'last'
          : has(g, 'TTSNode')
            ? 'voice'
            : has(g, 'SoundModel')
              ? 'sound'
              : has(g, 'SaveVideo')
                ? 'video'
                : 'picture'
const promptOf = (g: Graph): string => String(Object.values(g).find((n) => n.class_type === 'CLIPTextEncode' && (n.inputs.clip || has(g, 'SaveVideo') || has(g, 'SaveImage')))?.inputs.text ?? '')
const samplerOf = (g: Graph): Record<string, any> => Object.values(g).find((n) => n.class_type === 'KSampler')?.inputs ?? {}
const unetOf = (g: Graph): string => String(Object.values(g).find((n) => n.class_type === 'UNETLoader')?.inputs.unet_name ?? '')
const videoOf = (g: Graph): Record<string, any> => ({ ...nodesOf(g, 'EmptyVideoLatent')[0]?.inputs, ...nodesOf(g, 'SaveVideo')[0]?.inputs })
const sizeOf = (g: Graph): [number, number] => {
  const l = Object.values(g).find((n) => n.class_type === 'EmptyFlux2LatentImage' || n.class_type === 'EmptyLatentImage')?.inputs ?? {}
  return [Number(l.width), Number(l.height)]
}
/** The identity of each video ComfyUI handed out, by the name it is uploaded under again (comfy.uploadFile: a hash of its bytes). */
const identityByUpload = new Map<string, string>()
const isTrial = (j: Job): boolean => j.kind !== 'marker'
function tick(): void {
  const now = Date.now()
  for (const j of jobs) {
    if (j.done || j.cancelled) continue
    j.started ??= now
    if (holdIf(j) || now - j.started < DURATION) return
    j.done = true
    order.push(j)
    if (isTrial(j)) trialHeld--
  }
}
setInterval(tick, 30).unref()
function pictureOf(g: Graph): Buffer {
  const [w, h] = sizeOf(g)
  const [pw, ph] = [Math.max(4, Math.round((w || 512) / 16)), Math.max(4, Math.round((h || 512) / 16))]
  const k = samplerOf(g)
  const colour = createHash('sha1').update(JSON.stringify([promptOf(g), unetOf(g), k.steps, k.cfg])).digest()
  const seed = Number(k.seed) || 0
  const rgb = new Uint8Array(pw * ph * 3)
  for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) for (let c = 0; c < 3; c++) rgb[(y * pw + x) * 3 + c] = (colour[c] + ((x * 7 + y * 13 + seed * 5 + c) % 24)) & 255
  return encode(pw, ph, rgb)
}
function videoBytes(j: Job): Buffer {
  const g = j.graph
  const identity =
    j.kind === 'join'
      ? `joined:${nodesOf(g, 'LoadVideo').map((n) => n.inputs.file).join('+')}:${nodesOf(g, 'LoadAudio').map((n) => n.inputs.audio).join('+')}`
      : JSON.stringify({ prompt: promptOf(g), unet: unetOf(g), image: nodesOf(g, 'LoadImage')[0]?.inputs.image, ...videoOf(g) })
  const bytes = Buffer.concat([MP4, box('free', Buffer.from(identity))])
  identityByUpload.set(`scene-chat-${sha1(bytes).slice(0, 20)}.mp4`, identity)
  return bytes
}
/** A frame of a video: its colour from what made the video, moving a little each frame; a video of model-beta jumps halfway (a cut). */
function frameOf(j: Job, i: number): Buffer {
  // the name a loader takes: the uploaded file's, " [temp]" after it
  const file = String(nodesOf(j.graph, 'LoadVideo')[0]?.inputs.file ?? '').replace(/ \[temp\]$/, '')
  const identity = identityByUpload.get(file) ?? file
  const colour = createHash('sha1').update(identity).digest()
  const cut = /model-beta/.test(identity) && i >= FRAMES / 2 ? 110 : 0
  const [w, h] = [16, 8]
  const rgb = new Uint8Array(w * h * 3)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) rgb[(y * w + x) * 3 + c] = (colour[c] % 120) + ((x * 3 + y * 5 + c) % 16) + i * 2 + cut
  return encode(w, h, rgb)
}
const outputsOf = (j: Job): Record<string, unknown> => {
  // the node that saves: the workflow's own, or the join's (comfy.joinVideos reads node 801)
  if (j.kind === 'video' || j.kind === 'join') return { [Object.entries(j.graph).find(([, n]) => n.class_type === 'SaveVideo')?.[0] ?? '4']: { images: [{ filename: `${j.id}.mp4`, subfolder: '', type: 'output' }], animated: [true] } }
  if (j.kind === 'frames') return { '4': { images: Array.from({ length: FRAMES }, (_, i) => ({ filename: `${j.id}-f${i}.png`, subfolder: '', type: 'temp' })) } }
  if (j.kind === 'last') return { '4': { images: [{ filename: `${j.id}-last.png`, subfolder: '', type: 'temp' }] } }
  if (j.kind === 'sound' || j.kind === 'voice') return { '9': { audio: [{ filename: `${j.id}.mp3`, subfolder: '', type: 'output' }] } }
  return { '9': { images: [{ filename: `${j.id}.png`, subfolder: '', type: 'output' }] } }
}
const CATALOG: Record<string, Record<string, unknown>> = {
  UNETLoader: { unet_name: [['model-a.safetensors', 'model-b.safetensors'], {}] },
  CLIPTextEncode: { text: ['STRING', {}] },
  KSampler: { seed: ['INT', {}], steps: ['INT', {}], cfg: ['FLOAT', {}], sampler_name: [['euler', 'res_multistep'], {}], scheduler: [['simple', 'normal'], {}] },
  EmptyLatentImage: { width: ['INT', {}], height: ['INT', {}] },
  SaveImage: { images: ['IMAGE', {}] },
  CLIPLoader: { clip_name: [['clip.safetensors'], {}] },
  VAELoader: { vae_name: [['vae.safetensors'], {}] }
}
const comfy = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const json = (v: unknown, status = 200): void => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(v))
  }
  const chunks: Buffer[] = []
  req.on('data', (d: Buffer) => chunks.push(d))
  req.on('end', () => {
    tick()
    const body = Buffer.concat(chunks)
    if (url.pathname === '/system_stats') {
      const vram = (trialHeld ? 9 : 5) * GB
      return json({ system: { argv: [], ram_total: 32 * GB, ram_free: 20 * GB }, devices: [{ name: 'test', vram_total: 16 * GB, vram_free: 16 * GB - vram }] })
    }
    if (url.pathname === '/queue' && req.method === 'POST') {
      const del = (JSON.parse(body.toString('utf8') || '{}') as { delete?: string[] }).delete ?? []
      if (!keepOnCancel)
        for (const j of jobs)
          if (del.includes(j.id) && !j.done && !j.cancelled) {
            j.cancelled = true
            if (isTrial(j)) trialHeld--
          }
      return json({})
    }
    if (url.pathname === '/queue') return json({ queue_running: jobs.filter((j) => !j.done && !j.cancelled).slice(0, 1).map((j) => [0, j.id]), queue_pending: jobs.filter((j) => !j.done && !j.cancelled).slice(1).map((j) => [1, j.id]) })
    if (url.pathname === '/interrupt' || url.pathname === '/free') return json({})
    if (url.pathname === '/object_info') return json(Object.fromEntries(Object.entries(CATALOG).map(([k, v]) => [k, { input: { required: v } }])))
    if (url.pathname.startsWith('/object_info/')) {
      const node = url.pathname.split('/')[2]
      return json(CATALOG[node] ? { [node]: { input: { required: CATALOG[node] } } } : {})
    }
    if (url.pathname === '/internal/logs/raw') return json({ entries: [] })
    if (url.pathname === '/upload/image') {
      const name = /filename="([^"]+)"/.exec(body.toString('latin1'))?.[1] ?? `upload-${jobs.length}.png`
      return json({ name, subfolder: '', type: 'temp' })
    }
    if (url.pathname === '/prompt' && req.method === 'POST') {
      const graph = (JSON.parse(body.toString('utf8')) as { prompt: Graph }).prompt
      const j: Job = { id: `p${jobs.length + 1}`, graph, kind: kindOf(graph) }
      jobs.push(j)
      if (isTrial(j)) {
        trialHeld++
        mostTrialHeld = Math.max(mostTrialHeld, trialHeld)
      }
      tick()
      return json({ prompt_id: j.id })
    }
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.split('/')[2]
      const j = jobs.find((x) => x.id === id)
      if (!j || !j.done) return json({})
      return json({ [id]: { status: { completed: true, status_str: 'success' }, outputs: outputsOf(j) } })
    }
    if (url.pathname === '/view') {
      const file = url.searchParams.get('filename') ?? ''
      const m = /^(p\d+)(?:-f(\d+)|-last)?\.(png|mp4|mp3)$/.exec(file)
      const j = m && jobs.find((x) => x.id === m[1])
      if (!m || !j) return json({}, 404)
      if (m[3] === 'mp4') {
        res.writeHead(200, { 'content-type': 'video/mp4' })
        return res.end(videoBytes(j))
      }
      if (m[3] === 'mp3') {
        res.writeHead(200, { 'content-type': 'audio/mpeg' })
        return res.end(Buffer.concat([Buffer.from('ID3'), Buffer.from(j.id)]))
      }
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(m[2] !== undefined ? frameOf(j, Number(m[2])) : /-last/.test(file) ? encode(4, 4, new Uint8Array(48).fill(60)) : pictureOf(j.graph))
    }
    res.writeHead(404)
    res.end()
  })
})
comfy.on('upgrade', (req, socket: Socket) => {
  const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  sockets.add(socket)
  socket.on('data', () => undefined)
  socket.on('error', () => sockets.delete(socket))
  socket.on('close', () => sockets.delete(socket))
})

// ---- text models that do the job they are asked for and sign it; the orchestrator plays a script of calls
interface Asked {
  job: string
  model: string
}
let asked: Asked[] = []
const MODELS = ['fake/set-writer', 'fake/set-director', 'fake/set-caption', 'fake/try-caption', 'fake/try-director', 'fake/loop']
const JOBS: [RegExp, string][] = [
  [/You are the DIRECTOR/, 'director'],
  [/You write the image caption/, 'caption'],
  [/You write the motion prompt/, 'motion'],
  [/You direct a short video/, 'video direction'],
  [/You write the sound prompt/, 'sound'],
  [/immersive roleplay/, 'writer']
]
/** The orchestrator's calls, one a step; after them it says it is done. */
let script: { name: string; args: Record<string, unknown> | string }[] = []
let steps = 0
/** What the orchestrator was answered for its calls, in order. */
let loopAnswers: string[] = []
const model = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const json = (v: unknown): void => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(v))
    }
    if (url.pathname.endsWith('/models'))
      return json({ data: MODELS.map((id) => ({ id, name: id, context_length: 200000, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: id === 'fake/loop' ? ['tools'] : [], pricing: { prompt: '0.000001', completion: '0.000002' } })) })
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404)
      return res.end()
    }
    const sent = JSON.parse(body) as { model: string; stream?: boolean; tools?: unknown; messages: { role: string; content: unknown }[] }
    const usage = { prompt_tokens: 100, completion_tokens: 10, cost: 0.001 }
    const say = (content: string, tool_calls?: unknown): void => {
      if (sent.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ provider: 'Made-up', choices: [{ delta: tool_calls ? { tool_calls } : { content } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: tool_calls ? 'tool_calls' : 'stop' }], usage })}\n\n`)
        return void res.end('data: [DONE]\n\n')
      }
      json({ choices: [{ message: { role: 'assistant', content, tool_calls }, finish_reason: tool_calls ? 'tool_calls' : 'stop' }], usage })
    }
    if (sent.tools) {
      const from = sent.messages.map((m) => m.role).lastIndexOf('assistant')
      if (from >= 0) for (const m of sent.messages.slice(from + 1)) if (m.role === 'tool') loopAnswers.push(String(m.content))
      const next = script[steps++]
      return next ? say('', [{ index: 0, id: `call_${steps}`, type: 'function', function: { name: next.name, arguments: typeof next.args === 'string' ? next.args : JSON.stringify(next.args) } }]) : say('Done.')
    }
    const system = sent.messages.filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
    const job = JOBS.find(([re]) => re.test(system))?.[1] ?? 'other'
    asked.push({ job, model: sent.model })
    const by = sent.model
    if (job === 'writer') return say(`The apple rolls slowly toward the white cup, as ${by} tells it.`)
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
          image: { generate: true, aspect: 'square', character: 'absent', figures: [], prompt: `A red apple beside a white cup on a wooden table, directed by ${by}.`, brief: 'An apple and a cup.', motion: 'The apple rolls to the cup.', shots: 'take' }
        })
      )
    if (job === 'motion') return say(`The apple rolls to the cup, as ${by} words it.`)
    if (job === 'video direction') return say(JSON.stringify({ motion: 'The apple rolls to the cup.', shots: 'take' }))
    if (job === 'sound') return say('A soft roll on wood.')
    if (job === 'caption') return say(`Caption by ${by}: a red apple beside a white cup on a wooden table.`)
    return say('{}')
  })
})

const CAPTION = 'A red apple on a wooden table beside a white cup.'
const RECORD_MOTION = 'The apple on record rolls slowly to the cup.'
/** The facts every single shot's answer has beside its own (shots.ts factsOf). */
const FACTS = ['made', 'runSeconds', 'textModels', 'charged', 'texts']
/** What differs between two runs of the same work by the clock alone. */
const CLOCK = ['seconds', 'loadSeconds', 'runSeconds', 'comfyWarnings']

async function main(): Promise<void> {
  const comfyPort = await listen(comfy)
  const modelPort = await listen(model)
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  const store = await import('../src/server/store')
  const videos = await import('../src/server/video')
  const sounds = await import('../src/server/sound')
  const rules = await import('../src/server/rules')
  const rulesets = await import('../src/server/rulesets')
  const graphsApi = await import('../src/lab/graph')
  encode = (await import('../src/server/decisions')).encodePng
  const { callTool, runBare, toolSpecs, runsUnread, needsReading } = await import('../src/lab/tools')
  type Run = import('../src/lab/tools').Run
  type ShotRecord = import('../src/lab/shots').ShotRecord
  const { loadConfig, saveConfig } = await import('../src/lab/config')
  const session = await import('../src/lab/session')
  const shots = await import('../src/lab/shots')
  const offers = await import('../src/lab/offers')
  const { GUIDES } = await import('../src/lab/guides')

  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(await import('../src/server/pictures'))
  await store.saveSettings({
    comfy: { ...first.comfy, url: `http://127.0.0.1:${comfyPort}`, ...fixtureComfy(), unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors', useReference: false, loras: [], livePreview: false },
    openrouter: { ...first.openrouter, writerModel: 'fake/set-writer', directorModel: 'fake/set-director', imagePromptModel: 'fake/set-caption' }
  })
  const videoGraph = (unet: string) => ({
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unet } },
    '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
    '5': { class_type: 'EmptyVideoLatent', inputs: { width: '{{width}}', height: '{{height}}', length: '{{frames}}' } },
    '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
  })
  await videos.adoptVideoWorkflow({ name: 'wf-a', description: 'test', graph: videoGraph('model-alpha.safetensors') })
  await videos.adoptVideoWorkflow({ name: 'wf-b', description: 'test', graph: videoGraph('model-beta.safetensors') })
  const vbase = videos.cleanVideoSettings((await store.getSettings()).video)
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'wf-a', seconds: 5, fps: 24 }), parts: 1, highLength: 2 }) })
  for (const name of ['voice-a', 'voice-b']) await sounds.adoptSoundWorkflow({ name, description: 'test', graph: { '1': { class_type: 'TTSNode', inputs: { text: '{{text}}', seed: '{{seed}}', model: name } }, '9': { class_type: 'SaveAudioMP3', inputs: { audio: ['1', 0] } } } }, 'voice')
  const soundNow = sounds.cleanSoundSettings((await store.getSettings()).sound)
  await store.saveSettings({ sound: { ...soundNow, voice: { ...soundNow.voice, workflow: 'voice-a', chunk: 0 } } })
  await graphsApi.saveWorkflow(
    'lab-pic',
    'a picture workflow for the test',
    {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'model-a.safetensors' } },
      '2': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', clip: ['1', 0] } },
      '3': { class_type: 'KSampler', inputs: { seed: '{{seed}}', steps: 20, cfg: 4, model: ['1', 0] } },
      '4': { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}' } },
      '9': { class_type: 'SaveImage', inputs: { images: ['3', 0] } }
    },
    'test'
  )
  // made-up wording the lab could have written: a further caption rule, and a ruleset part for a made-up tag.
  // Rule isolation: caption.extra is a generator block, so the caption writer is told the picture pack's own text of
  // it (its shared text is the archive, told to no turn and not tried); the rule is written as that pack's text.
  const packsMod = await import('../src/server/packs')
  packsMod.ensurePictures('test')
  const picPack = packsMod.ofPicture(await store.getSettings())!.id
  packsMod.writeText(picPack, 'caption.extra', '- Keep it short and plain.', { origin: 'tested', tested: true }, 'test', 'test')
  rulesets.saveTag({ name: 'plainstyle', about: 'a made-up tag', kind: 'always-on' }, 'test')
  rulesets.createRuleset(['plainstyle'], 'a made-up style', 'test')
  rulesets.writePart(['plainstyle'], 'writer', '- Show both sides plainly.', false, 'test', 'test')

  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life' })
  const chatOf = (tags: string[] = []): Chat =>
    ({
      id: store.uid(),
      characterId: char.id,
      title: 'test',
      initialScene: store.emptyScene(),
      tags,
      messages: [
        { id: 'user0001', role: 'user', sel: 0, createdAt: 1, swipes: [{ id: 's0', content: 'Look at the table.', status: 'done', createdAt: 1 }] },
        {
          id: 'turn0001',
          role: 'assistant',
          sel: 0,
          createdAt: 2,
          swipes: [
            {
              id: 's1',
              content: 'A red apple sits on the table beside a cup.',
              status: 'done',
              createdAt: 2,
              tags,
              director: {
                scene: { location: 'a kitchen', time: 'noon', present: 'nobody', mood: 'calm', description: 'A wooden table.' },
                memory: [],
                scene_changed: false,
                look: '',
                look_changed: false,
                outfit: [],
                beat: '',
                guidance: '',
                after: true,
                image: { generate: true, aspect: 'square', character: 'absent', prompt: CAPTION, brief: 'An apple and a cup.', motion: 'The apple rolls.' }
              },
              image: { id: 'i-rec', file: 'i1.png', prompt: CAPTION, negative: 'blurry', seed: 1, width: 512, height: 512, status: 'done', createdAt: 2, unet: 'model-a.safetensors', loras: [], mode: 't2i', video: { prompt: RECORD_MOTION, status: 'done', file: 'v1.mp4' } }
            }
          ]
        }
      ],
      createdAt: 1,
      updatedAt: 2
    }) as unknown as Chat
  const saveChat = async (c: Chat): Promise<Chat> => {
    mkdirSync(store.chatDir(c.id), { recursive: true })
    writeFileSync(join(store.chatDir(c.id), 'i1.png'), encode(32, 32, new Uint8Array(32 * 32 * 3).fill(90)))
    await store.saveChat(c)
    return c
  }
  const chat = await saveChat(chatOf())
  const ruled = await saveChat(chatOf(['plainstyle']))

  // ---- runs, each in a folder of its own
  let runs = 0
  const kept: ShotRecord[] = []
  let outcome: string | undefined
  const makeRun = async (): Promise<Run> => {
    const dir = join(process.env.SCENECHAT_DATA!, `lab-run-${++runs}`)
    mkdirSync(dir, { recursive: true })
    return {
      id: `test-run-${runs}`,
      dir,
      config: { ...(await loadConfig()), maxRenders: 500, trialAskMinutes: 1000 },
      model: 'test',
      signal: new AbortController().signal,
      images: new Map(),
      renders: 0,
      shotKept: (rec: ShotRecord) => void kept.push(rec),
      trialOutcome: (o: string) => void (outcome = o)
    } as unknown as Run
  }
  /** What a call asked of the text models and of ComfyUI, in order. */
  const traced = async (go: () => Promise<unknown>): Promise<{ r: Record<string, any>; models: string[]; comfy: string[] }> => {
    asked = []
    const from = jobs.length
    let r: Record<string, any>
    try {
      r = (await go()) as Record<string, any>
    } catch (e) {
      r = { threw: e instanceof Error ? e.message : String(e) }
    }
    return { r, models: asked.map((x) => `${x.job}:${x.model}`), comfy: jobs.slice(from).map((j) => j.kind) }
  }
  const refused = (r: Record<string, unknown>): string => String(r.threw ?? r.error ?? '')
  const viaCore = (run: Run, name: string, args: Record<string, unknown>) => traced(() => callTool(name, JSON.stringify(args), run))
  const bare = (run: Run, name: string, args: Record<string, unknown>) => traced(() => runBare(name, args, run))
  const turn = { chat: chat.id, message: 'turn0001' }

  // ---- 1. each single shot through the core does what it did on its own
  const cases: [string, Record<string, unknown>][] = [
    ['chat_replay', { ...turn, rating: 'public' }],
    ['chat_replay_with', { prompt: 'A green pear on a wooden table.', ...turn, rating: 'public' }],
    ['chat_recaption', { ...turn }],
    ['chat_direct', { ...turn }],
    ['chat_rerun', { ...turn, stopAfter: 'picture', seed: 5, rating: 'public' }],
    ['chat_video', { ...turn, promptFrom: 'app', seed: 9, rating: 'public' }],
    ['chat_video', { ...turn, promptOnly: true, rating: 'public' }],
    ['chat_voice', { ...turn, seed: 3 }],
    ['render', { prompt: 'A blue cup on a shelf.', seed: 11, rating: 'public' }],
    ['run_graph', { workflow: 'lab-pic', values: { prompt: 'A pear.', seed: 4, width: 512, height: 512 }, rating: 'public' }]
  ]
  for (const [name, args] of cases) {
    const a = await bare(await makeRun(), name, args)
    kept.length = 0
    const b = await viaCore(await makeRun(), name, args)
    const what = `${name}${args.promptOnly ? ' (promptOnly)' : ''}`
    const missing = Object.keys(a.r).filter((k) => !(k in b.r))
    const added = Object.keys(b.r).filter((k) => !(k in a.r))
    const differs = Object.keys(a.r).filter((k) => !CLOCK.includes(k) && k in b.r && JSON.stringify(a.r[k]) !== JSON.stringify(b.r[k]) && !/seconds|Seconds/.test(JSON.stringify(a.r[k])))
    check(`${what} through the core: no error, every field of its answer still there, only the common facts added`, !refused(a.r) && !refused(b.r) && !missing.length && added.every((k) => FACTS.includes(k)) && b.r.made !== undefined, { missing, added, a: refused(a.r), b: refused(b.r) })
    check(`${what}: the same answer values, the clock aside`, !differs.length, differs.map((k) => [k, a.r[k], b.r[k]]))
    check(`${what}: the same text model calls and ComfyUI jobs, in the same order`, JSON.stringify(a.models) === JSON.stringify(b.models) && JSON.stringify(a.comfy) === JSON.stringify(b.comfy), { bare: [a.models, a.comfy], core: [b.models, b.comfy] })
    if (/chat_recaption|chat_direct|chat_rerun|promptOnly/.test(what)) check(`${what}: the text models it asked are in textModels, with what they were charged`, Array.isArray(b.r.textModels) && b.r.textModels.length > 0 && b.r.charged > 0 && b.r.textModels.every((m: any) => m.calls > 0 && m.tokensRead > 0), b.r.textModels)
  }
  const trialFiles = Array.from({ length: runs }, (_, i) => readdirSync(join(process.env.SCENECHAT_DATA!, `lab-run-${i + 1}`)).filter((n) => /^trl-/.test(n))).flat()
  check('a single shot is not kept as a trial (no trl- record in any of their sessions)', trialFiles.length === 0, trialFiles)
  {
    const run = await makeRun()
    await viaCore(run, 'chat_replay', { ...turn, rating: 'public' })
    const again = await viaCore(run, 'chat_replay', { ...turn, rating: 'public' })
    const third = await viaCore(run, 'chat_replay', { ...turn, rating: 'public' })
    check('a job the session rendered is not rendered again, made is empty, and the answer is word for word the same each time', again.comfy.length === 0 && again.r.samePictureAs === 'img-001' && Array.isArray(again.r.made) && again.r.made.length === 0 && JSON.stringify(again.r) === JSON.stringify(third.r), again.r)
    const rerun = await viaCore(run, 'chat_rerun', { ...turn, stopAfter: 'picture', seed: 5, rating: 'public' })
    check('chat_rerun through the core: made names its picture and its turn, texts the turn it kept', rerun.r.made?.includes(rerun.r.picture?.image) && rerun.r.made?.includes(rerun.r.turn) && JSON.stringify(rerun.r.texts) === JSON.stringify([rerun.r.turn]), { made: rerun.r.made, texts: rerun.r.texts })
    const p = await viaCore(run, 'chat_video', { ...turn, promptOnly: true, rating: 'public' })
    check('chat_video promptOnly through the core: it keeps the prompt it wrote (texts: prm-) and renders nothing', /^prm-/.test(String(p.r.promptId)) && p.r.texts?.[0] === p.r.promptId && p.comfy.length === 0, p.r)
    const replayed = await viaCore(run, 'chat_video', { ...turn, promptFrom: 'replay', replay: p.r.promptId, seed: 9, rating: 'public' })
    const other = await saveChat(chatOf())
    const elsewhere = await viaCore(run, 'chat_video', { chat: other.id, message: 'turn0001', promptFrom: 'replay', replay: p.r.promptId, rating: 'public' })
    check('a written prompt renders on the turn it was written for, and is refused on another (as before)', !refused(replayed.r) && /^vid-/.test(String(replayed.r.video)) && /was written for another chat/.test(refused(elsewhere.r)) && elsewhere.comfy.length === 0, { ok: replayed.r.video, err: refused(replayed.r), refused: refused(elsewhere.r) })
  }

  // ---- 2. new names and old names
  {
    const run = await makeRun()
    const pictured = (): string => promptOf(jobs[jobs.length - 1]?.graph ?? {})
    let x = await viaCore(run, 'chat_replay_with', { caption: 'A green pear on a wooden table.', ...turn, rating: 'public' })
    check('chat_replay_with takes caption (new name of prompt): it renders that caption', /^img-/.test(String(x.r.image)) && pictured() === 'A green pear on a wooden table.' && JSON.stringify(x.r.changed) === '["prompt"]', { r: x.r, prompt: pictured() })
    x = await viaCore(run, 'chat_replay_with', { prompt: 'A green pear on a wooden table.', ...turn, rating: 'public' })
    check('and the old name prompt is the same job: not rendered again', x.r.samePictureAs === 'img-001' && x.comfy.length === 0, x.r)
    x = await viaCore(run, 'chat_replay_with', { caption: 'A green pear.', prompt: 'A red pear.', ...turn, rating: 'public' })
    check('caption and prompt both, with different values: refused in the common words, nothing rendered', /caption and prompt both arrived/.test(refused(x.r)) && /NOTHING WAS RENDERED/.test(refused(x.r)) && /refused the same way/.test(refused(x.r)) && x.comfy.length === 0, refused(x.r))
    x = await viaCore(run, 'chat_replay_with', { find: 'white cup', put: 'blue bowl', ...turn, rating: 'public' })
    check('find and put change words of the caption on record, and that is the change', /^img-/.test(String(x.r.image)) && pictured() === CAPTION.replace('white cup', 'blue bowl') && x.r.captionChanged === true, { r: x.r, prompt: pictured() })
    x = await viaCore(run, 'chat_replay_with', { find: 'a purple dog', put: 'a cat', ...turn, rating: 'public' })
    check('find that is not in the caption is refused in words, nothing rendered', /find is not in the caption/.test(refused(x.r)) && x.comfy.length === 0, refused(x.r))
    x = await viaCore(run, 'chat_replay_with', { put: 'a cat', ...turn, rating: 'public' })
    check('put without find: refused in the common words', /put arrived without find/.test(refused(x.r)) && /NOTHING WAS RENDERED/.test(refused(x.r)) && x.comfy.length === 0, refused(x.r))
    x = await viaCore(run, 'chat_replay_with', { blocking: 'none', ...turn, rating: 'public' })
    const y = await viaCore(run, 'chat_replay_with', { boxes: 'none', ...turn, rating: 'public' })
    check('blocking and boxes are no change any more: a call with nothing else is refused, nothing rendered', /No change arrived/.test(refused(x.r)) && /No change arrived/.test(refused(y.r)) && x.comfy.length === 0 && y.comfy.length === 0, { x: x.r, y: y.r })
    x = await viaCore(run, 'chat_recaption', { ...turn, caption_model: 'fake/try-caption' })
    const z = await viaCore(run, 'chat_recaption', { ...turn, model: 'fake/try-caption' })
    check('chat_recaption: caption_model and its old name model both go to that model', x.models.join() === 'caption:fake/try-caption' && z.models.join() === 'caption:fake/try-caption', [x.models, z.models, refused(x.r)])
    x = await viaCore(run, 'chat_direct', { ...turn, director: 'fake/try-director' })
    check('chat_direct: director (new name of model) directs with that model', x.models.length > 0 && x.models.every((m) => m === 'director:fake/try-director'), [x.models, refused(x.r)])
    x = await viaCore(run, 'chat_rerun', { ...turn, caption_model: 'fake/try-caption', sent_as: 'image', stopAfter: 'caption', rating: 'public' })
    check('chat_rerun: caption_model and sent_as (new names of caption and sentAs)', x.models.includes('caption:fake/try-caption') && x.comfy.length === 0 && !refused(x.r), { models: x.models, err: refused(x.r) })
    x = await viaCore(run, 'chat_video', { ...turn, promptFrom: 'own', motion_prompt: 'The pear rolls off the table, made up.', seed: 2, rating: 'public' })
    check('chat_video: motion_prompt (new name of prompt) is the prompt rendered', /^vid-/.test(String(x.r.video)) && jobs.slice(-Math.max(1, x.comfy.length)).some((j) => promptOf(j.graph) === 'The pear rolls off the table, made up.'), { r: refused(x.r), comfy: x.comfy })
    x = await viaCore(run, 'chat_video', { ...turn, promptFrom: 'own', motion_prompt: 'One.', prompt: 'Two.', rating: 'public' })
    check('chat_video: motion_prompt and prompt both, with different values: refused', /motion_prompt and prompt both arrived/.test(refused(x.r)) && x.comfy.length === 0, refused(x.r))
    x = await viaCore(run, 'chat_voice', { ...turn, line: 'Hello there, said in a test.', seed: 1 })
    check('chat_voice: line (new name of text) is what is spoken', /^aud-/.test(String(x.r.audio)) && nodesOf(jobs[jobs.length - 1].graph, 'TTSNode')[0]?.inputs.text === 'Hello there, said in a test.', { r: x.r })
    x = await viaCore(run, 'chat_voice', { ...turn, text: 'Hello there, said in a test.', seed: 1 })
    check('chat_voice: text (old name) still works, and is the same job', /^aud-/.test(String(x.r.audio)) && nodesOf(jobs[jobs.length - 1].graph, 'TTSNode')[0]?.inputs.text === 'Hello there, said in a test.', { r: x.r })
    const specOf = (n: string) => toolSpecs.find((t) => t.function.name === n)!.function as unknown as { description: string; parameters: { properties: Record<string, unknown>; required?: string[] } }
    check(
      'the tool list shows the new names (caption, find, put, caption_model, director, sent_as, motion_prompt, sound_prompt, end_image, line), and neither blocking nor boxes',
      ['caption', 'find', 'put'].every((k) => k in specOf('chat_replay_with').parameters.properties) &&
        !['blocking', 'boxes'].some((k) => k in specOf('chat_replay_with').parameters.properties) &&
        'caption_model' in specOf('chat_recaption').parameters.properties &&
        'director' in specOf('chat_direct').parameters.properties &&
        ['caption_model', 'sent_as'].every((k) => k in specOf('chat_rerun').parameters.properties) &&
        ['motion_prompt', 'sound_prompt', 'end_image'].every((k) => k in specOf('chat_video').parameters.properties) &&
        'line' in specOf('chat_voice').parameters.properties
    )
    check('every single shot says in its description that it is one try and a comparison is a trial', shots.SHOT_TOOLS.every((n) => /A single shot: one try, nothing compared; to compare variants, or values, run a trial\./.test(specOf(n).description)))
    check('the trial description stays under 1300 characters and names trial_adopt and the single shots', specOf('trial').description.length < 1300 && /trial_adopt/.test(specOf('trial').description) && /single shot/.test(specOf('trial').description), specOf('trial').description.length)
    check('the trials guide says when a single shot is the tool, and names trial_adopt', /One try of one thing, with nothing to compare it with, is a single shot/.test(GUIDES.trials.text) && /trial_adopt/.test(GUIDES.trials.text) && GUIDES.trials.tools.includes('trial_adopt'))
    check('trial_adopt is not a tool that runs unread, and needs its description read', !runsUnread().includes('trial_adopt') && needsReading('trial_adopt'))
  }

  // ---- 3. every lost-argument refusal of the nine tools, in the common words
  {
    const run = await makeRun()
    const lost: [string, Record<string, unknown>, RegExp, string][] = [
      ['chat_replay', { message: 'turn0001', rating: 'public' }, /No chat arrived/, 'RENDERED'],
      ['chat_replay_with', { ...turn, rating: 'public' }, /No change arrived/, 'RENDERED'],
      ['chat_recaption', { message: 'turn0001' }, /No chat arrived/, 'WRITTEN'],
      ['chat_direct', { ...turn, thinking: 'off' }, /no model arrived/, 'WRITTEN'],
      ['chat_rerun', { writer: 'fake/set-writer', rating: 'public' }, /No chat arrived/, 'MADE'],
      ['chat_video', { ...turn, rating: 'public' }, /does not say whose prompt/, 'RENDERED'],
      ['chat_video', { ...turn, promptFrom: 'own', rating: 'public' }, /no prompt arrived/, 'RENDERED'],
      ['chat_video', { ...turn, promptFrom: 'replay', rating: 'public' }, /no replay arrived/, 'RENDERED'],
      ['chat_voice', { message: 'turn0001' }, /No chat arrived/, 'RENDERED'],
      ['render', { rating: 'public', seed: 1 }, /No prompt arrived/, 'RENDERED'],
      ['run_graph', { rating: 'public', label: 'x' }, /No graph arrived/, 'RUN']
    ]
    for (const [name, args, what, nothing] of lost) {
      const x = await viaCore(run, name, args)
      const text = refused(x.r)
      const keys = Object.keys(args).join(', ')
      check(
        `${name} that lost ${what.source}: what arrived, NOTHING WAS ${nothing}, the same call fails the same way, how to write it; nothing asked of anyone`,
        what.test(text) && text.includes(`The call came with these arguments: ${keys}.`) && text.includes(`NOTHING WAS ${nothing}, and the same call will be refused the same way.`) && x.models.length === 0 && x.comfy.length === 0 && /arrived/.test(text),
        text
      )
    }
  }

  // ---- 4. the one-tile card of a single shot: a picture, a video, a text
  {
    const run = await makeRun()
    kept.length = 0
    await viaCore(run, 'chat_replay_with', { caption: 'A green pear on a wooden table.', ...turn, rating: 'public', label: 'a pear' })
    await viaCore(run, 'chat_video', { ...turn, promptFrom: 'app', seed: 9, rating: 'public' })
    await viaCore(run, 'chat_recaption', { ...turn })
    const [pic, vid, txt] = kept
    const cardOf = (rec: ShotRecord) => shots.shotCard(rec, { sessionId: 'lab-x', itemId: 'item-1', images: run.images })!
    let c = cardOf(pic)
    let t = c?.variants[0]?.tiles
    check(
      'a picture: one tile, the picture as its media, and under details its render with time, seed, model and size',
      c.shows === 'picture' && c.variants.length === 1 && t.length === 1 && t[0].image === 'img-001' && t[0].media?.kind === 'picture' && t[0].state === 'done' && t[0].renders?.length === 1 && typeof t[0].renders[0].seconds === 'number' && t[0].renders[0].seed === 1 && t[0].renders[0].model === 'model-a.safetensors' && t[0].renders[0].size === '512×512' && c.label === 'a pear' && c.variants[0].changes[0]?.said === 'caption: A green pear on a wooden table.',
      c
    )
    c = cardOf(vid)
    t = c?.variants[0]?.tiles
    check(
      'a video: one tile, the video as its media, its render with the workflow and its jobs, and the motion prompt written with its model, tokens and cost',
      c.shows === 'video' && t.length === 1 && t[0].media?.kind === 'video' && t[0].renders?.[0]?.workflow === 'wf-a' && (t[0].renders?.[0]?.jobs ?? 0) >= 1 && t[0].writings?.[0]?.job === 'the motion prompt' && (t[0].writings?.[0]?.models?.length ?? 0) >= 1 && (t[0].writings?.[0]?.tokensRead ?? 0) >= 100 && typeof t[0].writings?.[0]?.charged === 'number',
      c
    )
    c = cardOf(txt)
    t = c?.variants[0]?.tiles
    check(
      'a text: one tile with the caption as its text, and its writing with the model, tokens and cost',
      c.shows === 'text' && t.length === 1 && /Caption by fake\/set-caption/.test(String(t[0].text)) && t[0].writings?.[0]?.models?.[0] === 'fake/set-caption' && t[0].writings?.[0]?.tokensRead === 100 && t[0].writings?.[0]?.tokensWritten === 10 && t[0].writings?.[0]?.charged === 0.001,
      c
    )
    check('its totals count the writing once', c.totals.writings === 1 && c.totals.charged === 0.001, c.totals)
    kept.length = 0
    await viaCore(run, 'chat_replay_with', { find: 'white cup', put: 'blue bowl', ...turn, rating: 'public' })
    c = cardOf(kept[0])
    check('find and put are said on the card as the trial says a change of words', c.variants[0].changes.length === 1 && c.variants[0].changes[0].said === 'caption: "white cup" becomes "blue bowl"', c.variants[0].changes)
    kept.length = 0
    await viaCore(run, 'render', { prompt: 'Two cups.', count: 2, seed: 3, rating: 'public' })
    check('render of two pictures keeps no one-tile record: its row keeps its pictures', kept.length === 0)
  }

  // ---- 5. trial_adopt
  {
    const run = await makeRun()
    const base = { chat: ruled.id, message: 'turn0001' }
    let x = await viaCore(run, 'trial', {
      changes: [
        { name: 'word', what: `rule:caption.extra@${picPack}`, find: 'short and plain', put: 'short, plain and made up' },
        { name: 'flow', what: 'caption_model', to: 'fake/try-caption' },
        { name: 'cap', what: 'caption', find: 'white cup', put: 'blue bowl' }
      ],
      base,
      make: 'caption',
      variants: ['word', 'flow', 'cap', 'word+cap'],
      repeats: 1
    })
    const t1 = String(x.r.trial ?? '')
    check('a trial of a rule word, a model and a caption word is made', /^trl-/.test(t1) && outcome === 'made', refused(x.r) || x.r)
    x = await viaCore(run, 'trial', { changes: [{ name: 'wf', what: 'workflow', to: 'wf-b' }, { name: 'rate', what: 'fps', values: [16, 30] }], base: turn, make: 'video', repeats: 1 })
    const t2 = String(x.r.trial ?? '')
    check('a trial of a video workflow and a number is made', /^trl-/.test(t2), refused(x.r) || x.r)
    x = await viaCore(run, 'trial', { changes: [{ name: 'w2', what: `rule:caption.extra@${picPack}`, find: 'Keep it', put: 'Keep each one' }], base, make: 'caption', repeats: 1, blind: true })
    const t3 = String(x.r.trial ?? '')
    check('a blind trial is made', /^trl-/.test(t3), refused(x.r) || x.r)
    x = await viaCore(run, 'trial', { changes: [{ name: 'rs', what: 'ruleset:plainstyle.writer', find: 'both sides plainly', put: 'both sides in a made-up way' }], base, make: 'reply', repeats: 1 })
    const t4 = String(x.r.trial ?? '')
    check('a trial of a ruleset word is made', /^trl-/.test(t4), refused(x.r) || x.r)
    // rule isolation: the rule word is the picture pack's own text of caption.extra, and adopting it is a proven write
    // (pack_write with this trial as its proof), not rules_write of the shared text, which is the archive and stays as it was
    const packText = () => packsMod.get(picPack).wording['caption.extra']
    const ruleNow = (): string => packText()?.text ?? ''
    const sharedBefore = rules.getRule('caption.extra').text
    const partNow = (): string => rulesets.library().rulesets.find((r) => r.tags.join('+') === 'plainstyle')?.parts.writer?.text ?? ''
    // the change logs: rules-history.jsonl and packs-history.jsonl or, for wording not rated, their -private files (made-up wording here)
    const history = (): string => ['rules-history.jsonl', 'rules-history-private.jsonl', 'packs-history.jsonl', 'packs-history-private.jsonl'].map((n) => join(store.libraryDir(), n)).filter(existsSync).map((f) => readFileSync(f, 'utf8')).join('')
    const adopt = (args: Record<string, unknown>) => viaCore(run, 'trial_adopt', args)

    x = await adopt({ trial: t1, variant: 'word', reason: 'the made-up word read better' })
    check(
      "a rule word of the picture pack: adopted through pack_write with the trial as its proof, the pack's text has the words and is tested, the change log has the reason, and the shared text is untouched",
      x.r.changes?.[0]?.outcome === 'adopted' && x.r.changes[0].by === 'pack_write' && new RegExp(t1).test(String(x.r.changes[0].proof)) && ruleNow() === '- Keep it short, plain and made up.' && packText()?.origin === 'tested' && !packText()?.untested && /the made-up word read better/.test(history()) && rules.getRule('caption.extra').text === sharedBefore,
      { r: x.r, err: refused(x.r), rule: ruleNow() }
    )
    const logged = history()
    x = await adopt({ trial: t1, variant: 'word', reason: 'again' })
    check('the same adoption again: already in force, nothing written', x.r.changes?.[0]?.outcome === 'already in force' && ruleNow() === '- Keep it short, plain and made up.' && history() === logged, x.r)
    x = await adopt({ trial: t1, variant: 'word+cap', reason: 'both' })
    const of = (n: string) => (x.r.changes ?? []).find((c: any) => c.change === n)
    check('a caption word is not adoptable (a text of one turn), said with why, and does not stop the rule word beside it', x.r.changes?.length === 2 && of('cap')?.outcome === 'not adoptable' && /one turn/.test(String(of('cap')?.why)) && of('word')?.outcome === 'already in force', x.r)
    x = await adopt({ trial: t1, variant: 'flow', reason: 'a better caption writer' })
    check('a model: adopted through set_text_models', x.r.changes?.[0]?.outcome === 'adopted' && x.r.changes[0].by === 'set_text_models' && (await store.getSettings()).openrouter.imagePromptModel === 'fake/try-caption', { r: x.r, err: refused(x.r) })
    x = await adopt({ trial: t4, variant: 'rs', reason: 'the ruleset reads better' })
    check('a ruleset word: adopted through ruleset_write, the part has the words', x.r.changes?.[0]?.outcome === 'adopted' && x.r.changes[0].by === 'ruleset_write' && partNow() === '- Show both sides in a made-up way.', { r: x.r, err: refused(x.r), part: partNow() })
    const standard = async () => videos.profileOf(videos.cleanVideoSettings((await store.getSettings()).video), 'standard')
    x = await adopt({ trial: t2, variant: 'wf', reason: 'smoother' })
    check('a video workflow: adopted through set_video', x.r.changes?.[0]?.outcome === 'adopted' && x.r.changes[0].by === 'set_video' && (await standard()).workflow === 'wf-b', { r: x.r, err: refused(x.r) })
    x = await adopt({ trial: t2, variant: 'rate=30', reason: 'smoother motion' })
    check('a number of a sweep (rate=30): adopted through set_video with the tested value', x.r.changes?.[0]?.outcome === 'adopted' && (await standard()).fps === 30, { r: x.r, err: refused(x.r), fps: (await standard()).fps })
    x = await adopt({ trial: t2, variant: 'rate=30', reason: 'again' })
    check('and again: already in force', x.r.changes?.[0]?.outcome === 'already in force', x.r)
    x = await adopt({ trial: t1, variant: 'baseline', reason: 'x' })
    check('the baseline: refused in words, it is what is in force', /The baseline is what is in force/.test(refused(x.r)) && /NOTHING WAS CHANGED/.test(refused(x.r)), refused(x.r))
    x = await adopt({ trial: t3, variant: 'w2', reason: 'x' })
    check('a blind trial whose labels are not back: refused in words, nothing changed', /blind trial/.test(refused(x.r)) && /labels are not back/.test(refused(x.r)) && ruleNow() === '- Keep it short, plain and made up.', refused(x.r))
    x = await adopt({ variant: 'word', reason: 'x' })
    check('trial lost: refused in the common words', /No trial arrived/.test(refused(x.r)) && /The call came with these arguments: variant, reason\./.test(refused(x.r)) && /NOTHING WAS CHANGED/.test(refused(x.r)), refused(x.r))
    x = await adopt({ trial: t1, reason: 'x' })
    check('variant lost: refused in the common words', /No variant arrived/.test(refused(x.r)) && /NOTHING WAS CHANGED/.test(refused(x.r)), refused(x.r))
    x = await adopt({ trial: t1, variant: 'nope', reason: 'x' })
    check('a variant the trial does not have: refused, its variants named', /has no variant named "nope"/.test(refused(x.r)) && /word, flow/.test(refused(x.r)), refused(x.r))
  }

  // ---- 6. the fallback, through the session loop with a made-up orchestrator
  {
    await saveConfig({ ...(await loadConfig()), orchestratorModel: 'fake/loop', toolList: 'full' })
    const play = async (calls: typeof script): Promise<{ items: any[]; answers: string[]; ended: string }> => {
      const s = await session.createSession()
      script = calls
      steps = 0
      loopAnswers = []
      await session.send(s.id, 'Compare two captions.', { interactive: false })
      await session.whenIdle(s.id)
      const items = (await session.getSession(s.id)).items as any[]
      const answers = loopAnswers
      return { items, answers, ended: items.filter((i) => i.kind === 'notice').map((i) => i.text).join(' | ') }
    }
    const broken = { name: 'trial', args: { base: { chat: chat.id, message: 'turn0001' }, make: 'caption' } }
    const merits = { name: 'trial', args: { changes: [{ name: 'w', what: 'caption', find: 'a purple dog', put: 'a cat' }], base: { chat: chat.id, message: 'turn0001' }, make: 'caption' } }
    const fine = { name: 'trial', args: { changes: [{ name: 'w', what: 'caption', find: 'white cup', put: 'blue bowl' }], base: { chat: chat.id, message: 'turn0001' }, make: 'caption', planOnly: true } }
    const popups = (items: any[]) => items.filter((i) => i.kind === 'notice' && i.popup)
    let p = await play([broken, broken, broken, broken, broken, broken, broken, broken])
    const told = p.answers.map((a) => /singleShotsNow/.test(a))
    check('two broken trial calls in a row: the second answer tells it to make the variants with single shots, names the tools for its make, and what to hold equal', !told[0] && told[1] && /chat_recaption/.test(p.answers[1]) && /same seed/.test(p.answers[1]) && /prm-/.test(p.answers[1]) && /No changes arrived/.test(p.answers[1]), p.answers.slice(0, 2))
    check('the owner gets one pop-up notice, in plain words', popups(p.items).length === 1 && /incomplete/.test(popups(p.items)[0].text) && !/trial_|single shot|argument/.test(popups(p.items)[0].text), popups(p.items))
    check('the same-call guard still ends a turn of the same broken call, as it decides', /kept making a call that had been refused/.test(p.ended) && p.items.filter((i) => i.kind === 'tool').length <= 7, { ended: p.ended, tools: p.items.filter((i) => i.kind === 'tool').length })
    const seen = await offers.seenOf('fake/loop')
    const calls = Object.values(seen).flatMap((s: any) => s.calls ?? [])
    check("the broken calls are kept with the model's record of broken calls, the first and the second among them", calls.filter((c: any) => c.tool === 'trial' && /No changes arrived/.test(c.why)).length >= 2, calls)
    p = await play([broken, merits, broken])
    check('a call refused on its merits (find not in the text) does not count, and sets the count back: no instruction, no pop-up', !p.answers.some((a) => /singleShotsNow/.test(a)) && popups(p.items).length === 0 && /are not in/.test(p.answers[1] ?? ''), p.answers)
    p = await play([broken, fine, broken])
    check('a trial that is made (planOnly) sets the count back: no instruction, no pop-up', !p.answers.some((a) => /singleShotsNow/.test(a)) && popups(p.items).length === 0 && /planOnly/.test(p.answers[1] ?? ''), p.answers)
    p = await play([
      { name: 'trial', args: '{"changes": [ {"name": "w", "what": "caption", "find": "white' },
      { name: 'trial', args: '{"changes": [ {"name": "w"' }
    ])
    check('two trial calls whose arguments could not be read count as broken too', /singleShotsNow/.test(p.answers[1] ?? '') && popups(p.items).length === 1, p.answers)
  }

  console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nall ${passed} passed`)
  process.exitCode = failed ? 1 : 0
  for (const s of sockets) s.destroy()
  comfy.close()
  model.close()
  comfy.closeAllConnections()
  model.closeAllConnections()
}

void main().catch((e) => {
  console.error(e)
  process.exitCode = 1
  comfy.close()
  model.close()
})
