import { useEffect, useState } from 'react'
import { AlertTriangle, ChevronLeft, ChevronRight, Dices, FlaskConical, Loader2, Maximize2, Pencil, Sparkles, Video, Wand2, Workflow, X } from 'lucide-react'
import { useLayout } from '../useMobile'
import { hasHighQuality, type Aspect, type ReferenceView, type SceneState } from '../../../shared/types'
import { useStore } from '../store'
import { chatImages, chatMedia, currentScene, lastAssistant, pictureBar, videoBar } from '../lib'
import RenderingImage from './RenderingImage'
import DirectorLive from './DirectorLive'
import LabAskDialog from './LabAskDialog'
import TurnFlow from './TurnFlow'
import HqIcon from './HqIcon'
import { MediaBlank, useHidePrivate, veiled } from './PrivateSwitch'
import { HideSwitches, RatingRow, ScreenHeading, ScreenSaidBox } from './ScreenBox'
import { chatLook } from '../../../shared/look'
import { chatNameOf } from '../../../shared/names'
import { useAlternates } from '../alternates'
import AlternatePick from './AlternatePick'

export default function ScenePanel(): React.JSX.Element {
  const { chat, characters, comfy, previews, settings, run, set } = useStore()
  // Private content hidden on this device: pictures not rated public are blanked out, and a render's live frame (not rated) is not shown
  const hidePrivate = useHidePrivate()
  const layout = useLayout()
  const images = chat ? chatImages(chat) : []
  const [index, setIndex] = useState<number | undefined>(undefined) // undefined = follow latest
  const [promptOpen, setPromptOpen] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [aspect, setAspect] = useState<Aspect>('portrait')
  // the alternate the picture is made as ('' the standard path)
  const [alternate, setAlternate] = useState('')
  const alternates = useAlternates()
  const [view, setView] = useState<ReferenceView>('front')
  const [editingScene, setEditingScene] = useState(false)
  const [form, setForm] = useState<SceneState | undefined>()
  const [askingLab, setAskingLab] = useState(false)
  const [flowOpen, setFlowOpen] = useState(false)

  const count = images.length
  useEffect(() => setIndex(undefined), [count])

  if (!chat) return <aside className="scene-panel" />

  const entry = images[index ?? images.length - 1]
  const scene = currentScene(chat)
  const char = characters.find((c) => c.id === chat.characterId)
  // the card is the live base; the chat only keeps what changed during the story
  const look = chatLook(scene, char?.appearance ?? '')
  const last = lastAssistant(chat)
  const director = last?.swipe.director
  const target = entry?.swipe ?? last?.swipe
  // a shot brief counts: with a separate image-prompt model the caption is written when the render is asked for
  const canRender = !!(target && (target.image?.prompt || target.director?.image.prompt || target.director?.image.brief))
  // the turn the lab is asked about: the one whose picture is shown, else the latest reply
  const labMessage = entry?.messageId ?? last?.message.id
  // which reply the picture shown belongs to: the panel shows one turn's picture over the scene as it stands now
  const at = index ?? images.length - 1
  const step = (by: number): void => {
    const to = at + by
    if (to >= 0 && to < images.length) setIndex(to === images.length - 1 ? undefined : to)
  }
  const replies = chat.messages.filter((m) => m.role === 'assistant')
  const replyNo = entry ? replies.findIndex((m) => m.id === entry.messageId) + 1 : 0
  const ofLatest = !!entry && entry.messageId === last?.message.id

  const openPrompt = (): void => {
    setPrompt(entry?.image.prompt ?? target?.director?.image.prompt ?? '')
    setAspect((entry?.swipe.director?.image.aspect ?? target?.director?.image.aspect ?? 'portrait') as Aspect)
    setAlternate((entry ? entry.image.alternate : target?.image ? target.image.alternate : target?.director?.image.alternate) ?? '')
    const v = entry?.image.view ?? target?.image?.view ?? target?.director?.image.view ?? 'front'
    setView(v)
    setPromptOpen(true)
  }

  const rerender = async (withPrompt?: boolean): Promise<void> => {
    if (!target) return
    setIndex(undefined)
    await run(
      window.api.image.rerender(
        chat.id,
        target.id,
        withPrompt ? prompt : undefined,
        withPrompt ? aspect : undefined,
        false,
        withPrompt ? alternate || null : undefined,
        withPrompt ? view : undefined
      )
    )
  }

  // the video of the picture shown: made from here, played in the conversation
  const video = entry?.image.video
  const makingVideo = !!video && (video.status === 'queued' || video.status === 'running')

  const startEdit = (): void => {
    setForm({ ...scene, look, appearance: undefined, memory: [...scene.memory] })
    setEditingScene(true)
  }
  const saveScene = async (): Promise<void> => {
    if (!form) return
    setEditingScene(false)
    await run(
      window.api.scene.update(chat.id, { ...form, look: (form.look ?? '').trim(), appearance: undefined, memory: form.memory.map((m) => m.trim()).filter(Boolean) })
    )
  }

  return (
    <aside className="scene-panel">
      <div className="scene-hero">
        {entry?.image.file && veiled(entry.image, hidePrivate) ? (
          <MediaBlank className="hero-blank" rating={entry.image.rating} width={entry.image.width} height={entry.image.height} />
        ) : entry?.image.file ? (
          <img
            src={chatMedia(chat.id, entry.image.file)}
            alt=""
            draggable={false}
            onClick={() => set({ lightbox: chatMedia(chat.id, entry.image.file!) })}
          />
        ) : entry && entry.image.status !== 'error' ? (
          <RenderingImage
            className="hero-rendering"
            preview={hidePrivate ? undefined : previews[entry.swipe.id]}
            progress={entry.image.progress}
            bar={pictureBar(entry.image)}
            queued={entry.image.status === 'queued'}
            width={entry.image.width}
            height={entry.image.height}
            onCancel={() => void run(window.api.image.cancel(chat.id, entry.swipe.id))}
          />
        ) : entry?.image.status === 'error' ? (
          <div className="hero-pending error">
            <AlertTriangle size={20} />
            <div>{entry.image.error}</div>
          </div>
        ) : (
          <div className="hero-pending">
            <Sparkles size={22} />
            <div>{chat.establishing ? 'Director is composing the opening shot…' : 'No scene image yet'}</div>
            {!comfy.online && <div className="muted small">ComfyUI is offline</div>}
          </div>
        )}
        {at > 0 && (
          <button className="icon-btn hero-step prev" title="The picture before" aria-label="The picture before" onClick={() => step(-1)}>
            <ChevronLeft size={18} />
          </button>
        )}
        {at < images.length - 1 && (
          <button className="icon-btn hero-step next" title="The picture after" aria-label="The picture after" onClick={() => step(1)}>
            <ChevronRight size={18} />
          </button>
        )}
        {layout === 'phone' && (
          <button className="icon-btn scene-close" aria-label="Back to chat" onClick={() => set({ sceneOpen: false })}>
            <X size={18} />
          </button>
        )}
        <div className="hero-actions">
          {entry?.image.file && !veiled(entry.image, hidePrivate) && (
            <button className="icon-btn" title="View full size" onClick={() => set({ lightbox: chatMedia(chat.id, entry.image.file!) })}>
              <Maximize2 size={15} />
            </button>
          )}
          {entry?.image.file && (
            <button
              className={`icon-btn ${video?.file ? 'on' : ''}`}
              title={
                makingVideo
                  ? `${video.interpolating ? 'Interpolating' : video.joining ? 'Joining the parts of' : video.extending ? 'Extending' : 'Making'} the video${video.making && !video.interpolating && !video.joining ? ` (part ${video.making.part} of ${video.making.of})` : ''} ${Math.round(videoBar(video) * 100)}%`
                  : `${video?.file ? 'Make another video of this picture' : 'See a video of this picture'} (it plays in the conversation)`
              }
              disabled={makingVideo}
              onClick={() => void run(window.api.video.make(chat.id, entry.swipe.id))}
            >
              {makingVideo ? <Loader2 size={15} className="spin" /> : <Video size={15} />}
            </button>
          )}
          {entry?.image.file && hasHighQuality(settings?.video) && !makingVideo && (
            <button
              className="icon-btn"
              title={`${video?.file ? 'Make another video of this picture' : 'See a video of this picture'} in high quality: it takes much longer (it plays in the conversation)`}
              aria-label="Video in high quality"
              onClick={() => void run(window.api.video.make(chat.id, entry.swipe.id, { quality: 'high' }))}
            >
              <HqIcon />
            </button>
          )}
          <button
            className="icon-btn"
            title={`Talk about this ${entry?.image.file ? 'picture' : 'reply'} with the lab: it gets the reply, the picture${video?.file ? ', the video' : ''} and how they were made`}
            disabled={!labMessage}
            onClick={() => setAskingLab(true)}
          >
            <FlaskConical size={15} />
          </button>
          <button
            className="icon-btn"
            title="How this turn was made: each model called, what it was given, what it wrote and what it cost"
            aria-label="How this turn was made"
            disabled={!labMessage}
            onClick={() => setFlowOpen(true)}
          >
            <Workflow size={15} />
          </button>
          <button className="icon-btn" title="Re-roll (new seed)" disabled={!canRender} onClick={() => void rerender()}>
            <Dices size={15} />
          </button>
          <button className={`icon-btn ${promptOpen ? 'on' : ''}`} title="Edit image prompt" disabled={!canRender} onClick={() => (promptOpen ? setPromptOpen(false) : openPrompt())}>
            <Wand2 size={15} />
          </button>
        </div>
      </div>

      {entry && replyNo > 0 && (
        <div className="turn-strip">
          <span>
            Picture of <b>reply {replyNo}</b> of {replies.length}
          </span>
          {ofLatest ? (
            <span className="turn-chip">the latest</span>
          ) : index === undefined ? (
            <span className="muted">no reply since has one</span>
          ) : (
            <button className="btn small" onClick={() => setIndex(undefined)}>
              Back to the latest
            </button>
          )}
        </div>
      )}

      {images.length > 1 && (
        <div className="thumbs">
          {images.map((e, i) => (
            <button
              key={e.image.id}
              className={`thumb ${i === (index ?? images.length - 1) ? 'active' : ''}`}
              onClick={() => setIndex(i === images.length - 1 ? undefined : i)}
            >
              {e.image.file && veiled(e.image, hidePrivate) ? (
                <MediaBlank rating={e.image.rating} small />
              ) : e.image.file ? (
                <img src={chatMedia(chat.id, e.image.file)} alt="" draggable={false} />
              ) : (
                <Loader2 size={14} className="spin" />
              )}
            </button>
          ))}
        </div>
      )}

      <div className="scene-scroll">
        {promptOpen && (
          <section className="panel-section">
            <div className="section-head">
              <h4>Image prompt</h4>
              <select
                className="input small"
                title={`Which way the character faces the camera${settings?.comfy.useReference && settings.comfy.referenceWorkflow ? '; also picks the reference image the render is built on' : ''}`}
                value={view}
                onChange={(e) => setView(e.target.value as ReferenceView)}
              >
                <option value="front">Facing camera</option>
                <option value="side">Side profile</option>
                <option value="back">From behind</option>
              </select>
              <select className="input small" value={aspect} onChange={(e) => setAspect(e.target.value as Aspect)}>
                <option value="portrait">Portrait</option>
                <option value="landscape">Landscape</option>
                <option value="square">Square</option>
              </select>
            </div>
            <textarea className="input mono" rows={10} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
            <AlternatePick alternates={alternates} value={alternate} onChange={setAlternate} />
            <div className="row gap-sm end">
              <button className="btn small" onClick={() => setPromptOpen(false)}>
                Close
              </button>
              <button
                className="btn small primary"
                onClick={() => {
                  setPromptOpen(false)
                  void rerender(true)
                }}
              >
                Render
              </button>
            </div>
          </section>
        )}

        <section className="panel-section screen-section">
          <div className="section-head">
            <ScreenHeading />
            <span className="muted small">what moderated readers are handed</span>
          </div>
          {entry?.image.file && (
            <RatingRow label="Picture" rating={entry.image.rating} ratedBy={entry.image.ratedBy} onTag={(rating) => void run(window.api.screen.rate(chat.id, entry.swipe.id, 'image', rating))} />
          )}
          {entry?.swipe.endImage?.file && (
            <RatingRow label="Last picture" rating={entry.swipe.endImage.rating} ratedBy={entry.swipe.endImage.ratedBy} onTag={(rating) => void run(window.api.screen.rate(chat.id, entry.swipe.id, 'endImage', rating))} />
          )}
          {video?.file && !makingVideo && <RatingRow label="Video" rating={video.rating} ratedBy={video.ratedBy} onTag={(rating) => void run(window.api.screen.rate(chat.id, entry!.swipe.id, 'video', rating))} />}
          {entry && (
            <ScreenSaidBox
              of={{ chatId: chat.id, swipeId: entry.swipe.id }}
              watch={[entry.swipe.id, entry.swipe.status, entry.image.rating, entry.image.ratedBy, entry.swipe.endImage?.rating, entry.swipe.endImage?.ratedBy, video?.rating, video?.ratedBy].join(':')}
            />
          )}
          <HideSwitches value={chat.hideFrom} what="this chat" inherited={char?.hideFrom} onChange={(hide) => void run(window.api.chats.setHidden(chat.id, hide))} />
        </section>

        <div className="panel-group">
          <b>The story now</b>
          {entry && !ofLatest && <span>as it stands after the latest reply, not at the picture shown</span>}
        </div>

        <section className="panel-section">
          <div className="section-head">
            <h4>Scene</h4>
            {!editingScene && (
              <button className="icon-btn ghost" title="Edit scene (the director continues from your version)" onClick={startEdit}>
                <Pencil size={14} />
              </button>
            )}
          </div>
          {editingScene && form ? (
            <div className="scene-form">
              {(['location', 'time', 'present', 'mood'] as const).map((k) => (
                <label key={k} className="field-inline">
                  <span>{k}</span>
                  <input className="input small" value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
                </label>
              ))}
              <label className="field">
                <span>Description</span>
                <textarea className="input" rows={5} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
              </label>
              <label className="field">
                <span>
                  How {chatNameOf(char) || 'the character'} differs from their card right now <em className="hint">— empty = as on the card</em>
                </span>
                <textarea
                  className="input"
                  rows={4}
                  value={form.look ?? ''}
                  placeholder="e.g. wearing Alex's oversized white jacket; hair still damp"
                  onChange={(e) => setForm({ ...form, look: e.target.value })}
                />
              </label>
              <label className="field">
                <span>Memory (one fact per line)</span>
                <textarea className="input" rows={5} value={form.memory.join('\n')} onChange={(e) => setForm({ ...form, memory: e.target.value.split('\n') })} />
              </label>
              <div className="row gap-sm end">
                <button className="btn small" onClick={() => setEditingScene(false)}>
                  Cancel
                </button>
                <button className="btn small primary" onClick={() => void saveScene()}>
                  Save scene
                </button>
              </div>
            </div>
          ) : (
            <>
              <dl className="scene-facts">
                <dt>Location</dt>
                <dd>{scene.location || '—'}</dd>
                <dt>Time</dt>
                <dd>{scene.time || '—'}</dd>
                <dt>Present</dt>
                <dd>{scene.present || '—'}</dd>
                <dt>Mood</dt>
                <dd>{scene.mood || '—'}</dd>
              </dl>
              <p className="scene-desc">{scene.description || <span className="muted">The director fills this in as the story unfolds.</span>}</p>
            </>
          )}
        </section>

        {!editingScene && (
          <section className="panel-section">
            <h4>
              {chatNameOf(char) || 'Character'} right now{look && <span className="chip-changed">changed in this chat</span>}
            </h4>
            <p className="scene-desc small">{look || <span className="muted">As on the character card.</span>}</p>
            {!!director?.outfit?.length && (
              <div className="outfit">
                <span className="outfit-label">Wearing</span>
                {director.outfit.map((item, i) => (
                  <span key={i} className="outfit-item">
                    {item}
                  </span>
                ))}
              </div>
            )}
          </section>
        )}

        {!editingScene && !!scene.cast?.length && (
          <section className="panel-section">
            <h4>Other characters</h4>
            {scene.cast.map((c) => (
              <details key={c.name} className="cast-member">
                <summary>{c.name}</summary>
                {c.appearance && <p className="scene-desc small">{c.appearance}</p>}
                {c.outfit && (
                  <p className="scene-desc small">
                    <b>Wearing</b> {c.outfit}
                  </p>
                )}
                {c.personality && (
                  <p className="scene-desc small">
                    <b>Personality</b> {c.personality}
                  </p>
                )}
              </details>
            ))}
          </section>
        )}

        {!editingScene && scene.memory.length > 0 && (
          <section className="panel-section">
            <h4>Memory</h4>
            <ul className="memory">
              {scene.memory.map((m, i) => (
                <li key={i}>{m}</li>
              ))}
            </ul>
          </section>
        )}

        {last?.swipe.status === 'directing' && (
          <section className="panel-section">
            <h4>
              Directing now<span className="dots" />
            </h4>
            <DirectorLive swipeId={last.swipe.id} />
          </section>
        )}

        {director && (
          <section className="panel-section">
            <h4>Last direction</h4>
            {director.analysis && <p className="small">{director.analysis}</p>}
            <p className="small">
              <b>Beat</b> {director.beat}
            </p>
            <p className="small">
              <b>Guidance</b> {director.guidance}
            </p>
            {!!director.image.beats?.length && (
              <div className="small">
                <b>Video, part by part</b>
                <ol className="director-beats">
                  {director.image.beats.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ol>
              </div>
            )}
            {last?.swipe.directorThinking && (
              <details className="raw">
                <summary>What the director thought</summary>
                <pre>{last.swipe.directorThinking}</pre>
              </details>
            )}
            <details className="raw">
              <summary>Raw director output</summary>
              <pre>{last?.swipe.directorRaw ?? JSON.stringify(director, null, 2)}</pre>
            </details>
          </section>
        )}
      </div>
      {askingLab && labMessage && (
        <LabAskDialog
          chatId={chat.id}
          messageId={labMessage}
          character={chatNameOf(char) || 'this character'}
          hasImage={!!entry?.image.file}
          hasVideo={!!video?.file}
          onClose={() => setAskingLab(false)}
        />
      )}
      {flowOpen && labMessage && <TurnFlow chatId={chat.id} messageId={labMessage} onClose={() => setFlowOpen(false)} />}
    </aside>
  )
}
