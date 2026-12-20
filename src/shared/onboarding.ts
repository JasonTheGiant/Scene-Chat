/**
 * First times: what the app keeps about its owner's first meetings with it, for an onboarding pass
 * to build on (tours, hints, and questions asked the first time something happens). Kept on the
 * server (server/onboarding.ts), so every device of the owner agrees on what has been seen.
 *
 * Two kinds of record:
 * - seen: a name with the time it was first seen ("tour.home", "hint.direct"). A tour or a hint marks
 *   itself when it has been shown; what the names are is up to the screens that use them.
 * - first-time questions (FIRST_TIMES): something the app does by itself, on by default, that the
 *   owner is asked about the first time it happens: what happened, why, and whether to keep it. The
 *   server records that it happened (`fire`), every open page shows the question in the view it
 *   belongs to (components/FirstTime.tsx), and the answer is applied on the server (`answer`).
 *
 * To add one: an entry here, its effect in server/onboarding.ts (EFFECTS), and a call of
 * `onboarding.fire(id, detail)` where the thing happens.
 */

export interface FirstTimeChoice {
  id: string
  label: string
  /** The answer the app leans to: the first button. */
  primary?: boolean
  /** A section of Settings opened once it is answered (where the owner goes on with it). */
  settings?: string
}

export interface FirstTimeDef {
  id: string
  /** The view the question is asked in, since it is about something that view shows. any: wherever the owner is. */
  view: 'lab' | 'chat' | 'any'
  title: string
  /** What happened and why, for someone who meets it for the first time. */
  text: string
  choices: FirstTimeChoice[]
  /** Where the same choice is made later. */
  later: string
}

export const FIRST_TIMES: FirstTimeDef[] = [
  {
    id: 'lab.goOn',
    view: 'lab',
    title: 'The lab kept the orchestrator working',
    text: 'The orchestrator wrote what it would do next and then stopped without doing it. Some models do that after every report, and the work then waits until you write "continue". So the lab told it to go on by itself. It does this at most twice in a row, and never when the orchestrator asked you something or said it was finished.',
    choices: [
      { id: 'keep', label: 'Keep doing that', primary: true },
      { id: 'off', label: 'Turn it off' }
    ],
    later: 'Settings → Lab → Keep it working when it stops early'
  },
  {
    id: 'models.picked',
    view: 'any',
    title: 'A writer and a director were picked for you',
    text: "Scene Chat comes with no text model of its own. So at its first start it took the first model of OpenRouter's roleplay list, as OpenRouter lists it today, to write the replies and to direct the pictures. It is a starting point, not a recommendation: any model can do either job, and they can be different ones.",
    choices: [
      { id: 'choose', label: 'Choose another', settings: 'models' },
      { id: 'keep', label: 'Keep it', primary: true }
    ],
    later: 'Settings → Story models → Writer and Director'
  },
  {
    id: 'lab.picked',
    view: 'any',
    title: 'A model was picked to run the lab',
    text: "The lab is run by a text model that uses tools: it searches, downloads, renders and judges. Scene Chat comes with none of its own, so at its first start it took the first model of OpenRouter's programming list that can use tools and look at pictures. It is a starting point, not a recommendation. Every step it takes costs a little, and each lab turn shows what it spent.",
    choices: [
      { id: 'choose', label: 'Choose another', settings: 'lab' },
      { id: 'keep', label: 'Keep it', primary: true }
    ],
    later: 'Settings → Lab → Orchestrator'
  }
]

export const firstTimeDef = (id: string): FirstTimeDef | undefined => FIRST_TIMES.find((d) => d.id === id)

export interface FirstTimeRecord {
  /** When it first happened. */
  firedAt: number
  /** What it was about that time, in a line (what the orchestrator had written). */
  detail?: string
  /** The owner's answer (a choice's id), once given. */
  answer?: string
  answeredAt?: number
}

export interface OnboardingState {
  /** When this record began: the first start of an app that keeps it. */
  startedAt: number
  /** The app was already in use then (it had settings or characters): a tour of the basics is not for this owner. */
  existing: boolean
  seen: Record<string, number>
  firsts: Record<string, FirstTimeRecord>
  /** The owner's answers to the questions of the first start (components/ExperienceDialog.tsx); none yet: not asked, or not answered. */
  experience?: Experience
}

// ---------------------------------------------------------------- the first start's questions

/** Character-chat apps: never used one, or used them. */
export type ChatExperience = 'new' | 'used'
/** Picture models and ComfyUI: new to them, a little, or runs ComfyUI and knows their model files. */
export type ModelsExperience = 'new' | 'some' | 'expert'

export interface Experience {
  chat: ChatExperience
  models: ModelsExperience
  at: number
  /** Skipped rather than answered: the answers are the defaults. */
  skipped?: boolean
}

