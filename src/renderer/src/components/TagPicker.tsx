import { useEffect, useMemo, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import { isBuiltIn, isConditional, isShot, type RulesetLibrary, type RuleTag } from '../../../shared/rulesets'

/**
 * The library of tags and rulesets, read when whatever shows it is opened: the lab writes it, so it
 * may have changed since the page loaded. undefined until it has arrived.
 */
export function useRulesets(open = true): RulesetLibrary | undefined {
  const [lib, setLib] = useState<RulesetLibrary>()
  useEffect(() => {
    if (!open) return
    let alive = true
    window.api.rulesets
      .get()
      .then((l) => alive && setLib(l))
      .catch(() => alive && setLib((was) => was ?? { tags: [], rulesets: [] }))
    return () => {
      alive = false
    }
  }, [open])
  return lib
}

/**
 * Picks tags out of the library (shared/rulesets.ts): which kind of story a chat is.
 *
 * The tags that are picked stand as chips, each with an x that takes it off. The others are found
 * by typing: the search goes through a tag's name, what it stands for, its condition, and the
 * wording of the rulesets it is one of the tags of, so "rain" finds the tag whose ruleset talks
 * about rain. A library grows, and a list of every tag with its description would bury the few
 * that are on.
 *
 * The always-on tags hold for every turn; the conditional ones (dashed) are found turn by turn
 * whether they are picked or not, and picked here they set the tone of the story as well.
 */
export default function TagPicker({ lib: all, value, onChange }: { lib: RulesetLibrary; value: string[]; onChange: (tags: string[]) => void }): React.JSX.Element {
  // the tags the app has by itself follow what it knows of a turn, and a kind of shot is chosen by the director for one video: nobody puts them on a chat
  const lib = useMemo(() => ({ ...all, tags: all.tags.filter((t) => !isBuiltIn(t.name) && !isShot(t)) }), [all])
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState(0)
  const wrap = useRef<HTMLDivElement>(null)
  const on = new Set(value)
  const add = (name: string): void => {
    onChange([...value, name].sort())
    setQuery('')
    setAt(0)
  }
  const drop = (name: string): void => onChange(value.filter((t) => t !== name))

  /** Everything a tag is found by, in lower case: its own words, and the words of the rulesets it is of. */
  const haystack = useMemo(() => {
    const out = new Map<string, string>()
    for (const t of lib.tags) {
      const sets = lib.rulesets.filter((r) => r.tags.includes(t.name))
      out.set(t.name, [t.name, t.about, t.when ?? '', ...sets.flatMap((r) => [r.about, ...Object.values(r.parts).map((p) => p?.text ?? '')])].join('\n').toLowerCase())
    }
    return out
  }, [lib])
  /** How many rulesets a tag is one of the tags of: a tag with none changes nothing yet. */
  const used = (name: string): number => lib.rulesets.filter((r) => r.tags.includes(name)).length
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const name = query.trim().toLowerCase()
  const found = lib.tags
    .filter((t) => !on.has(t.name) && words.every((w) => haystack.get(t.name)?.includes(w)))
    // a match on the name before a match in what it says, and among those the always-on tags first
    .sort((a, b) => Number(b.name.includes(name)) - Number(a.name.includes(name)) || Number(isConditional(a)) - Number(isConditional(b)) || a.name.localeCompare(b.name))
  /** Where the words were found, when it was not in the name or the description: a line that says why this tag came up. */
  const because = (t: RuleTag): string => {
    if (!words.length || words.every((w) => `${t.name}\n${t.about}`.toLowerCase().includes(w))) return ''
    if (words.every((w) => (t.when ?? '').toLowerCase().includes(w))) return 'found in its condition'
    return 'found in the wording of its rulesets'
  }

  // a click anywhere else closes the list
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent): void => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [open])

  if (!lib.tags.length) return <p className="muted small">There are no tags yet. The lab makes them when it writes a ruleset, and they can then be picked here.</p>
  const picked = value.map((n) => lib.tags.find((t) => t.name === n)).filter((t): t is RuleTag => !!t)
  const left = lib.tags.length - picked.length
  return (
    <div className="tag-picker" ref={wrap}>
      {picked.length > 0 && (
        <div className="tag-chips">
          {picked.map((t) => (
            <span key={t.name} className={`rule-tag chip ${isConditional(t) ? 'conditional' : ''}`} title={`${t.about}${t.when ? `\nFound true of a turn when: ${t.when}` : ''}`}>
              {t.name}
              <button aria-label={`Take ${t.name} off`} onClick={() => drop(t.name)}>
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      {left > 0 && (
        <label className="tag-search">
          <Search size={14} />
          <input
            className="input"
            value={query}
            placeholder={picked.length ? 'Add another: search the tags' : 'Search the tags, by name or by what they say'}
            aria-label="Search the tags"
            aria-expanded={open}
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              setQuery(e.target.value)
              setOpen(true)
              setAt(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                setOpen(true)
                setAt((i) => (found.length ? (i + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length : 0))
              } else if (e.key === 'Enter' && open && found[at]) {
                e.preventDefault()
                add(found[at].name)
              } else if (e.key === 'Escape' && open) {
                // only the list: the menu this is in stays
                e.stopPropagation()
                setOpen(false)
              } else if (e.key === 'Backspace' && !query && picked.length) drop(picked[picked.length - 1].name)
            }}
          />
        </label>
      )}
      {open && left > 0 && (
        <div className="tag-options" role="listbox">
          {found.map((t, i) => (
            <button key={t.name} role="option" aria-selected={i === at} className={`tag-option ${i === at ? 'at' : ''}`} onMouseEnter={() => setAt(i)} onClick={() => add(t.name)}>
              <span className={`rule-tag ${isConditional(t) ? 'conditional' : ''}`}>{t.name}</span>
              <span className="tag-option-text">
                {t.about}
                <span className="muted">
                  {isConditional(t) ? ' · found turn by turn' : ''}
                  {!used(t.name) ? ' · no ruleset uses it yet' : ''}
                  {because(t) ? ` · ${because(t)}` : ''}
                </span>
              </span>
            </button>
          ))}
          {!found.length && <div className="tag-none muted small">{query.trim() ? 'No tag matches. The lab makes new ones: ask it for a ruleset.' : 'Every tag is on.'}</div>}
        </div>
      )}
    </div>
  )
}
