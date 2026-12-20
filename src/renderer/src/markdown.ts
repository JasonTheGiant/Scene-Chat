/**
 * Markdown as language models write it, parsed into a small tree: headings, paragraphs, lists (nested,
 * numbered, with checkboxes), tables, quotes, code blocks and rules; and inside a line bold, italic,
 * struck-through text, code, and links. Written to be forgiving, because a reply is shown while it is
 * still arriving: an unclosed code block is a code block, a table with no rows yet is a table.
 *
 * Nothing here makes HTML. The tree is rendered by the component that uses it, so nothing in a
 * model's text can become markup, and a link can only be an http, https or mailto address.
 */

export type Align = 'left' | 'center' | 'right' | undefined

export type Block =
  | { kind: 'p'; text: string }
  | { kind: 'h'; level: number; text: string }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'hr' }
  | { kind: 'quote'; blocks: Block[] }
  | { kind: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { kind: 'table'; align: Align[]; head: string[]; rows: string[][] }

export interface ListItem {
  /** A checkbox item ("- [x] done"): ticked or not. Absent on an ordinary item. */
  task?: boolean
  blocks: Block[]
}

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong' | 'em' | 'del'; children: Inline[] }
  | { kind: 'link'; href: string; children: Inline[] }

// ---------------------------------------------------------------- blocks

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([\w+#.-]*)/
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/
const QUOTE = /^\s{0,3}>\s?/
const LIST = /^(\s*)([-*+•]|\d{1,9}[.)])(\s+)(.*)$/
const TASK = /^\[([ xX])\]\s+(.*)$/
const SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/

const indentOf = (line: string): number => line.length - line.trimStart().length
/** A line that begins something other than a paragraph or a list: it ends whatever came before it. */
const startsBlock = (line: string): boolean => FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line)

/** The cells of a table row. A pipe written as \| or standing inside `code` is part of its cell. */
function cells(row: string): string[] {
  let s = row.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  const split = (codeAware: boolean): string[] => {
    const out: string[] = []
    let cur = ''
    let inCode = false
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]
      if (ch === '\\' && s[i + 1] === '|') {
        cur += '|'
        i++
      } else if (ch === '|' && !inCode) {
        out.push(cur.trim())
        cur = ''
      } else {
        if (ch === '`' && codeAware) inCode = !inCode
        cur += ch
      }
    }
    out.push(cur.trim())
    return out
  }
  // a stray backtick would swallow the rest of the row: then the pipes are taken as they stand
  return (s.match(/`/g)?.length ?? 0) % 2 === 0 ? split(true) : split(false)
}

const aligns = (separator: string): Align[] =>
  cells(separator).map((c) => (c.startsWith(':') && c.endsWith(':') && c.length > 1 ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : undefined))

function parseList(lines: string[], from: number): [Block, number] {
  const first = LIST.exec(lines[from])!
  const base = first[1].length
  const ordered = /\d/.test(first[2])
  const items: ListItem[] = []
  let i = from
  while (i < lines.length) {
    const m = LIST.exec(lines[i])
    // the next item of this list: the same kind of marker at the same depth
    if (!m || m[1].length < base || m[1].length > base + 1 || /\d/.test(m[2]) !== ordered || RULE.test(lines[i])) break
    const content = m[1].length + m[2].length + Math.min(m[3].length, 4) // the column the item's text starts in
    const own: string[] = [m[4]]
    i++
    let afterBlank = false
    while (i < lines.length) {
      const line = lines[i]
      if (!line.trim()) {
        afterBlank = true
        own.push('')
        i++
        continue
      }
      const indent = indentOf(line)
      if (indent >= base + 2) {
        // deeper than the marker: the item's own (a further paragraph, a nested list, a code block)
        own.push(line.slice(Math.min(indent, content)))
      } else if (afterBlank || LIST.test(line) || startsBlock(line)) break
      else own.push(line.trim()) // the item's paragraph, wrapped onto a line that was not indented
      afterBlank = false
      i++
    }
    while (own.length > 1 && !own[own.length - 1].trim()) own.pop()
    const task = TASK.exec(own[0])
    if (task) own[0] = task[2]
    items.push({ task: task ? task[1] !== ' ' : undefined, blocks: parse(own) })
  }
  return [{ kind: 'list', ordered, start: ordered ? Number.parseInt(first[2], 10) : 1, items }, i]
}

function parse(lines: string[]): Block[] {
  const out: Block[] = []
  let para: string[] = []
  const flush = (): void => {
    if (para.length) out.push({ kind: 'p', text: para.join('\n') })
    para = []
  }
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]

    const fence = FENCE.exec(line)
    if (fence) {
      flush()
      const [, indent, marks, lang] = fence
      const closes = new RegExp(`^\\s*${marks[0]}{${marks.length},}\\s*$`)
      const body: string[] = []
      for (i++; i < lines.length && !closes.test(lines[i]); i++) body.push(lines[i].slice(Math.min(indentOf(lines[i]), indent.length)))
      i++ // the closing line; a block that is not closed yet runs to the end
      out.push({ kind: 'code', lang, text: body.join('\n') })
      continue
    }
    if (!line.trim()) {
      flush()
      i++
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      flush()
      out.push({ kind: 'h', level: heading[1].length, text: heading[2] })
      i++
      continue
    }
    if (RULE.test(line)) {
      flush()
      out.push({ kind: 'hr' })
      i++
      continue
    }
    if (QUOTE.test(line)) {
      flush()
      const inner: string[] = []
      for (; i < lines.length && QUOTE.test(lines[i]); i++) inner.push(lines[i].replace(QUOTE, ''))
      out.push({ kind: 'quote', blocks: parse(inner) })
      continue
    }
    // a table: a row of cells, then a row of dashes with as many cells
    if (line.includes('|') && i + 1 < lines.length && SEPARATOR.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const head = cells(line)
      const align = aligns(lines[i + 1])
      if (head.length === align.length) {
        flush()
        const rows: string[][] = []
        for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes('|') && !startsBlock(lines[i]); i++) {
          const row = cells(lines[i]).slice(0, head.length)
          while (row.length < head.length) row.push('')
          rows.push(row)
        }
        out.push({ kind: 'table', align, head, rows })
        continue
      }
    }
    const item = LIST.exec(line)
    // "2026. was a good year" in the middle of a paragraph is not the start of a list; "1." is
    if (item && !(para.length && /\d/.test(item[2]) && Number.parseInt(item[2], 10) !== 1)) {
      flush()
      const [list, next] = parseList(lines, i)
      out.push(list)
      i = next
      continue
    }
    para.push(line.trim())
    i++
  }
  flush()
  return out
}

export function parseMarkdown(text: string): Block[] {
  return parse(text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n'))
}

// ---------------------------------------------------------------- inside a line

/**
 * What can start inside running text, tried in this order at each position. Emphasis may hold
 * anything else (a link in bold, code in a link's text); code holds only text.
 */
const INLINE = new RegExp(
  [
    /\\(?<escaped>[\\`*_{}[\]()#+\-.!|~<>])/,
    /(?<ticks>`+)(?!`)(?<code>[\s\S]*?[^`])\k<ticks>(?!`)/,
    /!?\[(?<label>(?:[^[\]\\]|\\.)*)\]\(\s*<?(?<href>[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*)>?(?:\s+"[^"]*")?\s*\)/,
    /<(?<auto>(?:https?:\/\/|mailto:)[^\s<>]+)>/,
    /(?<bare>https?:\/\/[^\s<>`]*[^\s<>`.,;:!?'")\]*_~])/,
    /(?<both>\*\*\*|___)(?=\S)(?<bothText>[\s\S]*?\S)\k<both>/,
    /(?<strong>\*\*|__)(?=\S)(?<strongText>[\s\S]*?\S)\k<strong>/,
    /~~(?=\S)(?<del>[\s\S]*?\S)~~/,
    /(?<em>[*_])(?=\S)(?<emText>[\s\S]*?\S)\k<em>/
  ]
    .map((r) => r.source)
    .join('|'),
  'g'
)

const WORD = /[\p{L}\p{N}_]/u
/** Only these go into a link: nothing a model writes can run script or open a local file. */
const safeHref = (href: string): boolean => /^(https?:\/\/|mailto:)/i.test(href)

/**
 * A line's inline parts. `allow` says which link addresses become links (by default http, https and
 * mailto only); the setup guides widen it to links between guides (components/GuideViewer.tsx).
 */
export function parseInline(text: string, allow: (href: string) => boolean = safeHref): Inline[] {
  const out: Inline[] = []
  const say = (t: string): void => {
    if (!t) return
    const last = out[out.length - 1]
    if (last?.kind === 'text') last.text += t
    else out.push({ kind: 'text', text: t })
  }
  const re = new RegExp(INLINE.source, 'g')
  let at = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const g = m.groups ?? {}
    const marker = g.both ?? g.strong ?? g.em
    // snake_case and 2*3*4 are not emphasis: an underscore inside a word is a letter of it
    if (marker?.[0] === '_' && (WORD.test(text[m.index - 1] ?? '') || WORD.test(text[m.index + m[0].length] ?? ''))) {
      say(text.slice(at, m.index + 1))
      at = re.lastIndex = m.index + 1
      continue
    }
    say(text.slice(at, m.index))
    at = m.index + m[0].length
    if (g.escaped !== undefined) say(g.escaped)
    else if (g.code !== undefined) out.push({ kind: 'code', text: g.code.replace(/^ (.*\S.*) $/s, '$1') })
    else if (g.href !== undefined) {
      const label = g.label || g.href
      if (allow(g.href)) out.push({ kind: 'link', href: g.href, children: parseInline(label, allow) })
      else say(label)
    } else if (g.auto !== undefined) out.push({ kind: 'link', href: g.auto, children: [{ kind: 'text', text: g.auto.replace(/^mailto:/, '') }] })
    else if (g.bare !== undefined) out.push({ kind: 'link', href: g.bare, children: [{ kind: 'text', text: g.bare }] })
    else if (g.bothText !== undefined) out.push({ kind: 'strong', children: [{ kind: 'em', children: parseInline(g.bothText, allow) }] })
    else if (g.strongText !== undefined) out.push({ kind: 'strong', children: parseInline(g.strongText, allow) })
    else if (g.del !== undefined) out.push({ kind: 'del', children: parseInline(g.del, allow) })
    else if (g.emText !== undefined) out.push({ kind: 'em', children: parseInline(g.emText, allow) })
  }
  say(text.slice(at))
  return out
}

// ---------------------------------------------------------------- the setup guides

/** A setup guide (docs/guides/*.md) in parts: Markdown, and folds (<details>) that hold parts of their own. */
export type GuidePart = { kind: 'md'; text: string } | { kind: 'fold'; summary: string; parts: GuidePart[] }

const OPEN_FOLD = /^\s*<details\b[^>]*>\s*$/i
const CLOSE_FOLD = /^\s*<\/details>\s*$/i
const SUMMARY = /^\s*<summary>(.*?)<\/summary>\s*$/i

/**
 * A guide as the guide viewer shows it: its title (the first "# " heading, which the viewer puts in its
 * own head) and its parts. A fold is written as GitHub folds it: a line `<details>`, a line
 * `<summary>…</summary>`, the Markdown, and a line `</details>`; folds may hold folds. No other HTML is
 * read: anything else stays text.
 */
export function guideParts(md: string): { title?: string; parts: GuidePart[] } {
  const lines = md.replace(/\r\n?/g, '\n').split('\n')
  let title: string | undefined
  const first = lines.findIndex((l) => l.trim())
  const h = first >= 0 ? lines[first].match(/^#\s+(.*?)\s*$/) : null
  if (h) {
    title = h[1]
    lines.splice(first, 1)
  }
  let i = 0
  const read = (inFold: boolean): GuidePart[] => {
    const parts: GuidePart[] = []
    let text: string[] = []
    const flush = (): void => {
      if (text.some((l) => l.trim())) parts.push({ kind: 'md', text: text.join('\n') })
      text = []
    }
    while (i < lines.length) {
      const l = lines[i]
      if (OPEN_FOLD.test(l)) {
        flush()
        i++
        let summary = 'More detail'
        while (i < lines.length && !lines[i].trim()) i++
        const s = lines[i]?.match(SUMMARY)
        if (s) {
          summary = s[1].trim() || summary
          i++
        }
        parts.push({ kind: 'fold', summary, parts: read(true) })
        continue
      }
      if (CLOSE_FOLD.test(l) && inFold) {
        i++
        break
      }
      text.push(l)
      i++
    }
    flush()
    return parts
  }
  return { title, parts: read(false) }
}
