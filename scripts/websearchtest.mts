/**
 * A check of the lab's tools for finding models and reading the web (hf_search, hf_model,
 * web_search, web_page), on a scratch data folder with a made-up Hugging Face and a made-up
 * OpenRouter. What it is for: a search asks the hub what was asked and reads its answer; a
 * repository's page adds up split GGUFs per quantization, names a quantization kept in a folder,
 * keeps vision projectors apart, says what ollama_pull takes, and gives its card in parts; a
 * repository is read from the address of any of its pages; web_search goes through OpenRouter's web
 * search on one of the lab's own OpenRouter models, and is refused in words when there is none;
 * web_page refuses addresses of the PC and the home network and reads a page's text; every tool
 * refuses a call that lost its main argument, in words, and never gives it a meaning of its own.
 * Run: SCENECHAT_DATA=<an empty scratch folder> HF_ENDPOINT=http://127.0.0.1:5298 SCENECHAT_OPENROUTER_BASE=http://127.0.0.1:5299 npx tsx scripts/websearchtest.mts
 */
import { createServer, type IncomingMessage } from 'node:http'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { callTool, needsReading, type Run } from '../src/lab/tools'
import { repoOf } from '../src/lab/huggingface'
import { htmlText, privateAddress } from '../src/lab/web'
import { loadConfig } from '../src/lab/config'
import * as store from '../src/server/store'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')
if (!/127\.0\.0\.1:5298/.test(process.env.HF_ENDPOINT ?? '')) throw new Error('Point HF_ENDPOINT at the made-up Hugging Face of this script.')
if (!/127\.0\.0\.1:5299/.test(process.env.SCENECHAT_OPENROUTER_BASE ?? '')) throw new Error('Point SCENECHAT_OPENROUTER_BASE at the made-up OpenRouter of this script.')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1500)}`}`)
}

// ---- the made-up hub

const GB = 1024 ** 3
const lfs = (path: string, gb: number): Record<string, unknown> => ({ type: 'file', path, size: 135, lfs: { oid: 'ab'.repeat(32), size: Math.round(gb * GB) } })
const TREE = [
  { type: 'file', path: 'README.md', size: 9000 },
  { type: 'directory', path: 'BIG-Q4_K_M' },
  lfs('BIG-Q4_K_M/Model-Q4_K_M-00001-of-00003.gguf', 40),
  lfs('BIG-Q4_K_M/Model-Q4_K_M-00002-of-00003.gguf', 40),
  lfs('BIG-Q4_K_M/Model-Q4_K_M-00003-of-00003.gguf', 20.5),
  lfs('UD-IQ1_S/part-00001-of-00002.gguf', 30),
  lfs('UD-IQ1_S/part-00002-of-00002.gguf', 10),
  lfs('Model-Q2_K.gguf', 9.25),
  lfs('mmproj-Model-F16.gguf', 0.9),
  lfs('weights/model-00001.safetensors', 5),
  lfs('weights/model-00002.safetensors', 3)
]
const CARD = `---\nlicense: mit\nbase_model: maker/Model\n---\n<!-- a comment -->\n# Model GGUF\n\n${'Intro words. '.repeat(500)}\n\n## Hardware\n\nNeeds a lot of memory.\n`
const searches: URLSearchParams[] = []
const hub = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const send = (status: number, body: unknown, type = 'application/json'): void => {
    res.writeHead(status, { 'content-type': type })
    res.end(typeof body === 'string' ? body : JSON.stringify(body))
  }
  if (url.pathname === '/api/models') {
    searches.push(url.searchParams)
    if (url.searchParams.get('search') === 'nothing here') return send(200, [])
    return send(200, [
      { id: 'someone/Model-GGUF', downloads: 1200, likes: 30, tags: ['gguf', 'text-generation', 'base_model:maker/Model', 'base_model:quantized:maker/Model'], pipeline_tag: 'text-generation', library_name: 'gguf', createdAt: '2026-11-01T00:00:00.000Z', lastModified: '2026-12-01T00:00:00.000Z', gated: false },
      { id: 'maker/Model', downloads: 9000, likes: 400, tags: ['safetensors', 'text-generation'], pipeline_tag: 'text-generation', library_name: 'transformers', createdAt: '2026-10-01T00:00:00.000Z', gated: 'manual' }
    ])
  }
  if (url.pathname === '/api/models/someone/Model-GGUF') return send(200, { id: 'someone/Model-GGUF', downloads: 1200, likes: 30, tags: ['gguf'], pipeline_tag: 'text-generation', library_name: 'gguf', createdAt: '2026-11-01T00:00:00.000Z', gated: false, cardData: { base_model: 'maker/Model', license: 'mit' }, gguf: { total: 748_000_000_000, architecture: 'arch41', context_length: 1048576 } })
  if (url.pathname === '/api/models/someone/Model-GGUF/tree/main') return send(200, TREE)
  if (url.pathname === '/someone/Model-GGUF/raw/main/README.md') return send(200, CARD, 'text/plain')
  send(404, { error: 'Repository not found' })
})

