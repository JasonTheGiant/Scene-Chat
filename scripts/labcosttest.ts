/**
 * A check of what a lab turn records of its cost, and of the short tool list (a tool's whole
 * description is read when it is first used), on a scratch data folder with a made-up orchestrator
 * model that says what each call used. ComfyUI is pointed at a port nothing listens on.
 * Run: SCENECHAT_DATA=<an empty scratch folder> SCENECHAT_OPENROUTER_BASE=http://127.0.0.1:5294 npx tsx scripts/labcosttest.ts
 */
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as store from '../src/server/store'
import { needsReading, runsUnread, shortSpecs, toolHelp, toolHelpSpec, toolSpecs } from '../src/lab/tools'
import { loadConfig, saveConfig } from '../src/lab/config'
import * as session from '../src/lab/session'
import type { LabItem, LabSpent } from '../src/shared/lab'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')
if (!/127\.0\.0\.1:5294/.test(process.env.SCENECHAT_OPENROUTER_BASE ?? '')) throw new Error('Point SCENECHAT_OPENROUTER_BASE at the made-up orchestrator of this script.')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1200)}`}`)
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

// ---- an orchestrator that plays a script: the owner's message names it in square brackets, and
// the step is the number of replies it has given since that message
type Step = { name: string; args: Record<string, unknown> }[] | string
const scripts: Record<string, Step[]> = {}
interface Seen {
  tools: { function: { name: string; description: string; parameters: unknown } }[]
  messages: { role: string; content: unknown; tool_call_id?: string }[]
  usage?: unknown
}
const seen: Seen[] = []
/** What the made-up service says a step used; undefined: it says nothing. */
let usageOf: ((step: number) => Record<string, unknown> | undefined) | undefined
let n = 0
const orchestrator = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    if (url.pathname.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ data: [{ id: 'fake/script', name: 'Script', context_length: 200000, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' } }] }))
    }
    if (url.pathname.endsWith('/chat/completions')) {
      const asked = JSON.parse(body) as Seen & { stream?: boolean }
      if (!asked.stream) {
        // the model that looks at a picture for ask_image
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'A single grey pixel.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 900, completion_tokens: 30, cost: 0.002 } }))
      }
      seen.push(asked)
      const text = (m: Seen['messages'][number]): string => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))
      const last = asked.messages.map((m) => m.role).lastIndexOf('user')
      const script = scripts[/\[(\w+)\]/.exec(text(asked.messages[last]))?.[1] ?? ''] ?? []
      const step = asked.messages.slice(last + 1).filter((m) => m.role === 'assistant').length
      const now = script[step] ?? 'Done.'
      const calls = typeof now === 'string' ? undefined : now.map((c, i) => ({ index: i, id: `call_${++n}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }))
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ provider: 'Made-up', choices: [{ delta: calls ? { tool_calls: calls } : { content: now } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: calls ? 'tool_calls' : 'stop' }] })}\n\n`)
      const usage = usageOf?.(step)
      // as OpenRouter sends it: a last piece with no choices
      if (usage) res.write(`data: ${JSON.stringify({ choices: [], usage })}\n\n`)
      return res.end('data: [DONE]\n\n')
    }
    res.writeHead(404)
    res.end()
  })
})

