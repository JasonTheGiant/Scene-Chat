import { useEffect, useState } from 'react'
import { AlertTriangle, ChevronDown, ChevronUp, ClipboardPen, Clock, EyeOff, Loader2, Maximize2, PenLine, Volume2, VolumeX } from 'lucide-react'
import VideoPlayer from './VideoPlayer'
import { LAB_VERDICT_MEANING, type LabProgressEvent, type LabTrialCard, type LabTrialMedia, type LabTrialRendering, type LabTrialTile, type LabTrialWriting, type LabVerdict } from '../../../shared/lab'
import { useStore } from '../store'
import { useHidePrivate, VERDICTS } from './LabText'
import RenderingImage from './RenderingImage'

/**
 * A tile of a trial's card and its details pane, shared by the trial's card (LabTrial.tsx) and the row
 * of a single shot (LabShot.tsx), which is a trial of one (docs/trial-tool.md, slice 5): the media or
 * text, where it stands, the verdicts, and per render its time in sections and memory, per text its
 * model, tokens, cost and speed.
 */

export type Progress = Omit<LabProgressEvent, 'sessionId' | 'itemId'>

export const seconds = (s: number | undefined): string => (s === undefined ? '' : s >= 90 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.round(s * 10) / 10} s`)
export const money = (n: number | undefined): string => (n === undefined ? '' : n === 0 ? '$0' : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(3)}`)
export const gb = (n: number | undefined): string => (n === undefined ? '' : n < 1 ? `${Math.round(n * 100) / 100} GB` : `${Math.round(n * 10) / 10} GB`)

export const STATE_WORDS: Record<LabTrialTile['state'], string> = { waiting: 'Waiting', writing: 'Writing', generating: 'Generating', done: 'Done', failed: 'Failed', stopped: 'Not made' }

/** Why a tile's media is not on screen: put away by the owner, or not tagged public while private content is hidden. */
export const veilOfMedia = (m: LabTrialMedia | undefined, hidePrivate: boolean): 'hidden' | 'private' | undefined =>
  !m ? undefined : m.hidden ? 'hidden' : hidePrivate && m.rating !== 'public' && m.kind !== 'sound' && m.state !== 'unfinished' ? 'private' : undefined

export function TileMedia({
  tile,
  card,
  progress,
  veiled,
  large,
  onOpen,
  onReview,
  textOpen,
  onText
}: {
  tile: LabTrialTile
  card: LabTrialCard
  progress?: Progress
  veiled: boolean
  large?: boolean
  onOpen?: () => void
  /** A video's review button (upper right): its large view, or the review pane. */
  onReview?: () => void
  /** A text tile: false folds the text to its first line, which opens it on a tap (onText). Absent: shown whole. */
  textOpen?: boolean
  onText?: () => void
}): React.JSX.Element {
  const hidePrivate = useHidePrivate()
  const { setUi } = useStore()
  const m = tile.media
  const ratio = { aspectRatio: `${m?.width ?? 3} / ${m?.height ?? 4}` }
  if (card.shows === 'text') {
    if (tile.state === 'done' && tile.text !== undefined) {
      if (textOpen === false && onText) {
        const words = tile.text.trim().split(/\s+/).filter(Boolean).length
        return (
          <button className="trial-text folded" title="Show the whole text" aria-expanded={false} onClick={onText}>
            <span>{tile.text.replace(/\s+/g, ' ').trim() || '(empty)'}</span>
            <small>
              {words} word{words === 1 ? '' : 's'}
            </small>
            <ChevronDown size={14} />
          </button>
        )
      }
      return <div className="trial-text">{tile.text}</div>
    }
    return <TileState tile={tile} progress={progress} veiled={veiled} text />
  }
  if (tile.state === 'generating' && !veiled && m?.state === 'rendering' && m.kind === 'picture') {
    const veil = veilOfMedia(m, hidePrivate)
    return <RenderingImage preview={veil ? undefined : progress?.preview} progress={progress?.fraction} queued={progress?.fraction === undefined} width={m.width ?? 3} height={m.height ?? 4} />
  }
  if (tile.state !== 'done' || !m || m.state) return <TileState tile={tile} progress={progress} veiled={veiled} style={m?.width ? ratio : undefined} />
  const veil = veilOfMedia(m, hidePrivate)
  if (veil)
    return (
      <div className={`trial-blank ${veil}`} style={ratio}>
        <EyeOff size={18} />
        <span>{veil === 'hidden' ? 'Hidden on your screen' : m.rating ? 'Tagged private, and private content is hidden here' : 'Not tagged yet, and private content is hidden here'}</span>
        {veil === 'private' && large && (
          <button className="btn small" onClick={() => setUi({ hidePrivate: false })}>
            Show private content
          </button>
        )}
      </div>
    )
  if (m.kind === 'sound')
    return (
      <div className="trial-sound">
        <Volume2 size={large ? 28 : 18} />
        <audio src={m.url} controls preload="metadata" />
      </div>
    )
  if (m.kind === 'video')
    return large ? <VideoPlayer src={m.url} autoPlay videoProps={{ onPlay: (e) => playAlone(e.currentTarget) }} /> : <TileVideo id={tile.id} url={m.url} onReview={onReview} />
  return <img src={m.url} alt="" loading="lazy" onClick={onOpen} title={onOpen ? 'Open it large' : undefined} />
}

