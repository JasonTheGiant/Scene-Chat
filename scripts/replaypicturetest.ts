/**
 * A check of the lab's two replay tools (chat_replay: the picture as it was made; chat_replay_with:
 * with a change), on a scratch data folder with a made-up ComfyUI and a made-up orchestrator model.
 * What it is for: a call that lost its change on the way must not render the original again, and a
 * job the session has rendered already is not rendered twice. Pictures go through picturefixtures.ts's
 * made-up picture workflow, adopted and set (the app has no built-in graph).
 * Run: SCENECHAT_DATA=<an empty scratch folder> SCENECHAT_OPENROUTER_BASE=http://127.0.0.1:5296 npx tsx scripts/replaypicturetest.ts
 */
import { createServer } from 'node:http'
import { adoptPictureFixtures, fixtureComfy } from './picturefixtures'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as store from '../src/server/store'
import { callTool, replayChangesOf, type Run } from '../src/lab/tools'
import { loadConfig, saveConfig } from '../src/lab/config'
import * as session from '../src/lab/session'
import type { Chat } from '../src/shared/types'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')
if (!/127\.0\.0\.1:5296/.test(process.env.SCENECHAT_OPENROUTER_BASE ?? '')) throw new Error('Point SCENECHAT_OPENROUTER_BASE at the made-up orchestrator of this script.')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}`}`)
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

// ---- a ComfyUI that "renders" at once, and keeps every graph it was given
const graphs: Record<string, { inputs?: Record<string, unknown> }>[] = []
const comfy = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const json = (v: unknown): void => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(v))
  }
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    if (url.pathname === '/system_stats') return json({ devices: [{ name: 'test', vram_free: 1, vram_total: 2 }], system: { argv: [] } })
    if (url.pathname === '/queue') return json({ queue_running: [], queue_pending: [] })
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
      graphs.push((JSON.parse(body) as { prompt: Record<string, { inputs?: Record<string, unknown> }> }).prompt)
      return json({ prompt_id: `p${graphs.length}` })
    }
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.split('/')[2]
      return json({ [id]: { status: { completed: true, status_str: 'success' }, outputs: { '9': { images: [{ filename: `${id}.png`, subfolder: '', type: 'temp' }] } } } })
    }
    if (url.pathname === '/view') {
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(PNG)
    }
    res.writeHead(404)
    res.end()
  })
})

