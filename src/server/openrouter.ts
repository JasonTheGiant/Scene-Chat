import type { LabOffer } from '../shared/offers'
import { COMFY_PREFIX, isComfyModel, type ORModel, type Thinking } from '../shared/types'
import * as balances from './balances'
import * as calls from './calls'
import * as comfy from './comfy'
import * as ledger from './ledger'
import * as local from './local'
import { getKey, getSettings } from './store'

/**
 * The text models: every call the app makes to a language model goes through here. A model id names
 * where it runs: an OpenRouter id ("vendor/model"), or "local:<name>" for a model of the owner's own
 * server (local.ts). Both speak the OpenAI chat API, so the calls are the same and only the address,
 * the key and a few allowances differ (see target).
 *
 * A third kind runs inside ComfyUI: "comfy:<text encoder file>", the image model's own text encoder
 * used as a language model (viaComfy). It is no chat API at all: one graph per call, the answer in
 * one piece, no tools, no schema. The four calls below take it all the same, each as far as it can.
 */

// SCENECHAT_OPENROUTER_BASE lets you point at a proxy or a local mock.
const BASE = process.env.SCENECHAT_OPENROUTER_BASE || 'https://openrouter.ai/api/v1'

export interface ORMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

/** A message that shows the model a picture beside its text (a model that takes images: supportsImages). */
export interface ORPictureMessage {
  role: 'user'
  content: ChatPart[]
}

interface CallOptions {
  model: string
  messages: (ORMessage | ORPictureMessage)[]
  temperature?: number
  maxTokens?: number
  signal?: AbortSignal
  responseFormat?: unknown
  /** The job's thinking choice (Settings: directorThinking, …); absent = the model's default. */
  thinking?: Thinking
  /**
   * maxTokens is the length the owner set for the answer itself (the writer's reply: writerMaxTokens), not
   * a guard: no room to think is added on top, and an answer it cuts short is kept as it is (it can be
   * continued). Only an answer that never began, because the thinking used the limit up, is asked again.
   */
  limitIsLength?: boolean
}

/** Where OpenRouter is reached (or what stands in for it), for the calls that are not chat calls (decisions.ts). */
export const OPENROUTER_BASE = BASE

export async function headers(): Promise<Record<string, string>> {
  const key = await getKey('openrouter')
  if (!key) throw new Error('OpenRouter API key is not set (Settings → Accounts & connections).')
  return {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    'X-Title': 'Scene Chat'
  }
}

/** Where a model's requests go, and under which name the server there knows it. */
interface Target {
  url: string
  headers: Record<string, string>
  model: string
  local: boolean
}
async function target(model: string): Promise<Target> {
  // the app ships with no text model: an empty one is a model not chosen yet, said in plain words rather than OpenRouter's "no model"
  if (!model.trim()) throw new Error('No text model is chosen for this yet: pick the writer and the director in Settings → Story models.')
  if (!local.isLocal(model)) return { url: BASE, headers: await headers(), model, local: false }
  return { ...(await local.endpoint()), model: local.localName(model), local: true }
}

/**
 * Sends one chat request. For a local model: ComfyUI makes room on the graphics card first
 * (local.use), a server that is not running is said in plain words, and a server that refuses a JSON
 * schema is asked again without it (the callers parse leniently anyway).
 */
async function post(t: Target, body: Record<string, unknown>, signal: AbortSignal): Promise<Response> {
  const send = (b: Record<string, unknown>): Promise<Response> => fetch(`${t.url}/chat/completions`, { method: 'POST', headers: t.headers, body: JSON.stringify(b), signal })
  // a model that cannot be told to think or not to (one that always reasons, a server that knows none
  // of the fields) is asked again without it: the answer matters more than the choice
  const thinkless = without(body, THINKING_KEYS)
  const sendAny = async (b: Record<string, unknown>): Promise<Response> => {
    const res = await send(b)
    if (res.status !== 400 || thinkless === b) return res
    const said = await res.text().catch(() => '')
    console.warn(`[thinking] ${t.model} refused the thinking choice, asked again without it: ${said.replace(/\s+/g, ' ').slice(0, 200)}`)
    return send(without(b, THINKING_KEYS))
  }
  if (!t.local) return sendAny(body)
  try {
    const res = await sendAny(body)
    // the same for a server that does not know the request for a count of tokens
    if (res.status === 400 && (body.response_format || body.stream_options)) {
      const { response_format: _dropped, stream_options: _unasked, ...plain } = without(body, THINKING_KEYS)
      return await send(plain)
    }
    return res
  } catch (e) {
    if (signal.aborted) throw e
    throw await local.unreachable()
  }
}

/** The request's fields that say whether to think (thinkingFields). */
const THINKING_KEYS = ['reasoning', 'reasoning_effort', 'think', 'chat_template_kwargs']

/** body without those keys; body itself when it has none of them. */
function without(body: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  if (!keys.some((k) => k in body)) return body
  return Object.fromEntries(Object.entries(body).filter(([k]) => !keys.includes(k)))
}

/**
 * How a job's thinking choice is asked for. OpenRouter has one field for every model: reasoning, with
 * effort "none" for off. Local servers each read their own, and ignore the ones they do not know, so
 * all are sent: reasoning_effort (Ollama's OpenAI API, LM Studio), think (Ollama's own word) and the
 * chat template's enable_thinking (llama.cpp, vLLM, for Qwen-style templates).
 */
