import type { ChatMessage, ChatPart } from '../server/openrouter'
import * as gate from '../server/gate'
import * as ratings from '../server/ratings'
import type { ScreenCount, Withheld } from '../shared/screen'

/**
 * What a lab model is sent when its provider moderates it (shared/screen.ts): the conversation with
 * everything of the owner's library that is not rated public taken out. It is applied to the whole
 * conversation each time it is sent, and not to what is stored, so a session keeps everything, and
 * a switch to another model changes at once what that model reads.
 *
 * - What the model wrote itself (its replies and its tool calls) is sent as it is.
 * - A tool's answer and a message to the model go through the gate: an answer that is JSON value by
 *   value, any other text paragraph by paragraph. What is withheld is replaced by a short note, so
 *   the model can tell that something was there and why it does not have it.
 * - A picture goes as pixels only when its file is rated public.
 * Things that have no rating yet are rated first, and waited for a short while.
 */

/** Said to a moderated model with its instructions. */
export const MODERATED_READER = `THE SCREEN. Your provider moderates what you read and write, so the app hands you only what the owner's screen rates public. Texts, pictures and videos of the owner's library reach you only when they are rated public. Anything rated private, anything not rated yet, and anything of a character or chat the owner has hidden from moderated models arrives as a note such as {"withheld":"private","characters":412} or "[withheld by the screen: …]". Ids, counts, sizes, times, costs, states and the names of models, workflows and files always reach you. Work with what you are handed. Do not try to get withheld content another way, and do not guess at what it says. When a task cannot be done without it, say so plainly to the owner: they can pick a lab model that is not moderated for that task. "unrated" means the rating was not ready in time: the same call a little later may have it.`

export const HIDDEN_FROM_ENGINEER =
  'Not run: this call names a character or a chat that the owner has hidden from the engineer, and this turn was asked for by the engineer. Nothing of it is part of this turn. Say in your reply that it is hidden, by its id only.'

/**
 * The conversation of a turn the engineer asked for, as the orchestrator is sent it: in a tool's
 * answer, the entries of a character or chat that the owner hid from the engineer are hidden. Nothing
 * else is touched: the orchestrator reads private content as always. Without this it could read what
 * is hidden and hand the engineer a clean summary of it.
 */
export function hiddenFeed(messages: ChatMessage[], hiddenIds: ReadonlySet<string>): ChatMessage[] {
  if (!hiddenIds.size) return messages
  return messages.map((m): ChatMessage => {
    if (m.role !== 'tool' || typeof m.content !== 'string') return m
    const t = m.content.trim()
    if (!((t[0] === '{' && t.endsWith('}')) || (t[0] === '[' && t.endsWith(']')))) return m
    try {
      const seen = gate.reveal(JSON.parse(t) as unknown, { hiddenIds, onlyHidden: true })
      return seen.withheld.hidden ? { ...m, content: JSON.stringify(seen.value) } : m
    } catch {
      return m
    }
  })
}

export const HIDDEN_FROM_MODERATED = 'Not run: this call names a character or a chat that the owner has hidden from moderated models, and your provider moderates you. Nothing of it is handed to you. If the task needs it, tell the owner: they can pick a lab model that is not moderated.'

const why = (w: Withheld['withheld']): string => (w === 'private' ? 'rated private' : w === 'hidden' ? 'hidden from moderated models by the owner' : 'not rated yet')
const noteOf = (w: Withheld): string => `[withheld by the screen: ${why(w.withheld)}${w.characters ? `, ${w.characters} characters` : ''}]`

interface Tally {
  withheld: ScreenCount
  unrated: string[]
  pictures: Buffer[]
}
const tally = (): Tally => ({ withheld: { private: 0, unrated: 0, hidden: 0 }, unrated: [], pictures: [] })
const add = (t: Tally, seen: gate.Seen): void => {
  for (const k of Object.keys(t.withheld) as (keyof ScreenCount)[]) t.withheld[k] += seen.withheld[k]
  t.unrated.push(...seen.unrated)
}

