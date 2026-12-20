import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Boxes, ChevronRight, Cloud, FlaskConical, HardDrive, Loader2, Menu, MessageCircleQuestion, RefreshCw, Search, ShieldCheck, Trash2 } from 'lucide-react'
import { bytesText } from '../../../shared/presets'
import {
  isKept,
  RESOURCE_AREA_LABEL,
  RESOURCE_AREAS,
  RESOURCE_STATUS_LABEL,
  RESOURCE_STATUS_MEANING,
  RESOURCE_STATUSES,
  resourceKind,
  type Resource,
  type ResourceList,
  type ResourceMark,
  type ResourceSet,
  type ResourceStatus
} from '../../../shared/resources'
import { AuthRequired, onReconnect } from '../api'
import { errorText } from '../lib'
import { useStore } from '../store'
import { useLayout } from '../useMobile'
import Hint, { HintButton } from './Hint'

/**
 * The models the app runs with, for someone who does not know how they work.
 *
 * "What you're running" is the page it opens on. It is made of sets, not files: a picture or a
 * video is never made by one file but by a main model with the helpers it was trained with, so
 * "what makes my videos" is a set (shared/resources.ts ResourceSet). Each set says what it does for
 * the owner, whether it runs online or on this PC, how much disk it takes, and names its files with
 * the kind of thing each is. Below the sets that have a job: the ones set aside, and the files that
 * belong to nothing. Any of them can be put to the lab as a question, in plain words.
 *
 * "Every file" is the full list, one row per model, with where each stands and why.
 * The owner's marks (Keep: the lab can never ask to delete it; May go) are set on either.
 * The lab reads the same list (its `resources` tool), so what is marked here is what it is told.
 */

type Sort = 'size' | 'used' | 'name' | 'status'
type Kind = 'all' | 'file' | 'text'
type Marked = 'all' | 'keep' | 'expendable' | 'none'
type OnMark = (key: string, mark: ResourceMark | null) => void

