import { BookOpen, Check, Circle, FileUp, FlaskConical, Plus, Power, Sparkles, X } from 'lucide-react'
import { LAB_PICTURES_REQUEST, newTo, setupSteps, showsChecklist, type SetupStepId } from '../../../shared/onboarding'
import { comfyNote } from '../comfyNote'
import { useStore } from '../store'

interface StepWords {
  title: string
  /** For an owner new to what the step is about. */
  plain: string
  /** For one who knows it. */
  short: string
}

const WORDS: Record<SetupStepId, StepWords> = {
  text: {
    title: 'Connect a text service',
    plain:
      'The replies are written by an AI language model. Scene Chat reaches one online through OpenRouter (a service that sells access to many models, paid per use), or on this PC through a model server. Add an OpenRouter key, or the address of a server on this PC.',
    short: 'An OpenRouter key, or the address of a local model server.'
  },
  comfy: {
    title: 'Start ComfyUI',
    plain:
      'Pictures and videos are drawn by ComfyUI, a free program that runs picture models on your graphics card. Install it, then tell Scene Chat where it is, and Scene Chat can start it for you.',
    short: 'ComfyUI has to answer at the address in Accounts & connections.'
  },
  writer: {
    title: 'Choose who writes',
    plain:
      'Two jobs need a language model: the writer, who writes the replies, and the director, who decides what each picture shows. They can be the same model or two different ones.',
    short: 'A writer and a director model in Story models.'
  },
  pictures: {
    title: 'Set up pictures',
    plain:
      'A picture needs a picture model, the files ComfyUI draws with, and a picture workflow, the ComfyUI graph that runs them. The lab, an assistant inside Scene Chat, can find a model that suits this PC, download it, write and test the workflow and set it up, asking you along the way.',
    short: 'Have the lab set up a picture model and its workflow.'
  },
  character: {
    title: 'Make a character',
    plain:
      'A character is who you chat with: a name, a personality and a look, kept in a character card. Import a card you already have (PNG or JSON), have one written from a sentence, or fill one in yourself.',
    short: 'Import a Tavern card, generate one, or create one.'
  }
}

/**
 * The setup checklist (docs/onboarding.md): on Home, for a new owner, the steps before a chat can
 * have pictures, each done or not, with the button that does it. Every step is read from state the
 * page already has, so it ticks itself as soon as the thing is in place, on every device. It goes when
 * all are done, or with "Hide" (kept as `setup.hidden`; Settings → Help & guides → Reset hints brings it back).
 */
