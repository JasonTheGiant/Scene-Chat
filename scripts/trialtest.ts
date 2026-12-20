/**
 * A check of the lab's trial tool, slice 1 (docs/trial-tool.md): variants of the written stages of a
 * turn (reply, direction, caption, motion prompt) in one call, on a scratch data folder with made-up
 * text models that sign what they write and count what they are asked, and a made-up ComfyUI that is
 * never asked for anything.
 * What it is for: a call that lost an argument is refused in words before anything is spent; a stage
 * that variants have in common is written once per run and shared; runs pair up; a variant's wording
 * and models hold for its own calls only, also while another variant runs beside it; nothing of the
 * library changes, byte for byte; kept trials answer the same call again and take more changes.
 * Pictures go through picturefixtures.ts's made-up picture workflow, adopted and set (the app has no built-in graph).
 * Run: SCENECHAT_DATA=<an empty scratch folder> node --import tsx scripts/trialtest.ts
 * (the made-up services listen on free ports of their own; nothing else is called)
 */
import { createServer, type Server } from 'node:http'
import { adoptPictureFixtures, fixtureComfy } from './picturefixtures'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Chat } from '../src/shared/types'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA under a scratchpad path).')
if (existsSync(process.env.SCENECHAT_DATA) && readdirSync(process.env.SCENECHAT_DATA).length) throw new Error('SCENECHAT_DATA has to be an empty folder.')

let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  else passed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 2400)}`}`)
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

const listen = (s: Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)))

// ---- a ComfyUI that is never to be asked for a render: every graph it gets is a fault of the trial
let comfyGraphs = 0
const comfy = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  if (url.pathname === '/prompt') comfyGraphs++
  res.writeHead(url.pathname === '/system_stats' ? 200 : 404, { 'content-type': 'application/json' })
  res.end(url.pathname === '/system_stats' ? JSON.stringify({ devices: [], system: { argv: [] } }) : '{}')
})

