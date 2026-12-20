// Runs the regression set of the shot library (docs/shot-library.md, scripts/shotscenes.json) against the
// running app, through the audit API: each scene is one message sent with video in a branch of a test
// chat with a made-up character. Turns are real: they use the owner's text accounts and graphics card
// (about two minutes a scene), one scene at a time. A scene's branch is deleted when it has been
// collected, unless --keep.
//
//   node scripts/shotset.mjs --chat <testChatId> --message <openingMessageId> --out <folder>
//        [--only id,id] [--keep] [--ffmpeg <path>] [--api http://127.0.0.1:5180]
//        [--label <name>]     also hands the run to the app, which keeps it and shows it with the kinds of shot (Rules, "Kinds of story, moment and shot")
//   node scripts/shotset.mjs --publish <folder of an earlier run> --label <name>       only hands a run over
//   node scripts/shotset.mjs --measure <video.mp4> [more.mp4 ...] --ffmpeg <path>     only the frame measure
//
// What is checked of the direction: the card the director chose (image.shot), the camera (still or moves), the staging of the first picture and
// the account, each against the scene's patterns. What is measured of the video, with ffmpeg: whether
// the place behind the figure holds or moves (background, below). A frame sheet is saved for the eye.
// A text the screen withholds cannot be checked and counts as "not checked", never as a pass.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const argv = process.argv.slice(2)
const arg = (name) => {
  const i = argv.indexOf('--' + name)
  return i < 0 ? undefined : argv[i + 1]
}
const flag = (name) => argv.includes('--' + name)
const API = (arg('api') ?? 'http://127.0.0.1:5180').replace(/\/$/, '')
const FF = arg('ffmpeg') ?? process.env.FFMPEG

// The scene checks and the two frame measures are one module with the lab's saved trial of the set
// (src/lab/shotchecks.ts, loaded by Node with its types stripped): this script reads the frames with
// ffmpeg and hands them over, the lab reads them through ComfyUI.
import { BACKGROUND_MOVES, BACKGROUND_SIDE, GAIT_HEIGHT, GAIT_WIDTH, PACE_JOGS, backgroundOf, checkScene, gaitOf, stagingOf } from '../src/lab/shotchecks.ts'
export { BACKGROUND_MOVES, PACE_JOGS }

