import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Loader2, Sparkles, X } from 'lucide-react'
import type { Character, PersonaDraft } from '../../../shared/types'
import { chatNameOf } from '../../../shared/names'
import { errorText } from '../lib'

/**
 * "Generate" for the user's persona: one prompt in, name / who they are / appearance out, for review
 * in the form it was opened from. With a card it writes the persona for that character: the card gives
 * the role (so the prompt is optional), and an empty name or appearance keeps the default persona's.
 */
export default function PersonaGenerateDialog({
  card,
  onDone,
  onCancel
}: {
  card?: Character
  onDone: (draft: PersonaDraft) => void
  onCancel: () => void
}): React.JSX.Element {
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const who = chatNameOf(card) || 'this character'
  const hasCard = !!card && !!(card.name.trim() || card.scenario.trim() || card.personality.trim())
  const ready = !busy && (hasCard || !!prompt.trim())

  const generate = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      onDone(await window.api.persona.generate(prompt, hasCard ? card : undefined))
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }

  return createPortal(
    <div className="choice-backdrop">
      <div className="choice generate" role="dialog" aria-modal="true" aria-label="Generate your persona">
        <div className="row gap-sm">
          <Sparkles size={18} />
          <h3 className="spacer">{hasCard ? `Generate your persona with ${who}` : 'Generate your persona'}</h3>
          <button className="icon-btn ghost" aria-label="Close" onClick={onCancel} disabled={busy}>
            <X size={16} />
          </button>
        </div>
        <label className="field">
          <span>
            Describe who you are{hasCard ? ` to ${who}` : ''} {hasCard && <em className="hint">— optional: left empty, your role is taken from the card</em>}
          </span>
          <textarea
            className="input"
            rows={5}
            autoFocus
            disabled={busy}
            value={prompt}
            placeholder={
              hasCard
                ? 'e.g. her older brother’s best friend, back in town after five years. Describe your looks here only if they differ from your default persona.'
                : 'Who you are and what you look like: age, build, hair, what you usually wear.'
            }
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.ctrlKey && ready) void generate()
            }}
          />
        </label>
        <p className="muted small">
          {hasCard
            ? 'Writes your name, role and physical description for this character. A name or description left empty keeps your default persona’s. '
            : 'Writes your name, who you are and your physical description. '}
          No personality is written: that is yours to play. Nothing is saved until you save.
        </p>
        {error && <p className="gate-error">{error}</p>}
        <div className="choice-buttons">
          <button className="btn" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => void generate()} disabled={!ready}>
            {busy ? (
              <>
                <Loader2 size={15} className="spin" /> Writing…
              </>
            ) : (
              'Generate'
            )}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
