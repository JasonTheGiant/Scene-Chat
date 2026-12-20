/**
 * A check of rule isolation, slice D (docs/rule-isolation.md): the server joins under the pages. On a
 * scratch data folder with made-up text models and a made-up ComfyUI, with made-up, harmless texts
 * (MARK-… lines) and no story content.
 * What it is for:
 * - the routes that wrote a family's text (packs:familyWrite, packs:familyClear) refuse in words and
 *   write nothing, as does styles:writeOwn / clearOwn with a family key (or a picture or motion prompt
 *   rule with no model), while a style's own rule for its model is written as before;
 * - the owner's own edit of a model's text (packs:ownerWrite) is written without a trial, with origin
 *   owner and marked untested, keeps where a copy came from, refuses @ lines that cannot be read, and its
 *   answer says it is untested; a copy from the archive is untested; take away; the opening source;
 * - packs:rules lists every model per input type with what is missing, and the archive;
 * - pack_use needs style: refused in words without it and nothing written; "default" writes Settings;
 *   another style writes only that style's own video values (settings.json byte for byte as it was);
 * - a character's greeting is written with the tags of the style its new chats start in: Settings'
 *   default chat tags for the default style only, a style's own tag for another (pipeline.firstMessageTags
 *   and a real reviseField call, whose writer prompt a made-up text model reads).
 * Pictures go through picturefixtures.ts's made-up picture workflow, adopted and set (the app has no built-in graph).
 * Run: SCENECHAT_DATA=<an empty scratch folder> node --import tsx scripts/isolationpagestest.ts
 */
import { createServer, type Server } from 'node:http'
import { adoptPictureFixtures, fixtureComfy } from './picturefixtures'
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'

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

// a made-up ComfyUI that answers what the app asks before anything is made (nothing is rendered here)
const comfy = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const json = (v: unknown): void => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(v))
  }
  if (url.pathname === '/system_stats') return json({ devices: [{ name: 'test', vram_free: 1, vram_total: 2 }], system: { argv: [] } })
  if (url.pathname === '/queue') return json({ queue_running: [], queue_pending: [] })
  if (url.pathname.startsWith('/object_info')) return json({})
  res.writeHead(404)
  res.end()
})

