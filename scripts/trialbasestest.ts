/**
 * A check of slice 6 of the trial (docs/trial-tool.md): several bases, a script as a base, saved trials
 * and the shot library's regression set as one of them.
 * What it is for:
 * - several bases: every variant made on every base, what is shared shared within a base only, run r on
 *   the same seed on every base and paired per base; a change that does not apply to one base refused
 *   naming it; the caps; the rows, the measures per base and across bases; one sheet, a block of rows
 *   per base; the card grouped by base, then variant; what the owner's page is sent of a blind trial of
 *   several bases; the estimate, the owner's question and the render budget; a stop and going on; of;
 * - a script as a base: its turns played once per run and shared by the variants a change does not
 *   bear on, played again for a variant whose change bears on an earlier turn; the chat is the trial's
 *   own (not among the chats, nothing of the library written); the estimate counts every turn; a start
 *   from a character; gone with the session;
 * - saved trials: trial_save, trial_saved and trial_run, each lost argument, a name that is not there,
 *   an unrevealed blind trial that is not saved;
 * - the regression set: the scene checks (shotchecks.ts) pass, fail and "not checked" for a withheld
 *   text, the frame measures without ffmpeg, the run handed to the Rules page (shottests), shotset.mjs
 *   still loads the shared checks with plain Node; and a run through the session loop with a made-up
 *   orchestrator.
 * On a scratch data folder with made-up text models that answer the job they are asked for (a director
 * that stages each scene of scripts/shotscenes.json, which an engineer wrote with a made-up character),
 * and a made-up ComfyUI after trialvideotest.ts's: one job at a time, a small picture, a skeleton MP4,
 * its frames still or travelling by its prompt.
 * Pictures go through picturefixtures.ts's made-up picture workflow, adopted and set (the app has no built-in graph).
 * Run: SCENECHAT_DATA=<an empty scratch folder> node --import tsx scripts/trialbasestest.ts
 * (the made-up services listen on free ports of their own; nothing else is called)
 */
import { createServer, type Server } from 'node:http'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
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

/** The scenes of the regression set (scripts/shotscenes.json: made-up, written for tests). */
const SCENES = (JSON.parse(readFileSync(resolve(__dirname, 'shotscenes.json'), 'utf8')) as { scenes: { id: string; card: string; text: string; camera: string }[] }).scenes
/** The scene whose message a model was given last: the one whose words come latest in what it read. */
const sceneIn = (read: string): (typeof SCENES)[number] | undefined => {
  let best: (typeof SCENES)[number] | undefined
  let at = -1
  for (const s of SCENES) {
    const i = read.lastIndexOf(JSON.stringify(s.text).slice(1, 41))
    if (i > at) [best, at] = [s, i]
  }
  return best
}
/** The scene that the made-up director films with a travelling camera though the set wants it still: a fail. */
const MISFILMED = 'arrival-room'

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
const DURATION = 60
let holdIf: (j: Job) => boolean = () => false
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
          : has(g, 'SaveVideo')
            ? 'video'
            : 'picture'
const promptOf = (g: Graph): string => String(Object.values(g).find((n) => n.class_type === 'CLIPTextEncode' && (n.inputs.clip || has(g, 'SaveVideo')))?.inputs.text ?? '')
const samplerOf = (g: Graph): Record<string, any> => Object.values(g).find((n) => n.class_type === 'KSampler')?.inputs ?? {}
const unetOf = (g: Graph): string => String(Object.values(g).find((n) => n.class_type === 'UNETLoader')?.inputs.unet_name ?? '')
const sizeOf = (g: Graph): [number, number] => {
  const l = Object.values(g).find((n) => n.class_type === 'EmptyFlux2LatentImage' || n.class_type === 'EmptyLatentImage')?.inputs ?? {}
  return [Number(l.width), Number(l.height)]
}
const identityByUpload = new Map<string, string>()
function tick(): void {
  const now = Date.now()
  for (const j of jobs) {
    if (j.done || j.cancelled) continue
    j.started ??= now
    if (holdIf(j) || now - j.started < DURATION) return
    j.done = true
    order.push(j)
  }
}
setInterval(tick, 20).unref()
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
  const identity = JSON.stringify({ prompt: promptOf(j.graph), unet: unetOf(j.graph), image: nodesOf(j.graph, 'LoadImage')[0]?.inputs.image })
  const bytes = Buffer.concat([MP4, box('free', Buffer.from(identity))])
  identityByUpload.set(`scene-chat-${sha1(bytes).slice(0, 20)}.mp4`, identity)
  return bytes
}
/** A frame of a video: the same picture all through, unless its prompt has the camera travel; then the whole frame slides and brightens. */
function frameOf(j: Job, i: number): Buffer {
  const file = String(nodesOf(j.graph, 'LoadVideo')[0]?.inputs.file ?? '').replace(/ \[temp\]$/, '')
  const identity = identityByUpload.get(file) ?? file
  const colour = createHash('sha1').update(identity).digest()
  const travels = /travels/i.test(identity)
  const [w, h] = [32, 16]
  const rgb = new Uint8Array(w * h * 3)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let c = 0; c < 3; c++) rgb[(y * w + x) * 3 + c] = (colour[c] % 100) + (((x + (travels ? i * 3 : 0)) * 9 + y * 5 + c) % 40) + (travels ? i * 4 : 0)
  return encode(w, h, rgb)
}
const outputsOf = (j: Job): Record<string, unknown> => {
  if (j.kind === 'video' || j.kind === 'join') return { [Object.entries(j.graph).find(([, n]) => n.class_type === 'SaveVideo')?.[0] ?? '4']: { images: [{ filename: `${j.id}.mp4`, subfolder: '', type: 'output' }], animated: [true] } }
  if (j.kind === 'frames') return { '4': { images: Array.from({ length: FRAMES }, (_, i) => ({ filename: `${j.id}-f${i}.png`, subfolder: '', type: 'temp' })) } }
  if (j.kind === 'last') return { '4': { images: [{ filename: `${j.id}-last.png`, subfolder: '', type: 'temp' }] } }
  return { '9': { images: [{ filename: `${j.id}.png`, subfolder: '', type: 'output' }] } }
}
const CATALOG: Record<string, Record<string, unknown>> = {
  UNETLoader: { unet_name: [['model-a.safetensors', 'model-b.safetensors'], {}] },
  CLIPTextEncode: { text: ['STRING', {}] },
  KSampler: { seed: ['INT', {}], steps: ['INT', {}], cfg: ['FLOAT', {}], sampler_name: [['euler', 'res_multistep'], {}], scheduler: [['simple', 'normal'], {}] },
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
    if (url.pathname === '/system_stats') return json({ system: { argv: [], ram_total: 32 * GB, ram_free: 20 * GB }, devices: [{ name: 'test', vram_total: 16 * GB, vram_free: 8 * GB }] })
    if (url.pathname === '/queue' && req.method === 'POST') {
      const del = (JSON.parse(body.toString('utf8') || '{}') as { delete?: string[] }).delete ?? []
      for (const j of jobs) if (del.includes(j.id) && !j.done) j.cancelled = true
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
      const m = /^(p\d+)(?:-f(\d+)|-last)?\.(png|mp4)$/.exec(file)
      const j = m && jobs.find((x) => x.id === m[1])
      if (!m || !j) return json({}, 404)
      if (m[3] === 'mp4') {
        res.writeHead(200, { 'content-type': 'video/mp4' })
        return res.end(videoBytes(j))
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

// ---- text models that do the job they are asked for and sign it; an orchestrator that makes the calls of its script
interface Asked {
  job: string
  model: string
  read: string
}
let asked: Asked[] = []
let script: { name: string; args: unknown }[] = []
let steps = 0
let loopAnswers: string[] = []
const MODELS = ['fake/set-writer', 'fake/set-director', 'fake/set-caption', 'fake/other-writer', 'fake/other-caption', 'fake/loop']
const JOBS: [RegExp, string][] = [
  [/You are the DIRECTOR/, 'director'],
  [/You write the image caption/, 'caption'],
  [/You write the motion prompt/, 'motion'],
  [/You direct a short video/, 'video direction'],
  [/immersive roleplay/, 'writer']
]
let written = 0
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
    const read = JSON.stringify(sent.messages.filter((m) => m.role !== 'system'))
    asked.push({ job, model: sent.model, read })
    const by = sent.model
    const scene = sceneIn(read)
    if (job === 'writer') return say(`Reply number ${++written} by ${by}: the baker answers.`)
    if (job === 'director') {
      const moves = scene ? scene.camera === 'moves' || scene.id === MISFILMED : false
      return say(
        JSON.stringify({
          analysis: 'A step of the scene.',
          scene: { location: 'a bakery', time: 'morning', present: 'the baker', mood: 'calm', description: 'A small shop with a counter.' },
          scene_changed: false,
          look: '',
          look_changed: false,
          outfit: [],
          memory: [],
          beat: 'The baker answers.',
          guidance: '',
          image: {
            generate: true,
            aspect: 'portrait',
            character: 'present',
            figures: [{ who: 'the baker', place: 'behind the counter', doing: 'kneading dough' }],
            prompt: `The baker behind the counter, directed by ${by}${scene ? `, scene-id ${scene.id}` : ''}.`,
            brief: `The baker at work${scene ? `, scene-id ${scene.id}` : ''}.`,
            motion: moves ? 'The camera travels beside them as they walk.' : 'She kneads the dough and answers.',
            shots: 'take',
            ...(scene ? { shot: scene.card, camera: moves ? 'The camera travels beside them.' : 'still' } : {})
          }
        })
      )
    }
    const sceneId = /scene-id ([a-z-]+)/.exec(read)?.[1] ?? ''
    if (job === 'motion') return say(`Motion by ${by}: ${/travels/.test(read) ? 'the camera travels beside them' : 'she kneads and nothing else moves'} ${sceneId}.`)
    if (job === 'video direction') return say(JSON.stringify({ motion: 'She kneads.', shots: 'take' }))
    if (job === 'caption') return say(`Caption by ${by}: ${/red apple/.test(read) ? 'a red apple beside a white cup' : /blue bowl/.test(read) ? 'a blue bowl on a shelf' : `the baker behind the counter ${sceneId}`}.`)
    return say('{}')
  })
})

