import { AsyncResource } from 'node:async_hooks'
import { randomBytes, randomInt } from 'node:crypto'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as calls from '../server/calls'
import * as comfy from '../server/comfy'
import * as pipeline from '../server/pipeline'
import type { TurnMadeAgain } from '../server/pipeline'
import { getSettings } from '../server/store'
import * as timing from '../server/timing'
import * as videos from '../server/video'
import * as sounds from '../server/sound'
import * as graphs from './graph'
import { TRIAL_MAKES, TURN_STAGES, type LabTrialChange, type TrialMake, type TrialRender, type TurnStage } from '../shared/lab'
import { cleanGuide, highLengthOf, TURN_KINDS, type Aspect, type Chat, type LoraUse, type TurnKind } from '../shared/types'
import { decodePng, difference, type Difference, type Pixels } from './png'
import { contactSheet, scaled, type Tile } from './sheet'
import { compareVideos, findCuts, type CutReport, type VideoComparison } from './cuts'
import * as shotrun from './shotrun'
import * as st from './trialstages'
import type { Change, Node, StageResult, Variant } from './trialstages'

/**
 * The lab's trial (docs/trial-tool.md): one call that makes a turn, or a stage of it, in several
 * variants, each a list of named changes, so many runs each, holds equal what has to be equal
 * (trialstages.ts, by prints), and answers once with one table.
 *
 * Here: reading the call and refusing it in words before anything is spent, the variants, the runner
 * (each stage result made once per print, a few at a time, each metered), the kept trials
 * (trl-NNN.json in the session's folder) and the answer with its measures. What each stage is and how
 * it is made is trialstages.ts's.
 *
 * Renders: every job of a rendered stage waits on the stage's render line until every job the plan
 * needs of that stage is settled, then they are rendered one at a time (never two in ComfyUI, never
 * queued ahead of the owner's chat), grouped by what they load so that each model loads once. A trial
 * expected to keep the graphics card busier than the owner's limit is put to the owner first. It is
 * never cut short by the turn's render budget: it runs to its end, and its renders count against the
 * budget then. Its pictures are shown as one contact sheet.
 */

export const MAX_VARIANTS = 16
export const MAX_REPEATS = 5
/** The most bases a trial holds (slice 6). */
export const MAX_BASES = 16
/**
 * The most tiles a trial makes: variants (the baseline among them) times bases times repeats. One
 * answer holds a row per tile, each text cut to its share of the room (no shorter than 200
 * characters), and one sheet shows them all: past this both stop being readable.
 */
export const MAX_TILES = 64
const DEFAULT_REPEATS = 3
/** Stage results made at the same time: text writing runs a few calls at a time. */
const AT_ONCE = 3
/** The most of one text an answer shows. */
const SHOWN = 1500

/** What a trial needs of the lab session it runs in (tools.ts hands it). */
export type RenderWork = st.RenderWork

export interface TrialHost extends st.PlanHost {
  /** The session's folder: kept trials, turns and prompts are files there. */
  dir: string
  signal: AbortSignal
  /** A turn of the session (trn-NNN), with its picture when it has one. Refused in words when there is no such turn. */
  keptTurn(id: string): Promise<{ turn: TurnMadeAgain; picture?: Buffer }>
  /** Keeps a turn the trial wrote as far as it wrote it, under the next trn number, with its picture when it has one (a session image). */
  keepTurn(turn: TurnMadeAgain, label: string, picture?: string): Promise<string>
  /**
   * Renders one piece of work now into the session (a picture under the next img number, a video or a
   * sound under vid-, a voice under aud-) and measures it: seconds split into loading and running, the
   * peaks of the PC's memory, the model files it loads, the ComfyUI jobs it took. Work this session
   * made already (the same job, value for value) is not made again: that one, sameAs. No budget is
   * looked at: the trial counts its renders when it ends (counted). info.trial and info.print say
   * whose it is, so that a job ComfyUI finishes after a restart is collected into the trial.
   */
  renderWork(work: st.RenderWork, info: Record<string, unknown>): Promise<Omit<TrialRender, 'group'>>
  /** Asks ComfyUI to let go of its models and says in seconds how long that took. Absent: release is off. */
  release?(): Promise<number | undefined>
  /** A session picture's bytes. */
  imageBytes(id: string): Promise<Buffer>
  /** A session video as a file. */
  videoFile(id: string): Promise<comfy.VideoFile>
  /** Every frame of a session video, small (CUT_WIDTH wide), decoded: one ComfyUI job, its frames fetched one after another. */
  videoFrames(id: string): Promise<Pixels[]>
  /** Keeps a picture the trial made of its own (the sheet) in the session, and shows it to the orchestrator: one shown picture. Says what was shown. */
  showSheet(png: Buffer, info: Record<string, unknown>): Promise<{ image: string; shown: string }>
  /** The renders the turn has left, and the trial's renders counted against them when it has ended. */
  rendersLeft(): number
  counted(renders: number): void
  /** The owner's answer to a question before a trial over the limit. Absent: no one can be asked (the command line). */
  confirm?(question: string): Promise<string>
  /** Minutes of the graphics card a trial may be expected to take before the owner is asked (LabConfig.trialAskMinutes). */
  askMinutes: number
  /** Keeps a motion prompt the trial wrote, under the next prm number. */
  keepPrompt(p: { chat: string; message?: string; turn?: string; prompts: string[]; line?: string; tags?: string[]; toldAs?: unknown; workflow?: string }): Promise<string>
  /**
   * The kept trial changed while it is made (it took its number, a text is being written, a render
   * started, a result came, it ended), or a call was answered from it: the owner's card is made from it
   * (trialcard.ts). live: what is being made now; absent once it is no longer being made.
   */
  changed?(t: KeptTrial, live?: TrialLive): void
}

/** What a trial is making at this moment: the prints of the texts being written, of the render ComfyUI has in hand, and of renders done whose results are still being kept. */
export interface TrialLive {
  writing: string[]
  rendering?: string
  keeping?: string[]
}

// ---------- refusals ----------

const HOW = 'A trial is written {"changes": [{"name": "word", "what": "rule:caption.extra", "find": "a few words of the block", "put": "the words in their place"}, {"name": "flow", "what": "caption_model", "to": "<model id>"}], "base": {"chat": "<chat id>", "message": "<reply id>"}, "make": "caption"}: changes first, each with a short name, what it changes, and find with put, or text, for a text, or to (values for a sweep) for a value.'

const cameWith = (a: Record<string, unknown>): string => (Object.keys(a).length ? `these arguments: ${Object.keys(a).join(', ')}` : 'no arguments')

/**
 * The one wording of a refused call, for the trial and the single-shot tools alike (slice 5): what
 * was wrong, what arrived, that nothing was made (NOTHING WAS RENDERED, WRITTEN, RUN: the tool's own
 * word for it), that the same call fails the same way, and how it is written.
 */
export function lostWords(what: string, a: Record<string, unknown>, how: string, nothing = 'MADE'): string {
  return `${what} The call came with ${cameWith(a)}. NOTHING WAS ${nothing}, and the same call will be refused the same way. ${how}`
}

/**
 * A call that cannot be made: what was wrong, what arrived, that nothing was made, that the same call
 * fails the same way, and how it is written. broken: the call itself is not whole or not readable (an
 * argument lost or written wrong), where a call that is whole is refused on its merits (a find that is
 * not in its text, a variant without a difference, a chat that is not there, the budget): two broken
 * calls in a row send the orchestrator to the single-shot tools (session.ts, trialFallback).
 */
export class TrialRefused extends Error {
  broken = false
  merits = false
}
function refuse(what: string, a: Record<string, unknown>, how = HOW): TrialRefused {
  return new TrialRefused(lostWords(what, a, how))
}
/** A refusal of a call that arrived whole: what it asks for cannot be made. */
const onMerits = (r: TrialRefused): TrialRefused => {
  r.merits = true
  return r
}
/** A refusal of a call that did not arrive whole or readable. */
const asBroken = (r: TrialRefused): TrialRefused => {
  r.broken = true
  return r
}

// ---------- reading the call ----------

/** The call as read: what a kept trial keeps of it, and what makes two calls the same. */
/** A base as the call has it. */
interface CallBase {
  chat?: string
  message?: string
  turn?: string
  prompt?: string
  negative?: string
  aspect?: string
  workflow?: string
  values?: Record<string, unknown>
  /** A script (slice 6): the owner's messages played as turns from a chat (after one of its messages) or from a new chat with a character. */
  script?: { chat?: string; message?: string; character?: string; messages: st.ScriptMessage[] }
}

interface Call {
  /** The base; of a trial of several bases, the first. */
  base: CallBase
  /** Several bases (slice 6): every variant is made on every base. Absent: one base, as before. */
  bases?: { name: string; base: CallBase }[]
  /** A saved trial's own measure, run after the trial (savedtrials.ts): the shot library's regression set checks each scene. */
  checks?: 'shot-scenes'
  make: TurnStage
  from?: TurnStage
  changes: RawChange[]
  variants: 'each' | 'all' | string[]
  baseline: boolean
  repeats: number
  seed?: number
  rewrite: TurnStage[]
  blind: boolean
  /** The texts of a trial of texts shown whole on the owner's card; absent: folded, a line each. Only how the card shows them. */
  showTexts?: boolean
  label?: string
  rating?: string
}

/** A change as it arrived, a sweep's values with it. */
interface RawChange {
  name: string
  what: string
  find?: string
  put?: string
  text?: string
  to?: unknown
  values?: unknown[]
}

const NAME = /^[A-Za-z0-9_-]{1,24}$/
const asStr = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const stageList = (raw: unknown): string[] => (Array.isArray(raw) ? raw.map((x) => String(x).trim()) : typeof raw === 'string' && raw.trim() ? raw.split(/[,\s]+/).filter(Boolean) : [])

/** The base as it arrived: an object, the same as one JSON text, a bare chat id or turn id, or its fields at the top of the call. */
function baseArg(a: Record<string, unknown>): Record<string, unknown> {
  let b = a.base
  if (typeof b === 'string' && b.trim().startsWith('{')) {
    try {
      b = JSON.parse(b)
    } catch {
      /* read as an id below */
    }
  }
  if (isObj(b)) return b
  if (typeof b === 'string' && b.trim()) return /^trn-\d+$/i.test(b.trim()) ? { turn: b } : { chat: b }
  return { chat: a.chat, message: a.message, turn: a.turn }
}

/** The changes as they arrived, checked for what a lost argument leaves out. */
function readChanges(a: Record<string, unknown>, none = false): RawChange[] {
  let raw = a.changes
  // a saved trial run as saved may have none: it makes the baseline alone, a check of the app as it is
  if (none && (raw === undefined || raw === null || (Array.isArray(raw) && !raw.length))) return []
  if (typeof raw === 'string' && raw.trim().startsWith('[')) {
    try {
      raw = JSON.parse(raw)
    } catch {
      /* said below */
    }
  }
  if (isObj(raw)) raw = [raw]
  if (!Array.isArray(raw) || !raw.length)
    throw refuse(
      raw === undefined ? 'No changes arrived with this call: a trial is made of at least one change, and a trial without one would make the baseline alone.' : `changes arrived as ${Array.isArray(raw) ? 'an empty list' : `a ${typeof raw}`}, not as a list of changes.`,
      a
    )
  const out: RawChange[] = []
  for (const [i, c] of raw.entries()) {
    const n = `Change ${i + 1}`
    if (!isObj(c)) throw refuse(`${n} arrived as ${JSON.stringify(c)?.slice(0, 80)}, not as a change.`, a)
    const name = asStr(c.name)
    if (!name) throw refuse(`${n} arrived without a name (it came with ${Object.keys(c).join(', ') || 'nothing'}). A variant is a list of names, so each change needs one.`, a)
    if (!NAME.test(name) || name === 'baseline') throw refuse(`${n} is named "${name}". A name is one short word of letters, digits, - and _ (at most 24), and not "baseline".`, a)
    if (out.some((o) => o.name === name)) throw refuse(`Two changes are named "${name}". Each name is used once in a call.`, a)
    const what = asStr(c.what)
    if (!what) throw refuse(`The change "${name}" arrived without what (it came with ${Object.keys(c).join(', ') || 'nothing'}): what says which input it changes.`, a)
    let spec: st.WhatSpec
    try {
      spec = st.whatOf(what)
    } catch (e) {
      throw refuse(`The change "${name}": ${(e as Error).message}`, a)
    }
    const has = (k: string): boolean => c[k] !== undefined && c[k] !== null
    if (spec.kind === 'text') {
      if (has('to') || has('values')) throw refuse(`The change "${name}" changes a text (${spec.what}) and came with ${has('to') ? 'to' : 'values'}, which is for a value. A text is changed with find and put, or with text.`, a)
      if (has('text')) {
        if (has('find') || has('put')) throw refuse(`The change "${name}" came with text and with find or put. It is one or the other: text is the whole new text; find and put change a few words.`, a)
        if (typeof c.text !== 'string' || !c.text.trim()) throw refuse(`The text of the change "${name}" arrived empty. text is the whole new text; to take words out, find them and put "".`, a)
        out.push({ name, what: spec.what, text: c.text.replace(/\r\n/g, '\n').trim() })
      } else if (has('find') || has('put')) {
        if (typeof c.find !== 'string' || !c.find) throw refuse(`The change "${name}" came with put but without find: find is the words to find, which must be in the text.`, a)
        if (typeof c.put !== 'string') throw refuse(`The change "${name}" came with find but without put: put is the words that go in their place ("" takes them out).`, a)
        if (c.find === c.put) throw refuse(`The change "${name}" puts the very words it finds: it changes nothing.`, a)
        out.push({ name, what: spec.what, find: c.find, put: c.put })
      } else throw refuse(`The change "${name}" changes a text (${spec.what}) and came without find and put or text (it came with ${Object.keys(c).join(', ')}). Without them it has nothing to change.`, a)
    } else {
      if (has('find') || has('put') || has('text')) throw refuse(`The change "${name}" changes a value (${spec.what}) and came with ${['find', 'put', 'text'].filter(has).join(', ')}, which are for a text. A value is changed with to, or with values for a sweep.`, a)
      if (has('values')) {
        if (has('to')) throw refuse(`The change "${name}" came with to and with values. to is one value; values is several, a variant each.`, a)
        const values = Array.isArray(c.values) ? c.values : [c.values]
        if (values.length < 2) throw refuse(`The change "${name}" has values with ${values.length} value: a sweep has at least two. One value is to.`, a)
        out.push({ name, what: spec.what, values })
      } else if (has('to')) out.push({ name, what: spec.what, to: c.to })
      else throw refuse(`The change "${name}" changes a value (${spec.what}) and came without to or values (it came with ${Object.keys(c).join(', ')}). Without them it has nothing to change.`, a)
    }
  }
  return out
}

/** A stage named in the call, or a refusal. */
function stageOf(raw: unknown, key: string, a: Record<string, unknown>, list: readonly string[] = TURN_STAGES): TurnStage {
  const s = String(raw).trim().toLowerCase().replace(/ /g, '_')
  if (!list.includes(s)) throw refuse(`${key} is "${String(raw)}", which is none of the stages (${list.join(', ')}).`, a)
  return s as TurnStage
}

/** The call as read; a refusal on the way is of a call that is not whole or readable, unless it is marked as one on its merits. */
function readCall(a: Record<string, unknown>, kept?: Call, goingOn = false, saved?: SavedRun): Call {
  try {
    return readCallWhole(a, kept, goingOn, saved)
  } catch (e) {
    if (e instanceof TrialRefused && !e.merits) asBroken(e)
    throw e
  }
}

/** A saved trial being run (savedtrials.ts): it may have no changes, and its own measure comes with it. */
export interface SavedRun {
  checks?: Call['checks']
}

function readCallWhole(a: Record<string, unknown>, kept?: Call, goingOn = false, saved?: SavedRun): Call {
  const changes = readChanges(a, !!saved)
  const all = [...(kept?.changes ?? [])]
  for (const c of changes) {
    const old = all.find((o) => o.name === c.name)
    if (old && JSON.stringify(old) !== JSON.stringify(c)) throw onMerits(refuse(`The kept trial has a change named "${c.name}" already, and this one is another. Give the new change another name.`, a))
    if (!old) all.push(c)
  }
  if (kept && all.length === kept.changes.length && !goingOn) throw onMerits(refuse(`Every change of this call is one the kept trial has already: nothing is added. To see the kept trial, call it as it was; it is answered from what it made.`, a))
  let base = kept?.base
  let bases = kept?.bases
  if (a.bases !== undefined && a.bases !== null) {
    if (a.base !== undefined) throw refuse('The call came with base and with bases. It is one or the other: bases is a list of bases, each made with every variant.', a)
    const read = readBases(a)
    if (kept && JSON.stringify(read) !== JSON.stringify(kept.bases ?? [{ name: read[0]?.name, base: kept.base }])) throw onMerits(refuse('The kept trial is of other bases than this call names. A trial that adds to a kept one is of its bases: leave bases out.', a))
    bases = read
    base = read[0].base
  } else if (a.base !== undefined || a.chat !== undefined || a.turn !== undefined) {
    // a base as an object, or its fields given at the top
    const read = baseOf1(baseArg(a), a)
    if (kept?.bases) throw onMerits(refuse(`The kept trial is of ${kept.bases.length} bases, and this call names one. A trial that adds to a kept one is of its bases: leave base out.`, a))
    if (kept && JSON.stringify(read) !== JSON.stringify(kept.base)) throw onMerits(refuse(`The kept trial is of ${kept.base.workflow !== undefined ? `the workflow ${kept.base.workflow}` : kept.base.prompt !== undefined ? 'a prompt' : kept.base.script ? 'a script' : (kept.base.turn ?? `${kept.base.chat}, ${kept.base.message ?? 'last'}`)}, and this call names another base. A trial that adds to a kept one is of its base: leave base out.`, a))
    base = read
  }
  if (!base) throw refuse('No base arrived with this call: it says what the trial is made of.', a, `${HOW} ${BASES_HOW}`)
  const make = a.make !== undefined ? stageOf(a.make, 'make', a, TRIAL_MAKES) : kept?.make
  if (!make) throw refuse(`No make arrived with this call: make is the stage the trial makes, and compares (${TRIAL_MAKES.join(', ')}).`, a)
  for (const x of bases ?? [{ name: '', base }])
    if (x.base.prompt !== undefined && make !== 'picture') throw refuse(`${x.name ? `The base "${x.name}"` : 'The base'} is a prompt on its own, and make is ${make}: a prompt on its own has no reply, direction or video, only the picture it is rendered to. make is "picture".`, a)
  if (kept && make !== kept.make) throw onMerits(refuse(`The kept trial makes the ${kept.make}, and this call says ${make}. A trial that adds to a kept one makes what it made: leave make out.`, a))
  const from = a.from !== undefined && a.from !== null && a.from !== '' ? stageOf(a.from, 'from', a) : kept?.from
  if (from && !st.inLine(make, from)) throw refuse(`from is ${from}, which is not on the way to ${make} (make: ${st.ladderTo(make).join(', ')}): the turn is made anew from a stage up to the one that is made.`, a)
  let variants: Call['variants'] = 'each'
  if (a.variants !== undefined && a.variants !== null && a.variants !== '') {
    const v = a.variants
    if (v === 'each' || v === 'all') variants = v
    else {
      const listed = Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : typeof v === 'string' ? v.split(/[,\s]+/).filter(Boolean) : []
      if (!listed.length) throw refuse(`variants is ${JSON.stringify(v)}: it is "each", "all", or a list of names joined by +, e.g. ["word", "flow", "word+flow"].`, a)
      variants = listed
    }
  } else if (kept && Array.isArray(kept.variants)) variants = [...kept.variants, ...changes.filter((c) => !kept.changes.some((o) => o.name === c.name)).map((c) => c.name)]
  const repeats = a.repeats === undefined || a.repeats === null ? (kept?.repeats ?? DEFAULT_REPEATS) : Number(a.repeats)
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > MAX_REPEATS) throw refuse(`repeats is ${JSON.stringify(a.repeats)}: it is a whole number from 1 to ${MAX_REPEATS} (default ${DEFAULT_REPEATS}).`, a)
  const seed = a.seed === undefined || a.seed === null || a.seed === '' ? kept?.seed : Number(a.seed)
  if (seed !== undefined && !Number.isInteger(seed)) throw refuse(`seed is ${JSON.stringify(a.seed)}: it is a whole number.`, a)
  const rewrite = a.rewrite !== undefined ? stageList(a.rewrite).map((s) => stageOf(s, 'rewrite', a)) : (kept?.rewrite ?? [])
  for (const s of rewrite) {
    if (!st.isWritten(s)) throw refuse(`rewrite lists ${s}, which is rendered, not written: what is rendered is always made again after a change.`, a)
    if (!st.inLine(make, s)) throw refuse(`rewrite lists ${s}, which is not on the way to ${make} (make: ${st.ladderTo(make).join(', ')}): nothing else is made.`, a)
  }
  const baseline = a.baseline === undefined ? (kept?.baseline ?? true) : a.baseline !== false && a.baseline !== 'false'
  if (!all.length && !baseline) throw refuse('This trial has no changes and baseline false: it would make nothing.', a)
  const checks = saved?.checks ?? kept?.checks
  return { base, ...(bases ? { bases } : {}), ...(checks ? { checks } : {}), make, from, changes: all, variants, baseline, repeats, seed, rewrite, blind: a.blind === true || a.blind === 'true' || !!kept?.blind, ...(a.showTexts === true || a.showTexts === 'true' || (a.showTexts === undefined && kept?.showTexts) ? { showTexts: true } : {}), label: asStr(a.label) ?? kept?.label, rating: asStr(a.rating) ?? kept?.rating }
}

