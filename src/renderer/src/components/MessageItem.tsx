import { memo, useState } from 'react'
import {
  AlertTriangle,
  Brain,
  ChevronLeft,
  ChevronRight,
  FastForward,
  GitBranch,
  Image as ImageIcon,
  Loader2,
  Sparkles,
  Pencil,
  RefreshCw,
  Trash2,
  Volume2,
  VolumeX,
  Workflow
} from 'lucide-react'
import { CAMERA_STILL, turnKindOf, type Character, type Message, type SceneImage, type TurnGuide } from '../../../shared/types'
import { useStore } from '../store'
import { busy, chatMedia, personaAvatarUrl, pictureBar } from '../lib'
import { personaFor } from '../../../shared/persona'
import Avatar from './Avatar'
import RichText from './RichText'
import { chatNameOf } from '../../../shared/names'
import RenderingImage from './RenderingImage'
import SceneMedia from './SceneMedia'
import { MediaBlank, useHidePrivate, veiled } from './PrivateSwitch'
import ChoiceDialog from './ChoiceDialog'
import DirectorLive from './DirectorLive'
import GuideDialog from './GuideDialog'
import RegenMenu, { type RegenPlan } from './RegenMenu'
import TurnFlow from './TurnFlow'

/** The texts of a direction, each under what it was for, as the notes of a reply list them. */
function guideEntries(guide: TurnGuide, video: boolean): [string, string][] {
  const fl = video && !!guide.firstLast
  const all: [string, string | undefined][] = [
    ['the reply', guide.reply],
    ['the first picture', fl ? guide.first : undefined],
    ['the last picture', fl ? guide.last : undefined],
    [fl ? 'between them' : video ? 'the video' : 'the picture', guide.shot]
  ]
  return all.filter((e): e is [string, string] => !!e[1])
}

/**
 * Memoized, and subscribed only to what this one message shows: while a reply streams in (a store
 * update every few dozen milliseconds) the rest of a long chat does not re-render.
 */
