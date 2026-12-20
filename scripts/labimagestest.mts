// Which of a lab chat's images go to the model as pixels, against a stand-in for OpenRouter: nothing
// is charged, the real app and its data are not touched. What is checked is that a step is sent the
// conversation of the step before it unchanged, with only new messages after it, except at the two
// moments when older images are turned into text.
//   npx tsx scripts/labimagestest.mts
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const data = mkdtempSync(join(tmpdir(), 'images-test-'))
mkdirSync(join(data, 'library'), { recursive: true })
mkdirSync(join(data, 'lab'), { recursive: true })
// ComfyUI at a dead port: the real one is never asked anything
writeFileSync(join(data, 'library', 'settings.json'), JSON.stringify({ comfy: { url: 'http://127.0.0.1:9' } }))
// the full tool list, so that a tool runs at its first call; the app does not pick a provider (not what is tested here)
writeFileSync(join(data, 'lab', 'config.json'), JSON.stringify({ orchestratorModel: 'fake/eyes', maxSteps: 12, toolList: 'full', routing: { pick: false } }))
// twelve files of one pixel: the same call twelve times would be refused as a repeat
const pictures = Array.from({ length: 12 }, (_, i) => join(data, `pixel-${i + 1}.png`))
for (const file of pictures) writeFileSync(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))

