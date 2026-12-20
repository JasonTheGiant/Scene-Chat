/**
 * A check of rule isolation, slice C (docs/rule-isolation.md): a style's models, and no model swaps by
 * condition. On a scratch data folder with made-up text models and a made-up ComfyUI, with made-up,
 * harmless chats (an apple on a table) and made-up model files.
 * What it is for (with a made-up alternate "night"): a night profile whose workflow is of the main workflow's pack makes the night videos,
 * and so does one of another pack (the style's alternate video model is its own, style-owns-models: this part
 * of slice C was wrong and was changed); a ruleset's LoRAs still go into its pictures
 * while its picture model of another checkpoint does not, and the picture's record says so; a ruleset's
 * video workflow of the same pack is used and one of another pack is not (said in the note); writing such
 * a swap is refused in words (ruleset_uses, the page's check) and writes nothing; set_video and set_app_settings need style, write Settings for "default" and only the
 * style's own values for another style (settings.json byte for byte as it was); style_rules looks at the
 * default style's turns with Settings' default chat tags and another style's without them; a chat in
 * another style with no tags of its own does not carry them; modelsOf and notApplied answer in counts and ids.
 * A ruleset's picture model and add-ons are for one picture pack: the default style's pictures are made
 * with a made-up picture workflow (scripts/picturefixtures.ts), and ruleset_uses with no pack writes for its pack.
 * Run: SCENECHAT_DATA=<an empty scratch folder> node --import tsx scripts/stylemodelstest.ts
 */
import { createServer, type Server } from 'node:http'
import { adoptPictureFixtures, fixtureComfy } from './picturefixtures'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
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
        KSampler: { sampler_name: [['euler'], {}], scheduler: [['simple'], {}] },
        LoraLoaderModelOnly: { lora_name: [['lora-x.safetensors', 'lora-y.safetensors'], {}] }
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

/** The alternate the director marks the next picture and its video as (made-up), or none: the standard path. */
let marked: string | undefined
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
          image: { generate: true, aspect: 'square', ...(marked ? { [marked]: true, [`video_${marked}`]: true } : {}), character: 'absent', figures: [], prompt: 'A red apple beside a white cup on a wooden table.', motion: 'The apple rolls to the cup.', shots: 'take' }
        })
      )
    if (job === 'caption') return say('Caption: a red apple beside a white cup on a wooden table.')
    if (job === 'motion') return say('The apple rolls to the cup.')
    if (job === 'video direction') return say(JSON.stringify({ motion: 'The apple rolls to the cup.', shots: 'take' }))
    return say('{}')
  })
})

