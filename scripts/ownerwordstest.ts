/**
 * A check of where the quoted words of an "@when" line of the caption blocks are looked for
 * (server/rules.ts, T-0046): in what the caption is written from, and in what the owner said of the
 * turn (the message the reply answers, and the direction they gave the turn), so that a rule which
 * waits on a word of the owner's is given however the director words the turn.
 * On a scratch data folder, on a barn with a cat in it, with made-up text models: a writer, a
 * director whose wording the script sets, and a caption writer that says what the script hands it.
 * Nothing is rendered.
 * Run: SCENECHAT_DATA=<an empty scratch folder> SCENECHAT_OPENROUTER_BASE=http://127.0.0.1:5288 npx tsx scripts/ownerwordstest.ts
 */
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import * as store from '../src/server/store'
import * as rules from '../src/server/rules'
import { recaption, turnAgain } from '../src/server/pipeline'
import type { Chat } from '../src/shared/types'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')
if (!/127\.0\.0\.1:5288/.test(process.env.SCENECHAT_OPENROUTER_BASE ?? '')) throw new Error('Point SCENECHAT_OPENROUTER_BASE at the made-up text models of this script.')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1400)}`}`)
}

const RULE = '- Say how many rungs the ladder has.'
const PLAIN = 'A grey cat sits on the floor of a barn.'
const NAMED = 'A grey cat sits beside a ladder in a barn.'
const COUNTED = 'A grey cat sits beside a ladder of nine rungs in a barn.'

