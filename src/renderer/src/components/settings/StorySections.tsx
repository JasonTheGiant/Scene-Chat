import { useEffect, useRef, useState } from 'react'
import { Check as CheckIcon, ScanFace, Sparkles } from 'lucide-react'
import { DEFAULT_PERSONA_ID } from '../../../../shared/persona'
import { PICTURE_CHECK_MODES, REPLY_PLAN_CHOICES, THINKING_CHOICES, type DecisionModelInfo, type PictureCheckMode, type CharacterImageCandidate, type CharacterImageProgress, type ReplyPlan, type Settings, type Thinking } from '../../../../shared/types'
import { errorText, media } from '../../lib'
import { useStore } from '../../store'
import CandidateOverlay from '../CandidateOverlay'
import ModelPicker from '../ModelPicker'
import PersonaGenerateDialog from '../PersonaGenerateDialog'
import TagPicker, { useRulesets } from '../TagPicker'
import { Check, Field, Fold, Num, type SettingsForm } from './parts'
import { DEFAULT_STYLE } from '../../../../shared/styles'
import { StyleSelect } from '../StylePicker'

// ---------------------------------------------------------------- You

type PersonaJob = { state: 'running'; stage: string; progress: number; preview?: string } | { state: 'ready'; candidate: CharacterImageCandidate }

/** Who the owner is in the stories, and the picture they are drawn from. */
export function PersonaSection({ f }: { f: SettingsForm }): React.JSX.Element {
  const { s, up } = f
  const { set, saveSettings, run, toast } = useStore()
  const [job, setJob] = useState<PersonaJob | undefined>()
  const [generating, setGenerating] = useState(false)
  useEffect(
    () =>
      window.api.events.onCharImage((e: CharacterImageProgress) => {
        if (e.characterId !== DEFAULT_PERSONA_ID) return
        setJob((j) => (j?.state === 'running' ? { ...j, stage: e.stage, progress: e.progress >= 0 ? e.progress : j.progress, preview: e.preview ?? j.preview } : j))
      }),
    []
  )
  // a picture that was made and not taken is thrown away when the dialog closes
  const made = useRef<string | undefined>(undefined)
  made.current = job?.state === 'ready' ? job.candidate.file : undefined
  useEffect(
    () => () => {
      if (made.current) void window.api.persona.discardImage(made.current)
    },
    []
  )
  const render = async (freshSeed = false): Promise<void> => {
    if (job?.state === 'ready') void window.api.persona.discardImage(job.candidate.file)
    setJob({ state: 'running', stage: 'Starting', progress: 0 })
    try {
      // the render works from the saved persona: save its text first (only the persona, not the other sections)
      await saveSettings({ persona: s.persona })
      setJob({ state: 'ready', candidate: await window.api.persona.renderImage(freshSeed) })
    } catch (e) {
      setJob(undefined)
      toast(errorText(e))
    }
  }
  const adopt = async (): Promise<void> => {
    if (job?.state !== 'ready') return
    const next = await run(window.api.persona.adoptImage(job.candidate))
    if (!next) return
    set({ settings: next })
    // keep unsaved text edits; take only the image fields
    up('persona', { reference: next.persona.reference, referencePrompt: next.persona.referencePrompt, referenceSeed: next.persona.referenceSeed })
    setJob(undefined)
  }
  const discard = (): void => {
    if (job?.state === 'ready') void window.api.persona.discardImage(job.candidate.file)
    setJob(undefined)
  }
  const reference = s.persona.reference ? media('persona', s.persona.reference) : undefined

  return (
    <>
      <div className="persona-grid default">
        <div className="img-tile">
          <div className="img-tile-head">
            <span>Your picture</span>
            {s.persona.referencePrompt && (
              <em className="ok" title={s.persona.referencePrompt}>
                <CheckIcon size={11} /> in use
              </em>
            )}
          </div>
          <div className="img-tile-img" onClick={() => reference && set({ lightbox: reference })}>
            {reference ? <img src={reference} alt="" draggable={false} /> : <div className="img-tile-empty"><ScanFace size={26} /></div>}
          </div>
          <div className="img-tile-actions">
            <button
              className="btn small block"
              disabled={job?.state === 'running' || !s.persona.appearance.trim()}
              onClick={() => void render()}
              title={s.persona.appearance.trim() ? 'Make a picture of you from your appearance' : 'Describe your appearance first'}
            >
              <Sparkles size={13} /> Generate
            </button>
          </div>
        </div>
        <div className="persona-fields">
          <div className="field-head">
            <span className="muted small">This is you in every story, unless a character has its own version of you (character editor → You, with this character).</span>
            <div className="assist">
              <button className="assist-btn" onClick={() => setGenerating(true)} title="Write this from a prompt">
                <Sparkles size={12} /> Generate…
              </button>
            </div>
          </div>
          <Field label="Your name">
            <input className="input" value={s.persona.name} onChange={(e) => up('persona', { name: e.target.value })} />
          </Field>
          <Field label="About you" hint="Who you are in the story.">
            <textarea className="input" rows={4} value={s.persona.description} onChange={(e) => up('persona', { description: e.target.value })} />
          </Field>
          <Field label="Your appearance" hint="Optional. With it, you can be drawn into pictures.">
            <textarea className="input" rows={5} value={s.persona.appearance} onChange={(e) => up('persona', { appearance: e.target.value })} />
          </Field>
          <p className="muted small">
            There is no personality here: that is yours to play. Your picture is made from your appearance and keeps you looking the same whenever you are in a scene (camera on 3PV).
          </p>
        </div>
      </div>
      {generating && (
        <PersonaGenerateDialog
          onCancel={() => setGenerating(false)}
          onDone={(draft) => {
            setGenerating(false)
            up('persona', draft)
          }}
        />
      )}
      {job && (
        <CandidateOverlay
          title="New picture of you"
          running={job.state === 'running' ? job : undefined}
          candidate={job.state === 'ready' ? { ...job.candidate, src: media('persona', job.candidate.file) } : undefined}
          onDiscard={discard}
          onRetry={() => void render(true)}
          onUse={() => void adopt()}
        />
      )}
    </>
  )
}

