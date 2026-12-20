/**
 * A check of chat_rerun (a whole turn of a chat made again into the lab session, each story job by the
 * model the call names) and of chat_video's turn (a video of such a turn), on a scratch data folder
 * with made-up text models that sign what they write, and a made-up ComfyUI.
 * What it is for: each job goes to the model that was named for it and to no other, the chat and the
 * settings stay as they were, and a call that lost an argument on the way is refused in words before
 * anything is spent.
 * Pictures go through picturefixtures.ts's made-up picture workflow, adopted and set (the app has no built-in graph).
 * Run: SCENECHAT_DATA=<an empty scratch folder> SCENECHAT_OPENROUTER_BASE=http://127.0.0.1:5292 npx tsx scripts/reruntest.ts
 */
import { createServer } from 'node:http'
import { adoptPictureFixtures, fixtureComfy } from './picturefixtures'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as store from '../src/server/store'
import * as videos from '../src/server/video'
import * as pipeline from '../src/server/pipeline'
import { callTool, needsReading, toolSpecs, type Run } from '../src/lab/tools'
import { loadConfig, saveConfig } from '../src/lab/config'
import * as session from '../src/lab/session'
import type { Chat } from '../src/shared/types'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')
if (!/127\.0\.0\.1:5292/.test(process.env.SCENECHAT_OPENROUTER_BASE ?? '')) throw new Error('Point SCENECHAT_OPENROUTER_BASE at the made-up text models of this script.')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1600)}`}`)
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

