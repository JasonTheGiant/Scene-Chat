/**
 * The checks of a video turn's first frame (server/firstframe.ts, pipeline.ts runDirector): a picture
 * that is already the moment after the motion's first beat (T-0030), and a picture that is still the
 * moment before a position the user's own message states as reached (T-0037). Either is directed
 * once more, told so. So is a picture that is still the moment before a contact or an activity the
 * message says is under way (T-0038), a staging that gives a figure two postures for the one
 * instant (T-0039), and a picture that already has the position a figure's first move in the video
 * ends in (T-0040). On a scratch data folder, with a made-up model that plays the director and the
 * one that is asked each question, each saying what the script hands it.
 * Run: SCENECHAT_DATA=<an empty scratch folder> SCENECHAT_OPENROUTER_BASE=http://127.0.0.1:5296 npx tsx scripts/firstframetest.ts
 */
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import * as store from '../src/server/store'
import { redirect, turnFlow } from '../src/server/pipeline'
import {
  establishedCorrection,
  establishedFaults,
  establishedMessages,
  firstFrameFaults,
  firstMoveMessages,
  parseEstablished,
  parseFirstMoves,
  parseStaging,
  parseUnderWay,
  stagingFaults,
  stagingMessages,
  underWayFaults,
  underWayMessages
} from '../src/server/firstframe'
import type { Chat, DirectorOutput } from '../src/shared/types'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')
if (!/127\.0\.0\.1:5296/.test(process.env.SCENECHAT_OPENROUTER_BASE ?? '')) throw new Error('Point SCENECHAT_OPENROUTER_BASE at the made-up model of this script.')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1500)}`}`)
}

