import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { complete } from '../server/openrouter'
import { MEDIA_ID } from '../shared/lab'
import { ticketsDir } from './config'
import { workflowExists } from './graph'

/**
 * The one channel from the orchestrator to the engineer (the coding agent working on this repository).
 * The engineer works on code and never on the pictures or prompts, so a ticket carries neither:
 *   1. structure: fixed fields, length caps, images by id only, no embedded data;
 *   2. the clerk: a model call that restates the request in neutral technical terms, or rejects it
 *      when it is not an engineering change.
 * The structure is enforced in code. The clerk is a model, so its rewording is a strong habit, not a guarantee.
 *
 * A ticket is closed by the engineer, who edits its file (status, Resolution), or by the orchestrator
 * (closeTicket): for a request that ends without code, because the owner decided it or because the
 * orchestrator checked that what it asked for is in place. Such a ticket is marked in its head
 * (closedBy: lab) and in the first line of its resolution, so the engineer can tell the tickets they
 * did not close from the ones they did. The reason goes through a clerk of its own, like a request.
 */

/** architecture: a change to how the app is built (another model family, a new stage in the pipeline), not to one behaviour. */
export const KINDS = ['bug', 'feature', 'tuning', 'tooling', 'architecture'] as const
export const AREAS = ['render-workflow', 'lora-stack', 'model-settings', 'caption-pipeline', 'reference-images', 'model-family', 'lab-tools', 'ui', 'other'] as const

export interface TicketDraft {
  title: string
  kind: (typeof KINDS)[number]
  area: (typeof AREAS)[number]
  observed: string
  wanted: string
  acceptance: string
  evidence?: string[]
  /** A saved workflow (see graph.ts) that shows the change working. */
  workflow?: string
}

export interface Ticket extends TicketDraft {
  id: string
  status: 'open' | 'done' | 'declined'
  run: string
  created: string
  resolution: string
  /** 'lab': the orchestrator closed it (closeTicket). Absent on an open ticket and on one the engineer closed, who edits the file. */
  closedBy?: 'lab'
  /** When the orchestrator closed it. */
  closedAt?: string
}

const LIMITS = { title: 160, observed: 3000, wanted: 3500, acceptance: 1500 } as const
/** A proposal has more to say than a bug report. */
const ARCHITECTURE_LIMITS = { title: 160, observed: 6000, wanted: 8000, acceptance: 2500 } as const

/** The part of the filter that is code: throws with the reason when a draft cannot be a ticket. */
export function structural(d: TicketDraft): void {
  if (!(KINDS as readonly string[]).includes(d.kind)) throw new Error(`kind must be one of ${KINDS.join(', ')}`)
  if (!(AREAS as readonly string[]).includes(d.area)) throw new Error(`area must be one of ${AREAS.join(', ')}`)
  for (const [field, max] of Object.entries(d.kind === 'architecture' ? ARCHITECTURE_LIMITS : LIMITS) as [keyof typeof LIMITS, number][]) {
    const v = d[field]
    if (typeof v !== 'string' || !v.trim()) throw new Error(`${field} is required`)
    if (v.length > max) throw new Error(`${field} is ${v.length} characters; the limit is ${max}. Split it into two requests, or use kind architecture for a proposal.`)
    if (/data:[a-z]+\/|[A-Za-z0-9+/=]{160,}/.test(v)) throw new Error(`${field} carries embedded data. Refer to images by id (img-007).`)
  }
  if (d.evidence !== undefined) {
    if (!Array.isArray(d.evidence) || d.evidence.length > 8 || d.evidence.some((e) => !MEDIA_ID.test(e))) throw new Error('evidence is a list of up to 8 image or video ids like img-007, vid-012')
  }
}

const CLERK = `You turn a test operator's change request into a ticket for a software engineer.

The engineer works on the application's code only. They never see the test images or the prompts, and the ticket must not carry them.

Keep: the component, file, function, line, model and setting names, numbers, image and video ids (img-007, vid-012), the measurable symptom (framing or cropping, anatomy errors such as extra fingers or fused limbs, artifacts, colour, unreadable text, a LoRA with no effect, a parameter that is ignored, an error message), and what result would count as fixed.

Remove: what the pictures depict beyond neutral categories (one figure, two figures, a close-up, a full-body shot), any quoted prompt or caption text (a reference such as "the rule at src/server/prompts.ts line 412" stays; the quoted wording goes), and anything sexual or graphic. Write "the subject", "the action", "the garment", "the body part" instead.

A proposal to restructure the application, support another model family or add a pipeline stage is an engineering change: keep its reasoning, the measurements behind it and the names of models, nodes and saved workflows.

The wording of the caption rules, and of rules for the director, is not the engineer's: the operator edits it directly. If the request is to add, change or remove such a rule, answer {"reject": "Instruction wording is yours to edit: use rules_read and rules_write (caption.extra for an addition), and test with chat_recaption and chat_replay_with."}. A request about the code around the rules stays an engineering change: a new place where rules can be added, a value the rules should be given, how the blocks are assembled, how the result is parsed.

If the request is not an engineering change — it asks for prompt wording or other content to be written, or contains no technical request once the content is removed — answer {"reject": "<one sentence saying why>"}.

Keep every technical detail: numbers, names, steps to reproduce, the reasoning behind a proposal. Shorten only by removing what the rules above remove and by saying things once. Lists are fine; no headings.

Write the ticket in English, whatever language the request is in.

Otherwise answer with JSON only, no other text:
{"title": "<at most 100 characters>", "observed": "<what happens now>", "wanted": "<the change>", "acceptance": "<how to tell it is fixed>"}`

