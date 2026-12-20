/**
 * A check of everything that talks to a decision model: the client (decisions.ts), the check of a
 * turn's picture in a chat (picturecheck.ts, pipeline.ts renderInto) and the lab's tools for it, on a
 * scratch data folder with a made-up decision service and a made-up ComfyUI. No picture here is a
 * render: each is one flat colour drawn by this script, and the made-up service "sees" a scene by
 * that colour. What it is for: a call that lost its statements asks nothing, a picture outside what
 * the model takes is resized, an answer that is not a probability is never read as "no", and in a
 * chat a picture that misses points is rendered once more and the better one kept, and only once.
 * Pictures go through picturefixtures.ts's made-up picture workflow, adopted and set (the app has no built-in graph).
 * Run: SCENECHAT_DATA=<an empty scratch folder> SCENECHAT_OPENROUTER_BASE=http://127.0.0.1:5297 npx tsx scripts/decisiontest.ts
 */
import { createServer } from 'node:http'
import { adoptPictureFixtures, fixtureComfy } from './picturefixtures'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as store from '../src/server/store'
import * as calls from '../src/server/calls'
import * as decisions from '../src/server/decisions'
import * as pictureCheck from '../src/server/picturecheck'
import * as pipeline from '../src/server/pipeline'
import * as rules from '../src/server/rules'
import * as rulesets from '../src/server/rulesets'
import { callTool, type Run } from '../src/lab/tools'
import { loadConfig } from '../src/lab/config'
import { decodePng } from '../src/lab/png'
import type { Chat, PictureCheck } from '../src/shared/types'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')
if (!/127\.0\.0\.1:5297/.test(process.env.SCENECHAT_OPENROUTER_BASE ?? '')) throw new Error('Point SCENECHAT_OPENROUTER_BASE at the made-up decision service of this script.')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1200)}`}`)
}

// ---- the pictures: one flat colour each, and what the made-up service "sees" in that colour
const flat = (w: number, h: number, rgb: [number, number, number]): Buffer => {
  const data = new Uint8Array(w * h * 3)
  for (let i = 0; i < w * h; i++) data.set(rgb, i * 3)
  return decisions.encodePng(w, h, data)
}
/** The check question of the made-up alternate "night". */
const NIGHT_CHECK = 'Is the scene lit only by moonlight?'
interface Scene {
  people: string
  view: string
  night: boolean
  /** Phrases that are true of the picture: a statement that has one of them holds. */
  holds: string[]
  /** Items by what is seen of them: worn, missing or unseen. */
  worn: Record<string, string>
  /** Things of a detect list that are in the picture. */
  things?: string[]
}
const SCENES: Record<string, Scene> = {
  // green: what the direction asks for
  '0,200,0': { people: 'one', view: 'front', night: false, holds: ['raising a sword', 'centre of the frame', 'a sword is in the picture', 'to the knees'], worn: { 'red cloak': 'worn', 'leather boots': 'unseen' }, things: ['a sword', 'a red cloak', 'a stone wall'] },
  // red: another picture altogether
  '200,0,0': { people: 'two', view: 'back', night: true, holds: ['a watermark is visible', 'face only'], worn: { 'red cloak': 'missing', 'leather boots': 'missing' } },
  // blue: right but for where the figure stands
  '0,0,200': { people: 'one', view: 'front', night: false, holds: ['raising a sword', 'a sword is in the picture', 'head and shoulders'], worn: { 'red cloak': 'worn', 'leather boots': 'unseen' } },
  // cyan: the action right, two people and off-centre
  '0,200,200': { people: 'two', view: 'front', night: false, holds: ['raising a sword', 'a sword is in the picture'], worn: { 'red cloak': 'worn', 'leather boots': 'unseen' } },
  // magenta: one person, centred, the action lost
  '200,0,200': { people: 'one', view: 'front', night: false, holds: ['centre of the frame', 'a sword is in the picture'], worn: { 'red cloak': 'worn', 'leather boots': 'unseen' } }
}
const GOOD = flat(640, 960, [0, 200, 0])
const BAD = flat(640, 960, [200, 0, 0])
const MID = flat(640, 960, [0, 0, 200])
const sceneOf = (png: Buffer): string => {
  const p = decodePng(png)
  const at = (Math.floor(p.height / 2) * p.width + Math.floor(p.width / 2)) * p.channels
  return [p.data[at], p.data[at + 1], p.data[at + 2]].join(',')
}

// ---- a decision service that answers by the colour of the picture, and keeps every request
interface Seen {
  model: string
  pictures: { width: number; height: number; scene: string }[]
  texts: string[]
  questions: Record<string, { type: string; instructions: string; criteria?: unknown }>
}
const requests: Seen[] = []
let down = false
const service = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const json = (v: unknown, status = 200): void => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(v))
  }
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    if (url.pathname.endsWith('/models')) {
      const model = (id: string, input: string[], output: string[]): unknown => ({ id, name: id, description: 'A made-up model.', context_length: 32768, pricing: { prompt: '0.000000042', completion: '0' }, architecture: { input_modalities: input, output_modalities: output } })
      return json({ data: [model('fake/decider', ['text', 'image'], ['decisions']), model('fake/words-only', ['text'], ['decisions']), model('fake/chatter', ['text', 'image'], ['text'])] })
    }
    if (url.pathname !== '/alpha/decisions' || req.method !== 'POST') return json({ error: { code: 404, message: 'not found' } }, 404)
    if (down) return json({ error: { code: 503, message: 'the made-up service is down' } }, 503)
    const asked = JSON.parse(body) as { model: string; state: unknown; questions: Seen['questions'] }
    const parts = Array.isArray(asked.state) ? asked.state : [asked.state]
    const seen: Seen = { model: asked.model, pictures: [], texts: [], questions: asked.questions }
    for (const part of parts) {
      if (typeof part === 'string') {
        seen.texts.push(part)
        continue
      }
      const data = /^data:image\/(png|jpeg);base64,(.+)$/s.exec((part as { image_url?: { url?: string } }).image_url?.url ?? '')
      if (!data) return json({ error: { code: 400, message: 'an image part has to be a PNG or JPEG data URL' } }, 400)
      const png = Buffer.from(data[2], 'base64')
      const size = decisions.sizeOf(png)
      // as the real services do: a picture outside what the model takes is refused, not read
      if (Math.min(size.width, size.height) < 280) return json({ error: { code: 400, message: `image too small: ${size.width}x${size.height}` } }, 400)
      if (Math.max(size.width, size.height) > 1568) return json({ error: { code: 413, message: `image too large: ${size.width}x${size.height}` } }, 413)
      seen.pictures.push({ ...size, scene: sceneOf(png) })
    }
    requests.push(seen)
    // several pictures: what is true of the last one (a video's last frame)
    const scene = SCENES[seen.pictures.at(-1)?.scene ?? ''] ?? SCENES['200,0,0']
    const answers: Record<string, unknown> = {}
    for (const [key, q] of Object.entries(asked.questions)) {
      const said = q.instructions.toLowerCase()
      if (said.includes('decline this')) answers[key] = { type: 'refusal' }
      else if (said.includes('garble this')) answers[key] = { type: 'noul', noul: 'very likely' }
      else if (said.includes('hard to tell')) answers[key] = { type: 'noul', noul: 0.5 }
      else if (said.startsWith('is this in the picture? ')) answers[key] = { type: 'noul', noul: said.includes('maybe') ? 0.5 : (scene.things ?? []).includes(said.slice(24)) ? 0.96 : 0.04 }
      else if (said.startsWith('does that text ask for this')) answers[key] = { type: 'noul', noul: seen.texts.join(' ').toLowerCase().includes(said.split('? ')[1].replace(/^an? /, '')) ? 0.95 : 0.03 }
      else if (q.type === 'choice' && 'none' in (q.criteria as Record<string, string>) && 'o1' in (q.criteria as Record<string, string>)) {
        // a group of a detect list: the first thing of it that is in the picture takes the share, as a strong thing does; things the model is taken in by get a little
        const texts = q.criteria as Record<string, string>
        const options = Object.keys(texts)
        const hit = options.find((o) => o !== 'none' && (scene.things ?? []).includes(texts[o].toLowerCase()))
        const lures = options.filter((o) => /decoy|maybe/.test(texts[o]))
        const pick = hit ?? 'none'
        answers[key] = { type: 'choice', choice: pick, confidence: 0.9, probabilities: Object.fromEntries(options.map((o) => [o, o === pick ? 0.9 : lures.includes(o) ? 0.03 : 0])) }
      } else if (q.type === 'noul') answers[key] = { type: 'noul', noul: said.includes('lit only by moonlight') ? (scene.night ? 0.97 : 0.02) : scene.holds.some((h) => said.includes(h)) ? 0.93 : 0.06 }
      else if (q.type === 'choice') {
        const options = Object.keys(q.criteria as Record<string, string>)
        const texts = q.criteria as Record<string, string>
        const pick = options.includes('worn')
          ? (Object.entries(scene.worn).find(([item]) => said.includes(item))?.[1] ?? 'missing')
          : options.includes('front')
            ? scene.view
            : options.includes('more')
              ? scene.people
              : (options.find((o) => scene.holds.some((h) => texts[o].toLowerCase().includes(h))) ?? options[0])
        answers[key] = { type: 'choice', choice: pick, confidence: 0.9, probabilities: Object.fromEntries(options.map((o) => [o, o === pick ? 0.9 : 0.1 / (options.length - 1)])) }
      } else if (q.type === 'score') {
        const levels = q.criteria as string[]
        const at = Math.max(0, levels.findIndex((l) => scene.holds.some((h) => l.toLowerCase().includes(h))))
        answers[key] = { type: 'score', score: at, probabilities: Object.fromEntries(levels.map((_, i) => [String(i), i === at ? 1 : 0])), confidence: 1 }
      } else if (asked.model === 'fake/no-boxes') return json({ error: { code: 400, message: 'this model does not answer box questions' } }, 400)
      else answers[key] = { type: 'box', box: { top: 0.1, bottom: 0.9, left: 0.2, right: 0.6 }, confidence: 0.8 }
    }
    return json({ id: 'gen-dec-test', model: `${asked.model}-20260101`, provider: 'Made-up', answers, usage: { input_tokens: 900 * Math.max(1, seen.pictures.length), output_tokens: 0, cost: 0.00004 } })
  })
})