// ---- the made-up OpenRouter

const asked: Record<string, unknown>[] = []
const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((ok) => {
    let b = ''
    req.on('data', (c) => (b += c))
    req.on('end', () => ok(b))
  })
const router = createServer(async (req, res) => {
  const body = JSON.parse(await readBody(req)) as Record<string, unknown>
  asked.push(body)
  const cite = (url: string, title: string, content: string): Record<string, unknown> => ({ type: 'url_citation', url_citation: { url, title, content, start_index: 0, end_index: 1 } })
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(
    JSON.stringify({
      choices: [{ message: { role: 'assistant', content: '1. A page - https://a.example/x', annotations: [cite('https://a.example/x', 'A page', 'Some   text\nabout it.'), cite('https://a.example/x', 'A page', 'again'), { type: 'url_citation', url: 'https://b.example/y', title: 'Flat shape', content: 'More.' }] }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 900, completion_tokens: 40, cost: 0.0081 }
    })
  )
})

await new Promise<void>((ok) => hub.listen(5298, '127.0.0.1', ok))
await new Promise<void>((ok) => router.listen(5299, '127.0.0.1', ok))

try {
  mkdirSync(join(process.env.SCENECHAT_DATA, 'library'), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const dir = join(process.env.SCENECHAT_DATA, 'lab', 'test-run')
  mkdirSync(dir, { recursive: true })
  const base = await loadConfig()
  const runWith = (model: string, clerk = '', vision = ''): Run => ({ id: 'test-run', dir, config: { ...base, clerkModel: clerk, visionModel: vision }, model, signal: new AbortController().signal, images: new Map(), renders: 0 }) as unknown as Run
  const run = runWith('fake/orchestrator')
  const call = async (name: string, args: Record<string, unknown>, r = run): Promise<{ ok: boolean; out: unknown; text: string }> => {
    const out = await callTool(name, JSON.stringify(args), r)
    const error = out && typeof out === 'object' && 'error' in out ? String((out as { error: unknown }).error) : undefined
    return error !== undefined ? { ok: false, out: undefined, text: error } : { ok: true, out, text: JSON.stringify(out) }
  }

  // ---- addresses of a repository
  check('repo from owner/name', repoOf('someone/Model-GGUF') === 'someone/Model-GGUF')
  check('repo from the address of a file', repoOf('https://huggingface.co/someone/Model-GGUF/blob/main/UD-IQ1_S/part-00001-of-00002.gguf') === 'someone/Model-GGUF')
  check('repo from hf.co with a quantization', repoOf('hf.co/someone/Model-GGUF:Q4_K_M') === 'someone/Model-GGUF')
  check('repo from an address with a query', repoOf('https://huggingface.co/someone/Model-GGUF?library=gguf') === 'someone/Model-GGUF')
  let threw = ''
  try {
    repoOf('https://huggingface.co/datasets/x/y')
  } catch (e) {
    threw = (e as Error).message
  }
  check('a dataset is refused in words', /dataset/.test(threw), threw)

  // ---- hf_search
  const s = await call('hf_search', { query: 'model v4', format: 'gguf', sort: 'newest', limit: 5, task: 'text-generation' })
  const q = searches.at(-1)
  check('hf_search runs', s.ok, s.text)
  check('hf_search asks the hub for what was asked', q?.get('search') === 'model v4' && q?.get('filter') === 'gguf' && q?.get('sort') === 'createdAt' && q?.get('limit') === '5' && q?.get('pipeline_tag') === 'text-generation', q ? Object.fromEntries(q) : 'no request')
  const models = (s.out as { models: { repo: string; formats: string[]; baseModel: string[]; gated?: string }[] })?.models ?? []
  check('hf_search reads formats and base model', models[0]?.repo === 'someone/Model-GGUF' && models[0]?.formats.includes('gguf') && models[0]?.baseModel[0] === 'maker/Model', models[0])
  check('hf_search marks a gated repository', !!models[1]?.gated, models[1])
  const none = await call('hf_search', { query: 'nothing here' })
  check('hf_search with no result says what to try', none.ok && /fewer words/.test(none.text), none.text)
  const unknownSort = await call('hf_search', { query: 'x', sort: 'best' })
  check('an unknown sort falls back to downloads', unknownSort.ok && searches.at(-1)?.get('sort') === 'downloads', searches.at(-1)?.get('sort'))

  // ---- hf_model
  const m = await call('hf_model', { repo: 'https://huggingface.co/someone/Model-GGUF/tree/main' })
  check('hf_model runs from an address', m.ok, m.text)
  type Quant = { quantization: string; sizeGB: number; parts?: number; file?: string; ollamaPull?: string }
  const page = m.out as { gguf: Quant[]; visionProjector: { path: string }[]; safetensors: { files: number; sizeGB: number }; parametersBillions?: number; ggufParameters?: string; card: string; cardGoesOn?: string; contextLength: number; baseModel: string[] }
  const byQuant = Object.fromEntries((page?.gguf ?? []).map((g) => [g.quantization, g]))
  check('split GGUF parts are added up', byQuant['Q4_K_M']?.sizeGB === 100.5 && byQuant['Q4_K_M']?.parts === 3, page?.gguf)
  check('a quantization kept in a folder is named by the folder', byQuant['UD-IQ1_S']?.sizeGB === 40 && byQuant['UD-IQ1_S']?.parts === 2, page?.gguf)
  check('a single file says what ollama_pull takes', byQuant['Q2_K']?.ollamaPull === 'hf.co/someone/Model-GGUF:Q2_K' && byQuant['Q2_K']?.sizeGB === 9.3, byQuant['Q2_K'])
  check('a split file gets no ollamaPull', !byQuant['Q4_K_M']?.ollamaPull)
  check('quantizations are sorted smallest first', page?.gguf?.[0]?.quantization === 'Q2_K', page?.gguf?.map((g) => g.quantization))
  check('the vision projector is kept apart', page?.visionProjector?.length === 1 && !byQuant['F16'], page?.visionProjector)
  check('safetensors are counted', page?.safetensors?.files === 2 && page?.safetensors?.sizeGB === 8, page?.safetensors)
  check('facts are read', !page?.parametersBillions && /^748 billion/.test(page?.ggufParameters ?? '') && page?.contextLength === 1048576 && page?.baseModel?.[0] === 'maker/Model', { p: page?.parametersBillions, c: page?.contextLength, b: page?.baseModel })
  check('the card has no front matter or comments', !!page?.card && !/license: mit|a comment/.test(page.card) && page.card.startsWith('# Model GGUF'), page?.card?.slice(0, 80))
  const goesOn = /from: (\d+)/.exec(page?.cardGoesOn ?? '')
  check('a long card comes in parts', !!goesOn, page?.cardGoesOn)
  const m2 = await call('hf_model', { repo: 'someone/Model-GGUF', from: Number(goesOn?.[1] ?? 0) })
  check('the next part of the card has the end of it', m2.ok && /## Hardware/.test((m2.out as { card: string }).card) && /last part/.test(m2.text), m2.text.slice(0, 300))
  const missing = await call('hf_model', { repo: 'someone/Nothing' })
  check('a repository that is not there is said so', !missing.ok && /no such model repository|no model repository/i.test(missing.text), missing.text)

  // ---- web_search
  const w = await call('web_search', { query: 'model hardware needs', sites: ['https://github.com/some/thing', 'reddit.com'], results: 4 })
  check('web_search runs', w.ok, w.text)
  const req = asked.at(-1) as { model: string; tools: { type: string; parameters: Record<string, unknown> }[]; messages: { content: string }[] } | undefined
  const tool = req?.tools?.[0]
  check('web_search asks for OpenRouter\'s web search', tool?.type === 'openrouter:web_search' && tool.parameters.max_results === 4 && tool.parameters.engine === 'exa', tool)
  check('sites become domains', JSON.stringify(tool?.parameters.allowed_domains) === JSON.stringify(['github.com', 'reddit.com']), tool?.parameters.allowed_domains)
  check('the query is the user message', req?.messages?.[1]?.content === 'model hardware needs', req?.messages)
  check('the orchestrator carries it when there is no clerk', req?.model === 'fake/orchestrator', req?.model)
  const results = (w.out as { results: { url: string; title?: string; excerpt?: string }[]; cost?: number })?.results ?? []
  check('results are deduplicated, both shapes read', results.length === 2 && results[0].excerpt === 'Some text about it.' && results[1].url === 'https://b.example/y', results)
  check('the cost is reported', (w.out as { cost?: number })?.cost === 0.0081)
  await call('web_search', { query: 'x' }, runWith('local:some-model', 'fake/clerk'))
  check('the clerk carries it when the orchestrator is local', (asked.at(-1) as { model: string }).model === 'fake/clerk', (asked.at(-1) as { model: string }).model)
  const before = asked.length
  const allLocal = await call('web_search', { query: 'x' }, runWith('local:some-model', 'local:other', 'comfy:enc.safetensors'))
  check('with no OpenRouter model it is refused in words, nothing sent', !allLocal.ok && /OpenRouter/.test(allLocal.text) && asked.length === before, allLocal.text)

  // ---- web_page
  for (const url of ['http://127.0.0.1:5180/api/audit', 'http://localhost:5180/', 'http://[::1]:5180/', 'http://192.168.1.10/', 'http://10.1.2.3/', 'http://169.254.169.254/latest', 'http://printer.local/', 'file:///C:/Windows/win.ini', 'ftp://example.com/x', 'http://user:pass@example.com/']) {
    const r = await call('web_page', { url })
    check(`web_page refuses ${url}`, !r.ok && !/fetch failed/i.test(r.text), r.text)
  }
  check('private addresses', ['127.0.0.1', '10.0.0.1', '172.20.1.1', '192.168.0.1', '100.100.1.1', '169.254.1.1', '::1', 'fd00::1', 'fe80::1', '::ffff:192.168.1.1', '0.0.0.0'].every(privateAddress))
  check('public addresses', !['8.8.8.8', '104.16.1.1', '2606:4700::1111', '172.32.0.1'].some(privateAddress))
  const t = htmlText(
    '<html><head><title>A &amp; B</title><style>.x{}</style></head><body><nav>menu</nav><main><h2>Sizes</h2><p>The file is <b>9&nbsp;GB</b>.</p><script>bad()</script><a href="/next">Next page</a><table><tr><td>Q2</td><td>9</td></tr></table><ul><li>one</li><li>two</li></ul></main><footer>foot</footer></body></html>',
    new URL('https://site.example/a/b')
  )
  check('page text: title and entities', t.title === 'A & B', t.title)
  check('page text: no scripts, styles, menus', !/bad\(\)|\.x\{|menu|foot/.test(t.text), t.text)
  check('page text: headings, links, tables, lists', /## Sizes/.test(t.text) && /9 GB/.test(t.text) && /Next page \(https:\/\/site\.example\/next\)/.test(t.text) && /Q2 \| 9/.test(t.text) && /- one\n- two/.test(t.text), t.text)

  // ---- a call that lost its main argument is refused in words, and nothing is done
  for (const [name, args] of [
    ['hf_search', {}],
    ['hf_search', { format: 'gguf', sort: 'newest' }],
    ['hf_model', {}],
    ['hf_model', { from: 6000 }],
    ['web_search', {}],
    ['web_search', { sites: ['github.com'], results: 3 }],
    ['web_page', {}],
    ['web_page', { from: 8000 }]
  ] as [string, Record<string, unknown>][]) {
    const n = asked.length
    const r = await call(name, args)
    check(`${name} with ${Object.keys(args).join(', ') || 'nothing'} is refused in words`, !r.ok && /arrived/.test(r.text) && /refused the same way/.test(r.text) && asked.length === n, r.text)
  }

  // ---- with the short tool list: look-ups run unread, a search that spends money only once read
  check('hf_search, hf_model and web_page run from the short list', ['hf_search', 'hf_model', 'web_page'].every((n) => !needsReading(n)))
  check('web_search is read first', needsReading('web_search'))

  // ---- a real public page, when there is a connection (example.com is there for this)
  const real = await call('web_page', { url: 'https://example.com/' })
  if (!real.ok) console.log(`skip a real public page: ${real.text}`)
  else check('a real public page is read', /Example Domain/.test((real.out as { title?: string }).title ?? '') && (real.out as { text: string }).text.length > 20, real.out)
} finally {
  hub.close()
  router.close()
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
