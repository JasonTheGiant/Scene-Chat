import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { chatImages, chatMedia } from '../lib'
import { useStore } from '../store'
import { useZoomPan } from '../useZoomPan'
import { useHidePrivate, veiled } from './PrivateSwitch'
import { IDLE_MS, togglePlay, VideoControls } from './VideoPlayer'

/** A video file, as opposed to a picture (an animated WebP or GIF is a picture here). */
export const isVideoUrl = (url: string): boolean => /\.(mp4|webm|mov|m4v)(?:[?#]|$)/i.test(url)

/** The video in the chat a full-screen video was opened from: it is paused meanwhile and takes the place it was left at. */
let openedFrom: { el: HTMLVideoElement; poster?: string; muted: boolean } | undefined

/**
 * Opens a video of the page in the full-size view, at the moment it is at. The view goes full screen
 * where the browser lets a page do that (not on an iPhone), and can be zoomed with two fingers, which
 * a browser's own full-screen player cannot.
 */
export function openVideo(el: HTMLVideoElement, url: string, poster?: string): void {
  openedFrom = { el, poster, muted: el.muted }
  const at = el.currentTime
  el.pause()
  // tried here, in the tap itself, since a browser only allows full screen on the user's doing
  if (document.fullscreenElement == null && document.documentElement.requestFullscreen) {
    void document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => undefined)
  }
  useStore.getState().set({ lightbox: at > 0.05 ? `${url}#t=${at.toFixed(2)}` : url, lightboxSet: undefined })
}

/**
 * A picture or a video at full size. When a picture belongs to a sequence (the pictures of the open
 * chat, the images of a lab session) the arrows, the arrow keys and a sideways swipe step through it.
 * Stepping replaces the picture in the address, so Back still closes the view in one go.
 *
 * Both can be zoomed: two fingers, a double tap, the mouse wheel; while zoomed, a drag moves it, and
 * the swipe and the tap that closes the view are off.
 */
export default function Lightbox(): React.JSX.Element | null {
  const { lightbox, lightboxSet, chat, labOpen, set } = useStore()
  const hidePrivate = useHidePrivate()
  const stage = useRef<HTMLDivElement>(null)
  const media = useRef<HTMLDivElement>(null)
  const video = !!lightbox && isVideoUrl(lightbox)
  const [controls, setControls] = useState(true)
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null)
  // with a mouse, a video's controls show while it moves and fade half a second after it stops or
  // leaves (as on every player, VideoPlayer.tsx), and a click plays or pauses; a tap shows or hides them
  const pointer = useRef('mouse')
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const hideSoon = (): void => {
    clearTimeout(idle.current)
    const check = (): void => {
      if (stage.current?.querySelector('.lightbox-video-bar:hover, .lightbox-close:hover, .vp-volume.dragging, .vp-volume.open')) idle.current = setTimeout(check, IDLE_MS)
      else setControls(false)
    }
    idle.current = setTimeout(check, IDLE_MS)
  }
  useEffect(() => () => clearTimeout(idle.current), [])

  // the sequence the opener named, or else the open chat's pictures in the order of the conversation
  // (without the ones blanked out while private content is hidden on this device)
  const sequence = useMemo(() => {
    if (!lightbox || video) return []
    if (lightboxSet?.includes(lightbox)) return lightboxSet
    const inChat = chat && !labOpen ? chatImages(chat).flatMap((e) => (e.image.file && !veiled(e.image, hidePrivate) ? [chatMedia(chat.id, e.image.file)] : [])) : []
    return inChat.includes(lightbox) ? inChat : []
  }, [lightbox, lightboxSet, chat, labOpen, video, hidePrivate])

  const at = lightbox ? sequence.indexOf(lightbox) : -1
  const prev = at > 0 ? sequence[at - 1] : undefined
  const next = at >= 0 && at < sequence.length - 1 ? sequence[at + 1] : undefined

  const { zoomed } = useZoomPan(stage, media, lightbox, {
    onTap: (onMedia) => {
      // a video's view stays until it is closed: a tap shows or hides its controls
      if (video && pointer.current === 'mouse' && videoEl) togglePlay(videoEl)
      else if (video) setControls((c) => !c)
      else if (!onMedia || !zoomedNow.current) set({ lightbox: undefined })
    },
    onSwipe: (dir) => {
      const to = dir < 0 ? prev : next
      if (to) set({ lightbox: to })
    }
  })
  const zoomedNow = useRef(zoomed)
  zoomedNow.current = zoomed

  useEffect(() => {
    if (!lightbox) return
    const onKey = (e: KeyboardEvent): void => {
      const to = e.key === 'ArrowLeft' ? prev : e.key === 'ArrowRight' ? next : undefined
      if (!to) return
      e.preventDefault()
      set({ lightbox: to })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightbox, prev, next, set])

  // the neighbours are fetched ahead, so a step shows at once
  useEffect(() => {
    for (const url of [prev, next]) if (url) new Image().src = url
  }, [prev, next])

  // leaving the browser's full screen (the back gesture, the system's own way out) closes a video's view, as with a player's own;
  // closing the view leaves full screen
  useEffect(() => {
    if (!video) return
    const onChange = (): void => {
      if (!document.fullscreenElement) useStore.getState().set({ lightbox: undefined })
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined)
    }
  }, [video])

  useEffect(() => {
    setControls(true)
    if (video && window.matchMedia('(hover: hover)').matches) hideSoon()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lightbox])

  if (!lightbox) return null
  const step = (to: string | undefined) => (e: React.MouseEvent) => {
    e.stopPropagation()
    if (to) set({ lightbox: to })
  }
  const stepped = sequence.length > 1
  return (
    <div
      ref={stage}
      className={`lightbox ${stepped ? 'stepped' : ''} ${zoomed ? 'zoomed' : ''} ${video ? 'video' : ''} ${video && !controls ? 'bare' : ''}`}
      onPointerDown={(e) => (pointer.current = e.pointerType)}
      onPointerMove={(e) => {
        if (!video || e.pointerType !== 'mouse') return
        pointer.current = 'mouse'
        setControls(true)
        hideSoon()
      }}
      onPointerLeave={(e) => {
        if (!video || e.pointerType !== 'mouse' || stage.current?.querySelector('.vp-volume.dragging')) return
        clearTimeout(idle.current)
        setControls(false)
      }}
    >
      {/* the frame is the size of the picture, so the arrows sit at its outside edges, not the screen's */}
      <div className="lightbox-frame">
        <div ref={media} className="lightbox-media">
          {video ? <ViewerVideo key={lightbox} url={lightbox} onElement={setVideoEl} /> : <img src={lightbox} alt="" draggable={false} />}
        </div>
        {stepped && !zoomed && (
          <>
            <button className="icon-btn lightbox-step prev" aria-label="Previous image" title="Previous (←)" disabled={!prev} onClick={step(prev)}>
              <ChevronLeft size={26} />
            </button>
            <button className="icon-btn lightbox-step next" aria-label="Next image" title="Next (→)" disabled={!next} onClick={step(next)}>
              <ChevronRight size={26} />
            </button>
          </>
        )}
      </div>
      <button className="icon-btn lightbox-close" aria-label="Close" onClick={() => set({ lightbox: undefined })}>
        <X size={20} />
      </button>
      {stepped && !zoomed && (
        <div className="lightbox-count">
          {at + 1} / {sequence.length}
        </div>
      )}
      {video && videoEl && (
        // kept outside the zoomed video, so it stays the same size: the same controls as every player of the app
        <div className="lightbox-video-bar zoom-ignore">
          <VideoControls el={videoEl} fullscreen={{ leave: true, onClick: () => set({ lightbox: undefined }) }} />
        </div>
      )}
    </div>
  )
}

/**
 * The video of the view. It starts where the one in the chat was, with its sound on or off as there. A
 * video wider than it is tall turns the phone sideways while the view is full screen, as a player does.
 */
function ViewerVideo({ url, onElement }: { url: string; onElement: (el: HTMLVideoElement | null) => void }): React.JSX.Element {
  const from = openedFrom
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const v = ref.current
    onElement(v)
    let turned = false
    const turn = (): void => {
      if (!v || v.videoWidth <= v.videoHeight || !document.fullscreenElement) return
      const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }
      turned = true
      void o.lock?.('landscape').catch(() => (turned = false))
    }
    v?.addEventListener('loadedmetadata', turn)
    return () => {
      v?.removeEventListener('loadedmetadata', turn)
      onElement(null)
      if (turned) screen.orientation.unlock?.()
      // back in the chat at the moment the view was left, paused
      if (from?.el.isConnected && v) from.el.currentTime = v.currentTime
    }
  }, [from, onElement])
  return <video ref={ref} src={url} poster={from?.poster} autoPlay loop playsInline muted={from?.muted ?? false} />
}