// ---- the frame measure: does the place behind the figure hold, or move?
// Six frames spread over the video, 48 x 48, grey; the first against the last on a ring of ten blocks
// (shotchecks.ts backgroundOf). Calibrated on renders of 2026-12-12 (see docs/shot-library.md).
function background(video, seconds) {
  const SIDE = BACKGROUND_SIDE
  const raw = execFileSync(FF, ['-v', 'error', '-i', video, '-vf', `fps=6/${seconds.toFixed(2)},scale=${SIDE}:${SIDE}`, '-frames:v', '6', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 64 << 20 })
  const size = SIDE * SIDE
  const frames = Math.floor(raw.length / size)
  if (frames < 2) return undefined
  return backgroundOf(raw.subarray(0, size), raw.subarray((frames - 1) * size, frames * size))
}
// ---- the step measure: how fast does the person in the middle walk?
// Every frame's middle strip (the upper seven tenths), 24 x 240, grey (shotchecks.ts gaitOf).
// Calibrated on the owner's verdicts of 2026-12-12: videos called perfect walk at 1.0 to 1.7 steps a
// second, the one called a light jog at 2.7; a slow-motion feel measured 0.4.
function gait(video, fps = 25) {
  const W = GAIT_WIDTH
  const H = GAIT_HEIGHT
  const raw = execFileSync(FF, ['-v', 'error', '-i', video, '-vf', `crop=iw*0.3:ih*0.7:iw*0.35:0,scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 256 << 20 })
  const n = Math.floor(raw.length / (W * H))
  const strips = []
  for (let f = 0; f < n; f++) strips.push(raw.subarray(f * W * H, (f + 1) * W * H))
  return gaitOf(strips, fps)
}
function seconds(video) {
  try {
    execFileSync(FF, ['-i', video], { stdio: ['ignore', 'ignore', 'pipe'] })
  } catch (e) {
    const m = /Duration: (\d+):(\d+):(\d+\.\d+)/.exec(String(e.stderr))
    if (m) return +m[1] * 3600 + +m[2] * 60 + +m[3]
  }
  return 5
}

if (flag('measure')) {
  if (!FF) throw new Error('--measure needs --ffmpeg <path> (or FFMPEG).')
  for (const v of argv.slice(argv.indexOf('--measure') + 1).filter((a) => /\.mp4$/i.test(a))) {
    const b = background(v, seconds(v))
    const g = gait(v)
    console.log(`${b >= BACKGROUND_MOVES ? 'moves' : 'holds'}  ${String(b).padStart(5)}  ${g ? `${g.steps} steps a second (faster half ${g.fastest}${g.fastest > PACE_JOGS ? ', a jog' : ''}), bounce ${g.bounce}%` : 'no step measure'}  ${v}`)
  }
  process.exit(0)
}

const SCENES = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'shotscenes.json'), 'utf8')).scenes

// ---- handing a run to the app: the server keeps the files in its own data folder (PUT /api/upload/shottest)
// and shows them on the cards. The card and the card check go by the scene list as it is now, so a run
// from before a scene was renamed or moved to another card is filed where the scene is today.
async function publish(folder, label) {
  if (!/^[A-Za-z0-9_-]+$/.test(label ?? '')) throw new Error('--label has to be a plain name (letters, digits, - and _).')
  const ids = readdirSync(folder).filter((id) => existsSync(join(folder, id, 'result.json')))
  if (!ids.length) throw new Error('No scene results in ' + folder)
  const when = Math.min(...ids.map((id) => statSync(join(folder, id, 'result.json')).mtimeMs))
  const d = new Date(when)
  const two = (n) => String(n).padStart(2, '0')
  const run = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}-${label}`
  const put = async (scene, name, body) => {
    const r = await fetch(`${API}/api/upload/shottest?run=${run}&scene=${scene}&name=${name}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body })
    if (!r.ok) throw new Error(`${scene}/${name}: ${r.status} ${(await r.text()).slice(0, 200)}`)
  }
  for (const id of ids) {
    const r = JSON.parse(readFileSync(join(folder, id, 'result.json'), 'utf8'))
    const scene = SCENES.find((x) => x.id === id)
    const card = scene?.card ?? r.card
    const checks = { ...r.checks }
    if (r.direction?.shot !== undefined && scene) checks.card = r.direction.shot === scene.card ? 'pass' : 'FAIL'
    const test = { scene: id, card, label, at: Math.round(statSync(join(folder, id, 'result.json')).mtimeMs), text: scene?.text, eye: scene?.eye, checks, background: r.background, shot: r.direction?.shot, camera: r.direction?.camera }
    await put(id, 'test.json', Buffer.from(JSON.stringify(test, null, 1)))
    for (const name of ['video.mp4', 'picture.png', 'sheet.jpg']) if (existsSync(join(folder, id, name))) await put(id, name, readFileSync(join(folder, id, name)))
  }
  console.log(`handed over ${ids.length} scenes as ${run}`)
}
if (arg('publish')) {
  await publish(arg('publish'), arg('label'))
  process.exit(0)
}

// ---- the run
const CHAT = arg('chat')
const OPENING = arg('message')
const OUT = arg('out')
if (!CHAT || !OPENING || !OUT) throw new Error('Usage: node scripts/shotset.mjs --chat <testChatId> --message <openingMessageId> --out <folder> [--only id,id] [--keep] [--ffmpeg <path>]')
const only = arg('only')?.split(',')
const scenes = SCENES
mkdirSync(OUT, { recursive: true })

const call = async (name, args, wait) => {
  const r = await (await fetch(`${API}/api/audit/call/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(wait ? { args, wait } : { args }) })).json()
  if (r.error) throw new Error(`${name}: ${typeof r.error === 'string' ? r.error : JSON.stringify(r.error)}`)
  return r.result
}
/** A text as the screen handed it over, or nothing when it was withheld. */
const text = (x) => (typeof x === 'string' ? x : undefined)
const BUSY = ['queued', 'running']

async function runScene(scene) {
  const dir = join(OUT, scene.id)
  mkdirSync(dir, { recursive: true })
  const started = Date.now()
  const fork = await call('chats:fork', [CHAT, OPENING])
  try {
    // a scene with a direction of the player's (guide) sends it along, as the owner would direct a turn
    await call('turn:send', [fork.id, scene.text, { kind: 'video', ...(scene.guide ? { guide: scene.guide } : {}) }])
    let swipe
    for (;;) {
      const settled = (await call('wait', [{ chat: fork.id, seconds: 100 }])).settled
      const chat = await call('chats:get', [fork.id])
      const last = chat.messages[chat.messages.length - 1]
      swipe = last.role === 'assistant' ? last.swipes[last.sel] : undefined
      const image = swipe?.image
      const going = !swipe || swipe.status === 'writing' || swipe.status === 'directing' || !image || BUSY.includes(image.status) || !image.video || BUSY.includes(image.video.status)
      if (image?.status === 'error' || image?.video?.status === 'error' || swipe?.status === 'error') break
      if (settled && !going) break
      if (Date.now() - started > 12 * 60000) throw new Error('no result after 12 minutes')
      await new Promise((r) => setTimeout(r, 5000))
    }
    const d = swipe.director?.image ?? {}
    const video = swipe.image?.video
    const staging = stagingOf(d.figures ?? [])
    const camera = text(d.camera)
    const account = text(d.motion)
    const result = {
      id: scene.id,
      card: scene.card,
      minutes: +((Date.now() - started) / 60000).toFixed(1),
      direction: { shot: d.shot, camera, shots: d.shots, view: d.view, staging, account },
      // the plan the reply was written from, when replies are planned first: its first line names the shot
      plan: text(swipe.plan),
      prompt: text(video?.prompt),
      speech: text(video?.speech?.text),
      picture: swipe.image && { status: swipe.image.status, rating: swipe.image.rating },
      video: video && { status: video.status, rating: video.rating, workflow: video.workflow, frames: video.frames, fps: video.fps },
      checks: {}
    }
    // the files and the frame measure; the checks of the direction and the video are shotchecks.ts's, at the end
    let measured
    const get = async (rel, name) => {
      const r = await fetch(`${API}/api/audit/media/chats/${fork.id}/${rel}`)
      if (!r.ok) return r.status
      writeFileSync(join(dir, name), Buffer.from(await r.arrayBuffer()))
      return 200
    }
    if (swipe.image?.file) result.pictureGot = await get(swipe.image.file, 'picture.png')
    if (video?.file && video.status === 'done') {
      result.videoGot = await get(video.file, 'video.mp4')
      if (result.videoGot === 200 && FF) {
        const secs = video.frames && video.fps ? video.frames / video.fps : seconds(join(dir, 'video.mp4'))
        execFileSync(FF, ['-v', 'error', '-y', '-i', join(dir, 'video.mp4'), '-vf', `fps=12/${secs.toFixed(2)},scale=320:-1,tile=6x2`, '-frames:v', '1', join(dir, 'sheet.jpg')])
        result.background = background(join(dir, 'video.mp4'), secs)
        // a scene of people who walk: nobody jogs, in either half of the clip (the owner's verdict on a walk that came out as a light jog)
        if (scene.video?.pace === 'walk') result.gait = gait(join(dir, 'video.mp4'), video.fps || 25)
        measured = { speech: result.speech, background: result.background, gait: result.gait }
      }
    }
    result.checks = checkScene(scene, { shot: d.shot, camera: d.camera, staging, account: d.motion, video: measured, videoMade: !!video && video.status === 'done' })
    result.eye = scene.eye
    writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 1))
    return result
  } finally {
    if (!flag('keep')) await call('chats:delete', [fork.id]).catch(() => undefined)
  }
}

