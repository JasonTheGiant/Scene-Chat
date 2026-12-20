import { BookOpen, Clapperboard, RotateCcw } from 'lucide-react'
import { DEFAULT_EXPERIENCE, type ChatExperience, type ModelsExperience } from '../../../../shared/onboarding'
import { useStore } from '../../store'
import { CHAT_CHOICES, MODELS_CHOICES, Pick } from '../ExperienceDialog'
import { GUIDES } from '../GuideViewer'
import { Field, Sub } from './parts'

/**
 * Settings → Help & guides: the landing page of the first start again, the setup guides (docs/guides), the answers of the first start (how much
 * the app explains), and Reset hints. Nothing here is part of the form: each change is kept at once.
 */
export default function HelpSection(): React.JSX.Element {
  const { onboarding, set, run, toast } = useStore()
  const e = onboarding?.experience ?? (onboarding?.existing ? { chat: 'used' as const, models: 'expert' as const } : DEFAULT_EXPERIENCE)

  const answer = async (patch: { chat?: ChatExperience; models?: ModelsExperience }): Promise<void> => {
    const next = await run(window.api.onboarding.experience({ chat: e.chat, models: e.models, ...patch }))
    if (next) set({ onboarding: next })
  }
  const resetHints = async (): Promise<void> => {
    const next = await run(window.api.onboarding.resetHints())
    if (!next) return
    set({ onboarding: next })
    toast('The hint cards will show again where you are new, and the setup list on the Characters page until everything on it is done.', 'info')
  }
  const groups = [...new Set(GUIDES.map((g) => g.group))]

  return (
    <>
      <Sub title="How Scene Chat works" hint="The pages of the first start: who makes a reply, what the lab does, and what stays private." />
      <button className="help-guide help-tour" onClick={() => set({ welcomeOpen: true })}>
        <Clapperboard size={16} /> Show the crew, the lab and the screen
      </button>
      <Sub title="Setup guides" hint="For what Scene Chat needs but does not install itself: step by step, with links to each service's own help." />
      <div className="help-guides">
        {groups.map((group) => (
          <div key={group} className="help-group">
            <div className="help-group-title">{group}</div>
            {GUIDES.filter((g) => g.group === group).map((g) => (
              <button key={g.slug} className="help-guide" onClick={() => set({ guideOpen: g.slug })}>
                <BookOpen size={15} /> {g.title}
              </button>
            ))}
          </div>
        ))}
      </div>

      <Sub title="How much the app explains" hint="Your answers to the questions of the first start. Where you are new, the setup list and the hint cards explain in full, and the hint cards show by themselves." />
      <Field label="Character-chat apps" block>
        <Pick label="Character-chat apps" choices={CHAT_CHOICES} value={e.chat} onPick={(chat) => void answer({ chat })} />
      </Field>
      <Field label="Picture models and ComfyUI" block>
        <Pick label="Picture models and ComfyUI" choices={MODELS_CHOICES} value={e.models} onPick={(models) => void answer({ models })} />
      </Field>

      <Sub title="Hints" hint="Each page has a ? that shows its hint card again. Reset hints shows them all again, and the setup list too, as on the first start." />
      <div className="row gap">
        <button className="btn" onClick={() => void resetHints()}>
          <RotateCcw size={15} /> Reset hints
        </button>
      </div>
    </>
  )
}