export default memo(function MessageItem({
  message,
  isFirst,
  isLast,
  char
}: {
  message: Message
  isFirst: boolean
  isLast: boolean
  char?: Character
}): React.JSX.Element {
  const s = message.swipes[message.sel] ?? message.swipes[0]
  const chatId = useStore((st) => st.chat?.id)
  const settings = useStore((st) => st.settings)
  const showDirector = useStore((st) => st.ui.showDirector)
  const streamed = useStore((st) => st.streaming[s.id])
  // the frame being sampled has no rating yet: not shown while private content is hidden, only how far the render is
  const hidePrivate = useHidePrivate()
  const preview = useStore((st) => (hidePrivate ? undefined : st.previews[s.id]))
  const playing = useStore((st) => (st.playing?.swipeId === s.id ? st.playing : undefined))
  const run = useStore((st) => st.run)
  const play = useStore((st) => st.play)
  const forkChat = useStore((st) => st.forkChat)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [regenOpen, setRegenOpen] = useState(false)
  /** A new variant is being directed: what the checklist asked for. */
  const [directing, setDirecting] = useState<Extract<RegenPlan, { action: 'turn' }> | undefined>()
  const set = useStore((st) => st.set)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [showNotes, setShowNotes] = useState(false)
  /** The chart of how this turn was made is open (TurnFlow). */
  const [flowOpen, setFlowOpen] = useState(false)
  // the director at work, opened from the "directing" label; it stays open for the turns that follow
  const showLive = useStore((st) => st.ui.showDirecting)
  const setUi = useStore((st) => st.setUi)
  const setShowLive = (on: boolean): void => setUi({ showDirecting: on })
  if (!chatId || !settings) return <></>
  const chat = { id: chatId }
  const ui = { showDirector }

  const isUser = message.role === 'user'
  const text = s.status === 'writing' ? (streamed ?? s.content) : s.content
  const isBusy = busy(s)
  const isPlaying = !!playing
  // the user's persona with this character (their own fields, the default persona for the rest)
  const name = isUser ? personaFor(char, settings.persona).name || 'You' : chatNameOf(char) || 'Character'
  const notesOpen = !isUser && (showNotes || ui.showDirector) && s.director

  const startEdit = (): void => {
    setDraft(s.content)
    setEditing(true)
  }
  const saveEdit = async (): Promise<void> => {
    setEditing(false)
    if (draft !== s.content) await run(window.api.msg.edit(chat.id, message.id, draft))
  }
  // edit and resend: in place when nothing follows; otherwise in a branch, so what came after is kept
  const resend = async (): Promise<void> => {
    setEditing(false)
    if (!draft.trim()) return
    if (!isLast) return forkChat(message.id, draft, true)
    if (draft !== s.content) await run(window.api.msg.edit(chat.id, message.id, draft))
    await run(window.api.turn.regenerate(chat.id))
  }
  // the card's own opening message has no model-written text: only its scene and picture can be redone
  const opening = isFirst && !isUser && !s.model
  const hasImagePrompt = !!(s.image?.prompt || s.director?.image.prompt || s.director?.image.brief)
  // a new variant is made the way the reply was sent: as text, with its picture, or with a picture and a video
  const kind = turnKindOf(s)
  // the card's opening message: its scene set up again, or its picture rendered again
  const regenOpening = (what: 'all' | 'image'): void => {
    setRegenOpen(false)
    if (what === 'image') return void run(window.api.image.rerender(chat.id, s.id))
    void run(window.api.turn.regenerate(chat.id, message.id, 'all'))
  }
  // what the checklist asked for: a new variant (directed first, when asked), or the picture or video again in place
  const regen = (plan: RegenPlan, direct: boolean): void => {
    setRegenOpen(false)
    if (plan.action === 'media') return void run(window.api.image.redo(chat.id, s.id, { image: plan.image, video: plan.video, quality: plan.quality }))
    if (direct) return setDirecting(plan)
    void run(window.api.turn.regenerate(chat.id, message.id, plan.mode, undefined, { kind: plan.kind, quality: plan.quality }))
  }
  // an emptied direction is none ({}): left out, the new variant would take the reply's own again
  const regenDirected = (guide: TurnGuide | undefined): void => {
    const plan = directing
    setDirecting(undefined)
    if (plan) void run(window.api.turn.regenerate(chat.id, message.id, plan.mode, guide ?? {}, { kind: plan.kind, quality: plan.quality }))
  }
  const remove = (andAfter: boolean): void => {
    setConfirmDelete(false)
    void run(window.api.msg.remove(chat.id, message.id, andAfter))
  }

  return (
    <div className={`msg ${isUser ? 'user' : 'assistant'}`}>
      {isUser ? <Avatar name={name} size={36} src={personaAvatarUrl(char, settings.persona)} /> : <Avatar char={char} size={36} />}
      <div className="msg-main">
        <div className="msg-head">
          <span className="msg-name">{name}</span>
          {!isUser && s.status === 'directing' && (
            <button
              type="button"
              className={`status-chip ${showLive ? 'on' : ''}`}
              title={showLive ? 'Hide what the director is writing' : 'Show what the director is thinking and writing'}
              aria-expanded={showLive}
              onClick={() => setShowLive(!showLive)}
            >
              <Brain size={12} /> directing<span className="dots" />
            </button>
          )}
          {!isUser && s.status === 'writing' && !text && (
            <span className="status-chip">
              writing<span className="dots" />
            </span>
          )}
          {!isUser && s.status === 'stopped' && <span className="status-chip muted">stopped</span>}
        </div>

        {editing ? (
          <div className="msg-edit">
            <textarea
              className="input"
              autoFocus
              value={draft}
              rows={Math.min(16, Math.max(3, draft.split('\n').length + 1))}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && e.ctrlKey) void saveEdit()
                if (e.key === 'Escape') setEditing(false)
              }}
            />
            <div className="row gap-sm end">
              <button className="btn small" onClick={() => setEditing(false)}>
                Cancel
              </button>
              <button className={`btn small ${isUser ? '' : 'primary'}`} onClick={() => void saveEdit()}>
                Save
              </button>
              {isUser && (
                <button
                  className="btn small primary"
                  title={
                    isLast
                      ? 'Save the change and get a new reply to it'
                      : 'Open a new chat that ends at this message, with your change, and get a new reply there. This chat stays as it is.'
                  }
                  onClick={() => void resend()}
                >
                  {isLast ? 'Save & resend' : 'Resend in a branch'}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="msg-bubble">
            {text ? <RichText text={text} /> : isBusy ? <div className="skeleton" /> : null}
            {s.status === 'writing' && text && <span className="caret" />}
            {s.error && (
              <div className="msg-error">
                <AlertTriangle size={14} /> <span>{s.error}</span>
                {!isUser && s.status === 'error' && (
                  <button
                    className="btn small msg-retry"
                    title={s.content.trim() ? 'Run the director on this reply again: scene, characters and image. The text is kept.' : s.director ? 'Write this reply again. The direction and the image are kept.' : 'Run this turn again'}
                    onClick={() => void run(window.api.turn.retry(chat.id, message.id))}
                  >
                    <RefreshCw size={13} /> Retry
                  </button>
                )}
              </div>
            )}
            {!isUser && s.truncated && !isBusy && (
              <div className="msg-cutoff">
                <span>Cut off at the reply length limit.</span>
                {isLast && (
                  <button className="btn small" onClick={() => void run(window.api.turn.continue(chat.id))}>
                    <FastForward size={13} /> Continue
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {!isUser && s.status === 'directing' && showLive && <DirectorLive swipeId={s.id} />}

        {notesOpen && s.director && (
          <div className="director-notes">
            {s.guide &&
              guideEntries(s.guide, kind === 'video').map(([what, text]) => (
                <div key={what} className="your-direction">
                  <b>You directed {what}:</b> {text}
                </div>
              ))}
            {s.director.analysis && (
              <div>
                <b>Read:</b> {s.director.analysis}
              </div>
            )}
            <div>
              <b>Beat:</b> {s.director.beat}
            </div>
            <div>
              <b>Guidance:</b> {s.director.guidance}
            </div>
            {s.director.image.shot && (
              <div>
                <b>Shot:</b> {s.director.image.shotName ?? s.director.image.shot}
              </div>
            )}
            {s.director.image.camera && (
              <div>
                <b>Camera:</b> {s.director.image.camera === CAMERA_STILL ? 'holds still' : s.director.image.camera}
              </div>
            )}
            {s.director.image.beats?.length ? (
              <div>
                <b>Video, part by part:</b>
                <ol className="director-beats">
                  {s.director.image.beats.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ol>
              </div>
            ) : (
              s.director.image.motion && (
                <div>
                  <b>Video:</b> {s.director.image.motion}
                </div>
              )
            )}
            <div className="muted">
              Scene {s.director.scene_changed ? 'changed' : 'unchanged'} · image {s.director.image.generate ? `requested (${s.director.image.aspect}${s.director.image.alternate ? `, ${s.director.image.alternate}` : ''}${s.director.image.view && s.director.image.view !== 'front' ? `, ${s.director.image.view} view` : ''}${s.director.image.character === false ? ', without the main character' : s.director.image.background ? ', main character in the background' : ''}${s.director.image.cast?.length ? `, with ${s.director.image.cast.join(', ')}` : ''})` : 'skipped'}
              {s.image?.unet && ` · ${s.image.unet.replace(/\.safetensors$/, '')}`}
            </div>
            {s.directorThinking && (
              <details className="raw">
                <summary>What the director thought</summary>
                <pre>{s.directorThinking}</pre>
              </details>
            )}
            {s.directorRaw && (
              <details className="raw">
                <summary>Its answer as it came</summary>
                <pre>{s.directorRaw}</pre>
              </details>
            )}
            <div>
              <button className="btn small flow-open" onClick={() => setFlowOpen(true)} title="The steps this turn was made in, with what each was given and what it cost">
                <Workflow size={13} /> How this turn was made
              </button>
            </div>
          </div>
        )}

        {s.image && (
          <div className="msg-image">
            {s.image.file ? (
              <SceneMedia chatId={chat.id} swipeId={s.id} image={s.image as SceneImage & { file: string }} />
            ) : s.image.status === 'error' ? (
              <div className="img-error">
                <AlertTriangle size={14} /> {s.image.error}
              </div>
            ) : (
              <RenderingImage
                preview={preview}
                progress={s.image.progress}
                bar={pictureBar(s.image)}
                queued={s.image.status === 'queued'}
                label={
                  s.withVideo
                    ? `${s.image.status === 'queued' ? 'Queued in ComfyUI' : `Rendering ${Math.round(pictureBar(s.image) * 100)}%`} · ${s.guide?.firstLast ? 'the last picture and the video follow' : 'the video follows'}`
                    : undefined
                }
                width={s.image.width}
                height={s.image.height}
                onCancel={() => void run(window.api.image.cancel(chat.id, s.id))}
              />
            )}
          </div>
        )}

        {/* a video from a first picture to a last one: the picture it ends on, under the one it starts from */}
        {s.endImage && (
          <div className="msg-image end-image">
            <div className="end-image-label">Last picture · the video ends on it</div>
            {s.endImage.file ? (
              <div className="scene-media">
                {veiled(s.endImage, hidePrivate) ? (
                  <MediaBlank rating={s.endImage.rating} width={s.endImage.width} height={s.endImage.height} />
                ) : (
                  <img src={chatMedia(chat.id, s.endImage.file)} alt="" draggable={false} onClick={() => set({ lightbox: chatMedia(chat.id, s.endImage!.file!) })} />
                )}
                {!isBusy && s.image?.video?.status !== 'queued' && s.image?.video?.status !== 'running' && (
                  <div className="scene-media-tools">
                    <button
                      className="icon-btn"
                      title="Render the last picture again. A video made to this one stays until you make another (the arrow to a line on the first picture)."
                      aria-label="Render the last picture again"
                      onClick={() => void run(window.api.image.rerenderEnd(chat.id, s.id))}
                    >
                      <RefreshCw size={15} />
                    </button>
                  </div>
                )}
              </div>
            ) : s.endImage.status === 'error' ? (
              <div className="img-error">
                <AlertTriangle size={14} /> {s.endImage.error}
              </div>
            ) : (
              <RenderingImage
                preview={preview}
                progress={s.endImage.progress}
                bar={pictureBar(s.endImage)}
                queued={s.endImage.status === 'queued'}
                label={s.endImage.barShare !== undefined ? `${s.endImage.status === 'queued' ? 'Queued in ComfyUI' : `Rendering ${Math.round(pictureBar(s.endImage) * 100)}%`} · the video follows` : undefined}
                width={s.endImage.width}
                height={s.endImage.height}
                onCancel={() => void run(window.api.image.cancel(chat.id, s.id))}
              />
            )}
          </div>
        )}

        {!editing && (
          <div className="msg-actions">
            {!isUser && message.swipes.length > 1 && (
              <div className="swipes">
                <button
                  className="icon-btn ghost"
                  disabled={message.sel === 0 || isBusy}
                  onClick={() => void run(window.api.msg.swipe(chat.id, message.id, message.sel - 1))}
                >
                  <ChevronLeft size={15} />
                </button>
                <span>
                  {message.sel + 1}/{message.swipes.length}
                </span>
                <button
                  className="icon-btn ghost"
                  disabled={message.sel >= message.swipes.length - 1 || isBusy}
                  onClick={() => void run(window.api.msg.swipe(chat.id, message.id, message.sel + 1))}
                >
                  <ChevronRight size={15} />
                </button>
              </div>
            )}
            {!isUser && s.content && !isBusy && (
              <button
                className={`icon-btn ghost ${isPlaying ? 'on' : ''}`}
                title={isPlaying ? 'Stop' : s.audio ? 'Play (cached)' : 'Generate voice & play'}
                onClick={() => void play(chat.id, s.id)}
              >
                {isPlaying && playing?.loading ? (
                  <Loader2 size={15} className="spin" />
                ) : isPlaying ? (
                  <VolumeX size={15} />
                ) : s.audioStatus === 'generating' ? (
                  <Loader2 size={15} className="spin" />
                ) : (
                  <Volume2 size={15} />
                )}
              </button>
            )}
            {!isUser && s.audioStatus === 'error' && (
              <span className="audio-err" title={s.audioError}>
                <AlertTriangle size={13} /> voice
              </span>
            )}
            {!isUser && !isBusy && (
              <div className="regen">
                <button className={`icon-btn ghost ${regenOpen ? 'on' : ''}`} title="Regenerate…" aria-haspopup="menu" aria-expanded={regenOpen} onClick={() => setRegenOpen(!regenOpen)}>
                  <RefreshCw size={15} />
                </button>
                {regenOpen && !opening && <RegenMenu s={s} video={settings.video} onGo={regen} onClose={() => setRegenOpen(false)} />}
                {regenOpen && opening && (
                  <>
                    <div className="regen-backdrop" onClick={() => setRegenOpen(false)} />
                    <div className="regen-menu" role="menu">
                      {isLast && (
                        <button role="menuitem" onClick={() => regenOpening('all')}>
                          <Sparkles size={15} />
                          <span>
                            <b>Scene and image</b>
                            <small>Set up the opening scene again and render a new picture</small>
                          </span>
                        </button>
                      )}
                      <button role="menuitem" disabled={!hasImagePrompt} onClick={() => regenOpening('image')}>
                        <ImageIcon size={15} />
                        <span>
                          <b>Image only</b>
                          <small>{hasImagePrompt ? 'Render the picture again; the text stays' : 'This message has no image prompt'}</small>
                        </span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
            {!isUser && isLast && !isBusy && s.content && (
              <button className="icon-btn ghost" title="Continue this reply (extends the same message)" onClick={() => void run(window.api.turn.continue(chat.id))}>
                <FastForward size={15} />
              </button>
            )}
            {!isLast && !isBusy && (
              <button
                className="icon-btn ghost"
                title="Branch: open a new chat that ends at this message. This chat stays as it is."
                onClick={() => void forkChat(message.id)}
              >
                <GitBranch size={15} />
              </button>
            )}
            {!isUser && s.director && !ui.showDirector && (
              <button className={`icon-btn ghost ${showNotes ? 'on' : ''}`} title="Director notes" onClick={() => setShowNotes(!showNotes)}>
                <Brain size={15} />
              </button>
            )}
            {!isBusy && (
              <button className="icon-btn ghost" title="Edit" onClick={startEdit}>
                <Pencil size={15} />
              </button>
            )}
            {!isBusy && (
              <button className="icon-btn ghost" title="Delete…" onClick={() => setConfirmDelete(true)}>
                <Trash2 size={15} />
              </button>
            )}
          </div>
        )}
      </div>
      {flowOpen && <TurnFlow chatId={chat.id} messageId={message.id} onClose={() => setFlowOpen(false)} />}
      {directing && (
        <GuideDialog
          kind={directing.kind}
          name={name}
          initial={s.guide}
          again={directing.mode}
          video={settings.video}
          quality={directing.quality ?? (s.videoQuality === 'high' ? 'high' : 'standard')}
          onSend={(guide) => regenDirected(guide)}
          onCancel={() => setDirecting(undefined)}
        />
      )}
      {confirmDelete && (
        <ChoiceDialog
          title="Delete message?"
          text={
            isLast
              ? 'Its image and audio are deleted with it.'
              : 'Delete only this message, or this one and every message after it? Their images and audio are deleted with them.'
          }
          choices={
            isLast
              ? [{ label: 'Delete', kind: 'danger', onPick: () => remove(false) }]
              : [
                  { label: 'This and all after', kind: 'danger', onPick: () => remove(true) },
                  { label: 'Just this one', kind: 'danger', onPick: () => remove(false) }
                ]
          }
          onCancel={() => setConfirmDelete(false)}
        />
      )}
    </div>
  )
})
