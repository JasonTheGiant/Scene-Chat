import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Sparkles } from 'lucide-react'
import { asksExperience, showsWelcome, type ChatExperience, type ModelsExperience } from '../../../shared/onboarding'
import { useStore } from '../store'

export const CHAT_CHOICES: { id: ChatExperience; label: string }[] = [
  { id: 'new', label: 'New to it' },
  { id: 'used', label: 'I have' }
]
export const MODELS_CHOICES: { id: ModelsExperience; label: string }[] = [
  { id: 'new', label: 'New to it' },
  { id: 'some', label: 'A little' },
  { id: 'expert', label: 'I run ComfyUI and know my model files' }
]

/** A row of buttons of which one is picked. */
export function Pick<T extends string>({ choices, value, onPick, label }: { choices: { id: T; label: string }[]; value: T | undefined; onPick: (id: T) => void; label: string }): React.JSX.Element {
  return (
    <div className="xp-pick" role="radiogroup" aria-label={label}>
      {choices.map((c) => (
        <button key={c.id} type="button" role="radio" aria-checked={value === c.id} className={`xp-choice ${value === c.id ? 'on' : ''}`} onClick={() => onPick(c.id)}>
          {c.label}
        </button>
      ))}
    </div>
  )
}

/**
 * The questions of the first start (shared/onboarding.ts, Experience): how well the new owner knows
 * character chat and models. The answers decide how much the setup checklist and the hint cards
 * explain, which way to pictures leads, and whether the hint cards show by themselves. Skipped: the
 * defaults. Asked once, on every device until it is answered on one; changed later in
 * Settings → Help & guides. Settings then opens on the keys when there is nothing to write with yet.
 */
export default function ExperienceDialog(): React.JSX.Element | null {
  const { onboarding, ready, needsAuth, run, set, openKeysIfMissing } = useStore()
  const [chat, setChat] = useState<ChatExperience>()
  const [models, setModels] = useState<ModelsExperience>()
  const [busy, setBusy] = useState(false)
  if (!ready || needsAuth || !asksExperience(onboarding) || showsWelcome(onboarding)) return null

  const done = async (answer?: { chat: ChatExperience; models: ModelsExperience }): Promise<void> => {
    setBusy(true)
    const next = await run(window.api.onboarding.experience(answer))
    setBusy(false)
    if (!next) return
    set({ onboarding: next })
    openKeysIfMissing()
  }

  return createPortal(
    <div className="choice-backdrop">
      <div className="choice xp" role="dialog" aria-modal="true" aria-labelledby="xp-title">
        <div className="first-time-mark">
          <Sparkles size={15} /> Welcome to Scene Chat
        </div>
        <h3 id="xp-title">Two quick questions</h3>
        <p className="muted">So that the app explains as much as you need, and no more. You can change the answers later in Settings → Help &amp; guides.</p>

        <div className="xp-q">
          <p className="xp-label">Have you used character-chat apps before?</p>
          <Pick label="Character-chat apps" choices={CHAT_CHOICES} value={chat} onPick={setChat} />
        </div>
        <div className="xp-q">
          <p className="xp-label">How well do you know picture models and ComfyUI?</p>
          <Pick label="Picture models and ComfyUI" choices={MODELS_CHOICES} value={models} onPick={setModels} />
        </div>

        <div className="choice-buttons">
          <button className="btn ghost" disabled={busy} onClick={() => void done()}>
            Skip
          </button>
          <button className="btn primary" disabled={busy || !chat || !models} onClick={() => chat && models && void done({ chat, models })}>
            Continue
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