const BASES_HOW =
  'The base is a reply of a chat ({"chat": "<chat id>", "message": "<reply id>"}, "last" when message is left out), a turn of this session ({"turn": "trn-003"}), a prompt on its own ({"prompt": "<the whole prompt>"}), a saved workflow ({"workflow": "<name>", "values": {...}}), or a script ({"script": {"chat": "<chat id>", "message": "<the message to go on after>", "messages": ["<what the owner says>", ...], "send": "video"}}). Several bases: "bases": [{"name": "<short name>", ...a base}, ...] in place of base.'

/** One base as the call wrote it, checked; a refusal says what is wrong with it. */
function baseOf1(b: Record<string, unknown>, a: Record<string, unknown>, which = 'The base'): CallBase {
  if (b.workflow !== undefined) {
    const workflow = asStr(b.workflow)
    if (!workflow) throw refuse(`${which} is a saved workflow, and its name arrived ${typeof b.workflow === 'string' ? 'empty' : `as ${JSON.stringify(b.workflow)?.slice(0, 40)}`}.`, a, `${HOW} A saved workflow is the base {"workflow": "<its name>", "values": {"<placeholder>": "<value>"}}, its changes value:<placeholder> and graph:<node id>.<input>.`)
    if (b.chat !== undefined || b.turn !== undefined || b.prompt !== undefined || b.script !== undefined) throw refuse(`${which} names a saved workflow and a chat, a turn, a prompt or a script. It is one of them.`, a)
    let values = b.values
    if (typeof values === 'string' && values.trim().startsWith('{')) {
      try {
        values = JSON.parse(values)
      } catch {
        /* said below */
      }
    }
    if (values !== undefined && values !== null && !isObj(values)) throw refuse(`${which}'s values arrived as ${JSON.stringify(values)?.slice(0, 60)}, not as an object of {"<placeholder>": <value>}.`, a)
    return { workflow, values: (values as Record<string, unknown> | undefined) ?? {} }
  }
  if (b.script !== undefined) {
    if (b.chat !== undefined || b.turn !== undefined || b.prompt !== undefined) throw refuse(`${which} names a script and a chat, a turn or a prompt beside it. The chat a script starts from goes inside it: {"script": {"chat": "<chat id>", "message": "<message id>", "messages": [...]}}.`, a, `${HOW} ${BASES_HOW}`)
    return { script: scriptOf(b.script, a, which) }
  }
  if (b.prompt !== undefined) {
    const prompt = typeof b.prompt === 'string' ? b.prompt.replace(/\r\n/g, '\n').trim() : ''
    if (!prompt) throw refuse(`${which} is a prompt, and its prompt arrived ${typeof b.prompt === 'string' ? 'empty' : `as ${JSON.stringify(b.prompt)?.slice(0, 40)}`}: the prompt is the whole text the picture is rendered from.`, a, `${HOW} A prompt on its own is the base {"prompt": "<the whole prompt>"} (negative and aspect beside it if wanted), with make "picture".`)
    if (b.chat !== undefined || b.turn !== undefined) throw refuse(`${which} names a prompt and a chat or a turn. It is one of them.`, a)
    const aspect = asStr(b.aspect)?.toLowerCase()
    if (aspect && !Object.keys(comfy.ASPECTS).includes(aspect)) throw refuse(`${which}'s aspect is "${String(b.aspect)}", which is none of ${Object.keys(comfy.ASPECTS).join(', ')}.`, a)
    return { prompt, ...(typeof b.negative === 'string' ? { negative: b.negative.trim() } : {}), ...(aspect ? { aspect } : {}) }
  }
  const read: CallBase = { chat: asStr(b.chat), message: asStr(b.message), turn: asStr(b.turn)?.toLowerCase() }
  if (read.turn && read.chat) throw refuse(`${which} names a chat and a turn. It is one of them: {"chat": "<chat id>", "message": "<reply id>"} or {"turn": "trn-003"}.`, a)
  if (!read.turn && !read.chat) throw refuse(`${which} arrived without a chat, a turn, a prompt, a workflow or a script (it came with ${Object.keys(b).filter((k) => k !== 'name').join(', ') || 'nothing'}).`, a, `${HOW} ${BASES_HOW}`)
  return read
}

/** A script as the call wrote it: the chat or character it starts from, and its messages, each with how it is sent. */
function scriptOf(raw: unknown, a: Record<string, unknown>, which: string): NonNullable<CallBase['script']> {
  let s = raw
  if (typeof s === 'string' && s.trim().startsWith('{')) {
    try {
      s = JSON.parse(s)
    } catch {
      /* said below */
    }
  }
  const how = `${HOW} A script is the base {"script": {"chat": "<chat id>", "message": "<the message it goes on after>", "messages": ["<what the owner says>", {"text": "<the next>", "send": "video", "guide": {"shot": "<the owner's direction>"}}], "send": "image"}}, or with "character": "<character id>" in place of chat and message (a new chat with that character).`
  if (!isObj(s)) throw refuse(`${which} is a script, and the script arrived as ${JSON.stringify(s)?.slice(0, 60)}, not as an object.`, a, how)
  const chat = asStr(s.chat)
  const character = asStr(s.character)
  if (chat && character) throw refuse(`${which}'s script names a chat and a character. It starts from one of them: a chat (after its message), or a new chat with the character.`, a, how)
  if (!chat && !character) throw refuse(`${which}'s script arrived without a chat or a character to start from (it came with ${Object.keys(s).join(', ') || 'nothing'}).`, a, how)
  if (character && s.message !== undefined) throw refuse(`${which}'s script starts a new chat with a character and names a message: a new chat has only its opening. Leave message out, or start from a chat.`, a, how)
  const kinds = TURN_KINDS as readonly string[]
  const kindOf = (v: unknown, where: string): TurnKind => {
    const k = String(v).trim().toLowerCase()
    if (!kinds.includes(k)) throw refuse(`${which}'s script: ${where} is "${String(v)}", which is none of ${TURN_KINDS.join(', ')}.`, a, how)
    return k as TurnKind
  }
  const send = s.send === undefined || s.send === null || s.send === '' ? 'image' : kindOf(s.send, 'send')
  let list = s.messages
  if (typeof list === 'string' && list.trim().startsWith('[')) {
    try {
      list = JSON.parse(list)
    } catch {
      /* said below */
    }
  }
  if (typeof list === 'string') list = [list]
  if (!Array.isArray(list) || !list.length)
    throw refuse(`${which}'s script arrived without its messages (${list === undefined ? 'messages was left out' : `messages came as ${Array.isArray(list) ? 'an empty list' : JSON.stringify(list)?.slice(0, 40)}`}): a script is what the owner says, one message a turn.`, a, how)
  if (list.length > st.MAX_SCRIPT) throw onMerits(refuse(`${which}'s script has ${list.length} messages, and a script plays at most ${st.MAX_SCRIPT}.`, a, how))
  const messages = list.map((m, i): st.ScriptMessage => {
    const where = `message ${i + 1}`
    const o = typeof m === 'string' ? { text: m } : isObj(m) ? m : undefined
    const text = typeof o?.text === 'string' ? o.text.replace(/\r\n/g, '\n').trim() : ''
    if (!text) throw refuse(`${which}'s script: ${where} arrived ${o ? 'without its text' : `as ${JSON.stringify(m)?.slice(0, 40)}`}. A message is its text, or {"text": "...", "send": "video", "guide": {...}}.`, a, how)
    const guide = o!.guide
    if (guide !== undefined && guide !== null && !isObj(guide)) throw refuse(`${which}'s script: the guide of ${where} arrived as ${JSON.stringify(guide)?.slice(0, 40)}, not as the owner's direction {"reply": "...", "shot": "..."}.`, a, how)
    const kind = o!.send === undefined || o!.send === null || o!.send === '' ? send : kindOf(o!.send, `the send of ${where}`)
    const g = isObj(guide) ? cleanGuide(guide, kind) : undefined
    return { text, send: kind, ...(g ? { guide: g } : {}) }
  })
  return { ...(chat ? { chat, ...(asStr(s.message) ? { message: asStr(s.message) } : {}) } : { character }), messages }
}

/** Several bases as the call wrote them: each with a short name, its own or one that says what it is. */
/**
 * The bases of a trial call as the trial tool reads them (a saved trial's call, a regression set's), and of
 * a kept trial: each as one JSON text, so that two calls can be compared base by base (rule isolation: a
 * proof's trial has to include the bases of the model's regression set, lab/proof.ts).
 */
export function basesOfCall(a: Record<string, unknown>): string[] {
  if (a.bases !== undefined && a.bases !== null) return readBases(a).map((b) => JSON.stringify(b.base))
  return [JSON.stringify(baseOf1(baseArg(a), a))]
}
export const basesOfKept = (t: KeptTrial): string[] => (t.call.bases?.length ? t.call.bases.map((b) => JSON.stringify(b.base)) : [JSON.stringify(t.call.base)])

function readBases(a: Record<string, unknown>): { name: string; base: CallBase }[] {
  let raw = a.bases
  if (typeof raw === 'string' && raw.trim().startsWith('[')) {
    try {
      raw = JSON.parse(raw)
    } catch {
      /* said below */
    }
  }
  if (!Array.isArray(raw) || !raw.length) throw refuse(`bases arrived as ${Array.isArray(raw) ? 'an empty list' : JSON.stringify(raw)?.slice(0, 60)}, not as a list of bases.`, a, `${HOW} ${BASES_HOW}`)
  if (raw.length > MAX_BASES) throw onMerits(refuse(`bases lists ${raw.length} bases, and a trial holds at most ${MAX_BASES}.`, a))
  const out: { name: string; base: CallBase }[] = []
  for (const [i, x] of raw.entries()) {
    const which = `Base ${i + 1} of bases`
    if (!isObj(x)) throw refuse(`${which} arrived as ${JSON.stringify(x)?.slice(0, 60)}, not as a base.`, a, `${HOW} ${BASES_HOW}`)
    const base = baseOf1(x, a, which)
    let name = asStr(x.name)
    if (name !== undefined && !BASE_NAME.test(name)) throw refuse(`${which} is named "${name}". A base's name is short: letters, digits, spaces, ., - and _ (at most 40).`, a)
    name ??= base.turn ?? (base.workflow !== undefined ? base.workflow.slice(0, 40) : base.script ? `script-${i + 1}` : base.prompt !== undefined ? `prompt-${i + 1}` : `reply-${(base.message ?? 'last').slice(0, 12)}`)
    if (out.some((o) => o.name === name)) {
      if (asStr(x.name)) throw refuse(`Two bases are named "${name}". Each name is used once.`, a)
      name = `${name}-${i + 1}`
    }
    out.push({ name, base })
  }
  return out
}
const BASE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/

// ---------- the variants ----------

/** The options of each change: one, or a sweep's values, each a change of its own named name=value. */
function optionsOf(c: RawChange): Change[] {
  if (!c.values) return [{ name: c.name, what: c.what, find: c.find, put: c.put, text: c.text, to: c.to }]
  return c.values.map((v) => ({ name: `${c.name}=${typeof v === 'string' ? v : JSON.stringify(v)}`, what: c.what, to: v }))
}

function variantsOf(call: Call, resolved: Map<string, Change[]>, a: Record<string, unknown>): Variant[] {
  const groups = call.changes.map((c) => resolved.get(c.name)!)
  const named = (list: Change[]): Variant => ({ name: list.map((c) => c.name).join('+'), changes: list })
  let out: Variant[] = []
  if (call.variants === 'each') out = groups.flat().map((c) => named([c]))
  else if (call.variants === 'all') {
    let combos: Change[][] = [[]]
    for (const g of groups) combos = combos.flatMap((combo) => [combo, ...g.map((c) => [...combo, c])])
    // fewest changes first, in the order the changes were given: word, flow, word+flow
    const at = (c: Change): number => groups.flat().indexOf(c)
    const order = (x: Change[], y: Change[]): number => x.length - y.length || x.map(at).join(',').localeCompare(y.map(at).join(','), undefined, { numeric: true })
    out = combos.filter((x) => x.length).sort(order).map(named)
  } else
    for (const entry of call.variants) {
      let combos: Change[][] = [[]]
      for (const part of entry.split('+').map((p) => p.trim())) {
        const g = call.changes.findIndex((c) => c.name === part)
        const one = groups.flat().find((c) => c.name === part)
        if (g < 0 && !one) throw asBroken(refuse(`variants names "${part}" (in "${entry}"), and no change of the call is named so. The changes: ${groups.flat().map((c) => c.name).join(', ')}.`, a))
        combos = combos.flatMap((combo) => (g >= 0 ? groups[g] : [one!]).map((c) => [...combo, c]))
      }
      for (const combo of combos) {
        const whats = combo.map((c) => c.name.split('=')[0])
        if (new Set(whats).size < whats.length) throw asBroken(refuse(`The variant "${entry}" names one change twice.`, a))
        out.push(named(combo))
      }
    }
  // the same variant listed twice is made once
  out = out.filter((v, i) => out.findIndex((w) => w.name === v.name) === i)
  const count = out.length + (call.baseline ? 1 : 0)
  if (count > MAX_VARIANTS) throw onMerits(refuse(`This call makes ${count} variants${call.baseline ? ', the baseline among them' : ''}, and a trial holds at most ${MAX_VARIANTS}. Fewer values, or variants as a list.`, a))
  return out
}

// ---------- the plan ----------

/** A trial as planned: everything the runner needs, worked out before anything is spent. */
export interface Plan {
  call: Call
  base: st.BaseRecord
  ladder: st.Ladder
  baseline: Variant
  /** The variants of the answer, the baseline first when it is made. */
  variants: Variant[]
  seed: number
  /** Nodes by variant name, one list per run. */
  nodes: Map<string, Node[][]>
  /** What makes two calls the same. */
  key: string
  /** One base of several (slice 6): its name and place. */
  part?: { name: string; index: number }
}

/** Puts a change's words into the text it changes, as far as the base has it: the whole text after the change, and where find found its words. */
async function resolve(c: Change, base: st.BaseRecord, host: st.PlanHost, a: Record<string, unknown>): Promise<Change> {
  const spec = st.whatOf(c.what)
  if (spec.kind === 'value') {
    let value: unknown
    try {
      value = await spec.value!(c.to, host)
    } catch (e) {
      throw refuse(`The change "${c.name}": ${(e as Error).message}`, a)
    }
    const now = spec.current ? await spec.current(base) : undefined
    if (now !== undefined && JSON.stringify(now) === JSON.stringify(value)) throw refuse(`The change "${c.name}" sets ${c.what} to ${JSON.stringify(value)}, which is what the turn has already: it changes nothing.`, a)
    return { ...c, resolved: { value } }
  }
  const before = spec.textOf?.(base)
  if (c.text !== undefined) {
    if (before !== undefined && before.trim() === c.text.trim()) throw refuse(`The text of the change "${c.name}" is the text ${c.what} has already: it changes nothing.`, a)
    try {
      spec.checkText?.(c.text)
    } catch (e) {
      throw refuse(`The change "${c.name}": ${(e as Error).message}`, a)
    }
    return { ...c, resolved: { text: c.text } }
  }
  const where = spec.owns ? `the ${spec.owns.replace('_', ' ')} on record` : c.what
  if (before === undefined || !before.trim())
    throw refuse(`The change "${c.name}" finds words in ${where}, and there is no such text${spec.owns ? ' on record for this turn' : ''}, so there is nothing to find them in. Give the whole text with text.`, a)
  let e: { text: string; view?: st.EditView }
  try {
    e = st.edited(before, c, where)
  } catch (err) {
    throw refuse(`${(err as Error).message} find has to be words that are in it, word for word (trial_options shows the texts of a turn and the wording of each block).`, a)
  }
  try {
    spec.checkText?.(e.text)
  } catch (err) {
    throw refuse(`The change "${c.name}": ${(err as Error).message}`, a)
  }
  return { ...c, resolved: { text: e.text, edit: e.view } }
}

async function baseOf(call: Call, host: TrialHost, a: Record<string, unknown>): Promise<st.BaseRecord> {
  try {
    if (call.base.workflow !== undefined) {
      const b = await st.workflowBase(call.base.workflow, call.base.values ?? {}).catch((e: Error) => {
        throw new Error(/^No workflow named/.test(e.message) ? `there is no saved workflow named "${call.base.workflow}". ${e.message.replace(/^No workflow named "[^"]*"\.?\s*/, '')}` : e.message)
      })
      return b
    }
    if (call.base.prompt !== undefined) return await st.promptBase(call.base.prompt, { negative: call.base.negative, aspect: call.base.aspect as Aspect | undefined })
    if (call.base.script) return await st.scriptBase(call.base.script)
    if (call.base.turn) {
      const kept = await host.keptTurn(call.base.turn)
      return await st.turnBase(call.base.turn, kept.turn, kept.picture)
    }
    return await st.chatBase(call.base.chat!, call.base.message ?? 'last')
  } catch (e) {
    if (e instanceof TrialRefused) throw e
    throw refuse(`The base could not be read: ${(e as Error).message}`, a)
  }
}