/** Every file of a folder and its subfolders with a hash of its bytes, to see afterwards that none changed. */
function filesOf(dir: string, skip?: RegExp): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (skip?.test(p)) continue
      if (statSync(p).isDirectory()) walk(p)
      else out[p.slice(dir.length)] = sha1(readFileSync(p))
    }
  }
  if (existsSync(dir)) walk(dir)
  return out
}

async function main(): Promise<void> {
  const comfyPort = await listen(comfy)
  const modelPort = await listen(model)
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  const store = await import('../src/server/store')
  const videos = await import('../src/server/video')
  encode = (await import('../src/server/decisions')).encodePng
  const { decodePng } = await import('../src/lab/png')
  const { callTool } = await import('../src/lab/tools')
  type Run = import('../src/lab/tools').Run
  const { loadConfig, saveConfig } = await import('../src/lab/config')
  const session = await import('../src/lab/session')
  const trials = await import('../src/lab/trial')
  const { cardOf } = await import('../src/lab/trialcard')
  const shotchecks = await import('../src/lab/shotchecks')
  const shotrun = await import('../src/lab/shotrun')
  const shottests = await import('../src/server/shottests')
  const privatefiles = await import('../src/server/privatefiles')
  const trialFiles = await import('../src/server/savedtrialfiles')
  const realJudge = (await import('../src/server/screenfiles')).judge
  const events = await import('../src/server/events')

  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(await import('../src/server/pictures'))
  await store.saveSettings({
    comfy: { ...first.comfy, url: `http://127.0.0.1:${comfyPort}`, ...fixtureComfy(), unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors', useReference: false, loras: [], livePreview: false },
    openrouter: { ...first.openrouter, writerModel: 'fake/set-writer', directorModel: 'fake/set-director', imagePromptModel: 'fake/set-caption' }
  })
  const videoGraph = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: 'model-alpha.safetensors' } },
    '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
    '5': { class_type: 'EmptyVideoLatent', inputs: { width: '{{width}}', height: '{{height}}', length: '{{frames}}' } },
    '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
  }
  await videos.adoptVideoWorkflow({ name: 'wf-a', description: 'test', graph: videoGraph })
  const vbase = videos.cleanVideoSettings((await store.getSettings()).video)
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'wf-a', seconds: 5, fps: 24 }), parts: 1 }) })

  // a made-up character, a still life on a table (two chats, two captions) and the test chat of the regression set
  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Test Baker', firstMessage: 'Welcome in. The bread is still warm.' })
  const stillLife = (caption: string): Chat =>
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
              content: 'The table is set.',
              status: 'done',
              createdAt: 2,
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
                image: { generate: true, aspect: 'square', character: 'absent', prompt: caption, brief: 'A still life.' }
              },
              image: { id: 'i-rec', file: 'i1.png', prompt: caption, negative: 'blurry', seed: 1, width: 512, height: 512, status: 'done', createdAt: 2, unet: 'model-a.safetensors', loras: [], mode: 't2i' }
            }
          ]
        }
      ],
      createdAt: 1,
      updatedAt: 2
    }) as unknown as Chat
  const apple = stillLife('A red apple on a wooden table beside a white cup.')
  const bowl = stillLife('A blue bowl on a shelf by the window.')
  const opening = {
    id: store.uid(),
    characterId: char.id,
    title: 'regression',
    initialScene: store.emptyScene(),
    tags: [],
    messages: [{ id: 'open0001', role: 'assistant', sel: 0, createdAt: 1, swipes: [{ id: 's0', content: 'Welcome in. The bread is still warm.', status: 'done', createdAt: 1 }] }],
    createdAt: 1,
    updatedAt: 1
  } as unknown as Chat
  for (const c of [apple, bowl, opening]) {
    mkdirSync(store.chatDir(c.id), { recursive: true })
    if (c !== opening) writeFileSync(join(store.chatDir(c.id), 'i1.png'), encode(32, 32, new Uint8Array(32 * 32 * 3).fill(90)))
    await store.saveChat(c)
  }
  await store.getSettings()
  ;(await import('../src/server/rulesets')).library()

  let controller = new AbortController()
  let answer: string | undefined = 'Yes'
  const questions: string[] = []
  const images = new Map()
  const makeRun = async (o: { maxRenders?: number; askMinutes?: number; renders?: number; dir?: string } = {}): Promise<Run> => {
    controller = new AbortController()
    const config = { ...(await loadConfig()), maxRenders: o.maxRenders ?? 400, trialAskMinutes: o.askMinutes ?? 100 }
    return {
      id: 'test-run',
      dir: o.dir ?? join(process.env.SCENECHAT_DATA!, 'lab-run'),
      config,
      model: 'test',
      signal: controller.signal,
      images,
      renders: o.renders ?? 0,
      seesImages: true,
      attach: (ids: string[]) => ({ shown: ids, left: [], room: 5, limit: 5 }),
      confirm: async (q: string) => {
        questions.push(q)
        return answer ?? ''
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
  const two = [
    { name: 'apple', chat: apple.id, message: 'turn0001' },
    { name: 'bowl', chat: bowl.id, message: 'turn0001' }
  ]
  const kept = async (id: string) => (await trials.trialRecord(run.dir, id))!
  const libraryBefore = filesOf(store.libraryDir())
  const chatsBefore = JSON.stringify((await store.listChats()).map((c) => c.id).sort())

  // ---- 1. several bases: what is refused before anything is spent
  {
    const n = jobs.length
    let r = await call('trial', { changes: [{ name: 's', what: 'steps', to: 7 }], base: { chat: apple.id }, bases: two, make: 'picture' })
    check('base and bases at once: refused in words', /base and with bases/.test(refused(r)) && /NOTHING WAS MADE/.test(refused(r)), refused(r))
    r = await call('trial', { changes: [{ name: 's', what: 'steps', to: 7 }], bases: [], make: 'picture' })
    check('bases as an empty list: refused, said what arrived', /bases arrived as an empty list/.test(refused(r)), refused(r))
    r = await call('trial', { changes: [{ name: 'w', what: 'caption', find: 'red apple', put: 'green pear' }], bases: two, make: 'caption' })
    check('a change that does not apply to one base: refused naming that base', /On the base "bowl" \(base 2 of 2\)/.test(refused(r)) && /red apple/.test(refused(r)) && /every base/.test(refused(r)), refused(r))
    r = await call('trial', { changes: [{ name: 's', what: 'steps', values: [5, 6, 7, 8] }], bases: [...two, { name: 'a2', chat: apple.id, message: 'turn0001' }, { name: 'b2', chat: bowl.id, message: 'turn0001' }, { name: 'a3', chat: apple.id, message: 'turn0001' }], make: 'picture', repeats: 3 })
    check('more tiles than the cap (5 variants x 5 bases x 3 runs = 75 > 64): refused with the numbers', /makes 75 tiles/.test(refused(r)) && /at most 64/.test(refused(r)), refused(r))
    r = await call('trial', { changes: [{ name: 's', what: 'steps', to: 7 }], bases: Array.from({ length: 17 }, (_, i) => ({ name: `b${i}`, chat: apple.id, message: 'turn0001' })), make: 'picture', repeats: 1 })
    check('more than 16 bases: refused', /17 bases, and a trial holds at most 16/.test(refused(r)), refused(r))
    r = await call('trial', { changes: [{ name: 's', what: 'steps', to: 7 }], bases: [two[0], { ...two[1], name: 'apple' }], make: 'picture' })
    check('two bases of one name: refused', /Two bases are named "apple"/.test(refused(r)), refused(r))
    r = await call('trial', { changes: [{ name: 's', what: 'steps', to: 7 }], bases: [two[0], { name: 'x' }], make: 'picture' })
    check('a base that lost its chat: refused naming it', /arrived without a chat, a turn, a prompt, a workflow or a script/.test(refused(r)) && /Base 2 of bases/.test(refused(r)), refused(r))
    r = await call('trial', { bases: two, make: 'picture' })
    check('bases with the changes lost: refused as lost', /No changes arrived/.test(refused(r)), refused(r))
    check('nothing was rendered or written for any of them', jobs.length === n && asked.length === 0, { jobs: jobs.length - n, asked: asked.length })
  }

  // ---- 2. several bases: a trial of pictures
  let pictureTrial = ''
  {
    let r = await call('trial', { changes: [{ name: 's7', what: 'steps', to: 7 }], bases: two, make: 'picture', repeats: 2, seed: 100, planOnly: true })
    const plan = r.plan ?? {}
    check('planOnly: the bases and what each takes from the record, the tiles, the renders of every base', plan.bases?.length === 2 && plan.bases[1].name === 'bowl' && /2 variants on 2 bases, 2 runs each: 8/.test(String(plan.tiles)) && plan.renders === 8 && /Nothing is shared between bases/.test(String(plan.runsPaired)), r)
    const n = jobs.length
    r = await call('trial', { changes: [{ name: 's7', what: 'steps', to: 7 }], bases: two, make: 'picture', repeats: 2, seed: 100 })
    pictureTrial = String(r.trial)
    const made = jobs.slice(n).filter((j) => j.kind === 'picture')
    check('every variant on every base, repeats times: 8 pictures', made.length === 8 && r.rows?.length === 8, { made: made.length, rows: r.rows?.length, err: refused(r) })
    check('each row has its base', r.rows?.every((x: any) => x.base === 'apple' || x.base === 'bowl') && r.rows.filter((x: any) => x.base === 'bowl').length === 4, r.rows?.map((x: any) => [x.base, x.variant, x.run]))
    const seedOf = (j: Job): number => Number(samplerOf(j.graph).seed)
    const byPrompt = (re: RegExp) => made.filter((j) => re.test(promptOf(j.graph)))
    const seedsApple = byPrompt(/red apple/).map(seedOf).sort()
    const seedsBowl = byPrompt(/blue bowl/).map(seedOf).sort()
    check('run r is on the same seed on every base, and paired within a base: seeds 100, 100, 101, 101 on each', JSON.stringify(seedsApple) === '[100,100,101,101]' && JSON.stringify(seedsBowl) === '[100,100,101,101]', { seedsApple, seedsBowl })
    check('the steps of the change reach its pictures on both bases, and no other', byPrompt(/red apple/).filter((j) => samplerOf(j.graph).steps === 7).length === 2 && byPrompt(/blue bowl/).filter((j) => samplerOf(j.graph).steps === 7).length === 2)
    const across = r.measured?.acrossBases
    check('measured per base and across bases: "on 2 of 2 bases", each base said', !!r.measured?.perBase?.apple && !!r.measured?.perBase?.bowl && across?.variants?.[0]?.variant === 's7' && /of 2 bases/.test(String(across.variants[0].differsOn)) && Object.keys(across.variants[0].bases).join() === 'apple,bowl', r.measured)
    check('across bases says what it means: an effect beyond one base, not that it is better', /better/.test(String(across?.how)) || /judge/.test(String(across?.how)), across?.how)
    const sheet = r.sheet?.image
    check('one sheet for the whole trial', typeof sheet === 'string' && /^img-/.test(sheet), r.sheet)
    const rec = images.get(sheet)
    const png = rec ? decodePng(readFileSync(rec.file)) : undefined
    check('the sheet is one picture of 4 rows (a block per base) by 2 runs, taller than wide', !!png && png.height > png.width, png && { w: png.width, h: png.height })
    check('the sheet labels rows with the base', /base/.test(String(r.sheet?.what)), r.sheet)
    const t = await kept(pictureTrial)
    const card = cardOf(t, { sessionId: 's', images })!
    check('the card: grouped by base, then variant', card.variants.map((v) => `${v.base}:${v.name}`).join() === 'apple:baseline,apple:s7,bowl:baseline,bowl:s7' && card.variants.every((v) => v.tiles.length === 2 && v.tiles.every((x) => x.base === v.base)), card.variants.map((v) => [v.base, v.name, v.tiles.length]))
    check('the card names the bases and what each is, and how many', card.bases?.map((b) => b.name).join() === 'apple,bowl' && card.bases.every((b) => !!b.base) && /on 2 bases/.test(card.tested), { bases: card.bases, tested: card.tested })
    check('the card carries the measure across bases', card.acrossBases?.[0]?.variant === 's7' && /of 2 bases/.test(String(card.acrossBases[0].differsOn)), card.acrossBases)
    const again = jobs.length
    r = await call('trial', { changes: [{ name: 's7', what: 'steps', to: 7 }], bases: two, make: 'picture', repeats: 2, seed: 100 })
    check('the same call again is answered from the kept trial', jobs.length === again && r.trial === pictureTrial, { made: jobs.length - again, trial: r.trial })
    // of: more changes on the same bases
    r = await call('trial', { of: pictureTrial, changes: [{ name: 'c5', what: 'cfg', to: 5 }], make: 'picture' })
    const ofMade = jobs.slice(again).filter((j) => j.kind === 'picture')
    check('of: only the new variant is made, on every base (2 bases x 2 runs)', ofMade.length === 4 && ofMade.every((j) => samplerOf(j.graph).cfg === 5) && r.rows?.length === 12, { made: ofMade.length, rows: r.rows?.length, err: refused(r) })
    r = await call('trial', { of: pictureTrial, changes: [{ name: 'c6', what: 'cfg', to: 6 }], bases: [two[0]], make: 'picture' })
    check('of with other bases: refused', /other bases than this call names/.test(refused(r)), refused(r))
    r = await call('trial', { of: pictureTrial, changes: [{ name: 'c6', what: 'cfg', to: 6 }], base: { chat: apple.id, message: 'turn0001' }, make: 'picture' })
    check('of with one base on a trial of several: refused', /of 2 bases, and this call names one/.test(refused(r)), refused(r))
  }

  // ---- 3. a blind trial of several bases: what the owner's page is sent
  {
    const r = await call('trial', { changes: [{ name: 'violet', what: 'steps', to: 9 }], bases: two, make: 'picture', repeats: 2, seed: 300, blind: true })
    const t = await kept(String(r.trial))
    const card = cardOf(t, { sessionId: 's', images })!
    // what the page is sent, field by field: the tiles' random names and addresses are left out of the word search, since a
    // random name can hold any short run of letters (an earlier version of this check searched the whole JSON and failed on one)
    const words: string[] = []
    const texts = (v: unknown, key = ''): void => {
      if (typeof v === 'string') {
        if (key !== 'id' && key !== 'url' && !/^\/media\//.test(v)) words.push(v)
      } else if (Array.isArray(v)) v.forEach((x) => texts(x, key))
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) texts(x, k)
    }
    texts(card)
    const TILE_KEYS = new Set(['id', 'state', 'media', 'text'])
    const tileKeys = card.variants.flatMap((v) => v.tiles.flatMap((x) => Object.keys(x)))
    const sent = words.join(' | ')
    check('blind, done, labels not back: a group per base, nameless, its tiles shuffled within the base', card.variants.length === 2 && card.variants.map((v) => `${v.base}:${v.name}`).join() === 'apple:,bowl:' && card.variants.every((v) => v.tiles.length === 4 && v.tiles.every((x) => !x.variant && !x.run && !x.base)), card.variants.map((v) => [v.base, v.name, v.tiles.map((x) => x.id)]))
    check(
      'the page is sent the bases by name only, nothing of the variants: no variant, change or base description in any text, a tile only its id, state and media',
      card.bases?.every((b) => Object.keys(b).join() === 'name') === true && !/\b(violet|steps|s7|baseline)\b/.test(sent) && !card.acrossBases && !card.base && card.variants.every((v) => v.name === '' && !v.changes.length) && tileKeys.every((k) => TILE_KEYS.has(k)),
      { sent: sent.slice(0, 600), tileKeys: [...new Set(tileKeys)] }
    )
    const order = t.blind?.order ?? []
    const baseOfKey = (k: string): string => k.split('|')[0]
    check('the shuffle stays within each base: every apple tile before every bowl tile', order.length === 8 && order.slice(0, 4).every((k) => baseOfKey(k) === 'apple') && order.slice(4).every((k) => baseOfKey(k) === 'bowl'), order)
    const revealed = await trials.revealTrial(run.dir, String(r.trial), 'owner')
    const after = cardOf(revealed!, { sessionId: 's', images })!
    check('revealed: grouped by base, then variant, by name', after.variants.map((v) => `${v.base}:${v.name}`).join() === 'apple:baseline,apple:violet,bowl:baseline,bowl:violet', after.variants.map((v) => [v.base, v.name]))
  }

  // ---- 4. several bases: the owner's question, the budget, a stop and going on
  {
    answer = 'No'
    questions.length = 0
    let n = jobs.length
    let r = await call('trial', { changes: [{ name: 's11', what: 'steps', to: 11 }], bases: two, make: 'picture', repeats: 2 }, await makeRun({ askMinutes: 0.001 }))
    check('over the limit the owner is asked, and the question names the bases; a no makes nothing', questions.length === 1 && /on 2 bases \(apple, bowl\)/.test(questions[0]) && jobs.length === n && /said/.test(JSON.stringify(r)), { q: questions[0], r })
    answer = 'Yes'
    r = await call('trial', { changes: [{ name: 's12', what: 'steps', to: 12 }], bases: two, make: 'picture', repeats: 2 }, await makeRun({ maxRenders: 3, renders: 3 }))
    check('a trial of several bases is not started when the render budget is used up', jobs.length === n && /budget|renders/.test(refused(r)), refused(r))
    // a stop after a few pictures, then the same call goes on
    run = await makeRun()
    n = jobs.length
    const stopCall = { changes: [{ name: 's13', what: 'steps', to: 13 }], bases: two, make: 'picture', repeats: 2, seed: 500 }
    const pending = call('trial', stopCall)
    while (order.filter((j) => jobs.indexOf(j) >= n && j.kind === 'picture').length < 3) await sleep(10)
    controller.abort()
    r = await pending
    const before = (r.rows ?? []).filter((x: any) => /^img-/.test(String(x.picture?.image))).length
    check('stopped: the answer says so, and keeps what was finished', /stopped/.test(JSON.stringify(r.stopped ?? r)) && before >= 1 && before < 8, { before, stopped: r.stopped, err: refused(r) })
    run = await makeRun()
    const m = jobs.length
    r = await call('trial', stopCall)
    const rest = jobs.slice(m).filter((j) => j.kind === 'picture').length
    check('the same call again goes on and makes only what it lacks, on both bases', rest === 8 - before && r.rows?.length === 8 && r.rows.every((x: any) => /^img-/.test(String(x.picture?.image))), { rest, before, rows: r.rows?.map((x: any) => x.picture), err: refused(r) })
  }

  // ---- 5. a script as a base
  {
    const scriptBase = { script: { chat: apple.id, message: 'turn0001', messages: ['Pick up the apple.', 'Put it in the cup.'] } }
    const changes = [
      { name: 'cm', what: 'caption_model', to: 'fake/other-caption' },
      { name: 'rw', what: 'writer', to: 'fake/other-writer' }
    ]
    let r = await call('trial', { changes, base: scriptBase, make: 'caption', repeats: 2, planOnly: true })
    // turn 1 of the script: baseline chain (shared by cm) and rw's own, 2 runs each: 4 writings each of writer and director (8);
    // the last turn: the baseline's reply and direction (shared by cm) and rw's: 8; captions: 3 variants x 2 runs = 6
    check('the estimate counts every turn of the script: 22 text calls', r.plan?.writings === 22, { writings: r.plan?.writings, r })
    check('the plan says what the script is', /script/.test(JSON.stringify(r.plan?.base)), r.plan?.base)
    const jobsBefore = jobs.length
    r = await call('trial', { changes, base: scriptBase, make: 'caption', repeats: 2 })
    const writers = asked.filter((a) => a.job === 'writer')
    const turn1 = writers.filter((a) => /Pick up the apple/.test(a.read) && !/Put it in the cup/.test(a.read))
    const turn2 = writers.filter((a) => /Put it in the cup/.test(a.read))
    check('turn 1 is played once per run for the variants it is shared by, and again for the variant whose writer changes it: 4', turn1.length === 4 && turn1.filter((a) => a.model === 'fake/other-writer').length === 2, turn1.map((a) => a.model))
    check('the last turn reads the turn before it: its writer is given the reply of turn 1', turn2.length === 4 && turn2.every((a) => /Reply number \d+ by fake\/(set|other)-writer/.test(a.read)), turn2.map((a) => a.read.slice(-300)))
    check("rw's last turn reads rw's turn 1, the baseline's reads the baseline's", turn2.filter((a) => a.model === 'fake/other-writer').every((a) => /by fake\/other-writer: the baker/.test(a.read) && !/by fake\/set-writer: the baker/.test(a.read)) && turn2.filter((a) => a.model === 'fake/set-writer').every((a) => !/by fake\/other-writer/.test(a.read)), turn2.map((a) => [a.model, a.read.slice(-200)]))
    check('every variant has its rows, made on the last turn: 6 captions', r.rows?.length === 6 && asked.filter((a) => a.job === 'caption').length === 6 && r.rows.every((x: any) => /^Caption by/.test(String(x.caption))), { rows: r.rows?.map((x: any) => [x.variant, x.caption]), err: refused(r) })
    check('22 text calls in all, as estimated', asked.length === 22, asked.map((a) => a.job))
    check('nothing was rendered for the turns of a script before make', jobs.length === jobsBefore, jobs.slice(jobsBefore).map((j) => j.kind))
    const t = await kept(String(r.trial))
    const card = cardOf(t, { sessionId: 's', images })!
    check("the card's details name the turns of the script", JSON.stringify(card).includes('message 1 of the script'), JSON.stringify(card).slice(0, 800))
    // a start from a character: a new chat from the card's opening
    r = await call('trial', { changes: [{ name: 'rw', what: 'writer', to: 'fake/other-writer' }], base: { script: { character: char.id, messages: ['Good morning.'], send: 'text' } }, make: 'reply', repeats: 1 })
    check('a script from a character: a new chat from its opening, the reply made', r.rows?.length === 2 && asked.filter((a) => a.job === 'writer').every((a) => /The bread is still warm/.test(a.read) && /Good morning/.test(a.read)), { rows: r.rows, err: refused(r) })
    // lost and wrong
    const lost: [string, Record<string, unknown>, RegExp][] = [
      ['a script with its messages left out', { script: { chat: apple.id } }, /arrived without its messages \(messages was left out\)/],
      ['a script with an empty list of messages', { script: { chat: apple.id, messages: [] } }, /an empty list/],
      ['a script with a chat and a character', { script: { chat: apple.id, character: char.id, messages: ['x'] } }, /names a chat and a character/],
      ['a script with neither', { script: { messages: ['x'] } }, /without a chat or a character/],
      ['a script of 9 messages', { script: { chat: apple.id, messages: Array.from({ length: 9 }, (_, i) => `m${i}`) } }, /9 messages, and a script plays at most 8/],
      ['a message that lost its text', { script: { chat: apple.id, messages: [{ send: 'video' }] } }, /without its text/],
      ['a script and a chat beside it', { script: { chat: apple.id, messages: ['x'] }, chat: apple.id }, /names a script and a chat/],
      ['a script from a chat that ends on the owner\'s message', { script: { chat: apple.id, message: 'user0001', messages: ['x'] } }, /owner|user/]
    ]
    for (const [what, base, re] of lost) {
      const x = await call('trial', { changes: [{ name: 'rw', what: 'writer', to: 'fake/other-writer' }], base, make: 'reply', repeats: 1 })
      check(`${what}: refused in words`, re.test(refused(x)) && /NOTHING WAS MADE/.test(refused(x)), refused(x))
    }
    check('the trial\'s chats are not among the chats: the list is as it was', JSON.stringify((await store.listChats()).map((c) => c.id).sort()) === chatsBefore)
    check('nothing of the library was written (chats, cards, settings, rules)', JSON.stringify(filesOf(store.libraryDir())) === JSON.stringify(libraryBefore), Object.keys(filesOf(store.libraryDir())).filter((k) => filesOf(store.libraryDir())[k] !== libraryBefore[k]))
    // several bases of scripts: shared per base, the cap on tiles counts them
    r = await call('trial', { changes: [{ name: 'cm', what: 'caption_model', to: 'fake/other-caption' }], bases: [{ name: 'one', ...scriptBase }, { name: 'two', script: { chat: bowl.id, message: 'turn0001', messages: ['Fill the bowl.'] } }], make: 'caption', repeats: 1 })
    check('two scripts as bases: each played once and shared by its variants (writers 2 + 1, captions 4)', asked.filter((a) => a.job === 'writer').length === 3 && asked.filter((a) => a.job === 'caption').length === 4 && r.rows?.length === 4, { asked: asked.map((a) => a.job), err: refused(r) })
  }

  // ---- 6. saved trials
  {
    const lost: [string, Record<string, unknown>, RegExp][] = [
      ['trial_save with the trial left out', { name: 'x' }, /No trial arrived/],
      ['trial_save with the name left out', { trial: { changes: [], bases: two, make: 'picture' } }, /No name arrived/],
      ['trial_save with a name that is no file name', { trial: { changes: [], bases: two, make: 'picture' }, name: 'two words' }, /one word of letters/],
      ['trial_save of a call without a base', { trial: { changes: [], make: 'picture' }, name: 'x' }, /without a base/],
      ['trial_save of a pack that is not there', { trial: { bases: two, make: 'picture' }, name: 'x', pack: 'no-such-pack' }, /no model pack/]
    ]
    for (const [what, args, re] of lost) {
      const x = await call('trial_save', args)
      check(`${what}: refused in words, nothing saved`, re.test(refused(x)) && /NOTHING WAS SAVED/.test(refused(x)), refused(x))
    }
    // the files of the saved trials, by name: what the folder holds, which of a trial's two names it has
    const trialsDir = join(store.libraryDir(), 'trials')
    const onDisk = (): string[] => (existsSync(trialsDir) ? readdirSync(trialsDir).filter((f) => f.endsWith('.json')).sort() : [])
    const savedJson = (name: string): any => JSON.parse(readFileSync(trialFiles.fileNow(name)!, 'utf8'))
    // with no judge (a script that loads the store by itself), what is new is not known to be safe
    privatefiles.setJudge(undefined)
    let r = await call('trial_save', { trial: { changes: [{ name: 's7', what: 'steps', to: 7 }], bases: two, make: 'picture', repeats: 2, seed: 100, planOnly: true }, name: 'two-tables', about: 'steps on two still lifes' })
    privatefiles.setJudge(realJudge)
    check('trial_save keeps the call in the library, planOnly left out', r.saved === 'two-tables' && !!trialFiles.fileNow('two-tables') && !('planOnly' in savedJson('two-tables').call), { r, err: refused(r) })
    check('with no judge it is written under the -private name, and only there', onDisk().join() === 'two-tables-private.json', onDisk())
    r = await call('trial_save', { trial: { bases: two, make: 'picture' }, name: 'two-tables' })
    check('a name that is taken: refused unless replace, also when it is kept under its -private name', /saved as "two-tables" already/.test(refused(r)), refused(r))
    r = await call('trial_save', { trial: { bases: two, make: 'picture' }, name: 'x-private' })
    check('a name that ends in -private: refused, nothing saved', /does not end in -private/.test(refused(r)) && /NOTHING WAS SAVED/.test(refused(r)) && !onDisk().some((f) => f.startsWith('x-')), refused(r))
    r = await call('trial_save', { trial: { bases: two, make: 'picture' }, name: 'x-nsfw' })
    check('and one that ends in -nsfw, the old name of that ending: refused too', /does not end in -private/.test(refused(r)) && /NOTHING WAS SAVED/.test(refused(r)) && !onDisk().some((f) => f.startsWith('x-')), refused(r))
    const blind = (await readdirSync(run.dir).filter((f) => /^trl-\d+\.json$/.test(f)).map((f) => f.slice(0, -5))).map(async (id) => ({ id, t: await kept(id) }))
    const all = await Promise.all(blind)
    const revealedBlind = all.find((x) => x.t.call.blind)!.id
    const nb = await call('trial', { changes: [{ name: 'hidden', what: 'steps', to: 15 }], bases: two, make: 'picture', repeats: 1, seed: 700, blind: true })
    r = await call('trial_save', { trial: String(nb.trial), name: 'blind-one' })
    check('a blind trial whose labels are not back: not saved, said why', /labels are not back/.test(refused(r)) && !trialFiles.fileNow('blind-one'), refused(r))
    r = await call('trial_save', { trial: revealedBlind, name: 'blind-one' })
    check('once revealed it is saved from its id, its bases with it', r.saved === 'blind-one' && r.savedFrom === revealedBlind && savedJson('blind-one').call.bases.length === 2, { r, err: refused(r) })
    check('with the app\'s judge and nothing rated yet: under the -private name too', onDisk().join() === 'blind-one-private.json,two-tables-private.json', onDisk())
    r = await call('trial_saved', {})
    check('trial_saved lists them, what each is', r.saved?.map((x: any) => x.name).join() === 'blind-one,two-tables' && /picture on 2 bases, 1 change/.test(JSON.stringify(r.saved)), r)
    r = await call('trial_saved', { name: 'two-tables' })
    check('trial_saved with a name: that one whole', r.call?.bases?.length === 2 && r.about === 'steps on two still lifes', r)
    r = await call('trial_saved', { name: 'nope' })
    check('trial_saved of a name that is not there: said, with the names there are', /No saved trial is named "nope"/.test(refused(r)) && /blind-one, two-tables/.test(refused(r)), refused(r))
    r = await call('trial_run', {})
    check('trial_run with the name left out: refused in words, nothing run', /No name arrived/.test(refused(r)) && /NOTHING WAS RUN/.test(refused(r)), refused(r))
    r = await call('trial_run', { name: 'nope' })
    check('trial_run of a name that is not there: refused with the names there are', /No saved trial is named "nope"/.test(refused(r)) && /blind-one, two-tables/.test(refused(r)), refused(r))
    let n = jobs.length
    r = await call('trial_run', { name: 'two-tables' })
    check('trial_run as saved: the same call as the kept trial, answered from it', r.savedTrial === 'two-tables' && r.trial === pictureTrial && jobs.length === n, { trial: r.trial, made: jobs.length - n, err: refused(r) })
    n = jobs.length
    r = await call('trial_run', { name: 'two-tables', changes: [{ name: 'c4', what: 'cfg', to: 4 }] })
    check('trial_run with changes: added to the saved ones, made on every base', r.withChanges?.join() === 'c4' && r.rows?.length === 12 && jobs.slice(n).filter((j) => j.kind === 'picture').length === 4, { rows: r.rows?.length, err: refused(r) })
    r = await call('trial_run', { name: 'two-tables', changes: [{ name: 's7', what: 'steps', to: 8 }] })
    check('trial_run with a change named as a saved one: refused', /has a change named "s7" already/.test(refused(r)), refused(r))
    r = await call('trial_run', { name: 'two-tables', changes: 'steps please' })
    check('trial_run with changes that are not a list: refused', /not as a list of changes/.test(refused(r)), refused(r))
    r = await call('trial_run', { name: 'two-tables', changes: [{ name: 'c3', what: 'cfg', to: 3 }], planOnly: true })
    check('trial_run with planOnly: the plan, nothing made', r.plan?.bases?.length === 2 && !!r.planOnly && !r.rows, r)

    // the names follow the ratings: a stand-in judge that rates everything safe, then one that rates nothing safe
    const safe: import('../src/server/privatefiles').Judge = { clean: () => true, record: async () => true }
    const unsafe: import('../src/server/privatefiles').Judge = { clean: () => false, record: async () => false }
    privatefiles.setJudge(safe)
    const renamed = await trialFiles.settleSavedNames()
    check('rated safe, the names settle: each saved trial moves to its plain name, no -private twin left', renamed === 2 && onDisk().join() === 'blind-one.json,two-tables.json', { renamed, files: onDisk() })
    const settledAll = await (await import('../src/server/screenfiles')).settleNames()
    check('the app\'s settling of names goes through the saved trials too (nothing left to move)', settledAll >= 0 && onDisk().join() === 'blind-one.json,two-tables.json', onDisk())
    r = await call('trial_saved', {})
    const listedPlain = r.saved?.map((x: any) => x.name).join()
    r = await call('trial_saved', { name: 'two-tables' })
    const shownPlain = r.call?.bases?.length === 2
    r = await call('trial_run', { name: 'two-tables', planOnly: true })
    check('under the plain names: listed, shown and run as before', listedPlain === 'blind-one,two-tables' && shownPlain && r.plan?.bases?.length === 2, { listedPlain, shownPlain, plan: !!r.plan, err: refused(r) })
    r = await call('trial_save', { trial: { changes: [{ name: 's7', what: 'steps', to: 7 }], bases: two, make: 'picture', repeats: 3, seed: 100 }, name: 'two-tables', replace: true })
    check('replaced while rated safe: written under the plain name, still one file', r.saved === 'two-tables' && onDisk().join() === 'blind-one.json,two-tables.json' && savedJson('two-tables').call.repeats === 3, { files: onDisk(), err: refused(r) })
    privatefiles.setJudge(unsafe)
    r = await call('trial_save', { trial: { changes: [{ name: 's7', what: 'steps', to: 7 }], bases: two, make: 'picture', repeats: 2, seed: 100 }, name: 'two-tables', replace: true, about: 'steps on two still lifes' })
    check('replaced with words not rated safe: moved to the -private name, the plain file gone', r.saved === 'two-tables' && onDisk().join() === 'blind-one.json,two-tables-private.json' && savedJson('two-tables').call.repeats === 2, { files: onDisk(), err: refused(r) })
    r = await call('trial_saved', {})
    const listedMixed = r.saved?.map((x: any) => x.name).join()
    r = await call('trial_run', { name: 'two-tables' })
    check('one under each name: both listed once, and the -private one runs (answered from the kept trial)', listedMixed === 'blind-one,two-tables' && r.savedTrial === 'two-tables' && r.trial === pictureTrial, { listedMixed, trial: r.trial, err: refused(r) })
    r = await call('trial_save', { trial: { bases: two, make: 'picture' }, name: 'blind-one' })
    check('a name kept under its plain name is taken too', /saved as "blind-one" already/.test(refused(r)), refused(r))
    privatefiles.setJudge(realJudge)
  }

  // ---- 7. the regression set: the checks on their own
  {
    const scene = SCENES.find((s) => s.id === 'still-talk')! as any
    const passing = shotchecks.checkScene(scene, { shot: scene.card, camera: 'still', account: 'She answers.', video: { background: 3 }, videoMade: true })
    check('a scene that holds: every check passes', Object.values(passing).every((x) => x === 'pass') && passing.background === 'pass' && passing.card === 'pass', passing)
    const failing = shotchecks.checkScene(scene, { shot: 'arrival', camera: 'The camera travels.', video: { background: 40 }, videoMade: true })
    check('the wrong card, a moving camera and a moving background: FAIL each', failing.card === 'FAIL' && failing.camera === 'FAIL' && failing.background === 'FAIL', failing)
    const withheld = shotchecks.checkScene(scene, { shot: scene.card, camera: { withheld: 'not rated yet' }, account: { withheld: 'x' }, videoMade: false })
    check('a withheld text is "not checked", never a pass; a video not made fails', withheld.camera === 'not checked' && withheld['video made'] === 'FAIL', withheld)
    const travel = SCENES.find((s) => s.id === 'travel-lead')! as any
    const t2 = shotchecks.checkScene(travel, { camera: { withheld: 'x' }, staging: '', account: { withheld: 'x' }, video: { background: 30, gait: { steps: 1.8, fastest: 2.0, bounce: 0.5 } }, videoMade: true })
    check('a scene of a walk: the staging, account and move withheld are not checked; the pace and background pass', t2.picture === 'not checked' && t2.camera === 'not checked' && t2.pace === 'pass' && t2.background === 'pass', t2)
    const { decodePng: dp } = await import('../src/lab/png')
    const still = Array.from({ length: 24 }, () => dp(encode(32, 16, new Uint8Array(32 * 16 * 3).fill(80))))
    const moving = Array.from({ length: 24 }, (_, i) => {
      const rgb = new Uint8Array(32 * 16 * 3)
      for (let k = 0; k < rgb.length; k++) rgb[k] = (((k / 3) | 0) * 7 + i * 9) % 200
      return dp(encode(32, 16, rgb))
    })
    check('the background measure without ffmpeg: a still video holds (< 20), a travelling one moves (>= 20)', shotrun.backgroundOfFrames(still)! < 20 && shotrun.backgroundOfFrames(moving)! >= 20, { still: shotrun.backgroundOfFrames(still), moving: shotrun.backgroundOfFrames(moving) })
    check('the step measure without ffmpeg: no steps in a still video', shotrun.gaitOfFrames(still, 24)?.steps === 0, shotrun.gaitOfFrames(still, 24))
    const root = resolve(__dirname, '..')
    let syntax = ''
    let loads = ''
    try {
      execFileSync(process.execPath, ['--check', join(root, 'scripts', 'shotset.mjs')], { stdio: 'pipe' })
      syntax = 'ok'
      loads = execFileSync(process.execPath, ['--input-type=module', '-e', "const m = await import('./src/lab/shotchecks.ts'); console.log(Object.keys(m).sort().join())"], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString()
    } catch (e) {
      syntax ||= String((e as Error).message)
    }
    check('shotset.mjs still parses, and plain Node loads the checks it shares (no tsx, nothing run)', syntax === 'ok' && /checkScene/.test(loads) && /backgroundOf/.test(loads) && /gaitOf/.test(loads), { syntax, loads })
  }

  // ---- 8. the regression set as a saved trial, run through the tool and through the session loop
  {
    // a browser of the lab page: every event it is sent, from here on
    const frames: { channel: string; payload: any; raw: string }[] = []
    events.addClient({
      writeHead: () => undefined,
      write: (text: string) => {
        for (const block of text.split('\n\n')) {
          const m = /^(?:id: .+\n)?data: ([\s\S]+)$/.exec(block)
          const f = m ? (JSON.parse(m[1]) as { channel: string; payload: any }) : undefined
        if (f) frames.push({ channel: f.channel, payload: f.payload, raw: JSON.stringify(f.payload) })
        }
        return true
      },
      on: () => undefined
    } as unknown as import('node:http').ServerResponse)
    const rowFrames = (sessionId: string, name: string) => frames.filter((f) => f.channel === 'lab:item' && f.payload?.sessionId === sessionId && f.payload?.item?.name === name).map((f) => f.payload.item)
    const only = ['still-talk', MISFILMED, 'travel-beside']
    let r = await call('trial_save', { trial: { shotScenes: { chat: opening.id, message: 'open0001', only } }, name: 'shot-regression', about: 'the shot library\'s regression set, three scenes' })
    check('the regression set is saved as what it is', r.saved === 'shot-regression' && /regression set/.test(String(r.is)) && /3 now|of them still-talk/.test(String(r.is)), { r, err: refused(r) })
    r = await call('trial_save', { trial: { shotScenes: { chat: opening.id } }, name: 'broken-set' })
    check('the regression set without its message: refused', /without the chat and the message/.test(refused(r)), refused(r))
    r = await call('trial_run', { name: 'shot-regression', planOnly: true })
    check('its plan: a base per scene, each a one-message script sent with video', r.plan?.bases?.length === 3 && r.plan.bases.map((b: any) => b.name).join() === only.join() && /script/.test(JSON.stringify(r.plan.bases[0].base)), r)
    const n = jobs.length
    r = await call('trial_run', { name: 'shot-regression' })
    const scenes = r.scenes?.scenes as any[] | undefined
    const of = (id: string) => scenes?.find((s) => s.scene === id)
    check('every scene is made through to its video: 3 pictures, 3 videos', jobs.slice(n).filter((j) => j.kind === 'picture').length === 3 && jobs.slice(n).filter((j) => j.kind === 'video').length === 3 && r.rows?.length === 3, { kinds: jobs.slice(n).map((j) => j.kind), err: refused(r), pictures: r.rows?.map((x: any) => x.picture?.image), prompts: jobs.slice(n).map((j) => promptOf(j.graph)).join(' / '), captions: asked.filter((a) => a.job === 'caption').map((a) => a.read.slice(-400)) })
    check('a scene filmed as it should be passes every check (card, camera, background)', !!of('still-talk') && Object.values(of('still-talk').checks).every((x) => x === 'pass') && of('still-talk').checks.card === 'pass' && of('still-talk').checks.background === 'pass', of('still-talk'))
    check('a scene filmed with a travelling camera where it should be still fails, the background measured on its frames', of(MISFILMED)?.checks.background === 'FAIL' && of(MISFILMED).background >= 20, of(MISFILMED))
    check('a travelling scene: the background moves and passes', of('travel-beside')?.checks.background === 'pass' && of('travel-beside').background >= 20, of('travel-beside'))
    check('the answer says how many pass', /^\d of 3 pass/.test(String(r.scenes?.passed)), r.scenes?.passed)
    const tests = shottests.shotTests()
    const handed = tests.filter((x: any) => only.includes(x.scene))
    check('handed to the Rules page: each scene a test of the run, with its checks', handed.length === 3 && /Rules page/.test(String(r.scenes?.handedTo)), { handed: handed.map((x: any) => [x.run, x.scene]), to: r.scenes?.handedTo, notHanded: r.scenes?.notHanded })
    const one = handed[0] as any
    const dir = join(shottests.shotTestsDir(), one?.run ?? '-', one?.scene ?? '-')
    check('each test has its test.json, picture, video and a frame sheet (sheet.png)', ['test.json', 'picture.png', 'video.mp4', 'sheet.png'].every((f) => existsSync(join(dir, f))), existsSync(dir) ? readdirSync(dir) : dir)
    check('the Rules page reads the sheet', !!one?.sheet, one)
    // through the session loop, the orchestrator running the saved set
    await saveConfig({ ...(await loadConfig()), orchestratorModel: 'fake/loop', toolList: 'full' })
    const s = await session.createSession()
    script = [
      { name: 'trial_saved', args: {} },
      { name: 'trial_run', args: { name: 'shot-regression' } }
    ]
    steps = 0
    loopAnswers = []
    await session.send(s.id, 'Run the regression set.', { interactive: false })
    await session.whenIdle(s.id)
    const items = (await session.getSession(s.id)).items as any[]
    const row = items.find((i) => i.kind === 'tool' && i.name === 'trial_run')
    check('through the session loop: the saved set runs and answers with the scenes', /shot-regression/.test(loopAnswers[0] ?? '') && /"scenes"/.test(loopAnswers[1] ?? '') && /pass/.test(loopAnswers[1] ?? ''), loopAnswers.map((a) => a.slice(0, 300)))
    check('its row shows the trial (a card)', !!row?.trial && /^trl-/.test(row.trial), row && { trial: row.trial, status: row.status })
    const openRow = rowFrames(s.id, 'trial_run')
    check('a saved trial that is not blind: its row shows its call from its first event', openRow.length > 0 && JSON.parse(openRow[0].args).name === 'shot-regression' && openRow[0].status === 'running', openRow[0])
    // a blind saved trial run again with a change of its own: the row is veiled from its first event, before the trial has its number
    const s3 = await session.createSession()
    script = [{ name: 'trial_run', args: { name: 'blind-one', changes: [{ name: 'quartz-lantern', what: 'steps', to: 11 }], repeats: 1 } }]
    steps = 0
    loopAnswers = []
    await session.send(s3.id, 'Run the blind one again with one more change.', { interactive: false })
    await session.whenIdle(s3.id)
    const blindRows = rowFrames(s3.id, 'trial_run')
    const first = blindRows[0]
    const veiled = (item: any): boolean => {
      const args = JSON.parse(String(item?.args ?? '{}'))
      return Object.keys(args).join() === 'blind' && !('changes' in args) && !('name' in args)
    }
    check(
      'a blind saved trial run with a change: its row is veiled from the first event the page is sent (no change, no saved name), and in every event after',
      !!first && first.status === 'running' && !first.trial && veiled(first) && blindRows.every((i) => veiled(i) && (i.result === undefined || !String(i.result).includes('quartz-lantern'))),
      blindRows.map((i) => ({ status: i.status, trial: i.trial, args: i.args, result: String(i.result ?? '').slice(0, 200) }))
    )
    check('the blind run was made (it answered with a trial)', blindRows.some((i) => /^trl-/.test(String(i.trial))) && /"trial"/.test(loopAnswers[0] ?? ''), loopAnswers[0]?.slice(0, 300))
    await session.deleteSession(s3.id)
    // a script trial in a session: gone with the session
    const s2 = await session.createSession()
    script = [{ name: 'trial', args: { changes: [{ name: 'rw', what: 'writer', to: 'fake/other-writer' }], base: { script: { chat: apple.id, message: 'turn0001', messages: ['Pick up the apple.', 'Put it in the cup.'], send: 'text' } }, make: 'reply', repeats: 1 } }]
    steps = 0
    loopAnswers = []
    await session.send(s2.id, 'Try a writer on a script.', { interactive: false })
    await session.whenIdle(s2.id)
    const dir2 = (await import('../src/lab/config')).sessionsDir()
    const folder = join(dir2, s2.id)
    const hadTrial = existsSync(folder) && readdirSync(folder).some((f) => /^trl-/.test(f))
    check('a script trial in a session is kept in the session folder', hadTrial && /"rows"/.test(loopAnswers[0] ?? ''), { hadTrial, answer: loopAnswers[0]?.slice(0, 300) })
    await session.deleteSession(s2.id)
    check('and is gone with the session; the chats are as they were', !existsSync(folder) && JSON.stringify((await store.listChats()).map((c) => c.id).sort()) === chatsBefore)
  }

  console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nall ${passed} passed`)
  process.exitCode = failed ? 1 : 0
  for (const s of sockets) s.destroy()
  comfy.close()
  model.close()
  comfy.closeAllConnections()
  model.closeAllConnections()
  // the lab's session keeps timers of its own: the test ends when its checks have
  setTimeout(() => process.exit(), 300)
}

void main().catch((e) => {
  console.error(e)
  process.exitCode = 1
  comfy.close()
  model.close()
  setTimeout(() => process.exit(), 300)
})