// ---- the made-up text models
/** How the director words the turn it is asked to direct next: the staging and the brief, and what it looks ahead to. */
let direction: { doing: string; brief: string; description?: string; beat?: string; guidance?: string } = { doing: 'sits on the floor', brief: PLAIN }
/** What the caption writer says, call by call. */
let script: string[] = []
interface Asked {
  system: string
  user: string
}
let captions: Asked[] = []
const JOBS: [RegExp, string][] = [
  [/You are the DIRECTOR/, 'director'],
  [/You write the image caption/, 'caption'],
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
    if (url.pathname.endsWith('/models')) return json({ data: ['fake/writer', 'fake/director', 'fake/caption'].map((id) => ({ id, name: id, context_length: 200000, architecture: { input_modalities: ['text'] }, supported_parameters: [], pricing: { prompt: '0', completion: '0' } })) })
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404)
      return res.end()
    }
    const sent = JSON.parse(body) as { stream?: boolean; messages: { role: string; content: unknown }[] }
    const say = (content: string): void => {
      if (sent.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ provider: 'Made-up', choices: [{ delta: { content } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } })}\n\n`)
        return void res.end('data: [DONE]\n\n')
      }
      json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } })
    }
    const text = (role: string): string => sent.messages.filter((m) => m.role === role).map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
    const job = JOBS.find(([re]) => re.test(text('system')))?.[1] ?? 'other'
    // the writer never repeats the owner's word: only the owner's own text has it
    if (job === 'writer') return say('The cat looks up, and waits.')
    if (job === 'director')
      return say(
        JSON.stringify({
          analysis: 'The cat waits.',
          scene: { location: 'a barn', time: 'noon', present: 'a grey cat', mood: 'calm', description: direction.description ?? 'A barn with a hayloft.' },
          scene_changed: false,
          look: '',
          look_changed: false,
          outfit: [],
          memory: [],
          beat: direction.beat ?? 'The cat waits.',
          guidance: direction.guidance ?? '',
          image: { generate: true, aspect: 'square', character: 'absent', figures: [{ who: 'the cat', place: 'centre', doing: direction.doing }], prompt: direction.brief }
        })
      )
    if (job === 'caption') {
      captions.push({ system: text('system'), user: text('user') })
      return say(script.shift() ?? PLAIN)
    }
    return say('{}')
  })
})

async function main(): Promise<void> {
  await new Promise<void>((r) => model.listen(5288, '127.0.0.1', r))
  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  await store.saveSettings({ openrouter: { ...first.openrouter, writerModel: 'fake/writer', directorModel: 'fake/director', imagePromptModel: 'fake/caption' } })
  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Barn' })

  const scene = (description = ''): unknown => ({ ...store.emptyScene(), location: 'a barn', description })
  const said = (id: string, text: string): unknown => ({ id, role: 'user', sel: 0, createdAt: 1, swipes: [{ id: `s-${id}`, content: text, status: 'done', createdAt: 1 }] })
  /** A reply as a chat keeps it, with a direction whose staging and brief say nothing of a ladder. */
  const reply = (id: string, o: { content?: string; video?: boolean; motion?: string; before?: string; after?: string; beat?: string; guidance?: string; guide?: unknown } = {}): unknown => ({
    id,
    role: 'assistant',
    sel: 0,
    createdAt: 2,
    swipes: [
      {
        id: `s-${id}`,
        content: o.content ?? 'The cat looks up, and waits.',
        status: 'done',
        createdAt: 2,
        model: 'fake/writer',
        kind: o.video ? 'video' : 'image',
        ...(o.video ? { withVideo: true } : {}),
        ...(o.guide ? { guide: o.guide } : {}),
        sceneBefore: scene(o.before),
        sceneAfter: scene(o.after),
        director: {
          scene: scene(o.after),
          memory: [],
          scene_changed: false,
          look: '',
          look_changed: false,
          outfit: [],
          beat: o.beat ?? '',
          guidance: o.guidance ?? '',
          image: { generate: true, aspect: 'square', prompt: '', brief: PLAIN, character: false, figures: [{ who: 'the cat', place: 'centre', doing: 'sits on the floor' }], ...(o.video ? { opening: true, motion: o.motion ?? 'The cat stretches.' } : {}) }
        }
      }
    ]
  })
  const newChat = async (messages: unknown[], more: Record<string, unknown> = {}): Promise<Chat> => {
    const chat = { id: store.uid(), characterId: char.id, title: 'test', initialScene: store.emptyScene(), tags: [], messages, createdAt: 1, updatedAt: 2, ...more } as unknown as Chat
    mkdirSync(store.chatDir(chat.id), { recursive: true })
    await store.saveChat(chat)
    return chat
  }
  const given = (c: Asked | undefined): boolean => !!c?.system.includes(RULE.slice(2))
  type Used = { lines: string; given: boolean; why: string }
  type Expected = { rule: string; oneOf: string[]; inCaption: boolean; held?: string }

  rules.setRule('caption.extra', `@when "ladder"\n${RULE}`, 'test', '', true)

  // ---- 1. the ticket's case: the owner's message has the word, and the turn is made again and again
  const asked = await newChat([said('user0001', 'I lean the ladder against the hayloft.'), reply('turn0001')])
  const chatBefore = JSON.stringify(await store.getChat(asked.id))
  const again = async (chat: Chat, message: string, d: typeof direction, says: string[] = []): Promise<{ calls: Asked[]; kept: unknown; view: Record<string, unknown> }> => {
    direction = d
    script = [...says]
    captions = []
    const made = await turnAgain(chat.id, message, { stopAfter: 'caption' }, new AbortController().signal)
    return { calls: captions, kept: made.turn.swipe.director?.image.rules?.caption, view: made.view }
  }
  let t = await again(asked, 'turn0001', { doing: 'sits beside the ladder', brief: NAMED })
  check('a director that repeats the word in its staging: the caption writer is given the rule', t.calls.length === 1 && given(t.calls[0]) && t.kept === undefined, { calls: t.calls.length, kept: t.kept })
  t = await again(asked, 'turn0001', { doing: 'sits on the floor', brief: PLAIN })
  check('a director that words the same turn without it: the caption writer is given the rule all the same', t.calls.length === 1 && given(t.calls[0]), { calls: t.calls.length, kept: t.kept })
  check('and the turn does not keep the rule as left out', t.kept === undefined, t.kept)
  check('the caption writer is not shown what the owner said, only given the rule', t.calls.length === 1 && !/ladder/i.test(t.calls[0].user) && !/I lean/.test(t.calls[0].system + t.calls[0].user))
  check('making the turn again changed nothing in the chat', JSON.stringify(await store.getChat(asked.id)) === chatBefore)

  // ---- 2. turns the rule is not for
  const other = await newChat([said('user0001', 'I open the barn door.'), reply('turn0001')])
  t = await again(other, 'turn0001', { doing: 'sits on the floor', brief: PLAIN })
  check('a turn in which nobody speaks of it is not given the rule, and keeps it as left out', t.calls.length === 1 && !given(t.calls[0]) && JSON.stringify(t.kept ?? '').includes('@when \\"ladder\\"'), t.kept)
  t = await again(other, 'turn0001', { doing: 'sits on the floor', brief: PLAIN, beat: 'Next, the cat climbs the ladder.', guidance: 'Have someone fetch a ladder.' })
  check('what the director looks ahead to (beat, guidance) does not give it', t.calls.length === 1 && !given(t.calls[0]), t.kept)

  // ---- 3. where the word is looked for, on turns as a chat keeps them
  const cases: [string, Chat, boolean, RegExp][] = [
    ["the owner's message", await newChat([said('user0001', 'I lean the LADDER against the hayloft.'), reply('turn0001')]), true, /what the owner said of the turn/],
    ["the owner's direction for the picture", await newChat([said('user0001', 'I wait.'), reply('turn0001', { guide: { shot: 'Show the ladder from below.' } })]), true, /what the owner said of the turn/],
    ["the owner's direction for the reply", await newChat([said('user0001', 'I wait.'), reply('turn0001', { guide: { reply: 'The cat eyes the ladder.' } })]), true, /what the owner said of the turn/],
    ["the owner's direction for a video", await newChat([said('user0001', 'I wait.'), reply('turn0001', { video: true, guide: { shot: 'The cat walks to the ladder.' } })]), true, /what the owner said of the turn/],
    ['the scene after the reply, as before', await newChat([said('user0001', 'I wait.'), reply('turn0001', { after: 'A ladder leans against the hayloft.' })]), true, /the text the step works from/],
    ['the scene a video opens on, as before', await newChat([said('user0001', 'I wait.'), reply('turn0001', { video: true, before: 'A ladder leans against the hayloft.' })]), true, /the text the step works from/],
    ['both the scene and the owner’s message: the scene decides', await newChat([said('user0001', 'I touch the ladder.'), reply('turn0001', { after: 'A ladder leans against the hayloft.' })]), true, /the text the step works from/],
    ['nothing at all', await newChat([said('user0001', 'I wait.'), reply('turn0001')]), false, /none of its alternatives/],
    ['only an earlier message of the owner', await newChat([said('user0000', 'I carry a ladder in.'), reply('turn0000'), said('user0001', 'I wait.'), reply('turn0001')]), false, /none of its alternatives/],
    ["only the chat's standing direction", await newChat([said('user0001', 'I wait.'), reply('turn0001')], { direction: 'There is always a ladder somewhere.' }), false, /none of its alternatives/],
    ['only the beat and the guidance', await newChat([said('user0001', 'I wait.'), reply('turn0001', { beat: 'The cat climbs the ladder.', guidance: 'Bring a ladder.' })]), false, /none of its alternatives/],
    ["only a video's motion", await newChat([said('user0001', 'I wait.'), reply('turn0001', { video: true, motion: 'The cat climbs the ladder.' })]), false, /none of its alternatives/],
    ['only the reply', await newChat([said('user0001', 'I wait.'), reply('turn0001', { content: 'The cat glances at the ladder.' })]), false, /none of its alternatives/]
  ]
  for (const [where, chat, wanted, why] of cases) {
    script = [PLAIN]
    captions = []
    const r = await recaption(chat.id, 'turn0001')
    const used = (r.rules as Used[])[0]
    check(`the word in ${where}: ${wanted ? 'given' : 'left out'}`, used?.given === wanted && why.test(used?.why ?? '') && given(captions[0]) === wanted && captions.length === 1, used)
  }

  // ---- 4. a run given for the owner's words alone is not held to its @expect lines until the caption has the word
  rules.setRule('caption.extra', `@when "ladder"\n${RULE}\n@expect "rungs"`, 'test', '', true)
  const recaptioned = async (chat: Chat, says: string[]): Promise<{ r: Record<string, unknown>; calls: Asked[]; left: number }> => {
    script = [...says]
    captions = []
    const r = await recaption(chat.id, 'turn0001')
    return { r, calls: captions, left: script.length }
  }
  const owners = cases[0][1]
  let c = await recaptioned(owners, [PLAIN, COUNTED])
  check("the owner spoke of it and the caption does not: written once, and nothing is added to it", c.calls.length === 1 && given(c.calls[0]) && String(c.r.caption).startsWith(PLAIN) && c.r.writtenAgainForExpect === undefined, c.r)
  check('the answer says that the line was not held, and why', /^no: /.test((c.r.expected as Expected[])?.[0]?.held ?? ''), c.r.expected)
  c = await recaptioned(owners, [NAMED, COUNTED])
  check('the owner spoke of it and the caption shows it without following the rule: written once more, held to the rule', c.calls.length === 2 && String(c.r.caption).startsWith(COUNTED) && /has all of it/.test((c.r.writtenAgainForExpect as { outcome?: string })?.outcome ?? '') && /^yes: /.test((c.r.expected as Expected[])?.[0]?.held ?? ''), c.r)
  c = await recaptioned(owners, [COUNTED])
  check('a caption that follows the rule costs nothing more', c.calls.length === 1 && c.r.writtenAgainForExpect === undefined && (c.r.expected as Expected[])?.[0]?.inCaption === true, c.r)
  const scenes = cases[4][1]
  c = await recaptioned(scenes, [PLAIN, COUNTED])
  check('a run given for what the caption is written from is held as it was: a caption without the words is written once more', c.calls.length === 2 && String(c.r.caption).startsWith(COUNTED) && (c.r.expected as Expected[])?.[0]?.held === undefined, c.r)
  c = await recaptioned(cases[7][1], [PLAIN, COUNTED])
  check('a turn the run is not given to is not held to anything', c.calls.length === 1 && c.r.expected === undefined && c.r.writtenAgainForExpect === undefined, c.r)
  // the same through a whole turn made again: the caption of a turn, not the lab's recaption
  t = await again(asked, 'turn0001', { doing: 'sits on the floor', brief: PLAIN }, [PLAIN, COUNTED])
  check("a turn made again: the caption that does not show what the owner spoke of is not written a second time", t.calls.length === 1 && given(t.calls[0]) && t.kept === undefined, { calls: t.calls.length, kept: t.kept })
  t = await again(asked, 'turn0001', { doing: 'sits on the floor', brief: PLAIN }, [NAMED, COUNTED])
  check('a turn made again: the caption that shows it without the rule is written a second time, and the turn keeps that', t.calls.length === 2 && /"retry":"passed"/.test(JSON.stringify(t.kept ?? '')), { calls: t.calls.length, kept: t.kept })

  // ---- 5. a condition with a tag beside the words is decided by the tag as before
  rules.setRule('caption.extra', `@when several-figures, "ladder"\n${RULE}\n@expect "rungs"`, 'test', '', true)
  c = await recaptioned(owners, [PLAIN, COUNTED])
  check('one figure, the word only in what the owner said: given for the owner’s words, not held', c.calls.length === 1 && given(c.calls[0]) && /what the owner said/.test((c.r.rules as Used[])[0]?.why ?? ''), c.r.rules)

  rules.resetRule('caption.extra', 'test')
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
