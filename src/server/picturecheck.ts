import { plainItem, type PictureCheck, type PictureCheckKind, type PictureCheckPoint, type ReferenceView, type Settings } from '../shared/types'
import { decide, type Answer, type Question } from './decisions'
import { defineRule, type RuleContext } from './rules'

/**
 * A turn's picture, held against what was asked of it.
 *
 * The director says what a picture is to show in a form the app already keeps: who is in the frame,
 * where each figure is and what it is doing, what is worn, which alternate it is of, which way the
 * character faces. A picture model follows that only as far as it does, and until now nobody looked:
 * the turn went on with whatever came back, and a video was made from it. With a decision model set
 * (decisions.ts) and pictures checked (Settings.decisions.pictures), each of those points becomes a
 * question about the finished picture, and the answer is a strength from 0 to 1: how sure the model
 * is that the picture has what the direction wanted. The points and their strengths are kept with the
 * picture (SceneImage.check).
 *
 * A strength is read in three, not two (T-0044): below the floor the point is missed, at or above
 * "sure" the picture is taken to have it, and between the two nothing is concluded (unsure). A
 * choice can also come back as "cannot be told", which is no finding either. A reading that proves
 * nothing is never held against a picture and never counted for it.
 *
 * The questions are built here from the direction, so no step of the turn is asked for anything more.
 * The lab adds points of its own with the picture.check block, for the turns its @when lines select.
 *
 * In the mode "retry" a picture is rendered once more only for a miss on a point that is decisive: a
 * kind of point the settings name (Settings.decisions.retryOn; none as shipped) or a line the lab
 * marked "must". Everything else is advice. And the second render is kept only when it is better on
 * the decisive points without being worse on any of them (better): an average over all points cannot
 * buy back a decisive one.
 *
 * The model's reading of one picture can be wrong either way. So nothing here stops a turn: a check
 * that fails leaves the picture as it is, and a second render happens once and never again.
 */

/** The lab's own points: statements and choices a picture of the turns they are for is held to. */
const checkLines = defineRule(
  'picture.check',
  'What a finished picture is checked against by the decision model, beside the points the app builds from the direction, when pictures are checked (set_picture_check). One point a line, about what can be seen in the picture. A statement, worded so that it is plainly true or false of a picture: "The whole of the standing figure is inside the frame, head to feet." With "never:" before it, a statement that must NOT be true: "never: Text, letters or a watermark are visible." A choice between states that exclude each other, for which a row of yes-or-no statements would give numbers that contradict each other: "which: <question> | <the state the picture must show> | <another state> | <another>", the wanted state first; the app adds "it cannot be told from the picture" as a last option, and a picture that gets that answer is not judged on the point. Any of the three with "must" before it ("must: ...", "must never: ...", "must which: ...") is decisive: in the mode retry a miss on it has the picture rendered once more, and a second render that is worse on it is never kept. Without "must" a line is advice: recorded, and no cause for a second render. Mark a line "must" only when the check suite (check_suite_run) shows, on pictures the owner reviewed, that the model tells a picture that has it from one that does not. Lines are for every picture unless they stand under an "@when" line, which makes them for the turns its condition holds for (facts, tags, or quoted words that stand in the staging or the shot brief), as in the caption blocks. At most 12 lines apply to one picture. Nothing of this reaches the picture model: it changes what is checked, never what is drawn.',
  '',
  { select: true, steps: ['picture'] }
)

/** The most lines of picture.check one picture is held to. */
export const MAX_RULE_LINES = 12
const MAX_FIGURES = 4
const MAX_WORN = 10
/** The most separate facts one figure's "doing" is split into. */
const MAX_ATOMS = 3
/** The option the app adds to a choice: the answer that concludes nothing. */
const UNCLEAR = 'unclear'
const UNCLEAR_TEXT = 'It cannot be told from the picture.'

/** The lab's lines for a turn (rules: what is known of it, with the words of its staging and brief as its text). */
export function linesFor(rules: RuleContext): string[] {
  return checkLines(rules)
    .split('\n')
    .map((l) => l.replace(/^\s*[-*•]\s*/, '').trim())
    .filter(Boolean)
    .slice(0, MAX_RULE_LINES)
}

