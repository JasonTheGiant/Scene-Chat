import { Loader2, X } from 'lucide-react'

/** An image that is still being sampled: the live preview frame when there is one, else a placeholder. */
export default function RenderingImage({
  preview,
  progress,
  bar,
  queued,
  width,
  height,
  label,
  className = '',
  onCancel
}: {
  onCancel?: () => void
  preview?: string
  /** How far the render is, 0 to 1: the preview clears with it. */
  progress?: number
  /** How far the bar is, when the render is one part of a longer bar (a video follows it). Absent = progress. */
  bar?: number
  queued?: boolean
  width: number
  height: number
  label?: string
  className?: string
}): React.JSX.Element {
  const p = Math.min(1, Math.max(0, progress ?? 0))
  const pct = Math.round(Math.min(1, Math.max(0, bar ?? p)) * 100)
  const text = label ?? (queued ? 'Queued in ComfyUI' : `Rendering ${pct}%`)
  // Live previews start heavily blurred and clear along a curve as sampling completes:
  // ~36px at 0%, ~14px at 50%, ~5px at 80%, 2px at 100%. The finished image replaces this.
  // Scaled up slightly so the blur doesn't leave a soft halo at the edges.
  const blur = Math.round(2 + 34 * Math.pow(1 - p, 1.5))
  return (
    <div className={`rendering ${preview ? 'has-preview' : ''} ${className}`} style={{ aspectRatio: `${width} / ${height}` }}>
      {preview && (
        <img
          src={preview}
          alt=""
          draggable={false}
          style={{ filter: `blur(${blur}px) saturate(0.9)`, transform: `scale(${(1 + blur / 120).toFixed(3)})` }}
        />
      )}
      <div className="rendering-overlay">
        <Loader2 size={16} className="spin" />
        <span>{text}</span>
        {onCancel && (
          <button className="rendering-cancel" title="Cancel this render" aria-label="Cancel this render" onClick={onCancel}>
            <X size={13} />
          </button>
        )}
      </div>
      <div className="rendering-bar">
        <div style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}