/** One text as a moderated model is handed it: JSON value by value, anything else paragraph by paragraph. */
export function screenText(text: string, o: gate.GateOptions, t: Tally = tally()): string {
  const trimmed = text.trim()
  if (!trimmed) return text
  if ((trimmed[0] === '{' && trimmed.endsWith('}')) || (trimmed[0] === '[' && trimmed.endsWith(']'))) {
    try {
      const seen = gate.reveal(JSON.parse(trimmed) as unknown, o)
      add(t, seen)
      return JSON.stringify(seen.value)
    } catch {
      // not JSON after all (a result that was cut short): read as text
    }
  }
  return text
    .split(/(\n[ \t]*\n)/)
    .map((piece) => {
      if (!piece.trim()) return piece
      const seen = gate.reveal(piece, o)
      add(t, seen)
      return typeof seen.value === 'string' ? seen.value : noteOf(seen.value as Withheld)
    })
    .join('')
}

/** Line by line, for a list with one entry a line (the tickets). */
export const screenLines = (text: string, o: gate.GateOptions, t: Tally = tally()): string =>
  text
    .split('\n')
    .map((line) => (line.trim() ? screenText(line, o, t) : line))
    .join('\n')

export interface FeedOptions {
  /** How long to wait for what has no rating yet (the answer to the tool call just made, as a rule). */
  ms?: number
  /** The answer to this tool call is the app's own text (a tool's description), and is sent as it is. */
  plain?: (callId: string) => boolean
}

function pass(messages: ChatMessage[], o: gate.GateOptions, f: FeedOptions): { messages: ChatMessage[]; t: Tally } {
  const t = tally()
  const out = messages.map((m): ChatMessage => {
    if (m.role === 'assistant') return m
    if (m.role === 'tool') return f.plain?.(m.tool_call_id) ? m : { ...m, content: screenText(m.content, o, t) }
    if (typeof m.content === 'string') return { ...m, content: screenText(m.content, o, t) }
    const parts = m.content.map((part): ChatPart => {
      if (part.type === 'text') return { type: 'text', text: screenText(part.text, o, t) }
      const data = /^data:[^;,]+;base64,(.+)$/s.exec(part.image_url.url)
      // a picture that is not carried in the message itself cannot be looked up, and is not sent
      const bytes = data ? Buffer.from(data[1], 'base64') : undefined
      const rating = bytes ? ratings.fileRating(bytes)?.r : undefined
      if (rating === 'public') return part
      if (rating === 'private') t.withheld.private++
      else {
        t.withheld.unrated++
        if (bytes) t.pictures.push(bytes)
      }
      return { type: 'text', text: `[a picture, withheld by the screen: ${why(rating === 'private' ? 'private' : 'unrated')}]` }
    })
    return { ...m, content: parts }
  })
  return { messages: out, t }
}

/** The conversation as a moderated model is sent it. */
export async function screenFeed(messages: ChatMessage[], o: gate.GateOptions, f: FeedOptions = {}): Promise<{ messages: ChatMessage[]; withheld: ScreenCount }> {
  const ms = f.ms ?? 20_000
  let r = pass(messages, o, f)
  if (ms > 0 && (r.t.unrated.length || r.t.pictures.length)) {
    let timer: NodeJS.Timeout | undefined
    const pictures = Promise.race([Promise.all(r.t.pictures.map((p) => ratings.ratePicture(p))), new Promise((done) => (timer = setTimeout(done, ms)))])
    await Promise.all([ratings.settle([...new Set(r.t.unrated)], ms), pictures])
    clearTimeout(timer)
    r = pass(messages, o, f)
  }
  ratings.want(r.t.unrated)
  return { messages: r.messages, withheld: r.t.withheld }
}

/** The parts of the instructions that come from the owner's library (the brief, the notes, the tickets), screened and waited for likewise. */
export async function screenParts(parts: { text: string; lines?: boolean }[], o: gate.GateOptions, ms = 20_000): Promise<string[]> {
  const run = (): { out: string[]; t: Tally } => {
    const t = tally()
    return { out: parts.map((p) => (p.lines ? screenLines(p.text, o, t) : screenText(p.text, o, t))), t }
  }
  let r = run()
  if (ms > 0 && r.t.unrated.length) {
    await ratings.settle([...new Set(r.t.unrated)], ms)
    r = run()
  }
  ratings.want(r.t.unrated)
  return r.out
}