// ---------------------------------------------------------------- Writing

/** How replies read: their length, what may be in them, the owner's own rules. */
export function WritingSection({ f }: { f: SettingsForm }): React.JSX.Element {
  const { s, up, setS } = f
  const { closeSettings, openRules } = useStore()
  // the tags there are to pick a chat's default from (the lab makes them)
  const tagLibrary = useRulesets()
  const o = s.openrouter
  return (
    <>
      <Field label="Reply length" hint="How much the character writes in one reply.">
        <select className="input" value={o.replyLength} onChange={(e) => up('openrouter', { replyLength: e.target.value as Settings['openrouter']['replyLength'] })}>
          <option value="short">Short</option>
          <option value="medium">Medium</option>
          <option value="long">Long</option>
        </select>
      </Field>
      <div className="set-note">
        What a story should follow is not a setting any more: it is kept with the rules, from what holds for every story down to one chat.{' '}
        <button
          className="link"
          onClick={() => {
            closeSettings()
            openRules()
          }}
        >
          Open Rules
        </button>
      </div>
      <div className="set-note">
        <strong>Ground rules</strong>: what holds in every story, told to every model that writes or directs one (what a story may contain, how plainly it is told). Empty until you write them.{' '}
        <button
          className="link"
          onClick={() => {
            closeSettings()
            openRules('ground.rules')
          }}
        >
          Write ground rules
        </button>
      </div>
      <div className="set-note">
        <strong>Alternate</strong>: a second way of making pictures and videos, with its own negative, caption wording and video model, used when a condition you write holds of a picture. None until you make one: then every picture and video is made the standard way.{' '}
        <button
          className="link"
          onClick={() => {
            closeSettings()
            openRules('alternates')
          }}
        >
          Alternate
        </button>
      </div>
      <p className="muted small">
        Two floors hold whatever the ground rules say: everyone depicted is an adult, and no real person is depicted. Beyond them Scene Chat filters nothing of its own: nothing you type and nothing a model writes is changed or held back. A limit can only come from the model you picked or from the service that runs it.
      </p>
      <Field label="Style" hint="The style a new chat is made in when its character names none. A character can have its own default style (its editor), and a chat can be switched to another in its header.">
        {/* '' and not nothing: the whole form is sent, and a key that is not there would leave the saved style as it was */}
        <StyleSelect value={s.style} label="The app's default style" emptyLabel="Default" emptyIs={DEFAULT_STYLE} onChange={(style) => setS((p) => ({ ...p, style: style ?? '' }))} />
      </Field>
      {!!tagLibrary?.tags.length && (
        <Field block label="Kind of story" hint="The tags a new chat starts with. They decide which sets of extra rules apply; a chat can pick its own with the tags button in its header.">
          <TagPicker lib={tagLibrary} value={s.chatTags ?? []} onChange={(chatTags) => setS((p) => ({ ...p, chatTags }))} />
        </Field>
      )}
      <Fold summary={`up to ${o.writerMaxTokens} tokens a reply · the last ${o.historyMessages} messages are read`}>
        <div className="grid-2">
          <Field label="Longest reply (tokens)" hint="A hard stop, above the reply length. A token is about three quarters of a word.">
            <Num value={o.writerMaxTokens} step={50} min={100} onChange={(writerMaxTokens) => up('openrouter', { writerMaxTokens })} />
          </Field>
          <Field label="How far back it reads (messages)" hint="More remembers more of the chat, and costs more with every reply.">
            <Num value={o.historyMessages} min={4} max={400} onChange={(historyMessages) => up('openrouter', { historyMessages })} />
          </Field>
        </div>
      </Fold>
    </>
  )
}

