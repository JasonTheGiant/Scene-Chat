import { useRef, useState } from 'react'
import { AlertTriangle, ArrowRightToLine, AudioLines, ChevronsRight, Image as ImageIcon, Loader2, Play, Trash2, Video, X } from 'lucide-react'
import { hasHighQuality, videoLengthOf, videoProfileFor, type Chat, type SceneImage, type VideoQuality } from '../../../shared/types'
import { chatMedia, sel, videoBar } from '../lib'
import { useStore } from '../store'
import HqIcon from './HqIcon'
import { MediaBlank, useHidePrivate, veiled } from './PrivateSwitch'
import { openVideo } from './Lightbox'
import VideoPlayer from './VideoPlayer'

/**
 * One video of the chat plays at a time: the one that starts (a new video that arrives and plays by
 * itself, or one tapped) pauses every other, which would otherwise go on looping out of sight and slow
 * a phone down.
 */
function pauseOthers(e: React.SyntheticEvent<HTMLVideoElement>): void {
  for (const other of document.querySelectorAll<HTMLVideoElement>('video.scene-clip, .scene-clip video')) {
    if (other !== e.currentTarget && !other.paused) other.pause()
  }
}

/** Saved as moving pictures an <img> plays (an animated WebP or GIF), not as a video file. */
const playsAsImage = (file: string): boolean => /\.(webp|gif|png)$/i.test(file)

interface EndChoice {
  swipeId: string
  url: string
  label: string
  /** The picture's rating: it is blanked out in the menu while private content is hidden. */
  image: SceneImage
}

/**
 * The pictures a video of this one can end on: the last picture made for it (a turn sent as a
 * first-and-last video), the pictures of the message's other variants, and the next picture in the
 * conversation.
 */
function endChoices(chat: Chat | undefined, swipeId: string): EndChoice[] {
  if (!chat) return []
  const at = chat.messages.findIndex((m) => m.swipes.some((s) => s.id === swipeId))
  if (at < 0) return []
  const done = (image: SceneImage | undefined): image is SceneImage & { file: string } => !!image?.file && image.status === 'done'
  const out: EndChoice[] = []
  // sent as a first-and-last video: the last picture that was made for it (the variant's own id stands for it)
  const own = chat.messages[at].swipes.find((s) => s.id === swipeId)?.endImage
  if (done(own)) out.push({ swipeId, url: chatMedia(chat.id, own.file), label: 'Its last picture', image: own })
  chat.messages[at].swipes.forEach((s, i) => {
    if (s.id !== swipeId && done(s.image)) out.push({ swipeId: s.id, url: chatMedia(chat.id, s.image.file), label: `Variant ${i + 1}`, image: s.image })
  })
  for (const m of chat.messages.slice(at + 1)) {
    const s = sel(m)
    if (!done(s?.image)) continue
    out.push({ swipeId: s.id, url: chatMedia(chat.id, s.image.file), label: 'Next picture', image: s.image })
    break
  }
  return out
}

/**
 * The mark of a picture or a video made for a model that has no rules yet (SceneImage.unguided,
 * SceneVideo.unguided; rule isolation, docs/rule-isolation.md "A model with no rules yet"): a small
 * quiet chip, which on a tap says "no rules for this model" in a line and links to that model's rules.
 */
function UnguidedMark({ kind, blocks, workflow, besideHq }: { kind: 'picture' | 'video'; blocks?: string[]; workflow: string; besideHq?: boolean }): React.JSX.Element | null {
  const openRules = useStore((st) => st.openRules)
  const [open, setOpen] = useState(false)
  if (!blocks?.length) return null
  return (
    <>
      <button type="button" className={`unguided-chip ${besideHq ? 'beside-hq' : ''}`} aria-expanded={open} title="No rules for this model" onClick={() => setOpen(!open)}>
        no rules
      </button>
      {open && (
        <>
          <div className="regen-backdrop" onClick={() => setOpen(false)} />
          <div className="unguided-pop" role="dialog" aria-label="No rules for this model">
            <b>No rules for this model</b>
            <span>
              The {kind === 'picture' ? 'picture' : 'video'} prompt was written without rules for the {kind} model that made it: nothing is written for it yet ({blocks.length} of the texts its prompt reads). It may still be fine.
            </span>
            <button
              type="button"
              className="sv-link"
              onClick={() => {
                setOpen(false)
                openRules(`${kind}-workflow:${workflow}`)
              }}
            >
              This model's rules
            </button>
          </div>
        </>
      )}
    </>
  )
}