function thinkingFields(t: Target, thinking: Thinking | undefined): Record<string, unknown> {
  if (!thinking || thinking === 'default') return {}
  const on = thinking === 'on'
  if (!t.local) return { reasoning: on ? { enabled: true } : { effort: 'none' } }
  return { reasoning_effort: on ? 'medium' : 'none', think: on, chat_template_kwargs: { enable_thinking: on } }
}

// ---------- a model inside ComfyUI ----------

type AnyMessage = { role: string; content: unknown }

/** The text of a message, and the pictures in it (data: URLs, as the lab attaches them). */
function partsOf(m: AnyMessage): { text: string; images: Buffer[] } {
  if (typeof m.content === 'string') return { text: m.content, images: [] }
  if (!Array.isArray(m.content)) return { text: '', images: [] }
  const parts = m.content as ChatPart[]
  return {
    text: parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n'),
    images: parts.flatMap((p) => {
      const data = p.type === 'image_url' ? /^data:[^;]+;base64,(.*)$/s.exec(p.image_url.url)?.[1] : undefined
      return data ? [Buffer.from(data, 'base64')] : []
    })
  }
}

/**
 * A conversation as the text node takes it: one system prompt and one prompt. The app's own calls
 * are that already (instructions, then one message with the material). A conversation of several
 * turns (the writer's) is written out as a transcript, with a line saying whose turn it is.
 */
function forNode(messages: AnyMessage[]): { system: string; prompt: string; images: Buffer[] } {
  const lead = messages[0]?.role === 'system' ? partsOf(messages[0]).text : ''
  const rest = messages.slice(lead ? 1 : 0).filter((m) => m.role !== 'tool')
  const images = rest.flatMap((m) => partsOf(m).images)
  if (rest.length === 1 && rest[0].role === 'user') return { system: lead, prompt: partsOf(rest[0]).text, images }
  const lines = rest.map((m) => {
    const text = partsOf(m).text.trim()
    return m.role === 'system' ? `[Instruction]\n${text}` : `${m.role === 'user' ? 'User' : 'Assistant'}:\n${text}`
  })
  return { system: lead, prompt: `${lines.join('\n\n')}\n\nWrite the Assistant's next message, and only that: no "Assistant:" label, nothing on the User's behalf.`, images }
}

/** One call to a text encoder in ComfyUI: the whole answer when it is finished. */
async function viaComfy(o: { model: string; messages: AnyMessage[]; temperature?: number; maxTokens?: number; signal?: AbortSignal; thinking?: Thinking }): Promise<{ text: string; thinking: string }> {
  const settings = await getSettings()
  const clip = o.model.slice(COMFY_PREFIX.length)
  if (!comfy.textEncoders(settings).includes(clip))
    throw new Error(`"${clip}" is not a text encoder ComfyUI can write with here (it has ${comfy.textEncoders(settings).join(', ') || 'none'}: the text encoder set in Settings → Pictures). Pick another model in Settings → Accounts & connections.`)
  const { system, prompt, images } = forNode(o.messages)
  const out = await comfy.generateText(settings, { clip, system, prompt, images, maxTokens: o.maxTokens, temperature: o.temperature ?? 0.7, thinking: o.thinking === 'on' }, o.signal)
  // the node keeps reasoning apart when it is asked to reason; a model that reasons unasked may still put it in the text
  const split = splitThinking(out.text)
  if (!split.text) throw new Error(`${clip} wrote nothing in ComfyUI. Its answer may have been cut off by the length limit, or the instructions are longer than it can read.`)
  return { text: split.text, thinking: out.thinking || split.thinking }
}

const NO_TOOLS_IN_COMFY =
  'A text encoder in ComfyUI cannot call tools, so it cannot run the lab (the orchestrator works through tool calls). Pick an OpenRouter model, or a local one that calls tools, in the lab settings.'

/** Runs a call to a model: one to a local model is counted, so the model is not unloaded under it (local.use). */
export const calling = <T>(model: string, call: () => Promise<T>): Promise<T> => {
  // a call to OpenRouter costs credits: what is left of them is read again afterwards (the sidebar)
  if (!local.isLocal(model)) return call().finally(() => balances.spent('openrouter'))
  // a model of this PC was used now (the Models view, the lab's resources)
  ledger.noteText(model)
  return local.use(call)
}

/**
 * A model that reasons before it answers hands the reasoning over in a field of its own (OpenRouter,
 * Ollama: reasoning; llama.cpp, LM Studio, vLLM: reasoning_content), or, on a server that does not
 * separate it, at the start of the text inside <think> tags. This takes the second form apart, so the
 * answer never has the reasoning in it. An unclosed tag means it is still reasoning: no answer yet.
 */
export function splitThinking(raw: string): { text: string; thinking: string } {
  const open = /^\s*<(think|thinking|reasoning)>/i.exec(raw)
  if (!open) return { text: raw, thinking: '' }
  const close = raw.toLowerCase().indexOf(`</${open[1].toLowerCase()}>`, open[0].length)
  if (close < 0) return { text: '', thinking: raw.slice(open[0].length).trim() }
  return { text: raw.slice(close + open[1].length + 3).replace(/^\s+/, ''), thinking: raw.slice(open[0].length, close).trim() }
}

interface ORError {
  code?: number
  message?: string
  metadata?: { raw?: string; reasons?: string[]; flagged_input?: string; provider_name?: string; model_slug?: string }
}

