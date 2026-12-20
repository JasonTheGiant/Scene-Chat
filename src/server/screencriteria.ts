import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanCriteria, criteriaState, plainOf, wordsOf, type CriteriaState, type ScreenCriteria } from '../shared/screen'
import { MAX_QUESTIONS } from './decisions'
import { libraryDir } from './store'

/**
 * What the screen goes by (shared/screen.ts ScreenCriteria): the owner's own words for what is
 * private, kept in <library>/screen/criteria-private.json. The file is named private whatever it
 * holds: it is the owner's wording of what they keep private, and nothing rates it. The audit API
 * never serves it. The lab reads it with private_get (its answer screened like any tool result for a
 * moderated model) and proposes a change with private_set, which waits for the owner's yes.
 *
 * A rating holds only under the criteria it was made by: each one of the model's carries the hash of
 * the questions it answered (textHash for a text, pictureHash for a picture or a video), and one made
 * under other questions counts as none, so what changed is rated again. Terms are not hashed: a text
 * that holds one is private whatever is on record (ratings.ts).
 */

const file = (): string => join(libraryDir(), 'screen', 'criteria-private.json')

let cache: { at: string; value: ScreenCriteria } | undefined
const stampOf = (f: string): string => {
  try {
    const s = statSync(f)
    return `${f}:${s.mtimeMs}:${s.size}`
  } catch {
    return `${f}:none`
  }
}

/** The criteria in force: none (unset) when the owner has said nothing. */
export function criteria(): ScreenCriteria {
  const f = file()
  const at = stampOf(f)
  if (cache?.at === at) return cache.value
  let value: ScreenCriteria = { sets: [] }
  try {
    value = cleanCriteria(JSON.parse(readFileSync(f, 'utf8')))
  } catch {
    // none yet, or not readable: unset, so nothing is rated public
  }
  cache = { at, value }
  return value
}

export const state = (): CriteriaState => criteriaState(criteria())

/** Writes the owner's criteria: the screen goes by them from the next rating on. */
export function save(raw: unknown): ScreenCriteria {
  const value = cleanCriteria(raw)
  // a picture is asked every question at once, and a text every set's question: each in one decision call
  const pictures = value.sets.reduce((n, s) => n + (s.picture?.length ?? 0), 0)
  const texts = value.sets.filter((s) => s.text).length
  if (pictures > MAX_QUESTIONS) throw new Error(`There are ${pictures} questions about a picture, and a picture is asked at most ${MAX_QUESTIONS} at once. Nothing was saved.`)
  if (texts > MAX_QUESTIONS) throw new Error(`There are ${texts} questions about a text, and a text is asked at most ${MAX_QUESTIONS} at once. Nothing was saved.`)
  const f = file()
  mkdirSync(join(libraryDir(), 'screen'), { recursive: true })
  const tmp = `${f}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  renameSync(tmp, f)
  cache = undefined
  return criteria()
}

const sha = (x: unknown): string => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 12)

/** The questions asked of a text, as they stand: the sets that have one, by name. */
export const textAsks = (): { name: string; ask: string }[] => criteria().sets.flatMap((s) => (s.text ? [{ name: s.name, ask: s.text }] : []))
/** The questions asked of a picture: each under the key of its answer, "<set>.<n>". */
export const pictureAsks = (): { key: string; ask: string }[] => criteria().sets.flatMap((s) => (s.picture ?? []).map((ask, i) => ({ key: `${s.name}.${i + 1}`, ask })))

/** The hash a text's rating by the model is made under; undefined when no text is asked about. */
export function textHash(): string | undefined {
  const asks = textAsks()
  return asks.length ? `c${sha(asks)}` : undefined
}
/** The same for a picture or a video. */
export function pictureHash(): string | undefined {
  const asks = pictureAsks()
  return asks.length ? `c${sha(asks)}` : undefined
}

// ---------- terms ----------

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

let matcher: { of: ScreenCriteria; re?: RegExp; words: Set<string> } | undefined
function terms(): { re?: RegExp; words: Set<string> } {
  const c = criteria()
  if (matcher?.of === c) return matcher
  const all = c.unrestricted ? [] : c.sets.flatMap((s) => s.terms ?? [])
  const parts = all.map((t) => (t.endsWith('*') ? `${escape(t.slice(0, -1).trim())}[\\p{L}\\p{N}]*` : escape(t)).replace(/\s+/g, '\\s+')).filter((p) => p && p !== '[\\p{L}\\p{N}]*')
  matcher = {
    of: c,
    re: parts.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${parts.join('|')})(?![\\p{L}\\p{N}])`, 'iu') : undefined,
    words: new Set(all.flatMap((t) => wordsOf(t.replace(/\*$/, ''))))
  }
  return matcher
}

/** A text holds one of the owner's terms: as it is written, or with its symbol letters made plain and its joined words taken apart. */
export function termIn(text: string): boolean {
  const { re } = terms()
  if (!re) return false
  if (re.test(text)) return true
  const plain = plainOf(text)
  return plain !== text && re.test(plain)
}

/** A word of one of the owner's terms: never one of the app's own identifier words for the gate (gate.ts). */
export const termWord = (word: string): boolean => terms().words.has(word.toLowerCase())

/** How much the criteria hold, in counts only (the status of the screen; never their words). */
export function counts(): { text: number; picture: number; terms: number } {
  const c = criteria()
  return { text: textAsks().length, picture: pictureAsks().length, terms: c.sets.reduce((n, s) => n + (s.terms?.length ?? 0), 0) }
}
