// The lab's choice of provider, against a stand-in for OpenRouter: nothing is charged, the real app and its data are not touched.
//   npx tsx scripts/offerstest.mts
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const data = mkdtempSync(join(tmpdir(), 'offers-test-'))
mkdirSync(join(data, 'library'), { recursive: true })
mkdirSync(join(data, 'lab'), { recursive: true })
// ComfyUI at a dead port: the real one is never asked anything
writeFileSync(join(data, 'library', 'settings.json'), JSON.stringify({ comfy: { url: 'http://127.0.0.1:9' } }))
writeFileSync(join(data, 'lab', 'config.json'), JSON.stringify({ orchestratorModel: 'maker/model-x', maxSteps: 8 }))

// ---------- the stand-in ----------
interface Raw {
  tag: string
  provider_name: string
  quantization: string
  service_tier?: string | null
  context_length?: number
  pricing: { prompt: string; completion: string; input_cache_read?: string }
  supported_parameters?: string[]
  status?: number
  uptime_last_30m?: number | null
  latency_last_30m?: { p50: number } | null
  throughput_last_30m?: { p50: number } | null
  supports_implicit_caching?: boolean
}
const M = (n: number): string => String(n / 1e6)
const ep = (tag: string, provider_name: string, quantization: string, read: number, cached: number | undefined, written: number, more: Partial<Raw> = {}): Raw => ({
  tag,
  provider_name,
  quantization,
  context_length: 1_000_000,
  pricing: { prompt: M(read), completion: M(written), ...(cached === undefined ? {} : { input_cache_read: M(cached) }) },
  supported_parameters: ['tools', 'temperature'],
  status: 0,
  uptime_last_30m: 100,
  latency_last_30m: { p50: 1000 },
  throughput_last_30m: { p50: 60 },
  supports_implicit_caching: true,
  ...more
})
const fresh = (): Raw[] => [
  ep('maker/mxfp4', 'Maker', 'mxfp4', 2.0, 0.2, 10),
  ep('cheapco/us', 'CheapCo', 'mxfp4', 0.25, 0.18, 8),
  ep('cheapco/mxfp4', 'CheapCo', 'mxfp4', 1.8, 0.18, 9),
  ep('midco/fp8', 'MidCo', 'fp8', 1.3, 0.16, 8.5),
  ep('quietco', 'QuietCo', 'unknown', 1.0, 0.1, 5),
  ep('fastco/fast', 'FastCo', 'mxfp4', 2.9, 0.29, 14.5, { service_tier: 'priority' }),
  ep('slowco/fp4', 'SlowCo', 'fp4', 0.1, 0.05, 1, { throughput_last_30m: { p50: 12 } }),
  ep('downco/fp4', 'DownCo', 'fp4', 0.1, 0.05, 1, { status: -5, uptime_last_30m: 0 }),
  ep('notools/fp8', 'NoTools', 'fp8', 0.05, 0.01, 1, { supported_parameters: ['temperature'] })
]
const fake = { endpoints: fresh(), listReads: 0, listFails: false, asked: [] as Record<string, unknown>[], failing: new Set<string>(), midStep: undefined as (() => Promise<void>) | undefined }
// the clock can be put forward: an offer's rest after it did not answer is over then
let skew = 0
const realNow = Date.now
Date.now = (): number => realNow() + skew

