import { useEffect, useState } from 'react'
import { KeyRound, RefreshCw } from 'lucide-react'
import { paneAlone, useStore } from './store'
import { submitAccessKey } from './api'
import { useLayout } from './useMobile'
import { startRouter } from './router'
import { usePullToRefresh } from './usePullToRefresh'
import Sidebar from './components/Sidebar'
import Home from './components/Home'
import ChatView from './components/ChatView'
import CharacterPage from './components/CharacterPage'
import ChatsView from './components/ChatsView'
import FirstTime from './components/FirstTime'
import ExperienceDialog from './components/ExperienceDialog'
import GuideViewer from './components/GuideViewer'
import Welcome from './components/Welcome'
import LabView from './components/LabView'
import ResourcesView from './components/ResourcesView'
import RulesView from './components/RulesView'
import StylesView from './components/StylesView'
import Lightbox from './components/Lightbox'
import ScenePanel from './components/ScenePanel'
import CharacterEditor from './components/CharacterEditor'
import SettingsDialog from './components/SettingsDialog'

/** First visit from another device: ask for the access key shown on the desktop. */
function AccessGate(): React.JSX.Element {
  const { load } = useStore()
  const [key, setKey] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (): Promise<void> => {
    setBusy(true)
    setError('')
    const ok = await submitAccessKey(key).catch(() => false)
    setBusy(false)
    if (ok) await load()
    else setError('That key is not right. It is shown in the Scene Chat window on your desktop, and in Settings → Phone & other devices.')
  }
  return (
    <div className="gate">
      <form
        className="gate-card"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <KeyRound size={28} />
        <h1>Scene Chat</h1>
        <p className="muted">Enter the access key from your desktop to use Scene Chat on this device. You only need to do this once.</p>
        <input
          className="input gate-input"
          autoFocus
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="access key"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        {error && <p className="gate-error">{error}</p>}
        <button className="btn primary block" disabled={busy || !key.trim()}>
          Continue
        </button>
      </form>
    </div>
  )
}

export default function App(): React.JSX.Element {
  const { ready, needsAuth, chat, characters, characterPage, chatsOpen, startOpen, editing, settingsOpen, toasts, ui, navOpen, sceneOpen, labOpen, modelsOpen, rulesOpen, stylesOpen, init, set } = useStore()
  const layout = useLayout()
  const pullIndicator = usePullToRefresh()
  const drawer = layout !== 'desktop' // chat list slides out
  const overlay = layout === 'phone' // scene panel covers the chat
  // the left pane alone: what the installed app opens on, on a phone or a tablet (launch.ts). No page is drawn beside it or under it.
  const start = paneAlone({ startOpen, chat, characterPage, chatsOpen, labOpen, modelsOpen, rulesOpen, stylesOpen }, layout)

  useEffect(() => {
    void init()
  }, [init])

  // browser Back / Android back gesture walks the app (see router.ts)
  useEffect(() => {
    if (ready) void startRouter()
  }, [ready])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') set({ lightbox: undefined, navOpen: false })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [set])

  if (needsAuth) return <AccessGate />
  if (!ready) return <div className="splash">Scene Chat</div>

  const showScene = !labOpen && !modelsOpen && !rulesOpen && !stylesOpen && chat && (overlay ? sceneOpen : ui.showScene)
  // a character's page, while that character exists
  const pageOf = characterPage ? characters.find((c) => c.id === characterPage) : undefined

  return (
    <div className={`app layout-${layout} ${navOpen ? 'nav-open' : ''} ${start ? 'at-start' : ''} ${showScene ? 'with-scene' : ''}`}>
      <Sidebar />
      {drawer && navOpen && !start && <div className="nav-backdrop" onClick={() => set({ navOpen: false })} />}
      <main className="main">{start ? null : modelsOpen ? <ResourcesView /> : rulesOpen ? <RulesView /> : stylesOpen ? <StylesView /> : labOpen ? <LabView /> : chat ? <ChatView key={chat.id} /> : pageOf ? <CharacterPage key={pageOf.id} char={pageOf} /> : chatsOpen ? <ChatsView /> : <Home />}</main>
      {showScene && <ScenePanel key={chat.id} />}

      {editing && <CharacterEditor key={editing.id} initial={editing} />}
      {settingsOpen && <SettingsDialog />}
      <Lightbox />
      <FirstTime />
      <Welcome />
      <ExperienceDialog />
      <GuideViewer />
      <div className="pull-indicator" ref={pullIndicator} aria-hidden>
        <RefreshCw size={18} />
      </div>
      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  )
}
