/**
 * Checks the server calls of the Styles page and of Settings, Images (slice 5 of styles, docs/styles.md),
 * on a scratch data folder with a stand-in ComfyUI and a stand-in text model, with made-up data:
 * - styles:create: a name and nothing else, and a tag of its own;
 * - styles:writeOwn and styles:clearOwn: a style's own rules part by part, a tag made for a style that has
 *   none, the version for a family, and what is refused in words;
 * - styles:rules as the page reads it: each text's family or pack by name, whether it is the style's own,
 *   what stands in place of a text that is not told, how many styles a change reaches, where it is
 *   edited, the video.default block displaced by a ruleset said in its place, and tags of a moment;
 * - styles:overview: what each style is made with, its chats and characters, the app's default;
 * - picture:options: what a picture workflow takes, the choices of its own loaders (one node class at a
 *   time), the values kept with it, ComfyUI not answering, and "" (none set up) taking nothing; the
 *   default style's pictures are made with a made-up picture workflow (scripts/picturefixtures.ts);
 * - the reads through the audit API: no wording that is not rated.
 * Rule isolation (docs/rule-isolation.md, slice A): a generator block's shared and family texts, and a
 * ruleset's general or family text of the video and caption parts, are archive: told false, reaching no
 * style, with nothing said to stand in their place. The checks of those texts were changed to say so.
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/stylepagetest.ts
 */
import { createServer, type Server } from 'node:http'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import type { Chat } from '../src/shared/types'
import { adoptPictureFixtures, fixtureComfy, PICTURE_FIXTURE } from './picturefixtures'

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
const refuses = (f: () => unknown, re: RegExp): string => {
  try {
    f()
    return 'not refused'
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e)
    return re.test(m) ? '' : m
  }
}