/** The ticket file has headings and a rule of its own: lines of a model's text that would read as either are defused, not refused. */
const defused = (v: unknown): string =>
  typeof v === 'string'
    ? v
        .trim()
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/^-{3,}\s*$/gm, '—')
    : ''

function firstJson(raw: string): Record<string, unknown> {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('no JSON')
  return JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>
}

async function clerk(model: string, d: TicketDraft, signal?: AbortSignal): Promise<TicketDraft> {
  const raw = await complete({
    model,
    temperature: 0.2,
    // room for a model that reasons before it answers
    maxTokens: 8000,
    signal,
    messages: [
      { role: 'system', content: CLERK },
      { role: 'user', content: JSON.stringify({ kind: d.kind, area: d.area, title: d.title, observed: d.observed, wanted: d.wanted, acceptance: d.acceptance }) }
    ]
  })
  let out: Record<string, unknown>
  try {
    out = firstJson(raw)
  } catch {
    throw new Error('The ticket could not be rewritten into technical terms. State the component, the numbers and the symptom, and try again.')
  }
  if (typeof out.reject === 'string') throw new Error(`Not filed: ${out.reject}`)
  return { ...d, title: defused(out.title).split('\n')[0].slice(0, 160), observed: defused(out.observed), wanted: defused(out.wanted), acceptance: defused(out.acceptance) }
}

const fileOf = (id: string): string => join(ticketsDir(), `${id}.md`)

/** What a ticket has in its head when the orchestrator closed it. The engineer closes by editing the file, which leaves no such line. */
const CLOSED_BY_LAB = 'lab'
const REASON_LIMITS = { min: 20, max: 1200 } as const

const CLOSING_CLERK = `You restate a test operator's note on why a change request is being closed, for a software engineer who reads it later.

The engineer works on the application's code only. They never see the test images or the prompts, and the note must not carry them.

Keep: who decided (the owner, or the operator after checking), what was checked and how (the tool, the workflow, the setting, the numbers, image and video ids such as img-007, vid-012), the ticket ids it names, and what would be a reason to ask again.

Remove: what the pictures or videos depict beyond neutral categories (one figure, two figures, a close-up), any quoted prompt, caption or spoken text, and anything sexual or graphic. Write "the subject", "the action", "the line" instead.

Do not add anything the note does not say. Keep it as short as it is: one to four sentences in one paragraph, no headings, no lists. Write it in English, whatever language the note is in.

Answer with JSON only, no other text:
{"reason": "<the note>"}`

async function closingClerk(model: string, reason: string, signal?: AbortSignal): Promise<string> {
  const raw = await complete({
    model,
    temperature: 0.2,
    // room for a model that reasons before it answers
    maxTokens: 4000,
    signal,
    messages: [
      { role: 'system', content: CLOSING_CLERK },
      { role: 'user', content: JSON.stringify({ reason }) }
    ]
  })
  let out: Record<string, unknown>
  try {
    out = firstJson(raw)
  } catch {
    out = {}
  }
  const clean = defused(out.reason).replace(/\s+/g, ' ').slice(0, REASON_LIMITS.max)
  if (!clean) throw new Error('The reason could not be rewritten into technical terms, so the ticket was not closed. Say who decided it or what you checked, with the names and numbers, and try again.')
  return clean
}

/**
 * The ticket file as it stands once the orchestrator has closed it: the status, the mark in the head,
 * and the reason as the first line of the resolution, which says who closed it. What stood in the
 * resolution before (an engineer's findings on a ticket that then ended by the owner's decision)
 * stays below it. Only these lines change: the file is not written anew from its parts, so nothing
 * an engineer wrote into it by hand is lost.
 */
