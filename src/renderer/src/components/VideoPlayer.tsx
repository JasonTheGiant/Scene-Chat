import { useEffect, useRef, useState } from 'react'
import { Maximize, Minimize, Pause, Play, Volume1, Volume2, VolumeX } from 'lucide-react'
import { openVideo } from './Lightbox'

/** A time as a player shows it: m:ss. */
export const clock = (s: number): string => (Number.isFinite(s) && s > 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '0:00')

/**
 * Plays or pauses a video at the owner's doing. A play that the browser refuses with sound (it may,
 * until the page has been clicked) is tried again muted.
 */
export function togglePlay(el: HTMLVideoElement, onUserPlay?: (el: HTMLVideoElement) => void, onUserPause?: (el: HTMLVideoElement) => void): void {
  if (!el.paused) {
    el.pause()
    onUserPause?.(el)
    return
  }
  onUserPlay?.(el)
  void el.play().catch(() => {
    if (el.muted) return
    el.muted = true
    void el.play().catch(() => undefined)
  })
}

/** The state of a video element, kept current as it plays. */
function useVideoState(el: HTMLVideoElement | null): { playing: boolean; time: number; duration: number; muted: boolean; volume: number } {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!el) return
    const update = (): void => tick((n) => n + 1)
    const events = ['timeupdate', 'play', 'pause', 'volumechange', 'loadedmetadata', 'durationchange', 'emptied']
    for (const ev of events) el.addEventListener(ev, update)
    return () => {
      for (const ev of events) el.removeEventListener(ev, update)
    }
  }, [el])
  return { playing: !!el && !el.paused, time: el?.currentTime ?? 0, duration: el && Number.isFinite(el.duration) ? el.duration : 0, muted: !!el?.muted, volume: el?.volume ?? 1 }
}

/** How long the controls stay after the mouse last moved over a video; a touch shows them longer, since a finger cannot rest on them. */
export const IDLE_MS = 500
export const TOUCH_IDLE_MS = 2500

/**
 * Shows a player's controls while the pointer moves and hides them once it has been still for a moment
 * (IDLE_MS) or has left. They stay while the pointer is on a control or the sound is being dragged, so
 * a resting hand can still use them. box: where to look for that.
 */