let lastAsked = Date.now()
/** The node info asked for, in order, and how many were asked at once at most. */
const asked: string[] = []
let open = 0
let mostOpen = 0
let comfyDown = false
const NODES: Record<string, Record<string, unknown>> = {
  UNETLoader: { unet_name: [['model-a.safetensors'], {}] },
  CLIPLoader: { clip_name: [['encoder-a.safetensors'], {}] },
  VAELoader: { vae_name: [['decoder-a.safetensors'], {}] },
  KSampler: { sampler_name: [['euler'], {}], scheduler: [['simple'], {}] },
  UnetLoaderX: { unet_name: [['model-x1.gguf', 'model-x2.gguf'], {}], weight: [['default'], {}] },
  ClipLoaderX: { clip_name: ['COMBO', { options: ['encoder-x.gguf'] }] },
  LoraLoaderX: { lora_name: [['addon-x.safetensors'], {}], strength_model: ['FLOAT', { default: 1 }] },
  SamplerX: { sampler_name: [['sampler-x'], {}], scheduler: [['schedule-x'], {}] }
}
const comfy = createServer((req, res) => {
  lastAsked = Date.now()
  const url = new URL(req.url ?? '/', 'http://x')
  const json = (v: unknown): void => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(v))
  }
  req.on('data', () => undefined)
  req.on('end', () => {
    if (url.pathname === '/system_stats') return json({ devices: [{ name: 'test', vram_free: 1, vram_total: 2 }], system: { argv: [] } })
    if (url.pathname === '/queue') return json({ queue_running: [], queue_pending: [] })
    if (url.pathname.startsWith('/object_info/')) {
      if (comfyDown) return req.socket.destroy()
      const node = decodeURIComponent(url.pathname.split('/')[2])
      asked.push(node)
      open++
      mostOpen = Math.max(mostOpen, open)
      // answered a moment later, so that two asked at once would be seen at once
      return void setTimeout(() => {
        open--
        json(NODES[node] ? { [node]: { input: { required: NODES[node] } } } : {})
      }, 30)
    }
    if (url.pathname === '/internal/logs/raw') return json({ entries: [] })
    res.writeHead(404)
    res.end()
  })
})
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
    if (url.pathname.endsWith('/models')) return json({ data: [] })
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404)
      return res.end()
    }
    const a = JSON.parse(body) as { stream?: boolean; messages: { role: string; content: unknown }[] }
    const system = a.messages.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n')
    const content = /You are the DIRECTOR/.test(system)
      ? JSON.stringify({ analysis: '', scene: { location: 'a kitchen', time: 'noon', present: 'nobody', mood: 'calm', description: 'A table.' }, scene_changed: false, look: '', look_changed: false, outfit: [], memory: [], beat: '', guidance: '', image: { generate: false } })
      : 'The apple lies still.'
    if (a.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`)
      return void res.end('data: [DONE]\n\n')
    }
    json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })
  })
})
const listen = (s: Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)))

async function main(): Promise<void> {
  const comfyPort = await listen(comfy)
  const modelPort = await listen(model)
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  const store = await import('../src/server/store')
  const videos = await import('../src/server/video')
  const pictures = await import('../src/server/pictures')
  const comfyMod = await import('../src/server/comfy')
  const pipeline = await import('../src/server/pipeline')
  const notify = await import('../src/server/notify')
  const rulesets = await import('../src/server/rulesets')
  const packs = await import('../src/server/packs')
  const styles = await import('../src/server/styles')
  const stylepage = await import('../src/server/stylepage')
  const { styleRules } = await import('../src/server/stylerules')
  const audit = await import('../src/server/audit')

  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(pictures)
  await store.saveSettings({
    comfy: { ...first.comfy, url: `http://127.0.0.1:${comfyPort}`, ...fixtureComfy(), unet: 'model-a.safetensors', clip: 'encoder-a.safetensors', vae: 'decoder-a.safetensors', loras: [], livePreview: false },
    openrouter: { ...first.openrouter, writerModel: 'fake/writer', directorModel: 'fake/director', imagePromptModel: 'fake/caption', modelHistory: ['fake/writer'] }
  })
  styles.ensure('test')
  const videoGraph = (unet: string): Record<string, { class_type: string; inputs: Record<string, unknown> }> => ({
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unet } },
    '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
    '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
  })
  for (const w of ['a', 'b']) await videos.adoptVideoWorkflow({ name: `wf-${w}`, description: 'test', graph: videoGraph(`video-${w}.safetensors`) })
  const vbase = videos.cleanVideoSettings((await store.getSettings()).video)
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'wf-a' }), parts: 1, highLength: 2 }) })
  pictures.adoptPictureWorkflow({
    name: 'pic-x',
    description: 'test',
    graph: {
      '1': { class_type: 'UnetLoaderX', inputs: { unet_name: '{{model}}' } },
      '2': { class_type: 'LoraLoaderX', inputs: { model: ['1', 0], lora_name: '{{lora}}', strength_model: '{{loraStrength}}' } },
      '10': { class_type: 'ClipLoaderX', inputs: { clip_name: '{{clip}}' } },
      '3': { class_type: 'CLIPTextEncode', inputs: { clip: ['10', 0], text: '{{prompt}}' } },
      '5': { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}', batch_size: 1 } },
      '6': { class_type: 'SamplerX', inputs: { model: ['2', 0], positive: ['3', 0], latent_image: ['5', 0], seed: '{{seed}}', steps: '{{steps}}', sampler_name: '{{sampler}}', scheduler: '{{scheduler}}' } },
      '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: 'fixed' } },
      '9': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: 'made' } }
    }
  })
  await packs.ensure(await store.getSettings(), rulesets.library(), 'test')
  packs.ensurePictures('test')
  const picOf = (wf: string): string => packs.library().find((p) => p.kind === 'picture' && (p.picture?.workflow ?? '') === wf)!.id
  packs.describe(picOf(PICTURE_FIXTURE), { name: 'Picture one', family: 'Pictures one' }, 'test')
  packs.describe(picOf('pic-x'), { name: 'Picture X', family: 'Pictures two' }, 'test')
  packs.describe(packs.ofWorkflow('wf-a')!.id, { name: 'Video A', family: 'Videos one' }, 'test')
  const packB = (await packs.create({ name: 'Video B', workflow: 'wf-b', about: 'test', family: 'Videos two' }, 'test')).id

  // ---- 1. styles:create
  const { holdsAll } = await import('../src/shared/styles')
  const settingsNowForPage = await store.savedSettings()
  const a = styles.create('  Style   A ', 'test')
  check('a new style: its name as given, an id made from it, a tag of its own that is an always-on tag of the library', a.name === 'Style A' && a.id === 'style-a' && !!a.tag && rulesets.library().tags.some((t) => t.name === a.tag && t.kind !== 'conditional'), a)
  // every style holds its values (style-owns-models): a new one holds the default style's of this moment, as its own
  check("it holds every picture and video value, the default style's", holdsAll(a) && a.image?.steps === settingsNowForPage.comfy.steps && a.video?.seconds === settingsNowForPage.video.seconds, a)
  const a2 = styles.create('Style A', 'test')
  check('a second style of the same name gets another id and another tag', a2.id !== a.id && a2.tag !== a.tag, [a2.id, a2.tag])
  styles.remove(a2.id, 'test')
  check('a new style with no name is refused in words', refuses(() => styles.create('  ', 'test'), /needs a name/) === '')

  // ---- 2. own rules
  check('the default style has no tag at first', !styles.get('default')!.tag)
  const w0 = styles.writeOwn('default', 'writer', '- MARK-DEF-WRITER', undefined, 'test')
  check('a first own rule of a style with no tag makes it one, and the rule is written in the ruleset of that tag', w0.madeTag && !!styles.get('default')!.tag && rulesets.getRuleset([styles.get('default')!.tag!])?.parts.writer?.text.includes('MARK-DEF-WRITER') === true, w0)
  const w1 = styles.writeOwn('default', 'director', '- MARK-DEF-DIR', undefined, 'test')
  check('a second one uses the tag it has', !w1.madeTag && w1.tag === styles.get('default')!.tag)
  styles.put({ id: a.id, image: { workflow: 'pic-x' }, video: { workflow: 'wf-b' } }, 'test')
  styles.writeOwn(a.id, 'caption', '- MARK-A-CAP-FAM', 'family:pictures-two', 'test')
  styles.writeOwn(a.id, 'caption', '- MARK-A-CAP-ALL', undefined, 'test')
  const ra0 = rulesets.getRuleset([a.tag!])
  check('the version for a family is kept apart from the text for every model', ra0?.captionFor?.['family:pictures-two']?.text.includes('MARK-A-CAP-FAM') === true && ra0?.parts.caption?.text.includes('MARK-A-CAP-ALL') === true, ra0)
  check('the writer part is not worded for a family: refused in words', refuses(() => styles.writeOwn(a.id, 'writer', '- MARK-NO', 'family:pictures-two', 'test'), /one text for every model/) === '')
  check('a part that is not one is refused, naming the parts', refuses(() => styles.writeOwn(a.id, 'nowhere', '- MARK-NO', undefined, 'test'), /writer, director, caption, video, line/) === '')
  check('no text is refused in words', refuses(() => styles.writeOwn(a.id, 'writer', '  ', undefined, 'test'), /No text was given/) === '')
  check('an unknown style is refused', refuses(() => styles.writeOwn('nobody', 'writer', '- x', undefined, 'test'), /./) === '')
  const cl = styles.clearOwn(a.id, 'caption', undefined, 'test')
  check('clearOwn takes the text for every model away and leaves the family version', cl.before.includes('MARK-A-CAP-ALL') && !rulesets.getRuleset([a.tag!])?.parts.caption && rulesets.getRuleset([a.tag!])?.captionFor?.['family:pictures-two']?.text.includes('MARK-A-CAP-FAM') === true)
  check('clearOwn of a style with no own rules does nothing', styles.clearOwn(styles.create('Style C', 'test').id, 'writer', undefined, 'test').before === '')

  // ---- 3. styles:rules as the page reads it
  packs.writeFamilyText('pictures-two', 'caption.rules', '- MARK-FAM2-INPLACE', 'in place', 'test')
  packs.writeFamilyText('pictures-one', 'caption.extra', '- MARK-FAM1-AFTER', 'after', 'test')
  const ra = await styleRules(a.id, { texts: true, page: true })
  const cap = ra.steps.find((s) => s.step === 'caption')!
  check('the page reading names the packs and families of the style', ra.picture.packName === 'Picture X' && ra.picture.familyName === 'Pictures two' && ra.video.packName === 'Video B' && ra.styles === styles.list().length, [ra.picture, ra.video, ra.styles])
  const shared = cap.texts.find((t) => t.of === 'caption.rules' && t.level === 'shared')!
  const fam = cap.texts.find((t) => t.of === 'caption.rules' && t.level === 'family')!
  check('rule isolation: the shared text of a generator block is archive, not told, and nothing is said to stand in its place', !shared.told && !!shared.archive && !shared.replacedBy, shared)
  check('the family text is archive too: its name, its edit place on the Rules page, told to no style', fam.name === 'Pictures two' && !!fam.archive && !fam.told && fam.edit?.at === 'caption.rules@family:pictures-two' && fam.reach?.styles === 0 && fam.reach.of === styles.list().length, fam)
  check('a shared text of a generator block is edited at its block and reaches no style', shared.edit?.at === 'caption.rules' && shared.reach?.styles === 0, shared)
  const own = cap.texts.find((t) => t.level === 'style')!
  check('the style\'s own caption rule worded for a family is not told (rule isolation: a caption part is told only as worded for the pack)', !own || !own.told, own)
  check('the step says where a new own rule of it is written: the version for the picture pack in use', cap.own?.part === 'caption' && !!cap.own.key && !cap.own.key.startsWith('family:') && cap.own.name === 'Picture X', cap.own)
  check('a step with one text for every model has no key for its own rule', ra.steps.find((s) => s.step === 'writer')!.own?.key === undefined && ra.steps.find((s) => s.step === 'writer')!.own?.part === 'writer')
  const rd = await styleRules('default', { texts: true, page: true })
  const fam1 = rd.steps.find((s) => s.step === 'caption')!.texts.find((t) => t.level === 'family')!
  check('the default style on the first family: its family text is archive, told to no style', fam1.name === 'Pictures one' && !!fam1.archive && !fam1.told && fam1.reach?.styles === 0, fam1)
  check('the own rules of the default style are its own', rd.steps.find((s) => s.step === 'writer')!.texts.some((t) => t.own && t.text?.includes('MARK-DEF-WRITER')))
  // a ruleset video part said in place of what is before it displaces the video.default block, as the motion prompt's writer is given it
  // (the block ships empty: it is given words here, as the lab would)
  const rules = await import('../src/server/rules')
  rules.setRule('video.default', '- MARK-VIDEO-DEFAULT', 'test')
  styles.writeOwn(a.id, 'video', '- MARK-A-VIDEO', undefined, 'test')
  let mp = (await styleRules(a.id, { texts: true, page: true })).steps.find((s) => s.step === 'motion_prompt')!
  check('the video.default block\'s shared text is archive: not told, whatever the ruleset says (rule isolation)', mp.texts.filter((t) => t.of === 'video.default' && t.characters).length > 0 && mp.texts.filter((t) => t.of === 'video.default' && t.characters).every((t) => !t.told && !!t.archive), mp.texts.map((t) => [t.of, t.level, t.told]))
  rulesets.writePart([a.tag!], 'video', '- MARK-A-VIDEO', true, 'test')
  mp = (await styleRules(a.id, { texts: true, page: true })).steps.find((s) => s.step === 'motion_prompt')!
  const vd = mp.texts.filter((t) => t.of === 'video.default' && t.characters)
  check('said in its place: every level of the video.default block is still archive and not told, nothing said to replace it', vd.length > 0 && vd.every((t) => !t.told && !!t.archive && !t.replacedBy), vd)
  const labMp = (await styleRules(a.id, { texts: true })).steps.find((s) => s.step === 'motion_prompt')!.texts
  check('and the lab\'s reading (without page) has none of the page\'s fields', labMp.every((t) => t.replacedBy === undefined && t.reach === undefined && t.edit === undefined))
  check('the lab\'s reading says the same of the video.default block: not told', labMp.filter((t) => t.of === 'video.default' && t.characters).length > 0 && labMp.filter((t) => t.of === 'video.default').every((t) => !t.told), labMp.map((t) => [t.of, t.level, t.told]))
  rulesets.saveTag({ name: 'evening', about: 'test', kind: 'always-on' }, 'test')
  rulesets.createRuleset(['evening'], 'test', 'test')
  rulesets.writePart(['evening'], 'caption', '- MARK-EVENING', undefined, 'test')
  const withTag = await styleRules(a.id, { texts: true, page: true, tags: ['evening'] })
  const ev = withTag.steps.find((s) => s.step === 'caption')!.texts.find((t) => t.level === 'tags')!
  check('with a tag of a moment: its ruleset at the level of other tags, edited at its tag; its general caption text archive, told to no style', !!ev && ev.edit?.at === 'tag:evening' && !ev.own && !!ev.archive && !ev.told && ev.reach?.styles === 0, ev)

  // ---- 4. styles:overview
  const still = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life', firstMessage: 'An apple on a table.' })
  const walk = await store.saveCharacter({ ...store.blankCharacter(), name: 'Park walk', firstMessage: 'A path in a park.', style: a.id })
  const idle = async (id: string): Promise<Chat> => {
    for (let i = 0; i < 1200; i++) {
      await new Promise((r) => setTimeout(r, 50))
      const c = await store.getChat(id)
      if (c && !c.establishing && !c.messages.some((m) => m.swipes.some((s) => s.status === 'writing' || s.status === 'directing' || notify.isWorking(s.id))) && Date.now() - lastAsked > 1000) return c
    }
    throw new Error('busy')
  }
  await idle((await pipeline.createChat(still.id)).id)
  await idle((await pipeline.createChat(walk.id)).id)
  await idle((await pipeline.createChat(still.id, a.id)).id)
  const ov = await stylepage.overview()
  const oa = ov.styles.find((x) => x.style.id === a.id)!
  const od = ov.styles.find((x) => x.style.id === 'default')!
  check('overview: every style, the default one first', ov.styles.length === styles.list().length && ov.styles[0].style.id === 'default')
  // a new chat names the style it was started in (pipeline.createChat): every chat here names one
  check('overview: the chats in a style, each named by the style it started in', oa.chats === 2 && oa.ownChats === 2 && od.chats === 1 && od.ownChats === 1, [oa.chats, oa.ownChats, od.chats, od.ownChats])
  check('overview: characters that start in a style', oa.cards === 1 && oa.ownCards === 1 && od.cards === 1, [oa.cards, od.cards])
  check('overview: the app\'s default', od.appDefault && !oa.appDefault && ov.appDefault === 'default')
  check('overview: what a style is made with, by pack and family name', oa.picture.workflow === 'pic-x' && oa.picture.pack?.name === 'Picture X' && oa.picture.family?.name === 'Pictures two' && oa.video.workflow === 'wf-b' && oa.video.pack?.id === packB && oa.video.family?.name === 'Videos two', [oa.picture, oa.video])
  check('overview: the default style is made with Settings\' picture workflow and values', od.picture.workflow === PICTURE_FIXTURE && od.picture.values.unet === 'model-a.safetensors' && od.video.workflow === 'wf-a', od.picture.values)
  check('overview: a style on another picture workflow reads the values kept with it, not the default style\'s', oa.picture.values.unet === '' && oa.picture.values.workflow === 'pic-x', oa.picture.values)
  await store.saveSettings({ style: a.id })
  const ov2 = await stylepage.overview()
  check('the app\'s default moved with Settings: characters that name none follow it, chats stay in the style they name', ov2.appDefault === a.id && ov2.styles.find((x) => x.style.id === a.id)!.chats === 2 && ov2.styles.find((x) => x.style.id === a.id)!.cards === 2, ov2.styles.map((x) => [x.style.id, x.chats, x.cards]))
  await store.saveSettings({ style: '' })

  // ---- 5. picture:options
  const settingsNow = await store.getSettings()
  const ask = (name: unknown) => pictures.pictureOptions(name, (c) => comfyMod.nodeOptions(settingsNow, c))
  asked.length = 0
  mostOpen = 0
  const px = await ask('pic-x')
  check('picture:options: the values the workflow takes', ['model', 'clip', 'lora', 'steps', 'sampler', 'scheduler'].every((v) => px.takes.includes(v)) && !px.takes.includes('vae') && !px.takes.includes('cfg'), px.takes)
  check('the choices of its own loaders, by placeholder, from their own node classes', JSON.stringify(px.options.model) === '["model-x1.gguf","model-x2.gguf"]' && JSON.stringify(px.options.clip) === '["encoder-x.gguf"]' && JSON.stringify(px.options.lora) === '["addon-x.safetensors"]' && JSON.stringify(px.options.sampler) === '["sampler-x"]' && !px.options.vae, px.options)
  check('each node class asked once, one at a time', JSON.stringify([...asked].sort()) === JSON.stringify(['ClipLoaderX', 'LoraLoaderX', 'SamplerX', 'UnetLoaderX']) && mostOpen === 1, { asked, mostOpen })
  check('the values kept with a workflow never in force: no files, nothing of the workflow in force', px.kept.unet === '' && px.kept.clip === '' && px.kept.vae === '' && px.kept.loras.length === 0 && px.comfy, px.kept)
  await store.saveSettings({ comfy: { ...(await store.savedSettings()).comfy, workflow: 'pic-x', unet: 'model-x2.gguf' } })
  await store.saveSettings({ comfy: { ...(await store.savedSettings()).comfy, workflow: PICTURE_FIXTURE } })
  const kept = await ask('pic-x')
  check('after it was in force, the values kept with it are what it had', kept.kept.unet === 'model-x2.gguf', kept.kept)
  check('and the workflow before it got its own back', (await store.savedSettings()).comfy.unet === 'model-a.safetensors' && (await ask(PICTURE_FIXTURE)).kept.unet === 'model-a.safetensors')
  const none = await ask('')
  check('picture:options of no workflow (""): it takes nothing and asks ComfyUI nothing', none.workflow === '' && none.takes.length === 0 && Object.keys(none.options).length === 0, none)
  comfyDown = true
  const down = await ask('pic-x')
  check('ComfyUI not answering: no lists, said so, and the kept values still there', !down.comfy && Object.keys(down.options).length === 0 && down.kept.unet === 'model-x2.gguf', down)
  comfyDown = false
  let threw = ''
  try {
    await ask('nowhere')
  } catch (e) {
    threw = e instanceof Error ? e.message : String(e)
  }
  check('an unknown workflow is refused, naming the adopted ones', /no adopted picture workflow "nowhere".*pic-x/.test(threw), threw)

  // ---- 6. the reads through the audit API
  const base = async (name: string, ...args: unknown[]): Promise<unknown> => {
    if (name === 'styles:overview') return stylepage.overview()
    if (name === 'picture:options') return ask(args[0])
    if (name === 'styles:rules') return styleRules(args[0], { step: args[1], tags: args[2], texts: true, page: true })
    throw new Error(`the test has no ${name}`)
  }
  const seenRules = await audit.call('styles:rules', [a.id], 0, base)
  const flatRules = JSON.stringify(seenRules.result)
  check('styles:rules (the page reading) through the gate: no wording that is not rated', !flatRules.includes('MARK-') && seenRules.screen.withheld.unrated > 0, { unrated: seenRules.screen.withheld.unrated })
  const sr = seenRules.result as { steps?: { texts: { level?: unknown; told?: unknown; reach?: { styles?: unknown } }[] }[] }
  check('and its levels, told and reach as they are', (sr.steps ?? []).flatMap((s) => s.texts).some((t) => t.level === 'family' && typeof t.told === 'boolean' && typeof t.reach?.styles === 'number'))
  const seenOv = await audit.call('styles:overview', [], 0, base)
  const so = seenOv.result as { styles?: { chats?: unknown; cards?: unknown; appDefault?: unknown; style?: { name?: unknown } }[] }
  check('styles:overview through the gate: counts as they are', Array.isArray(so.styles) && so.styles.length === styles.list().length && so.styles.every((x) => typeof x.chats === 'number' && typeof x.cards === 'number' && typeof x.appDefault === 'boolean'), so)
  check('and a name that is not rated is withheld', so.styles?.some((x) => typeof x.style?.name !== 'string') === true && seenOv.screen.withheld.unrated > 0, so.styles?.map((x) => x.style?.name))
  const seenOpt = await audit.call('picture:options', ['pic-x'], 0, base)
  const sop = seenOpt.result as { takes?: unknown; comfy?: unknown; options?: Record<string, unknown> }
  check('picture:options through the gate: answered, with its placeholders and the state of ComfyUI', Array.isArray(sop.takes) && sop.comfy === true && !!sop.options, sop)
  check('both reads are on the audit API\'s list of calls', (await audit.call('help', [], 0, base)).result !== undefined && JSON.stringify((await audit.call('help', [], 0, base)).result).includes('styles:overview') && JSON.stringify((await audit.call('help', [], 0, base)).result).includes('picture:options'))

  console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nall ${passed} passed`)
  comfy.close()
  model.close()
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
