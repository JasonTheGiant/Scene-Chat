// What chat_say loads and shows of a turn of a lab chat (tools.ts, showTurn): its picture, its video,
// frames of the video and the video's cuts, in the step that made the turn. On a scratch data folder
// with a made-up chat and a made-up ComfyUI: a picture is one flat colour, a "video" a list of them.
//   npx tsx scripts/chatsaytest.mts
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const data = mkdtempSync(join(tmpdir(), 'chatsay-test-'))
process.env.SCENECHAT_DATA = data
const store = await import('../src/server/store')
const { encodePng } = await import('../src/server/decisions')
const { showTurn } = await import('../src/lab/tools')
const { fitShowings } = await import('../src/lab/session')
const rulesets = await import('../src/server/rulesets')

const COLOURS: Record<string, [number, number, number]> = { green: [0, 200, 0], red: [200, 0, 0], teal: [0, 150, 150] }
const flat = (rgb: [number, number, number]): Buffer => {
  const px = new Uint8Array(64 * 64 * 3)
  for (let i = 0; i < 64 * 64; i++) px.set(rgb, i * 3)
  return encodePng(64, 64, px)
}
const video = (...frames: string[]): Buffer => Buffer.from(`FAKEVIDEO:${frames.join(',')};`)

// ---- a ComfyUI that "decodes" a made-up video into its frames
const outputs = new Map<string, Buffer>()
let uploaded: string[] = []
let jobs = 0
const comfy = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const json = (v: unknown): void => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(v))
  }
  const chunks: Buffer[] = []
  req.on('data', (d: Buffer) => chunks.push(d))
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('latin1')
    if (url.pathname === '/system_stats') return json({ devices: [{ name: 'test', vram_free: 1, vram_total: 2 }], system: { argv: [] } })
    if (url.pathname === '/queue') return json({ queue_running: [], queue_pending: [] })
    if (url.pathname.startsWith('/object_info')) return json({})
    if (url.pathname === '/upload/image') {
      const frames = /FAKEVIDEO:([a-z,]+);/.exec(body)?.[1]
      if (frames) uploaded = frames.split(',')
      return json({ name: /filename="([^"]+)"/.exec(body)?.[1] ?? 'upload.bin', subfolder: '', type: 'temp' })
    }
    if (url.pathname === '/prompt' && req.method === 'POST') {
      const id = `p${++jobs}`
      uploaded.forEach((c, i) => outputs.set(`${id}-f${i}`, flat(COLOURS[c])))
      outputs.set(id, Buffer.from(String(uploaded.length)))
      return json({ prompt_id: id })
    }
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.split('/')[2]
      const n = Number(outputs.get(id)?.toString() ?? 1)
      return json({ [id]: { status: { completed: true, status_str: 'success' }, outputs: { '9': { images: Array.from({ length: n }, (_, i) => ({ filename: `${id}-f${i}.png`, subfolder: '', type: 'temp' })) } } } })
    }
    if (url.pathname === '/view') {
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(outputs.get(String(url.searchParams.get('filename')).replace('.png', '')) ?? flat(COLOURS.red))
    }
    res.writeHead(404)
    res.end()
  })
})
await new Promise<void>((r) => comfy.listen(0, '127.0.0.1', r))
mkdirSync(store.libraryDir(), { recursive: true })
const first = await store.getSettings()
await store.saveSettings({ comfy: { ...first.comfy, url: `http://127.0.0.1:${(comfy.address() as { port: number }).port}`, useReference: false, livePreview: false } })

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${what}${ok || detail === undefined ? '' : `  → ${JSON.stringify(detail)}`}`)
}

/** A made-up chat with one turn: its picture, and a video of the given frames when there are any. */
async function chatWith(frames: string[], alternate?: string): Promise<string> {
  const char = await store.saveCharacter({ ...store.blankCharacter(), name: 'Mara', description: 'A made-up guard of a made-up hall.' })
  const id = store.uid()
  const dir = store.chatDir(id)
  mkdirSync(join(dir, 'images'), { recursive: true })
  mkdirSync(join(dir, 'videos'), { recursive: true })
  writeFileSync(join(dir, 'images', 'i1.png'), flat(COLOURS.teal))
  if (frames.length) writeFileSync(join(dir, 'videos', 'v1.mp4'), video(...frames))
  await store.saveChat({
    id,
    characterId: char.id,
    title: 'A made-up test chat',
    initialScene: store.emptyScene(),
    tags: [],
    createdAt: 1,
    updatedAt: 2,
    messages: [
      { id: 'user0001', role: 'user', sel: 0, createdAt: 1, swipes: [{ id: 's0', content: 'I watch her.', status: 'done', createdAt: 1 }] },
      {
        id: 'turn0001',
        role: 'assistant',
        sel: 0,
        createdAt: 2,
        swipes: [
          {
            id: 'swipe00001',
            content: 'Mara raises the sword.',
            status: 'done',
            createdAt: 2,
            image: {
              id: 'i1',
              file: 'images/i1.png',
              prompt: 'A guard in a hall.',
              negative: '',
              seed: 7,
              width: 64,
              height: 64,
              status: 'done',
              mode: 't2i',
              unet: 'model-a.safetensors',
              loras: [],
              ...(alternate ? { alternate } : {}),
              ...(frames.length ? { video: { id: 'v1', file: 'videos/v1.mp4', status: 'done', progress: 1, prompt: 'She lowers the sword.', seed: 1 } } : {})
            }
          }
        ]
      }
    ]
  } as never)
  return id
}

type Images = Parameters<typeof showTurn>[0]['images']
const runOf = (sees = true): { run: Parameters<typeof showTurn>[0]; attached: string[] } => {
  const attached: string[] = []
  const dir = mkdtempSync(join(data, 'session-'))
  return { attached, run: { id: 'test', dir, config: {} as never, model: 'fake/eyes', signal: new AbortController().signal, images: new Map() as Images, renders: 0, seesImages: sees, attach: (ids: string[], whole?: boolean) => { const fit = fitShowings(attached, ids, [], { whole }); attached.push(...fit.take); return { shown: fit.shown, left: fit.left, room: fit.room, limit: 5 } } } }
}

console.log('A. a video turn: the picture, the video, its frames and its cuts, shown in one step')
const a = runOf()
const outA = await showTurn(a.run, await chatWith(['green', 'green', 'red', 'red']), 'turn0001', 4)
const framesA = outA.frames as { image: string; frame: number }[] | undefined
check('the picture and the video are loaded into the session', typeof outA.picture === 'string' && /^img-/.test(String(outA.picture)) && /^vid-/.test(String(outA.video)) && a.run.images.has(String(outA.video)), outA)
check('its frames are images of the session, numbered from 1', framesA?.length === 4 && framesA.every((f) => a.run.images.has(f.image)) && framesA[0].frame === 1, framesA)
check('the cut is measured', Array.isArray(outA.cuts) && (outA.cuts as string[]).join() === 'frame 2 to 3', outA.cuts)
check('the picture and the frames are shown after the results', a.attached.length === 5 && a.attached[0] === outA.picture && /follow these results/.test(String(outA.shown)), a.attached)

const a8 = runOf()
const outA8 = await showTurn(a8.run, await chatWith(['green', 'green', 'green', 'green', 'red', 'red', 'red', 'red']), 'turn0001', 8)
check('eight frames: the picture and the first four are shown, the last four are named as not shown', a8.attached.length === 5 && a8.attached[0] === outA8.picture && /Not shown, because a step shows at most 5/.test(String(outA8.shown)), { attached: a8.attached, shown: outA8.shown })

console.log('B. frames 0, a video without a cut, and the rating of the turn')
// a made-up alternate whose pictures and videos are private (AlternateSpec.private)
rulesets.saveTag({ name: 'night', about: 'Moonlit scenes', kind: 'alternate', when: 'The scene is lit only by moonlight.', alternate: { private: true } }, 'test')
const b = runOf()
const outB = await showTurn(b.run, await chatWith(['green', 'green', 'green'], 'night'), 'turn0001', 0)
check('no frames: only the picture is shown', !outB.frames && b.attached.length === 1, { out: outB, attached: b.attached })
check('no cut is "none"', outB.cuts === 'none', outB.cuts)
check('a picture made as an alternate that is held is private, and so are the video and its frames', b.run.images.get(String(outB.picture))?.rating === 'private' && b.run.images.get(String(outB.video))?.rating === 'private')

console.log('C. a turn without a video, and a model that does not take images')
const c = runOf(false)
const outC = await showTurn(c.run, await chatWith([]), 'turn0001', 4)
check('the picture only', typeof outC.picture === 'string' && !outC.video && !outC.frames && !outC.cuts, outC)
check('nothing is attached for a model that cannot see, and it is told so', c.attached.length === 0 && /Not shown/.test(String(outC.shown)), outC)

console.log('D. a message that does not exist')
const d = runOf()
const outD = await showTurn(d.run, await chatWith(['green']), 'nosuchmsg', 4)
check('nothing is loaded, and nothing breaks', !outD.picture && !outD.video && d.attached.length === 0, outD)

console.log(failed ? `\n${failed} FAILED` : '\nall passed')
comfy.close()
comfy.closeAllConnections()
process.exitCode = failed ? 1 : 0
setTimeout(() => process.exit(), 500).unref()