/** Every video of the trial cards and shot rows on the page. */
export const tileVideos = (): HTMLVideoElement[] => [...document.querySelectorAll<HTMLVideoElement>('video[data-trial-tile]')]

/**
 * Starts one video by itself: every other tile video stops and goes back to its start, and a card's
 * "play all" stops (it listens for this event). v: the one that plays, or none to stop them all.
 */
export function playAlone(v?: HTMLVideoElement): void {
  for (const o of tileVideos()) {
    if (o === v) continue
    o.pause()
    o.currentTime = 0
  }
  window.dispatchEvent(new CustomEvent(PLAY_ALONE))
}
export const PLAY_ALONE = 'lab-play-alone'
/** A tile's pause pressed: a card playing its videos together pauses them all (VideoSync listens). */
export const PAUSE_ALL = 'lab-pause-all'

/**
 * A video on a tile, standing on its first frame, in the app's player (VideoPlayer): it plays in the
 * tile, in a loop, with its sound when the browser allows it; any other video stops and goes back to
 * the start. A click on the video plays or pauses it too. Its sound button is the card's: one tile is
 * heard at a time (SoundChoice). Upper right: its review.
 */
function TileVideo({ id, url, onReview }: { id: string; url: string; onReview?: () => void }): React.JSX.Element {
  return (
    <VideoPlayer
      src={`${url}#t=0.1`}
      muted
      videoProps={{ 'data-trial-tile': id }}
      onUserPlay={(v) => {
        playAlone(v)
        v.loop = true
        // its sound: this one is heard now (SoundChoice shows it), the browser permitting
        setSounding(id)
        v.muted = false
      }}
      onUserPause={() => window.dispatchEvent(new CustomEvent(PAUSE_ALL))}
      volume={<SoundChoice id={id} inBar />}
      // the slider turned up on a silent tile: this tile is the one heard; all the way down: none is
      onSound={(on) => setSounding(on ? id : sounding === id ? undefined : sounding)}
      topRight={
        onReview && (
          <button type="button" className="vp-btn vp-review" title="Review it" aria-label="Review it" onClick={onReview}>
            <ClipboardPen size={15} />
          </button>
        )
      }
    />
  )
}

