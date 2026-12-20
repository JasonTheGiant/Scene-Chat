import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Eye, EyeOff, X } from 'lucide-react'
import { LAB_RATINGS, LAB_VERDICT_MEANING, type LabImage, type LabRating, type LabVerdict } from '../../../shared/lab'
import { AuthRequired } from '../api'
import { errorText } from '../lib'
import { useStore } from '../store'
import { Blank, isLabAudio, isLabVideo, labImageUrl, LabMedia, showable, useHidePrivate, veilOf, VerdictMark, VERDICTS } from './LabText'
import RenderingImage from './RenderingImage'

interface Props {
  sessionId: string
  images: Record<string, LabImage>
  imageId: string
  /** The image is still rendering: its live preview and how far it is. */
  live?: { preview?: string; fraction?: number }
  onPick: (id: string) => void
  onSaved: (image: LabImage) => void
  onHide: (id: string, hidden: boolean) => void
  /** The owner's own tag for the image; null takes it away. */
  onRate: (id: string, rating: LabRating | null) => void
  onClose: () => void
}

/**
 * The owner's review of one image: a verdict and a note. It is staged in the queued message; the orchestrator reads it once the owner sends that,
 * and gets it again whenever it looks at the image, so its own judgment does not stand alone. An
 * image can be reviewed while it still renders (it has its number from the start), and it can be
 * hidden: blanked out in dark red on the owner's screens, with the orchestrator none the wiser.
 * Its tag (public, private) is set here too; a picture that is not tagged public is blanked out in grey while
 * private content is hidden on this device.
 */