export function closedText(md: string, status: 'done' | 'declined', reason: string, at: string): string {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(md.replace(/\r\n/g, '\n'))
  if (!m || !/^status:/m.test(m[1])) throw new Error('The ticket file has no head with a status.')
  const head = m[1]
    .split('\n')
    .filter((l) => !/^closed(By|At):/.test(l))
    .flatMap((l) => (/^status:/.test(l) ? [`status: ${status}`, `closedBy: ${CLOSED_BY_LAB}`, `closedAt: ${at}`] : [l]))
    .join('\n')
  const line = `${status === 'done' ? 'Closed' : 'Declined'} by the lab on ${at.slice(0, 10)}, not by the engineer: ${reason}`
  const heading = '\n## Resolution\n'
  const from = m[2].lastIndexOf(heading)
  const before = from < 0 ? `${m[2].trimEnd()}\n` : m[2].slice(0, from)
  const earlier = from < 0 ? '' : m[2].slice(from + heading.length).trim()
  return `---\n${head}\n---\n${before}${heading}${line}\n${earlier ? `\nWritten on the ticket before that:\n\n${earlier}\n` : ''}`
}

async function openTicket(id: string): Promise<{ md: string; ticket: Ticket }> {
  let md: string
  try {
    md = await readFile(fileOf(id), 'utf8')
  } catch {
    throw new Error(`There is no ticket ${id}. tickets lists the ones there are.`)
  }
  const ticket = parse(md)
  if (!ticket) throw new Error(`${id} could not be read: its file is not in the form of a ticket. Tell the owner.`)
  if (ticket.status !== 'open')
    throw new Error(`${id} is ${ticket.status} already, closed by ${ticket.closedBy ? 'the lab' : 'the engineer'}. A closed ticket is not changed from here: when something is still wanted, file a new request that names it.`)
  return { md, ticket }
}

/**
 * The orchestrator closes an open ticket: as done (what it asked for is in place, or the question it
 * asked is settled) or declined (it will not be done). Throws, with a reason the orchestrator can act
 * on, when there is no such open ticket or the reason is not one. The ticket is marked as closed by
 * the lab; nothing else of it changes, and a closed ticket is not opened again from here.
 */
export async function closeTicket(rawId: string, status: 'done' | 'declined', rawReason: string, clerkModel: string, signal?: AbortSignal): Promise<Ticket> {
  const id = rawId.trim().toUpperCase()
  if (!/^T-\d{4}$/.test(id)) throw new Error('id is a ticket number like T-0011. tickets lists them.')
  if (status !== 'done' && status !== 'declined') throw new Error('status is done or declined.')
  const reason = rawReason.trim()
  if (reason.length < REASON_LIMITS.min) throw new Error('reason is required: who decided it, or what you checked and how, in a sentence or two. The engineer reads it later.')
  if (reason.length > REASON_LIMITS.max) throw new Error(`reason is ${reason.length} characters; the limit is ${REASON_LIMITS.max}. Say it in a few sentences.`)
  if (/data:[a-z]+\/|[A-Za-z0-9+/=]{160,}/.test(reason)) throw new Error('reason carries embedded data. Refer to images by id (img-007).')
  await openTicket(id) // said before a model is asked
  const clean = await closingClerk(clerkModel, reason, signal)
  // read again: the clerk takes a while, and the engineer may have written into the file in the meantime
  const { md } = await openTicket(id)
  await writeFile(fileOf(id), closedText(md, status, clean, new Date().toISOString()), 'utf8')
  const closed = parse(await readFile(fileOf(id), 'utf8'))
  if (!closed || closed.status !== status) throw new Error(`${id} was written but does not read back as ${status}. Tell the owner.`)
  return closed
}

function render(t: Ticket): string {
  return [
    '---',
    `id: ${t.id}`,
    `status: ${t.status}`,
    `kind: ${t.kind}`,
    `area: ${t.area}`,
    `run: ${t.run}`,
    `evidence: ${(t.evidence ?? []).join(', ')}`,
    `workflow: ${t.workflow ?? ''}`,
    `created: ${t.created}`,
    '---',
    `# ${t.title}`,
    '',
    '## Observed',
    t.observed,
    '',
    '## Wanted',
    t.wanted,
    '',
    '## Acceptance',
    t.acceptance,
    '',
    '## Resolution',
    t.resolution,
    ''
  ].join('\n')
}

function parse(md: string): Ticket | undefined {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(md.replace(/\r\n/g, '\n'))
  if (!m) return undefined
  const head = Object.fromEntries(m[1].split('\n').map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]))
  const body = m[2]
  const section = (name: string): string => new RegExp(`(?:^|\\n)## ${name}\\n([\\s\\S]*?)(?=\\n## |$)`).exec(body)?.[1].trim() ?? ''
  return {
    id: head.id,
    status: (['open', 'done', 'declined'].includes(head.status) ? head.status : 'open') as Ticket['status'],
    kind: head.kind as Ticket['kind'],
    area: head.area as Ticket['area'],
    run: head.run ?? '',
    evidence: head.evidence ? head.evidence.split(',').map((s) => s.trim()).filter(Boolean) : [],
    created: head.created ?? '',
    workflow: head.workflow || undefined,
    title: /^# (.*)$/m.exec(body)?.[1].trim() ?? '',
    observed: section('Observed'),
    wanted: section('Wanted'),
    acceptance: section('Acceptance'),
    resolution: section('Resolution'),
    closedBy: head.closedBy === CLOSED_BY_LAB ? CLOSED_BY_LAB : undefined,
    closedAt: head.closedAt || undefined
  }
}

