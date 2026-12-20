import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ArrowRight, ChevronRight } from 'lucide-react'
import { showsWelcome } from '../../../shared/onboarding'
import { useStore } from '../store'
import ScreenDemo from './ScreenDemo'

/**
 * The landing page of the first start (docs/onboarding.md): two short pages with small animations,
 * before the questions of the first start. The first shows the crew that makes a reply (writer,
 * director, prompter, ComfyUI), the second the lab (the owner, the lab, the models, the engineer), the
 * third the screen: what is private and who is not handed it (ScreenDemo.tsx).
 * Seen once (onboarding seen "welcome"); opened again from Settings → Help & guides.
 */

type Role = { key: string; name: string; line: string; note?: string; art: React.JSX.Element }

/** You: a speech bubble, typing. */
const YouArt = (
  <svg viewBox="0 0 120 80" aria-hidden="true">
    <rect x="16" y="12" width="88" height="42" rx="13" className="wl-soft" />
    <path d="M34 53 L28 68 L48 53 Z" className="wl-soft" />
    <circle cx="46" cy="33" r="4.5" className="wl-ink wl-type" />
    <circle cx="60" cy="33" r="4.5" className="wl-ink wl-type" style={{ animationDelay: '.18s' }} />
    <circle cx="74" cy="33" r="4.5" className="wl-ink wl-type" style={{ animationDelay: '.36s' }} />
  </svg>
)

/** The writer: a page filling with lines, a pen at work. */
const WriterArt = (
  <svg viewBox="0 0 120 80" aria-hidden="true">
    <rect x="28" y="7" width="56" height="66" rx="6" className="wl-soft" />
    {[20, 31, 42, 53].map((y, i) => (
      <line key={y} x1="37" x2={i === 3 ? 60 : 75} y1={y} y2={y} className="wl-line wl-write" style={{ animationDelay: `${i * 0.55}s` }} />
    ))}
    <g className="wl-pen">
      <path d="M88 52 L100 26 L106 29 L94 55 Z" className="wl-ink" />
      <path d="M88 52 L94 55 L87 60 Z" className="wl-ink2" />
    </g>
  </svg>
)

/** The director: framing the shot, the camera rolling. */
const DirectorArt = (
  <svg viewBox="0 0 120 80" aria-hidden="true">
    <circle cx="60" cy="31" r="7" className="wl-soft" />
    <path d="M47 60 Q60 38 73 60 Z" className="wl-soft" />
    <g className="wl-frame">
      <path d="M30 20 V12 H40 M80 12 H90 V20 M90 56 V64 H80 M40 64 H30 V56" className="wl-line" />
    </g>
    <circle cx="99" cy="11" r="4" className="wl-rec" />
  </svg>
)

/** The prompter: a sketch of the shot becomes words. */
const PrompterArt = (
  <svg viewBox="0 0 120 80" aria-hidden="true">
    <rect x="6" y="20" width="36" height="40" rx="5" className="wl-soft" />
    <circle cx="16" cy="31" r="4" className="wl-ink2" />
    <path d="M9 56 L20 42 L28 50 L34 44 L40 56 Z" className="wl-ink" />
    <path d="M46 40 H54" className="wl-line wl-thin" />
    <path d="M51 36 L55 40 L51 44" className="wl-line wl-thin" />
    {['close-up', 'warm light', 'rain'].map((w, i) => (
      <g key={w} className="wl-chip" style={{ animationDelay: `${i * 0.45}s` }}>
        <rect x="60" y={14 + i * 19} width={w.length * 4.6 + 12} height="14" rx="7" className="wl-soft" />
        <text x="66" y={24 + i * 19} className="wl-word">
          {w}
        </text>
      </g>
    ))}
  </svg>
)

/** ComfyUI: the picture develops, then plays. */
const ComfyArt = (
  <svg viewBox="0 0 120 80" aria-hidden="true">
    <defs>
      <clipPath id="wl-pic">
        <rect x="22" y="9" width="76" height="56" rx="6" />
      </clipPath>
    </defs>
    <rect x="22" y="9" width="76" height="56" rx="6" className="wl-soft" />
    <g clipPath="url(#wl-pic)">
      <circle cx="80" cy="24" r="7" className="wl-ink2" />
      <path d="M22 65 L46 36 L60 50 L72 40 L98 65 Z" className="wl-ink" />
      <rect x="22" y="9" width="76" height="56" className="wl-veil" />
    </g>
    <g className="wl-play">
      <circle cx="98" cy="62" r="11" className="wl-ink" />
      <path d="M95 56.5 L104 62 L95 67.5 Z" className="wl-paper" />
    </g>
  </svg>
)

