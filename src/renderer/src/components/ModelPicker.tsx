import { useEffect, useMemo, useRef, useState } from 'react'
import { Braces, CalendarDays, ChevronDown, CircleAlert, Clock, Coins, Cpu, Hourglass, Image as ImageIcon, Layers, Search, Wrench, X, Zap, type LucideIcon } from 'lucide-react'
import { isComfyModel, isLocalModel, type ORModel } from '../../../shared/types'

const CATEGORIES = [
  ['roleplay', 'Roleplay'],
  ['programming', 'Programming'],
  ['marketing', 'Marketing'],
  ['marketing/seo', 'SEO'],
  ['technology', 'Technology'],
  ['science', 'Science'],
  ['translation', 'Translation'],
  ['legal', 'Legal'],
  ['finance', 'Finance'],
  ['health', 'Health'],
  ['trivia', 'Trivia'],
  ['academia', 'Academia']
] as const

const fmtPrice = (m: ORModel): string => `$${m.promptPrice.toFixed(2)} / $${m.completionPrice.toFixed(2)}`
/** "Added Nov 30, 2026" — when OpenRouter listed the model. */
const fmtAdded = (ms: number): string =>
  ms ? new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'unknown date'
const fmtCtx = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(n % 1e6 ? 1 : 0)}M` : `${Math.round(n / 1000)}k`)

/** What the local server says about one of its models: "32k context · tools ✓ · images ✓ · loaded". Only what it does say. */
const localFacts = (m: ORModel): string =>
  [m.context ? `${fmtCtx(m.context)} context${m.defaultContext ? " (the server's default: too little for the director)" : ''}` : '', m.tools === undefined ? '' : m.tools ? 'tools ✓' : 'no tools', m.vision === undefined ? '' : m.vision ? 'images ✓' : 'no images', m.loaded ? 'loaded' : '']
    .filter(Boolean)
    .join(' · ')

type Fact = { icon: LucideIcon; text: string; tone?: 'ok' | 'no' | 'warn'; title?: string }

/** A row's details as separate facts, each one a chip, so they wrap on a phone and read at a glance. */
function rowFacts(id: string, m?: ORModel): Fact[] {
  if (!m)
    return [
      {
        icon: CircleAlert,
        tone: 'warn',
        text: isLocalModel(id)
          ? 'not listed by the local server right now'
          : isComfyModel(id)
            ? 'ComfyUI is not running, or no longer has this text encoder'
            : 'not in the current OpenRouter list'
      }
    ]
  if (m.comfy)
    return [
      { icon: Cpu, text: 'runs inside ComfyUI' },
      { icon: Hourglass, text: 'no streaming', tone: 'no', title: 'Answers in one piece' },
      { icon: Wrench, text: 'no tools', tone: 'no' },
      { icon: ImageIcon, text: 'images', tone: 'ok' }
    ]
  if (m.local) {
    const facts: Fact[] = []
    if (m.context)
      facts.push(
        m.defaultContext
          ? { icon: Layers, text: `${fmtCtx(m.context)} context`, tone: 'warn', title: "The server's default: too little for the director" }
          : { icon: Layers, text: `${fmtCtx(m.context)} context` }
      )
    if (m.tools !== undefined) facts.push({ icon: Wrench, text: m.tools ? 'tools' : 'no tools', tone: m.tools ? 'ok' : 'no' })
    if (m.vision !== undefined) facts.push({ icon: ImageIcon, text: m.vision ? 'images' : 'no images', tone: m.vision ? 'ok' : 'no' })
    if (m.loaded) facts.push({ icon: Zap, text: 'loaded', tone: 'ok' })
    return facts
  }
  const facts: Fact[] = [
    { icon: CalendarDays, text: fmtAdded(m.created), title: 'When OpenRouter added it' },
    { icon: Layers, text: `${fmtCtx(m.context)} context` },
    { icon: Coins, text: `$${m.promptPrice.toFixed(2)} in · $${m.completionPrice.toFixed(2)} out per 1M`, title: 'Price per million tokens read (in) and written (out)' }
  ]
  if (m.structured) facts.push({ icon: Braces, text: 'JSON', tone: 'ok', title: 'Structured output' })
  return facts
}

function Badge({ m, id }: { m?: ORModel; id?: string }): React.JSX.Element | null {
  if (m?.comfy || isComfyModel(id))
    return (
      <span className="mod-badge local" title="The image model's own text encoder, run by ComfyUI as a language model. Nothing to install and nothing sent to a provider.">
        ComfyUI
      </span>
    )
  if (m?.local || isLocalModel(id))
    return (
      <span className="mod-badge local" title="Runs on your own hardware, through the local model server (Settings → Accounts & connections). Nothing is sent to a provider.">
        local
      </span>
    )
  if (!m) return null
  if (!m.moderationKnown)
    return (
      <span className="mod-badge unknown" title="An alias with no providers of its own, and its target model can't be identified. Assume it may be moderated.">
        moderation unknown
      </span>
    )
  return m.moderated ? (
    <span className="mod-badge on" title="Provider-side moderation can block requests before the model sees them.">
      moderated
    </span>
  ) : (
    <span className="mod-badge off">unmoderated</span>
  )
}

function Row({
  id,
  m,
  active,
  rank,
  onPick,
  onForget
}: {
  id: string
  m?: ORModel
  active: boolean
  rank?: number
  onPick: () => void
  onForget?: () => void
}): React.JSX.Element {
  return (
    <div className={`mp-row ${active ? 'active' : ''}`} role="option" aria-selected={active} onClick={onPick}>
      {rank !== undefined && <span className="mp-rank">#{rank}</span>}
      <div className="mp-row-main">
        <div className="mp-row-name">
          {m?.name ?? id} <Badge m={m} id={id} />
        </div>
        <div className="mp-row-id mono">
          {id}
          {m?.aliasOf && <> → {m.aliasOf}</>}
        </div>
        <div className="mp-facts">
          {rowFacts(id, m).map(({ icon: Icon, text, tone, title }) => (
            <span key={text} className={`mp-fact ${tone ?? ''}`} title={title}>
              <Icon size={11} />
              {tone === 'ok' ? `${text} ✓` : text}
            </span>
          ))}
        </div>
      </div>
      {onForget && (
        <button
          className="icon-btn ghost mp-forget"
          title="Remove from recent"
          onClick={(e) => {
            e.stopPropagation()
            onForget()
          }}
        >
          <X size={14} />
        </button>
      )}
    </div>
  )
}

/**
 * Model picker: recently used models first (most recent on top), then the models on the owner's own
 * hardware (those of the local server when one is set, and ComfyUI's text encoder when ComfyUI is
 * running), then OpenRouter's catalogue, searchable by name or id. Any id can
 * still be typed in directly.
 */
export default function ModelPicker({
  value,
  onChange,
  models,
  history,
  onForget,
  hideModerated
}: {
  value: string
  onChange: (id: string) => void
  models: ORModel[]
  history: string[]
  onForget: (id: string) => void
  hideModerated: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<'newest' | 'az'>('newest')
  // category ranking view, remembered per device
  const [category, setCategoryState] = useState<string>(() => {
    try {
      return localStorage.getItem('scenechat.modelCategory') ?? ''
    } catch {
      return ''
    }
  })
  const setCategory = (c: string): void => {
    setCategoryState(c)
    try {
      localStorage.setItem('scenechat.modelCategory', c)
    } catch {
      /* ignore */
    }
  }
  const [ranked, setRanked] = useState<{ category: string; ids: string[]; error?: string } | undefined>()
  useEffect(() => {
    if (!open || !category || ranked?.category === category) return
    window.api.openrouter
      .rankings(category)
      .then((ids) => setRanked({ category, ids }))
      .catch((e: unknown) => setRanked({ category, ids: [], error: e instanceof Error ? e.message : String(e) }))
  }, [open, category, ranked?.category])
  const search = useRef<HTMLInputElement>(null)
  const byId = useMemo(() => new Map(models.map((m) => [m.id, m])), [models])
  const current = byId.get(value)

  useEffect(() => {
    if (!open) return
    setQuery('')
    setTimeout(() => search.current?.focus(), 30)
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])

  const q = query.trim().toLowerCase()
  const matches = (id: string): boolean => !q || id.toLowerCase().includes(q) || (byId.get(id)?.name.toLowerCase().includes(q) ?? false)
  const recent = history.filter(matches)
  // the local server's models: few, free and always shown, whatever the category or sorting below
  const mine = models.filter((m) => (m.local || m.comfy) && !history.includes(m.id) && matches(m.id))
  const all = models
    .filter((m) => !m.local && !m.comfy && !history.includes(m.id) && (!hideModerated || !m.moderated) && matches(m.id))
    .sort((a, b) => (sort === 'newest' ? b.created - a.created || a.id.localeCompare(b.id) : a.id.localeCompare(b.id)))
  const shown = all.slice(0, 120)
  // category view: that category's ranking, best first (recently used models included, since rank matters here)
  const rankedRows =
    category && ranked?.category === category
      ? ranked.ids
          .map((id, i) => ({ id, rank: i + 1, m: byId.get(id) }))
          .filter((r) => (!hideModerated || !(r.m?.moderated ?? true)) && matches(r.id))
      : []
  const typedId = query.trim()
  // an OpenRouter id (vendor/model), or a local one (local: and whatever the server calls the model)
  const canUseTyped = (/^[\w.-]+\/[\w.:-]+$/.test(typedId) || /^(local|comfy):\S+$/.test(typedId)) && !byId.has(typedId) && !history.includes(typedId)

  const pick = (id: string): void => {
    onChange(id)
    setOpen(false)
  }

  return (
    <div className="mp">
      <button type="button" className="mp-field" onClick={() => setOpen(true)} aria-haspopup="listbox">
        <span className="mp-field-text">
          <span className="mp-field-name">{current?.name ?? (value || 'Choose a model')}</span>
          <span className="mp-field-id mono">{value}</span>
        </span>
        <Badge m={current} id={value} />
        <ChevronDown size={16} />
      </button>
      {current && !current.local && !current.comfy && (
        <em className="hint">
          Added {fmtAdded(current.created)} · {fmtCtx(current.context)} context · {fmtPrice(current)} in / out per 1M ·{' '}
          {current.structured ? 'structured output ✓' : 'no structured output (JSON parsed leniently)'}
        </em>
      )}
      {current?.local && <em className="hint">Runs on your own hardware, no cost per token{localFacts(current) ? ` · ${localFacts(current)}` : ''}</em>}
      {current?.comfy && (
        <em className="hint">
          The image model's text encoder, run by ComfyUI: no cost, nothing to install, and it shares the memory the image model already uses. Its answer comes
          in one piece, and waits behind whatever ComfyUI is rendering; it calls no tools.
        </em>
      )}
      {!current && isComfyModel(value) && models.length > 0 && <em className="hint">ComfyUI is not running, or no longer has this text encoder.</em>}
      {!current && isLocalModel(value) && models.length > 0 && (
        <em className="hint">The local model server does not list this model right now: it is not running, or the model was removed.</em>
      )}

      {open && (
        <div className="mp-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div className="mp-panel" role="listbox">
            <div className="mp-search">
              <Search size={16} />
              <input
                ref={search}
                className="input"
                placeholder="Search models by name or id…"
                value={query}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const first = recent[0] ?? mine[0]?.id ?? shown[0]?.id ?? (canUseTyped ? typedId : undefined)
                    if (first) pick(first)
                  }
                }}
              />
              <button className="icon-btn ghost" aria-label="Close" onClick={() => setOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="mp-list">
              {canUseTyped && (
                <div className="mp-row" onClick={() => pick(typedId)}>
                  <div className="mp-row-main">
                    <div className="mp-row-name">Use “{typedId}”</div>
                    <div className="mp-row-meta">An id that isn't in the current list</div>
                  </div>
                </div>
              )}
              {recent.length > 0 && (
                <>
                  <div className="mp-section">
                    <Clock size={12} /> Recently used
                  </div>
                  {recent.map((id) => (
                    <Row key={id} id={id} m={byId.get(id)} active={id === value} onPick={() => pick(id)} onForget={() => onForget(id)} />
                  ))}
                </>
              )}
              {mine.length > 0 && (
                <>
                  <div className="mp-section">
                    <Cpu size={12} /> On your own hardware
                  </div>
                  {mine.map((m) => (
                    <Row key={m.id} id={m.id} m={m} active={m.id === value} onPick={() => pick(m.id)} />
                  ))}
                </>
              )}
              <div className="mp-section mp-section-all">
                <span>
                  {category ? 'Top in category' : mine.length ? 'OpenRouter' : 'All models'}
                  {hideModerated ? ' (moderated hidden)' : ''} · {category ? rankedRows.length : all.length}
                </span>
                <select className="input small mp-category" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
                  <option value="">All categories</option>
                  {CATEGORIES.map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
                <div className={`segmented mp-sort ${category ? 'hidden' : ''}`}>
                  {(
                    [
                      ['newest', 'Newest'],
                      ['az', 'A–Z']
                    ] as const
                  ).map(([k, label]) => (
                    <button key={k} type="button" className={sort === k ? 'active' : ''} onClick={() => setSort(k)}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {category ? (
                <>
                  {rankedRows.map((r) => (
                    <Row key={r.id} id={r.id} m={r.m} rank={r.rank} active={r.id === value} onPick={() => pick(r.id)} />
                  ))}
                  {ranked?.category !== category && <div className="mp-more muted small">Loading the ranking…</div>}
                  {ranked?.category === category && ranked.error && <div className="mp-more muted small">Couldn't load the ranking: {ranked.error}</div>}
                  {ranked?.category === category && !ranked.error && (
                    <div className="mp-more muted small">Ranked by OpenRouter usage in this category (refreshed every 30 minutes).</div>
                  )}
                </>
              ) : (
                <>
                  {shown.map((m) => (
                    <Row key={m.id} id={m.id} m={m} active={m.id === value} onPick={() => pick(m.id)} />
                  ))}
                  {all.length > shown.length && <div className="mp-more muted small">{all.length - shown.length} more — keep typing to narrow it down</div>}
                </>
              )}
              {!models.length && <div className="mp-more muted small">Loading the model list…</div>}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
