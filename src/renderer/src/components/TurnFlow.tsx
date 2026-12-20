import { Fragment, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, ArrowDown, ArrowRight, BookOpen, Captions, Check, Clapperboard, Copy, Film, Image as ImageIcon, ListChecks, Loader2, MessageSquareText, ScrollText, SlidersHorizontal, X } from 'lucide-react'
import type { FlowOutput, FlowOutputId, FlowStep, FlowUse, TurnFlow as Flow } from '../../../shared/types'
import TurnRecipes from './TurnRecipes'

/**
 * How a turn was made, as a chart that fills most of the screen: the steps the turn had, top to
 * bottom and then left to right, each with the model that ran it, what it worked out, how much it
 * was given and what that cost. It opens from the notes of a reply.
 *
 * Every output has a colour and a sign of its own, and a step shows above itself, in those colours,
 * what it takes of the steps before it: so no line has to cross the chart to say who reads what. An
 * output that no later step takes stays white. A step the turn did not have is not drawn.
 *
 * The data is the server's (turn:flow, server/turnflow.ts), the same the lab reads with chat_turn_flow.
 *
 * The sheet has a second view, Prompts and settings (TurnRecipes.tsx): what ComfyUI was asked for
 * when it made the picture and the video, to read and to copy. A step that ComfyUI made links to it.
 */

type Kind = 'reply' | 'answers' | 'direction' | 'scene' | 'caption' | 'picture' | 'prompts' | 'video'

/** The kind of thing an output is: the last picture's caption is a caption, and so on. */
const kindOf = (id: FlowOutputId): Kind => (id === 'lastCaption' ? 'caption' : id === 'lastPicture' ? 'picture' : id)

const SIGN: Record<Kind, typeof Film> = {
  reply: MessageSquareText,
  answers: ListChecks,
  direction: Clapperboard,
  scene: BookOpen,
  caption: Captions,
  picture: ImageIcon,
  prompts: ScrollText,
  video: Film
}

const count = (n: number): string => Math.round(n).toLocaleString('en-US')
const dollars = (n: number): string => (n === 0 ? '$0' : n < 0.0001 ? 'under $0.0001' : `$${n.toFixed(n < 0.01 ? 4 : 3)}`)
const seconds = (n: number): string => (n >= 60 ? `${Math.floor(n / 60)} min ${Math.round(n % 60)} s` : `${n < 10 ? n.toFixed(1) : Math.round(n)} s`)

/** How much a step's last call was given, on one scale for every step (a token is about four characters). */
const weight = (u: FlowUse | undefined): number => (u ? (u.given.fixed + u.given.rules + u.given.material) / (u.given.unit === 'tokens' ? 1 : 4) : 0)

/** What a step takes of an earlier output: that output's sign and colour again, with the part it takes. */
function Taken({ output, part, picks }: { output: FlowOutput; part: string; picks: boolean }): React.JSX.Element {
  const Sign = SIGN[kindOf(output.id)]
  return (
    <div className={`flow-tile taken k-${kindOf(output.id)} ${picks ? 'picks' : ''}`} title={picks ? 'No model reads this as text: the app goes by it when it decides what this step is given or made with.' : output.about}>
      <Sign size={14} />
      <div>
        <b>{output.title}</b> <span>{picks ? `decides ${part}` : part}</span>
      </div>
    </div>
  )
}

/** Something a step made, where it is made. White when nothing later in the turn takes it. */
function Made({ output }: { output: FlowOutput }): React.JSX.Element {
  const Sign = SIGN[kindOf(output.id)]
  const size = [output.size, output.characters !== undefined ? `${count(output.characters)} characters` : undefined, output.tokens !== undefined ? `about ${count(output.tokens)} tokens` : undefined].filter(Boolean).join(' · ')
  return (
    <div className={`flow-tile made k-${kindOf(output.id)} ${output.usedBy.length ? '' : 'unused'}`}>
      <div className="flow-tile-head">
        <Sign size={19} />
        <b>{output.title}</b>
      </div>
      <p>{output.about}</p>
      {size && <div className="flow-size">{size}</div>}
      {output.says && <div className="flow-says">{output.says}</div>}
      {output.parts && output.parts.length > 1 && (
        <ul className="flow-parts">
          {output.parts.map((p) => (
            <li key={p.name}>
              <span>{p.name}</span>
              <i>{count(p.characters)}</i>
            </li>
          ))}
        </ul>
      )}
      {output.kept && <div className="flow-kept">kept for the next message</div>}
    </div>
  )
}

