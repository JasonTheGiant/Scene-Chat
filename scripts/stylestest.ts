/**
 * A check of styles, slice 1 (docs/styles.md): a chat carries a style. On a scratch data folder with
 * made-up text models and a made-up ComfyUI, with made-up, harmless chats.
 * What it is for: the default style is always there and cannot be removed; which style a chat is in
 * (its own, its character's default, the app's, the default) and that a style that is not there is
 * passed over; a new chat is given its style; a second style with another picture model and another
 * video workflow makes its own chat's pictures and videos with them while a chat in the default style
 * beside it, at the same time, is made as before; a style's tag; a turn keeps its style, and what is
 * made again of it is made in it; a fork keeps the chat's style; settings.json never gets a style's
 * values; a trial's settings win inside a style; the lab's single shots and trials make a chat's turns
 * in its style, and trial_adopt writes into the style of its base; a styles file edited by hand is read
 * cleaned; an unrated name is kept in the -private twin; a removed style leaves its chats working; a style
 * that names a picture workflow (slice 2) is made with it and its own values, beside a chat in the
 * default style, with settings.json untouched. The default style's pictures are made with a made-up
 * picture workflow (scripts/picturefixtures.ts).
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/stylestest.ts
 */
import { createServer, type Server } from 'node:http'
import { adoptPictureFixtures, fixtureComfy } from './picturefixtures'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
const textCalls: string[] = []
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
        UNETLoader: { unet_name: [['model-a.safetensors', 'model-b.safetensors', 'model-c.safetensors'], {}] },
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
    textCalls.push(body)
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
/** The model file of a graph's UNETLoader. */
const unetOf = (g: Graph): string => String(Object.values(g).find((n) => n.class_type === 'UNETLoader')?.inputs?.unet_name ?? '')
const isVideo = (g: Graph): boolean => Object.values(g).some((n) => n.class_type === 'SaveVideo')

