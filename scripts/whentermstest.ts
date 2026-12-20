/**
 * A check of "@when" lines whose condition is about what the picture shows (server/rules.ts,
 * T-0047): a fact and quoted words joined with "+", quoted words confined to a part of the
 * direction (staging:"…", motion:"…"), and the fact user-in-view. Several rules for video turns
 * stand in one block, each under its own "@when" line: what the caption writer is given of them, and
 * which "@expect" lines it is held to, turn by turn, with the case the ticket was about first: a
 * video turn (the fact every one of them waits on is true) that one rule's own precondition is
 * false for.
 * On a scratch data folder, on a barn with a cat in it, with made-up text models: a writer, a
 * director whose staging the script sets, and a caption writer that says what the script hands it.
 * Nothing is rendered. The picture pack is that of picturefixtures.ts's made-up picture workflow, adopted and
 * set (the app has no built-in graph).
 * Run: SCENECHAT_DATA=<an empty scratch folder> SCENECHAT_OPENROUTER_BASE=http://127.0.0.1:5289 npx tsx scripts/whentermstest.ts
 */
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import { adoptPictureFixtures, fixtureComfy } from './picturefixtures'
import * as store from '../src/server/store'
import * as rules from '../src/server/rules'
import { recaption, turnAgain } from '../src/server/pipeline'
import type { Chat } from '../src/shared/types'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')
if (!/127\.0\.0\.1:5289/.test(process.env.SCENECHAT_OPENROUTER_BASE ?? '')) throw new Error('Point SCENECHAT_OPENROUTER_BASE at the made-up text models of this script.')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1600)}`}`)
}

// the rules of the block: one for every video, and three that are for some videos only
const EVERY = '- Every picture names the barn.'
const VIDEO = '- Say that the cat has not moved yet.'
const HAND = '- Say where the hand enters the frame.'
const LANTERN = '- Say what the lantern lights.'
const TAIL = '- Every picture names the light.'
const BLOCK = [
  EVERY,
  '@when with-video',
  VIDEO,
  '@expect "not moved"',
  '@when with-video+user-in-view+staging:"stroke", with-video+user-in-view+motion:"stroke"',
  HAND,
  '@expect "bottom edge"',
  '@expect "reaches in"',
  '@when with-video+staging:"lantern"',
  LANTERN,
  '@expect "lit by"',
  '@always',
  TAIL
].join('\n')

const PLAIN = 'A grey cat sits in a barn and has not moved yet.'
const FRAMED = 'A grey cat sits in a barn and has not moved yet. A hand reaches in from the bottom edge.'
const BARE = 'A grey cat sits in a barn.'

// ---- the made-up text models
/** What the director stages of the turn it is asked to direct next. */
let staging: { who: string; place: string; doing: string }[] = [{ who: 'the cat', place: 'centre', doing: 'sits on the floor' }]
/** What the caption writer says, call by call. */
let script: string[] = []
interface Asked {
  system: string
  user: string
}
let captions: Asked[] = []
let directions: Asked[] = []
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
    if (job === 'writer') return say('The cat looks up, and waits.')
    if (job === 'director') {
      directions.push({ system: text('system'), user: text('user') })
      return say(
        JSON.stringify({
          analysis: 'The cat waits.',
          scene: { location: 'a barn', time: 'noon', present: 'a grey cat', mood: 'calm', description: 'A barn with a hayloft.' },
          scene_changed: false,
          look: '',
          look_changed: false,
          outfit: [],
          memory: [],
          beat: 'The cat waits.',
          guidance: '',
          image: { generate: true, aspect: 'square', view: 'front', character: 'absent', figures: staging, prompt: 'A grey cat in a barn.' }
        })
      )
    }
    if (job === 'caption') {
      captions.push({ system: text('system'), user: text('user') })
      return say(script.shift() ?? PLAIN)
    }
    return say('{}')
  })
})

