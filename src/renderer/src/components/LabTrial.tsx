import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ChevronsDownUp, ChevronsUpDown, Clock, FlaskConical, Loader2, Pause, Play, Shuffle, Square, X } from 'lucide-react'
import type { LabItem, LabTrialCard, LabTrialTile, LabVerdict } from '../../../shared/lab'
import { AuthRequired, onReconnect } from '../api'
import { errorText } from '../lib'
import { useStore } from '../store'
import LabData from './LabData'
import { money, PAUSE_ALL, PLAY_ALONE, seconds, soundingNow, Tile, TileMedia, tileVideos, Verdicts, type Progress } from './LabTile'

type ToolItem = Extract<LabItem, { kind: 'tool' }>

/**
 * The owner's card of a lab trial (docs/trial-tool.md, slice 4), in place of the trial call's plain
 * row: what is tested and the plan in plain words, a tile per variant and run grouped by variant, how
 * far each tile is while it runs, a verdict per tile, the videos played in step, a details pane under
 * each tile (time, memory, the text models' jobs) and the totals at its foot.
 *
 * A blind trial's card is what the server sends of it (lab/trialcard.ts): while it runs, how many tiles
 * are done and nothing more; then the results shuffled, without labels, until every tile has a verdict
 * or the owner presses Reveal. Nothing on this page hides anything: what is not to be seen is not sent.
 */
