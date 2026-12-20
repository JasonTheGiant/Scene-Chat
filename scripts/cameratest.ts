/**
 * What the camera does in a video is the director's decision (image.camera on a turn sent with video,
 * camera when a video is directed from its picture): it holds still unless the moment cannot be shown
 * by a camera that stays put, and the motion prompt's writer is handed the decision as given, over
 * what the video wording says of the camera. Checked here: the director is asked and its answer is
 * read, the writer is told of a still camera and of a moving one, a turn directed before the director
 * was asked says nothing of the camera (the wording decides, as it used to), and shots with cuts keep
 * their own angles. Made-up data on a scratch data folder; no model is called.
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/cameratest.ts
 */
import * as store from '../src/server/store'
import { cameraOf, directorMessages, directorSchema, parseDirector, parseVideoDirection, videoDirectionMessages, videoChangesMessages, LEGACY_VIDEO_WORDING, VIDEO_DIRECTION_SCHEMA } from '../src/server/prompts'
import { CAMERA_STILL } from '../src/shared/types'
import * as shots from '../src/server/shots'
import { STARTER_SHOTS } from '../src/server/shotstarter'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1200)}`}`)
}
const text = (messages: { content: unknown }[]): string => messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')

const MOVE = 'moves backward along the path at her walking pace, keeping her at the same size in the frame'

