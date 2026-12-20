import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import * as privatefiles from './privatefiles'
import { isAlternateTag, isBuiltIn, isConditional, isFact, tagName, tagNamed, TURN_FACTS } from '../shared/rulesets'
import type { Pov, RuleSelection } from '../shared/types'
import { familyKey, modeOf, packKindOfBlock, textKey, type PackInput, type PackKind, type WordingLevel, type WordingMode } from '../shared/packs'
import type { TurnStage } from '../shared/lab'
import { count } from './calls'
import * as packs from './packs'
import { library } from './rulesets'
import { libraryDir } from './store'
import { notInTrial, trialRule } from './trialinputs'

/**
 * Instruction wording that can be rewritten without touching the code: the caption rules, and room
 * for further rules to the director. The code ships a default for each block;
 * a rewrite is kept in the library folder (rules.json, with every change logged in
 * rules-history.jsonl), so it survives updates and can be put back.
 *
 * The lab's orchestrator is the one that edits these: it sees the pictures the wording produces. What
 * the code keeps for itself is the structure around the blocks (what is assembled where, the
 * variables, the parsing) and the lines that are not up for rewriting.
 *
 * A block that is selected per turn (the caption blocks, director.extra, picture.check) can say which
 * of its lines a turn needs: see "lines for some turns only" below.
 *
 * A block that is worded for a model (shared/packs.ts PACK_BLOCKS: the generator blocks, the video
 * rules, the caption blocks, the director's sheets) is told since rule isolation as one pack's own text
 * for one input type and nothing else (wordingFor; docs/rule-isolation.md, docs/architecture.md "Rule
 * isolation"). Its shared text here and a family's text are the archive: read and copied, told to no
 * turn.
 */

interface Definition {
  id: string
  about: string
  text: string // the default
  /** Its text may hold @when lines: each step is given only the lines its turn needs. */
  select: boolean
  /** What a step writes by it is checked against its @expect lines (the caption blocks, director.extra). */
  checks: boolean
  /** What its step answers besides text: the fields an @expect line of it can name, each with the values it can have (director.extra). */
  fields?: Fields
  /** It is worded for a model of this kind: a pack of that kind can hold its own version. */
  model?: PackKind
  /** The steps of a turn whose calls read it (shared/lab.ts TURN_STAGES): what a lab trial makes again when its wording changes. */
  steps: TurnStage[]
}

interface Saved {
  text: string
  at: string
  by: string
}

export interface RuleBlock {
  id: string
  about: string
  /** The wording in effect. */
  text: string
  default: string
  overridden: boolean
  changedAt?: string
  changedBy?: string
  /** The block is selected per turn: its text may hold @when lines. */
  selects: boolean
  /** It is worded for a model of this kind, and this text is the shared wording: what a model whose pack has no version of its own is told. */
  model?: PackKind
  /** The packs that have their own version of it (after: said after the levels above, not in their place). */
  packs?: { id: string; name: string; characters: number; after?: true }[]
  /** The families that have their own text of it. */
  families?: { id: string; name: string; characters: number; after?: true }[]
  /** How the text in effect reads, when it has @when lines: each run of lines and the turns it is for. */
  sections?: { when: string; characters: number; expects?: string[] }[]
  /** What is wrong with its @when lines as they stand (a tag that was removed since): the lines after such a line are given to every turn. */
  problems?: string[]
}

const definitions = new Map<string, Definition>()
const MAX_CHARS = 30_000

const file = (): string => join(libraryDir(), 'rules.json')
const historyFile = (): string => join(libraryDir(), 'rules-history.jsonl')

// The rewrites are kept in two files by what the screen has rated them (privatefiles.ts): rules.json holds the
// blocks rated public, rules-private.json the others. Here they are read and written as one.
const SPLIT: privatefiles.Container[] = [{ path: [] }]
privatefiles.kept.stores.push({ file, containers: SPLIT })
privatefiles.kept.logs.push(historyFile)

let cache: { mtime: string; saved: Record<string, Saved> } | undefined

/** The saved rewrites. Read again when a file changes, so an edit made by another process (the lab's command line) is picked up. */
function saved(): Record<string, Saved> {
  const mtime = privatefiles.stamp(file())
  if (cache && cache.mtime === mtime) return cache.saved
  // unreadable or not there: the defaults apply
  const read = privatefiles.readSplit(file(), SPLIT)
  const data = read && typeof read === 'object' ? (read as Record<string, Saved>) : {}
  cache = { mtime, saved: data }
  return data
}

/** The wording in effect: a lab trial's own for its calls (trialinputs.ts), else the rewrite, else the default. */
const inEffect = (d: Definition): string => trialRule(d.id) ?? saved()[d.id]?.text ?? d.text

// ---------------------------------------------------------------- lines for some turns only
//
// Every call of a step used to carry every line of its blocks, whatever the turn was. A block that is
// selected per turn can mark lines as being for some turns only, with a line of its own before them:
//
//   - a rule every picture needs
//   @when several-figures
//   - a rule for pictures of two or more figures
//   @when sword-fight, "sword", "blade"
//   - a rule for a kind of moment
//   @always
//   - another rule every picture needs
//
// "@when" starts a run of lines that ends at the next "@when" or "@always"; the lines before the first
// "@when" and after an "@always" are given to every turn, as all lines were before. After "@when"
// stand alternatives, separated by commas, and the run is given when ANY of them holds. An
// alternative is one of these, or several of them joined with "+", which hold when all of them do:
//   - a name: a fact the app knows of the turn (shared/rulesets.ts TURN_FACTS), or a tag of the library
//     (an always-on tag of the chat, or a conditional tag the director found true of the turn);
//   - words in double quotes: they stand in the text the step works from (what the director reads of
//     the turn, what the caption is written from, the caption a picture is blocked from), or, for
//     the caption of a turn, in what the owner said of the turn (their message and their direction);
//   - words in double quotes after the name of a part of the direction and a colon (staging:"…",
//     motion:"…", PLACES): they stand in that part, and are looked for nowhere else.
//
// A run is the unit: it has its own condition, and its "@expect" lines are in force only when it is
// given. A rule that is for fewer turns than its neighbours gets an "@when" line of its own. What
// such a line could not say before T-0047 was a condition about what the picture shows: a fact and
// words could not be joined (a rule for videos that show a thing stood under "@when with-video" and
// was given, and held, on every video), quoted words were looked for in everything the caption is
// written from, the card's appearance included, so a word for a part of the body held on every turn
// of a character whose card names it, and nothing said whether the user's own body is in the
// picture, which the staging knows.
//
// What the owner said is looked in because the caption is written from what the director made of
// the turn, and the director words the same turn differently every time: a rule that waited on a
// word of the owner's was given when the staging happened to repeat it and left out when it did not
// (T-0046). A run given for the owner's words alone is given and no more: its "@expect" lines hold
// the caption only once the caption itself has one of the run's quoted words, since nothing the
// caption is written from says that the picture shows what the owner spoke of.
//
// The rule that decides every case that is not clear: a run is LEFT OUT only when it is known not to
// apply. Whatever cannot be known at a step (a tag the director is only about to judge, a tag that was
// not judged for this turn, a name nobody knows, a condition that cannot be read) counts as holding.
// A miss costs a picture; a line too many costs a few tokens.
//
// The @ lines themselves never reach a model. A text in which every condition holds is, for the model,
// the text without its @ lines.