/** What a step's calls came to: a bar of what the last one was given, in three shades, and the numbers under it. */
function Use({ use, max }: { use: FlowUse; max: number }): React.JSX.Element {
  const { fixed, rules, material, unit } = use.given
  const given = fixed + rules + material
  const several = use.calls > 1
  return (
    <div className="flow-use">
      <div className="flow-meter" style={{ width: `${Math.max(14, Math.round((weight(use) / (max || 1)) * 100))}%` }} aria-hidden>
        <i className="fixed" style={{ flexGrow: fixed }} />
        <i className="rules" style={{ flexGrow: rules }} />
        <i className="material" style={{ flexGrow: material }} />
      </div>
      <div className="flow-given">
        Given <b>{count(given)}</b> {unit}
        {unit === 'characters' && <span title="The model's service gave no count of tokens for this call, so the lengths are in characters."> (not counted in tokens)</span>}
      </div>
      <ul className="flow-split">
        <li>
          <i className="fixed" />
          {count(fixed)} built in
        </li>
        <li>
          <i className="rules" />
          {count(rules)} lab rules
        </li>
        <li>
          <i className="material" />
          {count(material)} this turn
        </li>
      </ul>
      <div className="flow-cost">
        {several ? (
          <>
            <b>{use.calls} calls</b>
            {use.promptTokens !== undefined && ` · ${count(use.promptTokens)} tokens in, ${count(use.completionTokens ?? 0)} out in all`}
          </>
        ) : (
          <>
            Wrote <b>{use.wrote.tokens !== undefined ? `${count(use.wrote.tokens)} tokens` : `${count(use.wrote.characters)} characters`}</b>
          </>
        )}
        {` · ${seconds(use.seconds)}`}
        {use.cost !== undefined && (
          <>
            {' · '}
            <b>{dollars(use.cost)}</b>
          </>
        )}
      </div>
    </div>
  )
}

