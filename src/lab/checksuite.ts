import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as decisions from '../server/decisions'
import * as pictureCheck from '../server/picturecheck'
import { getSettings, libraryDir } from '../server/store'
import type { PictureCheckPoint } from '../shared/types'

/**
 * The check suite: pictures of which it is known what they show, each with the questions put to the
 * decision model about it and the answer a sound reading gives. It is what a claim about the model
 * rests on (T-0044): before a kind of point may cause a second render in a chat, the suite has to
 * show, on pictures the owner reviewed, that the model tells a picture that has the thing from one
 * that does not.
 *
 * A case is one call: its pictures, its questions in their exact words and order, and what each is
 * expected to come back as. Two kinds:
 * - questions: the lab's own questions (a statement, a choice, a scale, a place in the frame).
 * - turn: the direction of a chat turn as it stood when the case was made (picturecheck.ts Asked),
 *   held against the case's picture by the app's own question builder as it is now. This is the
 *   regression test of the builder: a change to how the app words a point shows here.
 *
 * The suite lives in the library folder (check-suite/), not in the repository: its pictures are the
 * owner's. suite.json carries a version that goes up with every change, history.jsonl says what
 * changed, runs.jsonl keeps every run. A case is never deleted: one that proved unusable is
 * excluded with the reason, and stays out of the counts.
 */

const FORMAT = 'scenechat-check-suite'

export type SuiteExpect = string

export interface SuiteQuestion {
  type: 'statement' | 'choice' | 'scale' | 'locate'
  /** The statement, the question, or the thing to find, in the exact words that are sent. */
  ask: string
  options?: string[]
  levels?: string[]
  /**
   * statement: yes, no or unsure. choice: the option, in its words. scale: a level number from 0, or
   * a range ("1-2"). locate: left, right, upper or lower (the half of the frame its box centres in).
   */
  expect: SuiteExpect
}

export interface TurnExpect {
  /** A point's key (figure1_doing2), or words that stand in its statement. */
  point: string
  /** shown, unsure, missed, not judged; or "not shown" (anything but shown) and "not missed". */
  expect: string
}

export interface SuiteCase {
  id: string
  added: string
  /** What the pictures are known to show, in the lab's words. */
  label: string
  /** Where the label comes from: the owner's review of the picture, the owner's words as the lab quoted them, or the lab alone. */
  confirmedBy: 'owner review' | 'owner, as quoted by the lab' | 'the lab'
  ownerReview?: string
  ownerWords?: string
  from: { session?: string; images: string[]; chat?: string; message?: string }
  /** The pictures, as files of the suite's own folder. More than one: sent together, in this order. */
  images: string[]
  /** Kept, and left out of the counts: why. */
  excluded?: string
  kind: 'questions' | 'turn'
  context?: string
  questions?: SuiteQuestion[]
  asked?: pictureCheck.Asked
  expects?: TurnExpect[]
}

interface SuiteFile {
  format: typeof FORMAT
  version: number
  cases: SuiteCase[]
}

const dir = (): string => join(libraryDir(), 'check-suite')
const file = (): string => join(dir(), 'suite.json')
const imageFile = (name: string): string => join(dir(), 'images', name)

function load(): SuiteFile {
  if (!existsSync(file())) return { format: FORMAT, version: 0, cases: [] }
  const read = JSON.parse(readFileSync(file(), 'utf8')) as SuiteFile
  if (read?.format !== FORMAT || !Array.isArray(read.cases)) throw new Error(`${file()} is not a check suite.`)
  return read
}