// ---------- the stand-in: plays the script the owner's message names in square brackets ----------
type Call = { name: string; args: Record<string, unknown> }
type Part = { type: string; text?: string; image_url?: { url: string } }
type Message = { role: string; content: string | Part[] | null; tool_call_id?: string }
const scripts: Record<string, (Call[] | string)[]> = {}
const asked: Message[][] = []
let n = 0
const server = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify(req.url === '/models' ? { data: [{ id: 'fake/eyes', name: 'Eyes', context_length: 1_000_000, pricing: { prompt: '0', completion: '0' }, supported_parameters: ['tools'], architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } }] } : { data: {} }))
    }
    const b = JSON.parse(body) as { messages: Message[] }
    asked.push(b.messages)
    const text = (m: Message): string => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))
    // the owner's message, not the message that carries the images it asked to see (a user message too)
    const last = b.messages.map((m) => (m.role === 'user' && /\[\w+\]/.test(text(m).slice(0, 200)) && !text(m).includes('The images you asked to see') ? 'owner' : m.role)).lastIndexOf('owner')
    const script = scripts[/\[(\w+)\]/.exec(text(b.messages[last]))?.[1] ?? ''] ?? []
    const now = script[b.messages.slice(last + 1).filter((m) => m.role === 'assistant').length] ?? 'Done.'
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (o: unknown): void => void res.write(`data: ${JSON.stringify(o)}\n\n`)
    if (typeof now === 'string') send({ provider: 'Made-up', choices: [{ delta: { content: now } }] })
    else send({ provider: 'Made-up', choices: [{ delta: { tool_calls: now.map((c, i) => ({ index: i, id: `call_${++n}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) } }] })
    send({ choices: [{ delta: {}, finish_reason: typeof now === 'string' ? 'stop' : 'tool_calls' }], usage: { prompt_tokens: 1000, completion_tokens: 10, cost: 0 } })
    res.end('data: [DONE]\n\n')
  })
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
process.env.SCENECHAT_DATA = data
process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${(server.address() as { port: number }).port}`

const store = await import('../src/server/store')
const lab = await import('../src/lab/session')
await store.setKey('openrouter', 'test-key')

// ---------- checks ----------
let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${what}${ok || detail === undefined ? '' : `  → ${JSON.stringify(detail)}`}`)
}
/** The requests one message of the owner's led to. */
async function play(id: string, script: string): Promise<Message[][]> {
  const from = asked.length
  await lab.send(id, `Do this [${script}].`, { interactive: false })
  await lab.whenIdle(id)
  return asked.slice(from)
}
const parts = (messages: Message[]): Part[] => messages.flatMap((m) => (m.role === 'user' && Array.isArray(m.content) ? m.content : []))
const pixels = (messages: Message[]): number => parts(messages).filter((p) => p.type === 'image_url' && p.image_url?.url.startsWith('data:')).length
const asText = (messages: Message[]): number => parts(messages).filter((p) => p.type === 'text' && /is no longer shown here/.test(p.text ?? '')).length
/** At which message a request first differs from the one before it; -1 when it is that request with messages added after it. */
const differsAt = (before: Message[], after: Message[]): number => before.findIndex((m, i) => JSON.stringify(m) !== JSON.stringify(after[i]))
/** Over a run of requests: how many of them were not the one before with messages added. */
const rewrites = (run: Message[][]): number[] => run.slice(1).flatMap((r, i) => (differsAt(run[i], r) >= 0 ? [i + 1] : []))

const ids = (from: number, count: number): string[] => Array.from({ length: count }, (_, i) => `img-${String(from + i).padStart(3, '0')}`)
scripts.load = [pictures.map((path) => ({ name: 'load_image', args: { path, rating: 'public' } })), 'Loaded.']
for (let i = 1; i <= 12; i++) scripts[`see${i}`] = [[{ name: 'view_image', args: { images: [`img-${String(i).padStart(3, '0')}`] } }], 'Seen.']
scripts.four = [[{ name: 'view_image', args: { images: ids(1, 4) } }], 'Seen.']
scripts.look = [[{ name: 'chats', args: {} }], 'Looked.']

const R = lab.IMAGES_RECENT
const P = lab.IMAGES_PINNED
console.log(`A. images are viewed one at a time: the latest ${R} go as pixels, older ones as text`)
const a = (await lab.createSession()).id
await play(a, 'load')
const start = asked.length
const counts: [number, number][] = []
for (let i = 1; i <= 12; i++) {
  const run = await play(a, `see${i}`)
  counts.push([pixels(run[run.length - 1]), asText(run[run.length - 1])])
}
check('every image arrives as pixels in the step after it was asked for', counts.every(([p]) => p >= 1) && counts[0][0] === 1 && counts[0][1] === 0, counts)
check(`never more than ${R} as pixels`, counts.every(([p]) => p <= R), counts)
check(`up to ${R}, none is text; after that one more is text with each new image`, counts.every(([p, t], i) => p === Math.min(i + 1, R) && t === Math.max(0, i + 1 - R)), counts)
const runA = asked.slice(start)
const changed = rewrites(runA)
check('what was sent before changes only on a step that adds an image past the window', changed.length === 12 - R, { changed })

console.log('B. steps that view nothing leave everything as it was')
const before = asked[asked.length - 1]
const runB = await play(a, 'look')
check('the same images as pixels, nothing rewritten', differsAt(before, runB[0]) === -1 && rewrites(runB).length === 0 && pixels(runB[1]) === pixels(before), { differs: differsAt(before, runB[0]) })

console.log('C. pins')
const c = (await lab.createSession()).id
await play(c, 'load')
scripts.pin1 = [[{ name: 'pin_image', args: { images: ['img-001', 'img-002'] } }], 'Pinned.']
await play(c, 'pin1')
for (let i = 3; i <= 12; i++) await play(c, `see${i}`)
scripts.see1 = [[{ name: 'view_image', args: { images: ['img-001'] } }], 'Seen.']
scripts.see2 = [[{ name: 'view_image', args: { images: ['img-002'] } }], 'Seen.']
await play(c, 'see1')
await play(c, 'see2')
const lastC = asked[asked.length - 1]
const shownIds = (messages: Message[]): string[] => parts(messages).filter((p) => p.type === 'image_url').map((p) => p.image_url?.url ?? '')
check(`two pinned and the latest ${R} others: ${R + 2} as pixels`, pixels(lastC) === R + 2, pixels(lastC))
// the pinned ones were viewed last, so they would be among the latest anyway: view five others after them
for (let i = 8; i <= 12; i++) await play(c, `see${i}`)
const lastC2 = asked[asked.length - 1]
check(`five later views do not push the pinned ones out: ${R + 2} as pixels`, pixels(lastC2) === R + 2, pixels(lastC2))
scripts.pinmore = [[{ name: 'pin_image', args: { images: ['img-003', 'img-004', 'img-005', 'img-006'] } }], 'Pinned.']
const refused = await play(c, 'pinmore')
const answerOf = (run: Message[][]): string => String(run[run.length - 1].filter((m) => m.role === 'tool').pop()?.content ?? '')
check(`a sixth pin is refused, naming the ${P - 3 + 3} pinned`, /Nothing was pinned/.test(answerOf(refused)) && /img-001/.test(answerOf(refused)), answerOf(refused).slice(0, 200))
scripts.unpin = [[{ name: 'unpin_image', args: { images: ['img-001', 'img-002'] } }], 'Unpinned.']
await play(c, 'unpin')
const lastC3 = asked[asked.length - 1]
check(`unpinned: back to the latest ${R}`, pixels(lastC3) === R, pixels(lastC3))
check('the session keeps its pins', (JSON.parse(readFileSync(join(data, 'lab', 'sessions', c, readdirSync(join(data, 'lab', 'sessions', c)).find((n) => /^session.*\.json$/.test(n)) ?? 'session.json'), 'utf8')) as { pins?: string[] }).pins?.length === 0)

console.log('D. the arithmetic')
const img = (id: string): Message => ({ role: 'user', content: [{ type: 'text', text: 'x' }, { type: 'image_url', image_url: { url: 'lab-image:' + id } }] })
const msgs = Array.from({ length: 12 }, (_, i) => img(`img-${i}`)) as never[]
check('twelve showings, none pinned: the latest five', [...lab.pixelsShown(msgs)].sort((x, y) => x - y).join() === '7,8,9,10,11')
check('img-0 pinned: it and the latest five', [...lab.pixelsShown(msgs, ['img-0'])].sort((x, y) => x - y).join() === '0,7,8,9,10,11')
const twice = [...msgs, img('img-0')] as never[]
check('a pinned image shown twice goes once, at its latest showing, beside five others', [...lab.pixelsShown(twice, ['img-0'])].sort((x, y) => x - y).join() === '7,8,9,10,11,12')
check('a small context: two of each', [...lab.pixelsShown(msgs, ['img-0', 'img-1', 'img-2'], { recent: 2, pinned: 2 })].sort((x, y) => x - y).join() === '0,1,10,11')

console.log('E. old results are shortened by turns, never by steps')
const long = 'x'.repeat(5000)
const tool = (id: string): Message => ({ role: 'tool', content: long, tool_call_id: id })
const sess: { messages: Message[]; turnMarks?: number[] } = { messages: [] }
const turnOf = (n: number, results: number): void => {
  sess.turnMarks = [...(sess.turnMarks ?? []), sess.messages.length]
  sess.messages.push({ role: 'user', content: 'turn ' + n })
  for (let i = 0; i < results; i++) sess.messages.push(tool(`t${n}-${i}`))
}
turnOf(1, 30)
check('one long turn: nothing shortened', lab.shortenOldTurns(sess as never) === 0)
turnOf(2, 30)
check('two turns: nothing (the last two are whole)', lab.shortenOldTurns(sess as never) === 0)
turnOf(3, 1)
const cutNow: string[] = []
check('a third turn: the first turn is shortened, all at once', lab.shortenOldTurns(sess as never, (id) => cutNow.push(id)) === 30 && cutNow.length === 30)
check('the second turn is whole', sess.messages.filter((m) => m.tool_call_id?.startsWith('t2-')).every((m) => m.content === long))
turnOf(4, 1)
check('a fourth: now the second turn, all at once', lab.shortenOldTurns(sess as never) === 30)
turnOf(5, 1)
check('a fifth, with too little in the third to be worth a change: nothing', lab.shortenOldTurns(sess as never) === 0)

console.log('F. guides: read when the work needs them')
const g = (await lab.createSession()).id
const toolAnswers = (run: Message[][]): string[] => run[run.length - 1].filter((m) => m.role === 'tool').map((m) => String(m.content))
scripts.video1 = [[{ name: 'set_video', args: {} }], 'Tried.']
scripts.video2 = [[{ name: 'set_video', args: {} }], 'Tried again.']
const v1 = await play(g, 'video1')
const sys = String(v1[0][0].content)
check('the instructions carry the index of the guides, not the guides', /# Guides/.test(sys) && /- video: /.test(sys) && !/^# Video$/m.test(sys) && sys.length < 25_000, sys.length)
check('the first call of a tool of an area brings its guide along', /"guide":\{"video":/.test(toolAnswers(v1).pop() ?? ''), (toolAnswers(v1).pop() ?? '').slice(0, 200))
const v2 = await play(g, 'video2')
check('the second does not', !/"guide":/.test(toolAnswers(v2).pop() ?? ''), (toolAnswers(v2).pop() ?? '').slice(0, 200))
scripts.askPacks = [[{ name: 'guide', args: { topics: ['packs', 'nonsense'] } }], [{ name: 'pack_clear', args: {} }], 'Read.']
const p = await play(g, 'askPacks')
const answers = p[p.length - 1].filter((m) => m.role === 'tool').map((m) => String(m.content))
check('guide gives the areas asked for and names the ones that are not areas', /"packs":/.test(answers[answers.length - 2] ?? '') && /"notAnArea":\["nonsense"\]/.test(answers[answers.length - 2] ?? ''), (answers[answers.length - 2] ?? '').slice(0, 200))
check('and a tool of an area read that way does not bring it again', !/"guide":/.test(answers[answers.length - 1] ?? ''), (answers[answers.length - 1] ?? '').slice(0, 200))
scripts.noTopics = [[{ name: 'guide', args: {} }], 'Hm.']
const nt = await play(g, 'noTopics')
check('guide without topics is refused in words, with the areas', /without topics/.test(toolAnswers(nt).pop() ?? '') && /video/.test(toolAnswers(nt).pop() ?? ''))

console.log(`G. one step asks for more than ${R}: what does not fit is refused in words, never reported as shown`)
const fs1 = lab.fitShowings([], ids(1, 4))
check('four in an empty step: all four, one more fits after', fs1.take.length === 4 && fs1.left.length === 0 && fs1.room === R, fs1)
const fs2 = lab.fitShowings(ids(1, 4), ids(5, 4), [], { whole: true })
check('four more after four, whole: none taken, all four left, room one', fs2.take.length === 0 && fs2.left.length === 4 && fs2.room === 1, fs2)
const fs3 = lab.fitShowings(ids(1, 4), ids(5, 4))
check('four more after four, in order: the first taken, three left', fs3.take.join() === 'img-005' && fs3.left.length === 3, fs3)
const fs4 = lab.fitShowings(ids(1, 5), ['img-009', 'img-001'], ['img-009'])
check('a pinned image takes no room; one already shown in the step is not shown twice', fs4.take.join() === 'img-009' && fs4.shown.join() === 'img-009,img-001' && fs4.left.length === 0, fs4)
const fs5 = lab.fitShowings([], ids(1, 4), [], { recent: 2, pinned: 2, whole: true })
check('a small context: two a step', fs5.take.length === 0 && fs5.left.length === 4 && fs5.room === 2, fs5)
const gs = (await lab.createSession()).id
await play(gs, 'load')
scripts.burst = [[{ name: 'view_image', args: { images: ids(1, 4) } }, { name: 'view_image', args: { images: ids(5, 4) } }, { name: 'view_image', args: { images: ['img-009'] } }], 'Seen.']
const burst = await play(gs, 'burst')
const bAnswers = toolAnswers(burst).slice(-3)
check('the first call is shown', /"shown":\["img-001","img-002","img-003","img-004"\]/.test(bAnswers[0] ?? ''), bAnswers[0])
check('the second is refused in words, saying one more fits', /Not shown: img-005, img-006, img-007, img-008/.test(bAnswers[1] ?? '') && /1 more fit/.test(bAnswers[1] ?? ''), bAnswers[1])
check('the third, which fits, is shown', /"shown":\["img-009"\]/.test(bAnswers[2] ?? ''), bAnswers[2])
const afterBurst = burst[burst.length - 1]
const bShown = shownIds(afterBurst).filter((u) => u.startsWith('data:')).length
check(`the next request has exactly the ${R} shown as pixels, nothing pushed out unseen`, bShown === R && asText(afterBurst) === 0, { pixels: bShown, text: asText(afterBurst) })

console.log(failed ? `\n${failed} FAILED` : '\nall passed')
server.close()
server.closeAllConnections()
process.exitCode = failed ? 1 : 0
setTimeout(() => process.exit(), 500).unref()
