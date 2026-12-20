/**
 * Fills an empty scratch data folder with a made-up, harmless sci-fi story for the README's recordings,
 * and keeps a stand-in ComfyUI and stand-in text models running for the app's server to talk to.
 * Nothing here is a real service. The text models stream their replies a few words at a time, so a
 * recording shows them arriving.
 *
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/readme-media/demo.ts <comfy port> <text model port>
 * SCENECHAT_DEMO_MEDIA=<a folder with picture.png and video.mp4>: what the stand-in ComfyUI hands back for
 * a picture and a video (the headline GIF's turn renders them in a few seconds, with a progress bar).
 * Prints READY when the folder is filled and the stand-ins are up, and runs until it is stopped.
 * Run again on a filled folder, it only starts the stand-ins.
 */
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Socket } from 'node:net'
import { adoptPictureFixtures, fixtureComfy } from '../picturefixtures'
import type { Chat } from '../../src/shared/types'

const data = process.env.SCENECHAT_DATA
if (!data || !/scratchpad/i.test(data)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA, a path with "scratchpad" in it).')
const comfyPort = Number(process.argv[2])
const modelPort = Number(process.argv[3])
if (!comfyPort || !modelPort) throw new Error('Name the two ports: npx tsx scripts/readme-media/demo.ts <comfy port> <text model port>')
const fresh = !existsSync(data) || readdirSync(data).length === 0
/** While filling, answer at once; afterwards (recording), take the time a real model would. */
let live = false
let lastAsked = Date.now()

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

// what a render hands back: the demo's own files when given, else a one-pixel picture
const mediaDir = process.env.SCENECHAT_DEMO_MEDIA
const demoFile = (name: string): Buffer | undefined => (mediaDir && existsSync(join(mediaDir, name)) ? readFileSync(join(mediaDir, name)) : undefined)

// ---- the progress socket: a bare websocket that only sends (ComfyUI's /ws, enough for the app's progress bar)
const sockets = new Set<Socket>()
const broadcast = (msg: unknown): void => {
  const body = Buffer.from(JSON.stringify(msg))
  const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
  for (const s of sockets) s.write(Buffer.concat([head, body]))
}

// ---- render jobs: a picture or a video, done after the time a fast GPU might take, with progress on the way
interface Job {
  id: string
  video: boolean
  saver: string
  done: boolean
}
const jobs: Job[] = []
async function run(job: Job): Promise<void> {
  const steps = job.video ? 8 : 12
  const each = live ? (job.video ? 4200 : 2600) / steps : 0
  broadcast({ type: 'execution_start', data: { prompt_id: job.id } })
  for (let i = 1; i <= steps; i++) {
    if (each) await sleep(each)
    broadcast({ type: 'progress', data: { prompt_id: job.id, value: i, max: steps, node: job.saver } })
  }
  job.done = true
  broadcast({ type: 'executing', data: { prompt_id: job.id, node: null } })
  broadcast({ type: 'execution_success', data: { prompt_id: job.id } })
}