export const CHAT_EXPERIENCE: ChatExperience[] = ['new', 'used']
export const MODELS_EXPERIENCE: ModelsExperience[] = ['new', 'some', 'expert']

/** What a skipped question counts as: has used character chat, new to models. */
export const DEFAULT_EXPERIENCE: Pick<Experience, 'chat' | 'models'> = { chat: 'used', models: 'new' }

/** The questions of the first start wait for an answer: a new owner who has not answered or skipped them. */
/** The landing page of the first start (Welcome.tsx) comes before the questions: a new owner who has not seen it nor answered. */
export const showsWelcome = (s: OnboardingState | undefined): boolean => !!s && !s.existing && !s.experience && !s.seen.welcome

export const asksExperience = (s: OnboardingState | undefined): boolean => !!s && !s.existing && !s.experience

/**
 * Whether the owner is new to what one axis is about, so that the text explains in full and the hint
 * cards show by themselves. "A little" about models counts as new. An existing owner, never asked,
 * counts as experienced: the app was in use before any of this.
 */
export function newTo(s: OnboardingState | undefined, axis: 'chat' | 'models'): boolean {
  if (!s) return false
  const e = s.experience ?? (s.existing ? { chat: 'used', models: 'expert' } : DEFAULT_EXPERIENCE)
  return axis === 'chat' ? e.chat === 'new' : e.models !== 'expert'
}

// ---------------------------------------------------------------- the setup checklist

export type SetupStepId = 'text' | 'comfy' | 'writer' | 'pictures' | 'character'

export interface SetupStep {
  id: SetupStepId
  done: boolean
}

/** What the checklist reads: state every page already keeps (the store's keys, settings, ComfyUI status and characters). */
export interface SetupInput {
  keys: { openrouter: boolean }
  settings: {
    local?: { url?: string }
    openrouter: { writerModel: string; directorModel: string }
    comfy: { unet: string; clip: string; vae: string; workflow?: string }
  }
  comfyOnline: boolean
  characters: number
}

/** The steps a new owner goes through before a chat can have pictures, in order, each done or not. */
export function setupSteps(x: SetupInput): SetupStep[] {
  const c = x.settings.comfy
  return [
    { id: 'text', done: x.keys.openrouter || !!x.settings.local?.url?.trim() },
    { id: 'comfy', done: x.comfyOnline },
    { id: 'writer', done: !!x.settings.openrouter.writerModel.trim() && !!x.settings.openrouter.directorModel.trim() },
    { id: 'pictures', done: !!c.workflow?.trim() },
    { id: 'character', done: x.characters > 0 }
  ]
}

/** The checklist is shown on Home: to a new owner, until every step is done or it is hidden. */
export const showsChecklist = (s: OnboardingState | undefined, steps: SetupStep[]): boolean =>
  !!s && !s.existing && !s.seen['setup.hidden'] && steps.some((x) => !x.done)

/** The name a hint card is kept under in `seen`. */
export const hintSeen = (id: string): string => `hint.${id}`

/** What the lab's message box is filled with by "Have the lab set up pictures" (the owner sends it). */
export const LAB_PICTURES_REQUEST =
  'Set up pictures for me. First ask me what kind of pictures I want (realistic, illustrated, anime or something else). Then find a picture model that fits this PC, check with me before downloading anything large, test it and set it up as the picture workflow.'

/** What the lab's message box is filled with by the lab's "Set up video" starter (the owner sends it). */
export const LAB_VIDEO_REQUEST =
  'Set up video for me. A video is made from one of the pictures, so if pictures are not set up yet, tell me and stop. First ask me what kind of videos I want, whether they should have sound and speech, and how long I am willing to wait for one. Then find an image-to-video model that fits this PC, check with me before downloading anything large, test it on a picture and set it up as the video workflow.'

/** Whether a video model is set: in Settings (the default style's) or in any style of its own. */
export const videoSet = (videoWorkflow: string | undefined, styles: { video?: { workflow?: string } }[]): boolean => !!videoWorkflow?.trim() || styles.some((s) => !!s.video?.workflow?.trim())

/** The first-time question that waits for an answer in a view, oldest first. */
export function pendingFirstTime(state: OnboardingState | undefined, view: 'lab' | 'chat' | 'other'): { def: FirstTimeDef; record: FirstTimeRecord } | undefined {
  if (!state) return undefined
  return Object.entries(state.firsts)
    .filter(([, r]) => !r.answer)
    .sort(([, a], [, b]) => a.firedAt - b.firedAt)
    .map(([id, record]) => ({ def: firstTimeDef(id), record }))
    .find((x): x is { def: FirstTimeDef; record: FirstTimeRecord } => !!x.def && (x.def.view === 'any' || x.def.view === view))
}
