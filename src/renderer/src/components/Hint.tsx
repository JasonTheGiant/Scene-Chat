import { useState } from 'react'
import { BookOpen, CircleHelp, FlaskConical, Lightbulb } from 'lucide-react'
import { hintDef } from '../../../shared/hints'
import { asksExperience, hintSeen, newTo } from '../../../shared/onboarding'
import { useStore } from '../store'
import { guideTitle } from './GuideViewer'

/**
 * A hint card (shared/hints.ts): the first time a view is opened, what it is for and what to try
 * first. It shows by itself only to an owner who is new to what it is about (the answers of the first
 * start: newTo), and only until "Got it", which is kept on the server, so once across every device.
 * Its "?" (HintButton) shows it again at any time, with the short line first for the experienced.
 * Settings → Help & guides → Reset hints shows them all again.
 */
export default function Hint({ id, className = '' }: { id: string; className?: string }): React.JSX.Element | null {
  const { onboarding, hintOpen, set, run, askLab } = useStore()
  const [more, setMore] = useState(false)
  const def = hintDef(id)
  if (!def || !onboarding) return null
  const asked = hintOpen === id
  const plain = newTo(onboarding, def.axis)
  const byItself = plain && !onboarding.seen[hintSeen(id)] && !asksExperience(onboarding) && (!def.after || !!onboarding.seen[hintSeen(def.after)])
  if (!asked && !byItself) return null

  const gotIt = async (): Promise<void> => {
    if (asked) set({ hintOpen: undefined })
    if (onboarding.seen[hintSeen(id)]) return
    const next = await run(window.api.onboarding.seen(hintSeen(id)))
    if (next) set({ onboarding: next })
  }

  return (
    <aside className={`hint-card ${className}`} aria-label={`About: ${def.title}`}>
      <div className="hint-head">
        <Lightbulb size={15} />
        <strong>{def.title}</strong>
      </div>
      {plain ? (
        <p>{def.long}</p>
      ) : (
        <>
          <p>{def.short}</p>
          {more ? (
            <p>{def.long}</p>
          ) : (
            <button className="link-btn" onClick={() => setMore(true)}>
              More
            </button>
          )}
        </>
      )}
      {def.tryFirst && (
        <p className="hint-try">
          <span>Try first:</span> {def.tryFirst}
        </p>
      )}
      <div className="hint-actions">
        {def.guide && (
          <button className="btn small ghost" onClick={() => set({ guideOpen: def.guide })}>
            <BookOpen size={14} /> {guideTitle(def.guide)}
          </button>
        )}
        {def.lab && (
          <button className="btn small ghost" onClick={() => def.lab && askLab(def.lab)} title="Opens the lab with this request in its message box; nothing is sent until you send it">
            <FlaskConical size={14} /> Ask the lab
          </button>
        )}
        <div className="spacer" />
        <button className="btn small" onClick={() => void gotIt()}>
          Got it
        </button>
      </div>
    </aside>
  )
}

/** The "?" of a view: shows its hint card again (or hides it). Nothing when the view has no hint. */
export function HintButton({ id }: { id: string }): React.JSX.Element | null {
  const { hintOpen, set } = useStore()
  if (!hintDef(id)) return null
  const on = hintOpen === id
  return (
    <button className={`icon-btn ghost hint-btn ${on ? 'on' : ''}`} title="What is this?" aria-label="What is this?" aria-pressed={on} onClick={() => set({ hintOpen: on ? undefined : id })}>
      <CircleHelp size={16} />
    </button>
  )
}
