/**
 * A check of chat_video's prompt replay (T-0035) and of pack facts that keep their lines (T-0034), on
 * a scratch data folder with a made-up text model. ComfyUI is pointed at a port nothing listens on.
 * Run: SCENECHAT_DATA=<an empty scratch folder> SCENECHAT_OPENROUTER_BASE=http://127.0.0.1:5298 npx tsx scripts/replaytest.ts
 */
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as store from '../src/server/store'
import * as videos from '../src/server/video'
import * as packs from '../src/server/packs'
import * as pipeline from '../src/server/pipeline'
import { callTool, type Run } from '../src/lab/tools'
import { loadConfig } from '../src/lab/config'
import type { Chat } from '../src/shared/types'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')
if (!/127\.0\.0\.1:5298/.test(process.env.SCENECHAT_OPENROUTER_BASE ?? '')) throw new Error('Point SCENECHAT_OPENROUTER_BASE at the made-up text model of this script.')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 700)}`}`)
}

// a text model that words every answer differently, as a real writer does
let calls = 0
const model = createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    calls++
    let asked: { stream?: boolean; response_format?: unknown } = {}
    try {
      asked = JSON.parse(body)
    } catch {
      /* answered anyway */
    }
    const content = asked.response_format ? '{}' : `The apple rolls slowly to the left, take ${calls}.\nIt comes to rest by the cup; the light does not change.`
    if (asked.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
      res.end('data: [DONE]\n\n')
    } else {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }))
    }
  })
})