async function main(): Promise<void> {
  const comfyPort = await listen(comfy)
  const modelPort = await listen(model)
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  const store = await import('../src/server/store')
  const videos = await import('../src/server/video')
  const pipeline = await import('../src/server/pipeline')
  const notify = await import('../src/server/notify')
  const rulesets = await import('../src/server/rulesets')
  const styles = await import('../src/server/styles')
  const { withStyle, styleNow } = await import('../src/server/stylescope')
  const { withTrialInputs } = await import('../src/server/trialinputs')
  const { DEFAULT_STYLE } = await import('../src/shared/styles')
  const { callTool } = await import('../src/lab/tools')
  const { loadConfig } = await import('../src/lab/config')
  type Run = import('../src/lab/tools').Run

  // ---- the app as a scratch library has it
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
  await videos.adoptVideoWorkflow({ name: 'wf-a', description: 'test', graph: videoGraph('video-a.safetensors') })
  await videos.adoptVideoWorkflow({ name: 'wf-b', description: 'test', graph: videoGraph('video-b.safetensors') })
  const vbase = videos.cleanVideoSettings((await store.getSettings()).video)
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'wf-a', seconds: 5, fps: 24 }), parts: 1, highLength: 2 }) })
  const settingsFile = join(store.libraryDir(), 'settings.json')

  const idle = async (chatId: string): Promise<Chat> => {
    for (let i = 0; i < 2400; i++) {
      await new Promise((r) => setTimeout(r, 50))
      const chat = await store.getChat(chatId)
      if (!chat) throw new Error('the chat is gone')
      const busy =
        chat.establishing ||
        chat.messages.some((m) =>
          m.swipes.some(
            (s) =>
              s.status === 'writing' ||
              s.status === 'directing' ||
              notify.isWorking(s.id) ||
              ['queued', 'running'].includes(s.image?.status ?? '') ||
              ['queued', 'running'].includes(s.image?.video?.status ?? '')
          )
        )
      if (!busy && Date.now() - lastAsked > 1500) return chat
    }
    throw new Error('the chat was still busy after two minutes')
  }
  const lastReply = (chat: Chat): { id: string; swipe: Swipe } => {
    const m = [...chat.messages].reverse().find((x) => x.role === 'assistant')!
    return { id: m.id, swipe: m.swipes[m.sel] }
  }

  // ---- 1. the default style: made once, never removed
  check('a library with no styles file has the default style alone', styles.list().length === 1 && styles.list()[0].id === DEFAULT_STYLE && styles.list()[0].name === 'Default Public' && !styles.list()[0].image && !styles.list()[0].video && !styles.list()[0].tag, styles.list())
  const madeAtStart = styles.ensure('test')
  check('ensure writes it once, and says so (with the built-in Default Private)', JSON.stringify(madeAtStart) === '["the style default","the style default-private, marked private"]' && styles.ensure('test').length === 0, madeAtStart)
  // the rest of this test counts the styles it makes: the built-in private one is taken away (and is not made again)
  styles.remove('default-private', 'test', true)
  let threw = ''
  try {
    styles.remove('default', 'test')
  } catch (e) {
    threw = (e as Error).message
  }
  check('the default style cannot be removed', /cannot be removed/.test(threw) && styles.list().some((s) => s.id === 'default'), threw)
  threw = ''
  try {
    styles.put({ id: 'default', image: { unet: 'model-b.safetensors' } }, 'test')
  } catch (e) {
    threw = (e as Error).message
  }
  check('the default style takes no picture or video values', /made with what Settings has/.test(threw) && !styles.get('default')?.image, threw)
  const renamed = styles.put({ id: 'default', name: 'Plain' }, 'test')
  check('the default style can be renamed', renamed.name === 'Plain' && styles.list()[0].id === 'default')
  styles.put({ id: 'default', name: 'Default' }, 'test')

  // ---- a tag for a style, and a second and a third style
  rulesets.saveTag({ name: 'still', about: 'Quiet still pictures.', kind: 'always-on' }, 'test')
  rulesets.createRuleset(['still'], 'quiet pictures', 'test')
  rulesets.saveTag({ name: 'rainy', about: 'When it rains.', kind: 'conditional', when: 'it rains in the scene' }, 'test')
  threw = ''
  try {
    styles.put({ id: 'bad', name: 'Bad', tag: 'rainy' }, 'test')
  } catch (e) {
    threw = (e as Error).message
  }
  check('a conditional tag cannot be a style\'s tag', /not an always-on tag/.test(threw) && !styles.get('bad'), threw)
  const second = styles.put({ id: 'second', name: 'Second style', about: 'Made with the second models.', tag: 'still', image: { unet: 'model-b.safetensors', steps: 12 }, video: { workflow: 'wf-b' } }, 'test')
  styles.put({ id: 'third', name: 'Third style', about: 'A third one.' }, 'test')
  check('a style is made with its picture and video values', second.image?.unet === 'model-b.safetensors' && second.image?.steps === 12 && second.video?.workflow === 'wf-b' && second.tag === 'still', second)
  const copied = styles.duplicate('second', 'Second copy', 'test')
  check('a style is duplicated with everything it holds, under a new id', copied.id === 'second-copy' && copied.image?.unet === 'model-b.safetensors' && copied.video?.workflow === 'wf-b' && copied.tag === 'still', copied)
  styles.remove('second-copy', 'test')
  check('a style that is not the default one is removed', !styles.get('second-copy'))

  // ---- an unrated name: the -private twin holds it
  const safeFile = readFileSync(join(store.libraryDir(), 'styles.json'), 'utf8')
  const privateFile = existsSync(join(store.libraryDir(), 'styles-private.json')) ? readFileSync(join(store.libraryDir(), 'styles-private.json'), 'utf8') : ''
  check('the texts of a style that is not rated are in styles-private.json, and not in styles.json', !safeFile.includes('Second style') && privateFile.includes('Second style') && styles.get('second')?.name === 'Second style', { safeFile: safeFile.slice(0, 200) })

  // ---- 2. which style
  const S = { style: undefined as string | undefined }
  check('a chat\'s own style comes first', styles.styleFor({ style: 'second' }, { style: 'third' }, { style: 'third' }).id === 'second')
  check('a chat with none follows its character\'s default', styles.styleFor({}, { style: 'third' }, { style: 'second' }).id === 'third')
  check('a card with none follows the app\'s', styles.styleFor({}, {}, { style: 'second' }).id === 'second')
  check('nothing named: the default style', styles.styleFor({}, {}, S).id === 'default')
  check('an id that names no style falls through to the next', styles.styleFor({ style: 'gone' }, { style: 'gone-too' }, { style: 'third' }).id === 'third' && styles.styleFor({ style: 'gone' }, {}, { style: 'nope' }).id === 'default')

  // ---- 3. a new chat gets its style
  const plain = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life', scenario: 'A kitchen at noon.', firstMessage: 'A red apple lies on the table.' })
  const styledCard = await store.saveCharacter({ ...store.blankCharacter(), name: 'Bowl', scenario: 'A kitchen at noon.', firstMessage: 'A bowl of pears stands on the table.', style: 'third' })
  check('chatOfCard: a card with a default style gives the chat that style', (await pipeline.chatOfCard(styledCard.id, 'aaaaaaaaaaaaaaa1')).style === 'third')
  check('chatOfCard: a style given wins over the card\'s', (await pipeline.chatOfCard(styledCard.id, 'aaaaaaaaaaaaaaa2', 'second')).style === 'second')
  check('chatOfCard: a style given that is not there falls to the card\'s', (await pipeline.chatOfCard(styledCard.id, 'aaaaaaaaaaaaaaa3', 'gone')).style === 'third')
  check('chatOfCard: a card with none gives the default style', (await pipeline.chatOfCard(plain.id, 'aaaaaaaaaaaaaaa4')).style === 'default')
  await store.saveSettings({ style: 'third' })
  check('chatOfCard: a card with none gives the app\'s style', (await pipeline.chatOfCard(plain.id, 'aaaaaaaaaaaaaaa5')).style === 'third')
  await store.saveSettings({ style: undefined })
  check('the app\'s style is taken away again', (await store.getSettings()).style === undefined && !JSON.parse(readFileSync(settingsFile, 'utf8')).style)

  // the two chats of the rest: A in the default style, B in the second
  const chatA = await pipeline.createChat(plain.id)
  const chatB = await pipeline.createChat(plain.id, 'second')
  check('createChat writes the style picked into the chat', chatA.style === 'default' && chatB.style === 'second', [chatA.style, chatB.style])
  await idle(chatA.id)
  const openedB = await idle(chatB.id)
  check('the opening picture of a chat is made in its style, and kept with its style', openedB.messages[0].swipes[0].style === 'second' && openedB.messages[0].swipes[0].image?.unet === 'model-b.safetensors', openedB.messages[0].swipes[0].image?.unet)

  // the default tags of a new chat name the second style's tag: a chat in another style does not carry it
  await store.saveSettings({ chatTags: ['still'] })

  // ---- 4. both chats at once: each in its own style
  const settingsBefore = readFileSync(settingsFile)
  const since = graphs.length
  await Promise.all([pipeline.send(chatA.id, 'Roll the apple.', { kind: 'video' }), pipeline.send(chatB.id, 'Roll the apple.', { kind: 'video' })])
  const [a1, b1] = await Promise.all([idle(chatA.id), idle(chatB.id)])
  const ra = lastReply(a1).swipe
  const rb = lastReply(b1).swipe
  check('the chat in the second style: its picture is made with the second style\'s model', rb.image?.unet === 'model-b.safetensors', rb.image)
  check('and its video with the second style\'s workflow', rb.image?.video?.workflow === 'wf-b', rb.image?.video)
  check('the chat in the default style beside it, at the same time: as Settings has it', ra.image?.unet === 'model-a.safetensors' && ra.image?.video?.workflow === 'wf-a', { unet: ra.image?.unet, video: ra.image?.video?.workflow })
  const made = graphs.slice(since)
  check('ComfyUI was given one picture of each model and one video of each workflow', made.filter((g) => !isVideo(g) && unetOf(g) === 'model-a.safetensors').length === 1 && made.filter((g) => !isVideo(g) && unetOf(g) === 'model-b.safetensors').length === 1 && made.filter((g) => unetOf(g) === 'video-a.safetensors').length === 1 && made.filter((g) => unetOf(g) === 'video-b.safetensors').length === 1, made.map(unetOf))
  check('the second style\'s steps reached its picture, and not the other', made.some((g) => !isVideo(g) && unetOf(g) === 'model-b.safetensors' && JSON.stringify(g).includes('"steps":12')) && !made.some((g) => unetOf(g) === 'model-a.safetensors' && JSON.stringify(g).includes('"steps":12')), made.filter((g) => !isVideo(g)).map((g) => JSON.stringify(Object.values(g).find((n) => n.class_type === 'KSampler')?.inputs)))
  check('a turn keeps the style it was made in', rb.style === 'second' && ra.style === 'default', [ra.style, rb.style])
  check('the second style\'s tag is among the tags of its turn', (rb.tags ?? []).includes('still'), rb.tags)
  check('and not among the default-style chat\'s, though the default tags of Settings name it', !(ra.tags ?? []).includes('still'), ra.tags)
  const withoutHistory = (b: Buffer): string => JSON.stringify({ ...JSON.parse(b.toString('utf8')), openrouter: { ...JSON.parse(b.toString('utf8')).openrouter, modelHistory: undefined } })
  check('settings.json after the turns in both styles, which wrote the models used (store.touchModels: a save during a turn): nothing changed but their order', withoutHistory(settingsBefore) === withoutHistory(readFileSync(settingsFile)))
  // a turn records the models it used (store.touchModels, a write of the settings during a turn): once their order is settled, a turn in the second style leaves the file as it was
  const chatC = await pipeline.createChat(plain.id, 'second')
  await idle(chatC.id)
  await pipeline.send(chatC.id, 'Roll the apple.', { kind: 'video' })
  await idle(chatC.id)
  const settledBefore = readFileSync(settingsFile)
  await pipeline.send(chatC.id, 'Roll it back.', { kind: 'video' })
  const c2 = await idle(chatC.id)
  check('settings.json is byte for byte what it was before a turn in the second style', Buffer.compare(settledBefore, readFileSync(settingsFile)) === 0 && lastReply(c2).swipe.image?.video?.workflow === 'wf-b' && lastReply(c2).swipe.image?.unet === 'model-b.safetensors')
  check('no style id or style key went to a text model or into a graph', !textCalls.some((t) => /"style"\s*:/.test(t) || t.includes('Made with what Settings has')) && !graphs.some((g) => /"style"\s*:/.test(JSON.stringify(g))))

  // ---- settings inside a style: read with its values, written without them
  const inB = await withStyle(styles.need('second'), () => store.getSettings())
  check('inside the second style the settings read have its values', inB.comfy.unet === 'model-b.safetensors' && inB.comfy.steps === 12 && inB.video.workflow === 'wf-b')
  const saved = await store.savedSettings()
  check('the saved settings are not touched by it', saved.comfy.unet === 'model-a.safetensors' && saved.video.workflow === 'wf-a' && (await store.getSettings()) === saved)
  await withStyle(styles.need('second'), async () => {
    const s = await store.getSettings()
    await store.saveSettings({ openrouter: { ...s.openrouter, modelHistory: ['fake/caption', 'fake/writer', 'fake/director'] } })
  })
  const onDisk = JSON.parse(readFileSync(settingsFile, 'utf8')) as { comfy: { unet: string; steps: number }; video: { workflow: string }; openrouter: { modelHistory: string[] } }
  check('a setting saved inside a style is written without the style\'s values', onDisk.openrouter.modelHistory[0] === 'fake/caption' && onDisk.comfy.unet === 'model-a.safetensors' && onDisk.comfy.steps !== 12 && onDisk.video.workflow === 'wf-a', { unet: onDisk.comfy.unet, workflow: onDisk.video.workflow })
  await withStyle(styles.need('second'), () => store.touchModels('fake/director'))
  check('the record of models used, written inside a style, likewise', JSON.parse(readFileSync(settingsFile, 'utf8')).comfy.unet === 'model-a.safetensors')
  const trialWins = await withStyle(styles.need('second'), () => withTrialInputs({ label: 'test', settings: { comfy: { unet: 'model-c.safetensors' } } }, () => store.getSettings()))
  check('a trial\'s settings win inside a style, and the style holds for the rest', trialWins.comfy.unet === 'model-c.safetensors' && trialWins.comfy.steps === 12 && trialWins.video.workflow === 'wf-b', { unet: trialWins.comfy.unet, steps: trialWins.comfy.steps })
  check('a style is in force only inside its turn', styleNow() === undefined)

  // ---- 5. a fork keeps the style
  const fork = await pipeline.forkChat(chatB.id, lastReply(b1).id)
  check('a fork keeps the chat\'s style', fork.style === 'second', fork.style)

  // ---- 6. the lab on the chat in the second style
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
  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, any>> => {
    try {
      return (await callTool(name, JSON.stringify(args), run)) as Record<string, any>
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  const err = (r: Record<string, any>): string => String(r.threw ?? r.error ?? '')
  let mark = graphs.length
  let r = await call('chat_replay', { chat: chatB.id, message: lastReply(b1).id, seed: 7, rating: 'public' })
  check('a single shot on a turn of the second style renders with its model', !err(r) && graphs.slice(mark).length === 1 && unetOf(graphs[mark]) === 'model-b.safetensors', err(r) || graphs.slice(mark).map(unetOf))
  mark = graphs.length
  r = await call('trial', { changes: [{ name: 'model', what: 'unet', to: 'model-c.safetensors' }], base: { chat: chatB.id, message: lastReply(b1).id }, make: 'picture', repeats: 1, seed: 100, rating: 'public' })
  const trialB = String(r.trial ?? '')
  const trialUnets = graphs.slice(mark).map(unetOf).sort()
  check('a trial on a turn of the second style: its baseline with the style\'s model, its variant with the one tried', !err(r) && JSON.stringify(trialUnets) === '["model-b.safetensors","model-c.safetensors"]', err(r) || trialUnets)
  r = await call('trial_adopt', { trial: trialB, variant: 'model', reason: 'a check' })
  const adopted = (r.changes ?? [])[0] ?? {}
  check('trial_adopt writes a picture value into the style of its base, and says so', adopted.outcome === 'adopted' && /the style Second style/.test(String(adopted.in)) && styles.get('second')?.image?.unet === 'model-c.safetensors', err(r) || r)
  check('and not into Settings', JSON.parse(readFileSync(settingsFile, 'utf8')).comfy.unet === 'model-a.safetensors')
  r = await call('trial_adopt', { trial: trialB, variant: 'model', reason: 'a check' })
  check('adopted again, it is said to be in force in the style', (r.changes ?? [])[0]?.outcome === 'already in force' && /the style/.test(String((r.changes ?? [])[0]?.in)), err(r) || r.changes)
  r = await call('trial', { changes: [{ name: 'fewer', what: 'steps', to: 9 }], base: { chat: chatA.id, message: lastReply(a1).id }, make: 'picture', repeats: 1, seed: 100, rating: 'public' })
  r = await call('trial_adopt', { trial: String(r.trial ?? ''), variant: 'fewer', reason: 'a check' })
  check('trial_adopt on a base in the default style writes into Settings, and says so', (r.changes ?? [])[0]?.outcome === 'adopted' && (r.changes ?? [])[0]?.in === 'Settings' && JSON.parse(readFileSync(settingsFile, 'utf8')).comfy.steps === 9 && styles.get('second')?.image?.steps === 12, err(r) || r.changes)
  r = await call('trial', {
    changes: [{ name: 'model', what: 'unet', to: 'model-c.safetensors' }, { name: 'caption-writer', what: 'caption_model', to: 'fake/director' }],
    variants: ['model+caption-writer'],
    bases: [
      { name: 'plain', chat: chatA.id, message: lastReply(a1).id },
      { name: 'second', chat: chatB.id, message: lastReply(b1).id }
    ],
    make: 'caption',
    repeats: 1,
    seed: 100,
    rating: 'public'
  })
  const both = String(r.trial ?? '')
  check('a trial on two bases, one in each style, is made', !!both && !err(r), err(r) || r)
  r = await call('trial_adopt', { trial: both, variant: 'model+caption-writer', reason: 'a check' })
  const byName = Object.fromEntries(((r.changes ?? []) as Record<string, any>[]).map((c) => [c.change, c]))
  check('bases in styles that take a value from different places: that value is refused, naming them', byName.model?.outcome === 'refused' && /Second style/.test(String(byName.model?.error)) && /Settings/.test(String(byName.model?.error)), err(r) || r.changes)
  check('and the rest is adopted', byName['caption-writer']?.outcome === 'adopted' && (await store.getSettings()).openrouter.imagePromptModel === 'fake/director', byName['caption-writer'])
  await store.saveSettings({ openrouter: { ...(await store.getSettings()).openrouter, imagePromptModel: 'fake/caption' } })

  // ---- 7. a chat switched to another style: an older turn's picture in its own, a new turn in the new
  await pipeline.setStyle(chatB.id, 'default')
  check('a chat is switched to another style', (await store.getChat(chatB.id))?.style === 'default')
  const older = lastReply(b1)
  await pipeline.redoMedia(chatB.id, older.swipe.id, { image: true })
  const b2 = await idle(chatB.id)
  const remade = b2.messages.find((m) => m.id === older.id)!.swipes.find((s) => s.id === older.swipe.id)!
  check('the picture of an older turn made again is made in the style that turn was made in', remade.image?.unet === 'model-c.safetensors' && remade.style === 'second', remade.image?.unet)
  await pipeline.send(chatB.id, 'Now the cup.', { kind: 'image' })
  const b3 = await idle(chatB.id)
  const fresh = lastReply(b3).swipe
  check('a new turn is made in the new style', fresh.style === 'default' && fresh.image?.unet === 'model-a.safetensors' && !(fresh.tags ?? []).includes('still'), { style: fresh.style, unet: fresh.image?.unet, tags: fresh.tags })
  await pipeline.setStyle(chatB.id, null)
  check('a chat set to follow again has no style of its own', (await store.getChat(chatB.id))?.style === undefined)
  threw = ''
  try {
    await pipeline.setStyle(chatB.id, 'nope')
  } catch (e) {
    threw = (e as Error).message
  }
  check('a style that is not there is refused, naming the styles', /There is no style "nope"/.test(threw) && /second/.test(threw), threw)

  // ---- 8. a removed style: its chats work in the next style in line
  await pipeline.setStyle(chatB.id, 'second')
  styles.remove('second', 'test')
  check('the chat still names the removed style', (await store.getChat(chatB.id))?.style === 'second')
  await pipeline.send(chatB.id, 'And the table.', { kind: 'image' })
  const b4 = await idle(chatB.id)
  const after = lastReply(b4).swipe
  check('a chat whose style was removed works, in the default style', after.status === 'done' && after.style === 'default' && after.image?.unet === 'model-a.safetensors', { status: after.status, style: after.style, unet: after.image?.unet })

  // an entry point of a chat that is not there says so, and does not go round entering a style for it
  const gone = await Promise.race([pipeline.turnDetail('nochat0000000001', 'last').then(() => 'answered', (e: Error) => `refused: ${e.message}`), new Promise<string>((r) => setTimeout(() => r('still running after 5 s'), 5000))])
  check('an entry point of a chat that is not there is refused at once', gone.startsWith('refused'), gone)

  // ---- 9. a styles file edited by hand is read cleaned
  const dir = store.libraryDir()
  rmSync(join(dir, 'styles-private.json'), { force: true })
  writeFileSync(
    join(dir, 'styles.json'),
    JSON.stringify({
      styles: [
        { id: 'Odd Name!', name: 'Odd', about: 'x', image: { unet: '../../outside.safetensors', clip: 'C:\\models\\clip.safetensors', steps: 9999, sampler: 'euler; rm', loras: [{ name: 'a.safetensors', strength: 99 }, { name: '../b' }], nudityUnet: 'legacy.safetensors', colour: 'red' }, video: { workflow: 'Not A Name', seconds: 999, fps: 'fast', byAlternate: { night: { workflow: 'wf-b' } }, variants: [1] } },
        { id: 'odd-name', name: 'Twice' },
        { id: 'default', name: 'Default', image: { unet: 'model-b.safetensors' } },
        'not a style',
        { name: 'no id' }
      ]
    }),
    'utf8'
  )
  const read = styles.list()
  const odd = read.find((s) => s.id === 'odd-name')
  check('a hand-edited file: ids made into ids, a second of one id left out, what is not a style left out, the default first', read.map((s) => s.id).join(',') === 'default,odd-name' && odd?.name === 'Odd', read.map((s) => s.id))
  check('the default style is read with nothing laid over', !read[0].image && !read[0].video)
  check('a file name that leaves the models folder, a number out of range, an unknown key and a legacy key are not kept', odd?.image?.unet === undefined && odd?.image?.clip === undefined && odd?.image?.steps === 200 && odd?.image?.sampler === undefined && JSON.stringify(odd?.image?.loras) === '[{"name":"a.safetensors","strength":4}]' && !('nudityUnet' in (odd?.image ?? {})) && !('colour' in (odd?.image ?? {})), odd?.image)
  check('a video part: a name that is no workflow\'s left out, numbers within limits, the profile of an alternate kept, legacy keys left out', odd?.video?.workflow === undefined && odd?.video?.seconds !== undefined && (odd?.video?.seconds ?? 0) <= 30 && odd?.video?.fps === undefined && odd?.video?.byAlternate?.night?.workflow === 'wf-b' && !('variants' in (odd?.video ?? {})), odd?.video)
  check('a turn of a chat in the default style still works on the cleaned file', (await withStyle(styles.need('default'), () => store.getSettings())).comfy.unet === 'model-a.safetensors')

  // ---- 10. a style with a picture workflow (slice 2), beside a chat in the default style
  const pictures = await import('../src/server/pictures')
  pictures.adoptPictureWorkflow({
    name: 'pic-x',
    description: 'a made-up picture workflow',
    graph: {
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'pic-one.safetensors' } },
      '2': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: '{{prompt}}' } },
      '3': { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}', batch_size: 1 } },
      '4': { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['2', 0], negative: ['2', 0], latent_image: ['3', 0], seed: '{{seed}}', steps: '{{steps}}', cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
      '5': { class_type: 'VAEDecode', inputs: { samples: ['4', 0], vae: ['1', 2] } },
      '9': { class_type: 'SaveImage', inputs: { images: ['5', 0], filename_prefix: 'made' } }
    }
  })
  const pics = styles.put({ id: 'pics', name: 'Pictures', about: 'Made with a picture workflow.', image: { workflow: 'pic-x', steps: 7 } }, 'test')
  check('a style names a picture workflow', pics.image?.workflow === 'pic-x' && pics.image?.steps === 7, pics.image)
  // every style holds its values (style-owns-models): a name that cannot be one is dropped, and the style holds the default style's workflow
  check('a workflow name that cannot be one is not kept', styles.put({ id: 'pics-bad', name: 'Bad', image: { workflow: 'Not A Name!' } as never }, 'test').image?.workflow === ((await store.savedSettings()).comfy.workflow ?? ''))
  const inPics = await withStyle(styles.need('pics'), () => store.getSettings())
  check('inside it: the workflow, its own values, and none of the saved model files or add-ons', inPics.comfy.workflow === 'pic-x' && inPics.comfy.unet === '' && inPics.comfy.clip === '' && (inPics.comfy.loras ?? []).length === 0 && inPics.comfy.steps === 7, { workflow: inPics.comfy.workflow, unet: inPics.comfy.unet, steps: inPics.comfy.steps })
  const chatP = await pipeline.createChat(plain.id, 'pics')
  const chatD = await pipeline.createChat(plain.id)
  await Promise.all([idle(chatP.id), idle(chatD.id)])
  const picsBefore = readFileSync(settingsFile)
  mark = graphs.length
  await Promise.all([pipeline.send(chatP.id, 'Roll the apple.', { kind: 'image' }), pipeline.send(chatD.id, 'Roll the apple.', { kind: 'image' })])
  const [p1, d1] = await Promise.all([idle(chatP.id), idle(chatD.id)])
  const picGraphs = graphs.slice(mark)
  const ckpt = (g: Graph): string => String(Object.values(g).find((n) => n.class_type === 'CheckpointLoaderSimple')?.inputs?.ckpt_name ?? '')
  check('the chat in the picture-workflow style is made with the workflow\'s graph and its steps', lastReply(p1).swipe.image?.workflow === 'pic-x' && picGraphs.some((g) => ckpt(g) === 'pic-one.safetensors' && Object.values(g).some((n) => n.class_type === 'KSampler' && n.inputs?.steps === 7)), picGraphs.map((g) => ckpt(g) || unetOf(g)))
  check('the chat in the default style beside it, at the same time: its workflow and the saved model', lastReply(d1).swipe.image?.workflow === 'test-pictures' && lastReply(d1).swipe.image?.unet === 'model-a.safetensors' && picGraphs.some((g) => unetOf(g) === 'model-a.safetensors'), lastReply(d1).swipe.image?.unet)
  check('settings.json after both: nothing changed but the order of the models used', withoutHistory(picsBefore) === withoutHistory(readFileSync(settingsFile)) && JSON.parse(readFileSync(settingsFile, 'utf8')).comfy.workflow === 'test-pictures')

  console.log(`\n${passed} passed, ${failed} failed`)
  comfy.close()
  model.close()
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
