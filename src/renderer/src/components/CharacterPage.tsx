import { useState } from 'react'
import { ArrowLeft, Menu, MessageSquarePlus, MessagesSquare, Pencil, Play, RefreshCw } from 'lucide-react'
import { cardFormVersion, formVersionOf, pendingFormChanges } from '../../../shared/cardform'
import { chatNameOf } from '../../../shared/names'
import { personaFor } from '../../../shared/persona'
import { hasLocalVoice, type Character } from '../../../shared/types'
import { avatarUrl, media, personaAvatarUrl } from '../lib'
import { chatRoute, HOME_ROUTE, overlayRoute } from '../router'
import { useStore } from '../store'
import Hint, { HintButton } from './Hint'
import { useLayout } from '../useMobile'
import ChatRow from './ChatRow'
import NavLink from './NavLink'
import { NewChatStyle } from './StylePicker'

/** One thing that is on the card, as it reads there. A long text is cut short until it is asked for. */
function Detail({ label, hint, text }: { label: string; hint?: string; text: string }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const long = text.length > 420 || text.split('\n').length > 7
  return (
    <div className="cp-detail">
      <div className="cp-detail-label">
        {label}
        {hint && <span className="hint"> · {hint}</span>}
      </div>
      <div className={`cp-detail-text ${long && !open ? 'clamped' : ''}`}>{text}</div>
      {long && (
        <button className="cp-more" onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  )
}

/**
 * A character's own page: who they are as the card has it (read only; Edit opens the editor), their
 * pictures, and the chats with them. What a click on a card in the gallery opens.
 */
export default function CharacterPage({ char }: { char: Character }): React.JSX.Element {
  const { chats, settings, set, newChat, openChat } = useStore()
  const layout = useLayout()
  // the style the new chat is made in: the card's default until another is picked
  const [style, setStyle] = useState<string>()
  const mine = chats.filter((c) => c.characterId === char.id)
  const latest = mine[0]
  const portrait = avatarUrl(char.id, char.avatar)
  const called = chatNameOf(char)
  const edit = (): void => set({ editing: char })
  // what the character form has come to ask of a card since this one was written
  const behind = pendingFormChanges(char)
  const update = (): void => set({ editing: char, formUpdateFor: char.id })

  // the pictures the card has, each with what it is for
  const pictures: { label: string; what: string; src: string }[] = []
  if (char.reference) pictures.push({ label: 'Reference', what: 'How they look, in a neutral pose: every scene picture is described from this one', src: media('characters', char.id, char.reference) })
  if (char.views?.back) pictures.push({ label: 'From behind', what: 'The reference turned around', src: media('characters', char.id, char.views.back.file) })
  if (char.views?.side) pictures.push({ label: 'Side profile', what: 'The reference from the side', src: media('characters', char.id, char.views.side.file) })

  const base = settings?.persona
  const persona = base ? personaFor(char, base) : undefined
  const personaOwn = !!(char.persona?.name?.trim() || char.persona?.description?.trim() || char.persona?.appearance?.trim())
  const personaPicture = base ? personaAvatarUrl(char, base) : undefined

  const voice = [char.voice?.voiceId ? `ElevenLabs: ${char.voice.voiceName || 'a voice is picked'}` : '', hasLocalVoice(char) ? `On this PC: ${char.localVoice?.sample ? 'a recording to copy' : 'a description of the voice'}` : ''].filter(Boolean)

  const details: { label: string; hint?: string; text: string }[] = [
    { label: 'Appearance', hint: 'what the pictures are drawn from', text: char.appearance },
    { label: 'Personality', text: char.personality },
    { label: 'Scenario', hint: 'where a new chat begins', text: char.scenario },
    { label: 'First message', text: char.firstMessage },
    { label: 'Example dialogue', hint: 'how they talk', text: char.exampleDialogue },
    { label: 'Direction for this character', hint: 'followed in every chat with them', text: char.systemPrompt },
    { label: 'Image style', text: char.imageStyle }
  ]
  const filled = details.filter((d) => d.text.trim())
  const empty = details.filter((d) => !d.text.trim()).map((d) => d.label.toLowerCase())

  return (
    <div className="home charpage">
      <div className="cp-top">
        {layout !== 'desktop' && (
          <button className="icon-btn menu-btn" aria-label="Open chat list" onClick={() => set({ navOpen: true })}>
            <Menu size={18} />
          </button>
        )}
        <NavLink to={HOME_ROUTE} className="cp-back" onGo={() => void openChat(undefined)}>
          <ArrowLeft size={15} /> All characters
        </NavLink>
        <div className="spacer" />
        <HintButton id="character" />
      </div>
      <Hint id="character" />

      <section className="cp-hero">
        <div className={`cp-portrait ${portrait ? 'has' : ''}`} onClick={() => portrait && set({ lightbox: portrait })}>
          {portrait ? <img src={portrait} alt="" draggable={false} /> : <div className="char-card-ph">{char.name.slice(0, 1)}</div>}
        </div>
        <div className="cp-id">
          <h1>{char.name || 'Unnamed'}</h1>
          {called && called !== char.name && <div className="muted small">Goes by {called} in chats</div>}
          {char.tagline && <p className="cp-tagline">{char.tagline}</p>}
          {char.tags.length > 0 && (
            <div className="tags">
              {char.tags.map((t) => (
                <span key={t} className="tag">
                  {t}
                </span>
              ))}
            </div>
          )}
          <div className="cp-actions">
            {latest && (
              <NavLink to={chatRoute(latest.id)} className="btn primary" onGo={() => void openChat(latest.id)}>
                <Play size={15} /> Continue latest chat
              </NavLink>
            )}
            <span className="cp-new">
              <button className={`btn ${latest ? '' : 'primary'}`} onClick={() => void newChat(char.id, style)}>
                <MessageSquarePlus size={16} /> New chat
              </button>
              <NewChatStyle char={char} settings={settings} value={style} onChange={setStyle} />
            </span>
            <NavLink to={overlayRoute(`edit=${char.id}`)} className="btn" onGo={edit}>
              <Pencil size={15} /> Edit
            </NavLink>
          </div>
        </div>
      </section>

      {behind.length > 0 && (
        <div className="cp-form-note">
          <RefreshCw size={16} />
          <div>
            <b>
              This card is {behind.length === 1 ? 'one update' : behind.length + ' updates'} behind.
            </b>{' '}
            It was written before the app learned {behind.length === 1 ? 'this' : 'these things'} about describing a character: {behind.map((c) => c.title.charAt(0).toLowerCase() + c.title.slice(1)).join('; ')}.
          </div>
          <button className="btn small" onClick={update}>
            Update…
          </button>
        </div>
      )}

      <div className="cp-columns">
        <section className="cp-section cp-chats">
          <h2>
            <MessagesSquare size={16} /> Chats <span className="muted">{mine.length || ''}</span>
          </h2>
          {mine.length === 0 ? (
            <p className="muted small">None yet. A new chat opens on the scenario and the first message below.</p>
          ) : (
            <div className="cp-chat-list">
              {mine.map((c) => (
                <ChatRow key={c.id} chat={c} />
              ))}
            </div>
          )}
        </section>

        <section className="cp-section cp-card">
          <div className="cp-section-head">
            <h2>On the card</h2>
            <NavLink to={overlayRoute(`edit=${char.id}`)} className="cp-edit" onGo={edit}>
              <Pencil size={13} /> Edit
            </NavLink>
          </div>
          {filled.map((d) => (
            <Detail key={d.label} {...d} />
          ))}
          {empty.length > 0 && <p className="muted small cp-empty">Not filled in: {empty.join(', ')}.</p>}
          <p className="muted small cp-empty" title="What the app asks a card to say changes as it is learned what the models need. A card keeps the version of the form it was written for.">
            Character form: version {formVersionOf(char)} of {cardFormVersion()}
            {behind.length === 0 ? ' (up to date)' : ''}
          </p>

          {pictures.length > 0 && (
            <div className="cp-detail">
              <div className="cp-detail-label">Pictures</div>
              <div className="cp-pictures">
                {pictures.map((p) => (
                  <figure key={p.label} title={p.what} onClick={() => set({ lightbox: p.src })}>
                    <img src={p.src} alt="" draggable={false} loading="lazy" />
                    <figcaption>{p.label}</figcaption>
                  </figure>
                ))}
              </div>
            </div>
          )}

          <div className="cp-detail">
            <div className="cp-detail-label">Voice</div>
            <div className="cp-detail-text">{voice.length ? voice.join(' · ') : <span className="muted">None picked: replies are not read aloud.</span>}</div>
          </div>

          {persona && (
            <div className="cp-detail">
              <div className="cp-detail-label">
                You, with {called || 'this character'}
                <span className="hint"> · {personaOwn ? 'set for this character' : 'your persona from Settings'}</span>
              </div>
              <div className="cp-persona">
                {personaPicture && <img src={personaPicture} alt="" draggable={false} onClick={() => set({ lightbox: personaPicture })} />}
                <div className="cp-detail-text">
                  <b>{persona.name || 'No name'}</b>
                  {persona.description ? `\n${persona.description}` : ''}
                </div>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