// a made-up text model: every system prompt it is sent is kept, and it answers with a made-up line
const systems: string[] = []
const model = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const json = (v: unknown): void => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(v))
    }
    if (url.pathname.endsWith('/models'))
      return json({ data: ['fake/writer', 'fake/director', 'fake/caption'].map((id) => ({ id, name: id, context_length: 200000, architecture: { input_modalities: ['text'] }, supported_parameters: [], pricing: { prompt: '0', completion: '0' } })) })
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404)
      return res.end()
    }
    const asked = JSON.parse(body) as { stream?: boolean; messages: { role: string; content: unknown }[] }
    systems.push(asked.messages.filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n'))
    const content = 'A red apple lies on the table.'
    if (asked.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ provider: 'Made-up', choices: [{ delta: { content } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`)
      return void res.end('data: [DONE]\n\n')
    }
    json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })
  })
})

const listen = (s: Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)))
const threw = (f: () => unknown): string => {
  try {
    f()
    return ''
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

async function main(): Promise<void> {
  const comfyPort = await listen(comfy)
  const modelPort = await listen(model)
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  const store = await import('../src/server/store')
  const videos = await import('../src/server/video')
  const pipeline = await import('../src/server/pipeline')
  const rulesets = await import('../src/server/rulesets')
  const styles = await import('../src/server/styles')
  const packs = await import('../src/server/packs')
  const modelrules = await import('../src/server/modelrules')
  const { DEFAULT_STYLE } = await import('../src/shared/styles')
  const { callTool } = await import('../src/lab/tools')
  const { loadConfig } = await import('../src/lab/config')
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
  const settingsFile = join(store.libraryDir(), 'settings.json')
  const readBack = JSON.parse(readFileSync(settingsFile, 'utf8')) as { comfy: { url: string } }
  if (readBack.comfy.url !== `http://127.0.0.1:${comfyPort}`) throw new Error(`settings.json holds the ComfyUI address ${readBack.comfy.url}, not the made-up one: stopped before anything ran.`)
  const onDisk = (): string => readFileSync(settingsFile, 'utf8')

  type Graph = Record<string, { class_type?: string; inputs?: Record<string, unknown> }>
  const videoGraph = (unet: string, end = false): Graph => ({
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unet } },
    '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
    ...(end ? { '7': { class_type: 'LoadImage', inputs: { image: '{{endImage}}' } } } : {}),
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
    '5': { class_type: 'EmptyVideoLatent', inputs: { width: '{{width}}', height: '{{height}}', length: '{{frames}}' } },
    '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
  })
  await videos.adoptVideoWorkflow({ name: 'wf-a', description: 'test', graph: videoGraph('video-a.safetensors') })
  await videos.adoptVideoWorkflow({ name: 'wf-b', description: 'test', graph: videoGraph('video-b.safetensors') })
  const vbase = videos.cleanVideoSettings((await store.getSettings()).video)
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'wf-a', seconds: 5, fps: 24 }), parts: 1 }) })
  await packs.ensure(await store.getSettings(), rulesets.library(), 'test')
  await packs.create({ name: 'Video model B', workflow: 'wf-b', about: 'A made-up video model.' }, 'test')
  packs.ensurePictures('test')
  const packA = packs.ofWorkflow('wf-a')?.id
  const packB = packs.ofWorkflow('wf-b')?.id
  check('the two made-up video workflows are each in a pack', !!packA && !!packB && packA !== packB, { packA, packB })

  // ---- 1. a family's text: the routes refuse in words, and nothing is written
  // a family's text from before (as a library of before rule isolation has one): written by the server's own function, which the routes no longer call
  packs.describe(packA!, { family: 'Made-up family' }, 'test')
  packs.writeFamilyText('made-up-family', 'video.rules', '- MARK-FAMILY', 'after', 'test')
  const packsFile = (): string => JSON.stringify(packs.library())
  const before = packsFile()
  let m = threw(() => modelrules.familiesRetired('written'))
  check('packs:familyWrite is refused in words: families are retired, copy into a model, nothing written', /Families of models are retired/.test(m) && /Copy to a model/.test(m) && /Nothing was written/.test(m), m)
  m = threw(() => modelrules.familiesRetired('taken away'))
  check('packs:familyClear is refused in words, nothing taken away', /Families of models are retired/.test(m) && /Nothing was taken away/.test(m), m)
  check('and the packs are as they were', packsFile() === before)
  const index = readFileSync(join(process.cwd(), 'src', 'server', 'index.ts'), 'utf8')
  check("the routes call the refusal, and the page's calls of them are gone", /handle\('packs:familyWrite', \(\) => modelrules\.familiesRetired\('written'\)\)/.test(index) && /handle\('packs:familyClear', \(\) => modelrules\.familiesRetired\('taken away'\)\)/.test(index))
  const pageApi = readFileSync(join(process.cwd(), 'src', 'renderer', 'src', 'api.ts'), 'utf8')
  check('the renderer has no call of packs:familyWrite or packs:familyClear', !/packs:familyWrite|packs:familyClear/.test(pageApi))

  // ---- 2. a style's own rule: a family key refused at the route, a model's key written
  const second = styles.create('Second look', 'test')
  m = threw(() => modelrules.ownRuleKey('video', 'family:anything', 'written'))
  check('styles:writeOwn with a family key is refused in words', /Families of models are retired/.test(m) && /Nothing was written/.test(m), m)
  m = threw(() => modelrules.ownRuleKey('caption', undefined, 'written'))
  check('styles:writeOwn of the picture prompt with no model is refused in words', /worded for one model/.test(m) && /Nothing was written/.test(m), m)
  m = threw(() => modelrules.ownRuleKey('video', 'family:x', 'taken away'))
  check('styles:clearOwn with a family key is refused in words', /Nothing was taken away/.test(m), m)
  check('a writer rule needs no model, a video rule with a pack id passes', !threw(() => modelrules.ownRuleKey('writer', undefined, 'written')) && !threw(() => modelrules.ownRuleKey('video', packA, 'written')))
  check('index.ts checks the key before styles.writeOwn and clearOwn', /modelrules\.ownRuleKey\(part, key, 'written'\)\s*\r?\n\s*return styles\.writeOwn/.test(index) && /modelrules\.ownRuleKey\(part, key, 'taken away'\)\s*\r?\n\s*return styles\.clearOwn/.test(index))

  // ---- 3. the owner's own edit of a model's text
  let w = modelrules.ownerWrite(packA, 'video.rules', 'main', '- MARK-OWNER-ONE')
  let t = packs.library().find((p) => p.id === packA)!.wording['video.rules']
  check('ownerWrite writes the text with origin owner, marked untested', t?.text === '- MARK-OWNER-ONE' && t.origin === 'owner' && t.untested === true && t.changedBy === 'the owner', t)
  check('and its answer says it is untested and why', w.untested === true && /untested on this model/.test(w.says) && /trial/.test(w.says) && w.after === '- MARK-OWNER-ONE'.length, w)
  w = modelrules.ownerWrite(packA, 'video.rules', 'end', '- MARK-OWNER-END')
  t = packs.library().find((p) => p.id === packA)!.wording['video.rules#end']
  check('ownerWrite writes for an input type (first-and-last) under its own key', t?.text === '- MARK-OWNER-END' && t.untested === true && w.key === 'video.rules#end', { t, w })
  const probe = '@when nothing-that-is-known\n- MARK-AT-LINE'
  const atProblems = (await import('../src/server/rules')).problemsWith('caption.rules', probe)
  const picPack = packs.library().find((p) => p.kind === 'picture')?.id
  if (atProblems.length && picPack) {
    const was = JSON.stringify(packs.library().find((p) => p.id === picPack)!.wording)
    m = threw(() => modelrules.ownerWrite(picPack, 'caption.rules', 'main', probe))
    check('ownerWrite refuses @ lines that cannot be read, writing nothing', /lines starting with @/.test(m) && /Nothing was written/.test(m) && JSON.stringify(packs.library().find((p) => p.id === picPack)!.wording) === was, m)
  } else check('a picture pack is there to check @ lines on', !!picPack && atProblems.length > 0, { picPack, atProblems })
  m = threw(() => modelrules.ownerWrite(packA, 'video.rules', 'main', '   '))
  check('ownerWrite of an empty text is refused in words', /No text was given/.test(m) && /Nothing was written/.test(m), m)
  m = threw(() => modelrules.ownerWrite(packA, 'writer.rules', 'main', '- x'))
  check('ownerWrite of a block that is no model rule is refused in words', /is not a block a model has its own text of/.test(m), m)

  // a copy from the archive (the shared text) into the other model, then edited: untested, and where it came from is kept
  const c = modelrules.ownerCopy({ from: 'archive', to: packB, input: 'main', blocks: ['video.rules'] })
  t = packs.library().find((p) => p.id === packB)!.wording['video.rules']
  check('a copy from the archive is untested on the model, with origin copied and where it came from', c.written.length === 1 && t?.origin === 'copied' && t.copiedFrom === 'archive' && t.untested === true, { c, t })
  modelrules.ownerWrite(packB, 'video.rules', 'main', '- MARK-EDITED-COPY')
  t = packs.library().find((p) => p.id === packB)!.wording['video.rules']
  check('an edited copy keeps where it was copied from, untested, origin owner', t?.origin === 'owner' && t.copiedFrom === 'archive' && t.untested === true, t)
  m = threw(() => modelrules.ownerCopy({ from: packA, to: packB, input: 'main', blocks: ['video.rules'] }))
  check('a copy over a text the model has is refused without overwrite', /overwrite|has its own|already/i.test(m), m)
  modelrules.ownerClear(packA, 'video.rules', 'end')
  check('ownerClear takes the text for that input type away', !packs.library().find((p) => p.id === packA)!.wording['video.rules#end'])
  const o = modelrules.ownerOpening(packA, 'converted')
  check('ownerOpening sets where the opening comes from', o.now === 'converted' && packs.library().find((p) => p.id === packA)!.video.opening === 'converted', o)
  m = threw(() => modelrules.ownerOpening(packA, 'staging'))
  check('ownerOpening refuses what is not built, in words', /not built/.test(m) && /Nothing was changed/.test(m), m)

  // ---- 4. what the Rules page reads
  const view = await modelrules.modelRules()
  const a = view.models.find((x) => x.id === packA)
  const aMain = a?.inputs.find((i) => i.input === 'main')
  check('packs:rules lists each model with its input types and its texts', !!a && a.kind === 'video' && a.inputs.map((i) => i.input).join() === 'main,end,extend' && !!aMain?.texts.some((x) => x.block === 'video.rules' && x.origin === 'owner' && x.untested), a)
  check('and what a turn of each input type has no text of', !!aMain && aMain.missing.includes('video.opening') && !aMain.missing.includes('video.rules'), aMain?.missing)
  check('and the styles each model makes turns for', !!a?.styles.some((s) => s.id === DEFAULT_STYLE), a?.styles)
  check('the archive holds the shared texts and the family text, each told to no turn', view.archive.some((x) => x.block === 'video.rules' && x.from === 'archive') && view.archive.some((x) => x.from.startsWith('archive:family:')), view.archive.map((x) => x.from))
  check('the generator blocks are listed with their kind', view.blocks.some((b) => b.id === 'caption.rules' && b.kind === 'picture') && view.blocks.some((b) => b.id === 'video.dialogue' && b.kind === 'video'))

  // ---- 5. pack_use needs style
  const run = {
    id: 'test-run',
    dir: join(data!, 'lab-run'),
    config: { ...(await loadConfig()), maxRenders: 50 },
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
  let disk = onDisk()
  let r = await call('pack_use', { pack: packB, slot: 'standard' })
  check('pack_use without style is refused in words', /pack_use needs style/.test(err(r)) && /NOTHING WAS SET/.test(err(r)), err(r) || r)
  check('and settings.json is byte for byte as it was', onDisk() === disk)
  r = await call('pack_use', { pack: packB, slot: 'standard', style: 'no-such-style' })
  check('pack_use with a style there is not is refused in words', /There is no style/.test(err(r)), err(r) || r)
  r = await call('pack_use', { pack: packB, slot: 'standard', style: second.id })
  const secondNow = styles.need(second.id)
  check("pack_use with another style writes that style's own video workflow", !err(r) && (secondNow.video as { workflow?: string } | undefined)?.workflow === 'wf-b' && r.style?.id === second.id, err(r) || { r, video: secondNow.video })
  check('and settings.json is byte for byte as it was', onDisk() === disk)
  r = await call('pack_use', { pack: packB, slot: 'standard', style: 'default' })
  const std = videos.profileOf(videos.cleanVideoSettings((await store.savedSettings()).video), 'standard')
  check('pack_use with "default" writes Settings', !err(r) && std.workflow === 'wf-b' && r.style?.id === DEFAULT_STYLE, err(r) || std)
  disk = onDisk()
  r = await call('pack_use', { pack: packB, slot: 'high', style: 'default' })
  check('pack_use with slot high is still refused first, in words', /no high quality profile any more/.test(err(r)) && onDisk() === disk, err(r) || r)

  // ---- 6. a character's greeting is written with the tags of its style
  rulesets.saveTag({ name: 'plain-default-tag', about: 'a made-up tag for this check', kind: 'always-on' }, 'test')
  rulesets.createRuleset(['plain-default-tag'], 'test', 'test')
  rulesets.writePart(['plain-default-tag'], 'writer', '- MARK-DEFAULT-WRITER', undefined, 'test')
  await store.saveSettings({ chatTags: ['plain-default-tag'] })
  const own = styles.writeOwn(second.id, 'writer', '- MARK-SECOND-WRITER', undefined, 'test')
  const settings = await store.getSettings()
  const defTags = pipeline.firstMessageTags(styles.need(DEFAULT_STYLE), settings)
  const secTags = pipeline.firstMessageTags(styles.need(second.id), settings)
  check("the default style's greeting carries Settings' default chat tags", defTags.includes('plain-default-tag'), defTags)
  check("another style's greeting carries its own tag and not Settings' default chat tags", secTags.includes(own.tag) && !secTags.includes('plain-default-tag'), secTags)
  const inDefault = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life', scenario: 'A kitchen at noon.', firstMessage: 'A red apple lies on the table.' })
  const inSecond = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life two', scenario: 'A kitchen at noon.', firstMessage: 'A red apple lies on the table.', style: second.id })
  let mark = systems.length
  await pipeline.reviseField(inSecond, 'firstMessage', 'Make it shorter.')
  let said = systems.slice(mark).join('\n')
  check("a greeting of a card in another style is written with that style's writer rule", /MARK-SECOND-WRITER/.test(said), said.length)
  check("and without the default chat tags' writer rule of Settings", !/MARK-DEFAULT-WRITER/.test(said))
  mark = systems.length
  await pipeline.reviseField(inDefault, 'firstMessage', 'Make it shorter.')
  said = systems.slice(mark).join('\n')
  check("a greeting of a card in the default style is written with Settings' default chat tags", /MARK-DEFAULT-WRITER/.test(said) && !/MARK-SECOND-WRITER/.test(said), said.length)

  console.log(`\n${failed ? `${failed} FAILED, ` : ''}${passed} passed, ${failed} failed`)
  // a moment for the made-up model's keep-alive sockets to wind down: an exit while they close trips an assertion in libuv on Windows
  comfy.closeAllConnections()
  model.closeAllConnections()
  await new Promise((r) => setTimeout(r, 1500))
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
