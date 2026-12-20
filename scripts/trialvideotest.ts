/**
 * A check of the lab's trial tool, slice 3 (docs/trial-tool.md): videos, workflows, sound and voice.
 * A turn's video made in variants (a word of the caption, another workflow, the video's numbers), the
 * motion prompt shared or kept as the rules say, high quality and a ruleset's workflow as chat_video
 * has them, a saved workflow as the base with value: and graph: changes, the sound of a video and the
 * voice of a reply, the cuts and the difference from the baseline in the rows, one frame sheet, the
 * estimate with videos, the owner's yes and the budget, a stop and going on, a server restart with a
 * job ComfyUI finished meanwhile collected into the trial, and a chat's job that comes in during a
 * trial running before the trial's next one. On a scratch data folder with made-up text models and a
 * made-up ComfyUI that runs one job at a time in the order it was given them (FIFO), keeps every graph,
 * returns a skeleton MP4 for a video (its identity in a box of its own), frames of it for the frame
 * job, a small MP3 for a sound, and counts how many of the trial's jobs it holds at once. Pictures are made
 * with a made-up picture workflow (scripts/picturefixtures.ts).
 * Run: SCENECHAT_DATA=<an empty scratch folder> node --import tsx scripts/trialvideotest.ts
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
/** A frame of a video: its colour from what made the video, moving a little each frame; a video of model-beta jumps halfway (a cut). Kept under 256, so no colour wraps round into a cut of its own. */
function frameOf(j: Job, i: number): Buffer {
  // the name a loader takes: the uploaded file's, " [temp]" after it
  const file = String(nodesOf(j.graph, 'LoadVideo')[0]?.inputs.file ?? '').replace(/ \[temp\]$/, '')
  const identity = identityByUpload.get(file) ?? file
  const colour = createHash('sha1').update(identity).digest()
  const cut = /model-beta/.test(identity) && i >= FRAMES / 2 ? 110 : 0
  const [w, h] = [16, 8]
  const rgb = new Uint8Array(w * h * 3)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) rgb[(y * w + x) * 3 + c] = (colour[c] % 60) + ((x * 3 + y * 5 + c) % 16) + i * 2 + cut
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

