/**
 * Writes src/server/screenvocab.ts: the words of the app's own identifiers.
 *
 * The gate (src/server/gate.ts) hands a moderated reader a key or an identifier without a rating
 * only when every word in it is one of the app's own: a field name, a state, the name of a call or
 * a tool. Anything else under such a key (a label, a file name, a title used as a key) is content
 * and waits for its rating. This script collects those words from the source: every identifier in
 * the code, and every string literal that is one token ('running', 'chats:get', 'first-person').
 * Comments and other strings are prose and are left out. The owner's terms (screencriteria.ts) are
 * never taken for the app's own words: the gate checks them when it runs.
 *
 * Run after adding fields or states:  npx tsx scripts/screenvocab.ts
 * A word that is missing does no harm: the gate asks the checking model about it once.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { wordsOf } from '../src/shared/screen'

const ROOT = resolve(__dirname, '..')
const SKIP = new Set(['screenvocab.ts'])

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const at = join(dir, name)
    if (statSync(at).isDirectory()) files(at, out)
    else if (/\.(ts|tsx|mts)$/.test(name) && !SKIP.has(name)) out.push(at)
  }
  return out
}

/** The code of a source file without its comments, and its string literals apart. A template literal counts as prose whole. */
function parts(src: string): { code: string; strings: string[] } {
  let code = ''
  const strings: string[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    const d = src[i + 1]
    if (c === '/' && d === '/') {
      while (i < src.length && src[i] !== '\n') i++
    } else if (c === '/' && d === '*') {
      i = src.indexOf('*/', i + 2)
      i = i < 0 ? src.length : i + 2
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1
      let s = ''
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\') j++
        s += src[j] ?? ''
        j++
      }
      if (c !== '`') strings.push(s)
      code += ' '
      i = j + 1
    } else {
      code += c
      i++
    }
  }
  return { code, strings }
}

const words = new Set<string>()
const take = (text: string): void => {
  for (const w of wordsOf(text)) words.add(w)
}
for (const dir of ['src/shared', 'src/server', 'src/lab', 'src/renderer/src']) {
  for (const file of files(join(ROOT, dir))) {
    const { code, strings } = parts(readFileSync(file, 'utf8'))
    for (const id of code.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) ?? []) take(id)
    for (const s of strings) if (/^[A-Za-z][A-Za-z0-9_.:/-]{0,40}$/.test(s)) take(s)
  }
}

const sorted = [...words].sort()
const lines: string[] = []
for (let i = 0; i < sorted.length; i += 14) lines.push(`  '${sorted.slice(i, i + 14).join(' ')}'`)
writeFileSync(
  join(ROOT, 'src/server/screenvocab.ts'),
  `/**\n * The words of the app's own identifiers: field names, states, the names of calls and tools.\n * Written by scripts/screenvocab.ts from the source, not by hand. The gate (gate.ts) hands a key or\n * an identifier over without a rating only when every word in it is one of these.\n */\nexport const VOCABULARY: ReadonlySet<string> = new Set(\n  [\n${lines.join(',\n')}\n  ]\n    .join(' ')\n    .split(' ')\n)\n`
)
console.log(`${sorted.length} words`)