/** A trial as planned: one plan per base (one, unless the call has bases), and what makes two calls the same. */
interface Trial {
  call: Call
  parts: Plan[]
  key: string
  /** Several bases: the answer, the card and the sheet go by base. */
  multi: boolean
}

/** Reads and checks a call, and works out every print of every base. Refused in words before anything is spent; a refusal of one base names it. */
async function plan(a: Record<string, unknown>, host: TrialHost, kept?: Call, goingOn = false, saved?: SavedRun): Promise<Trial> {
  const call = readCall(a, kept, goingOn, saved)
  if (!call.bases) {
    const p = await planOne(call, host, a)
    return { call, parts: [p], key: p.key, multi: false }
  }
  const parts: Plan[] = []
  for (const [i, b] of call.bases.entries()) {
    try {
      parts.push(await planOne({ ...call, base: b.base }, host, a, { name: b.name, index: i }))
    } catch (e) {
      if (!(e instanceof TrialRefused)) throw e
      // the refusal of one base names it: a change has to apply to every base
      const r = new TrialRefused(`On the base "${b.name}" (base ${i + 1} of ${call.bases.length}): ${e.message} A change has to apply to every base of a trial: leave that base out, or make it a trial of its own.`)
      r.broken = e.broken
      r.merits = e.merits
      throw r
    }
  }
  const tiles = parts[0].variants.length * parts.length * call.repeats
  if (tiles > MAX_TILES)
    throw onMerits(refuse(`This call makes ${tiles} tiles (${parts[0].variants.length} variant${parts[0].variants.length === 1 ? '' : 's'} on ${parts.length} bases, ${call.repeats} run${call.repeats === 1 ? '' : 's'} each), and a trial makes at most ${MAX_TILES}: past that its answer and its sheet are no longer readable. Fewer bases, variants or repeats.`, a))
  // one seed for every base: run r of every base is on the same seed
  for (const p of parts) p.seed = parts[0].seed
  return { call, parts, key: st.hashOf(['bases', parts.map((p) => [p.part!.name, p.key])]), multi: true }
}

/** The plan of one base. part: which base of several it is. */
async function planOne(call: Call, host: TrialHost, a: Record<string, unknown>, part?: Plan['part']): Promise<Plan> {
  const base = await baseOf(call, host, a)
  // what the base has now (a value equal to it is no change) is read in the base's style, as its stages are made in it
  return st.inBaseStyle(base, () => planOf(base, call, host, a, part))
}

async function planOf(base: st.BaseRecord, call: Call, host: TrialHost, a: Record<string, unknown>, part?: Plan['part']): Promise<Plan> {
  const wf = base.workflow
  if (wf && call.make !== wf.output) throw refuse(`The base is the saved workflow "${wf.name}", which puts out ${wf.output === 'picture' ? 'a picture' : `a ${wf.output}`}, and make is ${call.make}. make is "${wf.output}".`, a)
  if (wf) {
    // what the baseline needs to run at all: a value for every placeholder (the seed is the run's)
    const missing = graphs.placeholdersOf(wf.graph).filter((p) => p !== 'seed' && (wf.values[p] === undefined || wf.values[p] === null))
    if (missing.length) throw refuse(`The saved workflow "${wf.name}" needs values for ${missing.join(', ')}, and the base's values do not give them: the baseline could not run. Give them in the base's values ({"workflow": "${wf.name}", "values": {${missing.map((m) => `"${m}": ...`).join(', ')}}}).`, a)
  }
  if (call.make === 'sound' || call.make === 'voice') {
    const s = sounds.cleanSoundSettings((await getSettings()).sound)
    const slot = call.make === 'sound' ? s.video.workflow : s.voice.workflow
    const named = call.changes.filter((c) => c.what === call.make)
    if (!slot && !wf && (call.baseline || !named.length)) throw refuse(`make is ${call.make}, and no ${call.make === 'sound' ? 'sound workflow for videos' : 'voice workflow'} is set (Settings → Voice & sound), so the baseline has nothing to make it with. Name one with a change of ${call.make} and baseline false, or set one first.`, a)
  }
  // the changes with their words in place, a sweep's values each a change of its own
  const resolved = new Map<string, Change[]>()
  for (const c of call.changes) {
    const options: Change[] = []
    for (const o of optionsOf(c)) options.push(await resolve(o, base, host, a))
    resolved.set(c.name, options)
  }
  for (const c of [...resolved.values()].flat()) {
    const spec = st.whatOf(c.what)
    if (spec.notBuilt) throw refuse(`The change "${c.name}": ${spec.notBuilt}.`, a)
    const isGraph = c.what.startsWith(st.GRAPH_PREFIX)
    const isValue = c.what.startsWith(st.VALUE_PREFIX)
    // a saved workflow is its graph and its values, nothing else
    if (wf) {
      if (!isGraph && !isValue) throw refuse(`The change "${c.name}" changes ${c.what}, and the base is the saved workflow "${wf.name}": its inputs are its placeholders (value:<placeholder>: ${graphs.placeholdersOf(wf.graph).join(', ') || 'it has none'}) and the inputs of its nodes (graph:<node id>.<input>).`, a)
      if (isValue && !graphs.placeholdersOf(wf.graph).includes(c.what.slice(st.VALUE_PREFIX.length))) throw refuse(`The change "${c.name}" gives ${c.what}, and the workflow "${wf.name}" has no such placeholder. It has: ${graphs.placeholdersOf(wf.graph).join(', ') || 'none'}.`, a)
      if (isGraph)
        try {
          graphs.withChanges(wf.graph, { [c.what.slice(st.GRAPH_PREFIX.length)]: c.resolved?.value })
        } catch (e) {
          throw refuse(`The change "${c.name}": ${(e as Error).message.replace(/^set: /, '')}`, a)
        }
      continue
    }
    if (isValue) throw refuse(`The change "${c.name}" gives ${c.what}, a placeholder of a saved workflow, and the base is not one: the app fills the placeholders of a turn's video workflow itself. A turn's video takes graph:<node id>.<input> for an input of its workflow's graph, and its values by name (fps, seconds, ...). A saved workflow is the base {"workflow": "<name>", "values": {...}}.`, a)
    if (isGraph && base.kind === 'prompt') throw refuse(`The change "${c.name}" changes ${c.what}, and a prompt on its own is rendered by the picture workflow in force (or the one picture_workflow names), whose inputs are changed by name (unet, loras, steps, cfg, sampler, scheduler, width, height, aspect, negative), not by graph:.`, a)
    if (isGraph && base.turn) {
      // checked on the graph of the workflow the call names, else the one the video would be made with now
      const named = [...resolved.values()].flat().find((x) => x.what === 'workflow')?.resolved?.value as string | undefined
      const now = named ?? ((await st.videoNowOf(base))?.workflow || undefined)
      const graph = now ? await graphs.loadWorkflow(now).then((w) => w.graph, () => videos.loadVideoWorkflow(now).then((w) => w.graph as graphs.Graph, () => undefined)) : undefined
      if (!graph) throw refuse(`The change "${c.name}" changes ${c.what}, an input of the graph of the video's workflow, and no video workflow is set to make the video with.`, a)
      try {
        graphs.withChanges(graph, { [c.what.slice(st.GRAPH_PREFIX.length)]: c.resolved?.value })
      } catch (e) {
        throw refuse(`The change "${c.name}" changes an input of the graph of the video workflow "${now}": ${(e as Error).message.replace(/^set: /, '')}`, a)
      }
    }
    // a prompt on its own is its caption and its picture's render settings, nothing else
    if (base.kind === 'prompt') {
      const reads = spec.reads({ separate: false, separateSet: false })
      if (c.what === 'references') throw refuse(`The change "${c.name}" sets the reference images, and a prompt on its own is rendered from its text alone: there are none to take away.`, a)
      if (spec.owns !== 'caption' && reads.some((r) => r !== 'picture')) throw refuse(`The change "${c.name}" changes ${c.what}, which bears on the ${reads.join(', ')}, and a prompt on its own has none of that: only the prompt (prompt or caption), the negative prompt and the render settings can change.`, a)
    }
  }
  const variants = variantsOf(call, resolved, a)
  const baseline: Variant = { name: 'baseline', changes: [] }
  // a picture workflow takes what its graph has an input for (styles, slice 2): a variant that asks it for more is refused before anything is made
  if (!wf && base.kind !== 'workflow') {
    const c0 = (await getSettings()).comfy
    for (const v of variants) {
      const named = v.changes.find((c) => c.what === 'picture_workflow')
      // a picture built on reference images (and kept so) is made by the reference workflow
      const onReference = base.image?.mode === 'i2i' && !v.changes.some((c) => c.what === 'references' && c.resolved?.value === 'none')
      const name = named ? String(named.resolved?.value ?? '') : ((onReference ? c0.referenceWorkflow : c0.workflow) ?? '')
      if (!name) continue
      const graph = st.pictureGraphOf(name)
      if (!graph) throw refuse(`The variant "${v.name}" is made with the picture workflow "${name}", which is not in the library.`, a)
      const used = graphs.placeholdersOf(graph)
      const no: string[] = []
      for (const c of v.changes) {
        const value = c.resolved?.value
        if (c.what === 'unet' && !used.includes('model')) no.push(`${c.name} (a model: it has no {{model}}, its graph loads its own)`)
        if (c.what === 'loras' && Array.isArray(value) && (value as LoraUse[]).some((l) => l.strength) && !used.includes('lora')) no.push(`${c.name} (add-ons: it has no slot for them, no node with {{lora}})`)
        for (const k of ['steps', 'cfg', 'sampler', 'scheduler'] as const) if (c.what === k && !used.includes(k)) no.push(`${c.name} (${k}: it has no {{${k}}}, the value is fixed in its graph)`)
      }
      if (no.length) throw refuse(`The variant "${v.name}" is made with the picture workflow "${name}", which takes none of ${no.join(', ')}. Nothing was made: the same call is refused the same way. Try those on a picture workflow that takes them.`, a)
    }
  }
  // a variant changes one text once
  for (const v of variants) {
    const owned = v.changes.map((c) => st.whatOf(c.what).owns).filter(Boolean)
    if (new Set(owned).size < owned.length) throw refuse(`The variant "${v.name}" changes the words of one text twice. Make it one change.`, a)
  }
  const start = st.startOf(base, variants, call.make, call.from)
  if (call.from && start && st.orderOf(start) < st.orderOf(call.from))
    throw refuse(`from is ${call.from}, and a change bears on the ${start}, which comes before it: what a change bears on is made anew whatever from says. Leave from out, or set it at ${start} or earlier.`, a)
  for (const s of call.rewrite)
    if (!start || st.orderOf(s) < st.orderOf(start)) throw refuse(`rewrite lists ${s}, which comes before the earliest stage this trial makes again (${start ?? 'none: it writes nothing'}): it is the record's. from makes it anew, once per run, for every variant.`, a)
  const ladder: st.Ladder = { base, make: call.make, from: call.from, rewrite: call.rewrite, start }
  const all = call.baseline ? [baseline, ...variants] : variants
  const nodes = new Map<string, Node[][]>()
  for (const v of [baseline, ...variants]) nodes.set(v.name, Array.from({ length: call.repeats }, (_, r) => st.nodesOf(ladder, v, r + 1, baseline)))
  // of several bases, or a script: every print made the base's own, and the script's turns before its last put in
  if (part || base.script) placed(nodes, base, [baseline, ...variants], st.hashOf(['base', part?.name ?? '', call.base]))
  // what this build cannot make: a stage that has no maker
  for (const v of all)
    for (const n of nodes.get(v.name)![0]) {
      if (n.how !== 'made') continue
      const maker = st.makerOf(n.stage)
      if (!maker) {
        const why = n.changes.length ? `${n.changes.map((c) => c.name).join(', ')} bear${n.changes.length > 1 ? '' : 's'} on it` : start === n.stage ? 'the trial makes the turn anew from it' : `it comes after the ${st.MADE_FROM[n.stage]}, which the trial makes again`
        throw refuse(`The variant "${v.name}" needs the ${n.stage} made again (${why}), and this build of the trial has no way to make the ${n.stage}.`, a)
      }
    }
  // no variant without a difference: its prints up to make are the baseline's or another variant's
  const printsOf = (v: Variant): string => nodes.get(v.name)![0].map((n) => n.print).join('|')
  for (const [i, v] of variants.entries()) {
    const same = [baseline, ...variants.slice(0, i)].find((w) => printsOf(w) === printsOf(v))
    if (!same) continue
    const view = st.variantView(base, v)
    const reasons = v.changes.map((c) => {
      const b = st.bearsOn(c, view, call.make)
      const spec = st.whatOf(c.what)
      const all = spec.reads(view).map((s) => st.folded(s, view))
      if (!b.reads.length && !b.owns) return `${c.name} bears on ${all.join(', ') || 'nothing a turn makes'}, which ${all.length > 1 ? 'come' : 'comes'} after ${call.make} (make)`
      return `${c.name} bears on ${[...b.reads, ...(b.owns ? [b.owns] : [])].join(', ')}`
    })
    throw refuse(`The variant "${v.name}" would be made exactly as ${same.name === 'baseline' ? 'the baseline' : `the variant "${same.name}"`}: ${reasons.join('; ')}. A variant without a difference is a change that was lost or that bears on nothing that is made.${call.rewrite.length ? '' : ' A written text after a rendered stage stays as the baseline has it unless rewrite lists it.'}`, a)
  }
  const seed = call.seed ?? Math.floor(Math.random() * 2 ** 31)
  const key = st.hashOf({
    base: call.base,
    make: call.make,
    from: call.from ?? null,
    rewrite: call.rewrite,
    repeats: call.repeats,
    seed: call.seed ?? null,
    baseline: call.baseline,
    // what is made: the prints of every variant and run, which hold the record's texts and every change's words
    prints: all.map((v) => [v.name, nodes.get(v.name)!.map((runs) => runs.map((n) => n.print))])
  })
  return { call, base, ladder, baseline, variants: all, seed, nodes, key, ...(part ? { part } : {}) }
}

/**
 * Makes a base's prints its own, for a trial of several bases (the record's prints carry the base, but
 * a text written anew is printed by what it is made from, which would be the same on two bases), and
 * puts a script's turns before its last in front of its last turn's nodes: per run, a chain of turns
 * (each the reply and the direction to one message), one chain for every variant whose changes do not
 * bear on those turns, and one of its own for a variant whose changes do (historyChanges). Each node
 * of the last turn is made in the chat its chain ends in, and its print holds the chain's.
 */
function placed(nodes: Map<string, Node[][]>, base: st.BaseRecord, variants: Variant[], salt: string): void {
  const turns = base.script ? base.script.messages.length - 1 : 0
  const chains = new Map<string, Node>()
  const changesOf = new Map(variants.map((v) => [v.name, st.historyChanges(base, v)]))
  const historyOf = (variant: string, run: number): Node | undefined => {
    if (!turns) return undefined
    const changes = changesOf.get(variant) ?? []
    const said = changes.map((c) => [c.what, c.resolved?.text ?? null, c.resolved?.value ?? null]).sort((x, y) => String(x[0]).localeCompare(String(y[0])))
    const key = `${st.hashOf(said)}|${run}`
    const had = chains.get(key)
    if (had) return had
    let last: Node | undefined
    for (let k = 1; k <= turns; k++) {
      const before: Node | undefined = last
      last = { stage: 'direction', how: 'made', changes, chain: [], run, variant: changes.length ? variant : 'baseline', script: k, history: before, print: st.hashOf(['script', k, said, run, before?.print ?? '', salt]) }
    }
    chains.set(key, last!)
    return last
  }
  const seen = new Set<Node>()
  const visit = (n: Node): void => {
    if (seen.has(n)) return
    seen.add(n)
    for (const c of n.chain) visit(c)
    if (n.from) visit(n.from)
    n.history = historyOf(n.variant, n.run)
    n.print = n.how === 'kept' ? n.from!.print : st.hashOf([n.print, salt, n.history?.print ?? ''])
  }
  for (const lines of nodes.values()) for (const line of lines) for (const n of line) visit(n)
}

// ---------- kept trials ----------

export interface KeptTrial {
  id: string
  at: string
  /** When it was no longer being made (finished or stopped). */
  ended?: string
  key: string
  /** Being made: its number is taken. */
  making?: boolean
  /** The owner stopped it: it holds what was finished, and the same call again (or of with it) goes on from there. */
  stopped?: boolean
  call: Call
  seed: number
  /** Every stage result it made or read, by print. */
  results: Record<string, StageResult>
  answer?: Record<string, unknown>
  /** What the owner's card shows of it (kept since slice 4; a trial kept before has none, and its row stays a plain one). */
  layout?: TrialLayout
  /** A blind trial: the order its tiles are shown in, and the names they are served by, until the labels are back; and whether they are. */
  blind?: TrialBlind
}

/** The tiles of a trial and what the card says of its plan, worked out when it takes its number. */
export interface TrialLayout {
  /** What it is made from, in words. */
  base: string
  make: TurnStage
  shows: 'picture' | 'video' | 'sound' | 'text'
  repeats: number
  variants: { name: string; changes: LabTrialChange[] }[]
  /** A tile per variant and run (and base), in the plan's order: the stages its line goes through, by print (a stage kept as the baseline has it is the baseline's print; a script's earlier turns first, marked with their message). */
  tiles: { key: string; base?: string; variant: string; run: number; line: { stage: TurnStage; print: string; how: Node['how']; script?: number }[] }[]
  /** Several bases (slice 6): each one's name and what it is, in words. The card groups by base, then variant. */
  bases?: { name: string; base: string }[]
  estimate: { renders: number; writings: number; gpuSeconds: number }
}

export interface TrialBlind {
  /** The tiles' keys in the order the card shows them: a shuffle, kept so that it stays the same over reloads. */
  order: string[]
  /** The name each tile's media is served by: random, so it says nothing of the variant or of the order it was made in. */
  tokens: Record<string, string>
  revealed?: 'verdicts' | 'owner'
  revealedAt?: string
}

const trialFile = (dir: string, id: string): string => join(dir, `${id}.json`)

/** The trials being made now, as they stand in memory: the card reads them, and a reveal while one is made changes the very record that is written. */
const making = new Map<string, KeptTrial>()
const makingKey = (dir: string, id: string): string => `${dir}|${id}`

/** A kept trial as it stands: the one being made, else as kept on disk. */
export async function trialRecord(dir: string, id: string): Promise<KeptTrial | undefined> {
  if (!/^trl-\d+$/.test(id)) return undefined
  return making.get(makingKey(dir, id)) ?? readTrial(dir, id)
}

/** The blind trials of a session folder, and whether each one's labels are back. */
export async function blindStates(dir: string): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>()
  for (const id of await keptTrials(dir)) {
    const t = await trialRecord(dir, id)
    if (t?.call.blind) out.set(id, !!t.blind?.revealed)
  }
  return out
}

