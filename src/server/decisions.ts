import { crc32, deflateSync } from 'node:zlib'
import { decodePng, mimeOf } from '../lab/png'
import { PICTURE_CHECK_KINDS, PICTURE_CHECK_MODES, type DecisionModelInfo, type DecisionSettings } from '../shared/types'
import * as calls from './calls'
import { calling, failure, headers, OPENROUTER_BASE } from './openrouter'
import { getSettings } from './store'

/**
 * Decision models: every call the app makes to one goes through here.
 *
 * A decision model writes no text. It is shown a state (text, and pictures when it takes them) and
 * asked typed questions about it, and answers each with probabilities: whether something holds
 * (yes or no), which of several options fits, where on an ordered scale the state stands, or where
 * in a picture something is. OpenRouter serves them through one API of its own, the Decisions API,
 * whichever model answers; which model that is, is a setting (Settings.decisions.model), and nothing
 * here names one. What a model takes of a picture (formats, sizes) differs between models, so the
 * sizes are settings too (maxSide, minSide), and a picture outside them is resized for the call.
 *
 * An answer is a probability and never a verdict by itself: the callers decide what a number means
 * (picturecheck.ts for a turn's picture, the lab's tools for the orchestrator). A question the model
 * declines, or whose answer cannot be read, comes back as not answered. It is never read as "no".
 */

/** A question as it is asked. yesno: does it hold. choice: which option. scale: which level, lowest first. locate: where in the picture. */
export type Question =
  | { type: 'yesno'; ask: string; yes?: string; no?: string }
  | { type: 'choice'; ask: string; options: Record<string, string> }
  | { type: 'scale'; ask: string; levels: string[] }
  | { type: 'locate'; ask: string }

export type Answer =
  /** yes: the probability, 0 to 1, that it holds. */
  | { type: 'yesno'; yes: number; confidence?: number }
  | { type: 'choice'; choice: string; probabilities: Record<string, number>; confidence?: number }
  /** score: where on the scale, 0 (the first level) to levels - 1 (the last), fractions between. */
  | { type: 'scale'; score: number; levels: number; probabilities?: Record<string, number>; confidence?: number }
  /** box: the edges of the thing as fractions of the picture, from its top left corner. */
  | { type: 'locate'; box: { top: number; bottom: number; left: number; right: number }; confidence?: number }
  /** The model declined this question. */
  | { type: 'refused' }
  /** No answer came for it, or one that cannot be read. */
  | { type: 'unanswered'; why: string }

export interface Decided {
  /** The model that answered, as the service names it (an alias resolves to a version). */
  model: string
  provider?: string
  answers: Record<string, Answer>
  inputTokens?: number
  /** What the service charged, in dollars. */
  cost?: number
  ms: number
  /** Each picture as it was sent. */
  pictures: { width: number; height: number; resized?: { from: string } }[]
}

/** A part of the state: text, or a picture. */
export type StatePart = string | { picture: Buffer }

const KEY = /^[A-Za-z0-9_-]{1,64}$/
/** The most questions one call carries: more than these and a call is better split by what it asks about. */
export const MAX_QUESTIONS = 40
/** The most answers a choice may offer: what the service takes, and it refuses a longer list whole. */
export const MAX_OPTIONS = 255
/** The most pictures one call carries. */
export const MAX_PICTURES = 8

/** Where the Decisions API is for a chat API at this address: beside it, not under it. */
export const decisionsUrlFor = (base: string): string => `${base.replace(/\/v1\/?$/, '')}/alpha/decisions`
const decisionsUrl = (): string => decisionsUrlFor(OPENROUTER_BASE)

/** The model in use: the one a call names, else the one set. Says in plain words when there is none. */
export async function modelFor(named?: string): Promise<string> {
  const model = named?.trim() || (await getSettings()).decisions.model.trim()
  if (!model) throw new Error('No decision model is set. Pick one in Settings under Story models (Check each picture), or from the lab with set_picture_check (model); decision_models lists the ones OpenRouter serves.')
  return model
}

// ---------- pictures ----------

/** The size of a PNG or a JPEG, read from its header. */
export function sizeOf(buf: Buffer): { width: number; height: number; mime: string } {
  const mime = mimeOf(buf)
  if (mime === 'image/png') return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), mime }
  if (mime === 'image/jpeg') {
    // the frame header (SOF0-SOF15, without the tables that share the range) holds the size
    for (let p = 2; p + 9 < buf.length; ) {
      if (buf[p] !== 0xff) break
      const marker = buf[p + 1]
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: buf.readUInt16BE(p + 7), height: buf.readUInt16BE(p + 5), mime }
      p += 2 + buf.readUInt16BE(p + 2)
    }
    throw new Error('The size of this JPEG cannot be read from its header.')
  }
  return { width: 0, height: 0, mime }
}