/** A line of picture.check as it is read: a statement, a choice, or one that cannot be used (and why). */
export type CheckLine =
  | { kind: 'statement'; text: string; never: boolean; must: boolean }
  | { kind: 'choice'; ask: string; options: string[]; must: boolean }
  | { kind: 'unusable'; why: string }

export function readLine(line: string): CheckLine {
  let rest = line.replace(/\s+/g, ' ').trim()
  const must = /^must\b\s*:?\s*/i.exec(rest)
  if (must) rest = rest.slice(must[0].length)
  const which = /^which\s*:\s*/i.exec(rest)
  if (which) {
    const [ask, ...options] = rest
      .slice(which[0].length)
      .split('|')
      .map((s) => s.trim())
    const given = [...new Set(options.filter(Boolean))]
    if (!ask) return { kind: 'unusable', why: 'a "which:" line needs a question before the first "|"' }
    if (given.length < 2) return { kind: 'unusable', why: 'a "which:" line needs at least two states after the question, separated by "|", the wanted one first' }
    if (given.length > 8) return { kind: 'unusable', why: 'a "which:" line takes at most eight states' }
    return { kind: 'choice', ask, options: given, must: !!must }
  }
  const never = /^never\s*:\s*/i.exec(rest)
  if (never) rest = rest.slice(never[0].length)
  if (!rest) return { kind: 'unusable', why: 'the line has no statement' }
  return { kind: 'statement', text: rest, never: !!never, must: !!must }
}

/** A point to check: what is kept of it, and the question that asks it. */
export interface Wanted {
  point: Pick<PictureCheckPoint, 'key' | 'about' | 'text' | 'want' | 'decisive'>
  question: Question
}

/** What a picture is to show, as far as the direction says it. */
export interface Asked {
  /** The staging: one entry per figure. viewer: the figure is the body of the one whose eyes the picture is seen through (first person). */
  figures?: { who: string; place: string; doing: string; viewer?: boolean }[]
  /** How many people the staging puts into the frame, not counting the viewer. Absent: not asked (a crowd, or it cannot be counted from the staging). */
  people?: number
  /** Every item worn at the picture's instant. */
  worn?: string[]
  /** The alternates that have a check question, each with whether the picture was made as it (a yes is wanted) or not (a no). */
  alternates?: { name: string; check: string; want: boolean }[]
  /** Which way the character faces. Absent: not asked. */
  view?: ReferenceView
  /** The lab's lines (linesFor). */
  lines?: string[]
  /** The kinds of point a miss on which has the picture rendered again (Settings.decisions.retryOn). */
  retryOn?: PictureCheckKind[]
}

const PEOPLE = ['none', 'one', 'two', 'three', 'more'] as const
const one = (s: string): string => s.replace(/\s+/g, ' ').trim()

/**
 * What a figure is doing, as separate facts: "raising a sword and stepping forward" is two, and a
 * picture can have one without the other. Split where a new "-ing" clause starts after "and", "while",
 * "as", a comma or a semicolon, so "holding a cup and saucer" stays one. One answer for several facts
 * says nothing about which of them failed, and passed a picture that had only the easier one (T-0044).
 */
export function atomsOf(doing: string): string[] {
  const parts = one(doing)
    .split(/\s*;\s*|\s*,?\s+(?:and|while|as|then)\s+(?=(?:\w+ly\s+)?\w+ing\b)|\s*,\s*(?=(?:\w+ly\s+)?\w+ing\b)/i)
    .map((p) => p.replace(/[.,]+$/, '').trim())
    .filter(Boolean)
  return parts.length > MAX_ATOMS ? [...parts.slice(0, MAX_ATOMS - 1), parts.slice(MAX_ATOMS - 1).join(' and ')] : parts
}

/** Words that say a garment is not sitting where it is worn: it is on the figure, and displaced. */
const DISPLACED =
  /(?<![-\w])(pulled|pushed|hiked|lifted|raised|rolled|slipped|slipping|hanging|bunched|tugged|shoved|drawn|open|opened|unbuttoned|unzipped|undone|unfastened|untied|askew|torn|ripped|aside|off (?:one|the|a|her|his|their) shoulders?|around (?:her|his|their|the) (?:ankles|waist|hips|knees|thighs|neck))(?![-\w])/i

