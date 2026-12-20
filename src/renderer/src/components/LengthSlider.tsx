import { MAX_CLIP_SECONDS, MAX_VIDEO_PARTS } from '../../../shared/types'

/** "5 s", "7.5 s", "1 min 30 s". */
const lengthText = (seconds: number): string => {
  const s = Number(seconds.toFixed(1))
  return s < 90 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${Number((s % 60).toFixed(1))} s` : ''}`
}

/**
 * How long a new video is, in steps of the clip the video model was trained on (the first notch),
 * and how a longer one is made: in one render, the model asked for the whole length at once, or
 * split into clips of the model's length, each made from the last frame of the one before it with a
 * prompt of its own.
 */
export default function LengthSlider({
  parts,
  split,
  seconds,
  alternateSeconds,
  highLength,
  onChange,
  onSplit
}: {
  parts: number
  split: boolean
  /** Length of one clip of the standard profile's model. */
  seconds: number
  /** The same for each alternate's profile that has a workflow of its own, by the alternate's name. */
  alternateSeconds?: Record<string, number>
  /** How many times as long a high quality video is (1: off). */
  highLength: number
  onChange: (parts: number) => void
  onSplit: (split: boolean) => void
}): React.JSX.Element {
  const steps = Array.from({ length: MAX_VIDEO_PARTS }, (_, i) => i + 1)
  const n = Math.min(MAX_VIDEO_PARTS, Math.max(1, Math.round(parts) || 1))
  // in one render the model is asked for the whole length: as long as one clip can be, high quality on top of it
  const oneClip = (times: number): number => Math.min(MAX_CLIP_SECONDS, seconds * times)
  const total = split ? seconds * n : oneClip(n)
  const high = highLength > 1 ? (split ? Math.min(MAX_CLIP_SECONDS, seconds * highLength) * n : oneClip(n * highLength)) : undefined
  return (
    <div className="size-slider">
      <input type="range" min={1} max={MAX_VIDEO_PARTS} step={1} value={n} aria-label="Video length" onChange={(e) => onChange(Number(e.target.value))} />
      <div className="size-notches">
        {steps.map((s) => (
          <button type="button" key={s} className={s === n ? 'active' : ''} onClick={() => onChange(s)} title={split && s > 1 ? `${s} clips of ${lengthText(seconds)}` : `One render of ${lengthText(split ? seconds * s : oneClip(s))}`}>
            {lengthText(split ? seconds * s : oneClip(s))}
          </button>
        ))}
      </div>
      <label className="check">
        <input type="checkbox" checked={split} onChange={(e) => onSplit(e.target.checked)} />
        <span>Split into clips of {lengthText(seconds)}</span>
      </label>
      <em className="hint">
        {n === 1
          ? `One clip of ${lengthText(seconds)}: the length the video model makes in one go, and the shortest video.`
          : split
            ? `${n} clips of ${lengthText(seconds)}, joined into one video of ${lengthText(total)}. Each clip starts on the last frame of the one before it and gets its own prompt: the director divides what happens into ${n} steps, one per clip. It takes about ${n}× as long to make.`
            : `One render of ${lengthText(total)}, with one prompt: the video model is asked for ${n}× the length it was made for. A model that cannot hold that long a clip starts to loop or drift; split it into clips if it does. A clip too long for the graphics card is refused, when the lab has set its limit.`}
        {high !== undefined ? ` High quality: ${lengthText(high)}.` : ''}
        {Object.entries(alternateSeconds ?? {})
          .filter(([, s]) => s !== seconds)
          .map(([name, s]) => ` Videos of ${name}: ${lengthText(split ? s * n : Math.min(MAX_CLIP_SECONDS, s * n))}.`)
          .join('')}
      </em>
    </div>
  )
}