export function useIdleControls(box: React.RefObject<HTMLElement | null>, held = '.vp-controls:hover, .vp-corner:hover, .vp-volume.dragging, .vp-volume.open'): {
  shown: boolean
  /** The last pointer on it was a finger or a pen (or, before any, the device has no mouse to hover with). */
  touch: boolean
  wake: (e: React.PointerEvent) => void
  hide: () => void
} {
  const [shown, setShown] = useState(false)
  const [touch, setTouch] = useState(() => typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const arm = (ms: number): void => {
    clearTimeout(timer.current)
    const check = (): void => {
      if (box.current?.querySelector(held)) timer.current = setTimeout(check, IDLE_MS)
      else setShown(false)
    }
    timer.current = setTimeout(check, ms)
  }
  const wake = (e: React.PointerEvent): void => {
    setTouch(e.pointerType !== 'mouse')
    setShown(true)
    arm(e.pointerType === 'mouse' ? IDLE_MS : TOUCH_IDLE_MS)
  }
  const hide = (): void => {
    if (box.current?.querySelector('.vp-volume.dragging')) return
    clearTimeout(timer.current)
    setShown(false)
  }
  return { shown, touch, wake, hide }
}

/**
 * The sound: the speaker turns it off and on, and a slider pops up above it while the pointer is on it.
 * On a touch screen there is no hover: a first tap on the speaker only opens the slider, a tap while it is
 * open turns the sound off or on, and a tap anywhere else closes it (and does nothing more).
 * button: a speaker of the caller's (a trial card: which one tile is heard). onSound: the slider turned
 * a silent video up, or all the way down; by default it unmutes or mutes the video.
 */
function VolumeControl({ el, button, onSound }: { el: HTMLVideoElement; button?: React.ReactNode; onSound?: (on: boolean, el: HTMLVideoElement) => void }): React.JSX.Element {
  const { muted, volume } = useVideoState(el)
  const track = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState(false)
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const finger = useRef(false)
  // a tap elsewhere closes the slider, and is spent on that: the video under it does not play or pause
  useEffect(() => {
    if (!open) return
    const outside = (e: Event): void => {
      if (wrap.current?.contains(e.target as Node)) return
      setOpen(false)
      e.stopPropagation()
      e.preventDefault()
    }
    document.addEventListener('click', outside, true)
    return () => document.removeEventListener('click', outside, true)
  }, [open])
  const level = muted ? 0 : volume
  const sound = (on: boolean): void => {
    if (onSound) onSound(on, el)
    else el.muted = !on
  }
  const setLevel = (raw: number): void => {
    const v = Math.round(Math.min(1, Math.max(0, raw)) * 100) / 100
    if (v === 0) {
      if (!el.muted) sound(false)
      return
    }
    el.volume = v
    if (el.muted) sound(true)
  }
  const at = (e: React.PointerEvent): void => {
    const r = track.current?.getBoundingClientRect()
    if (r) setLevel((r.bottom - VOL_PAD - e.clientY) / (r.height - 2 * VOL_PAD))
  }
  const Icon = level === 0 ? VolumeX : level < 0.5 ? Volume1 : Volume2
  return (
    <div
      ref={wrap}
      className={`vp-volume ${drag ? 'dragging' : ''} ${open ? 'open' : ''}`}
      onPointerDownCapture={(e) => (finger.current = e.pointerType !== 'mouse')}
      onClickCapture={(e) => {
        // a first tap on the speaker (the caller's too) opens the slider and does nothing else
        if (!finger.current || open || (e.target as HTMLElement).closest('.vp-vol-pop')) return
        e.stopPropagation()
        e.preventDefault()
        setOpen(true)
      }}
    >
      {button ?? (
        <button
          type="button"
          className="vp-btn"
          title={muted ? 'Sound on' : 'Sound off'}
          aria-label={muted ? 'Sound on' : 'Sound off'}
          onClick={() => {
            if (el.muted && el.volume === 0) el.volume = 1
            el.muted = !el.muted
          }}
        >
          <Icon size={16} />
        </button>
      )}
      <div className="vp-vol-pop">
        <div
          ref={track}
          className="vp-vol-track"
          role="slider"
          tabIndex={0}
          aria-label="Volume"
          aria-orientation="vertical"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(level * 100)}
          style={{ '--lv': level } as React.CSSProperties}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            setDrag(true)
            at(e)
          }}
          onPointerMove={(e) => drag && at(e)}
          onPointerUp={() => setDrag(false)}
          onPointerCancel={() => setDrag(false)}
          onKeyDown={(e) => {
            const step = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 0.1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -0.1 : 0
            if (!step) return
            e.preventDefault()
            setLevel(level + step)
          }}
        >
          <div className="vp-vol-thumb" />
        </div>
      </div>
    </div>
  )
}
/** The room above and below the slider's line inside its pill, in pixels (styles.css .vp-vol-track). */
const VOL_PAD = 10

/**
 * Dragging along the timeline. The video pauses while the owner drags (and plays on after if it was
 * playing), and a new place is only asked for once the last has been found ('seeked'): a phone that is
 * handed a seek per step of the finger starts each one over and shows no frame until it is let go.
 * at: where the drag is, shown in place of the video's own time meanwhile.
 */
