import type { VideoPromptLine } from '../shared/types'

/**
 * A motion prompt put together by the app (docs/rule-isolation.md, "How a video prompt is put
 * together"): OPENING + CHANGES + LINE.
 *
 * - The opening is the first frame, put in through the checkpoint's video.opening template: the
 *   template's {{first}} is the first frame's text (the picture prompt word for word, or a model's
 *   rewriting of it), and for a first-and-last workflow {{last}} is the last frame's.
 * - The changes are the one part a model writes: what happens to each element of the opening over the
 *   clip. Where something is said aloud it writes a marker, [[SAY 1]], [[SAY 2]], ..., one per piece of
 *   the line, at the point of the action where that piece is said.
 * - The line is put in at each marker through the checkpoint's video.dialogue template: {{words}} is
 *   the piece, {{who}} the character who says it, {{voice}} how their voice sounds in the words of
 *   their card. An empty template puts no words in (a workflow that is handed the line as a sound, a
 *   model that does not speak): the markers are taken out.
 *
 * Everything here is deterministic and reads nothing: what a model wrote goes in as it came, and what
 * does not fit (a marker with no piece, a piece with no marker) is handled the same way every time and
 * said in the record. Nothing names a model: the templates are data.
 *
 * Templates: {{name}} is a value; {{#name}}...{{/name}} is kept only when the value is not empty, so a
 * template can say "in {{voice}}" only for a card that describes the voice.
 */

/** The marker of a piece of the line (counted from 1), as the writer of the changes is told to write it. */
export const marker = (n: number): string => `[[SAY ${n}]]`

/** A marker as a writer may write it: any case, spaces inside, and quotes around it that the template's own quoting stands in for. */
const MARKER = /["“”]?\[\[\s*say\s*(\d+)\s*\]\]["“”]?/gi

/** The line in video.opening that ends its template: what follows it is the rules a converted opening is rewritten by. */
const RULES_LINE = /^[ \t]*---[ \t]*$/m

/**
 * The text of a video.opening block in its two parts: the template (everything up to a line that is
 * only "---"), and the rules by which a picture prompt is rewritten into the video model's format for
 * a converted opening (everything after it). No such line: all of it is the template.
 */
export function openingParts(text: string): { template: string; rules: string } {
  const t = text.replace(/\r\n/g, '\n')
  const m = RULES_LINE.exec(t)
  if (!m) return { template: t.trim(), rules: '' }
  return { template: t.slice(0, m.index).trim(), rules: t.slice(m.index + m[0].length).trim() }
}

