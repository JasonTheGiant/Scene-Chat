/**
 * A check of styles, slice 3 (docs/styles.md, docs/architecture.md "The levels of a style's rules"): the
 * wording a step of a turn is told comes in levels, the shared block, a family of models' text, one
 * model's (a pack's) version, and the style's own rulesets. On a scratch data folder with made-up text
 * models and a made-up ComfyUI, with made-up, harmless chats and made-up wording (marker words only).
 * What it is for: with nothing written at the new levels every block is told as before; a family's and a
 * pack's text, each in place of what is above it or after it, for two packs of one family and a pack of
 * another; @when lines at the family and pack levels; the caption part of a ruleset (plain, for a family,
 * for a pack) and the director part (with replace); the video part for a family; two styles turned at
 * once, each told its own; the writer and the line pick told no family or model level; the lab's style
 * tools (a duplicate told what its source is told), family_write and pack_write on a picture pack;
 * style_rules level by level; a trial at each level and trial_adopt of it; styles:rules through the audit
 * API's gate, with no text that is not rated.
 *
 * Rule isolation (docs/rule-isolation.md, slice A): the shared and family levels of a block worded for a
 * model, and a ruleset's general or family text of the video and caption parts, are the archive and are
 * told to no turn. The checks of those levels were changed to say so: a model is told its pack's own text
 * alone, families are refused by the lab's tools, and a trial of a family is refused before anything is
 * made. What the levels list (archive, told false) is still checked.
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/layerstest.ts
 */
import { createServer, type Server } from 'node:http'
import { adoptPictureFixtures, fixtureComfy } from './picturefixtures'
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Chat, Swipe } from '../src/shared/types'

const data = process.env.SCENECHAT_DATA
if (!data || !/scratchpad/i.test(data)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA, a path with "scratchpad" in it).')
if (existsSync(data) && readdirSync(data).length) throw new Error('SCENECHAT_DATA has something in it already: give an empty folder.')

let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (ok) passed++
  else failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)?.slice(0, 1600)}`}`)
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const box = (type: string, ...body: Buffer[]): Buffer => {
  const b = Buffer.concat(body)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(8 + b.length, 0)
  head.write(type, 4, 'latin1')
  return Buffer.concat([head, b])
}
const words = (...n: number[]): Buffer => {
  const b = Buffer.alloc(n.length * 4)
  n.forEach((v, i) => b.writeUInt32BE(v, i * 4))
  return b
}
const MP4 = Buffer.concat([
  box('ftyp', Buffer.from('isom', 'latin1'), words(0)),
  box('moov', box('trak', box('mdia', box('mdhd', words(0, 0, 0, 24, 24)), box('hdlr', words(0, 0), Buffer.from('vide', 'latin1'), words(0, 0, 0)), box('minf', box('stbl', box('stts', words(0, 1, 24, 1)))))))
])

let lastAsked = Date.now()
type Graph = Record<string, { class_type?: string; inputs?: Record<string, unknown> }>
const graphs: Graph[] = []
const comfy = createServer((req, res) => {
  lastAsked = Date.now()
  const url = new URL(req.url ?? '/', 'http://x')
  const json = (v: unknown): void => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(v))
  }
  const chunks: Buffer[] = []
  req.on('data', (d: Buffer) => chunks.push(d))
  req.on('end', () => {
    if (url.pathname === '/system_stats') return json({ devices: [{ name: 'test', vram_free: 1, vram_total: 2 }], system: { argv: [] } })
    if (url.pathname === '/queue') return json({ queue_running: [], queue_pending: [] })
    if (url.pathname.startsWith('/object_info/')) {
      const node = url.pathname.split('/')[2]
      const lists: Record<string, Record<string, unknown>> = {
        UNETLoader: { unet_name: [['model-a.safetensors', 'model-b.safetensors'], {}] },
        CLIPLoader: { clip_name: [['clip.safetensors'], {}] },
        VAELoader: { vae_name: [['vae.safetensors'], {}] },
        KSampler: { sampler_name: [['euler'], {}], scheduler: [['simple'], {}] }
      }
      return json(lists[node] ? { [node]: { input: { required: lists[node] } } } : {})
    }
    if (url.pathname === '/internal/logs/raw') return json({ entries: [] })
    if (url.pathname === '/upload/image') return json({ name: `upload-${graphs.length}.png`, subfolder: '' })
    if (url.pathname === '/prompt' && req.method === 'POST') {
      graphs.push((JSON.parse(Buffer.concat(chunks).toString('utf8')) as { prompt: Graph }).prompt)
      return json({ prompt_id: `p${graphs.length}` })
    }
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.split('/')[2]
      const video = Object.values(graphs[Number(id.slice(1)) - 1] ?? {}).some((n) => n.class_type === 'SaveVideo')
      return json({ [id]: { status: { completed: true, status_str: 'success' }, outputs: { '9': { images: [{ filename: `${id}.${video ? 'mp4' : 'png'}`, subfolder: '', type: 'temp' }] } } } })
    }
    if (url.pathname === '/view') {
      const video = /\.mp4$/.test(url.searchParams.get('filename') ?? '')
      res.writeHead(200, { 'content-type': video ? 'video/mp4' : 'image/png' })
      return res.end(video ? MP4 : PNG)
    }
    res.writeHead(404)
    res.end()
  })
})