/** Gives a blind trial its labels back (every tile has a verdict, or the owner pressed Reveal), and keeps that with it. Nothing for a trial that is not blind; the record either way. */
export async function revealTrial(dir: string, id: string, by: 'verdicts' | 'owner'): Promise<KeptTrial | undefined> {
  return queueOf(dir)(async () => {
    const t = making.get(makingKey(dir, id)) ?? (await readTrial(dir, id))
    if (!t?.call.blind) return t
    if (t.blind?.revealed) return t
    t.blind = { ...(t.blind ?? { order: [], tokens: {} }), revealed: by, revealedAt: new Date().toISOString() }
    await writeFile(trialFile(dir, id), JSON.stringify(t), 'utf8')
    return t
  })
}

/** A shuffle and a random name per tile, for a blind trial. */
function blindOf(layout: TrialLayout): TrialBlind {
  // of several bases, each base's tiles are shuffled among themselves and the bases stay in their order
  const order: string[] = []
  for (const base of layout.bases?.map((b) => b.name) ?? [undefined]) {
    const keys = layout.tiles.filter((t) => t.base === base).map((t) => t.key)
    for (let i = keys.length - 1; i > 0; i--) {
      const j = randomInt(i + 1)
      ;[keys[i], keys[j]] = [keys[j], keys[i]]
    }
    order.push(...keys)
  }
  return { order, tokens: Object.fromEntries(layout.tiles.map((t) => [t.key, randomBytes(9).toString('base64url')])) }
}
const keptTrials = async (dir: string): Promise<string[]> =>
  (await readdir(dir).catch(() => [] as string[]))
    .filter((n) => /^trl-\d+\.json$/.test(n))
    .map((n) => n.slice(0, -5))
    .sort()

async function readTrial(dir: string, id: string): Promise<KeptTrial | undefined> {
  return readFile(trialFile(dir, id), 'utf8').then(
    (t) => JSON.parse(t) as KeptTrial,
    () => undefined
  )
}

/** One thing at a time: numbers are taken by reading what is there, so two takers must not overlap. */
function serial(): <T>(job: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve()
  return <T>(job: () => Promise<T>): Promise<T> => {
    const next = last.then(job, job)
    last = next.catch(() => undefined)
    return next
  }
}
const inTurn = new Map<string, <T>(job: () => Promise<T>) => Promise<T>>()
const queueOf = (dir: string): (<T>(job: () => Promise<T>) => Promise<T>) => {
  let q = inTurn.get(dir)
  if (!q) inTurn.set(dir, (q = serial()))
  return q
}

/** Takes the next trial number and keeps the trial under it, as made by make; it is in memory as being made from then on. */
async function reserveTrial(dir: string, make: (id: string) => KeptTrial): Promise<KeptTrial> {
  return queueOf(dir)(async () => {
    await mkdir(dir, { recursive: true })
    const id = `trl-${String(Math.max(0, ...(await keptTrials(dir)).map((n) => Number(n.slice(4)))) + 1).padStart(3, '0')}`
    const t = make(id)
    await writeFile(trialFile(dir, id), JSON.stringify(t), 'utf8')
    making.set(makingKey(dir, id), t)
    return t
  })
}

/**
 * After a server restart: every trial of the session that was being made is kept as stopped, with
 * what it had finished (written as each result came), so that the same call again goes on from it and
 * makes only what it lacks. The ids of those trials.
 */
export async function markInterrupted(dir: string): Promise<string[]> {
  return queueOf(dir)(async () => {
    const out: string[] = []
    for (const id of await keptTrials(dir)) {
      const t = await readTrial(dir, id)
      if (!t?.making) continue
      t.making = undefined
      t.stopped = true
      t.ended ??= new Date().toISOString()
      await writeFile(trialFile(dir, id), JSON.stringify(t), 'utf8')
      out.push(id)
    }
    return out
  })
}

/** How many results a kept trial holds, for words about it. */
export async function trialHolds(dir: string, id: string): Promise<number | undefined> {
  const t = await readTrial(dir, id)
  return t ? Object.keys(t.results).length : undefined
}

/**
 * A job of a trial that ComfyUI finished after a server restart, stored in the session by then
 * (session.ts recover): when it was the whole of a video, a sound, a voice or a saved workflow's
 * output, it is written into the trial as that stage's result, so the same call again goes on without
 * rendering it. A picture is not written in (the stages after it need the turn it belongs to): the
 * same call renders nothing for it all the same, since the session has that very job (renderPrint).
 * Says what was done, in words, or nothing.
 */
export async function collected(dir: string, info: Record<string, unknown>, media: string): Promise<string | undefined> {
  const id = typeof info.trial === 'string' ? info.trial : undefined
  const print = typeof info.print === 'string' ? info.print : undefined
  const stage = typeof info.stage === 'string' ? (info.stage as TurnStage) : undefined
  if (!id || !print || !stage) return undefined
  const kind = info.kind as TrialRender['kind']
  if (kind === 'picture' || !info.whole) return `It belongs to ${id}; the same call again finds it in the session and does not render it again.`
  return queueOf(dir)(async () => {
    const t = await readTrial(dir, id)
    if (!t) return undefined
    t.results[print] = {
      print,
      stage,
      how: 'made',
      text: media,
      render: { kind, image: media, seed: typeof info.seed === 'number' ? info.seed : 0, renderPrint: String(info.renderPrint ?? ''), workflow: typeof info.workflow === 'string' ? info.workflow : undefined, group: '', note: 'ComfyUI finished it after the server restarted; it was collected into the trial then.' }
    }
    await writeFile(trialFile(dir, id), JSON.stringify(t), 'utf8')
    return `It was collected into ${id} as its ${stage}: the same call again goes on from it without rendering it.`
  })
}

// ---------- running ----------

/** At most n of these at a time. */
function pool(n: number): <T>(job: () => Promise<T>) => Promise<T> {
  let running = 0
  const waiting: (() => void)[] = []
  return async <T>(job: () => Promise<T>): Promise<T> => {
    if (running >= n) await new Promise<void>((r) => waiting.push(r))
    running++
    try {
      return await job()
    } finally {
      running--
      waiting.shift()?.()
    }
  }
}

const round = (n: number, d = 6): number => Math.round(n * 10 ** d) / 10 ** d

/** One render at a time on this PC, whichever trial asks: ComfyUI is handed a job, and the next one only when it is done, so a picture of the owner's chat goes in between and never waits behind a queue. */
const oneRender = serial()

interface LineJob {
  group: string
  /** Settles the work when its turn has come and renders it: bound to the context of the maker that asked (its trial inputs, its metering). */
  run: () => Promise<Omit<TrialRender, 'group'>>
  resolve: (r: TrialRender) => void
  reject: (e: unknown) => void
}

/**
 * The render line of a rendered stage. It waits until every job the plan needs of the stage has come
 * (or was withdrawn: what it is made from failed, or a kept trial has it), then renders them one at a
 * time, grouped by what they load: the groups in the order the plan first needs them, the jobs of a
 * group in plan order, so that each model is loaded once. With release on, ComfyUI is asked after a
 * group's last job to let go of its models, and how long that took is kept on that job.
 */
class RenderLine {
  private readonly open: Set<string>
  private readonly waiting = new Map<string, LineJob>()
  private started = false
  /** Jobs that were rendered (not found rendered already). */
  rendered = 0
  constructor(
    private readonly order: string[],
    private readonly host: TrialHost,
    /** The trial's id, kept with every job it hands ComfyUI. */
    private readonly trial: string,
    private readonly stage: TurnStage,
    /** The render in hand: its print when its turn has come, nothing when it is over. */
    private readonly inHand?: (print: string | undefined) => void
  ) {
    this.open = new Set(order)
  }

  ask(print: string, r: { group: string; work: () => Promise<st.RenderWork>; info: Record<string, unknown> }): Promise<TrialRender> {
    const info = { ...r.info, trial: this.trial, print, stage: this.stage }
    // the work runs when its turn comes, from whichever maker's call started the line: it is bound to the context of its own maker here
    const run = AsyncResource.bind(async () => this.host.renderWork(await r.work(), info))
    return new Promise<TrialRender>((resolve, reject) => {
      this.waiting.set(print, { group: r.group, run, resolve, reject })
      this.open.delete(print)
      this.next()
    })
  }

  withdraw(print: string): void {
    if (this.open.delete(print)) this.next()
  }

  private next(): void {
    if (this.started || this.open.size) return
    this.started = true
    void this.drain()
  }

  private async drain(): Promise<void> {
    const at = (p: string): number => this.order.indexOf(p)
    const prints = [...this.waiting.keys()].sort((a, b) => at(a) - at(b))
    const groups = [...new Set(prints.map((p) => this.waiting.get(p)!.group))]
    const groupAt = (p: string): number => groups.indexOf(this.waiting.get(p)!.group)
    prints.sort((a, b) => groupAt(a) - groupAt(b) || at(a) - at(b))
    let renderedInGroup = false
    for (const [i, print] of prints.entries()) {
      const w = this.waiting.get(print)!
      const last = i === prints.length - 1 || groupAt(prints[i + 1]) !== groupAt(print)
      if (this.host.signal.aborted) {
        w.reject(new Error('Stopped by the owner before it was rendered.'))
        continue
      }
      try {
        // the job in hand stays so until the next one's turn comes: its tile shows it being made until its result is kept
        const made = await oneRender(async () => {
          this.inHand?.(print)
          return await w.run()
        })
        const r: TrialRender = { ...made, group: w.group }
        if (!r.sameAs) {
          this.rendered++
          renderedInGroup = true
        }
        if (last && renderedInGroup && this.host.release) r.releaseSeconds = await oneRender(() => this.host.release!()).catch(() => undefined)
        w.resolve(r)
      } catch (e) {
        w.reject(e)
      }
      if (last) renderedInGroup = false
    }
  }
}

/** Every node the variants' lines need, each print once, in the order the plan first needs it (what a node is made from before the node; a script's earlier turns before its last). Of several plans (bases), base after base. */
function reachable(ps: Plan | Plan[]): Node[] {
  const seen = new Set<string>()
  const out: Node[] = []
  const walk = (n: Node): void => {
    if (seen.has(n.print)) return
    if (n.history) walk(n.history)
    for (const c of n.chain) walk(c)
    if (n.from) walk(n.from)
    if (seen.has(n.print)) return
    seen.add(n.print)
    out.push(n)
  }
  for (const p of Array.isArray(ps) ? ps : [ps]) for (const v of p.variants) for (const line of p.nodes.get(v.name)!) for (const n of line) walk(n)
  return out
}

/** Which plan (base) each print is of. */
function plansByPrint(ps: Plan[]): Map<string, Plan> {
  const out = new Map<string, Plan>()
  for (const p of ps) for (const n of reachable(p)) if (!out.has(n.print)) out.set(n.print, p)
  return out
}

const isReused = (reused: Record<string, StageResult>, print: string): boolean => !!reused[print] && !reused[print].failed

/** Makes every result the plan needs, each print once. reused: results of a kept trial, by print. */
async function runPlan(
  ps: Plan[],
  host: TrialHost,
  id: string,
  reused: Record<string, StageResult>,
  saved: (results: Record<string, StageResult>) => Promise<void>,
  /** What is being made now changed: a writing started or ended, a render's turn came or it ended. */
  onLive?: (live: TrialLive) => void
): Promise<{ results: Map<string, StageResult>; renders: number; stopped: boolean }> {
  const memo = new Map<string, Promise<StageResult>>()
  const done = new Map<string, StageResult>()
  const limit = pool(AT_ONCE)
  const keep = queueOf(host.dir)
  const planOf = plansByPrint(ps)
  const p0 = ps[0]
  const named = (n: Node): string => {
    const p = planOf.get(n.print) ?? p0
    return `${p.part ? `${p.part.name}: ` : ''}${n.variant} run ${n.run}${n.script ? `, message ${n.script} of the script` : ''}`
  }
  const label = (n: Node): string => `${id}, ${named(n)}`
  const writing = new Set<string>()
  let rendering: string | undefined
  // a render ComfyUI has finished, whose result is being kept while the next one starts: its tile is still being made
  const keeping = new Set<string>()
  const told = (): void => onLive?.({ writing: [...writing], rendering, keeping: [...keeping] })
  // a render line for each rendered stage, with the jobs it waits for in plan order
  const orders = new Map<TurnStage, string[]>()
  for (const n of reachable(ps)) if (n.how === 'made' && !n.script && !st.isWritten(n.stage) && !isReused(reused, n.print)) orders.set(n.stage, [...(orders.get(n.stage) ?? []), n.print])
  const inHand = (print: string | undefined): void => {
    if (rendering && rendering !== print && !done.has(rendering)) keeping.add(rendering)
    rendering = print
    told()
  }
  const lines = new Map([...orders].map(([stage, order]) => [stage, new RenderLine(order, host, id, stage, inHand)]))

  const finish = async (r: StageResult): Promise<StageResult> => {
    done.set(r.print, r)
    await saved(Object.fromEntries(done))
    return r
  }

  /** Keeps a text the trial wrote in the session: a turn as far as it is written, with its picture when it has one (trn-), a motion prompt (prm-). */
  const kept = async (r: StageResult, p: Plan, at?: number): Promise<string | undefined> => {
    if (r.failed && !r.text) return undefined
    // a turn of a script before its last is kept at its own place in the script's chat
    if (at !== undefined && r.swipe) return keep(() => host.keepTurn({ chat: p.base.chat, index: at, swipe: st.swipeUpTo(r.swipe!, 'direction') }, `${id} ${r.madeFor ?? ''}`.trim()))
    if (r.stage === 'motion_prompt' && r.motion)
      return keep(() =>
        host.keepPrompt({ chat: p.base.chat, message: p.base.message, turn: p.base.turnId, prompts: r.motion!.prompts, line: r.motion!.line, tags: r.motion!.tags, toldAs: r.motion!.toldAs, workflow: r.motion!.workflow })
      )
    if (r.swipe && p.base.kind !== 'prompt') return keep(() => host.keepTurn({ chat: p.base.chat, message: p.base.message, index: p.base.index, swipe: st.swipeUpTo(r.swipe!, r.stage) }, `${id} ${r.madeFor ?? ''}`.trim(), r.render?.image))
    return undefined
  }

  const resultOf = (n: Node): Promise<StageResult> => {
    // a text kept as the baseline has it is the baseline's result: the same print
    if (n.how === 'kept') return resultOf(n.from!)
    let r = memo.get(n.print)
    if (!r) {
      // a rendered job that ends without asking its line for a turn gives its place up, so that the line does not wait for it
      r = produce(n).finally(() => lines.get(n.stage)?.withdraw(n.print))
      memo.set(n.print, r)
    }
    return r
  }

  /** The turns of a script a node is made after, as the trial made them: the chat it is made in. */
  const historyOf = async (n: Node, p: Plan): Promise<{ chats?: Record<string, Chat>; failed?: string }> => {
    if (!p.base.script) return {}
    const made: StageResult[] = []
    for (let h: Node | undefined = n.history; h; h = h.history) made.unshift(await resultOf(h))
    const bad = made.findIndex((r) => r.failed || !r.swipe)
    if (bad >= 0) return { failed: `Not made: message ${bad + 1} of the script, which comes before it, failed.` }
    return { chats: { [p.base.chat]: st.scriptChat(p.base, made.map((r) => r.swipe!), n.script ?? p.base.script.messages.length) } }
  }

  const produce = async (n: Node): Promise<StageResult> => {
    const again = reused[n.print]
    if (again && !again.failed) return finish(again)
    const p = planOf.get(n.print) ?? p0
    const madeFor = named(n)
    if (n.how === 'record') {
      const swipe = p.base.turn?.swipe
      const text = n.stage === 'picture' ? 'the picture on record' : (p.base.texts[n.stage] ?? '')
      return finish({ print: n.print, stage: n.stage, how: 'record', text, swipe: n.stage !== 'motion_prompt' ? swipe : undefined, id: p.base.turnId ?? (p.base.message ? `the chat's reply ${p.base.message}` : undefined) })
    }
    if (n.how === 'passed') {
      const d = await resultOf(n.from!)
      if (d.failed) return finish({ print: n.print, stage: n.stage, how: 'passed', text: '', failed: `Not made: the direction it is part of failed.`, madeFor })
      return finish({ print: n.print, stage: n.stage, how: 'passed', text: st.captionOf(d.swipe), swipe: d.swipe, id: d.id, expects: undefined, madeFor })
    }
    if (n.how === 'edited') {
      const b = await resultOf(n.from!)
      if (b.failed) return finish({ print: n.print, stage: n.stage, how: 'edited', text: '', failed: `Not made: the ${n.stage} its words go into failed.`, madeFor })
      try {
        const r = st.editResult(b, n.changes[0], n.print)
        r.madeFor = madeFor
        r.models = undefined
        r.charged = r.tokensRead = r.tokensWritten = r.calls = r.seconds = undefined
        r.expects = undefined
        r.id = await kept(r, p)
        return finish(r)
      } catch (e) {
        return finish({ print: n.print, stage: n.stage, how: 'edited', text: '', failed: `${(e as Error).message} (It was written anew for this run, so the words are not those of the record.)`, madeFor })
      }
    }
    // made: from the results before it, with the inputs of the changes that bear on it, in the chat its script has so far
    const chain = await Promise.all(n.chain.map(resultOf))
    const broken = chain.find((c) => c.failed && !c.text)
    if (broken) return finish({ print: n.print, stage: n.stage, how: 'made', text: '', failed: `Not made: the ${broken.stage} it is made from failed.`, madeFor })
    const held = await historyOf(n, p)
    if (held.failed) return finish({ print: n.print, stage: n.stage, how: 'made', text: '', failed: held.failed, madeFor })
    const maker: st.StageMaker = n.script ? { stage: n.stage, kind: 'written', make: (job) => st.scriptTurn(job.base, n.script!, job.seed, job.signal) } : st.makerOf(n.stage)!
    const inputs = st.inputsOf(n.changes)
    const usage = { charged: 0, priced: false, read: 0, written: 0, calls: 0, models: new Set<string>() }
    // a rendered stage waits on its render line, not among the few text writings at a time: it would hold their places while it waits
    const run = maker.kind === 'rendered' ? <T>(job: () => Promise<T>): Promise<T> => job() : limit
    const stageHost: st.StageHost = {
      render: (r) => {
        const line = lines.get(n.stage)
        if (!line) throw new Error(`The ${n.stage} has no render line: it was not planned to be rendered.`)
        return line.ask(r.print, r)
      },
      imageBytes: (image) => host.imageBytes(image),
      videoFile: (video) => host.videoFile(video)
    }
    return run(async () => {
      const started = Date.now()
      // a text being written shows on the tiles it is for; a render shows when its turn on the line has come
      const written = maker.kind !== 'rendered'
      if (written) {
        writing.add(n.print)
        told()
      }
      try {
        const out = await calls.metered(
          (model, u) => {
            usage.calls++
            usage.models.add(model)
            usage.read += u?.prompt_tokens ?? 0
            usage.written += u?.completion_tokens ?? 0
            if (typeof u?.cost === 'number') {
              usage.charged += u.cost
              usage.priced = true
            }
          },
          () =>
            st.withInputs(
              label(n),
              inputs,
              () =>
                maker.make({
                stage: n.stage,
                print: n.print,
                label: label(n),
                host: stageHost,
                base: p.base,
                chain: Object.fromEntries(chain.map((c) => [c.stage, c])),
                inputs,
                view: st.variantView(p.base, { name: n.variant, changes: n.changes }),
                make: p.call.make,
                rewrite: p.call.rewrite.includes(n.stage),
                seed: p.seed + n.run - 1,
                signal: host.signal
              }),
              held.chats,
              p.base
            )
        )
        const r: StageResult = {
          ...out,
          print: n.print,
          stage: n.stage,
          how: 'made',
          madeFor,
          models: usage.models.size ? [...usage.models] : out.models,
          charged: usage.priced ? round(usage.charged) : undefined,
          tokensRead: usage.read,
          tokensWritten: usage.written,
          calls: usage.calls,
          // a render's own seconds, not the time it waited for its turn on the line
          seconds: out.render ? out.render.seconds : Math.round((Date.now() - started) / 100) / 10
        }
        r.id = await kept(r, p, n.script ? p.base.script!.start.messages.length + 2 * (n.script - 1) + 1 : undefined)
        return finish(r)
      } catch (e) {
        if (host.signal.aborted) throw e
        return finish({ print: n.print, stage: n.stage, how: 'made', text: '', failed: (e as Error).message, madeFor, seconds: Math.round((Date.now() - started) / 100) / 10 })
      } finally {
        if (written && writing.delete(n.print)) told()
        if (!written && keeping.delete(n.print)) told()
      }
    })
  }

  // the variants side by side, each run's chain up to make, on every base; a failed one does not stop the others, and a stop keeps what was finished
  await Promise.allSettled(ps.flatMap((p) => p.variants.flatMap((v) => p.nodes.get(v.name)!.map((runs) => Promise.all(runs.map(resultOf))))))
  return { results: done, renders: [...lines.values()].reduce((sum, l) => sum + l.rendered, 0), stopped: host.signal.aborted }
}