// ---- a ComfyUI that is there, renders the demo's files and reports its progress
const comfy = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const json = (v: unknown): void => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(v))
  }
  const chunks: Buffer[] = []
  req.on('data', (d: Buffer) => chunks.push(d))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    if (url.pathname === '/upload/image') return json({ name: /filename="([^"]+)"/.exec(body.toString('latin1'))?.[1] ?? 'upload.png', subfolder: '', type: 'input' })
    if (url.pathname === '/prompt' && req.method === 'POST') {
      const graph = (JSON.parse(body.toString('utf8')) as { prompt: Record<string, { class_type: string }> }).prompt
      const saver = Object.entries(graph).find(([, n]) => /^Save(Video|Image)$|^PreviewImage$/.test(n.class_type))?.[0] ?? '9'
      const job: Job = { id: `demo-${jobs.length + 1}`, video: Object.values(graph).some((n) => n.class_type === 'SaveVideo'), saver, done: false }
      jobs.push(job)
      void run(job)
      return json({ prompt_id: job.id, number: jobs.length })
    }
    if (url.pathname.startsWith('/history/')) {
      const job = jobs.find((j) => j.id === url.pathname.split('/')[2])
      if (!job?.done) return json({})
      const file = job.video ? { filename: `${job.id}.mp4`, subfolder: '', type: 'output' } : { filename: `${job.id}.png`, subfolder: '', type: 'temp' }
      return json({ [job.id]: { status: { completed: true, status_str: 'success' }, outputs: { [job.saver]: { images: [file], ...(job.video ? { animated: [true] } : {}) } } } })
    }
    if (url.pathname === '/system_stats') return json({ devices: [{ name: 'stand-in', vram_free: 20 * 2 ** 30, vram_total: 24 * 2 ** 30 }], system: { argv: [] } })
    if (url.pathname === '/queue') return json({ queue_running: [], queue_pending: [] })
    if (url.pathname.startsWith('/object_info/')) return json({})
    if (url.pathname === '/internal/logs/raw') return json({ entries: [] })
    if (url.pathname === '/view') {
      if (/\.mp4$/.test(url.searchParams.get('filename') ?? '')) {
        const video = demoFile('video.mp4')
        if (!video) {
          res.writeHead(404)
          return res.end()
        }
        res.writeHead(200, { 'content-type': 'video/mp4' })
        return res.end(video)
      }
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(demoFile('picture.png') ?? PNG)
    }
    if (url.pathname === '/free' || url.pathname === '/interrupt') return json({})
    res.writeHead(404)
    res.end()
  })
})

comfy.on('upgrade', (req, socket: Socket) => {
  const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  sockets.add(socket)
  socket.on('data', () => undefined)
  socket.on('error', () => sockets.delete(socket))
  socket.on('close', () => sockets.delete(socket))
})

