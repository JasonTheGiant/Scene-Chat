/**
 * A check of a style's mark (Style.privacy, docs/architecture.md "A style's mark"): a style marked
 * private makes everything of its chats private at once (its pictures as they are made, rated by
 * "style"; its chat whole to the gate; its media refused by the audit API; its chat file named
 * -private), a style marked public is a label only, the lab sets a mark with style_create and
 * style_write and cannot lift a private one, a copy and a style file keep it. On a scratch data folder
 * with a made-up ComfyUI, made-up text models and made-up, harmless chats.
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/styleprivacytest.ts
 */
import { createServer, type Server } from 'node:http'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Chat, Swipe } from '../src/shared/types'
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

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
let lastAsked = Date.now()
type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>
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
        UNETLoader: { unet_name: [['model-a.safetensors', 'model-b.safetensors', 'family-one.safetensors', 'family-two.safetensors'], {}] },
        CheckpointLoaderSimple: { ckpt_name: [['family-one.safetensors', 'family-two.safetensors'], {}] },
        CLIPLoader: { clip_name: [['clip.safetensors', 'family-clip.safetensors'], {}] },
        VAELoader: { vae_name: [['vae.safetensors', 'family-vae.safetensors'], {}] },
        LoraLoader: { lora_name: [['addon-a.safetensors'], {}] },
        KSampler: { sampler_name: [['euler', 'heun'], {}], scheduler: [['simple', 'karras'], {}] }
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
      return json({ [id]: { status: { completed: true, status_str: 'success' }, outputs: { '9': { images: [{ filename: `${id}.png`, subfolder: '', type: 'temp' }] } } } })
    }
    if (url.pathname === '/view') {
      // every picture its own bytes, as real ones are: a rating goes by the file
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(Buffer.concat([PNG, Buffer.from(url.searchParams.get('filename') ?? '')]))
    }
    res.writeHead(404)
    res.end()
  })
})

/** Whether the made-up director finds the alternate "night" to hold of the next picture. */
let nightNow = false
const captionSystems: string[] = []
const JOBS: [RegExp, string][] = [
  [/You are the DIRECTOR/, 'director'],
  [/You write the image caption/, 'caption'],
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
    if (job === 'writer') return say('The lantern glows beside the window.')
    if (job === 'director')
      return say(
        JSON.stringify({
          analysis: 'The lantern is lit.',
          scene: { location: 'a cabin', time: 'evening', present: 'nobody', mood: 'calm', description: 'A wooden table.' },
          scene_changed: false,
          look: '',
          look_changed: false,
          outfit: [],
          memory: [],
          beat: 'The lantern glows.',
          guidance: '',
          image: { generate: true, aspect: 'square', character: 'absent', figures: [], prompt: 'A lantern on a wooden table by a window.', motion: 'The flame flickers.', shots: 'take', night: nightNow, video_night: nightNow }
        })
      )
    if (job === 'caption') {
      captionSystems.push(system)
      return say('Caption: a lantern on a wooden table by a window.')
    }
    return say('A plain still life of a pear on a plate.')
  })
})

const listen = (s: Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)))
const nodesOf = (g: Graph, type: string): Graph[string][] => Object.values(g).filter((n) => n.class_type === type)
const modelOf = (g: Graph): string => String(nodesOf(g, 'CheckpointLoaderSimple')[0]?.inputs.ckpt_name ?? nodesOf(g, 'UNETLoader')[0]?.inputs.unet_name ?? '')
const stepsOf = (g: Graph): unknown => nodesOf(g, 'KSampler')[0]?.inputs.steps

/** A made-up second family: one file holds model, text encoder and VAE. */
const familyGraph = (): Graph => ({
  '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '{{model}}' } },
  '3': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: '{{prompt}}' } },
  '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: '{{negative}}' } },
  '5': { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}', batch_size: 1 } },
  '6': { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['3', 0], negative: ['4', 0], latent_image: ['5', 0], seed: '{{seed}}', steps: '{{steps}}', cfg: '{{cfg}}', sampler_name: '{{sampler}}', scheduler: '{{scheduler}}', denoise: 1 } },
  '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['1', 2] } },
  '9': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: 'made' } }
})