/** A tile with nothing to show yet, or nothing to show at all: where it stands, in words. */
export function TileState({ tile, progress, veiled, text, style }: { tile: LabTrialTile; progress?: Progress; veiled: boolean; text?: boolean; style?: React.CSSProperties }): React.JSX.Element {
  const busy = tile.state === 'generating' || tile.state === 'writing'
  const fraction = tile.state === 'generating' && !text ? progress?.fraction : undefined
  return (
    <div className={`trial-state ${tile.state} ${text ? 'text' : ''}`} style={style}>
      {busy ? <Loader2 size={16} className="spin" /> : tile.state === 'failed' || tile.state === 'stopped' ? <AlertTriangle size={16} /> : tile.state === 'done' ? null : <Clock size={16} />}
      <span>
        {STATE_WORDS[tile.state]}
        {fraction !== undefined && !veiled ? ` ${Math.round(fraction * 100)}%` : ''}
      </span>
      {tile.why && <small>{tile.why}</small>}
      {fraction !== undefined && (
        <div className="rendering-bar">
          <div style={{ width: `${Math.round(fraction * 100)}%` }} />
        </div>
      )}
    </div>
  )
}

export function Verdicts({ tile, onJudge, labelled }: { tile: LabTrialTile; onJudge: (tile: LabTrialTile, v: LabVerdict | undefined) => void; labelled?: boolean }): React.JSX.Element {
  const now = tile.media?.review?.verdict
  return (
    <div className={`trial-verdicts ${labelled ? 'labelled' : ''}`}>
      {VERDICTS.map(({ id, label, Icon }) => (
        <button
          key={id}
          className={`lab-verdict ${id} ${now === id ? 'active' : ''}`}
          title={now === id ? 'Click again to take the verdict back' : `${label}: ${LAB_VERDICT_MEANING[id]}`}
          aria-label={label}
          aria-pressed={now === id}
          onClick={() => onJudge(tile, now === id ? undefined : id)}
        >
          <Icon size={labelled ? 15 : 14} />
          {labelled && (
            <span>
              <strong>{label}</strong>
              <small>{LAB_VERDICT_MEANING[id]}</small>
            </span>
          )}
        </button>
      ))}
    </div>
  )
}

export function Tile({
  card,
  tile,
  place,
  progress,
  veiled,
  onOpen,
  onJudge,
  onPick,
  name,
  hint,
  textOpen,
  onText
}: {
  card: LabTrialCard
  tile: LabTrialTile
  place: number
  progress?: Progress
  veiled: boolean
  /** Opens it large; none: the media opens in the review pane (a single shot's row). */
  onOpen?: () => void
  /** The tile's name, in place of its variant and run. */
  name?: string
  /** What the name stands for, on hover (a variant's changes, a base's scene). */
  hint?: string
  onJudge: (tile: LabTrialTile, v: LabVerdict | undefined) => void
  onPick: (id: string) => void
  /** A text tile of a trial: whether its text is shown whole, and the tap that opens or folds it. */
  textOpen?: boolean
  onText?: () => void
}): React.JSX.Element {
  const verdict = tile.media?.review?.verdict
  const judgeable = tile.state === 'done' && !!tile.media && !tile.media.state
  const hasDetails = !!(tile.writings?.length || tile.renders?.length)
  return (
    <div className={`trial-tile ${tile.state} ${verdict ?? ''}`}>
      <div className="trial-tile-media">
        <TileMedia
          tile={tile}
          card={card}
          progress={progress}
          veiled={veiled}
          onOpen={onOpen}
          onReview={judgeable ? (onOpen ?? (tile.image ? () => onPick(tile.image!) : undefined)) : undefined}
          textOpen={textOpen}
          onText={onText}
        />
        {/* a video has its review button, sound and full screen in its player */}
        {judgeable && card.shows !== 'text' && onOpen && tile.media?.kind !== 'video' && (
          <button className="trial-open" title="Open it large" aria-label="Open it large" onClick={onOpen}>
            <Maximize2 size={13} />
          </button>
        )}
      </div>
      <div className="trial-tile-line">
        <span className="trial-tile-name" title={hint}>{name ?? (tile.variant ? `${tile.variant} · run ${tile.run}` : `Tile ${place}`)}</span>
        {tile.state !== 'done' && <span className={`trial-tile-state ${tile.state}`}>{STATE_WORDS[tile.state]}</span>}
        {tile.media?.review?.note && <PenLine size={12} className="muted" aria-label="Has your note" />}
        {textOpen && onText && tile.state === 'done' && tile.text !== undefined && (
          <button className="link trial-text-fold" title="Fold it to its first line" aria-expanded onClick={onText}>
            <ChevronUp size={12} /> Fold
          </button>
        )}
        {tile.image && (
          <button className="link trial-tile-id" title="Open it in the review pane" onClick={() => onPick(tile.image!)}>
            {tile.image}
          </button>
        )}
      </div>
      {judgeable && <Verdicts tile={tile} onJudge={onJudge} />}
      {hasDetails && (
        <details className="trial-details">
          <summary>Details</summary>
          <Details tile={tile} />
        </details>
      )}
    </div>
  )
}

