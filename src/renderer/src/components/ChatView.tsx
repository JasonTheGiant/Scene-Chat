import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Brain, Image as ImageIcon, Menu, MessageSquarePlus, Pencil, Send, Square, Type, Video } from 'lucide-react'
import { useLayout } from '../useMobile'
import { chatNameOf } from '../../../shared/names'
import { hasHighQuality, videoLengthOf, type TurnGuide, type TurnKind, type VideoQuality } from '../../../shared/types'
import { useStore } from '../store'
import { busy, chatTitle, currentScene, errorText, lastAssistant, sel } from '../lib'
import { AuthRequired } from '../api'
import Avatar from './Avatar'
import MessageItem from './MessageItem'
import HqIcon from './HqIcon'
import ChatTags from './ChatTags'
import { ChatStyle } from './StylePicker'
import PrivateSwitch from './PrivateSwitch'
import GuideDialog from './GuideDialog'
import NavLink from './NavLink'
import { characterRoute } from '../router'
import Hint, { HintButton } from './Hint'

/** The three ways a turn is sent, in the order their buttons stand. */
const KINDS: { kind: TurnKind; icon: React.JSX.Element }[] = [
  { kind: 'video', icon: <Video size={21} strokeWidth={1.8} /> },
  { kind: 'image', icon: <ImageIcon size={20} strokeWidth={1.8} /> },
  { kind: 'text', icon: <Type size={20} strokeWidth={2} /> }
]

