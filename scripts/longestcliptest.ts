/**
 * The longest clip a video workflow's model makes on this PC (VideoWorkflowInfo.longestFrames): a high
 * quality video twice the length of a 14B model's clip did not fit a 16 GB card, ComfyUI moved the
 * model in and out of memory at every step, and the render crawled for most of an hour while the lab
 * waited. Checked here: the record keeps the limit (set, kept when adopted again and when numbers are
 * saved, taken away with 0), videos.tooLong and checkLength, a render refused before anything reaches
 * ComfyUI (adopted or tried as a template, a later part's workflow too), the chat's makeVideo and the
 * lab's videoJobFor refusing a high quality video before a prompt is written, and the lab's
 * video_longest tool (refusals in words for what it is not given) with set_video's view.
 * Made-up data on a scratch data folder; the made-up ComfyUI listens on a free port; no model is called.
 * Run: SCENECHAT_DATA=<an empty scratch folder> node --import tsx scripts/longestcliptest.ts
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
const mp4 = (frames: number, fps: number): Buffer =>
  Buffer.concat([
    box('ftyp', Buffer.from('isom', 'latin1'), words(0)),
    box('moov', box('trak', box('mdia', box('mdhd', words(0, 0, 0, fps, frames)), box('hdlr', words(0, 0), Buffer.from('vide', 'latin1'), words(0, 0, 0)), box('minf', box('stbl', box('stts', words(0, 1, frames, 1)))))))
  ])

// ---- a made-up ComfyUI that counts the jobs it is sent
type Graph = Record<string, { class_type: string; inputs: Record<string, any> }>
const jobs: { id: string; graph: Graph }[] = []
const frameCountOf = (g: Graph): number => Number(Object.values(g).find((n) => n.class_type === 'EmptyVideoLatent')?.inputs.length ?? 0)
const rateOf = (g: Graph): number => Number(Object.values(g).find((n) => n.class_type === 'SaveVideo')?.inputs.fps ?? 0)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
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
      if (Object.values(j.graph).some((n) => n.class_type === 'PreviewImage')) return json({ [id]: { status: { completed: true, status_str: 'success' }, outputs: { '4': { images: [{ filename: `${j.id}.png`, subfolder: '', type: 'temp' }] } } } })
      return json({ [id]: { status: { completed: true, status_str: 'success' }, outputs: { '4': { images: [{ filename: `${j.id}.mp4`, subfolder: '', type: 'output' }], animated: [true] } } } })
    }
    if (url.pathname === '/view') {
      if (/\.png$/.test(url.searchParams.get('filename') ?? '')) {
        res.writeHead(200, { 'content-type': 'image/png' })
        return res.end(PNG)
      }
      const j = jobs.find((x) => `${x.id}.mp4` === url.searchParams.get('filename'))
      if (!j) return json({}, 404)
      res.writeHead(200, { 'content-type': 'video/mp4' })
      return res.end(mp4(frameCountOf(j.graph), rateOf(j.graph)))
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

/** A made-up video model's graph that reads the app's length and rate. */
const graph = (extra: Graph = {}): Graph => ({
  '1': { class_type: 'UNETLoader', inputs: { unet_name: 'made-up-video.safetensors' } },
  '2': { class_type: 'LoadImage', inputs: { image: '{{image}}' } },
  '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', clip: ['9', 0] } },
  '9': { class_type: 'CLIPLoader', inputs: { clip_name: 'some-text-encoder.safetensors' } },
  '5': { class_type: 'EmptyVideoLatent', inputs: { width: '{{width}}', height: '{{height}}', length: '{{frames}}', batch_size: 1 } },
  '4': { class_type: 'SaveVideo', inputs: { video: ['1', 0], fps: '{{fps}}', seed: '{{seed}}' } },
  ...extra
})
const continuing = (): Graph => graph({ '7': { class_type: 'LoadVideo', inputs: { file: '{{previous}}' } }, '8': { class_type: 'PrimitiveInt', inputs: { value: '{{contextFrames}}' } } })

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
  const recordOf = (name: string): Record<string, unknown> => JSON.parse(readFileSync(join(store.libraryDir(), 'workflows', `${name}.json`), 'utf8'))

  // ---- the record
  await videos.adoptVideoWorkflow({ name: 'wf-big', description: 'a made-up model too big for long clips', graph: graph() })
  await videos.adoptVideoWorkflow({ name: 'wf-small', description: 'a made-up model with no limit known', graph: graph() })
  await videos.adoptVideoWorkflow({ name: 'wf-more', description: 'a made-up model that continues a video', graph: continuing() })
  check('a workflow adopted has no limit', (await videos.loadVideoWorkflow('wf-big')).longestFrames === undefined && !('longestFrames' in recordOf('wf-big')))
  let info = await videos.setLongest('wf-big', 121)
  check('setLongest keeps it in the file and answers the record without its graph', recordOf('wf-big').longestFrames === 121 && info.longestFrames === 121 && info.was === undefined && !('graph' in info), info)
  check('the list of adopted workflows says it', (await videos.listVideoWorkflows()).find((w) => w.name === 'wf-big')?.longestFrames === 121)
  check('and a workflow with none says none', (await videos.listVideoWorkflows()).find((w) => w.name === 'wf-small')?.longestFrames === undefined)
  const again = await videos.adoptVideoWorkflow({ name: 'wf-big', description: 'adopted again, graph improved', graph: graph({ '6': { class_type: 'Note', inputs: {} } }) })
  check('adopting the workflow again keeps the limit (it is the model\'s)', again.longestFrames === 121 && recordOf('wf-big').longestFrames === 121, again)
  await videos.rememberNumbers({ ...(await store.getSettings()).video, workflow: 'wf-big' })
  check('saving numbers into the record keeps it', recordOf('wf-big').longestFrames === 121 && !!recordOf('wf-big').numbers)
  for (const bad of [1, 1.5, -3, 5000, Number.NaN]) {
    const e = await videos.setLongest('wf-big', bad).then(() => '', (x: Error) => x.message)
    check(`setLongest refuses ${bad} in words and changes nothing`, /whole number of frames from 2 to/.test(e) && /Nothing was changed/.test(e) && recordOf('wf-big').longestFrames === 121, e)
  }
  check('setLongest on a name not adopted is refused', /not in the library/.test(await videos.setLongest('wf-none', 81).then(() => '', (x: Error) => x.message)))

  // ---- the words
  check('a clip that fits: nothing to say', videos.tooLong({ name: 'wf-big', longestFrames: 121 }, 121, 24) === undefined)
  check('no limit known: nothing to say', videos.tooLong({ name: 'wf-small' }, 2000, 24) === undefined)
  const said = videos.tooLong({ name: 'wf-big', longestFrames: 121 }, 241, 24) ?? ''
  check(
    'a clip too long: both lengths in frames and seconds, nothing queued, what to do instead, not to send it again',
    /"wf-big" makes at most 121 frames in one clip on this PC \(5\.0 s at 24 a second\), and this video asks for 241 \(10\.0 s at 24 a second\)/.test(said) &&
      /Nothing was written or queued/.test(said) && /standard quality/.test(said) && /Sending the same request again is refused/.test(said),
    said
  )
  check('a record with a broken value counts as no limit', videos.tooLong({ name: 'x', longestFrames: 0.5 }, 241, 24) === undefined && videos.tooLong({ name: 'x', longestFrames: 'many' as never }, 241, 24) === undefined)

  // ---- a render: refused before ComfyUI is sent anything
  const job = (workflow: string, frames: number, extend?: string): any => ({ workflow, prompt: 'The apple rolls.', negative: '', seed: 7, width: 512, height: 512, frames, fps: 24, timeoutMinutes: 1, ...(extend ? { extend: { workflow: extend, context: 8, overlap: 0 } } : {}) })
  const how = (): any => ({ onProgress: () => undefined })
  let sent = jobs.length
  let e = await videos.makeVideo(settings, job('wf-big', 241), PNG, how()).then(() => '', (x: Error) => x.message)
  check('a render longer than the limit is refused, and ComfyUI is sent nothing', /makes at most 121 frames/.test(e) && jobs.length === sent, { e, sent: jobs.length - sent })
  let made = await videos.makeVideo(settings, job('wf-big', 121), PNG, how())
  check('one at the limit is made', videos.probeMp4(made.whole.data)?.frames === 121 && jobs.length === sent + 1)
  made = await videos.makeVideo(settings, job('wf-small', 241), PNG, how())
  check('a workflow with no limit makes the long one, as before', videos.probeMp4(made.whole.data)?.frames === 241)
  sent = jobs.length
  e = await videos.makeVideo(settings, job('wf-big', 241), PNG, { ...how(), template: graph() }).then(() => '', (x: Error) => x.message)
  check('a graph tried in place of an adopted workflow keeps that workflow\'s limit', /makes at most 121 frames/.test(e) && jobs.length === sent, e)
  await videos.setLongest('wf-more', 97)
  e = await videos.checkLength(job('wf-small', 121, 'wf-more')).then(() => '', (x: Error) => x.message)
  check('checkLength: the workflow that continues a video has its own limit', /"wf-more" makes at most 97 frames/.test(e), e)
  check('checkLength: within both, nothing is said', await videos.checkLength(job('wf-big', 97, 'wf-more')).then(() => true, () => false))
  sent = jobs.length
  e = await videos.makeVideo(settings, job('wf-small', 121, 'wf-more'), PNG, how(), [{ prompt: 'It stops.', seed: 8 }]).then(() => '', (x: Error) => x.message)
  check('a later part made by a workflow with a shorter limit is refused before the first part is made', /"wf-more" makes at most 97 frames/.test(e) && jobs.length === sent, { e, sent: jobs.length - sent })

  // ---- the lab: video_longest and set_video
  const run = { id: 'test-run', dir: join(process.env.SCENECHAT_DATA!, 'lab-run'), config: await loadConfig(), model: 'test', signal: new AbortController().signal, images: new Map(), renders: 0 } as never
  mkdirSync(join(process.env.SCENECHAT_DATA!, 'lab-run'), { recursive: true })
  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, any>> => {
    try {
      const out = (await callTool(name, JSON.stringify(args), run, true)) as Record<string, any>
      // a tool's refusal comes back as { error }
      return typeof out?.error === 'string' ? { threw: out.error } : out
    } catch (x) {
      return { threw: x instanceof Error ? x.message : String(x) }
    }
  }
  let r = await call('set_video', { style: 'default', workflow: 'wf-big', seconds: 5, fps: 24, frameStep: 8, highLength: 2 })
  check('set_video shows the limit in its list of adopted workflows', /wf-big .*makes at most 121 frames in one clip/.test(JSON.stringify(r.now?.adoptedWorkflows ?? [])), r.now?.adoptedWorkflows ?? r)
  check('and says high quality is refused for the standard profile', /standard: wf-big makes at most 121 frames in one clip, and high quality asks for 241: refused/.test(JSON.stringify(r.now?.highQualityRefusedFor ?? '')), r.now?.highQualityRefusedFor ?? r)
  r = await call('video_longest', { frames: 81 })
  check('video_longest without workflow: refused in words, naming the adopted workflows', /needs workflow/.test(r.threw ?? '') && /wf-big/.test(r.threw ?? '') && /Nothing was changed/.test(r.threw ?? '') && recordOf('wf-big').longestFrames === 121, r)
  r = await call('video_longest', { workflow: 'wf-big' })
  check('video_longest without frames: refused in words, nothing is taken away', /needs frames/.test(r.threw ?? '') && recordOf('wf-big').longestFrames === 121, r)
  r = await call('video_longest', { workflow: 'wf-nothing', frames: 81 })
  check('video_longest on a name not adopted: refused in words', /not an adopted video workflow/.test(r.threw ?? ''), r)
  r = await call('video_longest', { workflow: 'wf-big', frames: 161 })
  check('video_longest sets it and says what it comes to for the profile, standard and high quality', r.longestFrames === 161 && r.was === 121 && /standard 121 frames \(5\.0 s at 24 a second\): made; high quality 241 frames \(10\.0 s at 24 a second\): REFUSED/.test(r.profiles?.standard ?? ''), r)
  r = await call('video_longest', { workflow: 'wf-big', frames: '241' })
  check('a number given as text is read', r.longestFrames === 241 && /high quality 241 frames .*: made/.test(r.profiles?.standard ?? ''), r)
  r = await call('video_longest', { workflow: 'wf-big', frames: 0 })
  check('0 takes the limit away', r.longestFrames === '(no limit)' && !('longestFrames' in recordOf('wf-big')), r)
  r = await call('set_video', { style: 'default' })
  check('with no limit, set_video says nothing is refused', r.now && r.now.highQualityRefusedFor === undefined, r.now?.highQualityRefusedFor)
  await call('video_longest', { workflow: 'wf-big', frames: 121 })

  // ---- a chat's video in high quality, and the lab's job of one: refused before a prompt is written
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
      { id: 'a1', role: 'assistant', sel: 0, createdAt: 2, swipes: [{ id: 's-a1', content: 'The apple sits on the table.', status: 'done', createdAt: 2, tags: [], image: { id: 'i-a1', file: 'i1.png', prompt: 'A red apple on a table.', negative: '', seed: 1, width: 512, height: 512, status: 'done' } }] }
    ]
  } as unknown as Chat
  mkdirSync(store.chatDir(chat.id), { recursive: true })
  writeFileSync(join(store.chatDir(chat.id), 'i1.png'), PNG)
  await store.saveChat(chat)
  sent = jobs.length
  e = await pipeline.makeVideo(chat.id, 's-a1', { quality: 'high' }).then(() => '', (x: Error) => x.message)
  const after = await store.getChat(chat.id)
  check(
    "the chat's high quality video is refused in words, and the picture is left without a video in progress",
    /makes at most 121 frames in one clip on this PC/.test(e) && /asks for 241/.test(e) && !after?.messages[1].swipes[0].image?.video && jobs.length === sent,
    { e, video: after?.messages[1].swipes[0].image?.video }
  )
  const jobFor = (changes: Record<string, unknown>): Promise<any> => pipeline.videoJobFor(chat.id, 'a1', { tags: [], ...changes } as never).catch((x: unknown) => ({ threw: x instanceof Error ? x.message : String(x) }))
  let j = await jobFor({ quality: 'high' })
  check("the lab's job of a high quality video is refused before anything is directed or written", /makes at most 121 frames/.test(j.threw ?? '') && /asks for 241/.test(j.threw ?? ''), j.threw ?? j)
  j = await jobFor({ quality: 'high', prompts: ['The apple rolls.'] })
  check('so is one with its prompts already written', /makes at most 121 frames/.test(j.threw ?? ''), j.threw ?? j)
  j = await jobFor({ prompts: ['The apple rolls.'] })
  check('the standard length is a job as before', !j.threw && j.job?.frames === 121 && j.job?.workflow === 'wf-big', j.threw ?? j.job)
  j = await jobFor({ quality: 'high', prompts: ['The apple rolls.'], workflow: 'wf-small' })
  check('high quality with a workflow that has no limit is a job as before', !j.threw && j.job?.frames === 241, j.threw ?? j.job)

  console.log(`\n${passed} passed, ${failed} failed`)
  comfy.close()
  process.exit(failed ? 1 : 0)
}

main().catch((x) => {
  console.error(x)
  process.exit(1)
})