// ---- a ComfyUI that "renders" at once: each job gets the next picture of the list
const queued: Buffer[] = []
const rendered = new Map<string, Buffer>()
const seeds: number[] = []
const comfy = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const json = (v: unknown): void => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(v))
  }
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    if (url.pathname === '/system_stats') return json({ devices: [{ name: 'test', vram_free: 1, vram_total: 2 }], system: { argv: [] } })
    if (url.pathname === '/queue') return json({ queue_running: [], queue_pending: [] })
    if (url.pathname.startsWith('/object_info')) return json({})
    if (url.pathname === '/internal/logs/raw') return json({ entries: [] })
    if (url.pathname === '/prompt' && req.method === 'POST') {
      const id = `p${rendered.size + 1}`
      rendered.set(id, queued.shift() ?? BAD)
      const graph = (JSON.parse(body) as { prompt: Record<string, { inputs?: Record<string, unknown> }> }).prompt
      for (const node of Object.values(graph)) for (const [k, v] of Object.entries(node.inputs ?? {})) if (/seed/i.test(k) && typeof v === 'number') seeds.push(v)
      return json({ prompt_id: id })
    }
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.split('/')[2]
      return json({ [id]: { status: { completed: true, status_str: 'success' }, outputs: { '9': { images: [{ filename: `${id}.png`, subfolder: '', type: 'temp' }] } } } })
    }
    if (url.pathname === '/view') {
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(rendered.get(String(url.searchParams.get('filename')).replace('.png', '')) ?? BAD)
    }
    res.writeHead(404)
    res.end()
  })
})

const CAPTION = 'A woman in a red cloak raises a sword in a stone hall.'