/**
 * The parts of a direction that quoted words of an "@when" line can be confined to: what the director
 * staged of the picture (each figure's who, place and doing, and the shot brief), and what it has the
 * video do after its first frame (the motion, or the beats). Before the director has answered there
 * is no such part, and a line that waits on one is given.
 */
export const PLACES = ['staging', 'motion'] as const
export type Place = (typeof PLACES)[number]

/** One thing an alternative asks of a turn: a name that holds, or words that stand in a text. */
export interface Term {
  /** A fact or a tag. */
  name?: string
  /** Words that have to stand in the text, */
  phrase?: string
  /** or, with this, in that part of the direction and nowhere else. */
  in?: Place
}

export interface Alternative {
  /** They all have to hold. */
  terms: Term[]
}

export interface Condition {
  /** As written after "@when". */
  source: string
  alternatives: Alternative[]
  /** What of it could not be read: such a condition holds. */
  unreadable: string[]
}

/** The fields of a step's answer that an @expect line can name, each with the values it can have. */
export type Fields = Record<string, readonly string[]>

/** A field of a step's answer and the value an @expect line asks of it. */
export interface FieldValue {
  name: string
  value: string
}

/**
 * One "@expect" line: alternatives of which what was written by the rule line above it has to meet
 * one. An alternative is words in double quotes (they stand in what was written), or, in a block
 * whose step answers with fields, a field and the value it has to have (view=side).
 */
interface Expect {
  /** As written after "@expect". */
  source: string
  /** The rule line it stands under, as the model reads it; '' when no line stands above it in its run. */
  rule: string
  any: string[]
  fields: FieldValue[]
  unreadable: string[]
}

interface Section {
  /** Absent: for every turn. */
  when?: Condition
  lines: string[]
  expects: Expect[]
  /** Which conditional run of its block it is, counted from 1 (0 for lines every turn gets). */
  nth: number
}

const AT_LINE = /^[ \t]*@([A-Za-z-]*)[ \t]*:?[ \t]*(.*?)[ \t]*$/
const NAME = /^[A-Za-z0-9_-]+$/
const QUOTED = /^["“”](.*)["“”]$/
/** Quoted words confined to a part of the direction: staging:"…". */
const PLACED = /^([A-Za-z]+)[ \t]*:[ \t]*["“”](.*)["“”]$/
/** The fewest letters a quoted word has: a shorter one is found in half the words there are. */
const MIN_PHRASE = 3

/** A text cut at a character wherever that is not inside double quotes. */
function cut(source: string, at: string): string[] {
  const pieces: string[] = []
  let piece = ''
  let quoted = false
  for (const ch of source) {
    if (ch === '"' || ch === '“' || ch === '”') quoted = !quoted
    if (ch === at && !quoted) {
      pieces.push(piece)
      piece = ''
    } else piece += ch
  }
  pieces.push(piece)
  return pieces.map((p) => p.trim())
}

/** What stands after an @ word, cut at the commas that are not inside double quotes. */
const piecesOf = (source: string): string[] => cut(source, ',').filter(Boolean)

/** A field and a value as an @expect line writes them: view=side, image.view = "side". */
const FIELD_VALUE = /^(?:image\.)?([A-Za-z0-9_-]+)[ \t]*=[ \t]*["“”]?([A-Za-z]+)["“”]?$/

/** An "@expect" line: words in double quotes stand after it, and in a block whose step answers with fields, fields with their values. */
function readExpect(source: string, rule: string, fields?: Fields): Expect {
  const out: Expect = { source: source.trim(), rule, any: [], fields: [], unreadable: [] }
  for (const raw of piecesOf(source)) {
    const field = FIELD_VALUE.exec(raw)
    if (field) {
      const name = field[1].toLowerCase()
      const value = field[2].toLowerCase()
      if (fields?.[name]?.includes(value)) out.fields.push({ name, value })
      else out.unreadable.push(raw)
      continue
    }
    const words = plain(QUOTED.exec(raw)?.[1] ?? '').trim()
    if (words.length >= MIN_PHRASE) out.any.push(words)
    else out.unreadable.push(raw)
  }
  if (!out.any.length && !out.fields.length && !out.unreadable.length) out.unreadable.push('(nothing after @expect)')
  return out
}

function readCondition(source: string): Condition {
  const out: Condition = { source: source.trim(), alternatives: [], unreadable: [] }
  for (const raw of piecesOf(source)) {
    const terms = cut(raw, '+').map(readTerm)
    if (terms.every((t): t is Term => !!t)) out.alternatives.push({ terms })
    else out.unreadable.push(raw)
  }
  if (!out.alternatives.length && !out.unreadable.length) out.unreadable.push('(nothing after @when)')
  return out
}