async function main(): Promise<void> {
  await new Promise<void>((r) => model.listen(5289, '127.0.0.1', r))
  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  // the app has no built-in picture graph: the picture pack (whose caption blocks are read) is the made-up picture workflow's
  adoptPictureFixtures(await import('../src/server/pictures'))
  await store.saveSettings({ comfy: { ...first.comfy, ...fixtureComfy() }, openrouter: { ...first.openrouter, writerModel: 'fake/writer', directorModel: 'fake/director', imagePromptModel: 'fake/caption' }, persona: { ...first.persona, name: 'Alex' } })
  // the card names a lantern: a word that stands in what every caption of this character is written from
  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Barn', appearance: 'A grey barn cat. A lantern-yellow collar.' })

  const scene = (): unknown => ({ ...store.emptyScene(), location: 'a barn', description: 'A barn with a hayloft.' })
  const said = (id: string, text: string): unknown => ({ id, role: 'user', sel: 0, createdAt: 1, swipes: [{ id: `s-${id}`, content: text, status: 'done', createdAt: 1 }] })
  const CAT = { who: 'the cat', place: 'centre', doing: 'sits on the floor' }
  interface Turn {
    video?: boolean
    figures?: { who: string; place: string; doing: string }[]
    brief?: string
    motion?: string
    /** The caption a separate caption writer wrote for the turn before: what image.prompt holds by now. */
    caption?: string
    role?: string
    user?: boolean
  }
  /** A reply as a chat keeps it, with the direction the case is about. */
  const reply = (id: string, o: Turn = {}): unknown => ({
    id,
    role: 'assistant',
    sel: 0,
    createdAt: 2,
    swipes: [
      {
        id: `s-${id}`,
        content: 'The cat looks up, and waits.',
        status: 'done',
        createdAt: 2,
        model: 'fake/writer',
        kind: o.video ? 'video' : 'image',
        ...(o.video ? { withVideo: true } : {}),
        sceneBefore: scene(),
        sceneAfter: scene(),
        director: {
          scene: scene(),
          memory: [],
          scene_changed: false,
          look: '',
          look_changed: false,
          outfit: [],
          beat: '',
          guidance: '',
          ...(o.role ? { user_role: o.role } : {}),
          image: {
            generate: true,
            aspect: 'square',
            prompt: o.caption ?? '',
            brief: o.brief ?? 'A grey cat in a barn.',
            figures: o.figures ?? [CAT],
            ...(o.user ? { user: true } : {}),
            ...(o.video ? { opening: true, motion: o.motion ?? 'The cat stretches.' } : {})
          }
        }
      }
    ]
  })
  const newChat = async (messages: unknown[], more: Record<string, unknown> = {}): Promise<Chat> => {
    const chat = { id: store.uid(), characterId: char.id, title: 'test', initialScene: store.emptyScene(), tags: [], povOverride: 'first', messages, createdAt: 1, updatedAt: 2, ...more } as unknown as Chat
    mkdirSync(store.chatDir(chat.id), { recursive: true })
    await store.saveChat(chat)
    return chat
  }
  const turn = (o: Turn, owner = 'I wait.', more: Record<string, unknown> = {}): Promise<Chat> => newChat([said('user0001', owner), reply('turn0001', o)], more)
  const has = (c: Asked | undefined, rule: string): boolean => !!c?.system.includes(rule.slice(2))
  type Used = { lines: string; given: boolean; why: string }
  type Expected = { rule: string; oneOf: string[]; inCaption: boolean; held?: string }
  interface Result {
    r: Record<string, unknown>
    calls: Asked[]
    /** Which of the rules the caption writer was given, first call. */
    given: string
    /** The words of the "@expect" lines it was held to. */
    held: string
  }
  const letters = (c: Asked | undefined): string => [has(c, EVERY) ? 'E' : '', has(c, VIDEO) ? 'V' : '', has(c, HAND) ? 'H' : '', has(c, LANTERN) ? 'L' : '', has(c, TAIL) ? 'T' : ''].join('')
  const recaptioned = async (chat: Chat, says: string[]): Promise<Result> => {
    script = [...says]
    captions = []
    const r = await recaption(chat.id, 'turn0001')
    return { r, calls: captions, given: letters(captions[0]), held: ((r.expected as Expected[] | undefined) ?? []).map((e) => e.oneOf.join('|')).join(', ') }
  }
  const HAND_IN = { who: "Alex's right hand", place: 'bottom edge', doing: "strokes the cat's back" }
  const HAND_IDLE = { who: "Alex's right hand", place: 'bottom edge', doing: 'rests on the floor' }

  // rule isolation: caption.extra is told as the picture pack's own text; the test writes it there too (and as the archived shared text, whose checks it reads)
  const packsMod = await import('../src/server/packs')
  packsMod.ensurePictures('test')
  const picPack = packsMod.ofPicture(await store.getSettings())!.id
  const setCaptionExtra = (text: string): ReturnType<typeof rules.setRule> => {
    const view = rules.setRule('caption.extra', text, 'test', '', true)
    if (text.trim()) packsMod.writeText(picPack, 'caption.extra', text, { origin: 'tested', tested: true }, 'test', 'test')
    else packsMod.clearText(picPack, 'caption.extra', 'test')
    return view
  }
  const resetCaptionExtra = (): void => {
    rules.resetRule('caption.extra', 'test')
    packsMod.clearText(picPack, 'caption.extra', 'test')
  }
  setCaptionExtra(BLOCK)
  const view = rules.getRule('caption.extra')
  check('the block reads as four runs with their own conditions, and has nothing wrong with it', view.sections?.length === 5 && !view.problems?.length && view.sections[2].when.startsWith('with-video+user-in-view+staging:"stroke"') && view.sections[2].expects?.length === 2, view.sections)

  // ---- 1. the ticket's case: a video turn, one figure, nothing of the user in the picture
  const alone = await turn({ video: true })
  let c = await recaptioned(alone, [PLAIN, FRAMED])
  check('a video turn without the user in the picture: the rule for every video is given, the rule for a hand is not', c.given === 'EVT', { given: c.given, rules: c.r.rules })
  check('it is held to the "@expect" line of the rule for every video, and to none of the hand rule', c.held === 'not moved', c.r.expected)
  check('its caption is written once, and nothing of a hand is added to it', c.calls.length === 1 && String(c.r.caption).startsWith(PLAIN) && !/hand|bottom edge/.test(String(c.r.caption)) && c.r.writtenAgainForExpect === undefined, c.r)
  const used = (c.r.rules as Used[]).find((u) => u.lines.includes('user-in-view'))
  check('the answer says the run was left out, and the other video run why it was given', used?.given === false && /none of its alternatives/.test(used.why) && (c.r.rules as Used[])[0]?.why === 'with-video holds for the turn', c.r.rules)
  for (let i = 0; i < 3; i++) c = await recaptioned(alone, [PLAIN, FRAMED])
  check('and again, three more times: the same', c.given === 'EVT' && c.held === 'not moved' && c.calls.length === 1, c.r)
  c = await recaptioned(alone, [BARE, PLAIN])
  check('the rule for every video is still enforced there: a caption without its words is written once more', c.calls.length === 2 && String(c.r.caption).startsWith(PLAIN) && c.held === 'not moved', c.r)
  c = await recaptioned(alone, ['A grey cat sits in a barn and has not moved yet. Someone strokes it by lantern light.'])
  check('a caption that then has the words of a run left out for a fact, or for words of the staging, is not written again with it', c.calls.length === 1 && c.r.writtenTwice === undefined && c.given === 'EVT', c.r)

  // ---- 2. the precondition holds: the rule is given and enforced
  const stroking = await turn({ video: true, figures: [CAT, HAND_IN] })
  c = await recaptioned(stroking, [PLAIN, FRAMED])
  check("the user's hand staged in the picture, and the staging has the word: the hand rule is given", c.given === 'EVHT', { given: c.given, rules: c.r.rules })
  check('and enforced: both of its "@expect" lines are in force, and a caption without their words is written once more', c.held === 'not moved, bottom edge, reaches in' && c.calls.length === 2 && String(c.r.caption).startsWith(FRAMED) && /has all of it/.test((c.r.writtenAgainForExpect as { outcome?: string })?.outcome ?? ''), c.r)
  check('the reason names the whole alternative', /^with-video\+user-in-view\+staging:"stroke" holds for the turn$/.test((c.r.rules as Used[]).find((u) => u.lines.includes('user-in-view'))?.why ?? ''), c.r.rules)
  c = await recaptioned(stroking, [FRAMED])
  check('a caption that follows it costs nothing more', c.calls.length === 1 && c.r.writtenAgainForExpect === undefined, c.r)
  c = await recaptioned(await turn({ video: true, figures: [CAT, HAND_IDLE], motion: 'The hand strokes the cat from head to tail.' }), [FRAMED])
  check('the word only in what the video does after the first frame: given by the motion alternative', c.given === 'EVHT' && /motion:"stroke" holds for the turn$/.test((c.r.rules as Used[]).find((u) => u.lines.includes('user-in-view'))?.why ?? ''), c.r.rules)
  c = await recaptioned(await turn({ video: true, figures: [CAT, { who: "the farmhand's hand", place: 'bottom edge', doing: 'strokes the cat' }], role: 'farmhand' }), [FRAMED])
  check('the user staged under the role the story gives them: the same', c.given === 'EVHT', c.r.rules)
  c = await recaptioned(await turn({ video: true, figures: [{ who: 'the cat', place: 'left', doing: 'is stroked' }, { who: 'Alex', place: 'right', doing: 'strokes the cat' }], user: true }, 'I wait.', { povOverride: 'third' }), [FRAMED])
  check('third person, the user a figure of the picture: the same', c.given === 'EVHT', c.r.rules)

  // ---- 3. turns one part of the precondition is false for
  const parts: [string, Turn, string, string][] = [
    ['the word in the staging, but nothing of the user in the picture', { video: true, figures: [{ who: 'the cat', place: 'centre', doing: 'strokes its own whiskers' }] }, 'I wait.', 'EVT'],
    ["the user's hand in the picture, but the word nowhere in the staging or the motion", { video: true, figures: [CAT, HAND_IDLE] }, 'I wait.', 'EVT'],
    ['the word only in what the owner said of the turn', { video: true, figures: [CAT, HAND_IDLE] }, 'I stroke the cat.', 'EVT'],
    ['the word only in the shot brief, which is part of the staging',{ video: true, figures: [CAT, HAND_IDLE], brief: 'A hand strokes a grey cat in a barn.' }, 'I wait.', 'EVHT'],
    ['the word only in the caption written for the turn before, which is not the staging', { video: true, figures: [CAT, HAND_IDLE], caption: 'A hand strokes a grey cat.' }, 'I wait.', 'EVT'],
    ['the whole precondition but for the video', { figures: [CAT, HAND_IN] }, 'I wait.', 'ET'],
    ['a picture turn with nothing of it', {}, 'I wait.', 'ET']
  ]
  for (const [what, o, owner, wanted] of parts) {
    c = await recaptioned(await turn(o, owner), [FRAMED])
    check(`${what}: ${wanted.includes('H') ? 'given' : 'left out'}`, c.given === wanted && c.calls.length === 1 && c.held.includes('bottom edge') === wanted.includes('H') && c.held.includes('not moved') === wanted.includes('V'), { given: c.given, held: c.held, rules: c.r.rules })
  }

  // ---- 4. words of the staging are not the words of the card
  c = await recaptioned(alone, [PLAIN])
  check('a word the card has (every caption of this character is written from it) does not give a run that looks in the staging', !c.given.includes('L') && !c.held.includes('lit by'), c.r.rules)
  c = await recaptioned(await turn({ video: true, figures: [{ who: 'the cat', place: 'centre', doing: 'sits beside a lantern' }] }), [PLAIN, 'A grey cat, not moved yet, lit by a lantern in a barn.'])
  check('the word in the staging gives it, and it is enforced', c.given === 'EVLT' && c.held === 'not moved, lit by' && c.calls.length === 2, c.r)
  setCaptionExtra(`@when "lantern"\n${LANTERN}`)
  c = await recaptioned(alone, [PLAIN])
  check('the same word without a part is looked for in everything the caption is written from, as before: the card gives it', c.given === 'L' && /the text the step works from/.test((c.r.rules as Used[])[0]?.why ?? ''), c.r.rules)

  // ---- 5. a fact joined to words that are looked for everywhere: the second writing after a miss
  setCaptionExtra(`@when with-video+"ladder"\n${HAND}`)
  c = await recaptioned(alone, ['A grey cat sits by a ladder in a barn.', PLAIN])
  check('a video turn left out for the word alone, and the caption then has the word: written once more with the rule', c.calls.length === 2 && !has(c.calls[0], HAND) && has(c.calls[1], HAND) && typeof c.r.writtenTwice === 'string', c.r)
  c = await recaptioned(await turn({}), ['A grey cat sits by a ladder in a barn.', PLAIN])
  check('a picture turn, where the fact does not hold: the word in the caption changes nothing', c.calls.length === 1 && c.r.writtenTwice === undefined, c.r)
  c = await recaptioned(await turn({ video: true }, 'I fetch the ladder.'), [PLAIN])
  check('a video turn and the word in what the owner said: given for the owner’s words, as a word alone is', has(c.calls[0], HAND) && /"ladder" stands in what the owner said of the turn/.test((c.r.rules as Used[])[0]?.why ?? ''), c.r.rules)
  c = await recaptioned(await turn({}, 'I fetch the ladder.'), [PLAIN])
  check('a picture turn and the word in what the owner said: left out, since the fact does not hold', !has(c.calls[0], HAND), c.r.rules)

  // ---- 6. a turn that is made: the director has not staged anything when it is asked, the caption writer has its staging
  setCaptionExtra(`@when user-in-view+staging:"stroke"\n${HAND}\n@expect "bottom edge"`)
  rules.setRule('director.extra', `@when user-in-view+staging:"stroke"\n- Frame the hand from the side.\n@expect view=side`, 'test', '', true)
  const made = await turn({})
  const again = async (figures: typeof staging, says: string[]): Promise<{ calls: Asked[]; directed: Asked[]; kept: unknown }> => {
    staging = figures
    script = [...says]
    captions = []
    directions = []
    const out = await turnAgain(made.id, 'turn0001', { stopAfter: 'caption' }, new AbortController().signal)
    return { calls: captions, directed: directions, kept: out.turn.swipe.director?.image.rules }
  }
  let t = await again([CAT], [PLAIN, FRAMED])
  check('the director is given a rule that waits on its own staging, which it has yet to write', t.directed.length >= 1 && t.directed[0].system.includes('Frame the hand from the side.'), { directed: t.directed.length })
  check('a staging without the user: the direction is not held to the rule (directed once), and the caption writer is not given its rule', t.directed.length === 1 && t.calls.length === 1 && !has(t.calls[0], HAND) && JSON.stringify(t.kept ?? '').includes('user-in-view'), { directed: t.directed.length, captions: t.calls.length, kept: t.kept })
  t = await again([CAT, HAND_IN], [PLAIN, FRAMED])
  check('a staging with the user stroking: the direction is held to the rule (directed once more), and the caption writer is given its rule and held to it', t.directed.length === 2 && t.calls.length === 2 && has(t.calls[0], HAND), { directed: t.directed.length, captions: t.calls.length, kept: t.kept })

  // ---- 7. what cannot be read is refused, and nothing is written
  const before = rules.getRule('caption.extra').text
  const refused = (text: string): boolean => {
    try {
      setCaptionExtra(text)
      return false
    } catch {
      return rules.getRule('caption.extra').text === before
    }
  }
  check('a part of the direction that is none: refused', refused(`@when brief:"stroke"\n${HAND}`))
  check('words too short to look for, joined to a fact: refused', refused(`@when with-video+"ab"\n${HAND}`))
  check('a name that is neither fact nor tag, joined to words: refused', refused(`@when no-such-thing+staging:"stroke"\n${HAND}`))
  check('nothing after a plus: refused', refused(`@when with-video+\n${HAND}`))

  resetCaptionExtra()
  rules.resetRule('director.extra', 'test')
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