// ---- a model that plays the director and the position check, each from its own script; '' is a call that comes back empty
interface Asked {
  system: string
  user: string
}
const script = { director: [] as string[], position: [] as string[], action: [] as string[], staging: [] as string[], move: [] as string[] }
const asked = { director: [] as Asked[], position: [] as Asked[], action: [] as Asked[], staging: [] as Asked[], move: [] as Asked[] }
const model = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const json = (v: unknown): void => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(v))
    }
    if (url.pathname.endsWith('/models')) return json({ data: [{ id: 'fake/director', name: 'Director', context_length: 200000, architecture: { input_modalities: ['text'] }, supported_parameters: [], pricing: { prompt: '0', completion: '0' } }] })
    if (url.pathname.endsWith('/chat/completions')) {
      const sent = JSON.parse(body) as { stream?: boolean; messages: { role: string; content: unknown }[] }
      const text = (role: string): string => sent.messages.filter((m) => m.role === role).map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
      const system = text('system')
      const who = /You are the DIRECTOR/.test(system)
        ? 'director'
        : /You check one thing about how a turn/.test(system)
          ? 'position'
          : /You check whether a video starts an action over/.test(system)
            ? 'action'
            : /You check whether the staging of a picture contradicts itself/.test(system)
              ? 'staging'
              : /You check the plan of a short video against its first frame/.test(system)
                ? 'move'
                : undefined
      let content = '{}'
      if (who) {
        asked[who].push({ system, user: text('user') })
        // the questions about an activity and about the staging find nothing unless a test says otherwise
        content = script[who].shift() ?? (who === 'action' || who === 'staging' || who === 'move' ? '{}' : 'THE SCRIPT RAN OUT')
      }
      if (sent.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } })}\n\n`)
        return void res.end('data: [DONE]\n\n')
      }
      return json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] })
    }
    res.writeHead(404)
    res.end()
  })
})

// ---- the story: a visitor is helped onto a stool
const STATED = 'She is now sitting on the stool, facing me.'
const MESSAGE = `I take Mara by the elbow and help her up. ${STATED} "There you go."`
const REPLY = 'Mara lets herself be steered and climbs onto the stool, settling with her hands folded in her lap. She looks up and smiles. "Thank you."'
const direction = (o: { place: string; doing: string; brief: string; motion: string; outfit?: string[] }): string =>
  JSON.stringify({
    analysis: 'Mara is helped onto the stool.',
    beat: '',
    guidance: '',
    scene: { location: 'a workshop', time: 'afternoon', mood: 'calm', present: 'Mara', description: 'Mara sits on a stool.', setting: 'The workshop is a small room of timber.' },
    world: 'A modern world.',
    scene_changed: false,
    look: '',
    look_changed: false,
    outfit: { head: [], torso: ['blue shirt'], legs: ['grey trousers'], feet: ['brown shoes'], hands: [], over: [], other: [] },
    memory: [],
    user_role: '',
    cast: [],
    image: {
      generate: true,
      aspect: 'portrait',
      view: 'front',
      character: 'subject',
      cast: [],
      user: false,
      loras: [],
      figures: [{ who: 'Mara', place: o.place, doing: o.doing }],
      prompt: o.brief,
      outfit: o.outfit ?? ['blue shirt', 'grey trousers', 'brown shoes'],
      motion: o.motion,
      shots: 'take'
    }
  })
const BEFORE = direction({
  place: 'centre of the frame, standing beside the stool',
  doing: 'being steered toward the stool by the elbow, one foot lifting to climb onto it',
  brief: 'The focal point is the stool. A medium shot of Mara as she is helped up onto the stool.',
  motion: 'Mara climbs onto the stool and settles. She folds her hands in her lap. She looks up and smiles.'
})
const AFTER = direction({
  place: 'centre of the frame, sitting on the stool, facing the camera',
  doing: 'sitting upright, hands folded in her lap, looking ahead',
  brief: 'The focal point is Mara on the stool. A medium shot of Mara sitting on the stool, facing the camera.',
  motion: 'Mara folds her hands tighter in her lap. She looks up. She smiles.'
})
const HALFWAY = direction({
  place: 'centre of the frame, sitting on the stool, facing the camera',
  doing: 'sitting upright, hands folded in her lap',
  brief: 'The focal point is Mara on the stool. A medium shot of Mara sitting on the stool, facing the camera.',
  motion: 'Mara climbs onto the stool and settles. She looks up and smiles.'
})
const found = (o: { stated?: string; picture?: string; motion?: string; conflicts?: { field: string; text: string }[] }): string =>
  JSON.stringify({ stated: o.stated ?? '', position: o.stated ? 'Mara sits on the stool, facing the camera.' : '', picture: o.picture ?? 'none', motion: o.motion ?? 'none', conflicts: o.conflicts ?? [] })
const NOT_REACHED = found({
  stated: STATED,
  picture: 'not_reached',
  motion: 'repeats',
  conflicts: [
    { field: 'staging', text: 'being steered toward the stool by the elbow' },
    { field: 'brief', text: 'as she is helped up onto the stool' },
    { field: 'motion', text: 'Mara climbs onto the stool and settles' },
    { field: 'motion', text: 'a phrase the direction does not have' }
  ]
})
const REACHED = found({ stated: STATED, picture: 'reached', motion: 'after' })
const NOTHING = found({})

async function main(): Promise<void> {
  await new Promise<void>((r) => model.listen(5296, '127.0.0.1', r))
  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  await store.saveSettings({
    comfy: { ...first.comfy, url: 'http://127.0.0.1:9', defaultPov: 'third' },
    openrouter: { ...first.openrouter, directorModel: 'fake/director', imagePromptModel: 'fake/director' }
  })
  const settings = await store.getSettings()
  const user = settings.persona.name || 'User'
  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Mara' })
  const makeChat = async (o: { message?: string; withVideo?: boolean; guide?: unknown; director?: unknown }): Promise<Chat> => {
    const chat = {
      id: store.uid(),
      characterId: char.id,
      title: 'test',
      initialScene: store.emptyScene(),
      tags: [],
      messages: [
        { id: 'open0001', role: 'assistant', sel: 0, createdAt: 1, swipes: [{ id: 's-open', content: 'Mara waits by the workbench.', status: 'done', createdAt: 1 }] },
        { id: 'user0001', role: 'user', sel: 0, createdAt: 2, swipes: [{ id: 's-user', content: o.message ?? MESSAGE, status: 'done', createdAt: 2 }] },
        { id: 'turn0001', role: 'assistant', sel: 0, createdAt: 3, swipes: [{ id: 's-turn', content: REPLY, status: 'done', createdAt: 3, model: 'fake/writer', withVideo: o.withVideo ?? true, guide: o.guide, director: o.director }] }
      ],
      createdAt: 1,
      updatedAt: 3
    } as unknown as Chat
    mkdirSync(store.chatDir(chat.id), { recursive: true })
    await store.saveChat(chat)
    return chat
  }
  type Image = DirectorOutput['image']
  const run = async (
    chat: Chat,
    directors: string[],
    positions: string[],
    more: { actions?: string[]; stagings?: string[]; moves?: string[] } = {}
  ): Promise<{ image: Image; directors: Asked[]; positions: Asked[]; actions: Asked[]; stagings: Asked[]; moves: Asked[]; left: number }> => {
    script.director = [...directors]
    script.position = [...positions]
    script.action = [...(more.actions ?? [])]
    script.staging = [...(more.stagings ?? [])]
    script.move = [...(more.moves ?? [])]
    asked.director = []
    asked.position = []
    asked.action = []
    asked.staging = []
    asked.move = []
    const r = (await redirect(chat.id, 'turn0001')) as { direction: { image: Image } }
    return { image: r.direction.image, directors: asked.director, positions: asked.position, actions: asked.action, stagings: asked.staging, moves: asked.move, left: script.director.length + script.position.length }
  }
  const chat = await makeChat({})

  // ---- the stated position: a first frame staged before it is directed once more
  let t = await run(chat, [BEFORE, AFTER], [NOT_REACHED, REACHED])
  check('a first frame staged before a position the message states is directed a second time', t.directors.length === 2 && t.positions.length === 2 && t.left === 0, { directors: t.directors.length, positions: t.positions.length })
  check('the check is given the message, the reply, the staging, the brief and the motion', [MESSAGE, REPLY, 'being steered toward the stool', 'as she is helped up onto the stool', 'Mara climbs onto the stool and settles'].every((x) => t.positions[0].user.includes(x)), t.positions[0].user)
  const told = t.directors[1].user
  check(
    'the second call names the sentence of the message and the parts of the direction that conflict with it',
    /CORRECTION/.test(told) && told.includes(`"${STATED}"`) && told.includes('image.figures (Mara) still has it coming about: "being steered toward the stool by the elbow"') && told.includes('image.prompt still has it coming about') && told.includes('image.motion tells the way into it again: "Mara climbs onto the stool and settles"') && !/CORRECTION/.test(t.directors[0].user),
    told.slice(-1400)
  )
  check('a phrase the check quotes that the direction does not have is left out', !told.includes('a phrase the direction does not have'))
  check('the second answer is the direction', /sitting on the stool/.test(t.image.figures?.[0]?.place ?? '') && t.image.motion?.startsWith('Mara folds her hands') === true, t.image)
  check('the direction says what the message states, and what happened', t.image.established?.said === STATED && t.image.firstFrame?.retry === 'passed' && t.image.firstFrame.kept === 'retry' && t.image.firstFrame.found.length === 3 && JSON.stringify(t.image.firstFrame.about) === '["position"]', t.image.firstFrame)

  // ---- a direction that starts from the position costs one short call and nothing more
  t = await run(chat, [AFTER], [REACHED])
  check('a direction that starts from the stated position is not directed again', t.directors.length === 1 && t.positions.length === 1 && !t.image.firstFrame && t.image.established?.said === STATED, t.image)

  // ---- a message that states no position
  t = await run(chat, [BEFORE], [NOTHING])
  check('when the message states no position, nothing is directed again and nothing is recorded', t.directors.length === 1 && t.positions.length === 1 && !t.image.firstFrame && !t.image.established, t.image)

  // ---- what the check names has to stand in the narration of the message
  t = await run(chat, [BEFORE], [found({ stated: 'She is now standing on the workbench.', picture: 'not_reached', motion: 'repeats' })])
  check('a sentence the message does not have is not taken as stated', t.directors.length === 1 && !t.image.firstFrame && !t.image.established, t.image)
  const spoken = await makeChat({ message: 'I take Mara by the elbow. "There. She is now sitting on the stool, facing me."' })
  t = await run(spoken, [BEFORE], [NOT_REACHED])
  check('a sentence that is only spoken in the message is not taken as stated', t.directors.length === 1 && !t.image.firstFrame && !t.image.established, t.image)

  // ---- the check fails: the turn goes on
  t = await run(chat, [BEFORE], [''])
  check('when the check comes back empty, the direction stands as it is', t.directors.length === 1 && t.positions.length === 1 && !t.image.firstFrame && /standing beside the stool/.test(t.image.figures?.[0]?.place ?? ''), t.image)
  t = await run(chat, [BEFORE], ['I cannot tell.'])
  check('when the check cannot be read, the direction stands as it is', t.directors.length === 1 && !t.image.firstFrame && !t.image.established, t.image)

  // ---- the second answer: less wrong is used, no better is not, and there is no third
  t = await run(chat, [BEFORE, HALFWAY, AFTER], [NOT_REACHED, found({ stated: STATED, picture: 'reached', motion: 'repeats', conflicts: [{ field: 'motion', text: 'Mara climbs onto the stool and settles' }] })])
  check('a second answer with less of it is used, and what is left is said', t.directors.length === 2 && t.left === 1 && t.image.firstFrame?.retry === 'still' && t.image.firstFrame.kept === 'retry' && t.image.firstFrame.left?.length === 1 && /image\.motion tells the way into it again/.test(t.image.firstFrame.left[0]), t.image.firstFrame)
  t = await run(chat, [AFTER.replace('Mara folds her hands tighter in her lap.', 'Mara stays as she is.'), BEFORE], [found({ stated: STATED, picture: 'not_reached', motion: 'after' }), NOT_REACHED])
  check('a second answer with more of it is not used: the first stands', t.directors.length === 2 && t.image.firstFrame?.kept === 'first' && t.image.firstFrame.found.length === 1 && /Mara stays as she is/.test(t.image.motion ?? ''), t.image.firstFrame)
  t = await run(chat, [BEFORE, ''], [NOT_REACHED])
  check('when the second call fails, the first answer stands', t.image.firstFrame?.retry === 'error' && t.image.firstFrame.kept === 'first' && /standing beside the stool/.test(t.image.figures?.[0]?.place ?? '') && t.image.established?.said === STATED, t.image.firstFrame)

  // ---- turns the check is not for
  const directed = await makeChat({ guide: { shot: 'Show her climbing onto the stool.' } })
  t = await run(directed, [BEFORE], [NOT_REACHED])
  check('a video the owner directed themselves is not asked about the message, only about its staging', t.directors.length === 1 && t.positions.length === 0 && t.actions.length === 0 && t.stagings.length === 1 && !t.image.firstFrame, { positions: t.positions.length, actions: t.actions.length, stagings: t.stagings.length })
  const still = await makeChat({ withVideo: false })
  t = await run(still, [BEFORE], [NOT_REACHED])
  check('a turn sent without video is not asked about at all', t.directors.length === 1 && t.positions.length === 0 && t.actions.length === 0 && t.stagings.length === 0 && !t.image.firstFrame && !t.image.established, { positions: t.positions.length, actions: t.actions.length, stagings: t.stagings.length })

  // ---- the first beat (T-0030) is checked as before, and the two can be told together
  const OPEN_ALREADY = direction({
    place: 'centre of the frame, standing',
    doing: 'standing with her blue shirt unbuttoned, hands at her sides',
    brief: 'A medium shot of Mara standing, her blue shirt hanging open.',
    motion: 'Mara unbuttons her blue shirt. She shrugs it off her shoulders.'
  })
  const STILL_CLOSED = direction({
    place: 'centre of the frame, standing',
    doing: 'standing with her fingers at the top button of her blue shirt',
    brief: 'A medium shot of Mara standing, her fingers at the top button of her blue shirt.',
    motion: 'Mara unbuttons her blue shirt. She shrugs it off her shoulders.'
  })
  const plainMessage = await makeChat({ message: 'I nod at her to go on.' })
  t = await run(plainMessage, [OPEN_ALREADY, STILL_CLOSED], [NOTHING])
  check(
    'a first frame that is already the moment after the first beat is directed again as before',
    t.directors.length === 2 && t.positions.length === 1 && t.image.firstFrame?.retry === 'passed' && JSON.stringify(t.image.firstFrame.about) === '["first-beat"]' && /But your picture already shows that done/.test(t.directors[1].user) && !/ALREADY REACHED/.test(t.directors[1].user) && !t.image.established,
    t.image.firstFrame
  )
  t = await run(plainMessage, [STILL_CLOSED], [NOTHING])
  check('a first frame before the first beat passes as before', t.directors.length === 1 && !t.image.firstFrame, t.image.firstFrame)
  const BOTH = direction({
    place: 'centre of the frame, standing beside the stool',
    doing: 'being steered toward the stool by the elbow, her blue shirt unbuttoned',
    brief: 'A medium shot of Mara as she is helped up onto the stool.',
    motion: 'Mara unbuttons her blue shirt. She climbs onto the stool and settles.'
  })
  t = await run(chat, [BOTH, AFTER], [found({ stated: STATED, picture: 'not_reached', motion: 'repeats', conflicts: [{ field: 'motion', text: 'She climbs onto the stool and settles' }] }), REACHED])
  check(
    'a direction with both faults is told both, in one second call',
    t.directors.length === 2 && JSON.stringify(t.image.firstFrame?.about) === '["first-beat","position"]' && /But your picture already shows that done/.test(t.directors[1].user) && /ALREADY REACHED/.test(t.directors[1].user) && t.image.firstFrame?.retry === 'passed',
    t.image.firstFrame
  )

  // ---- what a turn keeps is said in its flow
  const image = JSON.parse(AFTER).image as Record<string, unknown>
  const kept = await makeChat({
    director: { ...JSON.parse(AFTER), outfit: ['blue shirt', 'grey trousers', 'brown shoes'], image: { ...image, opening: true, established: { said: STATED, position: 'Mara sits on the stool.' }, firstFrame: { found: ['image.motion tells the way into it again: "Mara climbs onto the stool and settles"'], retry: 'passed', kept: 'retry', about: ['position'] } } }
  })
  let step = (await turnFlow(kept.id, 'turn0001')).steps.find((s) => s.id === 'director')
  check('the flow of a turn says why its director answered twice', /states a position as already reached/.test(step?.retried?.why ?? '') && !/first beat/.test(step?.retried?.why ?? '') && /has none of it/.test(step?.retried?.outcome ?? '') && step?.retried?.found.length === 1, step?.retried)
  const older = await makeChat({ director: { ...JSON.parse(AFTER), outfit: ['blue shirt', 'grey trousers', 'brown shoes'], image: { ...image, opening: true, firstFrame: { found: ['image.outfit already has it open: "blue shirt, open"'], retry: 'passed', kept: 'retry' } } } })
  step = (await turnFlow(older.id, 'turn0001')).steps.find((s) => s.id === 'director')
  check('a turn kept before this reads as it did', /already the moment after the video's first beat/.test(step?.retried?.why ?? '') && !/states a position/.test(step?.retried?.why ?? '') && /starts before the first beat/.test(step?.retried?.outcome ?? ''), step?.retried)

  // ---- the parts by themselves
  const before = JSON.parse(BEFORE).image as Image
  const e = parseEstablished(NOT_REACHED, MESSAGE, before)
  check('an answer is read: the sentence, the verdicts, and the phrases the direction has', e?.said === STATED && e.picture === 'not_reached' && e.motion === 'repeats' && e.conflicts.length === 3, e)
  check('an answer with a verdict and no phrase still names the part', JSON.stringify(establishedFaults(before, parseEstablished(found({ stated: STATED, picture: 'not_reached', motion: 'repeats' }), MESSAGE, before))) === JSON.stringify(['the first frame (image.figures, image.prompt) is staged before that position is reached, or partway into it', 'image.motion tells the way into that position again']))
  check('a direction that starts from the position has no fault', establishedFaults(before, parseEstablished(REACHED, MESSAGE, before)).length === 0 && establishedFaults(before, undefined).length === 0)
  check('quotation marks and case do not decide whether the sentence stands in the message', parseEstablished(found({ stated: '"she is now sitting on the stool, facing me"', picture: 'reached', motion: 'after' }), MESSAGE, before)?.said !== undefined)
  check('the correction is for the account the direction has', /image\.beats names no step/.test(establishedCorrection(user, { ...before, motion: undefined, beats: ['Mara climbs onto the stool.', 'She smiles.'] }, e!, ['x'])) && /image\.motion names no step/.test(establishedCorrection(user, before, e!, ['x'])))
  check('the question names no model and carries the settings frame', establishedMessages({ user, message: MESSAGE, reply: REPLY, image: before, frame: (x) => `${x}\n\nFRAME` })[0].content.endsWith('FRAME'))
  check('the word check of the first beat still finds the open garment', firstFrameFaults({ ...(JSON.parse(OPEN_ALREADY).image as Image), opening: true }).length > 0 && firstFrameFaults({ ...(JSON.parse(STILL_CLOSED).image as Image), opening: true }).length === 0)

  // ---- whose position it is (T-0039)
  t = await run(chat, [BEFORE, AFTER], [NOT_REACHED.replace('"position"', '"who":["Mara"],"position"'), REACHED.replace('"position"', '"who":["Mara"],"position"')])
  check('the correction says whose position it is, and that nobody else is put into it', /It is the position of Mara, and of nobody else\./.test(t.directors[1].user) && /do not put anyone into the position whom that sentence does not name/.test(t.directors[1].user) && JSON.stringify(t.image.established?.who) === '["Mara"]', t.directors[1].user.slice(-1200))
  const asFirst = establishedMessages({ user, message: MESSAGE, reply: REPLY, image: before, camera: 'first', frame: (x) => x })[0].content
  const asThird = establishedMessages({ user, message: MESSAGE, reply: REPLY, image: before, frame: (x) => x })[0].content
  check('the question asks whose position it is, and knows when the user is the camera', /"who": string\[\]/.test(asThird) && /for the persons of "who" ONLY/.test(asThird) && asFirst.includes(`the camera is ${user}'s own eyes`) && !asThird.includes('is not a figure of this picture'))

  // ---- a contact or an activity the message says is under way (T-0038)
  const SHAKING = "I take Mara's hand and start shaking it up and down, but do not pull her closer."
  const shake = await makeChat({ message: `${SHAKING} "Welcome."` })
  const REACHING = direction({
    place: 'centre of the frame, standing, facing the camera',
    doing: 'standing with her right hand half raised, about to take the hand offered to her',
    brief: 'A medium shot of Mara standing as a hand reaches toward her from the bottom edge.',
    motion: 'Mara takes the offered hand. The two hands begin to shake up and down. She smiles.'
  })
  const SHAKEN = direction({
    place: 'centre of the frame, standing, facing the camera',
    doing: 'standing with her right hand clasped in the hand that reaches in from the bottom edge, mid-shake',
    brief: 'A medium shot of Mara standing, her right hand clasped in a hand that reaches in from the bottom edge.',
    motion: 'The clasped hands keep shaking up and down. Mara smiles.'
  })
  const under = (o: { stated?: string; not?: string; picture?: string; motion?: string; conflicts?: { field: string; text: string }[] }): string =>
    JSON.stringify({ stated: o.stated ?? '', what: o.stated ? "The user is shaking Mara's hand." : '', not: o.not ?? '', picture: o.picture ?? 'none', motion: o.motion ?? 'none', conflicts: o.conflicts ?? [] })
  const BEFORE_IT = under({
    stated: SHAKING,
    not: 'do not pull her closer',
    picture: 'before',
    motion: 'starts_again',
    conflicts: [
      { field: 'staging', text: 'about to take the hand offered to her' },
      { field: 'motion', text: 'Mara takes the offered hand' },
      { field: 'motion', text: 'a phrase the direction does not have' }
    ]
  })
  const IN_IT = under({ stated: SHAKING, not: 'do not pull her closer', picture: 'under_way', motion: 'continues' })
  t = await run(shake, [REACHING, SHAKEN], [NOTHING], { actions: [BEFORE_IT, IN_IT] })
  check('a first frame staged before an activity the message says is under way is directed a second time', t.directors.length === 2 && t.actions.length === 2 && t.positions.length === 1, { directors: t.directors.length, actions: t.actions.length, positions: t.positions.length })
  const toldAction = t.directors[1]?.user ?? ''
  check(
    'the second call names the sentence, what is ruled out, and the parts of the direction that start it over',
    toldAction.includes(`ALREADY UNDER WAY when the message ends: "${SHAKING}"`) && toldAction.includes('NOT done: "do not pull her closer"') && toldAction.includes('image.figures (Mara) has it not yet begun: "about to take the hand offered to her"') && toldAction.includes('image.motion starts it over: "Mara takes the offered hand"') && !toldAction.includes('a phrase the direction does not have') && !/ALREADY REACHED/.test(toldAction),
    toldAction.slice(-1500)
  )
  check('the record says it was about an action, and what the message says is under way', JSON.stringify(t.image.firstFrame?.about) === '["action"]' && t.image.firstFrame?.retry === 'passed' && t.image.underWay?.said === SHAKING && t.image.underWay.not === 'do not pull her closer' && !t.image.established && /mid-shake/.test(t.image.figures?.[0]?.doing ?? ''), t.image)
  t = await run(shake, [SHAKEN], [NOTHING], { actions: [IN_IT] })
  check('a direction that starts in the middle of it is not directed again', t.directors.length === 1 && !t.image.firstFrame && t.image.underWay?.said === SHAKING, t.image)
  t = await run(shake, [REACHING, REACHING], [NOTHING], { actions: [BEFORE_IT, BEFORE_IT] })
  check('a second answer that still starts it over is recorded as such', t.image.firstFrame?.retry === 'still' && t.image.firstFrame.left?.length === 2, t.image.firstFrame)
  const said = await makeChat({ message: `I hold out my hand. "${SHAKING}"` })
  t = await run(said, [REACHING], [NOTHING], { actions: [BEFORE_IT] })
  check('an activity that is only spoken of in the message is not taken as under way', t.directors.length === 1 && !t.image.firstFrame && !t.image.underWay, t.image)
  t = await run(shake, [REACHING], [NOTHING], { actions: [under({})] })
  check('when the message says nothing is under way, nothing is directed again', t.directors.length === 1 && !t.image.firstFrame && !t.image.underWay, t.image)
  const reaching = JSON.parse(REACHING).image as Image
  const u = parseUnderWay(BEFORE_IT, SHAKING, reaching)
  check('an answer about an activity is read: the sentence, what is ruled out, the verdicts and the phrases', u?.said === SHAKING && u.not === 'do not pull her closer' && u.picture === 'before' && u.motion === 'starts_again' && u.conflicts.length === 2 && underWayFaults(reaching, u).length === 2, u)
  check('words ruled out that the message does not have are dropped', parseUnderWay(under({ stated: SHAKING, not: 'do not kiss her', picture: 'under_way', motion: 'continues' }), SHAKING, reaching)?.not === '')
  check('the question about an activity leaves garments and positions to the other checks', /WORN does not count here/.test(underWayMessages({ user, message: SHAKING, reply: REPLY, image: reaching, frame: (x) => x })[0].content) && /posture does not count here/.test(underWayMessages({ user, message: SHAKING, reply: REPLY, image: reaching, frame: (x) => x })[0].content))

  // ---- a staging at odds with itself (T-0039)
  const TWO_POSTURES = direction({
    place: 'centre of the frame, seated on the stool, facing the camera',
    doing: 'standing beside the stool with one foot lifting to climb onto it',
    brief: 'A medium shot of Mara standing beside the stool.',
    motion: 'Mara climbs onto the stool and settles. She looks up and smiles.'
  })
  const ONE_POSTURE = direction({
    place: 'centre of the frame, standing beside the stool, facing the camera',
    doing: 'standing with one foot lifting to climb onto the stool',
    brief: 'A medium shot of Mara standing beside the stool.',
    motion: 'Mara climbs onto the stool and settles. She looks up and smiles.'
  })
  const CONFLICT = JSON.stringify({
    conflicts: [
      { who: 'Mara', first: 'seated on the stool', second: 'standing beside the stool with one foot lifting' },
      { who: 'Mara', first: 'seated on the stool', second: 'Mara climbs onto the stool and settles' },
      { who: 'Mara', first: 'seated on the stool', second: 'a phrase the direction does not have' }
    ]
  })
  const plainTurn = await makeChat({ message: 'I point at the stool.' })
  t = await run(plainTurn, [TWO_POSTURES, ONE_POSTURE], [NOTHING], { stagings: [CONFLICT, '{"conflicts":[]}'] })
  const toldStaging = t.directors[1]?.user ?? ''
  check(
    'a staging that gives a figure two postures at once is directed a second time, told which two',
    t.directors.length === 2 && t.stagings.length === 2 && /contradicts itself/.test(toldStaging) && toldStaging.includes('image.figures (Mara) has "seated on the stool" and also has "standing beside the stool with one foot lifting": both cannot be so in one instant') && JSON.stringify(t.image.firstFrame?.about) === '["staging"]' && t.image.firstFrame?.retry === 'passed' && t.image.firstFrame.found.length === 1,
    { told: toldStaging.slice(-900), firstFrame: t.image.firstFrame }
  )
  check('the staging question is shown the frame and not what the video has happen', t.stagings[0].user.includes('PLACE: centre of the frame, seated on the stool') && t.stagings[0].user.includes('DOING: standing beside the stool') && !t.stagings[0].user.includes('Mara climbs onto the stool and settles'), t.stagings[0].user)
  const twoPostures = JSON.parse(TWO_POSTURES).image as Image
  check('a conflict is kept only when both phrases stand in the staging or the brief', parseStaging(CONFLICT, twoPostures).length === 1 && stagingFaults(parseStaging(CONFLICT, twoPostures)).length === 1 && parseStaging('no', twoPostures).length === 0)
  check('the staging question carries the settings frame', stagingMessages({ image: twoPostures, frame: (x) => `${x}\n\nFRAME` })[0].content.endsWith('FRAME'))
  t = await run(chat, [TWO_POSTURES.replace('A medium shot of Mara standing beside the stool.', 'A medium shot of Mara as she is helped up onto the stool.'), AFTER], [found({ stated: STATED, picture: 'not_reached', motion: 'repeats', conflicts: [{ field: 'brief', text: 'as she is helped up onto the stool' }] }), REACHED], { stagings: [CONFLICT] })
  check(
    'a staging at odds with itself and a stated position are told together, and the position says which instant',
    t.directors.length === 2 && JSON.stringify(t.image.firstFrame?.about) === '["position","staging"]' && /ALREADY REACHED/.test(t.directors[1].user) && /Which instant the first frame is, the correction above says/.test(t.directors[1].user) && t.image.firstFrame?.retry === 'passed',
    t.image.firstFrame
  )

  // ---- the flow of a turn names the new kinds
  const keptAction = await makeChat({
    director: { ...JSON.parse(AFTER), outfit: ['blue shirt', 'grey trousers', 'brown shoes'], image: { ...image, opening: true, underWay: { said: SHAKING, what: 'x' }, firstFrame: { found: ['image.motion starts it over: "x"', 'y'], retry: 'passed', kept: 'retry', about: ['action', 'staging'] } } }
  })
  step = (await turnFlow(keptAction.id, 'turn0001')).steps.find((s) => s.id === 'director')
  check('the flow says when it was about an activity under way or a staging at odds with itself', /a contact is made or an activity is going on/.test(step?.retried?.why ?? '') && /two postures or places/.test(step?.retried?.why ?? '') && !/states a position/.test(step?.retried?.why ?? '') && /has none of it/.test(step?.retried?.outcome ?? ''), step?.retried)

  // ---- a picture that already has the position a figure's first move ends in (T-0040)
  check('the correction of a staging at odds with itself names the first thing the video has happen', toldStaging.includes('That first thing is: "Mara climbs onto the stool and settles." A figure it moves is staged where that movement STARTS'), toldStaging.slice(-700))
  const UP_ALREADY = direction({
    place: 'centre of the frame, seated on the stool, facing the camera',
    doing: 'sitting upright with her hands folded in her lap',
    brief: 'A medium shot of Mara seated on the stool.',
    motion: 'Mara climbs onto the stool and settles. She looks up and smiles.'
  })
  const moved = (frame: string, o: { who?: string; move?: string; staged?: string } = {}): string =>
    JSON.stringify({ moves: [{ who: o.who ?? 'Mara', move: o.move ?? 'Mara climbs onto the stool and settles', from: 'standing beside the stool', to: 'seated on the stool', staged: o.staged ?? 'seated on the stool', frame }] })
  t = await run(plainTurn, [UP_ALREADY, ONE_POSTURE], [NOTHING], { moves: [moved('after'), moved('before', { staged: 'standing beside the stool' })] })
  const toldMove = t.directors[1]?.user ?? ''
  check(
    'a picture that already has the position the first move ends in is directed a second time, told so',
    t.directors.length === 2 && t.moves.length === 2 && toldMove.includes('image.figures (Mara) already has "seated on the stool", and image.motion begins with Mara\'s move into it: "Mara climbs onto the stool and settles"') && toldMove.includes('Mara still standing beside the stool, not yet seated on the stool') && /take the move out of image\.motion instead/.test(toldMove),
    toldMove.slice(-1300)
  )
  check('the record says it was about the first move, and the second answer is used', JSON.stringify(t.image.firstFrame?.about) === '["first-move"]' && t.image.firstFrame?.retry === 'passed' && t.image.firstFrame.kept === 'retry' && /standing beside the stool/.test(t.image.figures?.[0]?.place ?? ''), t.image.firstFrame)
  check('the question is shown the staging, the brief and the motion', ['PLACE: centre of the frame, seated on the stool', 'A medium shot of Mara seated on the stool.', 'Mara climbs onto the stool and settles'].every((x) => t.moves[0].user.includes(x)), t.moves[0].user)
  t = await run(plainTurn, [ONE_POSTURE], [NOTHING], { moves: [moved('before', { staged: 'standing beside the stool' })] })
  check('a first move that starts from the picture is not directed again', t.directors.length === 1 && t.moves.length === 1 && !t.image.firstFrame, t.image.firstFrame)
  t = await run(plainTurn, [UP_ALREADY], [NOTHING], { moves: [moved('partway')] })
  check('a picture in the middle of the move is not directed again', t.directors.length === 1 && !t.image.firstFrame, t.image.firstFrame)
  t = await run(plainTurn, [UP_ALREADY, UP_ALREADY], [NOTHING], { moves: [moved('after'), moved('after')] })
  check('a second answer that still has it is recorded as such', t.image.firstFrame?.retry === 'still' && t.image.firstFrame.left?.length === 1 && JSON.stringify(t.image.firstFrame.about) === '["first-move"]', t.image.firstFrame)
  // the message states the position as reached: for that person the message decides, and only the position check speaks
  t = await run(chat, [HALFWAY, AFTER], [found({ stated: STATED, picture: 'reached', motion: 'repeats', conflicts: [{ field: 'motion', text: 'Mara climbs onto the stool and settles' }] }).replace('"position"', '"who":["Mara"],"position"'), REACHED], { moves: [moved('after', { staged: 'sitting on the stool' })] })
  check(
    'for the person of a position the message states as reached, the first move is left to the position check',
    t.directors.length === 2 && JSON.stringify(t.image.firstFrame?.about) === '["position"]' && /ALREADY REACHED/.test(t.directors[1].user) && !/already has a position that the video/.test(t.directors[1].user),
    { about: t.image.firstFrame?.about, told: t.directors[1]?.user.slice(-600) }
  )
  const upAlready = JSON.parse(UP_ALREADY).image as Image
  check('a move is kept only when its phrase stands in what the video starts with', parseFirstMoves(moved('after', { move: 'Mara jumps down from the stool' }), upAlready).length === 0 && parseFirstMoves(moved('after'), upAlready).length === 1)
  check('a move is kept only when the staged phrase is that figure\'s own, or the brief\'s', parseFirstMoves(moved('after', { staged: 'a phrase the staging does not have' }), upAlready).length === 0 && parseFirstMoves(moved('after', { staged: 'A medium shot of Mara seated on the stool' }), upAlready).length === 1 && parseFirstMoves(moved('after', { who: 'Nobody' }), upAlready).length === 0)
  const twoFigures = { ...upAlready, figures: [{ who: 'Mara', place: 'left, standing beside the stool', doing: 'standing with one hand on the stool' }, { who: 'Ines', place: 'right, seated on the bench', doing: 'sitting with her arms crossed' }] } as Image
  check('the posture of one figure is not held against another', parseFirstMoves(moved('after', { staged: 'seated on the bench' }), twoFigures).length === 0 && parseFirstMoves(moved('after', { who: 'Ines', staged: 'seated on the bench' }), twoFigures).length === 1)
  check('whoever a stated position is of is left out, and so is everyone when it names nobody', parseFirstMoves(moved('after'), upAlready, ['Mara']).length === 0 && parseFirstMoves(moved('after'), upAlready, []).length === 0 && parseFirstMoves(moved('after'), upAlready, ['Ines']).length === 1)
  const inParts = { ...upAlready, motion: undefined, beats: ['Mara looks at the stool and nods.', 'Mara climbs onto the stool and settles.'] } as Image
  const partsAsked = firstMoveMessages({ image: inParts, frame: (x) => `${x}\n\nFRAME` })
  check('of a video in several parts only the first part is asked about', partsAsked[1].content.includes('Mara looks at the stool and nods.') && !partsAsked[1].content.includes('Mara climbs onto the stool') && parseFirstMoves(moved('after'), inParts).length === 0 && partsAsked[0].content.endsWith('FRAME'))
  check('gestures, reactions and later changes of position are named as no fault in the question', /trembling, breathing/.test(partsAsked[0].content) && /even when MOTION has it change position later/.test(partsAsked[0].content))
  t = await run(still, [UP_ALREADY], [NOTHING], { moves: [moved('after')] })
  check('a turn sent without video is not asked about its first move', t.moves.length === 0 && !t.image.firstFrame, { moves: t.moves.length })
  const keptMove = await makeChat({
    director: { ...JSON.parse(AFTER), outfit: ['blue shirt', 'grey trousers', 'brown shoes'], image: { ...image, opening: true, firstFrame: { found: ['x'], retry: 'passed', kept: 'retry', about: ['first-move'] } } }
  })
  step = (await turnFlow(keptMove.id, 'turn0001')).steps.find((s) => s.id === 'director')
  check('the flow says when it was about the first move', /already had a figure in the position that figure's first move in the video ends in/.test(step?.retried?.why ?? '') && /has none of it/.test(step?.retried?.outcome ?? ''), step?.retried)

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