/**
 * A finished scene image and the video made from it: the picture, the camera button that sets it in
 * motion, the video once there is one, and the state of a video being made (a live frame of it while
 * it is sampled, when live preview is on). A video can be made longer: another part, continued from
 * its last frame and joined on. Which of picture and video is shown is this device's choice; it
 * starts on the video when there is one.
 *
 * With high quality on (Settings → Video) there are two cameras: the plain one makes a video of the
 * standard length, the one marked HQ one that is so many times as long. Both are there again once a
 * video exists, so making it again is also choosing how. A longer version is made the way the video was.
 *
 * With a sound workflow for videos set (Settings → Voice & sound) a finished video has a sound
 * button: new sound for it, made to the pictures it has, which stay as they are.
 */
export default function SceneMedia({ chatId, swipeId, image }: { chatId: string; swipeId: string; image: SceneImage & { file: string } }): React.JSX.Element {
  const run = useStore((st) => st.run)
  const set = useStore((st) => st.set)
  // On this device private content may be hidden: a picture or a video not rated public is blanked out, and the
  // frame of a video being sampled, which nothing has rated, is not shown at all.
  const hidePrivate = useHidePrivate()
  const preview = useStore((st) => (hidePrivate ? undefined : st.videoPreviews[swipeId]))
  const video = useStore((st) => st.settings?.video)
  // a sound workflow for videos is set: a finished video can be given sound, or other sound
  const canSound = useStore((st) => !!st.settings?.sound?.video?.workflow)
  const high = hasHighQuality(video)
  // a workflow for videos that end on a picture is set for this kind of picture, in that quality: offer the choice
  const endsIn = (quality: VideoQuality): boolean => !!video && (quality === 'standard' || high) && !!videoProfileFor(video, image.alternate, quality).endWorkflow
  const canEnd = endsIn('standard') || endsIn('high')
  // how long a new video will be: so many clip lengths of the model, in one render or in parts (Settings → Video)
  const lengthOf = (quality: VideoQuality): string => {
    if (!video) return ''
    const { seconds, parts } = videoLengthOf(video, image.alternate, quality)
    return `${seconds} s${parts > 1 ? `, in ${parts} parts` : ''}`
  }
  const length = lengthOf('standard')
  const [showStill, setShowStill] = useState(false)
  const [ends, setEnds] = useState<EndChoice[] | undefined>()
  // the quality of a video that ends on a picture, picked in its menu when both have a workflow for it
  const [endQuality, setEndQuality] = useState<VideoQuality>('standard')
  const endIn: VideoQuality = endsIn(endQuality) ? endQuality : endsIn('standard') ? 'standard' : 'high'
  // a video that arrives while this is on screen starts playing; one from earlier waits for a tap
  const watched = useRef(false)
  const player = useRef<HTMLVideoElement>(null)

  const v = image.video
  const still = chatMedia(chatId, image.file)
  const making = !!v && (v.status === 'queued' || v.status === 'running')
  // while a longer version is made, the video as it is stays
  const clip = v?.file ? chatMedia(chatId, v.file) : undefined
  if (making) watched.current = true
  // one bar over all of it: the prompts, every part, the join (and the picture before it, when the reply was sent with a video)
  const pct = v ? Math.round(videoBar(v) * 100) : 0
  const stillVeiled = veiled(image, hidePrivate)
  const clipVeiled = veiled(v, hidePrivate)

  // Asked for, and not yet queued: the server answers once the video is. With workflows for some videos set
  // (Settings → Video) it first has the director model say which one makes this video, which takes a moment.
  const [starting, setStarting] = useState(false)
  const busy = making || starting
  const make = (opts?: { endSwipeId?: string; extend?: boolean; sound?: boolean; quality?: VideoQuality }): void => {
    setShowStill(false)
    setEnds(undefined)
    setStarting(true)
    void run(window.api.video.make(chatId, swipeId, opts)).finally(() => setStarting(false))
  }
  // a video made in several parts in one go: which one is being written or sampled
  const part = making && v.making ? v.making : undefined
  const state = !making
    ? ''
    : v.status === 'queued'
      ? v.resounding
        ? `New sound for the video: writing what is to be heard · ${pct}%`
        : v.extending
          ? `Extending the video: queued · ${pct}%`
          : v.prompt
            ? `Video queued in ComfyUI · ${pct}%`
            : part
              ? `Writing the video prompts: part ${part.part} of ${part.of} · ${pct}%`
              : `Writing the video prompt · ${pct}%`
      : v.interpolating
        ? `${v.extending || part ? 'Joining the parts, drawing the frames in between' : 'Drawing the frames in between'} · ${pct}%`
        : v.joining
          ? `Joining the parts · ${pct}%`
          : v.sounding
            ? `Making the sound · ${pct}%`
            : v.extending
              ? `Extending the video ${pct}%`
              : part
                ? `Making the video: part ${part.part} of ${part.of} · ${pct}%`
                : `Making the video ${pct}%`

  return (
    <div className="scene-media">
      {clip && !showStill ? (
        clipVeiled ? (
          <MediaBlank rating={v!.rating} width={v!.width} height={v!.height} />
        ) : playsAsImage(v!.file!) ? (
          <img className="scene-clip" src={clip} alt="" draggable={false} onClick={() => set({ lightbox: clip })} />
        ) : (
          // the app's own player: its full screen is the app's view, which can be zoomed (the browser's cannot)
          <VideoPlayer
            key={clip}
            className="scene-clip"
            videoRef={player}
            src={clip}
            poster={stillVeiled ? undefined : still}
            autoPlay={watched.current}
            muted={watched.current}
            videoProps={{ onPlay: pauseOthers }}
            onFullscreen={(el) => openVideo(el, clip, stillVeiled ? undefined : still)}
          />
        )
      ) : making && preview && !clip ? (
        // the frame being sampled, at the shape of the picture it grows out of
        <img className="scene-preview" src={preview} alt="" draggable={false} style={{ aspectRatio: `${image.width} / ${image.height}` }} />
      ) : stillVeiled ? (
        <MediaBlank rating={image.rating} width={image.width} height={image.height} />
      ) : (
        <img src={still} alt="" onClick={() => set({ lightbox: still })} draggable={false} />
      )}

      <div className={`scene-media-tools ${making && clip ? 'lowered' : ''}`}>
        {clip && (
          <button className="icon-btn" title={showStill ? 'Show the video' : 'Show the picture'} onClick={() => setShowStill(!showStill)}>
            {showStill ? <Play size={15} /> : <ImageIcon size={15} />}
          </button>
        )}
        {!busy && (
          <button className="icon-btn" title={`${clip ? 'Make another video of this picture (replaces this one)' : 'See a video of this picture'}${length ? `: ${length}` : ''}`} onClick={() => make()}>
            <Video size={15} />
          </button>
        )}
        {!busy && high && (
          <button
            className="icon-btn"
            title={`${clip ? 'Make another video of this picture in high quality (replaces this one)' : 'See a video of this picture in high quality'}${lengthOf('high') ? `: ${lengthOf('high')}` : ''}. It takes much longer.`}
            aria-label="Video in high quality"
            onClick={() => make({ quality: 'high' })}
          >
            <HqIcon />
          </button>
        )}
        {!busy && canEnd && (
          <button
            className={`icon-btn ${ends ? 'on' : ''}`}
            title="A video that ends on another picture…"
            aria-haspopup="menu"
            aria-expanded={!!ends}
            onClick={() => setEnds(ends ? undefined : endChoices(useStore.getState().chat, swipeId))}
          >
            <ArrowRightToLine size={15} />
          </button>
        )}
        {clip && !busy && (
          <button
            className="icon-btn"
            title={`Extend the video: another part, continued from where it ends${v!.quality === 'high' ? ', in high quality like the video' : ''} (now ${Math.round(v!.frames / v!.fps)} s)`}
            onClick={() => make({ extend: true })}
          >
            <ChevronsRight size={15} />
          </button>
        )}
        {clip && !busy && canSound && !playsAsImage(v!.file!) && (
          <button
            className="icon-btn"
            title={v!.sound ? `New sound for this video (it was asked for: ${v!.sound.prompt})` : 'Give this video sound: made to the pictures it has, which stay as they are'}
            aria-label={v!.sound ? 'New sound for this video' : 'Give this video sound'}
            onClick={() => make({ sound: true })}
          >
            <AudioLines size={15} />
          </button>
        )}
        {clip && !busy && (
          <button className="icon-btn" title="Delete the video" onClick={() => void run(window.api.video.remove(chatId, swipeId))}>
            <Trash2 size={15} />
          </button>
        )}
      </div>

      {ends && (
        <>
          <div className="regen-backdrop" onClick={() => setEnds(undefined)} />
          <div className="scene-end-menu" role="menu">
            <b>End the video on…</b>
            {endsIn('standard') && endsIn('high') && (
              <div className="segmented quality-pick" role="group" aria-label="Quality">
                <button className={endIn === 'standard' ? 'active' : ''} onClick={() => setEndQuality('standard')}>
                  Standard
                </button>
                <button className={endIn === 'high' ? 'active' : ''} title="It takes much longer" onClick={() => setEndQuality('high')}>
                  High quality
                </button>
              </div>
            )}
            {ends.length ? (
              <div className="scene-end-choices">
                {ends.map((e) => (
                  <button key={e.swipeId} role="menuitem" title={`Make a video from this picture to ${e.label.toLowerCase()}`} onClick={() => make({ endSwipeId: e.swipeId, quality: endIn })}>
                    {veiled(e.image, hidePrivate) ? <MediaBlank rating={e.image.rating} small /> : <img src={e.url} alt="" draggable={false} />}
                    <small>{e.label}</small>
                  </button>
                ))}
              </div>
            ) : (
              <small>There is no picture to end on yet: it takes another variant of this message with a picture, or a later picture in the conversation.</small>
            )}
          </div>
        </>
      )}

      {starting && !making && (
        <div className="scene-media-making">
          <Loader2 size={14} className="spin" />
          <span>Starting the video…</span>
        </div>
      )}

      {making && (
        <div className="scene-media-making">
          <Loader2 size={14} className="spin" />
          <span>{state}</span>
          <button className="rendering-cancel" title={v.extending || v.resounding ? 'Cancel: the video stays as it is' : 'Cancel this video'} aria-label="Cancel" onClick={() => void run(window.api.video.cancel(chatId, swipeId))}>
            <X size={13} />
          </button>
          <div className="rendering-bar">
            <div style={{ width: `${pct}%` }} />
          </div>
        </div>
      )}

      {clip && !busy && v?.quality === 'high' && !showStill && (
        <span className="hq-chip" title="This video was made in high quality">
          HQ
        </span>
      )}

      {/* made for a model that has no rules yet (rule isolation, slice D): a small quiet mark, which says so on a tap */}
      {!busy && <UnguidedMark kind={clip && !showStill ? 'video' : 'picture'} blocks={clip && !showStill ? v?.unguided : image.unguided} workflow={clip && !showStill ? (v?.workflow ?? '') : (image.workflow ?? '')} besideHq={!!clip && v?.quality === 'high' && !showStill} />}

      {v?.error && (
        <div className="img-error">
          <AlertTriangle size={14} />
          <span>
            {v.status === 'error' ? 'Video: ' : ''}
            {v.error}
          </span>
        </div>
      )}
    </div>
  )
}