/** One of the things joined with "+" in an alternative; undefined when it cannot be read. */
function readTerm(raw: string): Term | undefined {
  const placed = PLACED.exec(raw)
  const quoted = placed ? placed[2] : QUOTED.exec(raw)?.[1]
  if (quoted !== undefined) {
    const phrase = plain(quoted).trim()
    if (phrase.length < MIN_PHRASE) return undefined
    if (!placed) return { phrase }
    const place = PLACES.find((p) => p === placed[1].toLowerCase())
    return place ? { phrase, in: place } : undefined
  }
  const name = NAME.test(raw) ? tagName(raw) : ''
  return name ? { name } : undefined
}

/** A term as an "@when" line writes it. */
const termText = (t: Term): string => (t.name !== undefined ? t.name : `${t.in ? `${t.in}:` : ''}"${t.phrase}"`)

/**
 * A block's text as runs of lines: each with the turns it is for, and what is expected of what is
 * written by it. A line that starts with @ and is none of @when, @always and @expect is a line of
 * text like any other.
 */
function sectionsOf(text: string, fields?: Fields): Section[] {
  const out: Section[] = [{ lines: [], expects: [], nth: 0 }]
  let nth = 0
  for (const line of text.split('\n')) {
    const m = line.startsWith('@') || /^[ \t]+@/.test(line) ? AT_LINE.exec(line) : null
    const word = m?.[1].toLowerCase()
    const run = out[out.length - 1]
    if (word === 'when') out.push({ when: readCondition(m![2]), lines: [], expects: [], nth: ++nth })
    else if (word === 'always' && !m![2]) out.push({ lines: [], expects: [], nth: 0 })
    else if (word === 'expect') run.expects.push(readExpect(m![2], [...run.lines].reverse().find((l) => l.trim())?.trim() ?? '', fields))
    else run.lines.push(line)
  }
  return out.filter((s) => s.lines.length || s.when || s.expects.length)
}

const hasDirectives = (text: string): boolean => /^[ \t]*@(?:when|always|expect)\b/im.test(text)

/** One conditional run of a block's lines, at one step of one turn: whether the step was given it, and why. */
export interface SectionUse {
  /** "<block>#<n>": the nth conditional run of the block. */
  key: string
  block: string
  /** Its condition, as written. */
  when: string
  given: boolean
  why: string
  /** The quoted words of its condition that are looked for in the text the step works from (not the ones confined to a part of the direction). */
  phrases: string[]
  /**
   * For a run that was left out: the words that would have made it hold, one list per alternative
   * that failed for such words alone. When what the step then wrote has every word of one list, the
   * run applied after all (missed). An alternative that failed for a name that does not hold, or
   * for words confined to a part of the direction, is not among them: what a step writes does not
   * change a fact, and it is not that part.
   */
  lacking?: string[][]
  characters: number
}

/** What is known of a turn at the step a block is assembled for. */
export interface RuleContext {
  /** Whether a fact or tag holds. undefined: it cannot be known at this step, and a run that needs it is given. */
  is: (name: string) => boolean | undefined
  /** The text the step works from, in which quoted words are looked for. Set by the step itself (prompts.ts). */
  text: string
  /**
   * What the owner said of the turn, where the step is not written from it (the caption of a turn:
   * the owner's message and direction, pipeline.ts ownerWords). Quoted words are looked for here as
   * well, and a run they are found in only here is given without being held to its "@expect" lines
   * (ExpectUse.ifWritten). Absent: the step has no such text.
   */
  said?: string
  /**
   * The parts of the direction that quoted words can be confined to (staging:"…"), as the turn has
   * them. Absent, or without a part: it cannot be known at this step (the director has not answered),
   * and a run that waits on it is given.
   */
  places?: Partial<Record<Place, string>>
  /** Runs given whatever their condition says, by key: the second try after a miss. */
  force?: ReadonlySet<string>
  /** Filled while the blocks are assembled: every conditional run, and whether it was given. */
  used: SectionUse[]
  /** Filled while the blocks are assembled: the @expect lines of the lines the step was given. */
  expects: ExpectUse[]
  /**
   * The tags known to hold for the turn at this step (turnContext's tags): which rulesets are open for
   * a ruleset part read beside the blocks (the caption part, the director part: slice 3 of styles).
   * Absent: none is known, and no such part is given.
   */
  tags?: string[]
}

/** An "@expect" line a step is held to: the rule line it stands under was given to the step. */
export interface ExpectUse {
  /** "<block>@<n>": the nth @expect line of the block. */
  key: string
  block: string
  /** The rule line it checks, as the step was given it. */
  rule: string
  /** What was written has to have one of these words, */
  any: string[]
  /** or one of these fields of the step's answer has to have its value. */
  fields?: FieldValue[]
  /** The conditional run it stands in ("<block>#<n>", SectionUse.key); absent for a line every turn gets. */
  run?: string
  /**
   * Its run was given for the owner's words alone (RuleContext.said), and these are the run's quoted
   * words: the line holds what was written only when that has one of them. Until then nothing says
   * the rule applies to the picture, and the line counts as met.
   */
  ifWritten?: string[]
}

const plain = (s: string): string => s.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ')

/** The words stand in the text, at the start of a word ("kiss" finds "kisses" and "kissing", not "rekiss"). */
export function hasPhrase(text: string, phrase: string): boolean {
  const hay = plain(text)
  const needle = plain(phrase).trim()
  if (!needle) return false
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) if (at === 0 || !/[a-z0-9]/.test(hay[at - 1])) return true
  return false
}

/** Whether a term holds: undefined when it cannot be known at this step, 'said' when its words stand only in what the owner said of the turn. */
function termHolds(t: Term, ctx: RuleContext): boolean | undefined | 'said' {
  if (t.name !== undefined) return ctx.is(t.name)
  if (t.in) {
    const part = ctx.places?.[t.in]
    return part === undefined ? undefined : hasPhrase(part, t.phrase!)
  }
  if (hasPhrase(ctx.text, t.phrase!)) return true
  return ctx.said && hasPhrase(ctx.said, t.phrase!) ? 'said' : false
}

/**
 * said: given for the owner's words alone (RuleContext.said), which no other alternative of the condition confirms.
 * lacking: for a run that is not given, the words it was left out for (SectionUse.lacking).
 */