// ---------------------------------------------------------------- Story models

const THINKING_NAMES: Record<Thinking, string> = { default: "Model's default", off: 'Off', on: 'On' }

/** Whether one job's model thinks before it answers. */
function ThinkingPick({ value, onChange }: { value: Thinking | undefined; onChange: (v: Thinking) => void }): React.JSX.Element {
  const now = value ?? 'default'
  return (
    <div className="think-pick">
      <span className="muted small">Thinking</span>
      <div className="segmented" role="group" aria-label="Thinking">
        {THINKING_CHOICES.map((c) => (
          <button key={c} type="button" className={now === c ? 'active' : ''} aria-pressed={now === c} onClick={() => onChange(c)}>
            {THINKING_NAMES[c]}
          </button>
        ))}
      </div>
    </div>
  )
}

const REPLY_PLAN_NAMES: Record<ReplyPlan, string> = { off: 'Off', video: 'Turns with a video', all: 'Every turn' }

/** Which model does which job of a reply. */
const PICTURE_CHECK_NAMES: Record<PictureCheckMode, string> = { off: 'Off', record: 'Check', retry: 'Check and redo' }

/** Whether each picture of a reply is looked at once it is made, by which model, and what happens when it misses something. */
function PictureCheckField({ f }: { f: SettingsForm }): React.JSX.Element {
  const { s, up } = f
  const d = s.decisions ?? { model: '', pictures: 'off' as PictureCheckMode, floor: 0.3, sure: 0.7, retryOn: [], maxSide: 1568, minSide: 280 }
  const [models, setModels] = useState<DecisionModelInfo[] | undefined>()
  const [failed, setFailed] = useState('')
  useEffect(() => {
    window.api.decisions.models().then(setModels, (e: unknown) => setFailed(errorText(e)))
  }, [])
  // the model that is set stays in the list whether or not the service lists it under that name
  const ids = [...new Set([...(d.model ? [d.model] : []), ...(models ?? []).map((m) => m.id)])]
  const listed = models?.find((m) => m.id === d.model)
  return (
    <Field
      block
      label="Check each picture"
      hint="Once a picture is made, a small fast model looks at it and says how sure it is that the picture shows what was asked for: who is in it, what they are doing, what they wear. It takes about a second and a small fraction of a cent. What it found is under “How this turn was made”."
    >
      <div className="think-pick">
        <div className="segmented" role="group" aria-label="Check each picture">
          {PICTURE_CHECK_MODES.map((m) => (
            <button key={m} type="button" className={d.pictures === m ? 'active' : ''} aria-pressed={d.pictures === m} disabled={m !== 'off' && !d.model} onClick={() => up('decisions', { pictures: m })}>
              {PICTURE_CHECK_NAMES[m]}
            </button>
          ))}
        </div>
      </div>
      {d.pictures === 'retry' && (
        <em className="hint">
          Check and redo: when a picture clearly misses something that has been marked as decisive, it is made once more and the better of the two is kept, before any video is made from it. Nothing is marked
          yet{d.retryOn?.length ? ` except: ${d.retryOn.join(', ')}` : ''}, unless the lab has added its own “must” lines: the lab marks a point only after it has held the model against pictures you reviewed. Until then this does
          the same as Check.
        </em>
      )}
      <label className="field">
        <span>Checked by</span>
        <select className="input" value={d.model} onChange={(e) => up('decisions', e.target.value ? { model: e.target.value } : { model: '', pictures: 'off' })}>
          <option value="">No model (nothing is checked)</option>
          {ids.map((id) => (
            <option key={id} value={id}>
              {models?.find((m) => m.id === id)?.name ?? id}
            </option>
          ))}
        </select>
        <em className="hint">
          {failed
            ? `The list of models could not be read (${failed}).`
            : listed?.price !== undefined
              ? `${listed.id} · $${listed.price} per million tokens read`
              : 'These are “decision models”: they answer yes-or-no questions about a picture with a number instead of words. They run online at OpenRouter.'}
        </em>
      </label>
      <Fold title="Advanced: how strict the check is">
        <label className="field">
          <span>Counts as missed below (percent sure)</span>
          <Num value={Math.round(d.floor * 100)} min={5} max={95} step={5} onChange={(v) => up('decisions', { floor: Math.min(95, Math.max(5, v || 30)) / 100 })} />
          <em className="hint">Each point the model checks gets a number from 0 to 100: how sure it is that the picture has it. A point under this number counts as missed, one at {Math.round((d.sure ?? 0.7) * 100)} or more counts as there, and between the two nothing is concluded. Lower it if good pictures are being found at fault; raise it if bad ones pass.</em>
        </label>
      </Fold>
    </Field>
  )
}