export default function LabTrial({ sessionId, item, progress, onPick, children }: { sessionId: string; item: ToolItem; progress?: Progress; onPick: (id: string) => void; children: React.ReactNode }): React.JSX.Element {
  const trialId = item.trial!
  const { toast } = useStore()
  const [card, setCard] = useState<LabTrialCard | null>()
  const [large, setLarge] = useState<string>()
  // a trial of texts: folded to a line each unless the lab was asked to show them (card.textsOpen); the owner
  // opens one with a tap, or all of them; undefined: as the card says
  const [allTexts, setAllTexts] = useState<boolean>()
  const [openTexts, setOpenTexts] = useState<ReadonlySet<string>>(new Set())

  useEffect(() => {
    let gone = false
    void window.api.lab
      .trialCard(sessionId, trialId)
      .then((c) => !gone && setCard((cur) => cur ?? c))
      .catch(() => !gone && setCard(null))
    const off = window.api.events.onLabTrial((e) => {
      if (e.sessionId === sessionId && e.card.id === trialId) setCard(e.card)
    })
    // events were missed (the phone put the page to sleep while the trial ran on): the card as it is now,
    // not as the last event this page heard left it
    const offMissed = onReconnect(() => {
      void window.api.lab
        .trialCard(sessionId, trialId)
        .then((c) => !gone && c && setCard(c))
        .catch(() => undefined)
    })
    return () => {
      gone = true
      void off()
      offMissed()
    }
  }, [sessionId, trialId])

  const tiles = useMemo(() => (card ? card.variants.flatMap((v) => v.tiles) : []), [card])

  const judge = useCallback(
    async (tile: LabTrialTile, verdict: LabVerdict | undefined, note?: string): Promise<void> => {
      try {
        const next = await window.api.lab.trialReview(sessionId, trialId, tile.id, { verdict, note: note ?? tile.media?.review?.note ?? '' })
        if (next) setCard(next)
      } catch (e) {
        if (!(e instanceof AuthRequired)) toast(errorText(e))
      }
    },
    [sessionId, trialId, toast]
  )

  const reveal = async (): Promise<void> => {
    if (!confirm('Reveal which is which?')) return
    try {
      const next = await window.api.lab.trialReveal(sessionId, trialId)
      if (next) setCard(next)
    } catch (e) {
      if (!(e instanceof AuthRequired)) toast(errorText(e))
    }
  }

  // a trial kept before cards, or a card that could not be read: the plain row
  if (card === null) return <>{children}</>
  if (!card) return <div className="trial-card loading">{children}</div>

  const running = card.state === 'running'
  const veiled = !!card.blind && !card.blind.revealed
  const videos = card.shows === 'video' && tiles.some((t) => t.media?.kind === 'video' && t.state === 'done')
  const open = large ? tiles.find((t) => t.id === large) : undefined
  const shownTiles = tiles.filter((t) => t.media && t.state === 'done')
  const texts = card.shows === 'text'
  const textsWhole = allTexts ?? !!card.textsOpen
  /** A text tile's fold: open or not, and the tap that opens or folds it alone. */
  const textFold = (tile: LabTrialTile): { textOpen?: boolean; onText?: () => void } =>
    !texts
      ? {}
      : {
          textOpen: textsWhole || openTexts.has(tile.id),
          onText: () => {
            if (textsWhole) {
              // folding one while all are open: the others stay open
              setAllTexts(false)
              return setOpenTexts(new Set(tiles.filter((t) => t.id !== tile.id).map((t) => t.id)))
            }
            setOpenTexts((cur) => {
              const next = new Set(cur)
              if (!next.delete(tile.id)) next.add(tile.id)
              return next
            })
          }
        }
  const writtenTiles = tiles.filter((t) => t.state === 'done' && t.text !== undefined)
  const allOpen = textsWhole || (writtenTiles.length > 0 && writtenTiles.every((t) => openTexts.has(t.id)))
  return (
    <div className={`trial-card ${card.state} ${veiled ? 'veiled' : ''}`}>
      <header className="trial-head">
        {running ? <Loader2 size={15} className="spin" /> : <FlaskConical size={15} />}
        <strong className="trial-title">{card.label || 'Trial'}</strong>
        <code>{card.id}</code>
        {card.blind && <span className={`trial-badge blind ${card.blind.revealed ? 'revealed' : ''}`}>{card.blind.revealed ? 'Blind, revealed' : 'Blind'}</span>}
        <span className={`trial-badge ${card.state}`}>{running ? 'Running' : card.state === 'stopped' ? 'Stopped' : 'Done'}</span>
        {running && (
          <button className="btn small trial-stop" title="Stop the trial: what is finished stays" onClick={() => void window.api.lab.stop(sessionId).catch((e) => toast(errorText(e)))}>
            <Square size={12} /> Stop
          </button>
        )}
      </header>
      <div className="trial-tested">{card.tested}</div>
      {card.blind && !card.blind.revealed && (
        <div className="trial-blind-note">
          <Shuffle size={14} />
          <span>
            {running
              ? 'A blind trial: you see how far it is, and nothing of the results until they are all done.'
              : `A blind trial: the results are shuffled and without labels. The labels come back when every tile has your verdict (${card.blind.verdicts} of ${card.blind.of} so far), or when you press Reveal.`}
          </span>
          {!running && (
            <button className="btn small" onClick={() => void reveal()}>
              Reveal
            </button>
          )}
        </div>
      )}
      {card.blind?.revealed && <div className="trial-blind-note done">{card.blind.revealed === 'verdicts' ? 'Every tile had your verdict: the labels are back.' : 'You revealed which is which: the labels are back.'}</div>}
      <TrialProgress card={card} progress={progress} />
      {card.base && <Plan card={card} />}
      {texts && writtenTiles.length > 0 && (
        <div className="trial-texts-bar">
          <span className="muted">{allOpen ? 'Every text shown whole.' : 'Each text is folded to its first line: tap one to read it.'}</span>
          <button
            className="btn small"
            onClick={() => {
              setAllTexts(!allOpen)
              setOpenTexts(new Set())
            }}
          >
            {allOpen ? <ChevronsDownUp size={13} /> : <ChevronsUpDown size={13} />} {allOpen ? 'Fold all' : 'Show all'}
          </button>
        </div>
      )}
      {videos && <VideoSync tiles={tiles} />}
      {(() => {
        const group = (v: LabTrialCard['variants'][number]): React.JSX.Element => (
          <section key={`${v.base ?? ''}|${v.name || 'all'}`} className="trial-group">
            {v.name && (
              <div className="trial-group-head">
                <strong>{v.name}</strong>
                <span className="muted" title={v.changes.map((c) => c.said).join(' · ') || undefined}>
                  {v.changes.length ? v.changes.map((c) => c.said).join(' · ') : 'as the app makes it now'}
                </span>
              </div>
            )}
            <div className={`trial-grid ${card.shows}`}>
              {v.tiles.map((tile, i) => (
                <Tile key={tile.id} card={card} tile={tile} place={i + 1} progress={progress} veiled={veiled} onOpen={() => setLarge(tile.id)} onJudge={judge} onPick={onPick} {...textFold(tile)} />
              ))}
            </div>
          </section>
        )
        // several bases: a block per base, its variants in it
        const blocks = card.bases?.map((b) => ({ b, groups: card.variants.filter((v) => v.base === b.name) })).filter((x) => x.groups.length)
        // a tile to a group (one run each): the tiles side by side in one grid, each named by its group; what a
        // variant changes and what a base is stay in the plan, not a heading over every tile
        const single = !veiled && card.variants.length > 1 && card.variants.every((v) => v.tiles.length <= 1)
        const said = (v: LabTrialCard['variants'][number]): string => (v.changes.length ? v.changes.map((c) => c.said).join(' · ') : 'as the app makes it now')
        type Named = { tile: LabTrialTile; name: string; hint?: string }
        const grid = (key: string, named: Named[]): React.JSX.Element => (
          <section key={key} className="trial-group flat">
            <div className={`trial-grid ${card.shows}`}>
              {named.map(({ tile, name, hint }, i) => (
                <Tile key={tile.id} card={card} tile={tile} place={i + 1} progress={progress} veiled={veiled} name={name} hint={hint} onOpen={() => setLarge(tile.id)} onJudge={judge} onPick={onPick} {...textFold(tile)} />
              ))}
            </div>
          </section>
        )
        const byVariant = (groups: LabTrialCard['variants']): Named[] => groups.flatMap((v) => v.tiles.map((tile) => ({ tile, name: v.name, hint: said(v) })))
        if (single && !blocks?.length) return grid('all', byVariant(card.variants))
        // one variant on several bases: the bases are the tiles' names
        if (single && blocks && new Set(card.variants.map((v) => v.name)).size === 1)
          return grid('all', blocks.flatMap(({ b, groups }) => groups.flatMap((v) => v.tiles.map((tile) => ({ tile, name: b.name, hint: b.base })))))
        if (!blocks?.length) return card.variants.map(group)
        return blocks.map(({ b, groups }) => (
          <section key={b.name} className="trial-baseblock">
            <div className="trial-baseblock-head">
              <strong>{b.name}</strong>
              {b.base && (
                <span className="muted" title={b.base}>
                  {b.base}
                </span>
              )}
            </div>
            {single ? grid(`${b.name}|all`, byVariant(groups)) : groups.map(group)}
          </section>
        ))
      })()}
      {card.acrossBases && card.acrossBases.length > 0 && <AcrossBases card={card} />}
      <Totals card={card} />
      {!veiled && item.result !== undefined && (
        <details className="trial-told">
          <summary>What the lab was told</summary>
          <LabData label="Its answer" text={item.result} what="result" />
          <LabData label="Its call" text={item.args} what="input" />
        </details>
      )}
      {open && (
        <TileLarge
          card={card}
          tile={open}
          veiled={veiled}
          onClose={() => setLarge(undefined)}
          onStep={(d) => {
            const at = shownTiles.findIndex((t) => t.id === open.id)
            const next = shownTiles[at + d]
            if (next) setLarge(next.id)
          }}
          hasPrev={shownTiles.findIndex((t) => t.id === open.id) > 0}
          hasNext={shownTiles.findIndex((t) => t.id === open.id) < shownTiles.length - 1}
          onJudge={judge}
          onPick={onPick}
        />
      )}
    </div>
  )
}