function ago(t: number): string {
  const s = (Date.now() - t) / 1000
  if (s < 3600) return s < 90 ? 'just now' : `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  const d = Math.floor(s / 86400)
  return d < 60 ? `${d} d ago` : `${Math.floor(d / 30)} months ago`
}
const day = (t: number): string => new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

/** Weights that two names share (a context variant and its base) are counted once. */
const sizeOf = (rs: Resource[]): number => rs.filter((r) => !r.variantOf).reduce((n, r) => n + r.bytes, 0)

/** A model's name without its folder and file ending: what is left is what tells it apart. */
const shortName = (r: Resource): string =>
  (r.name.replace(/\\/g, '/').split('/').pop() ?? r.name).replace(/\.(safetensors|sft|gguf|ckpt|pt|pth|bin|onnx)$/i, '')

function lastUse(r: Resource): { text: string; title?: string } {
  if (r.lastUsed) return { text: ago(r.lastUsed), title: `${day(r.lastUsed)}${r.uses ? ` · ${r.uses} use${r.uses === 1 ? '' : 's'} on record` : ''}` }
  if (r.inHistory) return { text: 'used earlier', title: 'It is in your list of models picked or used earlier. No date is on record.' }
  return { text: 'no record' }
}

/** The owner's mark on a model: Keep or May go. */
function MarkToggle({ r, busy, onMark }: { r: Resource; busy: boolean; onMark: OnMark }): React.JSX.Element {
  return (
    <div className="segmented res-mark-toggle" role="group" aria-label={`Your mark on ${r.name}`}>
      <button
        className={r.mark === 'keep' ? 'active keep' : r.keptWith ? 'with keep' : ''}
        aria-pressed={r.mark === 'keep'}
        disabled={busy}
        title={r.mark === 'keep' ? `It stays: the lab cannot ask to delete it.${r.note ? ` ${r.note}` : ''} Click to take the mark away.` : r.keptWith ? `Kept with ${r.keptWith}, which has the same weights and is marked. Click to mark this one too.` : 'Keep it, whatever happens: the lab can then never ask to delete it'}
        onClick={() => onMark(r.key, r.mark === 'keep' ? null : 'keep')}
      >
        <ShieldCheck size={13} /> Keep
      </button>
      <button
        className={r.mark === 'expendable' ? 'active go' : ''}
        aria-pressed={r.mark === 'expendable'}
        disabled={busy}
        title={r.mark === 'expendable' ? 'Marked as one that may go. Click to take the mark away.' : 'It may go when room is needed. The lab still asks you before anything is deleted'}
        onClick={() => onMark(r.key, r.mark === 'expendable' ? null : 'expendable')}
      >
        <Trash2 size={13} /> May go
      </button>
    </div>
  )
}

/** One file of a set, or one that belongs to none: what kind of thing it is, its name, its size. */
function Part({ r, also, mark }: { r: Resource; also?: string; mark?: React.ReactNode }): React.JSX.Element {
  const kind = resourceKind(r)
  return (
    <div className="res-part">
      <span className="res-kind" title={kind.what}>
        {kind.label}
      </span>
      <span className="res-part-name" title={`${r.kind === 'file' ? `${r.folder}/` : ''}${r.name.replace(/\\/g, '/')}`}>
        {shortName(r)}
        {isKept(r) && !mark && (
          <span className="res-part-kept" title="You marked it Keep">
            <ShieldCheck size={12} />
          </span>
        )}
        {also && <span className="res-part-also"> · {also}</span>}
      </span>
      <span className="res-part-size">{r.variantOf ? 'shared' : r.bytes ? bytesText(r.bytes) : '—'}</span>
      {mark}
    </div>
  )
}

/** A set: what it does, where it runs, what it is made of. */
function SetCard({ set: x, byKey, sets, busy, onMark, onAsk, asking }: { set: ResourceSet; byKey: Map<string, Resource>; sets: ResourceSet[]; busy?: string; onMark: OnMark; onAsk: (id: string) => void; asking?: string }): React.JSX.Element {
  const parts = x.parts.map((k) => byKey.get(k)).filter((r): r is Resource => !!r)
  const [open, setOpen] = useState(false)
  const aside = x.state === 'aside'
  // a file other sets use too: said on its row, since it is on the disk once
  const sharedWith = (key: string): string | undefined => {
    const others = sets.filter((o) => o.id !== x.id && o.parts.includes(key)).map((o) => o.title)
    return others.length ? `also in ${others.slice(0, 2).join(', ')}${others.length > 2 ? ` and ${others.length - 2} more` : ''}` : undefined
  }
  return (
    <div className={`res-set ${x.state === 'in use' ? 'used' : 'aside'}`}>
      <div className="res-set-head">
        <div className="res-set-title">
          <h4>{x.title}</h4>
          {x.online ? (
            <span className="res-where online" title={`It runs at ${x.online.service}, not on this PC: it takes no disk space, and you pay ${x.online.service} for what you use.`}>
              <Cloud size={12} /> Online · {x.online.service}
            </span>
          ) : (
            <span className="res-where local" title="It runs on this PC, on your graphics card. It costs nothing to use and nothing leaves the PC.">
              <HardDrive size={12} /> This PC{parts.length ? ` · ${bytesText(sizeOf(parts))}` : ''}
            </span>
          )}
        </div>
        <button className="res-ask" disabled={!!asking} onClick={() => onAsk(x.id)} title="Opens the lab with the question: what is this, what is it good and bad at, what does it need?">
          {asking === x.id ? <Loader2 size={13} className="spin" /> : <MessageCircleQuestion size={13} />} Ask the lab
        </button>
      </div>
      {x.jobs.map((j) => (
        <div key={j} className="res-job">
          {j}
        </div>
      ))}
      {aside && <div className="res-job muted">No job now. It is ready to be picked in Settings.</div>}
      {x.online && <div className="res-model mono">{x.online.model}</div>}
      {x.about && <p className="res-about">{x.about}</p>}
      {x.missing.length > 0 && (
        <div className="res-missing">
          <AlertTriangle size={13} /> Not on this PC: {x.missing.join(', ')}. It cannot run until {x.missing.length === 1 ? 'that file is' : 'those files are'} here; the lab can fetch {x.missing.length === 1 ? 'it' : 'them'}.
        </div>
      )}
      {parts.length > 0 && (
        <>
          <button className={`res-parts-toggle ${open ? 'open' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}>
            <ChevronRight size={14} /> {parts.length === 1 ? 'The model' : `The ${parts.length} files it is made of`}
          </button>
          {open && (
            <div className="res-parts">
              {parts.map((r) => (
                <Part key={r.key} r={r} also={sharedWith(r.key)} mark={aside ? <MarkToggle r={r} busy={busy === r.key} onMark={onMark} /> : undefined} />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}

/** "What you're running": the sets with a job, the sets set aside, and the files that belong to none. */
function Overview({ list, busy, onMark }: { list: ResourceList; busy?: string; onMark: OnMark }): React.JSX.Element {
  const { set, toast } = useStore()
  const [asking, setAsking] = useState<string>()
  const byKey = useMemo(() => new Map(list.resources.map((r) => [r.key, r])), [list])
  const sets = list.sets ?? []
  const used = sets.filter((x) => x.state === 'in use')
  const aside = sets.filter((x) => x.state === 'aside')
  const keysOf = (xs: ResourceSet[]): Set<string> => new Set(xs.flatMap((x) => x.parts))
  const usedKeys = keysOf(used)
  const asideKeys = new Set([...keysOf(aside)].filter((k) => !usedKeys.has(k)))
  const loose = list.resources.filter((r) => !usedKeys.has(r.key) && !asideKeys.has(r.key))
  const pick = (keys: Set<string>): Resource[] => list.resources.filter((r) => keys.has(r.key))
  const sizes = { used: sizeOf(pick(usedKeys)), aside: sizeOf(pick(asideKeys)), loose: sizeOf(loose) }
  const drive = list.drives.find((d) => d.holds.length)
  const total = drive ? drive.total : sizes.used + sizes.aside + sizes.loose
  const share = (n: number): string => `${Math.max(n ? 0.6 : 0, (n / (total || 1)) * 100)}%`

  const onAsk = (id: string): void => {
    setAsking(id)
    void window.api.resources
      .ask(id)
      .then((session) => set({ labOpen: true, modelsOpen: false, rulesOpen: false, stylesOpen: false, labSession: session, navOpen: false, sceneOpen: false }))
      .catch((e) => {
        if (!(e instanceof AuthRequired)) toast(errorText(e))
      })
      .finally(() => setAsking(undefined))
  }
  /** Why a file that belongs to no set is here, in a line. */
  const why = (r: Resource): string =>
    r.named.length ? `named by ${r.named.join(', ')}` : r.status === 'dormant' ? 'used before, by nothing now' : r.kind === 'text' ? 'has no job' : 'nothing the app can see uses it'

  return (
    <>
      <div className="res-intro">
        <p>
          Every reply is made by several AI models in turn: one or two write, one draws the picture, another can set it in motion. The writing models usually run <b>online</b>, so nothing of them is on your disk. What makes pictures,
          videos and sound runs on <b>this PC</b>, and each of those is a <b>set</b> of files that only work together: a main model and the helpers it was trained with.
        </p>
        <p className="muted">You do not have to manage any of this by hand. The lab finds, tests and sets up models for you, and it asks before it deletes anything.</p>
      </div>

      <div className="res-disk">
        <div className="res-disk-head">
          <span>
            <b>{bytesText(sizes.used + sizes.aside + sizes.loose)}</b> of models on this PC
          </span>
          {drive && (
            <span className="muted">
              {bytesText(drive.free)} free of {bytesText(drive.total)} on {drive.drive}
            </span>
          )}
        </div>
        <div className="res-disk-bar" role="img" aria-label="Disk space taken by models">
          <span className="used" style={{ width: share(sizes.used) }} />
          <span className="aside" style={{ width: share(sizes.aside) }} />
          <span className="loose" style={{ width: share(sizes.loose) }} />
        </div>
        <div className="res-disk-legend">
          <span>
            <i className="used" /> In use <b>{bytesText(sizes.used)}</b>
          </span>
          <span>
            <i className="aside" /> Set aside <b>{bytesText(sizes.aside)}</b>
          </span>
          <span>
            <i className="loose" /> In no set <b>{bytesText(sizes.loose)}</b>
          </span>
        </div>
      </div>

      <h3 className="res-h">What you're running now</h3>
      {RESOURCE_AREAS.map((area) => {
        const of = used.filter((x) => x.area === area)
        if (!of.length) return null
        return (
          <section key={area} className={`res-area ${area}`}>
            <div className="res-area-title">{RESOURCE_AREA_LABEL[area]}</div>
            <div className="res-sets">
              {of.map((x) => (
                <SetCard key={x.id} set={x} byKey={byKey} sets={sets} busy={busy} onMark={onMark} onAsk={onAsk} asking={asking} />
              ))}
            </div>
          </section>
        )
      })}
      {!used.some((x) => x.area === 'video') && (
        <section className="res-area video">
          <div className="res-area-title">Video</div>
          <p className="muted small res-none">Nothing makes videos yet. Ask the lab for a video model that fits this PC: it finds one, tests it and sets it up.</p>
        </section>
      )}

      {aside.length > 0 && (
        <>
          <h3 className="res-h">
            Set aside <span className="muted">{bytesText(sizes.aside)}</span>
          </h3>
          <p className="muted small res-lead">
            Sets the lab built and tested that have no job at the moment. Any of them can be put to work in Settings, and they cost nothing but disk space. If you are sure you will not go back to one, mark its files May go.
          </p>
          <div className="res-sets">
            {aside.map((x) => (
              <SetCard key={x.id} set={x} byKey={byKey} sets={sets} busy={busy} onMark={onMark} onAsk={onAsk} asking={asking} />
            ))}
          </div>
        </>
      )}

      {loose.length > 0 && (
        <>
          <h3 className="res-h">
            In no set <span className="muted">{bytesText(sizes.loose)}</span>
          </h3>
          <p className="muted small res-lead">
            Files that nothing above uses: mostly things that were tried and not kept. They only take disk space. Mark one <b>May go</b> and the lab will offer to delete it when room is needed; mark it <b>Keep</b> and it never will.
            The app cannot see what you use outside it, so nothing here is deleted without your yes.
          </p>
          <div className="res-parts loose">
            {loose.map((r) => (
              <Part key={r.key} r={r} also={`${why(r)}${r.lastUsed ? `, last used ${ago(r.lastUsed)}` : ''}`} mark={<MarkToggle r={r} busy={busy === r.key} onMark={onMark} />} />
            ))}
          </div>
        </>
      )}
    </>
  )
}

function Row({ r, busy, onMark }: { r: Resource; busy: boolean; onMark: OnMark }): React.JSX.Element {
  const used = lastUse(r)
  const kept = isKept(r)
  const why = [...r.roles, ...r.named]
  const kind = resourceKind(r)
  return (
    <div className={`res-row ${r.status} ${kept ? 'kept' : ''}`}>
      <div className="res-name">
        <div className="res-title" title={r.name}>
          {r.name.replace(/\\/g, '/')}
        </div>
        <div className="res-sub">
          <span className="res-chip" title={`${kind.what}${r.kind === 'file' ? ` (folder: ${r.folder})` : ''}`}>
            {kind.label}
          </span>
          {r.source === 'lab' ? (
            <span title={[r.from, r.downloadedAt && `downloaded ${day(Date.parse(r.downloadedAt))}`].filter(Boolean).join(' · ') || 'The lab fetched it'}>
              <FlaskConical size={11} /> from the lab{r.downloadedAt ? `, ${day(Date.parse(r.downloadedAt))}` : ''}
            </span>
          ) : (
            <span>yours</span>
          )}
          {r.loaded && <span className="res-loaded">in memory now</span>}
        </div>
      </div>
      <div className="res-size">{r.variantOf ? <span title={`The same weights as ${r.variantOf} under a second name: almost no disk space of its own.`}>shared</span> : r.bytes ? bytesText(r.bytes) : '—'}</div>
      <div className="res-status">
        <span className={`res-badge ${r.status}`} title={RESOURCE_STATUS_MEANING[r.status]}>
          {RESOURCE_STATUS_LABEL[r.status]}
        </span>
        {why.length > 0 && <div className="res-why">{why.join(' · ')}</div>}
        {r.variantOf && <div className="res-why">Context variant of {r.variantOf}</div>}
      </div>
      <div className="res-used" title={used.title}>
        {used.text}
      </div>
      <div className="res-mark">
        <MarkToggle r={r} busy={busy} onMark={onMark} />
      </div>
    </div>
  )
}

/** "Every file": one row per model, with filters. */
function AllFiles({ list, busy, onMark }: { list: ResourceList; busy?: string; onMark: OnMark }): React.JSX.Element {
  const [status, setStatus] = useState<ResourceStatus | 'all'>('all')
  const [kind, setKind] = useState<Kind>('all')
  const [marked, setMarked] = useState<Marked>('all')
  const [sort, setSort] = useState<Sort>('size')
  const [query, setQuery] = useState('')
  const all = list.resources
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    const rows = all.filter(
      (r) =>
        (status === 'all' || r.status === status) &&
        (kind === 'all' || r.kind === kind) &&
        (marked === 'all' || (marked === 'keep' ? isKept(r) : marked === 'expendable' ? r.mark === 'expendable' : !r.mark && !isKept(r))) &&
        (!q || `${r.folder ?? 'language model'}/${r.name} ${resourceKind(r).label} ${r.roles.join(' ')} ${r.named.join(' ')} ${r.from ?? ''}`.toLowerCase().includes(q))
    )
    const order = (r: Resource): number => RESOURCE_STATUSES.indexOf(r.status)
    return [...rows].sort((a, b) =>
      sort === 'name' ? a.name.localeCompare(b.name) : sort === 'used' ? (b.lastUsed ?? 0) - (a.lastUsed ?? 0) || b.bytes - a.bytes : sort === 'status' ? order(a) - order(b) || b.bytes - a.bytes : b.bytes - a.bytes
    )
  }, [all, status, kind, marked, sort, query])

  return (
    <>
      <div className="res-cards">
        {RESOURCE_STATUSES.map((s) => {
          const of = all.filter((r) => r.status === s)
          return (
            <button key={s} className={`res-card ${s} ${status === s ? 'on' : ''}`} aria-pressed={status === s} onClick={() => setStatus(status === s ? 'all' : s)}>
              <span className="res-card-label">{RESOURCE_STATUS_LABEL[s]}</span>
              <span className="res-card-size">{bytesText(sizeOf(of))}</span>
              <span className="res-card-count">
                {of.length} model{of.length === 1 ? '' : 's'}
              </span>
              <span className="res-card-meaning">{RESOURCE_STATUS_MEANING[s]}</span>
            </button>
          )
        })}
      </div>

      {!!list.drives.length && (
        <div className="res-drives">
          {list.drives
            .filter((d) => d.holds.length)
            .map((d) => (
              <span key={d.drive} title={d.holds.join(', ')}>
                <strong>{d.drive}</strong> {bytesText(d.free)} free of {bytesText(d.total)} <span className="muted">({d.holds.join(', ')})</span>
              </span>
            ))}
        </div>
      )}

      <div className="res-tools">
        <label className="res-search">
          <Search size={14} />
          <input className="input" placeholder="Search by name, kind, job or preset" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="segmented">
          {(
            [
              ['all', 'All'],
              ['file', 'ComfyUI files'],
              ['text', 'Language models']
            ] as const
          ).map(([k, label]) => (
            <button key={k} className={kind === k ? 'active' : ''} onClick={() => setKind(k)}>
              {label}
            </button>
          ))}
        </div>
        <select className="input res-select" value={marked} onChange={(e) => setMarked(e.target.value as Marked)} aria-label="Filter by your mark">
          <option value="all">Any mark</option>
          <option value="keep">Marked Keep</option>
          <option value="expendable">Marked May go</option>
          <option value="none">Not marked</option>
        </select>
        <select className="input res-select" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort">
          <option value="size">Largest first</option>
          <option value="used">Last used first</option>
          <option value="status">By status</option>
          <option value="name">By name</option>
        </select>
      </div>

      <div className="res-list">
        <div className="res-row res-list-head">
          <div>
            Model {shown.length !== all.length && <span className="muted">· {shown.length} of {all.length}, {bytesText(sizeOf(shown))}</span>}
          </div>
          <div className="res-size">Size</div>
          <div>Status and what names it</div>
          <div>Last used</div>
          <div>Your mark</div>
        </div>
        {shown.map((r) => (
          <Row key={r.key} r={r} busy={busy === r.key} onMark={onMark} />
        ))}
        {!shown.length && <div className="side-empty">Nothing matches.</div>}
      </div>

      <p className="res-foot muted">
        Status is worked out from what names a model: your settings and the workflows in use (active), your presets and the workflows set aside (in reserve), and uses on record (dormant). Uses are noted as they happen since{' '}
        {day(list.recordsSince)}; before that, only the picture models and LoRAs of your chat pictures and what ComfyUI ran lately are known. So “no reference found” means the app sees nothing that points to a model, not that it is
        certainly unused. A model marked Keep stays whatever its status: the lab is told so and cannot ask to delete it. Nothing is deleted from this page.
      </p>
    </>
  )
}

export default function ResourcesView(): React.JSX.Element {
  const { set, toast } = useStore()
  const layout = useLayout()
  const [list, setList] = useState<ResourceList>()
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string>()
  const [tab, setTab] = useState<'overview' | 'all'>('overview')

  const complain = useCallback(
    (e: unknown): void => {
      if (!(e instanceof AuthRequired)) toast(errorText(e))
    },
    [toast]
  )
  const load = useCallback(() => {
    setLoading(true)
    void window.api.resources
      .list()
      .then(setList)
      .catch(complain)
      .finally(() => setLoading(false))
  }, [complain])
  useEffect(() => {
    load()
    return onReconnect(load)
  }, [load])

  const onMark = useCallback<OnMark>(
    (key, mark) => {
      setBusy(key)
      void window.api.resources
        .mark(key, mark)
        .then(setList)
        .catch(complain)
        .finally(() => setBusy(undefined))
    },
    [complain]
  )

  const all = list?.resources ?? []
  const tabs = (
    <div className="segmented res-tabs">
      <button className={tab === 'overview' ? 'active' : ''} onClick={() => setTab('overview')}>
        What you're running
      </button>
      <button className={tab === 'all' ? 'active' : ''} onClick={() => setTab('all')}>
        Every file
      </button>
    </div>
  )
  return (
    <div className="chat resources">
      <header className="chat-head">
        {layout !== 'desktop' && (
          <button className="icon-btn menu-btn" title="Menu" aria-label="Open menu" onClick={() => set({ navOpen: true })}>
            <Menu size={18} />
          </button>
        )}
        <div className="lab-badge res-head-badge">
          <Boxes size={18} />
        </div>
        <div className="chat-head-text">
          <div className="chat-title">Models</div>
          <div className="chat-sub muted">{list ? `What makes your stories, pictures and videos · ${all.length} on this PC, ${bytesText(sizeOf(all))}` : 'Looking at what is installed…'}</div>
        </div>
        <div className="row gap-sm head-actions">
          <HintButton id="models" />
          {layout !== 'phone' && tabs}
          <button className="icon-btn" title="Look again" disabled={loading} onClick={load}>
            {loading ? <Loader2 size={16} className="spin" /> : <RefreshCw size={16} />}
          </button>
        </div>
      </header>
      <Hint id="models" className="hint-in-view" />

      <div className="messages">
        <div className={`res-inner ${tab}`}>
          {layout === 'phone' && tabs}
          {list?.problems.map((p) => (
            <div key={p} className="lab-notice error">
              {p}
            </div>
          ))}
          {list && (tab === 'overview' ? <Overview list={list} busy={busy} onMark={onMark} /> : <AllFiles list={list} busy={busy} onMark={onMark} />)}
          {!list && loading && (
            <div className="lab-working">
              <Loader2 size={14} className="spin" /> Reading the models folder…
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