// ---- the story: what the director sees and what the writer says, turn by turn
interface Beat {
  /** A few words of the player's message that pick this beat (absent: the opening). */
  key?: string
  scene: { location: string; time: string; present: string; mood: string; description: string }
  beat: string
  reply: string
  memory: string[]
  /** The shot: a picture (and, sent as a video, its motion). None: the turn is text only. */
  shot?: { prompt: string; motion: string; caption: string }
}
const TALIA: Beat[] = [
  {
    scene: { location: 'Engine room, salvage tug Meridian Drift', time: 'Ship’s night, 02:40', present: 'Talia, you', mood: 'Urgent', description: 'Red emergency light, a coolant manifold hissing, tools scattered across the deck plates.' },
    beat: 'Throw the new hire straight into the emergency.',
    reply: '',
    memory: ['You are the new hire on the Meridian Drift.', 'A micrometeor punched a hole in cargo bay three.']
  },
  {
    key: 'What do you need me to do',
    scene: { location: 'Maintenance crawlway, Meridian Drift', time: 'Ship’s night, 02:43', present: 'Talia, you', mood: 'Focused', description: 'A narrow crawlway lined with humming conduits, lit by Talia’s headlamp.' },
    beat: 'Give the rookie a real job and trust them with it.',
    reply:
      '*She points the beam of her headlamp down a narrow crawlway lined with humming conduits.* "Reroute auxiliary power to the bulkhead seals. Green panel, third junction. If it sparks, that’s normal. If it sings, run."\n\n*She’s already pulling on her gloves.* "I’ll go patch the hole before we lose any more cargo."',
    memory: ['Talia sent you to reroute power to the bulkhead seals.']
  },
  {
    key: 'Seals are holding',
    scene: { location: 'Cargo bay three, Meridian Drift', time: 'Ship’s night, 02:51', present: 'Talia (over the comm), you', mood: 'Relieved', description: 'Frost on the bulkhead, a fresh patch glowing as it cools.' },
    beat: 'Praise the rookie, then tease something worth seeing.',
    reply: '*Her voice crackles over the comm, half drowned out by the hiss of the patch setting.* "Nice work. Pressure’s climbing back."\n\n*A pause, then a low whistle.* "Okay, you need to see this. Get up to the observation deck."',
    memory: ['The hull breach is patched.']
  },
  {
    key: 'nebula',
    scene: { location: 'Observation deck, Meridian Drift', time: 'Ship’s night, 03:02', present: 'Talia, you', mood: 'Quiet awe', description: 'A wide viewport full of violet and teal gas, the deck lights dimmed.' },
    beat: 'Let the moment breathe: the first quiet beat after the crisis.',
    reply:
      '*Talia leans on the railing beside you, violet and teal light from the gas cloud washing over her face.* "The Calder Veil. We’re dead in the water until the drive cools, so the company can wait."\n\n*She hands you a dented thermos of coffee.* "First rule of salvage work, rookie: when the universe gives you a view, you take five minutes and look at it."',
    memory: ['The Meridian Drift is drifting near the Calder Veil nebula while the drive cools.']
  }
]
const K7: Beat[] = [
  {
    scene: { location: 'Archive ring, derelict station Halcyon', time: 'Unknown (station clock stopped)', present: 'K-7, you', mood: 'Eerie calm', description: 'Endless shelves of data crystals under a film of dust, one amber light blinking.' },
    beat: 'A lonely caretaker meets its first visitor in decades.',
    reply: '',
    memory: ['The station Halcyon has been empty for decades.']
  }
]
// the headline GIF's story: one turn sent as a video
const JUNO: Beat[] = [
  {
    scene: { location: 'Noodle stall, Skyway 300, Lumen City', time: '2189, 01:12', present: 'Juno, you', mood: 'Tense', description: 'Rain hammering a neon-lit awning three hundred floors above the street, holograms flickering on wet chrome.' },
    beat: 'The handoff: Juno trusts the new partner with the chip.',
    reply: '',
    memory: ['Juno gave you a stolen data chip to hold.', 'The chip belongs to the Halcyon Arcology.']
  },
  {
    key: 'enforcers',
    scene: { location: 'Skyway 300 night market, Lumen City', time: '2189, 01:14', present: 'Juno, you', mood: 'Explosive', description: 'Red searchlights from enforcement drones sweep the rain-soaked stalls; neon signs buzz overhead.' },
    beat: 'The job blows up: Juno draws, gives the partner one instruction and bolts.',
    reply:
      '*Juno\'s already up off the stool, rain flicking off her shoulders, chrome pistol snapped up in both hands at the lead drone\'s underbelly light. She twists her head back toward you.* "Chip stays with you. Ninth, old cargo lift. Ten minutes."\n\n*The pistol barks once, flat and enormous under the awning. The nearest drone\'s searchlight bursts into a shatter of white sparks and it slews sideways into the rail with a shriek of grinding metal. She\'s already spinning, boots slapping the wet decking, gold blazer flaring as she hits the crowd of the neon market and the rain swallows her between the stall canopies.*',
    memory: ['Halcyon enforcement drones found Juno at the noodle stall.'],
    shot: {
      prompt: 'Juno aims a chrome pistol at three enforcement drones over a rain-soaked noodle stall, shouting to you.',
      motion: 'She shouts her line with the pistol on the drones, then breaks away and sprints off between the shutters.',
      caption: 'A young woman with short black hair and pink highlights, gold blazer over a white tank top, black choker, draws a chrome pistol in a rain-soaked neon night market.'
    }
  }
]
const STORIES: [RegExp, Beat[]][] = [
  [/Talia/, TALIA],
  [/K-7/, K7],
  [/Juno/, JUNO]
]

