import { createContext, memo, useContext, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'

/**
 * What a tool call was given, or what it answered, laid out for reading: names next to their values,
 * long text as text with its line breaks, lists numbered, and what is inside something set in under
 * it. Nothing of the data is changed: this only reads the text that is kept and draws it. The page
 * keeps a long result only up to a length, so the text often stops in the middle of the JSON: it is
 * read as far as it goes and the place where it stops is marked. Text that is not JSON is shown as
 * it is.
 */

type Str = { t: 'str'; v: string; cut?: boolean }
/** A number, true, false or null, kept as it was written (a seed longer than a number holds stays whole). */
type Lit = { t: 'lit'; v: string; cut?: boolean }
/** A name whose value was never written: the text stopped before it. */
type Gap = { t: 'gap' }
/** cut: the text stopped between two of its members. open: its closing bracket was never written. */
type Arr = { t: 'arr'; items: Node[]; cut?: boolean; open?: boolean }
type Obj = { t: 'obj'; entries: [string, Node][]; cut?: boolean; open?: boolean }
type Node = Str | Lit | Gap | Arr | Obj

const ESCAPES: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }
const NUMBER = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/
const HEX4 = /^[0-9a-fA-F]{4}$/
const WORD = /[-+.0-9A-Za-z]/

/**
 * Reads JSON that may stop anywhere. Gives nothing for text that is not an object or a list, or that
 * is wrong before its end.
 */
export function readJson(source: string): { root: Arr | Obj; cut: boolean; marked: boolean } | undefined {
  // the app ends a text it shortened with this sign
  const marked = source.endsWith('…')
  const t = marked ? source.slice(0, -1) : source
  let i = 0
  let cut = false
  const bad = new Error('not JSON')
  const ws = (): void => {
    while (i < t.length && (t[i] === ' ' || t[i] === '\n' || t[i] === '\r' || t[i] === '\t')) i++
  }
  const string = (): { v: string; cut: boolean } => {
    i++
    let out = ''
    while (i < t.length) {
      const c = t[i]
      if (c === '"') {
        i++
        return { v: out, cut: false }
      }
      if (c !== '\\') {
        out += c
        i++
        continue
      }
      const e = t[i + 1]
      if (e === undefined) break
      if (e === 'u') {
        const hex = t.slice(i + 2, i + 6)
        if (hex.length < 4) break
        if (!HEX4.test(hex)) throw bad
        out += String.fromCharCode(parseInt(hex, 16))
        i += 6
      } else {
        if (!(e in ESCAPES)) throw bad
        out += ESCAPES[e]
        i += 2
      }
    }
    i = t.length
    // half of a character that takes two units draws as a broken sign
    const last = out.charCodeAt(out.length - 1)
    return { v: last >= 0xd800 && last <= 0xdbff ? out.slice(0, -1) : out, cut: true }
  }
  /** The text ended inside this list or object. Only the innermost one is marked. */
  const ended = <T extends Arr | Obj>(node: T): T => {
    node.open = true
    if (!cut) {
      cut = true
      node.cut = true
    }
    return node
  }
  const value = (): Node => {
    ws()
    if (i >= t.length) {
      cut = true
      return { t: 'gap' }
    }
    const c = t[i]
    if (c === '"') {
      const s = string()
      if (s.cut) cut = true
      return s.cut ? { t: 'str', v: s.v, cut: true } : { t: 'str', v: s.v }
    }
    if (c === '[') {
      i++
      const node: Arr = { t: 'arr', items: [] }
      for (;;) {
        ws()
        if (i >= t.length) return ended(node)
        if (t[i] === ']') {
          i++
          return node
        }
        if (node.items.length) {
          if (t[i] !== ',') throw bad
          i++
          ws()
          if (i >= t.length) return ended(node)
        }
        node.items.push(value())
      }
    }
    if (c === '{') {
      i++
      const node: Obj = { t: 'obj', entries: [] }
      for (;;) {
        ws()
        if (i >= t.length) return ended(node)
        if (t[i] === '}') {
          i++
          return node
        }
        if (node.entries.length) {
          if (t[i] !== ',') throw bad
          i++
          ws()
          if (i >= t.length) return ended(node)
        }
        if (t[i] !== '"') throw bad
        const key = string()
        ws()
        if (key.cut || i >= t.length) {
          cut = true
          node.open = true
          node.entries.push([key.v, { t: 'gap' }])
          return node
        }
        if (t[i] !== ':') throw bad
        i++
        node.entries.push([key.v, value()])
      }
    }
    const from = i
    while (i < t.length && WORD.test(t[i])) i++
    const v = t.slice(from, i)
    if (!v) throw bad
    if (NUMBER.test(v) || v === 'true' || v === 'false' || v === 'null') return { t: 'lit', v }
    if (i >= t.length) {
      cut = true
      return { t: 'lit', v, cut: true }
    }
    throw bad
  }
  try {
    ws()
    if (t[i] !== '{' && t[i] !== '[') return undefined
    const root = value() as Arr | Obj
    ws()
    if (i < t.length) return undefined
    // shortened right behind its last bracket: there was more, and this is where it went
    if (marked && !cut) root.cut = cut = true
    return { root, cut, marked }
  } catch {
    return undefined
  }
}

