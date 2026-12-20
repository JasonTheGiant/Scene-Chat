import { useEffect } from 'react'
import { Boxes, Clapperboard, FlaskConical, MessagesSquare, Palette, Plus, Power, ScrollText, Settings, Trash2, Users } from 'lucide-react'
import { resourceKind } from '../../../shared/resources'
import { balanceLevel, balanceText, type Balance } from '../../../shared/types'
import { paneAlone, useStore } from '../store'
import { layoutNow } from '../useMobile'
import Avatar from './Avatar'
import { chatTitle, errorText } from '../lib'
import { chatRoute, CHATS_ROUTE, HOME_ROUTE, labRoute, MODELS_ROUTE, overlayRoute, RULES_ROUTE, styleRoute, STYLES_ROUTE } from '../router'
import NavLink from './NavLink'

function ago(t: number): string {
  const s = (Date.now() - t) / 1000
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}

/** A model id without its vendor or "local:" in front: what fits on a row. */
const shortModel = (id: string): string => id.replace(/^(local|comfy):/, '').split('/').pop() ?? id

/** A balance row's tooltip: what is left of what, what went today, when it starts over, and what a click does. */
function balanceTitle(b: Balance): string {
  const amount = (v: number): string => balanceText({ ...b, remaining: v })
  const lines: string[] = []
  if (b.remaining === undefined) lines.push(`${b.name} did not say what is left.`)
  else {
    const level = balanceLevel(b)
    // "$22.34 left of $150.00 bought", "1,239 of 20,323 credits left for this period"
    const left =
      b.total === undefined
        ? `${balanceText(b)} left`
        : b.unit === 'usd'
          ? `${balanceText(b)} left of ${amount(b.total)} bought`
          : `${Math.round(b.remaining).toLocaleString('en-US')} of ${amount(b.total)} left for this period`
    lines.push(`${b.name}: ${left}.${level === 'empty' ? ' Nearly nothing: the next call may be refused.' : level === 'low' ? ' Running low.' : ''}`)
  }
  if (b.today !== undefined) lines.push(`Spent today: ${amount(b.today)}.`)
  if (b.resetsAt) lines.push(`Starts over on ${new Date(b.resetsAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}.`)
  if (b.error) lines.push(`The last look failed (${b.error})${b.remaining === undefined ? '.' : `, so this is from ${new Date(b.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}.`}`)
  lines.push('Click to open the account page.')
  return lines.join('\n')
}

/** The words the Models view uses, each with what it means: for someone who knows prompting, and not how the models work. */
const kindOf = (folder: string): { label: string; what: string } => resourceKind({ kind: 'file', folder })
const MODEL_WORDS: { label: string; what: string }[] = [
  { label: 'Set', what: 'The models that do one job together. A picture or a video is never made by one file: it takes a main model and the helpers it was trained with.' },
  { label: 'Workflow', what: 'A recipe for one set: which files are loaded and in what order they work. The lab builds and tests one before it is used.' },
  kindOf('diffusion_models'),
  kindOf('loras'),
  kindOf('text_encoders'),
  kindOf('vae'),
  kindOf('upscale_models'),
  kindOf('frame_interpolation'),
  resourceKind({ kind: 'text' }),
  { label: 'Online', what: 'The model runs at a service you pay per use. Nothing of it is on your disk.' },
  { label: 'Keep / May go', what: 'Your marks. Keep: the lab can never ask to delete it. May go: it may be offered for deletion when room is needed. The lab always asks first.' }
]

/** Where each layer of what the models are told is kept, from the most general to the most specific: the Rules view's left pane. */
const RULE_LAYERS: { label: string; where: string }[] = [
  { label: 'Every story', where: 'Your own rules, at the top of this page.' },
  { label: 'A kind of story', where: 'A tag you put on a chat, and the rulesets of it. On this page.' },
  { label: 'A kind of moment', where: 'A tag the director finds true of a turn (a fight, a tender scene), and the rulesets of it. On this page.' },
  { label: 'A character', where: 'On their card: "Direction for this character". Open the character and press Edit.' },
  { label: 'A chat', where: "Its own direction and its tags: the sliders button in the chat's header." },
  { label: 'One turn', where: 'Direct, the switch under the send buttons: it asks what you want of that reply.' }
]

/**
 * The left pane. Its sections (Characters, Chats, Lab, Styles, Models, Rules) each have a colour of their own, and
 * what is under them belongs to the section that is open, in that section's colour: the chats, the lab's
 * sessions, or how to read the list of models. Chats is the page that lists every chat; a chat that is
 * open, the gallery and a character's page are Characters.
 */
export default function Sidebar(): React.JSX.Element {
  const { chats, characters, chat, chatsOpen, comfy, balances, labOpen, modelsOpen, rulesOpen, stylesOpen, stylePage, styleList, labSession, labSessions, openChat, openChats, openLab, openModels, openRules, openStyles, openSettings, set, run, refresh, toast } = useStore()
  const byId = new Map(characters.map((c) => [c.id, c]))
  const section = modelsOpen ? 'models' : rulesOpen ? 'rules' : stylesOpen ? 'styles' : labOpen ? 'lab' : chatsOpen ? 'chats' : 'characters'
  // the styles by name, for the pane while the Styles view is open
  useEffect(() => {
    if (section === 'styles' && !styleList) void window.api.styles.list().then((l) => set({ styleList: l.map((x) => ({ id: x.id, name: x.name })) }), () => undefined)
  }, [section, styleList, set])
  // the lab opens on the session it was left on, or else on the most recent one
  const labTarget = labSession ?? labSessions[0]?.id

  const remove = async (id: string): Promise<void> => {
    if (!confirm('Delete this chat, its images and audio?')) return
    await run(window.api.chats.remove(id))
    if (chat?.id === id) await openChat(undefined)
    await refresh()
  }

  const removeSession = async (id: string): Promise<void> => {
    if (!confirm('Delete this lab session and the images it made? Downloaded models stay.')) return
    try {
      await window.api.lab.remove(id)
      const now = useStore.getState()
      set({ labSessions: now.labSessions.filter((x) => x.id !== id), ...(now.labSession === id ? { labSession: undefined } : {}) })
    } catch (e) {
      toast(errorText(e))
    }
  }

  const vram = comfy.vramTotal ? `${((comfy.vramTotal - (comfy.vramFree ?? 0)) / 2 ** 30).toFixed(1)}/${(comfy.vramTotal / 2 ** 30).toFixed(0)} GB` : ''

  return (
    <aside className={`sidebar in-${section}`}>
      <div className="brand">
        <Clapperboard size={20} />
        <span>Scene Chat</span>
      </div>

      {/* The sections. Links, so a middle click or the right-click menu opens them in a new tab. */}
      <nav className="side-sections">
        {/* Always the gallery, from anywhere: a chat left open under the lab is one tap away in the list of chats. */}
        <NavLink
          to={HOME_ROUTE}
          className={`nav-item hue-characters ${section === 'characters' ? 'active' : ''}`}
          aria-current={section === 'characters' ? 'true' : undefined}
          title="Your characters and the chats with them"
          onGo={() => void openChat(undefined)}
        >
          <Users size={17} /> Characters
        </NavLink>
        <NavLink
          to={CHATS_ROUTE}
          className={`nav-item hue-chats ${section === 'chats' ? 'active' : ''}`}
          aria-current={section === 'chats' ? 'true' : undefined}
          title="Every chat, with whoever it is with"
          onGo={() => (section === 'chats' ? set({ navOpen: false }) : openChats())}
        >
          <MessagesSquare size={17} /> Chats
        </NavLink>
        <NavLink
          to={labRoute(labTarget)}
          className={`nav-item hue-lab ${section === 'lab' ? 'active' : ''}`}
          aria-current={section === 'lab' ? 'true' : undefined}
          title="Models, LoRAs and test renders, run by the orchestrator"
          onGo={() => {
            if (labOpen && !modelsOpen && !rulesOpen && !stylesOpen) return set({ navOpen: false })
            useStore.getState().stopAudio()
            // from the pane alone (what the installed app opens on) the pane stays too: slid out over the lab, with the lab's sessions
            const alone = paneAlone(useStore.getState(), layoutNow())
            set({ labOpen: true, modelsOpen: false, rulesOpen: false, stylesOpen: false, labSession: labTarget, sceneOpen: false, ...(alone ? { navOpen: true } : {}) })
          }}
        >
          <FlaskConical size={17} /> Lab
        </NavLink>
        <NavLink
          to={STYLES_ROUTE}
          className={`nav-item hue-styles ${section === 'styles' ? 'active' : ''}`}
          aria-current={section === 'styles' ? 'true' : undefined}
          title="The styles a chat is made in: its rules, its picture model and its video model"
          onGo={() => (stylesOpen && !stylePage ? set({ navOpen: false }) : openStyles())}
        >
          <Palette size={17} /> Styles
        </NavLink>
        <NavLink
          to={MODELS_ROUTE}
          className={`nav-item hue-models ${section === 'models' ? 'active' : ''}`}
          aria-current={section === 'models' ? 'true' : undefined}
          title="Everything installed: what is in use, what is set aside, and what you marked to keep"
          onGo={() => (modelsOpen ? set({ navOpen: false }) : openModels())}
        >
          <Boxes size={17} /> Models
        </NavLink>
        <NavLink
          to={RULES_ROUTE}
          className={`nav-item hue-rules ${section === 'rules' ? 'active' : ''}`}
          aria-current={section === 'rules' ? 'true' : undefined}
          title="What the models are told: your rules, and the rules for kinds of story and moment"
          onGo={() => (rulesOpen ? set({ navOpen: false }) : openRules())}
        >
          <ScrollText size={17} /> Rules
        </NavLink>
      </nav>

      {section === 'characters' || section === 'chats' ? (
        <div className={`side-pane hue-${section}`}>
          <div className="side-pane-head">
            <span className="side-label">Chats</span>
            <NavLink
              to={overlayRoute('edit=new')}
              className="side-new"
              onGo={() => void window.api.chars.blank().then((blank) => set({ editing: blank, navOpen: false }))}
            >
              <Plus size={14} /> New character
            </NavLink>
          </div>
          <div className="chat-list">
            {chats.length === 0 && <div className="side-empty">No chats yet. Pick a character to begin.</div>}
            {chats.map((c) => {
              const ch = byId.get(c.characterId)
              return (
                <div key={c.id} className={`chat-item ${chat?.id === c.id ? 'active' : ''}`}>
                  <NavLink stretched to={chatRoute(c.id)} aria-label={`${ch?.name ?? 'Unknown'} · ${chatTitle(c.title)}`} onGo={() => void openChat(c.id)} />
                  <Avatar char={ch} size={36} />
                  <div className="chat-item-body">
                    <div className="chat-item-top">
                      <span className="chat-item-title">
                        {ch?.name ?? 'Unknown'} · {chatTitle(c.title)}
                      </span>
                      <span className="chat-item-time">{ago(c.updatedAt)}</span>
                    </div>
                    <div className="chat-item-preview">{c.preview || '…'}</div>
                  </div>
                  <button className="icon-btn ghost chat-item-del" title="Delete chat" onClick={() => void remove(c.id)}>
                    <Trash2 size={14} />
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      ) : section === 'lab' ? (
        <div className="side-pane hue-lab">
          <div className="side-pane-head">
            <span className="side-label">Sessions</span>
            <NavLink to={labRoute()} className="side-new" onGo={() => openLab(undefined)}>
              <Plus size={14} /> New session
            </NavLink>
          </div>
          <div className="chat-list">
            {labSessions.length === 0 && <div className="side-empty">No sessions yet. Tell the lab what to do to begin one.</div>}
            {labSessions.map((x) => (
              <div key={x.id} className={`chat-item ${labSession === x.id ? 'active' : ''}`}>
                <NavLink stretched to={labRoute(x.id)} aria-label={x.title} onGo={() => openLab(x.id)} />
                <div className={`session-badge ${x.status}`}>
                  <FlaskConical size={17} />
                </div>
                <div className="chat-item-body">
                  <div className="chat-item-top">
                    <span className="chat-item-title">{x.title}</span>
                    <span className="chat-item-time">{ago(x.updatedAt)}</span>
                  </div>
                  <div className={`chat-item-preview session-state ${x.status}`}>
                    {x.status === 'running' ? 'Working…' : x.status === 'waiting' ? 'Waiting for your answer' : shortModel(x.model) || 'No model'}
                  </div>
                </div>
                <button className="icon-btn ghost chat-item-del" title="Delete session" onClick={() => void removeSession(x.id)}>
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : section === 'styles' ? (
        <div className="side-pane hue-styles">
          <div className="side-pane-head">
            <span className="side-label">Styles</span>
          </div>
          <div className="chat-list">
            {(styleList ?? []).map((x) => (
              <div key={x.id} className={`chat-item ${stylePage === x.id ? 'active' : ''}`}>
                <NavLink stretched to={styleRoute(x.id)} aria-label={x.name} onGo={() => openStyles(x.id)} />
                <div className="session-badge">
                  <Palette size={17} />
                </div>
                <div className="chat-item-body">
                  <div className="chat-item-top">
                    <span className="chat-item-title">{x.name}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : section === 'rules' ? (
        <div className="side-pane hue-rules">
          <div className="side-pane-head">
            <span className="side-label">From general to specific</span>
          </div>
          <ol className="rules-layers chat-list">
            {RULE_LAYERS.map((l) => (
              <li key={l.label}>
                <b>{l.label}</b>
                <span>{l.where}</span>
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <div className="side-pane hue-models">
          <div className="side-pane-head">
            <span className="side-label">Words on this page</span>
          </div>
          <dl className="res-gloss chat-list">
            {MODEL_WORDS.map((w) => (
              <div key={w.label}>
                <dt>{w.label}</dt>
                <dd>{w.what}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      <div className="side-footer">
        <div className="comfy-pill" title={comfy.online ? `${comfy.device ?? ''}` : (comfy.error ?? 'ComfyUI offline')}>
          <span className={`dot ${comfy.online ? 'on' : 'off'}`} />
          <span className="comfy-label">
            ComfyUI {comfy.online ? (comfy.queue ? `· ${comfy.queue} queued` : `· ${vram}`) : comfy.starting ? 'starting…' : 'offline'}
          </span>
          {!comfy.online && !comfy.starting && (
            <button className="icon-btn ghost" title="Launch Comfy Desktop" onClick={() => void run(window.api.comfy.launch())}>
              <Power size={14} />
            </button>
          )}
        </div>
        {/* What the accounts the app pays from have left: a row per service that has a key, each a link to where it is topped up. */}
        {balances.length > 0 && (
          <div className="balances">
            {balances.map((b) => (
              <a key={b.id} className={`balance ${balanceLevel(b)} ${b.error ? 'stale' : ''}`} href={b.link} target="_blank" rel="noreferrer" title={balanceTitle(b)}>
                <span className="balance-name">{b.name}</span>
                <span className="balance-amount">{balanceText(b)}</span>
              </a>
            ))}
          </div>
        )}
        <NavLink to={overlayRoute('settings')} className="nav-item" onGo={() => openSettings()}>
          <Settings size={17} /> Settings
        </NavLink>
      </div>
    </aside>
  )
}
