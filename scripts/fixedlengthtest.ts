/**
 * T-0052: a video workflow that fixes its length or its rate in the graph is said so, and so is a line
 * that is not given to the workflow. Checked here: what a graph reads and what it holds fixed
 * (videos.timingOf, timingNotes), the record of an adopted workflow (fixedLength, fixedFps, read from
 * the graph and never kept in the file), set_video's fixedInGraph, the workflows tool's view of a
 * saved video workflow, a video rendered by a stand-in ComfyUI that saves the frames its graph holds
 * (madeAsAsked: a note when the file is not as asked, none when it is; one part or several, high
 * quality), and the line a job leaves out (pipeline.videoJobFor lineLeftOut).
 * Made-up data on a scratch data folder; the made-up ComfyUI listens on a free port; no model is called.
 * Run: SCENECHAT_DATA=<an empty scratch folder> node --import tsx scripts/fixedlengthtest.ts
 */
import { createServer, type Server } from 'node:http'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo, Socket } from 'node:net'
import type { Chat } from '../src/shared/types'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA under a scratchpad path).')
if (existsSync(process.env.SCENECHAT_DATA) && readdirSync(process.env.SCENECHAT_DATA).length) throw new Error('SCENECHAT_DATA has to be an empty folder.')

let failed = 0
let passed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  else passed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1600)}`}`)
}
const listen = (s: Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)))

// ---- a skeleton MP4 of so many frames at so many a second
const box = (type: string, ...body: Buffer[]): Buffer => {
  const b = Buffer.concat(body)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(b.length + 8, 0)
  head.write(type, 4, 'latin1')
  return Buffer.concat([head, b])
}
const words = (...n: number[]): Buffer => {
  const b = Buffer.alloc(n.length * 4)
  n.forEach((v, i) => b.writeUInt32BE(v, i * 4))
  return b
}
const mp4 = (frames: number, fps: number, sound = false): Buffer =>
  Buffer.concat([
    box('ftyp', Buffer.from('isom', 'latin1'), words(0)),
    box(
      'moov',
      box('trak', box('mdia', box('mdhd', words(0, 0, 0, fps, frames)), box('hdlr', words(0, 0), Buffer.from('vide', 'latin1'), words(0, 0, 0)), box('minf', box('stbl', box('stts', words(0, 1, frames, 1)))))),
      ...(sound ? [box('trak', box('mdia', box('mdhd', words(0, 0, 0, 16000, 16000)), box('hdlr', words(0, 0), Buffer.from('soun', 'latin1'), words(0, 0, 0))))] : [])
    )
  ])

// ---- a made-up ComfyUI: a video job saves as many frames as its graph's latent holds, at the rate its saver holds
type Graph = Record<string, { class_type: string; inputs: Record<string, any> }>
interface Job {
  id: string
  graph: Graph
}
const jobs: Job[] = []
const frameCountOf = (g: Graph): number => Number(Object.values(g).find((n) => n.class_type === 'EmptyVideoLatent')?.inputs.length ?? 0)
const rateOf = (g: Graph): number => Number(Object.values(g).find((n) => n.class_type === 'SaveVideo')?.inputs.fps ?? 0)
const comfy = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const json = (v: unknown, status = 200): void => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(v))
  }
  const chunks: Buffer[] = []
  req.on('data', (d: Buffer) => chunks.push(d))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    if (url.pathname === '/system_stats') return json({ system: { argv: [], ram_total: 32 * 1024 ** 3, ram_free: 20 * 1024 ** 3 }, devices: [{ name: 'test', vram_total: 16 * 1024 ** 3, vram_free: 12 * 1024 ** 3 }] })
    if (url.pathname === '/queue') return json({ queue_running: [], queue_pending: [] })
    if (url.pathname === '/interrupt' || url.pathname === '/free') return json({})
    if (url.pathname.startsWith('/object_info')) return json({})
    if (url.pathname === '/internal/logs/raw') return json({ entries: [] })
    if (url.pathname === '/upload/image') return json({ name: /filename="([^"]+)"/.exec(body.toString('latin1'))?.[1] ?? 'upload.png', subfolder: '', type: 'temp' })
    if (url.pathname === '/prompt' && req.method === 'POST') {
      const j = { id: `p${jobs.length + 1}`, graph: (JSON.parse(body.toString('utf8')) as { prompt: Graph }).prompt }
      jobs.push(j)
      return json({ prompt_id: j.id })
    }
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.split('/')[2]
      const j = jobs.find((x) => x.id === id)
      if (!j) return json({})
      // the last frame of a video (comfy.lastFrame): a picture
      if (Object.values(j.graph).some((n) => n.class_type === 'PreviewImage')) return json({ [id]: { status: { completed: true, status_str: 'success' }, outputs: { '4': { images: [{ filename: `${j.id}.png`, subfolder: '', type: 'temp' }] } } } })
      const saver = Object.entries(j.graph).find(([, n]) => n.class_type === 'SaveVideo')?.[0] ?? '4'
      return json({ [id]: { status: { completed: true, status_str: 'success' }, outputs: { [saver]: { images: [{ filename: `${j.id}.mp4`, subfolder: '', type: 'output' }], animated: [true] } } } })
    }
    if (url.pathname === '/view') {
      if (/\.png$/.test(url.searchParams.get('filename') ?? '')) {
        res.writeHead(200, { 'content-type': 'image/png' })
        return res.end(PNG)
      }
      const j = jobs.find((x) => `${x.id}.mp4` === url.searchParams.get('filename'))
      if (!j) return json({}, 404)
      res.writeHead(200, { 'content-type': 'video/mp4' })
      return res.end(mp4(frameCountOf(j.graph), rateOf(j.graph), Object.values(j.graph).some((n) => n.class_type === 'MakesSound')))
    }
    res.writeHead(404)
    res.end()
  })
})
comfy.on('upgrade', (req, socket: Socket) => {
  const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  socket.on('data', () => undefined)
  socket.on('error', () => undefined)
})

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