/** The points a picture is checked on, each with its question. */
export function pointsFor(o: Asked): Wanted[] {
  const out: Wanted[] = []
  const decisive = (about: PictureCheckKind): { decisive?: true } => (o.retryOn?.includes(about) ? { decisive: true } : {})
  if (o.people !== undefined && o.people >= 0) {
    out.push({
      point: { key: 'people', about: 'people', text: 'How many people the picture shows', want: PEOPLE[Math.min(o.people, 4)], ...decisive('people') },
      question: {
        type: 'choice',
        // the convention (T-0044): a head or a torso is a person; limbs alone are not, whoever they belong to
        ask: 'How many people does the picture show? A person counts when their head or their torso is in the frame. Hands, arms, legs, feet or a lap that reach into the frame without a head or a torso are not a person and are not counted, and neither are people far in the background.',
        options: { none: 'Nobody.', one: 'One person.', two: 'Two people.', three: 'Three people.', more: 'Four or more people.', [UNCLEAR]: UNCLEAR_TEXT }
      }
    })
  }
  ;(o.figures ?? []).slice(0, MAX_FIGURES).forEach((f, i) => {
    const who = one(f.who) || `figure ${i + 1}`
    const doing = one(f.doing)
    const atoms = doing ? atomsOf(doing) : []
    const subject = f.viewer
      ? `The picture is seen through the eyes of a person (called "${who}" here). Only parts of their own body can be in the frame, reaching in from its near edge: hands, arms, legs, a lap.`
      : `A figure in the picture is called "${who}" here.`
    atoms.forEach((atom, n) => {
      out.push({
        point: { key: `figure${i + 1}_doing${atoms.length > 1 ? n + 1 : ''}`, about: 'doing', text: `${who}: ${atom}`, want: 'yes', ...decisive('doing') },
        question: {
          type: 'yesno',
          ask: `${subject} ${atoms.length > 1 ? `They are described as: "${doing}". Is this one part of that true of the picture: ${atom}?` : `Is this true of the picture? They are doing this: ${atom}`}`,
          yes: 'The picture shows exactly that, as far as a still picture can.',
          no: 'The picture does not show that: it shows something else, or an earlier or later moment of it.'
        }
      })
    })
    if (f.viewer)
      // the viewer is no person of the count: what is asked of them is that their part is there
      out.push({
        point: { key: `figure${i + 1}_body`, about: 'body', text: `${who}: part of the viewer's own body reaches into the frame`, want: 'yes', ...decisive('body') },
        question: {
          type: 'yesno',
          ask: 'Is this true of the picture? Part of a body without a head or a torso (hands, arms, legs or a lap) reaches into the frame from its near edge, as the body of the person through whose eyes the picture is seen.',
          yes: 'Such a part of a body is in the foreground.',
          no: 'No such part of a body is in the picture.'
        }
      })
    else if (one(f.place))
      out.push({
        point: { key: `figure${i + 1}_place`, about: 'place', text: `${who}: ${one(f.place)}`, want: 'yes', ...decisive('place') },
        question: {
          type: 'yesno',
          ask: `Is this true of the picture? A figure in it (called "${who}" here) is here in the frame: ${one(f.place)}`,
          yes: 'A figure is at that place in the frame.',
          no: 'No figure is at that place in the frame.'
        }
      })
  })
  ;(o.worn ?? [])
    .map(one)
    .filter(Boolean)
    .slice(0, MAX_WORN)
    .forEach((entry, i) => {
      // without the parts of the body it was recorded on: whether it is there is one question, and where it sits another (T-0044)
      const item = plainItem(entry)
      out.push({
        point: { key: `worn${i + 1}`, about: 'worn', text: item, want: 'worn', ...decisive('worn') },
        question: {
          type: 'choice',
          ask: `Is this on someone in the picture: ${item}? It counts as on them in whatever way it is worn or left on the body: closed or open, pulled aside, pushed up or down, slipping off. Where it sits and how much it covers is not asked.`,
          options: {
            worn: 'Yes: it is visible on someone in the picture, in some way.',
            missing: 'No: the part of the body it belongs on is in the picture, and the item is nowhere on that person.',
            unseen: 'It cannot be told: that part of the body is outside the frame or hidden.'
          }
        }
      })
      if (DISPLACED.test(item))
        out.push({
          point: { key: `worn${i + 1}_state`, about: 'state', text: item, want: 'yes', ...decisive('state') },
          question: {
            type: 'yesno',
            ask: `Is this true of the picture? A garment is worn in the way these words say: ${item}`,
            yes: 'The garment is in that state.',
            no: 'The garment is there in another state, or is not there.'
          }
        })
    })
  for (const a of o.alternates ?? [])
    out.push({
      point: { key: `alternate_${a.name}`, about: 'alternate', text: a.check, want: a.want ? 'yes' : 'no', ...decisive('alternate') },
      question: { type: 'yesno', ask: a.check, yes: 'Yes.', no: 'No.' }
    })
  if (o.view)
    out.push({
      point: { key: 'view', about: 'view', text: 'Which way the main figure faces the camera', want: o.view, ...decisive('view') },
      question: {
        type: 'choice',
        ask: 'Which way does the main figure of the picture face, as the camera sees them?',
        options: { front: 'Towards the camera: the face and the front of the body are seen.', side: 'Sideways: the figure is seen in profile.', back: 'Away from the camera: the back is seen.', [UNCLEAR]: UNCLEAR_TEXT }
      }
    })
  ;(o.lines ?? []).slice(0, MAX_RULE_LINES).forEach((raw, i) => {
    const line = readLine(raw)
    if (line.kind === 'unusable') return
    const must = line.must ? { decisive: true as const } : {}
    if (line.kind === 'statement') {
      out.push({ point: { key: `rule${i + 1}`, about: 'rule', text: line.text, want: line.never ? 'no' : 'yes', ...must }, question: { type: 'yesno', ask: `Is this true of the picture? ${line.text}` } })
      return
    }
    // the states go to the model in the order of their words, so that the wanted one is not always the first it reads
    const sorted = [...line.options].sort((a, b) => a.localeCompare(b))
    const options = Object.fromEntries([...sorted.map((text, n) => [`s${n + 1}`, text] as [string, string]), [UNCLEAR, UNCLEAR_TEXT]])
    out.push({ point: { key: `rule${i + 1}`, about: 'rule', text: `${line.ask} ${line.options[0]}`, want: `s${sorted.indexOf(line.options[0]) + 1}`, ...must }, question: { type: 'choice', ask: line.ask, options } })
  })
  return out
}