/** How far the trial is: tiles done of all, the estimate, the time so far. */
function TrialProgress({ card, progress }: { card: LabTrialCard; progress?: Progress }): React.JSX.Element {
  const running = card.state === 'running'
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [running])
  const { done, of } = card.progress
  // the tile in hand counts for what it has done of itself
  const inHand = running && progress?.fraction !== undefined ? Math.min(1, progress.fraction) : 0
  const share = of ? Math.min(1, (done + inHand) / of) : 0
  const elapsed = ((card.progress.endedAt ?? now) - card.progress.startedAt) / 1000
  return (
    <div className="trial-progress">
      <div className="trial-progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={of} aria-valuenow={done}>
        <div style={{ width: `${Math.round(share * 100)}%` }} />
      </div>
      <div className="trial-progress-words">
        <span>
          {done} of {of} {card.shows === 'text' ? 'texts' : 'tiles'} done
        </span>
        {card.estimate && (card.estimate.renders > 0 || card.estimate.writings > 0) && (
          <span>
            expected: {card.estimate.renders ? `${card.estimate.renders} render${card.estimate.renders === 1 ? '' : 's'}, about ${card.estimate.minutes} min of the graphics card` : ''}
            {card.estimate.renders && card.estimate.writings ? ', ' : ''}
            {card.estimate.writings ? `${card.estimate.writings} text model call${card.estimate.writings === 1 ? '' : 's'}` : ''}
          </span>
        )}
        <span>
          <Clock size={11} /> {seconds(Math.max(0, Math.round(elapsed)))}
          {running ? ' so far' : ''}
        </span>
      </div>
    </div>
  )
}

