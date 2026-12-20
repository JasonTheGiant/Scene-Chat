import { useEffect } from 'react'
import { createPortal } from 'react-dom'

export interface Choice {
  label: string
  kind?: 'primary' | 'danger'
  onPick: () => void
}

/** A small question with a few answers and Cancel. Escape or a click outside cancels. */
export default function ChoiceDialog({
  title,
  text,
  choices,
  onCancel
}: {
  title: string
  text?: string
  choices: Choice[]
  onCancel: () => void
}): React.JSX.Element {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  return createPortal(
    <div className="choice-backdrop" onClick={onCancel}>
      <div className="choice" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <h3>{title}</h3>
        {text && <p className="muted">{text}</p>}
        <div className="choice-buttons">
          {choices.map((c) => (
            <button key={c.label} className={`btn ${c.kind ?? ''}`} onClick={c.onPick}>
              {c.label}
            </button>
          ))}
          <button className="btn" autoFocus onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