export default function SetupChecklist({ onImport, onGenerate, onCreate }: { onImport: () => void; onGenerate: () => void; onCreate: () => void }): React.JSX.Element | null {
  const { keys, settings, comfy, characters, onboarding, openSettings, askLab, set, run } = useStore()
  if (!settings || !keys) return null
  const steps = setupSteps({ keys, settings, comfyOnline: comfy.online, characters: characters.length })
  if (!showsChecklist(onboarding, steps)) return null
  const plain = (id: SetupStepId): boolean => newTo(onboarding, id === 'character' ? 'chat' : 'models')
  const expertPictures = !newTo(onboarding, 'models')
  const textDone = steps[0].done
  // pictures are drawn by ComfyUI, and the lab tests a picture model on it: neither way works before it answers
  const comfyDone = !!steps.find((s) => s.id === 'comfy')?.done
  const canStart = settings.comfy.startWith === 'background' ? !!settings.comfy.backgroundCommand.trim() : !!settings.comfy.launcherPath.trim()
  const done = steps.filter((s) => s.done).length
  const note = comfyNote(comfy)
  const next = steps.find((s) => !s.done)?.id

  const hide = async (): Promise<void> => {
    const s = await run(window.api.onboarding.seen('setup.hidden'))
    if (s) set({ onboarding: s })
  }
  const guide = (slug: string, label: string): React.JSX.Element => (
    <button className="btn small ghost" onClick={() => set({ guideOpen: slug })}>
      <BookOpen size={14} /> {label}
    </button>
  )
  const labButton = (primary: boolean): React.JSX.Element => (
    <button
      className={`btn small ${primary ? 'primary' : 'ghost'}`}
      disabled={!textDone || !comfyDone}
      title={
        !textDone
          ? 'Connect a text service first: the lab needs one to think with'
          : !comfyDone
            ? 'Start ComfyUI first: the lab tests a picture model on it'
            : 'Opens the lab with this request in its message box; nothing is sent until you send it'
      }
      onClick={() => askLab(LAB_PICTURES_REQUEST)}
    >
      <FlaskConical size={14} /> Have the lab set up pictures
    </button>
  )

  const actions: Record<SetupStepId, React.JSX.Element> = {
    text: (
      <>
        <button className="btn small primary" onClick={() => openSettings('connections')}>
          Add a key
        </button>
        {guide('openrouter', 'How to get an OpenRouter key')}
        {guide('local-models', 'Use a model on this PC instead')}
      </>
    ),
    comfy: (
      <>
        {canStart && !comfy.starting ? (
          <button className="btn small primary" onClick={() => void run(window.api.comfy.launch())}>
            <Power size={14} /> {comfy.needsInstall ? 'Open Comfy Desktop' : 'Start ComfyUI'}
          </button>
        ) : comfy.starting ? (
          <button className="btn small primary" disabled>
            {comfy.waiting === 'installing' ? 'Waiting for Comfy Desktop…' : 'Starting…'}
          </button>
        ) : (
          <button className="btn small primary" onClick={() => openSettings('connections')}>
            Tell Scene Chat where it is
          </button>
        )}
        {guide('comfyui', 'How to install ComfyUI')}
      </>
    ),
    writer: (
      <button className="btn small primary" onClick={() => openSettings('models')}>
        Choose models
      </button>
    ),
    // the app has no picture graph of its own: the lab sets up a model and its workflow; Settings picks among workflows already adopted (from a style or pack file)
    pictures: (
      <>
        {labButton(true)}
        {expertPictures && (
          <button className="btn small ghost" onClick={() => openSettings('images')}>
            Picture settings
          </button>
        )}
      </>
    ),
    character: (
      <>
        <button className="btn small primary" onClick={onCreate}>
          <Plus size={14} /> Create character
        </button>
        <button className="btn small ghost" onClick={onImport}>
          <FileUp size={14} /> Import card
        </button>
        <button className="btn small ghost" onClick={onGenerate}>
          <Sparkles size={14} /> Generate from a prompt
        </button>
      </>
    )
  }

  return (
    <section className="setup" aria-label="Getting set up">
      <header className="setup-head">
        <div>
          <h2>Getting set up</h2>
          <p className="muted small">
            {done} of {steps.length} done. Each step ticks itself once it is in place, in any order.
          </p>
        </div>
        <button className="icon-btn ghost" title="Hide this list (Settings → Help & guides → Reset hints brings it back)" aria-label="Hide this list" onClick={() => void hide()}>
          <X size={16} />
        </button>
      </header>
      <ol className="setup-steps">
        {steps.map((s) => {
          const w = WORDS[s.id]
          return (
            <li key={s.id} className={`setup-step ${s.done ? 'done' : ''} ${s.id === next ? 'next' : ''}`}>
              <span className="setup-mark" aria-hidden>
                {s.done ? <Check size={14} /> : <Circle size={14} />}
              </span>
              <div className="setup-text">
                <strong aria-label={s.done ? `${w.title} (done)` : undefined}>{w.title}</strong>
                {!s.done && <p>{plain(s.id) ? w.plain : w.short}</p>}
                {!s.done && <div className="setup-actions">{actions[s.id]}</div>}
                {!s.done && s.id === 'comfy' && note && <p className={`setup-note ${note.warn ? 'warn' : ''}`}>{note.text}</p>}
                {!s.done && s.id === 'pictures' && !comfyDone && <p className="setup-note">Start ComfyUI first (the step above): it draws the pictures, and the lab tests a picture model on it.</p>}
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
