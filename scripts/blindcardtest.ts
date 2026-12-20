/**
 * A check of blind trial cards (2026-12-14): a blind trial that shows a picture the session made before
 * (the very job, sameAs) neither shows nor counts the verdict the owner gave it before the trial began,
 * and the one given on the card stands and counts; a blind trial of one variant on several bases is
 * shuffled across its bases while veiled, and no base's name reaches the page until the labels are back;
 * of several variants, the bases keep their groups. The harness (made-up text models, decision service
 * and ComfyUI) is trialcardtest's.
 * Pictures go through picturefixtures.ts's made-up picture workflow, adopted and set (the app has no built-in graph).
 * Run: SCENECHAT_DATA=<an empty scratch folder> node --import tsx scripts/blindcardtest.ts
 */
import { createServer, type Server } from 'node:http'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo, Socket } from 'node:net'
import type { Chat } from '../src/shared/types'
import { adoptPictureFixtures, fixtureComfy } from './picturefixtures'
import type { LabTrialCard, LabTrialTile } from '../src/shared/lab'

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

// ---- a skeleton MP4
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
type Kind = 'picture' | 'video' | 'frames' | 'last' | 'marker'
interface Job {
  id: string
  graph: Graph
  kind: Kind
  started?: number
  done?: boolean
  cancelled?: boolean
}
const jobs: Job[] = []
/** Jobs that do not finish while this says so. */
let holdIf: (j: Job) => boolean = () => false
const DURATION = 150
let encode: (w: number, h: number, rgb: Uint8Array) => Buffer = () => Buffer.alloc(0)
const sockets = new Set<Socket>()
const wsSend = (msg: unknown): void => {
  const p = Buffer.from(JSON.stringify(msg))
  const head = p.length < 126 ? Buffer.from([0x81, p.length]) : Buffer.from([0x81, 126, p.length >> 8, p.length & 255])
  for (const s of sockets) s.write(Buffer.concat([head, p]))
}
const nodesOf = (g: Graph, type: string) => Object.values(g).filter((n) => n.class_type === type)
const has = (g: Graph, type: string): boolean => nodesOf(g, type).length > 0
const kindOf = (g: Graph): Kind => (has(g, 'ChatMarker') ? 'marker' : has(g, 'LoadVideo') && has(g, 'ImageScale') ? 'frames' : has(g, 'LoadVideo') && has(g, 'ImageFromBatch') ? 'last' : has(g, 'SaveVideo') ? 'video' : 'picture')
const promptOf = (g: Graph): string => String(Object.values(g).find((n) => n.class_type === 'CLIPTextEncode' && (n.inputs.clip || has(g, 'SaveVideo')))?.inputs.text ?? '')
const samplerOf = (g: Graph): Record<string, any> => Object.values(g).find((n) => n.class_type === 'KSampler')?.inputs ?? {}
const unetOf = (g: Graph): string => String(Object.values(g).find((n) => n.class_type === 'UNETLoader')?.inputs.unet_name ?? '')
const sizeOf = (g: Graph): [number, number] => {
  const l = Object.values(g).find((n) => n.class_type === 'EmptyFlux2LatentImage' || n.class_type === 'EmptyLatentImage')?.inputs ?? {}
  return [Number(l.width), Number(l.height)]
}
function tick(): void {
  const now = Date.now()
  for (const j of jobs) {
    if (j.done || j.cancelled) continue
    if (!j.started) {
      j.started = now
      // how far it is, as ComfyUI says it: taken from the queue, the sampler starts, a step done
      wsSend({ type: 'execution_start', data: { prompt_id: j.id } })
      wsSend({ type: 'executing', data: { node: '7', prompt_id: j.id } })
      wsSend({ type: 'progress', data: { value: 1, max: 4, node: '7', prompt_id: j.id } })
    }
    if (holdIf(j) || now - j.started < DURATION) return
    j.done = true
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
const frameOf = (j: Job, i: number): Buffer => {
  const colour = createHash('sha1').update(j.id).digest()
  const rgb = new Uint8Array(16 * 8 * 3)
  for (let p = 0; p < 16 * 8; p++) for (let c = 0; c < 3; c++) rgb[p * 3 + c] = (colour[c] % 120) + i * 2
  return encode(16, 8, rgb)
}
const outputsOf = (j: Job): Record<string, unknown> => {
  if (j.kind === 'video') return { [Object.entries(j.graph).find(([, n]) => n.class_type === 'SaveVideo')?.[0] ?? '4']: { images: [{ filename: `${j.id}.mp4`, subfolder: '', type: 'output' }], animated: [true] } }
  if (j.kind === 'frames') return { '4': { images: Array.from({ length: FRAMES }, (_, i) => ({ filename: `${j.id}-f${i}.png`, subfolder: '', type: 'temp' })) } }
  if (j.kind === 'last') return { '4': { images: [{ filename: `${j.id}-last.png`, subfolder: '', type: 'temp' }] } }
  return { '9': { images: [{ filename: `${j.id}.png`, subfolder: '', type: 'output' }] } }
}
const CATALOG: Record<string, Record<string, unknown>> = {
  UNETLoader: { unet_name: [['model-a.safetensors', 'model-b.safetensors'], {}] },
  CLIPLoader: { clip_name: [['clip.safetensors'], {}] },
  VAELoader: { vae_name: [['vae.safetensors'], {}] },
  KSampler: { seed: ['INT', {}], steps: ['INT', {}], cfg: ['FLOAT', {}], sampler_name: [['euler', 'res_multistep'], {}], scheduler: [['simple', 'normal'], {}] }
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
    const busy = jobs.some((j) => !j.done && !j.cancelled)
    if (url.pathname === '/system_stats') return json({ system: { argv: [], ram_total: 32 * GB, ram_free: (busy ? 18 : 24) * GB }, devices: [{ name: 'test', vram_total: 16 * GB, vram_free: (busy ? 7 : 11) * GB }] })
    if (url.pathname === '/queue' && req.method === 'POST') {
      const del = (JSON.parse(body.toString('utf8') || '{}') as { delete?: string[] }).delete ?? []
      for (const j of jobs) if (del.includes(j.id) && !j.done) j.cancelled = true
      return json({})
    }
    if (url.pathname === '/queue') return json({ queue_running: jobs.filter((j) => !j.done && !j.cancelled).slice(0, 1).map((j) => [0, j.id]), queue_pending: jobs.filter((j) => !j.done && !j.cancelled).slice(1).map((j) => [1, j.id]) })
    if (url.pathname === '/interrupt' || url.pathname === '/free') return json({})
    if (url.pathname.startsWith('/object_info/')) {
      const node = url.pathname.split('/')[2]
      return json(CATALOG[node] ? { [node]: { input: { required: CATALOG[node] } } } : {})
    }
    if (url.pathname === '/object_info') return json(Object.fromEntries(Object.entries(CATALOG).map(([k, v]) => [k, { input: { required: v } }])))
    if (url.pathname === '/internal/logs/raw') return json({ entries: [] })
    if (url.pathname === '/upload/image') return json({ name: /filename="([^"]+)"/.exec(body.toString('latin1'))?.[1] ?? `upload-${jobs.length}.png`, subfolder: '', type: 'temp' })
    if (url.pathname === '/prompt' && req.method === 'POST') {
      const graph = (JSON.parse(body.toString('utf8')) as { prompt: Graph }).prompt
      const j: Job = { id: `p${jobs.length + 1}`, graph, kind: kindOf(graph) }
      jobs.push(j)
      tick()
      return json({ prompt_id: j.id })
    }
    if (url.pathname.startsWith('/history/')) {
      const j = jobs.find((x) => x.id === url.pathname.split('/')[2])
      if (!j || !j.done) return json({})
      return json({ [j.id]: { status: { completed: true, status_str: 'success' }, outputs: outputsOf(j) } })
    }
    if (url.pathname === '/view') {
      const file = url.searchParams.get('filename') ?? ''
      const m = /^(p\d+)(?:-f(\d+)|-last)?\.(png|mp4)$/.exec(file)
      const j = m && jobs.find((x) => x.id === m[1])
      if (!m || !j) return json({}, 404)
      if (m[3] === 'mp4') {
        res.writeHead(200, { 'content-type': 'video/mp4' })
        return res.end(Buffer.concat([MP4, box('free', Buffer.from(j.id))]))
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

// ---- text models that do the job they are asked for; an orchestrator that makes the calls of its script; a decision service
let script: { name: string; args: Record<string, unknown> }[] = []
let orchestrated = 0
const loopReads: string[] = []
let decisionsOpen = false
const MODELS = ['fake/set-writer', 'fake/set-director', 'fake/set-caption', 'fake/loop', 'fake/decider']
const JOBS: [RegExp, string][] = [
  [/You are the DIRECTOR/, 'director'],
  [/You write the image caption/, 'caption'],
  [/You write the motion prompt/, 'motion'],
  [/You direct a short video/, 'video direction'],
  [/immersive roleplay/, 'writer']
]
const model = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', async () => {
    const json = (v: unknown): void => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(v))
    }
    if (url.pathname.endsWith('/models'))
      return json({ data: MODELS.map((id) => ({ id, name: id, context_length: 200000, architecture: { input_modalities: ['text', 'image'], ...(id === 'fake/decider' ? { output_modalities: ['decisions'] } : {}) }, supported_parameters: id === 'fake/loop' ? ['tools'] : [], pricing: { prompt: '0.000001', completion: '0.000002' } })) })
    if (url.pathname.endsWith('/alpha/decisions')) {
      // the screen's ratings: held until the test opens them; a text with "zzmark" in it is adult, anything else safe
      while (!decisionsOpen) await sleep(50)
      const call = JSON.parse(body) as { model: string; state: unknown; questions: Record<string, { instructions: string }> }
      const parts = Array.isArray(call.state) ? call.state : [call.state]
      const text = parts.filter((p): p is string => typeof p === 'string').join('\n')
      const answers: Record<string, unknown> = {}
      for (const [key, q] of Object.entries(call.questions)) {
        const n = /^TEXT (\d+) /.exec(q.instructions)?.[1]
        const block = n ? (new RegExp(`TEXT ${n}\\n<<<\\n([\\s\\S]*?)\\n>>>`).exec(text)?.[1] ?? '') : text
        answers[key] = { type: 'noul', noul: block.includes('zzmark') ? 0.95 : 0.03 }
      }
      return json({ id: 'gen-card-test', model: call.model, provider: 'Made-up', answers, usage: { input_tokens: 100, output_tokens: 0, cost: 0.00001 } })
    }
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
      loopReads.push(JSON.stringify(sent.messages))
      const next = script[orchestrated++]
      return next ? say('', [{ index: 0, id: `call_${loopReads.length}`, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.args) } }]) : say('Done.')
    }
    const system = sent.messages.filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
    const job = JOBS.find(([re]) => re.test(system))?.[1] ?? 'other'
    const read = JSON.stringify(sent.messages)
    if (job === 'motion') return say('The apple rolls to the cup.')
    if (job === 'video direction') return say(JSON.stringify({ motion: 'The apple rolls to the cup.', shots: 'take' }))
    // the caption with the test's rule gets a word the made-up screen rates adult
    if (job === 'caption') return say(/Name the zzmark table/.test(read) ? 'A caption with zzmark in it.' : 'Caption written anew: a red apple beside a white cup.')
    return say('{}')
  })
})