// ---------- what a trial is expected to take ----------

/** What a render is expected to take when nothing like it was timed yet. */
const FIRST_RENDER_GUESS = 40

interface Estimate {
  /** Renders it will ask ComfyUI for (a job this session has already is not rendered: it may come out fewer). A video, a sound and a voice count as one render each. */
  renders: number
  /** Of the renders: videos (a video given sound counted once more, as a sound). */
  videos: number
  sounds: number
  /** Text model calls: every text it writes (an edit and the record are no call; a sound prompt is one). */
  writings: number
  /** Seconds of the graphics card, from what the same work took the last time (timing.ts). */
  gpuSeconds: number
  /** Groups of renders that load the same models. */
  groups: number
}

/** What a voice is expected to take when nothing like it was timed yet, and a sound. */
const FIRST_VOICE_GUESS = 20
const FIRST_SOUND_GUESS = 30

/** What the plan is expected to take, counting only what a kept trial it builds on does not have. */
async function estimateOf(ps: Plan | Plan[], reused: Record<string, StageResult>): Promise<Estimate> {
  const out: Estimate = { renders: 0, videos: 0, sounds: 0, writings: 0, gpuSeconds: 0, groups: 0 }
  const list = Array.isArray(ps) ? ps : [ps]
  const nodes = reachable(list).filter((n) => n.how === 'made' && !isReused(reused, n.print))
  if (!nodes.length) return out
  const planOf = plansByPrint(list)
  const settings = await getSettings()
  const groups = new Set<string>()
  const baseJobs = new Map<Plan, comfy.RenderJob>()
  const sound = sounds.cleanSoundSettings(settings.sound)
  for (const n of nodes) {
    const p = planOf.get(n.print) ?? list[0]
    let base = baseJobs.get(p)
    const wf = p.base.workflow
    const quality = p.base.turn?.swipe.videoQuality === 'high' ? 'high' : undefined
    // a turn of a script before its last: the writer and the director, two calls
    if (n.script) {
      out.writings += 2
      continue
    }
    if (st.isWritten(n.stage)) {
      if (!n.free) out.writings++
      continue
    }
    out.renders++
    const values = st.inputsOf(n.changes).values
    if (wf) {
      // a saved workflow: as long as the same graph took the last time (its seed aside)
      const rv = values.render ?? {}
      const graph = await graphs.fill(graphs.withChanges(wf.graph, rv.set), { seed: 0, ...wf.values, ...rv.values }, async (id) => id).catch(() => undefined)
      groups.add(wf.name)
      out.gpuSeconds += timing.expected(graph ? comfy.graphKey(graph) : `workflow:${wf.name}`, wf.output === 'video' ? 90 : FIRST_RENDER_GUESS)
      if (wf.output === 'video') out.videos++
      continue
    }
    if (n.stage === 'picture') {
      base ??= await st.baseJob(p.base)
      baseJobs.set(p, base)
      const rv = values.render ?? {}
      const [aw, ah] = rv.aspect ? comfy.sizeOf(settings, rv.aspect) : [base.width, base.height]
      const job: comfy.RenderJob = { ...base, unet: rv.unet ?? base.unet, loras: rv.loras ?? base.loras, width: rv.width ?? aw, height: rv.height ?? ah, steps: rv.steps, references: rv.references === 'none' ? undefined : base.references }
      groups.add([job.unet, ...(job.loras ?? []).map((l) => `${l.name}@${l.strength}`), job.references ? 'i2i' : 't2i'].join('+'))
      out.gpuSeconds += timing.expected(comfy.imageKey(settings, job), FIRST_RENDER_GUESS)
      continue
    }
    if (n.stage === 'video' && p.base.turn) {
      // as long as a video of the same workflow, size and length took the last time, every part and the join counted
      const v = values.video ?? {}
      const motion = p.base.turn.swipe.image?.video
      const now = await pipeline.videoNow(p.base.turn.swipe, p.base.image ?? (await st.baseJob(p.base)), {
        quality: values.quality === 'high' ? 'high' : values.quality === 'standard' ? undefined : quality,
        workflow: v.workflow,
        extendWorkflow: v.extendWorkflow,
        numbers: v.numbers,
        parts: v.parts ?? (st.inLine(p.call.make, 'motion_prompt') && p.ladder.start && st.orderOf(p.ladder.start) > st.orderOf('motion_prompt') ? motion?.parts?.length || undefined : undefined),
        end: !!v.end
      })
      groups.add(`video: ${v.workflow ?? (now.rulesets ? 'the rulesets\' choice' : now.workflow)}`)
      out.videos++
      out.gpuSeconds += now.seconds
      continue
    }
    if (n.stage === 'sound') {
      const name = values.sound ?? sound.video.workflow
      groups.add(`sound: ${name}`)
      out.sounds++
      // its prompt is written unless the variant gives one
      if (!values.soundPrompt) out.writings++
      out.gpuSeconds += timing.expected(sounds.soundKey({ workflow: name }, 5), FIRST_SOUND_GUESS)
      continue
    }
    if (n.stage === 'voice') {
      const name = values.voice ?? sound.voice.workflow
      groups.add(`voice: ${name}`)
      out.sounds++
      out.gpuSeconds += timing.expected(`voice:${name}`, FIRST_VOICE_GUESS)
    }
  }
  out.groups = groups.size
  out.gpuSeconds = Math.round(out.gpuSeconds)
  return out
}

const minutesOf = (seconds: number): number => Math.round((seconds / 60) * 10) / 10

function estimateView(e: Estimate, askMinutes: number): Record<string, unknown> {
  return {
    renders: e.renders,
    ...(e.videos ? { ofWhichVideos: e.videos } : {}),
    ...(e.sounds ? { ofWhichSounds: e.sounds } : {}),
    textCalls: e.writings,
    ...(e.renders
      ? {
          graphicsCardMinutes: minutesOf(e.gpuSeconds),
          groupsOfRenders: e.groups,
          howEstimated: `Each render as long as the same work took the last time on this PC: a picture of the same model, size and steps (${FIRST_RENDER_GUESS} seconds when none was timed yet), a video of the same workflow, size and length with every part and the join (90 seconds a part when none was timed), a saved workflow's graph by its nodes and their numbers. A video counts as one render, however many parts it has. One render at a time; the owner's own pictures and videos go in between.`,
          asksTheOwner:
            e.gpuSeconds / 60 > askMinutes
              ? `yes: it is expected to take more than ${askMinutes} minutes of the graphics card, the owner's limit for a trial that runs without asking (Settings, Lab, Advanced: limits). It runs only on their yes.`
              : `no: within the owner's limit of ${askMinutes} minutes`
        }
      : {})
  }
}

// ---------- measures ----------

const wordsOf = (t: string): Set<string> => new Set(t.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [])

/** How far apart two texts are in their words: the share of the words either uses that only one of them uses (0: the same words, 1: none in common). */
export function wordDistance(a: string, b: string): number {
  const x = wordsOf(a)
  const y = wordsOf(b)
  if (!x.size && !y.size) return 0
  let shared = 0
  for (const w of x) if (y.has(w)) shared++
  return 1 - shared / (x.size + y.size - shared)
}

const mean = (xs: number[]): number | undefined => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : undefined)
const r2 = (n: number | undefined): number | undefined => (n === undefined ? undefined : Math.round(n * 100) / 100)

/** How much the runs of one variant differ among themselves: the mean distance of every pair of its runs. */
function spread(texts: string[]): number | undefined {
  const d: number[] = []
  for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) d.push(wordDistance(texts[i], texts[j]))
  return mean(d)
}

/** The picture of each variant and run: the result of its line's picture stage, when the trial made pictures. */
function picturesOf(p: Plan, results: Map<string, StageResult>): Map<string, StageResult[]> | undefined {
  if (st.orderOf(p.call.make) < st.orderOf('picture')) return undefined
  const out = new Map<string, StageResult[]>()
  let any = false
  for (const v of p.variants) {
    const runs: StageResult[] = []
    for (const line of p.nodes.get(v.name)!) {
      const n = line.find((x) => x.stage === 'picture')
      const r = n ? results.get(n.print) : undefined
      if (n?.how === 'made') any = true
      if (r) runs[n!.run - 1] = r
    }
    out.set(v.name, runs)
  }
  return any ? out : undefined
}

interface PictureMeasures {
  /** By "variant|run": how far the picture is from the baseline's of the same run. */
  rows: Map<string, Difference & { comparedAt?: string }>
  variants: Record<string, unknown>[]
  note?: string
}

/** Two pictures measured as compare_images measures them: at their own size when it is the same, else both scaled to one small size. */
function measured(a: Pixels, b: Pixels): Difference & { comparedAt?: string } {
  if (a.width === b.width && a.height === b.height) return difference(a, b)
  const w = 256
  const h = Math.round((w * a.height) / a.width)
  return { ...difference(scaled(a, w, h), scaled(b, w, h)), comparedAt: `${w}x${h}: the two pictures differ in size, so both were scaled to one small size, which reads the picture as a whole and not its fine detail` }
}

const PICTURE_MEASURE_HOW =
  'Picture difference, as compare_images measures it: the mean difference of the pixels, 0 to 255 (0 = the same picture), and the share of the pixels that changed visibly. Run r of every variant is rendered on the same seed (seed + r - 1), so a variant set against the baseline run by run shows what its change did to the same picture; the runs of one variant, on different seeds, show how far pictures move from seed to seed. A change that moves the picture no more than a seed does has not shown an effect of its own: look at the sheet for what it did.'

async function measurePictures(p: Plan, pictures: Map<string, StageResult[]>, host: TrialHost): Promise<PictureMeasures> {
  const pixels = new Map<string, Pixels | undefined>()
  const decoded = async (r: StageResult | undefined): Promise<Pixels | undefined> => {
    const image = r?.render?.image
    if (!image) return undefined
    if (!pixels.has(image)) pixels.set(image, await host.imageBytes(image).then(decodePng, () => undefined))
    return pixels.get(image)
  }
  const rows = new Map<string, Difference & { comparedAt?: string }>()
  const base = pictures.get('baseline') ?? []
  const variants: Record<string, unknown>[] = []
  for (const v of p.variants) {
    const runs = pictures.get(v.name) ?? []
    const own: number[] = []
    for (let i = 0; i < runs.length; i++)
      for (let j = i + 1; j < runs.length; j++) {
        const [a, b] = [await decoded(runs[i]), await decoded(runs[j])]
        if (a && b) own.push(measured(a, b).meanAbs)
      }
    const paired: number[] = []
    if (v.name !== 'baseline')
      for (const [i, r] of runs.entries()) {
        const [a, b] = [await decoded(r), await decoded(base[i])]
        if (!a || !b) continue
        const d = measured(a, b)
        rows.set(`${v.name}|${i + 1}`, d)
        paired.push(d.meanAbs)
      }
    const noise = mean(own)
    const moved = mean(paired)
    variants.push({
      variant: v.name,
      pictures: runs.filter((r) => r?.render).length,
      ...(noise !== undefined ? { runsDifferAmongThemselves: r2(noise) } : {}),
      ...(moved !== undefined ? { differsFromTheBaselineRunByRun: r2(moved) } : {}),
      ...(moved !== undefined && noise !== undefined ? { reading: moved > noise * 0.5 ? 'moves the picture about as far as another seed does, or further' : moved < 1.5 ? 'leaves the picture nearly as it is' : 'changes the picture visibly, less than another seed does' } : {})
    })
  }
  return { rows, variants, ...(p.call.baseline || pictures.has('baseline') ? {} : { note: 'baseline false: the baseline was not rendered, so nothing is set against it.' }) }
}

/** The video of each variant and run: the result of its line's video stage, when the trial made videos. */
function videosOf(p: Plan, results: Map<string, StageResult[]> | Map<string, StageResult>): Map<string, StageResult[]> | undefined {
  const all = results as Map<string, StageResult>
  const out = new Map<string, StageResult[]>()
  let any = false
  for (const v of p.variants) {
    const runs: StageResult[] = []
    for (const line of p.nodes.get(v.name)!) {
      const n = line.find((x) => x.stage === 'video')
      const r = n ? all.get(n.print) : undefined
      if (n?.how === 'made') any = true
      if (r) runs[n!.run - 1] = r
    }
    out.set(v.name, runs)
  }
  return any ? out : undefined
}

interface VideoMeasures {
  /** By "variant|run": the cuts of the video, and how far it is from the baseline's video of the same run. */
  rows: Map<string, { cuts?: CutReport; differs?: VideoComparison; failed?: string }>
  variants: Record<string, unknown>[]
  /** The small frames of each video, by its id: for the frame sheet. */
  frames: Map<string, Pixels[] | undefined>
}

const VIDEO_MEASURE_HOW =
  'Videos, as video_cuts and video_compare measure them: every frame of each video, small. cuts: a step from one frame to the next that stands far above the steps beside it (a cut, or a jump). differsFromTheBaseline: frame for frame against the baseline\'s video of the same run (the same seed), with how far each video travels from its own first frame to its last for scale. A variant whose videos differ from the baseline\'s no more than the runs of one variant differ among themselves has not shown an effect of its own: look at the frame sheet, and have the owner watch them.'

/** The cuts of every video and each one's difference from the baseline's video of its run; the frames are fetched one video at a time, each one ComfyUI job on the render line. */
async function measureVideos(p: Plan, vids: Map<string, StageResult[]>, host: TrialHost): Promise<VideoMeasures> {
  const frames = new Map<string, Pixels[] | undefined>()
  const framesOf = async (r: StageResult | undefined): Promise<Pixels[] | undefined> => {
    const id = r?.render?.image
    if (!id || r?.failed) return undefined
    if (!frames.has(id)) frames.set(id, await oneRender(() => host.videoFrames(id)).catch(() => undefined))
    return frames.get(id)
  }
  const rows: VideoMeasures['rows'] = new Map()
  const base = vids.get('baseline') ?? []
  const variants: Record<string, unknown>[] = []
  for (const v of p.variants) {
    const runs = vids.get(v.name) ?? []
    const cutCounts: number[] = []
    const paired: number[] = []
    for (const [i, r] of runs.entries()) {
      const f = await framesOf(r)
      if (!f?.length) {
        if (r?.render) rows.set(`${v.name}|${i + 1}`, { failed: 'its frames could not be read' })
        continue
      }
      const cuts = findCuts(f)
      cutCounts.push(cuts.cuts.length)
      const theirs = v.name === 'baseline' ? undefined : await framesOf(base[i])
      const differs = theirs ? compareVideos(f, theirs) : undefined
      if (differs) paired.push(differs.average)
      rows.set(`${v.name}|${i + 1}`, { cuts, differs })
    }
    const own: number[] = []
    for (let i = 0; i < runs.length; i++)
      for (let j = i + 1; j < runs.length; j++) {
        const [a, b] = [await framesOf(runs[i]), await framesOf(runs[j])]
        const d = a && b ? compareVideos(a, b) : undefined
        if (d) own.push(d.average)
      }
    const noise = mean(own)
    const moved = mean(paired)
    variants.push({
      variant: v.name,
      videos: runs.filter((r) => r?.render).length,
      cuts: cutCounts.join(', ') || 'none measured',
      ...(noise !== undefined ? { runsDifferAmongThemselves: r2(noise) } : {}),
      ...(moved !== undefined ? { differsFromTheBaselineRunByRun: r2(moved) } : {}),
      ...(moved !== undefined && noise !== undefined ? { reading: moved < 1.5 ? 'leaves the video nearly as it is' : moved > noise * 0.5 ? 'moves the video about as far as another seed does, or further' : 'changes the video visibly, less than another seed does' } : {})
    })
  }
  return { rows, variants, frames }
}

// ---------- the answer ----------

const MEASURE_HOW =
  'Word difference: of all the words two texts use, the share that only one of them uses (0 = the same words, 1 = no word in common). It needs no model and reads the texts as they are, so it says how much the wording moved, not whether it got better: read the texts for that. A variant is set against the baseline run by run (run r against run r, which share what came before them), and that is weighed against how much the runs of each differ among themselves: a variant that differs from the baseline no more than runs of one variant differ from each other has not shown a difference of its own.'

function changeView(c: Change): Record<string, unknown> {
  const spec = st.whatOf(c.what)
  return {
    name: c.name,
    what: c.what,
    ...(c.find !== undefined ? { find: c.find, put: c.put } : {}),
    ...(c.text !== undefined ? { text: `${c.text.length} characters: ${st.clip(c.text, 200)}` } : {}),
    ...(c.resolved?.value !== undefined ? { to: c.resolved.value } : {}),
    ...(spec.owns ? { isTheTextOf: spec.owns } : {})
  }
}

const shortChange = (c: Change): string =>
  c.find !== undefined ? `${c.name}: ${c.what}, "${st.clip(c.find, 40)}" to "${st.clip(c.put, 40)}"` : c.text !== undefined ? `${c.name}: ${c.what}, a new text of ${c.text.length} characters` : `${c.name}: ${c.what} = ${JSON.stringify(c.resolved?.value ?? c.to)}`