/** The same JSON set out over lines, for the Raw view: every value as written, and no bracket that the text never closed. */
function print(n: Node, pad = ''): string {
  if (n.t === 'gap') return '…'
  if (n.t === 'lit') return n.cut ? `${n.v}…` : n.v
  if (n.t === 'str') return n.cut ? `${JSON.stringify(n.v).slice(0, -1)}…` : JSON.stringify(n.v)
  const [a, z] = n.t === 'arr' ? ['[', ']'] : ['{', '}']
  const inner = `${pad}  `
  const parts = n.t === 'arr' ? n.items.map((x) => inner + print(x, inner)) : n.entries.map(([k, x]) => `${inner}${JSON.stringify(k)}: ${print(x, inner)}`)
  if (n.cut) parts.push(`${inner}…`)
  if (!parts.length) return a + z
  return `${a}\n${parts.join(',\n')}${n.open ? '' : `\n${pad}${z}`}`
}

/** What is said at the place where the text stops. */
const CutNote = createContext('')

function Cut(): React.JSX.Element {
  return <span className="ld-cut">… {useContext(CutNote)}</span>
}

const SHORT = 72
const CHIP = 48
const scalar = (n: Node): n is Str | Lit | Gap => n.t === 'str' || n.t === 'lit' || n.t === 'gap'
/** Fits on the line of its name. */
const short = (n: Node): n is Str | Lit | Gap => n.t !== 'str' ? scalar(n) : n.v.length <= SHORT && !n.v.includes('\n')
/** A list of a few words each: drawn as a row of small tags. */
const chips = (n: Node): boolean => n.t === 'arr' && !!n.items.length && n.items.every((x) => (x.t === 'lit' && !x.cut) || (x.t === 'str' && !x.cut && !!x.v && x.v.length <= CHIP && !x.v.includes('\n')))
const empty = (n: Node): boolean => (n.t === 'arr' && !n.items.length && !n.cut) || (n.t === 'obj' && !n.entries.length && !n.cut)
/** Goes behind its name on one line; anything else gets its name as a heading with the value under it. */
const inline = (n: Node): boolean => short(n) || chips(n) || empty(n)

const count = (n: number, one: string, many: string): string => `${n.toLocaleString()} ${n === 1 ? one : many}`
/** What a folded part holds, in a few words. */
function holds(n: Node): string {
  if (n.t === 'arr') return count(n.items.length, 'item', 'items')
  if (n.t === 'obj') return count(n.entries.length, 'entry', 'entries')
  if (n.t === 'str') return count(n.v.length, 'character', 'characters')
  return ''
}

function Inline({ node }: { node: Node }): React.JSX.Element {
  if (node.t === 'gap') return <Cut />
  if (node.t === 'lit')
    return (
      <span className={node.v === 'null' ? 'ld-dim' : 'ld-lit'}>
        {node.v}
        {node.cut && <Cut />}
      </span>
    )
  if (node.t === 'str')
    return node.v || node.cut ? (
      <span>
        {node.v}
        {node.cut && <Cut />}
      </span>
    ) : (
      <span className="ld-dim" title='"" (text with nothing in it)'>
        empty
      </span>
    )
  if (node.t === 'arr' && chips(node))
    return (
      <span className="ld-chips">
        {node.items.map((x, i) => (
          <span key={i} className="ld-chip">
            {(x as Str | Lit).v}
          </span>
        ))}
        {node.cut && <Cut />}
      </span>
    )
  return (
    <span className="ld-dim" title={node.t === 'arr' ? '[] (a list with nothing in it)' : '{} (nothing in it)'}>
      none
    </span>
  )
}

