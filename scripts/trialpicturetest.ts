/**
 * A check of the lab's trial tool, slice 2 (docs/trial-tool.md): pictures. A turn's picture made again
 * in variants (a word of its caption, a render setting), a prompt on its own as a base, the render line
 * (one job at a time, each model loaded once), the sheet, the difference from the baseline, the
 * estimate and the owner's yes before a long trial, the render budget, a stop with what was finished,
 * time in sections and the memory peaks. On a scratch data folder with made-up text models and a
 * made-up ComfyUI that renders a small picture of its own for each job (its colour from the prompt, the
 * model and the steps, its pattern from the seed), keeps every graph in the order it was given, says
 * how far it is over a websocket, and counts how many jobs it holds at once. The pictures are made with
 * a made-up picture workflow (scripts/picturefixtures.ts); blocking is no change a trial takes any more,
 * and picture_workflow "built-in" or empty is refused.
 * Run: SCENECHAT_DATA=<an empty scratch folder> node --import tsx scripts/trialpicturetest.ts
 * (the made-up services listen on free ports of their own; nothing else is called)
 */
import { createServer, type Server } from 'node:http'
import { NEGATIVE_FLOOR } from '../src/server/floors'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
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

// ---- a made-up ComfyUI
type Graph = Record<string, { class_type: string; inputs: Record<string, any> }>
interface Job {
  id: string
  graph: Graph
  at: number
  done?: boolean
  cancelled?: boolean
}
const jobs: Job[] = []
let holding = 0
let mostHeld = 0
/** Jobs that never finish until they are taken out (for the stop). */
let slow = false
let frees = 0
let freed = false
let encode: (w: number, h: number, rgb: Uint8Array) => Buffer = () => Buffer.alloc(0)
const sockets = new Set<Socket>()
const wsSend = (msg: unknown): void => {
  const p = Buffer.from(JSON.stringify(msg))
  const head = p.length < 126 ? Buffer.from([0x81, p.length]) : Buffer.from([0x81, 126, p.length >> 8, p.length & 255])
  for (const s of sockets) s.write(Buffer.concat([head, p]))
}
const promptOf = (g: Graph): string => String(Object.values(g).find((n) => n.class_type === 'CLIPTextEncode' && n.inputs.clip)?.inputs.text ?? '')
const samplerOf = (g: Graph): Record<string, any> => Object.values(g).find((n) => n.class_type === 'KSampler')?.inputs ?? {}
const unetOf = (g: Graph): string => String(Object.values(g).find((n) => n.class_type === 'UNETLoader')?.inputs.unet_name ?? '')
const lorasOf = (g: Graph): string[] => Object.values(g).filter((n) => n.class_type === 'LoraLoaderModelOnly').map((n) => `${n.inputs.lora_name}@${n.inputs.strength_model}`)
const sizeOf = (g: Graph): [number, number] => {
  const l = Object.values(g).find((n) => n.class_type === 'EmptyFlux2LatentImage' || n.class_type === 'EmptyLatentImage')?.inputs ?? {}
  return [Number(l.width), Number(l.height)]
}
/** The picture of a job: a small one, its colour from what it shows and how, its pattern from its seed. */
function pictureOf(g: Graph): Buffer {
  const [w, h] = sizeOf(g)
  const [pw, ph] = [Math.max(4, Math.round(w / 16)), Math.max(4, Math.round(h / 16))]
  const k = samplerOf(g)
  const colour = createHash('sha1').update(JSON.stringify([promptOf(g), unetOf(g), lorasOf(g), k.steps, k.cfg, k.sampler_name])).digest()
  const seed = Number(k.seed) || 0
  const rgb = new Uint8Array(pw * ph * 3)
  for (let y = 0; y < ph; y++)
    for (let x = 0; x < pw; x++)
      for (let c = 0; c < 3; c++) rgb[(y * pw + x) * 3 + c] = (colour[c] + ((x * 7 + y * 13 + seed * 5 + c) % 24)) & 255
  return encode(pw, ph, rgb)
}
const comfy = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const json = (v: unknown, status = 200): void => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(v))
  }
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    if (url.pathname === '/system_stats') {
      // RAM and the graphics card's memory as a job would use them: more while a job is held, less after a release
      const ram = (8 + (holding ? 6 : 0) + Math.random()) * GB
      const vram = (freed ? 0.5 : holding ? 9 : 5) * GB
      return json({ system: { argv: [], ram_total: 32 * GB, ram_free: 32 * GB - ram }, devices: [{ name: 'test', vram_total: 16 * GB, vram_free: 16 * GB - vram }] })
    }
    if (url.pathname === '/queue' && req.method === 'POST') {
      const del = (JSON.parse(body || '{}') as { delete?: string[] }).delete ?? []
      for (const j of jobs) if (del.includes(j.id) && !j.done && !j.cancelled) {
        j.cancelled = true
        holding--
      }
      return json({})
    }
    if (url.pathname === '/queue') return json({ queue_running: jobs.filter((j) => !j.done && !j.cancelled).map((j) => [0, j.id]), queue_pending: [] })
    if (url.pathname === '/interrupt') return json({})
    if (url.pathname === '/free' && req.method === 'POST') {
      frees++
      freed = true
      return json({})
    }
    if (url.pathname.startsWith('/object_info/')) {
      const node = url.pathname.split('/')[2]
      const lists: Record<string, Record<string, unknown>> = {
        UNETLoader: { unet_name: [['model-a.safetensors', 'model-b.safetensors'], {}] },
        CLIPLoader: { clip_name: [['clip.safetensors'], {}] },
        VAELoader: { vae_name: [['vae.safetensors'], {}] },
        KSampler: { sampler_name: [['euler', 'res_multistep'], {}], scheduler: [['simple', 'normal'], {}] },
        LoraLoaderModelOnly: { lora_name: [['detail.safetensors'], {}] }
      }
      return json(lists[node] ? { [node]: { input: { required: lists[node] } } } : {})
    }
    if (url.pathname === '/internal/logs/raw') return json({ entries: [] })
    if (url.pathname === '/prompt' && req.method === 'POST') {
      const graph = (JSON.parse(body) as { prompt: Graph }).prompt
      const id = `p${jobs.length + 1}`
      holding++
      mostHeld = Math.max(mostHeld, holding)
      freed = false
      jobs.push({ id, graph, at: Date.now() })
      // how far it is, as ComfyUI says it: taken from the queue, the sampler starts, its first step a little later
      setTimeout(() => {
        wsSend({ type: 'execution_start', data: { prompt_id: id } })
        wsSend({ type: 'executing', data: { node: '7', prompt_id: id } })
      }, 20)
      setTimeout(() => wsSend({ type: 'progress', data: { value: 1, max: 4, node: '7', prompt_id: id } }), 200)
      return json({ prompt_id: id })
    }
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.split('/')[2]
      const j = jobs.find((x) => x.id === id)
      if (!j || j.cancelled || slow || Date.now() - j.at < 400) return json({})
      if (!j.done) {
        j.done = true
        holding--
      }
      return json({ [id]: { status: { completed: true, status_str: 'success' }, outputs: { '9': { images: [{ filename: `${id}.png`, subfolder: '', type: 'temp' }] } } } })
    }
    if (url.pathname === '/view') {
      const j = jobs.find((x) => `${x.id}.png` === url.searchParams.get('filename'))
      if (!j) return json({}, 404)
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(pictureOf(j.graph))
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

// ---- text models that do the job they are asked for and say so; an orchestrator that makes the calls of its script
interface Asked {
  job: string
  model: string
  read: string
}
let asked: Asked[] = []
let script: { name: string; args: Record<string, unknown> }[] = []
let orchestrated = 0
const MODELS = ['fake/set-writer', 'fake/set-director', 'fake/set-caption', 'fake/loop']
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
      const next = script[orchestrated++]
      return next ? say('', [{ index: 0, id: `call_${orchestrated}`, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.args) } }]) : say('Done.')
    }
    const system = sent.messages.filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
    const job = JOBS.find(([re]) => re.test(system))?.[1] ?? 'other'
    const read = JSON.stringify(sent.messages)
    asked.push({ job, model: sent.model, read })
    if (job === 'motion') return say(`Motion number ${asked.filter((a) => a.job === 'motion').length} by ${sent.model}: the apple rolls to the cup.`)
    if (job === 'video direction') return say(JSON.stringify({ motion: 'The apple rolls to the cup.', shots: 'take' }))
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
      else out[p.slice(dir.length)] = createHash('sha256').update(readFileSync(p)).digest('hex')
    }
  }
  if (existsSync(dir)) walk(dir)
  return out
}