function judge(when: Condition, ctx: RuleContext): { given: boolean; why: string; said?: boolean; lacking?: string[][] } {
  if (when.unreadable.length) return { given: true, why: `its condition cannot be read (${when.unreadable.join(', ')}), so it is given` }
  let open: string | undefined
  let said: string | undefined
  const lacking: string[][] = []
  for (const alt of when.alternatives) {
    const states = alt.terms.map((t) => termHolds(t, ctx))
    const alone = alt.terms.length === 1 && alt.terms[0].phrase !== undefined && !alt.terms[0].in ? alt.terms[0].phrase : undefined
    const failed = alt.terms.filter((_, i) => states[i] === false)
    if (failed.length) {
      // left out for words alone that the step may yet write: it is looked at again then
      if (failed.every((t) => t.phrase !== undefined && !t.in)) lacking.push(failed.map((t) => t.phrase!))
      continue
    }
    if (states.every((s) => s === true))
      return { given: true, why: alone !== undefined ? `"${alone}" stands in the text the step works from` : `${alt.terms.map(termText).join('+')} holds for the turn` }
    if (states.some((s) => s === undefined)) open ??= `${alt.terms.filter((_, i) => states[i] === undefined).map(termText).join(', ')} cannot be known at this step, so it is given`
    else {
      const words = alt.terms.filter((_, i) => states[i] === 'said').map(termText)
      said ??= `${words.join(', ')} ${words.length === 1 ? 'stands' : 'stand'} in what the owner said of the turn (their message or direction), so it is given`
    }
  }
  if (open) return { given: true, why: open }
  return said ? { given: true, why: said, said: true } : { given: false, why: 'none of its alternatives holds for the turn', ...(lacking.length ? { lacking } : {}) }
}

/** The text of a block for one step of one turn. Without a context (a step that knows no turn) every line is given. */
function select(d: Definition, text: string, ctx: RuleContext | undefined): string {
  if (!d.select || !hasDirectives(text)) return text
  const lines: string[] = []
  let expect = 0
  for (const s of sectionsOf(text, d.fields)) {
    const first = expect
    expect += s.expects.length
    // the quoted words of a run that is given for the owner's words alone: its @expect lines wait on them
    let ifWritten: string[] | undefined
    if (s.when && ctx) {
      const key = `${d.id}#${s.nth}`
      const phrases = s.when.alternatives.flatMap((a) => a.terms.flatMap((t) => (t.phrase !== undefined && !t.in ? [t.phrase] : [])))
      const { given, why, said, lacking } = ctx.force?.has(key) ? { given: true, why: 'given after all: what the step wrote without it has its words', said: false, lacking: undefined } : judge(s.when, ctx)
      if (!ctx.used.some((u) => u.key === key)) ctx.used.push({ key, block: d.id, when: s.when.source, given, why, phrases, ...(lacking ? { lacking } : {}), characters: s.lines.join('\n').length })
      if (!given) continue
      if (said) ifWritten = phrases
    }
    lines.push(...s.lines)
    // what the step is held to: the @expect lines of the lines it is given, where what it writes is checked at all
    if (ctx && d.checks)
      s.expects.forEach((e, i) => {
        const key = `${d.id}@${first + i + 1}`
        if ((e.any.length || e.fields.length) && e.rule && !ctx.expects.some((x) => x.key === key))
          ctx.expects.push({ key, block: d.id, rule: e.rule, any: e.any, ...(e.fields.length ? { fields: e.fields } : {}), ...(s.when ? { run: `${d.id}#${s.nth}` } : {}), ...(ifWritten ? { ifWritten } : {}) })
      })
  }
  return lines.join('\n')
}

/**
 * What is known of a turn, as the steps ask it. Leave out what the step cannot know: pov and video
 * for a picture without a chat, the alternate and figures before the director has answered.
 * - tags: the tags known to hold (the always-on tags of the chat, the conditional ones found true).
 *   Absent: nothing is known of any tag.
 * - judged: the conditional tags the director was asked about for this turn ('all': every one, as when
 *   someone names a turn's tags by hand). One of them that is not among tags does not hold; a
 *   conditional tag that was not judged cannot be known.
 */
export function turnContext(o: {
  pov?: Pov
  video?: boolean
  /** The picture's alternate: its name, null for the standard path, absent while it is not known (the director has not answered). */
  alternate?: string | null
  figures?: number
  /** The staging has the user in the picture (TURN_FACTS user-in-view). */
  userInView?: boolean
  /** The parts of the direction quoted words can be confined to, once there is a direction. */
  places?: Partial<Record<Place, string>>
  tags?: string[]
  judged?: string[] | 'all'
  force?: string[]
}): RuleContext {
  const lib = library()
  const facts: Record<string, boolean | undefined> = {
    'first-person': o.pov && o.pov === 'first',
    'second-person': o.pov && o.pov === 'second',
    'third-person': o.pov && o.pov === 'third',
    'with-video': o.video,
    standard: o.alternate === undefined ? undefined : o.alternate === null,
    'several-figures': o.figures === undefined ? undefined : o.figures >= 2,
    'user-in-view': o.userInView
  }
  return {
    is(name) {
      if (isFact(name)) return facts[name]
      const tag = tagNamed(lib, name)
      // an alternate holds when it is the picture's, which is known once the director has answered
      if (tag && isAlternateTag(tag)) return o.alternate === undefined ? undefined : o.alternate === name
      if (!tag || isBuiltIn(name) || !o.tags) return undefined
      if (o.tags.includes(name)) return true
      if (!isConditional(tag)) return false
      return o.judged === 'all' || !!o.judged?.includes(name) ? false : undefined
    },
    text: '',
    places: o.places,
    force: o.force?.length ? new Set(o.force) : undefined,
    used: [],
    expects: [],
    ...(o.tags ? { tags: [...o.tags] } : {})
  }
}

/**
 * The runs a step was not given whose quoted words stand in what it then wrote: they applied after
 * all. Only a run that was left out for those words alone (SectionUse.lacking): one whose fact or
 * tag does not hold, or whose words are looked for in a part of the direction, stays left out
 * whatever the step writes.
 */
