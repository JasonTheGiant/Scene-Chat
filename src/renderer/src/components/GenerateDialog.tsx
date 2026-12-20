import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Loader2, Sparkles, X } from 'lucide-react'
import type { Character, Flourish } from '../../../shared/types'
import { errorText } from '../lib'
import { useStore } from '../store'

const LEVELS: [Flourish, string, string][] = [
  ['none', 'None', 'Just the beats of your prompt, plus the basics an image and an opening need.'],
  ['some', 'Some', 'Your beats, with a few specific details added where the prompt implies them.'],
  ['lot', 'A lot', 'A full card built around your beats: background, voice, a concrete opening scene.']
]

const LEVEL_KEY = 'scenechat.flourish'
const PROMPT_KEY = 'scenechat.generatePrompt'
const WHO_KEY = 'scenechat.generateWho'
const recall = (key: string): string => {
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}
const remember = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* private mode */
  }
}

/**
 * "Generate": one prompt in, a whole character draft out, opened in the editor to review and save.
 * "Who are you" is who you are to this character: the card is written for that relationship, and the
 * draft comes with your persona for it (the editor's "You, with this character"). Left empty, you are
 * your default persona, as before.
 */
export default function GenerateDialog({ onDone, onCancel }: { onDone: (draft: Character) => void; onCancel: () => void }): React.JSX.Element {
  const usual = useStore((st) => st.settings?.persona.name)?.trim()
  const [prompt, setPrompt] = useState(() => recall(PROMPT_KEY))
  const [who, setWho] = useState(() => recall(WHO_KEY))
  const [flourish, setFlourish] = useState<Flourish>(() => (LEVELS.find(([id]) => id === recall(LEVEL_KEY))?.[0] ?? 'some'))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ready = !!prompt.trim() && !busy

  const generate = async (): Promise<void> => {
    setBusy(true)
    setError('')
    remember(LEVEL_KEY, flourish)
    // kept until a draft comes back, so a failed attempt loses nothing
    remember(PROMPT_KEY, prompt)
    remember(WHO_KEY, who)
    try {
      const draft = await window.api.chars.generate(prompt, flourish, who.trim() || undefined)
      remember(PROMPT_KEY, '')
      remember(WHO_KEY, '')
      onDone(draft)
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  const onKey = (e: React.KeyboardEvent): void => {
    if (e.key === 'Enter' && e.ctrlKey && ready) void generate()
  }

  return createPortal(
    <div className="choice-backdrop">
      <div className="choice generate" role="dialog" aria-modal="true" aria-label="Generate a character">
        <div className="row gap-sm">
          <Sparkles size={18} />
          <h3 className="spacer">Generate a character</h3>
          <button className="icon-btn ghost" aria-label="Close" onClick={onCancel} disabled={busy}>
            <X size={16} />
          </button>
        </div>
        <label className="field">
          <span>Describe the character</span>
          <textarea
            className="input"
            rows={7}
            autoFocus
            disabled={busy}
            value={prompt}
            placeholder="Who they are, what they look like, how you meet. Name an art style here if you want one other than the default."
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={onKey}
          />
        </label>
        <label className="field">
          <span>
            Who are you? <em className="hint">— optional: who you are to this character. Left empty, you are your default persona{usual ? ` (${usual})` : ''}</em>
          </span>
          <textarea
            className="input"
            rows={3}
            disabled={busy}
            value={who}
            placeholder="e.g. her older brother’s best friend, back in town after five years"
            onChange={(e) => setWho(e.target.value)}
            onKeyDown={onKey}
          />
        </label>
        <div className="field">
          <span>Flourish</span>
          <div className="segmented">
            {LEVELS.map(([id, label]) => (
              <button key={id} className={flourish === id ? 'active' : ''} disabled={busy} onClick={() => setFlourish(id)}>
                {label}
              </button>
            ))}
          </div>
          <p className="muted small">{LEVELS.find(([id]) => id === flourish)?.[2]}</p>
        </div>
        <p className="muted small">
          {who.trim()
            ? 'The card is written for who you are to them, and your persona for this character (name, role, looks) is written with it: in the editor under “You, with this character”. '
            : ''}
          Example dialogue and author instructions are left blank. Nothing is saved until you save the character in the editor.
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