function useScrub(el: HTMLVideoElement): { at: number | null; start: () => void; seek: (to: number) => void } {
  const [at, setAt] = useState<number | null>(null)
  const s = useRef<{ active: boolean; resume: boolean; pending?: number; last?: number }>({ active: false, resume: false })
  useEffect(() => {
    const found = (): void => {
      const to = s.current.pending
      if (to === undefined) return
      s.current.pending = undefined
      el.currentTime = to
    }
    el.addEventListener('seeked', found)
    return () => el.removeEventListener('seeked', found)
  }, [el])
  const end = (): void => {
    const now = s.current
    if (!now.active) return
    now.active = false
    if (now.pending !== undefined) el.currentTime = now.pending
    now.pending = undefined
    setAt(null)
    if (now.resume) void el.play().catch(() => undefined)
  }
  const start = (): void => {
    if (s.current.active) return
    s.current = { active: true, resume: !el.paused }
    if (!el.paused) el.pause()
    window.addEventListener('pointerup', end, { once: true })
    window.addEventListener('pointercancel', end, { once: true })
  }
  const seek = (to: number): void => {
    if (!s.current.active) {
      el.currentTime = to
      return
    }
    setAt(to)
    if (el.seeking) s.current.pending = to
    else el.currentTime = to
  }
  return { at, start, seek }
}

export interface FullscreenAction {
  /** Leaving: the full-screen view closes; else it opens. */
  leave?: boolean
  onClick: () => void
}

/**
 * A player's controls, one layout wherever a video plays: play or pause with where it is and how long
 * it is in the lower left, the sound and full screen in the lower right, and the line of the video
 * along the very bottom. volume: a speaker of the caller's in place of the sound button, with the slider
 * still above it; onSound: what the slider does when it turns a silent video up or all the way down.
 */
export function VideoControls({
  el,
  fullscreen,
  volume,
  onSound,
  onUserPlay,
  onUserPause
}: {
  el: HTMLVideoElement
  fullscreen?: FullscreenAction
  volume?: React.ReactNode
  onSound?: (on: boolean, el: HTMLVideoElement) => void
  onUserPlay?: (el: HTMLVideoElement) => void
  onUserPause?: (el: HTMLVideoElement) => void
}): React.JSX.Element {
  const { playing, time: played, duration } = useVideoState(el)
  const scrub = useScrub(el)
  const time = scrub.at ?? played
  const stop = (e: React.SyntheticEvent): void => e.stopPropagation()
  return (
    <div className="vp-controls" onClick={stop} onDoubleClick={stop}>
      <div className="vp-row">
        <div className="vp-side">
          <button type="button" className="vp-btn" title={playing ? 'Pause' : 'Play'} aria-label={playing ? 'Pause' : 'Play'} onClick={() => togglePlay(el, onUserPlay, onUserPause)}>
            {playing ? <Pause size={16} /> : <Play size={16} />}
          </button>
          <span className="vp-time">
            {clock(time)} / {clock(duration)}
          </span>
        </div>
        <div className="vp-side">
          <VolumeControl el={el} button={volume} onSound={onSound} />
          {fullscreen && (
            <button
              type="button"
              className="vp-btn"
              title={fullscreen.leave ? 'Leave full screen' : 'Full screen: pinch or double tap to zoom'}
              aria-label={fullscreen.leave ? 'Leave full screen' : 'Full screen'}
              onClick={fullscreen.onClick}
            >
              {fullscreen.leave ? <Minimize size={16} /> : <Maximize size={16} />}
            </button>
          )}
        </div>
      </div>
      <input
        className="vp-timeline"
        type="range"
        min={0}
        max={duration || 1}
        step={0.01}
        value={Math.min(time, duration || 1)}
        aria-label="Where in the video"
        onPointerDown={scrub.start}
        onChange={(e) => scrub.seek(Number(e.target.value))}
        style={{ '--done': `${duration ? (Math.min(time, duration) / duration) * 100 : 0}%` } as React.CSSProperties}
      />
    </div>
  )
}