export const missed = (ctx: RuleContext | undefined, written: string): SectionUse[] =>
  (ctx?.used ?? []).filter((u) => !u.given && !!u.lacking?.some((words) => words.every((p) => hasPhrase(written, p))))

/** An @expect line holds what a step wrote: always, but for a line of a run given for the owner's words alone, which holds it only once it has one of the run's quoted words. */
export const holds = (e: ExpectUse, written: string): boolean => !e.ifWritten || e.ifWritten.some((p) => hasPhrase(written, p))

/**
 * An @expect line is met by what a step wrote and answered: one of its words stands in the text, or
 * one of its fields has its value. A field the answer does not have cannot be held against it, and
 * neither can a line that does not hold what was written (holds).
 */
export const meets = (e: ExpectUse, written: string, answered?: Record<string, string | undefined>): boolean =>
  !holds(e, written) || e.any.some((p) => hasPhrase(written, p)) || !!e.fields?.some((f) => answered?.[f.name] === undefined || answered[f.name] === f.value)

/** The @expect lines a step was held to that what it wrote does not meet: it has none of their words (and, where the step answers with fields, none of their field values). */
export const unmet = (ctx: RuleContext | undefined, written: string, answered?: Record<string, string | undefined>): ExpectUse[] => (ctx?.expects ?? []).filter((e) => !meets(e, written, answered))

/**
 * A conditional run that a step was given still applies once more is known of the turn: the step was
 * given it because its condition could not be known yet (a tag the director was about to judge), and
 * ctx is what is known after the step answered. A run given for its words, or given after all, applies.
 */
export const stillHolds = (use: SectionUse, ctx: RuleContext): boolean => use.given && (!!ctx.force?.has(use.key) || judge(readCondition(use.when), ctx).given)

const quoted = (words: string[]): string => words.map((w) => `"${w}"`).join(', ')
const alternatives = (e: ExpectUse): string => [...(e.fields ?? []).map((f) => `${f.name}=${f.value}`), ...e.any.map((w) => `"${w}"`)].join(', ')

/** An unmet @expect line, as it is kept with a turn and said to the lab. */
export const expectLabel = (e: ExpectUse): string => `${e.block}: ${e.rule.length > 160 ? `${e.rule.slice(0, 160)}…` : e.rule} @expect ${alternatives(e)}`

/**
 * What the director is told when its direction does not meet @expect lines of rules it was given: it
 * directs once more. answered: the fields of its answer, as it gave them. where: what the words are
 * looked for in, as the director knows it.
 */
export function directionCorrection(lacking: ExpectUse[], answered: Record<string, string | undefined>, where = 'image.figures or image.prompt'): string {
  const rules = new Map<string, ExpectUse[]>()
  for (const e of lacking) rules.set(e.rule, [...(rules.get(e.rule) ?? []), e])
  const asks = (e: ExpectUse): string => {
    const fields = (e.fields ?? []).map((f) => `image.${f.name} ${JSON.stringify(f.value === 'true' ? true : f.value === 'false' ? false : f.value)} (yours is ${JSON.stringify(answered[f.name] === 'true' ? true : answered[f.name] === 'false' ? false : answered[f.name])})`)
    const words = e.any.length ? [`${e.any.length === 1 ? quoted(e.any) : `one of ${quoted(e.any)}`} said in ${where} (yours says none of it)`] : []
    return [...fields, ...words].join(', or ')
  }
  return [
    `CORRECTION. Your direction of this turn does not do what ${rules.size === 1 ? 'a rule' : 'rules'} of your instructions ${rules.size === 1 ? 'requires' : 'require'}, so direct it again.`,
    rules.size === 1 ? 'The rule it does not follow:' : 'The rules it does not follow:',
    ...[...rules].map(([rule, es]) => `${rule.startsWith('-') ? rule : `- ${rule}`}\n  (A direction that follows it has ${es.map(asks).join('; and ')}.)`),
    'Direct the turn again so that it follows this. The fields, the staging (image.figures) and the shot brief (image.prompt) describe one and the same picture: change them together, so that what the rule asks for is how the picture is staged and framed, not a word added at the end. Everything else stays as you directed it. Answer with the whole JSON again.'
  ].join('\n')
}

/** What the step is told when what it wrote does not meet @expect lines of rules it was given: it writes once more. */
export function expectCorrection(written: string, lacking: ExpectUse[]): string {
  const rules = new Map<string, string[][]>()
  for (const e of lacking) rules.set(e.rule, [...(rules.get(e.rule) ?? []), e.any])
  return [
    `CORRECTION. The caption you wrote for this picture does not do what ${rules.size === 1 ? 'a rule' : 'rules'} of your instructions ${rules.size === 1 ? 'requires' : 'require'}, so write it again. Your caption was:`,
    written,
    rules.size === 1 ? 'The rule it does not follow:' : 'The rules it does not follow:',
    ...[...rules].map(([rule, any]) => `${rule.startsWith('-') ? rule : `- ${rule}`}\n  (A caption that follows it says ${any.map((a) => (a.length === 1 ? quoted(a) : `one of ${quoted(a)}`)).join(', and ')}. Yours does not.)`),
    'Write the whole caption again so that it follows this, stating what the rule asks for as part of the picture and not as a word added at the end. Keep everything else of your caption as it is. Output only the caption.'
  ].join('\n')
}

const label = (u: SectionUse): string => `${u.block}: @when ${u.when}`

/** What a step was not given, as it is kept with the turn (types.ts RuleSelection); undefined when it was given everything. */
export function selectionOf(ctx: RuleContext | undefined, again?: SectionUse[]): RuleSelection | undefined {
  const left = (ctx?.used ?? []).filter((u) => !u.given)
  if (!left.length && !again?.length) return undefined
  return { ...(left.length ? { leftOut: left.map(label), characters: left.reduce((n, u) => n + u.characters, 0) } : {}), ...(again?.length ? { givenAfterAll: again.map(label) } : {}) }
}