/** The story and beat a call is about: the card's name picks the story, the latest player line the beat. */
function beatOf(all: string, user: string): Beat {
  const story = STORIES.find(([re]) => re.test(all))?.[1] ?? TALIA
  let found = story[0]
  for (const b of story) if (b.key && user.includes(b.key)) found = b
  return found
}

const JOBS: [RegExp, string][] = [
  [/You are the DIRECTOR/, 'director'],
  [/You write the image caption/, 'caption'],
  [/You block out one picture/, 'blocking'],
  [/You write the motion prompt/, 'motion'],
  [/You direct a short video/, 'video direction'],
  [/immersive roleplay/, 'writer']
]
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const text = (c: unknown): string => (typeof c === 'string' ? c : JSON.stringify(c))

// ---- the lab: a scripted orchestrator (a web search, a look at the results, then a question for the owner)
const SEARCH = [
  { title: 'Video generation in ComfyUI', url: 'https://docs.comfy.org/tutorials/video/ltxv', content: 'Image-to-video workflows for ComfyUI: model files, folders and settings.' },
  { title: 'Lightricks on Hugging Face', url: 'https://huggingface.co/Lightricks', content: 'Model cards and files for the LTX video models.' },
  { title: 'ComfyUI examples: video', url: 'https://comfyanonymous.github.io/ComfyUI_examples/', content: 'Example graphs for image-to-video models.' }
]
interface Step {
  text: string
  call?: { name: string; args: Record<string, unknown> }
}
const LAB: Step[] = [
  { text: 'Let me look for an image-to-video model that runs well on a 24 GB card.', call: { name: 'web_search', args: { query: 'fast image-to-video model ComfyUI 24 GB VRAM' } } },
  { text: '', call: { name: 'web_search', args: { query: 'LTX 2.3 image to video ComfyUI workflow' } } },
  {
    text: [
      'Here is what fits your PC best:',
      '',
      '| | LTX 2.3 (distilled) | Your setup now |',
      '|---|---|---|',
      '| Video | 5 s clips, image to video | none |',
      '| Speed | about a minute a clip | — |',
      '| LoRAs | good support | — |',
      '',
      'My plan: download it, build a workflow, test it on pictures from your chats, and show you the clips before anything changes in the app.'
    ].join('\n'),
    call: { name: 'ask_user', args: { question: 'Shall I download LTX 2.3 (about 30 GB) and start testing?', options: ['Yes, go ahead', 'Show me alternatives first', 'Not now'] } }
  }
]
function orchestrate(asked: { stream?: boolean; messages: { role: string; content: unknown }[] }, res: import('node:http').ServerResponse): void {
  void (async () => {
    const lastUser = asked.messages.map((m) => m.role).lastIndexOf('user')
    const step = LAB[asked.messages.slice(lastUser).filter((m) => m.role === 'tool').length]
    const usage = { prompt_tokens: 4000, completion_tokens: 120, cost: 0.004 }
    const calls = step?.call ? [{ index: 0, id: `call_${Date.now()}`, type: 'function', function: { name: step.call.name, arguments: JSON.stringify(step.call.args) } }] : undefined
    const text = step ? step.text : 'Done.'
    if (!asked.stream) {
      if (live) await sleep(1500)
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: text, tool_calls: calls }, finish_reason: calls ? 'tool_calls' : 'stop' }], usage }))
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (live) await sleep(700)
    for (const p of text.match(/[^\n ]+[ ]*|\n/g) ?? []) {
      res.write(`data: ${JSON.stringify({ provider: 'Demo', choices: [{ delta: { content: p } }] })}\n\n`)
      if (live) await sleep(28)
    }
    if (calls) res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: calls } }] })}\n\n`)
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: calls ? 'tool_calls' : 'stop' }], usage })}\n\n`)
    res.end('data: [DONE]\n\n')
  })()
}