export default function ChatView(): React.JSX.Element {
  const { chat, characters, settings, streaming, sceneOpen, ui, setUi, run, set, newChat, openCharacter, toast } = useStore()
  const layout = useLayout()
  const char = characters.find((c) => c.id === chat?.characterId)
  // an unsent message survives switching chats and reloads (this component is keyed by chat)
  const draftKey = `scenechat.draft.${chat?.id}`
  const [draft, setDraftState] = useState(() => {
    try {
      return sessionStorage.getItem(draftKey) ?? ''
    } catch {
      return ''
    }
  })
  const setDraft = (text: string): void => {
    setDraftState(text)
    try {
      if (text) sessionStorage.setItem(draftKey, text)
      else sessionStorage.removeItem(draftKey)
    } catch {
      /* private mode: the draft lives for this view only */
    }
  }
  const [renaming, setRenaming] = useState(false)
  /** The choice of quality for a message sent with a video is open (only with high quality on). */
  const [pickQuality, setPickQuality] = useState(false)
  /** The send arrow is opened out into its three buttons (video, picture, text) and the Direct switch. */
  const [fan, setFan] = useState(false)
  /** Direct is on and one of the three was pressed: your direction of that turn is being asked for. */
  const [asking, setAsking] = useState<TurnKind | undefined>()
  const fanRow = useRef<HTMLDivElement>(null)
  /** The fan was opened with Enter: the picture button takes the focus, so that Enter again sends as it always did. */
  const fanByKey = useRef(false)
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const input = useRef<HTMLTextAreaElement>(null)

  const last = chat ? lastAssistant(chat) : undefined
  const generating = busy(last?.swipe) || (chat?.messages.length ? sel(chat.messages[chat.messages.length - 1]).status === 'directing' : false)

  // keep the view pinned to the bottom while new text arrives, unless the user scrolled up
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [chat, streaming])

  // images load after the first paint and grow the page; stay pinned through that too
  const inner = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = scroller.current
    if (!el || !inner.current) return
    const ro = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight
    })
    ro.observe(inner.current)
    // and when the message box below grows (a longer draft, the send buttons opened out)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    if (fan && fanByKey.current) fanRow.current?.querySelector<HTMLButtonElement>('button[data-kind="image"]')?.focus()
  }, [fan])

  // touch keyboards: Enter makes a new line and the send button sends (phones and foldables alike)
  const touch = window.matchMedia('(hover: none)').matches

  // don't pop the on-screen keyboard over the chat when it opens on a touch device
  useEffect(() => {
    if (!window.matchMedia('(hover: none)').matches) input.current?.focus()
  }, [])

  // the box grows with what is typed, wrapped lines included (up to the CSS max-height)
  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight + 2}px`
  }, [draft])

  if (!chat || !settings) return <div />

  // kind: the reply alone, with its picture, or with a picture and a video (the picture is then the instant the
  // reply opens on, and a video of the rest follows it). guide: what you directed of the turn, with Direct on.
  const send = async (kind: TurnKind, quality?: VideoQuality, guide?: TurnGuide): Promise<void> => {
    const text = draft.trim()
    setPickQuality(false)
    setFan(false)
    setAsking(undefined)
    if (generating) return
    setDraft('')
    pinned.current = true
    // the button that was pressed goes away with the fan: typing goes on where it was
    if (!touch) input.current?.focus()
    try {
      await window.api.turn.send(chat.id, text, { kind, quality, guide })
    } catch (e) {
      // the message may never have reached the desktop: give the text back instead of losing it
      if (text && !input.current?.value) setDraft(text)
      if (!(e instanceof AuthRequired)) toast(errorText(e))
    }
  }
  const openFan = (byKey = false): void => {
    fanByKey.current = byKey
    setFan(true)
  }
  const closeFan = (refocus = false): void => {
    setFan(false)
    setPickQuality(false)
    if (refocus) input.current?.focus()
  }
  // One of the three buttons. With Direct on it first asks for your direction (the quality of a video is picked
  // there too); without, a video that can be made in two qualities asks in which.
  const pick = (kind: TurnKind): void => {
    if (ui.direct) {
      closeFan()
      return setAsking(kind)
    }
    if (kind === 'video' && canHigh) return setPickQuality(!pickQuality)
    void send(kind)
  }
  // in the fan: left and right go from button to button, Escape closes it and goes back to the text
  const fanKeys = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      return closeFan(true)
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    const all = [...(fanRow.current?.querySelectorAll<HTMLButtonElement>('button[data-kind]') ?? [])]
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    if (at < 0) return
    e.preventDefault()
    all[(at + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length].focus()
  }

  const lastIndex = chat.messages.length - 1
  const scene = currentScene(chat)
  // offered once a video workflow is set (Settings → Video)
  const canVideo = !!(settings.video?.workflow || Object.values(settings.video?.byAlternate ?? {}).some((p) => p.workflow))
  // with high quality on, sending with a video first asks which of the two
  const canHigh = canVideo && hasHighQuality(settings.video)
  const clipLength = (quality: VideoQuality): string => `${videoLengthOf(settings.video, undefined, quality).seconds} s`
  // the buttons the arrow opens out into: the one with the camera only once a video workflow is set
  const kinds = KINDS.filter((k) => k.kind !== 'video' || canVideo)
  const who = chatNameOf(char) || 'the character'
  const verb = draft.trim() ? 'Send' : `Let ${who} continue`
  const kindTitle = (kind: TurnKind): string =>
    `${verb}${
      kind === 'video'
        ? ', with a video: the picture shows how the reply begins, and a video plays the rest of it out'
        : kind === 'image'
          ? ', with a picture'
          : ', text only: no picture is made'
    }${ui.direct ? '. Direct is on: it asks for your direction first.' : kind === 'video' && canHigh ? '. Asks in which quality.' : ''}`

  return (
    <div className="chat">
      <header className="chat-head">
        {layout !== 'desktop' && (
          <button className="icon-btn menu-btn" title="Chats" aria-label="Open chat list" onClick={() => set({ navOpen: true })}>
            <Menu size={18} />
          </button>
        )}
        {char ? (
          <NavLink to={characterRoute(char.id)} className="chat-head-avatar" title={`${char.name}: their page and chats`} onGo={() => openCharacter(char.id)}>
            <Avatar char={char} size={layout === 'phone' ? 32 : 38} />
          </NavLink>
        ) : (
          <Avatar char={char} size={layout === 'phone' ? 32 : 38} />
        )}
        <div className="chat-head-text">
          {renaming ? (
            <input
              className="input title-input"
              autoFocus
              defaultValue={chatTitle(chat.title)}
              onBlur={(e) => {
                setRenaming(false)
                void run(window.api.chats.rename(chat.id, e.target.value))
              }}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
          ) : (
            <div className="chat-title" onDoubleClick={() => setRenaming(true)} title="Double-click to rename">
              <span title={char && chatNameOf(char) !== char.name ? char.name : undefined}>{chatNameOf(char) || 'Unknown'}</span>{' '}
              <span className="muted">· {chatTitle(chat.title)}</span>
            </div>
          )}
          <div className="chat-sub muted">
            {chat.establishing ? 'Director is setting the scene…' : [scene.location, scene.time].filter(Boolean).join(' · ') || 'Scene'}
          </div>
        </div>
        <div className="row gap-sm head-actions">
          <HintButton id="chat" />
          <ChatStyle chat={chat} char={char} settings={settings} />
          <ChatTags chat={chat} settings={settings} />
          <div
            className="segmented"
            title={`Camera for scene images: 1PV (you are the camera), 2PV (beside you: the character close up and in profile, you out of frame) or 3PV (cinematic observer, both of you in the picture). ${
              chat.povOverride ? 'Set for this chat — pick the Settings default again to follow Settings.' : 'Following the Settings default.'
            }`}
          >
            {(['first', 'second', 'third'] as const).map((p) => (
              <button
                key={p}
                className={(chat.povOverride ?? settings.comfy.defaultPov) === p ? 'active' : ''}
                onClick={() => void run(window.api.chats.setPov(chat.id, p))}
              >
                {p === 'first' ? '1PV' : p === 'second' ? '2PV' : '3PV'}
              </button>
            ))}
          </div>
          <button className="icon-btn hide-phone" title="Rename chat" onClick={() => setRenaming(true)}>
            <Pencil size={16} />
          </button>
          {char && (
            // on a phone the private switch has its place: the avatar beside the title opens the character's page, which has Edit
            <button className="icon-btn hide-phone" title="Edit character" onClick={() => set({ editing: char })}>
              <Avatar char={char} size={18} />
            </button>
          )}
          {char && (
            <button className="icon-btn hide-phone" title="New chat with this character" onClick={() => void newChat(char.id)}>
              <MessageSquarePlus size={16} />
            </button>
          )}
          <button
            className={`icon-btn hide-phone ${ui.showDirector ? 'on' : ''}`}
            title="Show director notes on messages"
            onClick={() => setUi({ showDirector: !ui.showDirector })}
          >
            <Brain size={16} />
          </button>
          <button
            className={`icon-btn ${(layout === 'phone' ? sceneOpen : ui.showScene) ? 'on' : ''}`}
            title="Scene panel"
            onClick={() =>
              layout === 'phone'
                ? set({ sceneOpen: !sceneOpen })
                : setUi({ showScene: !ui.showScene })
            }
          >
            <ImageIcon size={16} />
          </button>
          {/* the lab's switch, the same one: on this device, pictures and videos not rated public are blanked out */}
          <PrivateSwitch />
        </div>
      </header>
      <Hint id="chat" className="hint-in-view" />

      <div
        className="messages"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
        }}
      >
        <div className="messages-inner" ref={inner}>
          {chat.initialScene.description && (
            <div className="scene-card">
              <div className="scene-card-label">Opening scene</div>
              <div>{chat.initialScene.description}</div>
            </div>
          )}
          {chat.messages.map((m, i) => (
            <MessageItem key={m.id} message={m} isFirst={i === 0} isLast={i === lastIndex} char={char} />
          ))}
          {chat.messages.length === 0 && !chat.establishing && (
            <div className="muted center pad">Say something to begin, or press send with an empty box to let {chatNameOf(char)} start.</div>
          )}
        </div>
      </div>

      <div className={`composer ${fan ? 'fan-open' : ''}`}>
        <textarea
          ref={input}
          className="composer-input"
          placeholder={touch ? `Message ${chatNameOf(char)}…` : `Message ${chatNameOf(char)}…   (*actions* in asterisks · Enter to send · Shift+Enter for a new line)`}
          enterKeyHint="send"
          value={draft}
          rows={1}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // on touch keyboards Enter inserts a line break; the send button sends.
            // Enter opens the send buttons with the picture one in focus, so Enter again sends as it always did
            if (e.key === 'Enter' && !e.shiftKey && !touch) {
              e.preventDefault()
              if (!generating) openFan(true)
            }
          }}
        />
        {generating ? (
          <button className="send-btn stop" title="Stop" onClick={() => void run(window.api.turn.stop(chat.id))}>
            <Square size={16} />
          </button>
        ) : (
          // One send button, the arrow. Pressed, it opens out into the ways to send (with a video, with a picture,
          // text only) and the Direct switch under them: with Direct on, the one you press first asks for your direction.
          <div className={`send-fan ${fan ? 'open' : ''}`} style={{ '--n': kinds.length } as React.CSSProperties} onKeyDown={fanKeys}>
            {fan && <div className="regen-backdrop" onClick={() => closeFan()} />}
            <div className="send-fan-row" ref={fanRow} role="group" aria-label="Send">
              {kinds.map(({ kind, icon }, i) => (
                <button
                  key={kind}
                  data-kind={kind}
                  className={`send-kind ${kind === 'video' && pickQuality ? 'on' : ''}`}
                  // how many places left of the arrow it ends up: it comes out from under the arrow
                  style={{ '--i': kinds.length - 1 - i } as React.CSSProperties}
                  tabIndex={fan ? 0 : -1}
                  aria-hidden={!fan}
                  title={kindTitle(kind)}
                  aria-label={kind === 'video' ? `${verb}, with a video` : kind === 'image' ? `${verb}, with a picture` : `${verb}, text only`}
                  aria-haspopup={kind === 'video' && canHigh && !ui.direct ? 'menu' : undefined}
                  onClick={() => pick(kind)}
                >
                  {icon}
                </button>
              ))}
              <button className="send-btn send-main" tabIndex={fan ? -1 : 0} aria-hidden={fan} aria-expanded={fan} title={`${verb}…`} aria-label={`${verb}: choose how`} onClick={() => openFan()}>
                <Send size={17} />
              </button>
              {fan && pickQuality && (
                <div className="send-quality-menu" role="menu">
                  <b>{verb} with a video</b>
                  <button role="menuitem" autoFocus onClick={() => void send('video')}>
                    <Video size={17} />
                    <span>
                      Standard
                      <small>{clipLength('standard')}, the usual way</small>
                    </span>
                  </button>
                  <button role="menuitem" onClick={() => void send('video', 'high')}>
                    <HqIcon size={17} />
                    <span>
                      High quality
                      <small>{clipLength('high')}, takes much longer</small>
                    </span>
                  </button>
                </div>
              )}
            </div>
            <label className="send-direct" title="Direct: before the turn is made, say what you want of it, out of character: what the reply has happen, and what the picture or the video shows. Off: the writer and the director decide by themselves.">
              <input type="checkbox" role="switch" checked={ui.direct} tabIndex={fan ? 0 : -1} onChange={(e) => setUi({ direct: e.target.checked })} />
              <i aria-hidden="true" />
              <span>Direct</span>
            </label>
          </div>
        )}
        {asking && <GuideDialog kind={asking} name={who} video={settings.video} onSend={(guide, quality) => void send(asking, quality, guide)} onCancel={() => setAsking(undefined)} />}
      </div>
    </div>
  )
}