/** The conditional tags that @when lines of the blocks in effect name: the director is asked about them like about the tags a ruleset is of. */
export function namedTags(): string[] {
  const names = new Set<string>()
  for (const d of definitions.values()) {
    if (!d.select) continue
    // a generator block (rule isolation): the packs' own texts of it, for every input type; its shared and family texts are archived and told to no turn
    const texts = d.model ? packs.library().flatMap((p) => Object.entries(p.wording).flatMap(([key, t]) => (key === d.id || key.startsWith(`${d.id}#`) ? [t.text] : []))) : [inEffect(d)]
    for (const text of texts) {
      if (!hasDirectives(text)) continue
      for (const s of sectionsOf(text)) for (const a of s.when?.alternatives ?? []) for (const t of a.terms) if (t.name !== undefined && !isFact(t.name)) names.add(t.name)
    }
  }
  return [...names]
}

const factNames = (): string => TURN_FACTS.map((f) => f.name).join(', ')

/** What is wrong with the @ lines of a text for this block; [] when nothing is. */
function problemsOf(d: Definition, text: string): string[] {
  const out: string[] = []
  const atLines = text.split('\n').filter((l) => /^[ \t]*@/.test(l))
  if (!atLines.length) return out
  if (!d.select) {
    if (hasDirectives(text)) out.push(`"${d.id}" is not selected per turn: it cannot hold @when, @always or @expect lines. The blocks that can: ${[...definitions.values()].filter((x) => x.select).map((x) => x.id).join(', ')}.`)
    return out
  }
  // @expect lines: only where what the step writes is checked, under the rule line they check, with words that can be read
  const checking = [...definitions.values()].filter((x) => x.checks).map((x) => x.id).join(', ')
  const fieldList = d.fields ? Object.entries(d.fields).map(([name, values]) => `${name} (${values.join(', ')})`).join('; ') : ''
  const how = d.fields
    ? `After @expect stand alternatives separated by commas, of which the direction has to meet one: a field of the direction with the value it has to have, or words in double quotes of at least ${MIN_PHRASE} letters, which have to stand in the staging (image.figures) or the shot brief. The fields: ${fieldList}. Example: @expect view=side   or   @expect "in profile", "from the side"`
    : `After @expect stand words in double quotes of at least ${MIN_PHRASE} letters, separated by commas: the caption has to have one of them. Example: @expect "left of", "to the left" (A field with a value, as in view=side, is for director.extra only: a caption has no fields.)`
  for (const e of sectionsOf(text, d.fields).flatMap((s) => s.expects)) {
    const line = `@expect ${e.source}`
    if (!d.checks) {
      out.push(`"${line}": what a step writes by "${d.id}" is not checked, so an @expect line here would do nothing. The blocks whose step is checked (the caption writer, and the director for director.extra): ${checking}.`)
      continue
    }
    for (const u of e.unreadable) out.push(`"${line}": ${u === '(nothing after @expect)' ? 'nothing follows @expect' : `${u} cannot be read`}. ${how}`)
    if (!e.rule) out.push(`"${line}": no rule line stands above it in its run of lines. An @expect line goes directly under the rule line it checks: that line is what the ${d.fields ? 'director' : 'caption writer'} is shown again when what it wrote does not meet it.`)
  }
  const lib = library()
  const tags = lib.tags.filter((t) => !isBuiltIn(t.name)).map((t) => t.name)
  for (const line of atLines) {
    const m = AT_LINE.exec(line)
    const word = m?.[1].toLowerCase()
    if (word === 'always' && !m![2]) continue
    if (word === 'expect') continue
    if (word !== 'when') {
      out.push(`"${line.trim()}": a line that starts with @ is a direction to the app, and there are three: "@when <alternatives>", "@always" and "@expect <words in double quotes>". Start a line of wording with another character.`)
      continue
    }
    const c = readCondition(m![2])
    for (const u of c.unreadable)
      out.push(
        `"${line.trim()}": ${u === '(nothing after @when)' ? 'nothing follows @when' : `${u} cannot be read`}. After @when stand alternatives separated by commas: a name (a fact or a tag), words in double quotes of at least ${MIN_PHRASE} letters, or such words confined to a part of the direction (${PLACES.map((p) => `${p}:"…"`).join(', ')}); several of these joined with + hold when all do. Examples: @when several-figures, "sword", "blade"   or   @when with-video+user-in-view+staging:"sword"`
      )
    for (const name of c.alternatives.flatMap((a) => a.terms.flatMap((t) => (t.name !== undefined ? [t.name] : []))))
      if (!isFact(name) && !tags.includes(name))
        out.push(
          `"${line.trim()}": ${name} is neither a fact the app knows of a turn (${factNames()}) nor a tag of the library (${tags.join(', ') || 'none yet'}). To look for the word ${name} in the text, write it in double quotes: "${name}". To have the director judge it, make the tag first (ruleset_tag, kind conditional).`
        )
  }
  return out
}

/**
 * Declares a block and returns the function that yields its wording in effect. An empty default
 * makes it an "extra" block: nothing unless something is written into it. select: the block is
 * selected per turn, and the function then takes what is known of the turn (see above). list: the
 * block is a list that fixed steps read, and no model is given it.
 *
 * What a block yields is counted as wording of the lab's for the model call being put together
 * (calls.ts), which is how a turn can say how much of what a step was given the lab can edit.
 */
export function defineRule(
  id: string,
  about: string,
  text: string,
  o: { select?: boolean; list?: boolean; checks?: boolean; fields?: Fields; steps?: TurnStage[] } = {}
): (ctx?: RuleContext, pack?: string, input?: PackInput) => string {
  const d: Definition = { id, about, text, select: !!o.select, checks: !!o.select && !!o.checks, fields: o.select && o.checks ? o.fields : undefined, model: packKindOfBlock(id), steps: o.steps ?? [] }
  definitions.set(id, d)
  // pack, input: the model pack that makes what this step words, and the input type of its workflow. A generator block is that pack's own
  // text for that input type and nothing else (rule isolation); a lab trial can word it (rule:<block>[#<input>]@<pack>) for its calls only
  const textFor = (pack?: string, input?: PackInput): string => wordingFor(d.id, pack, input)
  return o.list ? (ctx, pack, input) => select(d, textFor(pack, input), ctx) : (ctx, pack, input) => count(select(d, textFor(pack, input), ctx))
}

