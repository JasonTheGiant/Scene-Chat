import { Check, RefreshCw } from 'lucide-react'
import RenderingImage from './RenderingImage'

/**
 * A character or persona image on its way in: the render in progress, then the result to keep, retry
 * or discard. Covers the modal it sits in.
 */
export default function CandidateOverlay({
  title,
  running,
  candidate,
  onDiscard,
  onRetry,
  onUse
}: {
  title: string
  running?: { stage: string; progress: number; preview?: string }
  candidate?: { src: string; prompt: string; seed: number }
  onDiscard: () => void
  onRetry: () => void
  onUse: () => void
}): React.JSX.Element {
  return (
    <div className="candidate-backdrop">
      <div className="candidate">
        <h3>{title}</h3>
        {running && (
          <RenderingImage
            className="candidate-img"
            preview={running.preview}
            progress={running.progress}
            width={896}
            height={1152}
            label={running.stage === 'Rendering' ? `Rendering ${Math.round(running.progress * 100)}%` : `${running.stage}…`}
          />
        )}
        {candidate && (
          <>
            <img className="candidate-img" src={candidate.src} alt="" draggable={false} />
            <details className="raw">
              <summary>Caption · seed {candidate.seed}</summary>
              <pre>{candidate.prompt}</pre>
            </details>
            <div className="row gap-sm end">
              <button className="btn" onClick={onDiscard}>
                Discard
              </button>
              <button className="btn" onClick={onRetry}>
                <RefreshCw size={14} /> Try again
              </button>
              <button className="btn primary" onClick={onUse}>
                <Check size={15} /> Use this
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