/** Text of more than a line: with its line breaks, and only its beginning while it is long. */
function LongText({ node }: { node: Str }): React.JSX.Element {
  const lines = useMemo(() => node.v.split('\n').length, [node.v])
  const long = node.v.length > 1600 || lines > 24
  const [all, setAll] = useState(false)
  // text that is itself JSON or code keeps its columns
  const code = /^\s*(\{|\[|```)/.test(node.v)
  return (
    <div className="ld-long">
      <div className={`ld-text${code ? ' code' : ''}${long && !all ? ' clamped' : ''}`}>{node.v}</div>
      {long && (
        <button className="ld-more" onClick={() => setAll(!all)}>
          {all ? 'Show less' : `Show all (${lines > 1 ? `${count(lines, 'line', 'lines')}, ` : ''}${count(node.v.length, 'character', 'characters')})`}
        </button>
      )}
      {node.cut && (
        <div>
          <Cut />
        </div>
      )}
    </div>
  )
}

/** A value without its name. */
function Body({ node }: { node: Node }): React.JSX.Element {
  if (inline(node)) return <Inline node={node} />
  if (node.t === 'str') return <LongText node={node} />
  if (node.t === 'obj') return <Fields node={node} />
  return <Items node={node as Arr} />
}

function Items({ node }: { node: Arr }): React.JSX.Element {
  return (
    <div className="ld-items">
      {node.items.map((x, i) => (
        <div key={i} className="ld-item">
          <span className="ld-n">{i + 1}</span>
          <div className="ld-item-body">
            <Body node={x} />
          </div>
        </div>
      ))}
      {node.cut && <Cut />}
    </div>
  )
}

function Fields({ node }: { node: Obj }): React.JSX.Element {
  // only a group with something to fold keeps the column for the arrows
  const folds = node.entries.some(([, x]) => !inline(x))
  return (
    <div className={`ld-fields${folds ? '' : ' flat'}`}>
      {node.entries.map(([k, x], i) => (
        <Field key={i} name={k} node={x} />
      ))}
      {node.cut && <Cut />}
    </div>
  )
}

function Field({ name, node }: { name: string; node: Node }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  if (inline(node))
    return (
      <div className="ld-row">
        <span className="ld-key">{name}</span>
        <span className="ld-val">
          <Inline node={node} />
        </span>
      </div>
    )
  return (
    <div className="ld-block">
      <button className="ld-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span className="ld-key">{name}</span>
        {!open && <span className="ld-holds">{holds(node)}</span>}
      </button>
      {open && (
        <div className="ld-nest">
          <Body node={node} />
        </div>
      )}
    </div>
  )
}

/**
 * One part of a tool call under its heading: formatted when it is JSON, with a switch to the JSON
 * itself, and as plain text when it is not.
 */
export default memo(function LabData({ label, text, what }: { label: string; text: string; what: 'input' | 'result' }): React.JSX.Element {
  const read = useMemo(() => readJson(text), [text])
  const [raw, setRaw] = useState(false)
  if (!read) {
    return (
      <>
        <div className="lab-detail-label">{label}</div>
        <pre>{text}</pre>
      </>
    )
  }
  const note = !read.marked
    ? 'the text ends here, unfinished'
    : what === 'result'
      ? "this page's copy of the result ends here; the lab was given more of it"
      : "this page's copy of the input ends here"
  return (
    <>
      <div className="ld-label">
        <div className="lab-detail-label">{label}</div>
        <button className="ld-mode" onClick={() => setRaw(!raw)} title={raw ? 'Lay it out for reading' : 'Show the JSON itself'}>
          {raw ? 'Formatted' : 'Raw'}
        </button>
      </div>
      {raw ? (
        <pre>{print(read.root)}</pre>
      ) : (
        <CutNote.Provider value={note}>
          <div className="ld">
            <Body node={read.root} />
          </div>
        </CutNote.Provider>
      )}
    </>
  )
})