/** The plan as understood: what it is made from, and each variant with what differs in it; a change of words with the place before and after. */
function Plan({ card }: { card: LabTrialCard }): React.JSX.Element {
  return (
    <details className="trial-plan">
      <summary>The plan</summary>
      <p className="trial-base">Made from {card.base}.</p>
      {card.bases && (
        <ul className="trial-bases">
          {card.bases.map((b) => (
            <li key={b.name}>
              <strong>{b.name}</strong> {b.base}
            </li>
          ))}
        </ul>
      )}
      {card.variants.map((v) => (
        <div key={v.name} className="trial-plan-variant">
          <strong>{v.name}</strong>
          {v.changes.length === 0 ? (
            <span className="muted"> as the app makes it now</span>
          ) : (
            <ul>
              {v.changes.map((c) => (
                <li key={c.name}>
                  <span className="trial-change-name">{c.name}</span> {c.said}
                  {c.before !== undefined && (
                    <div className="trial-edit">
                      <div>
                        <small>before</small>
                        <span>{c.before}</span>
                      </div>
                      <div>
                        <small>after</small>
                        <span>{c.after}</span>
                      </div>
                      {c.count !== undefined && c.count > 1 && <small>found {c.count} times: every place is changed</small>}
                    </div>
                  )}
                  {c.before === undefined && c.after !== undefined && <div className="trial-edit whole">{c.after}</div>}
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </details>
  )
}

/** Of several bases: for each variant, on how many bases it differed from the baseline more than its runs differ, and on which. */
function AcrossBases({ card }: { card: LabTrialCard }): React.JSX.Element {
  const words: Record<string, string> = { differs: 'differs', 'no more than its runs': 'no more than its runs', 'not measured': 'not measured' }
  return (
    <div className="trial-across">
      <div className="trial-across-title">Across the bases</div>
      {card.acrossBases!.map((a) => (
        <div key={a.variant} className="trial-across-row">
          <strong>{a.variant}</strong>
          <span className="trial-across-count">differs from the baseline on {a.differsOn}</span>
          <span className="trial-across-bases">
            {Object.entries(a.bases).map(([base, said]) => (
              <span key={base} className={`trial-across-chip ${said === 'differs' ? 'differs' : said === 'not measured' ? 'unknown' : 'same'}`} title={words[said] ?? said}>
                {base}
              </span>
            ))}
          </span>
        </div>
      ))}
      <div className="muted small">Differs: further from the baseline, run by run, than its own runs are from each other. Whether it is better is for you to judge from the tiles.</div>
    </div>
  )
}

/** The trial's totals: every stage counted once, shared ones too. */
function Totals({ card }: { card: LabTrialCard }): React.JSX.Element {
  const t = card.totals
  const parts = [
    `${t.renders} render${t.renders === 1 ? '' : 's'}${t.renderSeconds ? ` (${seconds(t.renderSeconds)})` : ''}`,
    `${t.writings} text model call${t.writings === 1 ? '' : 's'}${t.seconds ? ` (${seconds(t.seconds)})` : ''}`,
    ...(t.charged !== undefined ? [`${money(t.charged)} for the text models`] : []),
    ...(t.wallSeconds !== undefined ? [`${seconds(t.wallSeconds)} from start to end`] : [])
  ]
  return <footer className="trial-foot">In all: {parts.join(' · ')}. A stage shared by several tiles is counted once.</footer>
}


// ---------- the videos in step ----------


/**
 * One control for every video of the card: play and pause together, and one position for all. Each
 * tile has its own play button besides (LabTile's TileVideo): pressing one stops this.
 */
function VideoSync({ tiles }: { tiles: LabTrialTile[] }): React.JSX.Element {
  const key = tiles
    .filter((t) => t.media?.kind === 'video' && t.state === 'done')
    .map((t) => t.id)
    .join('\n') // a tile's id has a | in it (baseline|1)
  const ids = useMemo(() => (key ? key.split('\n') : []), [key])
  const [playing, setPlaying] = useState(false)
  /** Waiting for every video to have enough of itself to play, so that they start together and not one by one as each arrives. */
  const [loading, setLoading] = useState(false)
  const [at, setAt] = useState(0)
  const [length, setLength] = useState(0)
  const frame = useRef<number>(0)
  const asked = useRef(0)
  const videos = useCallback((): HTMLVideoElement[] => tileVideos().filter((v) => ids.includes(v.dataset.trialTile ?? '')), [ids])

  // a tile's own play button stops the videos playing together
  useEffect(() => {
    const stop = (): void => {
      asked.current++
      setLoading(false)
      setPlaying(false)
    }
    // a tile's pause, pressed while they play together: all of them pause where they are
    const pause = (): void => {
      asked.current++
      setLoading(false)
      setPlaying(false)
      // the others of this card; a tile playing by itself is the only one playing, and has paused itself
      videos().forEach((v) => v.pause())
    }
    window.addEventListener(PLAY_ALONE, stop)
    window.addEventListener(PAUSE_ALL, pause)
    return () => {
      window.removeEventListener(PLAY_ALONE, stop)
      window.removeEventListener(PAUSE_ALL, pause)
    }
  }, [videos])

  useEffect(() => {
    const all = videos()
    const measure = (): void => setLength(Math.max(0, ...all.map((v) => (Number.isFinite(v.duration) ? v.duration : 0))))
    all.forEach((v) => v.addEventListener('loadedmetadata', measure))
    measure()
    return () => all.forEach((v) => v.removeEventListener('loadedmetadata', measure))
  }, [videos])

  // while they play: the longest leads, the others are kept on its time, and at its end all start again
  useEffect(() => {
    if (!playing) return
    const tick = (): void => {
      const all = videos()
      const lead = all.reduce<HTMLVideoElement | undefined>((a, v) => (!a || (v.duration || 0) > (a.duration || 0) ? v : a), undefined)
      if (lead) {
        if (lead.ended) {
          all.forEach((v) => {
            v.currentTime = 0
            void v.play().catch(() => undefined)
          })
        } else
          for (const v of all) {
            // one still fetching or seeking is left to catch up: setting its time again every frame would keep it from ever playing
            if (v === lead || v.seeking || v.readyState < 3) continue
            const want = Math.min(lead.currentTime, (v.duration || 0) - 0.05)
            if (Math.abs(v.currentTime - want) > 0.15) v.currentTime = Math.max(0, want)
          }
        setAt(lead.currentTime)
      }
      frame.current = requestAnimationFrame(tick)
    }
    frame.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame.current)
  }, [playing, videos])

  const toggle = async (): Promise<void> => {
    const all = videos()
    const ask = ++asked.current
    if (playing || loading) {
      all.forEach((v) => v.pause())
      setPlaying(false)
      setLoading(false)
      return
    }
    // a tile playing by itself stops; these start from where the bar is, together
    for (const v of tileVideos()) if (!all.includes(v)) v.pause()
    setLoading(true)
    await Promise.all(
      all.map(
        (v) =>
          new Promise<void>((done) => {
            v.loop = false
            v.preload = 'auto'
            if (v.readyState >= 3) return done()
            const ready = (): void => {
              v.removeEventListener('canplay', ready)
              done()
            }
            v.addEventListener('canplay', ready)
            v.load()
            // one that does not come: the others do not wait for it longer than this
            setTimeout(ready, 8000)
          })
      )
    )
    if (ask !== asked.current) return
    setLoading(false)
    all.forEach((v) => {
      v.muted = v.dataset.trialTile !== soundingNow()
      v.currentTime = v.ended ? 0 : Math.min(at, Math.max(0, (v.duration || 0) - 0.05))
      void v.play().catch(() => {
        // a browser that refuses sound without a click on the video itself: muted, then
        v.muted = true
        void v.play().catch(() => undefined)
      })
    })
    setPlaying(true)
  }
  const seek = (t: number): void => {
    setAt(t)
    videos().forEach((v) => (v.currentTime = Math.min(t, Math.max(0, (v.duration || 0) - 0.05))))
  }
  return (
    <div className="trial-sync">
      <button className="btn small trial-sync-play" title={playing ? 'Pause every video' : loading ? 'Waiting for every video to be ready: click to stop' : 'Play every video together, in step'} aria-label={playing ? 'Pause all' : 'Play all'} onClick={() => void toggle()}>
        {loading ? <Loader2 size={14} className="spin" /> : playing ? <Pause size={14} /> : <Play size={14} />}
        {playing ? 'Pause all' : 'Play all'}
      </button>
      <input type="range" min={0} max={length || 1} step={0.01} value={Math.min(at, length || 1)} onChange={(e) => seek(Number(e.target.value))} aria-label="Position of every video" />
      <span className="trial-sync-time">
        {at.toFixed(1)} / {length.toFixed(1)} s
      </span>
      <span className="muted small">{ids.length} videos in step, muted unless you pick one · or play one by itself on its tile</span>
    </div>
  )
}

// ---------- a tile opened large ----------

function TileLarge({
  card,
  tile,
  veiled,
  onClose,
  onStep,
  hasPrev,
  hasNext,
  onJudge,
  onPick
}: {
  card: LabTrialCard
  tile: LabTrialTile
  veiled: boolean
  onClose: () => void
  onStep: (d: -1 | 1) => void
  hasPrev: boolean
  hasNext: boolean
  onJudge: (tile: LabTrialTile, v: LabVerdict | undefined, note?: string) => Promise<void>
  onPick: (id: string) => void
}): React.JSX.Element {
  const saved = tile.media?.review?.note ?? ''
  const [note, setNote] = useState(saved)
  useEffect(() => setNote(saved), [tile.id, saved])
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if ((e.target as HTMLElement)?.tagName === 'TEXTAREA') return
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowLeft' && hasPrev) onStep(-1)
      if (e.key === 'ArrowRight' && hasNext) onStep(1)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose, onStep, hasPrev, hasNext])
  const dirty = note.trim() !== saved
  return (
    <div className="trial-large" role="dialog" aria-label="A tile of the trial, large" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="trial-large-box">
        <header className="trial-large-head">
          <strong>{tile.variant ? `${tile.base ? `${tile.base} · ` : ''}${tile.variant} · run ${tile.run}` : 'A tile of the blind trial'}</strong>
          {tile.image && <code>{tile.image}</code>}
          <span className="trial-large-gap" />
          <button className="icon-btn ghost" title="Previous" disabled={!hasPrev} onClick={() => onStep(-1)}>
            <ChevronLeft size={16} />
          </button>
          <button className="icon-btn ghost" title="Next" disabled={!hasNext} onClick={() => onStep(1)}>
            <ChevronRight size={16} />
          </button>
          <button className="icon-btn ghost" title="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <div className="trial-large-media">
          <TileMedia tile={tile} card={card} veiled={veiled} large />
        </div>
        <div className="trial-large-body">
          <Verdicts tile={tile} onJudge={(t, v) => void onJudge(t, v, note)} labelled />
          <textarea className="input" rows={3} maxLength={2000} placeholder="What is right or wrong with it?" value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="trial-large-actions">
            <span className="muted small">{veiled ? 'Your verdict goes to the lab as a review of this result. Its label comes back when every tile has your verdict.' : 'Your verdict and note go to the lab as a review of this result.'}</span>
            {tile.image && (
              <button className="btn small" onClick={() => onPick(tile.image!)}>
                Review pane
              </button>
            )}
            <button className="btn primary small" disabled={!dirty} onClick={() => void onJudge(tile, tile.media?.review?.verdict, note)}>
              Save note
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