export interface VideoPlayerProps {
  src: string
  poster?: string
  className?: string
  autoPlay?: boolean
  muted?: boolean
  /** Default true: the app's videos are short, and loop. */
  loop?: boolean
  preload?: 'none' | 'metadata' | 'auto'
  /** Attributes for the video element itself (a data-* mark, onPlay). */
  videoProps?: React.VideoHTMLAttributes<HTMLVideoElement> & Record<`data-${string}`, string>
  /** The video element, for a caller that works with it (pauses the others, opens it full screen). */
  videoRef?: React.MutableRefObject<HTMLVideoElement | null>
  /** Upper left (the lab: hide or show again) and upper right (the lab: review it). Nothing in a character chat. */
  topLeft?: React.ReactNode
  topRight?: React.ReactNode
  /** In place of the sound button (a trial card: which one tile is heard). */
  volume?: React.ReactNode
  /** The volume slider turned a silent video up (on) or all the way down: by default it unmutes or mutes it. */
  onSound?: (on: boolean, el: HTMLVideoElement) => void
  /** Before a play or a pause the owner asked for. */
  onUserPlay?: (el: HTMLVideoElement) => void
  onUserPause?: (el: HTMLVideoElement) => void
  /** Full screen: the app's own view (Lightbox), which can be zoomed; its poster is this one. */
  onFullscreen?: (el: HTMLVideoElement) => void
  /** More on the video (an id, a tag), under the controls. */
  children?: React.ReactNode
}

/**
 * A video with the app's controls (VideoControls) laid over it. A click anywhere on the picture plays
 * or pauses it, a double click opens it full screen. Everything on it (the controls and the corners)
 * shows while the pointer moves over it and fades half a second after it stops or leaves (useIdleControls);
 * on a touch screen it also stays while the video is paused.
 */
export default function VideoPlayer({
  src,
  poster,
  className,
  autoPlay,
  muted,
  loop = true,
  preload = 'metadata',
  videoProps,
  videoRef,
  topLeft,
  topRight,
  volume,
  onSound,
  onUserPlay,
  onUserPause,
  onFullscreen,
  children
}: VideoPlayerProps): React.JSX.Element {
  const [el, setEl] = useState<HTMLVideoElement | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(false)
  const { shown: moved, touch, wake, hide } = useIdleControls(box)
  const { playing } = useVideoState(el)
  // on a touch screen a paused video keeps its controls: a finger has no hover to bring them back
  const shown = moved || (touch && !playing)

  // a narrow tile (a tall video in the lab's row) has no room for the time
  useEffect(() => {
    const b = box.current
    if (!b || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setNarrow(b.clientWidth < 190))
    ro.observe(b)
    return () => ro.disconnect()
  }, [])

  const full = (): void => {
    if (!el) return
    if (onFullscreen) onFullscreen(el)
    else openVideo(el, src, poster)
  }

  return (
    <div
      ref={box}
      className={`vp ${shown ? 'show' : ''} ${narrow ? 'narrow' : ''} ${className ?? ''}`}
      onPointerMove={wake}
      onPointerDown={wake}
      // a finger "leaves" each time it lifts: only a mouse that leaves hides them
      onPointerLeave={(e) => e.pointerType === 'mouse' && hide()}
    >
      <video
        {...videoProps}
        ref={(v) => {
          setEl(v)
          if (videoRef) videoRef.current = v
        }}
        src={src}
        poster={poster}
        autoPlay={autoPlay}
        muted={muted}
        loop={loop}
        playsInline
        preload={preload}
        onClick={(e) => {
          e.stopPropagation()
          togglePlay(e.currentTarget, onUserPlay, onUserPause)
        }}
        onDoubleClick={(e) => {
          e.stopPropagation()
          full()
        }}
      />
      {children}
      {topLeft && <div className="vp-corner left">{topLeft}</div>}
      {topRight && <div className="vp-corner right">{topRight}</div>}
      {el && <VideoControls el={el} volume={volume} onSound={onSound} onUserPlay={onUserPlay} onUserPause={onUserPause} fullscreen={{ onClick: full }} />}
    </div>
  )
}
