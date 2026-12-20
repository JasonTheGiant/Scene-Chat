import { AsyncLocalStorage } from 'node:async_hooks'
import type { ModelCalls, Swipe, TurnStep } from '../shared/types'

/**
 * What each text model call of a turn was given and what it cost, kept with the turn (Swipe.calls).
 *
 * The pipeline says whose turn it is working on (turn) and which step a call belongs to (step);
 * openrouter.ts reports every call it makes (note). A call made outside a turn, or without a step
 * (the lab trying a wording on a turn, a character being written), is not recorded.
 *
 * The count of a call's text has three parts, in characters: what the lab can edit (the rule blocks,
 * the questions about tags, the texts of rulesets: added up by count while the messages are built),
 * the rest of the instructions (written into the code), and everything that is not an instruction
 * (the card, the scene, the story so far, the brief). The tokens and the price are the service's own.
 */

interface Tally {
  /** Characters of lab-edited wording rendered since the last call. */
  pending: number
  /** The same for messages that were already sent once (a call that is made again with them). */
  sent: WeakMap<object, number>
}
interface Recording {
  swipe: Swipe
  step?: TurnStep
  tally: Tally
}

const store = new AsyncLocalStorage<Recording>()

/** Runs the making of something for a turn: the model calls made inside, under a step, are kept with it. */
export function turn<T>(swipe: Swipe, run: () => Promise<T>): Promise<T> {
  const now = store.getStore()
  if (now?.swipe === swipe) return run()
  return store.run({ swipe, tally: { pending: 0, sent: new WeakMap() } }, run)
}

/** Names the step the calls made inside belong to. Outside a turn it only runs what it is given. */
export function step<T>(name: TurnStep, run: () => Promise<T>): Promise<T> {
  const now = store.getStore()
  if (!now) return run()
  // a tally of its own: two steps of a turn can be at work at once
  return store.run({ swipe: now.swipe, step: name, tally: now.step === name ? now.tally : { pending: 0, sent: new WeakMap() } }, run)
}

/** What is kept of these steps' earlier calls goes: what they made is being made anew, or is no longer the turn's. */
export function forget(swipe: Swipe, ...steps: TurnStep[]): void {
  if (!swipe.calls) return
  const left = swipe.calls.filter((c) => !steps.includes(c.step))
  swipe.calls = left.length ? left : undefined
}

/** The same for the turn being made, said where a step starts over. Outside a turn (the lab trying a wording) it does nothing. */
export function begin(...steps: TurnStep[]): void {
  const now = store.getStore()
  if (now) forget(now.swipe, ...steps)
}

/** Wording the lab can edit, on its way into a call's instructions: counted for the call that follows. */
export function count<T extends string>(text: T): T {
  add(text.length)
  return text
}

/** The same by length (negative to take back what was counted and then left out). */
export function add(characters: number): void {
  const now = store.getStore()
  if (now) now.tally.pending += characters
}

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((p) => (p && typeof p === 'object' && (p as { type?: string }).type === 'text' ? String((p as { text?: unknown }).text ?? '') : '')).join('')
      : ''

/** What a service says a call used (the OpenAI shape; OpenRouter adds what it charged, in dollars). */
export interface Usage {
  prompt_tokens?: number
  completion_tokens?: number
  cost?: number
  /** Of the prompt tokens, the ones the service had read before and charges less for. Not every service says. */
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } | null
  /** Of the tokens written, the ones the model spent thinking. Not every service says. */
  completion_tokens_details?: { reasoning_tokens?: number } | null
}

/**
 * Whoever wants to know what the model calls made inside a piece of work used, whichever part of the
 * app makes them: the lab adds up what a tool spent on other models this way (lab/session.ts).
 */
type Meter = (model: string, usage: Usage | undefined) => void
const meters = new AsyncLocalStorage<Meter>()

/**
 * Runs something and reports every model call made inside it to meter. Meters nest: a call made
 * inside is reported to every meter around it as well (a lab trial counts each of its stages, and
 * the lab turn it runs in counts the whole tool call).
 */
export function metered<T>(meter: Meter, run: () => Promise<T>): Promise<T> {
  const outer = meters.getStore()
  return meters.run(
    outer
      ? (model, usage) => {
          meter(model, usage)
          outer(model, usage)
        }
      : meter,
    run
  )
}

/**
 * Runs something that is nobody's call: not the turn's it happens beside, and not the work that is being metered.
 * The screen rates what a turn made in the background (ratings.ts), and those calls are its own.
 */
export function outside<T>(run: () => Promise<T>): Promise<T> {
  return store.exit(() => meters.exit(run))
}

/** A model call has answered: said to whoever is metering. openrouter.ts calls this for every call it makes. */
export function used(model: string, usage: Usage | undefined): void {
  meters.getStore()?.(model, usage)
}

/** One call to a text model, reported when it has answered. */
export function note(o: { model: string; messages: { role: string; content: unknown }[]; wrote: string; usage?: Usage; ms: number }): void {
  used(o.model, o.usage)
  const now = store.getStore()
  if (!now) return
  // what was counted while these messages were built belongs to them, however often they are sent
  const counted = now.tally.pending > 0 ? now.tally.pending : (now.tally.sent.get(o.messages) ?? 0)
  now.tally.sent.set(o.messages, counted)
  now.tally.pending = 0
  if (!now.step) return
  let instructions = 0
  let material = 0
  for (const m of o.messages) {
    if (m.role === 'system') instructions += textOf(m.content).length
    else material += textOf(m.content).length
  }
  const rules = Math.max(0, Math.min(counted, instructions))
  const num = (n: unknown): number | undefined => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined)
  const plus = (a: number | undefined, b: number | undefined): number | undefined => (a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0))
  const before = now.swipe.calls?.find((c) => c.step === now.step)
  const next: ModelCalls = {
    step: now.step,
    model: o.model,
    at: Date.now(),
    ms: (before?.ms ?? 0) + Math.max(0, Math.round(o.ms)),
    calls: (before?.calls ?? 0) + 1,
    promptTokens: plus(before?.promptTokens, num(o.usage?.prompt_tokens)),
    completionTokens: plus(before?.completionTokens, num(o.usage?.completion_tokens)),
    cost: plus(before?.cost, num(o.usage?.cost)),
    fixed: instructions - rules,
    rules,
    material,
    wrote: o.wrote.length,
    // of the last call alone: what the parts above are shares of
    lastPromptTokens: num(o.usage?.prompt_tokens),
    lastCompletionTokens: num(o.usage?.completion_tokens)
  }
  now.swipe.calls = [...(now.swipe.calls ?? []).filter((c) => c.step !== now.step), next]
}