const model = createServer((req, res) => {
  lastAsked = Date.now()
  const url = new URL(req.url ?? '/', 'http://x')
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    void (async () => {
      const json = (v: unknown): void => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(v))
      }
      if (url.pathname.endsWith('/models'))
        return json({
          data: [
            ...['demo/writer', 'demo/director'].map((id) => ({ id, name: id === 'demo/writer' ? 'Demo writer' : 'Demo director', context_length: 200000, architecture: { input_modalities: ['text'] }, supported_parameters: ['structured_outputs', 'response_format'], pricing: { prompt: '0', completion: '0' } })),
            { id: 'demo/lab', name: 'Demo lab model', context_length: 200000, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['tools'], pricing: { prompt: '0.000001', completion: '0.000002' } }
          ]
        })
      if (url.pathname.endsWith('/credits')) return json({ data: { total_credits: 25, total_usage: 6.42 } })
      if (url.pathname.endsWith('/key')) return json({ data: { usage_daily: 0.12, limit: null } })
      if (!url.pathname.endsWith('/chat/completions')) {
        res.writeHead(404)
        return res.end()
      }
      const asked = JSON.parse(body) as { stream?: boolean; tools?: { type: string }[]; messages: { role: string; content: unknown }[] }
      if (asked.tools?.some((t) => t.type === 'openrouter:web_search')) {
        if (live) await sleep(1200)
        return json({ choices: [{ message: { role: 'assistant', content: 'Found 3 results.', annotations: SEARCH } }], usage: { prompt_tokens: 100, completion_tokens: 10, cost: 0.005 } })
      }
      if (asked.tools?.length) return orchestrate(asked, res)
      const system = asked.messages.filter((m) => m.role === 'system').map((m) => text(m.content)).join('\n')
      const all = asked.messages.map((m) => text(m.content)).join('\n')
      const users = asked.messages.filter((m) => m.role === 'user').map((m) => text(m.content))
      const job = JOBS.find(([re]) => re.test(system))?.[1] ?? 'other'
      const beat = beatOf(all, users.join('\n'))
      const say = async (content: string, pace: number): Promise<void> => {
        if (!asked.stream) {
          if (live) await sleep(pace * 40)
          return json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } })
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const parts = live ? content.match(/\S+\s*/g) ?? [content] : [content]
        for (const p of parts) {
          res.write(`data: ${JSON.stringify({ provider: 'Demo', choices: [{ delta: { content: p } }] })}\n\n`)
          if (live) await sleep(pace)
        }
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } })}\n\n`)
        res.end('data: [DONE]\n\n')
      }
      if (job === 'writer') return say(beat.reply || '...', 55)
      if (job === 'director') {
        if (live) await sleep(1400)
        return say(
          JSON.stringify({
            analysis: beat.beat,
            scene: beat.scene,
            scene_changed: true,
            look: '',
            look_changed: false,
            outfit: [],
            memory: beat.memory,
            beat: beat.beat,
            guidance: 'Keep it warm and wry; short sentences.',
            image: beat.shot
              ? { generate: true, aspect: 'landscape', character: 'present', figures: [], prompt: beat.shot.prompt, motion: beat.shot.motion, shots: 'take' }
              : { generate: false, aspect: 'landscape', character: 'present', figures: [], prompt: beat.scene.description, motion: '', shots: 'take' }
          }),
          0
        )
      }
      if (job === 'caption') return say(beat.shot?.caption ?? beat.scene.description, 0)
      if (job === 'motion') return say(beat.shot?.motion ?? '', 0)
      if (job === 'video direction') return say(JSON.stringify({ motion: beat.shot?.motion ?? '', shots: 'take' }), 0)
      return say('{}', 0)
    })()
  })
})

const listen = (s: ReturnType<typeof createServer>, port: number): Promise<void> => new Promise((r) => s.listen(port, '127.0.0.1', () => r()))

async function fill(): Promise<void> {
  // the only files written by hand: the stand-in ComfyUI, and the app counted as in use before (no first-start pages)
  mkdirSync(join(data!, 'library'), { recursive: true })
  writeFileSync(join(data!, 'library', 'settings.json'), JSON.stringify({ comfy: { url: `http://127.0.0.1:${comfyPort}`, autoStart: false, launcherPath: '', backgroundCommand: '' }, screen: { auto: false, lab: false } }, null, 2))
  writeFileSync(join(data!, 'library', 'onboarding.json'), JSON.stringify({ startedAt: Date.now(), existing: true, seen: { welcome: Date.now() }, firsts: {} }, null, 2))

  const store = await import('../../src/server/store')
  const videos = await import('../../src/server/video')
  const pipeline = await import('../../src/server/pipeline')
  const notify = await import('../../src/server/notify')
  const pictures = await import('../../src/server/pictures')

  const first = await store.getSettings()
  if (first.comfy.url !== `http://127.0.0.1:${comfyPort}` || first.comfy.autoStart) throw new Error(`The settings do not name the stand-in ComfyUI (they name ${first.comfy.url}). Nothing was made.`)
  await store.setKey('openrouter', 'a-stand-in-key')
  // a picture workflow (the tests' made-up one): the headline turn draws a picture before its video
  adoptPictureFixtures(pictures)
  await store.saveSettings({
    comfy: { ...first.comfy, ...fixtureComfy(), unet: 'demo-picture.safetensors', clip: 'demo-clip.safetensors', vae: 'demo-vae.safetensors', livePreview: false },
    persona: { ...first.persona, name: 'Rookie' },
    openrouter: { ...first.openrouter, writerModel: 'demo/writer', directorModel: 'demo/director', modelHistory: ['demo/writer', 'demo/director'] }
  })
  // a video workflow, so the send button offers all three kinds; its numbers are those of the headline's
  // clip (5 s at 25 a second, frames on a step of 8: 129), and it takes the line said
  await videos.adoptVideoWorkflow({
    name: 'demo-video',
    description: 'Stand-in video workflow.',
    graph: {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'video.safetensors' } },
      '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
      '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
      '6': { class_type: 'PrimitiveString', inputs: { value: '{{speechText}}' } },
      '5': { class_type: 'EmptyVideoLatent', inputs: { width: '{{width}}', height: '{{height}}', length: '{{frames}}' } },
      '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } }
    }
  })
  const vbase = videos.cleanVideoSettings((await store.getSettings()).video)
  await store.saveSettings({ video: videos.cleanVideoSettings({ ...videos.withProfile(vbase, 'standard', { ...videos.profileOf(vbase, 'standard'), workflow: 'demo-video', seconds: 5, fps: 25, frameStep: 8 }), parts: 1 }) })

  // the lab: the scripted orchestrator, and a models folder of its own (never the PC's)
  const { loadConfig, saveConfig } = await import('../../src/lab/config')
  mkdirSync(join(data!, 'models'), { recursive: true })
  await saveConfig({ ...(await loadConfig()), orchestratorModel: 'demo/lab', modelsDir: join(data!, 'models') })

  const talia = await store.saveCharacter({
    ...store.blankCharacter(),
    name: 'Talia Voss',
    tagline: 'Chief engineer of a salvage tug held together with tape and stubbornness.',
    appearance: 'A woman in her thirties, short dark hair, grease-stained orange flight suit, a headlamp on her brow.',
    personality: 'Wry, unflappable, secretly proud of every rookie she trains.',
    scenario: 'The salvage tug Meridian Drift limps away from a derelict freighter after a micrometeor strike. You are the new hire; Talia is the chief engineer.',
    firstMessage:
      '*Red emergency light washes over the engine room. Talia slides out from under a coolant manifold, grease on her cheek, and tosses you a magnetic wrench.* "Welcome aboard, rookie. Hope you like overtime. Something just punched a hole in cargo bay three."',
    imageStyle: 'cinematic science fiction film still',
    tags: ['sci-fi']
  })
  const k7 = await store.saveCharacter({
    ...store.blankCharacter(),
    name: 'K-7',
    tagline: 'The last archivist of an empty space station, still keeping the shelves in order.',
    appearance: 'A slender android with a cracked porcelain faceplate and soft amber eyes.',
    personality: 'Courteous, precise, starved for conversation.',
    scenario: 'You dock at the derelict station Halcyon looking for salvage, and find its archivist still at work.',
    firstMessage: '*Dust drifts through the beam of your torch. Somewhere among the shelves, servos whir, and an amber light turns toward you.* "A visitor. How irregular. Please do not touch the crystals; they are filed."',
    imageStyle: 'cinematic science fiction film still',
    tags: ['sci-fi']
  })

  const juno = await store.saveCharacter({
    ...store.blankCharacter(),
    name: 'Juno Kade',
    tagline: 'A data runner in a rain-soaked cyberpunk city, one step ahead of the corporations.',
    appearance: 'A woman in her early twenties with short black hair streaked with hot-pink highlights, a small button nose and sharp dark eyes. Gold blazer over a white ribbed tank top, black leather pants, a black choker, scuffed combat boots, a compact chrome pistol holstered under the blazer.',
    personality: 'Quick, cocky and fiercely loyal. Talks fast, jokes under pressure, never leaves a partner behind, and always has an exit planned.',
    scenario: "Lumen City, 2189: rain, neon and holograms over a vertical city run by arcology corporations. You are Juno's new partner. Tonight's job went sideways: the chip she lifted belongs to the Halcyon Arcology, and its enforcement drones are already looking for her.",
    firstMessage:
      '*Rain hammers the awning of an all-night noodle stall three hundred floors above the street. Pink and cyan holograms flicker across the wet chrome. Juno slides onto the stool beside you, shaking water out of her hair, and presses a warm data chip into your palm.* "Don\'t look at it. Don\'t ask what\'s on it. Just hold on to it for ten minutes and act like you\'re enjoying the noodles."',
    imageStyle: 'cinematic cyberpunk film still',
    tags: ['sci-fi', 'cyberpunk']
  })

  const idle = async (chatId: string): Promise<Chat> => {
    for (let i = 0; i < 2400; i++) {
      await sleep(50)
      const chat = await store.getChat(chatId)
      if (!chat) throw new Error('the chat is gone')
      const busy = chat.establishing || chat.messages.some((m) => m.swipes.some((s) => s.status === 'writing' || s.status === 'directing' || notify.isWorking(s.id)))
      if (!busy && Date.now() - lastAsked > 1500) return chat
    }
    throw new Error('the chat was still busy after two minutes')
  }
  const c2 = await pipeline.createChat(k7.id)
  await idle(c2.id)
  const c3 = await pipeline.createChat(juno.id)
  await idle(c3.id)
  const c1 = await pipeline.createChat(talia.id)
  await idle(c1.id)
  await pipeline.send(c1.id, '*I catch the wrench.* What do you need me to do?', { kind: 'text' })
  await idle(c1.id)
  await pipeline.send(c1.id, '*I crawl through and flip the breakers on the green panel.* Seals are holding!', { kind: 'text' })
  await idle(c1.id)
  // the recordings show no pictures: the opening shot's attempt (no picture model is set) is taken off
  for (const id of [c1.id, c2.id, c3.id]) {
    const chat = (await store.getChat(id))!
    for (const m of chat.messages) for (const s of m.swipes) delete s.image
    await store.saveChat(chat)
  }
  console.log(`filled: chats talia=${c1.id} k7=${c2.id} juno=${c3.id}`)
}

async function main(): Promise<void> {
  await listen(comfy, comfyPort)
  await listen(model, modelPort)
  process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${modelPort}`
  if (fresh) await fill()
  live = true
  console.log(`READY comfy=${comfyPort} model=${modelPort} pid=${process.pid} media=${mediaDir ?? "none (one-pixel stand-ins)"}`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
