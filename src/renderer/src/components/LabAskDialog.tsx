import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { FlaskConical, Loader2, X } from 'lucide-react'
import type { LabSessionSummary } from '../../../shared/lab'
import { AuthRequired } from '../api'
import { errorText } from '../lib'
import { useStore } from '../store'

const OPEN_KEY = 'scenechat.labAskOpen'
const recallOpen = (): boolean => {
  try {
    return localStorage.getItem(OPEN_KEY) !== '0'
  } catch {
    return true
  }
}

/**
 * "Talk about this with the lab": a turn of the chat goes to the orchestrator with a note on what to
 * look into. The reply, its picture, its video and everything that produced them go along, so the
 * note only has to say what the question is.
 */
export default function LabAskDialog({
  chatId,
  messageId,
  character,
  hasImage,
  hasVideo,
  onClose
}: {
  chatId: string
  messageId: string
  character: string
  hasImage: boolean
  hasVideo: boolean
  onClose: () => void
}): React.JSX.Element {
  const { set, toast, stopAudio } = useStore()
  const [note, setNote] = useState('')
  const [sessions, setSessions] = useState<LabSessionSummary[]>([])
  const [session, setSession] = useState('') // '' = a new one
  const [openAfter, setOpenAfter] = useState(recallOpen)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    window.api.lab
      .sessions()
      .then((list) => setSessions(list.slice(0, 12)))
      .catch(() => undefined)
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const send = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      localStorage.setItem(OPEN_KEY, openAfter ? '1' : '0')
    } catch {
      /* private mode */
    }
    try {
      const id = await window.api.lab.fromChat({ chat: chatId, message: messageId, note: note.trim(), session: session || undefined })
      if (openAfter) {
        stopAudio()
        set({ labOpen: true, modelsOpen: false, rulesOpen: false, stylesOpen: false, labSession: id, navOpen: false, sceneOpen: false })
      } else toast('Sent to the lab. Its answer will be in the Lab view.', 'info')
      onClose()
    } catch (e) {
      if (!(e instanceof AuthRequired)) setError(errorText(e))
      setBusy(false)
    }
  }

  const along = ['the reply and what you wrote before it', hasImage && 'its picture', hasVideo && 'its video', "the director's decisions, the caption and the settings in use"].filter(Boolean)

  return createPortal(
    <div className="choice-backdrop" onClick={() => !busy && onClose()}>
      <div className="choice generate" role="dialog" aria-modal="true" aria-label="Talk about this with the lab" onClick={(e) => e.stopPropagation()}>
        <div className="row gap-sm">
          <FlaskConical size={18} />
          <h3 className="spacer">Talk about this with the lab</h3>
          <button className="icon-btn ghost" aria-label="Close" onClick={onClose} disabled={busy}>
            <X size={16} />
          </button>
        </div>
        <label className="field">
          <span>What would you like it to look into?</span>
          <textarea
            className="input"
            rows={5}
            autoFocus
            disabled={busy}
            value={note}
            placeholder="What is wrong or what you are after: a fault to find the cause of, a question, or something to research (a model, a LoRA, a setting that would get closer to what you want)."
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.ctrlKey && note.trim() && !busy) void send()
            }}
          />
        </label>
        <p className="muted small">
          Goes along from this turn of your chat with {character}: {along.join(', ')}.
        </p>
        <label className="field">
          <span>Send it to</span>
          <select className="input" value={session} disabled={busy} onChange={(e) => setSession(e.target.value)}>
            <option value="">A new lab session</option>
            {sessions.map((s) => (
              <option key={s.id} value={s.id} disabled={s.status === 'waiting'}>
                {s.title}
                {s.status === 'running' ? ' (working: it reads this after its current step)' : s.status === 'waiting' ? ' (waiting for your answer)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="check small">
          <input type="checkbox" checked={openAfter} disabled={busy} onChange={(e) => setOpenAfter(e.target.checked)} />
          Open the lab afterwards
        </label>
        {error && <p className="gate-error">{error}</p>}
        <div className="choice-buttons">
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => void send()} disabled={busy || !note.trim()}>
            {busy ? (
              <>
                <Loader2 size={15} className="spin" /> Sending…
              </>
            ) : (
              'Send to the lab'
            )}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