/** What a row says of its picture: the picture, how it was made and measured, how long it took and what the PC held. */
function pictureView(r: StageResult, d: (Difference & { comparedAt?: string }) | undefined): Record<string, unknown> {
  const x = r.render!
  return {
    image: x.image,
    ...(x.sameAs ? { sameAs: `this session had rendered the very job already: ${x.image} is that picture, and nothing was rendered` } : {}),
    seed: x.seed,
    ...(d ? { differsFromTheBaseline: { meanAbs: d.meanAbs, changedShare: d.changedShare, verdict: d.verdict, ...(d.comparedAt ? { comparedAt: d.comparedAt } : {}) } } : {}),
    seconds: x.seconds,
    loadSeconds: x.loadSeconds,
    runSeconds: x.runSeconds,
    ...(x.releaseSeconds !== undefined ? { releaseSeconds: x.releaseSeconds } : {}),
    peakRamGB: x.peakRamGB,
    peakVramGB: x.peakVramGB
  }
}

/** What a row says of its video: the video, how it was made, its cuts and its difference from the baseline's video of the run. */
function videoView(r: StageResult, m: { cuts?: CutReport; differs?: VideoComparison; failed?: string } | undefined): Record<string, unknown> {
  const x = r.render!
  return {
    video: x.image,
    ...(x.sameAs ? { sameAs: `this session had made the very job already: ${x.image} is that video, and nothing was rendered` } : {}),
    seed: x.seed,
    workflow: x.workflow,
    ...(x.parts && x.parts > 1 ? { parts: x.parts } : {}),
    ...(x.frames ? { frames: x.frames, fps: x.fps, videoSeconds: x.videoSeconds } : {}),
    ...(x.width ? { size: `${x.width}x${x.height}` } : {}),
    ...(x.line ? { spokenLine: x.line } : {}),
    ...(x.prompts ? { prompts: x.prompts } : {}),
    ...(m?.cuts ? { cuts: m.cuts.cuts.length ? m.cuts.cuts.map((c) => `frame ${c.fromFrame} to ${c.toFrame}`).join(', ') : 'none' } : {}),
    ...(m?.differs ? { differsFromTheBaseline: { average: m.differs.average, firstFrame: m.differs.firstFrame, lastFrame: m.differs.lastFrame, furthestApart: m.differs.furthestApart, verdict: m.differs.verdict } } : {}),
    ...(m?.failed ? { notMeasured: m.failed } : {}),
    ...(x.note ? { note: x.note } : {}),
    seconds: x.seconds,
    loadSeconds: x.loadSeconds,
    runSeconds: x.runSeconds,
    ...(x.releaseSeconds !== undefined ? { releaseSeconds: x.releaseSeconds } : {}),
    jobs: x.jobs,
    peakRamGB: x.peakRamGB,
    peakVramGB: x.peakVramGB
  }
}

/** What a row says of a sound or a voice: you cannot hear it; the owner can. */
function soundView(r: StageResult): Record<string, unknown> {
  const x = r.render!
  return {
    [x.kind === 'voice' ? 'sound' : 'video']: x.image,
    ...(x.sameAs ? { sameAs: `this session had made the very job already: ${x.image} is that one, and nothing was rendered` } : {}),
    workflow: x.workflow,
    ...(x.soundPrompt ? { soundPrompt: x.soundPrompt } : {}),
    ...(x.line ? { spoken: st.clip(x.line, 300) } : {}),
    ...(x.note ? { note: x.note } : {}),
    seconds: x.seconds,
    peakVramGB: x.peakVramGB,
    listen: 'You cannot hear it: name it for the owner to listen to.'
  }
}

function answerOf(
  p: Plan,
  id: string,
  results: Map<string, StageResult>,
  o: { fromKept?: string; reusedFrom?: string; seconds?: number; stopped?: boolean; pictures?: PictureMeasures; videos?: VideoMeasures; sheet?: { image: string; shown: string; what: string }; renders?: number; rendersLeft?: number; rowCount?: number }
): Record<string, unknown> {
  const get = (n: Node): StageResult | undefined => results.get(n.how === 'kept' ? n.from!.print : n.print)
  const make = p.call.make
  const start = p.ladder.start
  const written = !!start && st.orderOf(start) <= st.orderOf(make)
  // a rendered make has its media in the row, under its own name, in place of a text
  const rendersPictures = !st.isWritten(make)
  const mediaKey = (stage: TurnStage): string => (stage === 'picture' ? 'picture' : stage === 'video' ? 'video' : stage === 'voice' ? 'voice' : 'sound')
  // who first needed each print: a later row that has it shares it
  const firstOf = new Map<string, string>()
  const rows: Record<string, unknown>[] = []
  // the texts of many rows share the room of one answer: each is cut shorter, and is whole in what it is kept as
  const rowCount = o.rowCount ?? p.variants.length * p.call.repeats
  const shown = Math.max(200, Math.min(SHOWN, Math.floor(14_000 / rowCount)))
  const textsBy = new Map<string, string[]>()
  for (const v of p.variants) {
    const runs = p.nodes.get(v.name)!
    textsBy.set(v.name, [])
    for (const [i, line] of runs.entries()) {
      const run = i + 1
      const here = `${v.name} run ${run}`
      const made: Record<string, unknown> = {}
      const keptTexts: string[] = []
      let charged = 0
      let priced = false
      let seconds = 0
      let failed: string | undefined
      const media: Record<string, Record<string, unknown>> = {}
      for (const n of line) {
        const r = get(n)
        if (!r) continue
        const print = n.how === 'kept' ? n.from!.print : n.print
        const first = firstOf.get(print)
        if (!first) firstOf.set(print, here)
        if (r.render)
          media[mediaKey(n.stage)] =
            r.render.kind === 'video' || (r.render.kind === 'graph' && n.stage === 'video')
              ? videoView(r, o.videos?.rows.get(`${v.name}|${run}`))
              : r.render.kind === 'sound' || r.render.kind === 'voice' || (r.render.kind === 'graph' && n.stage === 'sound')
                ? soundView(r)
                : pictureView(r, o.pictures?.rows.get(`${v.name}|${run}`))
        if (n.how === 'record') continue
        if (n.how === 'kept') keptTexts.push(`the ${n.stage.replace('_', ' ')}: kept word for word as the baseline's run ${run} has it, written for the baseline's ${st.MADE_FROM[n.stage]}`)
        const rendered = !st.isWritten(n.stage)
        const entry: Record<string, unknown> = {
          how:
            n.how === 'made'
              ? rendered
                ? 'rendered'
                : 'written'
              : n.how === 'edited'
                ? `the ${n.stage.replace('_', ' ')}${n.from?.how === 'record' ? ' on record' : ` as written for run ${run}`} with ${n.changes[0].name}'s words in it`
                : n.how === 'passed'
                  ? 'written by the director in its own call (there is no caption writer)'
                  : 'kept',
          ...(r.id ? { id: r.id } : {}),
          ...(r.render ? { image: r.render.image } : {}),
          ...(first ? { sharedWith: first } : {}),
          ...(n.how === 'made' && !first && (!rendered || r.calls) && !n.free ? { models: r.models, charged: r.charged, seconds: r.seconds, tokensRead: r.tokensRead, tokensWritten: r.tokensWritten } : {}),
          ...(r.failed ? { failed: r.failed } : {})
        }
        made[n.stage] = entry
        if (n.how === 'made' && !first) {
          if (typeof r.charged === 'number') {
            charged += r.charged
            priced = true
          }
          seconds += r.seconds ?? 0
        }
        if (r.failed && n.stage === make) failed = r.failed
      }
      const last = line.at(-1)!
      const r = get(last)
      const lastPrint = last.how === 'kept' ? last.from!.print : last.print
      const sameAs = firstOf.get(lastPrint) !== here ? firstOf.get(lastPrint) : undefined
      if (r && !r.failed) textsBy.get(v.name)!.push(r.text)
      rows.push({
        variant: v.name,
        run,
        seed: p.seed + run - 1,
        changes: v.changes.map(shortChange),
        made,
        ...(keptTexts.length ? { keptTexts } : {}),
        ...(rendersPictures ? {} : { [make]: failed ? undefined : sameAs ? `the same as ${sameAs}` : r ? st.clip(r.text, shown) : o.stopped ? 'not made: the trial was stopped' : undefined }),
        ...media,
        ...(rendersPictures && !failed && !media[mediaKey(make)] ? { [mediaKey(make)]: o.stopped ? 'not made: the trial was stopped' : 'none' } : {}),
        charged: priced ? round(charged) : undefined,
        seconds: Math.round(seconds * 10) / 10,
        ...(failed ? { failed } : {})
      })
    }
  }

  // the measures: the texts of make, run by run; the pictures, run by run
  const measured: Record<string, unknown> = {}
  if (!rendersPictures) {
    const base = textsBy.get('baseline') ?? []
    measured.text = make
    if (!written) measured.note = 'Nothing was written: every variant is the record with its changes in it, and every run is the same.'
    else if (p.call.repeats < 2) measured.note = 'One run each: how much runs differ among themselves is not known, so a difference between variants cannot be told from chance. repeats 3 or more says.'
    measured.how = MEASURE_HOW
    measured.variants = p.variants.map((v) => {
      const texts = textsBy.get(v.name) ?? []
      const own = spread(texts)
      if (v.name === 'baseline') return { variant: v.name, runs: texts.length, runsDifferAmongThemselves: r2(own) }
      const paired = mean(texts.map((t, i) => (base[i] !== undefined ? wordDistance(t, base[i]) : NaN)).filter((x) => !Number.isNaN(x)))
      const noise = mean([own, spread(base)].filter((x): x is number => x !== undefined))
      return {
        variant: v.name,
        runs: texts.length,
        runsDifferAmongThemselves: r2(own),
        ...(base.length ? { differsFromTheBaselineRunByRun: r2(paired) } : {}),
        ...(paired !== undefined && noise !== undefined ? { reading: paired > noise * 1.5 + 0.02 ? 'differs from the baseline more than runs differ among themselves' : 'differs from the baseline no more than runs differ among themselves' } : {})
      }
    })
  }
  if (o.pictures) measured.pictures = { how: PICTURE_MEASURE_HOW, variants: o.pictures.variants, ...(o.pictures.note ? { note: o.pictures.note } : {}) }
  if (o.videos) measured.videos = { how: VIDEO_MEASURE_HOW, variants: o.videos.variants }
  // the @expect lines of the rules in force, as each written text met them
  const lines = new Map<string, Map<string, { met: number; of: number }>>()
  for (const v of p.variants)
    for (const line of p.nodes.get(v.name)!)
      for (const n of line) {
        const r = get(n)
        if (n.how !== 'made' || !r?.expects) continue
        for (const e of r.expects) {
          const key = `${n.stage}: ${e.line}`
          const per = lines.get(key) ?? new Map<string, { met: number; of: number }>()
          const t = per.get(v.name) ?? { met: 0, of: 0 }
          t.of++
          if (e.met) t.met++
          per.set(v.name, t)
          lines.set(key, per)
        }
      }
  if (lines.size)
    measured.expects = [...lines.entries()].map(([line, per]) => ({ line, met: Object.fromEntries([...per.entries()].map(([v, t]) => [v, `${t.met} of ${t.of}`])) }))
  else if (written && st.orderOf(start!) <= st.orderOf('caption')) measured.expects = 'No text written here was held to an @expect line: the rules in force for these turns have none for the direction or the caption.'

  const totals = { writings: 0, charged: 0, priced: false, seconds: 0, renderSeconds: 0, files: new Map<string, number | undefined>() }
  for (const r of results.values())
    if (r.how === 'made' && r.madeFor) {
      if (r.render) {
        if (!r.render.sameAs) totals.renderSeconds += r.render.seconds ?? 0
        for (const f of r.render.files ?? []) totals.files.set(`${f.kind}: ${f.name}`, f.GB)
        // a sound's prompt is written on the way to it
        if (r.calls) {
          totals.writings++
          if (typeof r.charged === 'number') {
            totals.charged += r.charged
            totals.priced = true
          }
        }
        continue
      }
      if (st.isWritten(r.stage)) totals.writings++
      if (typeof r.charged === 'number') {
        totals.charged += r.charged
        totals.priced = true
      }
      totals.seconds += r.seconds ?? 0
    }
  const edits = [...new Set(p.variants.flatMap((v) => v.changes))].filter((c) => c.resolved?.edit).map((c) => ({ change: c.name, ...c.resolved!.edit! }))
  const anyPicture = [...results.values()].some((r) => r.render)
  return {
    trial: id,
    ...(o.stopped
      ? { stopped: `The owner stopped this trial. The rows hold what was finished; what was not is marked. It is kept as ${id}: the same call again (or of: "${id}") goes on from what it made, and makes only what it lacks.` }
      : {}),
    ...(o.fromKept ? { answeredFrom: `${o.fromKept}: this very call was made before, and nothing was made now. The rows are that trial's.` } : {}),
    ...(o.reusedFrom ? { builtOn: `${o.reusedFrom}: what it made is used again here, and only what it did not have was made.` } : {}),
    plan: planView(p),
    ...(edits.length ? { wordsChanged: edits } : {}),
    ...(shown < SHOWN && !rendersPictures ? { textsCut: `Each row's text is cut at ${shown} characters to fit the answer; the whole text is in what it is kept as (its id).` } : {}),
    ...(o.sheet ? { sheet: { image: o.sheet.image, what: `${o.sheet.what} ${o.sheet.shown}` } } : {}),
    rows,
    measured,
    total: {
      writings: totals.writings,
      charged: totals.priced ? round(totals.charged) : undefined,
      seconds: Math.round(totals.seconds * 10) / 10,
      ...(anyPicture
        ? {
            renders: o.renders ?? 0,
            renderSeconds: Math.round(totals.renderSeconds),
            modelFiles: Object.fromEntries([...totals.files.entries()].map(([k, gb]) => [k, gb === undefined ? 'not found under the models folder' : `${gb} GB`])),
            ...(o.rendersLeft !== undefined ? { rendersLeftThisTurn: Math.max(0, o.rendersLeft), budget: 'A trial is never cut short by the turn\'s render budget: it runs to its end, and its renders count against the budget when it has.' } : {})
          }
        : {}),
      wallSeconds: o.seconds
    },
    chatsUnchanged: `Nothing of the chat, the rules, the rulesets or the settings changed: the trial's wording and settings held for its own calls only. What it made is kept in this session (trn- turns${anyPicture ? ' with their pictures, img- pictures, vid- videos, aud- sounds' : ''}, prm- motion prompts).`,
    ...(p.call.blind ? { blind: BLIND_TOLD } : {})
  }
}

/**
 * The answer of a trial of several bases: a row per base, variant and run, the measures of each base,
 * and across the bases, for each variant, on how many it differed from the baseline more than the runs
 * of one variant differ among themselves. The rest (the total, the sheet, what was kept) once.
 */
function answerOfAll(
  t: Trial,
  id: string,
  results: Map<string, StageResult>,
  o: { reusedFrom?: string; seconds?: number; stopped?: boolean; pictures: (PictureMeasures | undefined)[]; videos: (VideoMeasures | undefined)[]; sheet?: { image: string; shown: string; what: string }; renders?: number; rendersLeft?: number }
): Record<string, unknown> {
  const rowCount = t.parts.reduce((s, p) => s + p.variants.length * p.call.repeats, 0)
  const per = t.parts.map((p, i) => answerOf(p, id, results, { ...o, pictures: o.pictures[i], videos: o.videos[i], sheet: undefined, rowCount }))
  const first = per[0]
  const strip = (m: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(m)) out[k] = v && typeof v === 'object' && !Array.isArray(v) && 'how' in v ? { ...(v as Record<string, unknown>), how: undefined } : k === 'how' ? undefined : v
    return out
  }
  const measuredOf = (a: Record<string, unknown>): Record<string, unknown> => (a.measured ?? {}) as Record<string, unknown>
  const how = measuredOf(first)
  return {
    trial: id,
    ...(first.stopped ? { stopped: first.stopped } : {}),
    ...(first.builtOn ? { builtOn: first.builtOn } : {}),
    plan: trialView(t),
    ...(per.some((a) => a.wordsChanged) ? { wordsChanged: Object.fromEntries(per.map((a, i) => [t.parts[i].part!.name, a.wordsChanged]).filter(([, w]) => w)) } : {}),
    ...(per.some((a) => a.textsCut) ? { textsCut: first.textsCut ?? per.find((a) => a.textsCut)!.textsCut } : {}),
    ...(o.sheet ? { sheet: { image: o.sheet.image, what: `${o.sheet.what} ${o.sheet.shown}` } } : {}),
    rows: per.flatMap((a, i) => ((a.rows ?? []) as Record<string, unknown>[]).map((r) => ({ base: t.parts[i].part!.name, ...r }))),
    measured: {
      how: [how.how, (how.pictures as { how?: string } | undefined)?.how, (how.videos as { how?: string } | undefined)?.how].filter(Boolean).join(' '),
      acrossBases: acrossBases(t, per.map(measuredOf)),
      perBase: Object.fromEntries(per.map((a, i) => [t.parts[i].part!.name, strip(measuredOf(a))]))
    },
    total: first.total,
    chatsUnchanged: first.chatsUnchanged,
    ...(t.call.blind ? { blind: BLIND_TOLD } : {})
  }
}

const ACROSS_HOW =
  'For each variant, on how many bases it differed from the baseline more than runs differ among themselves: run by run against the baseline on the same base, by the measure of what is made (texts: word difference, more than half again the spread of the runs and 0.02; pictures and videos: further from the baseline than its own runs are from each other). A variant that differs on most bases has an effect that holds beyond one scene; whether it is better is for the texts, the sheet and the owner. One run each: not measured, the spread of the runs is not known.'

/** Across the bases: for each variant, the bases on which it differed from the baseline more than its runs differ, by the measure of what was made. */
function acrossBases(t: Trial, measured: Record<string, unknown>[]): Record<string, unknown> {
  const which = (m: Record<string, unknown>): Record<string, unknown>[] => ((m.videos as { variants?: unknown[] } | undefined)?.variants ?? (m.pictures as { variants?: unknown[] } | undefined)?.variants ?? (m.variants as unknown[] | undefined) ?? []) as Record<string, unknown>[]
  const verdict = (x: Record<string, unknown> | undefined, text: boolean): 'differs' | 'no more than its runs' | 'not measured' => {
    if (!x) return 'not measured'
    const moved = x.differsFromTheBaselineRunByRun
    const noise = x.runsDifferAmongThemselves
    if (typeof moved !== 'number' || typeof noise !== 'number') return 'not measured'
    if (text) return typeof x.reading === 'string' && x.reading.startsWith('differs from the baseline more than') ? 'differs' : 'no more than its runs'
    return moved > noise ? 'differs' : 'no more than its runs'
  }
  const variants = t.parts[0].variants.filter((v) => v.name !== 'baseline')
  if (!variants.length) return { note: 'The baseline alone was made: there is nothing to set against it.' }
  if (!t.call.baseline) return { note: 'baseline false: nothing is set against a baseline, on any base.' }
  return {
    how: ACROSS_HOW,
    variants: variants.map((v) => {
      const on: Record<string, string> = {}
      for (const [i, p] of t.parts.entries()) {
        const m = measured[i]
        const text = !m.videos && !m.pictures
        on[p.part!.name] = verdict(which(m).find((x) => x.variant === v.name), text)
      }
      const counted = Object.values(on).filter((x) => x !== 'not measured').length
      const differs = Object.values(on).filter((x) => x === 'differs').length
      return { variant: v.name, differsOn: counted ? `${differs} of ${counted} bases` : 'not measured on any base', bases: on }
    })
  }
}