// ---- an orchestrator that makes the call its scenario names, again and again, as a model that lost its caption does
let scenario: { name: string; args: Record<string, unknown> } | undefined
let asked = 0
const orchestrator = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    if (url.pathname.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ data: [{ id: 'fake/loop', name: 'Loop', context_length: 200000, architecture: { input_modalities: ['text'] }, supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' } }] }))
    }
    if (url.pathname.endsWith('/chat/completions')) {
      asked++
      const said = (JSON.parse(body) as { stream?: boolean }).stream
      const call = scenario ? [{ index: 0, id: `call_${asked}`, type: 'function', function: { name: scenario.name, arguments: JSON.stringify(scenario.args) } }] : undefined
      if (said) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ provider: 'Made-up', choices: [{ delta: call ? { tool_calls: call } : { content: 'Done.' } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }] })}\n\n`)
        return res.end('data: [DONE]\n\n')
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: call ? '' : 'Done.', tool_calls: call }, finish_reason: call ? 'tool_calls' : 'stop' }] }))
    }
    res.writeHead(404)
    res.end()
  })
})

const CAPTION = 'A red apple on a wooden table beside a white cup.'
const OTHER = 'A red apple on a wooden table. A white cup stands to the left of the apple, its handle turned away.'

async function main(): Promise<void> {
  await new Promise<void>((r) => comfy.listen(5295, '127.0.0.1', r))
  await new Promise<void>((r) => orchestrator.listen(5296, '127.0.0.1', r))
  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(await import('../src/server/pictures'))
  await store.saveSettings({ comfy: { ...first.comfy, ...fixtureComfy(), url: 'http://127.0.0.1:5295', unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors' } })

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
        swipes: [{ id: 's1', content: 'A red apple sits on the table beside a cup.', status: 'done', createdAt: 2, image: { id: 'i1', file: 'i1.png', prompt: CAPTION, negative: 'blurry', seed: 7, width: 512, height: 512, status: 'done', mode: 't2i', unet: 'model-a.safetensors', loras: [] } }]
      }
    ],
    createdAt: 1,
    updatedAt: 2
  } as unknown as Chat
  mkdirSync(store.chatDir(chat.id), { recursive: true })
  writeFileSync(join(store.chatDir(chat.id), 'i1.png'), PNG)
  await store.saveChat(chat)

  const run = { id: 'test-run', dir: join(process.env.SCENECHAT_DATA!, 'lab-run'), config: await loadConfig(), model: 'test', signal: new AbortController().signal, images: new Map(), renders: 0 } as unknown as Run
  mkdirSync(run.dir, { recursive: true })
  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    try {
      return (await callTool(name, JSON.stringify(args), run)) as Record<string, unknown>
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  const refused = (r: Record<string, unknown>): string => String(r.threw ?? r.error ?? '')
  const turn = { chat: chat.id, message: 'turn0001', rating: 'public' }
  const textOf = (g: Record<string, { inputs?: Record<string, unknown> }>): string => String(g['4']?.inputs?.text ?? '')

  // ---- which arguments count as a change
  check('chat, message, label and rating are no change', replayChangesOf({ ...turn, label: 'x' }).length === 0)
  check('references "same" and an empty caption are no change', replayChangesOf({ ...turn, references: 'same', prompt: '  ' }).length === 0)
  check('loras [] is a change (no LoRAs), and so is a seed of 0', replayChangesOf({ ...turn, loras: [], seed: 0 }).join() === 'seed,loras')

  // ---- the picture as it was made
  let r = await call('chat_replay', turn)
  check('chat_replay renders the turn as it was made', r.image === 'img-001' && graphs.length === 1 && textOf(graphs[0]) === CAPTION && r.captionChanged === false && /nothing/.test(String(r.changed)), r)
  r = await call('chat_replay', turn)
  check('a second chat_replay of the turn renders nothing and names the picture there is', graphs.length === 1 && r.samePictureAs === 'img-001' && /nothing was rendered/.test(String(r.notRendered)) && /chat_replay_with/.test(String(r.notRendered)) && r.image === undefined, r)
  check('it cost no render of the budget', run.renders === 1 && r.rendersLeft === run.config.maxRenders - 1, { renders: run.renders, left: r.rendersLeft })
  const twice = await call('chat_replay', turn)
  check('and it answers the same words every time, which is what the repeat guard counts', JSON.stringify(twice) === JSON.stringify(r))

  // ---- a change that was lost on the way
  r = await call('chat_replay_with', turn)
  check('chat_replay_with without any change is refused in words, and nothing is rendered', /No change arrived/.test(refused(r)) && /chat, message, rating/.test(refused(r)) && /NOTHING WAS RENDERED/.test(refused(r)) && /"prompt"/.test(refused(r)) && graphs.length === 1, r)
  r = await call('chat_replay_with', { ...turn, label: 'a cup on the table', references: 'same' })
  check('a label and references "same" are not a change either', /No change arrived/.test(refused(r)) && graphs.length === 1, r)
  r = await call('chat_replay_with', { ...turn, prompt: '' })
  check('nor is a caption that arrived empty', /No change arrived/.test(refused(r)) && graphs.length === 1, r)

  // ---- a change that arrived
  r = await call('chat_replay_with', { prompt: OTHER, ...turn, label: 'cup to the left' })
  check('chat_replay_with with another caption renders it, on the same seed', r.image === 'img-002' && graphs.length === 2 && textOf(graphs[1]) === OTHER && r.captionChanged === true && r.seed === 7 && JSON.stringify(r.changed) === '["prompt"]', r)
  r = await call('chat_replay_with', { ...turn, prompt: OTHER })
  check('the same change again is the same job: not rendered, and the answer names its picture', graphs.length === 2 && r.samePictureAs === 'img-002' && /same job as img-002/.test(String(r.notRendered)) && /prompt/.test(String(r.notRendered)), r)
  r = await call('chat_replay_with', { ...turn, prompt: CAPTION })
  check('a "change" to the caption the picture already has is the unchanged job', graphs.length === 2 && r.samePictureAs === 'img-001', r)
  r = await call('chat_replay_with', { ...turn, seed: 8 })
  check('another seed renders', r.image === 'img-003' && graphs.length === 3 && r.seed === 8 && JSON.stringify(r.changed) === '["seed"]' && textOf(graphs[2]) === CAPTION, r)
  r = await call('chat_replay_with', { ...turn, loras: [{ name: 'detail.safetensors', strength: 0.8 }], unet: 'model-b.safetensors' })
  check('a LoRA and another model render, and the answer says which changes arrived', r.image === 'img-004' && graphs.length === 4 && JSON.stringify(r.changed) === '["unet","loras"]' && r.unet === 'model-b.safetensors', r)

  // ---- a change sent to the tool that takes none: obeyed, and said
  r = await call('chat_replay', { ...turn, prompt: 'A green pear on a wooden table.' })
  check('chat_replay that arrives with a caption renders with it and says which tool is for that', r.image === 'img-005' && graphs.length === 5 && textOf(graphs[4]) === 'A green pear on a wooden table.' && /chat_replay_with is the tool/.test(String(r.note)), r)

  // ---- other sampler settings: the unchanged replay is a new job
  const now = await store.getSettings()
  await store.saveSettings({ comfy: { ...now.comfy, steps: (now.comfy.steps ?? 8) + 3 } })
  r = await call('chat_replay', turn)
  check('after the sampler settings changed, chat_replay renders again', r.image === 'img-006' && graphs.length === 6, r)

  // ---- the turn loop, with a model that makes one call again and again
  // the full tool list: with the short one a first call is answered with the tool's description, which is not what is tested here
  await saveConfig({ ...(await loadConfig()), orchestratorModel: 'fake/loop', toolList: 'full' })
  const rows = async (id: string): Promise<{ kind: string; name?: string; status?: string; result?: string; text?: string }[]> => (await session.getSession(id)).items as never
  const play = async (name: string, args: Record<string, unknown>): Promise<{ made: number; ran: number; rendered: number; notice: string; answers: string[] }> => {
    const s = await session.createSession()
    scenario = { name, args }
    const before = graphs.length
    asked = 0
    await session.send(s.id, 'Test the caption.', { interactive: false })
    await session.whenIdle(s.id)
    const items = await rows(s.id)
    const tools = items.filter((i) => i.kind === 'tool')
    return {
      made: tools.length,
      ran: tools.filter((i) => i.status === 'done').length,
      rendered: graphs.length - before,
      notice: items.filter((i) => i.kind === 'notice').map((i) => i.text).join(' | '),
      answers: tools.map((i) => String(i.result ?? ''))
    }
  }

  let p = await play('chat_replay_with', turn)
  check('a model that keeps sending chat_replay_with without its caption renders nothing, and the turn is ended', p.rendered === 0 && p.ran === 0 && p.made <= 6 && /kept making a call that had been refused/.test(p.notice), p)
  check('every answer it got says the caption was lost', p.answers.slice(0, 3).every((a) => /No change arrived/.test(a)), p.answers)

  p = await play('chat_replay', turn)
  check('a model that keeps sending chat_replay renders the picture once, and the turn is ended', p.rendered === 1 && p.made <= 8 && /kept making a call that had been refused/.test(p.notice), p)
  check('from the second call on it is told that nothing was rendered and which tool takes a change', /nothing was rendered/.test(p.answers[1] ?? '') && /chat_replay_with/.test(p.answers[1] ?? ''), p.answers)

  scenario = undefined
  console.log(failed ? `\n${failed} FAILED` : '\nall passed')
  process.exitCode = failed ? 1 : 0
  comfy.close()
  orchestrator.close()
  comfy.closeAllConnections()
  orchestrator.closeAllConnections()
}

void main().catch((e) => {
  console.error(e)
  process.exitCode = 1
  comfy.close()
  orchestrator.close()
})