async function main(): Promise<void> {
  await new Promise<void>((r) => service.listen(5297, '127.0.0.1', r))
  await new Promise<void>((r) => comfy.listen(5298, '127.0.0.1', r))
  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(await import('../src/server/pictures'))
  await store.saveSettings({ comfy: { ...first.comfy, unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors', url: 'http://127.0.0.1:5298', ...fixtureComfy(), useReference: false, livePreview: false } })
  // a made-up alternate with a check question: its point stands where the picture's alternate is asked
  rulesets.saveTag({ name: 'night', about: 'Moonlit scenes', kind: 'alternate', when: 'The scene is lit only by moonlight.', alternate: { check: NIGHT_CHECK } }, 'test')

  // ---------------------------------------------------------------- the client
  check('a new settings file has no decision model and checks nothing', first.decisions.model === '' && first.decisions.pictures === 'off' && first.decisions.floor === 0.3, first.decisions)
  check('where the Decisions API is: beside the chat API, not under it', decisions.decisionsUrlFor('https://openrouter.ai/api/v1') === 'https://openrouter.ai/api/alpha/decisions' && decisions.decisionsUrlFor('http://127.0.0.1:5297') === 'http://127.0.0.1:5297/alpha/decisions')
  check('a picture inside the limits keeps its size', JSON.stringify(decisions.fitSize(832, 1216, first.decisions)) === '{"width":832,"height":1216}')
  check('one that is too large is brought down to the longest side allowed, its shape kept', JSON.stringify(decisions.fitSize(2000, 1200, first.decisions)) === '{"width":1568,"height":941}', decisions.fitSize(2000, 1200, first.decisions))
  check('one that is too small is brought up to the shortest side allowed', JSON.stringify(decisions.fitSize(200, 300, first.decisions)) === '{"width":280,"height":420}', decisions.fitSize(200, 300, first.decisions))
  let threw = ''
  try {
    decisions.fitSize(100, 1500, first.decisions)
  } catch (e) {
    threw = String(e)
  }
  check('a shape no size inside the limits has is refused in words', /too elongated/.test(threw), threw)
  const big = decisions.fitPicture(flat(2000, 1200, [0, 200, 0]), first.decisions)
  check('a large PNG is resized, and is still the same picture', big.width === 1568 && big.height === 941 && big.resized?.from === '2000 x 1200' && sceneOf(big.data) === '0,200,0', { w: big.width, h: big.height })
  check('a PNG inside the limits is sent as it is, byte for byte', decisions.fitPicture(GOOD, first.decisions).data === GOOD)
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08]), Buffer.from([0x03, 0xc0, 0x02, 0x80]), Buffer.alloc(16)])
  check('the size of a JPEG is read from its header', JSON.stringify(decisions.sizeOf(jpeg)) === '{"width":640,"height":960,"mime":"image/jpeg"}', decisions.sizeOf(jpeg))
  try {
    threw = ''
    decisions.fitPicture(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(20)]), first.decisions)
  } catch (e) {
    threw = String(e)
  }
  check('a WebP is refused in words, not sent', /PNG or a JPEG/.test(threw) && /WEBP/.test(threw), threw)

  const yesno = { type: 'yesno', ask: 'x' } as const
  check('an answer that is not a probability is unanswered, never a no', decisions.readAnswer(yesno, { type: 'noul', noul: 'likely' }).type === 'unanswered' && decisions.readAnswer(yesno, { type: 'noul', noul: 1.4 }).type === 'unanswered' && decisions.readAnswer(yesno, undefined).type === 'unanswered')
  check('a declined question is refused, not unanswered and not a no', decisions.readAnswer(yesno, { type: 'refusal' }).type === 'refused')
  check('a choice outside the options is unanswered', decisions.readAnswer({ type: 'choice', ask: 'x', options: { a: 'A', b: 'B' } }, { type: 'choice', choice: 'c', probabilities: { c: 1 } }).type === 'unanswered')
  check('a box outside the picture is unanswered', decisions.readAnswer({ type: 'locate', ask: 'x' }, { type: 'box', box: { top: 0.5, bottom: 0.2, left: 0, right: 1 } }).type === 'unanswered')

  try {
    threw = ''
    await decisions.decide({ state: [{ picture: GOOD }], questions: { a: yesno } })
  } catch (e) {
    threw = String(e)
  }
  check('without a decision model a call says so, and asks nothing', /No decision model is set/.test(threw) && /set_picture_check/.test(threw) && requests.length === 0, threw)
  try {
    threw = ''
    await decisions.decide({ model: 'fake/decider', state: [{ picture: GOOD }], questions: { 'a b': yesno } })
  } catch (e) {
    threw = String(e)
  }
  check('a key the service would refuse is refused before the call', /cannot be the key/.test(threw) && requests.length === 0, threw)

  const metered: { model: string; cost?: number }[] = []
  const d1 = await calls.metered(
    (model, usage) => metered.push({ model, cost: usage?.cost }),
    () => decisions.decide({ model: 'fake/decider', state: ['Context.', { picture: flat(2000, 1200, [0, 200, 0]) }], questions: { sword: { type: 'yesno', ask: 'Is this true? A sword is in the picture.' }, no: { type: 'yesno', ask: 'Please decline this.' }, odd: { type: 'yesno', ask: 'Garble this.' } } })
  )
  check('a call answers every question by its key', d1.answers.sword.type === 'yesno' && (d1.answers.sword as { yes: number }).yes === 0.93 && d1.answers.no.type === 'refused' && d1.answers.odd.type === 'unanswered', d1.answers)
  check('the picture arrived resized, with the text beside it', requests.length === 1 && requests[0].pictures[0].width === 1568 && requests[0].pictures[0].scene === '0,200,0' && requests[0].texts[0] === 'Context.' && d1.pictures[0].resized?.from === '2000 x 1200', requests[0])
  check('the call is counted like any model call: model and cost reach whoever meters', metered.length === 1 && metered[0].model === 'fake/decider' && metered[0].cost === 0.00004 && d1.cost === 0.00004 && d1.model === 'fake/decider-20260101', metered)
  const listed = await decisions.listModels()
  check('the list of decision models leaves out models that write text', listed.map((m) => m.id).join() === 'fake/decider,fake/words-only' && listed[0].takes.join() === 'image' && listed[0].price === 0.042, listed)

  // ---------------------------------------------------------------- the points of a picture
  const wanted = pictureCheck.pointsFor({
    figures: [{ who: 'Mara', place: 'centre of the frame', doing: 'raising a sword' }],
    people: 1,
    worn: ['red cloak', 'leather boots'],
    alternates: [{ name: 'night', check: NIGHT_CHECK, want: false }],
    view: 'front',
    lines: ['A sword is in the picture.', 'never: A watermark is visible.']
  })
  check('a direction becomes points: people, doing, place, each item worn, each alternate with a check question, view, and the lab\'s lines', wanted.map((w) => w.point.key).join() === 'people,figure1_doing,figure1_place,worn1,worn2,alternate_night,view,rule1,rule2', wanted.map((w) => w.point.key))
  check('a "never:" line is wanted not to hold, and is asked without the word', wanted[8].point.want === 'no' && wanted[8].point.text === 'A watermark is visible.' && !/never/i.test(wanted[8].question.ask))
  check('nothing is asked about what the direction does not say', pictureCheck.pointsFor({ figures: [] }).length === 0 && pictureCheck.pointsFor({ alternates: [{ name: 'night', check: NIGHT_CHECK, want: true }] }).map((w) => w.point.want).join() === 'yes')
  const settings = await store.saveSettings({ decisions: { ...first.decisions, model: 'fake/decider' } })
  const good = await pictureCheck.check(GOOD, wanted, settings)
  check('a picture that has it all misses nothing', good.missed === 0 && !good.error && good.points.find((p) => p.key === 'figure1_doing')?.strength === 0.93 && good.points.find((p) => p.key === 'rule2')?.strength === 0.94, good.points)
  check('an item whose part of the body is out of the frame is not held against the picture', good.points.find((p) => p.key === 'worn2')?.unseen === true && good.points.find((p) => p.key === 'worn2')?.strength === undefined && good.points.find((p) => p.key === 'worn1')?.strength === 0.947, good.points.filter((p) => p.about === 'worn'))
  const bad = await pictureCheck.check(BAD, wanted, settings)
  check('a picture of something else misses every point', bad.missed === 9 && bad.points.every((p) => p.missed) && bad.points.find((p) => p.key === 'people')?.saw === 'two' && bad.points.find((p) => p.key === 'alternate_night')?.strength === 0.03, bad.points)
  check('with nothing marked decisive, no picture is kept over another', !pictureCheck.better(good, bad) && !pictureCheck.better(bad, good) && !pictureCheck.better(good, good))
  const declined = await pictureCheck.check(GOOD, [{ point: { key: 'r', about: 'rule', text: 'Decline this.', want: 'yes' }, question: { type: 'yesno', ask: 'Decline this.' } }], settings)
  check('a point the model declines is not missed', declined.missed === 0 && declined.points[0].refused === true && declined.points[0].strength === undefined, declined.points)
  down = true
  const failedCheck = await pictureCheck.check(GOOD, wanted, settings)
  down = false
  check('a check the service fails comes back with its error and no points, and does not throw', /503/.test(failedCheck.error ?? '') && failedCheck.points.length === 0 && failedCheck.missed === 0, failedCheck)

  // ---------------------------------------------------------------- a chat
  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Mara' })
  const chat = {
    id: store.uid(),
    characterId: char.id,
    title: 'test',
    initialScene: store.emptyScene(),
    tags: [],
    messages: [
      { id: 'user0001', role: 'user', sel: 0, createdAt: 1, swipes: [{ id: 's0', content: 'I watch her.', status: 'done', createdAt: 1 }] },
      {
        id: 'turn0001',
        role: 'assistant',
        sel: 0,
        createdAt: 2,
        swipes: [
          {
            id: 'swipe00001',
            content: 'Mara raises the sword.',
            status: 'done',
            createdAt: 2,
            director: {
              analysis: '',
              beat: '',
              guidance: '', memory: [], cast: [],
              scene: store.emptyScene(),
              outfit: ['red cloak', 'leather boots'],
              image: { generate: true, aspect: 'portrait', prompt: CAPTION, view: 'front', character: true, figures: [{ who: 'Mara', place: 'centre of the frame', doing: 'raising a sword' }] }
            },
            image: { id: 'i1', file: 'images/i1.png', prompt: CAPTION, negative: 'blurry', seed: 7, width: 640, height: 960, status: 'done', mode: 't2i', unet: 'model-a.safetensors', loras: [] }
          }
        ]
      }
    ],
    createdAt: 1,
    updatedAt: 2
  } as unknown as Chat
  mkdirSync(join(store.chatDir(chat.id), 'images'), { recursive: true })
  writeFileSync(join(store.chatDir(chat.id), 'images', 'i1.png'), MID)
  await store.saveChat(chat)
  const picture = async (): Promise<{ check?: PictureCheck; seed: number; status: string; scene: string }> => {
    const now = await store.getChat(chat.id)
    const image = now!.messages[1].swipes[0].image!
    return { check: image.check, seed: image.seed, status: image.status, scene: sceneOf(readFileSync(join(store.chatDir(chat.id), image.file!))) }
  }
  const render = async (pictures: Buffer[], keepSeed = false): Promise<{ renders: number; asked: number; seeds: number[] }> => {
    const [r0, a0, s0] = [rendered.size, requests.length, seeds.length]
    queued.length = 0
    queued.push(...pictures)
    await pipeline.rerenderImage(chat.id, 'swipe00001', undefined, undefined, keepSeed)
    return { renders: rendered.size - r0, asked: requests.length - a0, seeds: seeds.slice(s0) }
  }

  // the lab's own lines for this turn
  rules.setRule('picture.check', ['- A sword is in the picture.', 'never: A watermark is visible.', '@when "kneeling"', '- The figure is on its knees.'].join('\n'), 'test')
  check('the picture.check block takes @when lines and has nothing wrong with it', !rules.getRule('picture.check').problems?.length && rules.getRule('picture.check').selects === true, rules.getRule('picture.check'))

  await store.saveSettings({ decisions: { ...settings.decisions, pictures: 'off' } })
  let did = await render([BAD])
  let now = await picture()
  check('off: a picture is rendered and nobody is asked about it', did.renders === 1 && did.asked === 0 && now.check === undefined && now.status === 'done' && now.scene === '200,0,0', { did, now })

  await store.saveSettings({ decisions: { ...settings.decisions, pictures: 'record' } })
  did = await render([BAD])
  now = await picture()
  check('record: the picture is checked once, what was found is kept with it, and it is not rendered again', did.renders === 1 && did.asked === 1 && now.check?.missed === 9 && now.check.again === undefined && now.scene === '200,0,0', { did, check: now.check })
  check('the points are the direction\'s and the lab\'s lines for this turn, without the line for another kind of turn', now.check?.points.map((p) => p.key).join() === 'people,figure1_doing,figure1_place,worn1,worn2,alternate_night,view,rule1,rule2', now.check?.points.map((p) => p.key))
  check('the model was shown the picture and the note on names, and no caption', requests.at(-1)!.pictures.length === 1 && requests.at(-1)!.texts.length === 1 && /stands for a figure/.test(requests.at(-1)!.texts[0]) && !requests.at(-1)!.texts.join(' ').includes('stone hall'), requests.at(-1)!.texts)
  const stored = (await store.getChat(chat.id))!.messages[1].swipes[0]
  check('the call is in the turn\'s own account of its calls, with what it cost', stored.calls?.find((c) => c.step === 'pictureCheck')?.cost === 0.00004 && stored.calls?.find((c) => c.step === 'pictureCheck')?.model === 'fake/decider', stored.calls)
  const flow = (await pipeline.turnFlow(chat.id, 'turn0001')) as unknown as { steps: { id: string; checked?: { summary: string; lines: string[] } }[]; totals: { cost?: number } }
  const shown = flow.steps.find((s) => s.id === 'picture')?.checked
  check('"How this turn was made" says what was found on the picture step, and counts the cost', /9 of 9 points below 30%/.test(shown?.summary ?? '') && shown?.lines.length === 9 && /missed/.test(shown.lines.join('\n')) && flow.totals.cost === 0.00004, { shown, totals: flow.totals })

  await store.saveSettings({ decisions: { ...settings.decisions, pictures: 'retry', retryOn: ['people', 'doing', 'place'] } })
  did = await render([BAD, GOOD])
  now = await picture()
  check('retry: a picture that misses points is rendered once more with another seed, and the better one is the turn\'s', did.renders === 2 && did.asked === 2 && did.seeds.length === 2 && did.seeds[0] !== did.seeds[1] && now.scene === '0,200,0' && now.seed === did.seeds[1] && now.check?.missed === 0 && now.check.again?.kept === 'second' && now.check.again.other.missed === 9 && now.check.again.other.seed === did.seeds[0] && now.check.cost === 0.00008, { did, now })
  did = await render([MID, BAD])
  now = await picture()
  check('a second render that is worse is not kept: the first stays, with its own seed', did.renders === 2 && now.scene === '0,0,200' && now.seed === did.seeds[0] && now.check?.missed === 1 && now.check.again?.kept === 'first' && now.check.again.other.missed === 9 && now.check.again.other.lacked.length === 9, { did, now })
  did = await render([GOOD, BAD])
  now = await picture()
  check('a picture that misses nothing is not rendered again', did.renders === 1 && did.asked === 1 && now.scene === '0,200,0' && now.check?.again === undefined, { did, now })
  did = await render([BAD, GOOD], true)
  now = await picture()
  check('a render asked for with its own seed is checked and never made a second time', did.renders === 1 && did.asked === 1 && now.scene === '200,0,0' && now.check?.missed === 9 && now.check.again === undefined, { did, now })
  down = true
  did = await render([BAD, GOOD])
  now = await picture()
  down = false
  check('a check that cannot be made stops nothing: the picture is the turn\'s, unchecked, and the reason is kept', did.renders === 1 && now.status === 'done' && now.scene === '200,0,0' && /503/.test(now.check?.error ?? '') && now.check?.again === undefined, { did, now })
  await store.saveSettings({ decisions: { ...settings.decisions, pictures: 'retry', model: '' } })
  did = await render([BAD, GOOD])
  check('without a model nothing is checked, whatever the mode says', did.renders === 1 && did.asked === 0 && (await picture()).check === undefined, did)

  // ---------------------------------------------------------------- the lab's tools
  await store.saveSettings({ decisions: { ...settings.decisions, pictures: 'off', model: '' } })
  const run = { id: 'test-run', dir: join(process.env.SCENECHAT_DATA!, 'lab-run'), config: await loadConfig(), model: 'test', signal: new AbortController().signal, images: new Map(), renders: 0 } as unknown as Run
  mkdirSync(run.dir, { recursive: true })
  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, any>> => {
    try {
      const out = await callTool(name, JSON.stringify(args), run)
      const o = typeof out === 'string' ? { said: out } : (out as Record<string, unknown>)
      // a tool that refuses answers with its reason under error
      return typeof o.error === 'string' ? { threw: o.error } : o
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  const files = { good: join(run.dir, 'good.png'), bad: join(run.dir, 'bad.png'), big: join(run.dir, 'big.png') }
  writeFileSync(files.good, GOOD)
  writeFileSync(files.bad, BAD)
  writeFileSync(files.big, flat(2000, 1200, [0, 200, 0]))
  const ids: string[] = []
  for (const f of Object.values(files)) ids.push(String((await call('load_image', { path: f, rating: 'public' })).id))
  const [goodId, badId, bigId] = ids
  // the tags of the session's pictures (tag_media): public and private, and sfw and nsfw, their names before 2026-12-17, are taken too
  let tags = await call('tag_media', { private: [badId], nsfw: [bigId] })
  check('tag_media tags private, also by the old name nsfw', tags.tagged?.[badId] === 'private' && tags.tagged?.[bigId] === 'private' && run.images.get(bigId)?.rating === 'private', tags)
  tags = await call('tag_media', { sfw: [badId, bigId], public: [goodId] })
  check('and public, also by the old name sfw', [goodId, badId, bigId].every((id) => tags.tagged?.[id] === 'public' && run.images.get(id)?.rating === 'public'), tags)

  let before = requests.length
  let r = await call('image_check', { images: [goodId], statements: ['A sword is in the picture.'] })
  check('image_check without a model set says so, and asks nothing', /No decision model is set/.test(String(r.threw)) && requests.length === before, r)
  r = await call('set_picture_check', { pictures: 'record' })
  check('set_picture_check refuses to check pictures without a model', /without a decision model/.test(String(r.threw)) && (await store.getSettings()).decisions.pictures === 'off', r)
  r = await call('set_picture_check', { model: 'fake/chatter' })
  check('it refuses a model that is no decision model, and names the ones there are', /not among the decision models/.test(String(r.threw)) && /fake\/decider/.test(String(r.threw)), r)
  r = await call('set_picture_check', { model: 'fake/words-only' })
  check('and one that takes no pictures', /text only/.test(String(r.threw)), r)
  r = await call('set_picture_check', { model: 'fake/decider', pictures: 'sometimes' })
  check('an unknown mode changes nothing', /off, record, retry/.test(String(r.threw)) && (await store.getSettings()).decisions.model === '', r)
  r = await call('set_picture_check', { model: 'fake/decider', pictures: 'record', floor: 0.4 })
  check('it sets model, mode and floor, and says what each was before', r.changed?.model?.to === 'fake/decider' && r.changed?.pictures?.from === 'off' && r.changed?.floor?.to === 0.4 && (await store.getSettings()).decisions.pictures === 'record', r)
  r = await call('set_picture_check', { floor: 0.3, pictures: 'off' })
  check('and changes only what it is given', r.changed?.model === undefined && r.now?.model === 'fake/decider' && r.now?.floor === 0.3, r)
  r = await call('decision_models', {})
  check('decision_models lists them with what each takes, and says which is set', r.set === 'fake/decider' && r.models?.length === 2 && r.models[1].takes.join() === 'text only', r)

  before = requests.length
  r = await call('image_check', { images: [goodId, badId] })
  check('image_check without statements is refused in words, names what arrived, and asks nothing', /no statements arrived/.test(String(r.threw)) && /its arguments: images/.test(String(r.threw)) && requests.length === before, r)
  r = await call('image_check', { statements: ['A sword is in the picture.'] })
  check('and without images likewise', /no images arrived/.test(String(r.threw)) && /its arguments: statements/.test(String(r.threw)) && requests.length === before, r)
  r = await call('image_check', { images: ['img-999'], statements: ['A sword is in the picture.'] })
  check('an image that is not of the session is named', /No image or video img-999/.test(String(r.threw)) && requests.length === before, r)
  r = await call('image_check', { images: [goodId, badId, bigId], statements: ['A sword is in the picture.', 'A watermark is visible.', 'Please decline this.'] })
  check(
    'image_check gives a strength per statement and image, each image judged by itself',
    requests.length === before + 3 &&
      r.results?.length === 3 &&
      r.results[0].strengths[0].strength === 0.93 &&
      r.results[0].strengths[1].strength === 0.06 &&
      r.results[1].strengths[0].strength === 0.06 &&
      r.results[1].strengths[1].strength === 0.93 &&
      /declined/.test(r.results[0].strengths[2].notAnswered) &&
      r.results[0].strengths[2].strength === undefined &&
      r.cost === 0.00012 &&
      r.model === 'fake/decider-20260101',
    r
  )
  check('a picture too large for the model was resized, and the answer says so', r.resizedForTheModel?.join() === '2000 x 1200 to 1568 x 941' && r.results[2].strengths[0].strength === 0.93 && requests.at(-1)!.pictures[0].width === 1568, r.resizedForTheModel)
  before = requests.length
  r = await call('image_check', { images: [badId, goodId], statements: ['A sword is in the picture.'], together: true, context: 'Frames of one video.' })
  check('together: all the images in one call, in order, with the context and the order said', requests.length === before + 1 && requests.at(-1)!.pictures.map((p) => p.scene).join(' ') === '200,0,0 0,200,0' && requests.at(-1)!.texts[0] === 'Frames of one video.' && requests.at(-1)!.texts[1].includes(`${badId}, ${goodId}`) && r.results?.length === 1 && r.results[0].strengths[0].strength === 0.93 && /together/.test(r.judged), r)

  r = await call('image_choice', { images: [goodId], question: 'How much of the figure is in the frame?' })
  check('image_choice without options is refused in words', /needs a question and two to twelve options/.test(String(r.threw)), r)
  r = await call('image_choice', { images: [goodId, badId], question: 'How much of the figure is in the frame?', options: ['Face only', 'Down to the knees', 'The whole figure'] })
  check('image_choice names the option picked, in the words it was given, with every probability', r.results?.[0].choice === 'Down to the knees' && r.results[0].probabilities['Down to the knees'] === 0.9 && r.results[1].choice === 'Face only' && Object.keys(r.results[0].probabilities).length === 3, r)
  r = await call('image_scale', { images: [goodId, badId], question: 'How much of the figure does the frame show?', levels: ['Face only', 'Head and shoulders', 'Down to the knees', 'The whole figure'] })
  check('image_scale gives a score along the levels, lowest first, and the nearest level', r.results?.[0].score === 2 && r.results[0].nearest === 'Down to the knees' && r.results[1].score === 0 && r.scale?.['3'] === 'The whole figure', r)
  r = await call('image_scale', { images: [goodId], question: 'x', levels: ['only one'] })
  check('image_scale with fewer than two levels is refused in words', /two to ten levels/.test(String(r.threw)), r)
  r = await call('image_locate', { image: bigId, things: ['the sword'] })
  check('image_locate gives a box as fractions and in pixels of the picture as it was sent', r.found?.[0].box.left === 0.2 && r.found[0].pixels.x === 314 && r.found[0].pixels.of === '1568 x 941' && r.found[0].shareOfFrame === 0.32, r)
  r = await call('image_locate', { image: goodId })
  check('image_locate without things is refused in words', /no things/.test(String(r.threw)), r)
  r = await call('image_locate', { image: goodId, things: ['the sword'], model: 'fake/no-boxes' })
  check('a model that cannot locate says so in the service\'s words', /does not answer box questions/.test(String(r.threw)) && /Not every decision model answers where/.test(String(r.threw)), r)

  before = requests.length
  r = await call('chat_picture_check', { message: 'turn0001' })
  check('chat_picture_check without a chat is refused in words', /needs the id of a chat/.test(String(r.threw)) && requests.length === before, r)
  r = await call('chat_picture_check', { chat: chat.id, message: 'turn0001', pointsOnly: true })
  check('pointsOnly lists the points of the turn and asks nothing', requests.length === before && r.points?.length === 9 && r.points[1].statement === 'Mara: raising a sword' && r.points[8].wanted === 'no' && r.result === undefined, r)
  r = await call('chat_picture_check', { chat: chat.id, message: 'turn0001' })
  check('it checks the turn\'s own picture, weakest point first, whatever the mode for chats', requests.length === before + 1 && r.inChats?.pictures === 'off' && r.result?.missed === 9 && r.result.points[0].strength <= r.result.points[1].strength && /turn's own picture/.test(r.checked), r)
  r = await call('chat_picture_check', { chat: chat.id, message: 'turn0001', image: goodId })
  check('with image it holds a picture of the session against the same points', r.result?.missed === 0 && /given with the call/.test(r.checked) && requests.at(-1)!.pictures[0].scene === '0,200,0', r)
  const after = await picture()
  check('and none of it changed the chat', after.scene === '200,0,0' && after.check === undefined)

  // ---------------------------------------------------------------- T-0044: what a reading proves, and what may cause a second render
  check(
    'what a figure is doing is split into its separate actions, and a thing held with another is not',
    pictureCheck.atomsOf('raising a sword and stepping forward').join('|') === 'raising a sword|stepping forward' &&
      pictureCheck.atomsOf('holding a cup and saucer').length === 1 &&
      pictureCheck.atomsOf('kneeling, slowly lifting the lid while looking up').join('|') === 'kneeling|slowly lifting the lid|looking up' &&
      pictureCheck.atomsOf('sitting; reading; smiling; humming').length === 3,
    [pictureCheck.atomsOf('raising a sword and stepping forward'), pictureCheck.atomsOf('kneeling, slowly lifting the lid while looking up'), pictureCheck.atomsOf('sitting; reading; smiling; humming')]
  )
  const split = pictureCheck.pointsFor({ figures: [{ who: 'Mara', place: 'left', doing: 'raising a sword and stepping forward' }] })
  check(
    'each action is a point of its own, asked with the whole description beside it',
    split.map((w) => w.point.key).join() === 'figure1_doing1,figure1_doing2,figure1_place' && split[1].point.text === 'Mara: stepping forward' && split[1].question.ask.includes('"raising a sword and stepping forward"') && split[1].question.ask.includes('one part of that'),
    split.map((w) => [w.point.key, w.question.ask])
  )
  const bounds = { floor: 0.3, sure: 0.7 }
  const probe = pictureCheck.pointsFor({ figures: [{ who: 'Mara', place: '', doing: 'raising a sword' }], people: 1 })
  const at = (yes: number): ReturnType<typeof pictureCheck.readPoint> => pictureCheck.readPoint(probe[1], { type: 'yesno', yes }, bounds)
  check('a strength between floor and sure concludes nothing: neither missed nor shown', at(0.2).missed === true && at(0.5).unsure === true && !at(0.5).missed && !at(0.81).unsure && !at(0.81).missed && at(0.69).unsure === true, [at(0.2), at(0.5), at(0.81)])
  const told = pictureCheck.readPoint(probe[0], { type: 'choice', choice: 'unclear', probabilities: { unclear: 0.6, one: 0.3, two: 0.1 }, confidence: 0.6 }, bounds)
  const partly = pictureCheck.readPoint(probe[0], { type: 'choice', choice: 'one', probabilities: { unclear: 0.2, one: 0.6, two: 0.2 }, confidence: 0.6 }, bounds)
  check('a count that cannot be told is not judged, and one that can is read among the answers that say something', told.unclear === true && told.strength === undefined && !told.missed && partly.strength === 0.75 && !partly.unclear, [told, partly])
  check(
    'people are counted by heads and torsos, never by limbs alone, and the model may say it cannot tell',
    /head or their torso/.test(probe[0].question.ask) && /Hands, arms, legs, feet or a lap .* are not a person/.test(probe[0].question.ask) && probe[0].question.type === 'choice' && 'unclear' in probe[0].question.options,
    probe[0].question
  )
  const firstPerson = pictureCheck.pointsFor({ figures: [{ who: 'Mara', place: 'centre', doing: 'raising a sword' }, { who: 'User', place: 'foreground', doing: 'reaching for the hilt', viewer: true }], people: 1 })
  check(
    'the viewer in first person is no figure with a place: their action is asked of the parts that reach into the frame, and that a part is there',
    firstPerson.map((w) => w.point.key).join() === 'people,figure1_doing,figure1_place,figure2_doing,figure2_body' && firstPerson[0].point.want === 'one' && /seen through the eyes/.test(firstPerson[3].question.ask) && firstPerson[4].point.about === 'body',
    firstPerson.map((w) => [w.point.key, w.question.ask])
  )
  const dressed = pictureCheck.pointsFor({ worn: ['white dress (on the torso and the legs)', 'grey blouse pulled open', 'button-down shirt'] })
  check(
    'a garment is asked for as being on the figure, in whatever way: the parts it was recorded on are no requirement',
    dressed[0].point.text === 'white dress' && !/torso|legs/.test(dressed[0].question.ask.replace(/pushed up or down/, '')) && /in whatever way it is worn/.test(dressed[0].question.ask) && /nowhere on that person/.test((dressed[0].question as { options: Record<string, string> }).options.missing),
    dressed[0].question
  )
  check(
    'how it is worn is a point of its own, only where the words say a way, and never part of whether it is there',
    dressed.map((w) => w.point.key).join() === 'worn1,worn2,worn2_state,worn3' && dressed[2].point.about === 'state' && dressed[2].question.type === 'yesno',
    dressed.map((w) => w.point.key)
  )
  // a dress on the torso and pushed off the legs: there, and so not missed
  const displaced = pictureCheck.readPoint(dressed[0], { type: 'choice', choice: 'worn', probabilities: { worn: 0.9, missing: 0.06, unseen: 0.04 }, confidence: 0.9 }, bounds)
  check('a garment that is on the body and displaced is not missed', displaced.strength === 0.938 && !displaced.missed, displaced)

  const line = (text: string): ReturnType<typeof pictureCheck.readLine> => pictureCheck.readLine(text)
  const which = line('must which: How far has the hand come? | resting on the hilt | reaching towards the hilt | drawing the blade')
  check(
    'a line of picture.check is a statement, a "never", a choice of states, each decisive with "must"',
    which.kind === 'choice' && which.must && which.options[0] === 'resting on the hilt' && line('must never: A watermark is visible.').kind === 'statement' && (line('must never: A watermark is visible.') as { never: boolean; must: boolean }).never && (line('must: The sword is raised.') as { must: boolean }).must && !(line('The sword is raised.') as { must: boolean }).must,
    [which, line('must never: A watermark is visible.')]
  )
  check('a choice without states is not used, and the lab is told why', line('which: How far? | only one').kind === 'unusable' && pictureCheck.unusableLines(['which: How far? | only one', 'A sword.']).length === 1 && pictureCheck.pointsFor({ lines: ['which: How far? | only one'] }).length === 0)
  const phased = pictureCheck.pointsFor({ lines: ['must which: How far has the hand come? | resting on the hilt | reaching towards the hilt | drawing the blade', 'A sword is in the picture.'] })
  const phase = phased[0]
  const options = (phase.question as { options: Record<string, string> }).options
  check(
    'a choice goes to the model in the order of its words with "cannot be told" added, and the wanted state is known by its key',
    phase.point.decisive === true && options[phase.point.want] === 'resting on the hilt' && Object.values(options).join('|') === 'drawing the blade|reaching towards the hilt|resting on the hilt|It cannot be told from the picture.' && phased[1].point.decisive === undefined,
    { want: phase.point.want, options }
  )
  const wrongPhase = pictureCheck.readPoint(phase, { type: 'choice', choice: 's2', probabilities: { s1: 0.2, s2: 0.47, s3: 0.25, unclear: 0.08 }, confidence: 0.47 }, bounds)
  const noPhase = pictureCheck.readPoint(phase, { type: 'choice', choice: 'unclear', probabilities: { s1: 0.2, s2: 0.2, s3: 0.1, unclear: 0.5 }, confidence: 0.5 }, bounds)
  check(
    'a picture read as another state misses the point; one that cannot be told is left unjudged',
    wrongPhase.missed === true && wrongPhase.strength === 0.272 && wrongPhase.saw === 'reaching towards the hilt' && noPhase.unclear === true && !noPhase.missed && /cannot be told/.test(pictureCheck.pointLine(noPhase)) && /^must: /.test(pictureCheck.pointLine(wrongPhase)),
    [wrongPhase, noPhase, pictureCheck.pointLine(wrongPhase)]
  )

  // which of two renders is kept: by the decisive points, never by the average
  const made = (points: Partial<PictureCheck['points'][number]>[]): PictureCheck => {
    const full = points.map((p, i) => ({ key: `p${i}`, about: 'rule' as const, text: `p${i}`, want: 'yes', ...p }))
    return { model: 'm', at: 0, ms: 0, floor: 0.3, sure: 0.7, points: full, missed: full.filter((p) => p.missed).length }
  }
  const must = { decisive: true }
  const firstRender = made([{ ...must, strength: 0.1, missed: true }, { ...must, strength: 0.95 }, { strength: 0.4, unsure: true }, { strength: 0.4, unsure: true }])
  const traded = made([{ ...must, strength: 0.9 }, { ...must, strength: 0.1, missed: true }, { strength: 0.99 }, { strength: 0.99 }])
  const fewerButLost = made([{ ...must, strength: 0.9 }, { ...must, strength: 0.5, unsure: true }, { strength: 0.99 }, { strength: 0.99 }])
  const fixed = made([{ ...must, strength: 0.9 }, { ...must, strength: 0.9 }, { strength: 0.35, unsure: true }, { strength: 0.35, unsure: true }])
  const fixedButWorseElsewhere = made([{ ...must, strength: 0.9 }, { ...must, strength: 0.9 }, { strength: 0.1, missed: true }, { strength: 0.1, missed: true }])
  check('a second render that gains one decisive point by losing another is not kept, however much higher its average', !pictureCheck.better(traded, firstRender) && pictureCheck.meanOf(traded.points) > pictureCheck.meanOf(firstRender.points))
  check('nor one that is no longer sure of a decisive point the first had', !pictureCheck.better(fewerButLost, firstRender))
  check('one that gains the decisive point and loses none is kept, though its average is lower', pictureCheck.better(fixed, firstRender) && pictureCheck.meanOf(fixed.points) < pictureCheck.meanOf(traded.points))
  check('but not when it misses more points in all than the first', !pictureCheck.better(fixedButWorseElsewhere, firstRender))
  check('and a miss on advice alone is no reason for a second render', pictureCheck.decisiveMisses(made([{ strength: 0.1, missed: true }, { ...must, strength: 0.5, unsure: true }])).length === 0)
  check(
    'the settings as saved: sure never below the floor, and only kinds of point the app builds in retryOn',
    decisions.cleanSettings({ ...first.decisions, model: 'm', floor: 0.8, sure: 0.5, retryOn: ['people', 'rule', 'nonsense'] as never }).sure === 0.8 &&
      decisions.cleanSettings({ ...first.decisions, model: 'm', retryOn: ['view', 'people', 'rule'] as never }).retryOn.join() === 'people,view' &&
      first.decisions.sure === 0.7 &&
      first.decisions.retryOn.length === 0,
    decisions.cleanSettings({ ...first.decisions, model: 'm', floor: 0.8, sure: 0.5 })
  )

  // ---- in a chat: only a decisive miss renders again
  await store.saveSettings({ decisions: { ...settings.decisions, pictures: 'retry', retryOn: [] } })
  did = await render([BAD, GOOD])
  now = await picture()
  check('retry with nothing marked decisive records and renders nothing again: every miss is advice', did.renders === 1 && did.asked === 1 && now.check?.missed === 9 && now.check.again === undefined && now.scene === '200,0,0' && /no|9 of 9/.test(pictureCheck.summary(now.check)), { did, check: now.check && pictureCheck.summary(now.check) })
  rules.setRule('picture.check', ['must: A sword is in the picture.', 'never: A watermark is visible.'].join('\n'), 'test')
  did = await render([BAD, GOOD])
  now = await picture()
  check('a line the lab marked "must" does cause one, and the summary says how many misses were decisive', did.renders === 2 && now.scene === '0,200,0' && now.check?.again?.kept === 'second' && now.check.points.find((p) => p.key === 'rule1')?.decisive === true, { did, now })
  rules.setRule('picture.check', ['- A sword is in the picture.', 'never: A watermark is visible.'].join('\n'), 'test')
  await store.saveSettings({ decisions: { ...settings.decisions, pictures: 'retry', retryOn: ['people', 'doing', 'place'] } })
  // first: two people and off-centre, the action right. second: one person, centred, the action lost.
  did = await render([flat(640, 960, [0, 200, 200]), flat(640, 960, [200, 0, 200])])
  now = await picture()
  check(
    'a second render that has the count and the place and lost the action is not kept: the first stays, with what it lacks on record',
    did.renders === 2 && now.scene === '0,200,200' && now.check?.again?.kept === 'first' && pictureCheck.decisiveMisses(now.check).length === 2 && now.check.again.other.missed === 1 && /raising a sword/.test(now.check.again.other.lacked.join(' ')) && /2 of them decisive/.test(pictureCheck.summary(now.check)),
    { did, summary: now.check && pictureCheck.summary(now.check), again: now.check?.again }
  )
  await store.saveSettings({ decisions: { ...settings.decisions, pictures: 'off', retryOn: [] } })

  // a turn in first person with the viewer's hand in it
  const withViewer = (await store.getChat(chat.id))!
  const copy = JSON.parse(JSON.stringify(withViewer.messages[1])) as (typeof withViewer.messages)[number]
  copy.id = 'turn0002'
  copy.swipes[0].id = 'swipe00002'
  copy.swipes[0].director!.image.figures = [{ who: 'Mara', place: 'centre of the frame', doing: 'raising a sword and stepping forward' }, { who: 'User', place: 'foreground', doing: 'reaching for the hilt' }] as never
  copy.swipes[0].director!.outfit = ['red cloak (on the torso and the legs)']
  withViewer.messages.push(copy)
  await store.saveChat(withViewer)
  r = await call('chat_picture_check', { chat: chat.id, message: 'turn0002', pointsOnly: true })
  check(
    'a turn in first person: the viewer is not counted, the character\'s actions are separate points, the garment is asked without its parts',
    r.points?.map((p: { key: string }) => p.key).join() === 'people,figure1_doing1,figure1_doing2,figure1_place,figure2_doing,figure2_body,worn1,alternate_night,view,rule1,rule2' && r.points[0].wanted === 'one' && r.points[6].statement === 'red cloak' && typeof r.points[1].asked === 'string' && r.inChats?.sure === 0.7,
    r.points?.map((p: { key: string; statement: string }) => [p.key, p.statement])
  )

  // ---------------------------------------------------------------- the check suite
  r = await call('check_suite', {})
  check('the suite starts empty and says what to put in it', r.version === 0 && r.cases?.length === 0 && /empty/.test(r.note), r)
  before = requests.length
  r = await call('check_suite_add', { images: [goodId], label: 'a sword, raised' })
  check('a case without questions is refused in words and nothing is stored', /no questions arrived/.test(String(r.threw)) && /its arguments: images, label/.test(String(r.threw)) && (await call('check_suite', {})).cases.length === 0, r)
  r = await call('check_suite_add', { images: [goodId], label: 'x', questions: [{ type: 'statement', ask: 'A sword is in the picture.', expect: 'probably' }] })
  check('a question without a usable expectation is refused, and names what is allowed', /yes, no or unsure/.test(String(r.threw)), r)
  r = await call('check_suite_add', { images: [goodId], label: 'x', questions: [{ type: 'choice', ask: 'How much?', options: ['Face only', 'Down to the knees'], expect: 'The whole figure' }] })
  check('a choice expected at none of its options is refused', /none of its options/.test(String(r.threw)), r)
  r = await call('check_suite_add', {
    images: [goodId],
    label: 'a sword, raised, the figure to the knees (made-up picture)',
    questions: [
      { type: 'statement', ask: 'A sword is in the picture.', expect: 'yes' },
      { type: 'statement', ask: 'A watermark is visible.', expect: 'no' },
      { type: 'choice', ask: 'How much of the figure is in the frame?', options: ['Face only', 'Down to the knees', 'It cannot be told from the picture'], expect: 'down to the knees' },
      { type: 'scale', ask: 'How much of the figure does the frame show?', levels: ['Face only', 'Head and shoulders', 'Down to the knees', 'The whole figure'], expect: '2-3' },
      { type: 'locate', ask: 'the sword', expect: 'left' },
      { type: 'statement', ask: 'It is hard to tell whether the blade is drawn.', expect: 'unsure' }
    ]
  })
  check('a case the lab alone labelled is added and marked as proving nothing', r.added === 'case-001' && r.confirmedBy === 'the lab' && /counts for nothing/.test(r.note) && r.suiteVersion === 1 && requests.length === before, r)
  ;(run.images.get(badId) as { review?: unknown }).review = { verdict: 'failure', note: 'no sword anywhere', at: 1 }
  r = await call('check_suite_add', { images: [badId], label: 'owner-reviewed negative: no sword', questions: [{ type: 'statement', ask: 'A sword is in the picture.', expect: 'no' }, { type: 'statement', ask: 'A watermark is visible.', expect: 'no' }] })
  check('a case on a picture the owner reviewed carries their review and counts as theirs', r.added === 'case-002' && r.confirmedBy === 'owner review' && r.note === undefined, r)
  r = await call('check_suite_add', { images: [goodId, bigId], label: 'two frames', ownerWords: 'both have the sword', questions: [{ type: 'statement', ask: 'A sword is in the picture.', expect: 'yes' }] })
  check('one the owner confirmed in words is theirs too, as quoted', r.added === 'case-003' && r.confirmedBy === 'owner, as quoted by the lab', r)
  r = await call('check_suite_run', { repeats: 2 })
  const byId = (id: string): { questions: { ask: string; expect: string; outcome: string; got: unknown }[] } => r.cases.find((c: { id: string }) => c.id === id)
  check(
    'a run keeps apart what the owner confirmed and what the lab alone labelled',
    r.suiteVersion === 3 && r.ownerConfirmed?.cases === 2 && r.ownerConfirmed.questions === 3 && r.ownerConfirmed.passed === 2 && r.ownerConfirmed.failed === 1 && r.labelledByTheLabAlone?.cases === 1 && r.labelledByTheLabAlone.questions === 6 && r.labelledByTheLabAlone.passed === 6,
    { owner: r.ownerConfirmed, lab: r.labelledByTheLabAlone, cases: r.cases }
  )
  check(
    'each question is judged against what was expected: yes, no, unsure, an option, a range of levels, a half of the frame',
    byId('case-001').questions.map((q) => q.outcome).join() === 'pass,pass,pass,pass,pass,pass' && byId('case-002').questions[1].outcome === 'fail' && byId('case-002').questions[0].outcome === 'pass',
    [byId('case-001').questions, byId('case-002').questions]
  )
  check(
    'exact repeats are reported by themselves, each call made twice unchanged',
    requests.length === before + 6 && r.exactRepeats?.questionsCompared >= 8 && r.exactRepeats.largestSpread === 0 && /2 times/.test(r.exactRepeats.each) && Array.isArray(byId('case-001').questions[0].got) && /not variance/.test(r.note),
    r.exactRepeats
  )
  check('a case of several pictures is sent as one call, in order, every time', requests.at(-1)!.pictures.map((p) => p.scene).join(' ') === '0,200,0 0,200,0' && /2 pictures follow, in order/.test(requests.at(-1)!.texts.join(' ')) && requests.at(-1)!.questions.q1.instructions === 'Is this true of the pictures? A sword is in the picture.', requests.at(-1))
  r = await call('check_suite_exclude', { case: 'case-003' })
  check('excluding a case needs the reason', /needs the reason/.test(String(r.threw)), r)
  r = await call('check_suite_exclude', { case: 'case-003', reason: 'the owner could not say which frame is which' })
  check('an excluded case is kept and not counted', r.excluded === 'the owner could not say which frame is which' && (await call('check_suite', {})).counted === 2 && (await call('check_suite', {})).cases.length === 3, r)
  r = await call('check_suite_run', {})
  check('a run without repeats leaves it out and says that variance was not measured', r.ownerConfirmed?.cases === 1 && r.cases.length === 2 && /not measured/.test(String(r.exactRepeats)) && !Array.isArray(r.cases[0].questions[0].got), r)
  r = await call('check_suite_run', { cases: ['case-003', 'case-099'] })
  check('a case that does not exist is named', /No such case: case-099/.test(String(r.threw)), r)

  // a turn as a case: the app's own points for it, held against a picture the owner found wrong
  r = await call('check_suite_add_turn', { chat: chat.id, message: 'turn0002', label: 'x' })
  check('a turn without expectations is refused in words', /no expects arrived/.test(String(r.threw)), r)
  r = await call('check_suite_add_turn', { chat: chat.id, message: 'turn0002', image: badId, label: 'x', expects: [{ point: 'drawing a bow', expect: 'not shown' }] })
  check('an expectation for a point the turn does not have is refused, with the points it has', /builds no point for "drawing a bow"/.test(String(r.threw)) && /figure1_doing2 \(Mara: stepping forward\)/.test(String(r.threw)), r)
  r = await call('check_suite_add_turn', {
    chat: chat.id,
    message: 'turn0002',
    image: badId,
    label: 'owner-reviewed negative for the action: the sword is not raised',
    expects: [{ point: 'figure1_doing1', expect: 'not shown' }, { point: 'red cloak', expect: 'missed' }, { point: 'people', expect: 'not missed' }]
  })
  check('a turn is added with the direction it has today and the picture given', r.added === 'case-004' && r.confirmedBy === 'owner review' && r.pointsOfTheTurn?.length === 11, r)
  r = await call('check_suite_run', { cases: ['case-004'] })
  check(
    'and is run through the app\'s own check: the action the owner found missing is not passed, and a wrong count is caught as a failed expectation',
    r.cases?.[0].questions.map((q: { outcome: string }) => q.outcome).join() === 'pass,pass,fail' && /figure1_doing1: Mara: raising a sword/.test(r.cases[0].questions[0].ask) && r.ownerConfirmed?.failed === 1,
    r.cases?.[0]
  )
  const suiteFile = JSON.parse(readFileSync(join(store.libraryDir(), 'check-suite', 'suite.json'), 'utf8')) as { version: number; cases: { id: string; images: string[]; asked?: { figures?: unknown[]; retryOn?: unknown } }[] }
  check(
    'the suite is a versioned file with its own copies of the pictures, and a turn case keeps the direction without the settings of the day',
    suiteFile.version === 5 && suiteFile.cases.length === 4 && suiteFile.cases[3].asked?.figures?.length === 2 && suiteFile.cases[3].asked.retryOn === undefined && sceneOf(readFileSync(join(store.libraryDir(), 'check-suite', 'images', suiteFile.cases[3].images[0]))) === '200,0,0' && readFileSync(join(store.libraryDir(), 'check-suite', 'runs.jsonl'), 'utf8').trim().split('\n').length === 3,
    suiteFile.cases.map((c) => c.images)
  )

  // ---------------------------------------------------------------- the detect list: thousands of things asked about in a few calls
  const answersIn = (o: Record<string, { type: string; criteria?: unknown }>): number[] => Object.values(o).map((q) => (q.type === 'choice' ? Object.keys(q.criteria as object).length : 0))
  r = await call('detect_list', {})
  check('the detect list starts empty and says how to fill it', r.things === 0 && r.items?.length === 0 && /detect_list_add/.test(r.note), r)
  before = requests.length
  r = await call('image_detect', { image: goodId })
  check('looking for an empty list is refused in words and asks nothing', /detect list is empty/.test(String(r.threw)) && requests.length === before, r)
  r = await call('detect_list_add', {})
  check('adding without things is refused in words', /no items arrived/.test(String(r.threw)) && /its arguments: none/.test(String(r.threw)), r)
  const things = Array.from({ length: 600 }, (_, i) => `thing number ${i + 1}`)
  things[10] = 'a sword'
  things[20] = 'a red cloak'
  things[30] = 'a decoy bird'
  things[300] = 'a maybe moon'
  things[590] = 'a stone wall'
  r = await call('detect_list_add', { items: things })
  check('600 things are added in one call, and the answer counts them instead of repeating them', r.added === 600 && r.things === 600 && r.version === 1 && r.alreadyOnTheList === undefined, r)
  r = await call('detect_list_add', { items: ['A SWORD', '  a   lantern '] })
  check('a thing already there is not added twice, capitals aside', r.added === 1 && r.alreadyOnTheList?.join() === 'A SWORD' && r.things === 601, r)
  r = await call('detect_list_add', { items: ['a cup', 'x'.repeat(130)] })
  check('a thing that is a sentence refuses the whole call', /Nothing was added/.test(String(r.threw)) && (await call('detect_list', {})).things === 601, r)
  r = await call('detect_list', { contains: 'SWORD' })
  check('the list is read by the page, narrowed by words', r.matching === 1 && r.items.join() === 'a sword' && r.things === 601, r)
  r = await call('detect_list', { from: 300 })
  check('and from a place on, with what is left named', r.items.length === 300 && r.items[0] === 'a maybe moon' && /1 more: call again with from 600/.test(r.more), { n: r.items?.length, first: r.items?.[0], more: r.more })

  before = requests.length
  r = await call('image_detect_unasked', { image: goodId })
  check('without the text the picture was made from, "not asked for" is refused in words and not taken to mean everything', /no requested text arrived/.test(String(r.threw)) && /its arguments: image/.test(String(r.threw)) && /image_detect\b/.test(String(r.threw)) && requests.length === before, r)
  r = await call('image_detect_unasked', { requested: 'A woman in a red cloak raising a sword.' })
  check('without an image it is refused in words', /no image arrived/.test(String(r.threw)) && requests.length === before, r)
  r = await call('image_detect_unasked', { images: [goodId, badId], requested: 'A woman in a red cloak raising a sword.' })
  check('one picture a call', /2 images arrived/.test(String(r.threw)) && requests.length === before, r)

  r = await call('image_detect_unasked', { image: goodId, requested: 'A woman in a red cloak raising a sword.' })
  const mine = requests.slice(before)
  check(
    'what is in the picture and was not asked for comes back, with what was asked for beside it',
    r.unasked?.length === 1 && r.unasked[0].thing === 'a stone wall' && r.unasked[0].strength === 0.96 && r.unasked[0].askedFor === 0.03 && r.unaskedInAll === 1 && r.askedForToo?.map((f: { thing: string }) => f.thing).sort().join() === 'a red cloak,a sword' && r.askedForToo[0].askedFor === 0.95,
    r
  )
  check('a thing the model is not sure of is listed as unsure, and one it named and then denied is dropped', r.unsureWhetherThere?.length === 1 && r.unsureWhetherThere[0].thing === 'a maybe moon' && r.unsureWhetherThere[0].strength === 0.5 && !JSON.stringify(r).includes('decoy'), r.unsureWhetherThere)
  check(
    'the list goes out in groups of 254 with "none of these", a group that named a thing is asked again without it, then each thing by itself, then the text alone',
    mine.length === 5 &&
      answersIn(mine[0].questions).join() === '255,255,94' &&
      answersIn(mine[1].questions).join() === '253,254,93' &&
      answersIn(mine[2].questions).join() === '252' &&
      Object.values(mine[3].questions).map((q) => q.instructions).sort().join('|') === 'Is this in the picture? a decoy bird|Is this in the picture? a maybe moon|Is this in the picture? a red cloak|Is this in the picture? a stone wall|Is this in the picture? a sword' &&
      mine[4].pictures.length === 0 &&
      /A woman in a red cloak raising a sword\./.test(mine[4].texts.join(' ')) &&
      Object.keys(mine[4].questions).length === 3 &&
      r.asked?.requests === 5 &&
      r.asked.candidates === 5 &&
      r.asked.groupsOfTheList === 3 &&
      r.list?.things === 601 &&
      r.cost === 0.0002,
    { asked: r.asked, cost: r.cost, shapes: mine.map((m) => answersIn(m.questions).join()) }
  )
  before = requests.length
  r = await call('image_detect', { image: goodId, top: 2 })
  check('everything of the list that is in the picture, the strongest first and as many as asked for', r.found?.length === 2 && r.foundInAll === 3 && r.found[0].askedFor === undefined && r.unsure?.length === 1 && requests.length === before + 4, r)
  r = await call('image_detect', { image: badId })
  check('a picture with none of it: nothing found, and what the model named in passing is not reported as there', r.foundInAll === 0 && r.found?.length === 0 && r.unsureInAll === 1, r)

  // a list of thousands
  r = await call('detect_list_add', { items: Array.from({ length: 12000 }, (_, i) => `another thing ${i + 1}`) })
  check('12,000 more things are added', r.added === 12000 && r.things === 12601, r)
  before = requests.length
  r = await call('image_detect', { image: goodId })
  const bigList = requests.slice(before)
  check(
    'a list of 12,601 things is 50 groups: forty in one request and ten in the next, never more than 255 answers to a question',
    r.foundInAll === 3 && r.asked?.groupsOfTheList === 50 && bigList.length === 5 && [Object.keys(bigList[0].questions).length, Object.keys(bigList[1].questions).length].sort().join() === '10,40' && Math.max(...bigList.flatMap((m) => answersIn(m.questions))) === 255 && bigList.every((m) => Object.keys(m.questions).length <= 40),
    { asked: r.asked, sizes: bigList.map((m) => Object.keys(m.questions).length) }
  )
  r = await call('detect_list_add', { items: Array.from({ length: 8000 }, (_, i) => `one too many ${i + 1}`) })
  check('the list has a ceiling, and a call that would pass it adds nothing', /at most 20000 things/.test(String(r.threw)) && (await call('detect_list', { contains: 'one too many' })).matching === 0, r)
  r = await call('detect_list_remove', {})
  check('removing without things is refused in words', /no items arrived/.test(String(r.threw)), r)
  r = await call('detect_list_remove', { items: ['A Decoy Bird', 'not on it'] })
  check('a thing is removed by its words, and one that is not there is named', r.removed === 1 && r.notOnTheList?.join() === 'not on it' && r.things === 12600, r)
  const listFile = JSON.parse(readFileSync(join(store.libraryDir(), 'detect-list', 'list.json'), 'utf8')) as { format: string; version: number; items: string[] }
  check('the list is one versioned file in the library, with its history beside it', listFile.format === 'scenechat-detect-list' && listFile.version === 4 && listFile.items.length === 12600 && readFileSync(join(store.libraryDir(), 'detect-list', 'history.jsonl'), 'utf8').trim().split('\n').length === 4, { version: listFile.version, n: listFile.items.length })
  let refused = ''
  try {
    await decisions.decide({ state: ['x'], questions: { q: { type: 'choice', ask: 'Which?', options: Object.fromEntries(Array.from({ length: 256 }, (_, i) => [`o${i}`, `thing ${i}`])) } } })
  } catch (e) {
    refused = e instanceof Error ? e.message : String(e)
  }
  check('a choice of more than 255 answers is refused before it is sent', /at most 255 answers/.test(refused), refused)

  r = await call('set_picture_check', { retryOn: ['people', 'rule'] })
  check('retryOn takes kinds of point the app builds, and says how a line is made decisive', /"rule" arrived/.test(String(r.threw)) && /"must"/.test(String(r.threw)), r)
  r = await call('set_picture_check', { retryOn: ['view', 'people'], sure: 0.8 })
  check('it sets the kinds and the strength from which a point counts as shown', r.changed?.retryOn?.to?.join() === 'people,view' && r.changed?.sure?.to === 0.8 && (await store.getSettings()).decisions.retryOn.join() === 'people,view', r)
  r = await call('set_picture_check', { sure: 0.2 })
  check('sure below the floor is refused', /cannot be below floor/.test(String(r.threw)) && (await store.getSettings()).decisions.sure === 0.8, r)

  console.log(failed ? `\n${failed} FAILED` : '\nall passed')
  service.close()
  comfy.close()
  process.exitCode = failed ? 1 : 0
}

void main().catch((e) => {
  console.error(e)
  process.exitCode = 1
  service.close()
  comfy.close()
})