/** What the orchestrator is told of a blind trial, with its answer. */
const BLIND_TOLD =
  "This is a blind trial. The owner's card shows the results shuffled and without labels, and nothing of the plan, until they have given every tile a verdict or pressed Reveal. The owner's verdicts come first: ask them to judge the tiles on the trial's card (each verdict reaches you as a review of one of these ids), and hold your own reading of these results until their verdicts are in. Until then do not tell them which result is which variant, and do not describe what tells the variants apart. A trial of texts takes no verdicts: the owner reveals it when they have read the tiles."

// ---------- what the owner's card shows of the plan ----------

const WHAT_WORDS: Record<string, string> = {
  message: "the owner's message",
  reply: 'the reply',
  caption: 'the caption',
  motion_prompt: 'the motion prompt',
  line: 'the line said in the video',
  prompt: 'the prompt',
  writer: "the reply's model",
  director: "the director's model",
  caption_model: "the caption's model",
  sent_as: 'sent as',
  quality: 'the quality',
  tags: 'the tags',
  shots: 'the shots',
  camera: 'the camera',
  happens: 'what happens in the video',
  negative: 'the negative prompt',
  unet: 'the picture model',
  loras: 'the add-ons (LoRAs)',
  steps: 'the steps',
  cfg: 'the CFG',
  sampler: 'the sampler',
  scheduler: 'the scheduler',
  width: 'the width',
  height: 'the height',
  aspect: 'the shape',
  references: 'the reference pictures',
  picture_workflow: 'the picture workflow',
  workflow: 'the video workflow',
  extend_workflow: 'the workflow that makes the later parts',
  fps: 'the frames a second',
  seconds: 'the length in seconds',
  megapixels: 'the megapixels',
  frame_step: 'the frame step',
  size_step: 'the size step',
  parts: 'the parts',
  end_image: 'the picture it ends on',
  sound_prompt: 'the sound prompt',
  sound: 'the sound workflow',
  voice: 'the voice workflow'
}

/** What a change's what names, in plain words. */
function whatWords(what: string): string {
  if (WHAT_WORDS[what]) return WHAT_WORDS[what]
  const rule = /^rule:([^@]+)(?:@(.+))?$/.exec(what)
  if (rule) return `the rule block ${rule[1]}${rule[2] ? ` as the pack ${rule[2]} words it` : ''}`
  const set = /^ruleset:(.+)\.([a-z]+)(?:@(.+))?$/.exec(what)
  if (set) return `the ${set[2]} part of the ruleset ${set[1].split('+').join(' + ')}${set[3] ? ` as the pack ${set[3]} words it` : ''}`
  const graph = /^graph:(.+)$/.exec(what)
  if (graph) return `the workflow's input ${graph[1]}`
  const value = /^value:(.+)$/.exec(what)
  if (value) return `the workflow's value ${value[1]}`
  return what
}

const valueWords = (v: unknown): string =>
  typeof v === 'string'
    ? v
    : Array.isArray(v) && v.every((x) => x && typeof x === 'object' && 'name' in x)
      ? v.length
        ? v.map((x: { name: string; strength?: number }) => `${x.name}${x.strength !== undefined ? ` at ${x.strength}` : ''}`).join(', ')
        : 'none'
      : JSON.stringify(v)

/** A change as the card says it: what it changes and to what; a change of words with the place before and after. */
function changeSaid(c: Change): LabTrialChange {
  const w = whatWords(c.what)
  const edit = c.resolved?.edit
  if (c.find !== undefined) return { name: c.name, said: `${w}: "${st.clip(c.find, 120)}" becomes "${st.clip(c.put, 120)}"`, ...(edit ? { before: edit.before, after: edit.after, count: edit.count } : {}) }
  if (c.text !== undefined) return { name: c.name, said: `${w}: a new text of ${c.text.length} characters`, after: st.clip(c.text, 800) }
  return { name: c.name, said: `${w}: ${valueWords(c.resolved?.value ?? c.to)}` }
}

/** The card's layout of a plan: what it is made from, its variants in plain words, and a tile per variant and run with the stages its line goes through. */
function layoutOf(t: Trial, e: Estimate): TrialLayout {
  const p = t.parts[0]
  const make = p.call.make
  const shows = st.isWritten(make) ? 'text' : make === 'picture' ? 'picture' : make === 'voice' || (p.base.workflow && make === 'sound') ? 'sound' : 'video'
  // a script's earlier turns, first in a tile's line: its details pane shows them
  const earlier = (n: Node): { stage: TurnStage; print: string; how: Node['how']; script?: number }[] => {
    const out: { stage: TurnStage; print: string; how: Node['how']; script?: number }[] = []
    for (let h = n.history; h; h = h.history) out.unshift({ stage: h.stage, print: h.print, how: h.how, script: h.script })
    return out
  }
  return {
    base: t.multi ? `${t.parts.length} bases` : String(planView(p).base),
    make,
    shows,
    repeats: p.call.repeats,
    variants: p.variants.map((v) => ({ name: v.name, changes: v.changes.map(changeSaid) })),
    tiles: t.parts.flatMap((q) =>
      q.variants.flatMap((v) =>
        q.nodes.get(v.name)!.map((line, i) => ({
          key: q.part ? `${q.part.name}|${v.name}|${i + 1}` : `${v.name}|${i + 1}`,
          ...(q.part ? { base: q.part.name } : {}),
          variant: v.name,
          run: i + 1,
          line: [...(line[0] ? earlier(line[0]) : []), ...line.map((n) => ({ stage: n.stage, print: n.how === 'kept' ? n.from!.print : n.print, how: n.how }))]
        }))
      )
    ),
    ...(t.multi ? { bases: t.parts.map((q) => ({ name: q.part!.name, base: String(planView(q).base) })) } : {}),
    estimate: { renders: e.renders, writings: e.writings, gpuSeconds: e.gpuSeconds }
  }
}

function planView(p: Plan, estimate?: Estimate, askMinutes?: number): Record<string, unknown> {
  const { start } = p.ladder
  const make = p.call.make
  const ladder = st.ladderTo(make)
  const written = !!start && st.orderOf(start) <= st.orderOf(make)
  const fromRecord = ladder.filter((s) => !start || st.orderOf(s) < st.orderOf(start))
  const unique = new Set<string>()
  const renders = new Set<string>()
  let scriptTurns = 0
  for (const n of reachable(p)) if (n.how === 'made') {
    ;(st.isWritten(n.stage) ? (n.free ? undefined : unique) : renders)?.add(n.print)
    if (n.script) scriptTurns++
  }
  const b = p.base
  return {
    base: b.script
      ? `a script of ${b.script.messages.length} message${b.script.messages.length === 1 ? '' : 's'} (sent as ${[...new Set(b.script.messages.map((m) => m.send))].join(', ')}), ${p.call.base.script?.character ? `in a new chat with the character ${p.call.base.script.character}` : `after ${p.call.base.script?.message ? `the message ${p.call.base.script.message}` : 'the last message'} of the chat ${p.call.base.script?.chat}`}, played in a copy the trial holds: ${b.script.messages.length > 1 ? `the turns to messages 1 to ${b.script.messages.length - 1} once per run (reply and direction), ` : ''}the ${make.replace('_', ' ')} on the turn to the last message`
      : b.kind === 'workflow'
        ? `the saved workflow "${b.workflow!.name}", run as run_graph runs it, with the values ${JSON.stringify(b.workflow!.values).slice(0, 300)}`
        : b.kind === 'prompt'
        ? `a prompt on its own (${b.texts.caption?.length ?? 0} characters), rendered on the app's picture workflow at ${b.aspect}`
        : b.kind === 'turn'
          ? `the turn ${b.turnId} of this session (of the chat ${b.chat}, place ${b.index + 1})`
          : `the chat ${b.chat}, ${b.message ? `the reply ${b.message}` : 'the reply the owner\'s latest message would get'} (place ${b.index + 1})`,
    make,
    stages: b.kind === 'workflow' ? make : ladder.join(' > '),
    takenFromTheRecord: b.kind === 'workflow' ? 'nothing: the workflow runs whole' : b.kind === 'prompt' ? 'the prompt' : fromRecord.length ? fromRecord : 'nothing',
    madeAgainFrom: written ? `${start}${p.call.from ? ` (from: ${p.call.from})` : ''}` : 'nothing is written: the changes are words put into the texts on record',
    ...(b.kind === 'prompt' ? {} : { captionWrittenBy: b.separate ? 'its own caption writer' : 'the director, in its own call (there is no caption writer): a change of the caption\'s rules makes the direction again' }),
    variants: p.variants.map((v) => ({
      variant: v.name,
      changes: v.changes.map(changeView),
      differs: v.changes.length
        ? v.changes
            .map((c) => {
              const x = st.bearsOn(c, st.variantView(p.base, v), make)
              return `${c.name}: ${x.owns ? `the ${x.owns} itself${x.next ? `, and so the ${x.next}` : ''}` : `the ${x.reads.join(', ')}`}`
            })
            .join('; ')
        : 'nothing: as the app makes it now'
    })),
    ...(p.call.baseline ? {} : { baselineLeftOut: 'baseline false: it has no rows. What a variant shares with it is still made once.' }),
    repeats: p.call.repeats,
    runsPaired: 'Run r of every variant shares the r-th writing of what it has in common with the others, and every picture of run r is rendered on the same seed.',
    seed: `${p.seed}${p.call.seed === undefined ? ' (chosen at random)' : ''}: run r is on seed + r - 1 (for what is rendered; text models take none)`,
    ...(p.call.rewrite.length ? { rewrite: `${p.call.rewrite.join(', ')}: written again for each variant, not shared` } : {}),
    writings: unique.size + scriptTurns,
    renders: renders.size,
    ...(estimate && askMinutes !== undefined ? { expected: estimateView(estimate, askMinutes) } : {})
  }
}

/** The plan as the answer says it: of one base, planView; of several, the bases and what they share. */
function trialView(t: Trial, estimate?: Estimate, askMinutes?: number): Record<string, unknown> {
  if (!t.multi) return planView(t.parts[0], estimate, askMinutes)
  const views = t.parts.map((p) => planView(p))
  const { base: _b, takenFromTheRecord: _t, madeAgainFrom: _m, writings: _w, renders: _r, ...shared } = views[0]
  return {
    bases: t.parts.map((p, i) => ({ name: p.part!.name, base: views[i].base, takenFromTheRecord: views[i].takenFromTheRecord, madeAgainFrom: views[i].madeAgainFrom })),
    ...shared,
    tiles: `${t.parts[0].variants.length} variant${t.parts[0].variants.length === 1 ? '' : 's'} on ${t.parts.length} bases, ${t.call.repeats} run${t.call.repeats === 1 ? '' : 's'} each: ${t.parts[0].variants.length * t.parts.length * t.call.repeats} (at most ${MAX_TILES})`,
    runsPaired: 'Run r of every variant on a base shares the r-th writing of what it has in common with the others on that base, and everything rendered in run r is on the same seed, on every base. Nothing is shared between bases.',
    writings: views.reduce((s, v) => s + Number(v.writings), 0),
    renders: views.reduce((s, v) => s + Number(v.renders), 0),
    ...(estimate && askMinutes !== undefined ? { expected: estimateView(estimate, askMinutes) } : {})
  }
}

// ---------- the tools' entries ----------

const YES = /^(y|yes)[.!]?$/i

/** What a trial renders, in words: so many pictures, videos, sounds. */
function renderWords(e: Estimate): string {
  const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`
  const pictures = e.renders - e.videos - e.sounds
  return [pictures ? plural(pictures, 'picture') : '', e.videos ? plural(e.videos, 'video') : '', e.sounds ? plural(e.sounds, 'sound') : ''].filter(Boolean).join(', ') || plural(e.renders, 'render')
}

/** The question put to the owner before a trial over their limit: what it renders and for how long, in plain words. */
function questionOf(t: Trial, e: Estimate, askMinutes: number): string {
  const p = t.parts[0]
  // a blind trial does not say what it compares: the variants' names already tell them apart
  const what = p.call.blind ? '' : ` (${p.variants.map((v) => v.name).join(', ')})`
  const on = t.multi ? ` on ${t.parts.length} bases (${t.parts.map((q) => q.part!.name).join(', ')})` : ''
  return [
    `The lab asks to run a ${p.call.blind ? 'blind ' : ''}trial that renders ${renderWords(e)}: about ${minutesOf(e.gpuSeconds)} minutes of the graphics card, more than the ${askMinutes} minutes a trial may take without asking you.`,
    `It compares ${p.variants.length} variant${p.variants.length === 1 ? '' : 's'}${what}${on}, ${p.call.repeats} run${p.call.repeats === 1 ? '' : 's'} each, and makes the ${p.call.make.replace('_', ' ')}${e.writings ? `, with ${e.writings} text model call${e.writings === 1 ? '' : 's'}` : ''}.`,
    ...(p.call.blind
      ? ['It is a blind trial: while it runs you see only how far it is, with no preview. At the end the results appear together, shuffled and without labels, and the labels come back when you have given each one a verdict, or when you press Reveal.']
      : []),
    'It renders one thing at a time: a picture or a video of your chats goes in between two of its renders and does not wait for the whole trial. Nothing in your chats changes.',
    'Run it?'
  ].join('\n\n')
}

/** The trial tool: plans the call, answers a call made before from its kept trial, asks the owner when it is long, runs it, keeps it, and answers. saved: a saved trial being run (savedtrials.ts). */
export async function trial(a: Record<string, unknown>, host: TrialHost, saved?: SavedRun): Promise<Record<string, unknown>> {
  // a kept trial to build on: of
  let kept: KeptTrial | undefined
  const of = asStr(a.of)?.toLowerCase()
  if (of) {
    kept = /^trl-\d+$/.test(of) ? await readTrial(host.dir, of) : undefined
    if (!kept || kept.making) {
      const have = (await keptTrials(host.dir)).join(', ')
      throw refuse(`of names ${of}, and there is ${kept ? 'such a trial, but it was not finished' : 'no such trial'} in this session.${have ? ` There are: ${have}.` : ' No trial has been made in this session yet.'}`, a)
    }
  }
  const t = await plan(a, host, kept?.call, !!kept?.stopped, saved ?? (kept?.call.checks || (kept && !kept.call.changes.length) ? { checks: kept.call.checks } : undefined))
  const p = t.parts[0]
  const setSeed = (seed: number): void => {
    for (const q of t.parts) q.seed = seed
  }
  if (kept && p.call.seed === undefined) setSeed(kept.seed)

  // the same call made before: answered from it; one the owner stopped is gone on with
  let goOn = kept
  let answered: KeptTrial | undefined
  if (!kept)
    for (const id of (await keptTrials(host.dir)).reverse()) {
      const k = await readTrial(host.dir, id)
      if (!k || k.making || k.key !== t.key) continue
      if (k.stopped) {
        goOn = k
        if (p.call.seed === undefined) setSeed(k.seed)
      } else if (k.answer) answered = k
      break
    }
  const reused = goOn?.results ?? {}
  const estimate = await estimateOf(t.parts, reused)
  if (a.planOnly === true || a.planOnly === 'true')
    return {
      planOnly: 'Nothing was made: this is the trial as it would be made.',
      plan: trialView(t, estimate, host.askMinutes),
      ...(goOn ? { goesOnFrom: `${goOn.id}, which was stopped: only what it lacks is made.` } : {}),
      wordsChanged: t.parts.flatMap((q) => q.variants.flatMap((v) => v.changes).filter((c) => c.resolved?.edit).map((c) => ({ ...(q.part ? { base: q.part.name } : {}), change: c.name, ...c.resolved!.edit! })))
    }
  if (answered) {
    // the row of this call shows that trial's card
    host.changed?.(answered)
    return { ...answered.answer, answeredFrom: `${answered.id}: this very call was made before, and nothing was made now. The rows are that trial's.` }
  }

  if (estimate.renders) {
    if (host.rendersLeft() <= 0) throw refuse('The render budget of this turn is used up, so a trial that renders is not started. Report what you have; the next turn has a budget again.', a, 'planOnly true shows what the trial would take.')
    if (estimate.gpuSeconds / 60 > host.askMinutes) {
      if (!host.confirm)
        throw refuse(
          `This trial is expected to keep the graphics card busy for about ${minutesOf(estimate.gpuSeconds)} minutes (${estimate.renders} renders), more than the ${host.askMinutes} minutes a trial may take without the owner's yes, and no one can be asked here: the lab runs from the command line.`,
          a,
          'Fewer variants, fewer repeats or a smaller size (planOnly true shows what a call would take), or the owner raises the limit (Settings, Lab, Advanced: limits).'
        )
      const said = (await host.confirm(questionOf(t, estimate, host.askMinutes))).trim()
      if (!YES.test(said))
        return {
          notMade: `The owner did not say yes to this trial, so NOTHING WAS MADE: no picture was rendered and no text was written. ${said && !/^(n|no)[.!]?$/i.test(said) ? 'They answered in words (ownerSaid): read what they want instead.' : 'They said no.'} Do not make the same call again unless they ask for it; a smaller trial (fewer variants or repeats) within their limit of ${host.askMinutes} minutes runs without asking.`,
          ownerSaid: said,
          expected: estimateView(estimate, host.askMinutes)
        }
    }
  }

  // kept with the variants it made by name: a call that adds to it adds variants to these
  const keptCall: Call = { ...p.call, base: t.call.base, ...(t.call.bases ? { bases: t.call.bases } : {}), variants: p.variants.filter((v) => v !== p.baseline).map((v) => v.name) }
  const layout = layoutOf(t, estimate)
  const started = Date.now()
  const record = await reserveTrial(host.dir, (id) => ({ id, at: new Date().toISOString(), key: t.key, making: true, call: keptCall, seed: p.seed, results: {}, layout, ...(p.call.blind ? { blind: blindOf(layout) } : {}) }))
  const id = record.id
  const write = (): Promise<void> => queueOf(host.dir)(() => writeFile(trialFile(host.dir, id), JSON.stringify(record), 'utf8'))
  let live: TrialLive = { writing: [] }
  host.changed?.(record, live)
  try {
    const { results, renders, stopped } = await runPlan(
      t.parts,
      host,
      id,
      reused,
      async (r) => {
        record.results = r
        await write()
        host.changed?.(record, live)
      },
      (now) => {
        live = now
        host.changed?.(record, live)
      }
    )
    // the trial ran to its end: its renders count against the turn's budget now
    if (renders) host.counted(renders)
    const pictures = t.parts.map((q) => picturesOf(q, results))
    const vids = t.parts.map((q) => videosOf(q, results))
    const measures: (PictureMeasures | undefined)[] = []
    for (const [i, q] of t.parts.entries()) measures.push(pictures[i] ? await measurePictures(q, pictures[i]!, host) : undefined)
    // the frames of a video are read by ComfyUI: not after the owner's stop
    const videoMeasures: (VideoMeasures | undefined)[] = []
    for (const [i, q] of t.parts.entries()) videoMeasures.push(vids[i] && !stopped ? await measureVideos(q, vids[i]!, host) : undefined)
    const anyPictures = pictures.some(Boolean)
    const anyVideos = vids.some(Boolean) && videoMeasures.some(Boolean)
    // one sheet: the videos' frames when the trial made videos (their first frame is the picture), else the pictures
    const noSheet = (e: Error): { image: string; shown: string; what: string } => ({ image: '', shown: '', what: `The sheet could not be made: ${e.message}` })
    const sheet = anyVideos ? await frameSheetOf(t, id, vids, videoMeasures, host).catch(noSheet) : anyPictures ? await sheetOf(t, id, pictures, host).catch(noSheet) : undefined
    const o = { reusedFrom: goOn?.id, seconds: Math.round((Date.now() - started) / 1000), stopped, sheet, renders, rendersLeft: renders || anyPictures || vids.some(Boolean) ? host.rendersLeft() : undefined }
    const answer = t.multi ? answerOfAll(t, id, results, { ...o, pictures: measures, videos: videoMeasures }) : answerOf(p, id, results, { ...o, pictures: measures[0], videos: videoMeasures[0] })
    // a saved trial's own measure: the shot library's regression set checks each scene and hands the run to the Rules page
    if (t.call.checks === 'shot-scenes')
      answer.scenes = await shotrun
        .checkScenes(
          t.parts.map((q, i) => ({ name: q.part?.name ?? '', variants: q.variants.map((v) => v.name), lines: q.nodes, frames: videoMeasures[i]?.frames })),
          results,
          { trial: id, label: t.call.label, stopped, imageBytes: (x) => host.imageBytes(x), videoFile: (x) => host.videoFile(x), videoFrames: (x) => oneRender(() => host.videoFrames(x)) }
        )
        .catch((e: Error) => ({ failed: `The scenes could not be checked: ${e.message}` }))
    record.making = undefined
    record.stopped = stopped || undefined
    record.ended = new Date().toISOString()
    record.answer = answer
    await write()
    return answer
  } catch (e) {
    // it could not be finished: kept as stopped with what it had, as after a restart
    record.making = undefined
    record.stopped = true
    record.ended = new Date().toISOString()
    await write().catch(() => undefined)
    throw e
  } finally {
    making.delete(makingKey(host.dir, id))
    host.changed?.(record)
  }
}