/** What the lab page is sent: every event, as a browser receives it. */
interface Frame {
  channel: string
  payload: any
  raw: string
}
const frames: Frame[] = []

const CAPTION = 'A red apple on a wooden table beside a white cup.'

async function main(): Promise<void> {
  const comfyPort = await listen(comfy)
  const modelPort = await listen(model)
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  const store = await import('../src/server/store')
  const videos = await import('../src/server/video')
  encode = (await import('../src/server/decisions')).encodePng
  const { loadConfig, saveConfig } = await import('../src/lab/config')
  const session = await import('../src/lab/session')
  const events = await import('../src/server/events')
  const audit = await import('../src/server/audit')

  // a browser of the lab page: every event it is sent
  events.addClient({
    writeHead: () => undefined,
    write: (s: string) => {
      for (const block of s.split('\n\n')) {
        const m = /^(?:id: .+\n)?data: ([\s\S]+)$/.exec(block)
        const f = m ? (JSON.parse(m[1]) as { channel: string; payload: any }) : undefined
        if (f) frames.push({ channel: f.channel, payload: f.payload, raw: JSON.stringify(f.payload) })
      }
      return true
    },
    on: () => undefined,
    writableLength: 0
  } as never)

  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(await import('../src/server/pictures'))
  await store.saveSettings({
    comfy: { ...first.comfy, url: `http://127.0.0.1:${comfyPort}`, ...fixtureComfy(), unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors', useReference: false, loras: [], livePreview: false },
    openrouter: { ...first.openrouter, writerModel: 'fake/set-writer', directorModel: 'fake/set-director', imagePromptModel: 'fake/set-caption' },
    screen: { auto: false, model: 'fake/decider', limit: 0.25 }
  })
  const graph = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: 'model-alpha.safetensors' } },
    '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
    '5': { class_type: 'EmptyVideoLatent', inputs: { width: '{{width}}', height: '{{height}}', length: '{{frames}}' } },
    '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
  }
  await videos.adoptVideoWorkflow({ name: 'wf-a', description: 'test', graph })
  const vbase = videos.cleanVideoSettings((await store.getSettings()).video)
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'wf-a', seconds: 5, fps: 24 }), parts: 1 }) })

  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life' })
  const chat = {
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
            image: { id: 'i-rec', file: 'i1.png', prompt: CAPTION, negative: 'blurry', seed: 1, width: 512, height: 512, status: 'done', createdAt: 2, unet: 'model-a.safetensors', loras: [], mode: 't2i', workflow: 'test-pictures' }
          }
        ]
      }
    ],
    createdAt: 1,
    updatedAt: 2
  } as unknown as Chat
  mkdirSync(store.chatDir(chat.id), { recursive: true })
  writeFileSync(join(store.chatDir(chat.id), 'i1.png'), encode(32, 32, new Uint8Array(32 * 32 * 3).fill(90)))
  await store.saveChat(chat)
  const modelsDir = join(process.env.SCENECHAT_DATA!, 'models')
  mkdirSync(join(modelsDir, 'diffusion_models'), { recursive: true })
  writeFileSync(join(modelsDir, 'diffusion_models', 'model-a.safetensors'), Buffer.alloc(2048))
  writeFileSync(join(modelsDir, 'diffusion_models', 'model-b.safetensors'), Buffer.alloc(4096))
  await saveConfig({ ...(await loadConfig()), modelsDir, orchestratorModel: 'fake/loop', toolList: 'full', maxRenders: 200, trialAskMinutes: 100 })
  ;(await import('../src/server/rulesets')).library()

  const base = { chat: chat.id, message: 'turn0001' }
  const word = { name: 'word', what: 'caption', find: 'red apple', put: 'green pear' }
  /** One turn of the lab: the owner's message, and the orchestrator makes the calls of its script. */
  // the whole tool list: a call is run as it comes (the short list answers a tool's first call with its guide)
  const withGuide = (_sid: string, calls: typeof script): typeof script => calls
  const turn = async (sid: string, calls: typeof script, message = 'Go on.'): Promise<void> => {
    script = withGuide(sid, calls)
    orchestrated = 0
    await session.send(sid, message, { interactive: true })
    await session.whenIdle(sid)
  }
  const cardsOf = (sid: string, trial: string, from = 0): LabTrialCard[] => frames.slice(from).filter((f) => f.channel === 'lab:trial' && f.payload.sessionId === sid && f.payload.card.id === trial).map((f) => f.payload.card)
  const tilesOf = (c: LabTrialCard | null | undefined): LabTrialTile[] => (c ? c.variants.flatMap((v) => v.tiles) : [])
  const trialItems = async (sid: string): Promise<any[]> => (await session.getSession(sid)).items.filter((i: any) => i.kind === 'tool' && i.name === 'trial')
  const refusal = async (p: Promise<unknown>): Promise<string> => p.then(() => '', (e: Error) => e.message)
  // ================================================================= blind trials: an earlier verdict, and one variant on several bases
  const s = (await session.createSession()).id
  const tileList = (c: LabTrialCard | null | undefined): LabTrialTile[] => (c ? c.variants.flatMap((v) => v.tiles) : [])

  // --- a trial reuses a render the owner judged before it: that verdict is not this trial's
  await turn(s, [{ name: 'trial', args: { changes: [{ name: 'seven', what: 'steps', to: 7 }], base, make: 'picture', repeats: 1, seed: 900, rating: 'public' } }])
  const open1 = (await trialItems(s)).at(-1).trial as string
  const openCard = (await session.trialCard(s, open1))!
  for (const t of tileList(openCard)) await session.trialReview(s, open1, t.id, { verdict: 'failure', note: 'judged before' })
  const judged = tileList((await session.trialCard(s, open1))!)
  check('a trial that is not blind shows the verdicts on its tiles', judged.length === 2 && judged.every((t) => t.media?.review?.verdict === 'failure'))
  await sleep(20)
  await turn(s, [{ name: 'trial', args: { changes: [{ name: 'seven2', what: 'steps', to: 7 }], base, make: 'picture', repeats: 1, seed: 900, blind: true, rating: 'public' } }])
  const blindA = (await trialItems(s)).at(-1).trial as string
  const keptA = JSON.parse(readFileSync(join(session.sessionDir(s), `${blindA}.json`), 'utf8'))
  const reused = Object.values(keptA.results).filter((r: any) => r.render?.sameAs).length
  check('the blind trial made nothing anew: both its pictures are the ones made before (sameAs)', reused === 2, { reused })
  const cardA = (await session.trialCard(s, blindA))!
  check('its card shows no verdict on a tile, though their pictures had one before the trial', tileList(cardA).length === 2 && tileList(cardA).every((t) => !t.media?.review), tileList(cardA).map((t) => t.media?.review))
  check('and counts none: 0 of 2, still blind', cardA.blind?.verdicts === 0 && cardA.blind.of === 2 && !cardA.blind.revealed, cardA.blind)
  const [ta, tb] = tileList(cardA)
  const afterOne = (await session.trialReview(s, blindA, ta.id, { verdict: 'good' }))!
  check('a verdict given on the card stands on its tile and counts: 1 of 2, still blind', afterOne.blind?.verdicts === 1 && !afterOne.blind.revealed && tileList(afterOne).find((t) => t.id === ta.id)?.media?.review?.verdict === 'good' && !tileList(afterOne).find((t) => t.id === tb.id)?.media?.review)
  const afterTwo = (await session.trialReview(s, blindA, tb.id, { verdict: 'acceptable' }))!
  check('the second verdict brings the labels back', afterTwo.blind?.revealed === 'verdicts' && afterTwo.blind.verdicts === 2)
  const revealedA = tileList(afterTwo)
  check('revealed, each tile shows the verdict given in this trial', revealedA.map((t) => t.media?.review?.verdict).sort().join() === 'acceptable,good', revealedA.map((t) => t.media?.review?.verdict))

  // --- one variant on three bases: the bases are what tells the tiles apart
  const more: string[] = []
  for (const title of ['second', 'third']) {
    const copy = JSON.parse(JSON.stringify(chat)) as Chat
    copy.id = store.uid()
    copy.title = title
    mkdirSync(store.chatDir(copy.id), { recursive: true })
    writeFileSync(join(store.chatDir(copy.id), 'i1.png'), encode(32, 32, new Uint8Array(32 * 32 * 3).fill(title === 'second' ? 140 : 200)))
    await store.saveChat(copy)
    more.push(copy.id)
  }
  const bases = [
    { name: 'Morning kitchen', ...base },
    { name: 'Evening porch', chat: more[0], message: 'turn0001' },
    { name: 'Rainy window', chat: more[1], message: 'turn0001' }
  ]
  const frameFrom = frames.length
  await turn(s, [{ name: 'trial', args: { label: 'Which scene', changes: [{ name: 'seven', what: 'steps', to: 7 }], baseline: false, bases, make: 'picture', repeats: 1, seed: 950, blind: true, rating: 'public' } }])
  const blindB = (await trialItems(s)).at(-1).trial as string
  const cardB = (await session.trialCard(s, blindB))!
  const sentB = [...frames.slice(frameFrom).map((f) => f.raw), JSON.stringify(cardB)].join('\n')
  check('the trial is blind and done, with three tiles', cardB.state === 'done' && !!cardB.blind && !cardB.blind.revealed && tileList(cardB).length === 3, { state: cardB.state, blind: cardB.blind, tiles: tileList(cardB).length })
  check('veiled: one group without a name, and no bases on the card', cardB.variants.length === 1 && cardB.variants[0].name === '' && cardB.variants[0].base === undefined && cardB.bases === undefined, { variants: cardB.variants.map((v) => [v.name, v.base]), bases: cardB.bases })
  check("no base's name reaches the page while it is veiled", !['Morning kitchen', 'Evening porch', 'Rainy window'].some((n) => sentB.includes(n)))
  const keptB = JSON.parse(readFileSync(join(session.sessionDir(s), `${blindB}.json`), 'utf8'))
  const byToken = Object.values(keptB.blind.tokens as Record<string, string>).sort()
  check('the tiles are shuffled across the bases (by their random names), the same on every read', tileList(cardB).map((t) => t.id).join() === byToken.join() && tileList((await session.trialCard(s, blindB))!).map((t) => t.id).join() === byToken.join())
  const revealedB = (await session.trialReveal(s, blindB))!
  check('revealed: the bases are back, a group per base with its tile', revealedB.bases?.map((b) => b.name).join() === 'Morning kitchen,Evening porch,Rainy window' && revealedB.variants.length === 3 && revealedB.variants.every((v) => v.tiles.length === 1 && !!v.base))

  // --- several variants on several bases keep their groups per base, the bases named, while veiled
  await turn(s, [{ name: 'trial', args: { changes: [{ name: 'seven', what: 'steps', to: 7 }], bases: bases.slice(0, 2), make: 'picture', repeats: 1, seed: 990, blind: true, rating: 'public' } }])
  const blindC = (await trialItems(s)).at(-1).trial as string
  const cardC = (await session.trialCard(s, blindC))!
  check('two variants on two bases, veiled: a nameless group per base, the bases named', !cardC.blind?.revealed && cardC.variants.length === 2 && cardC.variants.every((v) => v.name === '' && v.tiles.length === 2) && cardC.bases?.length === 2, cardC.variants.map((v) => [v.name, v.base, v.tiles.length]))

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