/**
 * One line of time in sections: its name and the whole above it, a bar in sections each as wide as its
 * share, and under the bar each section with its seconds (on a phone's narrow tile a section is too
 * short to hold its words).
 */
export function TimeLine({ r }: { r: LabTrialRendering }): React.JSX.Element | null {
  const parts: [string, string, number, string][] = []
  if (r.loadSeconds !== undefined) parts.push(['load', 'load', r.loadSeconds, 'Loading: the models, and the prompts encoded'])
  if (r.runSeconds !== undefined) parts.push(['run', 'run', r.runSeconds, 'Running: the sampler from its first step'])
  if (!parts.length && r.seconds !== undefined) parts.push(['all', 'in all', r.seconds, 'From the job going in to its result'])
  if (r.releaseSeconds !== undefined) parts.push(['release', 'release', r.releaseSeconds, 'Letting go of the models after its group'])
  const total = parts.reduce((s, [, , n]) => s + n, 0)
  if (!parts.length || !total) return null
  return (
    <div className="trial-line">
      <div className="trial-line-head">
        <span>Time</span>
        <strong>{seconds(total)}</strong>
      </div>
      <div className="trial-sections">
        {parts.map(([k, , n, title]) => (
          <div key={k} className={`trial-section ${k}`} style={{ flexGrow: Math.max(n, total * 0.03) }} title={`${title}: ${seconds(n)}`} />
        ))}
      </div>
      {parts.length > 1 && (
        <div className="trial-legend">
          {parts.map(([k, words, n]) => (
            <span key={k}>
              <i className={`trial-section ${k}`} />
              {words} {seconds(n)}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

/** A line of memory, of the same shape: its name and how much, and a bar as long as its share of the most any line of the render shows. */
export function MemoryLine({ label, value, top, title }: { label: string; value: number | undefined; top: number; title: string }): React.JSX.Element | null {
  if (value === undefined) return null
  const share = top ? Math.min(1, value / top) : 0
  return (
    <div className="trial-line" title={title}>
      <div className="trial-line-head">
        <span>{label}</span>
        <strong>{gb(value)}</strong>
      </div>
      <div className="trial-sections">
        <div className="trial-section mem" style={{ flexGrow: Math.max(share, 0.02) }} />
        <div style={{ flexGrow: 1 - Math.max(share, 0.02) }} />
      </div>
    </div>
  )
}

export function WritingRow({ w }: { w: LabTrialWriting }): React.JSX.Element {
  const how = { written: 'written', edited: "the change's words put in", kept: "kept as the baseline's", record: "the chat's own", passed: 'written with the direction', 'laid out': 'laid out' }[w.how]
  return (
    <div className="trial-job">
      <div className="trial-job-head">
        <strong>{w.job}</strong>
        <span className="muted">{how}</span>
        {w.sharedWith && <span className="trial-shared" title={`Made once for ${w.sharedWith}, and used here too: counted there, and once in the total`}>shared</span>}
      </div>
      {(w.models?.length || w.tokensRead !== undefined) && (
        <div className="trial-job-facts">
          {w.models?.length ? <span>{w.models.join(', ')}</span> : null}
          {w.tokensRead !== undefined && (
            <span>
              {w.tokensRead} read · {w.tokensWritten ?? 0} written
            </span>
          )}
          {w.charged !== undefined && <span>{money(w.charged)}</span>}
          {w.seconds !== undefined && <span>{seconds(w.seconds)}</span>}
          {w.perSecond !== undefined && <span>{w.perSecond} tokens/s</span>}
        </div>
      )}
      {w.failed && <div className="lab-tool-error">{w.failed}</div>}
    </div>
  )
}

/** The details pane of a tile: each render with its time and memory, each text with its model, tokens, cost and speed. */
export function Details({ tile }: { tile: LabTrialTile }): React.JSX.Element {
  return (
    <div className="trial-details-body">
      {tile.renders?.map((r, i) => {
        const top = Math.max(r.peakRamGB ?? 0, r.peakVramGB ?? 0, r.filesGB ?? 0)
        return (
          <div key={i} className="trial-job">
            <div className="trial-job-head">
              <strong>{r.job}</strong>
              {r.media && <code>{r.media}</code>}
              {r.sharedWith && <span className="trial-shared" title={`Made once for ${r.sharedWith}, and used here too: counted there, and once in the total`}>shared</span>}
            </div>
            {r.sameAs ? (
              <div className="muted small">This session had made the very same job already: nothing was rendered.</div>
            ) : (
              <>
                <TimeLine r={r} />
                <MemoryLine label="Memory (RAM), at most" value={r.peakRamGB} top={top} title="The most the PC's memory held while it rendered" />
                <MemoryLine label="Graphics card memory, at most" value={r.peakVramGB} top={top} title="The most the graphics card's memory held while it rendered" />
                <MemoryLine label="Model files read" value={r.filesGB} top={top} title={`The model files it read: ${(r.files ?? []).map((f) => `${f.name}${f.GB !== undefined ? ` ${gb(f.GB)}` : ' (not found)'}`).join(', ')}`} />
              </>
            )}
            <div className="trial-job-facts">
              {r.model && <span>{r.model}</span>}
              {r.workflow && <span>{r.workflow}</span>}
              {r.size && <span>{r.size}</span>}
              {r.steps !== undefined && <span>{r.steps} steps</span>}
              {r.seed !== undefined && <span>seed {r.seed}</span>}
              {r.jobs !== undefined && r.jobs > 1 && <span>{r.jobs} ComfyUI jobs</span>}
            </div>
            {r.note && <div className="muted small">{r.note}</div>}
            {r.failed && <div className="lab-tool-error">{r.failed}</div>}
          </div>
        )
      })}
      {tile.writings?.map((w, i) => <WritingRow key={i} w={w} />)}
    </div>
  )
}

/** Which video of the card plays its sound: one at a time, the rest muted. Kept per page, outside React, so that the control and the tiles agree. */
export const soundOf = new Map<string, (id: string | undefined) => void>()
let sounding: string | undefined
/** The video of the card whose sound is on, if any. */
export const soundingNow = (): string | undefined => sounding
/** Turns one video's sound on (none: all off), the rest muted, and every sound button shows it. */
export function setSounding(id: string | undefined): void {
  sounding = id
  for (const fn of soundOf.values()) fn(sounding)
  for (const v of tileVideos()) v.muted = v.dataset.trialTile !== sounding
}

export function SoundChoice({ id, inBar }: { id: string; inBar?: boolean }): React.JSX.Element {
  const [on, setOn] = useState(sounding === id)
  useEffect(() => {
    const key = `${id}-${Math.random()}`
    soundOf.set(key, (now) => setOn(now === id))
    return () => void soundOf.delete(key)
  }, [id])
  return (
    <button
      type="button"
      className={inBar ? `vp-btn ${on ? 'on' : ''}` : `trial-sound-choice ${on ? 'on' : ''}`}
      title={on ? 'Its sound is on: click to mute it' : 'Hear this one: the others stay muted'}
      aria-pressed={on}
      onClick={() => setSounding(on ? undefined : id)}
    >
      {on ? <Volume2 size={inBar ? 16 : 13} /> : <VolumeX size={inBar ? 16 : 13} />}
    </button>
  )
}
