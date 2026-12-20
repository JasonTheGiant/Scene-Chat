/**
 * A direction held to the "@expect" lines of director.extra (T-0041: rules.ts, pipeline.ts directed),
 * and a video that lets go of an object its first frame does not show held (T-0042: firstframe.ts
 * releasedMessages), asked of the direction and of the caption with its motion prompt. On a scratch
 * data folder, with a made-up model that plays the director, the motion writer and the one that is
 * asked the question, each saying what the script hands it.
 * Run: SCENECHAT_DATA=<an empty scratch folder> SCENECHAT_OPENROUTER_BASE=http://127.0.0.1:5297 npx tsx scripts/directionchecktest.ts
 */
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import * as store from '../src/server/store'
import * as rules from '../src/server/rules'
import * as rulesets from '../src/server/rulesets'
import { redirect, turnFlow, videoPrompt } from '../src/server/pipeline'
import { parseReleased, releasedFaults, releasedMessages } from '../src/server/firstframe'
import type { Chat, DirectorOutput } from '../src/shared/types'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')
if (!/127\.0\.0\.1:5297/.test(process.env.SCENECHAT_OPENROUTER_BASE ?? '')) throw new Error('Point SCENECHAT_OPENROUTER_BASE at the made-up model of this script.')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1800)}`}`)
}

