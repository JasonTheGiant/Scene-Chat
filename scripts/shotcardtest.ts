/**
 * A kind of shot is a tag of the ruleset library with the wording its ruleset holds for the director
 * (shared/shots.ts, shared/rulesets.ts): the app has the blank card and no shot of its own. Checked
 * here on a scratch data folder, with made-up shots and no model called: a library that was never
 * given kinds of shot begins with the starter set, and one that had them in a store of their own
 * (shots.json) is given those; the lab's ruleset tools make a shot as a tag and a ruleset, change
 * one field and leave the others, and refuse in words a call that lost its arguments or that writes
 * a director part where the director would never read it; the director is offered what the library
 * holds, a shot for directed turns or for an alternate only where it applies, the wording of a
 * ruleset of the shot with an always-on tag only in a chat that has that tag, and no shot at all
 * from a library without any; the shot it chose is one of the turn's tags, so the video part of its
 * ruleset is open for the video; and the camera goes by the shot.
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/shotcardtest.ts
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as store from '../src/server/store'
import * as shots from '../src/server/shots'
import * as rulesets from '../src/server/rulesets'
import * as packs from '../src/server/packs'
import * as videos from '../src/server/video'
import { directorMessages, directorSchema, replyPlanMessages, shotCardsFor, writerMessages } from '../src/server/prompts'
import { callTool, needsReading, type Run } from '../src/lab/tools'
import { GUIDES, guideOf } from '../src/lab/guides'
import { loadConfig } from '../src/lab/config'
import { STARTER_SHOTS } from '../src/server/shotstarter'
import { SHOT_TEMPLATE } from '../src/shared/shots'
import { askedTags, isShot, tagNamed, turnTags } from '../src/shared/rulesets'
import { CAMERA_STILL } from '../src/shared/types'

const DATA = process.env.SCENECHAT_DATA ?? ''
if (!DATA || !/scratchpad/i.test(DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}`}`)
}
const text = (messages: { content: unknown }[]): string => messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')

async function main(): Promise<void> {
  // ---- a library that had its shots in a store of their own is given those, as they were
  const lib0 = join(DATA, 'library')
  mkdirSync(lib0, { recursive: true })
  const OLD = [
    { id: 'spot', name: 'Where they are', when: 'the moment plays out where the people are.', picture: 'The instant is before the first movement.', camera: 'still', offered: 'always', pass: 'The place holds still.', createdAt: '2026-12-12T10:00:00.000Z', changedAt: '2026-12-12T11:00:00.000Z', changedBy: 'a-lab-session' },
    { id: 'high-quality', name: 'Clashes with a tag of the app', when: 'never.', picture: 'Nothing.', camera: 'moves', cameraHow: 'it is one sentence.', move: 'drifts', offered: 'directed', mature: true, pass: 'None.', createdAt: '2026-12-12T10:00:00.000Z', changedAt: '2026-12-12T10:00:00.000Z', changedBy: 'starter' }
  ]
  writeFileSync(join(lib0, 'shots.json'), JSON.stringify({ cards: OLD }, null, 2))
  let lib = rulesets.library()
  const moved = tagNamed(lib, 'spot')
  const renamed = tagNamed(lib, 'high-quality-shot')
  check('the shots of the store of their own are tags now, with what they said of the camera', !!moved?.shot && moved.shot.title === 'Where they are' && moved.shot.camera === 'still' && moved.when === 'the moment plays out where the people are.' && moved.shot.pass === 'The place holds still.')
  check('and their texts are the parts of the ruleset of that tag, kept as the lab had them', rulesets.getRuleset(['spot']).parts.picture?.text === 'The instant is before the first movement.' && rulesets.getRuleset(['spot']).changedBy === 'a-lab-session')
  check('one whose name a tag of the app has is given another (its old mature flag names no alternate and is not carried)', !!renamed?.shot && renamed.shot.directed === true && renamed.shot.alternate === undefined && renamed.shot.move === 'drifts' && rulesets.getRuleset(['high-quality-shot']).parts.camera?.text === 'it is one sentence.' && !tagNamed(lib, 'high-quality')?.shot)
  check('the starter set is not given beside them, and the old store is gone', lib.tags.filter(isShot).length === 2 && !existsSync(join(lib0, 'shots.json')) && lib.starters?.includes('shots') === true)

  const run = { id: 'test-run', dir: join(DATA, 'lab-run'), config: await loadConfig(), model: 'test', signal: new AbortController().signal, images: new Map(), renders: 0 } as unknown as Run
  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    // a tool that refuses answers with { error }: read here as what it threw
    const r = (await callTool(name, JSON.stringify(args), run, true)) as Record<string, unknown>
    return typeof r?.error === 'string' ? { threw: r.error } : r
  }
  // to go on as a library that began with the starter set: take the two away, and give the starter set by hand
  for (const n of ['spot', 'high-quality-shot']) {
    await call('ruleset_remove', { tags: [n] })
    await call('ruleset_tag_remove', { name: n })
  }
  check('with every shot removed the library stays without any (they are not given again)', rulesets.library().tags.filter(isShot).length === 0 && shots.cards().length === 0)
  const settings = await store.getSettings()
  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Mara' })
  const scene = store.emptyScene()
  const turns = [
    { role: 'user' as const, content: 'I pull out a chair. "Sit."' },
    { role: 'assistant' as const, content: 'Mara sits down across from him.' }
  ]
  const base = { char, settings, scene, turns, pov: 'first' as const, video: true, videoParts: 1, videoSeconds: 5 }
  const system = (more: Record<string, unknown> = {}): string => text(directorMessages({ ...base, ...more }).slice(0, 1))
  let s = system()
  check('the director is then asked for no shot, and decides the camera by itself', !s.includes('FIRST CHOOSE THE SHOT') && !s.includes('"shot":') && s.includes('- image.camera:') && s.includes(`It is "${CAMERA_STILL}" whenever the moment can play out`) && s.includes('"camera": string,   // what the camera does in the video'))
  const props = Object.keys((directorSchema(true, 1, false, false, shotCardsFor(base, settings).map((c) => c.id)) as { properties: { image: { properties: object } } }).properties.image.properties)
  check('and its schema has the camera first and no shot', props[0] === 'camera' && !props.includes('shot'))
  check('a camera with no shot stands as it was written', shots.shotCamera(undefined, 'pushes in') === 'pushes in')
  check('shot_cards says there are none', typeof (await call('shot_cards', {})).shots === 'string')

  for (const c of STARTER_SHOTS) {
    await call('shot_tag', { name: c.id, about: c.about, title: c.name, when: c.when, camera: c.camera, move: c.move, offered: c.offered, pass: c.pass })
    await call('ruleset_create', { tags: [c.id] })
    await call('ruleset_write', { tags: [c.id], part: 'picture', text: c.picture, reason: 'test' })
    if (c.account) await call('ruleset_write', { tags: [c.id], part: 'account', text: c.account, reason: 'test' })
    if (c.cameraHow) await call('ruleset_write', { tags: [c.id], part: 'camera', text: c.cameraHow, reason: 'test' })
  }
  const ids = (): string => shots.cards().map((c) => c.id).join(',')
  check('the starter set, written with the ruleset tools, is the starter set', ids() === STARTER_SHOTS.map((c) => c.id).join(',') && STARTER_SHOTS.every((c) => { const k = shots.cardOf(c.id)!; return k.name === c.name && k.when === c.when && k.picture === c.picture && k.account === c.account && k.cameraHow === c.cameraHow && k.move === c.move && k.offered === c.offered && k.pass === c.pass && k.camera === c.camera }), ids())

  // ---- what the tools show
  const first = await call('shot_cards', {})
  check('shot_cards shows the shots and the blank card, field by field', Array.isArray(first.shots) && (first.shots as unknown[]).length === STARTER_SHOTS.length && SHOT_TEMPLATE.every((f) => typeof (first.blankCard as Record<string, unknown>)?.[f.field] === 'string'), first.threw)
  check('reading the shots needs no description read first, and brings the guide', !needsReading('shot_cards') && guideOf('shot_cards') === 'shots' && GUIDES.shots.text.length > 500 && guideOf('ruleset_tag') === 'rulesets' && guideOf('shot_tag') === 'shots')
  const listed = (await call('rulesets', {})).tags as { name: string; kind: string; camera?: string }[]
  check('rulesets lists a shot as the third kind of tag, with its camera', listed.find((t) => t.name === 'travel')?.kind === 'shot' && listed.find((t) => t.name === 'travel')?.camera === 'moves')

  // ---- a shot from the blank card: a tag, a ruleset, its picture part
  const TAG = { name: 'sit-down', about: 'Someone sits down or stands up.', title: 'Sitting down', when: 'someone sits down or stands up where they are.', camera: 'still', pass: 'They end seated, in one movement, and the place holds.' }
  const made = await call('shot_tag', TAG)
  check('shot_tag makes a kind of shot, which is not offered before it has a picture', (made.shot as { kind?: string })?.kind === 'shot' && /not offered to the director yet/.test(String(made.note)) && !shots.cardOf('sit-down') && !system().includes('sit-down'), made.threw ?? made.note)
  check('shot_cards says which shot waits for its picture', /sit-down/.test(String((await call('shot_cards', {})).notOfferedYet)))
  await call('ruleset_create', { tags: ['sit-down'], about: 'How sitting down is staged.' })
  const PICTURE = 'The instant is them still standing beside the seat, seen whole, with the seat in frame. {user} is not in the way.'
  const wrote = await call('ruleset_write', { tags: ['sit-down'], part: 'picture', text: PICTURE, reason: 'test' })
  await call('ruleset_write', { tags: ['sit-down'], part: 'account', text: '{account} has them lower themselves in one movement and settle.', reason: 'test' })
  const card = shots.cardOf('sit-down')
  check('with its picture part it is a shot the director is offered', !wrote.threw && !!card && card.name === 'Sitting down' && card.offered === 'always' && card.picture === PICTURE && card.changedBy === 'test-run', wrote.threw)
  lib = rulesets.library()
  check('the director is not asked whether a shot holds as it is asked of a conditional tag', !askedTags(lib).some((t) => isShot(t)))

  // ---- what a call that lost its arguments, or that asks for what cannot work, is told
  check('no name: refused in words', /name of the shot did not arrive.*NOTHING WAS SAVED/s.test(String((await call('shot_tag', { when: 'x', camera: 'still', pass: 'x' })).threw)))
  check('only a name: refused in words, nothing changed', /Only the name arrived.*NOTHING WAS CHANGED/s.test(String((await call('shot_tag', { name: 'sit-down' })).threw)))
  // what the orchestrator did on 2026-12-12: everything of a new shot but its description and its condition, three calls running
  const lost = String((await call('shot_tag', { name: 'lean', title: 'Leaning', camera: 'moves', move: 'tilts with them', offered: 'always', pass: 'x' })).threw)
  check(
    'a new shot whose about and when were lost on the way: refused, naming both, what did arrive and the whole call, and no tag is made',
    /about and when did NOT arrive.*NOTHING WAS SAVED.*"name": "lean", "about".*title, move and offered as you had them/s.test(lost) && /came with name, title, camera, move, offered, pass/.test(lost) && !tagNamed(rulesets.library(), 'lean'),
    lost
  )
  const part = String((await call('shot_tag', { name: 'lean', about: 'Leaning.', when: 'someone leans.' })).threw)
  check('a new shot without its camera and pass: refused, naming what did not arrive, and no tag is made', /camera and pass did NOT arrive.*NOTHING WAS SAVED/s.test(part) && !tagNamed(rulesets.library(), 'lean'), part)
  check('a new shot whose condition is empty: refused', /when did NOT arrive/.test(String((await call('shot_tag', { name: 'lean', about: 'Leaning.', when: ' ', camera: 'still', pass: 'x' })).threw)) && !tagNamed(rulesets.library(), 'lean'))
  check('a camera that is none of the three: refused', /camera is one of/.test(String((await call('shot_tag', { name: 'sit-down', camera: 'dolly' })).threw)))
  const toShotTag = /made and changed with shot_tag.*Nothing was saved/s
  check('ruleset_tag sends a new kind of shot to shot_tag', toShotTag.test(String((await call('ruleset_tag', { name: 'lean', kind: 'shot', about: 'Leaning.', when: 'someone leans.', camera: 'still', pass: 'x' })).threw)) && !tagNamed(rulesets.library(), 'lean'))
  check('ruleset_tag makes no tag of another kind out of a call with what a shot has', toShotTag.test(String((await call('ruleset_tag', { name: 'calm', kind: 'conditional', about: 'A calm moment.', when: 'nothing much happens.', camera: 'still' })).threw)) && !tagNamed(rulesets.library(), 'calm'))
  check('ruleset_tag does not change a shot, nor make it another kind of tag', toShotTag.test(String((await call('ruleset_tag', { name: 'sit-down', kind: 'conditional', when: 'x' })).threw)) && !!tagNamed(rulesets.library(), 'sit-down')?.shot)
  check('a ruleset of two shots: refused, since a turn is filmed as one', /a turn is filmed as exactly one/.test(String((await call('ruleset_create', { tags: ['sit-down', 'travel'] })).threw)))
  await call('ruleset_tag', { name: 'fight', kind: 'conditional', about: 'Bodies fight.', when: 'people fight.' })
  await call('ruleset_tag', { name: 'painted', kind: 'always-on', about: 'The story looks painted.' })
  check('a tag of another kind does not become a shot', /does not become a kind of shot/.test(String((await call('shot_tag', { name: 'fight', about: 'A fight.', when: 'people fight.', camera: 'still', pass: 'x' })).threw)) && !tagNamed(rulesets.library(), 'fight')?.shot)
  await call('ruleset_create', { tags: ['fight'] })
  check('a picture part in a ruleset of no shot: refused in words', /none of \{fight\} is one.*Nothing was written/s.test(String((await call('ruleset_write', { tags: ['fight'], part: 'picture', text: 'x', reason: 'test' })).threw)))
  await call('ruleset_create', { tags: ['fight', 'sit-down'] })
  check('a picture part in a ruleset of a shot with a conditional tag: refused, since the director would never read it', /before it has judged any conditional tag.*Nothing was written/s.test(String((await call('ruleset_write', { tags: ['fight', 'sit-down'], part: 'picture', text: 'x', reason: 'test' })).threw)))
  check('a camera part for a shot whose camera holds still: refused', /holds still.*Nothing was written/s.test(String((await call('ruleset_write', { tags: ['sit-down'], part: 'camera', text: 'x', reason: 'test' })).threw)))
  check('a picture part without its text: refused in words', /text did not arrive.*NOTHING WAS WRITTEN/s.test(String((await call('ruleset_write', { tags: ['sit-down'], part: 'picture', reason: 'test' })).threw)) && shots.cardOf('sit-down')!.picture === PICTURE)

  // ---- one field changes and the others stay
  await call('shot_tag', { name: 'sit-down', pass: 'They end seated and stay seated.' })
  const after = shots.cardOf('sit-down')!
  check('a change sends only what changes', after.pass === 'They end seated and stay seated.' && after.when === TAG.when && after.name === 'Sitting down' && after.picture === PICTURE && after.camera === 'still')
  await call('ruleset_clear', { tags: ['sit-down'], part: 'account' })
  check('ruleset_clear takes the account part away', shots.cardOf('sit-down')!.account === undefined)
  await call('shot_tag', { name: 'sit-down', camera: 'moves', move: 'lowers with them' })
  await call('ruleset_write', { tags: ['sit-down'], part: 'camera', text: 'it is one sentence: "lowers with her as she sits".', reason: 'test' })
  check('a camera that moves has its move and how it is said', shots.cardOf('sit-down')!.cameraHow !== undefined && shots.cardOf('sit-down')!.move === 'lowers with them' && shots.shotCamera(shots.cardOf('sit-down'), CAMERA_STILL) === 'lowers with them')
  await call('shot_tag', { name: 'sit-down', camera: 'still' })
  check('made still again, it has neither, whatever its ruleset still holds', shots.cardOf('sit-down')!.cameraHow === undefined && shots.cardOf('sit-down')!.move === undefined && shots.shotCamera(shots.cardOf('sit-down'), 'pushes in') === CAMERA_STILL)
  await call('shot_tag', { name: 'sit-down', title: '-' })
  check('"-" takes the title away, and the shot goes by its name', shots.cardOf('sit-down')!.name === 'sit-down')
  await call('shot_tag', { name: 'sit-down', title: 'Sitting down' })

  // ---- what the director is offered
  s = system()
  check("a shot the lab wrote is among the shots, with its texts and the name of the player's character filled in", s.includes('    - "sit-down": someone sits down or stands up where they are.') && s.includes('  - THE SHOT "sit-down". The instant is them still standing beside the seat') && !s.includes('{user}') && !s.includes('{account}') && s.includes('"travel" | "sit-down", "camera"'))
  check('the camera rule names it among the shots that hold still', s.includes(`For the shots "spot", "arrival" and "sit-down" it is "${CAMERA_STILL}".`))

  await call('shot_tag', { name: 'sit-down', offered: 'directed' })
  check('a shot for directed turns is offered only on one', !system().includes('"sit-down"') && system({ guide: { shot: 'From above.' } }).includes('    - "sit-down": '))
  await call('shot_tag', { name: 'sit-down', offered: 'always', alternate: 'night' })
  // offered only while the library has the alternate "night": first without it, then with it
  const without = { system: system(), cards: shotCardsFor(base, settings) }
  rulesets.saveTag({ name: 'night', about: 'Moonlit scenes', kind: 'alternate', when: 'The scene is lit only by moonlight.' }, 'test')
  check('a shot made for an alternate is offered only while the library has that alternate', !without.system.includes('"sit-down"') && system().includes('    - "sit-down": ') && !without.cards.some((c) => c.id === 'sit-down') && shotCardsFor(base, settings).some((c) => c.id === 'sit-down'))
  rulesets.removeTag('night', 'test')
  await call('shot_tag', { name: 'sit-down', alternate: '-' })
  check('and for everyone again when that is taken back', system().includes('    - "sit-down": '))

  // ---- a ruleset of the shot with an always-on tag words it for chats of that kind
  await call('ruleset_create', { tags: ['painted', 'sit-down'] })
  const both = await call('ruleset_write', { tags: ['painted', 'sit-down'], part: 'picture', text: 'The seat is drawn large in the foreground.', reason: 'test' })
  check('its picture part follows the shot\'s own, in a chat that has the tag and in no other', !both.threw && system({ chatTags: ['painted'] }).includes(`${PICTURE.replace('{user}', settings.persona.name || 'User')} The seat is drawn large in the foreground.`) && !system().includes('drawn large') && !system({ chatTags: ['fight'] }).includes('drawn large'), both.threw)
  await call('ruleset_write', { tags: ['painted', 'sit-down'], part: 'picture', text: 'Only the seat, drawn large.', replace: true, reason: 'test' })
  check('marked replace, it stands in place of the shot\'s own', system({ chatTags: ['painted'] }).includes('  - THE SHOT "sit-down". Only the seat, drawn large. The camera holds still') && system().includes('  - THE SHOT "sit-down". The instant is them still standing'))

  // ---- the shot the director chose is one of the turn's tags
  lib = rulesets.library()
  check('the shot is a tag of the turn, beside the chat\'s always-on tags and the conditional ones found true', turnTags(lib, ['painted'], ['fight'], 'sit-down').join(',') === 'fight,painted,sit-down' && turnTags(lib, ['painted', 'sit-down'], ['sit-down', 'travel'], undefined).join(',') === 'painted' && turnTags(lib, [], [], 'fight').join(',') === '')
  // How a shot's movement is worded is per checkpoint (docs/rule-isolation.md "A style's models", and slice A:
  // a ruleset's video part is told only as worded for the video pack that makes the video, videoFor[pack]). So the shot's
  // video part is written for a made-up video pack, a general one is refused in words, and another pack is told nothing of it.
  await videos.adoptVideoWorkflow({ name: 'wf-shots', description: 'test workflow', graph: { '1': { class_type: 'UNETLoader', inputs: { unet_name: 'video/model-shots.safetensors' } }, '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } }, '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', clip: ['9', 0] } }, '9': { class_type: 'CLIPLoader', inputs: { clip_name: 'some-text-encoder.safetensors' } }, '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } } } })
  const vpack = (await packs.create({ name: 'Test video model', workflow: 'wf-shots' }, 'test')).id
  const general = await call('ruleset_write', { tags: ['sit-down'], part: 'video', text: '- The body lowers in one movement.', reason: 'test' })
  check('a video part of the shot without a pack is refused in words: it would reach no turn', /NOTHING WAS WRITTEN/.test(String(general.threw ?? '')) && !rulesets.getRuleset(['sit-down']).parts.video, general)
  await call('ruleset_write', { tags: ['sit-down'], part: 'video', text: '- The body lowers in one movement.', reason: 'test', pack: vpack })
  await call('ruleset_write', { tags: ['fight', 'sit-down'], part: 'video', text: '- They are thrown into the seat.', reason: 'test', pack: vpack })
  check(
    "so the video part of its ruleset, worded for the video pack, is open for that pack's video, and that of the shot with a conditional tag when that holds too",
    rulesets.stack(['sit-down'], 'video', '', vpack).text === '- The body lowers in one movement.' && rulesets.stack(['fight', 'sit-down'], 'video', '', vpack).text.endsWith('- They are thrown into the seat.') && rulesets.stack(['travel'], 'video', '', vpack).text === ''
  )
  check('and a video without that pack is told nothing of it', rulesets.stack(['sit-down'], 'video').text === '' && rulesets.stack(['fight', 'sit-down'], 'video', '', 'another-pack').text === '')

  // ---- what a shot says to the story's writer: the writer part of its ruleset, read on a turn sent with video
  const told = (more: Record<string, unknown> = {}): string => text(writerMessages({ char, settings, scene, turns, video: { seconds: 5 }, ...more }))
  check('a library whose shots say nothing to the writer: the writer hears nothing of shots', !told().includes('HOW THIS REPLY WILL BE FILMED'))
  await call('ruleset_write', { tags: ['sit-down'], part: 'writer', text: 'The reply is the one movement of sitting down or standing up, and what is said during it. {user} is not made to move.', reason: 'test' })
  check('the shot card carries what its ruleset says to the writer', shots.cardOf('sit-down')!.reply === 'The reply is the one movement of sitting down or standing up, and what is said during it. {user} is not made to move.')
  const heard = told()
  check('on a turn sent with video the writer is told how the reply is filmed, with every shot offered', heard.includes('HOW THIS REPLY WILL BE FILMED') && heard.includes('- [sit-down] Sitting down (Someone sits down or stands up): The reply is the one movement of sitting down or standing up') && shotCardsFor(base, settings).every((c) => heard.includes(`- [${c.id}] ${c.name}`)))
  check('with the player named in it', heard.includes(`${settings.persona.name || 'User'} is not made to move.`) && !heard.includes('{user}'))
  check('a turn sent without video hears nothing of shots', !told({ video: undefined }).includes('HOW THIS REPLY WILL BE FILMED'))
  check('nor does one filmed from a first and a last picture', !told({ guide: { firstLast: true } }).includes('HOW THIS REPLY WILL BE FILMED'))
  await call('ruleset_create', { tags: ['painted'] })
  await call('ruleset_write', { tags: ['painted'], part: 'writer', text: '- Brush strokes are told of.', reason: 'test' })
  const inPainted = told({ tags: ['painted'] })
  check('the writer part of a kind of story stays where it was, and is not taken for a shot\'s', inPainted.includes('- Brush strokes are told of.') && !(inPainted.split('HOW THIS REPLY WILL BE FILMED')[1] ?? 'x').includes('Brush strokes') && shots.cardOf('sit-down', ['painted'])!.reply === shots.cardOf('sit-down')!.reply)
  await call('ruleset_remove', { tags: ['painted'] })
  const planned = text(replyPlanMessages({ char, settings, given: writerMessages({ char, settings, scene, turns, video: { seconds: 5 } }) as { role: string; content: unknown }[] }))
  check('the plan of a reply is asked to name the shot first, and is given the shots', planned.includes('"Filmed as: "') && planned.includes('HOW THIS REPLY WILL BE FILMED'))
  // the shot a plan names is told to the director, which chooses from the finished reply
  const offeredNow = shotCardsFor(base, settings)
  check('a plan\'s first line names its shot by title or by name, and a line that says more still names it', shots.plannedShot('Filmed as: Sitting down\nShe sits.', offeredNow)?.id === 'sit-down' && shots.plannedShot('filmed as "sit-down"', offeredNow)?.id === 'sit-down' && shots.plannedShot('Filmed as: Sitting down, by the window', offeredNow)?.id === 'sit-down')
  const two = [{ ...offeredNow[0], id: 'travel-lead', name: 'Travel: camera leads' }, { ...offeredNow[0], id: 'travel-follow', name: 'Travel: camera follows' }]
  check('a shot is named by the word in square brackets, with or without its title after it', shots.plannedShot('Filmed as: travel-lead', two)?.id === 'travel-lead' && shots.plannedShot('Filmed as: [travel-follow] Travel: camera follows', two)?.id === 'travel-follow' && shots.plannedShot('Filmed as: Travel: camera leads', two)?.id === 'travel-lead')
  check('the first word that several titles share names none of them', shots.plannedShot('Filmed as: Travel', two) === undefined)
  check('a plan that names no shot, or none of those offered, names none', shots.plannedShot('She sits down.', offeredNow) === undefined && shots.plannedShot('Filmed as: a crane shot', offeredNow) === undefined && shots.plannedShot(undefined, offeredNow) === undefined)
  const bound = system({ plan: 'Filmed as: Sitting down\nShe sits.' })
  check('a reply planned for a shot is filmed as it: the director is given that shot and no other, and is not asked to choose', bound.includes('THE SHOT IS "sit-down"') && bound.includes('THE VIDEO FILMS THE PART OF THE REPLY THAT IS THIS KIND OF MOMENT') && bound.includes('  - THE SHOT "sit-down". ') && !bound.includes('FIRST CHOOSE THE SHOT') && offeredNow.filter((c) => c.id !== 'sit-down').every((c) => !bound.includes(`THE SHOT "${c.id}"`)) && shotCardsFor({ ...base, plan: 'Filmed as: Sitting down' }, settings).map((c) => c.id).join() === 'sit-down')
  check('a plan that names no shot leaves the director its choice', system().includes('FIRST CHOOSE THE SHOT') && system({ plan: 'She sits.' }).includes('FIRST CHOOSE THE SHOT') && shotCardsFor({ ...base, plan: 'She sits.' }, settings).length === offeredNow.length)
  await call('ruleset_clear', { tags: ['sit-down'], part: 'writer' })
  check('with the part cleared the writer hears nothing of shots again', !told().includes('HOW THIS REPLY WILL BE FILMED'))

  // ---- removing
  check('a tag that a ruleset is of stays until the ruleset is removed', /Remove (it|them) first/.test(String((await call('ruleset_tag_remove', { name: 'sit-down' })).threw)) && !!shots.cardOf('sit-down'))
  for (const tags of [['sit-down'], ['fight', 'sit-down'], ['painted', 'sit-down']]) await call('ruleset_remove', { tags })
  check('with its rulesets gone the shot is no longer offered', !shots.cardOf('sit-down') && !system().includes('sit-down'))
  const gone = await call('ruleset_tag_remove', { name: 'sit-down' })
  check('and its tag can be removed', (gone.removed as { name?: string })?.name === 'sit-down' && !tagNamed(rulesets.library(), 'sit-down'))

  console.log(failed ? `${failed} FAILED` : 'all passed')
  process.exit(failed ? 1 : 0)
}
void main()