/** The names a template has a place for ({{name}} or a section of it). */
export const placesOf = (template: string): string[] => [...new Set([...template.matchAll(/\{\{\s*[#/]?\s*([A-Za-z]+)\s*\}\}/g)].map((m) => m[1].toLowerCase()))]

/** The names each template block can put in: anything else would be put in as nothing. */
export const TEMPLATE_PLACES: Record<string, readonly string[]> = {
  'video.opening': ['first', 'last'],
  'video.dialogue': ['words', 'who', 'voice', 'n', 'quoted']
}

/**
 * Why a text of a template block cannot be used as written, or undefined. A name the app has no value
 * for ({{line}} where {{words}} was meant) would be put in as nothing, and the line or the first frame
 * would be left out of every video of the model without a word: so it is refused. For video.opening
 * only the template (above its line of three dashes) is read; the rules of a converted opening below
 * it are words for a model. Any other block: undefined.
 */
export function templateProblem(block: string, text: string): string | undefined {
  const known = TEMPLATE_PLACES[block]
  if (!known) return undefined
  const template = block === 'video.opening' ? openingParts(text).template : text
  const unknown = placesOf(template).filter((p) => !known.includes(p))
  if (!unknown.length) return undefined
  return `${block} has no value for ${unknown.map((u) => `{{${u}}}`).join(', ')}: it would be put in as nothing. The names it can put in: ${known.map((k) => `{{${k}}}`).join(', ')}.`
}

/**
 * A template with its values in: {{name}} becomes the value ('' for a name without one), and
 * {{#name}}...{{/name}} is kept only when that value is not empty. Values are put in as text: nothing
 * in them is read as part of the template.
 */
export function fillTemplate(template: string, values: Record<string, string | undefined>): string {
  const value = (name: string): string => (values[name.toLowerCase()] ?? '').trim()
  // sections first, innermost first, so a section inside a section is decided by its own name
  let t = template
  for (let guard = 0; guard < 20; guard++) {
    const next = t.replace(/\{\{\s*#\s*([A-Za-z]+)\s*\}\}((?:(?!\{\{\s*#)[\s\S])*?)\{\{\s*\/\s*\1\s*\}\}/g, (_, name: string, inner: string) => (value(name) ? inner : ''))
    if (next === t) break
    t = next
  }
  // the values: replaced in one pass, so a value that holds "{{...}}" is never read as a placeholder
  return t.replace(/\{\{\s*([A-Za-z]+)\s*\}\}/g, (_, name: string) => value(name))
}

/** The first frame (and the last) put into the opening template; whether the template had a place for each. */
export function fillOpening(template: string, first: string, last?: string): { text: string; firstSaid: boolean; lastSaid: boolean } {
  const places = placesOf(template)
  return {
    // the first frame's text goes in as it is: only the ends are trimmed
    text: fillTemplate(template, { first, last: last ?? '' }).trim(),
    firstSaid: places.includes('first') && !!first.trim(),
    lastSaid: !!last?.trim() && places.includes('last')
  }
}

/** Spacing put right where a marker was taken out or filled: no doubled spaces, no space before a mark that closes a clause, no doubled commas. */
function tidy(text: string): string {
  return text
    .replace(/[ \t]+/g, ' ')
    .replace(/ +([,.;:!?…])/g, '$1')
    .replace(/([,;:])(?:\s*[,;:])+/g, '$1')
    .replace(/ *\n */g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

/** Letters and digits only, lower case: how a piece is looked for in what a model wrote, whatever its quotes and spacing. */
const bare = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export interface Assembled {
  /** The motion prompt the video model is given. */
  prompt: string
  /** Each piece of the line and where it went. */
  lines: VideoPromptLine[]
  /** Markers that had no piece (a number past the last piece, or one written a second time): taken out. */
  markersRemoved: number
}

/**
 * OPENING + CHANGES + LINE, put together. opening: the opening as the template gave it ('' none).
 * changes: what the model wrote. pieces: the line in the pieces it was picked as, in order ([] when
 * nothing is said). dialogue: the template a piece is put in by ('' none).
 *
 * At each marker the piece of its number is put in by the template, once. A marker whose number has
 * no piece, or whose piece was put in already, is taken out. A piece no marker was written for is put
 * in after the changes, by the template, in order; unless the changes hold its words already (a
 * writer that wrote them instead of the marker), when it is not said twice. With an empty template no
 * words go in: every marker is taken out, and every piece is recorded as left out.
 */
export function assembleVideoPrompt(o: { opening: string; changes: string; pieces: string[]; dialogue: string; who?: string; voice?: string; quoted?: boolean }): Assembled {
  const pieces = o.pieces.map((p) => p.trim()).filter(Boolean)
  const template = o.dialogue.trim()
  // quoted: the video model makes the voice from what its prompt quotes (a workflow that takes only {{speechText}});
  // otherwise the line is handed to the workflow as a sound, and a template can leave the words out ({{#quoted}}...{{/quoted}})
  const said = (n: number): string =>
    template ? fillTemplate(template, { words: pieces[n], who: o.who, voice: o.voice, n: String(n + 1), quoted: o.quoted ? 'yes' : '' }).trim() : ''
  const at: (VideoPromptLine['at'] | undefined)[] = pieces.map(() => undefined)
  let markersRemoved = 0
  const changes = tidy(
    o.changes.replace(MARKER, (_m, num: string) => {
      const i = Number(num) - 1
      if (!(i >= 0 && i < pieces.length) || at[i]) {
        markersRemoved++
        return ''
      }
      const words = said(i)
      at[i] = words ? 'marker' : 'left out'
      return words
    })
  )
  const written = bare(o.changes.replace(MARKER, ' '))
  const after: string[] = []
  pieces.forEach((p, i) => {
    if (at[i]) return
    if (!template || !said(i)) at[i] = 'left out'
    else if (bare(p) && written.includes(bare(p))) at[i] = 'in the changes'
    else {
      at[i] = 'end'
      after.push(said(i))
    }
  })
  const prompt = [o.opening.trim(), changes, after.filter(Boolean).join(' ')].filter(Boolean).join(' ')
  return { prompt: prompt.trim(), lines: pieces.map((say, i) => ({ say, at: at[i]! })), markersRemoved }
}