// ---- the smallest MP4 the app reads a frame count from: one picture track, 24 frames at 24 a second
const box = (type: string, ...body: Buffer[]): Buffer => {
  const data = Buffer.concat(body)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(8 + data.length, 0)
  head.write(type, 4, 'latin1')
  return Buffer.concat([head, data])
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

// ---- a ComfyUI that "renders" at once, and keeps every graph it was given
type Graph = Record<string, { class_type?: string; inputs?: Record<string, unknown> }>
const graphs: Graph[] = []
const isVideoGraph = (g: Graph): boolean => Object.values(g).some((n) => n.class_type === 'SaveVideo')
let uploads = 0
const comfy = createServer((req, res) => {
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
        UNETLoader: { unet_name: [['model-a.safetensors'], {}] },
        CLIPLoader: { clip_name: [['clip.safetensors'], {}] },
        VAELoader: { vae_name: [['vae.safetensors'], {}] },
        KSampler: { sampler_name: [['euler', 'res_multistep'], {}], scheduler: [['simple', 'normal'], {}] }
      }
      return json(lists[node] ? { [node]: { input: { required: lists[node] } } } : {})
    }
    if (url.pathname === '/internal/logs/raw') return json({ entries: [] })
    if (url.pathname === '/upload/image') return json({ name: `upload-${++uploads}.png`, subfolder: '' })
    if (url.pathname === '/prompt' && req.method === 'POST') {
      graphs.push((JSON.parse(Buffer.concat(chunks).toString('utf8')) as { prompt: Graph }).prompt)
      return json({ prompt_id: `p${graphs.length}` })
    }
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.split('/')[2]
      const video = isVideoGraph(graphs[Number(id.slice(1)) - 1] ?? {})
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

// ---- text models that do the job they are asked for and sign it with their own name
interface Asked {
  job: string
  model: string
  thinking: boolean
  /** The thinking field of the request, as it was sent. */
  reasoning: string
  /** Everything the model was given to read. */
  read: string
}
let asked: Asked[] = []
/** What is to go wrong, for the checks of a turn that fails halfway. */
let broken: 'director' | 'writer' | undefined
/** The orchestrator of the last part: makes the call its scenario names, again and again. */
let scenario: { name: string; args: Record<string, unknown>; times?: number } | undefined
let orchestrated = 0
const MODELS = ['fake/set-writer', 'fake/set-director', 'fake/set-caption', 'fake/try-writer', 'fake/try-director', 'fake/try-caption', 'fake/loop']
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
    const json = (v: unknown, status = 200): void => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(v))
    }
    if (url.pathname.endsWith('/models'))
      return json({ data: MODELS.map((id) => ({ id, name: id, context_length: 200000, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: id === 'fake/loop' ? ['tools'] : [], pricing: { prompt: '0', completion: '0' } })) })
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404)
      return res.end()
    }
    const sent = JSON.parse(body) as { model: string; stream?: boolean; tools?: unknown; reasoning?: { enabled?: boolean }; messages: { role: string; content: unknown }[] }
    const say = (content: string, tool_calls?: unknown): void => {
      if (sent.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ provider: 'Made-up', choices: [{ delta: tool_calls ? { tool_calls } : { content } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } })}\n\n`)
        return void res.end('data: [DONE]\n\n')
      }
      json({ choices: [{ message: { role: 'assistant', content, tool_calls }, finish_reason: tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } })
    }
    // the orchestrator of a lab turn
    if (sent.tools) {
      orchestrated++
      return scenario && orchestrated <= (scenario.times ?? Infinity) ? say('', [{ index: 0, id: `call_${orchestrated}`, type: 'function', function: { name: scenario.name, arguments: JSON.stringify(scenario.args) } }]) : say('Done.')
    }
    const system = sent.messages.filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
    const job = JOBS.find(([re]) => re.test(system))?.[1] ?? 'other'
    asked.push({ job, model: sent.model, thinking: sent.reasoning?.enabled === true, reasoning: JSON.stringify(sent.reasoning ?? null), read: JSON.stringify(sent.messages) })
    const by = sent.model
    if (job === 'writer') return broken === 'writer' ? json({ error: { message: 'the made-up writer is down' } }, 500) : say(`The apple rolls slowly toward the white cup, as ${by} tells it.`)
    if (job === 'director') {
      if (broken === 'director') return say('I would rather describe the scene in my own words.')
      const picture = `a red apple beside a white cup on a wooden table, directed by ${by}`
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
          image: { generate: true, aspect: 'square', character: 'absent', figures: [], prompt: `First picture: ${picture}.`, motion: 'The apple rolls to the cup.', shots: 'take', last: { prompt: `Last picture: ${picture}, the apple at the cup.`, figures: [], view: 'front' } }
        })
      )
    }
    if (job === 'caption') return say(`${/Last picture/.test(JSON.stringify(sent.messages)) ? 'Last caption' : 'Caption'} by ${by}: a red apple beside a white cup on a wooden table.`)
    if (job === 'motion') return say(`The apple rolls to the cup, as ${by} words it.`)
    if (job === 'video direction') return say(JSON.stringify({ motion: 'The apple rolls to the cup.', shots: 'take' }))
    return say('{}')
  })
})

async function main(): Promise<void> {
  await new Promise<void>((r) => comfy.listen(5291, '127.0.0.1', r))
  await new Promise<void>((r) => model.listen(5292, '127.0.0.1', r))
  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(await import('../src/server/pictures'))
  const COMFY = 'http://127.0.0.1:5291'
  await store.saveSettings({
    comfy: { ...first.comfy, ...fixtureComfy(), url: COMFY, unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors' },
    openrouter: { ...first.openrouter, writerModel: 'fake/set-writer', directorModel: 'fake/set-director', imagePromptModel: 'fake/set-caption', writerThinking: 'on' }
  })
  // (the recent models are a list of what was used, which a turn with the models of Settings reorders)
  const storySide = async (): Promise<string> => JSON.stringify({ ...(await store.getSettings()).openrouter, modelHistory: undefined })
  const settingsBefore = await storySide()

  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life' })
  const said = (id: string, text: string): unknown => ({ id, role: 'user', sel: 0, createdAt: 1, swipes: [{ id: `s-${id}`, content: text, status: 'done', createdAt: 1 }] })
  const reply = (id: string, more: Record<string, unknown> = {}): unknown => ({
    id,
    role: 'assistant',
    sel: 0,
    createdAt: 2,
    swipes: [{ id: `s-${id}`, content: 'A red apple sits on the table beside a cup.', status: 'done', createdAt: 2, model: 'fake/set-writer', image: { id: `i-${id}`, file: 'i1.png', prompt: 'A red apple on a wooden table beside a white cup.', negative: '', seed: 1, width: 512, height: 512, status: 'done' }, ...more }]
  })
  const newChat = async (messages: unknown[]): Promise<Chat> => {
    const chat = { id: store.uid(), characterId: char.id, title: 'test', initialScene: store.emptyScene(), tags: [], messages, createdAt: 1, updatedAt: 2 } as unknown as Chat
    mkdirSync(store.chatDir(chat.id), { recursive: true })
    writeFileSync(join(store.chatDir(chat.id), 'i1.png'), PNG)
    await store.saveChat(chat)
    return chat
  }
  /** Everything the chat's folder holds, to see afterwards that none of it changed. */
  const onDisk = (chat: Chat): string =>
    readdirSync(store.chatDir(chat.id))
      .sort()
      .map((n) => `${n}:${readFileSync(join(store.chatDir(chat.id), n)).toString('base64')}`)
      .join('\n')

  // answered: ends on a reply. open: ends on a message of the owner that has no reply. opening: starts with the card's own message
  const answered = await newChat([said('user0001', 'Look at the table.'), reply('turn0001')])
  const open = await newChat([said('user0001', 'Look at the table.'), reply('turn0001'), said('user0002', 'Roll the apple.')])
  const opening = await newChat([{ id: 'open0001', role: 'assistant', sel: 0, createdAt: 1, swipes: [{ id: 's-open', content: 'A table stands in the kitchen.', status: 'done', createdAt: 1 }] }, said('user0001', 'Look at the table.'), reply('turn0001')])
  const before = { answered: onDisk(answered), open: onDisk(open), opening: onDisk(opening) }

  const run = { id: 'test-run', dir: join(process.env.SCENECHAT_DATA!, 'lab-run'), config: await loadConfig(), model: 'test', signal: new AbortController().signal, images: new Map(), renders: 0 } as unknown as Run
  mkdirSync(run.dir, { recursive: true })
  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, any>> => {
    asked = []
    try {
      return (await callTool(name, JSON.stringify(args), run)) as Record<string, any>
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  const refused = (r: Record<string, unknown>): string => String(r.threw ?? r.error ?? '')
  const who = (job: string): string => [...new Set(asked.filter((a) => a.job === job).map((a) => a.model))].join('+') || '(nobody)'
  const turns = (): string[] => readdirSync(run.dir).filter((n) => /^trn-/.test(n)).sort()
  const kept = (id: string): Record<string, any> => JSON.parse(readFileSync(join(run.dir, `${id}.json`), 'utf8')) as Record<string, any>
  const textOf = (g: Graph): string => JSON.stringify(Object.values(g).map((n) => n.inputs?.text ?? n.inputs?.prompt ?? ''))

  // ---- the tool as the orchestrator is shown it
  const spec = toolSpecs.find((t) => t.function.name === 'chat_rerun')
  check('chat_rerun is in the tool list, with chat as its first argument and chat and rating required', !!spec && Object.keys((spec.function.parameters as { properties: object }).properties)[0] === 'chat' && JSON.stringify((spec.function.parameters as { required: string[] }).required) === '["chat","rating"]', spec?.function.parameters)
  check('it is a tool whose description has to be read before its first call', needsReading('chat_rerun'))

  // ---- calls that lost something on the way: refused in words, and nothing is asked of anyone
  let r = await call('chat_rerun', { writer: 'fake/try-writer', rating: 'public' })
  check('a call without its chat is refused in words, and says what arrived', /No chat arrived/.test(refused(r)) && /writer, rating/.test(refused(r)) && /NOTHING WAS MADE/.test(refused(r)) && /"chat"/.test(refused(r)), r)
  check('nothing was asked of a text model or of ComfyUI for it, and no turn number was taken', asked.length === 0 && graphs.length === 0 && turns().length === 0, { asked, turns: turns() })
  r = await call('chat_rerun', { chat: answered.id, model: 'fake/try-writer', rating: 'public' })
  check('a model without its job is refused, and the three jobs are named', /without saying which job/.test(refused(r)) && /writer/.test(refused(r)) && /director/.test(refused(r)) && /caption/.test(refused(r)) && asked.length === 0, r)
  r = await call('chat_rerun', { chat: answered.id, stopAfter: 'video', rating: 'public' })
  check('a stopAfter that is no choice is refused with the choices', /none of its choices \(caption, picture\)/.test(refused(r)) && asked.length === 0, r)
  r = await call('chat_rerun', { chat: answered.id, sentAs: 'movie', rating: 'public' })
  check('a sentAs that is no choice is refused with the choices', /none of its choices/.test(refused(r)) && /video/.test(refused(r)) && asked.length === 0, r)
  r = await call('chat_rerun', { chat: answered.id, writer: 'fake/nobody', rating: 'public' })
  check('a model nobody has is refused before anything is written', /No model "fake\/nobody"/.test(refused(r)) && asked.length === 0, r)
  r = await call('chat_rerun', { chat: answered.id, message: 'turn0009', rating: 'public' })
  check('a reply that is not in the chat is refused', /No reply with that id/.test(refused(r)) && asked.length === 0, r)
  r = await call('chat_rerun', { chat: opening.id, message: 'open0001', rating: 'public' })
  check("the card's opening message is refused: no writer wrote it", /opening message/.test(refused(r)) && asked.length === 0, r)
  r = await call('chat_rerun', { chat: 'nochat0000000001', rating: 'public' })
  check('a chat that is not there is refused', !!refused(r) && asked.length === 0 && turns().length === 0, r)

  // ---- up to the caption, with the models of Settings
  r = await call('chat_rerun', { chat: answered.id, stopAfter: 'caption', rating: 'public' })
  check('with no model named, each job goes to the model of Settings', who('writer') === 'fake/set-writer' && who('director') === 'fake/set-director' && who('caption') === 'fake/set-caption', asked)
  check('the answer says so for each', r.models?.writer?.model === 'fake/set-writer' && r.models?.writer?.chosenBy === 'Settings' && r.models?.director?.chosenBy === 'Settings' && r.models?.caption?.model === 'fake/set-caption' && r.models?.caption?.chosenBy === 'Settings', r.models)
  check('it has the reply, the direction and the caption, each signed by who made it', /as fake\/set-writer tells it/.test(r.reply) && r.direction?.beat === 'The apple rolls.' && /^Caption by fake\/set-caption/.test(r.caption) && /caption writer \(fake\/set-caption\)/.test(r.captionWrittenBy), r)
  check('it says where the turn stands and what it answers', r.turn === 'trn-001' && r.position === 2 && /message turn0001/.test(r.inPlaceOf) && r.answers === 'Look at the table.' && r.sentAs === 'image' && /reply of the chat/.test(r.sentAsBy), r)
  check('it has what the chat has, for comparison', r.inTheChat?.reply === 'A red apple sits on the table beside a cup.' && r.inTheChat?.caption === 'A red apple on a wooden table beside a white cup.', r.inTheChat)
  check('stopAfter caption renders nothing and costs no render', graphs.length === 0 && /stops after the caption/.test(String(r.picture)) && run.renders === 0 && r.rendersLeft === run.config.maxRenders, { picture: r.picture, renders: run.renders })
  check('each step is listed with its model and what it read and wrote', Array.isArray(r.steps) && r.steps.some((s: any) => s.model === 'fake/set-writer' && s.tokensRead === 100) && r.steps.some((s: any) => s.model === 'fake/set-director'), r.steps)
  check('the turn is kept in the session', kept('trn-001').chat === answered.id && kept('trn-001').message === 'turn0001' && kept('trn-001').swipe?.content === r.reply && kept('trn-001').making === undefined && kept('trn-001').models === undefined, kept('trn-001'))
  check('the Thinking choice set for a job goes with the model set for it', asked.find((a) => a.job === 'writer')?.thinking === true, asked)

  // ---- a model named for one job, and for all three
  r = await call('chat_rerun', { chat: answered.id, writer: 'fake/try-writer', stopAfter: 'caption', rating: 'public' })
  check('a writer named in the call writes the reply, and the other jobs stay with Settings', who('writer') === 'fake/try-writer' && who('director') === 'fake/set-director' && who('caption') === 'fake/set-caption' && /as fake\/try-writer tells it/.test(r.reply), asked)
  check('the answer says who chose which', r.models?.writer?.chosenBy === 'you (writer)' && r.models?.director?.chosenBy === 'Settings' && r.turn === 'trn-002' && JSON.stringify(kept('trn-002').models) === '{"writer":"fake/try-writer"}', r.models)
  check('a model that is tried runs with its own default of thinking, not with the choice made for another model', asked.find((a) => a.job === 'writer')?.thinking === false, asked)
  // ---- thinking for the models a call names, and only for those
  const sentFor = (job: string): string => asked.find((x) => x.job === job)?.reasoning ?? '(not asked)'
  r = await call('chat_rerun', { chat: answered.id, writer: 'fake/try-writer', director: 'fake/try-director', thinking: 'off', stopAfter: 'caption', rating: 'public' })
  check('thinking off reaches the models named', sentFor('writer') === '{"effort":"none"}' && sentFor('director') === '{"effort":"none"}', asked.map((x) => [x.job, x.reasoning]))
  check('a job left with Settings keeps the owner\'s choice', sentFor('caption') === 'null' && who('caption') === 'fake/set-caption', asked.map((x) => [x.job, x.reasoning]))
  check('the turn kept says how it was made', JSON.stringify(kept(r.turn).models) === '{"writer":"fake/try-writer","director":"fake/try-director","thinking":"off"}', kept(r.turn)?.models)
  r = await call('chat_rerun', { chat: answered.id, writer: 'fake/try-writer', thinking: 'on', stopAfter: 'caption', rating: 'public' })
  check('thinking on reaches the model named', sentFor('writer') === '{"enabled":true}' && sentFor('director') === 'null', asked.map((x) => [x.job, x.reasoning]))
  r = await call('chat_rerun', { chat: answered.id, writer: 'fake/try-writer', thinking: 'default', stopAfter: 'caption', rating: 'public' })
  check('thinking default leaves the model its own', sentFor('writer') === 'null', asked.map((x) => [x.job, x.reasoning]))
  r = await call('chat_rerun', { chat: answered.id, thinking: 'off', stopAfter: 'caption', rating: 'public' })
  check('thinking with no model named is refused in words, nothing asked', /no model was named/.test(refused(r)) && /Nothing was made/.test(refused(r)) && asked.length === 0, r)
  r = await call('chat_rerun', { chat: answered.id, writer: 'fake/try-writer', thinking: 'sometimes', stopAfter: 'caption', rating: 'public' })
  check('an unknown thinking is refused in words, nothing asked', /none of its choices/.test(refused(r)) && asked.length === 0, r)
  r = await call('chat_direct', { chat: answered.id, message: 'turn0001', model: 'fake/try-director', thinking: 'off' })
  check('chat_direct: thinking off reaches the model tried', sentFor('director') === '{"effort":"none"}' && who('director') === 'fake/try-director' && r.thinkingAsked === 'off', { asked: asked.map((x) => [x.job, x.model, x.reasoning]), r: r.thinkingAsked ?? r.error })
  r = await call('chat_direct', { chat: answered.id, message: 'turn0001', model: 'fake/try-director' })
  check('chat_direct: without thinking the model keeps its own default', sentFor('director') === 'null' && r.thinkingAsked === "the model's own default", asked.map((x) => [x.job, x.reasoning]))
  r = await call('chat_direct', { chat: answered.id, message: 'turn0001', thinking: 'off' })
  check('chat_direct: thinking without a model is refused in words, nothing asked', /no model arrived/.test(refused(r)) && asked.length === 0, r)
  r = await call('chat_rerun', { chat: answered.id, director: 'fake/try-director', stopAfter: 'caption', rating: 'public' })
  check('a director named in the call directs, and only that', who('writer') === 'fake/set-writer' && who('director') === 'fake/try-director' && who('caption') === 'fake/set-caption' && r.models?.director?.chosenBy === 'you (director)', asked)
  r = await call('chat_rerun', { chat: answered.id, caption: 'fake/try-caption', stopAfter: 'caption', rating: 'public' })
  check('a caption writer named in the call writes the caption, and only that', who('writer') === 'fake/set-writer' && who('director') === 'fake/set-director' && who('caption') === 'fake/try-caption' && /^Caption by fake\/try-caption/.test(r.caption) && r.models?.caption?.chosenBy === 'you (caption)', asked)
  r = await call('chat_rerun', { chat: answered.id, writer: 'fake/try-writer', director: 'fake/try-director', caption: 'fake/try-caption', stopAfter: 'caption', rating: 'public' })
  check('all three named: no job goes to a model of Settings', who('writer') === 'fake/try-writer' && who('director') === 'fake/try-director' && who('caption') === 'fake/try-caption' && !asked.some((a) => /set-/.test(a.model)), asked)
  r = await call('chat_rerun', { chat: answered.id, caption: 'director', stopAfter: 'caption', rating: 'public' })
  check('caption "director": no caption writer is asked, and the caption is the director\'s own', who('caption') === '(nobody)' && /^First picture: .*directed by fake\/set-director/.test(r.caption) && /director itself/.test(r.captionWrittenBy) && /none of its own/.test(r.models?.caption?.model) && r.models?.caption?.chosenBy === 'you (caption)', { asked, caption: r.caption, models: r.models })

  // ---- the whole turn, as the reply to a message that has none yet
  r = await call('chat_rerun', { chat: open.id, seed: 5, label: 'apple', rating: 'public' })
  check('without message, the turn made is the reply to the latest message of the owner', r.position === 4 && /no reply/.test(r.inPlaceOf) && r.answers === 'Roll the apple.' && r.inTheChat === undefined && /default/.test(r.sentAsBy), r)
  check('its picture is rendered into the session from its caption, on the seed asked for', r.picture?.image === 'img-001' && graphs.length === 1 && /Caption by fake\/set-caption/.test(textOf(graphs[0])) && r.picture?.seed === 5 && r.picture?.rating === 'public', { picture: r.picture, graph: graphs[0] && textOf(graphs[0]) })
  check('no model was asked to block the picture out (there is no blocking step), and the render counts', who('caption') === 'fake/set-caption' && !asked.some((a) => /You block out one picture/.test(a.read)) && run.renders === 1 && r.rendersLeft === run.config.maxRenders - 1, { asked, renders: run.renders })
  const madeTurn = String(r.turn)
  const info = (run.images.get('img-001')?.info ?? {}) as Record<string, unknown>
  check('the session picture says what it is of', info.source === 'rerun' && info.turn === madeTurn && info.chat === open.id && info.label === 'apple' && kept(madeTurn).picture === 'img-001', info)
  check('the answer says the chat did not change', /nothing in the chat changed/.test(r.chatUnchanged))
  r = await call('chat_rerun', { chat: opening.id, stopAfter: 'caption', rating: 'public' })
  check('in a chat that starts with an opening message, "last" is still the last reply', r.position === 3 && /message turn0001/.test(r.inPlaceOf), r)

  // ---- a turn sent as text
  r = await call('chat_rerun', { chat: answered.id, sentAs: 'text', rating: 'public' })
  check('sent as text: written and directed, no caption and no picture', who('writer') === 'fake/set-writer' && who('director') === 'fake/set-director' && who('caption') === '(nobody)' && /sent as text/.test(String(r.picture)) && graphs.length === 1 && r.sentAsBy === 'you (sentAs)', { asked, picture: r.picture })

  // ---- a turn that fails halfway
  broken = 'director'
  let count = turns().length
  r = await call('chat_rerun', { chat: answered.id, rating: 'public' })
  check('a director that fails leaves the reply that was written, and says so', /as fake\/set-writer tells it/.test(String(r.reply)) && /director \(fake\/set-director\) failed/.test(String(r.directorFailed)) && r.caption === undefined && r.picture === undefined && graphs.length === 1 && turns().length === count + 1, r)
  broken = 'writer'
  count = turns().length
  r = await call('chat_rerun', { chat: answered.id, rating: 'public' })
  check('a writer that fails makes nothing, and its turn number is free again', /The writer \(fake\/set-writer\) failed, so nothing was made/.test(refused(r)) && who('director') === '(nobody)' && turns().length === count, r)
  broken = undefined

  // ---- nothing is spent on a turn whose picture could not be rendered
  const now = await store.getSettings()
  await store.saveSettings({ comfy: { ...now.comfy, url: 'http://127.0.0.1:5290' } })
  r = await call('chat_rerun', { chat: answered.id, rating: 'public' })
  check('with ComfyUI down the whole turn is refused before a text model is asked', /ComfyUI is not reachable/.test(refused(r)) && /stopAfter "caption"/.test(refused(r)) && asked.length === 0, r)
  r = await call('chat_rerun', { chat: answered.id, stopAfter: 'caption', rating: 'public' })
  check('and up to the caption it is made without ComfyUI', /^Caption by/.test(String(r.caption)) && !refused(r), r)
  await store.saveSettings({ comfy: { ...(await store.getSettings()).comfy, url: COMFY } })
  const spent = run.renders
  run.renders = run.config.maxRenders
  r = await call('chat_rerun', { chat: answered.id, rating: 'public' })
  check('with the render budget used up it is refused before a text model is asked', /render budget/.test(refused(r)) && asked.length === 0, r)
  run.renders = spent

  // ---- a turn sent with video
  r = await call('chat_rerun', { chat: answered.id, sentAs: 'video', rating: 'public' })
  check('sent as video with no video workflow set is refused before anything is written', !!refused(r) && asked.length === 0, r)
  const graph = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: 'model-alpha.safetensors' } },
    '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
    '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
  }
  await videos.adoptVideoWorkflow({ name: 'wf-a', description: 'test', graph })
  await videos.adoptVideoWorkflow({ name: 'wf-end', description: 'test, to an end picture', graph: { ...graph, '5': { class_type: 'LoadImage', inputs: { image: '{{lastImage}}' } } } })
  const base = videos.cleanVideoSettings((await store.getSettings()).video)
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...videos.withProfile(base, 'standard', { ...videos.profileOf(base, 'standard'), workflow: 'wf-a', endWorkflow: 'wf-end', seconds: 5, fps: 24 }), parts: 1 }) })

  let rendered = graphs.length
  let renders = run.renders
  r = await call('chat_rerun', { chat: answered.id, sentAs: 'video', caption: 'fake/try-caption', rating: 'public' })
  const videoTurn = String(r.turn)
  check('sent as video: the picture is rendered and then the video of it', /^img-/.test(String(r.picture?.image)) && /^vid-/.test(String(r.video?.video)) && graphs.length === rendered + 2 && !isVideoGraph(graphs[rendered]) && isVideoGraph(graphs[rendered + 1]) && run.renders === renders + 2, { picture: r.picture, video: r.video, asked })
  check('the video is worded by the caption model the turn was made with', who('motion') === 'fake/try-caption' && /as fake\/try-caption words it/.test(textOf(graphs[rendered + 1])) && r.video?.turn === videoTurn && /story models that turn was made with/.test(String(r.video?.turnIs)), { asked, video: r.video })
  const vid = (run.images.get(String(r.video?.video))?.info ?? {}) as Record<string, unknown>
  check('the session video says which turn it is of', vid.turn === videoTurn && vid.chat === answered.id, vid)

  rendered = graphs.length
  r = await call('chat_rerun', { chat: answered.id, sentAs: 'video', stopAfter: 'picture', rating: 'public' })
  const pictureTurn = String(r.turn)
  check('stopAfter picture leaves the video out and says how to make it', /^img-/.test(String(r.picture?.image)) && /stops after the picture/.test(String(r.video?.notMade)) && new RegExp(`"turn":"${pictureTurn}"`).test(String(r.video?.toMakeIt)) && graphs.length === rendered + 1, r.video)

  // ---- chat_video on a turn that was made again
  r = await call('chat_video', { chat: answered.id, turn: pictureTurn, promptOnly: true, rating: 'public' })
  check('chat_video writes the prompt of a kept turn, and says it is no reply of the chat', r.promptId === 'prm-001' && r.turn === pictureTurn && /in this session, not in the chat/.test(String(r.turnIs)) && /words it/.test(String(r.prompt)) && who('motion') === 'fake/set-caption', r)
  rendered = graphs.length
  r = await call('chat_video', { chat: answered.id, promptFrom: 'replay', replay: 'prm-001', rating: 'public' })
  check('and renders exactly that prompt on the same turn, without the turn being named again', /^vid-/.test(String(r.video)) && r.turn === pictureTurn && graphs.length === rendered + 1 && asked.every((a) => a.job !== 'motion'), { r, asked })
  r = await call('chat_video', { chat: answered.id, promptFrom: 'replay', replay: 'prm-001', turn: videoTurn, rating: 'public' })
  check('a prompt written for one turn is refused on another', /was written for the turn/.test(refused(r)) && /Nothing was rendered/.test(refused(r)), r)
  r = await call('chat_video', { chat: answered.id, turn: 'trn-099', promptFrom: 'app', rating: 'public' })
  check('a turn that is not in the session is refused, and the ones there are are named', /No turn trn-099/.test(refused(r)) && /trn-001/.test(refused(r)) && asked.length === 0, r)
  r = await call('chat_video', { chat: answered.id, turn: 'trn-001', promptFrom: 'app', rating: 'public' })
  check('a turn that stopped at its caption has no picture to make a video of', /trn-001 has no picture/.test(refused(r)) && asked.length === 0, r)
  r = await call('chat_video', { chat: open.id, turn: pictureTurn, promptFrom: 'app', rating: 'public' })
  check('a turn of another chat is refused', /turn of another chat/.test(refused(r)) && asked.length === 0, r)
  r = await call('chat_video', { chat: answered.id, turn: pictureTurn, message: 'turn0009', promptFrom: 'app', rating: 'public' })
  check('a kept turn together with another reply of the chat is refused', /one or the other/.test(refused(r)) && asked.length === 0, r)
  rendered = graphs.length
  r = await call('chat_video', { chat: answered.id, promptFrom: 'app', rating: 'public' })
  check('chat_video without turn is the video of the reply in the chat, as before', /^vid-/.test(String(r.video)) && r.turn === undefined && run.images.get(String(r.video))?.info?.message === 'last' && run.images.get(String(r.video))?.info?.turn === undefined && graphs.length === rendered + 1, r)

  // ---- a video from a first picture to a last one
  const firstLast = await newChat([said('user0001', 'Roll the apple to the cup.'), reply('turn0001', { kind: 'video', withVideo: true, guide: { firstLast: true, first: 'The apple at the edge.', last: 'The apple at the cup.' } })])
  const firstLastBefore = onDisk(firstLast)
  rendered = graphs.length
  renders = run.renders
  r = await call('chat_rerun', { chat: firstLast.id, rating: 'public' })
  check('a reply sent as a video from a first picture to a last one is made again that way', r.sentAs === 'video' && /reply of the chat/.test(String(r.sentAsBy)) && r.ownerDirection?.firstLast === true && /^Last caption by/.test(String(r.lastCaption)), r)
  check('both pictures are rendered, and the video runs from one to the other', /^img-/.test(String(r.picture?.image)) && /^img-/.test(String(r.lastPicture?.image)) && r.picture?.image !== r.lastPicture?.image && /^vid-/.test(String(r.video?.video)) && graphs.length === rendered + 3 && isVideoGraph(graphs[rendered + 2]) && !!graphs[rendered + 2]['5'] && run.renders === renders + 3, { picture: r.picture, lastPicture: r.lastPicture, video: r.video })
  check('the last picture takes the seed of the first', r.picture?.seed !== undefined && r.picture?.seed === r.lastPicture?.seed, { first: r.picture?.seed, last: r.lastPicture?.seed })

  // ---- nothing of the owner's changed
  check('no chat changed on disk', onDisk(answered) === before.answered && onDisk(open) === before.open && onDisk(opening) === before.opening && onDisk(firstLast) === firstLastBefore)
  check('the chats the app holds still end where they did', (await store.getChat(answered.id)).messages.length === 2 && (await store.getChat(open.id)).messages.length === 3 && (await store.getChat(answered.id)).messages[1].swipes.length === 1)
  check('the story models and their Thinking in Settings are what they were', (await storySide()) === settingsBefore, (await store.getSettings()).openrouter)
  check('and no model that was only tried is among the recent models there', !(await store.getSettings()).openrouter.modelHistory.some((m) => /try-/.test(m)), (await store.getSettings()).openrouter.modelHistory)
  check('no turn is left half made', turns().every((n) => kept(n.slice(0, -5)).making === undefined) && !existsSync(join(run.dir, 'trn-000.json')), turns())

  // ---- the chat's own turn asks the models the same things: a turn made again is given what a turn of the chat is
  const readBy = (): Record<string, string[]> => Object.fromEntries(['writer', 'director', 'caption'].map((job) => [job, asked.filter((a) => a.job === job).map((a) => a.read)]))
  const settled = async (chat: Chat, messages: number, variants: number): Promise<Chat> => {
    for (let i = 0; i < 300; i++) {
      const now = await store.getChat(chat.id)
      const m = now.messages[messages - 1]
      const sw = m?.role === 'assistant' && m.swipes.length === variants ? m.swipes[m.sel] : undefined
      if (sw && (sw.status === 'error' || (sw.status === 'done' && sw.image && ['done', 'error'].includes(sw.image.status)))) return now
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('The turn of the chat did not finish.')
  }
  for (const [name, chat, messages, variants] of [['the reply to a message that has none', open, 4, 1], ['a new variant of the last reply', answered, 2, 2]] as const) {
    r = await call('chat_rerun', { chat: chat.id, rating: 'public' })
    const again = readBy()
    asked = []
    rendered = graphs.length
    await pipeline.regenerate(chat.id)
    const now = await settled(chat, messages, variants)
    const sw = now.messages[messages - 1].swipes[now.messages[messages - 1].sel]
    const own = readBy()
    check(name + ': the chat makes it as before (written, directed, captioned, rendered)', sw.status === 'done' && sw.content.includes('as fake/set-writer tells it') && (sw.image?.prompt ?? '').startsWith('Caption by fake/set-caption') && sw.image?.status === 'done' && graphs.length === rendered + 1, sw)
    for (const job of ['writer', 'director', 'caption']) check(name + ': the ' + job + ' reads the same in the turn made again as in the chat', own[job].length > 0 && JSON.stringify(own[job]) === JSON.stringify(again[job]), { again: again[job]?.map((t) => t.length), own: own[job]?.map((t) => t.length), firstDifference: (() => { const a = again[job]?.[0] ?? '', b = own[job]?.[0] ?? ''; let i = 0; while (i < a.length && a[i] === b[i]) i++; return { at: i, again: a.slice(Math.max(0, i - 120), i + 200), own: b.slice(Math.max(0, i - 120), i + 200) } })() })
    check(name + ': the picture is asked of ComfyUI the same way, but for the seed', r.caption === sw.image?.prompt && r.picture?.negative === sw.image?.negative && r.picture?.size === `${sw.image?.width}x${sw.image?.height}` && r.picture?.unet === sw.image?.unet && r.picture?.alternate === sw.image?.alternate, { again: r.picture, own: sw.image })
  }

  // ---- the turn loop, with a model that makes one call again and again
  await saveConfig({ ...(await loadConfig()), orchestratorModel: 'fake/loop', toolList: 'full' })
  const play = async (name: string, args: Record<string, unknown>, list: 'full' | 'short' = 'full', times?: number): Promise<{ made: number; ran: number; rendered: number; written: number; notice: string; answers: string[]; names: string[] }> => {
    await saveConfig({ ...(await loadConfig()), toolList: list })
    const s = await session.createSession()
    scenario = { name, args, times }
    const was = graphs.length
    asked = []
    orchestrated = 0
    await session.send(s.id, 'Make the last turn again.', { interactive: false })
    await session.whenIdle(s.id)
    const items = (await session.getSession(s.id)).items as unknown as { kind: string; name?: string; status?: string; result?: string; text?: string }[]
    const tools = items.filter((i) => i.kind === 'tool')
    return { made: tools.length, ran: tools.filter((i) => i.status === 'done').length, rendered: graphs.length - was, written: asked.filter((a) => a.job === 'writer').length, notice: items.filter((i) => i.kind === 'notice').map((i) => i.text).join(' | '), answers: tools.map((i) => String(i.result ?? '')), names: tools.map((i) => String(i.name)) }
  }
  let p = await play('chat_rerun', { writer: 'fake/try-writer', rating: 'public' })
  check('an orchestrator that keeps sending chat_rerun without its chat has nothing made, and its turn is ended', p.rendered === 0 && p.written === 0 && p.ran === 0 && p.made <= 6 && /kept making a call that had been refused/.test(p.notice), p)
  check('every answer it got says the chat did not arrive', p.answers.slice(0, 3).every((a) => /No chat arrived/.test(a)), p.answers)
  p = await play('chat_rerun', { chat: answered.id, stopAfter: 'caption', rating: 'public' }, 'short', 2)
  check('with the short tool list, the first chat_rerun is answered with its description and makes nothing; the second one makes the turn', p.names.join() === 'tool_help,chat_rerun' && p.written === 1 && p.ran === 2 && /"turn":"trn-001"/.test(p.answers[1] ?? ''), p)

  scenario = undefined
  console.log(failed ? `\n${failed} FAILED` : '\nall passed')
  comfy.closeAllConnections()
  model.closeAllConnections()
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