async function main(): Promise<void> {
  const comfyPort = await listen(comfy)
  const modelPort = await listen(model)
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  const store = await import('../src/server/store')
  const pictures = await import('../src/server/pictures')
  const pipeline = await import('../src/server/pipeline')
  const notify = await import('../src/server/notify')
  const rulesets = await import('../src/server/rulesets')
  const packs = await import('../src/server/packs')
  const styles = await import('../src/server/styles')
  const stylemodels = await import('../src/server/stylemodels')
  const { laidOver, wholeValues } = await import('../src/server/stylescope')
  const { withTrialInputs } = await import('../src/server/trialinputs')
  const { pictureSettingsFor } = await import('../src/shared/alternates')
  const { callTool } = await import('../src/lab/tools')
  const { loadConfig } = await import('../src/lab/config')
  type Run = import('../src/lab/tools').Run

  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(pictures, {})
  pictures.adoptPictureWorkflow({ name: 'family-x', description: 'a made-up family', graph: familyGraph() })
  await store.saveSettings({
    comfy: { ...first.comfy, url: `http://127.0.0.1:${comfyPort}`, ...fixtureComfy({}), unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors', steps: 12, loras: [], livePreview: false },
    openrouter: { ...first.openrouter, writerModel: 'fake/writer', directorModel: 'fake/director', imagePromptModel: 'fake/caption', modelHistory: ['fake/writer', 'fake/director', 'fake/caption'] },
    decisions: { ...first.decisions, pictures: 'off' }
  })
  packs.ensurePictures('test')
  rulesets.saveTag({ name: 'night', about: 'Moonlit scenes', kind: 'alternate', when: 'The scene is lit only by moonlight.', alternate: { private: true } }, 'test')

  // ---- 1. the profile laid over the picture settings
  const s0 = await store.getSettings()
  check('an alternate with no profile: the settings as they are', pictureSettingsFor(s0, 'night') === s0 && pictureSettingsFor(s0, undefined) === s0)
  const withProfile = { ...s0, comfy: { ...s0.comfy, referenceWorkflow: 'some-ref', byAlternate: { night: { workflow: 'family-x', unet: 'family-two.safetensors', steps: 25 } } } }
  const laid = pictureSettingsFor(withProfile, 'night')
  check('a profile with a workflow is laid over: its workflow, model and numbers, the rest as it was', laid.comfy.workflow === 'family-x' && laid.comfy.unet === 'family-two.safetensors' && laid.comfy.steps === 25 && laid.comfy.cfg === s0.comfy.cfg, laid.comfy)
  check('and its reference workflow is its own: none when it names none', laid.comfy.referenceWorkflow === '')
  check('laid over again it gives the same', JSON.stringify(pictureSettingsFor(laid, 'night').comfy) === JSON.stringify(laid.comfy))
  check('another alternate, or none, is not touched', pictureSettingsFor(withProfile, 'other') === withProfile && pictureSettingsFor(withProfile, undefined) === withProfile)
  check('a profile without a workflow is none', pictureSettingsFor({ ...s0, comfy: { ...s0.comfy, byAlternate: { night: { workflow: '', unet: 'family-two.safetensors' } } } }, 'night').comfy.unet === 'model-a.safetensors')

  // ---- 2. the lab sets it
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
      return { error: (e as Error).message }
    }
  }
  const refused = (r: Record<string, any>): string => String(r.error ?? '')
  const gate = await import('../src/server/gate')
  const audit = await import('../src/server/audit')
  const stylefile = await import('../src/server/stylefile')
  void stylemodels
  void laidOver
  void wholeValues
  void withTrialInputs
  void pictureSettingsFor
  void captionSystems
  void modelOf
  void stepsOf
  void nightNow
  void existsSync

  const idle = async (chatId: string): Promise<Chat> => {
    for (let i = 0; i < 2400; i++) {
      await new Promise((r) => setTimeout(r, 50))
      const chat = await store.getChat(chatId)
      if (!chat) throw new Error('the chat is gone')
      const busy = chat.establishing || chat.messages.some((m) => m.swipes.some((s) => s.status === 'writing' || s.status === 'directing' || notify.isWorking(s.id) || ['queued', 'running'].includes(s.image?.status ?? '')))
      if (!busy && Date.now() - lastAsked > 1500) return chat
    }
    throw new Error('the chat was still busy after two minutes')
  }
  const lastReply = (chat: Chat): Swipe => {
    const m = [...chat.messages].reverse().find((x) => x.role === 'assistant')!
    return m.swipes[m.sel]
  }

  // ---- 1. the mark on a style
  const plain = styles.put({ id: 'plain', name: 'Plain', about: 'A made-up style.' }, 'test')
  check('a style is not marked unless it is', plain.privacy === undefined)
  check('the owner marks one private', styles.put({ id: 'plain', privacy: 'private' }, 'test').privacy === 'private' && styles.get('plain')?.privacy === 'private')
  check('and takes the mark away with null', styles.put({ id: 'plain', privacy: null }, 'test').privacy === undefined)
  let threw = ''
  try {
    styles.put({ id: 'plain', privacy: 'secret' }, 'test')
  } catch (e) {
    threw = (e as Error).message
  }
  check('a mark that is neither is refused', /"private" or "public"/.test(threw) && styles.get('plain')?.privacy === undefined, threw)
  check('the default style can be marked too', styles.put({ id: 'default', privacy: 'public' }, 'test').privacy === 'public')
  styles.put({ id: 'default', privacy: null }, 'test')

  // ---- 2. the lab
  let r = await call('style_create', { name: 'Hidden', about: 'A made-up style.', reason: 'test', private: true })
  check('style_create with private: true is refused in words, pointing at privacy, and nothing is made', /privacy/.test(refused(r)) && /NOTHING/.test(refused(r)) && !styles.list().some((s) => s.name === 'Hidden'), r)
  r = await call('style_create', { name: 'Hidden', about: 'A made-up style.', reason: 'test', privacy: 'secret' })
  check('a mark that is neither is refused', /privacy arrived as/.test(refused(r)) && !styles.list().some((s) => s.name === 'Hidden'), r)
  r = await call('style_create', { name: 'Hidden', about: 'A made-up style.', reason: 'test', privacy: 'private' })
  const hidden = styles.list().find((s) => s.name === 'Hidden')
  check('style_create with privacy "private" makes a style marked private, and says what that does', !r.error && hidden?.privacy === 'private' && /Marked private/.test(String(r.privacy)), r)
  r = await call('style_write', { style: 'plain', privacy: 'public', reason: 'test' })
  check('style_write marks a style public, and says the screen still checks it', !r.error && styles.get('plain')?.privacy === 'public' && /still checks/.test(String(r.privacy)), r)
  r = await call('style_write', { style: 'plain', privacy: '', reason: 'test' })
  check('"" takes a public mark away', !r.error && styles.get('plain')?.privacy === undefined, r)
  r = await call('style_write', { style: hidden!.id, privacy: 'public', reason: 'test' })
  check('the lab cannot take a private mark away (public)', /only the owner/.test(refused(r)) && styles.get(hidden!.id)?.privacy === 'private', r)
  r = await call('style_write', { style: hidden!.id, privacy: '', reason: 'test' })
  check('nor with ""', /only the owner/.test(refused(r)) && styles.get(hidden!.id)?.privacy === 'private', r)
  r = await call('style_write', { style: hidden!.id, about: 'Still made up.', reason: 'test' })
  check('a write without privacy keeps the mark', !r.error && styles.get(hidden!.id)?.privacy === 'private', r)
  r = await call('style_write', { style: 'plain', image: { private: true }, reason: 'test' })
  check('image.private is refused, naming it', /image\.private/.test(refused(r)), r)
  r = await call('style_duplicate', { style: hidden!.id, name: 'Hidden copy', privacy: 'public' })
  check('style_duplicate takes no mark', /takes no mark/.test(refused(r)), r)
  r = await call('style_duplicate', { style: hidden!.id, name: 'Hidden copy', reason: 'test' })
  check('a copy of a private style is private', !r.error && styles.get(String(r.made))?.privacy === 'private', r)
  const listed = await call('style_list', {})
  check('style_list shows each mark', (listed.styles as Record<string, unknown>[]).some((x) => x.style === hidden!.id && x.privacy === 'private') && (listed.styles as Record<string, unknown>[]).some((x) => x.style === 'plain' && /not marked/.test(String(x.privacy))), listed.styles)
  r = await call('set_alternate_picture', { style: 'default', alternate: 'night', workflow: 'family-x', private: true })
  check('a picture model is still never private: refused, pointing at the style\'s mark', /never private or public/.test(refused(r)) && /style_write privacy/.test(refused(r)), r)

  // ---- 3. a chat in a private style
  const card = await store.saveCharacter({ ...store.blankCharacter(), name: 'Lantern', appearance: 'A brass lantern.', scenario: 'A cabin at evening.', firstMessage: 'A lantern stands on the table.' })
  const priv = await pipeline.createChat(card.id, hidden!.id)
  const open = await pipeline.createChat(card.id, 'plain')
  await idle(priv.id)
  await idle(open.id)
  await pipeline.send(priv.id, 'Light it.', { kind: 'image' })
  await pipeline.send(open.id, 'Light it.', { kind: 'image' })
  const privChat = await idle(priv.id)
  const openChat = await idle(open.id)
  const pImg = lastReply(privChat).image
  const oImg = lastReply(openChat).image
  check('a picture made in a private style is private at once, by "style"', pImg?.status === 'done' && pImg.rating === 'private' && pImg.ratedBy === 'style', pImg)
  check('one made in an unmarked style is not', oImg?.status === 'done' && oImg.ratedBy !== 'style' && oImg.rating !== 'private', oImg)

  // the gate: what a moderated reader is handed
  const hid = await gate.hiddenIds('engineer')
  check('the chat is not hidden (it is private, which is another thing)', !hid.has(priv.id))
  check('the gate knows the chat in the private style, and not the other', gate.privateChatIds().has(priv.id) && !gate.privateChatIds().has(open.id))
  const seen = gate.reveal(privChat, { hiddenIds: hid })
  const text = JSON.stringify(seen.value)
  check('every text of it is withheld as private, unasked', seen.withheld.private > 0 && seen.withheld.unrated === 0 && seen.unrated.length === 0 && !/lantern/i.test(text), seen.withheld)
  check('its ids and numbers are still handed over', text.includes(priv.id) && text.includes(privChat.messages[0].id))
  const loose = gate.reveal(privChat, { hiddenIds: hid, onlyHidden: true })
  check('a reader that may read private content is handed it', /lantern/i.test(JSON.stringify(loose.value)))
  const styleSeen = gate.reveal(styles.get(hidden!.id))
  check('the style record marked private is withheld as private, its mark handed over', styleSeen.withheld.private > 0 && /"privacy":"private"/.test(JSON.stringify(styleSeen.value)) && !/Still made up/.test(JSON.stringify(styleSeen.value)), styleSeen.value)
  const otherSeen = gate.reveal(openChat, { hiddenIds: hid })
  check('the chat in the unmarked style is rated as before (nothing private by style)', otherSeen.withheld.private === 0, otherSeen.withheld)

  // the audit API's media
  const pFile = join(store.chatDir(priv.id), pImg!.file!)
  const served = await audit.media(`chats/${priv.id}/${pImg!.file}`, pFile)
  check('the audit API refuses its picture as private, by style', !served.serve && served.status === 403 && (served as { body: Record<string, unknown> }).body.withheld === 'private' && (served as { body: Record<string, unknown> }).body.ratedBy === 'style', served)

  // the chat's file: named -private
  const files = readdirSync(store.chatDir(priv.id))
  check('its chat file is named -private', files.includes('chat-private.json') && !files.includes('chat.json'), files)

  // ---- 4. moved to an unmarked style, the turns made in the private one keep it private
  await pipeline.setStyle(priv.id, 'plain')
  await gate.hiddenIds('engineer')
  check('a chat moved out of a private style is still private: a turn of it was made there', gate.privateChatIds().has(priv.id))

  // ---- 5. marked after the fact, and lifted by the owner
  styles.put({ id: 'plain', privacy: 'private' }, 'the owner')
  await gate.hiddenIds('engineer')
  check('marking a style private makes its existing chats private to the gate at once', gate.privateChatIds().has(open.id))
  const oFile = join(store.chatDir(open.id), oImg!.file!)
  const servedO = await audit.media(`chats/${open.id}/${oImg!.file}`, oFile)
  check('and the audit API refuses their pictures, whatever they were rated', !servedO.serve && (servedO as { body: Record<string, unknown> }).body.withheld === 'private', servedO)
  styles.put({ id: 'plain', privacy: null }, 'the owner')
  await gate.hiddenIds('engineer')
  check('lifted by the owner, that chat is not private by style any more', !gate.privateChatIds().has(open.id))

  // ---- 6. a style file keeps the mark
  const bundle = await stylefile.exportStyle(hidden!.id, 'test')
  check('a style file carries the mark', bundle.style.privacy === 'private', bundle.style)
  try {
    const brought = await stylefile.importStyle(JSON.stringify(bundle), { name: 'rename', tag: 'own', picture: { pack: 'copy', workflows: 'rename', family: 'mine' }, video: { pack: 'copy', workflows: 'rename', family: 'mine' } }, 'test')
    check('and a style brought in from it is marked private', brought.style.privacy === 'private' && brought.style.id !== hidden!.id, brought.style)
  } catch (e) {
    check('and a style brought in from it is marked private', false, (e as Error).message)
  }

  // ---- 7. the built-in styles: Default Public and Default Private
  const { defaultStyle } = await import('../src/shared/styles')
  check('the default style of a library without one is Default Public, marked public', defaultStyle().name === 'Default Public' && defaultStyle().privacy === 'public', defaultStyle())
  styles.put({ id: 'default', name: 'Default', privacy: null }, 'test')
  const said = styles.ensure('test')
  const def = styles.get('default')!
  const dp = styles.get('default-private')
  check('the start renames the default style named as before to Default Public, and marks it public', def.name === 'Default Public' && def.privacy === 'public', { def, said })
  check('and makes Default Private, marked private, with a tag of its own', !!dp && dp.name === 'Default Private' && dp.privacy === 'private' && dp.tag === 'default-private' && !!rulesets.library().tags.find((t) => t.name === 'default-private'), dp)
  check('made with a copy of Settings\' picture model', dp?.image?.workflow === (await store.savedSettings()).comfy.workflow && !!dp?.image?.workflow, dp?.image)
  styles.put({ id: 'default', name: 'Mine', privacy: null }, 'test')
  check('a second start changes nothing: the owner\'s name and mark stand', styles.ensure('test').length === 0 && styles.get('default')?.name === 'Mine' && styles.get('default')?.privacy === undefined)
  styles.put({ id: 'default-private', image: { workflow: '' } }, 'test')
  check('(made up: Default Private without a picture model)', !styles.get('default-private')?.image?.workflow)
  await store.saveSettings({ comfy: { steps: 13 } as never })
  check('while it has none, a write of Settings gives it Settings\' picture model, as its own', styles.get('default-private')?.image?.workflow === (await store.savedSettings()).comfy.workflow && styles.get('default-private')?.image?.steps === 13, styles.get('default-private')?.image)
  styles.put({ id: 'default-private', image: { workflow: 'family-x' } }, 'test')
  await store.saveSettings({ comfy: { steps: 14 } as never })
  check('once it has one, Settings do not reach it', styles.get('default-private')?.image?.workflow === 'family-x', styles.get('default-private')?.image)
  let removeSaid = ''
  try {
    styles.remove('default-private', 'the owner')
  } catch (e) {
    removeSaid = (e as Error).message
  }
  check('Default Private cannot be removed, and says why', /built in and cannot be removed/.test(removeSaid) && !!styles.get('default-private'), removeSaid)
  const { approvalNeeded } = await import('../src/lab/tools')
  r = (await approvalNeeded('style_remove', JSON.stringify({ style: 'default-private', reason: 'test' }), run)) as Record<string, any>
  check('nor by the lab, which is told so before the owner is asked', /built in and cannot be removed/.test(refused(r)) && /not asked/.test(refused(r)) && !!styles.get('default-private'), r)

  console.log(`\n${passed} passed, ${failed} failed`)
  comfy.close()
  model.close()
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