/**
 * The shared wording of a block as it is in effect. For a generator block (PACK_BLOCKS) this is its
 * archived shared text since rule isolation: told to no turn, read and copied from. '' for an id that is
 * no block.
 */
export const sharedText = (id: string): string => {
  const d = definitions.get(id)
  return d ? inEffect(d) : ''
}

/** Whether an id is a block. */
export const isBlock = (id: string): boolean => definitions.has(id)

/** The archived shared text of a generator block, as the archive keeps it: its text and whether it was rewritten from the default. undefined for no block. */
export const archivedShared = (id: string): { text: string; rewritten?: boolean } | undefined => {
  const d = definitions.get(id)
  if (!d) return undefined
  const s = saved()[d.id]
  return { text: s?.text ?? d.text, ...(s ? { rewritten: true } : {}) }
}

/** One level of a block's wording as a model of a pack is told it (slice 3 of styles), or as the archive keeps it (rule isolation). */
export interface WordingPart {
  level: WordingLevel
  /** The family's key (family:<id>) or the pack's id; absent for the shared level. */
  key?: string
  /** How it is said: in place of the levels above, or after them. The shared level is always "in place". */
  mode: WordingMode
  text: string
  /** A lab trial's own text of this level, for its calls only. */
  trial?: true
  /** A generator block's shared or family text: archived, told to no turn (rule isolation). */
  archive?: true
  /** The pack's text: the input type it is for (main when absent). */
  input?: PackInput
}

/**
 * The levels of a block as they were told before rule isolation (the shared wording, then its family's
 * text, then its own, each in place of what is above it or after it), with no trial: what the migration
 * carries over as a pack's own text (scripts/isolationmigrate.ts).
 */
function levelsBefore(d: Definition, pack: string | undefined): WordingPart[] {
  const s = saved()[d.id]
  const out: WordingPart[] = [{ level: 'shared', mode: 'in place', text: s?.text ?? d.text }]
  if (!d.model || !pack) return out
  const fam = packs.familyOf(pack)
  if (fam && fam.kind === d.model) {
    const written = packs.familyTextOf(fam, d.id)
    if (written) out.push({ level: 'family', key: familyKey(fam.id), mode: modeOf(written), text: written.text })
  }
  const own = packs.packTextOf(pack, d.id)
  if (own) out.push({ level: 'pack', key: pack, mode: modeOf(own), text: own.text })
  return out
}

/**
 * The parts of a block's wording, for a model of a pack and an input type. A block that is not worded
 * for a model: its shared wording alone (a lab trial's text of it standing for the written one). A
 * generator block (rule isolation): its archived shared text and its family's archived text, marked
 * archive and told to no turn, then the pack's own text for the input type (a trial's text of
 * rule:<block>[#<input>]@<pack> standing for the written one), which is all the model is told.
 */
export function wordingParts(id: string, pack?: string, input?: PackInput): WordingPart[] {
  const d = definitions.get(id)
  if (!d) return []
  if (!d.model) return [{ level: 'shared', mode: 'in place', text: inEffect(d), ...(trialRule(d.id) !== undefined ? { trial: true as const } : {}) }]
  const s = saved()[d.id]
  const out: WordingPart[] = [{ level: 'shared', mode: 'in place', text: s?.text ?? d.text, archive: true }]
  if (!pack) return out
  const fam = packs.familyOf(pack)
  if (fam && fam.kind === d.model) {
    const written = packs.familyTextOf(fam, id)
    if (written) out.push({ level: 'family', key: familyKey(fam.id), mode: modeOf(written), text: written.text, archive: true })
  }
  const key = textKey(id, input)
  const own = packs.packTextOf(pack, key)
  const tried = trialRule(`${key}@${pack}`)
  const at = input && input !== 'main' ? { input } : {}
  if (tried !== undefined) out.push({ level: 'pack', key: pack, mode: 'in place', text: tried, trial: true, ...at })
  else if (own) out.push({ level: 'pack', key: pack, mode: 'in place', text: own.text, ...at })
  return out
}

/**
 * Two levels' texts, the lower said after the upper: joined as rule texts are joined (a line between).
 * In a block that is selected per turn, an @always line comes between them when the upper has @ lines,
 * so that a run of lines for some turns only ends with its level and never takes the next level's
 * first lines with it.
 */
function joinLevels(d: Definition, upper: string, lower: string): string {
  const a = upper.trim()
  const b = lower.trim()
  if (!a) return b
  if (!b) return a
  return d.select && hasDirectives(a) ? `${a}\n@always\n${b}` : `${a}\n${b}`
}

/** The text the parts of a block come to: each lower level in place of what is above it, or after it. */
function composed(d: Definition, parts: WordingPart[]): string {
  // only the shared level: its text, untouched, as before there were levels
  if (parts.length === 1) return parts[0].text
  let text = ''
  for (const p of parts) text = p.level === 'shared' || p.mode === 'in place' ? p.text : joinLevels(d, text, p.text)
  return text
}

/**
 * A block's wording as a step is told it. A block that is not worded for a model: its wording in
 * effect, whatever pack is given. A generator block (rule isolation): the pack's own text for the input
 * type (main when none is given) and nothing else, a lab trial's text of that key standing for it; no
 * pack, or a pack without that text: ''. The shared and family texts of such a block are never told.
 */
export const wordingFor = (id: string, pack?: string, input?: PackInput): string => {
  const d = definitions.get(id)
  if (!d) return ''
  if (!d.model) return inEffect(d)
  if (!pack) return ''
  const key = textKey(id, input)
  return trialRule(`${key}@${pack}`) ?? packs.packTextOf(pack, key)?.text ?? ''
}

/**
 * What a model of a pack was told of a generator block before rule isolation: the shared wording, its
 * family's text and its own, each in place of what is above it or after it. Read by the migration only.
 */
export const composedArchive = (id: string, pack?: string): string => {
  const d = definitions.get(id)
  return d ? composed(d, levelsBefore(d, pack)) : ''
}

