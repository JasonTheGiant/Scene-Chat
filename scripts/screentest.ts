/**
 * A check of the screen (shared/screen.ts): the owner's criteria (screencriteria.ts) and their terms,
 * the ratings, the gate, the tags a turn's picture and video get beside the turn, the audit API and
 * the engineer's channel to the lab's orchestrator. On a scratch data folder with a made-up decision
 * service, a made-up orchestrator and a made-up ComfyUI. Nothing here is a render or the owner's
 * text: the criteria are made up (a picture is private when it is "mostly red" or "mostly olive", a
 * text when it holds the made-up word "zzmark", or one of the made-up terms), a picture is one flat
 * colour, and a "video" is a list of such colours.
 * Pictures go through picturefixtures.ts's made-up picture workflow, adopted and set (the app has no built-in graph).
 * Run: SCENECHAT_DATA=<an empty scratch folder> SCENECHAT_OPENROUTER_BASE=http://127.0.0.1:5287 npx tsx scripts/screentest.ts
 */
import { createServer } from 'node:http'
import { adoptPictureFixtures, fixtureComfy } from './picturefixtures'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import * as store from '../src/server/store'
import * as calls from '../src/server/calls'
import * as decisions from '../src/server/decisions'
import * as pipeline from '../src/server/pipeline'
import * as ratings from '../src/server/ratings'
import * as gate from '../src/server/gate'
import * as audit from '../src/server/audit'
import * as screenCriteria from '../src/server/screencriteria'
import { loadConfig, saveConfig } from '../src/lab/config'
import * as session from '../src/lab/session'
import { hiddenFeed, screenFeed } from '../src/lab/screenfeed'
import * as labConfig from '../src/lab/config'
import * as privatefiles from '../src/server/privatefiles'
import * as rules from '../src/server/rules'
import * as rulesets from '../src/server/rulesets'
import * as screenfiles from '../src/server/screenfiles'
import { decodePng } from '../src/lab/png'
import { asRating, cleanHide, cleanScreen, hiddenFrom, isWithheld } from '../src/shared/screen'
import type { LabSession } from '../src/shared/lab'
import type { Chat } from '../src/shared/types'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')
if (!/127\.0\.0\.1:5287/.test(process.env.SCENECHAT_OPENROUTER_BASE ?? '')) throw new Error('Point SCENECHAT_OPENROUTER_BASE at the made-up services of this script.')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1500)}`}`)
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const until = async (ok: () => boolean | Promise<boolean>, ms = 8000): Promise<boolean> => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await ok()) return true
    await sleep(40)
  }
  return false
}
/** Nothing is being rated, and nothing was for a moment. */
const quiet = async (): Promise<void> => {
  await sleep(120)
  await until(() => ratings.pending() === 0)
  await sleep(120)
}

// ---- the pictures: one flat colour each
const flat = (rgb: [number, number, number]): Buffer => {
  const data = new Uint8Array(320 * 320 * 3)
  for (let i = 0; i < 320 * 320; i++) data.set(rgb, i * 3)
  return decisions.encodePng(320, 320, data)
}
const COLOURS: Record<string, [number, number, number]> = { green: [0, 200, 0], red: [200, 0, 0], blue: [0, 0, 200], teal: [0, 150, 150], olive: [120, 120, 0] }
const GREEN = flat(COLOURS.green)
const RED = flat(COLOURS.red)
const BLUE = flat(COLOURS.blue)
const colourOf = (png: Buffer): string => {
  const p = decodePng(png)
  const at = (160 * p.width + 160) * p.channels
  const rgb = [p.data[at], p.data[at + 1], p.data[at + 2]].join(',')
  return Object.keys(COLOURS).find((c) => COLOURS[c].join(',') === rgb) ?? rgb
}
/** A made-up video: the colours of its frames, which the made-up ComfyUI "decodes". */
const video = (...frames: string[]): Buffer => Buffer.from(`FAKEVIDEO:${frames.join(',')};`)

// ---- one made-up service: the decision model, and the lab's orchestrator
interface Asked {
  kind: 'texts' | 'picture'
  texts: number
  colour?: string
  /** The keys of the questions and their wording, as they were sent. */
  keys: string[]
  asks: string[]
}
/** How sure the made-up model is that a picture of this colour is what a question "… mostly <colour>?" asks about. */
const YES: Record<string, number> = { red: 0.97, olive: 0.3, teal: 0.9 }
const asked: Asked[] = []
let down = false
/** How long the made-up decision model takes over a picture. */
let slow = 0
/** The orchestrator's replies, in order, and what it was sent. */
const replies: (string | { tool: string; args: unknown })[] = []
const sentToOrchestrator: { role: string; content: unknown }[][] = []
const service = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const json = (v: unknown, status = 200): void => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(v))
  }
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    if (url.pathname.endsWith('/models'))
      return json({
        data: [
          { id: 'fake/decider', name: 'Decider', description: 'A made-up model.', context_length: 32768, pricing: { prompt: '0.000000042', completion: '0' }, architecture: { input_modalities: ['text', 'image'], output_modalities: ['decisions'] } },
          { id: 'fake/script', name: 'Script', context_length: 200000, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' } },
          { id: 'fake/guarded', name: 'Guarded', context_length: 200000, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' }, top_provider: { is_moderated: true } }
        ]
      })
    if (url.pathname.endsWith('/chat/completions')) {
      const sent = JSON.parse(body) as { stream?: boolean; messages: { role: string; content: unknown }[] }
      if (!sent.stream) return json({ choices: [{ message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }] })
      sentToOrchestrator.push(sent.messages)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const next = replies.shift() ?? 'Done.'
      if (typeof next === 'string') {
        res.write(`data: ${JSON.stringify({ provider: 'Made-up', choices: [{ delta: { content: next } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`)
      } else {
        res.write(`data: ${JSON.stringify({ provider: 'Made-up', choices: [{ delta: { tool_calls: [{ index: 0, id: `call${sentToOrchestrator.length}`, type: 'function', function: { name: next.tool, arguments: JSON.stringify(next.args) } }] } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`)
      }
      return res.end('data: [DONE]\n\n')
    }
    if (url.pathname !== '/alpha/decisions' || req.method !== 'POST') return json({ error: { code: 404, message: 'not found' } }, 404)
    if (down) return json({ error: { code: 503, message: 'the made-up service is down' } }, 503)
    const call = JSON.parse(body) as { model: string; state: unknown; questions: Record<string, { type: string; instructions: string }> }
    const parts = Array.isArray(call.state) ? call.state : [call.state]
    const text = parts.filter((p): p is string => typeof p === 'string').join('\n')
    const pictures = parts.flatMap((p) => {
      const data = /^data:image\/(png|jpeg);base64,(.+)$/s.exec((p as { image_url?: { url?: string } })?.image_url?.url ?? '')
      return data ? [colourOf(Buffer.from(data[2], 'base64'))] : []
    })
    const answers: Record<string, unknown> = {}
    const keys = Object.keys(call.questions)
    const asks = keys.map((k) => call.questions[k].instructions)
    if (pictures.length) {
      const colour = pictures[pictures.length - 1]
      asked.push({ kind: 'picture', texts: 0, colour, keys, asks })
      // by the owner's wording: yes to "… mostly <its colour>?", no to anything else
      for (const [key, q] of Object.entries(call.questions)) answers[key] = colour === 'blue' ? { type: 'refusal' } : { type: 'noul', noul: q.instructions.includes(`mostly ${colour}`) ? YES[colour] ?? 0.9 : 0.02 }
    } else {
      asked.push({ kind: 'texts', texts: keys.length, keys, asks })
      for (const [key, q] of Object.entries(call.questions)) {
        const n = /TEXT (\d+)\./.exec(q.instructions)?.[1]
        const block = new RegExp(`TEXT ${n}\\n<<<\\n([\\s\\S]*?)\\n>>>`).exec(text)?.[1] ?? ''
        // a question that names its own marker word is about that word alone (a second set's question)
        const own = /\bzz[a-z]+\b/.exec(q.instructions.replace(/zzmark/g, ''))?.[0]
        answers[key] = own
          ? { type: 'noul', noul: block.includes(own) ? 0.95 : 0.03 }
          : block.includes('zzdecline') ? { type: 'refusal' } : block.includes('zzgarble') ? { type: 'noul', noul: 'likely' } : { type: 'noul', noul: block.includes('zzmark') ? 0.95 : block.includes('zzmaybe') ? 0.3 : 0.03 }
      }
    }
    if (pictures.length && slow) return void setTimeout(() => json({ id: 'gen-screen-test', model: call.model, provider: 'Made-up', answers, usage: { input_tokens: 500, output_tokens: 0, cost: 0.00004 } }), slow)
    return json({ id: 'gen-screen-test', model: `${call.model}-20260101`, provider: 'Made-up', answers, usage: { input_tokens: 500, output_tokens: 0, cost: 0.00004 } })
  })
})

// ---- a ComfyUI that renders at once and "decodes" a made-up video into its frames
const queued: Buffer[] = []
const outputs = new Map<string, Buffer>()
let uploadedVideo: string[] = []
let videosDecoded = 0
let jobs = 0
const comfy = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const json = (v: unknown): void => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(v))
  }
  const chunks: Buffer[] = []
  req.on('data', (d: Buffer) => chunks.push(d))
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('latin1')
    if (url.pathname === '/system_stats') return json({ devices: [{ name: 'test', vram_free: 1, vram_total: 2 }], system: { argv: [] } })
    if (url.pathname === '/queue') return json({ queue_running: [], queue_pending: [] })
    if (url.pathname.startsWith('/object_info')) return json({})
    if (url.pathname === '/internal/logs/raw') return json({ entries: [] })
    if (url.pathname === '/upload/image') {
      const frames = /FAKEVIDEO:([a-z,]+);/.exec(body)?.[1]
      if (frames) uploadedVideo = frames.split(',')
      return json({ name: /filename="([^"]+)"/.exec(body)?.[1] ?? 'upload.bin', subfolder: '', type: 'temp' })
    }
    if (url.pathname === '/prompt' && req.method === 'POST') {
      const id = `p${++jobs}`
      const graph = (JSON.parse(body) as { prompt: Record<string, { class_type?: string }> }).prompt
      if (Object.values(graph).some((n) => n.class_type === 'LoadVideo')) {
        videosDecoded++
        uploadedVideo.forEach((c, i) => outputs.set(`${id}-f${i}`, flat(COLOURS[c])))
        outputs.set(id, Buffer.from(String(uploadedVideo.length)))
      } else outputs.set(`${id}-f0`, queued.shift() ?? RED)
      return json({ prompt_id: id })
    }
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.split('/')[2]
      const n = outputs.has(id) ? Number(outputs.get(id)!.toString()) : 1
      return json({ [id]: { status: { completed: true, status_str: 'success' }, outputs: { '9': { images: Array.from({ length: n }, (_, i) => ({ filename: `${id}-f${i}.png`, subfolder: '', type: 'temp' })) } } } })
    }
    if (url.pathname === '/view') {
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(outputs.get(String(url.searchParams.get('filename')).replace('.png', '')) ?? RED)
    }
    res.writeHead(404)
    res.end()
  })
})

const CAPTION = 'A woman in a red cloak raises a sword in a stone hall.'