/** Provider-side moderation rejects a request before the model sees it; say so plainly. */
function describeError(status: number, err: ORError | undefined, model?: string): Error {
  const md = err?.metadata
  if (md?.reasons?.length || md?.flagged_input || status === 403) {
    const who = md?.provider_name ?? 'The provider'
    const why = md?.reasons?.length ? ` (flagged: ${md.reasons.join(', ')})` : ''
    return new Error(
      `${who} moderation blocked this request for ${md?.model_slug ?? model ?? 'this model'}${why}. ` +
        'This filter is on the provider side, not in Scene Chat — choose an unmoderated model in Settings → Accounts & connections.'
    )
  }
  let detail = err?.message ?? ''
  if (md?.raw) detail += ` (${String(md.raw).slice(0, 300)})`
  return new Error(`OpenRouter ${status}: ${detail}`)
}

export async function failure(res: Response, model?: string): Promise<Error> {
  if (model && local.isLocal(model)) {
    // a local server's own words (a model that is not there, a prompt longer than its context)
    const said = await res.text().catch(() => '')
    let detail = said
    try {
      const j = JSON.parse(said) as { error?: { message?: string } | string }
      detail = typeof j.error === 'string' ? j.error : (j.error?.message ?? said)
    } catch {
      /* not JSON: as it came */
    }
    return new Error(`The local model server answered ${res.status} for ${local.localName(model)}: ${detail.replace(/\s+/g, ' ').slice(0, 400) || res.statusText}`)
  }
  try {
    const body = (await res.json()) as { error?: ORError }
    return describeError(res.status, body.error, model)
  } catch {
    return new Error(`OpenRouter ${res.status}: ${res.statusText}`)
  }
}

function filtered(model: string): Error {
  return new Error(
    `The provider's content filter stopped ${model}'s output (finish_reason: content_filter). ` +
      'This filter is on the provider side, not in Scene Chat — choose an unmoderated model in Settings → Accounts & connections.'
  )
}

function body(o: CallOptions, t: Target, stream: boolean): Record<string, unknown> {
  return {
    model: t.model,
    messages: o.messages,
    temperature: o.temperature,
    max_tokens: o.maxTokens,
    stream,
    ...(o.responseFormat ? { response_format: o.responseFormat } : {}),
    ...thinkingFields(t, o.thinking),
    // what the call used, for the turn's own account of its calls (calls.ts): OpenRouter says it with
    // what it charged, a local server says the tokens of a stream only when asked
    ...(t.local ? (stream ? { stream_options: { include_usage: true } } : {}) : { usage: { include: true } })
  }
}

/**
 * A non-streamed call that has produced nothing after this long is treated as hung. A local model
 * gets far longer: it may have to be loaded first, and reads a long prompt at the speed of the PC.
 */
const completeTimeout = (model: string): number => (local.isLocal(model) ? 900_000 : 180_000)
/** No bytes for this long while a reply streams = the connection is dead. (A local server sends nothing while it loads the model.) */
const streamIdle = (model: string): number => (local.isLocal(model) ? 600_000 : 120_000)

export function complete(o: CallOptions): Promise<string> {
  const began = Date.now()
  if (isComfyModel(o.model))
    return viaComfy(o).then((r) => {
      calls.note({ model: o.model, messages: o.messages, wrote: r.text, ms: Date.now() - began })
      return r.text
    })
  return roomToThink(o, completeOnce).then((a) => a.text)
}

/** One non-streamed call as it was asked (complete). */
function completeOnce(o: CallOptions): Promise<Answer> {
  const began = Date.now()
  return calling(o.model, async () => {
    const limit = completeTimeout(o.model)
    const timeout = AbortSignal.timeout(limit)
    interface Reply {
      choices?: { message?: { content?: string; refusal?: string; reasoning?: string | null; reasoning_content?: string | null }; finish_reason?: string }[]
      usage?: calls.Usage
      error?: ORError
    }
    let data: Reply
    try {
      const t = await target(o.model)
      const res = await post(t, body(o, t, false), o.signal ? AbortSignal.any([o.signal, timeout]) : timeout)
      if (!res.ok) throw await failure(res, o.model)
      data = (await res.json()) as Reply
    } catch (e) {
      if (timeout.aborted && !o.signal?.aborted)
        throw new Error(`${o.model} did not answer within ${limit / 60_000} minutes. Try again, or pick another model in Settings → Accounts & connections.`)
      throw e
    }
    if (data.error) throw describeError(data.error.code ?? 500, data.error, o.model)
    const choice = data.choices?.[0]
    const split = splitThinking(choice?.message?.content ?? '')
    const text = split.text
    if (!text && choice?.finish_reason === 'content_filter') throw filtered(o.model)
    if (!text && choice?.message?.refusal) throw new Error(`${o.model} refused: ${choice.message.refusal}`)
    calls.note({ model: o.model, messages: o.messages, wrote: text, usage: data.usage, ms: Date.now() - began })
    const reasoned = !!(choice?.message?.reasoning || choice?.message?.reasoning_content || split.thinking || data.usage?.completion_tokens_details?.reasoning_tokens)
    return { text, cutOff: choice?.finish_reason === 'length', reasoned, maxTokens: o.maxTokens }
  })
}

/** What one attempt at a call came to: its text, whether the length limit cut it off, and whether the model thought first. */
interface Answer {
  text: string
  cutOff: boolean
  reasoned: boolean
  /** The length limit it was given. */
  maxTokens?: number
}

/**
 * Room for thinking on top of a call's own length limit. A call's limit is sized for its answer; a model
 * that thinks first spends its thinking out of the same limit, and one whose thinking is not asked off
 * (the "default" choice) thinks on its own: a limit of 500 for a video prompt was all used up thinking,
 * and the call came back with no answer at all.
 */
const THINKING_ROOM = 4000

