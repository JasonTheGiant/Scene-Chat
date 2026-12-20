/**
 * A reply planned before it is written (Settings openrouter.replyPlan; pipeline.ts planReply,
 * prompts.ts replyPlanMessages): the director's model writes a few lines after the owner's message,
 * and the writer is given them. On a scratch data folder, with a made-up model that plays the
 * planner, the writer and the director, each saying what the script hands it.
 * Run: SCENECHAT_DATA=<an empty scratch folder> SCENECHAT_OPENROUTER_BASE=http://127.0.0.1:5294 npx tsx scripts/replyplantest.ts
 */
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import * as store from '../src/server/store'
import { replyIsPlanned, turnAgain, turnDetail } from '../src/server/pipeline'
import { flowOf } from '../src/server/turnflow'
import type { Chat, Swipe } from '../src/shared/types'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')
if (!/127\.0\.0\.1:5294/.test(process.env.SCENECHAT_OPENROUTER_BASE ?? '')) throw new Error('Point SCENECHAT_OPENROUTER_BASE at the made-up model of this script.')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1500)}`}`)
}

// ---- a model that plays the planner, the writer and the director; the planner says what the script hands it ('ERROR': the call fails)
interface Asked {
  who: 'planner' | 'writer' | 'director'
  system: string
  user: string
}
let plans: string[] = []
let asked: Asked[] = []
const REPLY = 'Mara nods and wipes her hands on her apron. "Come in, then."'
const DIRECTION = JSON.stringify({
  analysis: 'Mara lets the visitor in.',
  beat: '',
  guidance: '',
  scene: { location: 'a workshop', time: 'afternoon', mood: 'calm', present: 'Mara', description: 'Mara stands by the door.', setting: 'The workshop is a small room of timber.' },
  world: 'A modern world.',
  scene_changed: false,
  look: '',
  look_changed: false,
  outfit: { head: [], torso: ['blue shirt'], legs: ['grey trousers'], feet: ['brown shoes'], hands: [], over: [], other: [] },
  memory: [],
  user_role: '',
  cast: [],
  image: { generate: false, aspect: 'portrait', view: 'front', character: 'subject', cast: [], user: false, loras: [], figures: [], prompt: '', outfit: ['blue shirt'] }
})
const model = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const json = (v: unknown): void => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(v))
    }
    if (url.pathname.endsWith('/models')) return json({ data: ['fake/writer', 'fake/director'].map((id) => ({ id, name: id, context_length: 200000, architecture: { input_modalities: ['text'] }, supported_parameters: [], pricing: { prompt: '0', completion: '0' } })) })
    if (url.pathname.endsWith('/chat/completions')) {
      const sent = JSON.parse(body) as { stream?: boolean; messages: { role: string; content: unknown }[] }
      const text = (role: string): string => sent.messages.filter((m) => m.role === role).map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
      const system = text('system')
      const who: Asked['who'] = /You plan one reply of an interactive story/.test(system) ? 'planner' : /You are the DIRECTOR/.test(system) ? 'director' : 'writer'
      asked.push({ who, system, user: text('user') })
      let content = who === 'director' ? DIRECTION : REPLY
      if (who === 'planner') {
        content = plans.shift() ?? 'THE SCRIPT RAN OUT'
        if (content === 'ERROR') {
          res.writeHead(500, { 'content-type': 'application/json' })
          return void res.end(JSON.stringify({ error: { message: 'made to fail' } }))
        }
      }
      if (sent.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } })}\n\n`)
        return void res.end('data: [DONE]\n\n')
      }
      return json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } })
    }
    res.writeHead(404)
    res.end()
  })
})

const MESSAGE = 'I knock on the open door and step inside. "Is this a bad time?"'
const PLAN = 'The visitor is already inside the door.\nMara looks up from the wheel, wipes her hands, waves them in.\nTwo short spoken lines, dry and friendly.\nShe is glad of the break and hides it.'

async function main(): Promise<void> {
  await new Promise<void>((r) => model.listen(5294, '127.0.0.1', r))
  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  const setPlan = async (replyPlan: 'off' | 'video' | 'all' | undefined): Promise<void> => {
    const now = await store.getSettings()
    await store.saveSettings({ comfy: { ...now.comfy, url: 'http://127.0.0.1:9' }, openrouter: { ...now.openrouter, writerModel: 'fake/writer', directorModel: 'fake/director', imagePromptModel: '', replyPlan } })
  }
  check('replies are not planned unless the settings say so', (first.openrouter.replyPlan ?? 'off') === 'off', first.openrouter.replyPlan)
  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Mara' })
  const makeChat = async (reply?: Partial<Swipe>): Promise<Chat> => {
    const chat = {
      id: store.uid(),
      characterId: char.id,
      title: 'test',
      initialScene: store.emptyScene(),
      tags: [],
      messages: [
        { id: 'open0001', role: 'assistant', sel: 0, createdAt: 1, swipes: [{ id: 's-open', content: 'Mara works at the wheel.', status: 'done', createdAt: 1 }] },
        { id: 'user0001', role: 'user', sel: 0, createdAt: 2, swipes: [{ id: 's-user', content: MESSAGE, status: 'done', createdAt: 2 }] },
        ...(reply ? [{ id: 'turn0001', role: 'assistant', sel: 0, createdAt: 3, swipes: [{ id: 's-turn', content: REPLY, status: 'done', createdAt: 3, model: 'fake/writer', kind: 'text', ...reply }] }] : [])
      ],
      createdAt: 1,
      updatedAt: 3
    } as unknown as Chat
    mkdirSync(store.chatDir(chat.id), { recursive: true })
    await store.saveChat(chat)
    return chat
  }
  const run = async (chat: Chat, which: string, script: string[]): Promise<{ swipe: Swipe; calls: Asked[]; index: number }> => {
    plans = [...script]
    asked = []
    const made = await turnAgain(chat.id, which, { sentAs: 'text' }, new AbortController().signal)
    return { swipe: made.turn.swipe, calls: asked, index: made.turn.index }
  }
  const whoWere = (calls: Asked[]): string => calls.map((c) => c.who).join(' ')
  const writerOf = (calls: Asked[]): Asked => calls.find((c) => c.who === 'writer')!
  const chat = await makeChat()

  // ---- off: as before
  await setPlan('off')
  let t = await run(chat, 'last', [PLAN])
  check('off: the writer is asked first, with no plan, and nothing is kept', whoWere(t.calls) === 'writer director' && !/PLAN FOR THIS REPLY/.test(writerOf(t.calls).system) && t.swipe.plan === undefined && !t.swipe.calls?.some((c) => c.step === 'plan'), { calls: whoWere(t.calls), plan: t.swipe.plan })

  // ---- every turn
  await setPlan('all')
  t = await run(chat, 'last', [PLAN])
  check('every turn: the plan is made before the reply is written', whoWere(t.calls) === 'planner writer director', whoWere(t.calls))
  const planner = t.calls[0]
  check('the planner is given what the writer is given: its instructions, the story and the message', planner.user.includes('# WHAT THE WRITER IS GIVEN') && planner.user.includes('You are Mara') && planner.user.includes(MESSAGE) && planner.user.includes('HARD RULE') && /Write the plan now\.$/.test(planner.user), planner.user.slice(0, 600))
  check('the writer is given the plan as this turn\'s own instruction', writerOf(t.calls).system.includes(`PLAN FOR THIS REPLY, made out of character after`) && writerOf(t.calls).system.includes(PLAN) && /It never moves the hard rule/.test(writerOf(t.calls).system), writerOf(t.calls).system.slice(-900))
  check('the plan the planner read had no plan in it', !/PLAN FOR THIS REPLY/.test(planner.user))
  check('the turn keeps its plan, and what the plan cost under a step of its own', t.swipe.plan === PLAN && t.swipe.calls?.find((c) => c.step === 'plan')?.model === 'fake/director' && t.swipe.calls?.find((c) => c.step === 'writer')?.model === 'fake/writer' && t.swipe.content === REPLY, t.swipe.calls)
  const settings = await store.getSettings()
  const flow = flowOf({ chat, message: { id: 'again' }, index: t.index, swipe: t.swipe, settings })
  const writer = flow.steps.find((s) => s.id === 'writer')
  check('the flow of the turn shows the plan on the writer step, and the two calls apart', writer?.plan === PLAN && /from a short plan/.test(writer.worksOut) && writer.parts?.length === 2 && /^The plan \(fake\/director\)$/.test(writer.parts[0].name) && writer.parts[1].name === 'The reply', writer)

  // ---- a plan is an extra
  t = await run(chat, 'last', [''])
  check('a plan that comes back empty: the reply is written without one', whoWere(t.calls) === 'planner writer director' && !/PLAN FOR THIS REPLY/.test(writerOf(t.calls).system) && t.swipe.plan === undefined && t.swipe.content === REPLY, { plan: t.swipe.plan })
  t = await run(chat, 'last', ['ERROR'])
  check('a plan whose call fails: the reply is written without one', writerOf(t.calls) !== undefined && !/PLAN FOR THIS REPLY/.test(writerOf(t.calls).system) && t.swipe.plan === undefined && t.swipe.content === REPLY && t.swipe.status !== 'error', { calls: whoWere(t.calls), status: t.swipe.status })
  t = await run(chat, 'last', ['```\n' + PLAN + '\n```'])
  check('a plan wrapped in a code fence is taken without the fence', t.swipe.plan === PLAN, t.swipe.plan)
  const flowWithout = flowOf({ chat, message: { id: 'again' }, index: t.index, swipe: { ...t.swipe, plan: undefined, calls: t.swipe.calls?.filter((c) => c.step !== 'plan') }, settings })
  check('a turn without a plan reads in its flow as it did', flowWithout.steps.find((s) => s.id === 'writer')?.plan === undefined && flowWithout.steps.find((s) => s.id === 'writer')?.parts === undefined && !/plan/.test(flowWithout.steps.find((s) => s.id === 'writer')?.worksOut ?? ''))

  // ---- the owner directed the reply: the plan is theirs
  const directed = await makeChat({ guide: { reply: 'Mara is short with the visitor: one line.' } })
  t = await run(directed, 'turn0001', [PLAN])
  check('a reply the owner directed themselves is not planned', whoWere(t.calls) === 'writer director' && /DIRECTION FOR THIS REPLY/.test(writerOf(t.calls).system) && !/PLAN FOR THIS REPLY/.test(writerOf(t.calls).system) && t.swipe.plan === undefined, whoWere(t.calls))

  // ---- only turns sent with a video
  await setPlan('video')
  t = await run(chat, 'last', [PLAN])
  check('turns with a video only: a turn sent as text is not planned', whoWere(t.calls) === 'writer director' && t.swipe.plan === undefined, whoWere(t.calls))
  check(
    'which turns are planned',
    replyIsPlanned('video', { withVideo: true }) && !replyIsPlanned('video', {}) && replyIsPlanned('all', {}) && !replyIsPlanned('off', { withVideo: true }) && !replyIsPlanned(undefined, { withVideo: true }) && !replyIsPlanned('all', { guide: { reply: 'x' } }) && replyIsPlanned('all', { guide: { shot: 'x' } })
  )

  // ---- what the lab reads of a turn
  const kept = await makeChat({ plan: PLAN })
  check('the detail of a turn has its plan', ((await turnDetail(kept.id, 'turn0001')).detail as { plan?: string }).plan === PLAN)

  console.log(failed ? `\n${failed} FAILED` : '\nall passed')
  process.exitCode = failed ? 1 : 0
  model.close()
  model.closeAllConnections()
}

void main().catch((e) => {
  console.error(e)
  process.exitCode = 1
  model.close()
  model.closeAllConnections()
})