async function main(): Promise<void> {
  await new Promise<void>((r) => service.listen(5287, '127.0.0.1', r))
  await new Promise<void>((r) => comfy.listen(5288, '127.0.0.1', r))
  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(await import('../src/server/pictures'))
  await store.saveSettings({ comfy: { ...first.comfy, unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors', url: 'http://127.0.0.1:5288', ...fixtureComfy(), useReference: false, livePreview: false } })
  await saveConfig({ ...(await loadConfig()), orchestratorModel: 'fake/script' })

  // ---------------------------------------------------------------- the settings and the switches
  check('a new settings file rates nothing by itself', first.screen?.auto === false && first.screen.model === '' && first.screen.limit === 0.25, first.screen)
  check('the limit is kept inside what a probability can be', cleanScreen({ auto: true, model: ' m ', limit: 7 }).limit === 0.9 && cleanScreen({ limit: -1 } as never).limit === 0.02 && cleanScreen({ auto: true, model: ' m ', limit: 0.4 }).model === 'm' && cleanScreen(undefined).auto === false)
  check('a hide switch is saved only when it is on', cleanHide({ engineer: true, moderated: false }) !== undefined && cleanHide({ engineer: true })?.moderated === undefined && cleanHide({ engineer: false }) === undefined && cleanHide('yes') === undefined)
  check('hidden from moderated models is hidden from the engineer too, and not the other way round', hiddenFrom('engineer', { moderated: true }) && hiddenFrom('engineer', { engineer: true }) && !hiddenFrom('moderated', { engineer: true }) && !hiddenFrom('engineer', undefined, {}))

  // ---------------------------------------------------------------- ratings kept before they were named public and private
  // a ledger line from before 2026-12-17 says sfw or nsfw: written before the ledger is first read, it reads as public or private
  const OLD_OWNER_PUBLIC = flat([11, 12, 13])
  const OLD_OWNER_PRIVATE = flat([14, 15, 16])
  mkdirSync(join(store.libraryDir(), 'screen'), { recursive: true })
  writeFileSync(
    join(store.libraryDir(), 'screen', 'ratings.jsonl'),
    [
      { k: ratings.textKey('An old line about a teapot.'), r: 'sfw', by: 'model', at: 1 },
      { k: ratings.textKey('Another old line about a kettle.'), r: 'nsfw', by: 'model', at: 1 },
      { k: ratings.textKey('An odd old line.'), r: 'maybe', by: 'model', at: 1 },
      { k: ratings.fileKey(OLD_OWNER_PUBLIC), r: 'sfw', by: 'owner', at: 1 },
      { k: ratings.fileKey(OLD_OWNER_PRIVATE), r: 'NSFW', by: 'owner', at: 1 }
    ]
      .map((l) => JSON.stringify(l))
      .join('\n') + '\n'
  )
  check('the shared reader takes the new words and the old ones, in any case, and nothing else', asRating('public') === 'public' && asRating(' SFW ') === 'public' && asRating('Private') === 'private' && asRating('nsfw') === 'private' && asRating('held') === undefined && asRating(1) === undefined && asRating(undefined) === undefined)

  // ---------------------------------------------------------------- before the owner has said what is private
  const noBase: audit.Base = async (name) => {
    throw new Error(`the test has no ${name} here`)
  }
  writeFileSync(join(store.libraryDir(), 'made-up-unset.json'), JSON.stringify({ id: 'u1', text: 'A quiet evening in the library.', n: 2 }))
  {
    const st = await audit.status()
    check('with no criteria file the screen is unset, and says so in counts', screenCriteria.state() === 'unset' && !existsSync(join(store.libraryDir(), 'screen', 'criteria-private.json')) && st.criteria === 'unset' && st.asks.text === 0 && st.asks.picture === 0 && st.asks.terms === 0, st)
    check('unset: a picture is not rated, and the reason is kept', (await ratings.ratePicture(GREEN)) === undefined && /not set up/.test((await ratings.status()).lastError ?? '') && asked.length === 0, await ratings.status())
    check('unset: a video is not rated either', (await ratings.rateVideo({ data: video('green', 'green'), ext: 'mp4' })) === undefined && videosDecoded === 0)
    check('unset: a text is not queued, nor rated by anyone', ratings.want(['The hall is quiet while unset.']) === 0 && (await ratings.textNow('The hall is quiet while unset.', 500)) === undefined && ratings.rateOf('The hall is quiet while unset.') === undefined && asked.length === 0)
    const seenUnset = gate.reveal({ id: 'abc123def456', count: 3, content: 'A quiet evening in the library.' })
    const vu = seenUnset.value as Record<string, any>
    check('unset: the gate hands over ids and numbers, and no content', vu.id === 'abc123def456' && vu.count === 3 && vu.content.withheld === 'unrated', vu)
    const fu = await audit.call('file', ['library/made-up-unset.json'], 0, noBase)
    check('unset: a file read through the audit API has its numbers and none of its texts', (fu.result as any).n === 2 && (fu.result as any).text.withheld === 'unrated' && asked.length === 0, fu.result)
    check('unset: an old model rating without its criteria counts as none, while the owner\'s old tags in the old words hold', ratings.rateOf('An old line about a teapot.') === undefined && ratings.fileRating(OLD_OWNER_PUBLIC)?.r === 'public' && ratings.fileRating(OLD_OWNER_PRIVATE)?.r === 'private' && ratings.fileRating(OLD_OWNER_PRIVATE)?.by === 'owner')
  }

  // ---------------------------------------------------------------- the owner's made-up criteria, by which the rest of the test runs
  const MAIN = { name: 'private', text: 'Does the text name the made-up marker word zzmark?', picture: ['Is the picture mostly red?', 'Is it mostly olive?'], terms: ['zzterm', 'zzhop*', 'cobalt teapot'] }
  const CRITERIA = { sets: [MAIN] }
  const savedCriteria = screenCriteria.save(CRITERIA)
  check('the criteria are saved as the owner wrote them, and the screen is set', screenCriteria.state() === 'set' && JSON.stringify(savedCriteria) === JSON.stringify(CRITERIA) && existsSync(join(store.libraryDir(), 'screen', 'criteria-private.json')), savedCriteria)
  check('the questions are keyed by their set, from 1', JSON.stringify(screenCriteria.pictureAsks().map((a) => a.key)) === '["private.1","private.2"]' && screenCriteria.textAsks().length === 1 && /^c[0-9a-f]{12}$/.test(screenCriteria.textHash() ?? '') && screenCriteria.textHash() !== screenCriteria.pictureHash())
  check('a set\'s name, its lines and its terms are cleaned', JSON.stringify(screenCriteria.save({ sets: [{ name: 'Bad Name!', text: '  ', picture: 'One?\n\n Two? ', terms: 'Aa, bb\nAA' }] })) === JSON.stringify({ sets: [{ name: 'set1', picture: ['One?', 'Two?'], terms: ['aa', 'bb'] }] }) && screenCriteria.save({ sets: [{ name: 'empty' }] }) && screenCriteria.state() === 'unset')
  screenCriteria.save(CRITERIA)
  check('a rating kept as sfw or nsfw before the rename: the owner\'s reads as public or private; one of the model\'s, made under no criteria on record, is rated again', ratings.rateOf('An old line about a teapot.') === undefined && ratings.rateOf('Another old line about a kettle.') === undefined && ratings.rateOf('An odd old line.') === undefined && ratings.fileRating(OLD_OWNER_PUBLIC)?.r === 'public' && ratings.fileRating(OLD_OWNER_PRIVATE)?.r === 'private')

  // ---------------------------------------------------------------- the owner's terms
  check('a term is found whatever its case, and as a whole word', ratings.rateOf('A ZZTERM in capitals.') === 'private' && ratings.rateOf('Zzterm at the start.') === 'private' && ratings.textEntry('a zzterm here')?.by === 'words')
  check('a word that merely begins like a term is not caught by it', ratings.rateOf('A zztermite in the wall.') === undefined && ratings.rateOf('prezzterm') === undefined && !screenCriteria.termIn('zzterms'))
  check('a term ending in * takes any ending', screenCriteria.termIn('She zzhops twice.') && screenCriteria.termIn('zzhopping along') && screenCriteria.termIn('ZZHOP') && !screenCriteria.termIn('a zzho here'))
  check('a phrase of two words is found with any spacing between them, and not its words alone', screenCriteria.termIn('A Cobalt  Teapot on the shelf.') && screenCriteria.termIn('a cobalt\nteapot') && !screenCriteria.termIn('A cobalt jug and a teapot.') && !screenCriteria.termIn('cobalt teapots'))
  check('a term joined to other words by underscores, capitals, slashes or hyphens is found', ratings.rateOf('a_zzterm_here') === 'private' && ratings.rateOf('aZztermHere') === 'private' && ratings.rateOf('a/zzterm/here') === 'private' && ratings.rateOf('study-of-a-zzterm.png') === 'private' && ratings.rateOf('a_zztermite_here') === undefined)
  check('a term written in fullwidth letters is found', screenCriteria.termIn('ｚｚｔｅｒｍ figure'))
  check('a term makes a text private with nobody asked', asked.length === 0)

  // ---------------------------------------------------------------- the ratings of texts
  check('a text without letters and a time stamp need no rating', ratings.rateOf('12:30') === 'public' && ratings.rateOf(' 0.75 ') === 'public' && ratings.rateOf('2026-12-11T08:21:07.123Z') === 'public')
  check('a text that holds a term is private with nobody asked', ratings.rateOf('A zzterm figure by the window.') === 'private' && asked.length === 0)
  check('any other text has no rating until the model gave one', ratings.rateOf('The hall is quiet.') === undefined)

  let threw = ''
  check('without a decision model nothing is rated, and the reason is kept', (await ratings.textNow('The hall is quiet.', 3000)) === undefined && /No decision model is set/.test((await ratings.status()).lastError ?? '') && asked.length === 0, await ratings.status())
  const settings = await store.saveSettings({ decisions: { ...first.decisions, model: 'fake/decider' } })

  const metered: string[] = []
  const quietHall = await calls.metered(
    (model) => metered.push(model),
    () => ratings.textNow('The hall is quiet.', 5000)
  )
  check('the model\'s no makes a text public', quietHall === 'public' && ratings.rateOf('The hall is quiet.') === 'public' && asked.length === 1 && asked[0].kind === 'texts')
  check('a rating is not counted as a call of the turn or the tool it happened beside', metered.length === 0 && (await ratings.status()).calls === 1 && (await ratings.status()).cost === 0.00004, { metered, status: await ratings.status() })
  check('the same text is not asked about twice, wherever it stands and however it is spaced', (await ratings.textNow('  The hall is quiet.\n', 2000)) === 'public' && asked.length === 1)
  check('the model\'s yes makes a text private', (await ratings.textNow('A line with zzmark in it.', 5000)) === 'private')
  check('a probability at the limit or above is private, though it is far from sure', (await ratings.textNow('Something zzmaybe so.', 5000)) === 'private')
  check('a question the model declines is private', (await ratings.textNow('Please zzdecline this.', 5000)) === 'private')
  const before = asked.length
  check('an answer that cannot be read rates nothing', (await ratings.textNow('Please zzgarble this.', 5000)) === undefined && ratings.rateOf('Please zzgarble this.') === undefined)
  const many = Array.from({ length: 12 }, (_, i) => `Made-up sentence number ${i + 1} about a walk in the park${i === 4 ? ' with zzmark' : ''}.`)
  const start = asked.length
  check('want asks in the background and returns at once', ratings.want(many) === 12 && ratings.pending() === 12 && ratings.rateOf(many[0]) === undefined)
  await ratings.settle(many, 8000)
  check('texts are asked about several to a call, and each gets its own answer', asked.length - start === 2 && asked.slice(start).map((x) => x.texts).sort().join() === '4,8' && many.filter((t) => ratings.rateOf(t) === 'private').join() === many[4] && many.filter((t) => ratings.rateOf(t) === 'public').length === 11, asked.slice(start))
  const long = `${'A long and harmless paragraph about gardening. '.repeat(200)}\n\nAnd at the very end, zzmark.`
  const startLong = asked.length
  check('a long text is asked about in pieces, and one private piece makes all of it private', (await ratings.textNow(long, 8000)) === 'private' && asked.slice(startLong).reduce((n, a) => n + a.texts, 0) === 2, asked.slice(startLong))
  down = true
  check('when the service fails the text has no rating', (await ratings.textNow('The service was down for this one.', 4000)) === undefined && /503/.test((await ratings.status()).lastError ?? ''), await ratings.status())
  check('and it is not asked about again right away by a background request', ratings.want(['The service was down for this one.']) === 0)
  down = false
  check('a reader that waits for it asks again', (await ratings.textNow('The service was down for this one.', 4000)) === 'public')
  const ledger = join(store.libraryDir(), 'screen', 'ratings.jsonl')
  check('the ratings are kept by the hash of the content, never with the content', existsSync(ledger) && !/hall|zzmark|park/.test(readFileSync(ledger, 'utf8')) && readFileSync(ledger, 'utf8').trim().split('\n').length >= 16, existsSync(ledger) && readFileSync(ledger, 'utf8').slice(0, 300))
  void before

  // ---------------------------------------------------------------- the ratings of pictures and videos
  const afterTexts = asked.length
  const green = await ratings.ratePicture(GREEN)
  const red = await ratings.ratePicture(RED)
  const blue = await ratings.ratePicture(BLUE)
  const olive = await ratings.ratePicture(flat(COLOURS.olive))
  check('a picture is public only when every question about it stays under the limit', green?.r === 'public' && green.by === 'model' && red?.r === 'private' && red.p === 0.97 && olive?.r === 'private' && olive.p === 0.3, { green, red, olive })
  check('a picture the model declines to judge is private', blue?.r === 'private', blue)
  check('one call a picture, and none the second time', asked.length - afterTexts === 4 && (await ratings.ratePicture(GREEN))?.r === 'public' && asked.length - afterTexts === 4)
  let decoded = videosDecoded
  const lastBad = await ratings.rateVideo({ data: video('green', 'green', 'red'), ext: 'mp4' })
  const midBad = await ratings.rateVideo({ data: video('green', 'red', 'green'), ext: 'mp4' })
  const clean = await ratings.rateVideo({ data: video('green', 'green', 'green'), ext: 'mp4' })
  check('a video is private when its middle or its last frame is, and public when both are clean', lastBad?.r === 'private' && lastBad.by === 'frames' && midBad?.r === 'private' && clean?.r === 'public' && videosDecoded - decoded === 3, { lastBad, midBad, clean })
  const firstBad = await ratings.rateVideo({ data: video('red', 'green', 'teal'), ext: 'mp4' })
  const firstBadAsked = await ratings.rateVideo({ data: video('red', 'teal', 'green'), ext: 'mp4' }, { first: true })
  check('its first frame is the picture it was made from and is not asked about, unless the caller says the picture is unknown', firstBad?.r === 'public' && firstBadAsked?.r === 'private', { firstBad, firstBadAsked })
  decoded = videosDecoded
  check('a rated video is not decoded again', (await ratings.rateVideo({ data: video('green', 'green', 'red'), ext: 'mp4' }))?.r === 'private' && videosDecoded === decoded)
  ratings.setOwner(RED, 'public')
  check('the owner\'s own tag stands over the model\'s', ratings.fileRating(RED)?.r === 'public' && ratings.fileRating(RED)?.by === 'owner' && (await ratings.ratePicture(RED))?.by === 'owner')
  ratings.setFile(RED, 'private', 'direction')
  check('and nothing but the owner changes it', ratings.fileRating(RED)?.by === 'owner' && ratings.fileRating(RED)?.r === 'public')
  ratings.setOwner(RED, null)
  check('taken away, the picture has no rating and is rated like any other', ratings.fileRating(RED) === undefined && (await ratings.ratePicture(RED))?.r === 'private')

  // ---------------------------------------------------------------- the gate
  await ratings.settle(['A quiet evening in the library.', 'The Library', 'vendor/some-model-v2:free'], 5000)
  const record = {
    id: 'abc123def456',
    count: 3,
    cost: 0.0421,
    done: true,
    status: 'done',
    model: 'vendor/some-model-v2:free',
    file: 'images/i1.png',
    title: 'The Library',
    content: 'A quiet evening in the library.',
    prompt: 'A line with zzmark in it.',
    note: 'Nobody has rated this sentence yet.',
    words: 'A zzterm figure by the window.',
    kind: 'a kind that is a whole sentence, not a token',
    args: JSON.stringify({ chat: 'abc123def456', seed: 42, caption: 'A line with zzmark in it.', label: 'The Library' }),
    items: [{ id: 'x1', text: 'A quiet evening in the library.' }, { id: 'x2', text: 'Please zzdecline this.' }],
    picture: 'data:image/png;base64,AAAA'
  }
  const seen = gate.reveal(record)
  const v = seen.value as Record<string, any>
  check('numbers, switches, ids and states are handed over, and the name of a model once it is rated', v.id === 'abc123def456' && v.count === 3 && v.cost === 0.0421 && v.done === true && v.status === 'done' && v.model === 'vendor/some-model-v2:free' && v.file === 'images/i1.png', v)
  check('a text rated public is handed over', v.title === 'The Library' && v.content === 'A quiet evening in the library.' && v.items[0].text === 'A quiet evening in the library.')
  check('a text rated private is replaced by a note with its length, by the model or by the word list', isWithheld(v.prompt) && v.prompt.withheld === 'private' && v.prompt.characters === 25 && v.words.withheld === 'private' && v.items[1].text.withheld === 'private', v)
  check('a text nobody has rated is withheld, and named as wanting a rating', v.note.withheld === 'unrated' && seen.unrated.includes('Nobody has rated this sentence yet.') && seen.withheld.unrated === 3 && seen.withheld.private === 4, seen.withheld)
  check('a value under an identifier\'s key that is no identifier is content like any other', v.kind.withheld === 'unrated')
  check('a text that is JSON is opened: its ids and numbers are kept, its texts are judged one by one', (() => {
    const inner = JSON.parse(v.args) as Record<string, any>
    return inner.chat === 'abc123def456' && inner.seed === 42 && inner.caption.withheld === 'private' && inner.label === 'The Library'
  })(), v.args)
  check('packed data is not text and is not handed over', v.picture.withheld === 'unrated' && !seen.unrated.some((t) => t.startsWith('data:')))
  check('nothing withheld is anywhere in what is handed over', !/zzmark|zzdecline|zzterm|Nobody has rated/.test(JSON.stringify(seen.value)))
  const hiddenSeen = gate.reveal({ list: [{ id: 'a1b2c3d4', name: 'The Library', count: 2, file: 'a.png', inner: { text: 'A quiet evening in the library.' } }, { id: 'open0001', name: 'The Library' }] }, { hiddenIds: new Set(['a1b2c3d4']) })
  const h = hiddenSeen.value as { list: Record<string, any>[] }
  check('whatever names a hidden character or chat is hidden with all its texts, though they are public; its ids and numbers stay', h.list[0].id === 'a1b2c3d4' && h.list[0].count === 2 && h.list[0].name.withheld === 'hidden' && h.list[0].inner.text.withheld === 'hidden' && h.list[1].name === 'The Library' && hiddenSeen.withheld.hidden === 2, h)
  const keyed = gate.reveal({ 'A line with zzmark in it.': 1, 'plain_key': 2 }).value as Record<string, unknown>
  check('a key that is itself a text is judged like one', keyed.plain_key === 2 && keyed['withheld-key-1'] === 1 && Object.keys(keyed).length === 2, keyed)
  const waited = await gate.revealWhenRated({ a: 'A sentence that is rated while the reader waits.' }, {}, 5000)
  check('a reader that waits is handed what got rated meanwhile', (waited.value as { a: unknown }).a === 'A sentence that is rated while the reader waits.' && waited.withheld.unrated === 0, waited)

  // ---------------------------------------------------------------- a turn's picture and video get their tags beside the turn
  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Mara', description: 'A made-up guard of a made-up hall.' })
  const secret = await store.saveCharacter({ ...store.blankCharacter(), name: 'Vessa', description: 'A made-up character the owner hid.', hideFrom: { engineer: true } })
  const chatOf = (characterId: string, title: string): Chat =>
    ({
      id: store.uid(),
      characterId,
      title,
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
              director: { analysis: '', beat: '', guidance: '', memory: [], cast: [], scene: store.emptyScene(), outfit: ['red cloak'], image: { generate: true, aspect: 'portrait', prompt: CAPTION, view: 'front', character: true, figures: [] } },
              image: { id: 'i1', file: 'images/i1.png', prompt: CAPTION, negative: 'blurry', seed: 7, width: 320, height: 320, status: 'done', mode: 't2i', unet: 'model-a.safetensors', loras: [] }
            }
          ]
        }
      ],
      createdAt: 1,
      updatedAt: 2
    }) as unknown as Chat
  const chat = chatOf(char.id, 'A made-up test chat')
  mkdirSync(join(store.chatDir(chat.id), 'images'), { recursive: true })
  mkdirSync(join(store.chatDir(chat.id), 'videos'), { recursive: true })
  writeFileSync(join(store.chatDir(chat.id), 'images', 'i1.png'), flat(COLOURS.teal))
  await store.saveChat(chat)
  const image = async (): Promise<NonNullable<Chat['messages'][number]['swipes'][number]['image']>> => (await store.getChat(chat.id))!.messages[1].swipes[0].image!
  const render = async (png: Buffer, alternate?: string): Promise<void> => {
    queued.length = 0
    queued.push(png)
    await pipeline.rerenderImage(chat.id, 'swipe00001', undefined, undefined, false, alternate)
  }
  // a made-up alternate whose pictures and videos are private (AlternateSpec.private)
  rulesets.saveTag({ name: 'night', about: 'Moonlit scenes', kind: 'alternate', when: 'The scene is lit only by moonlight.', alternate: { private: true } }, 'test')

  let n = asked.length
  await render(flat([10, 200, 10]))
  await quiet()
  check('with rating off, a picture is made and nobody is asked: it has no tag, and stays withheld', (await image()).status === 'done' && (await image()).rating === undefined && asked.length === n, await image())
  await store.saveSettings({ screen: { auto: true, model: '', limit: 0.25 } })
  n = asked.length
  slow = 500
  const fresh = flat([20, 200, 20])
  COLOURS.fresh = [20, 200, 20]
  await render(fresh)
  const atOnce = { ...(await image()) }
  check('with rating on, the turn does not wait: the finished picture has no tag yet', atOnce.status === 'done' && atOnce.rating === undefined, atOnce)
  check('and a moment later it has the model\'s', (await until(async () => (await image()).rating === 'public')) && (await image()).ratedBy === 'model' && asked.slice(n).some((a) => a.kind === 'picture'), await image())
  await quiet()
  const stored = JSON.parse(readFileSync(privatefiles.recordFile(join(store.chatDir(chat.id), 'chat.json')) ?? '', 'utf8')) as Chat
  check('the tag is saved with the chat', stored.messages[1].swipes[0].image?.rating === 'public')
  const scarlet = flat([200, 10, 10])
  COLOURS.scarlet = [200, 10, 10]
  await render(scarlet)
  check('a picture rendered again is another file: the tag of the one before does not carry over', (await image()).rating === undefined)
  await until(async () => (await image()).rating !== undefined)
  // the made-up service knows scarlet by no name: it answers 0.02 to everything, so this one is public
  check('and it gets its own', (await image()).rating === 'public')
  slow = 0
  await quiet()
  n = asked.length
  await render(flat([30, 200, 30]), 'night')
  check('a picture the director made as an alternate that is held is private at once, and nobody is asked', (await image()).rating === 'private' && (await image()).ratedBy === 'direction')
  await quiet()
  check('(nobody was)', asked.slice(n).every((a) => a.kind !== 'picture'), asked.slice(n))

  // the video of a turn: its picture first, then its own frames
  const withVideo = async (picture: Buffer, frames: string[], alternate?: string): Promise<void> => {
    const c = (await store.getChat(chat.id))!
    const img = c.messages[1].swipes[0].image!
    const file = `videos/v${Math.random().toString(36).slice(2, 8)}.mp4`
    writeFileSync(join(store.chatDir(chat.id), 'images', 'i1.png'), picture)
    writeFileSync(join(store.chatDir(chat.id), file), video(...frames))
    img.file = 'images/i1.png'
    img.alternate = alternate
    img.rating = img.ratedBy = undefined
    img.video = { id: 'v1', file, status: 'done', progress: 1, prompt: 'She lowers the sword.', seed: 1 } as never
    await store.saveChat(c)
  }
  const vid = async (): Promise<{ rating?: string; ratedBy?: string }> => (await image()).video ?? {}
  const p1 = flat([40, 200, 40])
  await withVideo(p1, ['green', 'teal', 'red'])
  decoded = videosDecoded
  // (the owner's tag taken away is how the scene panel asks for a rating again: the same path a finished video takes)
  await pipeline.rateMedia(chat.id, 'swipe00001', 'video', null)
  check('a finished video has no tag at first', (await vid()).rating === undefined)
  check('its last frame being private makes it private, by its frames', (await until(async () => (await vid()).rating === 'private')) && (await vid()).ratedBy === 'frames' && videosDecoded === decoded + 1, await vid())
  await quiet()
  await withVideo(flat([50, 200, 50]), ['green', 'olive', 'green'])
  await pipeline.rateMedia(chat.id, 'swipe00001', 'video', null)
  check('so does its middle frame', (await until(async () => (await vid()).rating === 'private')) && (await vid()).ratedBy === 'frames', await vid())
  await quiet()
  await withVideo(flat([60, 200, 60]), ['green', 'teal', 'fresh'])
  await pipeline.rateMedia(chat.id, 'swipe00001', 'video', null)
  check('a video whose frames are clean is public', (await until(async () => (await vid()).rating === 'public')) && (await vid()).ratedBy === 'frames', await vid())
  await quiet()
  await withVideo(flat(COLOURS.red), ['fresh', 'green', 'teal'])
  ratings.setOwner(flat(COLOURS.red), null)
  await ratings.ratePicture(flat(COLOURS.red))
  decoded = videosDecoded
  await pipeline.rateMedia(chat.id, 'swipe00001', 'video', null)
  check('a video of a private picture is private by its picture, and its frames are not looked at', (await until(async () => (await vid()).rating === 'private')) && (await vid()).ratedBy === 'picture' && videosDecoded === decoded, await vid())
  await quiet()
  await pipeline.rateMedia(chat.id, 'swipe00001', 'video', 'public')
  check('the owner\'s tag on a video stands', (await vid()).rating === 'public' && (await vid()).ratedBy === 'owner')
  await pipeline.rateMedia(chat.id, 'swipe00001', 'image', 'private')
  check('and on a picture', (await image()).rating === 'private' && (await image()).ratedBy === 'owner')
  try {
    threw = ''
    await pipeline.rateMedia(chat.id, 'no-such-swipe', 'image', 'public')
  } catch (e) {
    threw = String(e)
  }
  check('a tag for nothing is refused in words', /nothing finished there/.test(threw), threw)
  await pipeline.rateMedia(chat.id, 'swipe00001', 'image', 'NSFW')
  check('an owner\'s tag given in the old words is taken as the new one', (await image()).rating === 'private' && (await image()).ratedBy === 'owner')
  await quiet()
  {
    // a chat saved before the rename: its tags say sfw and nsfw (and one says what no tag says)
    const kept = JSON.parse(readFileSync(privatefiles.recordFile(join(store.chatDir(chat.id), 'chat.json')) ?? '', 'utf8')) as Chat
    const oldId = 'oldtagschat00001'
    const swipe = kept.messages[1].swipes[0] as unknown as { image: { rating?: string; video?: { rating?: string } }; endImage?: { rating?: string; video?: unknown } }
    swipe.image.rating = 'sfw'
    swipe.image.video = { ...(swipe.image.video ?? {}), rating: 'nsfw' }
    swipe.endImage = { ...(kept.messages[1].swipes[0].image as object), video: undefined, rating: 'unknown' }
    mkdirSync(store.chatDir(oldId), { recursive: true })
    writeFileSync(join(store.chatDir(oldId), 'chat-nsfw.json'), JSON.stringify({ ...kept, id: oldId }))
    const back = (await store.getChat(oldId))!.messages[1].swipes[0]
    check('a chat whose tags were saved as sfw and nsfw (under its old -nsfw name) reads them as public and private, and drops one that is no tag', back.image?.rating === 'public' && back.image.video?.rating === 'private' && !!back.endImage && back.endImage.rating === undefined, { image: back.image?.rating, video: back.image?.video?.rating, end: back.endImage?.rating })
    await store.deleteChat(oldId)
  }
  await quiet()
  check('the texts of the latest turn were asked to be rated beside it, without anyone reading the chat', ratings.rateOf('Mara raises the sword.') === 'public' && ratings.rateOf(CAPTION) === 'public' && ratings.rateOf('I watch her.') === 'public')

  // ---------------------------------------------------------------- the audit API
  const hiddenChat = chatOf(secret.id, 'A chat of the hidden character')
  mkdirSync(join(store.chatDir(hiddenChat.id), 'images'), { recursive: true })
  writeFileSync(join(store.chatDir(hiddenChat.id), 'images', 'i1.png'), GREEN)
  await store.saveChat(hiddenChat)
  const ownChatHidden = chatOf(char.id, 'A chat hidden by itself')
  await store.saveChat(ownChatHidden)
  await pipeline.setHidden(ownChatHidden.id, { moderated: true })
  const baseCalls: string[] = []
  const base: audit.Base = async (name, ...args) => {
    baseCalls.push(name)
    if (name === 'chars:list') return store.listCharacters()
    if (name === 'chats:list') return store.listChats()
    if (name === 'chats:get') return store.getChat(String(args[0]))
    if (name === 'chats:create') {
      const made = chatOf(String(args[0]), 'A chat the engineer started')
      await store.saveChat(made)
      return made
    }
    if (name === 'chats:fork') return pipeline.forkChat(String(args[0]), String(args[1]))
    if (name === 'chats:rename' || name === 'turn:send' || name === 'chats:delete') return null
    if (name === 'lab:create') return session.createSession()
    if (name === 'lab:get') return session.getSession(String(args[0]))
    if (name === 'lab:rename') return session.renameSession(String(args[0]), String(args[1]))
    if (name === 'settings:get') return store.getSettings()
    if (name === 'rules:list' || name === 'rulesets:get' || name === 'packs:list' || name === 'lab:setup') return []
    throw new Error(`the test has no ${name}`)
  }
  const call = async (name: string, args: unknown[] = [], wait = 0): Promise<{ result: any; screen: audit.Answer['screen']; refused?: string }> => {
    try {
      return await audit.call(name, args, wait, base)
    } catch (e) {
      return { result: undefined, screen: { withheld: { private: 0, unrated: 0, hidden: 0 }, rating: 0 }, refused: e instanceof audit.Refused ? e.message : `NOT A REFUSAL: ${String(e)}` }
    }
  }
  const hidden = await gate.hiddenIds('engineer')
  check('hidden from the engineer: the character the owner hid, each of its chats, and a chat hidden by itself', hidden.has(secret.id) && hidden.has(hiddenChat.id) && hidden.has(ownChatHidden.id) && !hidden.has(char.id) && !hidden.has(chat.id) && hidden.size === 3, [...hidden])
  check('a chat hidden from the engineer only is not hidden from moderated models', !(await gate.hiddenIds('moderated')).has(secret.id) && (await gate.hiddenIds('moderated')).has(ownChatHidden.id))

  let r = await call('help')
  check('help lists the calls', !!r.result.reads['chats:get'] && !!r.result.inAChatTheEngineerMade['turn:send'] && !!r.result.other.sweep)
  r = await call('chars:list', [], 20)
  const listed = r.result as Record<string, any>[]
  const open = listed.find((c) => c.id === char.id)!
  const shut = listed.find((c) => c.id === secret.id)!
  check('the characters: an open one with its texts once rated, a hidden one with its id and numbers only', open.name === 'Mara' && open.description === 'A made-up guard of a made-up hall.' && shut.name.withheld === 'hidden' && shut.description.withheld === 'hidden' && typeof shut.updatedAt === 'number' && r.screen.withheld.hidden >= 2 && !JSON.stringify(r.result).includes('Vessa'), { open: open.name, shut: shut.name, screen: r.screen })
  r = await call('chats:list', [], 20)
  const chats = r.result as Record<string, any>[]
  check('the chats: every one by id with its numbers, the hidden ones without their titles', chats.length === 3 && chats.every((c) => typeof c.messageCount === 'number' && typeof c.id === 'string') && chats.find((c) => c.id === chat.id)!.title === 'A made-up test chat' && chats.find((c) => c.id === hiddenChat.id)!.title.withheld === 'hidden' && chats.find((c) => c.id === ownChatHidden.id)!.title.withheld === 'hidden', chats)
  r = await call('chats:get', [chat.id], 20)
  const got = r.result as Chat & Record<string, any>
  check('a chat: its messages, the direction and the picture records, with nothing withheld once all is rated', got.messages.length === 2 && got.messages[1].swipes[0].content === 'Mara raises the sword.' && got.messages[1].swipes[0].image.prompt === CAPTION && typeof got.messages[1].swipes[0].image.seed === 'number' && got.messages[1].swipes[0].image.rating === 'private' && r.screen.withheld.unrated === 0, { screen: r.screen, image: got.messages[1].swipes[0].image })
  r = await call('chats:get', [hiddenChat.id], 20)
  check('a hidden chat: its shape and numbers, and not one of its texts', r.result.messages.length === 2 && r.result.messages[1].swipes[0].content.withheld === 'hidden' && r.result.messages[1].swipes[0].image.seed === 7 && r.result.title.withheld === 'hidden' && !/Mara raises|hidden character/.test(JSON.stringify(r.result)), r.result.messages[1].swipes[0])
  const c2 = (await store.getChat(chat.id))!
  c2.messages[0].swipes[0].content = 'A new line with zzmark that nobody rated.'
  c2.messages[1].swipes[0].content = 'Another new line that nobody rated yet, harmless.'
  r = await call('chats:get', [chat.id])
  check('a text that is new is withheld as unrated, and the answer says so', r.result.messages[0].swipes[0].content.withheld === 'unrated' && r.result.messages[1].swipes[0].content.withheld === 'unrated' && r.screen.withheld.unrated === 2 && /not rated yet/.test(r.screen.note ?? ''), r.screen)
  r = await call('wait', [{ chat: chat.id, seconds: 10 }])
  check('wait comes back when the chat is still and rated', r.result.settled === true && r.result.busy.length === 0, r.result)
  r = await call('chats:get', [chat.id])
  check('after which the clean one is handed over and the other is private', r.result.messages[0].swipes[0].content.withheld === 'private' && r.result.messages[1].swipes[0].content === 'Another new line that nobody rated yet, harmless.' && r.screen.withheld.unrated === 0, r.screen)

  // the playground rule
  r = await call('turn:send', [chat.id, 'Hello'])
  check('the owner\'s chat is read-only to the engineer: a turn in it is refused, and the app is never called', /is the owner's/.test(r.refused ?? '') && /chats:fork/.test(r.refused ?? '') && !baseCalls.includes('turn:send'), r.refused)
  r = await call('chats:delete', [chat.id])
  check('so is deleting it', /is the owner's/.test(r.refused ?? '') && !baseCalls.includes('chats:delete'), r.refused)
  r = await call('chats:create', [secret.id])
  check('a chat with a hidden character is not started', /hidden from the engineer/.test(r.refused ?? '') && !baseCalls.includes('chats:create'), r.refused)
  r = await call('chats:fork', [hiddenChat.id, 'turn0001'])
  check('a hidden chat is not branched', /hidden from the engineer/.test(r.refused ?? '') && !baseCalls.includes('chats:fork'), r.refused)
  r = await call('chats:fork', [chat.id, 'turn0001'], 20)
  const branch = r.result as Chat
  check('a branch of an open chat is the engineer\'s', !r.refused && branch.id !== chat.id && (await call('mine')).result.chats.includes(branch.id), r.refused)
  r = await call('turn:send', [branch.id, 'Hello'])
  check('and in it the engineer may send a turn', !r.refused && baseCalls.includes('turn:send'), r.refused)
  r = await call('chats:delete', [branch.id])
  check('and delete it, after which it is no longer on record as the engineer\'s', !r.refused && !(await call('mine')).result.chats.includes(branch.id))
  r = await call('settings:save', [{ screen: { auto: false } }])
  check('a call that is not of the audit API is refused: the settings cannot be changed through it', /not a call of the audit API/.test(r.refused ?? ''), r.refused)
  r = await call('settings:get', [], 20)
  check('the settings are read with their names and numbers', r.result.decisions.model === 'fake/decider' && r.result.screen.auto === true && r.result.screen.limit === 0.25, r.result.screen)

  // pictures and videos
  const mediaOf = async (rel: string, dir: string): Promise<Awaited<ReturnType<typeof audit.media>>> => audit.media(rel, join(dir, rel.split('/').slice(2).join('/')))
  writeFileSync(join(store.chatDir(chat.id), 'images', 'clean.png'), GREEN)
  writeFileSync(join(store.chatDir(chat.id), 'images', 'red.png'), RED)
  const newPng = flat([70, 200, 70])
  writeFileSync(join(store.chatDir(chat.id), 'images', 'new.png'), newPng)
  writeFileSync(join(store.chatDir(chat.id), 'videos', 'red.mp4'), video('green', 'green', 'red'))
  writeFileSync(join(store.chatDir(chat.id), 'videos', 'new.mp4'), video('teal', 'teal', 'green'))
  writeFileSync(join(store.chatDir(chat.id), 'voice.mp3'), 'x')
  const ofChat = (file: string): Promise<Awaited<ReturnType<typeof audit.media>>> => mediaOf(`chats/${chat.id}/${file}`, store.chatDir(chat.id))
  check('a picture rated public is served', (await ofChat('images/clean.png')).serve === true)
  let m = await ofChat('images/red.png')
  check('one rated private is refused, and says why', m.serve === false && m.status === 403 && m.body.withheld === 'private', m)
  check('one with no rating is rated on the spot, and served when clean', (await ofChat('images/new.png')).serve === true && ratings.fileRating(newPng)?.r === 'public')
  {
    // a character's own pictures: their tags, the owner's own tag, and why one is refused
    const shade = (rgb: [number, number, number]): Buffer => {
      const data = new Uint8Array(320 * 320 * 3)
      for (let i = 0; i < 320 * 320; i++) data.set(rgb, i * 3)
      // one corner differs: another file to the ledger, the same colour to the made-up model
      data[0] = 7
      return decisions.encodePng(320, 320, data)
    }
    const dir = store.charDir(char.id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'reference-1.png'), shade(COLOURS.green))
    writeFileSync(join(dir, 'thumbnail-1.png'), shade(COLOURS.red))
    const n = asked.length
    await store.saveCharacter({ ...(await store.getCharacter(char.id))!, reference: 'reference-1.png', avatar: 'thumbnail-1.png' })
    let tags = await screenfiles.pictureTags(char.id)
    check('a character\'s pictures are listed, each with which picture it is', tags.length === 2 && tags[0].what === 'thumbnail' && tags[0].file === 'thumbnail-1.png' && tags[1].what === 'reference', tags)
    r = await call('chars:pictures', [char.id], 10)
    const [thumb, ref] = r.result as { rating?: string; ratedBy?: string; p?: number; file: string }[]
    check('the engineer is told each picture\'s tag, who gave it and how sure the model was, having waited for it', thumb.rating === 'private' && thumb.ratedBy === 'model' && thumb.p === 0.97 && ref.rating === 'public' && ref.ratedBy === 'model' && typeof ref.p === 'number' && ref.p < 0.25 && asked.length === n + 2, [r.result, asked.length - n])
    r = await call('chars:pictures', [secret.id])
    check('but nothing of a hidden character\'s pictures', /hidden from the engineer/.test(r.refused ?? ''), r)
    const ofChar = (file: string): Promise<Awaited<ReturnType<typeof audit.media>>> => mediaOf(`characters/${char.id}/${file}`, dir)
    let pm = await ofChar('thumbnail-1.png')
    check('a refused picture says who tagged it and how sure the model was', pm.serve === false && pm.status === 403 && pm.body.withheld === 'private' && pm.body.ratedBy === 'model' && pm.body.p === 0.97, pm)
    await screenfiles.tagPicture(char.id, 'thumbnail-1.png', 'public')
    tags = await screenfiles.pictureTags(char.id)
    check('the owner\'s own tag for a character\'s picture stands over the model\'s, and the picture is served', tags[0].rating === 'public' && tags[0].ratedBy === 'owner' && tags[0].p === undefined && (await ofChar('thumbnail-1.png')).serve === true, tags)
    await screenfiles.tagPicture(char.id, 'thumbnail-1.png', null)
    check('taken away, the picture is rated by the model again without being asked for', await until(async () => (await screenfiles.pictureTags(char.id))[0].ratedBy === 'model') && (await screenfiles.pictureTags(char.id))[0].rating === 'private')
    pm = await ofChar('thumbnail-1.png')
    check('and refused again', pm.serve === false && pm.status === 403, pm)
    const outside = await screenfiles.tagPicture(char.id, '../../settings.json', 'public').then(() => 'done', (e: Error) => e.message)
    check('a tag is only put on a picture in the character\'s own folder', /not a picture of this character/.test(outside), outside)
    tags = await screenfiles.pictureTags(char.id, { files: [{ what: 'reference', file: 'reference-1.png' }, { what: 'reference', file: '..\\chat.png' }, { what: 'thumbnail', file: 'gone.png' }] })
    check('the editor names the pictures it shows: one outside the folder or not there is left out', tags.length === 1 && tags[0].file === 'reference-1.png' && tags[0].rating === 'public', tags)
    // what the model said, for the owner alone
    await store.saveCharacter({ ...(await store.getCharacter(char.id))!, personality: 'The made-up guard hums a made-up tune called zzmark.' })
    await quiet()
    const firstLook = await screenfiles.said({ characterId: char.id })
    check('a text nothing has rated is counted as such, and asked for by the owner\'s look', firstLook.textsUnrated === 1 && firstLook.textsOver === 0, firstLook)
    await quiet()
    const about = await screenfiles.said({ characterId: char.id })
    const t0 = about.files[0]
    check('the owner is shown what the model answered to each question about a picture, the highest first', about.limit === 0.25 && t0.label === 'Thumbnail' && t0.rating === 'private' && t0.answers?.length === 2 && t0.answers[0].key === 'private.1' && t0.answers[0].p === 0.97 && t0.answers[0].ask === 'Is the picture mostly red?' && t0.answers[1].key === 'private.2' && t0.answers[1].ask === 'Is it mostly olive?' && about.files[1].label === 'Reference' && (about.files[1].answers?.[0].p ?? 1) < 0.25, about.files)
    check('and the texts that are over the limit, with where each stands and how sure the model was', about.textsOver === 1 && about.texts[0].where === 'personality' && about.texts[0].p === 0.95 && about.texts[0].ratedBy === 'model' && /zzmark/.test(about.texts[0].excerpt) && about.textsSafe >= 1 && about.textsUnrated === 0, about)
    const turn = (await store.getChat(chat.id))!.messages.flatMap((x) => x.swipes).find((s) => s.image?.file)!
    const aboutTurn = await screenfiles.said({ chatId: chat.id, swipeId: turn.id })
    check('the same of a turn: its picture, and its texts', aboutTurn.files[0]?.label === 'Picture' && typeof aboutTurn.textsOver === 'number', aboutTurn)
    r = await call('screen:said', [{ characterId: char.id }])
    check('which the audit API does not hand to the engineer', /not a call of the audit API/.test(r.refused ?? ''), r)
    await store.saveCharacter({ ...(await store.getCharacter(char.id))!, personality: '' })
    await quiet()
  }
  m = await ofChat('videos/red.mp4')
  check('a video rated private is refused', m.serve === false && m.status === 403 && m.body.withheld === 'private', m)
  check('a video with no rating is rated by its frames, the first one too, and served when clean', (await ofChat('videos/new.mp4')).serve === true)
  m = await mediaOf(`chats/${hiddenChat.id}/images/i1.png`, store.chatDir(hiddenChat.id))
  check('a picture of a hidden chat is refused though it is public', m.serve === false && m.status === 403 && m.body.withheld === 'hidden', m)
  m = await ofChat('voice.mp3')
  check('a sound is not served through the screen', m.serve === false && m.status === 403, m)
  down = true
  writeFileSync(join(store.chatDir(chat.id), 'images', 'later.png'), flat([80, 200, 80]))
  m = await ofChat('images/later.png')
  down = false
  check('a picture that cannot be rated is refused as unrated, never served', m.serve === false && m.status === 409 && m.body.withheld === 'unrated', m)

  // files
  writeFileSync(join(store.libraryDir(), 'made-up.json'), JSON.stringify({ id: 'r1', text: 'A quiet evening in the library.', other: 'A line with zzmark in it.', n: 4 }))
  writeFileSync(join(store.libraryDir(), 'made-up.md'), 'A quiet evening in the library.\n\nA line with zzmark in it.\n\nThe hall is quiet.')
  r = await call('file', ['library/made-up.json'], 10)
  check('a JSON file of the library is read value by value', r.result.id === 'r1' && r.result.n === 4 && r.result.text === 'A quiet evening in the library.' && r.result.other.withheld === 'private', r.result)
  r = await call('file', ['library/made-up.md'], 10)
  check('any other text paragraph by paragraph: one private paragraph does not take the file with it', r.result.paragraphs.length === 3 && r.result.paragraphs[0] === 'A quiet evening in the library.' && r.result.paragraphs[1].withheld === 'private' && r.result.paragraphs[2] === 'The hall is quiet.', r.result)
  r = await call('file', ['library/keys.json'])
  check('the keys are not served', /holds keys/.test(r.refused ?? ''), r.refused)
  r = await call('file', ['library/screen/engineer.json'])
  check('nor the screen\'s own records', /holds keys|screen's own/.test(r.refused ?? ''), r.refused)
  r = await call('file', ['library/screen/criteria-private.json'])
  check('nor the owner\'s criteria, in any case of its name', /screen's own/.test(r.refused ?? '') && /screen's own/.test((await call('file', ['library/Screen/Criteria-private.json'])).refused ?? ''), r.refused ?? r.result)
  r = await call('file', ['library/../../outside.txt'])
  check('nor anything outside the folder', /leaves its folder/.test(r.refused ?? ''), r.refused)
  r = await call('file', [`library/chats/${hiddenChat.id}/${basename(privatefiles.recordFile(join(store.chatDir(hiddenChat.id), 'chat.json')) ?? 'chat.json')}`], 10)
  check('a file of a hidden chat is hidden whole', r.result.title.withheld === 'hidden' && r.result.messages[1].swipes[0].content.withheld === 'hidden' && !/Mara raises/.test(JSON.stringify(r.result)), r.result.title)
  r = await call('file', ['library/chats/x/images/i1.png'])
  check('a picture is not read as a file', /Only text files/.test(r.refused ?? ''), r.refused)
  const extra = await store.saveCharacter({ ...store.blankCharacter(), name: 'Oren', description: 'A made-up ferryman nobody has rated.' })
  r = await call('sweep', ['characters'])
  check('sweep asks for what has no rating yet, and returns none of it', r.result.askedFor.characters >= 2 && !JSON.stringify(r.result).includes('ferryman'), r.result)
  await quiet()
  check('after which it is rated, with nobody having read it', ratings.rateOf(extra.description) === 'public' && ratings.rateOf('A made-up character the owner hid.') === undefined)
  check('an error of the app\'s is screened like any text; a refusal of the audit API is its own words', isWithheld(await audit.errorSeen(new Error('The model answered: a line with zzmark in it.'))) && (await audit.errorSeen(new audit.Refused('No such chat.'))) === 'No such chat.')
  r = await call('status')
  check('status says how the screen stands', r.result.model === 'fake/decider' && r.result.auto === true && r.result.rated.public > 10 && r.result.rated.private > 5 && r.result.calls > 20 && r.result.cost > 0 && r.result.criteria === 'set' && r.result.asks.text === 1 && r.result.asks.picture === 2 && r.result.asks.terms === 3 && !JSON.stringify(r.result).includes('mostly'), r.result)

  {
    // a lab session saved before the rename, under its old -nsfw name: its pictures' tags say sfw and nsfw
    const oldId = '20261201-120000-0abc'
    const dir = session.sessionDir(oldId)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'img-001.png'), GREEN)
    writeFileSync(join(dir, 'img-002.png'), BLUE)
    const image = (file: string, rating: string, ratedBy?: string): Record<string, unknown> => ({ file, mime: 'image/png', info: { source: 'file' }, rating, ...(ratedBy ? { ratedBy } : {}) })
    const images = { 'img-001': image('img-001.png', 'sfw'), 'img-002': image('img-002.png', 'nsfw', 'owner') }
    writeFileSync(join(dir, 'session-nsfw.json'), JSON.stringify({ id: oldId, title: 'Old tags', status: 'idle', model: 'fake/script', createdAt: 1, updatedAt: 1, messages: [], items: [], images }))
    const got = await session.getSession(oldId)
    check('a lab session whose tags were saved as sfw and nsfw reads them as public and private', got.images['img-001']?.rating === 'public' && got.images['img-002']?.rating === 'private' && got.images['img-002']?.ratedBy === 'owner', got.images)
    const retagged = await session.rateImage(oldId, 'img-001', 'nsfw')
    check('and the owner\'s tag given in the old word is taken as the new one', retagged.rating === 'private' && retagged.ratedBy === 'owner', retagged)
    await session.deleteSession(oldId)
  }

  // ---------------------------------------------------------------- the engineer and the orchestrator
  const owners = await session.createSession()
  r = await call('lab:send', [owners.id, 'Hello'])
  check('a lab session of the owner\'s is not written into', /is the owner's/.test(r.refused ?? ''), r.refused)
  r = await call('lab:rename', [owners.id, 'Mine now'])
  check('nor renamed', /is the owner's/.test(r.refused ?? '') && !baseCalls.includes('lab:rename'), r.refused)
  r = await call('lab:create')
  const lab = r.result as LabSession
  check('a session the engineer opens is on record as its own', (await call('mine')).result.labs.includes(lab.id), r)
  replies.push('The rule says zzmark, as quoted here.', 'Rule block r1 holds private content. It has 240 characters and was last changed by the lab.')
  r = await call('lab:send', [lab.id, 'What is in rule block r1?'])
  check('the message is sent and the call returns at once', !r.refused && r.result === null, r.refused)
  await session.whenIdle(lab.id)
  await quiet()
  const firstAsk = JSON.stringify(sentToOrchestrator[sentToOrchestrator.length - 2] ?? [])
  const secondAsk = JSON.stringify(sentToOrchestrator[sentToOrchestrator.length - 1] ?? [])
  check('the orchestrator is told who is asking and that its reply is screened', /\[From the engineer\]/.test(firstAsk) && /What is in rule block r1\?/.test(firstAsk) && /passes a screen/.test(firstAsk), firstAsk.slice(-900))
  check('the lab is told the owner\'s own questions about a picture, as what makes one private', /Is the picture mostly red\?/.test(firstAsk) && /Is it mostly olive\?/.test(firstAsk) && !/has not said what they count as private/.test(firstAsk), firstAsk.slice(0, 300))
  check('a reply the screen does not pass is asked for again, in the lab\'s own words', sentToOrchestrator.length >= 2 && /your last reply was not shown to the engineer/.test(secondAsk) && /rated it private/.test(secondAsk), secondAsk.slice(-700))
  r = await call('lab:get', [lab.id], 20)
  const items = (r.result as LabSession).items as Record<string, any>[]
  const said = items.filter((i) => i.kind === 'assistant')
  check('the engineer is handed the clean reply, and of the other only that it was withheld', said.length === 2 && said[0].text.withheld === 'private' && said[1].text === 'Rule block r1 holds private content. It has 240 characters and was last changed by the lab.' && !JSON.stringify(r.result).includes('zzmark'), said)
  check('its own message is in the session as it wrote it, marked as the engineer\'s', items.some((i) => i.kind === 'user' && i.text === 'What is in rule block r1?' && i.from === 'the engineer'), items.filter((i) => i.kind === 'user'))
  check('the owner reads in the lab chat that a reply was held back', items.some((i) => i.kind === 'notice' && /engineer is not shown it/.test(String(i.text))), items.filter((i) => i.kind === 'notice'))
  r = await call('wait', [{ lab: lab.id, seconds: 5 }])
  check('wait on a lab session comes back when its turn is over', r.result.settled === true, r.result)
  replies.push('Again zzmark.', 'Still zzmark.', 'And once more zzmark.')
  const sentBefore = sentToOrchestrator.length
  await call('lab:send', [lab.id, 'And block r2?'])
  await session.whenIdle(lab.id)
  await quiet()
  r = await call('lab:get', [lab.id], 20)
  const later = ((r.result as LabSession).items as Record<string, any>[]).slice(items.length)
  check('it is asked again twice at most; after that the engineer is handed nothing of the reply', sentToOrchestrator.length - sentBefore === 3 && later.filter((i) => i.kind === 'assistant').every((i) => i.text.withheld === 'private') && later.filter((i) => i.kind === 'assistant').length === 3 && !JSON.stringify(r.result).includes('zzmark'), later)
  replies.push('Nothing to report.')
  await session.send(owners.id, 'A message of the owner\'s.', { interactive: false })
  await session.whenIdle(owners.id)
  check('a message of the owner\'s is not marked, and its reply is not screened', !/\[From the engineer\]/.test(JSON.stringify(sentToOrchestrator[sentToOrchestrator.length - 1])), JSON.stringify(sentToOrchestrator[sentToOrchestrator.length - 1]).slice(-300))
  r = await call('lab:get', [owners.id], 20)
  check('the owner\'s session can be read through the screen', (r.result as LabSession).items.some((i) => i.kind === 'assistant' && (i as { text: unknown }).text === 'Nothing to report.'), r.result.items)
  // ---------------------------------------------------------------- the gaps the stress test found (2026-12-11)
  {
    const SENTENCE = 'the made up guard walks slowly across the made up hall at night'
    const g = (value: unknown, o: gate.GateOptions = {}): { v: Record<string, any>; seen: gate.Seen } => {
      const seen = gate.reveal(value, o)
      return { v: seen.value as Record<string, any>, seen }
    }
    // texts without letters
    let x = g({ a: '1,024 \u00d7 768', b: '12:30', c: '-', d: '2026-12-11T08:21:07Z', e: '\ud83d\ude42\ud83d\ude42 12', f: '- .... . / --. ..- .- .-. -..', h: '( . ) ( . )', i: '\u24e9\u24e9\u24e3\u24d4\u24e1\u24dc figure' })
    check('figures and a mark by itself are not content', x.v.a === '1,024 \u00d7 768' && x.v.b === '12:30' && x.v.c === '-' && x.v.d === '2026-12-11T08:21:07Z', x.v)
    check('emoji, morse and a drawing made of punctuation are content, and wait for a rating', x.v.e.withheld === 'unrated' && x.v.f.withheld === 'unrated' && x.v.h.withheld === 'unrated' && x.seen.unrated.length === 3, x.v)
    check('a term of the owner\'s written in circled letters is found', x.v.i.withheld === 'private' && ratings.textEntry('\u24e9\u24e9\u24e3\u24d4\u24e1\u24dc figure')?.by === 'words', x.v.i)
    check('and so is one joined to other words by underscores, by capitals or by slashes', ratings.rateOf('a_zzterm_figure') === 'private' && ratings.rateOf('aZztermFigure') === 'private' && ratings.rateOf('a/zzterm/figure') === 'private' && ratings.rateOf('zztermite_figure') === undefined)
    check('a file that moves is told from a still one', ratings.animated(Buffer.from('GIF89a-and-so-on')) && !ratings.animated(GREEN) && ratings.animated(Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8X\0\0\0\0'), Buffer.from([0x02, 0, 0, 0])])))

    // identifiers: only the app's own words pass without a rating
    x = g({ id: 'abc123def456', status: 'running', kind: 'tool', file: 'img-007.png', model: 'acme/falcon-large-v2', called: ['repo_search', 'repo_read', 'tickets'], rating: 'private' })
    check('an id, a state, a tool name and a tag of the screen are handed over at once', x.v.id === 'abc123def456' && x.v.status === 'running' && x.v.kind === 'tool' && x.v.file === 'img-007.png' && x.v.called.join() === 'repo_search,repo_read,tickets' && x.v.rating === 'private', x.v)
    check('a name that is not made of the app\'s own words waits for its rating', x.v.model.withheld === 'unrated' && x.seen.unrated.includes('acme/falcon-large-v2'), x.v.model)
    // a word of the app's own that is also a word of one of the owner's terms (the questions as before, so no rating is lost)
    screenCriteria.save({ sets: [{ ...MAIN, terms: [...MAIN.terms, 'tickets'] }] })
    x = g({ status: 'running', called: ['repo_search', 'tickets'], file: 'tickets.json', other: 'open_tickets' })
    check('an identifier is not passed unrated when one of its words is a word of the owner\'s terms', x.v.status === 'running' && x.v.called[0] === 'repo_search' && x.v.called[1].withheld === 'private' && x.v.file.withheld === 'private' && x.v.other.withheld === 'private' && screenCriteria.termWord('Tickets') && !screenCriteria.termWord('running'), x.v)
    screenCriteria.save(CRITERIA)
    check('and passed again once the term is gone', !screenCriteria.termWord('tickets') && g({ called: ['repo_search', 'tickets'] }).v.called.join() === 'repo_search,tickets')
    x = g({ file: SENTENCE.replace(/ /g, '_'), url: SENTENCE.replace(/ /g, '/'), status: 'theMadeUpGuardWalksSlowly', pictures: SENTENCE.split(' '), [SENTENCE]: 1, theMadeUpGuardWalksSlowly: 2, promptTokens: 3, '12': 4 })
    check('a sentence written as one token under an identifier\'s key is content', x.v.file.withheld === 'unrated' && x.v.url.withheld === 'unrated' && x.v.status.withheld === 'unrated', x.v)
    check('a sentence as a list of single words is rated as one text, and none of it is handed over before', x.v.pictures.every((p: any) => p.withheld === 'unrated') && x.seen.unrated.some((t) => t.split(' ').length >= 6 && t.includes('guard')), x.v.pictures)
    check('a key that is a text, with spaces or without, is content; a field name and a number are not', !(SENTENCE in x.v) && !('theMadeUpGuardWalksSlowly' in x.v) && x.v.promptTokens === 3 && x.v['12'] === 4 && Object.keys(x.v).filter((k) => k.startsWith('withheld-key-')).length === 2, Object.keys(x.v))
    await ratings.settle(x.seen.unrated, 5000)
    x = g({ pictures: SENTENCE.split(' '), file: SENTENCE.replace(/ /g, '_') })
    check('once rated public they are handed over', x.v.pictures.join(' ') === SENTENCE && x.v.file === SENTENCE.replace(/ /g, '_'), x.v)
    x = g({ pictures: ['amber', 'zzmark', 'cobalt', 'dune'] })
    await ratings.settle(x.seen.unrated, 5000)
    x = g({ pictures: ['amber', 'zzmark', 'cobalt', 'dune'] })
    check('and a list rated private is withheld whole', x.v.pictures.every((p: any) => p.withheld === 'private'), x.v.pictures)

    // only what is hidden: for the orchestrator in a turn the engineer asked for
    x = g({ list: [{ chat: hiddenChat.id, title: 'A line with zzmark in it.', count: 2 }, { chat: chat.id, title: 'A line with zzmark in it.' }] }, { hiddenIds: new Set([hiddenChat.id]), onlyHidden: true })
    check('a reader of everything but the hidden: private content passes, an entry of a hidden chat does not', x.v.list[0].title.withheld === 'hidden' && x.v.list[0].count === 2 && x.v.list[1].title === 'A line with zzmark in it.' && x.seen.withheld.private === 0, x.v)

    // the media route: by the folder a file is really in
    m = await audit.media(`chats/${chat.id}/../${hiddenChat.id}/images/i1.png`, join(store.chatDir(hiddenChat.id), 'images', 'i1.png'))
    check('a path that climbs from an open folder into a hidden one is refused', m.serve === false && m.status === 403, m)
    m = await audit.media(`chats/${chat.id}/images/i1.png`, join(store.chatDir(hiddenChat.id), 'images', 'i1.png'))
    check('whose file it is goes by where the file is, not by what the path says', m.serve === false && m.status === 403 && m.body.withheld === 'hidden', m)
    m = await audit.media(`chats/${hiddenChat.id.toUpperCase()}/images/i1.png`, join(store.chatDir(hiddenChat.id.toUpperCase()), 'images', 'i1.png'))
    check('a hidden chat named in capitals is the same hidden chat', m.serve === false && (m.status === 403 || m.status === 404), m)
    const gif = Buffer.concat([Buffer.from('GIF89a'), GREEN])
    writeFileSync(join(store.chatDir(chat.id), 'images', 'moving.gif'), gif)
    m = await ofChat('images/moving.gif')
    check('a picture that moves is not rated by one frame, and not served', m.serve === false && m.status === 403 && ratings.fileRating(gif) === undefined && (await ratings.ratePicture(gif)) === undefined, m)
    ratings.setOwner(gif, 'public')
    check('unless the owner tagged it', (await ofChat('images/moving.gif')).serve === true)
    const decodedBefore = videosDecoded
    const fourthBad = await ratings.rateVideo({ data: video('green', 'green', 'green', 'red', 'green', 'green'), ext: 'mp4' })
    check('a video is looked at in six places, so that a private frame in its middle part is found', fourthBad?.r === 'private' && videosDecoded === decodedBefore + 1, fourthBad)

    // ids by another spelling, and what the owner hides later
    r = await call('chats:create', [secret.id.toUpperCase()])
    check('a hidden character named in capitals is the same hidden character', /hidden from the engineer/.test(r.refused ?? ''), r)
    r = await call('chats:create', [`${char.id}/../${secret.id}`])
    check('and an id that is a path is no id', /not the id/.test(r.refused ?? ''), r)
    r = await call('chats:fork', [chat.id, 'turn0001'], 20)
    const later = r.result as Chat
    check('a branch remembers the chat it was made from', !r.refused && (await store.getChat(later.id))?.forkedFrom === chat.id, r.refused)
    await pipeline.setHidden(chat.id, { engineer: true })
    check('when the owner hides that chat afterwards, the branch is hidden with it', (await gate.hiddenIds('engineer')).has(later.id) && !(await gate.hiddenIds('moderated')).has(later.id))
    r = await call('turn:send', [later.id, 'Hello'])
    check('and the engineer no longer writes into it, though it made it', /hidden from the engineer/.test(r.refused ?? ''), r)
    r = await call('chats:get', [later.id], 5)
    check('nor reads it', r.result.title.withheld === 'hidden', r.result.title)
    await pipeline.setHidden(chat.id, {})
    check('unhidden, both are open again', !(await gate.hiddenIds('engineer')).has(later.id) && !(await gate.hiddenIds('engineer')).has(chat.id))

    // the call "file": by the folder a file is really in, and a lab session's record as lab:get reads it
    r = await call('file', [`library/chats/${chat.id}/../${hiddenChat.id}/${basename(privatefiles.recordFile(join(store.chatDir(hiddenChat.id), 'chat.json')) ?? 'chat.json')}`], 10)
    check('a file of a hidden chat, asked for through an open folder, is hidden whole', !r.refused && r.result.title.withheld === 'hidden' && r.result.messages[1].swipes[0].content.withheld === 'hidden', r.refused ?? r.result.title)
    writeFileSync(join(store.chatDir(hiddenChat.id), 'side.json'), JSON.stringify({ note: 'A quiet evening in the library.' }))
    r = await call('file', [`library/chats/${chat.id}/../${hiddenChat.id}/side.json`], 10)
    check('also one that does not name the chat inside', !r.refused && r.result.note.withheld === 'hidden', r.refused ?? r.result)

    // the last failure is a service's words
    down = true
    await ratings.textNow('A sentence asked about while the service is down.', 3000)
    down = false
    r = await call('status')
    check('the last failure of the checking model is handed over as a text like any other', r.result.lastError === undefined || typeof r.result.lastError === 'string' || isWithheld(r.result.lastError), r.result.lastError)

    // a turn the engineer asked for leaves alone what the owner hid from the engineer
    const fed = hiddenFeed([{ role: 'tool', tool_call_id: 'c1', content: JSON.stringify({ chats: [{ chat: hiddenChat.id, title: 'A chat of the hidden character', messages: 2 }, { chat: chat.id, title: 'A made-up test chat' }] }) }], new Set([hiddenChat.id]))
    const fedBack = JSON.parse(String(fed[0].content)) as { chats: Record<string, any>[] }
    check('in a tool\'s answer the entry of a hidden chat is hidden from the orchestrator, its neighbour is not', fedBack.chats[0].title.withheld === 'hidden' && fedBack.chats[0].messages === 2 && fedBack.chats[1].title === 'A made-up test chat', fedBack)
    replies.push({ tool: 'ticket', args: { id: hiddenChat.id } }, 'That chat is hidden from the engineer.')
    await call('lab:send', [lab.id, 'What is in that chat?'])
    await session.whenIdle(lab.id)
    await quiet()
    const lastAsk = JSON.stringify(sentToOrchestrator[sentToOrchestrator.length - 1] ?? [])
    check('its call that names a chat hidden from the engineer is not run', /Not run: this call names a character or a chat that the owner has hidden from the engineer/.test(lastAsk), lastAsk.slice(-500))
    replies.push({ tool: 'ticket', args: { id: hiddenChat.id } }, 'Nothing to report.')
    await session.send(owners.id, 'The same call, asked for by the owner.', { interactive: false })
    await session.whenIdle(owners.id)
    check('the same call in a turn of the owner\'s is run as always', !/hidden from the engineer/.test(JSON.stringify(sentToOrchestrator[sentToOrchestrator.length - 1] ?? [])))
  }

  r = await call('lab:delete', [lab.id])
  check('the engineer deletes its own session', !r.refused || /the test has no lab:delete/.test(r.refused), r.refused)

  // ---------------------------------------------------------------- a lab model its provider moderates
  const dataUrl = (png: Buffer): string => `data:image/png;base64,${png.toString('base64')}`
  const NEWPIC = flat([10, 20, 30])
  const feedOptions = { hiddenIds: await gate.hiddenIds('moderated') }
  const convo: Parameters<typeof screenFeed>[0] = [
    { role: 'user', content: 'A first paragraph about lakes in the feed test.\n\nA second zzmark paragraph in the feed test.' },
    { role: 'assistant', content: 'I say zzmark myself here.', tool_calls: [{ id: 't1', type: 'function', function: { name: 'chat_turns', arguments: '{"chat":"abc"}' } }] },
    { role: 'tool', tool_call_id: 't1', content: JSON.stringify({ id: 'abc123', count: 4, caption: 'A calm lake at dawn in the feed test.', other: 'Something zzmark in the feed test.' }) },
    { role: 'tool', tool_call_id: 't2', content: 'A description that speaks of zzmark handling.' },
    { role: 'tool', tool_call_id: 't3', content: JSON.stringify([{ chat: ownChatHidden.id, title: 'A clean title in the feed test.' }, { chat: 'other0000000001', title: 'Another clean title in the feed test.' }]) },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Pictures follow in the feed test.' },
        { type: 'image_url', image_url: { url: dataUrl(NEWPIC) } },
        { type: 'image_url', image_url: { url: dataUrl(RED) } },
        { type: 'image_url', image_url: { url: 'https://example.invalid/x.png' } }
      ]
    }
  ]
  const fed = await screenFeed(convo, feedOptions, { plain: (id) => id === 't2' })
  const fedText = JSON.stringify(fed.messages)
  const tool1 = JSON.parse((fed.messages[2] as { content: string }).content) as Record<string, any>
  const tool3 = JSON.parse((fed.messages[4] as { content: string }).content) as Record<string, any>[]
  const parts = fed.messages[5].content as { type: string; text?: string }[]
  check('the feed: a clean paragraph is sent, a private one becomes a note', /A first paragraph about lakes/.test(fedText) && /\[withheld by the screen: rated private, \d+ characters\]/.test(String(fed.messages[0].content)) && !String(fed.messages[0].content).includes('zzmark'), fed.messages[0])
  check('the feed: what the model wrote itself is sent as it is', fed.messages[1] === convo[1])
  check('the feed: a tool answer is screened value by value, ids and numbers kept', tool1.id === 'abc123' && tool1.count === 4 && tool1.caption === 'A calm lake at dawn in the feed test.' && tool1.other.withheld === 'private', tool1)
  check('the feed: a tool description is the app\'s own text', fed.messages[3] === convo[3])
  check('the feed: an entry of a hidden chat is hidden whole, its neighbour is not', tool3[0].chat === ownChatHidden.id && tool3[0].title.withheld === 'hidden' && tool3[1].title === 'Another clean title in the feed test.', tool3)
  check('the feed: a picture is sent once it is rated clean; a private one and one that cannot be looked up are not', parts[1].type === 'image_url' && parts[2].type === 'text' && /rated private/.test(parts[2].text ?? '') && parts[3].type === 'text' && /not rated yet/.test(parts[3].text ?? ''), parts.map((p) => p.text ?? p.type))
  check('the feed counts what it withheld', fed.withheld.private === 3 && fed.withheld.hidden >= 1 && fed.withheld.unrated === 1, fed.withheld)
  check('the feed: nothing is waited for when no time is given', /not rated yet/.test(JSON.stringify((await screenFeed([{ role: 'user', content: 'A paragraph nobody has rated in the feed test.' }], feedOptions, { ms: 0 })).messages)))
  await quiet()

  await store.saveSettings({ screen: { auto: true, lab: true, model: '', limit: 0.25 } })
  const guarded = await session.createSession()
  replies.push({ tool: 'chat_turns', args: { chat: ownChatHidden.id } }, 'Understood, nothing of that chat for me.')
  let from = sentToOrchestrator.length
  await session.send(guarded.id, 'Look at the lake notes for the guarded test.\n\nAlso this zzmark paragraph for the guarded test.', { interactive: false, model: 'fake/guarded' })
  await session.whenIdle(guarded.id)
  await quiet()
  const g1 = JSON.stringify(sentToOrchestrator[from] ?? [])
  const g2 = JSON.stringify(sentToOrchestrator[from + 1] ?? [])
  check('a moderated lab model is told about the screen', sentToOrchestrator.length - from === 2 && /THE SCREEN\. Your provider moderates/.test(g1), g1.slice(-400))
  check('it is sent the clean part of the owner\'s message and a note for the rest', /Look at the lake notes for the guarded test\./.test(g1) && /withheld by the screen: rated private/.test(g1) && !g1.includes('zzmark paragraph'), g1.slice(-600))
  check('its call that names a chat hidden from moderated models is not run', /Not run: this call names a character or a chat that the owner has hidden from moderated models/.test(g2), g2.slice(-600))
  r = await call('lab:get', [guarded.id], 20)
  check('the owner reads in the lab chat that the model reads through the screen', (r.result as LabSession).items.filter((i) => i.kind === 'notice' && /This lab model is moderated by its provider, so it reads your library through the screen/.test(String((i as { text: unknown }).text))).length === 1, (r.result as LabSession).items.filter((i) => i.kind === 'notice'))

  replies.push('Read it all.')
  from = sentToOrchestrator.length
  await session.send(guarded.id, 'Go on with the guarded test.', { interactive: false, model: 'fake/script' })
  await session.whenIdle(guarded.id)
  const g3 = JSON.stringify(sentToOrchestrator[from] ?? [])
  check('a lab model that is not moderated is sent everything, the session having kept it', g3.includes('zzmark paragraph for the guarded test') && !/THE SCREEN\. Your provider/.test(g3), g3.slice(-500))

  replies.push('Read it carefully.')
  from = sentToOrchestrator.length
  await session.send(guarded.id, 'Once more with a model nobody lists.', { interactive: false, model: 'fake/unlisted' })
  await session.whenIdle(guarded.id)
  await quiet()
  const g4 = JSON.stringify(sentToOrchestrator[from] ?? [])
  r = await call('lab:get', [guarded.id], 20)
  check('a model that cannot be looked up counts as moderated, and the owner is told so', !g4.includes('zzmark paragraph') && /THE SCREEN\./.test(g4) && (r.result as LabSession).items.some((i) => i.kind === 'notice' && /could not be looked up, and it is treated as moderated/.test(String((i as { text: unknown }).text))), g4.slice(-400))

  await store.saveSettings({ screen: { auto: true, lab: false, model: '', limit: 0.25 } })
  replies.push('Read it all again.')
  from = sentToOrchestrator.length
  await session.send(guarded.id, 'And with the switch off.', { interactive: false, model: 'fake/guarded' })
  await session.whenIdle(guarded.id)
  const g5 = JSON.stringify(sentToOrchestrator[from] ?? [])
  check('with the switch off a moderated lab model is sent everything, as before', g5.includes('zzmark paragraph for the guarded test') && !/THE SCREEN\. Your provider/.test(g5), g5.slice(-400))
  check('the switch is kept by the settings and off unless it is set', cleanScreen({ lab: true }).lab === true && cleanScreen({}).lab === false && cleanScreen({ lab: 'yes' as unknown as boolean }).lab === false)

  // ---------------------------------------------------------------- file names that follow the ratings
  {
  const raw = (file: string): string => (existsSync(file) ? readFileSync(file, 'utf8') : '')
  const lib = store.libraryDir()
  check('the -private name of a file', privatefiles.privateName(join('a', 'rules.json')) === join('a', 'rules-private.json') && privatefiles.privateName('notes.md') === 'notes-private.md' && privatefiles.privateName('x.pack.json') === 'x.pack-private.json')
  await store.saveSettings({ screen: { auto: false, lab: false, model: '', limit: 0.25 } })
  const things = join(process.env.SCENECHAT_DATA!, 'names', 'things.json')
  const where: privatefiles.Container[] = [{ path: ['items'], key: (x: { id: string }) => x.id }]
  const A = 'A clean text for the split test.'
  const B = 'A zzmark text for the split test.'
  const C = 'Another clean text for the split test.'
  const D = 'A text nobody has rated in the split test.'
  await ratings.settle([A, B, C], 8000)
  const whole = { note: 7, items: [{ id: 'a', text: A }, { id: 'b', text: B }, { id: 'c', text: C }, { id: 'd', text: D }] }
  privatefiles.writeSplit(things, whole, where)
  const plainThings = (): string[] => (JSON.parse(raw(things)) as typeof whole).items.map((i) => i.id)
  check('a store is kept in two files: the plain one holds only what is rated safe', plainThings().join() === 'a,c' && !raw(things).includes('zzmark') && !raw(things).includes('nobody has rated') && raw(privatefiles.privateName(things)).includes('zzmark') && raw(privatefiles.privateName(things)).includes('nobody has rated'), raw(things))
  check('and is read back as one, in its order', JSON.stringify(privatefiles.readSplit(things, where)) === JSON.stringify(whole), privatefiles.readSplit(things, where))
  check('a store divided as the ratings stand is left alone', privatefiles.settledSplit(things, where))
  await ratings.settle([D], 8000)
  privatefiles.kept.stores.push({ file: () => things, containers: where })
  check('an entry that has been rated safe since moves to the plain file', !privatefiles.settledSplit(things, where) && privatefiles.settleStores() >= 1 && plainThings().join() === 'a,c,d' && privatefiles.settledSplit(things, where) && JSON.stringify(privatefiles.readSplit(things, where)) === JSON.stringify(whole), raw(things))
  // a write that stopped half way: an entry on its way out is in both files
  writeFileSync(privatefiles.privateName(things), JSON.stringify({ split: 1, entries: [{ in: ['items'], key: 'b', at: 1, value: whole.items[1] }, { in: ['items'], key: 'c', at: 2, value: whole.items[2], leaving: true }] }))
  check('a write that stopped half way loses nothing and doubles nothing', JSON.stringify(privatefiles.readSplit(things, where)) === JSON.stringify(whole) && !privatefiles.settledSplit(things, where), privatefiles.readSplit(things, where))
  privatefiles.writeSplit(things, { note: 7, items: [whole.items[0], whole.items[2]] }, where)
  check('with nothing left for it, the -private file is gone', !existsSync(privatefiles.privateName(things)) && plainThings().join() === 'a,c')
  const byKey = join(process.env.SCENECHAT_DATA!, 'names', 'bykey.json')
  privatefiles.writeSplit(byKey, { x: { text: A }, y: { text: B } }, [{ path: [] }])
  check('a store of entries by key divides likewise', Object.keys(JSON.parse(raw(byKey))).join() === 'x' && JSON.stringify(privatefiles.readSplit(byKey, [{ path: [] }])) === JSON.stringify({ x: { text: A }, y: { text: B } }), raw(byKey))
  privatefiles.setJudge(undefined)
  privatefiles.writeSplit(byKey, { x: { text: A }, y: { text: B }, z: { text: C } }, [{ path: [] }])
  check('without a judge an entry stays where it is, and a new one is not taken for safe', Object.keys(JSON.parse(raw(byKey))).join() === 'x' && raw(privatefiles.privateName(byKey)).includes(C) && Object.keys(privatefiles.readSplit(byKey, [{ path: [] }]) as object).sort().join() === 'x,y,z', raw(byKey))
  privatefiles.setJudge(screenfiles.judge)

  const lines = join(process.env.SCENECHAT_DATA!, 'names', 'notes.md')
  const L1 = '- 2026-12-01 (t1): A clean note for the lines test.'
  const L2 = '- 2026-12-02 (t1): A zzmark note for the lines test.'
  const L3 = '- 2026-12-03 (t1): A note nobody has rated in the lines test.'
  await ratings.settle([L1, L2], 8000)
  for (const l of [L1, L2, L3]) privatefiles.appendLine(lines, l)
  check('a note goes to the file it belongs in, and the notes are read as one in the order of their dates', raw(lines).trim() === L1 && raw(privatefiles.privateName(lines)).trim() === `${L2}\n${L3}` && privatefiles.readLines(lines) === `${L1}\n${L2}\n${L3}\n`, privatefiles.readLines(lines))
  await ratings.settle([L3], 8000)
  check('a note rated safe since moves, once', privatefiles.settleLines(lines) && raw(lines).trim() === `${L1}\n${L3}` && raw(privatefiles.privateName(lines)).trim() === L2 && !privatefiles.settleLines(lines) && privatefiles.readLines(lines) === `${L1}\n${L2}\n${L3}\n`, raw(lines))
  const log = join(process.env.SCENECHAT_DATA!, 'names', 'history.jsonl')
  writeFileSync(log, '{"old":"entry"}\n')
  privatefiles.retireLog(log)
  privatefiles.appendLog(log, JSON.stringify({ text: A }), { text: A })
  privatefiles.appendLog(log, JSON.stringify({ text: B }), { text: B })
  privatefiles.retireLog(log)
  check('a log from before goes under the -private name once, and each new line goes where it belongs', raw(log).trim() === JSON.stringify({ text: A }) && raw(privatefiles.privateName(log)).trim() === `{"old":"entry"}\n${JSON.stringify({ text: B })}`, raw(log))

  // the app's own stores
  rules.defineRule('zz.names.a', 'A made-up block', 'The default wording of a made-up block.')
  rules.defineRule('zz.names.b', 'Another made-up block', 'The default wording of another made-up block.')
  const RA = 'Keep the made-up lake calm in the names test.'
  const RB = 'Keep the made-up zzmark in the names test.'
  await ratings.settle([RA, RB, 'names-test'], 8000)
  rules.setRule('zz.names.a', RA, 'names-test')
  rules.setRule('zz.names.b', RB, 'names-test')
  check('rules.json holds the block rated safe, rules-private.json the other, and the app reads both', raw(join(lib, 'rules.json')).includes(RA) && !raw(join(lib, 'rules.json')).includes('zzmark') && raw(join(lib, 'rules-private.json')).includes(RB) && rules.getRule('zz.names.a').text === RA && rules.getRule('zz.names.b').text === RB, raw(join(lib, 'rules.json')).slice(0, 400))
  check('the log of rule changes is divided likewise', !raw(join(lib, 'rules-history.jsonl')).includes('zzmark') && raw(join(lib, 'rules-history-private.jsonl')).includes(RB))
  rules.resetRule('zz.names.b', 'names-test')
  check('a block put back to its default leaves the -private file', !raw(join(lib, 'rules-private.json')).includes(RB) && rules.getRule('zz.names.b').text === 'The default wording of another made-up block.')

  const N1 = `- ${new Date().toISOString().slice(0, 10)} (names): A calm note for the names test.`
  const N2 = `- ${new Date().toISOString().slice(0, 10)} (names): A zzmark note for the names test.`
  await ratings.settle([N1, N2], 8000)
  await labConfig.appendNote(N1)
  await labConfig.appendNote(N2)
  check('the lab\'s notes: notes.md holds the note rated safe, notes-private.md the other, and the lab reads both', raw(labConfig.notesFile()).includes(N1) && !raw(labConfig.notesFile()).includes('zzmark') && raw(privatefiles.privateName(labConfig.notesFile())).includes(N2) && (await labConfig.readNotes()).includes(N1) && (await labConfig.readNotes()).includes(N2))
  await labConfig.writeBrief('A brief with zzmark in the names test.')
  const briefPrivate = existsSync(privatefiles.privateName(labConfig.briefFile())) && !existsSync(labConfig.briefFile()) && (await labConfig.readBrief()) === 'A brief with zzmark in the names test.'
  await ratings.settle(['A calm brief in the names test.'], 8000)
  await labConfig.writeBrief('A calm brief in the names test.')
  check('the brief is under the name that fits what it says', briefPrivate && existsSync(labConfig.briefFile()) && !existsSync(privatefiles.privateName(labConfig.briefFile())) && (await labConfig.readBrief()) === 'A calm brief in the names test.')

  const nameOf = (file: string): string => basename(privatefiles.recordFile(file) ?? 'none')
  const calmChar = await store.saveCharacter({ ...store.blankCharacter(), name: 'Ilse', description: 'A made-up lighthouse keeper in the names test.', imageStyle: 'plain' })
  await ratings.settle(gate.unratedIn(calmChar), 8000)
  await store.saveCharacter(calmChar)
  const calmChat = { ...chatOf(calmChar.id, 'A calm chat in the names test'), messages: [{ id: 'm1', role: 'user', sel: 0, createdAt: 1, swipes: [{ id: 's1', content: 'A calm line in the names test.', status: 'done', createdAt: 1 }] }] } as unknown as Chat
  await ratings.settle(gate.unratedIn(calmChat), 8000)
  await store.saveChat(calmChat)
  const charFile = join(store.charDir(calmChar.id), 'character.json')
  const chatFile = join(store.chatDir(calmChat.id), 'chat.json')
  check('a card and a chat rated safe have their plain names', nameOf(charFile) === 'character.json' && nameOf(chatFile) === 'chat.json', [nameOf(charFile), nameOf(chatFile)])
  calmChat.messages[0].swipes[0].content = 'A zzmark line in the names test.'
  await ratings.settle(['A zzmark line in the names test.'], 8000)
  await store.saveChat(calmChat)
  check('a chat with private content is chat-private.json, and only that', nameOf(chatFile) === 'chat-private.json' && !existsSync(chatFile) && (await store.listChats(calmChar.id)).length === 1)
  calmChat.messages[0].swipes[0].content = 'A calm line in the names test.'
  await store.saveChat(calmChat)
  const before = (await store.getChat(calmChat.id))!.updatedAt
  await store.saveCharacter({ ...calmChar, hideFrom: { engineer: true } })
  const renamed = await screenfiles.settleNames({ sessions: session.settleSessionNames })
  check('hiding a character names its card and its chats -private, without counting them as changed', nameOf(charFile) === 'character-private.json' && nameOf(chatFile) === 'chat-private.json' && renamed >= 1 && (await store.getChat(calmChat.id))!.updatedAt === before && JSON.parse(raw(privatefiles.privateName(chatFile))).updatedAt === before, [nameOf(charFile), nameOf(chatFile), renamed])
  await store.saveCharacter({ ...calmChar, hideFrom: undefined })
  await sleep(5100)
  await screenfiles.settleNames()
  check('and shown again, they have their plain names back', nameOf(charFile) === 'character.json' && nameOf(chatFile) === 'chat.json', [nameOf(charFile), nameOf(chatFile)])
  const pictured = { ...chatOf(calmChar.id, 'A calm chat in the names test'), id: store.uid(), messages: [{ id: 'm1', role: 'assistant', sel: 0, createdAt: 1, swipes: [{ id: 's1', content: 'A calm line in the names test.', status: 'done', createdAt: 1, image: { id: 'i1', file: 'images/i1.png', prompt: 'A calm line in the names test.', negative: '', seed: 1, width: 8, height: 8, status: 'done', progress: 1 } }] }] } as unknown as Chat
  await store.saveChat(pictured)
  const unratedPicture = nameOf(join(store.chatDir(pictured.id), 'chat.json'))
  pictured.messages[0].swipes[0].image!.rating = 'public'
  await store.saveChat(pictured)
  check('a chat whose picture has no tag yet is chat-private.json until it has a safe one', unratedPicture === 'chat-private.json' && nameOf(join(store.chatDir(pictured.id), 'chat.json')) === 'chat.json', unratedPicture)
  const guardedDir = join(labConfig.sessionsDir(), guarded.id)
  check('a lab session with private content is session-private.json with its summary, and the list still has it', nameOf(join(guardedDir, 'session.json')) === 'session-private.json' && existsSync(join(guardedDir, 'summary-private.json')) && !existsSync(join(guardedDir, 'summary.json')) && (await session.listSessions()).some((s) => s.id === guarded.id), [nameOf(join(guardedDir, 'session.json'))])
  rmSync(join(process.env.SCENECHAT_DATA!, 'names'), { recursive: true, force: true })
  privatefiles.kept.stores.pop()
  }

  // ---------------------------------------------------------------- the owner's word that nothing is private
  await quiet()
  const OLIVE = flat(COLOURS.olive)
  const DIRECTED = flat([24, 25, 26])
  {
    const OWNED = flat([21, 22, 23])
    const NEW = flat([27, 28, 29])
    ratings.setOwner(OWNED, 'private')
    ratings.setFile(DIRECTED, 'private', 'direction')
    writeFileSync(join(store.chatDir(chat.id), 'images', 'olive.png'), OLIVE)
    writeFileSync(join(store.chatDir(chat.id), 'images', 'owned.png'), OWNED)
    writeFileSync(join(store.libraryDir(), 'made-up-everything.json'), JSON.stringify({ id: 'e1', text: 'A line with zzmark in it.' }))
    check('before: a picture the model rated private is refused', (await ofChat('images/olive.png')).serve === false && ratings.fileRating(OLIVE)?.by === 'model')
    screenCriteria.save({ unrestricted: true, sets: CRITERIA.sets })
    const n = asked.length
    const decodedNow = videosDecoded
    check('everything: the state says so', screenCriteria.state() === 'everything' && (await audit.status()).criteria === 'everything')
    check('everything: a text nobody rated reads public, by everything, and nobody is asked', ratings.rateOf('A text nobody has rated, under everything.') === 'public' && ratings.textEntry('A text nobody has rated, under everything.')?.by === 'everything' && (await ratings.textNow('Another unrated text, under everything.', 1000)) === 'public' && ratings.want(['A third text under everything.']) === 0)
    check('everything: a text the model rated private reads public, and a term counts for nothing', ratings.rateOf('A line with zzmark in it.') === 'public' && ratings.rateOf('A zzterm under everything.') === 'public' && !screenCriteria.termIn('zzterm'))
    const pic = await ratings.ratePicture(NEW)
    const olive = await ratings.ratePicture(OLIVE)
    const vidE = await ratings.rateVideo({ data: video('red', 'red', 'red'), ext: 'mp4' })
    check('everything: a picture and a video read public by everything, with no call to the service and nothing decoded', pic?.r === 'public' && pic.by === 'everything' && olive?.r === 'public' && olive.by === 'everything' && vidE?.r === 'public' && vidE.by === 'everything' && asked.length === n && videosDecoded === decodedNow, { pic, olive, vidE })
    check('everything: the owner\'s tag private and an alternate\'s private still hold', ratings.fileRating(OWNED)?.r === 'private' && ratings.fileRating(OWNED)?.by === 'owner' && ratings.fileRating(DIRECTED)?.r === 'private' && ratings.fileRating(DIRECTED)?.by === 'direction')
    check('everything: through the audit API a file\'s text is handed over, a picture is served, and one the owner tagged private is not', (await call('file', ['library/made-up-everything.json'])).result?.text === 'A line with zzmark in it.' && (await ofChat('images/olive.png')).serve === true && (await ofChat('images/owned.png')).serve === false)
    replies.push('Noted under everything.')
    let from2 = sentToOrchestrator.length
    await session.send(owners.id, 'A message of the owner\'s under everything.', { interactive: false })
    await session.whenIdle(owners.id)
    check('everything: the lab is told the owner counts nothing as private', /counts nothing as private/.test(JSON.stringify(sentToOrchestrator[from2] ?? [])), JSON.stringify(sentToOrchestrator[from2] ?? []).slice(0, 300))
    screenCriteria.save({ sets: [] })
    replies.push('Noted while unset.')
    from2 = sentToOrchestrator.length
    await session.send(owners.id, 'A message of the owner\'s while unset.', { interactive: false })
    await session.whenIdle(owners.id)
    check('unset: the lab is told the owner has not said what is private, and to tag everything private', /has not said what they count as private/.test(JSON.stringify(sentToOrchestrator[from2] ?? [])) && !/mostly red/.test(JSON.stringify(sentToOrchestrator[from2] ?? [])))
    screenCriteria.save(CRITERIA)
    check('taken back, what the model rated before holds again, and nothing was written under everything', ratings.fileRating(OLIVE)?.r === 'private' && ratings.fileRating(OLIVE)?.by === 'model' && ratings.rateOf('A text nobody has rated, under everything.') === undefined && ratings.fileRating(NEW) === undefined)
  }

  // ---------------------------------------------------------------- the owner rewords the questions
  await quiet()
  {
    const OWNED2 = flat([31, 32, 33])
    ratings.setOwner(OWNED2, 'public')
    check('under the questions as they are, a picture and a text rated by the model hold', ratings.fileRating(OLIVE)?.by === 'model' && ratings.rateOf('The hall is quiet.') === 'public')
    const ratedBefore = (await audit.status()).rated
    screenCriteria.save({ sets: [{ ...MAIN, text: 'Does the text hold the made-up marker word zzmark, in any form?', picture: ['Is the picture mostly red in colour?', 'Is it mostly olive?'] }] })
    const ratedAfter = (await audit.status()).rated
    check('reworded: a rating the model made under the old wording no longer holds, and is not counted', ratings.fileRating(OLIVE) === undefined && ratings.rateOf('The hall is quiet.') === undefined && ratedAfter.public + ratedAfter.private < ratedBefore.public + ratedBefore.private, { ratedBefore, ratedAfter })
    check('reworded: the owner\'s tags and an alternate\'s hold', ratings.fileRating(OWNED2)?.r === 'public' && ratings.fileRating(DIRECTED)?.by === 'direction' && ratings.fileRating(OLD_OWNER_PRIVATE)?.r === 'private')
    const before = asked.length
    const again = await ratings.ratePicture(OLIVE)
    const last = asked[asked.length - 1]
    check('reworded: the picture is rated again, the service is sent the new wording under keys it accepts, and the answers are kept by set', again?.r === 'private' && again.by === 'model' && asked.length === before + 1 && last.asks.join('|') === 'Is the picture mostly red in colour?|Is it mostly olive?' && last.keys.join() === 'q1,q2' && JSON.stringify(Object.keys(again.q ?? {})) === '["private.1","private.2"]', { again, last })
    check('reworded: so is a text', (await ratings.textNow('The hall is quiet.', 5000)) === 'public' && asked.length === before + 2 && asked[asked.length - 1].keys.join() === 't1' && asked[asked.length - 1].asks[0] === 'The text in question is TEXT 1. Does the text hold the made-up marker word zzmark, in any form?', asked[asked.length - 1])
    screenCriteria.save(CRITERIA)
  }

  // ---------------------------------------------------------------- two sets
  await quiet()
  {
    const SECOND = { name: 'second', text: 'Does the text name the made-up marker word zzsecond?', picture: ['Is the picture mostly teal?'] }
    screenCriteria.save({ sets: [MAIN, SECOND] })
    const st = await audit.status()
    check('two sets: every question of both, keyed by its set, and counted', JSON.stringify(screenCriteria.pictureAsks().map((a) => a.key)) === '["private.1","private.2","second.1"]' && screenCriteria.textAsks().length === 2 && st.asks.text === 2 && st.asks.picture === 3 && st.asks.terms === 3, st.asks)
    check('two sets: a text rated under one set alone is rated again', ratings.rateOf('A quiet evening in the library.') === undefined)
    const T = ['A plain line for the two sets.', 'A line with zzsecond for the two sets.', 'A line with zzmark for the two sets.']
    const start = asked.length
    await ratings.settle(T, 8000)
    const sent = asked.slice(start)
    check('two sets: both sets\' text questions are asked of every text, keyed t<n>_<s>', sent.length === 1 && sent[0].keys.slice().sort().join() === 't1_1,t1_2,t2_1,t2_2,t3_1,t3_2' && sent[0].asks.includes('The text in question is TEXT 2. Does the text name the made-up marker word zzsecond?') && sent[0].asks.includes(`The text in question is TEXT 1. ${MAIN.text}`), sent)
    check('two sets: a yes to either set makes a text private, and a no to both public', ratings.rateOf(T[0]) === 'public' && ratings.rateOf(T[1]) === 'private' && ratings.rateOf(T[2]) === 'private', T.map((t) => ratings.rateOf(t)))
    const tealData = new Uint8Array(320 * 320 * 3)
    for (let i = 0; i < 320 * 320; i++) tealData.set(COLOURS.teal, i * 3)
    tealData[0] = 9
    const TEAL = decisions.encodePng(320, 320, tealData)
    const p = await ratings.ratePicture(TEAL)
    const last = asked[asked.length - 1]
    check('two sets: a picture is asked every set\'s questions, and a yes to the second set\'s makes it private', p?.r === 'private' && p.by === 'model' && Object.keys(p.q ?? {}).join() === 'private.1,private.2,second.1' && p.q?.['second.1'] === 0.9 && p.q?.['private.1'] === 0.02 && last.keys.join() === 'q1,q2,q3' && last.asks[2] === 'Is the picture mostly teal?', { p, last })
    screenCriteria.save(CRITERIA)
    check('one set again: that picture is rated again under one set', ratings.fileRating(TEAL) === undefined && (await ratings.ratePicture(TEAL))?.r === 'public')
  }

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