/** The contact sheet of a trial's pictures: a row per variant, a column per run (of several bases, a block of rows per base), kept in the session and shown as one picture. */
async function sheetOf(t: Trial, id: string, pictures: (Map<string, StageResult[]> | undefined)[], host: TrialHost): Promise<{ image: string; shown: string; what: string }> {
  const tiles: Tile[] = []
  const p0 = t.parts[0]
  for (const [i, p] of t.parts.entries())
    for (const v of p.variants) {
      const runs = pictures[i]?.get(v.name) ?? []
      for (let run = 1; run <= p.call.repeats; run++) {
        const r = runs[run - 1]
        const image = r?.render?.image
        const picture = image ? await host.imageBytes(image).then(decodePng, () => undefined) : undefined
        tiles.push({ label: [p.part ? `${p.part.name}: ${v.name}` : v.name, image ? `run ${run} ${image}` : `run ${run}: ${r?.failed ? 'failed' : 'not made'}`], picture })
      }
    }
  const png = contactSheet(tiles, p0.call.repeats, { title: `${id}: ${p0.call.make.replace('_', ' ')}, seed ${p0.seed}` })
  const shown = await host.showSheet(png, { source: 'trial-sheet', label: `${id}: a tile per ${t.multi ? 'base, ' : ''}variant and run`, trial: id, tiles: tiles.map((x) => x.label.join(' ')) })
  return {
    ...shown,
    what: t.multi
      ? "One picture with a tile per base, variant and run: a block of rows per base, in the order of bases, a row per variant in it, a column per run, each tile labelled with the base, the variant, the run and the picture's id. The pictures are not shown one by one: view_image a picture's id for it alone."
      : "One picture with a tile per variant and run (a row per variant, a column per run), labelled with the variant, the run and the picture's id. The pictures are not shown one by one: view_image a picture's id for it alone."
  }
}

/** The moments of a video a frame sheet shows: the first frame, a quarter, the middle, three quarters and the last, as shares of its length. */
const MOMENTS = [0, 0.25, 0.5, 0.75, 1]
/** Up to this many rows a frame sheet has a row per variant and run; past it, a row per variant (its first run). */
const SHEET_ROWS = 8

/**
 * The frame sheet of a trial's videos: a row per variant and run (a row per variant, of its first
 * run, when that would be more than SHEET_ROWS rows), a column per moment at the same share of each
 * video's length, each tile labelled with the variant, the run, the video and the second. Made of the
 * small frames the measures read, so it costs ComfyUI nothing more. Kept in the session and shown as
 * one picture.
 */
async function frameSheetOf(t: Trial, id: string, vids: (Map<string, StageResult[]> | undefined)[], ms: (VideoMeasures | undefined)[], host: TrialHost): Promise<{ image: string; shown: string; what: string }> {
  const p0 = t.parts[0]
  const all = t.parts.length * p0.variants.length * p0.call.repeats
  // of several bases: a row per base, variant and run while there are few; past SHEET_ROWS, three moments and two rows side by side
  const perRun = t.multi ? all <= SHEET_ROWS * 2 : p0.variants.length * p0.call.repeats <= SHEET_ROWS
  const rowsOf = t.parts.length * p0.variants.length * (perRun ? p0.call.repeats : 1)
  const narrow = t.multi && rowsOf > SHEET_ROWS
  const moments = narrow ? [0, 0.5, 1] : MOMENTS
  const tiles: Tile[] = []
  for (const [i, p] of t.parts.entries())
    for (const v of p.variants) {
      const runs = vids[i]?.get(v.name) ?? []
      for (let run = 1; run <= (perRun ? p.call.repeats : 1); run++) {
        const r = runs[run - 1]
        const video = r?.render?.image
        const frames = video ? ms[i]?.frames.get(video) : undefined
        for (const at of moments) {
          const index = frames?.length ? Math.round(at * (frames.length - 1)) : 0
          const second = frames?.length && r?.render?.fps ? `${(index / r.render.fps).toFixed(1)}s` : `${Math.round(at * 100)}%`
          tiles.push({ label: [`${p.part ? `${p.part.name}: ` : ''}${v.name} run ${run}`, video ? `${video} ${second}` : `${r?.failed ? 'failed' : 'not made'}`], picture: frames?.[index] })
        }
      }
    }
  const png = contactSheet(tiles, narrow ? moments.length * 2 : moments.length, { title: `${id}: ${p0.call.make.replace('_', ' ')}, seed ${p0.seed}` })
  const row = `${t.multi ? 'base, ' : ''}${perRun ? 'variant and run' : 'variant'}`
  const shown = await host.showSheet(png, { source: 'trial-sheet', label: `${id}: a row per ${row}, a column per moment`, trial: id, tiles: tiles.map((x) => x.label.join(' ')) })
  return {
    ...shown,
    what: narrow
      ? `One picture of the videos: a strip of three tiles per ${row} (the first frame, the middle, the last frame, at the same share of each video's length), two strips side by side, in the order of bases, each tile labelled with the base, the variant, the run, the video and the second. The videos are not shown one by one: video_frames takes stills of one.`
      : `One picture of the videos: a row per ${t.multi ? 'base, variant and run (a block of rows per base, in the order of bases)' : perRun ? 'variant and run' : 'variant (its first run: there are too many runs for a row each)'}, a column per moment (the first frame, a quarter, the middle, three quarters, the last frame, at the same share of each video's length), each tile labelled with the ${t.multi ? 'base, the ' : ''}variant, the run, the video and the second. The videos are not shown one by one: video_frames takes stills of one.`
  }
}

/**
 * trial_options: what a trial of a base could change, up to a stage. The stages with what is on
 * record of each, the texts as they stand with their `what` names, the rule blocks and the ruleset
 * parts each stage reads, the settings that bear on them. A lookup: nothing is made.
 */
export async function trialOptions(a: Record<string, unknown>, host: Pick<TrialHost, 'keptTurn' | 'dir'>): Promise<Record<string, unknown>> {
  const b = baseArg(a)
  const chat = asStr(b.chat)
  const turn = asStr(b.turn)?.toLowerCase()
  if (b.prompt !== undefined) return promptOptions()
  if (b.workflow !== undefined) return workflowOptions(String(b.workflow))
  if (b.script !== undefined) {
    // a script's last turn has nothing on record: what it can change is what a reply of the chat it starts from can
    const s = isObj(b.script) ? b.script : {}
    const said =
      'A script: its last turn has nothing on record, so every stage up to make is made. It takes the changes a reply of a chat takes; a change that holds for every turn (rule:, ruleset:, writer, director, caption_model) and bears on the reply or the direction plays the script again from its first message for that variant, any other is of the last turn. A find in message looks in the last message.'
    if (!asStr(s.chat)) return { base: 'a script', script: said, note: 'With the chat it starts from, the stages, blocks and values of a reply of that chat are shown here.' }
    return { script: said, asTheChatItStartsFromHasThem: await trialOptions({ base: { chat: s.chat, message: s.message ?? 'last' }, make: a.make }, host) }
  }
  if (!chat && !turn)
    throw new Error(
      `No base arrived with this call: it came with ${cameWith(a)}. Nothing was looked up, and the same call will be answered the same way. trial_options is written {"base": {"chat": "<chat id>", "message": "<reply id>"}, "make": "caption"}, or with {"turn": "trn-003"} as its base.`
    )
  const make = a.make === undefined || a.make === null || a.make === '' ? undefined : String(a.make).trim().toLowerCase()
  if (make && !(TRIAL_MAKES as readonly string[]).includes(make)) throw new Error(`make is "${String(a.make)}", which is none of the stages (${TRIAL_MAKES.join(', ')}). Nothing was looked up.`)
  let base: st.BaseRecord
  if (turn) {
    const k = await host.keptTurn(turn)
    base = await st.turnBase(turn, k.turn, k.picture)
  } else base = await st.chatBase(chat!, asStr(b.message) ?? 'last')
  const upTo = (make ?? 'sound') as TrialMake
  const ladder = make ? st.ladderTo(upTo as TurnStage) : [...st.ladderTo('sound'), 'voice' as TurnStage]
  const blocks = st.blocksByStage()
  const tags = base.turn?.swipe.tags ?? []
  const sets = st.rulesetsByStage(tags)
  const { getSettings } = await import('../server/store')
  const o = (await getSettings()).openrouter
  const view = { separate: base.separate, separateSet: base.separate }
  const record = (s: TurnStage): unknown => {
    const t = base.texts[s]
    if (s === 'picture') return base.image ? 'on record' : 'none on record: a trial that makes it renders it'
    if (s === 'voice') return 'the reply spoken: made by the trial'
    if (!st.isWritten(s)) return `rendered: made by the trial (a ${s} on record is not read)`
    return t === undefined ? 'none on record: a trial makes it' : st.clip(t, SHOWN)
  }
  // the values as the base's style has them (docs/styles.md)
  const style = await st.styleOfBase(base)
  const pictureValues = await st.inBaseStyle(base, () => pictureValuesOf(base))
  return {
    base: base.kind === 'turn' ? `the turn ${base.turnId} (of the chat ${base.chat}, place ${base.index + 1})` : `the chat ${base.chat}, ${base.message ? `the reply ${base.message}` : 'no reply yet: the owner\'s latest message'} (place ${base.index + 1})`,
    ...(make ? {} : { make: 'not given: every stage is shown' }),
    stages: ladder.map((s) => ({
      stage: s,
      kind: st.isWritten(s) ? 'written' : 'rendered',
      ...(st.makerOf(s) ? {} : { trial: 'not built yet: a trial that has to make it again is refused' }),
      ...(s === 'caption' && !base.separate ? { writtenBy: 'the director, in its own call: there is no caption writer, so the caption is part of the direction' } : {}),
      onRecord: record(s),
      ruleBlocks: (s === 'direction' && !base.separate ? [...(blocks.direction ?? []), ...(blocks.caption ?? [])] : (blocks[s] ?? [])).filter((x) => x).map((x) => ({ what: x.id, characters: x.characters, rewritten: x.rewritten, ...(x.packsWithOwn ? { packsWithTheirOwn: x.packsWithOwn.map((pk) => `${x.id}@${pk}`) } : {}) })),
      rulesetParts: sets[s] ?? []
    })),
    texts: {
      message: base.said !== undefined ? st.clip(base.said, SHOWN) : 'none: the message before the reply is not the owner\'s',
      reply: base.texts.reply !== undefined ? 'see stages (reply)' : 'none on record',
      caption: base.texts.caption !== undefined ? 'see stages (caption)' : 'none on record',
      motion_prompt: base.texts.motion_prompt !== undefined ? 'see stages (motion_prompt)' : 'none on record',
      line: base.line ?? 'none on record'
    },
    settings: {
      writer: o.writerModel,
      director: o.directorModel,
      caption_model: o.imagePromptModel?.trim() || 'none: the director writes the caption',
      sent_as: base.turn ? (base.turn.swipe.kind ?? (base.turn.swipe.withVideo ? 'video' : 'image')) : 'image (no reply on record)',
      quality: base.turn?.swipe.videoQuality ?? 'standard',
      tags: tags.length ? tags : 'none kept with the turn'
    },
    values: Object.fromEntries(
      ['writer', 'director', 'caption_model', 'sent_as', 'quality', 'tags', 'shots', 'camera', 'happens'].map((w) => [w, st.whatOf(w).reads(view).map((s) => st.folded(s, view)).join(', ')])
    ),
    style: `${style.id} (${style.name}): the base's turns are made in it, and its values are the ones shown`,
    picture: pictureValues,
    ...(await st.inBaseStyle(base, () => videoValuesOf(base)))
  }
}

/** The inputs of a graph a change can name (graph:<node id>.<input>): each node's own values, not its links. */
function graphInputs(g: graphs.Graph): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [id, n] of Object.entries(g)) {
    const own = Object.entries(n.inputs ?? {}).filter(([, v]) => !Array.isArray(v))
    if (own.length) out[id] = `${n.class_type}: ${own.map(([k, v]) => `${k}=${typeof v === 'string' ? st.clip(v, 40) : JSON.stringify(v)}`).join(', ')}`
  }
  return out
}

/** The video, sound and voice values of a turn as they stand: what a change of them is a change from. */
async function videoValuesOf(base: st.BaseRecord): Promise<Record<string, unknown>> {
  const settings = await getSettings()
  const sound = sounds.cleanSoundSettings(settings.sound)
  const out: Record<string, unknown> = {
    sound: { sound: sound.video.workflow || 'none set: make "sound" needs a change of sound', voice: sound.voice.workflow || 'none set: make "voice" needs a change of voice', bearOn: 'sound_prompt and sound: the sound of the video. voice: the voice (it speaks the reply).' }
  }
  try {
    const now = await st.videoNowOf(base)
    if (!now) return out
    const graph = await graphs.loadWorkflow(now.workflow).then((w) => w.graph, () => videos.loadVideoWorkflow(now.workflow).then((w) => w.graph as graphs.Graph, () => undefined))
    out.video = {
      workflow: now.rulesets ? `${now.workflow} as Settings has it, but the rulesets may name another for this turn: a change of workflow is a change all the same` : now.workflow,
      extend_workflow: now.extendWorkflow ?? 'none: later parts are made by the workflow again',
      fps: now.profile.fps,
      seconds: now.profile.seconds,
      megapixels: now.profile.megapixels,
      frame_step: now.profile.frameStep,
      size_step: now.profile.sizeStep,
      parts: now.parts,
      size: `${now.size[0]}x${now.size[1]}`,
      frames: now.frames,
      highLength: `${highLengthOf(cleanVideoSettingsOf(settings))}x${highLengthOf(cleanVideoSettingsOf(settings)) <= 1 ? ' (off: quality "high" is refused)' : ''}`,
      expectedSeconds: Math.round(now.seconds),
      bearOn:
        'workflow, extend_workflow, fps, megapixels, frame_step, size_step and graph:<node id>.<input>: the video, with the motion prompt as the baseline wrote it unless rewrite lists motion_prompt. seconds, parts and end_image: the motion prompt and the video. A saved workflow of the lab can be named as workflow; graph: changes are laid on the graph of the workflow that runs.',
      ...(graph ? { graphInputs: graphInputs(graph) } : {})
    }
  } catch (e) {
    out.video = `not known: ${(e as Error).message}`
  }
  return out
}

/** trial_options of a saved workflow as the base: its placeholders and the inputs of its nodes. */
async function workflowOptions(name: string): Promise<Record<string, unknown>> {
  const b = await st.workflowBase(name, {})
  const wf = b.workflow!
  return {
    base: `the saved workflow "${wf.name}", run as run_graph runs it: make "${wf.output}"`,
    placeholders: graphs.placeholdersOf(wf.graph).map((p) => `value:${p}${p === 'seed' ? ' (the run\'s seed when the base\'s values leave it out)' : ''}`),
    graphInputs: graphInputs(wf.graph),
    howWritten: `{"base": {"workflow": "${wf.name}", "values": {<a value for every placeholder>}}, "make": "${wf.output}", "changes": [{"name": "...", "what": "value:<placeholder>" or "graph:<node id>.<input>", "to": ...}]}`
  }
}

/** The picture's render values of a base as they stand, each with the stage it bears on: what a change of it is a change from. */
async function pictureValuesOf(base: st.BaseRecord): Promise<Record<string, unknown>> {
  const settings = await getSettings()
  const job = await st.baseJob(base)
  const sampling = comfy.samplingOf(settings, job)
  return {
    from: base.image ? 'the picture on record' : base.kind === 'prompt' ? 'a prompt on its own, on the app\'s picture workflow with the model of Settings' : 'no picture on record: what the app renders with now',
    picture_workflow: (settings.comfy.workflow ?? '') || 'none set up: no picture can be made until one is (picture_workflow names one to try)',
    reference_workflow: (settings.comfy.referenceWorkflow ?? '') || 'none set up: nothing is built on a reference picture',
    unet: job.unet,
    loras: (job.loras ?? []).filter((l) => l.strength),
    ...sampling,
    width: job.width,
    height: job.height,
    references: job.references?.length ? 'same: it is built on reference images, with the reference workflow (none renders it from its caption alone)' : 'none: rendered from its caption alone',
    negative: base.negative !== undefined ? `${base.negative.length} characters (what: negative)` : 'the one of Settings',
    bearOn: 'unet, loras, steps, cfg, sampler, scheduler, width, height, aspect, negative, references: the picture.'
  }
}

const cleanVideoSettingsOf = (settings: Awaited<ReturnType<typeof getSettings>>) => videos.cleanVideoSettings(settings.video)

/** trial_options of a prompt on its own: what it can change. */
async function promptOptions(): Promise<Record<string, unknown>> {
  const base = await st.promptBase('', {})
  return {
    base: 'a prompt on its own: rendered on the app\'s picture workflow (as render makes a picture), with make "picture"',
    stages: [{ stage: 'caption', what: 'prompt (or caption): the prompt, with find and put or text' }, { stage: 'picture', kind: 'rendered' }],
    picture: await pictureValuesOf(base),
    cannotChange: 'Nothing of a turn: no reply, direction, reference images, video or sound.'
  }
}