function save(suite: SuiteFile, change: Record<string, unknown>): SuiteFile {
  mkdirSync(join(dir(), 'images'), { recursive: true })
  const next = { ...suite, version: suite.version + 1 }
  const tmp = `${file()}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8')
  renameSync(tmp, file())
  appendFileSync(join(dir(), 'history.jsonl'), JSON.stringify({ at: new Date().toISOString(), version: next.version, ...change }) + '\n', 'utf8')
  return next
}

const flat = (s: unknown): string => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '')

/** A statement as it is put to the model: the lab's image_check and the suite ask it in the same words. */
export const statementAsk = (statement: string, several = false): string => `Is this true of ${several ? 'the pictures' : 'the picture'}? ${statement}`

const STATEMENT_EXPECTS = ['yes', 'no', 'unsure']
const LOCATE_EXPECTS = ['left', 'right', 'upper', 'lower']
const TURN_EXPECTS = ['shown', 'unsure', 'missed', 'not judged', 'not shown', 'not missed']

/** Questions as a case keeps them, from what a tool call gave: every one checked, or an error that names the one that is wrong. */
export function readQuestions(raw: unknown): SuiteQuestion[] {
  if (!Array.isArray(raw) || !raw.length) throw new Error('questions has to be a list of one to twenty questions, each { type, ask, expect } (and options for a choice, levels for a scale).')
  if (raw.length > 20) throw new Error(`${raw.length} questions arrived, and a case holds at most twenty: a case is one call.`)
  return raw.map((r, i) => {
    const q = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>
    const n = `Question ${i + 1}`
    const type = flat(q.type).toLowerCase()
    const ask = flat(q.ask)
    const expect = flat(q.expect)
    if (!ask) throw new Error(`${n} has no ask: the statement, the question or the thing to find.`)
    if (!expect) throw new Error(`${n} ("${ask.slice(0, 60)}") has no expect. A question without a known answer does not belong in the suite.`)
    const texts = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : []).map(flat).filter(Boolean))]
    if (type === 'statement') {
      if (!STATEMENT_EXPECTS.includes(expect.toLowerCase())) throw new Error(`${n}: a statement is expected to come back as yes, no or unsure, and "${expect}" arrived.`)
      return { type, ask, expect: expect.toLowerCase() }
    }
    if (type === 'choice') {
      const options = texts(q.options)
      if (options.length < 2 || options.length > 12) throw new Error(`${n}: a choice needs two to twelve options, and ${options.length} arrived.`)
      const hit = options.find((o) => o.toLowerCase() === expect.toLowerCase())
      if (!hit) throw new Error(`${n}: its expect ("${expect}") is none of its options (${options.join(' | ')}).`)
      return { type, ask, options, expect: hit }
    }
    if (type === 'scale') {
      const levels = texts(q.levels)
      if (levels.length < 2 || levels.length > 10) throw new Error(`${n}: a scale needs two to ten levels, lowest first, and ${levels.length} arrived.`)
      const range = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(expect)
      if (!range || Number(range[2] ?? range[1]) > levels.length - 1 || Number(range[1]) > Number(range[2] ?? range[1]))
        throw new Error(`${n}: a scale is expected at a level number from 0 to ${levels.length - 1}, or a range such as "1-2", and "${expect}" arrived.`)
      return { type, ask, levels, expect }
    }
    if (type === 'locate') {
      if (!LOCATE_EXPECTS.includes(expect.toLowerCase())) throw new Error(`${n}: a thing to locate is expected in the left, right, upper or lower half of the frame, and "${expect}" arrived.`)
      return { type, ask, expect: expect.toLowerCase() }
    }
    throw new Error(`${n}: type is one of statement, choice, scale, locate, and "${flat(q.type)}" arrived.`)
  })
}

export function readTurnExpects(raw: unknown): TurnExpect[] {
  if (!Array.isArray(raw) || !raw.length) throw new Error('expects has to be a list of one to twenty { point, expect }: a point of the turn (its key, or words of its statement) and how it is expected to come back.')
  return raw.slice(0, 20).map((r, i) => {
    const e = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>
    const point = flat(e.point)
    const expect = flat(e.expect).toLowerCase()
    if (!point) throw new Error(`Entry ${i + 1} of expects names no point.`)
    if (!TURN_EXPECTS.includes(expect)) throw new Error(`Entry ${i + 1} of expects ("${point}"): expect is one of ${TURN_EXPECTS.join(', ')}, and "${flat(e.expect)}" arrived.`)
    return { point, expect }
  })
}

/** Adds a case with its pictures. Each picture must be one the decision model takes (a PNG or JPEG). */
export async function add(o: Omit<SuiteCase, 'id' | 'added' | 'images'> & { pictures: Buffer[] }): Promise<{ version: number; case: SuiteCase }> {
  const settings = await getSettings()
  const suite = load()
  const id = `case-${String(suite.cases.length + 1).padStart(3, '0')}`
  mkdirSync(join(dir(), 'images'), { recursive: true })
  const images = o.pictures.map((picture, i) => {
    // a picture the model cannot be sent makes a case that can never run
    const size = decisions.fitPicture(picture, settings.decisions)
    const name = `${id}${o.pictures.length > 1 ? `-${i + 1}` : ''}.${size.mime === 'image/jpeg' ? 'jpg' : 'png'}`
    writeFileSync(imageFile(name), picture)
    return name
  })
  const { pictures: _pictures, ...rest } = o
  const made: SuiteCase = { id, added: new Date().toISOString(), images, ...rest }
  const next = save({ ...suite, cases: [...suite.cases, made] }, { added: id, label: made.label })
  return { version: next.version, case: made }
}

/** Takes a case out of the counts, with the reason (or puts it back). It is kept either way. */
export function exclude(id: string, reason: string | undefined): { version: number; case: SuiteCase } {
  const suite = load()
  const at = suite.cases.findIndex((c) => c.id === id)
  if (at < 0) throw new Error(`No case "${id}" in the check suite. Cases: ${suite.cases.map((c) => c.id).join(', ') || 'none yet'}.`)
  const changed: SuiteCase = { ...suite.cases[at], excluded: reason || undefined }
  const next = save({ ...suite, cases: suite.cases.map((c, i) => (i === at ? changed : c)) }, reason ? { excluded: id, reason } : { included: id })
  return { version: next.version, case: changed }
}

const brief = (c: SuiteCase): Record<string, unknown> => ({
  id: c.id,
  kind: c.kind,
  label: c.label,
  confirmedBy: c.confirmedBy,
  ownerReview: c.ownerReview,
  ownerWords: c.ownerWords,
  from: c.from,
  pictures: c.images.length,
  ...(c.excluded ? { excluded: c.excluded } : {}),
  ...(c.kind === 'questions'
    ? { context: c.context, questions: (c.questions ?? []).map((q) => ({ type: q.type, ask: q.ask, ...(q.options ? { options: q.options } : {}), ...(q.levels ? { levels: q.levels } : {}), expect: q.expect })) }
    : { direction: c.asked, expects: c.expects })
})

export function list(): Record<string, unknown> {
  const suite = load()
  const counted = suite.cases.filter((c) => !c.excluded)
  return {
    version: suite.version,
    cases: suite.cases.map(brief),
    counted: counted.length,
    confirmedByTheOwner: counted.filter((c) => c.confirmedBy !== 'the lab').length,
    excluded: suite.cases.length - counted.length,
    note: suite.cases.length
      ? 'A case confirmed by the lab alone is run and reported, and proves nothing about the model: only cases the owner confirmed count towards turning a second render on.'
      : 'The suite is empty. Add pictures of which it is known what they show: clear ones that have a thing, clear ones that lack it, and ones where it cannot be told (check_suite_add, check_suite_add_turn).'
  }
}

type Verdict = 'pass' | 'fail' | 'not answered'

/** What one question came back as, and whether that is what was expected. */
function judge(q: SuiteQuestion, a: decisions.Answer | undefined, bounds: pictureCheck.Bounds): { got: Record<string, unknown>; value?: number; verdict: Verdict } {
  if (!a || a.type === 'unanswered' || a.type === 'refused') return { got: { notAnswered: a?.type === 'refused' ? 'the model declined' : a?.type === 'unanswered' ? a.why : 'no answer' }, verdict: 'not answered' }
  const r3 = (n: number): number => Math.round(n * 1000) / 1000
  if (q.type === 'statement' && a.type === 'yesno') {
    const read = a.yes < bounds.floor ? 'no' : a.yes >= bounds.sure ? 'yes' : 'unsure'
    return { got: { strength: r3(a.yes), readAs: read }, value: a.yes, verdict: read === q.expect ? 'pass' : 'fail' }
  }
  if (q.type === 'choice' && a.type === 'choice') {
    const at = Number(a.choice.slice(1)) - 1
    const picked = q.options?.[at] ?? a.choice
    return { got: { choice: picked, probability: a.probabilities[a.choice] === undefined ? undefined : r3(a.probabilities[a.choice]) }, value: a.probabilities[`o${(q.options ?? []).indexOf(q.expect) + 1}`], verdict: picked === q.expect ? 'pass' : 'fail' }
  }
  if (q.type === 'scale' && a.type === 'scale') {
    const range = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(q.expect)!
    const level = Math.round(a.score)
    return { got: { score: r3(a.score), nearest: q.levels?.[level] }, value: a.score, verdict: level >= Number(range[1]) && level <= Number(range[2] ?? range[1]) ? 'pass' : 'fail' }
  }
  if (q.type === 'locate' && a.type === 'locate') {
    const x = (a.box.left + a.box.right) / 2
    const y = (a.box.top + a.box.bottom) / 2
    const halves = [x < 0.5 ? 'left' : 'right', y < 0.5 ? 'upper' : 'lower']
    return { got: { box: { left: r3(a.box.left), top: r3(a.box.top), right: r3(a.box.right), bottom: r3(a.box.bottom) }, centredIn: halves.join(' ') }, value: q.expect === 'left' || q.expect === 'right' ? x : y, verdict: halves.includes(q.expect) ? 'pass' : 'fail' }
  }
  return { got: { notAnswered: 'the answer is of another kind than the question' }, verdict: 'not answered' }
}

/** Where a point of a turn's check stands, in the words a case expects it in. */
const standingOf = (p: PictureCheckPoint): string => (p.missed ? 'missed' : p.unsure ? 'unsure' : p.strength !== undefined ? 'shown' : 'not judged')
const meets = (standing: string, expect: string): boolean => (expect === 'not shown' ? standing !== 'shown' : expect === 'not missed' ? standing !== 'missed' : standing === expect)

interface Line {
  ask: string
  expect: string
  /** One entry per exact repeat of the call. */
  got: Record<string, unknown>[]
  values: (number | undefined)[]
  verdicts: Verdict[]
}

/** One exact call of a case: its questions as they are sent, and what each came back as. */
async function once(c: SuiteCase, model: string | undefined, signal: AbortSignal | undefined): Promise<{ lines: Omit<Line, 'got' | 'values' | 'verdicts'>[]; got: Record<string, unknown>[]; values: (number | undefined)[]; verdicts: Verdict[]; cost?: number; model: string }> {
  const settings = await getSettings()
  const bounds = pictureCheck.boundsOf(settings)
  const pictures = c.images.map((name) => readFileSync(imageFile(name)))
  if (c.kind === 'turn') {
    const wanted = pictureCheck.pointsFor({ ...(c.asked ?? {}), retryOn: settings.decisions.retryOn })
    const found = await pictureCheck.check(pictures[0], wanted, settings, { model, signal })
    if (found.error) throw new Error(found.error)
    const rows = (c.expects ?? []).map((e) => {
      const hits = found.points.filter((p) => p.key === e.point || p.text.toLowerCase().includes(e.point.toLowerCase()))
      const standings = hits.map(standingOf)
      return {
        line: { ask: hits.length ? hits.map((p) => `${p.key}: ${p.text}`).join(' + ') : `${e.point} (the app builds no such point from this direction now)`, expect: e.expect },
        got: { standing: standings.join(', ') || undefined, strengths: hits.map((p) => p.strength), ...(hits.length ? {} : { notAnswered: 'no such point' }) } as Record<string, unknown>,
        value: hits[0]?.strength,
        verdict: (!hits.length ? 'not answered' : standings.every((s) => meets(s, e.expect)) ? 'pass' : 'fail') as Verdict
      }
    })
    return { lines: rows.map((r) => r.line), got: rows.map((r) => r.got), values: rows.map((r) => r.value), verdicts: rows.map((r) => r.verdict), cost: found.cost, model: found.model }
  }
  const several = pictures.length > 1
  const questions = c.questions ?? []
  const sent: Record<string, decisions.Question> = Object.fromEntries(
    questions.map((q, i): [string, decisions.Question] => [
      `q${i + 1}`,
      q.type === 'statement'
        ? { type: 'yesno', ask: statementAsk(q.ask, several) }
        : q.type === 'choice'
          ? { type: 'choice', ask: q.ask, options: Object.fromEntries((q.options ?? []).map((o, n) => [`o${n + 1}`, o])) }
          : q.type === 'scale'
            ? { type: 'scale', ask: q.ask, levels: q.levels ?? [] }
            : { type: 'locate', ask: `Locate this in the picture: ${q.ask}` }
    ])
  )
  const state: decisions.StatePart[] = [...(c.context ? [c.context] : []), ...(several ? [`${pictures.length} pictures follow, in order. The questions are about all of them together.`] : []), ...pictures.map((picture) => ({ picture }))]
  const decided = await decisions.decide({ model, state, questions: sent, signal })
  const judged = questions.map((q, i) => judge(q, decided.answers[`q${i + 1}`], bounds))
  return { lines: questions.map((q) => ({ ask: q.ask, expect: q.expect })), got: judged.map((j) => j.got), values: judged.map((j) => j.value), verdicts: judged.map((j) => j.verdict), cost: decided.cost, model: decided.model }
}

/**
 * Runs cases, each call exactly as it is stored, `repeats` times over. Reports, apart from each
 * other: what the cases the owner confirmed came to, what the ones the lab alone labelled came to,
 * and how far the same call differed from itself when repeated (which is the only thing that may be
 * called the model's variance: a difference between two different sets of questions is not).
 */
export async function run(o: { cases?: string[]; repeats?: number; model?: string; signal?: AbortSignal }): Promise<Record<string, unknown>> {
  const suite = load()
  const repeats = Math.min(5, Math.max(1, Math.round(o.repeats ?? 1)))
  const unknown = (o.cases ?? []).filter((id) => !suite.cases.some((c) => c.id === id))
  if (unknown.length) throw new Error(`No such case: ${unknown.join(', ')}. Cases: ${suite.cases.map((c) => c.id).join(', ') || 'none yet'}.`)
  const picked = suite.cases.filter((c) => (o.cases?.length ? o.cases.includes(c.id) : !c.excluded))
  if (!picked.length) throw new Error('There is no case to run: the suite is empty, or every case is excluded.')
  const settings = await getSettings()
  const bounds = pictureCheck.boundsOf(settings)
  let cost: number | undefined
  let model = ''
  const results: { c: SuiteCase; lines: Line[]; error?: string }[] = []
  for (const c of picked) {
    const lines: Line[] = []
    let error: string | undefined
    for (let r = 0; r < repeats && !error; r++) {
      try {
        const got = await once(c, o.model, o.signal)
        model = got.model
        if (got.cost !== undefined) cost = (cost ?? 0) + got.cost
        got.lines.forEach((l, i) => {
          lines[i] ??= { ...l, got: [], values: [], verdicts: [] }
          lines[i].got.push(got.got[i])
          lines[i].values.push(got.values[i])
          lines[i].verdicts.push(got.verdicts[i])
        })
      } catch (e) {
        if (o.signal?.aborted) throw e
        error = e instanceof Error ? e.message : String(e)
      }
    }
    results.push({ c, lines, error })
  }
  // a question passes when every repeat of it passed
  const outcome = (l: Line): Verdict | 'unstable' => (l.verdicts.every((v) => v === 'pass') ? 'pass' : l.verdicts.every((v) => v === 'fail') ? 'fail' : l.verdicts.every((v) => v === 'not answered') ? 'not answered' : 'unstable')
  const tally = (of: typeof results): Record<string, number> => {
    const all = of.flatMap((r) => r.lines.map(outcome))
    return { cases: of.length, questions: all.length, passed: all.filter((v) => v === 'pass').length, failed: all.filter((v) => v === 'fail').length, unstable: all.filter((v) => v === 'unstable').length, notAnswered: all.filter((v) => v === 'not answered').length, couldNotRun: of.filter((r) => r.error).length }
  }
  const counted = results.filter((r) => !r.c.excluded)
  const spreads = results.flatMap((r) =>
    r.lines.flatMap((l) => {
      const values = l.values.filter((v): v is number => v !== undefined)
      return values.length > 1 ? [{ case: r.c.id, ask: l.ask, lowest: Math.round(Math.min(...values) * 1000) / 1000, highest: Math.round(Math.max(...values) * 1000) / 1000, spread: Math.round((Math.max(...values) - Math.min(...values)) * 1000) / 1000 }] : []
    })
  )
  const report = {
    suiteVersion: suite.version,
    model,
    readAs: `a statement: below ${bounds.floor} is no, from ${bounds.sure} is yes, between is unsure`,
    cost: cost === undefined ? undefined : Math.round(cost * 1e6) / 1e6,
    ownerConfirmed: tally(counted.filter((r) => r.c.confirmedBy !== 'the lab')),
    labelledByTheLabAlone: tally(counted.filter((r) => r.c.confirmedBy === 'the lab')),
    ...(results.some((r) => r.c.excluded) ? { excludedCasesRunOnRequest: results.filter((r) => r.c.excluded).map((r) => r.c.id) } : {}),
    exactRepeats:
      repeats > 1
        ? {
            each: `every call was made ${repeats} times with the same pictures, questions and order`,
            questionsCompared: spreads.length,
            largestSpread: spreads.length ? Math.max(...spreads.map((s) => s.spread)) : 0,
            over0_1: spreads.filter((s) => s.spread > 0.1)
          }
        : 'not measured: run with repeats (2 to 5) to see how far the same call differs from itself',
    cases: results.map((r) => ({
      id: r.c.id,
      label: r.c.label,
      confirmedBy: r.c.confirmedBy,
      ...(r.c.excluded ? { excluded: r.c.excluded } : {}),
      ...(r.error ? { couldNotRun: r.error } : {}),
      questions: r.lines.map((l) => ({ ask: l.ask, expect: l.expect, outcome: outcome(l), got: repeats > 1 ? l.got : l.got[0] }))
    })),
    note: 'Only what the owner confirmed counts as evidence about the model. A difference between this run and an earlier one with other questions, or another composition of the call, is not variance: compare exact repeats only.'
  }
  mkdirSync(dir(), { recursive: true })
  appendFileSync(join(dir(), 'runs.jsonl'), JSON.stringify({ at: new Date().toISOString(), repeats, ...report }) + '\n', 'utf8')
  return report
}
