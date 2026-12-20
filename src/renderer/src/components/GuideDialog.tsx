import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Clapperboard, Image as ImageIcon, Type, Video, X } from 'lucide-react'
import { cleanGuide, hasFirstLast, hasHighQuality, MAX_GUIDE_CHARS, videoLengthOf, type TurnGuide, type TurnKind, type VideoQuality, type VideoSettings } from '../../../shared/types'

const KIND: Record<TurnKind, { label: string; icon: React.JSX.Element }> = {
  text: { label: 'Text only', icon: <Type size={14} /> },
  image: { label: 'With a picture', icon: <ImageIcon size={14} /> },
  video: { label: 'With a video', icon: <Video size={14} /> }
}

/**
 * Direct: what you tell the makers of a turn before it is made, out of character. One box for the
 * reply (every kind of turn), and one for what is shown: the picture, or the video. A video can run
 * from a first picture to a last one instead ("First & last"): both pictures are made for the turn,
 * each with a box of its own, and a third says what happens between them.
 *
 * It opens from a send button while Direct is on, and again when a directed reply is regenerated,
 * filled in with what was typed for that reply. The kind of turn is fixed: it is the button that was
 * pressed, or the way the reply was sent.
 */
export default function GuideDialog({
  kind,
  name,
  initial,
  again,
  video,
  quality: madeIn,
  onSend,
  onCancel
}: {
  kind: TurnKind
  /** The character, as the chat calls them. */
  name: string
  /** What was typed for the reply this is a new variant of. */
  initial?: TurnGuide
  /** A new variant of a reply: of everything, or of its text only (the picture and its direction stay). */
  again?: 'all' | 'text'
  video?: VideoSettings
  /** again: the quality the reply's video was made in, which the new variant keeps. */
  quality?: VideoQuality
  /** guide: undefined when every box was left empty. quality: picked here for a new turn with a video. */
  onSend: (guide: TurnGuide | undefined, quality?: VideoQuality) => void
  onCancel: () => void
}): React.JSX.Element {
  const [reply, setReply] = useState(initial?.reply ?? '')
  const [shot, setShot] = useState(initial?.shot ?? '')
  const [first, setFirst] = useState(initial?.first ?? '')
  const [last, setLast] = useState(initial?.last ?? '')
  const [firstLast, setFirstLast] = useState(!!initial?.firstLast)
  const [quality, setQuality] = useState<VideoQuality>(madeIn ?? 'standard')
  const textOnly = again === 'text'
  const isVideo = kind === 'video' && !textOnly
  // the choice of quality belongs to a new turn; a variant is made the way its reply was
  const pickQuality = isVideo && !again && hasHighQuality(video)
  const canFirstLast = hasFirstLast(video)
  const fl = isVideo && firstLast && canFirstLast
  const seconds = (q: VideoQuality): string => {
    if (!video) return ''
    return `${videoLengthOf(video, undefined, q, undefined, fl).seconds} s`
  }

  const send = (): void => {
    // new text only: the picture stays, and so does what was directed of it
    const guide = cleanGuide(textOnly ? { ...initial, reply } : { reply, shot, firstLast: fl, first, last }, kind)
    onSend(guide, pickQuality ? quality : undefined)
  }
  const keys = (e: React.KeyboardEvent): void => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      send()
    }
    if (e.key === 'Escape') onCancel()
  }
  const box = (value: string, set: (v: string) => void, rows: number, placeholder: string, autoFocus = false): React.JSX.Element => (
    <textarea className="input" rows={rows} autoFocus={autoFocus} maxLength={MAX_GUIDE_CHARS} value={value} placeholder={placeholder} onChange={(e) => set(e.target.value)} />
  )

  return createPortal(
    <div className="choice-backdrop">
      <div className="choice generate guide" role="dialog" aria-modal="true" aria-label="Direct this turn" onKeyDown={keys}>
        <div className="row gap-sm">
          <Clapperboard size={18} />
          <h3 className="spacer">{again ? 'Direct the new variant' : 'Direct this turn'}</h3>
          <span className="guide-kind" title={again ? 'A new variant is made the way the reply was sent' : undefined}>
            {KIND[kind].icon} {textOnly ? 'New text only' : KIND[kind].label}
          </span>
          <button className="icon-btn ghost" aria-label="Close" onClick={onCancel}>
            <X size={16} />
          </button>
        </div>
        <p className="muted small">
          Out of character: instructions to the writer and the director, never part of the story. A box left empty is theirs to decide.
          {textOnly && ' The picture stays as it is, so only the reply can be directed here.'}
        </p>

        <label className="field">
          <span>
            The reply <em className="hint">— what {name} does and says</em>
          </span>
          {box(reply, setReply, 3, 'e.g. She hesitates, then admits she read the letter. Keep it short.', true)}
        </label>

        {kind === 'image' && !textOnly && (
          <label className="field">
            <span>
              The picture <em className="hint">— the moment it shows, and how: framing, angle, who is in it</em>
            </span>
            {box(shot, setShot, 3, 'e.g. Close on her hands holding the letter, seen over her shoulder.')}
          </label>
        )}

        {isVideo && (
          <label className={`check guide-fl ${canFirstLast ? '' : 'off'}`}>
            <input type="checkbox" role="switch" checked={fl} disabled={!canFirstLast} onChange={(e) => setFirstLast(e.target.checked)} />
            <span>
              <b>First &amp; last</b>{' '}
              <em className="hint">
                {canFirstLast
                  ? '— two pictures are made, and the video runs from the first to the last'
                  : '— needs a video workflow that takes an end picture (Settings → Video, “When you pick a picture to end on”)'}
              </em>
            </span>
          </label>
        )}
        {isVideo && fl && (
          <>
            <label className="field">
              <span>
                First picture <em className="hint">— what the video opens on</em>
              </span>
              {box(first, setFirst, 2, 'e.g. She stands at the window with her back to the room, the letter in her hand.')}
            </label>
            <label className="field">
              <span>
                Last picture <em className="hint">— what it ends on</em>
              </span>
              {box(last, setLast, 2, 'e.g. She has turned to face the room, the letter held out.')}
            </label>
          </>
        )}
        {isVideo && (
          <label className="field">
            <span>
              {fl ? 'Between them' : 'The video'} <em className="hint">{fl ? '— what happens from the first picture to the last' : '— what happens in it, and how it is filmed'}</em>
            </span>
            {box(shot, setShot, 3, fl ? 'e.g. She turns slowly, looks up and holds the letter out.' : 'e.g. She folds the letter, tucks it into her coat and turns to the window. One slow push in.')}
          </label>
        )}

        {pickQuality && (
          <div className="segmented quality-pick" role="group" aria-label="Quality of the video">
            <button className={quality === 'standard' ? 'active' : ''} onClick={() => setQuality('standard')}>
              Standard · {seconds('standard')}
            </button>
            <button className={quality === 'high' ? 'active' : ''} title="It takes much longer" onClick={() => setQuality('high')}>
              High quality · {seconds('high')}
            </button>
          </div>
        )}

        <div className="choice-buttons">
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn primary" title="Ctrl+Enter" onClick={send}>
            {again ? 'Regenerate' : 'Send'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