export default function LabReview({ sessionId, images, imageId, live, onPick, onSaved, onHide, onRate, onClose }: Props): React.JSX.Element {
  const { lightbox, set, setUi, toast } = useStore()
  const hidePrivate = useHidePrivate()
  const image = images[imageId]
  const saved = image?.review
  const [note, setNote] = useState(saved?.note ?? '')
  const [busy, setBusy] = useState(false)
  /** The note as last seen from the server, to tell an edit in progress from a review that changed elsewhere. */
  const base = useRef(saved?.note ?? '')
  const strip = useRef<HTMLDivElement>(null)

  // another image, or the review changed on another device: show that, unless a note is being written
  const seen = useRef(imageId)
  useEffect(() => {
    const next = saved?.note ?? ''
    if (seen.current !== imageId || note === base.current) setNote(next)
    seen.current = imageId
    base.current = next
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imageId, saved?.note, saved?.at])

  useEffect(() => {
    strip.current?.querySelector('.picked')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [imageId])

  // the order they were made in: the session keeps them in that order (each kind has its own numbers)
  const ids = Object.keys(images)
  const at = ids.indexOf(imageId)
  // full size steps through the pictures there are to show: finished, and not blanked out
  const shown = ids.filter((id) => showable(images[id], hidePrivate) && !isLabVideo(images[id]) && !isLabAudio(images[id]))
  const urls = shown.map((id) => labImageUrl(sessionId, images[id]))

  // stepping through the images at full size: the pane follows, so it is on the image you stop at
  useEffect(() => {
    const open = lightbox ? shown[urls.indexOf(lightbox)] : undefined
    if (open && open !== imageId) onPick(open)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lightbox])
  const dirty = note.trim() !== (saved?.note ?? '')

  const save = async (verdict: LabVerdict | undefined): Promise<void> => {
    setBusy(true)
    try {
      onSaved(await window.api.lab.review(sessionId, imageId, { verdict, note }))
    } catch (e) {
      if (!(e instanceof AuthRequired)) toast(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  if (!image)
    return (
      <aside className="lab-review">
        <header className="lab-review-head">
          <strong>Your review</strong>
          <span className="lab-review-count" />
          <button className="icon-btn ghost" title="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <div className="side-empty">That image is not in this session: its render ended without a picture.</div>
      </aside>
    )

  const url = labImageUrl(sessionId, image)
  const veil = veilOf(image, hidePrivate)
  const ratio = { aspectRatio: `${image.width ?? 3} / ${image.height ?? 4}` }
  const hint = dirty
    ? 'Note not saved yet'
    : image.state === 'rendering'
      ? 'Still rendering. Your review stays with this image number: the lab gets it with the finished render.'
      : image.state === 'unfinished'
        ? 'This render ended without a picture. Your review of it is kept, and the lab is told.'
        : saved
          ? 'Saved, and staged in your message at the foot of the chat: the lab gets it when you send that message.'
          : 'Your review is staged in your message at the foot of the chat: review as many as you like, then send them together.'
  return (
    <aside className="lab-review">
      <header className="lab-review-head">
        <strong>Your review</strong>
        <code>{imageId}</code>
        <span className="lab-review-count muted">
          {at + 1} of {ids.length}
        </span>
        <button
          className={`icon-btn ghost lab-hide-btn ${image.hidden ? 'on' : ''}`}
          title={image.hidden ? 'Show this image again' : 'Hide this image, whatever its tag: blanked out on your screen only. The lab still sees it.'}
          aria-pressed={!!image.hidden}
          onClick={() => onHide(imageId, !image.hidden)}
        >
          {image.hidden ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
        <button className="icon-btn ghost" title="Previous image" disabled={at <= 0} onClick={() => onPick(ids[at - 1])}>
          <ChevronLeft size={16} />
        </button>
        <button className="icon-btn ghost" title="Next image" disabled={at >= ids.length - 1} onClick={() => onPick(ids[at + 1])}>
          <ChevronRight size={16} />
        </button>
        <button className="icon-btn ghost" title="Close" onClick={onClose}>
          <X size={16} />
        </button>
      </header>
      <div className="lab-review-scroll">
        <div className="lab-review-hero">
          {veil === 'hidden' ? (
            <div className="lab-review-blank hidden" style={ratio}>
              <EyeOff size={22} />
              <span>Hidden on your screen. The lab still sees it.</span>
              <button className="btn small" onClick={() => onHide(imageId, false)}>
                Show
              </button>
            </div>
          ) : veil === 'private' ? (
            <div className="lab-review-blank" style={ratio}>
              <EyeOff size={22} />
              <span>{image.rating ? 'Tagged private' : 'Not tagged yet'}, and private content is hidden on this device.</span>
              <button className="btn small" onClick={() => setUi({ hidePrivate: false })}>
                Show private content
              </button>
            </div>
          ) : image.state === 'rendering' ? (
            <RenderingImage preview={live?.preview} progress={live?.fraction} queued={live?.fraction === undefined} width={image.width ?? 3} height={image.height ?? 4} />
          ) : image.state === 'unfinished' ? (
            <div className="lab-review-blank" style={ratio}>
              <span>This render was stopped or failed before it finished.</span>
            </div>
          ) : (
            <LabMedia sessionId={sessionId} image={image} player onOpen={() => set({ lightbox: url, lightboxSet: urls })} />
          )}
        </div>
        <div className="lab-review-body">
          {image.label && <div className="lab-review-label">{image.label}</div>}
          {!isLabAudio(image) && image.state !== 'unfinished' && (
            <div className="lab-rating-row">
              <div className="segmented" role="radiogroup" aria-label="Tag">
                {LAB_RATINGS.map((r) => {
                  const mine = image.rating === r && image.ratedBy === 'owner'
                  return (
                    <button
                      key={r}
                      role="radio"
                      aria-checked={image.rating === r}
                      className={image.rating === r ? `active ${r}` : ''}
                      title={mine ? 'Click again to take your tag back' : r === 'public' ? 'Anyone may see it: it stays on screen while private content is hidden' : 'What you count as private: blanked out while private content is hidden'}
                      onClick={() => onRate(imageId, mine ? null : r)}
                    >
                      {r[0].toUpperCase() + r.slice(1)}
                    </button>
                  )
                })}
              </div>
              <span className="muted small">{!image.rating ? 'No tag yet: it counts as private' : image.ratedBy === 'owner' ? 'Tagged by you: the lab leaves it' : 'Tagged by the lab'}</span>
            </div>
          )}
          <div className="lab-verdicts">
            {VERDICTS.map(({ id, label, Icon }) => (
              <button
                key={id}
                className={`lab-verdict ${id} ${saved?.verdict === id ? 'active' : ''}`}
                title={saved?.verdict === id ? 'Click again to take the verdict back' : undefined}
                aria-pressed={saved?.verdict === id}
                disabled={busy}
                onClick={() => void save(saved?.verdict === id ? undefined : id)}
              >
                <Icon size={15} />
                <span>
                  <strong>{label}</strong>
                  <small>{LAB_VERDICT_MEANING[id]}</small>
                </span>
              </button>
            ))}
          </div>
          <textarea
            className="input lab-review-note"
            rows={5}
            placeholder="What is right or wrong with it? For example: everything is there, but the arrangement is off because…"
            value={note}
            maxLength={2000}
            onChange={(e) => setNote(e.target.value)}
            // moving on to another image keeps what was written
            onBlur={() => dirty && void save(saved?.verdict)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && dirty) void save(saved?.verdict)
            }}
          />
          <div className="lab-review-actions">
            <span className="muted small">{hint}</span>
            <button className="btn primary small" disabled={!dirty || busy} onClick={() => void save(saved?.verdict)}>
              Save note
            </button>
          </div>
        </div>
      </div>
      <div className="lab-review-strip" ref={strip}>
        {ids.map((id) => (
          <button key={id} className={`lab-strip-item ${id === imageId ? 'picked' : ''}`} title={`${id}${images[id].label ? ` · ${images[id].label}` : ''}`} onClick={() => onPick(id)}>
            {showable(images[id], hidePrivate) ? <LabMedia sessionId={sessionId} image={images[id]} /> : <Blank image={images[id]} size={13} square />}
            <VerdictMark image={images[id]} size={10} />
          </button>
        ))}
      </div>
    </aside>
  )
}