/** The lab: a flask, bubbling. */
const LabArt = (
  <svg viewBox="0 0 120 80" aria-hidden="true">
    <path d="M52 8 H68 M55 8 V30 L38 66 Q36 72 42 72 H78 Q84 72 82 66 L65 30 V8" className="wl-line" />
    <path d="M44 56 H76 L81 66 Q82 70 78 70 H42 Q38 70 39 66 Z" className="wl-ink" />
    {[50, 60, 69].map((x, i) => (
      <circle key={x} cx={x} cy="60" r={2.6 + (i % 2)} className="wl-paper wl-bubble" style={{ animationDelay: `${i * 0.5}s` }} />
    ))}
  </svg>
)

/** The models: a download drops into the box, test pictures are judged. */
const ModelsArt = (
  <svg viewBox="0 0 120 80" aria-hidden="true">
    <g className="wl-drop">
      <path d="M26 6 V22 M20 16 L26 22 L32 16" className="wl-line" />
    </g>
    <path d="M12 34 L26 28 L40 34 L26 40 Z" className="wl-ink2" />
    <path d="M12 34 V54 L26 60 V40 Z" className="wl-soft" />
    <path d="M40 34 V54 L26 60 V40 Z" className="wl-ink" />
    {[
      { x: 52, ok: true },
      { x: 74, ok: false },
      { x: 96, ok: true }
    ].map((t, i) => (
      <g key={t.x} className="wl-test" style={{ animationDelay: `${i * 0.5}s` }}>
        <rect x={t.x - 9} y="30" width="18" height="22" rx="3" className="wl-soft" />
        <path d={`M${t.x - 9} 48 L${t.x - 2} 41 L${t.x + 9} 50`} className="wl-line wl-thin" />
        {t.ok ? <path d={`M${t.x - 5} 62 L${t.x - 1} 66 L${t.x + 6} 58`} className="wl-yes" /> : <path d={`M${t.x - 4} 58 L${t.x + 4} 66 M${t.x + 4} 58 L${t.x - 4} 66`} className="wl-no" />}
      </g>
    ))}
  </svg>
)

/** The engineer: a ticket arrives, the gears turn. */
const EngineerArt = (
  <svg viewBox="0 0 120 80" aria-hidden="true">
    <g className="wl-ticket">
      <rect x="10" y="22" width="34" height="40" rx="4" className="wl-soft" />
      <path d="M17 32 H37 M17 40 H37 M17 48 H30" className="wl-line wl-thin" />
    </g>
    <g className="wl-gear">
      <circle cx="80" cy="40" r="14" className="wl-ink" />
      {Array.from({ length: 8 }, (_, i) => (
        <rect key={i} x="77" y="19" width="6" height="8" rx="1.5" className="wl-ink" transform={`rotate(${i * 45} 80 40)`} />
      ))}
      <circle cx="80" cy="40" r="5" className="wl-paper" />
    </g>
    <g className="wl-gear2">
      <circle cx="104" cy="62" r="7" className="wl-ink2" />
      {Array.from({ length: 6 }, (_, i) => (
        <rect key={i} x="102" y="51" width="4" height="5" rx="1" className="wl-ink2" transform={`rotate(${i * 60} 104 62)`} />
      ))}
    </g>
  </svg>
)

const CREW: Role[] = [
  { key: 'you', name: 'You', line: 'Say what you do, or what you say.', art: YouArt },
  { key: 'writer', name: 'Writer', line: 'Writes the reply.', art: WriterArt },
  { key: 'director', name: 'Director', line: 'Reads it and plans the shot: who is in it, where the camera is.', art: DirectorArt },
  { key: 'prompter', name: 'Prompter', line: 'Turns the shot into words a picture model understands.', note: 'Optional: without one, the director does it.', art: PrompterArt },
  { key: 'comfy', name: 'ComfyUI', line: 'Draws it on your PC, and can make it move.', art: ComfyArt }
]