/**
 * The generator blocks among those a step reads that have no text for its pack and input type (rule
 * isolation): a picture or video made so records them, and the turn says "no rules for this model".
 * A block that is not worded for a model is never unguided.
 */
export const unguided = (blocks: readonly string[], pack?: string, input?: PackInput): string[] => blocks.filter((b) => perModel(b) && !wordingFor(b, pack, input).trim())

/**
 * Where each text of a block that a pack's model is told comes from, level by level: how it is said,
 * how long it is, and whether it is told at all. For a generator block only the pack's text is told;
 * its archived levels are listed with told false and archive.
 */
export function wordingLevels(id: string, pack?: string, input?: PackInput): { level: WordingLevel; key?: string; mode: WordingMode; characters: number; told: boolean; trial?: true; archive?: true; input?: PackInput }[] {
  const parts = wordingParts(id, pack, input)
  const lastInPlace = parts.map((p, i) => (p.level === 'shared' || p.mode === 'in place' ? i : -1)).reduce((a, b) => Math.max(a, b), 0)
  return parts.map((p, i) => ({
    level: p.level,
    ...(p.key ? { key: p.key } : {}),
    mode: p.mode,
    characters: p.text.trim().length,
    told: p.archive ? false : i >= lastInPlace && !!p.text.trim(),
    ...(p.trial ? { trial: true as const } : {}),
    ...(p.archive ? { archive: true as const } : {}),
    ...(p.input ? { input: p.input } : {})
  }))
}

/** A block is worded per model: a pack can hold its own version of it. */
export const perModel = (id: string): boolean => !!definitions.get(id)?.model

/** The steps of a turn whose calls read a block ([] for one that no step of a turn reads, or no block). */
export const stepsOf = (id: string): TurnStage[] => [...(definitions.get(id)?.steps ?? [])]

/**
 * What is wrong with the @ lines of a text if it were this block's: [] when nothing is. The check
 * rules_write makes before it writes, for wording that is tried without being written (a lab trial).
 */
export function problemsWith(id: string, text: string): string[] {
  const d = definitions.get(id)
  if (!d) throw new Error(`No rule block "${id}". Blocks: ${[...definitions.keys()].join(', ')}`)
  return problemsOf(d, text.replace(/\r\n/g, '\n').trim())
}

function view(d: Definition): RuleBlock {
  const s = saved()[d.id]
  const trial = trialRule(d.id)
  const text = trial ?? s?.text ?? d.text
  const marked = d.select && hasDirectives(text)
  const problems = marked ? problemsOf(d, text) : []
  return {
    id: d.id,
    about: d.about,
    text,
    default: d.text,
    overridden: !!s,
    changedAt: s?.at,
    changedBy: s?.by,
    selects: d.select,
    ...(d.model ? { model: d.model, packs: packs.withOwn(d.id), ...(packs.familiesWithOwn(d.id).length ? { families: packs.familiesWithOwn(d.id) } : {}) } : {}),
    ...(marked ? { sections: sectionsOf(text, d.fields).map((x) => ({ when: x.when ? x.when.source : 'every turn', characters: x.lines.join('\n').length, ...(x.expects.length ? { expects: x.expects.map((e) => `@expect ${e.source}`) } : {}) })) } : {}),
    ...(problems.length ? { problems } : {})
  }
}

export const listRules = (): RuleBlock[] => [...definitions.values()].map(view)

export function getRule(id: string): RuleBlock {
  const d = definitions.get(id)
  if (!d) throw new Error(`No rule block "${id}". Blocks: ${[...definitions.keys()].join(', ')}`)
  return view(d)
}

function write(next: Record<string, Saved>, entry: Record<string, unknown>): void {
  // a lab trial's wording holds for its own calls only (trialinputs.ts)
  notInTrial('rule block')
  mkdirSync(libraryDir(), { recursive: true })
  privatefiles.writeSplit(file(), next, SPLIT)
  cache = undefined
  privatefiles.appendLog(historyFile(), JSON.stringify(entry), entry)
}

/**
 * Replaces a block's wording. For an extra block, empty text clears it. checked: the @ lines of the
 * text have to be readable and name facts and tags that exist, or nothing is written (the lab's
 * rules_write). A preset's wording is written unchecked: it may name tags this library does not have,
 * and lines under such a name are given to every turn.
 */
export function setRule(id: string, text: string, by: string, reason = '', checked = false): RuleBlock {
  const d = definitions.get(id)
  if (!d) throw new Error(`No rule block "${id}". Blocks: ${[...definitions.keys()].join(', ')}`)
  const clean = text.replace(/\r\n/g, '\n').trim()
  if (clean.length > MAX_CHARS) throw new Error(`The text is ${clean.length} characters; a block holds at most ${MAX_CHARS}.`)
  if (!clean && d.text) throw new Error(`"${id}" cannot be empty: it is a block the instructions are built on. Reset it to go back to the default.`)
  if (checked) {
    const problems = problemsOf(d, clean)
    if (problems.length) throw new Error(`NOTHING WAS WRITTEN: the text has ${problems.length === 1 ? 'a line' : 'lines'} starting with @ that cannot be used as written. ${problems.join(' ')} Send the whole text again with ${problems.length === 1 ? 'that line' : 'those lines'} put right.`)
  }
  const before = view(d)
  const next = { ...saved() }
  if (!clean || clean === d.text.trim()) delete next[id]
  else next[id] = { text: clean, at: new Date().toISOString(), by }
  write(next, { at: new Date().toISOString(), id, by, reason, from: before.text, to: clean })
  return view(d)
}

/** Back to the default the code ships. */
export function resetRule(id: string, by: string): RuleBlock {
  const d = definitions.get(id)
  if (!d) throw new Error(`No rule block "${id}". Blocks: ${[...definitions.keys()].join(', ')}`)
  const before = view(d)
  if (!before.overridden) return before
  const next = { ...saved() }
  delete next[id]
  write(next, { at: new Date().toISOString(), id, by, reason: 'reset to default', from: before.text, to: d.text })
  return view(d)
}