function Step({ step, n, max, onRecipe }: { step: FlowStep; n: number; max: number; onRecipe?: (id: string) => void }): React.JSX.Element {
  return (
    <div className={`flow-node ${step.kind} ${step.state ?? ''}`}>
      <div className="flow-node-head">
        <span className="flow-n">{n}</span>
        <b>{step.title}</b>
        {step.state === 'making' && <Loader2 size={13} className="spin" />}
        {step.state === 'failed' && <AlertTriangle size={13} />}
      </div>
      {step.model && <div className="flow-model">{step.model.replace(/\.(safetensors|gguf|json)$/i, '')}</div>}
      <p>{step.worksOut}</p>
      {step.reads.length > 0 && <div className="flow-reads">Also reads {step.reads.join(', ')}.</div>}
      {step.state === 'failed' && step.error && <div className="flow-error">{step.error}</div>}
      {step.kind === 'render' && !step.state && onRecipe && (
        <button className="btn small flow-recipe" onClick={() => onRecipe(step.id)} title="The prompt, the models, the LoRAs and the sampler's numbers it was made with, to read and to copy">
          <SlidersHorizontal size={13} /> Its prompt and settings
        </button>
      )}
      {step.use ? <Use use={step.use} max={max} /> : step.kind === 'model' && !step.state && <div className="flow-reads">Its calls were not counted when this was made.</div>}
      {step.parts && (
        <ul className="flow-calls">
          {step.parts.map((p) => (
            <li key={p.name}>
              <span>
                {p.name}
                {p.calls > 1 ? ` (${p.calls} calls)` : ''}
              </span>
              <i>{p.promptTokens !== undefined ? `${count(p.promptTokens)} in, ${count(p.completionTokens ?? 0)} out` : `${count(p.given.fixed + p.given.rules + p.given.material)} characters`}</i>
            </li>
          ))}
        </ul>
      )}
      {step.plan && (
        <details className="flow-left">
          <summary>Written from a plan</summary>
          <p style={{ whiteSpace: 'pre-wrap' }}>{step.plan}</p>
        </details>
      )}
      {step.retried && (
        <details className="flow-left">
          <summary>Answered twice: {step.retried.outcome}</summary>
          <p>{step.retried.why}</p>
          <ul>
            {step.retried.found.map((l) => (
              <li key={l}>{l}</li>
            ))}
            {step.retried.left?.map((l) => (
              <li key={`left ${l}`}>still in the second answer: {l}</li>
            ))}
          </ul>
        </details>
      )}
      {step.checked && (
        <details className="flow-left">
          <summary>{step.checked.summary}</summary>
          <ul>
            {step.checked.lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </details>
      )}
      {step.unguided && !step.assembled?.unguided && (
        // written for a model with no rules yet (rule isolation, slice D); a video step says it in its assembly line already
        <details className="flow-left">
          <summary>{step.unguided.says}</summary>
          <ul>
            <li>Nothing is written for this model of: {step.unguided.blocks.join(', ')}. The Rules page has each model's rules.</li>
          </ul>
        </details>
      )}
      {step.assembled && (
        <details className="flow-left">
          <summary>{step.assembled.summary}</summary>
          <ul>
            {step.assembled.lines.map((l, i) => (
              <li key={`${i} ${l}`}>{l}</li>
            ))}
          </ul>
        </details>
      )}
      {step.leftOut && (
        <details className="flow-left">
          <summary>
            {step.leftOut.lines.length > 0 && `${count(step.leftOut.characters)} characters of rules left out, being for other turns`}
            {step.leftOut.lines.length > 0 && step.leftOut.givenAfterAll?.length ? ' · ' : ''}
            {step.leftOut.givenAfterAll?.length ? `${step.leftOut.givenAfterAll.length} given on a second try` : ''}
          </summary>
          <ul>
            {step.leftOut.lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
            {step.leftOut.givenAfterAll?.map((l) => (
              <li key={`again ${l}`}>given after all: {l}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

/** What a step takes, above it. */
function Takes({ step, outputs }: { step: FlowStep; outputs: FlowOutput[] }): React.JSX.Element {
  return (
    <div className="flow-takes">
      {step.inputs.map((i) => {
        const from = outputs.find((x) => x.id === i.output)
        return from ? <Taken key={`${i.output} ${i.how}`} output={from} part={i.part} picks={i.how === 'picks'} /> : null
      })}
      {step.inputs.length > 0 && <ArrowDown size={15} className="flow-arrow" />}
    </div>
  )
}

function Chart({ flow, onRecipe }: { flow: Flow; onRecipe: (id: string) => void }): React.JSX.Element {
  const made = (id: FlowOutputId): FlowOutput | undefined => flow.outputs.find((x) => x.id === id)
  const writer = flow.steps.find((s) => s.id === 'writer')
  const director = flow.steps.find((s) => s.id === 'director')
  const later = flow.steps.filter((s) => s !== writer && s !== director)
  const max = Math.max(1, ...flow.steps.map((s) => weight(s.use)))
  const numbered = flow.steps.map((s) => s.id)
  const n = (s: FlowStep): number => numbered.indexOf(s.id) + 1
  const reply = made('reply')
  return (
    <div className="flow-chart">
      {/* the reply and its direction, left to right: the band every later step stands under */}
      <div className="flow-band">
        {writer && (
          <>
            <Step step={writer} n={n(writer)} max={max} />
            <ArrowRight size={16} className="flow-arrow" />
          </>
        )}
        {reply && <Made output={reply} />}
        {director && (
          <>
            <ArrowRight size={16} className="flow-arrow" />
            <Step step={director} n={n(director)} max={max} />
            <ArrowRight size={16} className="flow-arrow to-outs" />
            <div className="flow-outs">
              {director.writes.map((id) => {
                const o = made(id)
                return o ? <Made key={id} output={o} /> : null
              })}
            </div>
          </>
        )}
      </div>

      {later.length > 0 && (
        <div className="flow-steps">
          {later.map((s) => (
            <Fragment key={s.id}>
              <Takes step={s} outputs={flow.outputs} />
              <Step step={s} n={n(s)} max={max} onRecipe={onRecipe} />
              <div className="flow-below">
                <ArrowDown size={15} className="flow-arrow" />
                {s.writes.map((id) => {
                  const o = made(id)
                  return o ? <Made key={id} output={o} /> : null
                })}
              </div>
            </Fragment>
          ))}
        </div>
      )}

      <ul className="flow-legend">
        <li>
          <span className="flow-meter">
            <i className="fixed" />
            <i className="rules" />
            <i className="material" />
          </span>
          What a step was given: built into the app, the lab's rules, this turn's own material. A longer bar is more.
        </li>
        <li>
          <span className="flow-swatch" /> Above a step: what it takes of an earlier step, in that output's colour.
        </li>
        <li>
          <span className="flow-swatch picks" /> Dashed: the app goes by it; no model reads it.
        </li>
        <li>
          <span className="flow-swatch unused" /> White: nothing later in this turn takes it.
        </li>
      </ul>
    </div>
  )
}

const SENT = { text: 'Sent as text', image: 'Sent with a picture', video: 'Sent with a video' } as const

type View = 'steps' | 'recipes'
/** The view the sheet was last left on: someone who opens it for the prompts every time lands on them. */
const VIEW_KEY = 'scenechat.flowView'
const lastView = (): View => {
  try {
    return localStorage.getItem(VIEW_KEY) === 'recipes' ? 'recipes' : 'steps'
  } catch {
    return 'steps'
  }
}

export default function TurnFlow({ chatId, messageId, onClose }: { chatId: string; messageId: string; onClose: () => void }): React.JSX.Element {
  const [flow, setFlow] = useState<Flow | undefined>()
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [view, setView] = useState<View>(lastView)
  // the card to bring into view, when the other view was opened from a step
  const [focus, setFocus] = useState<string | undefined>()
  const show = (to: View, at?: string): void => {
    setView(to)
    setFocus(at)
    try {
      localStorage.setItem(VIEW_KEY, to)
    } catch {
      /* private browsing: the view is not remembered */
    }
  }

  useEffect(() => {
    let gone = false
    window.api.turn.flow(chatId, messageId).then(
      (f) => !gone && setFlow(f),
      (e: unknown) => !gone && setError(e instanceof Error ? e.message : String(e))
    )
    return () => {
      gone = true
    }
  }, [chatId, messageId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const copy = (): void => {
    if (!flow) return
    void navigator.clipboard?.writeText(JSON.stringify(flow, null, 2)).then(
      () => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1600)
      },
      () => undefined
    )
  }

  const t = flow?.totals
  return createPortal(
    <div className="flow-backdrop" onClick={onClose}>
      <div className="flow-sheet" role="dialog" aria-modal="true" aria-label="How this turn was made" onClick={(e) => e.stopPropagation()}>
        <div className="flow-head">
          <h2>How this turn was made</h2>
          <div className="segmented flow-views" role="tablist">
            <button role="tab" aria-selected={view === 'steps'} className={view === 'steps' ? 'active' : ''} onClick={() => show('steps')} title="Each model called, what it was given, what it wrote and what it cost">
              Steps
            </button>
            <button role="tab" aria-selected={view === 'recipes'} className={view === 'recipes' ? 'active' : ''} onClick={() => show('recipes')} title="What the picture and the video were made with: prompts, models, LoRAs and sampler settings, to copy">
              Prompts and settings
            </button>
          </div>
          {view === 'steps' && flow && t && (
            <div className="flow-totals">
              <span>{SENT[flow.sentAs]}</span>
              {flow.recorded && (
                <>
                  <span>
                    <b>{t.calls}</b> {t.calls === 1 ? 'call' : 'calls'} to text models
                  </span>
                  {t.promptTokens !== undefined && (
                    <span>
                      <b>{count(t.promptTokens)}</b> tokens in, <b>{count(t.completionTokens ?? 0)}</b> out
                    </span>
                  )}
                  {t.cost !== undefined && (
                    <span>
                      <b>{dollars(t.cost)}</b>
                    </span>
                  )}
                  <span>{seconds(t.seconds)} of writing</span>
                </>
              )}
            </div>
          )}
          <span className="spacer" />
          {view === 'steps' && flow && navigator.clipboard && (
            <button className="btn small" onClick={copy} title="The same data the lab reads with chat_turn_flow">
              {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy as JSON'}
            </button>
          )}
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={17} />
          </button>
        </div>
        <div className="flow-body">
          {view === 'recipes' && <TurnRecipes chatId={chatId} messageId={messageId} focus={focus} />}
          {view === 'steps' && error && <div className="flow-error">{error}</div>}
          {view === 'steps' && !flow && !error && (
            <div className="flow-wait">
              <Loader2 size={16} className="spin" /> Reading the turn
            </div>
          )}
          {view === 'steps' && flow && !flow.recorded && (
            <div className="flow-note">This turn was made before the app kept count of its calls. Its steps and what they made are shown; tokens, time and price are there for turns made from now on.</div>
          )}
          {view === 'steps' && flow && <Chart flow={flow} onRecipe={(id) => show('recipes', id)} />}
        </div>
      </div>
    </div>,
    document.body
  )
}