/** The size a picture is sent at: inside the limits, its shape kept. Throws for a shape no size inside them has. */
export function fitSize(width: number, height: number, limits: { maxSide: number; minSide: number }): { width: number; height: number } {
  const long = Math.max(width, height)
  const short = Math.min(width, height)
  let scale = long > limits.maxSide ? limits.maxSide / long : 1
  if (short * scale < limits.minSide) scale = limits.minSide / short
  if (Math.round(long * scale) > limits.maxSide)
    throw new Error(`A picture of ${width} x ${height} is too elongated for the decision model: with its short side at ${limits.minSide} pixels, the least it takes, its long side is over ${limits.maxSide}, the most it takes (Settings.decisions minSide and maxSide).`)
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** An 8-bit RGB PNG of these pixels (each row stored as differences from the pixel to its left, which packs a photograph far smaller than the plain bytes). */
export function encodePng(width: number, height: number, rgb: Uint8Array): Buffer {
  const stride = width * 3
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1)
    raw[row] = 1
    for (let x = 0; x < stride; x++) raw[row + 1 + x] = (rgb[y * stride + x] - (x >= 3 ? rgb[y * stride + x - 3] : 0)) & 0xff
  }
  const chunk = (type: string, body: Buffer): Buffer => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(body.length, 0)
    head.write(type, 4, 'latin1')
    const tail = Buffer.alloc(4)
    tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0)
    return Buffer.concat([head, body, tail])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

/**
 * A picture as a decision model is sent it: PNG or JPEG, inside the size limits. One that is inside
 * them goes as it is. A PNG outside them is resized (each new pixel the average of the ones it
 * covers). A JPEG outside them, or any other format, is refused in plain words: the app has no
 * decoder for those, and the pictures it makes itself are PNGs.
 */