const LAB: Role[] = [
  { key: 'you', name: 'You', line: 'Ask in plain words: “set up anime pictures”.', art: YouArt },
  { key: 'lab', name: 'The lab', line: 'Finds models, downloads them, tests them and sets up what works.', art: LabArt },
  { key: 'models', name: 'The models', line: 'ComfyUI runs them; the lab judges every test picture.', art: ModelsArt },
  { key: 'engineer', name: 'The engineer', line: 'When the app itself must change, the lab writes a ticket for whoever works on the code.', art: EngineerArt }
]

function Station({ role, i, n }: { role: Role; i: number; n: number }): React.JSX.Element {
  return (
    <div className={`wl-station wl-${role.key}`} style={{ '--i': i, '--n': n } as React.CSSProperties}>
      <div className="wl-art">{role.art}</div>
      <div className="wl-name">{role.name}</div>
      <div className="wl-text">{role.line}</div>
      {role.note && <div className="wl-note">{role.note}</div>}
    </div>
  )
}

export default function Welcome(): React.JSX.Element | null {
  const { onboarding, ready, needsAuth, welcomeOpen, run, set } = useStore()
  const [page, setPage] = useState(0)
  const open = welcomeOpen || (ready && !needsAuth && showsWelcome(onboarding))
  useEffect(() => {
    if (open) setPage(0)
  }, [open])
  if (!open) return null

  const finish = async (): Promise<void> => {
    set({ welcomeOpen: false })
    if (onboarding?.seen.welcome) return
    const next = await run(window.api.onboarding.seen('welcome'))
    if (next) set({ onboarding: next })
  }

  return createPortal(
    <div className="wl-backdrop">
      <div className="wl" role="dialog" aria-modal="true" aria-labelledby="wl-title">
        {page === 0 ? (
          <section key="crew" className="wl-page">
            <div className="wl-kicker">Welcome to Scene Chat</div>
            <h2 id="wl-title">Every reply has a crew</h2>
            <p className="wl-sub">You write a line. A few models take it from there.</p>
            <div className="wl-row wl-crew">
              {CREW.map((r, i) => (
                <div key={r.key} className="wl-cell">
                  {i > 0 && <ChevronRight className="wl-arrow" size={18} style={{ '--i': i - 1, '--n': CREW.length } as React.CSSProperties} />}
                  <Station role={r} i={i} n={CREW.length} />
                </div>
              ))}
            </div>
            <p className="wl-foot">Each role is a model you choose in Settings. The writer and the director are already picked for you.</p>
          </section>
        ) : page === 1 ? (
          <section key="lab" className="wl-page">
            <div className="wl-kicker">And when you want more</div>
            <h2 id="wl-title">The lab: a workshop for models</h2>
            <p className="wl-sub">An assistant that does the fiddly model work with you.</p>
            <div className="wl-row wl-labrow">
              {LAB.map((r, i) => (
                <div key={r.key} className={`wl-cell wl-cell-${r.key}`}>
                  {i > 0 && <ChevronRight className="wl-arrow" size={18} style={{ '--i': i - 1, '--n': LAB.length } as React.CSSProperties} />}
                  <Station role={r} i={i} n={LAB.length} />
                </div>
              ))}
            </div>
            <p className="wl-foot">It asks before big downloads, and every turn shows what it cost.</p>
          </section>
        ) : (
          <section key="screen" className="wl-page">
            <div className="wl-kicker">Your private things</div>
            <h2 id="wl-title">Public or private: you decide</h2>
            <p className="wl-sub">Some readers are moderated by whoever runs them. They only see what you define “public”.</p>
            <ScreenDemo />
            <p className="wl-foot">You always see everything. What counts as private is yours to say, in Settings → Public & private.</p>
          </section>
        )}
        <div className="wl-buttons">
          <div className="wl-dots" aria-hidden="true">
            <span className={page === 0 ? 'on' : ''} />
            <span className={page === 1 ? 'on' : ''} />
            <span className={page === 2 ? 'on' : ''} />
          </div>
          {page === 0 ? (
            <button className="btn ghost" onClick={() => void finish()}>
              Skip
            </button>
          ) : (
            <button className="btn ghost" onClick={() => setPage(page - 1)}>
              <ArrowLeft size={15} /> Back
            </button>
          )}
          {page < 2 ? (
            <button className="btn primary" onClick={() => setPage(page + 1)}>
              Next <ArrowRight size={15} />
            </button>
          ) : (
            <button className="btn primary" onClick={() => void finish()}>
              {onboarding?.seen.welcome ? 'Close' : 'Let’s set up'} <ArrowRight size={15} />
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