/** The lines of picture.check that cannot be used as written, each with why: what chat_picture_check tells the lab. */
export const unusableLines = (lines: string[]): { line: string; why: string }[] =>
  lines.flatMap((line) => {
    const read = readLine(line)
    return read.kind === 'unusable' ? [{ line, why: read.why }] : []
  })

/** Said to the decision model with the picture: what it is looking at, and how to read the names in the questions. */
const INTRO =
  'The picture below is one frame of an illustrated story. Each question is about what can be seen in it. A name in a question stands for a figure of the picture and says nothing about how that figure looks: go by what a figure is doing and where it is. Judge only what is visible in this one picture, and where the picture does not show enough to tell, answer that way rather than guess.'

const round = (n: number): number => Math.round(n * 1000) / 1000

/** How a strength is read: missed below floor, taken as shown from sure, nothing concluded between. */
export interface Bounds {
  floor: number
  sure: number
}
export const boundsOf = (settings: Settings): Bounds => {
  const floor = settings.decisions.floor
  return { floor, sure: Math.max(floor, settings.decisions.sure ?? 0.7) }
}

/** A point with the model's answer read into it: its strength, and what that strength says. */
export function readPoint(w: Wanted, a: Answer | undefined, bounds: Bounds): PictureCheckPoint {
  const point: PictureCheckPoint = { ...w.point }
  if (!a || a.type === 'unanswered') return point
  if (a.type === 'refused') return { ...point, refused: true }
  let strength: number | undefined
  if (a.type === 'yesno') strength = w.point.want === 'no' ? 1 - a.yes : a.yes
  else if (a.type === 'choice') {
    const options = w.question.type === 'choice' ? w.question.options : {}
    // a lab choice is kept by its words, not by the key it was sent under
    point.saw = w.point.about === 'rule' && a.choice !== UNCLEAR ? (options[a.choice] ?? a.choice) : a.choice
    const p = a.probabilities
    if (w.point.about === 'worn') {
      // an item whose part of the body is out of the frame says nothing about the picture
      const unseen = p.unseen ?? (a.choice === 'unseen' ? 1 : 0)
      if (unseen >= 0.5) return { ...point, unseen: true }
      const worn = p.worn ?? (a.choice === 'worn' ? (a.confidence ?? 1) : 0)
      const missing = p.missing ?? (a.choice === 'missing' ? (a.confidence ?? 1) : 0)
      strength = worn + missing > 0 ? worn / (worn + missing) : undefined
    } else {
      // "it cannot be told" is no finding: the point is not judged
      const unclear = p[UNCLEAR] ?? (a.choice === UNCLEAR ? 1 : 0)
      if (a.choice === UNCLEAR || unclear >= 0.5) return { ...point, unclear: true }
      const has = p[w.point.want] ?? (a.choice === w.point.want ? (a.confidence ?? 1) : a.confidence === undefined ? 0 : 1 - a.confidence)
      // among the states that say something
      strength = unclear < 1 ? has / (1 - unclear) : undefined
    }
  }
  if (strength === undefined) return point
  strength = round(Math.min(1, Math.max(0, strength)))
  return { ...point, strength, ...(strength < bounds.floor ? { missed: true } : strength < bounds.sure ? { unsure: true } : {}) }
}

