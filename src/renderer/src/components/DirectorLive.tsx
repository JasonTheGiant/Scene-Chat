import { useEffect, useRef } from 'react'
import { useStore } from '../store'

/**
 * The director at work on one reply: what it reasons (a model that reasons before it answers) and
 * the answer it is writing, as they arrive. The answer is the JSON the app reads the scene, the look
 * and the picture from; once it is complete it becomes the reply's direction and this goes away.
 */
export default function DirectorLive({ swipeId }: { swipeId: string }): React.JSX.Element {
  const live = useStore((st) => st.directing[swipeId])
  const thinking = useRef<HTMLPreElement>(null)
  const answer = useRef<HTMLPreElement>(null)
  // follow the text as it grows, like a log
  useEffect(() => {
    for (const el of [thinking.current, answer.current]) if (el) el.scrollTop = el.scrollHeight
  }, [live?.text, live?.thinking])
  return (
    <div className="director-live">
      {!live?.text && !live?.thinking && <div className="muted">Waiting for the director's first words (a local model may be loading)…</div>}
      {live?.thinking && (
        <>
          <b>Thinking</b>
          <pre ref={thinking}>{live.thinking}</pre>
        </>
      )}
      {live?.text && (
        <>
          <b>Its answer so far</b>
          <pre ref={answer}>{live.text}</pre>
        </>
      )}
    </div>
  )
}
