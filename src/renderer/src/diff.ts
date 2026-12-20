/**
 * What changed between two texts, word by word: for showing a rewrite as one text with only the
 * words that were added or removed marked, where two whole blocks would leave the reader to find
 * the difference themselves.
 */
export interface DiffPart {
  kind: 'same' | 'add' | 'del'
  text: string
}

/** Words, runs of white space and single punctuation marks: a comma after a word is not part of the word, so "hair," and "hair" are the same word. */
const tokens = (text: string): string[] => text.match(/\s+|[\p{L}\p{N}'’-]+|[^\s\p{L}\p{N}]/gu) ?? []

/** Above this many cells the comparison is not made (two long texts: a fraction of a second becomes seconds). */
const MOST_CELLS = 4_000_000

/**
 * The parts of `after` with what was taken out of `before` set between them, in reading order.
 * Undefined when the texts are too long to compare.
 */
export function diffWords(before: string, after: string): DiffPart[] | undefined {
  const a = tokens(before)
  const b = tokens(after)
  // what both begin and end with is the same without comparing
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const x = a.slice(head, a.length - tail)
  const y = b.slice(head, b.length - tail)
  if (x.length * y.length > MOST_CELLS) return undefined

  // the longest run of tokens both have in order (lengths from the end, so that the walk goes forward)
  const w = y.length + 1
  const len = new Uint32Array((x.length + 1) * w)
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--) len[i * w + j] = x[i] === y[j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1])

  const out: DiffPart[] = []
  const push = (kind: DiffPart['kind'], text: string): void => {
    if (!text) return
    const last = out[out.length - 1]
    if (last?.kind === kind) last.text += text
    else out.push({ kind, text })
  }
  push('same', a.slice(0, head).join(''))
  let i = 0
  let j = 0
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      push('same', x[i])
      i++
      j++
    } else if (len[(i + 1) * w + j] >= len[i * w + j + 1]) push('del', x[i++])
    else push('add', y[j++])
  }
  while (i < x.length) push('del', x[i++])
  while (j < y.length) push('add', y[j++])
  push('same', a.slice(a.length - tail).join(''))
  return tidy(out)
}

/**
 * Changes that meet are one change: what was removed first, then what stands in its place. And two
 * words replaced one after the other are one replacement, the space between them included, so that
 * "slightly frizzy" turned into "very coiled" reads as that and not as four marks in a row.
 */
function tidy(parts: DiffPart[]): DiffPart[] {
  type Item = { same: string } | { del: string; add: string }
  const items: Item[] = []
  for (const p of parts) {
    const last = items[items.length - 1]
    if (p.kind === 'same') {
      if (last && 'same' in last) last.same += p.text
      else items.push({ same: p.text })
    } else {
      const change = last && !('same' in last) ? last : undefined
      if (change) change[p.kind] += p.text
      else items.push({ del: p.kind === 'del' ? p.text : '', add: p.kind === 'add' ? p.text : '' })
    }
  }
  const joined: Item[] = []
  for (const it of items) {
    const gap = joined[joined.length - 1]
    const before = joined[joined.length - 2]
    if (!('same' in it) && it.del && it.add && gap && 'same' in gap && /^\s+$/.test(gap.same) && before && !('same' in before) && before.del && before.add) {
      joined.pop()
      before.del += gap.same + it.del
      before.add += gap.same + it.add
    } else joined.push(it)
  }
  const out: DiffPart[] = []
  for (const it of joined) {
    if ('same' in it) out.push({ kind: 'same', text: it.same })
    else {
      if (it.del) out.push({ kind: 'del', text: it.del })
      if (it.add) out.push({ kind: 'add', text: it.add })
    }
  }
  return out
}

/** How much of the two texts a comparison marks as changed, from 0 (nothing) to 1 (everything). */
export function changedShare(parts: DiffPart[]): number {
  let changed = 0
  let all = 0
  for (const p of parts) {
    all += p.text.length
    if (p.kind !== 'same') changed += p.text.length
  }
  return all ? changed / all : 0
}