async function main(): Promise<void> {
  await new Promise<void>((r) => orchestrator.listen(5294, '127.0.0.1', r))
  mkdirSync(store.libraryDir(), { recursive: true })
  await store.setKey('openrouter', 'a-test-key')
  const first = await store.getSettings()
  await store.saveSettings({ comfy: { ...first.comfy, url: 'http://127.0.0.1:5293' } })
  await saveConfig({ ...(await loadConfig()), orchestratorModel: 'fake/script' })
  const picture = join(process.env.SCENECHAT_DATA!, 'pixel.png')
  writeFileSync(picture, PNG)

  const items = async (id: string): Promise<LabItem[]> => (await session.getSession(id)).items
  const play = async (id: string, script: string): Promise<{ items: LabItem[]; asked: Seen[] }> => {
    const before = seen.length
    const had = (await items(id)).length
    await session.send(id, `Do this [${script}].`, { interactive: false })
    await session.whenIdle(id)
    return { items: (await items(id)).slice(had), asked: seen.slice(before) }
  }
  const tools = (list: LabItem[]): Extract<LabItem, { kind: 'tool' }>[] => list.filter((i): i is Extract<LabItem, { kind: 'tool' }> => i.kind === 'tool')
  const spent = (list: LabItem[]): Extract<LabItem, { kind: 'spent' }>[] => list.filter((i): i is Extract<LabItem, { kind: 'spent' }> => i.kind === 'spent')
  /** What the model was answered for its calls of one step, as it reads it in the next request. */
  const answers = (asked: Seen): string[] => {
    const from = asked.messages.map((m) => m.role).lastIndexOf('assistant')
    return asked.messages.slice(from + 1).flatMap((m) => (m.role === 'tool' ? [String(m.content)] : []))
  }

  // ---- the two lists
  const full = JSON.stringify(toolSpecs).length
  const short = JSON.stringify([...shortSpecs(toolSpecs), toolHelpSpec]).length
  console.log(`     the tool list: ${full} characters in full, ${short} short (${Math.round((short / full) * 100)}%)`)
  check('the short list is under 40% of the full one', short < full * 0.4, { full, short })
  check('every tool that runs from its short entry exists', runsUnread().every((name) => toolSpecs.some((t) => t.function.name === name)), runsUnread().filter((name) => !toolSpecs.some((t) => t.function.name === name)))
  check('a tool that changes something has to be read first, one that looks something up does not', needsReading('rules_write') && needsReading('chat_video') && needsReading('set_app_settings') && !needsReading('chat_turn') && !needsReading('rules_read') && !needsReading('no_such_tool'))
  const many = toolHelp(toolSpecs.map((t) => t.function.name))
  check('descriptions that do not fit one answer are named as still to be read', JSON.stringify(many.answer).length < 24_000 && many.given.length > 3 && (many.answer.notGivenYet as string[]).length === toolSpecs.length - many.given.length, { given: many.given.length })

  // ---- what a turn used
  usageOf = (step) => ({ prompt_tokens: 30_000 + step * 1000, completion_tokens: 200, cost: 0.03, prompt_tokens_details: { cached_tokens: step ? 25_000 : 0 } })
  scripts.look = [[{ name: 'chats', args: {} }], [{ name: 'characters', args: {} }], 'Two lists read.']
  const a = await session.createSession()
  let p = await play(a.id, 'look')
  check('by default the model is sent the short list, with tool_help', p.asked[0].tools.some((t) => t.function.name === 'tool_help') && JSON.stringify(p.asked[0].tools).length < full * 0.4, JSON.stringify(p.asked[0].tools).length)
  check('a short entry has the opening of the description and the parameters without their descriptions', (() => {
    const t = p.asked[0].tools.find((x) => x.function.name === 'chat_video')!
    return t.function.description.length <= 201 && !/"description"/.test(JSON.stringify(t.function.parameters)) && /"motion"|"chat"/.test(JSON.stringify(t.function.parameters))
  })())
  check('tools that look something up run from the short entry', tools(p.items).length === 2 && tools(p.items).every((t) => t.status === 'done'), tools(p.items))
  const row = spent(p.items)[0]
  check('the turn ends with one row of what it used, after everything else', spent(p.items).length === 1 && p.items[p.items.length - 1].kind === 'spent', p.items.map((i) => i.kind))
  check('its steps are added up: calls, tokens read, the part at the cached price, tokens written, the price', row?.steps.calls === 3 && row.steps.counted === 3 && row.steps.priced === 3 && row.steps.promptTokens === 93_000 && row.steps.cachedTokens === 50_000 && row.steps.completionTokens === 600 && Math.abs(row.steps.cost - 0.09) < 1e-9, row?.steps)
  check('it says who ran the steps and on which model', row?.providers['Made-up'] === 3 && row.model === 'fake/script', row)
  check('it says what was sent, by part, and the tool list is the short one three times', row?.sent.tools === 3 * JSON.stringify(p.asked[0].tools).length && row.sent.instructions > 3 * 8_000 && row.sent.conversation > 0, row?.sent)
  check('no other model was called', row?.others.calls === 0, row?.others)
  check(
    'each step is kept by itself: who ran it, what it read and was charged, what it sent and which tools it called',
    row?.each?.length === 3 &&
      row.each.map((e) => e.promptTokens).join() === '30000,31000,32000' &&
      row.each.map((e) => e.cachedTokens).join() === '0,25000,25000' &&
      row.each.every((e) => e.cost === 0.03 && e.completionTokens === 200 && e.provider === 'Made-up' && e.cacheWriteTokens === undefined) &&
      row.each.map((e) => e.called.join('+')).join() === 'chats,characters,' &&
      row.each[0].sent.tools === JSON.stringify(p.asked[0].tools).length &&
      row.each[2].sent.conversation > row.each[0].sent.conversation &&
      row.each.reduce((n, e) => n + e.sent.conversation, 0) === row.sent.conversation,
    row?.each
  )
  const total = (await session.listSessions()).find((s) => s.id === a.id)?.spent as LabSpent | undefined
  check('the session keeps the total', total?.calls === 3 && Math.abs((total?.cost ?? 0) - 0.09) < 1e-9 && JSON.stringify(row?.session) === JSON.stringify(total), total)

  // ---- a model its tools call on the way
  scripts.ask = [[{ name: 'load_image', args: { path: picture, rating: 'public' } }], [{ name: 'ask_image', args: { images: ['img-001'], question: 'What is in it?' } }], 'A pixel.']
  p = await play(a.id, 'ask')
  const second = spent(p.items)[0]
  check('a model a tool calls is counted apart from the steps', second?.others.calls === 1 && second.others.promptTokens === 900 && Math.abs(second.others.cost - 0.002) < 1e-9 && second.steps.calls === 3, second)
  check('and the session total has both turns, every model together', second?.session.calls === 7 && Math.abs(second.session.cost - 0.182) < 1e-9, second?.session)

  // ---- a service that says nothing
  usageOf = undefined
  scripts.quiet = [[{ name: 'chats', args: {} }], 'Read.']
  p = await play(a.id, 'quiet')
  check('and its steps are kept without numbers, not with zeros', spent(p.items)[0]?.each?.length === 2 && spent(p.items)[0].each!.every((e) => !('cost' in e) && !('promptTokens' in e) && e.sent.instructions > 0), spent(p.items)[0]?.each)
  check('a service that does not say what a call used leaves the calls counted and nothing else',spent(p.items)[0]?.steps.calls === 2 && spent(p.items)[0].steps.counted === 0 && spent(p.items)[0].steps.priced === 0 && spent(p.items)[0].steps.promptTokens === 0, spent(p.items)[0])
  usageOf = () => ({ prompt_tokens: 1000, completion_tokens: 10 })
  p = await play(a.id, 'quiet')
  check('tokens without a price (a model on the PC) are counted, with no price', spent(p.items)[0]?.steps.counted === 2 && spent(p.items)[0].steps.priced === 0 && spent(p.items)[0].steps.promptTokens === 2000, spent(p.items)[0])

  // ---- a tool that changes something, called from its short entry
  usageOf = () => ({ prompt_tokens: 1000, completion_tokens: 10, cost: 0.001 })
  const reset = { name: 'rules_reset', args: { id: 'caption.extra' } }
  scripts.reset = [[reset], [reset], 'Reset.']
  const b = await session.createSession()
  p = await play(b.id, 'reset')
  const told = answers(p.asked[1])[0] ?? ''
  check('its first call is not run: the answer says so and carries the whole description', /^\{"error":"Not run: rules_reset does more than look something up/.test(told) && /Puts a block back to the wording the app ships with/.test(told) && /"parameters"/.test(told), told.slice(0, 400))
  check('the chat shows that as the description being given, not as a failed call', tools(p.items)[0]?.name === 'tool_help' && tools(p.items)[0].status === 'done' && /rules_reset/.test(tools(p.items)[0].result ?? ''), tools(p.items)[0])
  check('the same call again is run', tools(p.items)[1]?.name === 'rules_reset' && tools(p.items)[1].status === 'done' && tools(p.items).length === 2, tools(p.items))
  scripts.again = [[reset], 'Reset again.']
  p = await play(b.id, 'again')
  check('in a later turn of the session it runs at once: it has been read', tools(p.items).length === 1 && tools(p.items)[0].name === 'rules_reset' && tools(p.items)[0].status === 'done', tools(p.items))

  // ---- tool_help
  scripts.help = [[{ name: 'tool_help', args: { names: ['rules_write', 'chat_recaption', 'no_such'] } }], [{ name: 'rules_write', args: {} }], 'Read them.']
  const c = await session.createSession()
  p = await play(c.id, 'help')
  const help = answers(p.asked[1])[0] ?? ''
  check('tool_help gives several descriptions in one answer and names what does not exist', /"tool":"rules_write"/.test(help) && /"tool":"chat_recaption"/.test(help) && /"noSuchTool":\["no_such"\]/.test(help), help.slice(0, 300))
  const after = answers(p.asked[2])[0] ?? ''
  check('a tool read that way is run when called (and refuses for its own reasons)', tools(p.items)[1]?.name === 'rules_write' && !/from its short entry/.test(after), after.slice(0, 300))
  scripts.nohelp = [[{ name: 'tool_help', args: {} }], [{ name: 'tool_help', args: { name: 'rules_reset' } }], 'Read.']
  p = await play(c.id, 'nohelp')
  check('tool_help without a name is refused in words', /No tool was named/.test(answers(p.asked[1])[0] ?? '') && tools(p.items)[0].status === 'error', answers(p.asked[1])[0])
  check('tool_help still takes one name', /"tool":"rules_reset"/.test(answers(p.asked[2])[0] ?? ''), answers(p.asked[2])[0])

  // ---- rules_write whose text was lost on the way: nothing is written (an extra block has no default, so an empty text would empty it)
  const line = '- A made-up line for this check.'
  scripts.lost = [
    [{ name: 'rules_write', args: { id: 'caption.extra', text: line, reason: 'a check' } }],
    [{ name: 'rules_write', args: { id: 'caption.extra', reason: 'a check' } }],
    [{ name: 'rules_write', args: { id: 'caption.extra', text: '   ', reason: 'a check' } }],
    [{ name: 'rules_read', args: { id: 'caption.extra' } }],
    [{ name: 'rules_reset', args: { id: 'caption.extra' } }],
    'Kept.'
  ]
  p = await play(c.id, 'lost')
  check('rules_write with its text writes the block', new RegExp(`"charactersNow":${line.length}\\b`).test(answers(p.asked[1])[0] ?? '') && tools(p.items)[0]?.status === 'done', answers(p.asked[1])[0])
  const lost = answers(p.asked[2])[0] ?? ''
  check('rules_write without text is refused in words: what arrived, that nothing changed, and which tool empties a block', /NOTHING WAS CHANGED/.test(lost) && /id, reason/.test(lost) && /rules_reset/.test(lost) && tools(p.items)[1]?.status === 'error', lost.slice(0, 600))
  check('a text of spaces only is refused the same way', /NOTHING WAS CHANGED/.test(answers(p.asked[3])[0] ?? '') && tools(p.items)[2]?.status === 'error', answers(p.asked[3])[0])
  check('the block reads as it was written', (answers(p.asked[4])[0] ?? '').includes(line), (answers(p.asked[4])[0] ?? '').slice(0, 400))
  check('rules_reset is how the block is emptied', /"characters":0\b/.test(answers(p.asked[5])[0] ?? ''), answers(p.asked[5])[0])

  // ---- a tool that looks something up and fails from its short entry
  scripts.fail = [[{ name: 'chat_turn', args: {} }], [{ name: 'chat_turn', args: {} }], 'No chat.']
  p = await play(c.id, 'fail')
  const one = answers(p.asked[1])[0] ?? ''
  const two = answers(p.asked[2])[0] ?? ''
  check('its failed call is answered with the whole description as well', tools(p.items)[0]?.status === 'error' && /readBeforeYouCallAgain/.test(one) && /"tool":"chat_turn"/.test(one), one.slice(0, 300))
  check('and the description is given once, not with every failure', !/readBeforeYouCallAgain/.test(two) && /error/.test(two), two.slice(0, 300))
  check('the row in the chat shows the failure without the description', !/readBeforeYouCallAgain/.test(tools(p.items)[0]?.result ?? 'x'), tools(p.items)[0])

  // ---- a description that was shortened out of the conversation is given again
  const big = 'x'.repeat(30_000)
  const messages = [
    { role: 'user' as const, content: 'go' },
    { role: 'tool' as const, tool_call_id: 'help_1', content: 'h'.repeat(2000) },
    { role: 'tool' as const, tool_call_id: 'small', content: 'short' },
    ...Array.from({ length: 20 }, (_, i) => ({ role: 'tool' as const, tool_call_id: `big_${i}`, content: big }))
  ]
  const cut: string[] = []
  session.compact(messages, (id) => cut.push(id))
  check('when old answers are shortened, the session is told which (so a description among them counts as not read)', cut.includes('help_1') && !cut.includes('small') && cut.includes('big_0') && !cut.includes('big_19') && messages[1].content.length < 800, cut)

  // ---- the full list
  await saveConfig({ ...(await loadConfig()), toolList: 'full' })
  const d = await session.createSession()
  p = await play(d.id, 'again')
  check('with the full list the model is sent every description and no tool_help', !p.asked[0].tools.some((t) => t.function.name === 'tool_help') && JSON.stringify(p.asked[0].tools).length >= full * 0.98, JSON.stringify(p.asked[0].tools).length)
  check('and a tool that changes something runs at its first call', tools(p.items).length === 1 && tools(p.items)[0].name === 'rules_reset' && tools(p.items)[0].status === 'done', tools(p.items))
  check('its instructions do not speak of a short list', !/Your tool list is the short one/.test(String(p.asked[0].messages[0].content)) && /Your tool list is the short one/.test(String(seen[0].messages[0].content)))

  console.log(failed ? `\n${failed} FAILED` : '\nall passed')
  process.exitCode = failed ? 1 : 0
  orchestrator.close()
  orchestrator.closeAllConnections()
}

void main().catch((e) => {
  console.error(e)
  process.exitCode = 1
  orchestrator.close()
  orchestrator.closeAllConnections()
})