export function ModelsSection({ f }: { f: SettingsForm }): React.JSX.Element {
  const { s, up, pickable } = f
  const { keys } = useStore()
  const o = s.openrouter
  const history = o.modelHistory ?? []
  const picker = (value: string, onChange: (v: string) => void): React.JSX.Element => (
    <ModelPicker value={value} onChange={onChange} models={pickable} history={history} onForget={(id) => up('openrouter', { modelHistory: history.filter((x) => x !== id) })} hideModerated={o.hideModerated} />
  )
  return (
    <>
      <p className="muted small">
        Every reply is made by AI models working in turn. You choose which model does each job; they can all be the same one. A model either runs online at OpenRouter (paid per use), or on this PC.
      </p>
      {!keys?.openrouter && !s.local?.url?.trim() && (
        <div className="set-note warn">
          There is nothing to write with yet. Add an OpenRouter key, or the address of a model server on this PC:{' '}
          <button className="link" onClick={() => f.go('connections')}>
            Accounts &amp; connections
          </button>
        </div>
      )}
      <Field block label="Writer" hint="Writes what the character says and does. This is the model whose style you read.">
        {picker(o.writerModel, (writerModel) => up('openrouter', { writerModel }))}
        <ThinkingPick value={o.writerThinking} onChange={(writerThinking) => up('openrouter', { writerThinking })} />
      </Field>
      <Field block label="Director" hint="Works behind the scenes before each reply: steers the story, keeps track of where everyone is and what they wear, and decides what the picture shows.">
        {picker(o.directorModel, (directorModel) => up('openrouter', { directorModel }))}
        <ThinkingPick value={o.directorThinking} onChange={(directorThinking) => up('openrouter', { directorThinking })} />
      </Field>
      <Field
        block
        label="Plan each reply first"
        hint="Before the writer starts, the director reads your message and notes in a few lines what it already made so, what happens next and how much is said. The writer then follows that plan, so a reply picks up where your message left off. It is one more short call, so the first words appear a moment later. A turn where you direct the reply yourself is not planned."
      >
        <div className="think-pick">
          <div className="segmented" role="group" aria-label="Plan each reply first">
          {REPLY_PLAN_CHOICES.map((c) => (
            <button key={c} type="button" className={(o.replyPlan ?? 'off') === c ? 'active' : ''} aria-pressed={(o.replyPlan ?? 'off') === c} onClick={() => up('openrouter', { replyPlan: c })}>
              {REPLY_PLAN_NAMES[c]}
            </button>
          ))}
        </div>
        </div>
      </Field>
      <div className="field">
        <Check
          checked={!!o.imagePromptModel}
          onChange={(on) => up('openrouter', { imagePromptModel: on ? o.imagePromptModel || o.writerModel : '' })}
          label="A separate caption writer"
          hint="A third model turns the director's short note for a picture into the full description the picture is made from, while the reply is being written. Off: the director writes that description itself."
        />
        {!!o.imagePromptModel && picker(o.imagePromptModel, (imagePromptModel) => up('openrouter', { imagePromptModel }))}
        {!!o.imagePromptModel && <ThinkingPick value={o.captionThinking} onChange={(captionThinking) => up('openrouter', { captionThinking })} />}
      </div>
      <PictureCheckField f={f} />
      <p className="muted small">
        Thinking: some models reason before they answer. That can make a better answer, but it takes longer and costs more. Off asks the model to answer straight away, On asks it to reason first. A model
        that cannot do without it (or cannot reason at all) just answers as it always does.
      </p>
      <Check
        checked={o.hideModerated}
        onChange={(hideModerated) => up('openrouter', { hideModerated })}
        label="Hide moderated models"
        hint="Leaves models out of these lists when the service that runs them filters content itself."
      />

      <Fold title="Online or on this PC: which to pick?">
        <ul className="muted small set-list">
          <li>
            <b>OpenRouter (online)</b>: the strongest models, and nothing for your graphics card to do, so text and pictures never wait for each other. It costs a little per reply, what you write leaves your PC, and some models are
            moderated by whoever runs them.
          </li>
          <li>
            <b>ComfyUI's text encoder (this PC)</b>: the small language model your picture model already loads. Nothing to install and no cost. It answers in one piece instead of word by word, waits its turn behind pictures and videos,
            and cannot run the lab. Worth trying as director or caption writer.
          </li>
          <li>
            <b>A model server (this PC)</b>: any model you download, run by a program such as Ollama or LM Studio. Free and private, but it shares the graphics card with ComfyUI, so a reply with a picture pays for loading both. Set
            up under Accounts &amp; connections.
          </li>
        </ul>
      </Fold>
      <Fold summary={`writer ${o.writerTemperature} · director ${o.directorTemperature}`} title="Advanced: temperature">
        <p className="muted small">How freely a model picks its words. Higher is more surprising and less steady; lower is more predictable. 0.6 to 1 suits most models.</p>
        <div className="grid-2">
          <Field label="Writer temperature">
            <Num value={o.writerTemperature} step={0.05} min={0} max={2} onChange={(writerTemperature) => up('openrouter', { writerTemperature })} />
          </Field>
          <Field label="Director temperature">
            <Num value={o.directorTemperature} step={0.05} min={0} max={2} onChange={(directorTemperature) => up('openrouter', { directorTemperature })} />
          </Field>
        </div>
      </Fold>
    </>
  )
}