export async function listTickets(): Promise<Ticket[]> {
  let names: string[] = []
  try {
    names = (await readdir(ticketsDir())).filter((n) => /^T-\d{4}\.md$/.test(n)).sort()
  } catch {
    return []
  }
  const all = await Promise.all(names.map(async (n) => parse(await readFile(join(ticketsDir(), n), 'utf8'))))
  return all.filter((t): t is Ticket => !!t)
}

/** A hint shorter than this says too little ("Done."): the sentence after it is taken along. */
const HINT_LEAST = 40

/** How a text begins: its first sentence (and the next, while that is only a word or two), or as much of it as fits, cut at a word. */
function opening(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  const ends = [...flat.matchAll(/[.!?](?=\s|$)/g)].map((m) => m.index + 1)
  const first = flat.slice(0, ends.find((e) => e >= HINT_LEAST) ?? flat.length)
  if (first.length <= max) return first
  const space = first.lastIndexOf(' ', max)
  return `${first.slice(0, space > max * 0.5 ? space : max)}…`
}

/** A ticket as one entry of a list: enough to tell which one to open, and no more. */
export interface TicketLine {
  id: string
  status: Ticket['status']
  closedBy?: 'the lab' | 'the engineer'
  kind: Ticket['kind']
  area: Ticket['area']
  title: string
  /** How what was observed begins. */
  hint: string
  /** A closed ticket: how its resolution begins. */
  outcome?: string
}

const HINT_CHARS = 150

export function ticketLine(t: Ticket): TicketLine {
  // a ticket the lab closed opens its resolution with words that say so: the list has closedBy for that
  const resolution = t.resolution.replace(/^(Closed|Declined) by the lab on \S+, not by the engineer: /, '')
  return {
    id: t.id,
    status: t.status,
    closedBy: t.status === 'open' ? undefined : t.closedBy ? 'the lab' : 'the engineer',
    kind: t.kind,
    area: t.area,
    title: t.title,
    hint: opening(t.observed, HINT_CHARS),
    outcome: t.status !== 'open' && resolution.trim() ? opening(resolution, HINT_CHARS) : undefined
  }
}

/** T-0011, however it was written: t-11, 11 and T-0011 name the same ticket. Undefined when it is not a ticket number. */
export function ticketId(raw: string): string | undefined {
  const m = /^T?-?0*(\d{1,4})$/i.exec(raw.trim())
  return m ? `T-${m[1].padStart(4, '0')}` : undefined
}

/** One ticket in full, whatever its status. Throws, in words the orchestrator can act on, when there is none of that id. */
export async function readTicket(rawId: string): Promise<Ticket> {
  const id = ticketId(rawId)
  if (!id) throw new Error(`"${rawId.trim().slice(0, 40)}" is not a ticket number. An id looks like T-0011: tickets lists the ones there are.`)
  let md: string
  try {
    md = await readFile(fileOf(id), 'utf8')
  } catch {
    throw new Error(`There is no ticket ${id}. tickets lists the ones there are.`)
  }
  const ticket = parse(md)
  if (!ticket) throw new Error(`${id} could not be read: its file is not in the form of a ticket. Tell the owner.`)
  return ticket
}

/** Checks, rewrites and files a change request. Throws (with a reason the orchestrator can act on) when it is not a ticket. */
export async function fileTicket(draft: TicketDraft, run: string, clerkModel: string, signal?: AbortSignal): Promise<Ticket> {
  structural(draft)
  if (draft.workflow && !(await workflowExists(draft.workflow))) throw new Error(`There is no saved workflow named "${draft.workflow}". Save it with save_workflow first.`)
  const clean = await clerk(clerkModel, draft, signal)
  structural(clean)
  await mkdir(ticketsDir(), { recursive: true })
  const last = (await listTickets()).reduce((n, t) => Math.max(n, Number(t.id.slice(2))), 0)
  const ticket: Ticket = { ...clean, id: `T-${String(last + 1).padStart(4, '0')}`, status: 'open', run, created: new Date().toISOString(), resolution: '' }
  await writeFile(fileOf(ticket.id), render(ticket), { encoding: 'utf8', flag: 'wx' })
  return ticket
}