/** A made-up video model's graph: its latent holds the length, its saver the rate; either a placeholder or a number. */
const graph = (length: string | number, fps: string | number, extra: Graph = {}): Graph => ({
  '1': { class_type: 'UNETLoader', inputs: { unet_name: 'made-up-video.safetensors' } },
  '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
  '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', clip: ['9', 0] } },
  '9': { class_type: 'CLIPLoader', inputs: { clip_name: 'some-text-encoder.safetensors' } },
  '5': { class_type: 'EmptyVideoLatent', inputs: { width: '{{width}}', height: '{{height}}', length, batch_size: 1 } },
  '6': { class_type: 'ImageFromBatch', inputs: { image: ['2', 0], batch_index: 0, length: 1 } },
  '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps, seed: '{{seed}}' } },
  ...extra
})

async function main(): Promise<void> {
  const port = await listen(comfy)
  const store = await import('../src/server/store')
  const videos = await import('../src/server/video')
  const graphs = await import('../src/lab/graph')
  const pipeline = await import('../src/server/pipeline')
  const { callTool } = await import('../src/lab/tools')
  const { loadConfig } = await import('../src/lab/config')
  mkdirSync(store.libraryDir(), { recursive: true })
  await store.saveSettings({ comfy: { ...(await store.getSettings()).comfy, url: `http://127.0.0.1:${port}` } })
  const settings = await store.getSettings()

  // ---- what a graph reads, and what it holds fixed
  const free = videos.timingOf(graph('{{frames}}', '{{fps}}') as never)
  check('a graph that reads {{frames}} and {{fps}}: both are the app\'s to set, nothing is named fixed', free.length && free.fps && !free.fixedLength.length && !free.fixedFps.length, free)
  check('{{seconds}} sets the length too', videos.timingOf(graph(121, '{{fps}}', { '7': { class_type: 'PrimitiveFloat', inputs: { value: '{{seconds}}' } } }) as never).length)
  const fixed = videos.timingOf(graph(121, 24) as never)
  check(
    'a graph with numbers: its length and its rate are fixed, each at the input that holds it (not the length of ImageFromBatch)',
    !fixed.length && !fixed.fps && JSON.stringify(fixed.fixedLength) === JSON.stringify([{ node: '5', class: 'EmptyVideoLatent', input: 'length', value: 121 }]) && fixed.fixedFps.length === 1 && fixed.fixedFps[0].value === 24,
    fixed
  )
  let notes = videos.timingNotes('wf-fixed', graph(121, 24) as never, 24)
  check(
    'in words: the length fixed at node 5, with what does not change it and the placeholder to put there; a rate that is the profile\'s is not named',
    notes.length === 1 && /reads neither \{\{frames\}\} nor \{\{seconds\}\}/.test(notes[0]) && /node 5 \(EmptyVideoLatent\) length 121/.test(notes[0]) && /high quality/.test(notes[0]) && /"\{\{frames\}\}"/.test(notes[0]),
    notes
  )
  notes = videos.timingNotes('wf-fixed', graph('{{frames}}', 30) as never, 24)
  check('a rate that differs from the profile\'s is named, with both numbers', notes.length === 1 && /node 4 \(SaveVideo\) fps 30/.test(notes[0]) && /not the 24 of its profile/.test(notes[0]), notes)
  check('a graph that reads both has nothing to say', videos.timingNotes('wf-free', graph('{{frames}}', '{{fps}}') as never, 24).length === 0)
  check('a length fixed where no input can be named is still said', /in no input of a video node/.test(videos.timingNotes('wf-x', graph('{{frames}}', '{{fps}}', { '5': { class_type: 'SomethingElse', inputs: {} } }) as never)[0] ?? ''))

  // ---- madeAsAsked
  const g = graph(121, 24) as never
  check('as asked: no note', videos.madeAsAsked('wf', g, { frames: 121, fps: 24 }, { frames: 121, fps: 24 }) === undefined)
  check('a frame or two off is as asked (a model that drops its first frame)', videos.madeAsAsked('wf', g, { frames: 121, fps: 24 }, { frames: 120, fps: 24 }) === undefined)
  const half = videos.madeAsAsked('wf', g, { frames: 241, fps: 24 }, { frames: 121, fps: 24 })
  check('half as long: said with both lengths and the fixed input as the cause', !!half && /saved 121 frames at 24 a second \(5\.0 s\) where 241 frames at 24 a second \(10\.0 s\)/.test(half) && /node 5 \(EmptyVideoLatent\) length 121/.test(half), half)
  const other = videos.madeAsAsked('wf', graph('{{frames}}', '{{fps}}') as never, { frames: 97, fps: 24 }, { frames: 49, fps: 24 })
  check('a graph that reads the count and saved another: said so, no fixed input blamed', !!other && /reads the frame count and saved another/.test(other) && !/node/.test(other), other)
  check('a file that says nothing: no note', videos.madeAsAsked('wf', g, { frames: 97, fps: 24 }, undefined) === undefined)

  // ---- adopted workflows: the record says it, read from the graph, not kept in the file
  const fixedInfo = await videos.adoptVideoWorkflow({ name: 'wf-fixed', description: 'made-up model with numbers in it', graph: graph(121, 24) })
  const freeInfo = await videos.adoptVideoWorkflow({ name: 'wf-free', description: 'made-up model with placeholders', graph: graph('{{frames}}', '{{fps}}') })
  check('adopting answers with the fixed length and rate', fixedInfo.fixedLength === 'node 5 (EmptyVideoLatent) length 121' && fixedInfo.fixedFps === 'node 4 (SaveVideo) fps 24', fixedInfo)
  check('and with neither for a graph that reads both', freeInfo.fixedLength === undefined && freeInfo.fixedFps === undefined, freeInfo)
  const listed = await videos.listVideoWorkflows()
  check('the list of adopted workflows says the same', listed.find((w) => w.name === 'wf-fixed')?.fixedLength === 'node 5 (EmptyVideoLatent) length 121' && listed.find((w) => w.name === 'wf-free')?.fixedLength === undefined, listed)
  const file = readFileSync(join(store.libraryDir(), 'workflows', 'wf-fixed.json'), 'utf8')
  check('the file does not keep it (it is read from the graph each time)', !/fixedLength|fixedFps/.test(file))
  // a record from before, or one written with the field, is read again from the graph
  const rec = JSON.parse(readFileSync(join(store.libraryDir(), 'workflows', 'wf-free.json'), 'utf8'))
  writeFileSync(join(store.libraryDir(), 'workflows', 'wf-free.json'), JSON.stringify({ ...rec, fixedLength: 'stale' }))
  check('a stale field in a file is not believed', (await videos.loadVideoWorkflow('wf-free')).fixedLength === undefined)
  await videos.rememberNumbers({ ...(await store.getSettings()).video, workflow: 'wf-fixed' })
  check('saving numbers into a record keeps the file free of it', !/fixedLength|fixedFps/.test(readFileSync(join(store.libraryDir(), 'workflows', 'wf-fixed.json'), 'utf8')))

  // ---- the lab: set_video and the workflows tool
  const run = { id: 'test-run', dir: join(process.env.SCENECHAT_DATA!, 'lab-run'), config: await loadConfig(), model: 'test', signal: new AbortController().signal, images: new Map(), renders: 0 } as never
  mkdirSync(join(process.env.SCENECHAT_DATA!, 'lab-run'), { recursive: true })
  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, any>> => {
    try {
      return (await callTool(name, JSON.stringify(args), run, true)) as Record<string, any>
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  await graphs.saveWorkflow('lab-fixed', 'a made-up model with its length fixed', graph(121, 30), 'test-run')
  await graphs.saveWorkflow('lab-free', 'a made-up model that reads everything', graph('{{frames}}', '{{fps}}', { '8': { class_type: 'PrimitiveString', inputs: { value: '{{speechText}}' } }, '7': { class_type: 'CLIPTextEncode', inputs: { text: '{{negative}}', clip: ['9', 0] } } }), 'test-run')
  await graphs.saveWorkflow('lab-picture', 'a picture workflow', {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'x.safetensors' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', clip: ['1', 1] } },
    '3': { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}', batch_size: 1 } },
    '4': { class_type: 'SaveImage', inputs: { images: ['3', 0] } }
  }, 'test-run')
  let r = await call('set_video', { style: 'default', workflow: 'lab-fixed', fps: 24, seconds: 5 })
  check(
    'set_video with a fixed workflow: fixedInGraph names the length and the rate that is not the profile\'s, and that it takes no negative prompt (the negative floor)',
    Array.isArray(r.fixedInGraph) && r.fixedInGraph.length === 3 && /node 5 \(EmptyVideoLatent\) length 121/.test(r.fixedInGraph[0]) && /fps 30/.test(r.fixedInGraph[1]) && /not the 24 of its profile/.test(r.fixedInGraph[1]) && /takes no \{\{negative\}\}/.test(r.fixedInGraph[2]),
    r.fixedInGraph ?? r
  )
  check("and the profile's list of adopted workflows marks it", /lab-fixed \(length fixed in the graph: node 5/.test(JSON.stringify(r.now?.adoptedWorkflows ?? [])), r.now?.adoptedWorkflows)
  r = await call('set_video', { style: 'default', workflow: 'lab-free' })
  check('set_video with a workflow that reads both: no fixedInGraph', r.fixedInGraph === undefined && !r.threw, r)
  r = await call('workflows', {})
  const row = (name: string): any => r.workflows?.find((w: any) => w.name === name)
  check(
    'the workflows list: what a video workflow reads, its length and rate fixed or set, its line',
    row('lab-fixed')?.video?.reads?.join() === 'image,prompt,seed,width,height' && /^FIXED in the graph: node 5/.test(row('lab-fixed')?.video?.length) && /^FIXED in the graph: node 4 \(SaveVideo\) fps 30/.test(row('lab-fixed')?.video?.fps) && /takes none/.test(row('lab-fixed')?.video?.spokenLine),
    row('lab-fixed')
  )
  check(
    'one that reads everything is said to be set by the app, and to take the words of a line',
    /^set by the app \(\{\{frames\}\}\)/.test(row('lab-free')?.video?.length) && /^set by the app/.test(row('lab-free')?.video?.fps) && /speechText/.test(row('lab-free')?.video?.spokenLine) && row('lab-free')?.video?.reads?.includes('speechText'),
    row('lab-free')
  )
  check('a picture workflow has no video view', row('lab-picture') && row('lab-picture').video === undefined, row('lab-picture'))
  r = await call('workflows', { name: 'lab-fixed' })
  check('one workflow with its graph has the view too', /^FIXED/.test(r.video?.length) && !!r.nodes, r.video ?? r)

  // ---- a render: the note comes with the video
  const job = (workflow: string, frames: number, fps = 24): any => ({ workflow, prompt: 'The apple rolls.', negative: '', seed: 7, width: 512, height: 512, frames, fps, timeoutMinutes: 1 })
  const how = (): any => ({ onProgress: () => undefined })
  let made = await videos.makeVideo(settings, job('wf-fixed', 121), PNG, how())
  check('a fixed workflow asked for its own length: no note', made.note === undefined, made.note)
  made = await videos.makeVideo(settings, job('wf-fixed', 241), PNG, how())
  check(
    'asked for twice that (high quality): the video comes, with a note of both lengths and the cause',
    !!made.whole && /saved 121 frames at 24 a second \(5\.0 s\) where 241 frames/.test(made.note ?? '') && /fixed in the graph \(node 5/.test(made.note ?? ''),
    made.note
  )
  made = await videos.makeVideo(settings, job('wf-free', 241), PNG, how())
  check('a workflow that reads the count makes what is asked, with no note', made.note === undefined && videos.probeMp4(made.whole.data)?.frames === 241, made.note)
  const parts = jobs.length
  made = await videos.makeVideo(settings, job('wf-fixed', 241), PNG, how(), [{ prompt: 'It stops.', seed: 8 }]).catch((e) => ({ whole: undefined as never, note: `threw: ${e}` }))
  const noteCount = (made.note?.match(/The video workflow "wf-fixed" saved/g) ?? []).length
  check('in two parts the note is said once, not once a part', noteCount === 1 && jobs.length > parts, { note: made.note, jobs: jobs.length - parts })
  const said: string[] = []
  made = await videos.makeVideo(settings, job('wf-fixed', 241), PNG, { ...how(), onNote: (n: string) => said.push(n) })
  check("a caller's own onNote hears it too", said.length === 1 && made.note === said[0], { said, note: made.note })

  // ---- a line the workflow takes none of: pipeline.videoJobFor says it (the lab's chat_video answers with it)
  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Still life' })
  const chat = {
    id: store.uid(),
    characterId: char.id,
    title: 'test',
    initialScene: store.emptyScene(),
    tags: [],
    createdAt: 1,
    updatedAt: 2,
    messages: [
      { id: 'u1', role: 'user', sel: 0, createdAt: 1, swipes: [{ id: 's-u1', content: 'I put the apple on the table.', status: 'done', createdAt: 1 }] },
      { id: 'a1', role: 'assistant', sel: 0, createdAt: 2, swipes: [{ id: 's-a1', content: 'She looks at the apple. "That one is ripe," she says.', status: 'done', createdAt: 2, image: { id: 'i-a1', file: 'i1.png', prompt: 'A red apple on a table.', negative: '', seed: 1, width: 512, height: 512, status: 'done' } }] },
      { id: 'a2', role: 'assistant', sel: 0, createdAt: 3, swipes: [{ id: 's-a2', content: 'The apple sits on the table.', status: 'done', createdAt: 3, image: { id: 'i-a2', file: 'i1.png', prompt: 'A red apple on a table.', negative: '', seed: 1, width: 512, height: 512, status: 'done' } }] }
    ]
  } as unknown as Chat
  mkdirSync(store.chatDir(chat.id), { recursive: true })
  writeFileSync(join(store.chatDir(chat.id), 'i1.png'), PNG)
  await store.saveChat(chat)
  const jobFor = (message: string, changes: Record<string, unknown>): Promise<any> => pipeline.videoJobFor(chat.id, message, { prompts: ['The apple rolls.'], tags: [], ...changes } as never).catch((e: unknown) => ({ threw: String(e) }))
  let j = await jobFor('a1', { workflow: 'wf-fixed' })
  check('a reply with a line and a workflow that takes none: lineLeftOut names the workflow', /video workflow "wf-fixed" takes none/.test(j.lineLeftOut ?? '') && !j.speech, j.lineLeftOut ?? j)
  j = await jobFor('a2', { workflow: 'wf-fixed' })
  check('a reply with no line: nothing to say', j.lineLeftOut === undefined && !j.threw, j.threw ?? j.lineLeftOut)
  j = await jobFor('a2', { workflow: 'wf-fixed', line: 'Ripe.' })
  check('a line given for a workflow that takes none is said as left out', /takes none/.test(j.lineLeftOut ?? ''), j.lineLeftOut ?? j)
  j = await jobFor('a1', { workflow: 'wf-fixed', line: '' })
  check("a line given as '' (nothing said): nothing left out", j.lineLeftOut === undefined, j.lineLeftOut)
  await graphs.saveWorkflow('lab-words', 'takes the words', graph('{{frames}}', '{{fps}}', { '8': { class_type: 'PrimitiveString', inputs: { value: '{{speechText}}' } } }), 'test-run')
  await videos.adoptVideoWorkflow(await graphs.loadWorkflow('lab-words'))
  j = await jobFor('a1', { workflow: 'lab-words', speaks: 'text' })
  check('a workflow that takes the words is given the line, and nothing is left out', j.lineLeftOut === undefined && /ripe/i.test(j.speech?.text ?? ''), { left: j.lineLeftOut, speech: j.speech, threw: j.threw })
  check('lineLeftOut words', /no \{\{speech\}\} for its sound, no \{\{speechText\}\} for its words/.test(pipeline.lineLeftOut('wf')))

  console.log(`\n${passed} passed, ${failed} failed`)
  comfy.close()
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
