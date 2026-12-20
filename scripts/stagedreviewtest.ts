/**
 * A check of staged reviews in the lab: a verdict or note the owner gives (review pane, trial card)
 * waits in the queued message, staged, and the orchestrator reads none of it, not after the step in
 * progress and not through a tool that lists reviews, until the owner presses Send (sendQueued) or
 * writes a message, which takes it along. Several reviews then reach it as one message.
 * On a scratch data folder with a made-up orchestrator (its steps held until the test lets them go);
 * nothing else is called.
 * Run: SCENECHAT_DATA=<an empty scratch folder> node --import tsx scripts/stagedreviewtest.ts
 */
import { createServer, type Server } from 'node:http'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Chat } from '../src/shared/types'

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
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

// ---- a made-up orchestrator: each step's conversation is kept; a step waits while held; it calls the tools of its script, then says Done.
let script: { name: string; args: unknown }[] = []
let steps: { role: string; content: unknown }[][] = []
/** How many steps may pass in all (the rest wait), and how many have. */
let allow = Infinity
let passedSteps = 0
let waiting = 0
const model = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', async () => {
    const json = (v: unknown): void => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(v))
    }
    if (url.pathname.endsWith('/models')) return json({ data: [{ id: 'fake/loop', name: 'fake/loop', context_length: 200000, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['tools'], pricing: { prompt: '0.000001', completion: '0.000002' } }] })
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404)
      return res.end()
    }
    const sent = JSON.parse(body) as { stream?: boolean; tools?: unknown; messages: { role: string; content: unknown }[] }
    if (!sent.tools) return json({ choices: [{ message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }] })
    steps.push(sent.messages)
    waiting++
    while (passedSteps >= allow) await sleep(20)
    passedSteps++
    waiting--
    const next = script.shift()
    const usage = { prompt_tokens: 100, completion_tokens: 10, cost: 0.001 }
    const tool_calls = next ? [{ index: 0, id: `call_${steps.length}`, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.args) } }] : undefined
    if (sent.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ provider: 'Made-up', choices: [{ delta: tool_calls ? { tool_calls } : { content: 'Done.' } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: tool_calls ? 'tool_calls' : 'stop' }], usage })}\n\n`)
      return void res.end('data: [DONE]\n\n')
    }
    json({ choices: [{ message: { role: 'assistant', content: tool_calls ? '' : 'Done.', tool_calls }, finish_reason: tool_calls ? 'tool_calls' : 'stop' }], usage })
  })
})

/** What the conversation of a step holds, as one text. */
const textOf = (messages: { role: string; content: unknown }[]): string => messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
/** The owner's messages of a step: the user messages after the system text. */
const ownerLines = (messages: { role: string; content: unknown }[]): string[] => messages.filter((m) => m.role === 'user').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
const until = async (ok: () => boolean, what: string): Promise<void> => {
  for (let i = 0; i < 300 && !ok(); i++) await sleep(20)
  if (!ok()) throw new Error(`Timed out waiting for ${what}`)
}

async function main(): Promise<void> {
  const modelPort = await listen(model)
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  const store = await import('../src/server/store')
  const { encodePng } = await import('../src/server/decisions')
  const { loadConfig, saveConfig } = await import('../src/lab/config')
  const session = await import('../src/lab/session')

  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  // no ComfyUI is asked: its address is a port nothing listens on
  await store.saveSettings({ comfy: { ...first.comfy, url: 'http://127.0.0.1:9' } })
  await saveConfig({ ...(await loadConfig()), orchestratorModel: 'fake/loop', toolList: 'full' })

  // a chat with one turn and its picture, sent to the lab: the session gets the picture as an image of its own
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
        swipes: [{ id: 's1', content: 'An apple sits on the table.', status: 'done', createdAt: 2, image: { id: 'i-rec', file: 'i1.png', prompt: 'An apple on a table.', seed: 1, width: 32, height: 32, status: 'done', createdAt: 2, loras: [], mode: 't2i' } }]
      }
    ],
    createdAt: 1,
    updatedAt: 2
  } as unknown as Chat
  mkdirSync(store.chatDir(chat.id), { recursive: true })
  writeFileSync(join(store.chatDir(chat.id), 'i1.png'), encodePng(32, 32, new Uint8Array(32 * 32 * 3).fill(90)))
  await store.saveChat(chat)
  // twice: two images in one session
  const sid = await session.sendFromChat({ chat: chat.id, message: 'turn0001', note: 'Have a look.' })
  await session.whenIdle(sid)
  await session.sendFromChat({ session: sid, chat: chat.id, message: 'turn0001', note: 'And again.' })
  await session.whenIdle(sid)
  const ids = Object.keys((await session.getSession(sid)).images).sort()
  check('the session has two images to review', ids.length === 2, ids)
  const [a, b] = ids
  const queuedItem = async (): Promise<any> => (await session.getSession(sid)).items.find((i: any) => i.kind === 'user' && i.queued)

  // ---- idle: reviews are staged, no turn starts
  let before = steps.length
  await session.reviewImage(sid, a, { verdict: 'good', note: 'note-alpha' })
  await session.reviewImage(sid, b, { verdict: 'failure', note: 'note-beta' })
  await sleep(200)
  let q = await queuedItem()
  check('two reviews while idle: one queued message, staged (held), with a line for each', !!q && q.held === true && q.parts?.length === 2, q)
  check('no turn was started by them', steps.length === before && (await session.getSession(sid)).status === 'idle')

  // ---- Send: the staged message starts a turn, read as one message
  script = []
  before = steps.length
  await session.sendQueued(sid)
  await session.whenIdle(sid)
  const sentStep = steps[before]
  const lastOwner = sentStep ? ownerLines(sentStep).at(-1) ?? '' : ''
  check('Send starts a turn; its message holds both reviews', steps.length > before && lastOwner.includes(`[Review pane] ${a}`) && lastOwner.includes('note-alpha') && lastOwner.includes(`[Review pane] ${b}`) && lastOwner.includes('note-beta'), lastOwner)
  check('the message is no longer queued', !(await queuedItem()))
  check('Send with nothing staged does nothing', await session.sendQueued(sid).then(() => true, () => false))

  // ---- while it works: a review changed during a step is not read at the next step, nor through owner_reviews
  allow = passedSteps
  script = [{ name: 'owner_reviews', args: {} }, { name: 'owner_reviews', args: {} }]
  before = steps.length
  await session.send(sid, 'Go on.')
  await until(() => waiting === 1, 'the first step')
  await session.reviewImage(sid, a, { verdict: 'off-target', note: 'note-gamma' })
  q = await queuedItem()
  check('a review given while it works is staged too', !!q && q.held === true && q.parts?.length === 1, q)
  allow = passedSteps + 1
  await until(() => steps.length >= before + 2 && waiting === 1, 'the second step')
  // the second step: the owner_reviews result is in, the staged review is not
  const second = steps[before + 1]
  const secondText = textOf(second)
  check('the next step does not read the staged review as a message', !ownerLines(second).some((l) => l.includes('note-gamma')), ownerLines(second).slice(-2))
  check('owner_reviews shows the review the orchestrator knew (note-alpha), not the staged one', secondText.includes('note-alpha') && !secondText.includes('note-gamma'), secondText.slice(-1500))

  // Send while it works: read at the next step
  await session.sendQueued(sid)
  q = await queuedItem()
  check('after Send while it works, the message waits for the next step, no longer staged', !!q && !q.held, q)
  allow = Infinity
  await session.whenIdle(sid)
  const third = steps[before + 2]
  check('the step after Send reads the review as a message', !!third && ownerLines(third).some((l) => l.includes(`[Review pane] ${a}`) && l.includes('note-gamma')), third && ownerLines(third).slice(-2))
  check('and from then on owner_reviews shows it', !!third && textOf(third).includes('note-gamma'))

  // ---- a message the owner writes takes the staged reviews along
  await session.reviewImage(sid, b, { verdict: 'success', note: 'note-delta' })
  script = []
  before = steps.length
  await session.send(sid, 'Here is what I think.')
  await session.whenIdle(sid)
  const withText = steps[before] ? ownerLines(steps[before]).at(-1) ?? '' : ''
  check('a written message takes the staged review along, in the same message', withText.includes('Here is what I think.') && withText.includes('note-delta'), withText)

  // ---- taken out of the message: the review stands on the image, and the orchestrator sees it as it is
  await session.reviewImage(sid, a, { verdict: 'acceptable', note: 'note-epsilon' })
  q = await queuedItem()
  await session.unqueue(sid, q.parts[0].id)
  check('taken out, nothing is queued', !(await queuedItem()))
  script = [{ name: 'owner_reviews', args: {} }]
  before = steps.length
  await session.send(sid, 'Check the reviews.')
  await session.whenIdle(sid)
  const after = steps[before + 1]
  check('the review taken out of the message is not sent as one, but owner_reviews shows it', !!after && ownerLines(after).at(-1) === 'Check the reviews.' && textOf(after).includes('note-epsilon'), after && ownerLines(after).slice(-2))

  // ---- a staged review is kept over a reload of the session from disk
  await session.reviewImage(sid, b, { verdict: 'good', note: 'note-zeta' })
  const record = join(session.sessionDir(sid), 'session.json')
  const kept = JSON.parse((await import('node:fs')).readFileSync(existsSync(record) ? record : record.replace('session.json', 'session-private.json'), 'utf8'))
  check('on disk: the queue is not sent, and the image keeps the review the orchestrator knew', !kept.queue?.sent && kept.images[b]?.heard?.review?.note === 'note-delta' && kept.images[b]?.review?.note === 'note-zeta', { queue: kept.queue, heard: kept.images[b]?.heard })

  console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nall ${passed} passed`)
  model.closeAllConnections()
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
