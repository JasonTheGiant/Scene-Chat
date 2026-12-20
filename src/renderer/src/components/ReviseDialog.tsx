import { useState } from 'react'
import { Loader2, PenLine, X } from 'lucide-react'
import type { Character, ReviseField, ReviseResult } from '../../../shared/types'
import { errorText } from '../lib'
import TextDiff from './TextDiff'

const LABELS: Record<ReviseField, string> = {
  tagline: 'Tagline',
  tags: 'Tags',
  appearance: 'Physical description',
  personality: 'Personality & background',
  scenario: 'Scenario',
  firstMessage: 'First message',
  exampleDialogue: 'Example dialogue',
  systemPrompt: 'Direction for this character',
  imageStyle: 'Image style',
  referencePrompt: 'Identity caption (reference)'
}

/**
 * "Revise": one instruction rewrites every affected field. Results are reviewed here; accepted ones
 * go into the editor's draft (with Undo) — nothing is saved until the editor's Save.
 */
export default function ReviseDialog({
  draft,
  onApply,
  onCancel
}: {
  draft: Character
  onApply: (changes: ReviseResult['changes']) => void
  onCancel: () => void
}): React.JSX.Element {
  const [instruction, setInstruction] = useState('')
  const [replacement, setReplacement] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<ReviseResult | undefined>()
  const [accepted, setAccepted] = useState<Record<string, boolean>>({})

  const run = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const r = await window.api.chars.revise(draft, instruction, replacement)
      setResult(r)
      setAccepted(Object.fromEntries(r.changes.map((c) => [c.field, true])))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const picked = result?.changes.filter((c) => accepted[c.field]) ?? []
  const touchesIdentity = picked.some((c) => c.field === 'referencePrompt')

  return (
    <div className="candidate-backdrop">
      <div className="candidate variant">
        <div className="row gap-sm">
          <PenLine size={18} />
          <h3 className="spacer">Revise {draft.name || 'character'}</h3>
          <button className="icon-btn ghost" aria-label="Close" onClick={onCancel} disabled={busy}>
            <X size={16} />
          </button>
        </div>

        {!result ? (
          <>
            <label className="field">
              <span>What should change?</span>
              <textarea
                className="input"
                rows={3}
                autoFocus
                value={instruction}
                placeholder="e.g. remove all reference to rain and homelessness"
                onChange={(e) => setInstruction(e.target.value)}
                disabled={busy}
              />
            </label>
            <label className="field">
              <span>
                Replace with <em className="hint">— optional; leave empty and the model picks something that fits</em>
              </span>
              <textarea
                className="input"
                rows={2}
                value={replacement}
                placeholder="e.g. she rents a tiny studio above a bakery and works there"
                onChange={(e) => setReplacement(e.target.value)}
                disabled={busy}
              />
            </label>
            <p className="muted small">
              Every field is checked, including the identity caption copied into scene images. You'll review each change before it goes
              into the editor.
            </p>
            {error && <p className="gate-error">{error}</p>}
            <div className="row gap-sm end">
              <button className="btn" onClick={onCancel} disabled={busy}>
                Cancel
              </button>
              <button className="btn primary" onClick={() => void run()} disabled={busy || !instruction.trim()}>
                {busy ? (
                  <>
                    <Loader2 size={15} className="spin" /> Revising…
                  </>
                ) : (
                  'Revise'
                )}
              </button>
            </div>
          </>
        ) : (
          <>
            {result.changes.length === 0 ? (
              <p className="muted">Nothing on the card needed to change for that.</p>
            ) : (
              <>
                {result.plan && (
                  <div className="revise-plan">
                    <b>Replacement used everywhere:</b> {result.plan}
                  </div>
                )}
                <div className="variant-fields">
                  {result.changes.map((c) => (
                    <div key={c.field} className={`variant-field ${accepted[c.field] ? '' : 'off'}`}>
                      <label className="check">
                        <input type="checkbox" checked={!!accepted[c.field]} onChange={(e) => setAccepted((p) => ({ ...p, [c.field]: e.target.checked }))} />
                        <span>
                          <b>{LABELS[c.field]}</b> <em className="hint">— {c.reason}</em>
                        </span>
                      </label>
                      <TextDiff before={c.before} after={c.after} />
                    </div>
                  ))}
                </div>
                {touchesIdentity && (
                  <p className="muted small">
                    The identity caption changes, so the reference image no longer matches it exactly. Regenerate the reference ("From
                    description") after saving to bring them back in line.
                  </p>
                )}
              </>
            )}
            <div className="row gap-sm end">
              <button className="btn" onClick={() => setResult(undefined)}>
                Back
              </button>
              <button className="btn primary" disabled={!picked.length} onClick={() => onApply(picked)}>
                Apply {picked.length || ''} change{picked.length === 1 ? '' : 's'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
