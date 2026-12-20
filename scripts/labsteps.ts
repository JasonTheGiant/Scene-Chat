/**
 * What each step of a lab chat's turns read and was charged, one line a step: for finding out how a
 * service charges (is repeated text cheaper, from which step on, with which provider).
 *
 *   npx tsx scripts/labsteps.ts              the lab chat that changed last
 *   npx tsx scripts/labsteps.ts <session id>
 *
 * It reads the saved session file and nothing else: no texts and no pictures are printed, and a
 * running session is not disturbed. Steps are recorded since 2026-12-09.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { LabItem, LabStepSpent, LabTurnSpent } from '../src/shared/lab'
import { dataDir } from '../src/server/store'

const root = join(dataDir(), 'lab', 'sessions')
const fileOf = (id: string): string => join(root, id, 'session.json')
const newest = (): string | undefined =>
  readdirSync(root)
    .filter((id) => existsSync(fileOf(id)))
    .sort((a, b) => statSync(fileOf(b)).mtimeMs - statSync(fileOf(a)).mtimeMs)[0]

const id = process.argv[2] ?? (existsSync(root) ? newest() : undefined)
if (!id || !existsSync(fileOf(id))) {
  console.log(`No saved lab chat${id ? ` with the id ${id}` : ''} in ${root}`)
  process.exit(1)
}
const s = JSON.parse(readFileSync(fileOf(id), 'utf8')) as { title?: string; status?: string; items: LabItem[]; account?: LabTurnSpent }

const num = (n: number | undefined): string => (n === undefined ? '-' : n.toLocaleString('en-US'))
const usd = (n: number | undefined): string => (n === undefined ? '-' : `$${n.toFixed(4)}`)
const pad = (t: string, w: number): string => t.padStart(w)
const HEAD = ['step', 'time', 'provider', 'first word', 'read', 'cached', 'stored', 'new', 'written', 'cost', 'per 1M new', 'chars sent', 'called']

function show(title: string, turn: LabTurnSpent): void {
  console.log(`\n${title}: ${turn.model}, ${turn.steps.calls} steps, ${usd(turn.steps.cost)}${turn.others.calls ? `, other models ${turn.others.calls} calls ${usd(turn.others.cost)}` : ''}`)
  if (!turn.each?.length) return console.log('  (its steps were not recorded one by one)')
  const rows = turn.each.map((e: LabStepSpent, i): string[] => {
    // tokens charged in full: what was read, less what was read at the lower price
    const fresh = e.promptTokens === undefined ? undefined : e.promptTokens - (e.cachedTokens ?? 0)
    // a rough yardstick, not a price list: the step's whole charge over its full-price tokens, read and written
    const per = e.cost === undefined || fresh === undefined ? undefined : (e.cost / Math.max(1, fresh + (e.completionTokens ?? 0))) * 1e6
    return [
      String(i + 1),
      new Date(e.at).toLocaleTimeString('sv'),
      // the offer that answered and its precision, on steps recorded since the app picks the provider
      e.offer ? `${e.offer}${e.precision ? ` (${e.precision})` : ''}` : (e.provider ?? '-'),
      e.firstMs === undefined ? '-' : `${(e.firstMs / 1000).toFixed(1)} s`,
      num(e.promptTokens),
      num(e.cachedTokens),
      num(e.cacheWriteTokens),
      num(fresh),
      num(e.completionTokens),
      usd(e.cost),
      per === undefined ? '-' : `$${per.toFixed(2)}`,
      num(e.sent.instructions + e.sent.tools + e.sent.conversation),
      e.called.join(' ') || '(text)'
    ]
  })
  const width = HEAD.map((h, c) => Math.max(h.length, ...rows.map((r) => r[c].length)))
  const line = (r: string[]): string => '  ' + r.map((t, c) => (c === 2 || c === r.length - 1 ? t.padEnd(width[c]) : pad(t, width[c]))).join('  ')
  console.log(line(HEAD))
  for (const r of rows) console.log(line(r))
}

console.log(`${id}  "${s.title ?? ''}"  ${s.status ?? ''}`)
let n = 0
for (const i of s.items) if (i.kind === 'spent') show(`Turn ${++n}, ended ${new Date(i.at).toLocaleString('sv')}`, i)
if (s.account) show(`Turn ${++n}, not finished`, s.account)
if (!n) console.log('Nothing recorded: its turns ended before 2026-12-09, or no step has finished yet.')
console.log('\nread: tokens the step was sent. cached: the part of those charged at the lower price for text the service had just read. stored: the part the service says it kept for that. new: read less cached. per 1M new: the charge over the tokens at full price, read and written together, a yardstick only.')