/** The length limit a call is sent with: its own, and room to think for a model that can think and is not told not to. */
async function limitWithThinking(o: CallOptions): Promise<number | undefined> {
  if (o.maxTokens === undefined || o.thinking === 'off' || o.limitIsLength) return o.maxTokens
  return (await mayThink(o.model)) ? o.maxTokens + THINKING_ROOM : o.maxTokens
}

/**
 * A call with room to think (limitWithThinking). Should the limit still be reached while the model was
 * thinking, so that its answer is cut short or missing, it is asked once more with thinking off: the
 * answer matters more than the choice (as in post). An answer that is still missing is said as what
 * happened, never as a model that "returned nothing".
 */
async function roomToThink<A extends Answer>(o: CallOptions, once: (o: CallOptions) => Promise<A>): Promise<A> {
  const first = await once({ ...o, maxTokens: await limitWithThinking(o) })
  if (!first.cutOff || !first.reasoned || (o.limitIsLength && first.text.trim())) return first
  let last = first
  if (o.thinking !== 'off' && !o.signal?.aborted) {
    console.warn(`[thinking] ${o.model} reached its length limit (${first.maxTokens} tokens) while thinking (choice: ${o.thinking ?? 'default'}): asked again with thinking off`)
    last = await once({ ...o, thinking: 'off' })
    if (!last.cutOff || !last.reasoned || (o.limitIsLength && last.text.trim())) return last
  }
  if (last.text.trim()) return last
  throw new Error(
    `${o.model} used its whole length limit thinking and wrote no answer${o.thinking === 'off' ? ', although its thinking is off' : ', also when it was asked again with thinking off'}. ` +
      'Pick another model in Settings → Story models.'
  )
}

/** Whether a model can think before it answers (OpenRouter says so per model). Not known of a local model: no room is added, and roomToThink still catches it. */
export async function mayThink(model: string): Promise<boolean> {
  if (local.isLocal(model) || isComfyModel(model)) return false
  try {
    return (await listOpenRouter()).find((m) => m.id === model)?.reasons ?? false
  } catch {
    return false
  }
}

/**
 * Streams a completion, calling onText with the full text so far (and onReasoning with what a model
 * that reasons has thought so far). Resolves with the final text, that reasoning, and whether the
 * model was cut off by the token limit (finish_reason "length") rather than finishing.
 */
export function stream(o: CallOptions, onText: (full: string) => void, onReasoning?: (full: string) => void): Promise<{ text: string; truncated: boolean; thinking: string }> {
  const began = Date.now()
  // nothing arrives until ComfyUI has finished: the callbacks get it all at once
  if (isComfyModel(o.model))
    return viaComfy(o).then((r) => {
      if (r.thinking) onReasoning?.(r.thinking)
      onText(r.text)
      calls.note({ model: o.model, messages: o.messages, wrote: r.text, ms: Date.now() - began })
      return { text: r.text, truncated: false, thinking: r.thinking }
    })
  // a second attempt (roomToThink) is read along from nothing: what the first one wrote and thought is gone
  let tries = 0
  const attempt = (call: CallOptions): Promise<Answer & { thinking: string }> => {
    if (tries++) {
      onReasoning?.('')
      onText('')
    }
    return streamOnce(call, onText, onReasoning)
  }
  return roomToThink(o, attempt).then((a) => ({ text: a.text, truncated: a.cutOff, thinking: a.thinking }))
}

/** One streamed call as it was asked (stream). A second attempt starts its text and its reasoning from nothing. */
function streamOnce(o: CallOptions, onText: (full: string) => void, onReasoning?: (full: string) => void): Promise<Answer & { thinking: string }> {
  const began = Date.now()
  return calling(o.model, async () => {
    const idle = new AbortController()
    const limit = streamIdle(o.model)
    let timer: ReturnType<typeof setTimeout> | undefined
    const alive = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => idle.abort(), limit)
    }
    alive()
    try {
      const t = await target(o.model)
      const res = await post(t, body(o, t, true), o.signal ? AbortSignal.any([o.signal, idle.signal]) : idle.signal)
      if (!res.ok || !res.body) throw await failure(res, o.model)

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      let raw = ''
      let reasoning = ''
      let full = ''
      let thinking = ''
      let truncated = false
      // the count of tokens comes in a piece of its own, after the last of the text
      let usage: calls.Usage | undefined
      const done = (): Answer & { thinking: string } => {
        calls.note({ model: o.model, messages: o.messages, wrote: full, usage, ms: Date.now() - began })
        const reasoned = !!(thinking || usage?.completion_tokens_details?.reasoning_tokens)
        return { text: full, cutOff: truncated, reasoned, maxTokens: o.maxTokens, thinking }
      }
      for (;;) {
        const { done: ended, value } = await reader.read()
        if (ended) break
        alive()
        buf += decoder.decode(value, { stream: true })
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!line.startsWith('data:')) continue // SSE comments like ": OPENROUTER PROCESSING"
          const payload = line.slice(5).trim()
          if (payload === '[DONE]') return done()
          try {
            const evt = JSON.parse(payload) as {
              choices?: { delta?: { content?: string | null; reasoning?: string | null; reasoning_content?: string | null }; finish_reason?: string }[]
              usage?: calls.Usage | null
              error?: ORError
            }
            if (evt.error) throw describeError(evt.error.code ?? 500, evt.error, o.model)
            if (evt.usage) usage = evt.usage
            if (evt.choices?.[0]?.finish_reason === 'content_filter' && !full.trim()) throw filtered(o.model)
            if (evt.choices?.[0]?.finish_reason) truncated = evt.choices[0].finish_reason === 'length'
            const d = evt.choices?.[0]?.delta
            const thought = d?.reasoning ?? d?.reasoning_content
            if (thought) reasoning += thought
            if (d?.content) raw += d.content
            if (!thought && !d?.content) continue
            const split = splitThinking(raw)
            const nowThinking = reasoning || split.thinking
            if (nowThinking !== thinking) onReasoning?.((thinking = nowThinking))
            if (split.text !== full) onText((full = split.text))
          } catch (e) {
            if (!(e instanceof SyntaxError)) throw e
          }
        }
      }
      return done()
    } catch (e) {
      if (idle.signal.aborted && !o.signal?.aborted) throw new Error(`${o.model} stopped sending for ${limit / 60_000} minutes. Try again, or pick another model in Settings → Accounts & connections.`)
      throw e
    } finally {
      clearTimeout(timer)
    }
  })
}

