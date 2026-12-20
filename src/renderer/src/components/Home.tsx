import { useRef, useState } from 'react'
import { FileUp, Menu, MessageSquarePlus, Pencil, Plus, Sparkles } from 'lucide-react'
import GenerateDialog from './GenerateDialog'
import { useLayout } from '../useMobile'
import { useStore } from '../store'
import { avatarUrl } from '../lib'
import { characterRoute } from '../router'
import NavLink from './NavLink'
import Hint, { HintButton } from './Hint'
import SetupChecklist from './SetupChecklist'
import { setupSteps, showsChecklist } from '../../../shared/onboarding'

export default function Home(): React.JSX.Element {
  const { characters, chats, set, newChat, openCharacter, run, refresh, toast, onboarding, keys, settings, comfy } = useStore()
  // the setup checklist first; the hint card about this page once it is gone
  const checklist = !!keys && !!settings && showsChecklist(onboarding, setupSteps({ keys, settings, comfyOnline: comfy.online, characters: characters.length }))

  const layout = useLayout()
  const picker = useRef<HTMLInputElement>(null)
  const [generating, setGenerating] = useState(false)

  const importCards = (): void => picker.current?.click()
  const onPicked = async (files: FileList | null): Promise<void> => {
    if (!files?.length) return
    const imported = await run(window.api.chars.importCards([...files]))
    if (picker.current) picker.current.value = ''
    if (imported?.length) {
      await refresh()
      toast(`Imported ${imported.map((c) => c.name).join(', ')}`, 'info')
      if (imported.length === 1) set({ editing: imported[0] })
    }
  }

  const create = async (): Promise<void> => set({ editing: await window.api.chars.blank() })

  return (
    <div className="home">
      <input
        ref={picker}
        type="file"
        accept=".png,.json,image/png,application/json"
        multiple
        hidden
        onChange={(e) => void onPicked(e.target.files)}
      />
      {generating && (
        <GenerateDialog
          onCancel={() => setGenerating(false)}
          onDone={(draft) => {
            setGenerating(false)
            set({ editing: draft })
          }}
        />
      )}
      <header className="home-head">
        {layout !== 'desktop' && (
          <button className="icon-btn menu-btn" aria-label="Open chat list" onClick={() => set({ navOpen: true })}>
            <Menu size={18} />
          </button>
        )}
        <div className="home-title">
          <h1>Characters</h1>
          <p className="muted">Pick someone to talk to. Replies can come with a picture of the scene, a video and a voice, once those are set up.</p>
        </div>
        <div className="row gap">
          <HintButton id="home" />
          <button className="btn" onClick={importCards}>
            <FileUp size={16} /> Import card
          </button>
          <button className="btn" title="Write a whole character from one prompt" onClick={() => setGenerating(true)}>
            <Sparkles size={16} /> Generate
          </button>
          <button className="btn primary" onClick={() => void create()}>
            <Plus size={16} /> Create
          </button>
        </div>
      </header>

      <SetupChecklist onImport={importCards} onGenerate={() => setGenerating(true)} onCreate={() => void create()} />
      {!checklist && <Hint id="home" />}

      {characters.length === 0 && checklist ? null : characters.length === 0 ? (
        <div className="empty-state">
          <h2>No characters yet</h2>
          <p className="muted">
            Create one from scratch, or import a Tavern / Janitor-style character card (.png or .json).
          </p>
          <div className="row gap center">
            <button className="btn" onClick={importCards}>
              <FileUp size={16} /> Import card
            </button>
            <button className="btn" onClick={() => setGenerating(true)}>
              <Sparkles size={16} /> Generate from a prompt
            </button>
            <button className="btn primary" onClick={() => void create()}>
              <Plus size={16} /> Create character
            </button>
          </div>
        </div>
      ) : (
        <div className="char-grid">
          {characters.map((c) => {
            const url = avatarUrl(c.id, c.avatar)
            const count = chats.filter((x) => x.characterId === c.id).length
            return (
              <article key={c.id} className="char-card">
                {/* the card is a link to the character's page: who they are, and the chats with them */}
                <NavLink stretched to={characterRoute(c.id)} title="Open their page" aria-label={`${c.name || 'This character'}: their page and chats`} onGo={() => openCharacter(c.id)} />
                <div className="char-card-img">
                  {url ? <img src={url} alt="" draggable={false} /> : <div className="char-card-ph">{c.name.slice(0, 1)}</div>}
                  <div className="char-card-actions">
                    <button
                      className="icon-btn"
                      title="New chat"
                      onClick={(e) => {
                        e.stopPropagation()
                        void newChat(c.id)
                      }}
                    >
                      <MessageSquarePlus size={16} />
                    </button>
                    <button
                      className="icon-btn"
                      title="Edit"
                      onClick={(e) => {
                        e.stopPropagation()
                        set({ editing: c })
                      }}
                    >
                      <Pencil size={16} />
                    </button>
                  </div>
                </div>
                <div className="char-card-body">
                  <h3>{c.name || 'Unnamed'}</h3>
                  <p>{c.tagline || c.personality.slice(0, 110)}</p>
                  <div className="char-card-count">{count ? `${count} chat${count === 1 ? '' : 's'}` : 'No chats yet'}</div>
                  {c.tags.length > 0 && (
                    <div className="tags">
                      {c.tags.slice(0, 4).map((t) => (
                        <span key={t} className="tag">
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}