// ---- text models that do the job they are asked for
interface Asked {
  job: string
  model: string
  read: string
}
let asked: Asked[] = []
const MODELS = ['fake/set-writer', 'fake/set-director', 'fake/set-caption']
const JOBS: [RegExp, string][] = [
  [/You are the DIRECTOR/, 'director'],
  [/You write the image caption/, 'caption'],
  [/You write the motion prompt/, 'motion'],
  [/You direct a short video/, 'video direction'],
  [/You write the sound prompt/, 'sound'],
  [/immersive roleplay/, 'writer']
]
let motions = 0
let soundsWritten = 0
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
      return json({ data: MODELS.map((id) => ({ id, name: id, context_length: 200000, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: [], pricing: { prompt: '0.000001', completion: '0.000002' } })) })
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404)
      return res.end()
    }
    const sent = JSON.parse(body) as { model: string; stream?: boolean; messages: { role: string; content: unknown }[] }
    const usage = { prompt_tokens: 100, completion_tokens: 10, cost: 0.001 }
    const say = (content: string): void => {
      if (sent.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ provider: 'Made-up', choices: [{ delta: { content } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage })}\n\n`)
        return void res.end('data: [DONE]\n\n')
      }
      json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage })
    }
    const system = sent.messages.filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
    const job = JOBS.find(([re]) => re.test(system))?.[1] ?? 'other'
    const read = JSON.stringify(sent.messages)
    asked.push({ job, model: sent.model, read })
    if (job === 'motion') return say(`Motion number ${++motions}: the apple rolls to the cup.`)
    if (job === 'video direction') return say(JSON.stringify({ motion: 'The apple rolls to the cup.', shots: 'take' }))
    if (job === 'sound') return say(`Sound number ${++soundsWritten}: a soft roll on wood.`)
    if (job === 'caption') return say('Caption written anew: a red apple beside a white cup.')
    return say('{}')
  })
})

/** Every file of a folder and its subfolders with a hash of its bytes, to see afterwards that none changed. */
function filesOf(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (statSync(p).isDirectory()) walk(p)
      else out[p.slice(dir.length)] = sha1(readFileSync(p))
    }
  }
  if (existsSync(dir)) walk(dir)
  return out
}

const CAPTION = 'A red apple on a wooden table beside a white cup.'
const RECORD_MOTION = 'The apple on record rolls slowly to the cup.'

async function main(): Promise<void> {
  const comfyPort = await listen(comfy)
  const modelPort = await listen(model)
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  const store = await import('../src/server/store')
  const videos = await import('../src/server/video')
  const sounds = await import('../src/server/sound')
  const rulesets = await import('../src/server/rulesets')
  const comfyApi = await import('../src/server/comfy')
  const graphsApi = await import('../src/lab/graph')
  encode = (await import('../src/server/decisions')).encodePng
  const { decodePng } = await import('../src/lab/png')
  const { callTool } = await import('../src/lab/tools')
  type Run = import('../src/lab/tools').Run
  type QueuedJob = import('../src/lab/tools').QueuedJob
  const { loadConfig, saveConfig, sessionsDir } = await import('../src/lab/config')
  const session = await import('../src/lab/session')

  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(await import('../src/server/pictures'))
  await store.saveSettings({
    comfy: { ...first.comfy, url: `http://127.0.0.1:${comfyPort}`, ...fixtureComfy(), unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors', useReference: false, loras: [], livePreview: false },
    openrouter: { ...first.openrouter, writerModel: 'fake/set-writer', directorModel: 'fake/set-director', imagePromptModel: 'fake/set-caption' }
  })
  // video workflows: wf-a (model-alpha), wf-b (model-beta: its videos have a cut halfway), wf-r for a ruleset
  const videoGraph = (unet: string) => ({
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unet } },
    '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
    '5': { class_type: 'EmptyVideoLatent', inputs: { width: '{{width}}', height: '{{height}}', length: '{{frames}}' } },
    '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
  })
  await videos.adoptVideoWorkflow({ name: 'wf-a', description: 'test', graph: videoGraph('model-alpha.safetensors') })
  await videos.adoptVideoWorkflow({ name: 'wf-b', description: 'test', graph: videoGraph('model-beta.safetensors') })
  // the ruleset's workflow: the profile's model with an add-on in its graph (rule isolation, slice C: a ruleset's workflow of another model is not swapped in)
  await videos.adoptVideoWorkflow({ name: 'wf-r', description: 'test', graph: { ...videoGraph('model-alpha.safetensors'), '6': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: 'lora-ruled.safetensors', strength_model: 1 } } } })
  const vbase = videos.cleanVideoSettings((await store.getSettings()).video)
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'wf-a', seconds: 5, fps: 24 }), parts: 1, highLength: 2 }) })
  // a sound workflow for videos and two voice workflows
  await sounds.adoptSoundWorkflow({ name: 'snd-a', description: 'test', graph: { '1': { class_type: 'LoadVideo', inputs: { file: '{{video}}' } }, '2': { class_type: 'SoundModel', inputs: { text: '{{prompt}}', seed: '{{seed}}' } }, '9': { class_type: 'SaveAudioMP3', inputs: { audio: ['2', 0] } } } }, 'video')
  for (const name of ['voice-a', 'voice-b']) await sounds.adoptSoundWorkflow({ name, description: 'test', graph: { '1': { class_type: 'TTSNode', inputs: { text: '{{text}}', seed: '{{seed}}', model: name } }, '9': { class_type: 'SaveAudioMP3', inputs: { audio: ['1', 0] } } } }, 'voice')
  const soundNow = sounds.cleanSoundSettings((await store.getSettings()).sound)
  await store.saveSettings({ sound: { ...soundNow, video: { ...soundNow.video, workflow: 'snd-a', auto: false }, voice: { ...soundNow.voice, workflow: 'voice-a', chunk: 0 } } })
  // a saved workflow of the lab that puts out a picture: a base of its own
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
  // rulesets that name a video workflow for a turn's tags
  rulesets.saveTag({ name: 'duel', about: 'a fight', kind: 'conditional', when: 'two people fight' }, 'test')
  rulesets.createRuleset(['duel'], 'fights', 'test')
  await rulesets.writeUses(['duel'], { video: { workflow: 'wf-r', seconds: 4 } }, 'test')

  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life' })
  const chatOf = (o: { tags?: string[]; quality?: 'high' } = {}): Chat =>
    ({
      id: store.uid(),
      characterId: char.id,
      title: 'test',
      initialScene: store.emptyScene(),
      tags: [],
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
              // the tags kept with the turn (none for the first chat): a ruleset's workflow for it is known without asking
              tags: o.tags ?? [],
              ...(o.quality ? { videoQuality: o.quality } : {}),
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
              image: { id: 'i-rec', file: 'i1.png', prompt: CAPTION, negative: 'blurry', seed: 1, width: 512, height: 512, status: 'done', createdAt: 2, unet: 'model-a.safetensors', loras: [], mode: 't2i', workflow: 'test-pictures', video: { prompt: RECORD_MOTION, status: 'done', file: 'v1.mp4' } }
            }
          ]
        }
      ],
      createdAt: 1,
      updatedAt: 2
    }) as unknown as Chat
  const chat = chatOf()
  const ruled = chatOf({ tags: ['duel'], quality: 'high' })
  for (const c of [chat, ruled]) {
    mkdirSync(store.chatDir(c.id), { recursive: true })
    writeFileSync(join(store.chatDir(c.id), 'i1.png'), encode(32, 32, new Uint8Array(32 * 32 * 3).fill(90)))
    await store.saveChat(c)
  }
  await store.getSettings()
  ;(await import('../src/server/rulesets')).library()

  // the run a tool call is made in
  let controller = new AbortController()
  let answer = 'Yes'
  const questions: string[] = []
  const shown: string[][] = []
  let images = new Map()
  let queued: QueuedJob[] = []
  const runDir = join(process.env.SCENECHAT_DATA!, 'lab-run')
  const makeRun = async (o: { maxRenders?: number; askMinutes?: number; dir?: string; images?: Map<string, unknown> } = {}): Promise<Run> => {
    controller = new AbortController()
    const config = { ...(await loadConfig()), maxRenders: o.maxRenders ?? 500, trialAskMinutes: o.askMinutes ?? 1000 }
    return {
      id: 'test-run',
      dir: o.dir ?? runDir,
      config,
      model: 'test',
      signal: controller.signal,
      images: o.images ?? images,
      renders: 0,
      seesImages: true,
      attach: (ids: string[]) => {
        shown.push(ids)
        return { shown: ids, left: [], room: 5, limit: 5 }
      },
      queued: (j: QueuedJob) => void queued.push(j),
      confirm: async (q: string) => {
        questions.push(q)
        return answer
      }
    } as unknown as Run
  }
  let run = await makeRun()
  mkdirSync(run.dir, { recursive: true })
  const call = async (name: string, args: Record<string, unknown>, given?: Run): Promise<Record<string, any>> => {
    asked = []
    try {
      return (await callTool(name, JSON.stringify(args), given ?? run)) as Record<string, any>
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  const refused = (r: Record<string, unknown>): string => String(r.threw ?? r.error ?? '')
  const trials = (): string[] => readdirSync(run.dir).filter((n) => /^trl-/.test(n)).sort()
  const base = { chat: chat.id, message: 'turn0001' }
  const ruledBase = { chat: ruled.id, message: 'turn0001' }
  const rowsOf = (r: Record<string, any>, variant: string): any[] => (r.rows ?? []).filter((x: any) => x.variant === variant)
  const since = (n: number, kind?: Kind): Job[] => jobs.slice(n).filter((j) => !kind || j.kind === kind)
  const word = { name: 'word', what: 'caption', find: 'red apple', put: 'green pear' }
  const flow = { name: 'flow', what: 'workflow', to: 'wf-b' }

  // ---- calls that lost an argument or name what cannot be: refused in words before anything is spent
  const soundBefore = sounds.cleanSoundSettings((await store.getSettings()).sound)
  await store.saveSettings({ sound: { ...soundBefore, voice: { ...soundBefore.voice, workflow: '' } } })
  const noVoice = await call('trial', { changes: [{ name: 'r', what: 'reply', text: 'Another reply.' }], base, make: 'voice' })
  await store.saveSettings({ sound: soundBefore })
  check('make voice with no voice workflow set and none changed: refused in words', /no voice workflow is set/.test(refused(noVoice)) && /NOTHING WAS MADE/.test(refused(noVoice)), refused(noVoice) || noVoice)
  const libraryBefore = filesOf(store.libraryDir())
  const settingsBefore = JSON.stringify(await store.getSettings())
  const lost: [string, Record<string, unknown>, RegExp][] = [
    ['a workflow base whose name arrived empty', { changes: [{ name: 'v', what: 'value:prompt', to: 'x' }], base: { workflow: '' }, make: 'picture' }, /its name arrived empty/],
    ['a workflow base that is no saved workflow', { changes: [{ name: 'v', what: 'value:prompt', to: 'x' }], base: { workflow: 'nope', values: {} }, make: 'picture' }, /no saved workflow named "nope"/],
    ['a workflow base whose values do not fill its placeholders', { changes: [{ name: 'v', what: 'value:prompt', to: 'x' }], base: { workflow: 'lab-pic', values: { width: 512 } }, make: 'picture' }, /needs values for prompt, height/],
    ['a workflow base with make video for a picture workflow', { changes: [{ name: 'v', what: 'value:prompt', to: 'x' }], base: { workflow: 'lab-pic', values: { prompt: 'a', width: 512, height: 512 } }, make: 'video' }, /puts out a picture, and make is video/],
    ['value: of a placeholder the workflow lacks', { changes: [{ name: 'v', what: 'value:colour', to: 'x' }], base: { workflow: 'lab-pic', values: { prompt: 'a', width: 512, height: 512 } }, make: 'picture' }, /has no such placeholder/],
    ['graph: of a node the workflow lacks', { changes: [{ name: 'g', what: 'graph:99.steps', to: 3 }], base: { workflow: 'lab-pic', values: { prompt: 'a', width: 512, height: 512 } }, make: 'picture' }, /99/],
    ['graph: without the input', { changes: [{ name: 'g', what: 'graph:3', to: 3 }], base: { workflow: 'lab-pic', values: { prompt: 'a', width: 512, height: 512 } }, make: 'picture' }, /names no input of a node/],
    ['value: the workflow has already', { changes: [{ name: 'v', what: 'value:prompt', to: 'a' }], base: { workflow: 'lab-pic', values: { prompt: 'a', width: 512, height: 512 } }, make: 'picture' }, /what the turn has already/],
    ['an input of a turn on a workflow base', { changes: [{ name: 's', what: 'steps', to: 7 }], base: { workflow: 'lab-pic', values: { prompt: 'a', width: 512, height: 512 } }, make: 'picture' }, /its inputs are its placeholders/],
    ['value: on a turn', { changes: [{ name: 'v', what: 'value:prompt', to: 'x' }], base, make: 'video' }, /a placeholder of a saved workflow, and the base is not one/],
    ['graph: on a prompt base', { changes: [{ name: 'g', what: 'graph:3.steps', to: 3 }], base: { prompt: 'a vase' }, make: 'picture' }, /changed by name .* not by graph:/],
    ['graph: of a node the video workflow lacks', { changes: [{ name: 'g', what: 'graph:42.x', to: 3 }], base, make: 'video' }, /video workflow "wf-a"/],
    ['a workflow that is none', { changes: [{ name: 'w', what: 'workflow', to: 'wf-zzz' }], base, make: 'video' }, /no saved workflow and no adopted video workflow named "wf-zzz"/],
    ['a workflow change without to', { changes: [{ name: 'w', what: 'workflow' }], base, make: 'video' }, /without to or values/],
    ['the workflow the video is made with already', { changes: [{ name: 'w', what: 'workflow', to: 'wf-a' }], base, make: 'video' }, /what the turn has already/],
    ['the fps the video has already', { changes: [{ name: 'f', what: 'fps', to: 24 }], base, make: 'video' }, /what the turn has already/],
    ['the seconds the video has already', { changes: [{ name: 's', what: 'seconds', to: 5 }], base, make: 'video' }, /what the turn has already/],
    ['an extension workflow without {{previous}}', { changes: [{ name: 'e', what: 'extend_workflow', to: 'wf-b' }], base, make: 'video' }, /has no \{\{previous\}\} placeholder/],
    ['an end picture that is no picture of the session', { changes: [{ name: 'e', what: 'end_image', to: 'img-999' }], base, make: 'video' }, /no finished picture of this session/],
    ['parts past the most', { changes: [{ name: 'p', what: 'parts', to: 99 }], base, make: 'video' }, /parts/],
    ['a sound workflow that is none', { changes: [{ name: 's', what: 'sound', to: 'snd-zzz' }], base, make: 'sound' }, /no saved workflow and no adopted sound workflow named "snd-zzz"/],
    ['a sound prompt without its text', { changes: [{ name: 's', what: 'sound_prompt' }], base, make: 'sound' }, /without/],
    ['a voice workflow that is a sound workflow', { changes: [{ name: 'v', what: 'voice', to: 'snd-a' }], base, make: 'voice' }, /voice/]
  ]
  for (const [what, args, says] of lost) {
    const before = jobs.length
    const r = await call('trial', args)
    const t = refused(r)
    check(`refused in words: ${what}`, says.test(t) && /NOTHING WAS MADE/.test(t) && /refused the same way/.test(t) && /The call came with/.test(t) && asked.length === 0 && jobs.length === before && trials().length === 0, t || r)
  }

  // ---- the owner's example: one word of the caption, make video
  let r = await call('trial', { changes: [word], base, make: 'video', repeats: 2, seed: 100, rating: 'public' })
  const example = r
  const exPictures = jobs.filter((j) => j.kind === 'picture')
  const exVideos = jobs.filter((j) => j.kind === 'video')
  check('the trial ran and was kept', r.trial === 'trl-001' && !r.threw, refused(r) || r)
  check('per run the picture was rendered again and a video made on it: 4 pictures, 4 videos, 2 motion prompts written (the baseline\'s)', exPictures.length === 4 && exVideos.length === 4 && asked.filter((a) => a.job === 'motion').length === 2, { pictures: exPictures.length, videos: exVideos.length, asked: asked.map((a) => a.job) })
  const promptsOf = (variant: string): string[] => rowsOf(r, variant).map((x) => x.video?.prompts?.[0] ?? '')
  check("the word's videos have the baseline's motion prompt of the same run, word for word", promptsOf('word').join('|') === promptsOf('baseline').join('|') && /Motion number/.test(promptsOf('baseline')[0]) && promptsOf('baseline')[0] !== promptsOf('baseline')[1], { baseline: promptsOf('baseline'), word: promptsOf('word') })
  check('videos pair up on seeds: run 1 of both on 100, run 2 on 101', rowsOf(r, 'baseline').map((x) => x.video?.seed).join() === '100,101' && rowsOf(r, 'word').map((x) => x.video?.seed).join() === '100,101' && exVideos.map((j) => Number(videoOf(j.graph).seed)).sort().join() === '100,100,101,101', r.rows?.map((x: any) => [x.variant, x.video?.seed]))
  check("each variant's video is made on its own picture", new Set(exVideos.map((j) => nodesOf(j.graph, 'LoadImage')[0]?.inputs.image)).size === 4, exVideos.map((j) => nodesOf(j.graph, 'LoadImage')[0]?.inputs.image))
  const vids = r.rows?.map((x: any) => x.video?.video)
  check('each row names its video (vid-), with its frames and length', vids?.every((v: any) => /^vid-\d{3}$/.test(v)) && new Set(vids).size === 4 && rowsOf(r, 'word')[0]?.video?.frames === 24 && rowsOf(r, 'word')[0]?.video?.fps === 24, r.rows?.map((x: any) => x.video))
  check("each variant row has cuts (none here) and its difference from the baseline's video of its run", rowsOf(r, 'word').every((x) => x.video?.cuts === 'none' && typeof x.video?.differsFromTheBaseline?.average === 'number' && x.video.differsFromTheBaseline.average > 0) && rowsOf(r, 'baseline').every((x) => !x.video?.differsFromTheBaseline), r.rows?.map((x: any) => [x.variant, x.video?.cuts, x.video?.differsFromTheBaseline]))
  check('measured has the videos: cuts per variant and the difference against how far runs differ among themselves', typeof r.measured?.videos?.variants?.find((v: any) => v.variant === 'word')?.differsFromTheBaselineRunByRun === 'number' && typeof r.measured?.videos?.variants?.[0]?.runsDifferAmongThemselves === 'number' && /video_compare/.test(String(r.measured?.videos?.how)), r.measured?.videos)
  const sheet = r.sheet?.image
  const sheetInfo = sheet ? JSON.parse(readFileSync(join(run.dir, `${sheet}.json`), 'utf8')) : {}
  check('one frame sheet: a row per variant and run, a column per moment (5), labelled, shown once', /^img-\d{3}$/.test(String(sheet)) && sheetInfo.tiles?.length === 4 * 5 && /^baseline run 1 vid-\d{3} 0\.0s$/.test(sheetInfo.tiles[0]) && /^word run 2 vid-\d{3} 1\.0s$/.test(sheetInfo.tiles[19]) && shown.length === 1 && JSON.stringify(shown[0]) === JSON.stringify([sheet]), { tiles: sheetInfo.tiles, shown })
  const sheetPixels = sheet ? decodePng(readFileSync(join(run.dir, `${sheet}.png`))) : undefined
  check('the sheet is one picture with tiles in it', !!sheetPixels && sheetPixels.width > 200 && sheetPixels.height > 100, sheetPixels && [sheetPixels.width, sheetPixels.height])
  const videoRec = JSON.parse(readFileSync(join(run.dir, `${rowsOf(r, 'word')[0]?.video?.video}.json`), 'utf8'))
  check('a video is kept as chat_video keeps one (chat, message, prompts, workflow), with its print', videoRec.chat === chat.id && Array.isArray(videoRec.prompts) && videoRec.workflow === 'wf-a' && typeof videoRec.renderPrint === 'string', videoRec)
  const keptTrial = JSON.parse(readFileSync(join(run.dir, 'trl-001.json'), 'utf8'))
  const vidResult = Object.values(keptTrial.results).find((x: any) => x.render?.kind === 'video') as any
  check('the kept trial holds each video with its facts for the card (seconds in sections, memory peaks, jobs)', typeof vidResult?.render?.seconds === 'number' && typeof vidResult.render.peakVramGB === 'number' && vidResult.render.jobs === 1 && /video: wf-a/.test(vidResult.render.group), vidResult?.render)
  check('videos count as renders against the turn\'s budget: 8', run.renders === 8, run.renders)
  check('ComfyUI held one of the trial\'s jobs at a time', mostTrialHeld === 1, mostTrialHeld)

  // ---- rewrite motion_prompt: each variant writes its own
  let before = jobs.length
  r = await call('trial', { changes: [word], base, make: 'video', repeats: 2, seed: 100, rewrite: ['motion_prompt'] })
  check('rewrite motion_prompt: four motion prompts (a new trial writes the baseline\'s again), four videos, each variant\'s on its own prompt; the pictures were rendered already', asked.filter((a) => a.job === 'motion').length === 4 && since(before, 'picture').length === 0 && since(before, 'video').length === 4 && [0, 1].every((i) => rowsOf(r, 'word')[i]?.video?.prompts?.[0] !== rowsOf(r, 'baseline')[i]?.video?.prompts?.[0]), { asked: asked.map((a) => a.job), pictures: since(before, 'picture').length, videos: since(before, 'video').length, rows: r.rows?.map((x: any) => [x.variant, x.video?.prompts]) })

  // ---- the grid: a word and another workflow, every combination
  before = jobs.length
  r = await call('trial', { changes: [word, flow], variants: 'all', base, make: 'video', repeats: 2, seed: 300, planOnly: true })
  check('planOnly of the grid: 4 pictures and 8 videos as renders, 2 motion prompts', r.plan?.expected?.renders === 12 && r.plan?.expected?.ofWhichVideos === 8 && r.plan?.expected?.textCalls === 2 && jobs.length === before, r.plan?.expected ?? refused(r))
  r = await call('trial', { changes: [word, flow], variants: 'all', base, make: 'video', repeats: 2, seed: 300 })
  const gridVideos = since(before, 'video')
  check('the grid: 4 pictures, 8 videos, one motion prompt a run shared by all four', since(before, 'picture').length === 4 && gridVideos.length === 8 && asked.filter((a) => a.job === 'motion').length === 2 && [1, 2].every((run) => new Set(r.rows?.filter((x: any) => x.run === run).map((x: any) => x.video?.prompts?.[0])).size === 1), { pictures: since(before, 'picture').length, videos: gridVideos.length, motions: asked.filter((a) => a.job === 'motion').length })
  check('the videos were grouped by workflow: every video of wf-a, then every video of wf-b', gridVideos.map((j) => unetOf(j.graph)).join() === [...Array(4).fill('model-alpha.safetensors'), ...Array(4).fill('model-beta.safetensors')].join(), gridVideos.map((j) => unetOf(j.graph)))
  check('flow is another workflow with the same prompt and picture: its video of run 1 has the baseline\'s prompt and picture', (() => {
    const b = rowsOf(r, 'baseline')[0]?.video
    const f = rowsOf(r, 'flow')[0]?.video
    return b && f && f.workflow === 'wf-b' && b.workflow === 'wf-a' && f.prompts?.[0] === b.prompts?.[0]
  })(), [rowsOf(r, 'baseline')[0]?.video, rowsOf(r, 'flow')[0]?.video])
  check('the cut in the wf-b videos is found in their rows; the wf-a videos have none', rowsOf(r, 'flow').every((x) => /^frame 12 to 13$/.test(String(x.video?.cuts))) && rowsOf(r, 'word').every((x) => x.video?.cuts === 'none'), r.rows?.map((x: any) => [x.variant, x.video?.cuts]))
  const gridSheet = JSON.parse(readFileSync(join(run.dir, `${r.sheet?.image}.json`), 'utf8'))
  check('the grid\'s frame sheet: 8 rows (4 variants, 2 runs) of 5 moments', gridSheet.tiles?.length === 40 && /^word\+flow run 2 vid-/.test(gridSheet.tiles[39]), gridSheet.tiles?.slice(-5))
  check('ComfyUI still held one of the trial\'s jobs at a time', mostTrialHeld === 1, mostTrialHeld)

  // ---- the video's numbers as changes; a ruleset's workflow and high quality as chat_video has them
  before = jobs.length
  r = await call('trial', { changes: [{ name: 'fps', what: 'fps', to: 16 }, { name: 'long', what: 'seconds', to: 3 }], base, make: 'video', repeats: 1, seed: 500 })
  const numberJobs = since(before, 'video')
  const lengthOf = (j: Job): number => Number(videoOf(j.graph).length)
  const byFps = (fps: number) => numberJobs.find((j) => Number(videoOf(j.graph).fps) === fps)
  check('fps and seconds as changes: the fps variant at 16 per second, the seconds variant shorter, nothing else re-rendered', numberJobs.length === 3 && !!byFps(16) && since(before, 'picture').length === 0 && Math.min(...numberJobs.map(lengthOf)) < Math.max(...numberJobs.map(lengthOf)), numberJobs.map((j) => videoOf(j.graph)))
  check('seconds bears on the motion prompt (written for the shorter video), fps does not: two written, the fps video on the baseline\'s', asked.filter((a) => a.job === 'motion').length === 2 && rowsOf(r, 'fps')[0]?.video?.prompts?.[0] === rowsOf(r, 'baseline')[0]?.video?.prompts?.[0] && rowsOf(r, 'long')[0]?.video?.prompts?.[0] !== rowsOf(r, 'baseline')[0]?.video?.prompts?.[0], { asked: asked.map((a) => a.job), rows: r.rows?.map((x: any) => [x.variant, x.video?.prompts]) })
  before = jobs.length
  r = await call('trial', { changes: [{ name: 'plain', what: 'workflow', to: 'wf-a' }], base: ruledBase, make: 'video', repeats: 1, seed: 600 })
  const ruledJobs = since(before, 'video')
  const byRuleset = (j: Job): boolean => Object.values(j.graph).some((n) => (n as { inputs?: Record<string, unknown> }).inputs?.lora_name === 'lora-ruled.safetensors')
  const ruledOne = ruledJobs.find((j) => byRuleset(j))
  const plainOne = ruledJobs.find((j) => unetOf(j.graph) === 'model-alpha.safetensors' && !byRuleset(j))
  check("a turn with the ruleset's tag in high quality: the baseline made by the ruleset's workflow, the change by the one it names", ruledJobs.length === 2 && !!ruledOne && !!plainOne, ruledJobs.map((j) => [unetOf(j.graph), videoOf(j.graph)]))
  check("high quality lengthens both: the ruleset's 4 s to 8 s, the profile's 5 s to 10 s", !!ruledOne && !!plainOne && Math.abs(lengthOf(ruledOne) / 24 - 8) < 0.5 && Math.abs(lengthOf(plainOne) / 24 - 10) < 0.5, ruledJobs.map((j) => videoOf(j.graph)))

  // ---- graph: on a turn's video workflow; a saved workflow as the base
  before = jobs.length
  r = await call('trial', { changes: [{ name: 'node', what: 'graph:1.unet_name', to: 'model-gamma.safetensors' }], base, make: 'video', repeats: 1, seed: 100 })
  check('graph: on the turn\'s video workflow: its video has the input changed, on the motion prompt on record', since(before, 'video').length === 2 && unetOf(since(before, 'video')[1].graph) === 'model-gamma.safetensors' && unetOf(since(before, 'video')[0].graph) === 'model-alpha.safetensors' && since(before, 'video').every((j) => promptOf(j.graph) === RECORD_MOTION), { videos: since(before, 'video').map((j) => [unetOf(j.graph), promptOf(j.graph)]), err: refused(r) })
  const graphBaseline = rowsOf(r, 'baseline')[0]?.video?.video
  before = jobs.length
  r = await call('trial', { changes: [{ name: 'slow', what: 'fps', to: 12 }], base, make: 'video', repeats: 1, seed: 100 })
  check("a video this session made already (the same job, value for value) is not made again: the baseline's is that one", since(before, 'video').length === 1 && rowsOf(r, 'baseline')[0]?.video?.video === graphBaseline && /nothing was rendered/.test(String(rowsOf(r, 'baseline')[0]?.video?.sameAs)) && r.total?.renders === 1, { videos: since(before, 'video').length, row: rowsOf(r, 'baseline')[0]?.video, total: r.total })
  before = jobs.length
  const wfBase = { workflow: 'lab-pic', values: { prompt: 'A blue vase.', width: 512, height: 512 } }
  r = await call('trial', { changes: [{ name: 'steps', what: 'graph:3.steps', to: 30 }, { name: 'green', what: 'value:prompt', to: 'A green vase.' }], base: wfBase, make: 'picture', repeats: 2, seed: 700 })
  const wfJobs = since(before, 'picture')
  check('a saved workflow as the base: the baseline and each change run as run_graph runs it, nothing written', wfJobs.length === 6 && asked.length === 0 && wfJobs.filter((j) => samplerOf(j.graph).steps === 30).length === 2 && wfJobs.filter((j) => promptOf(j.graph) === 'A green vase.').length === 2 && wfJobs.filter((j) => promptOf(j.graph) === 'A blue vase.' && samplerOf(j.graph).steps === 20).length === 2, { jobs: wfJobs.map((j) => [promptOf(j.graph), samplerOf(j.graph)]), err: refused(r) })
  check('its seed is the run\'s: run 1 on 700, run 2 on 701', wfJobs.map((j) => samplerOf(j.graph).seed).sort().join() === '700,700,700,701,701,701', wfJobs.map((j) => samplerOf(j.graph).seed))
  check('its rows have their pictures and their difference from the baseline, and a sheet', rowsOf(r, 'green').every((x) => /^img-/.test(String(x.picture?.image)) && typeof x.picture?.differsFromTheBaseline?.meanAbs === 'number') && /^img-/.test(String(r.sheet?.image)), r.rows?.map((x: any) => x.picture))
  r = await call('trial_options', { base: { workflow: 'lab-pic' } })
  check('trial_options of a saved workflow: its placeholders and its nodes\' inputs', JSON.stringify(r.placeholders ?? []).includes('value:prompt') && /KSampler/.test(String(r.graphInputs?.['3'])), r)
  r = await call('trial_options', { base, make: 'video' })
  check('trial_options of a turn: the video\'s workflow and numbers in force, the sound and voice workflows, the graph\'s inputs', r.video?.workflow === 'wf-a' && r.video?.fps === 24 && r.video?.seconds === 5 && r.sound?.sound === 'snd-a' && r.sound?.voice === 'voice-a' && /UNETLoader/.test(String(r.video?.graphInputs?.['1'])), { video: r.video, sound: r.sound, err: refused(r) })

  // ---- sound and voice
  before = jobs.length
  r = await call('trial', { changes: [{ name: 'rain', what: 'sound_prompt', text: 'Rain on a window.' }], base, make: 'sound', repeats: 2, seed: 800 })
  check('make sound: one video a run shared, a sound for the baseline (its prompt written) and for the change (its own words)', since(before, 'video').length === 2 && since(before, 'sound').length === 4 && asked.filter((a) => a.job === 'sound').length === 2 && since(before, 'sound').filter((j) => nodesOf(j.graph, 'SoundModel')[0]?.inputs.text === 'Rain on a window.').length === 2, { videos: since(before, 'video').length, sounds: since(before, 'sound').map((j) => nodesOf(j.graph, 'SoundModel')[0]?.inputs.text), asked: asked.map((a) => a.job), err: refused(r) })
  check('each sound row names the video it gave sound (vid-) and its sound prompt, for the owner to listen to', rowsOf(r, 'rain').every((x) => /^vid-/.test(String(x.sound?.video)) && x.sound?.soundPrompt === 'Rain on a window.' && /cannot hear/.test(String(x.sound?.listen))) && rowsOf(r, 'baseline').every((x) => /Sound number/.test(String(x.sound?.soundPrompt))), r.rows?.map((x: any) => [x.sound, x.failed, x.made]))
  before = jobs.length
  r = await call('trial', { changes: [{ name: 'other', what: 'voice', to: 'voice-b' }], base, make: 'voice', repeats: 1, seed: 900 })
  check('make voice: the reply spoken by the voice workflow in force and by the one changed, nothing written', since(before, 'voice').length === 2 && since(before, 'voice').some((j) => nodesOf(j.graph, 'TTSNode')[0]?.inputs.model === 'voice-b') && since(before, 'voice').every((j) => /red apple sits/.test(String(nodesOf(j.graph, 'TTSNode')[0]?.inputs.text))) && asked.length === 0 && rowsOf(r, 'other').every((x) => /^aud-/.test(String(x.voice?.sound))), { voices: since(before, 'voice').map((j) => nodesOf(j.graph, 'TTSNode')[0]?.inputs), rows: r.rows?.map((x: any) => x.voice), err: refused(r) })

  // ---- the owner's yes and the budget, with videos
  run = await makeRun({ askMinutes: 0 })
  answer = 'No'
  before = jobs.length
  r = await call('trial', { changes: [flow], base, make: 'video', repeats: 1, seed: 1000 })
  check('over the limit the owner is asked, and the question counts the videos', questions.length === 1 && /renders 2 videos/.test(questions[0]) && /NOTHING WAS MADE/.test(String(r.notMade)) && jobs.length === before, { questions, r })
  answer = 'Yes'
  run = await makeRun({ maxRenders: 0 })
  r = await call('trial', { changes: [flow], base, make: 'video', repeats: 1, seed: 1000 })
  check('a trial of videos is not started when the render budget is used up', /render budget/.test(refused(r)) && jobs.length === before, refused(r) || r)

  // ---- a stop mid-video, and going on
  run = await makeRun()
  before = jobs.length
  const stopCall = { changes: [flow], base, make: 'video', repeats: 1, seed: 1100 }
  holdIf = (j) => j.kind === 'video' && unetOf(j.graph) === 'model-beta.safetensors'
  const going = call('trial', stopCall)
  while (!since(before, 'video').some((j) => unetOf(j.graph) === 'model-beta.safetensors')) await sleep(30)
  await sleep(200)
  controller.abort()
  r = await going
  holdIf = () => false
  check('a stop mid-video ends the trial with the baseline\'s video and the flow marked', /stopped this trial/.test(String(r.stopped)) && /^vid-/.test(String(rowsOf(r, 'baseline')[0]?.video?.video)) && !/^vid-/.test(String(rowsOf(r, 'flow')[0]?.video?.video ?? '')), { stopped: r.stopped, rows: r.rows?.map((x: any) => [x.variant, x.video, x.failed]), err: refused(r) })
  check('the video in hand was taken out of ComfyUI', since(before, 'video').find((j) => unetOf(j.graph) === 'model-beta.safetensors')?.cancelled === true)
  run = await makeRun()
  const goneOn = jobs.length
  r = await call('trial', stopCall)
  check('the same call goes on: only the video it lacks is made', since(goneOn, 'video').length === 1 && unetOf(since(goneOn, 'video')[0].graph) === 'model-beta.safetensors' && rowsOf(r, 'flow')[0]?.video?.video && !r.stopped, { made: since(goneOn).map((j) => j.kind), err: refused(r) })

  // ---- a chat's job that comes in during a trial runs before the trial's next job
  run = await makeRun()
  before = jobs.length
  let firstHeld = true
  holdIf = (j) => firstHeld && j.kind === 'video' && Number(videoOf(j.graph).seed) === 1200
  const trialGoing = call('trial', { changes: [flow], base, make: 'video', repeats: 1, seed: 1200 })
  while (!since(before, 'video').length) await sleep(30)
  const settings = await store.getSettings()
  const chatJob = comfyApi.runCustom(settings, { '1': { class_type: 'ChatMarker', inputs: {} }, '9': { class_type: 'SaveImage', inputs: { images: ['1', 0] } } })
  while (!since(before, 'marker').length) await sleep(30)
  firstHeld = false
  await chatJob
  r = await trialGoing
  holdIf = () => false
  const ran = order.filter((j) => jobs.indexOf(j) >= before && (j.kind === 'video' || j.kind === 'marker')).map((j) => j.kind === 'marker' ? 'chat' : unetOf(j.graph) === 'model-beta.safetensors' ? 'trial-wf-b' : 'trial-wf-a')
  check("the chat's job ran before the trial's next job: trial, chat, trial", ran.join() === 'trial-wf-a,chat,trial-wf-b', ran)
  check('and never two of the trial\'s jobs at once', mostTrialHeld === 1, mostTrialHeld)

  // ---- a server restart: the trial kept as stopped, a job ComfyUI finished collected into it, the same call goes on
  const sid = 'restart-test-01'
  const sdir = join(sessionsDir(), sid)
  mkdirSync(sdir, { recursive: true })
  const simages = new Map()
  run = await makeRun({ dir: sdir, images: simages })
  queued = []
  before = jobs.length
  const restartCall = { changes: [flow], base, make: 'video', repeats: 1, seed: 1300 }
  keepOnCancel = true
  holdIf = (j) => j.kind === 'video' && unetOf(j.graph) === 'model-beta.safetensors'
  const cut = call('trial', restartCall, run)
  while (!since(before, 'video').some((j) => unetOf(j.graph) === 'model-beta.safetensors')) await sleep(30)
  await sleep(300)
  // the server goes down here: what was on disk then is what the next server finds
  const trialId = readdirSync(sdir).filter((n) => /^trl-\d+\.json$/.test(n)).sort().at(-1)!
  const onDisk = readFileSync(join(sdir, trialId), 'utf8')
  const inFlight = queued.at(-1)!
  controller.abort()
  await cut
  writeFileSync(join(sdir, trialId), onDisk)
  const imagesOnDisk = Object.fromEntries([...simages].map(([k, rec]: [string, any]) => [k, { ...rec, file: basename(rec.file) }]))
  const stored = {
    id: sid,
    title: 'restart',
    status: 'running',
    model: 'test',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: [
      { role: 'user', content: 'Try another workflow.' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'call_t', type: 'function', function: { name: 'trial', arguments: JSON.stringify(restartCall) } }] }
    ],
    items: [{ id: 'item-t', at: Date.now(), kind: 'tool', name: 'trial', args: JSON.stringify(restartCall), status: 'running' }],
    images: imagesOnDisk,
    inFlight: { ...inFlight, item: 'item-t', call: 'call_t' }
  }
  writeFileSync(join(sdir, 'session.json'), JSON.stringify(stored))
  writeFileSync(join(sdir, 'summary.json'), JSON.stringify({ id: sid, title: 'restart', status: 'running', model: 'test', createdAt: Date.now(), updatedAt: Date.now() }))
  check('the job in ComfyUI at the restart is the trial\'s, kept with its trial, print and stage', inFlight?.info?.trial === trialId.slice(0, -5) && typeof inFlight.info.print === 'string' && inFlight.info.stage === 'video' && inFlight.info.whole === true, inFlight?.info)
  // ComfyUI goes on with it while the server is down
  holdIf = () => false
  const opened = await session.getSession(sid)
  const notices = (s: any): string[] => s.items.filter((i: any) => i.kind === 'notice').map((i: any) => i.text)
  check('the session says in words that the trial was cut off and is kept with what it finished', notices(opened).some((t) => new RegExp(`${trialId.slice(0, -5)}.*cut off by the server restart`).test(t)), notices(opened))
  let collectedNow: any
  for (let i = 0; i < 200; i++) {
    await sleep(50)
    const s = JSON.parse(readFileSync(join(sdir, 'session.json'), 'utf8'))
    if (!s.inFlight) {
      collectedNow = s
      break
    }
  }
  const keptAfter = JSON.parse(readFileSync(join(sdir, trialId), 'utf8'))
  const collectedResult = Object.values(keptAfter.results).find((x: any) => /collected/.test(String(x.render?.note))) as any
  check('the kept trial is marked stopped, and the finished job was collected into it as its video', keptAfter.stopped === true && !keptAfter.making && /^vid-\d{3}$/.test(String(collectedResult?.render?.image)), { stopped: keptAfter.stopped, making: keptAfter.making, results: Object.values(keptAfter.results).map((x: any) => [x.stage, x.render?.image, x.render?.note]) })
  const toolAnswer = collectedNow?.messages?.find((m: any) => m.role === 'tool' && m.tool_call_id === 'call_t')?.content ?? ''
  check('the answer to the trial call says it is kept as stopped, goes on with the same call, and what was collected', /kept as stopped/.test(toolAnswer) && /same call again/.test(toolAnswer) && new RegExp(`collected into ${trialId.slice(0, -5)}`).test(toolAnswer), toolAnswer)
  const loaded = new Map(Object.entries(collectedNow?.images ?? {}).map(([k, rec]: [string, any]) => [k, { ...rec, file: join(sdir, basename(rec.file)) }]))
  run = await makeRun({ dir: sdir, images: loaded })
  keepOnCancel = false
  before = jobs.length
  r = await call('trial', restartCall, run)
  check('the same call goes on from it and renders no video: both rows have their videos', since(before, 'video').length === 0 && since(before, 'picture').length === 0 && rowsOf(r, 'baseline')[0]?.video?.video && rowsOf(r, 'flow')[0]?.video?.video === collectedResult?.render?.image && !r.stopped, { made: since(before).map((j) => j.kind), rows: r.rows?.map((x: any) => [x.variant, x.video?.video]), err: refused(r) })

  // ---- nothing of the owner's changed
  check('the library, the chat folders among it, is byte for byte what it was', JSON.stringify(filesOf(store.libraryDir())) === JSON.stringify(libraryBefore), (() => {
    const now = filesOf(store.libraryDir())
    return Object.keys({ ...now, ...libraryBefore }).filter((k) => now[k] !== libraryBefore[k])
  })())
  check('the settings are what they were', JSON.stringify(await store.getSettings()) === settingsBefore)
  check("ComfyUI held one of the trials' jobs at a time through every trial", mostTrialHeld === 1, mostTrialHeld)

  console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nall ${passed} passed`)
  comfy.closeAllConnections()
  model.closeAllConnections()
  for (const sk of sockets) sk.destroy()
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