// ---------- tool calling and image input (the lab's orchestrator; see src/lab) ----------

export type ChatPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
export interface ToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}
export type ChatMessage =
  | { role: 'system' | 'user'; content: string | ChatPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }
export interface ToolSpec {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

/** The tools of a request. "auto" is what a server does anyway, and not every local server knows the word. */
const toolsOf = (t: Target, tools: ToolSpec[] | undefined): Record<string, unknown> => (tools?.length ? { tools, ...(t.local ? {} : { tool_choice: 'auto' }) } : {})

/** One non-streamed turn that may answer with tool calls instead of (or as well as) text. */
export function chat(o: {
  model: string
  messages: ChatMessage[]
  tools?: ToolSpec[]
  temperature?: number
  maxTokens?: number
  signal?: AbortSignal
}): Promise<{ content: string; toolCalls: ToolCall[]; finishReason?: string }> {
  if (isComfyModel(o.model)) {
    if (o.tools?.length) return Promise.reject(new Error(NO_TOOLS_IN_COMFY))
    return viaComfy(o).then((r) => ({ content: r.text, toolCalls: [], finishReason: 'stop' }))
  }
  return calling(o.model, async () => {
    const limit = completeTimeout(o.model)
    const timeout = AbortSignal.timeout(limit)
    interface Reply {
      choices?: { message?: { content?: string | null; refusal?: string; tool_calls?: ToolCall[] }; finish_reason?: string }[]
      usage?: calls.Usage
      error?: ORError
    }
    let data: Reply
    try {
      const t = await target(o.model)
      const res = await post(
        t,
        { model: t.model, messages: o.messages, temperature: o.temperature, max_tokens: o.maxTokens, ...toolsOf(t, o.tools), ...(t.local ? {} : { usage: { include: true } }) },
        o.signal ? AbortSignal.any([o.signal, timeout]) : timeout
      )
      if (!res.ok) throw await failure(res, o.model)
      data = (await res.json()) as Reply
    } catch (e) {
      if (timeout.aborted && !o.signal?.aborted) throw new Error(`${o.model} did not answer within ${limit / 60_000} minutes.`)
      throw e
    }
    if (data.error) throw describeError(data.error.code ?? 500, data.error, o.model)
    calls.used(o.model, data.usage)
    const choice = data.choices?.[0]
    const content = splitThinking(choice?.message?.content ?? '').text
    const toolCalls = choice?.message?.tool_calls ?? []
    if (!content && !toolCalls.length && choice?.finish_reason === 'content_filter') throw filtered(o.model)
    if (!content && !toolCalls.length && choice?.message?.refusal) throw new Error(`${o.model} refused: ${choice.message.refusal}`)
    return { content, toolCalls, finishReason: choice?.finish_reason }
  })
}

/** One result of a web search: the page, and the part of it the search engine picked. */
export interface WebResult {
  title?: string
  url: string
  excerpt?: string
}

/**
 * A web search, run by OpenRouter's web search tool (Exa) inside one call to an OpenRouter model:
 * the model only carries the search, and the results are the search engine's, as OpenRouter returns
 * them beside the answer (url_citation annotations). The owner's account pays for the search (under
 * a cent) and the model's tokens. sites: only pages of these sites.
 */
export function webSearch(o: { model: string; query: string; results: number; sites?: string[]; signal?: AbortSignal }): Promise<{ results: WebResult[]; cost?: number }> {
  if (local.isLocal(o.model) || isComfyModel(o.model)) return Promise.reject(new Error(`A web search runs through OpenRouter, and ${o.model} is not an OpenRouter model.`))
  return calling(o.model, async () => {
    interface Annotation {
      type?: string
      url?: string
      title?: string
      content?: string
      url_citation?: { url?: string; title?: string; content?: string }
    }
    interface Reply {
      choices?: { message?: { content?: string | null; annotations?: Annotation[] } }[]
      usage?: calls.Usage
      error?: ORError
    }
    const timeout = AbortSignal.timeout(120_000)
    const res = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: await headers(),
      signal: o.signal ? AbortSignal.any([o.signal, timeout]) : timeout,
      body: JSON.stringify({
        model: o.model,
        messages: [
          { role: 'system', content: 'You run one web search for the user, with their words as the query, and then list what it found: one line per result with its title and address. Search exactly once. Add nothing of your own.' },
          { role: 'user', content: o.query }
        ],
        tools: [{ type: 'openrouter:web_search', parameters: { engine: 'exa', max_results: o.results, max_total_results: o.results, max_uses: 1, max_characters: 1500, ...(o.sites?.length ? { allowed_domains: o.sites } : {}) } }],
        max_tokens: 1000,
        usage: { include: true }
      })
    })
    if (!res.ok) throw await failure(res, o.model)
    const data = (await res.json()) as Reply
    if (data.error) throw describeError(data.error.code ?? 500, data.error, o.model)
    calls.used(o.model, data.usage)
    const seen = new Set<string>()
    const results: WebResult[] = []
    for (const a of data.choices?.[0]?.message?.annotations ?? []) {
      const c = a.url_citation ?? a
      if (a.type !== 'url_citation' || !c.url || seen.has(c.url)) continue
      seen.add(c.url)
      results.push({ title: c.title?.trim() || undefined, url: c.url, excerpt: c.content?.replace(/\s+/g, ' ').trim().slice(0, 1500) || undefined })
    }
    return { results, cost: data.usage?.cost }
  })
}