export function fitPicture(buf: Buffer, limits: { maxSide: number; minSide: number }): { data: Buffer; mime: string; width: number; height: number; resized?: { from: string } } {
  let size: { width: number; height: number; mime: string }
  try {
    size = sizeOf(buf)
  } catch (e) {
    throw new Error(`This is not a picture the decision model can be sent: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (size.mime !== 'image/png' && size.mime !== 'image/jpeg') throw new Error(`A decision model is sent a PNG or a JPEG, and this picture is ${size.mime.replace('image/', '').toUpperCase()}. Save it as PNG first.`)
  const fit = fitSize(size.width, size.height, limits)
  if (fit.width === size.width && fit.height === size.height) return { data: buf, mime: size.mime, width: size.width, height: size.height }
  if (size.mime !== 'image/png')
    throw new Error(`This JPEG is ${size.width} x ${size.height}, and the decision model takes sides of ${limits.minSide} to ${limits.maxSide} pixels. The app can resize a PNG for it, not a JPEG: save it as PNG, or at a size inside those limits.`)
  const src = decodePng(buf)
  const out = new Uint8Array(fit.width * fit.height * 3)
  for (let y = 0; y < fit.height; y++) {
    const y0 = Math.floor((y * src.height) / fit.height)
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * src.height) / fit.height))
    for (let x = 0; x < fit.width; x++) {
      const x0 = Math.floor((x * src.width) / fit.width)
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * src.width) / fit.width))
      let r = 0
      let g = 0
      let b = 0
      for (let sy = y0; sy < y1; sy++)
        for (let sx = x0; sx < x1; sx++) {
          const p = (sy * src.width + sx) * src.channels
          r += src.data[p]
          g += src.data[p + 1]
          b += src.data[p + 2]
        }
      const n = (y1 - y0) * (x1 - x0)
      const o = (y * fit.width + x) * 3
      out[o] = Math.round(r / n)
      out[o + 1] = Math.round(g / n)
      out[o + 2] = Math.round(b / n)
    }
  }
  return { data: encodePng(fit.width, fit.height, out), mime: 'image/png', width: fit.width, height: fit.height, resized: { from: `${size.width} x ${size.height}` } }
}

// ---------- the call ----------

/** A question in the words of the Decisions API. */
function asked(q: Question): Record<string, unknown> {
  if (q.type === 'yesno') return { type: 'noul', instructions: q.ask, ...(q.yes && q.no ? { criteria: { true: q.yes, false: q.no } } : {}) }
  if (q.type === 'choice') return { type: 'choice', instructions: q.ask, criteria: q.options }
  if (q.type === 'scale') return { type: 'score', instructions: q.ask, criteria: q.levels }
  return { type: 'box', instructions: q.ask }
}

const unit = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : undefined)
const unitMap = (v: unknown): Record<string, number> | undefined => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const out: Record<string, number> = {}
  for (const [k, p] of Object.entries(v)) {
    const n = unit(p)
    if (n === undefined) return undefined
    out[k] = n
  }
  return out
}

/** An answer of the service, read against the question it answers. Anything that is not what the question's type gives is unanswered. */
export function readAnswer(q: Question, raw: unknown): Answer {
  if (!raw || typeof raw !== 'object') return { type: 'unanswered', why: 'no answer came for this question' }
  const a = raw as Record<string, unknown>
  if (a.type === 'refusal') return { type: 'refused' }
  const confidence = unit(a.confidence)
  if (q.type === 'yesno') {
    const yes = a.type === 'noul' ? unit(a.noul) : undefined
    return yes === undefined ? { type: 'unanswered', why: 'the answer is not a probability' } : { type: 'yesno', yes, confidence }
  }
  if (q.type === 'choice') {
    const options = Object.keys(q.options)
    const probabilities = unitMap(a.probabilities)
    const choice = typeof a.choice === 'string' && options.includes(a.choice) ? a.choice : undefined
    if (a.type !== 'choice' || !choice) return { type: 'unanswered', why: 'the answer names none of the options' }
    // a service that names only the winner: the winner has its confidence, and nothing is known of the rest
    return { type: 'choice', choice, probabilities: probabilities ?? (confidence === undefined ? {} : { [choice]: confidence }), confidence }
  }
  if (q.type === 'scale') {
    const top = q.levels.length - 1
    const score = a.type === 'score' && typeof a.score === 'number' && Number.isFinite(a.score) && a.score >= 0 && a.score <= top + 1e-6 ? a.score : undefined
    return score === undefined ? { type: 'unanswered', why: 'the answer is not a place on the scale' } : { type: 'scale', score, levels: q.levels.length, probabilities: unitMap(a.probabilities), confidence }
  }
  const b = a.type === 'box' && a.box && typeof a.box === 'object' ? (a.box as Record<string, unknown>) : undefined
  const edges = b && [unit(b.top), unit(b.bottom), unit(b.left), unit(b.right)]
  if (!edges || edges.some((e) => e === undefined) || edges[0]! > edges[1]! || edges[2]! > edges[3]!) return { type: 'unanswered', why: 'the answer is not a box inside the picture' }
  return { type: 'locate', box: { top: edges[0]!, bottom: edges[1]!, left: edges[2]!, right: edges[3]! }, confidence }
}

/** A call that has not answered after this long is given up. */
const DECISION_TIMEOUT = 60_000

/**
 * Asks a decision model the questions about the state. The answers come back by the keys the
 * questions were given under; every question has one, answered or not. The call is counted like any
 * other model call (calls.ts): by a turn's step when it is made inside one, and by whoever meters.
 */
export async function decide(o: { model?: string; state: StatePart[]; questions: Record<string, Question>; signal?: AbortSignal; timeoutMs?: number }): Promise<Decided> {
  const model = await modelFor(o.model)
  const keys = Object.keys(o.questions)
  if (!keys.length) throw new Error('A decision call needs at least one question.')
  if (keys.length > MAX_QUESTIONS) throw new Error(`A decision call carries at most ${MAX_QUESTIONS} questions, and this one has ${keys.length}.`)
  const bad = keys.find((k) => !KEY.test(k))
  if (bad !== undefined) throw new Error(`"${bad}" cannot be the key of a question: a key is 1 to 64 letters, digits, underscores and hyphens.`)
  const long = keys.find((k) => o.questions[k].type === 'choice' && Object.keys((o.questions[k] as { options: Record<string, string> }).options).length > MAX_OPTIONS)
  if (long !== undefined) throw new Error(`A choice offers at most ${MAX_OPTIONS} answers, and "${long}" has ${Object.keys((o.questions[long] as { options: Record<string, string> }).options).length}. Split them over several questions.`)
  const limits = (await getSettings()).decisions
  const pictures = o.state.flatMap((p) => (typeof p === 'string' ? [] : [fitPicture(p.picture, limits)]))
  if (pictures.length > MAX_PICTURES) throw new Error(`A decision call carries at most ${MAX_PICTURES} pictures, and this one has ${pictures.length}.`)
  let n = 0
  const state = o.state.map((p) => (typeof p === 'string' ? p : { type: 'image_url', image_url: { url: `data:${pictures[n].mime};base64,${pictures[n++].data.toString('base64')}` } }))
  const questions = Object.fromEntries(keys.map((k) => [k, asked(o.questions[k])]))
  const began = Date.now()
  return calling(model, async () => {
    const limit = o.timeoutMs ?? DECISION_TIMEOUT
    const timeout = AbortSignal.timeout(limit)
    interface Reply {
      model?: string
      provider?: string
      answers?: Record<string, unknown>
      usage?: { input_tokens?: number; output_tokens?: number; cost?: number }
      error?: { code?: number; message?: string }
    }
    let data: Reply
    try {
      const res = await fetch(decisionsUrl(), { method: 'POST', headers: await headers(), body: JSON.stringify({ model, state, questions }), signal: o.signal ? AbortSignal.any([o.signal, timeout]) : timeout })
      if (!res.ok) throw await failure(res, model)
      data = (await res.json()) as Reply
    } catch (e) {
      if (timeout.aborted && !o.signal?.aborted) throw new Error(`${model} did not answer within ${Math.round(limit / 1000)} seconds.`)
      throw e
    }
    if (data.error) throw new Error(`OpenRouter ${data.error.code ?? 500}: ${data.error.message ?? 'the decision call failed'}`)
    const answers = Object.fromEntries(keys.map((k) => [k, readAnswer(o.questions[k], data.answers?.[k])]))
    const ms = Date.now() - began
    const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)
    // counted as a model call: what was asked is its material, and it writes nothing but its answers
    calls.note({
      model,
      messages: [{ role: 'user', content: [...o.state.filter((p): p is string => typeof p === 'string'), ...keys.map((k) => JSON.stringify(questions[k]))].join('\n') }],
      wrote: JSON.stringify(data.answers ?? {}),
      usage: { prompt_tokens: num(data.usage?.input_tokens), completion_tokens: num(data.usage?.output_tokens), cost: num(data.usage?.cost) },
      ms
    })
    return {
      model: typeof data.model === 'string' && data.model ? data.model : model,
      provider: typeof data.provider === 'string' ? data.provider : undefined,
      answers,
      inputTokens: num(data.usage?.input_tokens),
      cost: num(data.usage?.cost),
      ms,
      pictures: pictures.map((p) => ({ width: p.width, height: p.height, resized: p.resized }))
    }
  })
}

// ---------- which models there are ----------

export type DecisionModel = DecisionModelInfo

/** The decision settings as they are saved, whoever sends them: a known mode, numbers inside what a check can use, and no checking without a model. */
export function cleanSettings(d: DecisionSettings): DecisionSettings {
  const within = (v: unknown, min: number, max: number, or: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : or)
  const model = typeof d.model === 'string' ? d.model.trim() : ''
  const minSide = Math.round(within(d.minSide, 16, 2048, 280))
  const floor = Math.round(within(d.floor, 0.05, 0.95, 0.3) * 100) / 100
  return {
    model,
    pictures: model && PICTURE_CHECK_MODES.includes(d.pictures) ? d.pictures : 'off',
    floor,
    // never below the floor: a strength cannot be both missed and shown
    sure: Math.round(within(d.sure, floor, 0.99, Math.max(floor, 0.7)) * 100) / 100,
    retryOn: PICTURE_CHECK_KINDS.filter((k) => Array.isArray(d.retryOn) && d.retryOn.includes(k)),
    minSide,
    maxSide: Math.round(within(d.maxSide, minSide, 8192, 1568))
  }
}

let listed: { at: number; models: DecisionModel[] } | undefined

/** The decision models OpenRouter serves now (kept for ten minutes). */
export async function listModels(): Promise<DecisionModel[]> {
  if (listed && Date.now() - listed.at < 10 * 60_000) return listed.models
  const res = await fetch(`${OPENROUTER_BASE}/models?output_modalities=decisions`, { signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw await failure(res)
  const data = (await res.json()) as { data?: { id: string; name?: string; description?: string; context_length?: number; pricing?: { prompt?: string }; architecture?: { input_modalities?: string[]; output_modalities?: string[] } }[] }
  const models = (data.data ?? [])
    // a service that does not know the filter answers with every model: only the ones that decide count
    .filter((m) => m.architecture?.output_modalities?.includes('decisions'))
    .map((m): DecisionModel => {
      const price = Number(m.pricing?.prompt)
      return {
        id: m.id,
        name: m.name ?? m.id,
        takes: (m.architecture?.input_modalities ?? []).filter((x) => x !== 'text'),
        context: m.context_length ?? 0,
        price: Number.isFinite(price) && price >= 0 ? Math.round(price * 1e9) / 1000 : undefined,
        about: (m.description ?? '').replace(/\s+/g, ' ').slice(0, 240)
      }
    })
    .sort((a, b) => a.id.localeCompare(b.id))
  listed = { at: Date.now(), models }
  return models
}
