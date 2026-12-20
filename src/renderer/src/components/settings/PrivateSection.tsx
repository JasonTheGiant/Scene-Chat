import { useEffect, useState } from 'react'
import { EyeOff } from 'lucide-react'
import type { DecisionModelInfo } from '../../../../shared/types'
import { cleanCriteria, criteriaState, type CriteriaState, type ScreenCriteria, type ScreenStatus } from '../../../../shared/screen'
import { errorText } from '../../lib'
import { useStore } from '../../store'
import { PRIVATE_SETUP } from '../labPrompts'
import { Check, Field, Fold, Num, type SettingsForm } from './parts'

/**
 * Public & private: everything about the screen in one place (shared/screen.ts). What the owner counts
 * as private (their criteria, saved by a button of its own), whether this device hides what is not
 * public, and how things are tagged and who is kept from what (the form's settings, saved with it).
 */
export function PrivateSection({ f }: { f: SettingsForm }): React.JSX.Element {
  const { s, up } = f
  const dev = useStore((st) => st.dev)
  const hidePrivate = useStore((st) => st.ui.hidePrivate)
  const { setUi, askLab } = useStore()
  const screen = s.screen ?? { auto: false, model: '', limit: 0.25 }
  const [status, setStatus] = useState<ScreenStatus | undefined>()
  const [models, setModels] = useState<DecisionModelInfo[] | undefined>()
  const read = (): void => void window.api.screen.status().then(setStatus, () => undefined)
  useEffect(() => {
    read()
    window.api.decisions.models().then(setModels, () => undefined)
    const timer = setInterval(read, 5000)
    return () => clearInterval(timer)
  }, [])
  const rater = screen.model || s.decisions?.model || ''
  const ids = [...new Set([...(screen.model ? [screen.model] : []), ...(models ?? []).map((m) => m.id)])]
  const withLab = (): void => askLab(PRIVATE_SETUP)

  return (
    <>
      <div className="set-note private-intro">
        <p>
          Everything is tagged <strong>public</strong> or <strong>private</strong> by your own words. Private and untagged content is withheld from readers someone else moderates: a lab model whose provider filters it{dev ? ', and the coding assistant' : ''}. You always see everything.
        </p>
        <button className="btn small" onClick={withLab}>
          <EyeOff size={14} /> Set it up with the lab
        </button>
      </div>

      <Field block label="What is private">
        <CriteriaField onSaved={read} />
      </Field>
      {status?.criteria === 'unset' && <div className="set-note warn">Not said yet: nothing is tagged, so those readers are handed nothing.</div>}
      {!rater && status?.criteria === 'set' && <div className="set-note warn">No checking model (Story models → Check each picture, or “Tagged by” below): nothing can be tagged.</div>}

      <Field block label="On this device">
        <Check
          checked={hidePrivate}
          onChange={(on) => setUi({ hidePrivate: on })}
          label="Hide private content"
          hint="Blanks out every picture and video that is not tagged public, here only. The eye switch in chats and in the lab does the same."
        />
      </Field>

      <Field block label="Tagging">
        <Check checked={screen.auto} onChange={(auto) => up('screen', { auto })} label="Tag each turn as it is made" hint="In the background; the turn never waits. Off: things are tagged when a reader asks for them." />
        <Check
          checked={!!screen.lab}
          onChange={(lab) => up('screen', { lab })}
          label="Screen what a moderated lab model reads"
          hint="It is sent only what is tagged public. A lab model that is not moderated is sent everything."
        />
        {status && (
          <p className="muted small">
            {status.rated.public} public, {status.rated.private} private{status.pending ? `, ${status.pending} waiting` : ''}. Since the app started: {status.calls} check{status.calls === 1 ? '' : 's'}
            {status.cost ? `, $${status.cost.toFixed(4)}` : ''}.{status.lastError ? ` Last failure: ${status.lastError}` : ''}
          </p>
        )}
        <Fold title="Advanced" summary={`Private from ${Math.round(screen.limit * 100)}% sure`}>
          <label className="field">
            <span>Tagged by</span>
            <select className="input" value={screen.model} onChange={(e) => up('screen', { model: e.target.value })}>
              <option value="">The model that checks pictures{s.decisions?.model ? ` (${s.decisions.model})` : ''}</option>
              {ids.map((id) => (
                <option key={id} value={id}>
                  {models?.find((m) => m.id === id)?.name ?? id}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Private from (percent sure)</span>
            <Num value={Math.round(screen.limit * 100)} min={2} max={90} step={1} onChange={(v) => up('screen', { limit: Math.min(90, Math.max(2, v || 25)) / 100 })} />
            <em className="hint">A yes this sure or more to any of your questions makes it private. Lower is stricter.</em>
          </label>
        </Fold>
      </Field>
    </>
  )
}

const MODES: { id: CriteriaState; label: string }[] = [
  { id: 'unset', label: 'Not said yet' },
  { id: 'set', label: 'Private when…' },
  { id: 'everything', label: 'Nothing is private' }
]

/** The owner's criteria (screen/criteria-private.json): the first set is edited here, any further ones are kept as they are. */
function CriteriaField({ onSaved }: { onSaved: () => void }): React.JSX.Element {
  const [saved, setSaved] = useState<ScreenCriteria | undefined>()
  const [mode, setMode] = useState<CriteriaState>('unset')
  const [picture, setPicture] = useState('')
  const [text, setText] = useState('')
  const [terms, setTerms] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = (c: ScreenCriteria): void => {
    setSaved(c)
    const first = c.sets[0]
    setMode(criteriaState(c))
    setPicture((first?.picture ?? []).join('\n'))
    setText(first?.text ?? '')
    setTerms((first?.terms ?? []).join('\n'))
  }
  useEffect(() => {
    window.api.screen.criteria().then(load, (e) => setError(errorText(e)))
    // the lab may save them while this page is open (private_set): read again when the page comes back into view
    const again = (): void => void window.api.screen.criteria().then(load, () => undefined)
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [])
  if (!saved) return <p className="muted small">{error || 'Reading…'}</p>
  const first = { name: saved.sets[0]?.name ?? 'private', picture: picture.split('\n'), text, terms: terms.split('\n') }
  const next: ScreenCriteria =
    mode === 'everything' ? { unrestricted: true, sets: saved.sets } : mode === 'unset' ? { sets: saved.sets.slice(1) } : cleanCriteria({ sets: [first, ...saved.sets.slice(1)] })
  const changed = JSON.stringify(cleanCriteria(next)) !== JSON.stringify(saved)
  const empty = mode === 'set' && criteriaState(next) === 'unset'
  const save = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      load(await window.api.screen.saveCriteria(next))
      onSaved()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="screen-criteria">
      <div className="segmented" role="radiogroup" aria-label="What is private">
        {MODES.map((m) => (
          <button key={m.id} role="radio" aria-checked={mode === m.id} className={mode === m.id ? 'active' : ''} onClick={() => setMode(m.id)}>
            {m.label}
          </button>
        ))}
      </div>
      {mode === 'everything' && <p className="muted small">Everything is public, except what you tag private yourself and pictures of an alternate you marked private.</p>}
      {mode === 'set' && (
        <>
          <label className="field">
            <span>Asked of every picture</span>
            <textarea className="input" rows={4} value={picture} onChange={(e) => setPicture(e.target.value)} placeholder="One yes-or-no question a line" />
            <em className="hint">A yes makes it private. Videos are asked about six frames.</em>
          </label>
          <label className="field">
            <span>Asked of every text</span>
            <textarea className="input" rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="One yes-or-no question" />
            <em className="hint">Without one, no text is public.</em>
          </label>
          <label className="field">
            <span>Terms</span>
            <textarea className="input" rows={2} value={terms} onChange={(e) => setTerms(e.target.value)} placeholder="One a line, or separated by commas" />
            <em className="hint">A text with one of these is private at once. Whole words; end with * for any ending.</em>
          </label>
        </>
      )}
      {changed && (
        <div className="row gap-sm">
          <button className="btn small primary" disabled={busy || empty} onClick={() => void save()}>
            {empty ? 'Fill in a question or a term' : 'Save what is private'}
          </button>
          {!empty && <span className="muted small">Saving tags everything again under the new words.</span>}
        </div>
      )}
      {error && <div className="set-note warn">{error}</div>}
    </div>
  )
}