async function main(): Promise<void> {
  const settings = await store.getSettings()
  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Mara' })
  const scene = store.emptyScene()
  const turns = [
    { role: 'user' as const, content: 'I set off along the garden path. "Come on, the pond is this way."' },
    { role: 'assistant' as const, content: 'Mara picks up her basket and follows him along the path, looking at the roses as she goes.' }
  ]

  // ---- the answer, read
  check('"still" is a still camera', cameraOf('still') === CAMERA_STILL)
  check('other words for a camera that does not move are a still camera', ['Static.', 'fixed', 'locked-off', 'holds still', 'None', ' STILL '].every((w) => cameraOf(w) === CAMERA_STILL))
  check('a move is kept as its sentence', cameraOf(`  ${MOVE}  `) === MOVE)
  check('nothing said is no decision', cameraOf('') === undefined && cameraOf(undefined) === undefined && cameraOf(3) === undefined)
  check('a move is cut to a short sentence', (cameraOf('x'.repeat(900)) ?? '').length === 300)

  // ---- the director of a turn sent with video
  const one = directorMessages({ char, settings, scene, turns, pov: 'first', video: true, videoParts: 1, videoSeconds: 5 })
  const system = text(one.slice(0, 1))
  const offered = shots.offered({ directed: false, alternates: [] })
  const ids = offered.map((c) => c.id)
  const card = (id: string): NonNullable<ReturnType<typeof shots.cardOf>> => shots.cardOf(id)!
  check('a library that was never given kinds of shot begins with the starter set, which is then its own', shots.cards().length === STARTER_SHOTS.length && shots.cards().every((c) => c.changedBy === 'starter'))
  check('a turn sent with video: the director is asked for the shot and the camera, before the staging', system.includes('- image.camera:') && system.includes(`"shot": "spot" | "arrival" | "travel", "camera": string,`) && !system.includes('"directed"') && system.indexOf('"shot": "spot"') < system.indexOf('"figures": ['))
  check('the shot is chosen first, from the cards of the library', system.includes('FIRST CHOOSE THE SHOT (image.shot)') && offered.length === 3 && offered.every((c) => system.includes(`    - "${c.id}": `) && system.includes(`  - THE SHOT "${c.id}". `)))
  check('the camera is still for the shots that hold it still, and one move for travel', system.includes(`For the shots "spot" and "arrival" it is "${CAMERA_STILL}". For "travel" it is one short plain sentence for its one move`))
  check('the account may be told as a moving camera sees it', system.includes('moving as image.camera says'))
  check('whoever travels with a moving camera is under way in the picture and to the last frame', system.includes('THE TRAVEL FILLS THE VIDEO') && system.includes('THE TRAVEL ALREADY UNDER WAY'))
  check('what the rules had of the instant and of an arrival is in the cards', system.includes('The instant is BEFORE the first movement') && system.includes('AN ARRIVAL IS WALKED OUT') && system.includes('image.motion walks them up and has them stop close'))
  check('the move is a film shot whatever the medium of the picture', system.includes('the medium of the picture (a phone photo, a painting) is its look and not how the shot is filmed'))
  const parts = text(directorMessages({ char, settings, scene, turns, pov: 'first', video: true, videoParts: 3, videoSeconds: 5 }).slice(0, 1))
  check('a video in parts: asked too, and its cards speak of image.beats', parts.includes('- image.camera:') && parts.includes('FIRST CHOOSE THE SHOT') && parts.includes('image.beats walks them up'))
  const plain = text(directorMessages({ char, settings, scene, turns, pov: 'first' }).slice(0, 1))
  check('a turn without video: not asked', !plain.includes('image.camera'))

  const required = (schema: object): string[] => (schema as { properties: { image: { required: string[] } } }).properties.image.required
  const keys = Object.keys((directorSchema(true, 1, false, false, ids) as { properties: { image: { properties: object } } }).properties.image.properties)
  check('the schema asks for the shot and the camera with a video in one part, before the staging', required(directorSchema(true, 1, false, false, ids)).includes('camera') && required(directorSchema(true, 1, false, false, ids)).includes('shot') && keys[0] === 'shot' && keys[1] === 'camera')
  check('with no cards the schema asks for the camera alone', required(directorSchema(true, 1)).includes('camera') && !required(directorSchema(true, 1)).includes('shot'))
  check('and with a video in parts', required(directorSchema(true, 3)).includes('camera'))
  check('not for a video from a first picture to a last one', !required(directorSchema(true, 1, false, true)).includes('camera'))
  check('not without a video', !required(directorSchema(false, 1, true)).includes('camera'))

  const answer = (camera: unknown, shot?: unknown): string =>
    JSON.stringify({ scene: {}, image: { generate: true, aspect: 'portrait', view: 'front', character: 'subject', figures: [], prompt: 'a shot', outfit: [], motion: 'She follows along the path.', shots: 'take', shot, camera } })
  check('its move is read from the answer', parseDirector(answer(MOVE), scene).image.camera === MOVE)
  check('its still camera is read from the answer', parseDirector(answer('Still'), scene).image.camera === CAMERA_STILL)
  check('an answer that says nothing of the camera decides nothing', parseDirector(answer(undefined), scene).image.camera === undefined)

  // ---- the shot
  check('the shot is read from the answer', parseDirector(answer(MOVE, 'travel'), scene).image.shot === 'travel' && parseDirector(answer('still', ' Arrival '), scene).image.shot === 'arrival')
  check('what is no id is no shot', parseDirector(answer(MOVE, 'not a card!'), scene).image.shot === undefined && parseDirector(answer(MOVE, 3), scene).image.shot === undefined)
  check('a shot that holds the camera still has a still camera, whatever was said of it', shots.shotCamera(card('spot'), MOVE) === CAMERA_STILL && shots.shotCamera(card('arrival'), undefined) === CAMERA_STILL)
  check('a travel shot has its move, or the card\'s own when none was said', shots.shotCamera(card('travel'), MOVE) === MOVE && shots.shotCamera(card('travel'), CAMERA_STILL) === card('travel').move && shots.shotCamera(card('travel'), undefined) === card('travel').move)
  check('with no card what was said of the camera stands', shots.shotCamera(undefined, MOVE) === MOVE && shots.shotCamera(undefined, undefined) === undefined)
  const firstLast = text(directorMessages({ char, settings, scene, turns, pov: 'first', video: true, videoParts: 1, videoSeconds: 5, guide: { firstLast: true } }).slice(0, 1))
  check('a video from a first picture to a last one is asked for no shot, and keeps the rules of the instant', !firstLast.includes('FIRST CHOOSE THE SHOT') && !firstLast.includes('"shot":') && firstLast.includes('The instant is BEFORE the first movement') && firstLast.includes('AN ARRIVAL IS WALKED OUT'))

  // ---- the shot the player directed
  const PUSH = 'pushes slowly in on her face'
  const guided = text(directorMessages({ char, settings, scene, turns, pov: 'first', video: true, videoParts: 1, videoSeconds: 5, guide: { shot: 'A slow push-in on her face as she answers.' } }).slice(0, 1))
  check('a turn whose player directed the video is offered the shot "directed", and its camera is what they asked', guided.includes('    - "directed": ') && guided.includes('  - THE SHOT "directed". ') && guided.includes('"shot": "spot" | "arrival" | "travel" | "directed", "camera"') && guided.includes('For "directed" it is what the player asked of the camera'))
  const standing = text(directorMessages({ char, settings, scene, turns, pov: 'first', video: true, videoParts: 1, videoSeconds: 5, direction: 'Film every video as a slow push-in.' }).slice(0, 1))
  check('a chat with a standing direction is offered it too', standing.includes('    - "directed": '))
  const enumOf = (schema: object): string[] => (schema as { properties: { image: { properties: { shot: { enum: string[] } } } } }).properties.image.properties.shot.enum
  check('the cards offered say whether it is among them', !shots.offered({ directed: false, alternates: [] }).some((c) => c.id === 'directed') && shots.offered({ directed: true, alternates: [] }).some((c) => c.id === 'directed') && enumOf(directorSchema(true, 1, false, false, ['spot', 'directed'])).includes('directed'))
  check('a directed shot has the camera that was written down for it, still when none was', shots.shotCamera(card('directed'), PUSH) === PUSH && shots.shotCamera(card('directed'), CAMERA_STILL) === CAMERA_STILL && shots.shotCamera(card('directed'), undefined) === CAMERA_STILL)
  check('every card has a name, and the Rules page gets them all with their placeholders filled', shots.shotCardViews('the player').length === shots.cards().length && shots.shotCardViews('the player').every((c) => c.name && c.when && c.picture && c.pass && !/\{user\}|\{account\}/.test(c.when + c.picture + (c.account ?? ''))))

  // ---- a video directed from its picture
  const direct = text(videoDirectionMessages({ settings, picture: 'data:image/png;base64,AAAA', caption: 'a woman on a garden path', moment: turns[1].content, seconds: 5, pov: 'first' }).slice(0, 1))
  check('a video directed from its picture: the director is asked what the camera does', direct.includes('- camera:') && direct.includes('"camera": string'))
  check('its picture is there already: the travel starts in the first instant', direct.includes('is under way from the first instant') && direct.includes(`It is "${CAMERA_STILL}" whenever the moment can play out`) && !direct.includes('FIRST CHOOSE THE SHOT'))
  check('its schema asks for it', (VIDEO_DIRECTION_SCHEMA.required as readonly string[]).includes('camera'))
  check('its move is read', parseVideoDirection(JSON.stringify({ motion: 'She walks.', shots: 'take', camera: MOVE }))?.camera === MOVE)
  check('its still camera is read', parseVideoDirection(JSON.stringify({ motion: 'She walks.', shots: 'take', camera: 'static' }))?.camera === CAMERA_STILL)

  // ---- the writer of the motion prompt
  const written = (o: { camera?: string; shots?: 'take' | 'cuts'; part?: { index: number; beats: string[] } }): string =>
    text(videoChangesMessages({ settings, caption: 'a woman on a garden path', opening: 'a woman on a garden path', moment: turns[1].content, seconds: 5, pov: 'first', sentWithVideo: true, motion: 'She follows along the path.', ...o }))
  const moving = written({ camera: MOVE, shots: 'take' })
  check('a moving camera: the writer is handed the move as given', moving.includes(`THE CAMERA MOVES, by the director's decision: "${MOVE}"`) && moving.includes(`# WHAT THE CAMERA DOES (the director's decision)\n${MOVE}`), moving.slice(-900))
  check('the move stands over a wording that holds the camera still', moving.includes('in this video the move stands'))
  // advice on how a move is worded is the model's (slice B): it moved out of the code into the shipped default of video.rules
  check('the move and the travel run from the first frame to the last, not in stages (wording of video.rules now)', LEGACY_VIDEO_WORDING.includes('THE MOVE AND THE TRAVEL RUN FROM THE FIRST FRAME TO THE LAST') && !moving.split('# WHAT THE CAMERA DOES')[0].split('\n').filter((l) => !l.startsWith('- ')).join('\n').includes('THE MOVE AND THE TRAVEL RUN'))
  const still = written({ camera: CAMERA_STILL, shots: 'take' })
  check('a still camera: the writer is told it holds still', still.includes('THE CAMERA HOLDS STILL') && still.includes('It holds still for the whole video.') && !still.includes('THE CAMERA MOVES'))
  const none = written({ shots: 'take' })
  check('no decision (a turn directed before the director was asked): nothing is said of the camera', !none.includes('THE CAMERA HOLDS STILL') && !none.includes('THE CAMERA MOVES') && !none.includes('# WHAT THE CAMERA DOES (the director'))
  const cuts = written({ camera: MOVE, shots: 'cuts' })
  check('shots with cuts keep their own angles: the camera decision is not handed on', !cuts.includes('THE CAMERA MOVES') && !cuts.includes('# WHAT THE CAMERA DOES (the director'))
  const inParts = written({ camera: MOVE, part: { index: 2, beats: ['She picks up the basket.', 'She follows along the path.'] } })
  check('a part of a video in parts is told of the move too', inParts.includes('THE CAMERA MOVES'))

  console.log(failed ? `${failed} FAILED` : 'all passed')
  process.exit(failed ? 1 : 0)
}

void main()
