import { useState } from 'react'
import { Clapperboard, Image as ImageIcon, Type, Video } from 'lucide-react'
import { hasHighQuality, turnKindOf, videoLengthOf, type Swipe, type TurnKind, type VideoQuality, type VideoSettings } from '../../../shared/types'

/**
 * What the checklist asks for. A turn: a new variant of the reply, made by the writer (and the director,
 * unless the picture stays: mode 'text'), sent as kind. Media: the picture, the video or both made again
 * in place, the reply left as it is.
 */
export type RegenPlan =
  | { action: 'turn'; mode: 'all' | 'text'; kind: TurnKind; quality?: VideoQuality }
  | { action: 'media'; image: boolean; video: boolean; quality?: VideoQuality }

/**
 * The regenerate popup of a reply: a checklist of what to make again (the reply, the picture, the
 * video), ticked the way the reply was sent, and for a video its quality (as the send button offers it). What is left unticked stays,
 * except a video: a reply made again without one is a picture turn (or a text turn) from then on.
 */
export default function RegenMenu({
  s,
  video,
  onGo,
  onClose
}: {
  s: Swipe
  /** Settings → Video: there is a video to offer only with a workflow for one. */
  video?: VideoSettings
  /** direct: the direction dialog opens first. */
  onGo: (plan: RegenPlan, direct: boolean) => void
  onClose: () => void
}): React.JSX.Element {
  const was = turnKindOf(s)
  const canVideo = !!(video?.workflow || Object.values(video?.byAlternate ?? {}).some((p) => p.workflow))
  const [text, setText] = useState(true)
  const [image, setImage] = useState(was !== 'text')
  const [vid, setVid] = useState(was === 'video' && canVideo)

  // Standard or high quality, as on the send button: the reply's own to start with; each is as long as its profile says
  const canHigh = hasHighQuality(video)
  const [quality, setQuality] = useState<VideoQuality>(canHigh && (s.videoQuality === 'high' || s.image?.video?.quality === 'high') ? 'high' : 'standard')
  const secs = (q: VideoQuality): string => {
    if (!video) return ''
    return `${videoLengthOf(video, undefined, q).seconds} s`
  }
  const length = video ? `${secs(quality)} ${quality === 'high' ? 'high quality ' : ''}` : ''

  const hasPicture = !!s.image?.file && s.image.status === 'done'
  const hasPrompt = !!(s.image?.prompt || s.director?.image.prompt || s.director?.image.brief)
  // new text alone keeps the picture there is: it needs the direction it was made from
  const keepsPicture = hasPicture && !!s.director

  // what the ticks come to, and why there is nothing to do when they come to nothing
  let plan: RegenPlan | undefined
  let what = ''
  let blocked = ''
  if (!text && !image && !vid) blocked = 'Tick what to make again.'
  else if (!text) {
    if (image && !hasPrompt) blocked = 'This reply has no picture prompt to render again.'
    else if (!image && !hasPicture) blocked = 'There is no finished picture here to make a video of.'
    else {
      plan = { action: 'media', image, video: vid, quality: vid ? quality : undefined }
      what = image
        ? vid
          ? `A new picture and a ${length}video of it, in place. The reply stays.`
          : `A new picture, in place. The reply stays${was === 'video' ? '; the video goes with the old picture' : ''}.`
        : `A new ${length}video of this picture, in place. The reply and the picture stay.`
    }
  } else if (image) {
    plan = { action: 'turn', mode: 'all', kind: vid ? 'video' : 'image', quality: vid ? quality : undefined }
    what = vid ? `New variant: new reply, opening picture and a ${length}video.` : `New variant: new reply and picture${was === 'video' ? ', no video' : ''}.`
  } else if (vid) {
    if (!keepsPicture) blocked = 'A video needs a picture: tick Picture as well.'
    else {
      plan = { action: 'turn', mode: 'text', kind: 'video', quality }
      what = `New variant: new reply; the picture stays, and a new ${length}video is made of it.`
    }
  } else if (keepsPicture) {
    plan = { action: 'turn', mode: 'text', kind: 'image' }
    what = `New variant: new reply; the picture stays${was === 'video' ? ', without a video' : ''}.`
  } else {
    plan = { action: 'turn', mode: 'all', kind: 'text' }
    what = was === 'text' ? 'New variant: new reply; the scene is brought up to date, no picture.' : 'New variant: new reply, no picture.'
  }
  // a direction is for the makers of a reply: there is none to give when only the picture or the video is made again
  const canDirect = plan?.action === 'turn'

  const row = (on: boolean, set: (v: boolean) => void, icon: React.JSX.Element, label: string, hint: string, disabled = false): React.JSX.Element => (
    <label className={`regen-check ${disabled ? 'off' : ''}`}>
      <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => set(e.target.checked)} />
      {icon}
      <span>
        <b>{label}</b>
        <small>{hint}</small>
      </span>
    </label>
  )

  return (
    <>
      <div className="regen-backdrop over" onClick={onClose} />
      <div className="regen-menu regen-list" role="dialog" aria-label="Regenerate">
        <div className="regen-title">Make again</div>
        {row(text, setText, <Type size={15} />, 'Reply', 'The text, written again')}
        {row(image, setImage, <ImageIcon size={15} />, 'Picture', was === 'text' ? 'This reply has none: one is made' : 'A new picture')}
        {canVideo && row(vid, setVid, <Video size={15} />, 'Video', was === 'video' ? 'Unticked, the reply has no video' : 'A video of the picture')}
        {canVideo && vid && canHigh && (
          <div className="segmented regen-length" role="group" aria-label="Quality of the video">
            <button className={quality === 'standard' ? 'active' : ''} onClick={() => setQuality('standard')}>
              Standard · {secs('standard')}
            </button>
            <button className={quality === 'high' ? 'active' : ''} title="It takes much longer" onClick={() => setQuality('high')}>
              High quality · {secs('high')}
            </button>
          </div>
        )}
        <div className={`regen-what ${blocked ? 'blocked' : ''}`}>
          {blocked || what}
          {!blocked && canDirect && s.guide ? ' Your direction for this reply is used again; Direct… to change it.' : ''}
        </div>
        <div className="regen-buttons">
          {canDirect && (
            <button className="btn small" disabled={!plan} title="Say what you want of the new variant first" onClick={() => plan && onGo(plan, true)}>
              <Clapperboard size={13} /> Direct…
            </button>
          )}
          <button className="btn small primary" disabled={!plan} onClick={() => plan && onGo(plan, false)}>
            Regenerate
          </button>
        </div>
      </div>
    </>
  )
}