// ---- text models that do the job they are asked for, number what they write, and sign it
interface Asked {
  job: string
  model: string
  read: string
}
let asked: Asked[] = []
let inFlight = 0
let mostAtOnce = 0
/** How long a caption takes, so that two variants are seen running at the same time. */
let captionDelay = 0
let directed = 0
let written = 0
let scenario: { name: string; args: Record<string, unknown>; times: number } | undefined
let orchestrated = 0
let orchestratorRead: string[] = []
const MODELS = ['fake/set-writer', 'fake/set-director', 'fake/set-caption', 'fake/try-writer', 'fake/try-director', 'fake/try-caption', 'fake/loop']
const JOBS: [RegExp, string][] = [
  [/You are the DIRECTOR/, 'director'],
  [/You write the image caption/, 'caption'],
  [/You write the motion prompt/, 'motion'],
  [/You direct a short video/, 'video direction'],
  [/immersive roleplay/, 'writer']
]
const model = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', async () => {
    const json = (v: unknown, status = 200): void => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(v))
    }
    if (url.pathname.endsWith('/models'))
      return json({ data: MODELS.map((id) => ({ id, name: id, context_length: 200000, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: id === 'fake/loop' ? ['tools'] : [], pricing: { prompt: '0.000001', completion: '0.000002' } })) })
    if (!url.pathname.endsWith('/chat/completions')) {
      res.writeHead(404)
      return res.end()
    }
    const sent = JSON.parse(body) as { model: string; stream?: boolean; tools?: unknown; messages: { role: string; content: unknown }[] }
    const usage = { prompt_tokens: 100, completion_tokens: 10, cost: 0.001 }
    const say = (content: string, tool_calls?: unknown): void => {
      if (sent.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ provider: 'Made-up', choices: [{ delta: tool_calls ? { tool_calls } : { content } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: tool_calls ? 'tool_calls' : 'stop' }], usage })}\n\n`)
        return void res.end('data: [DONE]\n\n')
      }
      json({ choices: [{ message: { role: 'assistant', content, tool_calls }, finish_reason: tool_calls ? 'tool_calls' : 'stop' }], usage })
    }
    if (sent.tools) {
      orchestrated++
      orchestratorRead.push(JSON.stringify(sent.messages))
      return scenario && orchestrated <= scenario.times ? say('', [{ index: 0, id: `call_${orchestrated}`, type: 'function', function: { name: scenario.name, arguments: JSON.stringify(scenario.args) } }]) : say('Done.')
    }
    const system = sent.messages.filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
    const job = JOBS.find(([re]) => re.test(system))?.[1] ?? 'other'
    const read = JSON.stringify(sent.messages)
    asked.push({ job, model: sent.model, read })
    const by = sent.model
    inFlight++
    mostAtOnce = Math.max(mostAtOnce, inFlight)
    try {
      if (job === 'writer') return say(`Reply number ${++written} by ${by}: the apple rolls toward the cup${/Roll the pear/.test(read) ? ', and it is a pear' : ''}.`)
      if (job === 'director') {
        const n = ++directed
        // what it read of the reply, so a direction says which reply it was written for
        const reply = /Reply number (\d+)/.exec(read)?.[1] ?? (/sits on the table/.test(read) ? 'record' : /it is a pear/.test(read) ? 'pear' : '?')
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
            image: { generate: true, aspect: 'square', character: 'absent', figures: [], prompt: `Direction number ${n} by ${by}, for reply ${reply}: a red apple beside a white cup.`, motion: 'The apple rolls to the cup.' }
          })
        )
      }
      if (job === 'caption') {
        if (captionDelay) await new Promise((r) => setTimeout(r, captionDelay))
        const from = /Direction number (\d+)/.exec(read)?.[1] ?? 'record'
        const word = /Say ALPHA/.test(read) ? ' ALPHA' : /Say BETA/.test(read) ? ' BETA' : ''
        return say(`Caption by ${by} from direction ${from}${word}: a red apple beside a white cup on a wooden table.`)
      }
      if (job === 'motion') return say(`Motion by ${by}${/wobbles twice/.test(read) ? ' (it wobbles twice)' : ''}: the apple rolls to the cup.`)
      if (job === 'video direction') return say(JSON.stringify({ motion: 'The apple rolls to the cup.', shots: 'take' }))
      return say('{}')
    } finally {
      inFlight--
    }
  })
})

/** Every file of a folder and its subfolders with a hash of its bytes, to see afterwards that none changed. */
function filesOf(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (statSync(p).isDirectory()) walk(p)
      else out[p.slice(dir.length)] = createHash('sha256').update(readFileSync(p)).digest('hex')
    }
  }
  if (existsSync(dir)) walk(dir)
  return out
}

async function main(): Promise<void> {
  const comfyPort = await listen(comfy)
  const modelPort = await listen(model)
  // the app reads where OpenRouter is when it is loaded: set before the app's modules are
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  const store = await import('../src/server/store')
  const rules = await import('../src/server/rules')
  const rulesets = await import('../src/server/rulesets')
  const videos = await import('../src/server/video')
  const { callTool, needsReading, toolSpecs } = await import('../src/lab/tools')
  type Run = import('../src/lab/tools').Run
  const { loadConfig, saveConfig } = await import('../src/lab/config')
  const session = await import('../src/lab/session')
  const trialinputs = await import('../src/server/trialinputs')

  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  adoptPictureFixtures(await import('../src/server/pictures'))
  await store.saveSettings({
    // the made-up picture workflow takes its files from the app: with none set, a picture is refused before anything is sent
    comfy: { ...first.comfy, ...fixtureComfy(), url: `http://127.0.0.1:${comfyPort}`, unet: 'model-a.safetensors', clip: 'clip.safetensors', vae: 'vae.safetensors' },
    openrouter: { ...first.openrouter, writerModel: 'fake/set-writer', directorModel: 'fake/set-director', imagePromptModel: 'fake/set-caption' }
  })
  // made-up wording of a further caption rule, written the way the lab writes it
  rules.setRule('caption.extra', '- Keep it short and plain.', 'test')
  // rule isolation: a caption block is told as the picture pack's own text, and tried by its key (rule:caption.extra@<pack>)
  const packsMod = await import('../src/server/packs')
  packsMod.ensurePictures('test')
  const picPack = packsMod.ofPicture(await store.getSettings())!.id
  packsMod.writeText(picPack, 'caption.extra', '- Keep it short and plain.', { origin: 'tested', tested: true }, 'test', 'test')
  const CX = `rule:caption.extra@${picPack}`
  // a video workflow, so that a motion prompt has something to be written for
  const graph = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: 'model-alpha.safetensors' } },
    '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
    '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
  }
  await videos.adoptVideoWorkflow({ name: 'wf-a', description: 'test', graph })
  const vbase = videos.cleanVideoSettings((await store.getSettings()).video)
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'wf-a', seconds: 5, fps: 24 }), parts: 1 }) })

  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life' })
  const said = (id: string, text: string): unknown => ({ id, role: 'user', sel: 0, createdAt: 1, swipes: [{ id: `s-${id}`, content: text, status: 'done', createdAt: 1 }] })
  const reply = (id: string): unknown => ({
    id,
    role: 'assistant',
    sel: 0,
    createdAt: 2,
    swipes: [
      {
        id: `s-${id}`,
        content: 'A red apple sits on the table beside a cup.',
        status: 'done',
        createdAt: 2,
        model: 'fake/set-writer',
        director: {
          scene: { location: 'a kitchen', time: 'noon', present: 'nobody', mood: 'calm', description: 'A wooden table.' },
          memory: [],
          scene_changed: false,
          look: '',
          look_changed: false,
          outfit: [],
          beat: '',
          guidance: '',
          after: true,
          image: { generate: true, aspect: 'square', prompt: 'A red apple on a wooden table beside a white cup.', brief: 'The recorded brief: an apple and a cup.', motion: 'The apple rolls.' }
        },
        image: { id: `i-${id}`, file: 'i1.png', prompt: 'A red apple on a wooden table beside a white cup.', negative: '', seed: 1, width: 512, height: 512, status: 'done', createdAt: 2 }
      }
    ]
  })
  const chat = { id: store.uid(), characterId: char.id, title: 'test', initialScene: store.emptyScene(), tags: [], messages: [said('user0001', 'Roll the apple to the cup.'), reply('turn0001')], createdAt: 1, updatedAt: 2 } as unknown as Chat
  mkdirSync(store.chatDir(chat.id), { recursive: true })
  writeFileSync(join(store.chatDir(chat.id), 'i1.png'), PNG)
  await store.saveChat(chat)
  // the library answers its first reading with what a new library is given: read once before the hashes are taken
  rulesets.library()
  await store.getSettings()
  const libraryBefore = filesOf(store.libraryDir())
  const settingsBefore = JSON.stringify(await store.getSettings())

  const run = { id: 'test-run', dir: join(process.env.SCENECHAT_DATA!, 'lab-run'), config: await loadConfig(), model: 'test', signal: new AbortController().signal, images: new Map(), renders: 0 } as unknown as Run
  mkdirSync(run.dir, { recursive: true })
  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, any>> => {
    asked = []
    try {
      return (await callTool(name, JSON.stringify(args), run)) as Record<string, any>
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  const refused = (r: Record<string, unknown>): string => String(r.threw ?? r.error ?? '')
  const trials = (): string[] => readdirSync(run.dir).filter((n) => /^trl-/.test(n)).sort()
  const count = (job: string, m?: string): number => asked.filter((a) => a.job === job && (!m || a.model === m)).length
  const base = { chat: chat.id, message: 'turn0001' }
  const rowsOf = (r: Record<string, any>, variant: string): any[] => (r.rows ?? []).filter((x: any) => x.variant === variant)

  // ---- the tools as the orchestrator is shown them
  const spec = toolSpecs.find((t) => t.function.name === 'trial')
  const props = (spec?.function.parameters as { properties: Record<string, unknown> } | undefined)?.properties ?? {}
  check('trial is in the tool list with changes as its first argument', Object.keys(props)[0] === 'changes', Object.keys(props))
  check('trial spends money: its description is read before its first call; trial_options is a lookup that runs from the short list', needsReading('trial') && !needsReading('trial_options'))
  check("trial's description is short (the guide carries the detail)", (spec?.function.description.length ?? 9999) < 1300, spec?.function.description.length)

  // ---- calls that lost an argument: refused in words, nothing asked of anyone, no trial number taken
  const lost: [string, Record<string, unknown>, RegExp][] = [
    ['the changes left out (the long argument)', { base, make: 'caption', rating: 'public' }, /No changes arrived/],
    ['only the optional arguments', { repeats: 2, label: 'x', planOnly: true, rating: 'public' }, /No changes arrived/],
    ['changes as an empty list', { changes: [], base, make: 'caption' }, /empty list/],
    ['a change without its name', { changes: [{ what: 'writer', to: 'fake/try-writer' }], base, make: 'reply' }, /without a name/],
    ['a change without what', { changes: [{ name: 'a', to: 'fake/try-writer' }], base, make: 'reply' }, /without what/],
    ['a text change without find, put or text', { changes: [{ name: 'a', what: CX }], base, make: 'caption' }, /without find and put or text/],
    ['find without put', { changes: [{ name: 'a', what: CX, find: 'short' }], base, make: 'caption' }, /without put/],
    ['put without find', { changes: [{ name: 'a', what: CX, put: 'brief' }], base, make: 'caption' }, /without find/],
    ['an empty text', { changes: [{ name: 'a', what: CX, text: '  ' }], base, make: 'caption' }, /arrived empty/],
    ['a value change without to or values', { changes: [{ name: 'a', what: 'writer' }], base, make: 'reply' }, /without to or values/],
    ['the base left out', { changes: [{ name: 'a', what: 'writer', to: 'fake/try-writer' }], make: 'reply' }, /No base arrived/],
    ['make left out', { changes: [{ name: 'a', what: 'writer', to: 'fake/try-writer' }], base }, /No make arrived/],
    ['an input that is none', { changes: [{ name: 'a', what: 'colour', to: 'red' }], base, make: 'reply' }, /no input a trial knows/],
    ['a variant naming a change that is not there', { changes: [{ name: 'a', what: 'writer', to: 'fake/try-writer' }], variants: ['a+b'], base, make: 'reply' }, /no change of the call is named so/],
    ['repeats out of range', { changes: [{ name: 'a', what: 'writer', to: 'fake/try-writer' }], repeats: 9, base, make: 'reply' }, /from 1 to 5/],
    ['two changes of one name', { changes: [{ name: 'a', what: 'writer', to: 'fake/try-writer' }, { name: 'a', what: 'director', to: 'fake/try-director' }], base, make: 'direction' }, /Two changes are named/],
    ['a model nobody has', { changes: [{ name: 'a', what: 'writer', to: 'fake/nobody' }], base, make: 'reply' }, /No model "fake\/nobody"/],
    ['a sweep of one value', { changes: [{ name: 'a', what: 'camera', values: ['still'] }], base, make: 'motion_prompt' }, /at least two/]
  ]
  for (const [what, args, says] of lost) {
    const r = await call('trial', args)
    const t = refused(r)
    check(`refused in words: ${what}`, says.test(t) && /NOTHING WAS MADE/.test(t) && /refused the same way/.test(t) && /The call came with/.test(t) && /A trial is written/.test(t) && asked.length === 0 && trials().length === 0, t || r)
  }
  let r = await call('trial', { changes: Array.from({ length: 17 }, (_, i) => ({ name: `c${i}`, what: CX, text: `- Rule ${i}.` })), base, make: 'caption' })
  check('more than 16 variants is refused with the count', /makes 18 variants/.test(refused(r)) && /at most 16/.test(refused(r)) && asked.length === 0, refused(r))

  // ---- find has to find
  r = await call('trial', { changes: [{ name: 'word', what: CX, find: 'tall', put: 'brief' }], base, make: 'caption' })
  check('find that is not in the block is refused before anything is made', /are not in rule:caption.extra/.test(refused(r)) && /NOTHING WAS MADE/.test(refused(r)) && asked.length === 0 && trials().length === 0, refused(r))
  r = await call('trial', { changes: [{ name: 'word', what: 'motion_prompt', find: 'apple', put: 'pear' }], base, make: 'motion_prompt' })
  check('find in a text the turn does not have on record is refused', /no such text on record/.test(refused(r)) && asked.length === 0, refused(r))

  // ---- a variant without a difference
  r = await call('trial', { changes: [{ name: 'cuts', what: 'shots', to: 'cuts' }], base, make: 'caption' })
  check('a change that bears only on a stage after make is refused as a variant without a difference', /would be made exactly as the baseline/.test(refused(r)) && /motion_prompt/.test(refused(r)) && /after caption/.test(refused(r)) && asked.length === 0, refused(r))
  r = await call('trial', { changes: [{ name: 'same', what: 'writer', to: 'fake/set-writer' }], base, make: 'reply' })
  check('a value that is what the turn has already is refused', /changes nothing/.test(refused(r)) && asked.length === 0, refused(r))
  r = await call('trial', { changes: [{ name: 'same', what: CX, find: 'short', put: 'short' }], base, make: 'caption' })
  check('find and put the same words is refused', /changes nothing/.test(refused(r)) && asked.length === 0, refused(r))

  // ---- inputs that bear on nothing that is made (slice 2 makes pictures, slice 3 videos: scripts/trialpicturetest.ts, scripts/trialvideotest.ts)
  r = await call('trial', { changes: [{ name: 'fps', what: 'fps', to: 30 }], base, make: 'caption' })
  check('an input of the video with make caption is a variant without a difference', /would be made exactly as the baseline/.test(refused(r)) && asked.length === 0, refused(r))
  r = await call('trial', { changes: [{ name: 'steps', what: 'steps', to: 30 }], base, make: 'caption' })
  check('an input of the picture with make caption is a variant without a difference', /would be made exactly as the baseline/.test(refused(r)) && /after caption/.test(refused(r)) && asked.length === 0, refused(r))
  r = await call('trial', { changes: [{ name: 'word', what: CX, find: 'short', put: 'brief' }], base: { prompt: 'A vase.' }, make: 'video' })
  check('make video of a prompt on its own is refused: it has no reply or video', /a prompt on its own has no reply/.test(refused(r)) && asked.length === 0, refused(r))
  r = await call('trial', { changes: [{ name: 'word', what: CX, find: 'short', put: 'brief' }], base: { workflow: 'wf-a', values: {} }, make: 'picture' })
  check('a base of a workflow that is no saved workflow of the lab is refused in words', /no saved workflow named "wf-a"/.test(refused(r)) && asked.length === 0, refused(r))
  r = await call('trial', { changes: [{ name: 'word', what: CX, find: 'short', put: 'brief' }], base, make: 'caption', from: 'motion_prompt' })
  check('from after make is refused', /not on the way to caption/.test(refused(r)) && asked.length === 0, refused(r))
  r = await call('trial', { changes: [{ name: 'word', what: CX, find: 'short', put: 'brief' }], base, make: 'caption', rewrite: ['reply'] })
  check('rewrite of a stage before the earliest change is refused', /before the earliest stage/.test(refused(r)) && asked.length === 0, refused(r))

  // ---- planOnly
  r = await call('trial', { changes: [{ name: 'word', what: CX, find: 'short', put: 'brief' }], base, make: 'caption', planOnly: true })
  check('planOnly answers with the plan and makes nothing', /Nothing was made/.test(String(r.planOnly)) && r.plan?.make === 'caption' && r.plan?.writings === 6 && asked.length === 0 && trials().length === 0 && r.wordsChanged?.[0]?.count === 1 && /Keep it brief/.test(r.wordsChanged?.[0]?.after), r)

  // ---- the four-way grid at text level: a word of a rule block, and a model for a job
  directed = 0
  const grid = {
    changes: [
      { name: 'word', what: CX, find: 'short', put: 'brief' },
      { name: 'flow', what: 'caption_model', to: 'fake/try-caption' }
    ],
    base,
    make: 'caption',
    from: 'direction',
    variants: 'all',
    repeats: 2,
    seed: 40,
    label: 'grid'
  }
  r = await call('trial', grid)
  const gridId = String(r.trial)
  check('the grid ran and was kept', /^trl-001$/.test(gridId) && trials().length === 1 && !r.threw && !r.error, r.threw ?? r.error ?? r)
  check('its variants are the baseline, word, flow and word+flow', JSON.stringify(r.plan?.variants?.map((v: any) => v.variant)) === '["baseline","word","flow","word+flow"]', r.plan?.variants)
  check('the direction, shared by every variant, is written once per run: 2 calls, not 8', count('director') === 2 && count('writer') === 0, asked.map((a) => a.job))
  check('the caption is written for every variant and run: 8 calls, 4 by the caption model of Settings and 4 by the one tried', count('caption') === 8 && count('caption', 'fake/set-caption') === 4 && count('caption', 'fake/try-caption') === 4, asked.filter((a) => a.job === 'caption').map((a) => a.model))
  const reads = asked.filter((a) => a.job === 'caption')
  check("the word variants' caption writer read the changed wording, the others the wording in effect", reads.filter((a) => /Keep it brief and plain/.test(a.read)).length === 4 && reads.filter((a) => /Keep it short and plain/.test(a.read)).length === 4, reads.map((a) => [a.model, /brief and plain/.test(a.read)]))
  const fromDirection = (row: any): string => /from direction (\d+)/.exec(String(row?.caption))?.[1] ?? '?'
  const pairs = [1, 2].map((run) => ['baseline', 'word', 'flow', 'word+flow'].map((v) => fromDirection(rowsOf(r, v).find((x) => x.run === run))))
  check('runs pair up: run r of every variant is captioned from the same r-th direction', pairs.every((p) => new Set(p).size === 1 && p[0] !== '?') && pairs[0][0] !== pairs[1][0], pairs)
  check('each caption was written by the model of its variant', rowsOf(r, 'flow').every((x) => /by fake\/try-caption/.test(x.caption)) && rowsOf(r, 'baseline').every((x) => /by fake\/set-caption/.test(x.caption)), r.rows?.map((x: any) => [x.variant, x.caption]))
  const wordRow = rowsOf(r, 'word')[0]
  check("a row says what was shared: the direction is the baseline's of the same run", wordRow?.made?.direction?.sharedWith === 'baseline run 1' && rowsOf(r, 'baseline')[0]?.made?.direction?.how === 'written', wordRow?.made)
  check('a row has the ids of what was written, the charge and the seconds', /^trn-\d+$/.test(String(wordRow?.made?.caption?.id)) && typeof wordRow?.charged === 'number' && typeof wordRow?.seconds === 'number' && wordRow?.seed === 40, wordRow)
  check('the reply is the record: no row has it made', r.rows.every((x: any) => !x.made.reply) && JSON.stringify(r.plan?.takenFromTheRecord) === '["reply"]', r.plan)
  check('the measures keep the spread of runs apart from the difference between variants', r.measured?.text === 'caption' && typeof r.measured?.variants?.[0]?.runsDifferAmongThemselves === 'number' && typeof r.measured?.variants?.[1]?.differsFromTheBaselineRunByRun === 'number' && /Word difference/.test(r.measured?.how), r.measured)
  check('the total counts every writing once', r.total?.writings === 10 && r.total?.charged === 0.01, r.total)
  check('the texts it wrote are kept in the session as turns', readdirSync(run.dir).filter((n) => /^trn-/.test(n)).length === 10)
  const kept = JSON.parse(readFileSync(join(run.dir, `${gridId}.json`), 'utf8'))
  check('the kept trial holds its plan and every stage result by print', kept.key && kept.call?.make === 'caption' && Object.keys(kept.results ?? {}).length >= 11 && !kept.making && kept.answer?.trial === gridId, Object.keys(kept))

  // ---- a turn of the session as the base
  const madeTurn = String(wordRow?.made?.caption?.id)
  r = await call('trial', { changes: [{ name: 'clear', what: CX, find: 'plain', put: 'clear' }], base: { turn: madeTurn }, make: 'caption', repeats: 1 })
  check('a turn the session kept is a base: its direction is the record the captions are written from', !r.threw && !r.error && count('caption') === 2 && count('director') === 0 && asked.filter((a) => a.job === 'caption').every((a) => /Direction number/.test(a.read)) && /the turn trn-/.test(String(r.plan?.base)), r.threw ?? r.error ?? r.plan)
  r = await call('trial', { changes: [{ name: 'wob', what: 'happens', to: 'It wobbles.' }], base: { turn: madeTurn }, make: 'motion_prompt', planOnly: true })
  check('a motion prompt of a kept turn without a picture renders the picture first: one per run, shared by every variant', r.plan?.renders === 3 && r.plan?.expected?.renders === 3 && asked.length === 0 && comfyGraphs === 0, r.plan ?? refused(r))
  r = await call('trial', { changes: [{ name: 'wob', what: 'happens', to: 'It wobbles.' }], base: { turn: 'trn-099' }, make: 'motion_prompt' })
  check('a turn that is not in the session is refused', /No turn trn-099/.test(refused(r)) && /NOTHING WAS MADE/.test(refused(r)) && asked.length === 0, refused(r))

  // ---- the same call again: answered from the kept trial
  const keptSoFar = trials().length
  r = await call('trial', grid)
  check('the same call again is answered from the kept trial, and nothing is made', /trl-001: this very call was made before/.test(String(r.answeredFrom)) && asked.length === 0 && trials().length === keptSoFar, { answeredFrom: r.answeredFrom, asked: asked.length })

  // ---- a kept trial added to
  r = await call('trial', { of: gridId, changes: [{ name: 'third', what: CX, find: 'plain', put: 'clear' }] })
  check('a kept trial with one more change makes only what it did not have: the new captions', !r.threw && !r.error && count('caption') === 2 && count('director') === 0 && /trl-001/.test(String(r.builtOn)) && r.trial === `trl-${String(keptSoFar + 1).padStart(3, '0')}`, { r: r.threw ?? r.error ?? r.builtOn, asked: asked.map((a) => a.job) })
  check('its rows have the old variants and the new one, from the same directions', JSON.stringify([...new Set(r.rows?.map((x: any) => x.variant))]) === '["baseline","word","flow","word+flow","third"]' && fromDirection(rowsOf(r, 'third')[0]) === pairs[0][0], r.rows?.map((x: any) => [x.variant, x.caption]))
  r = await call('trial', { of: gridId, changes: [{ name: 'word', what: CX, find: 'short', put: 'brief' }] })
  check('adding nothing new to a kept trial is refused', /nothing is added/.test(refused(r)) && asked.length === 0, refused(r))
  r = await call('trial', { of: 'trl-099', changes: [{ name: 'x', what: CX, find: 'plain', put: 'clear' }] })
  check('a kept trial that is not there is refused, and the ones there are named', /no such trial/.test(refused(r)) && /trl-001/.test(refused(r)), refused(r))

  // ---- two variants with their own wording at the same time
  captionDelay = 250
  mostAtOnce = 0
  r = await call('trial', { changes: [{ name: 'alpha', what: CX, text: '- Say ALPHA.' }, { name: 'beta', what: CX, text: '- Say BETA.' }], base, make: 'caption', repeats: 1 })
  captionDelay = 0
  check('two variants with their own wording ran at the same time', mostAtOnce >= 2 && count('caption') === 3, { mostAtOnce, asked: asked.map((a) => a.job) })
  check('each saw its own wording, and the baseline neither', /ALPHA/.test(rowsOf(r, 'alpha')[0]?.caption) && !/BETA/.test(rowsOf(r, 'alpha')[0]?.caption) && /BETA/.test(rowsOf(r, 'beta')[0]?.caption) && !/ALPHA/.test(rowsOf(r, 'beta')[0]?.caption) && !/ALPHA|BETA/.test(rowsOf(r, 'baseline')[0]?.caption), r.rows?.map((x: any) => [x.variant, x.caption]))
  check('with the reply and the direction on record, the caption is written from the brief on record', count('director') === 0 && /from direction record/.test(rowsOf(r, 'baseline')[0]?.caption) && asked.filter((a) => a.job === 'caption').every((a) => /recorded brief/.test(a.read)), r.rows?.map((x: any) => x.caption))
  check('outside a trial the wording in effect is the live one', rules.getRule('caption.extra').text === '- Keep it short and plain.' && !trialinputs.inTrial())
  let wrote: string | undefined
  try {
    await trialinputs.withTrialInputs({ label: 'test' }, async () => rules.setRule('caption.extra', '- Something else.', 'test'))
  } catch (e) {
    wrote = (e as Error).message
  }
  check('a rule written from inside a trial is refused, and nothing is written', /A trial writes no rule block/.test(String(wrote)) && rules.getRule('caption.extra').text === '- Keep it short and plain.', wrote)

  // ---- the @expect lines of the rules in force
  r = await call('trial', { changes: [{ name: 'table', what: CX, text: '- Name the table.\n@expect "table"' }, { name: 'bowl', what: CX, text: '- Name the bowl.\n@expect "bowl"' }], base, make: 'caption', repeats: 1 })
  const expects = (r.measured?.expects ?? []) as { line: string; met: Record<string, string> }[]
  check('an @expect line a written caption meets is reported as met', expects.some((e) => /"table"/.test(e.line) && e.met.table === '1 of 1'), r.measured?.expects ?? refused(r))
  check('one it does not meet is reported as not met, after the one writing again the app gives it', expects.some((e) => /"bowl"/.test(e.line) && e.met.bowl === '0 of 1') && count('caption') === 4, { expects: r.measured?.expects, calls: count('caption') })

  // ---- rewrite: a written stage each variant writes for itself
  const reruns = { changes: [{ name: 'word', what: CX, find: 'short', put: 'brief' }], base, make: 'caption', from: 'reply', repeats: 2 }
  r = await call('trial', reruns)
  check('from reply: the reply and the direction are written once per run and shared', count('writer') === 2 && count('director') === 2 && count('caption') === 4, asked.map((a) => a.job))
  r = await call('trial', { ...reruns, rewrite: ['direction'] })
  check('rewrite direction: each variant directs for itself, the reply stays shared', count('writer') === 2 && count('director') === 4 && count('caption') === 4 && /written again for each variant/.test(r.plan?.rewrite), { asked: asked.map((a) => a.job), plan: r.plan?.rewrite })

  // ---- the owner's message and the reply, in other words; a model for the writer
  r = await call('trial', { changes: [{ name: 'pear', what: 'message', find: 'apple', put: 'pear' }, { name: 'try', what: 'writer', to: 'fake/try-writer' }], base, make: 'reply', repeats: 1 })
  check('a word of the owner\'s message reaches the writer of that variant only', asked.filter((a) => a.job === 'writer' && /Roll the pear/.test(a.read)).length === 1 && /it is a pear/.test(rowsOf(r, 'pear')[0]?.reply) && !/pear/.test(rowsOf(r, 'baseline')[0]?.reply), r.rows?.map((x: any) => [x.variant, x.reply]))
  check('a writer named for a variant writes its reply, and only its', count('writer', 'fake/try-writer') === 1 && count('writer', 'fake/set-writer') === 2 && /by fake\/try-writer/.test(rowsOf(r, 'try')[0]?.reply), asked.map((a) => [a.job, a.model]))
  check('the chat still has its own message', (await store.getChat(chat.id)).messages[0].swipes[0].content === 'Roll the apple to the cup.')
  r = await call('trial', { changes: [{ name: 'edit', what: 'reply', find: 'red apple', put: 'green pear' }], base, make: 'direction', repeats: 1 })
  check('an edit of the reply on record is directed: the director reads the new words, the baseline the record', count('director') === 2 && asked.filter((a) => a.job === 'director' && /green pear/.test(a.read)).length === 1 && count('writer') === 0 && rowsOf(r, 'edit')[0]?.made?.reply?.how?.includes('on record'), { asked: asked.map((a) => a.job), made: rowsOf(r, 'edit')[0]?.made })
  r = await call('trial', { changes: [{ name: 'edit', what: 'caption', find: 'white cup', put: 'blue bowl' }], base, make: 'caption' })
  check('an edit of the caption on record with nothing after it writes nothing and shows the words', asked.length === 0 && /blue bowl/.test(rowsOf(r, 'edit')[0]?.caption) && r.wordsChanged?.[0]?.count === 1 && /Nothing was written/.test(String(r.measured?.note)) && r.total?.writings === 0, r)

  // ---- the motion prompt on the picture the turn has
  r = await call('trial', { changes: [{ name: 'cam', what: 'camera', values: ['still', 'a slow push in'] }, { name: 'wob', what: 'happens', to: 'The apple wobbles twice.' }], base, make: 'motion_prompt', repeats: 1 })
  check('a sweep makes a variant per value', JSON.stringify(r.plan?.variants?.map((v: any) => v.variant)) === '["baseline","cam=still","cam=a slow push in","wob"]', r.plan?.variants ?? refused(r))
  check('each motion prompt is written once per variant on the picture on record, and nothing is rendered', count('motion') === 4 && comfyGraphs === 0 && count('caption') === 0 && count('director') === 0, asked.map((a) => a.job))
  check('what happens reaches the writer of its variant', /wobbles twice/.test(rowsOf(r, 'wob')[0]?.motion_prompt) && !/wobbles/.test(rowsOf(r, 'baseline')[0]?.motion_prompt), r.rows?.map((x: any) => [x.variant, x.motion_prompt]))
  const prm = rowsOf(r, 'wob')[0]?.made?.motion_prompt?.id
  check('a motion prompt is kept as a written prompt the replay tools render', /^prm-\d+$/.test(String(prm)) && JSON.parse(readFileSync(join(run.dir, `${prm}.json`), 'utf8')).prompts?.[0]?.includes('wobbles'), prm)

  // ---- trial_options
  r = await call('trial_options', { base, make: 'caption' })
  const captionStage = r.stages?.find((s: any) => s.stage === 'caption')
  check('trial_options shows the stages, what is on record, and the blocks each reads', !r.threw && captionStage?.ruleBlocks?.some((b: any) => b.what === CX) && /A red apple on a wooden table/.test(captionStage?.onRecord) && r.settings?.caption_model === 'fake/set-caption' && asked.length === 0, r.threw ?? r)
  r = await call('trial_options', { make: 'caption' })
  check('trial_options with only its optional argument is refused in words', /No base arrived/.test(refused(r)) && /Nothing was looked up/.test(refused(r)), refused(r))
  r = await call('trial_options', {})
  check('trial_options with nothing is refused in words', /No base arrived/.test(refused(r)), refused(r))

  // ---- nothing of the owner's changed
  check('the library is byte for byte what it was', JSON.stringify(filesOf(store.libraryDir())) === JSON.stringify(libraryBefore), (() => {
    const now = filesOf(store.libraryDir())
    return Object.keys({ ...now, ...libraryBefore }).filter((k) => now[k] !== libraryBefore[k])
  })())
  check('the settings are what they were', JSON.stringify(await store.getSettings()) === settingsBefore)
  check('no trial is left half made', trials().every((n) => !JSON.parse(readFileSync(join(run.dir, n), 'utf8')).making), trials())

  // ---- trial through the session loop, from the short tool list
  await saveConfig({ ...(await loadConfig()), orchestratorModel: 'fake/loop', toolList: 'short' })
  const s = await session.createSession()
  scenario = { name: 'trial', args: { changes: [{ name: 'word', what: CX, find: 'plain', put: 'clear' }], base, make: 'caption', repeats: 1 }, times: 2 }
  orchestrated = 0
  orchestratorRead = []
  asked = []
  await session.send(s.id, 'Compare a word of the caption rules.', { interactive: false })
  await session.whenIdle(s.id)
  const items = (await session.getSession(s.id)).items as unknown as { kind: string; name?: string; status?: string; result?: string }[]
  const tools = items.filter((i) => i.kind === 'tool')
  check('the first call of trial is answered with its description and makes nothing; the second makes the trial', tools.map((t) => t.name).join() === 'tool_help,trial' && tools[1]?.status === 'done' && /"trial":"trl-/.test(String(tools[1]?.result)) && count('caption') === 2, { names: tools.map((t) => t.name), result: tools[1]?.result?.slice(0, 400), asked: asked.map((a) => a.job) })
  const toldFirst = orchestratorRead[1] ?? ''
  check('the first answer carried the whole description of trial', /Not run: trial does more than look something up/.test(toldFirst) && /trial_options shows what a turn has to change/.test(toldFirst), toldFirst.slice(-600))
  const toldSecond = orchestratorRead[2] ?? ''
  check('the trial came back with its guide', /The guide to this area of the work/.test(toldSecond) && /A trial is one call/.test(toldSecond), toldSecond.slice(-600))
  check('and the library is still byte for byte what it was', JSON.stringify(filesOf(store.libraryDir())) === JSON.stringify(libraryBefore))

  scenario = undefined
  console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nall ${passed} passed`)
  comfy.closeAllConnections()
  model.closeAllConnections()
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
