import type { Aspect } from '../../../shared/types'
import { BASE_SIZES, MEGAPIXEL_STEPS, megapixelsOf, sizeFor } from '../../../shared/size'

const ASPECTS: Aspect[] = ['portrait', 'landscape', 'square']
/** The preview is drawn to scale: the tallest side of the largest size gets this many pixels on screen. */
const PREVIEW = 84
const LARGEST = Math.max(...ASPECTS.flatMap((a) => sizeFor(a, MEGAPIXEL_STEPS[MEGAPIXEL_STEPS.length - 1])))

/**
 * Image size as total pixels, on a slider with fixed notches. Under it, what each aspect comes out as
 * at that size, drawn to scale against the size the app was built on (the dashed outline).
 */
export default function SizeSlider({ value, onChange }: { value: number; onChange: (megapixels: number) => void }): React.JSX.Element {
  const steps = MEGAPIXEL_STEPS as readonly number[]
  // a value set elsewhere (by the lab, say) that is between notches shows at the nearest one
  const index = steps.reduce((best, s, i) => (Math.abs(s - value) < Math.abs(steps[best] - value) ? i : best), 0)
  const mp = steps.includes(value) ? value : steps[index]
  const px = (n: number): number => Math.round((n / LARGEST) * PREVIEW)
  return (
    <div className="size-slider">
      <input type="range" min={0} max={steps.length - 1} step={1} value={index} aria-label="Image size in megapixels" onChange={(e) => onChange(steps[Number(e.target.value)])} />
      <div className="size-notches">
        {steps.map((s, i) => (
          <button type="button" key={s} className={i === index ? 'active' : ''} onClick={() => onChange(s)} title={`${s} megapixel${s === 1 ? '' : 's'}`}>
            {s}
          </button>
        ))}
      </div>
      <div className="size-preview">
        {ASPECTS.map((a) => {
          const [w, h] = sizeFor(a, mp)
          const [bw, bh] = BASE_SIZES[a]
          return (
            <div className="size-shape" key={a}>
              <div className="size-stage" style={{ width: px(Math.max(w, bw)), height: PREVIEW }}>
                <div className="size-box base" style={{ width: px(bw), height: px(bh) }} />
                <div className="size-box" style={{ width: px(w), height: px(h) }} />
              </div>
              <div className="size-label">
                <strong>
                  {w} × {h}
                </strong>
                <span>
                  {a} · {megapixelsOf(w, h).toFixed(2)} MP
                </span>
              </div>
            </div>
          )
        })}
      </div>
      <em className="hint">
        {mp === 1
          ? 'The size the app was built on.'
          : `About ${mp < 1 ? mp : mp % 1 ? mp.toFixed(2).replace(/0$/, '') : mp}× the render time and memory of size 1.${mp >= 2 ? ' At this size, check that the model still composes one picture and does not repeat figures.' : ''}`}{' '}
        Applies to scene images; character references and thumbnails stay at 896 × 1152. The dashed outline is size 1.
      </em>
    </div>
  )
}