const CAPTION = 'A red apple on a wooden table beside a white cup.'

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

  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(await import('../src/server/pictures'))
  await store.saveSettings({
    comfy: { ...first.comfy, url: `http://127.0.0.1:${comfyPort}`, ...fixtureComfy(), unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors', useReference: false, loras: [], livePreview: false },
    openrouter: { ...first.openrouter, writerModel: 'fake/set-writer', directorModel: 'fake/set-director', imagePromptModel: 'fake/set-caption' }
  })
  // a video workflow, so that a motion prompt has something to be written for
  const graph = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: 'model-alpha.safetensors' } },
    '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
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
  // the models folder of the lab: the diffusion models are there, the add-on is not
  const modelsDir = join(process.env.SCENECHAT_DATA!, 'models')
  mkdirSync(join(modelsDir, 'diffusion_models'), { recursive: true })
  writeFileSync(join(modelsDir, 'diffusion_models', 'model-a.safetensors'), Buffer.alloc(2048))
  writeFileSync(join(modelsDir, 'diffusion_models', 'model-b.safetensors'), Buffer.alloc(4096))
  await saveConfig({ ...(await loadConfig()), modelsDir })
  await store.getSettings()
  // the library's first read gives it its starter kinds of shot (rulesets.ts): read once here, so that is not counted as a trial's write
  ;(await import('../src/server/rulesets')).library()
  // rule isolation: a caption block is tried as the picture pack's own text, so the pack is made here, before the library is counted
  const packsMod = await import('../src/server/packs')
  packsMod.ensurePictures('test')
  const picPack = packsMod.ofPicture(await store.getSettings())!.id
  const libraryBefore = filesOf(store.libraryDir())
  const settingsBefore = JSON.stringify(await store.getSettings())

  // the run a tool call is made in: the owner's answer to a question, and what is shown to the orchestrator, as the test says
  let controller = new AbortController()
  let answer: string | undefined = 'Yes'
  const questions: string[] = []
  const shown: string[][] = []
  const images = new Map()
  const makeRun = async (o: { maxRenders?: number; askMinutes?: number; release?: boolean; confirm?: boolean } = {}): Promise<Run> => {
    controller = new AbortController()
    const config = { ...(await loadConfig()), maxRenders: o.maxRenders ?? 200, trialAskMinutes: o.askMinutes ?? 100, trialRelease: !!o.release }
    return {
      id: 'test-run',
      dir: join(process.env.SCENECHAT_DATA!, 'lab-run'),
      config,
      model: 'test',
      signal: controller.signal,
      images,
      renders: 0,
      seesImages: true,
      attach: (ids: string[]) => {
        shown.push(ids)
        return { shown: ids, left: [], room: 5, limit: 5 }
      },
      confirm:
        o.confirm === false
          ? undefined
          : async (q: string) => {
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
  const trials = (): string[] => readdirSync(run.dir).filter((n) => /^trl-/.test(n)).sort()
  const base = { chat: chat.id, message: 'turn0001' }
  const rowsOf = (r: Record<string, any>, variant: string): any[] => (r.rows ?? []).filter((x: any) => x.variant === variant)
  const since = (n: number): Job[] => jobs.slice(n)
  const word = { name: 'word', what: 'caption', find: 'red apple', put: 'green pear' }

  // ---- calls that lost an argument or name what cannot be: refused in words before anything is spent
  const lost: [string, Record<string, unknown>, RegExp][] = [
    ['a prompt base with its prompt left out (empty)', { changes: [{ name: 's', what: 'steps', to: 7 }], base: { prompt: '' }, make: 'picture' }, /its prompt arrived empty/],
    ['a prompt base with make caption', { changes: [{ name: 's', what: 'steps', to: 7 }], base: { prompt: 'a vase' }, make: 'caption' }, /a prompt on its own has no reply/],
    ['a prompt base with a change of the writer', { changes: [{ name: 'w', what: 'writer', to: 'fake/set-director' }], base: { prompt: 'a vase' }, make: 'picture' }, /a prompt on its own has none of that/],
    ['blocking, which is no longer a change', { changes: [{ name: 'b', what: 'blocking', to: 'new' }], base, make: 'picture' }, /blocking/],
    ['picture_workflow "built-in", which is no graph', { changes: [{ name: 'w', what: 'picture_workflow', to: 'built-in' }], base, make: 'picture' }, /no saved workflow and no adopted picture workflow named "built-in"/],
    ['an empty picture_workflow', { changes: [{ name: 'w', what: 'picture_workflow', to: '' }], base, make: 'picture' }, /picture_workflow is empty|without to/],
    ['a saved workflow as the base', { changes: [{ name: 's', what: 'steps', to: 7 }], base: { workflow: 'wf-a', values: {} }, make: 'picture' }, /saved workflow/],
    ['a diffusion model ComfyUI does not have', { changes: [{ name: 'm', what: 'unet', to: 'model-z' }], base, make: 'picture' }, /no diffusion model \(unet\) named "model-z"/],
    ['steps that are no number', { changes: [{ name: 's', what: 'steps', to: 'many' }], base, make: 'picture' }, /whole number from 1 to 200/],
    ['a LoRA ComfyUI does not have', { changes: [{ name: 'l', what: 'loras', to: [{ name: 'nothing.safetensors', strength: 1 }] }], base, make: 'picture' }, /no LoRA named/],
    ['a render setting without to', { changes: [{ name: 's', what: 'steps' }], base, make: 'picture' }, /without to or values/],
    ['the model the picture has already', { changes: [{ name: 'm', what: 'unet', to: 'model-a.safetensors' }], base, make: 'picture' }, /what the turn has already/],
    ['the aspect the picture has already', { changes: [{ name: 'a', what: 'aspect', to: 'square' }], base, make: 'picture' }, /what the turn has already/],
    ['references same, which is what the turn has', { changes: [{ name: 'r', what: 'references', to: 'none' }], base, make: 'picture' }, /would be made exactly as the baseline|what the turn has already|changes nothing/],
    ['a negative prompt that is the one it has', { changes: [{ name: 'n', what: 'negative', text: 'blurry' }], base, make: 'picture' }, /changes nothing/],
    ['a placeholder of a saved workflow on a turn', { changes: [{ name: 'v', what: 'value:prompt', to: 'x' }], base, make: 'video' }, /a placeholder of a saved workflow, and the base is not one/]
  ]
  for (const [what, args, says] of lost) {
    const before = jobs.length
    const r = await call('trial', args)
    const t = refused(r)
    check(`refused in words: ${what}`, says.test(t) && /NOTHING WAS MADE/.test(t) && /refused the same way/.test(t) && /The call came with/.test(t) && asked.length === 0 && jobs.length === before && trials().length === 0, t || r)
  }

  // ---- planOnly: what it would take, and nothing made
  let r = await call('trial', { changes: [word], base, make: 'picture', repeats: 2, planOnly: true })
  check('planOnly answers with the renders, the text calls and the expected minutes of the graphics card, and makes nothing', r.plan?.renders === 4 && r.plan?.writings === 0 && r.plan?.expected?.renders === 4 && r.plan?.expected?.textCalls === 0 && typeof r.plan?.expected?.graphicsCardMinutes === 'number' && /no: within/.test(String(r.plan?.expected?.asksTheOwner)) && jobs.length === 0 && trials().length === 0, r.plan ?? refused(r))

  // ---- the owner's example: one word of the caption, the picture made again per run on paired seeds, nothing written
  r = await call('trial', { changes: [word], base, make: 'picture', repeats: 2, seed: 100, rating: 'public' })
  const example = r
  check('the trial ran and was kept', r.trial === 'trl-001' && !r.threw && !r.error, r.threw ?? r.error ?? r)
  check('four renders (baseline and word, two runs each), and no text model was asked: nothing was written', jobs.length === 4 && asked.length === 0 && r.total?.renders === 4 && r.total?.writings === 0, { jobs: jobs.length, asked: asked.map((a) => a.job) })
  const seeds = jobs.map((j) => samplerOf(j.graph).seed)
  check('runs pair up on seeds: run 1 of both on 100, run 2 on 101', JSON.stringify(seeds.slice().sort()) === '[100,100,101,101]' && rowsOf(r, 'baseline').map((x) => x.picture?.seed).join() === '100,101' && rowsOf(r, 'word').map((x) => x.picture?.seed).join() === '100,101', { seeds, rows: r.rows?.map((x: any) => [x.variant, x.picture?.seed]) })
  check("the word's renders have the new words in their prompt, the baseline's the caption on record", jobs.filter((j) => /green pear/.test(promptOf(j.graph))).length === 2 && jobs.filter((j) => /red apple on a wooden/.test(promptOf(j.graph))).length === 2, jobs.map((j) => promptOf(j.graph).slice(0, 80)))
  check('the prompts are the captions themselves: no layout is laid over them', jobs.every((j) => !/^\{/.test(promptOf(j.graph))), jobs.map((j) => promptOf(j.graph).slice(0, 40)))
  check('the model, the negative prompt and the size are the picture on record\'s', jobs.every((j) => unetOf(j.graph) === 'model-a.safetensors' && sizeOf(j.graph).join() === '512,512'), jobs.map((j) => [unetOf(j.graph), sizeOf(j.graph)]))
  check('ComfyUI held one job at a time', mostHeld === 1, mostHeld)
  const ids = r.rows?.map((x: any) => x.picture?.image)
  check('each row names its picture, a session image numbered in order', ids?.every((x: any) => /^img-\d{3}$/.test(x)) && new Set(ids).size === 4, ids)
  check('each picture is kept with a turn the replay tools and chat_video take (trn- with its picture)', /^trn-\d+$/.test(String(rowsOf(r, 'word')[0]?.made?.picture?.id)) && JSON.parse(readFileSync(join(run.dir, `${rowsOf(r, 'word')[0]?.made?.picture?.id}.json`), 'utf8')).picture === rowsOf(r, 'word')[0]?.picture?.image, rowsOf(r, 'word')[0]?.made)
  const sheet = r.sheet?.image
  check('the pictures come back as one sheet, shown once, and the pictures one by one are not shown', /^img-\d{3}$/.test(String(sheet)) && shown.length === 1 && JSON.stringify(shown[0]) === JSON.stringify([sheet]) && /follows these results/.test(String(r.sheet?.what)), { sheet: r.sheet, shown })
  const sheetInfo = JSON.parse(readFileSync(join(run.dir, `${sheet}.json`), 'utf8'))
  const sheetPixels = decodePng(readFileSync(join(run.dir, `${sheet}.png`)))
  check('the sheet has a labelled tile per variant and run (a row per variant, a column per run)', sheetInfo.tiles?.length === 4 && /^baseline run 1 img-/.test(sheetInfo.tiles[0]) && /^word run 2 img-/.test(sheetInfo.tiles[3]) && sheetPixels.width > 100 && sheetPixels.height > 100, { tiles: sheetInfo.tiles, w: sheetPixels.width, h: sheetPixels.height })
  const wordPic = rowsOf(r, 'word')[0]?.picture
  check('each row of a variant has its difference from the baseline\'s picture of the same run, as compare_images measures it', typeof wordPic?.differsFromTheBaseline?.meanAbs === 'number' && wordPic.differsFromTheBaseline.meanAbs > 0 && typeof wordPic.differsFromTheBaseline.verdict === 'string' && !rowsOf(r, 'baseline')[0]?.picture?.differsFromTheBaseline, wordPic)
  check('measured sets the difference from the baseline against how far pictures move from seed to seed', r.measured?.pictures?.variants?.find((v: any) => v.variant === 'word')?.differsFromTheBaselineRunByRun > 0 && typeof r.measured?.pictures?.variants?.[0]?.runsDifferAmongThemselves === 'number' && /compare_images/.test(r.measured?.pictures?.how), r.measured)
  check('time is in sections (load and run) and the memory peaks are there', [wordPic?.seconds, wordPic?.loadSeconds, wordPic?.runSeconds, wordPic?.peakRamGB, wordPic?.peakVramGB].every((x) => typeof x === 'number') && wordPic.peakVramGB >= 9 && wordPic.loadSeconds < wordPic.seconds, wordPic)
  const keptTrial = JSON.parse(readFileSync(join(run.dir, 'trl-001.json'), 'utf8'))
  const rendered = Object.values(keptTrial.results).find((x: any) => x.render && !x.render.sameAs) as any
  check('the kept trial holds each render with its facts for the card: group, files read with their sizes, the settings it ran with', rendered?.render?.group?.includes('model-a.safetensors') && rendered.render.files?.some((f: any) => f.kind === 'diffusion_model' && f.GB === 0) && rendered.render.files?.some((f: any) => f.kind === 'vae' && f.GB === undefined) && typeof rendered.render.steps === 'number' && !('boxes' in rendered.render), rendered?.render)
  check('the renders count against the turn\'s budget when the trial has ended', run.renders === 4 && r.total?.rendersLeftThisTurn === 196, { renders: run.renders, total: r.total })

  // ---- a job this session rendered already is not rendered again
  let before = jobs.length
  r = await call('trial', { changes: [word], base, make: 'picture', repeats: 1, seed: 100 })
  check('a trial whose jobs were rendered already renders nothing: its rows name those pictures', jobs.length === before && rowsOf(r, 'baseline')[0]?.picture?.image === rowsOf(example, 'baseline')[0]?.picture?.image && /nothing was rendered/.test(String(rowsOf(r, 'word')[0]?.picture?.sameAs)) && r.total?.renders === 0, { jobs: jobs.length - before, rows: r.rows?.map((x: any) => x.picture) })

  // ---- the four-way grid: a word of the caption, and another diffusion model; each model loaded once, release measured
  run = await makeRun({ release: true })
  before = jobs.length
  const freesBefore = frees
  r = await call('trial', { changes: [word, { name: 'model', what: 'unet', to: 'model-b' }], variants: ['model', 'word', 'word+model'], base, make: 'picture', repeats: 2, seed: 300 })
  const grid = since(before)
  check('the grid made 8 renders and wrote nothing', grid.length === 8 && asked.length === 0 && r.total?.renders === 8, { renders: grid.length, asked: asked.map((a) => a.job), err: refused(r) })
  check('renders were grouped by what they load: every render of model-a, then every render of model-b (one switch)', grid.map((j) => unetOf(j.graph)).join() === 'model-a.safetensors,model-a.safetensors,model-a.safetensors,model-a.safetensors,model-b.safetensors,model-b.safetensors,model-b.safetensors,model-b.safetensors', grid.map((j) => unetOf(j.graph)))
  check('within a group in the plan\'s order: baseline before word, run 1 before run 2', grid.slice(0, 4).map((j) => `${/green pear/.test(promptOf(j.graph)) ? 'word' : 'baseline'}:${samplerOf(j.graph).seed}`).join() === 'baseline:300,baseline:301,word:300,word:301', grid.slice(0, 4).map((j) => [promptOf(j.graph).slice(0, 40), samplerOf(j.graph).seed]))
  check('ComfyUI still held one job at a time', mostHeld === 1, mostHeld)
  check('with release on, ComfyUI was asked to let go after each group, and the time is on the group\'s last render', frees - freesBefore === 2 && typeof rowsOf(r, 'word')[1]?.picture?.releaseSeconds === 'number' && typeof rowsOf(r, 'word+model')[1]?.picture?.releaseSeconds === 'number' && rowsOf(r, 'baseline')[0]?.picture?.releaseSeconds === undefined, { frees: frees - freesBefore, rows: r.rows?.map((x: any) => [x.variant, x.run, x.picture?.releaseSeconds]) })
  check('the grid\'s sheet has 8 tiles, and the plan names the four variants', JSON.parse(readFileSync(join(run.dir, `${r.sheet?.image}.json`), 'utf8')).tiles.length === 8 && JSON.stringify(r.plan?.variants?.map((v: any) => v.variant)) === '["baseline","model","word","word+model"]', r.plan?.variants)

  // ---- a written text after a rendered stage stays as the baseline has it
  run = await makeRun()
  r = await call('trial', { changes: [word], base, make: 'motion_prompt', repeats: 2, seed: 500 })
  check('make motion_prompt after a changed caption: the pictures are rendered, the motion prompt is written for the baseline only', asked.filter((a) => a.job === 'motion').length === 2 && rowsOf(r, 'word').every((x) => /the same as baseline run \d/.test(String(x.motion_prompt))) && rowsOf(r, 'word').every((x) => (x.keptTexts ?? []).some((t: string) => /motion prompt: kept word for word/.test(t))), { asked: asked.map((a) => a.job), rows: r.rows?.map((x: any) => [x.variant, x.motion_prompt, x.keptTexts]) })
  const lookedAt = asked.filter((a) => a.job === 'video direction')
  check("the baseline's video was directed looking at its own new picture (the trial's render, not the picture on record)", lookedAt.length === 2 && lookedAt.every((a) => /data:image\/png;base64/.test(a.read)) && !lookedAt.some((a) => a.read.includes(readFileSync(join(store.chatDir(chat.id), 'i1.png')).toString('base64'))) && rowsOf(r, 'baseline').every((x) => /^img-/.test(String(x.picture?.image))), lookedAt.map((a) => a.read.slice(0, 200)))
  r = await call('trial', { changes: [word], base, make: 'motion_prompt', repeats: 2, seed: 500, rewrite: ['motion_prompt'] })
  check('rewrite motion_prompt: each variant writes its own, for its own picture', asked.filter((a) => a.job === 'motion').length === 4 && asked.filter((a) => a.job === 'video direction').length === 4 && rowsOf(r, 'word').every((x) => /Motion number/.test(String(x.motion_prompt))), { asked: asked.map((a) => a.job), rows: r.rows?.map((x: any) => [x.variant, x.motion_prompt]) })

  // ---- render settings: steps, size; a prompt on its own
  before = jobs.length
  r = await call('trial', { changes: [{ name: 'steps', what: 'steps', values: [7, 40] }, { name: 'wide', what: 'aspect', to: 'landscape' }], base, make: 'picture', repeats: 1, seed: 800 })
  const settingsJobs = since(before)
  check('a sweep of steps and another aspect: a render each, with its steps and its size', settingsJobs.length === 4 && settingsJobs.some((j) => samplerOf(j.graph).steps === 7) && settingsJobs.some((j) => samplerOf(j.graph).steps === 40) && settingsJobs.some((j) => sizeOf(j.graph)[0] > sizeOf(j.graph)[1]), settingsJobs.map((j) => [samplerOf(j.graph).steps, sizeOf(j.graph)]))
  check('a picture of another size is measured against the baseline at one small size, and says so', /differ in size/.test(String(rowsOf(r, 'wide')[0]?.picture?.differsFromTheBaseline?.comparedAt)), rowsOf(r, 'wide')[0]?.picture)
  before = jobs.length
  r = await call('trial', { changes: [{ name: 'green', what: 'prompt', find: 'blue', put: 'green' }, { name: 'steps', what: 'steps', to: 12 }, { name: 'neg', what: 'negative', text: 'grainy' }], base: { prompt: 'A blue vase on a shelf.', aspect: 'square' }, make: 'picture', repeats: 1, seed: 900 })
  const promptJobs = since(before)
  check('a prompt on its own: the baseline and each change rendered on the app\'s picture workflow, nothing written', promptJobs.length === 4 && asked.length === 0 && promptJobs.some((j) => promptOf(j.graph) === 'A green vase on a shelf.') && promptJobs.filter((j) => promptOf(j.graph) === 'A blue vase on a shelf.').length === 3 && promptJobs.some((j) => samplerOf(j.graph).steps === 12) && /a prompt on its own/.test(String(r.plan?.base)), { jobs: promptJobs.map((j) => [promptOf(j.graph), samplerOf(j.graph).steps]), err: refused(r) })
  check('its negative prompt is a text a change can replace', promptJobs.some((j) => Object.values(j.graph).some((n) => n.class_type === 'CLIPTextEncode' && n.inputs.text === `grainy, ${NEGATIVE_FLOOR}`)), promptJobs.map((j) => Object.values(j.graph).filter((n) => n.class_type === 'CLIPTextEncode').map((n) => n.inputs.text)))
  r = await call('trial_options', { base: { prompt: 'A blue vase.' } })
  check('trial_options of a prompt says what it can change, with the render values in force', /prompt on its own/.test(String(r.base)) && r.picture?.unet === 'model-a.safetensors' && typeof r.picture?.steps === 'number', r)
  r = await call('trial_options', { base, make: 'picture' })
  check('trial_options of a turn shows the picture\'s render values, and no blocking stage', r.picture?.unet === 'model-a.safetensors' && r.picture?.width === 512 && !(r.stages ?? []).some((s: any) => s.stage === 'blocking') && (r.stages ?? []).some((s: any) => s.stage === 'picture'), r.picture ?? r)

  // ---- the owner's yes before a trial over the limit
  run = await makeRun({ askMinutes: 0 })
  answer = 'No'
  before = jobs.length
  r = await call('trial', { changes: [word], base, make: 'picture', repeats: 1, seed: 1000 })
  check('over the limit the owner is asked, in plain words with what it renders and for how long', questions.length === 1 && /renders 2 pictures/.test(questions[0]) && /minutes of the graphics card/.test(questions[0]) && /Run it\?/.test(questions[0]), questions)
  check('a no makes nothing and says so', /NOTHING WAS MADE/.test(String(r.notMade)) && r.ownerSaid === 'No' && jobs.length === before && !trials().some((t) => JSON.parse(readFileSync(join(run.dir, t), 'utf8')).call?.seed === 1000), r)
  answer = 'Only the first run, please.'
  r = await call('trial', { changes: [word], base, make: 'picture', repeats: 1, seed: 1000 })
  check('an answer in words is not a yes: nothing is made, and the words go back to the orchestrator', /NOTHING WAS MADE/.test(String(r.notMade)) && r.ownerSaid === 'Only the first run, please.' && /answered in words/.test(String(r.notMade)) && jobs.length === before, r)
  answer = 'Yes'
  r = await call('trial', { changes: [word], base, make: 'picture', repeats: 1, seed: 1000 })
  check('a yes runs it', jobs.length === before + 2 && /^trl-/.test(String(r.trial)) && questions.length === 3, { made: jobs.length - before, r: refused(r) || r.trial })
  run = await makeRun({ askMinutes: 0, confirm: false })
  before = jobs.length
  r = await call('trial', { changes: [word], base, make: 'picture', repeats: 1, seed: 1100 })
  check('with no one to ask (the command line) a trial over the limit is refused in words', /no one can be asked/.test(refused(r)) && /NOTHING WAS MADE/.test(refused(r)) && jobs.length === before, refused(r) || r)
  r = await call('trial', { changes: [{ name: 'rule', what: `rule:caption.extra@${picPack}`, text: '- Name the table.' }], base, make: 'caption', repeats: 1 })
  check('a trial that renders nothing is never asked about', !r.threw && /^trl-/.test(String(r.trial)) && questions.length === 3, refused(r) || r.trial)

  // ---- a stop: the job in hand is taken out, what was finished stays, and the same call goes on from it
  run = await makeRun()
  before = jobs.length
  const stopCall = { changes: [word], base, make: 'picture', repeats: 2, seed: 1200 }
  const going = call('trial', stopCall)
  // the first render finishes; the second is held until the stop
  while (jobs.length < before + 1) await sleep(20)
  while (!jobs[before].done) await sleep(20)
  slow = true
  while (jobs.length < before + 2) await sleep(20)
  await sleep(300)
  controller.abort()
  r = await going
  slow = false
  check('a stop ends the trial with the table so far, marked stopped', /stopped this trial/.test(String(r.stopped)) && r.rows?.filter((x: any) => /^img-/.test(String(x.picture?.image))).length === 1 && r.rows?.some((x: any) => /not made: the trial was stopped/.test(String(x.picture)) || /Stopped|Cancelled/.test(String(x.failed))), { stopped: r.stopped, rows: r.rows?.map((x: any) => [x.variant, x.run, x.picture, x.failed]), err: refused(r) })
  check('the job in hand was taken out of ComfyUI, and nothing more was sent to it', jobs[before + 1]?.cancelled === true && jobs.length === before + 2, jobs.slice(before).map((j) => [j.id, j.done, j.cancelled]))
  const stoppedId = String(r.trial)
  check('the stopped trial is kept with what was finished', JSON.parse(readFileSync(join(run.dir, `${stoppedId}.json`), 'utf8')).stopped === true, stoppedId)
  run = await makeRun()
  const goneOnFrom = jobs.length
  r = await call('trial', stopCall)
  check('the same call again goes on from the stopped trial: only the three pictures it lacks are rendered', jobs.length === goneOnFrom + 3 && new RegExp(stoppedId).test(String(r.builtOn)) && r.rows?.every((x: any) => /^img-/.test(String(x.picture?.image))) && !r.stopped, { made: jobs.length - goneOnFrom, builtOn: r.builtOn, rows: r.rows?.map((x: any) => x.picture?.image) })

  // ---- nothing of the owner's changed
  check('the library, the chat folder among it, is byte for byte what it was', JSON.stringify(filesOf(store.libraryDir())) === JSON.stringify(libraryBefore), (() => {
    const now = filesOf(store.libraryDir())
    return Object.keys({ ...now, ...libraryBefore }).filter((k) => now[k] !== libraryBefore[k])
  })())
  check('the settings are what they were', JSON.stringify(await store.getSettings()) === settingsBefore)
  check('ComfyUI held one job at a time through every trial', mostHeld === 1, mostHeld)

  // ---- through the session loop: the owner is asked in the lab view, the trial runs past the render budget, and the turn renders no more after it
  await saveConfig({ ...(await loadConfig()), orchestratorModel: 'fake/loop', toolList: 'short', maxRenders: 3, trialAskMinutes: 0 })
  const s = await session.createSession()
  const trialArgs = { changes: [word], base, make: 'picture', repeats: 2, seed: 1300, rating: 'public' }
  const renderArgs = { prompt: 'A plain test card.', rating: 'public' }
  script = [
    { name: 'trial', args: trialArgs },
    { name: 'trial', args: trialArgs },
    { name: 'render', args: renderArgs },
    { name: 'render', args: renderArgs }
  ]
  orchestrated = 0
  before = jobs.length
  await session.send(s.id, 'Try a word of the caption.', { interactive: true })
  // the question stands in the lab view while the call waits
  let question: any
  for (let i = 0; i < 300 && !question; i++) {
    await sleep(50)
    question = (await session.getSession(s.id)).items.find((x: any) => x.kind === 'question' && x.about === 'trial' && x.answer === undefined)
  }
  check('the trial over the limit stands as a question in the lab view, and nothing is rendered while it waits', !!question && question.confirm === true && /Run it\?/.test(question.question) && jobs.length === before, question)
  await session.send(s.id, 'Yes')
  await session.whenIdle(s.id)
  const items = (await session.getSession(s.id)).items as unknown as { kind: string; name?: string; status?: string; result?: string; answer?: string; about?: string }[]
  const tools = items.filter((i) => i.kind === 'tool')
  check('the owner\'s yes answered the question, and the trial made its 4 renders though the budget is 3', items.find((i) => i.kind === 'question' && i.about === 'trial')?.answer === 'Yes' && jobs.length === before + 4 && /"trial":"trl-/.test(String(tools[1]?.result)), { tools: tools.map((t) => [t.name, t.status, t.result?.slice(0, 200)]), made: jobs.length - before })
  check('after the trial the turn makes no more renders: the render tool is refused for the budget', tools.length === 4 && tools[3]?.name === 'render' && /render budget/.test(String(tools[3]?.result)) && jobs.length === before + 4, tools.map((t) => [t.name, t.status, t.result?.slice(0, 200)]))
  check('and the library is still byte for byte what it was', JSON.stringify(filesOf(store.libraryDir())) === JSON.stringify(libraryBefore))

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