async function main(): Promise<void> {
  await new Promise<void>((r) => model.listen(5298, '127.0.0.1', r))
  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const graph = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: 'model-alpha.safetensors' } },
    '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
    '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
  }
  await videos.adoptVideoWorkflow({ name: 'wf-a', description: 'test', graph })
  const base = videos.cleanVideoSettings((await store.getSettings()).video)
  const settings = await store.saveSettings({
    // the app ships with no models: made-up ones
    openrouter: { ...(await store.getSettings()).openrouter, writerModel: 'fake/writer', directorModel: 'fake/director' },
    comfy: { ...(await store.getSettings()).comfy, unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors', url: 'http://127.0.0.1:5297' },
    video: videos.cleanVideoSettings({ ...videos.withProfile(base, 'standard', { ...videos.profileOf(base, 'standard'), workflow: 'wf-a', seconds: 5, fps: 24 }), parts: 1 })
  })
  check('ComfyUI is pointed at a port nothing listens on', settings.comfy.url === 'http://127.0.0.1:5297')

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
        swipes: [{ id: 's1', content: 'A red apple sits on the table beside a cup.', status: 'done', createdAt: 2, image: { id: 'i1', file: 'i1.png', prompt: 'A red apple on a wooden table beside a white cup.', negative: '', seed: 1, width: 512, height: 512, status: 'done' } }]
      }
    ],
    createdAt: 1,
    updatedAt: 2
  } as unknown as Chat
  mkdirSync(store.chatDir(chat.id), { recursive: true })
  writeFileSync(join(store.chatDir(chat.id), 'i1.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
  await store.saveChat(chat)

  const run = { id: 'test-run', dir: join(process.env.SCENECHAT_DATA!, 'lab-run'), config: await loadConfig(), model: 'test', signal: new AbortController().signal, images: new Map(), renders: 0 } as unknown as Run
  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    try {
      return (await callTool(name, JSON.stringify(args), run)) as Record<string, unknown>
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  const refused = (r: Record<string, unknown>): string => String(r.threw ?? r.error ?? '')

  // ---- T-0035: a preview keeps what it wrote
  const first = await call('chat_video', { chat: chat.id, promptOnly: true, rating: 'public', shots: 'take', happens: 'The apple rolls to the left.', tags: [] })
  const second = await call('chat_video', { chat: chat.id, promptOnly: true, rating: 'public', shots: 'take', happens: 'The apple rolls to the left.', tags: [] })
  check('a preview answers with a prompt and a promptId', first.promptId === 'prm-001' && typeof first.prompt === 'string' && String(first.prompt).length > 20, first)
  check('written twice, the same turn is worded differently (which is why a replay is needed)', second.promptId === 'prm-002' && first.prompt !== second.prompt, [first.prompt, second.prompt])
  check('the preview names the turn by its own id, not as "last"', first.message === 'turn0001', first.message)
  check('the preview says how to render exactly this', /replay "prm-001"/.test(String(first.toRenderExactlyThis)), first.toRenderExactlyThis)

  // the render job a replay is made from: the words of the preview, byte for byte, and no model asked
  const kept = JSON.parse((await import('node:fs')).readFileSync(join(run.dir, 'prm-001.json'), 'utf8')) as { prompts: string[]; tags: string[] }
  const before = calls
  const { job, more } = await pipeline.videoJobFor(chat.id, 'turn0001', { prompts: kept.prompts, tags: kept.tags, seed: 7, line: '' })
  check('the job of a replay carries the preview prompt byte for byte', job.prompt === first.prompt && Buffer.from(job.prompt).equals(Buffer.from(String(first.prompt))) && more.length === 0 && job.seed === 7, job.prompt)
  check('nothing was written or directed again for it', calls === before, { before, calls })
  const again = await pipeline.videoJobFor(chat.id, 'turn0001', { prompts: kept.prompts, tags: kept.tags, seed: 7, line: '', numbers: { fps: 12 } })
  check('a second job with one number changed has the same prompt and seed, and the other number', again.job.prompt === job.prompt && again.job.seed === job.seed && again.job.fps === 12 && job.fps === 24, { fps: [job.fps, again.job.fps] })
  const parts = await pipeline.videoJobFor(chat.id, 'turn0001', { prompts: ['part one', 'part two', 'part three'], seeds: [11, 12], tags: [], line: '' })
  check('a replay of a video in parts keeps every part and the seeds of the later ones', parts.job.prompt === 'part one' && parts.more.map((p) => `${p.prompt}:${p.seed}`).join() === 'part two:11,part three:12', parts.more)

  // ---- the tool: what is said and what arrived have to go together
  let r = await call('chat_video', { chat: chat.id, rating: 'public', promptFrom: 'replay' })
  check('promptFrom replay without its replay is refused in words', /no replay arrived/.test(refused(r)), r)
  r = await call('chat_video', { chat: chat.id, rating: 'public', promptFrom: 'app', replay: 'prm-001' })
  check('a replay with promptFrom app is refused', /says promptFrom "app"/.test(refused(r)), r)
  r = await call('chat_video', { chat: chat.id, rating: 'public', promptFrom: 'replay', replay: 'prm-001', prompt: 'my own words' })
  check('a replay together with a prompt of its own is refused', /both replay and a prompt/.test(refused(r)), r)
  r = await call('chat_video', { chat: chat.id, rating: 'public', promptFrom: 'replay', replay: 'prm-009' })
  check('a prompt id that is not there is refused, and the ones there are are named', /No written prompt prm-009/.test(refused(r)) && /prm-001, prm-002/.test(refused(r)), r)
  r = await call('chat_video', { chat: 'otherchat0000001', rating: 'public', promptFrom: 'replay', replay: 'prm-001' })
  check('a replay on another chat is refused', /written for another chat/.test(refused(r)), r)
  r = await call('chat_video', { chat: chat.id, message: 'turn0002', rating: 'public', promptFrom: 'replay', replay: 'prm-001' })
  check('a replay on another turn is refused', /written for the turn turn0001/.test(refused(r)), r)
  r = await call('chat_video', { chat: chat.id, rating: 'public', promptFrom: 'replay', replay: 'prm-001', shots: 'cuts' })
  check('a replay with a direction for a new prompt is refused', /shots direct a prompt that is still to be written/.test(refused(r)), r)
  r = await call('chat_video', { chat: chat.id, rating: 'public', promptFrom: 'replay', replay: 'prm-001', parts: 3 })
  check('a replay asked for in another number of parts is refused', /holds the prompts of 1 part/.test(refused(r)), r)
  r = await call('chat_video', { chat: chat.id, rating: 'public', promptOnly: true, replay: 'prm-001' })
  check('promptOnly with a replay is refused', /do not go together/.test(refused(r)), r)
  r = await call('chat_video', { chat: chat.id, rating: 'public', promptFrom: 'replay', replay: 'prm-001', seed: 7 })
  check('a good replay passes every check and stops only at ComfyUI, which is not there', /ComfyUI is not reachable/.test(refused(r)), r)
  r = await call('chat_video', { chat: chat.id, rating: 'public' })
  check('a call that says nothing about its prompt is still refused as before', /does not say whose prompt/.test(refused(r)), r)

  // ---- T-0034: a fact keeps its lines and its quotation
  await packs.ensure(await store.getSettings(), { tags: [], rulesets: [] } as never)
  const pack = packs.ofWorkflow('wf-a')!
  const says = 'The author recommends LCM with the simple schedule.\n- 8 steps\n- CFG 1.0\n\n\n- euler is named as an alternative   '
  r = await call('pack_fact', { pack: pack.id, about: 'Sampler', says, quote: '"Use LCM / Simple, 8 steps."\n  Second line of the quotation.', origin: 'author', link: 'https://example.com/page' })
  const read = await call('pack_read', { pack: pack.id })
  const fact = (read.facts as { says: string; quote?: string }[])[0]
  check('a fact keeps its lines and bullets', fact.says === 'The author recommends LCM with the simple schedule.\n- 8 steps\n- CFG 1.0\n\n- euler is named as an alternative', fact.says)
  check('the quotation is kept apart, with its lines', fact.quote === '"Use LCM / Simple, 8 steps."\n  Second line of the quotation.', fact.quote)
  await call('pack_fact', { pack: pack.id, about: 'clip length', says: 'Five seconds at 24 frames a second.', origin: 'tested' })
  check('a single-line fact reads as it was written', packs.get(pack.id).facts[1].says === 'Five seconds at 24 frames a second.' && packs.get(pack.id).facts[1].quote === undefined)
  r = await call('pack_fact', { pack: pack.id, about: 'sampler', says: 'x'.repeat(1600), origin: 'author' })
  check('an oversized statement is refused with its measured length', /says is 1600 characters/.test(refused(r)) && packs.get(pack.id).facts[0].says.startsWith('The author'), r)
  r = await call('pack_fact', { pack: pack.id, about: 'sampler', says: 'short', quote: 'q'.repeat(1001), origin: 'author' })
  check('an oversized quotation is refused with its measured length', /quote is 1001 characters/.test(refused(r)), r)
  r = await call('pack_fact', { pack: pack.id, about: 'sampler', says: 'LCM, 8 steps.', origin: 'author' })
  check('a new statement from the same origin still replaces the old one', !!r.replaced && packs.get(pack.id).facts.length === 2 && packs.get(pack.id).facts.find((f) => f.origin === 'author')?.quote === undefined, packs.get(pack.id).facts)

  model.close()
  console.log(failed ? `\n${failed} FAILED` : '\nall passed')
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