/** The average strength of the points that have one; 1 when none has (nothing was found against the picture). */
export const meanOf = (points: PictureCheckPoint[]): number => {
  const judged = points.filter((p) => p.strength !== undefined)
  return judged.length ? round(judged.reduce((n, p) => n + p.strength!, 0) / judged.length) : 1
}

/** The decisive points of a check that were missed: what a second render is for. */
export const decisiveMisses = (c: PictureCheck): PictureCheckPoint[] => c.points.filter((p) => p.decisive && p.missed)

/** A point in a line: what was wanted, and how strongly the picture has it. */
export const pointLine = (p: PictureCheckPoint): string => {
  const what =
    p.about === 'people' || p.about === 'view' || p.about === 'alternate'
      ? `${p.text}: wanted ${p.want}`
      : p.about === 'rule' && p.want === 'no'
        ? `not: ${p.text}`
        : p.about === 'worn'
          ? `worn: ${p.text}`
          : p.about === 'state'
            ? `worn that way: ${p.text}`
            : p.text
  const how = p.refused
    ? 'not answered (declined)'
    : p.unseen
      ? 'cannot be told: out of the frame or hidden'
      : p.unclear
        ? 'cannot be told from the picture'
        : p.strength === undefined
          ? 'not answered'
          : `${Math.round(p.strength * 100)}%${p.missed ? ' (missed)' : p.unsure ? ' (unsure)' : ''}`
  const saw = p.saw && p.about !== 'worn' && p.saw !== p.want && p.saw !== UNCLEAR && !(p.about === 'rule' && p.text.endsWith(p.saw)) ? `, saw ${p.saw}` : ''
  return `${p.decisive ? 'must: ' : ''}${what.endsWith('.') ? what.slice(0, -1) : what}: ${how}${saw}`
}

/**
 * Checks one picture on these points. Never throws for anything the service does: a check that could
 * not be made comes back with its error and no points, and the picture stands as it is. Only a stop
 * asked for from outside (signal) is passed on.
 */