const server = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', async () => {
    const json = (o: unknown, status = 200): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(o))
    }
    if (req.method === 'GET' && req.url === '/models') return json({ data: [{ id: 'maker/model-x', name: 'Model X', context_length: 1_000_000, pricing: { prompt: M(2), completion: M(10) }, supported_parameters: ['tools'], architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] })
    if (req.method === 'GET' && req.url === '/models/maker/model-x/endpoints') {
      fake.listReads++
      if (fake.listFails) return json({ error: { message: 'down' } }, 503)
      return json({ data: { id: 'maker/model-x', endpoints: fake.endpoints } })
    }
    if (req.method === 'GET') return json({ data: {} })
    const b = JSON.parse(body) as { messages: { role: string; content: unknown }[]; provider?: { order?: string[]; allow_fallbacks?: boolean; ignore?: string[] }; session_id?: string }
    fake.asked.push(b as unknown as Record<string, unknown>)
    // who answers: the first offer asked for that is not failing, or a provider of OpenRouter's choosing
    const tag = b.provider?.order?.find((t) => !fake.failing.has(t))
    const provider = tag ? (fake.endpoints.find((e) => e.tag === tag)?.provider_name ?? 'Nobody') : 'ChosenByOpenRouter'
    const lastUser = b.messages.map((m) => m.role).lastIndexOf('user')
    const said = String(b.messages[lastUser]?.content ?? '')
    const toolsSince = b.messages.slice(lastUser + 1).filter((m) => m.role === 'tool').length
    // something changes while a step is being answered: the next step of the same turn finds it changed
    if (said.includes('[midstep]') && toolsSince === 0) await fake.midStep?.()
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send =(o: unknown): void => void res.write(`data: ${JSON.stringify(o)}\n\n`)
    const call = (name: string, args: string): void => send({ provider, choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${fake.asked.length}`, function: { name, arguments: args } }] } }] })
    if (said.includes('[tool]') && toolsSince === 0) call('workflows', '{}')
    else if (said.includes('[broken]') && toolsSince === 0) call('workflows', '{"bad')
    else if (said.includes('[lost]') && toolsSince < 2) call('chat_rerun', '{}')
    else send({ provider, choices: [{ delta: { content: 'Done.' } }] })
    send({ provider, choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 40_000, completion_tokens: 200, cost: 0.01, prompt_tokens_details: { cached_tokens: toolsSince ? 36_000 : 0 } } })
    res.end('data: [DONE]\n\n')
  })
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
const port = (server.address() as { port: number }).port
process.env.SCENECHAT_DATA = data
process.env.SCENECHAT_OPENROUTER_BASE = `http://127.0.0.1:${port}`

const store = await import('../src/server/store')
const lab = await import('../src/lab/session')
const config = await import('../src/lab/config')
const offers = await import('../src/lab/offers')
const or = await import('../src/server/openrouter')
const shared = await import('../src/shared/offers')
await store.setKey('openrouter', 'test-key')

// ---------- checks ----------
let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${what}${ok || detail === undefined ? '' : `  → ${JSON.stringify(detail)}`}`)
}
type Step = { provider?: string; offer?: string; precision?: string; firstMs?: number; ms?: number; broken?: number; called: string[] }
// a session is kept under the name its rating calls for (privatefiles.ts): session.json, or session-private.json while it is not rated safe
const sessionFile = (id: string): string => ['session.json', 'session-private.json'].map((n) => join(data, 'lab', 'sessions', id, n)).find((p) => existsSync(p)) ?? join(data, 'lab', 'sessions', id, 'session.json')
const stored = (id: string): { offer?: { tag: string; by: string }; items: { kind: string; text?: string; each?: Step[] }[] } => JSON.parse(readFileSync(sessionFile(id), 'utf8'))
const stepsOf = (id: string): Step[] => stored(id).items.flatMap((i) => (i.kind === 'spent' ? (i.each ?? []) : []))
const notices = (id: string): string[] => stored(id).items.flatMap((i) => (i.kind === 'notice' && i.text ? [i.text] : []))
async function turn(id: string, text: string): Promise<void> {
  await lab.send(id, text)
  for (let i = 0; i < 400; i++) {
    await new Promise((r) => setTimeout(r, 50))
    if ((await lab.getSession(id)).status !== 'running') {
      // the turn's last write to the session file comes after its status changes: wait for that too, since the checks read the file
      await lab.whenIdle(id)
      return
    }
  }
  throw new Error('the turn did not end')
}
const lastAsk = (): { provider?: { order?: string[]; allow_fallbacks?: boolean; ignore?: string[] }; session_id?: string } => fake.asked[fake.asked.length - 1] as never
/** The list is read again by the next step (the app keeps one for three minutes). */
const relist = async (): Promise<void> => void (await or.listOffers('maker/model-x', true))
const setRouting = async (routing: unknown, more: Record<string, unknown> = {}): Promise<void> => void (await config.saveConfig({ routing: shared.cleanRouting(routing), ...more } as never))

console.log('A. a new chat picks the cheapest offer that can be used')
const a = (await lab.createSession()).id
await turn(a, 'hello')
check('asked for cheapco/us first', lastAsk().provider?.order?.[0] === 'cheapco/us', lastAsk().provider)
check('other offers stand in behind it, and no others', lastAsk().provider?.allow_fallbacks === false && (lastAsk().provider?.order?.length ?? 0) > 1)
const orderA = lastAsk().provider?.order ?? []
check('ruled-out offers are not in the request (no tools, below the maker’s precision is fine here, down and slow come last)', !orderA.includes('notools/fp8') && orderA.indexOf('slowco/fp4') > orderA.indexOf('maker/mxfp4') && orderA.indexOf('downco/fp4') > orderA.indexOf('maker/mxfp4'), orderA)
check('the conversation is named', lastAsk().session_id === a)
check('the step says which offer answered', stepsOf(a)[0]?.offer === 'cheapco/us' && stepsOf(a)[0]?.precision === 'mxfp4' && typeof stepsOf(a)[0]?.ms === 'number', stepsOf(a)[0])
check('the session keeps the offer, chosen by the app', stored(a).offer?.tag === 'cheapco/us' && stored(a).offer?.by === 'app', stored(a).offer)
check('no notice for a first pick', notices(a).length === 0, notices(a))
check('what was seen of the offer is kept', (await offers.seenOf('maker/model-x'))['cheapco/us']?.steps === 1)

console.log('B. it stays while the service remembers the conversation, also when something cheaper appears')
fake.endpoints.push(ep('bargain/mxfp4', 'Bargain', 'mxfp4', 0.05, 0.02, 2))
await relist()
await turn(a, 'again')
check('still cheapco/us', lastAsk().provider?.order?.[0] === 'cheapco/us' && stored(a).offer?.tag === 'cheapco/us', lastAsk().provider?.order?.[0])
check('the cheaper one stands in behind it', lastAsk().provider?.order?.[1] === 'bargain/mxfp4', lastAsk().provider?.order)

console.log('C. at the start of a turn after the service has forgotten the conversation, it moves to a clearly cheaper offer')
await setRouting({ idleMinutes: 0 })
await turn(a, 'and again [tool]')
check('moved to bargain/mxfp4', stored(a).offer?.tag === 'bargain/mxfp4', stored(a).offer)
check('said so in the chat', notices(a).some((n) => n.includes('Bargain') && n.includes('cheaper now')), notices(a))
const c = stepsOf(a).slice(-2)
check('both steps of that turn ran there', c.length === 2 && c.every((s) => s.offer === 'bargain/mxfp4'), c)
await setRouting({})

console.log('D. the offer fails mid-chat: the next in line answers, and the step says who')
fake.failing.add('bargain/mxfp4')
await turn(a, 'once more')
check('answered by the stand-in', stepsOf(a).at(-1)?.provider === 'CheapCo' && stepsOf(a).at(-1)?.offer === 'cheapco/us', stepsOf(a).at(-1))
check('that step still asked for the chat’s offer first', lastAsk().provider?.order?.[0] === 'bargain/mxfp4')
check('the app stays with the one that answered, and says so', stored(a).offer?.tag === 'cheapco/us' && notices(a).some((n) => n.includes('Bargain did not answer')), notices(a).at(-1))
fake.failing.clear()

console.log('D2. an offer that did not answer is passed over for a while')
await new Promise((r) => setTimeout(r, 100))
check('the miss is kept with what was seen of the offer', ((await offers.seenOf('maker/model-x'))['bargain/mxfp4']?.missed ?? []).length === 1, (await offers.seenOf('maker/model-x'))['bargain/mxfp4'])
const d2 = (await lab.sessionOffers(a, true)).ranked.find((r) => r.offer.tag === 'bargain/mxfp4')
check('the page says why it is not used', /not answering: it was asked a moment ago/.test(d2?.out ?? '') && d2?.passing === true && d2.trouble === 'resting', d2?.out)
await setRouting({ idleMinutes: 0 })
await turn(a, 'a cold start while the cheapest offer rests')
check('not picked again at a cold start, though it is the cheapest', stored(a).offer?.tag === 'cheapco/us' && lastAsk().provider?.order?.[0] === 'cheapco/us', stored(a).offer)
const orderD2 = lastAsk().provider?.order ?? []
check('it stands in behind the usable ones, and behind the one that is only slow', orderD2.indexOf('bargain/mxfp4') > orderD2.indexOf('maker/mxfp4') && orderD2.indexOf('bargain/mxfp4') > orderD2.indexOf('slowco/fp4') && orderD2.indexOf('slowco/fp4') > orderD2.indexOf('maker/mxfp4'), orderD2)
check('nothing is said in the chat about it', !notices(a).some((n) => /not answering/.test(n)), notices(a))
await setRouting({})
const newChat = (await lab.createSession()).id
await turn(newChat, 'a new chat meanwhile')
check('a new chat does not start there either', stored(newChat).offer?.tag === 'cheapco/us', stored(newChat).offer)
skew += 16 * 60_000
check('after a quarter of an hour it can be used again', !(await lab.sessionOffers(a, true)).ranked.find((r) => r.offer.tag === 'bargain/mxfp4')?.out)
skew += 3 * 60 * 60_000

console.log('E. the offer is in trouble by the list: the app leaves it')
fake.endpoints.find((e) => e.tag === 'cheapco/us')!.status = -5
await relist()
await turn(a, 'more')
check('left for bargain/mxfp4', stored(a).offer?.tag === 'bargain/mxfp4', stored(a).offer)
check('said why', notices(a).some((n) => n.includes('CheapCo') && n.includes('in trouble')), notices(a).at(-1))

console.log('E2. the offer is gone from the list: the app picks again')
fake.endpoints.find((e) => e.tag === 'cheapco/us')!.status = 0
fake.endpoints = fake.endpoints.filter((e) => e.tag !== 'bargain/mxfp4')
await relist()
await turn(a, 'more still')
check('back at cheapco/us', stored(a).offer?.tag === 'cheapco/us', stored(a).offer)
check('said why', notices(a).some((n) => n.includes('no longer offers')), notices(a).at(-1))

console.log('E3. an owner’s offer that fails is tried first every time: their choice stays')
await lab.pinOffer(a, 'midco/fp8')
fake.failing.add('midco/fp8')
await turn(a, 'failing choice')
check('answered by the next in line, the choice kept', stepsOf(a).at(-1)?.offer === 'cheapco/us' && stored(a).offer?.tag === 'midco/fp8' && stored(a).offer?.by === 'owner', stored(a).offer)
fake.failing.clear()

console.log('F. the owner’s own choice for a chat')
const pin = await lab.pinOffer(a, 'midco/fp8')
check('pinned', pin?.tag === 'midco/fp8' && pin.by === 'owner')
await turn(a, 'with my choice')
check('asked for midco/fp8 first, though it is dearer', lastAsk().provider?.order?.[0] === 'midco/fp8' && stepsOf(a).at(-1)?.offer === 'midco/fp8')
await setRouting({ idleMinutes: 0 })
await turn(a, 'cold start')
check('kept at a cold start too', stored(a).offer?.tag === 'midco/fp8' && stored(a).offer?.by === 'owner', stored(a).offer)
await setRouting({})
check('an offer that cannot take tool calls is refused', await lab.pinOffer(a, 'notools/fp8').then(() => false, (e: Error) => /tool calls/.test(e.message)))
check('one that is not listed is refused', await lab.pinOffer(a, 'nobody/x').then(() => false, (e: Error) => /not one of the offers/.test(e.message)))
await lab.pinOffer(a, null)
await turn(a, 'back to the app')
check('given back: the app picks again', stored(a).offer?.by === 'app' && stored(a).offer?.tag === 'cheapco/us', stored(a).offer)

console.log('G. limits by model')
const view = async (id: string): Promise<Awaited<ReturnType<typeof lab.sessionOffers>>> => lab.sessionOffers(id, true)
let v = await view(a)
check('by default the floor is the maker’s precision', v.floor === 4 && v.maker?.provider === 'Maker', { floor: v.floor, maker: v.maker })
check('not stated is allowed by default', !v.ranked.find((r) => r.offer.tag === 'quietco')?.out)
await setRouting({ models: { 'maker/model-x': { floor: 8 } } })
const g = (await lab.createSession()).id
await turn(g, 'floor 8')
check('8-bit floor: the cheapest of 8-bit and not-stated offers', stored(g).offer?.tag === 'quietco', stored(g).offer)
check('no 4-bit offer in the request', !(lastAsk().provider?.order ?? []).some((t) => /mxfp4|fp4|int4|cheapco/.test(t)), lastAsk().provider?.order)
await setRouting({ models: { 'maker/model-x': { floor: 8, statedOnly: true } } })
const g2 = (await lab.createSession()).id
await turn(g2, 'stated only')
check('stated only: midco/fp8', stored(g2).offer?.tag === 'midco/fp8' && lastAsk().provider?.order?.length === 1, lastAsk().provider?.order)
fake.endpoints.push(ep('tinyco/int4', 'TinyCo', 'int4', 0.15, 0.01, 1))
await relist()
await setRouting({ models: { 'maker/model-x': { floor: 0, maxRead: 0.2 } } })
const g3 = (await lab.createSession()).id
await turn(g3, 'price limit')
check('a price limit and any precision: tinyco/int4', stored(g3).offer?.tag === 'tinyco/int4', stored(g3).offer)
await setRouting({ models: { 'maker/model-x': { floor: 32 } } })
const g4 = (await lab.createSession()).id
await setRouting({ models: { 'maker/model-x': { floor: 32, statedOnly: true } } })
const sentBefore = fake.asked.length
await turn(g4, 'nothing fits')
check('nothing fits: the turn ends with the reason, and nothing was sent', fake.asked.length === sentBefore && notices(g4).some((n) => /can be used within your limits/.test(n)), stored(g4).items.map((i) => i.kind + ':' + String((i as { text?: string }).text ?? '').slice(0, 90)))
fake.endpoints = fake.endpoints.filter((e) => e.tag !== 'tinyco/int4')
await relist()
await setRouting({}, { skipProviders: ['cheapco'] })
const g5 = (await lab.createSession()).id
await turn(g5, 'skip list')
check('a skipped provider is not asked', !(lastAsk().provider?.order ?? []).some((t) => t.startsWith('cheapco')) && (lastAsk().provider?.ignore ?? []).includes('cheapco'), lastAsk().provider)
await setRouting({}, { skipProviders: [] })

console.log('H. tool calls that arrive broken are counted against the offer')
// whichever offer the chat runs at: by now enough has been seen of the first one for its own cached share to count, and another may be cheaper
const brokenAt = async (tag: string | undefined): Promise<number> => (tag ? ((await offers.seenOf('maker/model-x'))[tag]?.broken ?? 0) : 0)
const brokenEverywhere = async (): Promise<number> => Object.values(await offers.seenOf('maker/model-x')).reduce((n, s) => n + s.broken, 0)
const before = await brokenEverywhere()
const h = (await lab.createSession()).id
await turn(h, 'please [broken]')
check('unreadable arguments: counted on the step', stepsOf(h)[0]?.broken === 1, stepsOf(h)[0])
await turn(h, 'please [lost]')
check('a call that lost its main part: counted', stepsOf(h).some((s) => s.called.includes('chat_rerun') && s.broken === 1), stepsOf(h).map((s) => [s.called, s.broken]))
console.log(JSON.stringify(stored(h).items.filter((x) => x.kind === 'tool').map((x) => [(x as never as { name: string }).name, String((x as never as { result?: string }).result).slice(0, 160)])))
const after = await brokenEverywhere()
check('and on the offer', after - before === 2 && (await brokenAt(stepsOf(h)[0]?.offer)) >= 1, { before, after, offer: stepsOf(h)[0]?.offer })

console.log('I. the switch is off: OpenRouter chooses, and the conversation is still named')
await setRouting({ pick: false })
const i = (await lab.createSession()).id
await turn(i, 'no picking')
check('no offers named', lastAsk().provider === undefined && lastAsk().session_id === i, lastAsk().provider)
check('no offer on the session or the step', !stored(i).offer && !stepsOf(i)[0]?.offer)
await lab.pinOffer(i, 'midco/fp8')
await turn(i, 'my own choice, with picking off')
check('the owner’s own choice still holds', lastAsk().provider?.order?.[0] === 'midco/fp8' && lastAsk().provider?.allow_fallbacks === false && stored(i).offer?.by === 'owner', lastAsk().provider)
check('and its step says who answered', stepsOf(i).slice(-1)[0]?.offer === 'midco/fp8', stepsOf(i).slice(-1)[0])
await lab.pinOffer(i, null)
await turn(i, 'given back')
check('given back: OpenRouter chooses again', lastAsk().provider === undefined && !stored(i).offer, lastAsk().provider)
await setRouting({})

console.log('J. the list cannot be read: the step goes out without a choice, and the chat keeps its offer')
fake.listFails = true
await or.listOffers('maker/model-x', true).catch(() => undefined)
// the kept list is still used while it is young: make the app read again by a model switch of the cache's age
const j = (await lab.createSession()).id
await turn(j, 'list down')
check('answered', stepsOf(j).length === 1)
fake.listFails = false

console.log('K. the page’s view')
await relist()
v = await view(a)
const cur = v.ranked.find((r) => r.offer.tag === v.current)
check('current offer, chosen by the app', v.current === 'cheapco/us' && v.by === 'app' && !!cur)
check('usable offers first, cheapest step first', v.ranked.findIndex((r) => r.out) > 0 && v.ranked.slice(0, v.ranked.findIndex((r) => r.out)).every((r, n, arr) => n === 0 || arr[n - 1].step <= r.step))
check('staying costs nothing, moving costs a read while the conversation is remembered', cur?.switch === 0 && v.warm && (v.ranked.find((r) => r.offer.tag === 'midco/fp8')?.switch ?? 0) > 0, { warm: v.warm, mid: v.ranked.find((r) => r.offer.tag === 'midco/fp8')?.switch })
check('reasons in words', /slow right now/.test(v.ranked.find((r) => r.offer.tag === 'slowco/fp4')?.out ?? '') && /tool calls/.test(v.ranked.find((r) => r.offer.tag === 'notools/fp8')?.out ?? ''))
check('what this chat measured of its offer', (v.measured?.steps ?? 0) > 0, v.measured)

console.log('L. arithmetic')
const o = { tag: 't', provider: 'T', read: 2, cached: 0.2, written: 10, context: 1e6, tools: true }
check('a step: 100k read, 85% of it at the lower price, 1k written', Math.abs(shared.stepPrice(o, { read: 100_000, written: 1000 }, 0.85) - (0.03 + 0.017 + 0.01)) < 1e-9)
check('a change while remembered: 85% of the read at the difference', Math.abs(shared.switchPrice(o, { read: 100_000, written: 1000 }, true) - 0.153) < 1e-9 && shared.switchPrice(o, { read: 100_000, written: 1000 }, false) === 0)
check('the maker is found by name', shared.makerOffer('moon-shot/x', [{ ...o, provider: 'Moon Shot', tag: 'moonshot/a' }])?.provider === 'Moon Shot' && shared.makerOffer('z-ai/glm', [{ ...o, provider: 'Z.AI', tag: 'z-ai' }])?.provider === 'Z.AI')
check('precisions', shared.precisionBits('mxfp4') === 4 && shared.precisionBits('bf16') === 16 && shared.precisionBits(undefined) === undefined && shared.precisionText('fp8') === '8-bit (fp8)' && shared.precisionText(undefined) === 'not stated')
check('cleanRouting drops what is not a setting', JSON.stringify(shared.cleanRouting({ pick: 'yes', idleMinutes: -3, models: { m: { floor: 5, maxRead: -1 }, n: { floor: 8, junk: 1 } }, x: 1 })) === JSON.stringify({ models: { n: { floor: 8 } } }))

console.log('M. an offer that turns slow is left when a turn starts, not in the middle of one')
const m = (await lab.createSession()).id
await turn(m, 'first')
const home = stored(m).offer?.tag
const homeRaw = fake.endpoints.find((e) => e.tag === home)!
fake.midStep = async (): Promise<void> => {
  homeRaw.throughput_last_30m = { p50: 5 }
  await relist()
}
await turn(m, 'now a [tool] call [midstep]')
const mSteps = stepsOf(m).slice(-2)
check('both steps of the turn ran at the offer that turned slow in between', mSteps.length === 2 && mSteps.every((s) => s.offer === home) && stored(m).offer?.tag === home, { home, mSteps: mSteps.map((s) => s.offer) })
check('and nothing was said', !notices(m).some((n) => /slow/.test(n)), notices(m))
check('the page shows it as slow', (await lab.sessionOffers(m)).ranked.find((r) => r.offer.tag === home)?.trouble === 'slow')
fake.midStep = undefined
await turn(m, 'the next turn')
check('the next turn starts at another offer, and says why', stored(m).offer?.tag !== home && stepsOf(m).at(-1)?.offer !== home && notices(m).some((n) => /slow right now/.test(n)), { offer: stored(m).offer, notices: notices(m) })
homeRaw.throughput_last_30m = { p50: 60 }
const there = stored(m).offer!.tag
fake.midStep = async (): Promise<void> => {
  fake.endpoints.find((e) => e.tag === there)!.status = -5
  await relist()
}
await turn(m, 'another [tool] call [midstep]')
check('an offer that is failing by the list is still left at once, in the middle of a turn', stepsOf(m).at(-2)?.offer === there && stepsOf(m).at(-1)?.offer !== there && notices(m).some((n) => /in trouble/.test(n)), { there, steps: stepsOf(m).slice(-2).map((s) => s.offer), last: notices(m).at(-1) })
fake.midStep = undefined
fake.endpoints.find((e) => e.tag === there)!.status = 0
await relist()

console.log('N. how long an offer rests after it did not answer')
const t0 = 1_800_000_000_000
const min = 60_000
const missedAt = (...at: number[]): never => ({ steps: 0, read: 0, cached: 0, broken: 0, timed: 0, firstMs: 0, speed: 0, last: 0, missed: at }) as never
check('once: a quarter of an hour', !!shared.resting(missedAt(t0), t0 + 14 * min) && !shared.resting(missedAt(t0), t0 + 15 * min))
check('three times: three quarters', !!shared.resting(missedAt(t0 - 20 * min, t0 - 10 * min, t0), t0 + 44 * min) && !shared.resting(missedAt(t0 - 20 * min, t0 - 10 * min, t0), t0 + 45 * min))
check('an hour at most', !!shared.resting(missedAt(t0, t0, t0, t0, t0, t0), t0 + 59 * min) && !shared.resting(missedAt(t0, t0, t0, t0, t0, t0), t0 + 60 * min))
check('misses of over two hours ago do not count', !!shared.resting(missedAt(t0 - 121 * min, t0), t0 + 14 * min) && !shared.resting(missedAt(t0 - 121 * min, t0), t0 + 15 * min))
const twice = shared.resting(missedAt(t0 - min, t0), t0 + 5 * min) ?? ''
check('it says how long ago and how often', twice.includes('asked 5 minutes ago and another provider had to answer (2 times in the last two hours)'), twice)
check('nothing missed, nothing said', shared.resting(undefined, t0) === undefined && shared.resting(missedAt(), t0) === undefined)
const pair = [
  { tag: 'a', provider: 'A', read: 1, cached: 0.1, written: 5, context: 1e6, tools: true },
  { tag: 'b', provider: 'B', read: 2, cached: 0.2, written: 5, context: 1e6, tools: true }
]
const rankedPair = shared.rankOffers(pair, { model: 'x/y' }, shared.TYPICAL_STEP, { a: missedAt(t0) }, t0 + min)
check('a resting offer is ranked behind a dearer one that answers', rankedPair[0].offer.tag === 'b' && rankedPair[1].trouble === 'resting' && rankedPair[1].passing === true, rankedPair.map((r) => [r.offer.tag, r.out]))

console.log(failed ? `\n${failed} FAILED` : '\nall passed')
server.close()
process.exitCode = failed ? 1 : 0
setTimeout(() => process.exit(), 500).unref()
