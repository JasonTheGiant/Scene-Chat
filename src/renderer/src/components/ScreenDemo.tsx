import { useEffect, useState } from 'react'

/**
 * The third page of the landing page (Welcome.tsx): the screen (docs/screen.md) as a toy. In the
 * middle, an eye: something of the owner's. Around it its readers: the lab and the story models,
 * which are not moderated and are always sent what they need, and the two moderated readers in police
 * hats, a lab model whose provider filters it and the engineer, who are handed only what is public.
 * The eye turns private and public again by itself, like a pulse (every BEAT ms, not under "reduce
 * motion"): private, it closes and greys, and the two in hats go dark ("withheld"). Pressing it flips
 * it, and from then on the beat stops: each press flips it.
 */

/** A police hat, drawn over the head of an icon (its own coordinates: about 34 × 18). */
const Hat = ({ x, y }: { x: number; y: number }): React.JSX.Element => (
  <g className="pv-hat" transform={`translate(${x} ${y})`}>
    <path d="M3 10 L0 2 Q17 -5 34 2 L31 10 Z" className="pv-hat-top" />
    <rect x="3" y="9" width="28" height="5" rx="1.5" className="pv-hat-band" />
    <path d="M2 14 H32 Q30 19 17 19 Q4 19 2 14 Z" className="pv-hat-visor" />
    <path d="M17 2.5 L18.6 5.6 L22 6 L19.5 8.3 L20.1 11.6 L17 10 L13.9 11.6 L14.5 8.3 L12 6 L15.4 5.6 Z" className="pv-badge" />
  </g>
)

/** An AI model: a small robot head. */
const Model = ({ hat }: { hat?: boolean }): React.JSX.Element => (
  <svg viewBox="0 0 64 64" aria-hidden="true">
    <line x1="32" y1={hat ? 20 : 8} x2="32" y2="18" className="pv-stroke" />
    {!hat && <circle cx="32" cy="7" r="3.5" className="pv-fill" />}
    <rect x="13" y="18" width="38" height="32" rx="10" className="pv-fill" />
    <rect x="19" y="26" width="26" height="14" rx="7" className="pv-face" />
    <circle cx="26" cy="33" r="3" className="pv-led" />
    <circle cx="38" cy="33" r="3" className="pv-led" />
    <rect x="8" y="28" width="5" height="12" rx="2" className="pv-fill" />
    <rect x="51" y="28" width="5" height="12" rx="2" className="pv-fill" />
    {hat && <Hat x={15} y={4} />}
  </svg>
)

/** The lab: a flask. */
const Lab = (): React.JSX.Element => (
  <svg viewBox="0 0 64 64" aria-hidden="true">
    <path d="M25 8 H39 M28 8 V25 L15 50 Q13 56 19 56 H45 Q51 56 49 50 L36 25 V8" className="pv-stroke" />
    <path d="M20 42 H44 L48 50 Q49 54 45 54 H19 Q15 54 16 50 Z" className="pv-fill" />
    <circle cx="28" cy="47" r="2.4" className="pv-face pv-bub" />
    <circle cx="36" cy="49" r="1.8" className="pv-face pv-bub" style={{ animationDelay: '.6s' }} />
  </svg>
)

/** The engineer: a person with a wrench. */
const Engineer = (): React.JSX.Element => (
  <svg viewBox="0 0 64 64" aria-hidden="true">
    <circle cx="28" cy="26" r="9" className="pv-fill" />
    <path d="M10 58 Q10 39 28 39 Q46 39 46 58 Z" className="pv-fill" />
    <g className="pv-wrench">
      <path d="M44 54 L54 40" className="pv-stroke pv-thick" />
      <path d="M50 37 A6 6 0 1 0 59 43 L55 42 L53 39 Z" className="pv-fill2" />
    </g>
    <Hat x={11} y={6} />
  </svg>
)

const READERS = [
  { key: 'lab', name: 'The lab', art: <Lab />, moderated: false },
  { key: 'story', name: 'Story models', art: <Model />, moderated: false },
  { key: 'modlab', name: 'A moderated lab model', art: <Model hat />, moderated: true },
  { key: 'engineer', name: 'The engineer', art: <Engineer />, moderated: true }
]

/** How long the eye stays open or shut before it turns by itself. */
const BEAT = 1800

export default function ScreenDemo(): React.JSX.Element {
  const [hidden, setHidden] = useState(false)
  const [auto, setAuto] = useState(true)
  useEffect(() => {
    if (!auto || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const t = window.setTimeout(() => setHidden((h) => !h), BEAT)
    return () => window.clearTimeout(t)
  }, [hidden, auto])
  return (
    <div className={`pv ${hidden ? 'private' : 'public'}`}>
      <div className="pv-stage">
        <svg className="pv-lines" viewBox="0 0 600 320" preserveAspectRatio="none" aria-hidden="true">
          {[
            [100, 80, false],
            [500, 80, false],
            [100, 240, true],
            [500, 240, true]
          ].map(([x, y, mod]) => (
            <line key={`${x}-${y}`} x1="300" y1="160" x2={x as number} y2={y as number} className={`pv-line ${mod ? 'mod' : ''}`} vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
        {READERS.map((r) => (
          <div key={r.key} className={`pv-reader pv-${r.key} ${r.moderated ? 'mod' : ''}`}>
            <div className="pv-icon">{r.art}</div>
            <div className="pv-name">{r.name}</div>
            <div className="pv-state">{r.moderated && hidden ? 'Withheld' : 'Sees it'}</div>
          </div>
        ))}
        <div className="pv-center">
          <button
            type="button"
            className="pv-eye"
            aria-pressed={hidden}
            aria-label={hidden ? 'Private: press to make it public' : 'Public: press to make it private'}
            onClick={() => {
              setHidden((h) => !h)
              setAuto(false)
            }}
          >
            <svg viewBox="0 0 80 80" aria-hidden="true">
              <g className="pv-open">
                <path d="M10 40 Q40 12 70 40 Q40 68 10 40 Z" className="pv-white" />
                <g className="pv-iris">
                  <circle cx="40" cy="40" r="12" className="pv-irisfill" />
                  <circle cx="40" cy="40" r="5.5" className="pv-pupil" />
                  <circle cx="44" cy="36" r="2.2" className="pv-white" />
                </g>
              </g>
              <g className="pv-shut">
                <path d="M11 38 Q40 60 69 38" className="pv-lid" />
                <path d="M22 48 L18 55 M32 52 L30 60 M48 52 L50 60 M58 48 L62 55" className="pv-lid pv-lash" />
              </g>
            </svg>
          </button>
          <div className="pv-word">{hidden ? 'Private' : 'Public'}</div>
        </div>
      </div>
      <p className="pv-says" aria-live="polite">
        {hidden ? (
          <>
            <b>Private:</b> readers in police hats get “withheld” instead. Your chats and the lab carry on as before.
          </>
        ) : (
          <>
            <b>Public:</b> every reader can be handed it.
          </>
        )}
      </p>
    </div>
  )
}