export async function check(png: Buffer, wanted: Wanted[], settings: Settings, o: { signal?: AbortSignal; model?: string } = {}): Promise<PictureCheck> {
  const bounds = boundsOf(settings)
  const began = Date.now()
  const model = o.model?.trim() || settings.decisions.model
  try {
    const decided = await decide({ model: o.model, state: [INTRO, { picture: png }], questions: Object.fromEntries(wanted.map((w) => [w.point.key, w.question])), signal: o.signal })
    const points = wanted.map((w) => readPoint(w, decided.answers[w.point.key], bounds))
    return { model: decided.model, at: Date.now(), ms: decided.ms, cost: decided.cost, ...bounds, points, missed: points.filter((p) => p.missed).length }
  } catch (e) {
    if (o.signal?.aborted) throw e
    return { model, at: Date.now(), ms: Date.now() - began, ...bounds, points: [], missed: 0, error: e instanceof Error ? e.message : String(e) }
  }
}

/** Where a decisive point stands: missed, nothing concluded, or shown. */
const standing = (p: PictureCheckPoint | undefined): number => (!p ? 1 : p.missed ? 0 : p.strength !== undefined && !p.unsure ? 2 : 1)

/**
 * Whether picture b is to be kept over picture a, both checked on the same points: b misses fewer
 * decisive points, stands no worse than a on any decisive point (one a had and b has lost, or is
 * no longer sure of, rules b out), and misses no more points in all. The average plays no part: it
 * let a picture that lost the one thing that mattered win on the many that did not (T-0044).
 */
export function better(b: PictureCheck, a: PictureCheck): boolean {
  if (b.error || decisiveMisses(b).length >= decisiveMisses(a).length) return false
  for (const pa of a.points.filter((p) => p.decisive)) if (standing(b.points.find((p) => p.key === pa.key)) < standing(pa)) return false
  return b.missed <= a.missed
}

/** A check as the lab reads it: every point with its strength, weakest first, and the whole in a line. */
export function view(c: PictureCheck): Record<string, unknown> {
  const rank = (p: PictureCheckPoint): number => p.strength ?? 2
  return {
    summary: summary(c),
    model: c.model,
    seconds: Math.round(c.ms / 100) / 10,
    cost: c.cost,
    readAs: `below ${c.floor}: missed; from ${c.sure ?? c.floor}: the picture has it; between: unsure, nothing concluded`,
    missed: c.missed,
    decisiveMissed: decisiveMisses(c).length,
    unsure: c.points.filter((p) => p.unsure).length,
    average: c.error ? undefined : meanOf(c.points),
    points: [...c.points]
      .sort((a, b) => rank(a) - rank(b))
      .map((p) => ({
        key: p.key,
        about: p.about,
        statement: p.text,
        wanted: p.want,
        strength: p.strength,
        saw: p.saw,
        ...(p.decisive ? { decisive: true } : {}),
        ...(p.missed ? { missed: true } : p.unsure ? { unsure: true } : {}),
        ...(p.unseen
          ? { notJudged: 'its part of the body is outside the frame or hidden' }
          : p.unclear
            ? { notJudged: 'the model answered that it cannot be told from the picture' }
            : p.refused
              ? { notJudged: 'the model declined the question' }
              : p.strength === undefined
                ? { notJudged: 'no answer that could be read' }
                : {})
      })),
    again: c.again,
    error: c.error
  }
}

/** The check in one line, as the turn's record and the lab read it. */
export function summary(c: PictureCheck): string {
  if (c.error) return `The check could not be made: ${c.error}`
  const judged = c.points.filter((p) => p.strength !== undefined).length
  const unsure = c.points.filter((p) => p.unsure).length
  const untold = c.points.length - judged
  const must = decisiveMisses(c).length
  const head = c.missed ? `${c.missed} of ${judged} points below ${Math.round(c.floor * 100)}%${must ? ` (${must} of them decisive)` : ''}` : `no point of ${judged} below ${Math.round(c.floor * 100)}%`
  const again = c.again
    ? c.again.error
      ? `; a second render was tried and failed (${c.again.error})`
      : c.again.kept === 'second'
        ? `; this is the second render, kept over the first (${c.again.other.missed} missed there)`
        : `; a second render had ${c.again.other.missed} missed and was not kept`
    : ''
  const cost = c.cost === undefined ? '' : `, $${c.cost.toFixed(5)}`
  return `${head}${unsure ? `, ${unsure} unsure` : ''}${untold ? `, ${untold} not judged` : ''}, average ${Math.round(meanOf(c.points) * 100)}%${cost}${again}`
}
