import { useState } from 'react'
import { Check, Loader2, RefreshCw, X } from 'lucide-react'
import type { Character, FormUpdateResult, ReviseField } from '../../../shared/types'
import { cardFormVersion, formVersionOf, pendingFormChanges, type CardFormChange } from '../../../shared/cardform'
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
  referencePrompt: 'Identity caption (copied into every picture)'
}

const day = (date: string): string => new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

/** A field of a card set to a text, as the editor keeps it. */
const withField = (c: Character, field: ReviseField, text: string): Character =>
  field === 'tags' ? { ...c, tags: text.split(',').map((t) => t.trim()).filter(Boolean) } : { ...c, [field]: text }

/**
 * Brings a card up to the character form as it stands now (shared/cardform.ts): one pass of the
 * model per version the card is behind, oldest first. Each pass shows what it would change, and the
 * owner takes it, takes part of it or leaves the card as it is; the next pass works on the result.
 * What is taken goes into the editor's draft, with the card's version: nothing is saved until Save.
 */
export default function FormUpdateDialog({
  draft,
  onDone,
  onCancel
}: {
  draft: Character
  /** The card as the updates left it, and the fields they changed (to offer Undo on each). */
  onDone: (card: Character, changed: ReviseField[]) => void
  onCancel: () => void
}): React.JSX.Element {
  const [work, setWork] = useState<Character>(draft)
  const [changed, setChanged] = useState<ReviseField[]>([])
  const [step, setStep] = useState<'list' | 'running' | 'review' | 'done'>('list')
  const [result, setResult] = useState<FormUpdateResult | undefined>()
  const [accepted, setAccepted] = useState<Record<string, boolean>>({})
  const [error, setError] = useState('')

  const pending = pendingFormChanges(work)
  const all = pendingFormChanges(draft)
  const next: CardFormChange | undefined = pending[0]
  const current = result ? all.find((c) => c.version === result.version) : undefined
  const position = (version: number): string => `${all.findIndex((c) => c.version === version) + 1} of ${all.length}`

  const run = async (change: CardFormChange, card: Character): Promise<void> => {
    setStep('running')
    setError('')
    try {
      const r = await window.api.chars.formUpdate(card, change.version)
      setResult(r)
      setAccepted(Object.fromEntries(r.changes.map((c) => [c.field, true])))
      setStep('review')
    } catch (e) {
      setError(errorText(e))
      setStep(result ? 'review' : 'list')
    }
  }

  /** Takes the ticked changes of this pass, marks the card as updated for its version, and goes on to the next pass or ends. */
  const take = (): void => {
    if (!result) return
    const picked = result.changes.filter((c) => accepted[c.field])
    let card: Character = { ...work, formVersion: result.version }
    for (const c of picked) card = withField(card, c.field, c.after)
    setWork(card)
    setChanged((before) => [...new Set([...before, ...picked.map((c) => c.field)])])
    setResult(undefined)
    const rest = pendingFormChanges(card)
    if (rest.length) void run(rest[0], card)
    else setStep('done')
  }

  const moved = formVersionOf(work) !== formVersionOf(draft)
  const close = (): void => (moved ? onDone(work, changed) : onCancel())
  const picked = result?.changes.filter((c) => accepted[c.field]) ?? []
  const last = pending.length <= 1

  return (
    <div className="candidate-backdrop">
      <div className="candidate variant form-update">
        <div className="row gap-sm">
          <RefreshCw size={18} />
          <h3 className="spacer">Update {draft.name || 'character'}</h3>
          <button className="icon-btn ghost" aria-label="Close" onClick={close} disabled={step === 'running'}>
            <X size={16} />
          </button>
        </div>

        {step === 'list' && (
          <>
            <p className="muted small">
              This card was written for version {formVersionOf(draft)} of the character form, and the form is now at version {cardFormVersion()}. Since then the app has
              learned {all.length === 1 ? 'one thing' : `${all.length} things`} about what a card should say. Each update is one pass over the card, oldest first: you see
              what it would change before anything goes into the editor.
            </p>
            <ol className="form-changes">
              {all.map((c) => (
                <li key={c.version}>
                  <div className="form-change-head">
                    <span className="form-version">Version {c.version}</span>
                    <span className="muted small">{day(c.date)}</span>
                  </div>
                  <b>{c.title}</b>
                  <div className="muted small">{c.why}</div>
                </li>
              ))}
            </ol>
            {error && <p className="gate-error">{error}</p>}
            <div className="row gap-sm end">
              <button className="btn" onClick={onCancel}>
                Not now
              </button>
              {next && (
                <button className="btn primary" onClick={() => void run(next, work)}>
                  {all.length === 1 ? 'Update the card' : `Start with version ${next.version}`}
                </button>
              )}
            </div>
          </>
        )}

        {step === 'running' && next && (
          <div className="form-running">
            <Loader2 size={18} className="spin" />
            <div>
              <b>
                Update {position(next.version)}: version {next.version}
              </b>
              <div className="muted small">{next.title}. Reading the card and writing what it needs…</div>
            </div>
          </div>
        )}

        {step === 'review' && result && current && (
          <>
            <div className="form-change-head">
              <span className="form-version">
                Update {position(current.version)} · version {current.version}
              </span>
            </div>
            <b>{current.title}</b>
            {result.changes.length === 0 ? (
              <p className="muted">Nothing needs to change: the card already says this.</p>
            ) : (
              <>
                {result.plan && (
                  <div className="revise-plan">
                    <b>Decided for this character:</b> {result.plan}
                  </div>
                )}
                <div className="variant-fields">
                  {result.changes.map((c) => (
                    <div key={c.field} className={`variant-field ${accepted[c.field] ? '' : 'off'}`}>
                      <label className="check">
                        <input type="checkbox" checked={!!accepted[c.field]} onChange={(e) => setAccepted((p) => ({ ...p, [c.field]: e.target.checked }))} />
                        <span>
                          <b>{LABELS[c.field]}</b> {c.reason && <em className="hint">— {c.reason}</em>}
                        </span>
                      </label>
                      <TextDiff before={c.before} after={c.after} />
                    </div>
                  ))}
                </div>
                <p className="muted small">Untick what you do not want. With nothing ticked the card stays as it is and still counts as updated for this version.</p>
              </>
            )}
            {error && <p className="gate-error">{error}</p>}
            <div className="row gap-sm end">
              <button className="btn" onClick={close} title="Keeps what the updates before this one put into the card, and leaves this one for later">
                Stop here
              </button>
              {result.changes.length > 0 && (
                <button className="btn" onClick={() => void run(current, work)}>
                  Try again
                </button>
              )}
              <button className="btn primary" onClick={take}>
                {result.changes.length === 0 ? (last ? 'Mark as up to date' : 'Go on to the next update') : `${picked.length ? `Use ${picked.length === result.changes.length ? 'this' : `${picked.length} of ${result.changes.length}`}` : 'Keep the card as it is'}${last ? '' : ' and go on'}`}
              </button>
            </div>
          </>
        )}

        {step === 'done' && (
          <>
            <div className="form-running">
              <Check size={18} />
              <div>
                <b>Up to date: version {formVersionOf(work)} of the form.</b>
                <div className="muted small">
                  {changed.length
                    ? `Changed in the editor: ${changed.map((f) => LABELS[f]).join(', ')}. Look ${changed.length === 1 ? 'it' : 'them'} over (Undo is on each field), then Save.`
                    : 'Nothing on the card had to change. Save to keep the new version number.'}
                </div>
              </div>
            </div>
            {changed.includes('referencePrompt') ? (
              <p className="muted small">
                New pictures use the new identity caption from the next one on. The reference picture itself was made from the old wording: make it again ("From description")
                if you want it to match.
              </p>
            ) : (
              changed.includes('appearance') &&
              !!work.reference && (
                <p className="muted small">The pictures are described from the reference: make it again ("From description") after saving, so that they pick this up.</p>
              )
            )}
            <div className="row gap-sm end">
              <button className="btn primary" onClick={() => onDone(work, changed)}>
                Done
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
