import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Lightbulb } from 'lucide-react'
import { asksExperience, pendingFirstTime } from '../../../shared/onboarding'
import { useStore } from '../store'

/**
 * A first-time question (shared/onboarding.ts): something the app does by itself has happened for
 * the first time, and the owner is told what and why and asked whether to keep it. Shown in the
 * view it is about, on every device, until it is answered on one of them. "Not now" puts it away on
 * this page only: it is asked again the next time the app is opened.
 */
export default function FirstTime(): React.JSX.Element | null {
  const { onboarding, labOpen, modelsOpen, rulesOpen, stylesOpen, chat, settingsOpen, editing, run, set, toast, openSettings } = useStore()
  const [later, setLater] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  // not over another dialog, nor before the questions of the first start: the question waits until that is closed
  if (settingsOpen || editing || asksExperience(onboarding)) return null
  const view = modelsOpen || rulesOpen || stylesOpen ? 'other' : labOpen ? 'lab' : chat ? 'chat' : 'other'
  const pending = pendingFirstTime(onboarding && { ...onboarding, firsts: Object.fromEntries(Object.entries(onboarding.firsts).filter(([id]) => !later.includes(id))) }, view)
  if (!pending) return null
  const { def, record } = pending

  const answer = async (choice: string): Promise<void> => {
    setBusy(true)
    const next = await run(window.api.onboarding.answer(def.id, choice))
    setBusy(false)
    if (!next) return
    set({ onboarding: next })
    const goTo = def.choices.find((c) => c.id === choice)?.settings
    if (goTo) openSettings(goTo)
    else toast(`Noted. You can change this in ${def.later}.`, 'info')
  }

  return createPortal(
    <div className="choice-backdrop">
      <div className="choice first-time" role="dialog" aria-modal="true" aria-label={def.title}>
        <div className="first-time-mark">
          <Lightbulb size={15} /> First time this happened
        </div>
        <h3>{def.title}</h3>
        <p>{def.text}</p>
        {record.detail && <p className="first-time-detail">{record.detail}</p>}
        <p className="muted small">Whatever you pick, you can change it later: {def.later}.</p>
        <div className="choice-buttons">
          <button className="btn ghost" disabled={busy} onClick={() => setLater([...later, def.id])}>
            Not now
          </button>
          {def.choices
            .filter((c) => !c.primary)
            .map((c) => (
              <button key={c.id} className="btn" disabled={busy} onClick={() => void answer(c.id)}>
                {c.label}
              </button>
            ))}
          {def.choices
            .filter((c) => c.primary)
            .map((c) => (
              <button key={c.id} className="btn primary" autoFocus disabled={busy} onClick={() => void answer(c.id)}>
                {c.label}
              </button>
            ))}
        </div>
      </div>
    </div>,
    document.body
  )
}