const listen = (s: Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)))
const unetOf = (g: Graph): string => String(Object.values(g).find((n) => n.class_type === 'UNETLoader')?.inputs?.unet_name ?? '')
const lorasOf = (g: Graph): string[] => Object.values(g).filter((n) => /lora/i.test(n.class_type ?? '')).map((n) => String(n.inputs?.lora_name ?? ''))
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
  const packs = await import('../src/server/packs')
  const stylemodels = await import('../src/server/stylemodels')
  const stylepage = await import('../src/server/stylepage')
  const { styleRules } = await import('../src/server/stylerules')
  const graphsLab = await import('../src/lab/graph')
  const { DEFAULT_STYLE } = await import('../src/shared/styles')
  const { callTool } = await import('../src/lab/tools')
  const { loadConfig, workflowsDir } = await import('../src/lab/config')
  type Run = import('../src/lab/tools').Run

  // ---- the app as a scratch library has it: the address of the made-up ComfyUI written and read back before anything runs
  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(await import('../src/server/pictures'))
  await store.saveSettings({
    comfy: { ...first.comfy, url: `http://127.0.0.1:${comfyPort}`, ...fixtureComfy(), unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors', loras: [], livePreview: false },
    openrouter: { ...first.openrouter, writerModel: 'fake/writer', directorModel: 'fake/director', imagePromptModel: 'fake/caption', modelHistory: ['fake/writer', 'fake/director', 'fake/caption'] }
  })
  // the picture pack of the default style's workflow: a ruleset's picture model and add-ons are for one pack's pictures
  packs.ensurePictures('test')
  const picPack = packs.ofPicture(await store.getSettings())!.id
  const settingsFile = join(store.libraryDir(), 'settings.json')
  const readBack = JSON.parse(readFileSync(settingsFile, 'utf8')) as { comfy: { url: string } }
  if (readBack.comfy.url !== `http://127.0.0.1:${comfyPort}`) throw new Error(`settings.json holds the ComfyUI address ${readBack.comfy.url}, not the made-up one: stopped before anything ran.`)
  // a made-up alternate: its videos have a profile (a video model) of their own, and its rulesets name add-ons
  rulesets.saveTag({ name: 'night', about: 'Moonlit scenes', kind: 'alternate', when: 'The scene is lit only by moonlight.' }, 'test')

  const videoGraph = (unet: string, lora?: string): Graph => ({
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unet } },
    ...(lora ? { '6': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: lora, strength_model: 1 } } } : {}),
    '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
    '5': { class_type: 'EmptyVideoLatent', inputs: { width: '{{width}}', height: '{{height}}', length: '{{frames}}' } },
    '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
  })
  // made-up models: wf-a and two workflows of the same model with an add-on in the graph; wf-b another model
  await videos.adoptVideoWorkflow({ name: 'wf-a', description: 'test', graph: videoGraph('video-a.safetensors') })
  await videos.adoptVideoWorkflow({ name: 'wf-a-night', description: 'test', graph: videoGraph('video-a.safetensors', 'lora-night.safetensors') })
  await videos.adoptVideoWorkflow({ name: 'wf-a-move', description: 'test', graph: videoGraph('video-a.safetensors', 'lora-move.safetensors') })
  await videos.adoptVideoWorkflow({ name: 'wf-b', description: 'test', graph: videoGraph('video-b.safetensors') })
  const vbase = videos.cleanVideoSettings((await store.getSettings()).video)
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'wf-a', seconds: 5, fps: 24 }), parts: 1, highLength: 2 }) })
  await packs.ensure(await store.getSettings(), rulesets.library(), 'test')
  const packA = packs.ofWorkflow('wf-a')?.id
  check('the main workflow is in a pack, which a workflow of the same model joins by its model', !!packA && (await stylemodels.checkpointOf('wf-a-night')).key === `pack:${packA}` && (await stylemodels.checkpointOf('wf-b')).key !== `pack:${packA}`, { packA, night: await stylemodels.checkpointOf('wf-a-night'), b: await stylemodels.checkpointOf('wf-b') })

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
  /** One turn sent and waited for: the graphs it gave ComfyUI and the reply as the chat keeps it. */
  const turn = async (chatId: string, kind: 'image' | 'video', alternate?: string): Promise<{ made: Graph[]; swipe: Swipe }> => {
    marked = alternate
    const mark = graphs.length
    await pipeline.send(chatId, 'Roll the apple.', { kind })
    const chat = await idle(chatId)
    marked = undefined
    return { made: graphs.slice(mark), swipe: lastReply(chat).swipe }
  }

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
  const onDisk = (): string => readFileSync(settingsFile, 'utf8')
  /** The keys of two settings files that differ, for a failure's detail. */
  const diffOf = (a: string, b: string): string[] => {
    const x = JSON.parse(a) as Record<string, Record<string, unknown>>
    const y = JSON.parse(b) as Record<string, Record<string, unknown>>
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].flatMap((k) =>
      JSON.stringify(x[k]) === JSON.stringify(y[k]) ? [] : typeof x[k] === 'object' && x[k] && y[k] ? Object.keys({ ...x[k], ...y[k] }).filter((j) => JSON.stringify(x[k][j]) !== JSON.stringify(y[k][j])).map((j) => `${k}.${j}`) : [k]
    )
  }

  const card = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life', scenario: 'A kitchen at noon.', firstMessage: 'A red apple lies on the table.' })
  const chat = await pipeline.createChat(card.id)
  await idle(chat.id)

  // ---- 1. the night profile: a workflow of the same pack makes the night videos
  let r = await call('set_video', { style: 'default', slot: 'night', workflow: 'wf-a-night' })
  check('set_video takes a night workflow of the main workflow\'s pack', !err(r) && r.changed?.workflow?.to === 'wf-a-night' && r.style?.id === 'default', err(r) || r)
  let t = await turn(chat.id, 'video', 'night')
  let vid = t.made.filter(isVideo)
  check('a night video is made by the night profile of the same pack', vid.length === 1 && lorasOf(vid[0]).includes('lora-night.safetensors') && unetOf(vid[0]) === 'video-a.safetensors', vid.map((g) => [unetOf(g), lorasOf(g)]))
  check('and its note says nothing was left out', !/not applied/.test(t.swipe.image?.video?.error ?? ''), t.swipe.image?.video?.error)

  // ---- 2. a night profile of another pack is the style's alternate video model, its own: written, and it makes the night videos
  // (until style-owns-models this part asserted a refusal and "not applied": slice C was wrong there)
  let disk = onDisk()
  const sv = videos.cleanVideoSettings((await store.savedSettings()).video)
  r = await call('set_video', { style: 'default', slot: 'night', workflow: 'wf-b' })
  check('set_video takes a night workflow of another pack: the alternate video model of the style', !err(r) && r.changed?.workflow?.to === 'wf-b', err(r) || r)
  check('and settings.json holds it', onDisk() !== disk && (await store.savedSettings()).video.byAlternate.night?.workflow === 'wf-b')
  t = await turn(chat.id, 'video', 'night')
  vid = t.made.filter(isVideo)
  check('a night profile of another pack makes the night video', vid.length === 1 && unetOf(vid[0]) === 'video-b.safetensors' && !lorasOf(vid[0]).length, vid.map((g) => [unetOf(g), lorasOf(g)]))
  check("and the video's note says nothing was not applied", !/not applied|not used/.test(t.swipe.image?.video?.error ?? ''), t.swipe.image?.video?.error)
  t = await turn(chat.id, 'video')
  check('a video that is not a night video is made by the standard workflow, with no such note', unetOf(t.made.filter(isVideo)[0] ?? {}) === 'video-a.safetensors' && !/not applied/.test(t.swipe.image?.video?.error ?? ''), t.swipe.image?.video?.error)
  r = await call('set_video', { style: 'default', seconds: 4 })
  check('another change of the default style is written, with nothing said of the alternate video model', !err(r) && r.changed?.seconds?.to === 4 && !r.alternateModelNotUsed, err(r) || r)
  let report = await stylemodels.notApplied()
  check('notApplied lists no night profile', report.alternateProfiles.count === 0, report.alternateProfiles)
  const svNow = videos.cleanVideoSettings((await store.savedSettings()).video)
  await store.saveSettings({ video: { ...svNow, byAlternate: { ...svNow.byAlternate, night: { ...sv.byAlternate.night, workflow: '' } } } })

  // ---- 3. a ruleset's add-ons still apply; its picture model of another checkpoint does not
  rulesets.createRuleset(['night'], 'made-up', 'test')
  await rulesets.writeUses(['night'], { model: 'model-b.safetensors', loras: [{ name: 'lora-x.safetensors', strength: 0.8 }], pack: picPack }, 'test')
  t = await turn(chat.id, 'image', 'night')
  const pics = t.made.filter((g) => !isVideo(g))
  check("a night picture gets the night ruleset's LoRA", pics.length >= 1 && lorasOf(pics.at(-1)!).includes('lora-x.safetensors'), pics.map(lorasOf))
  check("and is drawn with the style's model, not the ruleset's", pics.length >= 1 && unetOf(pics.at(-1)!) === 'model-a.safetensors', pics.map(unetOf))
  check("the picture's record says the model was not applied", (t.swipe.image?.leftOut ?? []).some((x) => /model-b/.test(x) && /not applied/.test(x)), t.swipe.image?.leftOut)
  t = await turn(chat.id, 'image')
  check('a picture no ruleset names a model for has nothing left out', !t.swipe.image?.leftOut?.length && unetOf(t.made.filter((g) => !isVideo(g)).at(-1)!) === 'model-a.safetensors', t.swipe.image?.leftOut)

  // ---- 4. writing a picture model into a ruleset is refused; LoRAs and taking the model away are not
  disk = onDisk()
  const libBefore = JSON.stringify(rulesets.library())
  r = await call('ruleset_uses', { tags: ['night'], model: 'model-a.safetensors' })
  check('ruleset_uses refuses a picture model, in words naming what is allowed', /names no picture model/.test(err(r)) && /loras/.test(err(r)) && /Nothing was written/.test(err(r)), err(r) || r)
  check('and wrote nothing', JSON.stringify(rulesets.library()) === libBefore && onDisk() === disk)
  r = await call('ruleset_uses', { tags: ['night'], loras: [{ name: 'lora-y.safetensors', strength: 0.5 }] })
  check('ruleset_uses still writes LoRAs: with no pack named, for the pack of the picture workflow in force', !err(r) && rulesets.library().rulesets.find((x) => x.tags.join() === 'night')?.uses?.pictureFor?.[picPack]?.loras?.[0]?.name === 'lora-y.safetensors', err(r) || r)
  let threw = ''
  await stylemodels.checkUsesWrite(['night'], { model: 'model-b.safetensors', loras: [], pack: picPack } as never).catch((e: Error) => (threw = e.message))
  check("the page's check lets a model already held be sent back as it is (a page saving its add-ons)", threw === '', threw)
  threw = ''
  await stylemodels.checkUsesWrite(['night'], { model: 'model-a.safetensors' }).catch((e: Error) => (threw = e.message))
  check("the page's check (rulesets:setUses) refuses another model", /names no picture model/.test(threw), threw)
  r = await call('ruleset_uses', { tags: ['night'], model: null })
  check('model: null takes a model written before away', !err(r) && !rulesets.library().rulesets.find((x) => x.tags.join() === 'night')?.uses?.pictureFor?.[picPack]?.model, err(r) || r)

  // ---- 5. a ruleset's video workflow: one of the same pack is used, one of another pack is not
  rulesets.saveTag({ name: 'still', about: 'Quiet still pictures.', kind: 'always-on' }, 'test')
  rulesets.createRuleset(['still'], 'made-up', 'test')
  await pipeline.setTags(chat.id, ['still'])
  await rulesets.writeUses(['still'], { video: { workflow: 'wf-b' } }, 'test')
  t = await turn(chat.id, 'video')
  vid = t.made.filter(isVideo)
  check("a ruleset's video workflow of another pack is not applied: the profile's makes the video", vid.length === 1 && unetOf(vid[0]) === 'video-a.safetensors', vid.map(unetOf))
  check("and the video's note says so", /video workflow "wf-b"/.test(t.swipe.image?.video?.error ?? '') && /not applied/.test(t.swipe.image?.video?.error ?? ''), t.swipe.image?.video?.error)
  await rulesets.writeUses(['still'], { video: { workflow: 'wf-a-move' } }, 'test')
  t = await turn(chat.id, 'video')
  vid = t.made.filter(isVideo)
  check("a ruleset's video workflow of the same pack makes the video", vid.length === 1 && lorasOf(vid[0]).includes('lora-move.safetensors'), vid.map((g) => [unetOf(g), lorasOf(g)]))
  check('with nothing said left out', !/not applied/.test(t.swipe.image?.video?.error ?? ''), t.swipe.image?.video?.error)
  threw = ''
  await stylemodels.checkUsesWrite(['still'], { video: { workflow: 'wf-b' } }).catch((e: Error) => (threw = e.message))
  check("writing a ruleset's video workflow of another pack is refused in words", /another checkpoint/.test(threw) && /those packs|same pack|that pack/.test(threw) && /Nothing was written/.test(threw), threw)
  // the lab's ruleset_uses checks a saved workflow before it adopts it
  await graphsLab.saveWorkflow('lab-iso-other', 'a made-up model of another make', videoGraph('video-c.safetensors'), 'test-run')
  const adoptedBefore = (await videos.listVideoWorkflows()).map((w) => w.name).join()
  r = await call('ruleset_uses', { tags: ['still'], video: { workflow: 'lab-iso-other' } })
  check('ruleset_uses refuses a saved video workflow of another model before adopting it', /another checkpoint/.test(err(r)) && (await videos.listVideoWorkflows()).map((w) => w.name).join() === adoptedBefore && rulesets.library().rulesets.find((x) => x.tags.join() === 'still')?.uses?.video?.workflow === 'wf-a-move', err(r) || r)

  // ---- 6. set_video and set_app_settings name the style they write
  styles.create('Second', 'test')
  styles.put({ id: 'second', video: { workflow: 'wf-b' } }, 'test')
  const chatB = await pipeline.createChat(card.id, 'second')
  await idle(chatB.id)
  disk = onDisk()
  r = await call('set_video', { seconds: 3 })
  check('set_video without style is refused, naming "default" and the other styles', /needs style/.test(err(r)) && /"default"/.test(err(r)) && /second/.test(err(r)) && /NOTHING WAS SET/.test(err(r)), err(r) || r)
  r = await call('set_app_settings', { steps: 12 })
  check('set_app_settings without style is refused the same way', /needs style/.test(err(r)) && /"default"/.test(err(r)) && /second/.test(err(r)), err(r) || r)
  r = await call('set_video', { style: 'nosuch', seconds: 3 })
  check('a style there is not is refused', /no style "nosuch"/.test(err(r)), err(r) || r)
  check('none of them wrote settings.json', onDisk() === disk)
  r = await call('set_video', { style: 'second', seconds: 3 })
  check("set_video with another style writes that style's own values", !err(r) && styles.get('second')?.video?.seconds === 3 && styles.get('second')?.video?.workflow === 'wf-b' && r.changed?.seconds?.to === 3, err(r) || styles.get('second')?.video)
  check('and answers which style and how many chats are made in it', r.style?.id === 'second' && r.style?.chatsMadeInItNow === 1 && /alone/.test(String(r.inSettings)), r.style)
  check('settings.json is byte for byte as it was', onDisk() === disk)
  r = await call('set_app_settings', { style: 'second', steps: 12 })
  check("set_app_settings with another style writes that style's own values", !err(r) && styles.get('second')?.image?.steps === 12 && r.style?.id === 'second' && r.style?.chatsMadeInItNow === 1, err(r) || styles.get('second')?.image)
  check('settings.json is still byte for byte as it was', onDisk() === disk)
  r = await call('set_app_settings', { style: 'default', steps: 9 })
  check('set_app_settings with "default" writes Settings', !err(r) && (await store.savedSettings()).comfy.steps === 9 && r.style?.id === 'default' && !styles.get('default')?.image, err(r) || r)
  disk = onDisk()
  // (until style-owns-models these asserted a refusal: another style's alternate video model may be of another pack than its video model)
  r = await call('set_video', { style: 'second', slot: 'night', workflow: 'wf-a-night' })
  check("set_video takes another style's night workflow of another pack than its main one (its alternate video model)", !err(r) && styles.get('second')?.video?.byAlternate?.night?.workflow === 'wf-a-night' && styles.get('second')?.video?.workflow === 'wf-b', err(r) || styles.get('second')?.video)
  r = await call('style_write', { style: 'second', video: { workflow: 'wf-b', seconds: 3, byAlternate: { night: { workflow: 'wf-a-night' } } }, reason: 'test' })
  check('style_write takes it too', !err(r) && styles.get('second')?.video?.byAlternate?.night?.workflow === 'wf-a-night', err(r) || styles.get('second')?.video)
  const disk2 = onDisk()
  r = await call('style_write', { style: 'second', video: { byAlternate: { night: { workflow: 'wf-a-night' } } }, reason: 'test' })
  check("a write of the night workflow alone keeps the style's own video model (every style holds its values)", !err(r) && styles.get('second')?.video?.byAlternate?.night?.workflow === 'wf-a-night' && styles.get('second')?.video?.workflow === 'wf-b', err(r) || styles.get('second')?.video)
  styles.put({ id: 'second', video: { workflow: 'wf-b', seconds: 3 } }, 'test')
  check('settings.json is as it was after that write', onDisk() === disk2, diffOf(disk2, onDisk()))
  threw = ''
  await stylemodels.checkStyleWrite({ id: 'second', video: { workflow: 'wf-b', byAlternate: { night: { workflow: 'wf-a-night' } } } }).catch((e: Error) => (threw = e.message))
  check("styles:save's check takes it", threw === '', threw)
  threw = ''
  await stylemodels.checkStyleWrite({ id: 'second', video: { byAlternate: { night: { workflow: 'wf-a-night', extendWorkflow: 'wf-b' } } } }).catch((e: Error) => (threw = e.message))
  check("styles:save's check refuses a workflow for continuing of another model than the alternate video model's own", /Nothing was written/.test(threw), threw)
  r = await call('style_write', { style: 'second', video: { workflow: 'wf-b', byAlternate: { night: { workflow: 'wf-b' } } }, reason: 'test' })
  check('a night workflow of the same pack as the style\'s main one is written', !err(r) && styles.get('second')?.video?.byAlternate?.night?.workflow === 'wf-b', err(r) || styles.get('second')?.video)
  check('settings.json is byte for byte as it was after the style writes', onDisk() === disk, diffOf(disk, onDisk()))

  // ---- 7. the default chat tags belong to the default style
  rulesets.saveTag({ name: 'quiet', about: 'Quiet moments.', kind: 'always-on' }, 'test')
  rulesets.createRuleset(['quiet'], 'made-up', 'test')
  await store.saveSettings({ chatTags: ['quiet'] })
  const chatD = await pipeline.createChat(card.id)
  const chatS = await pipeline.createChat(card.id, 'second')
  await idle(chatD.id)
  await idle(chatS.id)
  const settingsNow = await store.getSettings()
  const tagsD = pipeline.chatTagsOf((await store.getChat(chatD.id))!, settingsNow)
  const tagsS = pipeline.chatTagsOf((await store.getChat(chatS.id))!, settingsNow)
  const secondTag = styles.get('second')?.tag
  check('a chat of the default style with no tags of its own carries the default chat tags', tagsD.includes('quiet'), tagsD)
  check("a chat of another style with no tags of its own carries only its style's tag", !tagsS.includes('quiet') && !!secondTag && tagsS.includes(secondTag), tagsS)
  await pipeline.setTags(chatS.id, ['quiet'])
  check('a chat of another style that has the tag as its own carries it', pipeline.chatTagsOf((await store.getChat(chatS.id))!, settingsNow).includes('quiet'))
  const rulesD = await styleRules('default', { step: 'writer' })
  const rulesS = await styleRules('second', { step: 'writer' })
  check("style_rules looks at the default style's turns with the default chat tags, and says they come from Settings", rulesD.tags.includes('quiet') && (rulesD.fromSettings ?? []).includes('quiet'), { tags: rulesD.tags, from: rulesD.fromSettings })
  check("and at another style's turns without them", !rulesS.tags.includes('quiet') && !rulesS.fromSettings, { tags: rulesS.tags, from: rulesS.fromSettings })
  r = await call('style_rules', { style: 'default', step: 'writer' })
  check('the lab tool style_rules answers the same', Array.isArray(r.tags) && r.tags.includes('quiet'), err(r) || r.tags)

  // ---- 8. one answer for a style's models, and the read of what is kept and not applied
  await rulesets.writeUses(['night'], { model: 'model-b.safetensors', pack: picPack }, 'test')
  await rulesets.writeUses(['still'], { video: { workflow: 'wf-b' } }, 'test')
  const m = await stylemodels.modelsOf('default')
  check("modelsOf names the default style's picture and video checkpoint", m.picture.model === 'model-a.safetensors' && m.video.workflow === 'wf-a' && m.video.pack === packA, { picture: m.picture, video: m.video })
  check('and per condition the LoRAs, and the model and the workflow that are not applied', m.byCondition.some((c) => c.tags.join() === 'night' && c.loras?.[0]?.name === 'lora-y.safetensors' && c.model?.applies === false) && m.byCondition.some((c) => c.tags.join() === 'still' && c.video?.applies === false), m.byCondition)
  const m2 = await stylemodels.modelsOf('second')
  check("another style's: its own workflow and its night profile of the same pack, applied", m2.video.workflow === 'wf-b' && m2.video.alternates?.night?.applies === true, m2.video)
  check("the ruleset's wf-b is of the second style's pack, so it applies there", m2.byCondition.some((c) => c.tags.join() === 'still' && c.video?.applies === true), m2.byCondition)
  report = await stylemodels.notApplied()
  check('notApplied lists the picture model and the video workflow by tags, with the styles they are not applied in', report.pictureModels.count === 1 && report.pictureModels.items[0].tags === 'night' && report.videoWorkflows.count === 1 && report.videoWorkflows.items[0].notAppliedIn.join() === 'default' && report.videoWorkflows.items[0].appliedIn.join() === 'second', report)
  check('and counts the chats that no longer carry the default chat tags', report.chatsWithoutDefaultTags.defaultTags === 1 && report.chatsWithoutDefaultTags.count === 1, report.chatsWithoutDefaultTags)
  const ov = await stylepage.overview()
  check('the Styles overview carries each style\'s models', ov.styles.every((s) => !!s.models?.video) && ov.styles.find((s) => s.style.id === 'second')?.models?.video.workflow === 'wf-b')
  r = await call('style_list', {})
  check('style_list carries them too', Array.isArray(r.styles) && r.styles.every((s: Record<string, any>) => !!s.models?.picture), err(r) || r)
  const answer = JSON.stringify(report)
  check('the read holds no text beyond ids and names', !/apple|kitchen|cup/i.test(answer))

  // the made-up saved workflow of this check is taken away again
  rmSync(join(workflowsDir(), 'lab-iso-other.json'), { force: true })
  console.log(`\n${failed ? `${failed} FAILED, ` : ''}${passed} passed, ${failed} failed`)
  comfy.close()
  model.close()
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