interface Asked {
  system: string
  user: string
}
type Role = 'director' | 'released' | 'motion'
const script: Record<Role, string[]> = { director: [], released: [], motion: [] }
const asked: Record<Role, Asked[]> = { director: [], released: [], motion: [] }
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
      const who: Role | undefined = /You are the DIRECTOR/.test(system) ? 'director' : /moves an object away that its first frame does not show/.test(system) ? 'released' : /You write the motion prompt/.test(system) ? 'motion' : undefined
      // every other question of a video turn's first frame finds nothing
      let content = '{}'
      if (who) {
        asked[who].push({ system, user: text('user') })
        content = script[who].shift() ?? (who === 'released' ? '{"things":[]}' : 'THE SCRIPT RAN OUT')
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

// ---- the story: a cook at a stove is called to the window
const MESSAGE = 'I wave at Mara from the window. "Come and look at this."'
const REPLY = 'The wooden spoon clatters into the pot as Mara turns from the stove. She wipes her hands on her apron and walks over to the window. "What is it?"'
const direction = (o: { doing: string; brief: string; motion: string; view?: string; aspect?: string; tags?: string[]; place?: string }): string =>
  JSON.stringify({
    analysis: 'Mara is called to the window.',
    beat: '',
    guidance: '',
    scene: { location: 'a kitchen', time: 'afternoon', mood: 'calm', present: 'Mara', description: 'Mara cooks.', setting: 'The kitchen is a small room with a stove.' },
    world: 'A modern world.',
    scene_changed: false,
    look: '',
    look_changed: false,
    outfit: { head: [], torso: ['blue shirt', 'white apron'], legs: ['grey trousers'], feet: ['brown shoes'], hands: [], over: [], other: [] },
    memory: [],
    user_role: '',
    cast: [],
    image: {
      generate: true,
      aspect: o.aspect ?? 'portrait',
      night: false,
      view: o.view ?? 'front',
      character: 'subject',
      cast: [],
      user: false,
      loras: [],
      tags: o.tags ?? [],
      figures: [{ who: 'Mara', place: o.place ?? 'centre of the frame, standing at the stove', doing: o.doing }],
      prompt: o.brief,
      outfit: ['blue shirt', 'white apron', 'grey trousers', 'brown shoes'],
      motion: o.motion,
      shots: 'take',
      video_night: false
    }
  })
const DROPS = 'The wooden spoon drops from her hand into the pot. Mara turns from the stove. She wipes her hands on her apron and walks to the window.'
const WITHOUT = direction({ doing: 'standing with one hand on the edge of the stove, looking at the pot', brief: 'A medium shot of Mara at the stove.', motion: DROPS })
const HELD = direction({ doing: 'stirring the pot with a wooden spoon in her right hand', brief: 'A medium shot of Mara at the stove, a wooden spoon in her hand.', motion: DROPS })
const TAKEN_OUT = direction({ doing: 'standing with one hand on the edge of the stove, looking at the pot', brief: 'A medium shot of Mara at the stove.', motion: 'Mara turns from the stove. She wipes her hands on her apron and walks to the window.' })
const thing = (picture: string, o: { release?: string; shown?: string } = {}): string =>
  JSON.stringify({ things: [{ thing: 'the wooden spoon', from: "in Mara's right hand", leaves: o.release ?? 'The wooden spoon drops from her hand into the pot', picture, shown: o.shown ?? '' }] })
const NONE = '{"things":[]}'

async function main(): Promise<void> {
  await new Promise<void>((r) => model.listen(5297, '127.0.0.1', r))
  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  await store.saveSettings({
    comfy: { ...first.comfy, url: 'http://127.0.0.1:9', defaultPov: 'third' },
    openrouter: { ...first.openrouter, directorModel: 'fake/director', imagePromptModel: 'fake/director' }
  })
  // a made-up alternate, so an @expect line can name an alternate's video (video_night)
  rulesets.saveTag({ name: 'night', about: 'Moonlit scenes', kind: 'alternate', when: 'The scene is lit only by moonlight.' }, 'test')
  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Mara' })
  const makeChat = async (o: { withVideo?: boolean; guide?: unknown; director?: unknown; image?: unknown } = {}): Promise<Chat> => {
    const chat = {
      id: store.uid(),
      characterId: char.id,
      title: 'test',
      initialScene: store.emptyScene(),
      tags: [],
      messages: [
        { id: 'open0001', role: 'assistant', sel: 0, createdAt: 1, swipes: [{ id: 's-open', content: 'Mara stands at the stove.', status: 'done', createdAt: 1 }] },
        { id: 'user0001', role: 'user', sel: 0, createdAt: 2, swipes: [{ id: 's-user', content: MESSAGE, status: 'done', createdAt: 2 }] },
        { id: 'turn0001', role: 'assistant', sel: 0, createdAt: 3, swipes: [{ id: 's-turn', content: REPLY, status: 'done', createdAt: 3, model: 'fake/writer', withVideo: o.withVideo ?? true, guide: o.guide, director: o.director, image: o.image }] }
      ],
      createdAt: 1,
      updatedAt: 3
    } as unknown as Chat
    mkdirSync(store.chatDir(chat.id), { recursive: true })
    await store.saveChat(chat)
    return chat
  }
  type Image = DirectorOutput['image']
  const run = async (chat: Chat, directors: string[], released: string[] = []): Promise<{ image: Image; directors: Asked[]; released: Asked[]; heldTo: unknown }> => {
    script.director = [...directors]
    script.released = [...released]
    asked.director = []
    asked.released = []
    const r = (await redirect(chat.id, 'turn0001')) as { direction: { image: Image }; heldTo?: unknown }
    return { image: r.direction.image, directors: asked.director, released: asked.released, heldTo: r.heldTo }
  }
  const chat = await makeChat()
  const still = await makeChat({ withVideo: false })

  // ================================================================ T-0042: an object the video lets go of
  let t = await run(chat, [WITHOUT, TAKEN_OUT], [thing('absent'), NONE])
  const told = t.directors[1]?.user ?? ''
  check('a video that lets go of an object the picture does not show is directed a second time', t.directors.length === 2 && t.released.length === 2, { directors: t.directors.length, released: t.released.length })
  check(
    'the second call names the object, the phrase and the two ways out',
    told.includes('image.motion has the wooden spoon leave its place (in Mara\'s right hand): "The wooden spoon drops from her hand into the pot", and the first frame does not show it') && /\(a\) What happens to it is something this moment is about/.test(told) && /\(b\) It is incidental, or your instructions keep it out of the picture/.test(told),
    told.slice(-1500)
  )
  check('the record says it was about something let go of, and the second answer is used', JSON.stringify(t.image.firstFrame?.about) === '["released"]' && t.image.firstFrame?.retry === 'passed' && t.image.firstFrame.kept === 'retry' && !/spoon/.test(t.image.motion ?? ''), t.image.firstFrame)
  check('the question is shown the staging, the brief and the motion', ['DOING: standing with one hand on the edge of the stove', 'A medium shot of Mara at the stove.', '# MOTION\nThe wooden spoon drops from her hand into the pot.'].every((x) => t.released[0].user.includes(x)), t.released[0]?.user)
  t = await run(chat, [WITHOUT, HELD], [thing('absent'), thing('there')])
  check('a second answer that stages the object as held passes as well', t.image.firstFrame?.retry === 'passed' && /wooden spoon in her right hand/.test(t.image.figures?.[0]?.doing ?? '') && /spoon drops/.test(t.image.motion ?? ''), t.image.firstFrame)
  t = await run(chat, [HELD], [thing('there')])
  check('an object the picture shows held is not directed again', t.directors.length === 1 && t.released.length === 1 && !t.image.firstFrame, t.image.firstFrame)
  t = await run(chat, [TAKEN_OUT], [NONE])
  check('a video that lets go of nothing is not directed again', t.directors.length === 1 && !t.image.firstFrame, t.image.firstFrame)
  t = await run(chat, [WITHOUT, WITHOUT], [thing('absent'), thing('absent')])
  check('a second answer that still has it is recorded as such', t.image.firstFrame?.retry === 'still' && t.image.firstFrame.left?.length === 1 && t.image.firstFrame.kept === 'retry', t.image.firstFrame)
  t = await run(chat, [WITHOUT], [thing('absent', { release: 'Mara flings the spoon across the room' })])
  check('an answer whose phrase does not stand in the motion finds nothing', t.directors.length === 1 && !t.image.firstFrame, t.image.firstFrame)
  t = await run(still, [WITHOUT], [thing('absent')])
  check('a turn sent without video is not asked', t.released.length === 0 && !t.image.firstFrame, { released: t.released.length })
  const picture = 'STAGING\n- Mara\n    DOING: looking at the pot\n\nSHOT BRIEF\nA wooden spoon lies on the counter.'
  const elsewhere = parseReleased(thing('elsewhere', { shown: 'A wooden spoon lies on the counter' }), picture, DROPS)
  check('an object the picture has somewhere else is said so, with the phrase', elsewhere[0]?.picture === 'elsewhere' && releasedFaults('image.motion', elsewhere)[0].includes('does not show it there: it has "A wooden spoon lies on the counter"'), elsewhere)
  check('one said to be elsewhere whose phrase the picture does not have counts as not shown', parseReleased(thing('elsewhere', { shown: 'a phrase the picture does not have' }), picture, DROPS)[0]?.picture === 'absent')
  check('an answer that cannot be read finds nothing', parseReleased('not json', picture, DROPS).length === 0 && parseReleased('{"things":"x"}', picture, DROPS).length === 0)
  const question = releasedMessages({ picture, motion: DROPS, frame: (x) => `${x}\n\nFRAME` })
  check('the question leaves out what is worn, what is only gripped where it stands, and what is picked up first', /Something WORN is not this question/.test(question[0].content) && /a railing, the edge of a table/.test(question[0].content) && /first has someone pick up, fetch, take out or be handed is not counted/.test(question[0].content) && question[0].content.endsWith('FRAME'))
  const image = JSON.parse(TAKEN_OUT).image as Record<string, unknown>
  const kept = await makeChat({ director: { ...JSON.parse(TAKEN_OUT), outfit: ['blue shirt'], image: { ...image, opening: true, firstFrame: { found: ['x'], retry: 'passed', kept: 'retry', about: ['released'] } } } })
  let step = (await turnFlow(kept.id, 'turn0001')).steps.find((s) => s.id === 'director')
  check('the flow says when it was about something let go of', /moved an object away \(let go of, dropped, rolling off\) that its first frame did not show/.test(step?.retried?.why ?? ''), step?.retried)

  // ---- the caption against the motion prompt
  const CAPTION = 'Photo of a woman standing at a stove in a small kitchen, one hand on the edge of the stove, looking at the pot.'
  const withPicture = (motion: string, opening = true): Promise<Chat> =>
    makeChat({
      director: { ...JSON.parse(TAKEN_OUT), outfit: ['blue shirt'], image: { ...image, motion, opening: opening || undefined } },
      image: { id: 'img1', prompt: CAPTION, negative: '', seed: 1, width: 512, height: 512, status: 'done', file: 'images/none.png' }
    })
  const write = async (c: Chat, prompts: string[], released: string[]): Promise<{ prompt: string; changes?: string; again?: { found: string[]; retry: string; kept: string; left?: string[] }; motions: Asked[]; released: Asked[] }> => {
    script.motion = [...prompts]
    script.released = [...released]
    asked.motion = []
    asked.released = []
    const r = (await videoPrompt(c.id, 'turn0001')) as { prompt: string; pieces?: ({ changes?: string } | null)[]; direction?: { promptWrittenAgain?: { found: string[]; retry: string; kept: string; left?: string[] } } }
    return { prompt: r.prompt, changes: r.pieces?.[0]?.changes, again: r.direction?.promptWrittenAgain, motions: asked.motion, released: asked.released }
  }
  // Since the motion prompt is put together by the app (rule isolation, slice B), the made-up writer's answers
  // P1 and P2 are the changes only: the prompt is the opening (the caption word for word) and then those changes,
  // and it is the changes that are held to the caption, so the opening (which always "shows" what the caption
  // shows) does not hide a released object.
  const P1 = 'The wooden spoon drops from her hand into the pot with a clatter. The woman turns from the stove, wipes her hands on her apron and walks to the window.'
  const P2 = 'The woman turns from the stove, wipes her hands on her apron and walks to the window.'
  const put = (changes: string): string => `${CAPTION} ${changes}`
  const video = await withPicture('Mara turns from the stove. She wipes her hands on her apron and walks to the window.')
  let w = await write(video, [P1, P2], [thing('absent'), NONE])
  check('a motion prompt whose changes let go of an object the caption does not show are written a second time, and those are used (after the opening)', w.motions.length === 2 && w.changes === P2 && w.prompt === put(P2) && w.again?.retry === 'passed' && w.again.kept === 'retry', w)
  check(
    'the writer is shown its text and told to write it again without the object, not the opening',
    (w.motions[1]?.user ?? '').includes(`Your text was:\n${P1}`) &&
      /the motion prompt has the wooden spoon leave its place/.test(w.motions[1].user) &&
      /Write your text again without that object \(the wooden spoon\)/.test(w.motions[1].user) &&
      /not the opening/.test(w.motions[1].user) &&
      !/Write the whole prompt again/.test(w.motions[1].user),
    w.motions[1]?.user.slice(-900)
  )
  check('the question is shown the caption and the changes (not the opening put before them)', w.released[0].user.includes(`CAPTION (what the picture was made from):\n${CAPTION}`) && w.released[0].user.includes(`# MOTION\n${P1}`) && !w.released[0].user.includes(`# MOTION\n${CAPTION}`), w.released[0]?.user)
  w = await write(video, [P2], [NONE])
  check('a prompt whose changes let go of nothing is written once', w.motions.length === 1 && w.changes === P2 && w.prompt === put(P2) && !w.again, w)
  w = await write(video, [P1, P1], [thing('absent'), thing('absent')])
  check('second changes that still have it do not replace the first, and the record says so', w.changes === P1 && w.prompt === put(P1) && w.again?.retry === 'still' && w.again.kept === 'first', w)
  const notOpening = await withPicture('Mara turns from the stove.', false)
  w = await write(notOpening, [P1], [thing('absent')]).catch((e) => ({ prompt: `(${(e as Error).message})`, motions: asked.motion, released: asked.released }))
  check('a video of a turn that was not sent with video is not asked', w.released.length === 0, w)

  // ================================================================ T-0041: a direction held to @expect lines of director.extra
  rulesets.saveTag({ name: 'at-the-stove', about: 'test', kind: 'conditional', when: 'Someone stands at a stove.' }, 'test')
  const write1 = (text: string): unknown => rules.setRule('director.extra', text, 'test', 'test', true)
  const refused = (block: string, text: string): string => {
    try {
      rules.setRule(block, text, 'test', 'test', true)
      return ''
    } catch (e) {
      return (e as Error).message
    }
  }
  check('a field with a value is refused in a caption block', /view=side cannot be read/.test(refused('caption.extra', '- A rule.\n@expect view=side')) && /director\.extra only/.test(refused('caption.extra', '- A rule.\n@expect view=side')))
  check('a field or a value the direction does not have is refused in director.extra, with the fields named', /view=left cannot be read/.test(refused('director.extra', '- A rule.\n@expect view=left')) && /colour=red cannot be read/.test(refused('director.extra', '- A rule.\n@expect colour=red')) && /view \(front, side, back\)/.test(refused('director.extra', '- A rule.\n@expect view=left')))
  check('an @expect line in a block whose step is not checked is still refused', /would do nothing/.test(refused('picture.check', '- A rule.\n@expect "left"')))
  write1(['- Keep the pot in frame.', '@when "stove"', '- Someone at a stove is filmed from the side, in landscape.', '@expect view=side', '@expect "in profile", "from the side"', '@expect aspect=landscape, aspect=square'].join('\n'))
  const FRONT = direction({ doing: 'stirring the pot with a wooden spoon in her right hand', brief: 'A medium shot of Mara at the stove, a wooden spoon in her hand.', motion: DROPS })
  const SIDE = direction({ doing: 'stirring the pot with a wooden spoon in her right hand, in profile to the camera', brief: 'A medium shot of Mara at the stove, a wooden spoon in her hand, seen from the side.', motion: DROPS, view: 'side', aspect: 'landscape' })
  const SIDE_ONLY = direction({ doing: 'stirring the pot with a wooden spoon in her right hand', brief: 'A medium shot of Mara at the stove, a wooden spoon in her hand.', motion: DROPS, view: 'side' })
  t = await run(chat, [FRONT, SIDE])
  const toldRule = t.directors[1]?.user ?? ''
  check('a direction that meets none of what a rule line expects is directed a second time', t.directors.length === 2, { directors: t.directors.length })
  check(
    'the second call shows the rule and what a direction that follows it has',
    /CORRECTION\. Your direction of this turn does not do what a rule of your instructions requires/.test(toldRule) &&
      toldRule.includes('- Someone at a stove is filmed from the side, in landscape.') &&
      toldRule.includes('image.view "side" (yours is "front")') &&
      toldRule.includes('one of "in profile", "from the side" said in image.figures or image.prompt') &&
      toldRule.includes('image.aspect "landscape" (yours is "portrait"), or image.aspect "square" (yours is "portrait")'),
    toldRule.slice(-1500)
  )
  const e1 = t.image.rules?.director?.expected
  check('the record says which lines it lacked, and that the second answer has them', e1?.lacked.length === 3 && e1.retry === 'passed' && e1.kept === 'retry' && e1.lacked[0] === 'director.extra: - Someone at a stove is filmed from the side, in landscape. @expect view=side' && t.image.view === 'side' && !t.image.firstFrame, { e1, view: t.image.view, firstFrame: t.image.firstFrame })
  check('the answer says which lines the direction was held to', Array.isArray(t.heldTo) && (t.heldTo as { met: boolean }[]).length === 3 && (t.heldTo as { met: boolean }[]).every((h) => h.met), t.heldTo)
  check('the @ lines are not in the instructions', !/@expect|@when/.test(t.directors[0].system) && t.directors[0].system.includes('Someone at a stove is filmed from the side'))
  t = await run(chat, [SIDE])
  check('a direction that meets them is not directed again', t.directors.length === 1 && !t.image.rules?.director?.expected, t.image.rules)
  t = await run(chat, [FRONT, SIDE_ONLY])
  const e2 = t.image.rules?.director?.expected
  check('a second answer that still lacks some, but less, is used and recorded', e2?.retry === 'still' && e2.left?.length === 2 && e2.kept === 'retry' && t.image.view === 'side', e2)
  t = await run(chat, [SIDE_ONLY, FRONT])
  const e3 = t.image.rules?.director?.expected
  check('a second answer that lacks more is not used', e3?.kept === 'first' && t.image.view === 'side' && e3.lacked.length === 2, e3)
  // lines a second answer did not get in the reply before are not asked again (seen 2026-12-11: every turn of a chat directed twice for nothing)
  const after = async (left: string[] | undefined, retry: 'still' | 'skipped' | 'passed' = 'still'): Promise<Chat> => {
    const c = await makeChat()
    c.messages[0].swipes[0].director = { ...JSON.parse(FRONT), image: { ...(JSON.parse(FRONT).image as object), rules: left ? { director: { expected: { lacked: left, retry, left, kept: 'retry' } } } : undefined } } as never
    await store.saveChat(c)
    return c
  }
  const all3 = e1?.lacked ?? []
  t = await run(await after(all3), [FRONT])
  const e4 = t.image.rules?.director?.expected
  check('lines the reply before still lacked after its second answer: no second answer, recorded as skipped', t.directors.length === 1 && e4?.retry === 'skipped' && e4.kept === 'first' && e4.lacked.length === 3 && e4.left?.length === 3, { directors: t.directors.length, e4 })
  t = await run(await after(all3, 'skipped'), [FRONT])
  check('and after a reply that skipped them, still skipped', t.directors.length === 1 && t.image.rules?.director?.expected?.retry === 'skipped', t.image.rules)
  t = await run(await after(all3.slice(0, 2)), [FRONT, SIDE])
  check('a line the reply before did not lack is asked for again', t.directors.length === 2 && t.image.rules?.director?.expected?.retry === 'passed', t.image.rules)
  t = await run(await after(all3, 'passed'), [FRONT, SIDE])
  check('after a reply whose second answer had them, asked again', t.directors.length === 2, { directors: t.directors.length })
  t = await run(await after(undefined), [FRONT, SIDE])
  check('after a reply that met them, asked again', t.directors.length === 2, { directors: t.directors.length })
  t = await run(await after(all3.map((l) => l + ' (an older wording)')), [FRONT, SIDE])
  check('an edited rule line is another line: asked again', t.directors.length === 2, { directors: t.directors.length })
  const skippedChat = await makeChat({ director: { ...JSON.parse(FRONT), outfit: ['blue shirt'], image: { ...(JSON.parse(FRONT).image as object), opening: true, rules: { director: { expected: { lacked: all3, retry: 'skipped', left: all3, kept: 'first' } } } } } })
  const skippedStep = (await turnFlow(skippedChat.id, 'turn0001')).steps.find((s) => s.id === 'director')
  check('the flow says it was not directed again, and why', /not directed again/.test(skippedStep?.retried?.why ?? '') && /need another look/.test(skippedStep?.retried?.outcome ?? '') && skippedStep?.retried?.found.length === 3, skippedStep?.retried)
  script.director = [FRONT, '']
  t = await run(chat, [FRONT, ''])
  check('a second call that fails leaves the first answer, and the record says so', t.image.rules?.director?.expected?.retry === 'error' && t.image.view === 'front', t.image.rules)
  const directed = await makeChat({ guide: { shot: 'Show her from the front, at the stove.' } })
  t = await run(directed, [FRONT])
  check('a shot the owner directed themselves is not held to the rule', t.directors.length === 1 && !t.image.rules?.director?.expected && typeof t.heldTo === 'string', { directors: t.directors.length, heldTo: t.heldTo })
  t = await run(still, [FRONT, SIDE])
  check('a turn with a picture and no video is held to it as well', t.directors.length === 2 && t.image.rules?.director?.expected?.retry === 'passed', t.image.rules)
  // one second answer for a rule and for the first frame
  t = await run(chat, [direction({ doing: 'standing with one hand on the edge of the stove', brief: 'A medium shot of Mara at the stove.', motion: DROPS }), SIDE], [thing('absent'), thing('there')])
  check('a rule and a first-frame fault are put right by one second answer', t.directors.length === 2 && t.image.firstFrame?.retry === 'passed' && t.image.rules?.director?.expected?.retry === 'passed' && /CORRECTION\. Your video moves an object away/.test(t.directors[1].user) && /does not do what a rule/.test(t.directors[1].user), { firstFrame: t.image.firstFrame, expected: t.image.rules?.director?.expected })
  const both = await makeChat({
    director: { ...JSON.parse(SIDE), outfit: ['blue shirt'], image: { ...(JSON.parse(SIDE).image as object), opening: true, firstFrame: t.image.firstFrame, rules: t.image.rules } }
  })
  step = (await turnFlow(both.id, 'turn0001')).steps.find((s) => s.id === 'director')
  check('the flow shows both reasons for the second answer', /moved an object away/.test(step?.retried?.why ?? '') && /rules of director\.extra ask for/.test(step?.retried?.why ?? '') && step?.retried?.found.length === 4 && /has none of it/.test(step?.retried?.outcome ?? ''), step?.retried)

  // ---- under a conditional tag: held only when the director says the tag holds
  write1(['@when at-the-stove', '- Someone at a stove is filmed from behind.', '@expect view=back', '@always', '- A video is one take.', '@expect shots=take, video_night=true'].join('\n'))
  const TAGGED = direction({ doing: 'stirring the pot with a wooden spoon in her right hand', brief: 'A medium shot of Mara at the stove, a wooden spoon in her hand.', motion: DROPS, tags: ['at-the-stove'] })
  const BACK = direction({ doing: 'stirring the pot with a wooden spoon in her right hand', brief: 'A medium shot of Mara at the stove, a wooden spoon in her hand.', motion: DROPS, tags: ['at-the-stove'], view: 'back' })
  const UNTAGGED_BACK = direction({ doing: 'stirring the pot with a wooden spoon in her right hand', brief: 'A medium shot of Mara at the stove, a wooden spoon in her hand.', motion: DROPS, view: 'front' })
  t = await run(chat, [FRONT])
  check('a rule under a tag the director did not find is not held against the direction', t.directors.length === 1 && !t.image.rules?.director?.expected && /at-the-stove/.test(t.directors[0].system + t.directors[0].user), { directors: t.directors.length, heldTo: t.heldTo })
  t = await run(chat, [TAGGED, BACK])
  check('under a tag it did find, it is', t.directors.length === 2 && t.image.rules?.director?.expected?.retry === 'passed' && t.image.view === 'back', t.image.rules)
  t = await run(chat, [TAGGED, UNTAGGED_BACK])
  check('a second answer that drops the tag has not followed the rule', t.image.rules?.director?.expected?.retry === 'still' && t.image.rules.director.expected.kept === 'retry', t.image.rules)
  t = await run(still, [direction({ doing: 'stirring the pot', brief: 'A medium shot of Mara at the stove.', motion: '' })])
  check('a field the direction does not have (no video) is not held against it', t.directors.length === 1 && !t.image.rules?.director?.expected, t.image.rules)
  const view = rules.getRule('director.extra')
  check('the block lists its runs with their @expect lines', JSON.stringify(view.sections?.map((s) => s.expects)) === '[["@expect view=back"],["@expect shots=take, video_night=true"]]' && !view.problems, view.sections)
  check('meets: words, a field, a field the answer lacks', rules.meets({ key: 'k', block: 'b', rule: 'r', any: ['in profile'] }, 'seen in profile', {}) && !rules.meets({ key: 'k', block: 'b', rule: 'r', any: [], fields: [{ name: 'view', value: 'side' }] }, '', { view: 'front' }) && rules.meets({ key: 'k', block: 'b', rule: 'r', any: [], fields: [{ name: 'shots', value: 'take' }] }, '', { view: 'front' }))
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