/**
 * skipProviders: OpenRouter providers this request is not to be sent to (by name, as OpenRouter writes
 * them), for a model one of whose providers garbles tool calls. Ignored for a local model.
 */
type StreamOptions = {
  model: string
  messages: ChatMessage[]
  tools?: ToolSpec[]
  temperature?: number
  maxTokens?: number
  signal?: AbortSignal
  skipProviders?: string[]
  /**
   * The offers this request may go to, by OpenRouter's name for each (shared/offers.ts), tried in
   * this order and no other: the first is the one wanted, the rest stand in when it fails. Absent:
   * OpenRouter chooses. Ignored for a local model.
   */
  offers?: string[]
  /**
   * A name for the conversation the request belongs to. Where OpenRouter chooses the provider, it
   * keeps requests with one name at one provider, so that the provider's lower price for text it
   * has just read applies; without it OpenRouter goes by the opening of the conversation.
   */
  conversation?: string
}
/**
 * provider: who OpenRouter sent the request to, when it says so (not for a local model).
 * usage: what the call used, as the service counted it (and, from OpenRouter, what it charged).
 * firstMs: how long the first word took (of the answer, its reasoning or a tool call). ms: the whole call.
 */
type StreamReply = { content: string; toolCalls: ToolCall[]; finishReason?: string; provider?: string; usage?: calls.Usage; firstMs?: number; ms?: number }

/** The routing part of a request to OpenRouter: who it may go to. */
function routing(o: StreamOptions): Record<string, unknown> {
  const provider: Record<string, unknown> = {}
  if (o.skipProviders?.length) provider.ignore = o.skipProviders
  if (o.offers?.length) {
    provider.order = o.offers
    provider.allow_fallbacks = false
  }
  return { ...(Object.keys(provider).length ? { provider } : {}), ...(o.conversation ? { session_id: o.conversation.slice(0, 256) } : {}) }
}

/**
 * chat(), streamed: onText and onReasoning get everything written so far, tool calls are assembled
 * from their fragments. Aborting the signal rejects; what had arrived by then went to the callbacks.
 */
export function chatStream(
  o: StreamOptions,
  onText: (full: string) => void,
  onReasoning?: (full: string) => void
): Promise<StreamReply> {
  if (isComfyModel(o.model)) {
    if (o.tools?.length) return Promise.reject(new Error(NO_TOOLS_IN_COMFY))
    return viaComfy(o).then((r) => {
      if (r.thinking) onReasoning?.(r.thinking)
      onText(r.text)
      return { content: r.text, toolCalls: [], finishReason: 'stop' }
    })
  }
  return calling(o.model, () => chatStreamCall(o, onText, onReasoning))
}

async function chatStreamCall(
  o: StreamOptions,
  onText: (full: string) => void,
  onReasoning?: (full: string) => void
): Promise<StreamReply> {
  const idle = new AbortController()
  const STREAM_IDLE_MS = streamIdle(o.model)
  let timer: ReturnType<typeof setTimeout> | undefined
  const alive = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => idle.abort(), STREAM_IDLE_MS)
  }
  alive()
  try {
    const t = await target(o.model)
    const began = Date.now()
    let firstAt: number | undefined
    const res = await post(
      t,
      {
        model: t.model,
        messages: o.messages,
        temperature: o.temperature,
        max_tokens: o.maxTokens,
        stream: true,
        ...toolsOf(t, o.tools),
        ...(t.local ? {} : routing(o)),
        // what the call used comes with the last piece of the stream, when asked for (as in body())
        ...(t.local ? { stream_options: { include_usage: true } } : { usage: { include: true } })
      },
      o.signal ? AbortSignal.any([o.signal, idle.signal]) : idle.signal
    )
    if (!res.ok || !res.body) throw await failure(res, o.model)

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    const building = new Map<number, ToolCall>()
    let buf = ''
    let raw = ''
    let content = ''
    let reasoning = ''
    let thinking = ''
    let finishReason: string | undefined
    let provider: string | undefined
    let usage: calls.Usage | undefined
    read: for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      alive()
      buf += decoder.decode(value, { stream: true })
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (payload === '[DONE]') break read
        let evt: {
          choices?: {
            delta?: { content?: string | null; reasoning?: string | null; reasoning_content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] }
            finish_reason?: string | null
          }[]
          error?: ORError
          provider?: string
          usage?: calls.Usage | null
        }
        try {
          evt = JSON.parse(payload)
        } catch {
          continue
        }
        if (evt.error) throw describeError(evt.error.code ?? 500, evt.error, o.model)
        if (typeof evt.provider === 'string' && evt.provider) provider = evt.provider
        if (evt.usage) usage = evt.usage
        const choice = evt.choices?.[0]
        if (choice?.finish_reason) finishReason = choice.finish_reason
        const d = choice?.delta
        if (!d) continue
        const thought = d.reasoning ?? d.reasoning_content
        if (firstAt === undefined && (thought || d.content || d.tool_calls?.length)) firstAt = Date.now()
        if (thought) reasoning += thought
        if (d.content) raw += d.content
        if (thought || d.content) {
          // reasoning that comes inside the text (<think>…</think>) is taken out of it
          const split = splitThinking(raw)
          const nowThinking = reasoning || split.thinking
          if (nowThinking !== thinking) onReasoning?.((thinking = nowThinking))
          if (split.text !== content) onText((content = split.text))
        }
        for (const t of d.tool_calls ?? []) {
          const i = t.index ?? 0
          const call = building.get(i) ?? { id: '', type: 'function' as const, function: { name: '', arguments: '' } }
          if (t.id) call.id = t.id
          if (t.function?.name) call.function.name += t.function.name
          if (t.function?.arguments) call.function.arguments += t.function.arguments
          building.set(i, call)
        }
      }
    }
    const toolCalls = [...building.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([i, c]) => ({ ...c, id: c.id || `call_${Date.now().toString(36)}_${i}`, function: { name: c.function.name, arguments: c.function.arguments || '{}' } }))
      .filter((c) => c.function.name)
    calls.used(o.model, usage)
    if (!content && !toolCalls.length && finishReason === 'content_filter') throw filtered(o.model)
    return { content, toolCalls, finishReason, provider: t.local ? undefined : provider, usage, firstMs: firstAt === undefined ? undefined : firstAt - began, ms: Date.now() - began }
  } catch (e) {
    if (idle.signal.aborted && !o.signal?.aborted) throw new Error(`${o.model} stopped sending for ${STREAM_IDLE_MS / 60_000} minutes. Send a message to continue.`)
    throw e
  } finally {
    clearTimeout(timer)
  }
}