const results = []
for (const scene of scenes) {
  if (only && !only.includes(scene.id)) continue
  let r
  try {
    r = await runScene(scene)
  } catch (e) {
    r = { id: scene.id, card: scene.card, checks: { ran: 'FAIL' }, error: String(e?.message ?? e) }
  }
  results.push(r)
  const failed = Object.values(r.checks).includes('FAIL')
  console.log(`${failed ? 'FAIL' : 'pass'}  ${r.id.padEnd(20)} ${Object.entries(r.checks).map(([k, v]) => `${k}: ${v}`).join(' · ')}${r.background !== undefined ? ` · background ${r.background}` : ''}${r.gait ? ` · ${r.gait.steps} steps a second (faster half ${r.gait.fastest}), bounce ${r.gait.bounce}%` : ''}${r.minutes ? ` · ${r.minutes} min` : ''}${r.error ? ` · ${r.error}` : ''}`)
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 1))
}
const failed = results.filter((r) => Object.values(r.checks).includes('FAIL'))
console.log(`${results.length - failed.length} of ${results.length} scenes pass what can be checked by rule; the frame sheets are for the eye (${OUT}).`)
if (arg('label')) await publish(OUT, arg('label')).catch((e) => console.log('not handed to the app: ' + (e?.message ?? e)))
process.exit(failed.length ? 1 : 0)