const JOBS: [RegExp, string][] = [
  [/You are the DIRECTOR/, 'director'],
  [/You write the image caption/, 'caption'],
  [/You write the motion prompt/, 'motion'],
  [/You direct a short video/, 'video direction'],
  [/immersive roleplay/, 'writer']
]
/** Every call to a text model: its job, its system text, and the whole of what it was sent. */
interface TextCall {
  job: string
  system: string
  all: string
}
const calls: TextCall[] = []
const model = createServer((req, res) => {
  lastAsked = Date.now()
  const url = new URL(req.url ?? '/', 'http://x')
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const json = (v: unknown): void => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(v))
    }
    if (url.pathname.endsWith('/models'))
      return json({ data: ['fake/writer', 'fake/director', 'fake/caption'].map((id) => ({ id, name: id, context_length: 200000, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: [], pricing: { prompt: '0', completion: '0' } })) })
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404)
      return res.end()
    }
    const asked = JSON.parse(body) as { stream?: boolean; messages: { role: string; content: unknown }[] }
    const say = (content: string): void => {
      if (asked.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ provider: 'Made-up', choices: [{ delta: { content } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } })}\n\n`)
        return void res.end('data: [DONE]\n\n')
      }
      json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } })
    }
    const system = asked.messages.filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
    const job = JOBS.find(([re]) => re.test(system))?.[1] ?? 'other'
    calls.push({ job, system, all: asked.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n') })
    if (job === 'writer') return say('The apple rolls slowly toward the white cup.')
    if (job === 'director')
      return say(
        JSON.stringify({
          analysis: 'The apple moved.',
          scene: { location: 'a kitchen', time: 'noon', present: 'nobody', mood: 'calm', description: 'A wooden table.' },
          scene_changed: false,
          look: '',
          look_changed: false,
          outfit: [],
          memory: [],
          beat: 'The apple rolls.',
          guidance: '',
          image: { generate: true, aspect: 'square', character: 'absent', figures: [], prompt: 'A red apple beside a white cup on a wooden table.', motion: 'The apple rolls to the cup.', shots: 'take' }
        })
      )
    if (job === 'caption') return say('Caption: a red apple beside a white cup on a wooden table.')
    if (job === 'motion') return say('The apple rolls to the cup.')
    if (job === 'video direction') return say(JSON.stringify({ motion: 'The apple rolls to the cup.', shots: 'take' }))
    return say('{}')
  })
})

const listen = (s: Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)))

async function main(): Promise<void> {
  const comfyPort = await listen(comfy)
  const modelPort = await listen(model)
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  const store = await import('../src/server/store')
  const videos = await import('../src/server/video')
  const pipeline = await import('../src/server/pipeline')
  const notify = await import('../src/server/notify')
  const rulesets = await import('../src/server/rulesets')
  const rules = await import('../src/server/rules')
  const packs = await import('../src/server/packs')
  const styles = await import('../src/server/styles')
  const { styleRules } = await import('../src/server/stylerules')
  const audit = await import('../src/server/audit')
  const { PACK_BLOCKS } = await import('../src/shared/packs')
  const { callTool, approvalNeeded } = await import('../src/lab/tools')
  const { loadConfig } = await import('../src/lab/config')
  type Run = import('../src/lab/tools').Run

  // ---- the app as a scratch library has it: two video workflows of one family, one of another, and a made-up picture workflow (scripts/picturefixtures.ts)
  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(await import('../src/server/pictures'))
  await store.saveSettings({
    comfy: { ...first.comfy, url: `http://127.0.0.1:${comfyPort}`, ...fixtureComfy(), unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors', loras: [], livePreview: false },
    openrouter: { ...first.openrouter, writerModel: 'fake/writer', directorModel: 'fake/director', imagePromptModel: 'fake/caption', modelHistory: ['fake/writer', 'fake/director', 'fake/caption'] }
  })
  const videoGraph = (unet: string): Graph => ({
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unet } },
    '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
    '5': { class_type: 'EmptyVideoLatent', inputs: { width: '{{width}}', height: '{{height}}', length: '{{frames}}' } },
    '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
  })
  for (const w of ['a', 'b', 'c']) await videos.adoptVideoWorkflow({ name: `wf-${w}`, description: 'test', graph: videoGraph(`video-${w}.safetensors`) })
  const vbase = videos.cleanVideoSettings((await store.getSettings()).video)
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'wf-a', seconds: 5, fps: 24 }), parts: 1, highLength: 2 }) })
  await packs.ensure(await store.getSettings(), rulesets.library(), 'test')
  packs.ensurePictures('test')
  const packA = packs.ofWorkflow('wf-a')!.id
  packs.describe(packA, { family: 'Family One' }, 'test')
  const packB = (await packs.create({ name: 'Video B', workflow: 'wf-b', about: 'A made-up video model.', family: 'Family One' }, 'test')).id
  const packC = (await packs.create({ name: 'Video C', workflow: 'wf-c', about: 'A made-up video model.', family: 'Family Two' }, 'test')).id
  const picturePack = packs.ofPicture(await store.getSettings())!.id
  packs.describe(picturePack, { family: 'Picture Family' }, 'test')
  const packsFile = (): string => ['packs.json', 'packs-private.json'].map((f) => (existsSync(join(store.libraryDir(), f)) ? readFileSync(join(store.libraryDir(), f), 'utf8') : '')).join('\n')

  // ---- 1. nothing written at the new levels: every block is told as before
  const perModel = [...PACK_BLOCKS.video, ...PACK_BLOCKS.picture]
  const everyPack = [packA, packB, packC, picturePack]
  check(
    'with nothing written, every block worded for a model is told nothing, to every pack (rule isolation: the shared block is archive)',
    perModel.every((id) => everyPack.every((p) => rules.wordingFor(id, p) === '')),
    perModel.flatMap((id) => everyPack.filter((p) => rules.wordingFor(id, p) !== '').map((p) => `${id}@${p}`))
  )
  check('and has one level, the shared one, archive and not told (a block slice B defines is not there yet, and has none)', perModel.every((id) => everyPack.every((p) => { const l = rules.wordingLevels(id, p); return !rules.isBlock(id) ? l.length === 0 : l.length === 1 && l[0].level === 'shared' && !l[0].told && !!l[0].archive })), perModel.flatMap((id) => everyPack.map((p) => [id, p, rules.wordingLevels(id, p)]).filter(([, , l]) => (l as unknown[]).length !== 1 || (l as { told: boolean }[])[0].told)))
  const fams = packs.families()
  check(
    'the families come from the packs\' family labels: two video packs of one family, one of another, the picture pack of a third',
    JSON.stringify(fams.map((f) => [f.id, f.kind, f.packs.map((p) => p.id).sort()])) === JSON.stringify([['picture-family', 'picture', [picturePack]], ['family-one', 'video', [packA, packB].sort()], ['family-two', 'video', [packC]]]),
    fams
  )
  check('a family with no wording is not kept', packs.familyRecords().length === 0 && !packsFile().includes('"families"'))
  const plainRules = await styleRules('default')
  check('style_rules of the default style: every text at the shared level, a story block told (an empty block has nothing to tell), a generator block archive and not told', plainRules.steps.every((s) => s.texts.every((t) => t.level === 'shared' && (t.archive ? !t.told : t.told || t.characters === 0))) && plainRules.steps.length === 5 && plainRules.steps.some((s) => s.texts.some((t) => t.archive)), plainRules.steps.map((s) => [s.step, s.texts.map((t) => t.level)]))

  // ---- 2. the levels, in place and after
  const shared = rules.sharedText('video.rules').trim()
  packs.writeFamilyText('family-one', 'video.rules', '- MARK-FAMONE-VIDEO', 'after', 'test')
  check('a family\'s text after the shared block: its packs are told neither (rule isolation)', !!shared && rules.wordingFor('video.rules', packA) === '' && rules.wordingFor('video.rules', packB) === '', rules.wordingFor('video.rules', packA).slice(-80))
  check('a pack of another family is told nothing either', rules.wordingFor('video.rules', packC) === '')
  check('the family is kept now, in the packs file', packs.familyRecords().length === 1 && packsFile().includes('MARK-FAMONE-VIDEO'))
  packs.writeFamilyText('family-one', 'video.rules', '- MARK-FAMONE-VIDEO', 'in place', 'test')
  check('in place of it: still nothing (the family is archive)', rules.wordingFor('video.rules', packA) === '')
  packs.writeText(packA, 'video.rules', '- MARK-PACKA-VIDEO', { origin: 'tested', mode: 'after' }, 'test')
  check('a pack\'s own text: told alone, whatever mode it came with; the other pack of the family is told nothing', rules.wordingFor('video.rules', packA) === '- MARK-PACKA-VIDEO' && rules.wordingFor('video.rules', packB) === '', [rules.wordingFor('video.rules', packA), rules.wordingFor('video.rules', packB)])
  check('levels: the shared one and the family archive, not told; the pack told', JSON.stringify(rules.wordingLevels('video.rules', packA).map((l) => [l.level, l.told, !!l.archive])) === JSON.stringify([['shared', false, true], ['family', false, true], ['pack', true, false]]), rules.wordingLevels('video.rules', packA))
  packs.writeText(packA, 'video.rules', '- MARK-PACKA-VIDEO', { origin: 'tested', mode: 'in place' }, 'test')
  check('a pack\'s version in place: its own alone', rules.wordingFor('video.rules', packA) === '- MARK-PACKA-VIDEO' && JSON.stringify(rules.wordingLevels('video.rules', packA).map((l) => l.told)) === '[false,false,true]')
  packs.clearText(packA, 'video.rules', 'test')
  packs.writeFamilyText('family-one', 'video.rules', '- MARK-FAMONE-VIDEO', 'after', 'test')
  let threw = ''
  try {
    packs.writeFamilyText('family-one', 'video.line', '- MARK-NO', 'after', 'test')
  } catch (e) {
    threw = (e as Error).message
  }
  check('a block that is not worded for a model has no family level', !!threw && !packsFile().includes('MARK-NO'), threw)
  threw = ''
  try {
    packs.writeFamilyText('family-one', 'video.default', '- MARK-NO', undefined, 'test')
  } catch (e) {
    threw = (e as Error).message
  }
  check('a family\'s text without its mode is refused, and nothing is written', !!threw && !packsFile().includes('MARK-NO'), threw)

  // ---- 3. @when at the family and pack levels; the caption part
  rules.setRule('caption.extra', '- MARK-SHARED-EXTRA', 'test')
  packs.writeFamilyText('picture-family', 'caption.extra', '@when with-video\n- MARK-FAMPIC-VIDEO-ONLY', 'after', 'test')
  packs.writeText(picturePack, 'caption.extra', '- MARK-PACKPIC-ALWAYS\n@when with-video\n- MARK-PACKPIC-VIDEO-ONLY', { origin: 'tested', mode: 'after' }, 'test')
  check('the picture pack is told its own text alone, its @when runs as written (no shared or family level)', rules.wordingFor('caption.extra', picturePack) === '- MARK-PACKPIC-ALWAYS\n@when with-video\n- MARK-PACKPIC-VIDEO-ONLY', rules.wordingFor('caption.extra', picturePack))
  check('the view of the block lists the pack with its own text', (rules.getRule('caption.extra').packs ?? []).some((p) => p.id === picturePack))

  // the tags and the styles: alpha (tag tone-a, wf-b of family one), beta (tag tone-b, wf-c of family two)
  rulesets.saveTag({ name: 'tone-a', about: 'A made-up kind of story.', kind: 'always-on' }, 'test')
  rulesets.saveTag({ name: 'tone-b', about: 'Another made-up kind of story.', kind: 'always-on' }, 'test')
  rulesets.saveTag({ name: 'tone-x', about: 'A third made-up kind.', kind: 'always-on' }, 'test')
  rulesets.createRuleset(['tone-a'], 'a', 'test')
  rulesets.createRuleset(['tone-b'], 'b', 'test')
  rulesets.createRuleset(['tone-a', 'tone-x'], 'ax', 'test')
  rulesets.writePart(['tone-a'], 'director', '- MARK-DIR-A', undefined, 'test')
  rulesets.writePart(['tone-a', 'tone-x'], 'director', '- MARK-DIR-AX', true, 'test')
  // rule isolation: a caption part is told only as worded for the picture pack; the general text is archive
  rulesets.writePart(['tone-a'], 'caption', '- MARK-CAP-A-GENERAL', undefined, 'test')
  rulesets.writePart(['tone-a'], 'caption', '- MARK-CAP-A', undefined, 'test', '', picturePack)
  rulesets.writePart(['tone-b'], 'caption', '- MARK-CAP-B-GENERAL', undefined, 'test')
  rulesets.writePart(['tone-b'], 'caption', '- MARK-CAP-B-FAMILY', undefined, 'test', '', 'family:picture-family')
  rulesets.writePart(['tone-a'], 'video', '- MARK-VID-A-GENERAL', undefined, 'test')
  rulesets.writePart(['tone-a'], 'video', '- MARK-VID-A-FAMILY', undefined, 'test', '', 'family:family-one')
  rulesets.saveTag({ name: 'rainy', about: 'When it rains.', kind: 'conditional', when: 'it rains in the scene' }, 'test')
  rulesets.createRuleset(['rainy'], 'r', 'test')
  threw = ''
  try {
    rulesets.writePart(['rainy'], 'director', '- MARK-NO', undefined, 'test')
  } catch (e) {
    threw = (e as Error).message
  }
  check('the director part is refused in a ruleset of a conditional tag', /never be read/.test(threw), threw)
  threw = ''
  try {
    rulesets.writePart(['tone-a'], 'writer', '- MARK-NO', undefined, 'test', '', 'family:family-one')
  } catch (e) {
    threw = (e as Error).message
  }
  check('only the video and caption parts are worded for a model', /Only the video part and the caption part/.test(threw), threw)
  check('a ruleset\'s caption part for a family is kept by the family\'s key', rulesets.library().rulesets.find((r) => r.tags.join() === 'tone-b')?.captionFor?.['family:picture-family']?.text === '- MARK-CAP-B-FAMILY')
  styles.put({ id: 'alpha', name: 'Alpha', about: 'A made-up style.', tag: 'tone-a', video: { workflow: 'wf-b' } }, 'test')
  styles.put({ id: 'beta', name: 'Beta', about: 'Another made-up style.', tag: 'tone-b', video: { workflow: 'wf-c' } }, 'test')

  // ---- 4. two styles at once, each told its own
  const idle = async (chatId: string): Promise<Chat> => {
    for (let i = 0; i < 2400; i++) {
      await new Promise((r) => setTimeout(r, 50))
      const chat = await store.getChat(chatId)
      if (!chat) throw new Error('the chat is gone')
      const busy =
        chat.establishing ||
        chat.messages.some((m) =>
          m.swipes.some((s) => s.status === 'writing' || s.status === 'directing' || notify.isWorking(s.id) || ['queued', 'running'].includes(s.image?.status ?? '') || ['queued', 'running'].includes(s.image?.video?.status ?? ''))
        )
      if (!busy && Date.now() - lastAsked > 1500) return chat
    }
    throw new Error('the chat was still busy after two minutes')
  }
  const lastReply = (chat: Chat): { id: string; swipe: Swipe } => {
    const m = [...chat.messages].reverse().find((x) => x.role === 'assistant')!
    return { id: m.id, swipe: m.swipes[m.sel] }
  }
  const card = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life', scenario: 'A kitchen at noon.', firstMessage: 'A red apple lies on the table.' })
  const chatA = await pipeline.createChat(card.id, 'alpha')
  const chatB = await pipeline.createChat(card.id, 'beta')
  await idle(chatA.id)
  await idle(chatB.id)
  let since = calls.length
  await Promise.all([pipeline.send(chatA.id, 'Roll the apple.', { kind: 'video' }), pipeline.send(chatB.id, 'Roll the apple.', { kind: 'video' })])
  const [a1, b1] = await Promise.all([idle(chatA.id), idle(chatB.id)])
  let turn = calls.slice(since)
  const of = (job: string, has: string): TextCall[] => turn.filter((c) => c.job === job && c.system.includes(has))
  const captions = turn.filter((c) => c.job === 'caption')
  const capA = of('caption', 'MARK-CAP-A')
  const capB = of('caption', 'MARK-CAP-B')
  check('two turns at once: two captions, one told the alpha style\'s caption part worded for the picture pack, the other no caption part', captions.length === 2 && capA.length === 1 && capB.length === 0 && !capA[0].system.includes('MARK-CAP-A-GENERAL'), captions.map((c) => c.system.match(/MARK-[A-Z-]+/g)))
  check('beta\'s caption is told neither its ruleset\'s general caption part nor the family\'s (archive)', captions.every((c) => !c.system.includes('MARK-CAP-B')))
  check('the caption blocks are the pack\'s text alone: on a video turn both its runs are in, nothing shared or of the family', captions.every((c) => ['MARK-PACKPIC-ALWAYS', 'MARK-PACKPIC-VIDEO-ONLY'].every((m) => c.system.includes(m)) && !c.system.includes('MARK-SHARED-EXTRA') && !c.system.includes('MARK-FAMPIC-VIDEO-ONLY')), captions.map((c) => c.system.match(/MARK-[A-Z-]+/g)))
  check('the caption part comes after the caption blocks', !!capA[0] && capA[0].system.indexOf('MARK-CAP-A') > capA[0].system.indexOf('MARK-PACKPIC-VIDEO-ONLY'))
  const dirs = turn.filter((c) => c.job === 'director')
  check('alpha\'s director is told its director part, beta\'s is not', dirs.length === 2 && dirs.filter((c) => c.system.includes('MARK-DIR-A')).length === 1 && !dirs.some((c) => c.system.includes('MARK-DIR-AX')), dirs.map((c) => c.system.match(/MARK-[A-Z-]+/g)))
  const motions = turn.filter((c) => c.job === 'motion')
  const motA = motions.find((c) => c.system.includes('MARK-VID-A'))
  const motB = motions.find((c) => !c.system.includes('MARK-VID-A'))
  check('alpha\'s motion prompt (wf-b, family one): neither the family\'s text nor a video part not worded for its pack (rule isolation)', motions.length === 2 && !motA && motions.every((c) => !c.system.includes('MARK-FAMONE-VIDEO')), motions.map((c) => c.system.match(/MARK-[A-Z-]+/g)))
  check('beta\'s motion prompt (wf-c, family two): neither', !!motB && !motB.system.includes('MARK-FAMONE') && !motB.system.includes('MARK-VID'))
  check('the writer is told no family or pack level, nor any style\'s caption, director or video part', turn.filter((c) => c.job === 'writer').length === 2 && turn.filter((c) => c.job === 'writer').every((c) => !/MARK-/.test(c.all)))
  check('the turns were made with their styles\' video workflows', lastReply(a1).swipe.image?.video?.workflow === 'wf-b' && lastReply(b1).swipe.image?.video?.workflow === 'wf-c', [lastReply(a1).swipe.image?.video?.workflow, lastReply(b1).swipe.image?.video?.workflow])

  // a picture turn: the runs for a video are left out, at the family and at the pack level alike
  since = calls.length
  await pipeline.send(chatB.id, 'Look at the cup.', { kind: 'image' })
  const b2 = await idle(chatB.id)
  turn = calls.slice(since)
  const capText = turn.find((c) => c.job === 'caption')?.system ?? ''
  check('on a picture turn: the pack\'s line for every turn, not its run for a video, nothing shared', !capText.includes('MARK-SHARED-EXTRA') && capText.includes('MARK-PACKPIC-ALWAYS') && !capText.includes('MARK-FAMPIC-VIDEO-ONLY') && !capText.includes('MARK-PACKPIC-VIDEO-ONLY'), capText.match(/MARK-[A-Z-]+/g))
  // the caption part as worded for the pack, over the family's
  rulesets.writePart(['tone-b'], 'caption', '- MARK-CAP-B-PACK', undefined, 'test', '', picturePack)
  since = calls.length
  await pipeline.send(chatB.id, 'And the table.', { kind: 'image' })
  await idle(chatB.id)
  turn = calls.slice(since)
  const capPack = turn.find((c) => c.job === 'caption')?.system ?? ''
  check('the caption part worded for the pack stands for the family\'s and the general text', capPack.includes('MARK-CAP-B-PACK') && !capPack.includes('MARK-CAP-B-FAMILY') && !capPack.includes('MARK-CAP-B-GENERAL'), capPack.match(/MARK-[A-Z-]+/g))
  // the director part with replace: a chat with tone-x too
  await pipeline.setTags(chatA.id, ['tone-x'])
  since = calls.length
  await pipeline.send(chatA.id, 'Roll it back.', { kind: 'image' })
  await idle(chatA.id)
  turn = calls.slice(since)
  const dirX = turn.find((c) => c.job === 'director')?.system ?? ''
  check('a director part marked replace stands in place of the less specific one', dirX.includes('MARK-DIR-AX') && !dirX.includes('MARK-DIR-A\n') && !/MARK-DIR-A(?!X)/.test(dirX), dirX.match(/MARK-[A-Z-]+/g))
  await pipeline.setTags(chatA.id, null)

  // ---- 5. style_rules, level by level
  const ra = await styleRules('alpha', { texts: true })
  const step = (s: string): { level: string; of: string; key?: string; mode: string; told: boolean; text?: string }[] => ra.steps.find((x) => x.step === s)!.texts
  check('style_rules names the style\'s packs and families', ra.video.pack === packB && ra.video.family === 'family-one' && ra.picture.pack === picturePack && ra.picture.family === 'picture-family', [ra.video, ra.picture])
  check(
    'the motion step: video.rules shared and family and the style\'s video part for the family listed as archive, none told (the pack has no text of its own)',
    JSON.stringify(step('motion_prompt').map((t) => [t.level, t.of, t.told])) ===
      JSON.stringify([
        ['shared', 'video.rules', false],
        ['family', 'video.rules', false],
        ['shared', 'video.default', false],
        ['style', '{tone-a}.video', false]
      ]) && step('motion_prompt').filter((t) => (t as { archive?: boolean }).archive).length >= 3,
    step('motion_prompt').map((t) => [t.level, t.of, t.key ?? '', t.mode, t.told, (t as { archive?: boolean }).archive])
  )
  check('the caption step: four caption blocks, the family\'s and the pack\'s caption.extra, and the style\'s caption part', step('caption').filter((t) => t.of === 'caption.extra').map((t) => t.level).join() === 'shared,family,pack' && step('caption').some((t) => t.level === 'style' && t.text === '- MARK-CAP-A'), step('caption').map((t) => [t.level, t.of]))
  check('the writer, the director and the line pick: no family or pack level', ['writer', 'director', 'line'].every((s) => step(s).every((t) => t.level === 'shared' || t.level === 'style' || t.level === 'tags')))
  const withX = await styleRules('alpha', { step: 'director', tags: ['tone-x'], texts: true })
  check('with a tag of the moment: the replacing ruleset is told, the style\'s own is not', JSON.stringify(withX.steps[0].texts.filter((t) => t.level !== 'shared').map((t) => [t.level, t.told])) === JSON.stringify([['style', false], ['style', true]]), withX.steps[0].texts)
  threw = ''
  try {
    await styleRules('alpha', { step: 'nowhere' })
  } catch (e) {
    threw = (e as Error).message
  }
  check('a step that is not one is refused, naming the steps', /not a step/.test(threw) && /motion_prompt/.test(threw), threw)

  // ---- 6. the lab's tools
  const run = {
    id: 'test-run',
    dir: join(data!, 'lab-run'),
    config: { ...(await loadConfig()), maxRenders: 50, trialAskMinutes: 100 },
    model: 'test',
    signal: new AbortController().signal,
    images: new Map(),
    renders: 0,
    seesImages: true,
    attach: (shown: string[]) => ({ shown, left: [], room: 5, limit: 5 }),
    confirm: async () => ''
  } as unknown as Run
  mkdirSync(run.dir, { recursive: true })
  const call = async (name: string, args: Record<string, unknown>, approved = false): Promise<Record<string, any>> => {
    try {
      return (await callTool(name, JSON.stringify(args), run, approved)) as Record<string, any>
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  const err = (r: Record<string, any>): string => String(r.threw ?? r.error ?? '')
  let r = await call('style_list', {})
  const listed = (r.styles ?? []) as Record<string, any>[]
  check('style_list: every style with its packs and families and its chats', listed.length === 3 && listed.find((s) => s.style === 'alpha')?.video?.family === 'family-one' && listed.find((s) => s.style === 'beta')?.video?.pack === packC && listed.find((s) => s.style === 'alpha')?.chatsThatNameIt === 1, err(r) || listed)
  r = await call('style_rules', { step: 'caption' })
  check('style_rules without its style is refused in words', /did not arrive/.test(err(r)), r)
  r = await call('style_rules', { style: 'beta', step: 'caption' })
  check('style_rules: one step, with the levels named', !err(r) && r.steps?.length === 1 && !!r.levels?.family, err(r) || r)
  r = await call('style_write', { style: 'default', image: { steps: 9 }, reason: 'a check' })
  check('style_write refuses picture values for the default style, in the words of styles.put', /made with what Settings has/.test(err(r)), r)
  r = await call('style_write', { style: 'alpha', reason: 'a check' })
  check('style_write with nothing to change is refused, and writes nothing', /NOTHING WAS WRITTEN/.test(err(r)))
  r = await call('set_video', { style: 'default', slot: 'standard', seconds: 6 })
  check('set_video says it changes the default style and names style_write for another', /default style/.test(String(r.inSettings ?? '')) && /style_write/.test(String(r.inSettings ?? '')) && /alpha/.test(String(r.inSettings ?? '')), err(r) || r.inSettings)
  r = await call('family_write', { family: 'family-one', block: 'video.default', mode: 'after', reason: 'a check' })
  check('family_write without its text is refused in words, and writes nothing', /NOTHING WAS WRITTEN/.test(err(r)) && !packs.familyNamed('family-one')?.wording['video.default'], r)
  r = await call('family_write', { family: 'picture-family', block: 'caption.extra', text: '@when nonsense-that-is-no-fact\n- MARK-NO', mode: 'after', reason: 'a check' })
  check('family_write refuses @ lines that cannot be read', /NOTHING WAS WRITTEN/.test(err(r)) && !packsFile().includes('MARK-NO'), err(r))
  r = await call('family_write', { family: 'family-two', block: 'video.rules', text: '- MARK-FAMTWO-VIDEO', mode: 'after', reason: 'a check' })
  check('family_write is refused (rule isolation: families are retired), and writes nothing', /NOTHING WAS WRITTEN/.test(err(r)) && !packsFile().includes('MARK-FAMTWO-VIDEO'), err(r) || r)
  r = await call('pack_write', { pack: picturePack, block: 'caption.rules', text: '- MARK-PACKPIC-RULES', origin: 'tested', reason: 'a check' })
  check('pack_write of a picture pack\'s text without its proof is refused (rule isolation), and writes nothing', /NOTHING WAS WRITTEN/.test(err(r)) && !packsFile().includes('MARK-PACKPIC-RULES'), err(r) || r)
  r = await call('packs', {})
  check('packs lists the families with their archived texts, told to no turn', ((r.families ?? []) as Record<string, any>[]).some((f) => f.family === 'family-one' && /no turn/.test(String(f.archivedText?.['video.rules']))), err(r) || r.families)
  r = await call('pack_read', { pack: packB })
  check('pack_read names its family as a label whose texts are archive, and no ruleset part worded for the family', /rules_archive/.test(String(r.family)) && !r.familyWording && !(Array.isArray(r.rulesetsWordedForIt) && r.rulesetsWordedForIt.some((x: string) => /family/.test(x))), err(r) || r)
  r = await call('ruleset_write', { tags: ['tone-a'], part: 'caption', text: '- MARK-NO', pack: packA, reason: 'a check' })
  check('ruleset_write refuses a video pack for the caption part', /video pack/.test(err(r)), r)
  r = await call('ruleset_write', { tags: ['tone-a'], part: 'video', text: '- MARK-NO', pack: 'family:nowhere', reason: 'a check' })
  check('ruleset_write refuses a family (rule isolation: families are retired)', /families are retired/.test(err(r)), r)

  // style_duplicate: a tag of its own and copies of the rulesets, told what the source is told
  r = await call('style_duplicate', { style: 'alpha', name: 'Alpha copy', reason: 'a check' })
  const copyTag = String(r.tag ?? '')
  check('style_duplicate makes a tag of its own and copies the rulesets of the source\'s tag, and says so', !err(r) && r.made === 'alpha-copy' && copyTag !== 'tone-a' && !!rulesets.library().tags.find((t) => t.name === copyTag) && (r.copied?.rulesets ?? []).length === 2, err(r) || r)
  check('the copied rulesets are the source\'s with the new tag in its place', rulesets.library().rulesets.some((x) => x.tags.join() === [copyTag, 'tone-x'].sort().join() && x.parts.director?.replace) && rulesets.library().rulesets.find((x) => x.tags.join() === copyTag)?.videoFor?.['family:family-one']?.text === '- MARK-VID-A-FAMILY')
  const sameTold = async (step: string): Promise<boolean> => {
    const flat = async (id: string): Promise<string> => JSON.stringify((await styleRules(id, { step, texts: true })).steps[0].texts.map((t) => [t.level, t.mode, t.told, t.text, t.key ?? '']))
    return (await flat('alpha')) === (await flat('alpha-copy'))
  }
  check('style_rules of the copy and of its source are the same, step by step', (await Promise.all(['writer', 'director', 'caption', 'motion_prompt', 'line'].map(sameTold))).every(Boolean))
  const chatCopy = await pipeline.createChat(card.id, 'alpha-copy')
  await idle(chatCopy.id)
  since = calls.length
  await pipeline.send(chatCopy.id, 'Roll the apple.', { kind: 'video' })
  await idle(chatCopy.id)
  const copyTurn = calls.slice(since)
  since = calls.length
  await pipeline.send(chatA.id, 'Roll the apple.', { kind: 'video' })
  await idle(chatA.id)
  const sourceTurn = calls.slice(since)
  const told = (cs: TextCall[], job: string, tag?: string): string => {
    const text = cs.find((c) => c.job === job)?.system ?? ''
    return tag ? text.split(tag).join('tone-a') : text
  }
  for (const job of ['caption', 'director', 'motion', 'writer'])
    check(`a turn in the copy: the ${job} is told what a turn in the source is told, but for the name of its tag`, !!told(sourceTurn, job) && told(copyTurn, job, copyTag) === told(sourceTurn, job), [told(copyTurn, job, copyTag).length, told(sourceTurn, job).length])
  check('and its motion prompt, as its source\'s, is told neither the family\'s text nor the copied video part worded for the family (archive)', !!copyTurn.find((c) => c.job === 'motion') && !(copyTurn.find((c) => c.job === 'motion')?.system ?? '').includes('MARK-VID-A-FAMILY') && !(copyTurn.find((c) => c.job === 'motion')?.system ?? '').includes('MARK-FAMONE-VIDEO'))

  // style_remove asks the owner, with the counts
  r = await call('style_remove', { style: 'alpha-copy', reason: 'a check' })
  check('style_remove does not run without the owner\'s yes', /only after they have said yes/.test(err(r)) && !!styles.get('alpha-copy'))
  const asked = await approvalNeeded('style_remove', JSON.stringify({ style: 'alpha-copy', reason: 'a check' }), run)
  check('the question says how many chats and cards name it', 'question' in asked && /1 chat and 0 character cards/.test(asked.question), asked)
  const askedDefault = await approvalNeeded('style_remove', JSON.stringify({ style: 'default', reason: 'a check' }), run)
  check('the default style is not put to the owner at all', 'error' in askedDefault && /cannot be removed/.test(askedDefault.error))
  r = await call('style_remove', { style: 'alpha-copy', reason: 'a check' }, true)
  check('with the yes it is removed, its tag and rulesets stay', r.removed === 'alpha-copy' && !styles.get('alpha-copy') && rulesets.library().rulesets.some((x) => x.tags.includes(copyTag)), err(r) || r)

  // ---- 7. a trial at each level, and trial_adopt
  const baseA = { chat: chatA.id, message: lastReply(a1).id }
  const trialCalls = async (args: Record<string, unknown>): Promise<{ r: Record<string, any>; made: TextCall[] }> => {
    const at = calls.length
    const out = await call('trial', { repeats: 1, seed: 100, rating: 'public', ...args })
    return { r: out, made: calls.slice(at) }
  }
  let t = await trialCalls({ changes: [{ name: 'fam', what: 'rule:video.rules@family:family-one', text: '- MARK-TRIAL-FAMILY' }], base: baseA, make: 'motion_prompt' })
  let jobs = t.made.filter((c) => c.job === 'motion')
  check('a trial of a family\'s text is refused before anything is made (rule isolation)', !!err(t.r) && !jobs.length, err(t.r))
  check('nothing live changed', packs.familyNamed('family-one')?.wording['video.rules']?.text === '- MARK-FAMONE-VIDEO')
  // the same at the level a model is told: its pack's own text, adopted with the trial as its proof
  t = await trialCalls({ changes: [{ name: 'own-b', what: `rule:video.rules@${packB}`, text: '- MARK-TRIAL-PACKB' }], base: baseA, make: 'motion_prompt' })
  jobs = t.made.filter((c) => c.job === 'motion')
  check('a trial of a video pack\'s own text: the variant\'s motion prompt is told it, the baseline\'s is not', !err(t.r) && jobs.length === 2 && jobs.filter((c) => c.system.includes('MARK-TRIAL-PACKB')).length === 1, err(t.r) || jobs.map((c) => c.system.match(/MARK-[A-Z-]+/g)))
  r = await call('trial_adopt', { trial: t.r.trial, variant: 'own-b', reason: 'a check' })
  check('trial_adopt writes it through pack_write with the trial as its proof', r.changes?.[0]?.outcome === 'adopted' && r.changes?.[0]?.by === 'pack_write' && new RegExp(String(t.r.trial)).test(String(r.changes?.[0]?.proof)) && packs.get(packB).wording['video.rules']?.text === '- MARK-TRIAL-PACKB' && packs.get(packB).wording['video.rules']?.origin === 'tested', err(r) || r.changes)
  r = await call('trial_adopt', { trial: t.r.trial, variant: 'own-b', reason: 'a check' })
  check('adopted again: already in force', r.changes?.[0]?.outcome === 'already in force', r.changes)

  const baseB = { chat: chatB.id, message: lastReply(b2).id }
  t = await trialCalls({ changes: [{ name: 'own', what: `rule:caption.extra@${picturePack}`, find: 'MARK-PACKPIC-ALWAYS', put: 'MARK-TRIAL-PACK' }], base: baseB, make: 'caption' })
  jobs = t.made.filter((c) => c.job === 'caption')
  check('a trial of a pack\'s version: one caption told it', !err(t.r) && jobs.length === 2 && jobs.filter((c) => c.system.includes('MARK-TRIAL-PACK')).length === 1, err(t.r) || jobs.map((c) => c.system.match(/MARK-[A-Z-]+/g)))
  r = await call('trial_adopt', { trial: t.r.trial, variant: 'own', reason: 'a check' })
  check('trial_adopt writes a pack\'s version through pack_write, as tested', r.changes?.[0]?.by === 'pack_write' && packs.get(picturePack).wording['caption.extra']?.text.includes('MARK-TRIAL-PACK') && packs.get(picturePack).wording['caption.extra']?.origin === 'tested', err(r) || r.changes)

  rulesets.clearPart(['tone-b'], 'caption', 'test', picturePack)
  t = await trialCalls({ changes: [{ name: 'part2', what: 'ruleset:tone-b.caption@family:picture-family', text: '- MARK-TRIAL-CAPFAM' }], base: baseB, make: 'caption' })
  jobs = t.made.filter((c) => c.job === 'caption')
  check('a trial of a caption part worded for a family is refused before anything is made (rule isolation)', !!err(t.r) && !t.made.length, err(t.r))
  t = await trialCalls({ changes: [{ name: 'part2', what: `ruleset:tone-b.caption@${picturePack}`, text: '- MARK-TRIAL-CAPPACK' }], base: baseB, make: 'caption' })
  jobs = t.made.filter((c) => c.job === 'caption')
  check('a trial of a caption part worded for the picture pack: the variant is told the trial\'s text', !err(t.r) && jobs.filter((c) => c.system.includes('MARK-TRIAL-CAPPACK')).length === 1, err(t.r) || jobs.map((c) => c.system.match(/MARK-[A-Z-]+/g)))
  r = await call('trial_adopt', { trial: t.r.trial, variant: 'part2', reason: 'a check' })
  check('trial_adopt writes a caption part for the pack through ruleset_write', r.changes?.[0]?.by === 'ruleset_write' && rulesets.library().rulesets.find((x) => x.tags.join() === 'tone-b')?.captionFor?.[picturePack]?.text === '- MARK-TRIAL-CAPPACK', err(r) || r.changes)

  t = await trialCalls({ changes: [{ name: 'dir', what: 'ruleset:tone-a.director', text: '- MARK-TRIAL-DIR' }], base: baseA, make: 'direction' })
  jobs = t.made.filter((c) => c.job === 'director')
  check('a trial of the style\'s director part: one direction told it', !err(t.r) && jobs.length === 2 && jobs.filter((c) => c.system.includes('MARK-TRIAL-DIR')).length === 1, err(t.r) || jobs.map((c) => c.system.match(/MARK-[A-Z-]+/g)))
  r = await call('trial_adopt', { trial: t.r.trial, variant: 'dir', reason: 'a check' })
  check('trial_adopt writes the director part', r.changes?.[0]?.outcome === 'adopted' && rulesets.library().rulesets.find((x) => x.tags.join() === 'tone-a')?.parts.director?.text === '- MARK-TRIAL-DIR', err(r) || r.changes)
  t = await trialCalls({ changes: [{ name: 'bad', what: 'rule:caption.extra@family:family-one', text: '- MARK-NO' }], base: baseB, make: 'caption' })
  check('a trial of a family of the wrong kind is refused before anything is made', !!err(t.r) && !t.made.length, err(t.r))

  // ---- 8. styles:rules through the audit API: no text that is not rated
  const base = async (name: string, ...args: unknown[]): Promise<unknown> => {
    if (name === 'styles:rules') return styleRules(args[0], { step: args[1], texts: true })
    throw new Error(`the test has no ${name}`)
  }
  const seen = await audit.call('styles:rules', ['alpha'], 0, base)
  const flat = JSON.stringify(seen.result)
  const steps = ((seen.result as Record<string, any>)?.steps ?? []) as Record<string, any>[]
  check('styles:rules through the gate: no wording that is not rated', !flat.includes('MARK-') && seen.screen.withheld.unrated > 0, { unrated: seen.screen.withheld.unrated })
  check('and its ids, steps, levels and numbers as they are', steps.length === 5 && steps.every((s) => typeof s.step === 'string') && steps.flatMap((s) => s.texts as Record<string, any>[]).every((x) => typeof x.characters === 'number' && typeof x.told === 'boolean') && steps.flatMap((s) => s.texts as Record<string, any>[]).some((x) => x.level === 'family'), steps.map((s) => s.step))

  console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nall ${passed} passed`)
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