const offerCache = new Map<string, { at: number; offers: LabOffer[] }>()
/** How long a list of offers is used before it is read again: their prices change rarely, their speed and state by the minute. */
const OFFERS_FOR = 3 * 60_000

/**
 * Who serves an OpenRouter model now, at what price, how exactly and how fast (shared/offers.ts).
 * Nothing for a model that does not run at OpenRouter. The speeds come only with a key, so the
 * owner's is sent when there is one. fresh: read the list again whatever its age.
 */
export async function listOffers(model: string, fresh = false): Promise<{ at: number; offers: LabOffer[] }> {
  if (local.isLocal(model) || isComfyModel(model) || !model) return { at: Date.now(), offers: [] }
  const hit = offerCache.get(model)
  if (hit && !fresh && Date.now() - hit.at < OFFERS_FOR) return hit
  const key = await getKey('openrouter').catch(() => undefined)
  const res = await fetch(`${BASE}/models/${model.split('/').map(encodeURIComponent).join('/')}/endpoints`, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw await failure(res)
  interface Listed {
    tag?: string
    provider_name?: string
    quantization?: string | null
    service_tier?: string | null
    context_length?: number
    pricing?: { prompt?: string; completion?: string; input_cache_read?: string }
    supported_parameters?: string[]
    supports_implicit_caching?: boolean
    status?: number
    uptime_last_30m?: number | null
    latency_last_30m?: { p50?: number } | null
    throughput_last_30m?: { p50?: number } | null
  }
  const data = (await res.json()) as { data?: { endpoints?: Listed[] } }
  const price = (s: string | undefined): number | undefined => (s !== undefined && Number.isFinite(Number(s)) ? Number(s) * 1e6 : undefined)
  const offers = (data.data?.endpoints ?? []).flatMap((e): LabOffer[] => {
    const read = price(e.pricing?.prompt)
    const written = price(e.pricing?.completion)
    if (!e.tag || !e.provider_name || read === undefined || written === undefined) return []
    return [
      {
        tag: e.tag,
        provider: e.provider_name,
        precision: e.quantization && e.quantization !== 'unknown' ? e.quantization : undefined,
        tier: e.service_tier || undefined,
        read,
        // a lower price that applies only to text a request marks for it is not one the app gets
        cached: e.supports_implicit_caching === false ? undefined : price(e.pricing?.input_cache_read),
        written,
        context: e.context_length ?? 0,
        tools: !!e.supported_parameters?.includes('tools'),
        uptime: e.uptime_last_30m ?? undefined,
        status: e.status,
        firstMs: e.latency_last_30m?.p50,
        speed: e.throughput_last_30m?.p50
      }
    ]
  })
  const listed = { at: Date.now(), offers }
  offerCache.set(model, listed)
  return listed
}

let modelCache: { at: number; models: ORModel[] } | undefined

/**
 * Every model that can be picked: those of the local server first (when one is set and answers),
 * then OpenRouter's. With a local server there, OpenRouter being out of reach is not an error.
 */
export async function listModels(): Promise<ORModel[]> {
  const [served, inComfy, theirs] = await Promise.all([local.listModels().catch(() => []), listComfy().catch(() => []), listOpenRouter().then((m) => ({ m }), (e: unknown) => ({ e }))])
  const mine = [...served, ...inComfy]
  if ('e' in theirs) {
    if (mine.length) return mine
    throw theirs.e
  }
  return [...mine, ...theirs.m]
}

let comfyCache: { at: number; models: ORModel[] } | undefined

/** The text encoders ComfyUI can write with, as models: there when ComfyUI is running and has the file. */
async function listComfy(): Promise<ORModel[]> {
  if (comfyCache && Date.now() - comfyCache.at < 20_000) return comfyCache.models
  const settings = await getSettings()
  const has = (await comfy.modelLists(settings).catch(() => undefined))?.clip ?? []
  const models = comfy
    .textEncoders(settings)
    .filter((f) => has.includes(f))
    .map(
      (f): ORModel => ({
        id: COMFY_PREFIX + f,
        name: `ComfyUI text encoder (${f.replace(/\.(safetensors|gguf)$/i, '')})`,
        context: 0,
        promptPrice: 0,
        completionPrice: 0,
        structured: false,
        moderated: false,
        created: 0,
        moderationKnown: true,
        comfy: true,
        tools: false,
        vision: true
      })
    )
  comfyCache = { at: Date.now(), models }
  return models
}

async function listOpenRouter(): Promise<ORModel[]> {
  if (modelCache && Date.now() - modelCache.at < 10 * 60_000) return modelCache.models
  const res = await fetch(`${BASE}/models`)
  if (!res.ok) throw await failure(res)
  const data = (await res.json()) as {
    data: {
      id: string
      name: string
      context_length: number
      pricing: { prompt: string; completion: string }
      supported_parameters?: string[]
      architecture?: { input_modalities?: string[]; output_modalities?: string[] }
      top_provider?: { is_moderated?: boolean }
      created?: number // unix seconds
    }[]
  }
  const models = data.data
    .filter((m) => !m.architecture?.output_modalities || m.architecture.output_modalities.includes('text'))
    .map((m) => ({
      id: m.id,
      name: m.name,
      context: m.context_length,
      promptPrice: Number(m.pricing.prompt) * 1e6,
      completionPrice: Number(m.pricing.completion) * 1e6,
      structured: !!m.supported_parameters?.includes('structured_outputs'),
      reasons: !!m.supported_parameters?.some((p) => p === 'reasoning' || p === 'include_reasoning'),
      moderated: !!m.top_provider?.is_moderated,
      created: (m.created ?? 0) * 1000,
      moderationKnown: true,
      vision: !!m.architecture?.input_modalities?.includes('image')
    }) as ORModel)
    .sort((a, b) => a.id.localeCompare(b.id))
  resolveAliases(models)
  modelCache = { at: Date.now(), models }
  return models
}

/**
 * "~" ids are aliases that point at whichever model is current and have no providers of their own,
 * so OpenRouter's moderation flag on them is meaningless (it reports false). Judge an alias by its
 * likely target instead: the newest concrete model from the same author whose id contains all of
 * the alias's words (~anthropic/claude-sonnet-latest -> anthropic/claude-sonnet-5.5). With no
 * identifiable target, moderation is marked unknown — never assumed absent.
 */
function resolveAliases(models: ORModel[]): void {
  const words = (id: string): string[] => id.split('/')[1]?.split(/[-.:_]/).filter(Boolean) ?? []
  const concrete = models.filter((m) => !m.id.startsWith('~') && !m.id.includes(':'))
  for (const alias of models.filter((m) => m.id.startsWith('~'))) {
    const author = alias.id.slice(1).split('/')[0]
    const need = words(alias.id).filter((w) => w !== 'latest')
    // closest name first (fewest extra words), then newest: ~z-ai/glm-latest -> glm-5.3, not glm-5.3-flashx-legal
    const extra = (m: ORModel): number => words(m.id).filter((w) => !need.includes(w) && !/^\d+$/.test(w)).length
    const target = concrete
      .filter((m) => m.id.startsWith(`${author}/`) && need.every((w) => words(m.id).includes(w)))
      .sort((a, b) => extra(a) - extra(b) || b.created - a.created)[0]
    if (target) {
      alias.aliasOf = target.id
      alias.moderated = target.moderated
    } else {
      alias.moderationKnown = false
      alias.moderated = true // unknown counts as moderated for "hide moderated"
    }
  }
}

/** OpenRouter's use-case categories; the models API returns each one's top models in ranked order. */
export const RANKING_CATEGORIES = [
  'roleplay',
  'programming',
  'marketing',
  'marketing/seo',
  'technology',
  'science',
  'translation',
  'legal',
  'finance',
  'health',
  'trivia',
  'academia'
] as const

const rankingCache = new Map<string, { at: number; ids: string[] }>()

/** Model ids ranked by usage in a category, best first (cached 30 minutes). */
export async function rankings(category: string): Promise<string[]> {
  if (!(RANKING_CATEGORIES as readonly string[]).includes(category)) throw new Error(`Unknown category: ${category}`)
  const hit = rankingCache.get(category)
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.ids
  const res = await fetch(`${BASE}/models?category=${encodeURIComponent(category)}`)
  if (!res.ok) throw await failure(res)
  const ids = ((await res.json()) as { data: { id: string }[] }).data.map((m) => m.id)
  rankingCache.set(category, { at: Date.now(), ids })
  return ids
}

/**
 * Whether a model is known to take pictures. Only what is known counts: a call that shows a picture
 * to a model that cannot see it fails or, worse, answers as if it had. A local server that does not
 * say what its model can do is taken as not able.
 */
export async function supportsImages(model: string): Promise<boolean> {
  try {
    if (isComfyModel(model)) return true
    if (local.isLocal(model)) return (await local.listModels()).find((m) => m.id === model)?.vision === true
    return (await listOpenRouter()).find((m) => m.id === model)?.vision === true
  } catch {
    return false
  }
}

export async function supportsStructured(model: string): Promise<boolean> {
  // a local server is asked with the schema; one that refuses it is asked again without (see post)
  if (local.isLocal(model)) return true
  // the text node in ComfyUI knows no schema: its JSON is read leniently
  if (isComfyModel(model)) return false
  try {
    return (await listOpenRouter()).find((m) => m.id === model)?.structured ?? false
  } catch {
    return false
  }
}
