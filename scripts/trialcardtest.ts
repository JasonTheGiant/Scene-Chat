/**
 * A check of the lab's trial tool, slice 4 (docs/trial-tool.md): the owner's card. Through the session
 * loop, as the lab page gets it: the card's states per tile while a trial runs, in order; the card of a
 * finished picture, text and video trial (its tiles, groups, details and totals, a shared stage marked
 * and counted once); a kept trial added to; the owner's verdict on a tile reaching the orchestrator as a
 * review; a blind trial, with everything the page is sent read for what would tell its tiles apart while
 * it runs and once it is done, its shuffle kept, its labels back by the last verdict and by Reveal, its
 * row's answer and its sheet held back until then; and the audit API's answer for a card, with content
 * not rated yet, rated safe and rated adult. On a scratch data folder with made-up text models, a
 * made-up decision service and a made-up ComfyUI (one job at a time, in the order given; small pictures,
 * skeleton MP4s; how far a job is over a websocket; memory figures).
 * Pictures go through picturefixtures.ts's made-up picture workflow, adopted and set (the app has no built-in graph).
 * Run: SCENECHAT_DATA=<an empty scratch folder> node --import tsx scripts/trialcardtest.ts
 * (the made-up services listen on free ports of their own; nothing else is called)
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

  // ================================================================= a picture trial: the card while it runs, and done
  const s1 = (await session.createSession()).id
  let from = frames.length
  let before = jobs.length
  await turn(s1, [{ name: 'trial', args: { label: 'Pear or apple', changes: [word], base, make: 'picture', repeats: 2, seed: 100, rating: 'public' } }])
  const item1 = (await trialItems(s1))[0]
  check('the trial ran: 4 renders, and its row names the trial its card shows', jobs.length === before + 4 && item1?.trial === 'trl-001' && /"trial":"trl-001"/.test(String(item1?.result)), { jobs: jobs.length - before, item: item1 && { trial: item1.trial, status: item1.status } })
  const sent1 = cardsOf(s1, 'trl-001', from)
  check('the card is sent to the page as the trial goes: from its start to its end', sent1.length >= 6 && sent1[0].state === 'running' && sent1.at(-1)!.state === 'done', sent1.map((c) => c.state))
  check('the first card sent has every tile waiting (or the first one already in hand), grouped by variant', sent1[0].variants.map((v) => v.name).join() === 'baseline,word' && tilesOf(sent1[0]).every((t) => t.state === 'waiting' || (t.id === 'baseline|1' && t.state === 'generating')), sent1[0].variants.map((v) => [v.name, v.tiles.map((t) => [t.id, t.state])]))
  const ORDER = ['waiting', 'generating', 'done']
  const sequences = new Map<string, string[]>()
  for (const c of sent1)
    for (const t of tilesOf(c)) {
      const seq = sequences.get(t.id) ?? []
      if (seq.at(-1) !== t.state) seq.push(t.state)
      sequences.set(t.id, seq)
    }
  // a tile whose text is written (laid out, kept) waits again for its render's turn; once its render has come it never goes back
  check('each tile goes from waiting to generating to done, never back once its render has come', [...sequences.values()].every((seq) => seq[0] === 'waiting' && seq.at(-1) === 'done' && seq.indexOf('done') === seq.length - 1 && seq.filter((s) => s === 'generating').length === 1 && seq.slice(seq.indexOf('generating') + 1).join() === 'done' && seq.every((s) => s !== 'failed' && s !== 'stopped')) && sequences.size === 4, Object.fromEntries(sequences))
  const firstGenerating = [...sequences.keys()].sort((a, b) => sent1.findIndex((c) => tilesOf(c).find((t) => t.id === a)?.state === 'generating') - sent1.findIndex((c) => tilesOf(c).find((t) => t.id === b)?.state === 'generating'))
  check('the tiles are made one at a time in the plan\'s order: baseline run 1 and 2, then word run 1 and 2', firstGenerating.join() === 'baseline|1,baseline|2,word|1,word|2' && sent1.every((c) => tilesOf(c).filter((t) => t.state === 'generating').length <= 2), firstGenerating)
  check('a tile being made has its picture\'s number while it renders, and the row its fraction', sent1.some((c) => tilesOf(c).some((t) => t.state === 'generating' && /^img-\d+$/.test(String(t.image)) && t.media?.state === 'rendering')) && frames.slice(from).some((f) => f.channel === 'lab:progress' && f.payload.itemId === item1.id && typeof f.payload.fraction === 'number'))
  check('progress counts the tiles done, of all of them', sent1.map((c) => c.progress.done).every((n, i, a) => i === 0 || n >= a[i - 1]) && sent1.at(-1)!.progress.done === 4 && sent1.at(-1)!.progress.of === 4 && typeof sent1[0].progress.startedAt === 'number' && typeof sent1.at(-1)!.progress.endedAt === 'number')
  const card1 = (await session.trialCard(s1, 'trl-001'))!
  check('the finished card: label, what is tested, the base, the estimate', card1.label === 'Pear or apple' && /the picture: 2 variants, 2 runs each/.test(card1.tested) && /turn0001|reply|turn/.test(String(card1.base)) && card1.estimate?.renders === 4 && card1.make === 'picture' && card1.shows === 'picture' && card1.itemId === item1.id, { label: card1.label, tested: card1.tested, base: card1.base, estimate: card1.estimate })
  const change = card1.variants.find((v) => v.name === 'word')?.changes[0]
  check('the plan as understood: the change in plain words, with the place before and after', !!change && change.name === 'word' && /caption/.test(change.said) && /red apple/.test(String(change.before)) && /green pear/.test(String(change.after)) && card1.variants[0].changes.length === 0, change)
  const t1 = tilesOf(card1)
  check('every tile is done, with its picture: an id, a page address, its tag', t1.length === 4 && t1.every((t) => t.state === 'done' && /^img-\d+$/.test(String(t.image)) && t.media?.url === `/media/lab/${s1}/${t.image}.png` && t.media.kind === 'picture' && t.media.rating === 'public' && !t.media.state), t1.map((t) => [t.id, t.state, t.image, t.media?.url]))
  const r1 = t1[2].renders?.[0]
  check('the details pane: the render\'s time in sections (load, run), the memory peaks, the model files, the settings', !!r1 && r1.job === 'the picture' && [r1.seconds, r1.loadSeconds, r1.runSeconds, r1.peakRamGB, r1.peakVramGB].every((x) => typeof x === 'number') && r1.peakVramGB! > 0 && r1.peakRamGB! > 0 && r1.files?.some((f) => /model-a/.test(f.name)) === true && typeof r1.filesGB === 'number' && r1.model === 'model-a.safetensors' && r1.size === '512×512' && typeof r1.seed === 'number', r1)
  check('the totals: 4 renders and no text, the time of the renders', card1.totals.renders === 4 && card1.totals.writings === 0 && card1.totals.renderSeconds > 0 && typeof card1.totals.wallSeconds === 'number', card1.totals)
  check('the tool row is still sent whole for a trial that is not blind: its call and its answer', /green pear/.test(item1.args) && /trl-001/.test(String(item1.result)))
  check('a card asked for a trial that is not there, or with its id left out, is refused in words', /That trial is not in this session/.test(await refusal(session.trialCard(s1, 'trl-404'))) && /That trial is not in this session/.test(await refusal(session.trialCard(s1, undefined))))
  // a trial kept before cards: no layout, so its row stays a plain one
  const old = JSON.parse(readFileSync(join(session.sessionDir(s1), 'trl-001.json'), 'utf8'))
  delete old.layout
  writeFileSync(join(session.sessionDir(s1), 'trl-099.json'), JSON.stringify({ ...old, id: 'trl-099' }))
  check('a trial kept before cards has no card (its row stays the plain one)', (await session.trialCard(s1, 'trl-099')) === null)

  // ================================================================= the owner's verdict on a tile reaches the orchestrator as a review
  const wordTile = t1.find((t) => t.id === 'word|1')!
  from = frames.length
  const judged = (await session.trialReview(s1, 'trl-001', 'word|1', { verdict: 'good', note: 'The pear reads well.' }))!
  check('a verdict on a tile is a review of its picture: the card comes back and is sent with it', tilesOf(judged).find((t) => t.id === 'word|1')?.media?.review?.verdict === 'good' && cardsOf(s1, 'trl-001', from).some((c) => tilesOf(c).find((t) => t.id === 'word|1')?.media?.review?.note === 'The pear reads well.') && frames.slice(from).some((f) => f.channel === 'lab:image' && f.payload.image?.id === wordTile.image && f.payload.image?.review?.verdict === 'good'))
  check('a verdict on a tile that is not there, or with the tile left out, is refused in words', /That tile is not on this trial's card/.test(await refusal(session.trialReview(s1, 'trl-001', 'word|9', { verdict: 'good' }))) && /That tile is not on this trial's card/.test(await refusal(session.trialReview(s1, 'trl-001', undefined, { verdict: 'good' }))))
  let reads = loopReads.length
  await turn(s1, [], 'What do you make of it?')
  check("the orchestrator's next request has the owner's review of that picture", loopReads.length > reads && loopReads[reads].includes(String(wordTile.image)) && /good/i.test(loopReads[reads]) && loopReads[reads].includes('The pear reads well.'), loopReads[reads]?.slice(-1500))

  // ================================================================= a text trial: the texts on the card, the text models' jobs in the details
  before = jobs.length
  await turn(s1, [{ name: 'trial', args: { changes: [{ name: 'rule', what: 'rule:caption.extra', text: '- Name the zzmark table.' }], base, make: 'caption', repeats: 2 } }])
  const textItem = (await trialItems(s1)).at(-1)
  const textCard = (await session.trialCard(s1, textItem.trial))!
  const textTiles = tilesOf(textCard)
  check('a text trial\'s card shows the texts, grouped by variant, and renders nothing', textCard.shows === 'text' && textCard.variants.map((v) => v.name).join() === 'baseline,rule' && textTiles.length === 4 && textTiles.every((t) => t.state === 'done' && typeof t.text === 'string' && !t.media) && textTiles.some((t) => /zzmark/.test(String(t.text))) && jobs.length === before, textTiles.map((t) => [t.id, t.text]))
  const w = textTiles[0].writings?.find((x) => x.job === 'the caption')
  check('its details: per text job the model, the tokens read and written, the cost, the seconds and tokens a second', !!w && w.how === 'written' && w.models?.join() === 'fake/set-caption' && w.tokensRead === 100 && w.tokensWritten === 10 && w.charged === 0.001 && typeof w.seconds === 'number' && (w.seconds > 0 ? typeof w.perSecond === 'number' : w.perSecond === undefined), w)
  check('its totals: 4 text calls and what they cost', textCard.totals.writings === 4 && textCard.totals.renders === 0 && Math.abs((textCard.totals.charged ?? 0) - 0.004) < 1e-9, textCard.totals)
  check('a text takes no verdict, said in words', /A text takes no verdict/.test(await refusal(session.trialReview(s1, textItem.trial, 'rule|1', { verdict: 'good' }))))
  check("a text trial's texts are folded on the card unless showTexts asked for them", textCard.textsOpen === undefined, textCard.textsOpen)
  await turn(s1, [{ name: 'trial', args: { changes: [{ name: 'rule', what: 'rule:caption.extra', text: '- Name the zzmark lamp.' }], base, make: 'caption', repeats: 1, showTexts: true } }])
  const openCard = (await session.trialCard(s1, (await trialItems(s1)).at(-1).trial))!
  check('showTexts true: the card shows the texts whole (textsOpen), and the call keeps it', openCard.shows === 'text' && openCard.textsOpen === true, { shows: openCard.shows, textsOpen: openCard.textsOpen })
  // the card frames this page was sent say the same
  const openFrame = frames.filter((f) => f.channel === 'lab:trial' && f.payload?.card?.id === openCard.id).at(-1)
  check('the card sent to the page by its event says it too', openFrame?.payload.card.textsOpen === true, openFrame?.payload.card.textsOpen)

  // ================================================================= a stage shared by tiles: marked shared, counted once
  await turn(s1, [{ name: 'trial', args: { changes: [{ name: 'steps', what: 'steps', to: 7 }], base, make: 'picture', repeats: 1, seed: 200, from: 'caption', rating: 'public' } }])
  const sharedItem = (await trialItems(s1)).at(-1)
  const sharedCard = await session.trialCard(s1, sharedItem.trial)
  const capBase = tilesOf(sharedCard).find((t) => t.variant === 'baseline')?.writings?.find((x) => x.job === 'the caption')
  const capSteps = tilesOf(sharedCard).find((t) => t.variant === 'steps')?.writings?.find((x) => x.job === 'the caption')
  check('a caption written once for both variants: the second tile marks it shared, and the totals count it once', !!capBase && !capBase.sharedWith && capSteps?.sharedWith === 'baseline run 1' && sharedCard?.totals.writings === 1 && sharedCard?.totals.renders === 2, { capBase, capSteps, totals: sharedCard?.totals, err: sharedItem.result?.slice(0, 400) })

  // ================================================================= a video trial
  before = jobs.length
  await turn(s1, [{ name: 'trial', args: { changes: [{ name: 'slow', what: 'fps', to: 16 }], base, make: 'video', repeats: 1, seed: 500, rating: 'public' } }])
  const videoItem = (await trialItems(s1)).at(-1)
  const videoCard = await session.trialCard(s1, videoItem.trial)
  const vt = tilesOf(videoCard)
  check('a video trial\'s card: a video per tile, its render in the details', videoCard?.shows === 'video' && vt.length === 2 && vt.every((t) => t.state === 'done' && t.media?.kind === 'video' && /\.mp4$/.test(t.media.url)) && vt.every((t) => t.renders?.some((r) => r.job === 'the video' && typeof r.seconds === 'number')), { shows: videoCard?.shows, tiles: vt.map((t) => [t.id, t.state, t.media, t.renders?.map((r) => r.job)]), err: videoItem.result?.slice(0, 400) })

  // ================================================================= a kept trial added to: one card with the variants added
  before = jobs.length
  await turn(s1, [{ name: 'trial', args: { of: 'trl-001', changes: [{ name: 'model', what: 'unet', to: 'model-b' }] } }])
  const addItem = (await trialItems(s1)).at(-1)
  const addCard = await session.trialCard(s1, addItem.trial)
  check('a call that adds to a kept trial shows one card with its variants and the added one, made only for what is new', addItem.trial !== 'trl-001' && addCard?.variants.map((v) => v.name).join() === 'baseline,word,model' && tilesOf(addCard).every((t) => t.state === 'done') && jobs.length === before + 2 && tilesOf(addCard).find((t) => t.id === 'word|1')?.image === wordTile.image, { trial: addItem.trial, variants: addCard?.variants.map((v) => v.name), made: jobs.length - before, err: addItem.result?.slice(0, 400) })

  // ================================================================= a blind trial
  const s2 = (await session.createSession()).id
  await saveConfig({ ...(await loadConfig()), trialAskMinutes: 0 })
  const blindFrom = frames.length
  const blindStart = jobs.length
  let holding = true
  holdIf = (j) => holding && jobs.indexOf(j) >= blindStart + 2
  const zeta = { name: 'zeta', what: 'caption', find: 'red apple', put: 'violet plum' }
  script = withGuide(s2, [{ name: 'trial', args: { label: 'Which fruit', changes: [zeta], base, make: 'picture', repeats: 2, seed: 700, blind: true, rating: 'public' } }])
  orchestrated = 0
  await session.send(s2, 'Run it blind.', { interactive: true })
  let question: any
  for (let i = 0; i < 300 && !question; i++) {
    await sleep(50)
    question = (await session.getSession(s2)).items.find((x: any) => x.kind === 'question' && x.about === 'trial' && x.answer === undefined)
  }
  check('the question over the limit says the trial is blind, and names none of its variants', !!question && /blind trial/.test(question.question) && /shuffled and without labels/.test(question.question) && !/zeta|violet|plum/.test(question.question), question?.question)
  await session.send(s2, 'Yes')
  let running: LabTrialCard | null = null
  for (let i = 0; i < 400; i++) {
    await sleep(50)
    const items = await trialItems(s2)
    if (!items[0]?.trial) continue
    running = await session.trialCard(s2, items[0].trial)
    if (running?.state === 'running' && running.progress.done === 2 && tilesOf(running).some((t) => t.state === 'generating')) break
  }
  const blindId = (await trialItems(s2))[0]?.trial as string
  const runningView = await session.getSession(s2)
  check('while it runs the card says blind, and shows only how far it is: nameless slots, done ones first', !!running && running.state === 'running' && !!running.blind && !running.blind.revealed && running.variants.length === 1 && running.variants[0].name === '' && !running.base && tilesOf(running).map((t) => t.state).join() === 'done,done,generating,waiting' && tilesOf(running).every((t) => /^slot-\d$/.test(t.id) && !t.media && !t.image && !t.variant && !t.renders && !t.writings), running)
  const runningRow = runningView.items.find((i: any) => i.kind === 'tool' && i.name === 'trial') as any
  check('its row is sent without its call, and with no answer and no media while it runs', !!runningRow && !/zeta|violet/.test(runningRow.args) && /blind/.test(runningRow.args) && runningRow.result === undefined && !runningRow.images, runningRow && { args: runningRow.args, result: runningRow.result })
  holding = false
  await session.whenIdle(s2)
  const kept = JSON.parse(readFileSync(join(session.sessionDir(s2), `${blindId}.json`), 'utf8'))
  const blindImages: string[] = [...new Set<string>(Object.values(kept.results).map((r: any) => r.render?.image).filter(Boolean))]
  const sheetId = String(kept.answer?.sheet?.image ?? '')
  const done = (await session.trialCard(s2, blindId))!
  const doneView = await session.getSession(s2)
  const doneRow = doneView.items.find((i: any) => i.kind === 'tool' && i.name === 'trial') as any
  check('the trial made its 4 pictures and its sheet', blindImages.length === 4 && /^img-\d+$/.test(sheetId), { blindImages, sheetId })
  // everything the page was sent from the blind trial's start until now, and what it reads of the session and the card
  // the tiles' random names (and the addresses made of them) are blanked first: a random name can hold any short run of letters
  const tileNames = done.variants.flatMap((v) => v.tiles.map((t) => t.id)).filter((id) => id.length >= 8)
  const pageSent = tileNames.reduce((text, id) => text.split(id).join('<tile>'), [...frames.slice(blindFrom).map((f) => f.raw), JSON.stringify(runningView), JSON.stringify(running), JSON.stringify(doneView), JSON.stringify(done)].join('\n'))
  const fileNames = blindImages.map((id) => `${id}.png`)
  const forbidden = ['zeta', 'violet plum', 'violet', ...blindImages, sheetId, ...fileNames, '"variant"', '"run"', '"seed"', '"preview"', 'baseline']
  const leaks = forbidden.filter((x) => pageSent.includes(x))
  check('nothing the page was sent while it ran and once it was done tells its tiles apart: no variant, no change, no media id, no file, no seed, no preview', leaks.length === 0, leaks.map((x) => [x, pageSent.slice(Math.max(0, pageSent.indexOf(x) - 200), pageSent.indexOf(x) + 100)]))
  check('no picture of the trial, nor its sheet, was sent to the page, and the session view lists none of them', !frames.slice(blindFrom).some((f) => f.channel === 'lab:image' && [...blindImages, sheetId].includes(f.payload.image?.id)) && ![...blindImages, sheetId].some((id) => id in ((doneView as any).images ?? {})))
  check("its row's answer is held back, a sentence in its place", !!doneRow && doneRow.status !== 'running' && /kept off your screen/.test(String(doneRow.result)) && !/trl-|img-/.test(String(doneRow.result)), doneRow && doneRow.result)
  const doneTiles = tilesOf(done)
  check('done: the results together, shuffled, each by a random name with its picture at an address of that name, and nothing else of it', done.state === 'done' && done.variants.length === 1 && doneTiles.length === 4 && doneTiles.every((t) => /^[A-Za-z0-9_-]{8,}$/.test(t.id) && !t.id.includes('|') && t.state === 'done' && t.media?.url === `/media/trial/${s2}/${blindId}/${t.id}` && !t.image && !t.variant && !t.run && !t.renders && !t.writings && !t.why) && done.blind?.verdicts === 0 && done.blind?.of === 4, doneTiles)
  const again = (await session.trialCard(s2, blindId))!
  const keptOrder = (kept.blind.order as string[]).map((key: string) => kept.blind.tokens[key])
  check('the shuffle is kept with the trial: the same order on every read, the order of its file', tilesOf(again).map((t) => t.id).join() === doneTiles.map((t) => t.id).join() && keptOrder.join() === doneTiles.map((t) => t.id).join() && new Set(kept.blind.order).size === 4)
  const served = await session.trialMediaFile(s2, blindId, doneTiles[0].id)
  check('a tile\'s picture is served by its random name, and nothing by a name that is not one', !!served && existsSync(served) && (await session.trialMediaFile(s2, blindId, 'not-a-name')) === undefined && (await session.trialMediaFile(s2, blindId, 'baseline|1')) === undefined)
  check('the orchestrator is told the trial is blind: the owner\'s verdicts first, its own reading held', loopReads.slice(-1)[0]?.includes('This is a blind trial') && /verdicts come first/.test(loopReads.slice(-1)[0]) && /hold your own reading/.test(loopReads.slice(-1)[0]))

  // verdicts one by one: the labels stay away until the last one
  from = frames.length
  let last: LabTrialCard | null = null
  for (const [i, t] of doneTiles.entries()) {
    last = await session.trialReview(s2, blindId, t.id, { verdict: i === 0 ? 'good' : 'acceptable' })
    if (i < 3) {
      const sentSoFar = frames.slice(from).map((f) => f.raw).join('\n')
      if (last?.blind?.revealed || /zeta|violet/.test(sentSoFar) || blindImages.some((id) => sentSoFar.includes(id))) {
        check(`the labels stay away after verdict ${i + 1} of 4`, false, { revealed: last?.blind?.revealed })
        break
      }
    }
  }
  check('three verdicts leave it blind, nothing of it sent; the fourth makes 4 of 4', last?.blind?.verdicts === 4 && last.blind.of === 4)
  check('the last verdict brings the labels back: the variants by name, the tiles with their pictures and details', last?.blind?.revealed === 'verdicts' && last.variants.map((v) => v.name).join() === 'baseline,zeta' && tilesOf(last).every((t) => /^img-/.test(String(t.image)) && t.renders?.length) && !!last.base, last && { blind: last.blind, variants: last.variants.map((v) => v.name) })
  const revealedView = await session.getSession(s2)
  const revealedRow = revealedView.items.find((i: any) => i.kind === 'tool' && i.name === 'trial') as any
  check("then the row's call and answer, the pictures and the sheet are sent", /violet plum/.test(revealedRow.args) && /trl-/.test(String(revealedRow.result)) && [...blindImages, sheetId].every((id) => id in ((revealedView as any).images ?? {})) && frames.slice(from).some((f) => f.channel === 'lab:image' && blindImages.includes(f.payload.image?.id)) && frames.slice(from).some((f) => f.channel === 'lab:item' && /violet plum/.test(String(f.payload.item?.args))))
  reads = loopReads.length
  await turn(s2, [], 'There.')
  check('the orchestrator reads that the labels are back, with the verdicts as reviews', loopReads[reads]?.includes(`The labels of the blind trial ${blindId} are back`) && blindImages.every((id) => loopReads[reads].includes(id)), loopReads[reads]?.slice(-1500))

  // a second blind trial, revealed by the owner
  await saveConfig({ ...(await loadConfig()), trialAskMinutes: 100 })
  await turn(s2, [{ name: 'trial', args: { changes: [zeta], base, make: 'picture', repeats: 1, seed: 800, blind: true, rating: 'public' } }])
  const blind2 = (await trialItems(s2)).at(-1).trial as string
  const before2 = (await session.trialCard(s2, blind2))!
  const revealed2 = (await session.trialReveal(s2, blind2))!
  check('Reveal gives the labels back without a verdict', !before2.blind?.revealed && before2.variants[0].name === '' && revealed2.blind?.revealed === 'owner' && revealed2.variants.map((v) => v.name).join() === 'baseline,zeta')
  check('Reveal on a trial that is not blind is refused in words', /That trial is not blind/.test(await refusal(session.trialReveal(s1, 'trl-001'))))

  // ================================================================= the audit API's answer for a card
  const auditBase = async (name: string, ...args: unknown[]): Promise<unknown> => {
    if (name === 'lab:trialCard') return session.trialCard(String(args[0]), args[1])
    if (name === 'lab:get') return session.getSession(String(args[0]))
    throw new Error(`not in this test: ${name}`)
  }
  const help = await audit.call('help', [], 0, auditBase as never)
  check('the audit API lists the card among its reads', 'lab:trialCard' in ((help.result as any).reads ?? {}))
  let a = await audit.call('lab:trialCard', [s1, 'trl-001'], 0, auditBase as never)
  let ac = a.result as any
  check('not rated yet: the label and the plan\'s words are withheld; the ids, counts, times and tags arrive', ac.id === 'trl-001' && ac.label?.withheld === 'unrated' && ac.tested?.withheld === 'unrated' && ac.totals.renders === 4 && typeof ac.totals.renderSeconds === 'number' && ac.progress.of === 4 && ac.variants[1].tiles[0].image?.startsWith('img-') && ac.variants[1].tiles[0].media.rating === 'public' && typeof ac.variants[1].tiles[0].renders[0].peakVramGB === 'number' && a.screen.withheld.unrated > 0, { id: ac.id, totals: ac.totals, progress: ac.progress, tile: ac.variants?.[1]?.tiles?.[0], screen: a.screen })
  decisionsOpen = true
  a = await audit.call('lab:trialCard', [s1, 'trl-001'], 20, auditBase as never)
  ac = a.result as any
  check('rated safe: the label, what is tested and the change arrive', ac.label === 'Pear or apple' && /2 variants/.test(ac.tested) && /green pear/.test(ac.variants[1].changes[0].after) && a.screen.withheld.unrated === 0, { label: ac.label, screen: a.screen })
  a = await audit.call('lab:trialCard', [s1, textItem.trial], 20, auditBase as never)
  const auditTexts = (a.result as any).variants.flatMap((v: any) => v.tiles).map((t: any) => t.text)
  check('a text rated adult is withheld, the safe ones arrive', auditTexts.some((t: any) => t?.withheld === 'private') && auditTexts.some((t: any) => typeof t === 'string' && /Caption written anew/.test(t)) && a.screen.withheld.private > 0, { texts: auditTexts, screen: a.screen })
  a = await audit.call('lab:trialCard', [s2, blind2], 20, auditBase as never)
  check('a revealed blind trial is read through the audit API like any other', (a.result as any).blind?.revealed === 'owner' && (a.result as any).variants.length === 2)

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
