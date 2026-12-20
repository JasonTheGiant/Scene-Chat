/** What the lab's server side and its chat view share. See src/lab. */
import type { LabPin, LabRouting } from './offers'

export interface LabConfig {
  /** OpenRouter model that runs the loop. Must support tool calling. */
  orchestratorModel: string
  /** Model that looks at images. '' = the orchestrator; 'local' = the picture model's own text encoder through ComfyUI (nothing leaves this machine, one image per question). */
  visionModel: string
  /** Model that rewrites change requests into engineering tickets. '' = the orchestrator. */
  clerkModel: string
  civitaiHost: string
  /**
   * Civitai searches and example pictures include what Civitai rates adult. Off by default: searches
   * leave adult models out and example pictures are asked at Civitai's lowest level. Whatever comes
   * back is still screened (server/ratings.ts) and minors and real people are still left out.
   */
  civitaiAdult: boolean
  /** ComfyUI's models folder: downloads land in its subfolders. */
  modelsDir: string
  /** Per turn: how many steps (model calls) and renders before it hands back. */
  maxSteps: number
  maxRenders: number
  /** Per file. */
  /**
   * A reply that says what it will do next and calls no tool is answered with "go on" instead of
   * ending the turn (lab/handback.ts). On by default; the owner is asked about it the first time it
   * happens (shared/onboarding.ts, 'lab.goOn').
   */
  goOn: boolean
  /**
   * OpenRouter providers the orchestrator's requests are not sent to, by name as the lab's tool rows
   * show them (provider). For a model one of whose providers loses or garbles the arguments of tool calls.
   */
  skipProviders: string[]
  /**
   * How the orchestrator is given its tools. short (the default): every tool with the opening of its
   * description and its parameters by name, and the whole description of a tool when it first uses
   * it (tool_help, or with the answer to its first call): what goes out with every step is about a
   * third as long. full: every description in full with every step. A model with a small context
   * gets the short list whatever this says.
   */
  toolList?: 'short' | 'full'
  /**
   * Which provider an OpenRouter orchestrator's steps go to (shared/offers.ts, lab/offers.ts): the
   * app picks the cheapest offer the limits here allow and keeps a chat on it. Absent: it picks,
   * with no limits but the precision the model's own maker serves it at.
   */
  routing?: LabRouting
  /**
   * A lab trial that is expected to keep the graphics card busy longer than this, in minutes, is put
   * to the owner first (a question in the lab view), and runs only on their yes. 0: every trial that
   * renders asks.
   */
  trialAskMinutes: number
  /**
   * A trial asks ComfyUI to let go of its models after each group of renders that share them, and
   * reports how long that took. Off by default: it unloads the models the owner's chats render with too,
   * so their next picture waits for them to load again.
   */
  trialRelease: boolean
}

/**
 * What model calls used, added up, as the services counted it. Not every service says everything:
 * counted and priced say how many of the calls came with a count of tokens and with a price.
 */
export interface LabSpent {
  calls: number
  counted: number
  priced: number
  /** Tokens read: everything a call was sent. */
  promptTokens: number
  /** Of those, the ones the service had read just before and charged at its lower price for that. */
  cachedTokens: number
  /** Tokens written. */
  completionTokens: number
  /** In dollars, as OpenRouter charged it. */
  cost: number
}
export const noSpend = (): LabSpent => ({ calls: 0, counted: 0, priced: 0, promptTokens: 0, cachedTokens: 0, completionTokens: 0, cost: 0 })
export const spentTogether = (a: LabSpent | undefined, b: LabSpent | undefined): LabSpent => {
  const out = noSpend()
  for (const s of [a, b]) if (s) for (const k of Object.keys(out) as (keyof LabSpent)[]) out[k] += s[k] ?? 0
  return out
}

/** What one turn of a lab session used: the row under the turn (LabItem 'spent'), and while the turn runs, its account so far. */
export interface LabTurnSpent {
  /** The orchestrator model the steps ran on. */
  model: string
  /** The orchestrator's own steps: each is one call that is sent the instructions, the tool list and the conversation. */
  steps: LabSpent
  /** Other models the tools called on the way (the one that looks at pictures, the clerk, a caption or a direction written again). */
  others: LabSpent
  /** Who OpenRouter sent the steps to: provider, and how many steps. */
  providers: Record<string, number>
  /** What the steps sent, in characters, by part: where the tokens read come from. */
  sent: { instructions: number; tools: number; conversation: number }
  /** The steps one by one, in order: kept for finding out how a service charges, and not shown in the chat. */
  each?: LabStepSpent[]
}

/**
 * One step of a turn, as the service reported it. A number the service did not give is left out,
 * so that a missing price is not read as a price of zero.
 */
export interface LabStepSpent {
  at: number
  /** Who OpenRouter sent this step to. */
  provider?: string
  promptTokens?: number
  /** Of the tokens read, the ones charged at the lower price for text the service had just read. */
  cachedTokens?: number
  /** Of the tokens read, the ones the service says it stored for that lower price (some charge more for these). */
  cacheWriteTokens?: number
  completionTokens?: number
  /** Dollars, as OpenRouter charged it. */
  cost?: number
  /** What the step sent, in characters, by part. */
  sent: { instructions: number; tools: number; conversation: number }
  /** The tools the model called in its answer, by name. */
  called: string[]
  /** The offer that answered, by OpenRouter's name for it, where the app picked the offer (shared/offers.ts), and the precision it states. */
  offer?: string
  precision?: string
  /** How long the first word took, and the whole step, in ms. */
  firstMs?: number
  ms?: number
  /** Tool calls of this step whose arguments arrived unreadable, or without their main part. */
  broken?: number
}

/** running: working on a turn. waiting: it asked a question and the next message is the answer. */
export type LabStatus = 'idle' | 'running' | 'waiting'

/** The owner's scale, best first. */
export const LAB_VERDICTS = ['success', 'good', 'acceptable', 'off-target', 'failure'] as const
export type LabVerdict = (typeof LAB_VERDICTS)[number]
/** What each step means, in the owner's terms. Shown under the buttons and given to the orchestrator with every review. */
export const LAB_VERDICT_MEANING: Record<LabVerdict, string> = {
  success: 'nothing to complain about: this is the target',
  good: 'no complaints if this is the best that can be done',
  acceptable: 'progress, and fine to leave here unless there is still ground to cover',
  'off-target': 'something different from what was wanted, but nothing in it is broken',
  failure: 'something is actively wrong in the image and it ruins the immersion'
}

/**
 * What the owner says about an image, from the review pane. It stays with the image: the
 * orchestrator is told when it changes, and gets it again every time it looks at the image.
 */
export interface LabReview {
  verdict?: LabVerdict
  /** What is right or wrong with it, in the owner's words. */
  note: string
  at: number
}

/**
 * The ids of a session's pictures, videos and sounds: img-007, vid-012, aud-015. Each kind is numbered
 * on its own (img-001, vid-001, img-002), so an id names one thing by its prefix and number together;
 * the order they were made in is the order of the session's list, not of the numbers. (Sessions from
 * before 2026-12-14 have one run of numbers across the kinds, and a video made before 2026-12-05 has
 * an img- id; ids are looked up as they are, so those still work.)
 */
export const MEDIA_ID = /^(?:img|vid|aud)-\d{3}$/

/**
 * The steps of a turn, in the order they are made, as the lab's trial tool names them
 * (docs/trial-tool.md): reply, direction and caption are written by text models, picture, video
 * and sound are rendered by ComfyUI, motion_prompt is written between the
 * picture and the video. voice is listed last but hangs off the reply: its line is reply, voice.
 */
export const TURN_STAGES = ['reply', 'direction', 'caption', 'picture', 'motion_prompt', 'video', 'sound', 'voice'] as const
export type TurnStage = (typeof TURN_STAGES)[number]
/** What a trial can be asked to make: any step, the voice included. */
export const TRIAL_MAKES = TURN_STAGES
export type TrialMake = (typeof TRIAL_MAKES)[number]
/**
 * One render a lab trial made (or found made already), as the row of its variant and run keeps it:
 * what the trial's card on the lab page shows beside the picture, the video or the sound.
 */
export interface TrialRender {
  /** What it is: a picture (also when absent: a trial kept before videos), a video, a sound (a video with its sound), a voice, or what a saved workflow put out. */
  kind?: 'picture' | 'video' | 'sound' | 'voice' | 'graph'
  /** The session media it is: a picture (img-), a video (vid-) or a sound (aud-). */
  image: string
  /** This session had rendered the very job already (the same graph, value for value): that one, and nothing was rendered. */
  sameAs?: boolean
  /** The job's print (comfy.renderPrint for a picture; for the others the job, its inputs and the graph that runs). */
  renderPrint: string
  seed: number
  /** A picture: what it was rendered with, as the workflow took it. */
  unet?: string
  loras?: { name: string; strength: number }[]
  steps?: number
  cfg?: number
  sampler?: string
  scheduler?: string
  width?: number
  height?: number
  mode?: 't2i' | 'i2i'
  /** A video, a sound or a workflow's output: the workflow that ran (a saved one tried, or the one adopted); a picture: the picture workflow it was made with. */
  workflow?: string
  /** A video: its frames and their rate as the file has them, how many parts it was made in, its length in seconds, and the motion prompts it was made from. */
  frames?: number
  fps?: number
  parts?: number
  videoSeconds?: number
  prompts?: string[]
  /** The words said in the video, or spoken by the voice. */
  line?: string
  /** A sound: what it was asked to sound like. */
  soundPrompt?: string
  /** ComfyUI jobs it took, one after the other (a video in parts is several, and so is its join). */
  jobs?: number
  /** Something that did not come out as asked (a sound left out, frames not drawn in between). */
  note?: string
  /** A saved workflow's other outputs, beyond the one this is. */
  more?: string[]
  /** The renders that load the same models are one group, rendered one after the other. */
  group: string
  /** Seconds from the job going in to its picture, split at the first step of sampling: loading (models, encoding) and running. */
  seconds?: number
  loadSeconds?: number
  runSeconds?: number
  /** The last render of its group, when release is on: how long ComfyUI took to let go of its models after it. */
  releaseSeconds?: number
  /** The most the PC's RAM and the graphics card's memory held while it rendered, as ComfyUI reported them about once a second, in GB. */
  peakRamGB?: number
  peakVramGB?: number
  /** The model files the render loads, with their sizes in GB when the file is found. */
  files?: { kind: string; name: string; GB?: number }[]
}

// ---------- a trial's card (src/lab/trialcard.ts makes it; LabTrial.tsx shows it) ----------

/**
 * Where a tile of a trial stands. waiting: nothing of it is being made yet. writing: a text model
 * writes a text it is made from. generating: ComfyUI makes its picture, video or sound. done, failed;
 * stopped: the owner's stop (or a server restart) came before it was made.
 */
export type LabTrialTileState = 'waiting' | 'writing' | 'generating' | 'done' | 'failed' | 'stopped'

/** What a tile shows: its picture, video or sound, served at url (a blind trial's by a name that says nothing of it). */
export interface LabTrialMedia {
  url: string
  kind: 'picture' | 'video' | 'sound'
  width?: number
  height?: number
  rating?: LabRating
  hidden?: boolean
  review?: LabReview
  /** Still being made, or ended without a file. */
  state?: 'rendering' | 'unfinished'
}

/** A line of a tile's details pane: a text a model wrote on the way to the tile (or one kept or edited, which cost nothing). */
export interface LabTrialWriting {
  /** What it is, in plain words: "the caption", "the direction". */
  job: string
  /** written: a model wrote it; edited: the words of a change put into it; kept: as the baseline has it; record: the chat's own; passed: written with the direction. */
  how: 'written' | 'edited' | 'kept' | 'record' | 'passed' | 'laid out'
  models?: string[]
  tokensRead?: number
  tokensWritten?: number
  charged?: number
  seconds?: number
  /** Tokens written a second. */
  perSecond?: number
  /** Another tile made it first: its cost and time are counted there, and once in the total. */
  sharedWith?: string
  failed?: string
  /** What the session keeps it as (trn-, prm-). */
  id?: string
}

/** A line of a tile's details pane: a picture, video or sound ComfyUI made on the way to the tile, with its time and memory. */
export interface LabTrialRendering {
  /** "the picture", "the video", "the sound", "the voice". */
  job: string
  media?: string
  /** This session had made the very job already: nothing was rendered. */
  sameAs?: boolean
  sharedWith?: string
  seconds?: number
  loadSeconds?: number
  runSeconds?: number
  releaseSeconds?: number
  peakRamGB?: number
  peakVramGB?: number
  /** The model files it read, and their sizes added up. */
  files?: { kind: string; name: string; GB?: number }[]
  filesGB?: number
  seed?: number
  model?: string
  workflow?: string
  size?: string
  steps?: number
  jobs?: number
  note?: string
  failed?: string
}

export interface LabTrialTile {
  /** The tile's name for the calls of the card: for a blind trial a random one that says nothing of the variant or of the order it was made in. */
  id: string
  /** The variant and run: absent while a blind trial's labels are not back. */
  variant?: string
  run?: number
  /** Of a trial of several bases: the base it is made on. */
  base?: string
  state: LabTrialTileState
  /** Why it failed or was not made, in words: absent while blind, since the words can name the variant. */
  why?: string
  media?: LabTrialMedia
  /** The session media it is (img-, vid-, aud-): absent while blind. */
  image?: string
  /** A trial of a text: the text made, whole. */
  text?: string
  /** The details pane: absent while blind. */
  writings?: LabTrialWriting[]
  renders?: LabTrialRendering[]
}

/** A change of a variant in plain words; a change of words with the place before and after, and how often the words were found. */
export interface LabTrialChange {
  name: string
  said: string
  before?: string
  after?: string
  count?: number
}

export interface LabTrialVariant {
  /** Empty while a blind trial's labels are not back: its tiles are then one group (of several bases, one per base), shuffled. */
  name: string
  /** Of a trial of several bases: the base the group is of. The card groups by base, then variant. */
  base?: string
  changes: LabTrialChange[]
  tiles: LabTrialTile[]
}

/**
 * A kept trial as the owner's card shows it, made by the server for the page. While a blind trial's
 * labels are not back it holds nothing that tells the tiles apart: no variant names, no changes, no
 * seeds or times per tile, no media ids, and the tiles' order is a shuffle kept with the trial.
 */
export interface LabTrialCard {
  sessionId: string
  /** trl-001 */
  id: string
  /** The tool call's row it belongs to. */
  itemId?: string
  label?: string
  make: TurnStage
  /** What a tile shows. */
  shows: 'picture' | 'video' | 'sound' | 'text'
  /**
   * A trial of texts whose texts the card shows whole from the start (the trial's showTexts: the owner asked
   * to read them). Absent: each text is folded to one line and opens on a tap, since a text that only feeds a
   * picture or a video is not what the owner judges.
   */
  textsOpen?: boolean
  /** What is tested, in plain words. */
  tested: string
  /** What it is made from: absent while blind. */
  base?: string
  /**
   * A trial of several bases (slice 6): each base's name, in order, and what it is (absent while blind:
   * the names alone, which say which scene a tile is of and nothing of its variant).
   */
  bases?: { name: string; base?: string }[]
  /** Of several bases, once the labels are back and the trial has ended: for each variant, on how many bases it differed from the baseline more than its runs differ (the answer's measured.acrossBases). */
  acrossBases?: { variant: string; differsOn: string; bases: Record<string, string> }[]
  state: 'running' | 'done' | 'stopped'
  repeats: number
  /** A blind trial: how many tiles have a verdict, and whether (and why) the labels are back. */
  blind?: { revealed?: 'verdicts' | 'owner'; verdicts: number; of: number }
  variants: LabTrialVariant[]
  estimate?: { renders: number; writings: number; minutes: number }
  progress: { done: number; of: number; startedAt: number; endedAt?: number }
  /** Every stage counted once, shared ones too. */
  totals: { renders: number; writings: number; seconds: number; renderSeconds: number; charged?: number; wallSeconds?: number }
}

/** A trial's card changed: a tile started, finished, got a verdict, or the labels came back. */
export interface LabTrialEvent {
  sessionId: string
  card: LabTrialCard
}

/** The number of a media id, within its kind (img-007 → 7). */
export const mediaNumber = (id: string): number => Number(/^(?:img|vid|aud)-(\d+)$/.exec(id)?.[1] ?? 0)

/**
 * The tag a picture or a video of a session carries. public: anyone who can see the owner's screen may
 * see it. private: what the owner counts as private (their screen's criteria). The orchestrator sets it where it makes
 * the thing, the owner can change it in the review pane, and the owner's switch in the lab's header
 * hides everything that is not tagged public: so a picture with no tag is hidden with the private ones.
 */
export const LAB_RATINGS = ['public', 'private'] as const
export type LabRating = (typeof LAB_RATINGS)[number]

export interface LabImage {
  id: string // img-007, or vid-012 for a video, aud-015 for a sound
  file: string // inside the session folder
  source: string // render | civitai-example | civitai-image | file
  label?: string
  width?: number
  height?: number
  review?: LabReview
  /**
   * rendering: the picture is still being made; it has its number already, so it can be reviewed.
   * unfinished: the render ended without a picture, and the entry is kept for the review it was given.
   * Either way there is no file to show.
   */
  state?: 'rendering' | 'unfinished'
  /** The owner chose not to see it, whatever it shows: blanked out in dark red on their screens only. The orchestrator is not told and still sees the image. */
  hidden?: boolean
  /** Its tag (pictures and videos; a sound has none). Absent: nobody has tagged it. */
  rating?: LabRating
  /** The owner set the tag: the orchestrator's tagging leaves it alone from then on. */
  ratedBy?: 'owner'
}

/**
 * The pegged message: the one thing the orchestrator needs the owner to see, shown as a tab on the
 * message box, where nothing the lab does in the meantime scrolls it away. There is one per session
 * at most. The orchestrator puts it up, replaces it and takes it down (peg_message); the owner opens
 * it, and what they then send is their answer to it.
 * question: an answer or a decision is wanted. review: something is to be looked at and judged.
 * notice: something the owner has to know, with no answer needed.
 */
export const LAB_PEG_KINDS = ['question', 'review', 'notice'] as const
export type LabPegKind = (typeof LAB_PEG_KINDS)[number]
/** What the tab says for each kind. */
export const LAB_PEG_LABEL: Record<LabPegKind, string> = { question: 'Question for you', review: 'For you to review', notice: 'For you to read' }
/** A pegged message says what is asked of the owner, not everything about it: its longest, in characters. */
export const LAB_PEG_MAX = 600
export interface LabPeg {
  id: string
  kind: LabPegKind
  text: string
  at: number
  /**
   * The owner has it open: the message box answers it, on every device that shows the session.
   * While it is open the orchestrator cannot change it or take it down (what it sends waits).
   */
  open?: boolean
}

/** One entry of the queued message: something the owner wrote, or (image set) their review of that image as it stands. */
export interface LabQueuedPart {
  id: string
  text: string
  image?: string
  /** Written as the answer to the pegged message: that message's text. */
  reply?: string
  /** Sent over from a chat: where from, and the picture and video that came along (ids of the session's images). */
  from?: string
  images?: string[]
}

interface ItemBase {
  id: string
  at: number
}

/** What the owner says about one of several things a tool asks to remove. question: not decided, they want to know something first. */
export type LabChoiceAnswer = 'yes' | 'no' | 'question'
/** One of the things such a question names: a line about it, and the owner's answer once given (note: their question about it). */
export interface LabChoice {
  key: string
  text: string
  answer?: LabChoiceAnswer
  note?: string
}
/** The owner's answers to such a question, by the key of each thing. One that is left out counts as no. */
export type LabDecisions = Record<string, { answer: LabChoiceAnswer; note?: string }>
export type LabItem =
  /**
   * queued: not read by the orchestrator yet. There is one queued message at a time; what the owner
   * writes or reviews before it is read is added to it (the same item, with more text). While it is
   * queued, parts lists its entries one by one, so that each can be taken out again; the orchestrator
   * reads them together, as one message.
   */
  | (ItemBase & {
      kind: 'user'
      text: string
      queued?: boolean
      /**
       * A queued message that is staged: it holds reviews (and notes) alone, and the owner has not sent
       * it. The orchestrator reads none of it until they press Send or write a message, which takes it along.
       */
      held?: boolean
      parts?: LabQueuedPart[]
      /** A message sent over from a chat (the scene panel's lab button): which turn it is about, and the picture and video that came with it. */
      from?: string
      images?: string[]
      /** Sent from the open pegged message, as the answer to it: that message's text. */
      reply?: string
    })
  | (ItemBase & { kind: 'assistant'; text: string; thinking?: string })
  | (ItemBase & {
      kind: 'tool'
      name: string
      args: string // JSON as the model wrote it
      status: 'running' | 'done' | 'error' | 'stopped'
      result?: string // JSON, shortened
      images?: string[] // ids of the images this call added
      seconds?: number
      /** The OpenRouter provider that wrote the call, when OpenRouter said (see LabConfig.skipProviders). */
      provider?: string
      /** A trial call: the kept trial it made or was answered from (trl-001), whose card the row shows. */
      trial?: string
      /**
       * A trial_run of a saved trial that is blind (lab/savedtrials.ts), known when the row is made: its
       * arguments (the changes it adds) are kept off the page from the first moment, as a blind trial call's are.
       */
      blindRun?: boolean
      /**
       * A single-shot call (chat_replay, render, chat_video, ...) that made one thing: it is kept as a
       * trial of one (lab/shots.ts), and the row shows it as one tile with its details (lab:shotCard).
       */
      shot?: boolean
    })
  /**
   * confirm: not a question of the orchestrator's but the app's own, before a tool removes something
   * from the PC (the question says what and why). It is answered with Yes or No; anything else the
   * owner writes goes back to the orchestrator as a question, and nothing is removed.
   * choices: the tool names several things, and each is answered by itself (yes, no, or a question
   * about that one); what was said yes to is removed, the rest stays.
   * multiple: the orchestrator's options may be picked together (ticked, then sent as one answer);
   * without it one click on an option is the answer. Either way the owner can write their own.
   */
  | (ItemBase & { kind: 'question'; question: string; options?: string[]; multiple?: boolean; answer?: string; confirm?: boolean; choices?: LabChoice[]; about?: 'trial' | 'replace' })
  /** popup: the owner is also shown it as a notice over the page when it arrives (the trial's fallback to single shots). */
  /** pause: the turn stopped at the step limit and goes on when the owner writes (shown in gold, pulsing while it is the last word). */
  | (ItemBase & { kind: 'notice'; text: string; tone: 'info' | 'error'; popup?: boolean; pause?: boolean })
  /** What the turn that ends here used. session: the whole session so far, this turn included. */
  | (ItemBase & { kind: 'spent'; session: LabSpent } & LabTurnSpent)

export interface LabSessionSummary {
  id: string
  title: string
  status: LabStatus
  model: string
  createdAt: number
  updatedAt: number
  /** What the session's finished turns used, every model together (recorded since 2026-12-09). */
  spent?: LabSpent
}

export interface LabSession extends LabSessionSummary {
  items: LabItem[]
  images: Record<string, LabImage>
  /** The downloads this session started that are not finished, and the ones that failed. */
  transfers?: LabTransfer[]
  /** The pegged message, when the orchestrator has one up. */
  peg?: LabPeg
  /**
   * Conversation only: a call sends the conversation's own words and nothing else (no lab
   * instructions, notes or tool list, no tool calls and results, no turn records or pictures).
   */
  conversationOnly?: boolean
  /** The offer the chat's steps ask for: which provider serves it, and who chose that (shared/offers.ts). */
  offer?: LabPin
  /** The turn under way (working, or waiting for an answer): what it has used so far, shown at the bottom of the chat until the turn's own row takes its place. */
  account?: LabAccount
  /**
   * Where the tool call in progress stands, for a page that loads in the middle of it: progress
   * otherwise only reaches a page as events, and a sampler step can take half a minute.
   */
  progress?: LabProgressEvent
}

// ---------- pushed to the browser ----------

/** A new item, or a new state of one already shown (matched by id). */
export interface LabItemEvent {
  sessionId: string
  item: LabItem
  images?: Record<string, LabImage>
  /** The item was taken away: a queued message with nothing left in it. */
  gone?: boolean
}
export interface LabStatusEvent {
  sessionId: string
  status: LabStatus
  title: string
  model: string
  updatedAt: number
}
/** The offer a session's steps ask for changed (the app picked one, or the owner did), or (no offer) was given back to the app. */
export interface LabOfferEvent {
  sessionId: string
  offer?: LabPin
}
/** What the turn under way has used so far, in the shape of the row a finished turn gets. session: the whole session, this turn so far included. */
export type LabAccount = LabTurnSpent & { session: LabSpent }
/**
 * The turn under way used something more: a step ended, or a tool called another model. Without an
 * account: the turn is over and left no row (a turn that ends with a row says so by that row).
 */
export interface LabAccountEvent {
  sessionId: string
  account?: LabAccount
}
/** The pegged message changed: put up, replaced, opened or closed by the owner, or (no peg) taken down. */
export interface LabPegEvent {
  sessionId: string
  peg?: LabPeg
}
/** An image that is new, or changed (its review, its state, its tag, hidden or shown), or (gone) was taken away: a render that ended without a picture. */
export interface LabImageEvent {
  sessionId: string
  image: LabImage
  gone?: boolean
}
/** The reply being written: everything so far. Becomes an assistant item with the same id. */
export interface LabStreamEvent {
  sessionId: string
  itemId: string
  text: string
  thinking: string
}
/** A model download as it stands: sent about once a second while it runs. */
export interface LabDownload {
  name: string
  /** Bytes so far, and of the whole file. */
  received: number
  total: number
  /** Bytes per second over the last few seconds. */
  rate: number
  /** Seconds left at that rate; absent while nothing is arriving. */
  eta?: number
  /** How many connections it is coming over at the moment (a file is fetched in pieces, several at once). */
  connections?: number
  /** Every byte is there and the file is being read through for its hash: how far that is, 0 to 1. */
  checked?: number
}

/**
 * A download the lab started that runs by itself, beside the conversation: it is shown above the
 * message box, and the orchestrator is told when what it fetched can be used.
 * queued: waiting for its turn. downloading, checking: under way. done: the file is in its folder.
 * error, cancelled: it is not, and why.
 */
export type LabTransferState = 'queued' | 'downloading' | 'checking' | 'done' | 'error' | 'cancelled'
export interface LabTransfer {
  id: string
  /** The lab session that asked for it. Absent: nobody waits to be told. */
  session?: string
  /** What the orchestrator called it when it asked ("vae"), and the file's name. */
  label: string
  file: string
  /** Where it comes from, in words ("Hugging Face, owner/repo"). */
  from: string
  /** The folder of the models folder it goes to. */
  folder: string
  bytes: number
  state: LabTransferState
  /** Other downloads (by id) that have to be there too before this file can be used. */
  needs: string[]
  /** It is there, and so is everything it needs. */
  ready: boolean
  download?: LabDownload
  error?: string
  createdAt: number
  finishedAt?: number
}
/** A download changed: its progress (about once a second) or its state. */
export interface LabTransferEvent {
  transfer: LabTransfer
}

const GB = 1024 ** 3
const MB = 1024 ** 2
/** "3.21 GB" / "412 MB": three significant figures in the unit that fits the whole file. */
const sizeText = (bytes: number, of: number): string => (of >= GB ? `${(bytes / GB).toFixed(2)} GB` : `${Math.round(bytes / MB)} MB`)
function timeText(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} s`
  const minutes = Math.round(seconds / 60)
  return minutes < 90 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}
/** The parts of a download's status line: how much of how much, how fast, how long still. */
export function downloadText(d: LabDownload): { size: string; percent: number; rate: string; left: string } {
  const percent = d.total ? Math.min(100, Math.floor((d.received / d.total) * 100)) : 0
  return {
    size: `${sizeText(d.received, d.total)} of ${sizeText(d.total, d.total)}`,
    percent,
    rate: d.rate >= MB ? `${(d.rate / MB).toFixed(1)} MB/s` : `${Math.round(d.rate / 1024)} KB/s`,
    left: d.received >= d.total && d.total ? `checking${d.checked !== undefined && d.checked < 1 ? ` ${Math.floor(d.checked * 100)}%` : ''}` : d.received === 0 ? 'starting' : d.eta === undefined ? 'stalled' : `${timeText(d.eta)} left`
  }
}

/** Live state of the tool call in progress. */
export interface LabProgressEvent {
  sessionId: string
  itemId: string
  fraction?: number
  preview?: string
  download?: LabDownload
}

export interface LabTicket {
  id: string
  status: string
  kind: string
  area: string
  title: string
  resolution: string
  /** 'lab': the orchestrator closed it itself. Absent on an open ticket and on one the engineer closed. */
  closedBy?: string
}

/** Everything the settings dialog shows. */
export interface LabSetup {
  config: LabConfig
  civitaiToken: boolean
  brief: string
  notes: string
  tickets: LabTicket[]
  /** The instruction blocks the lab may rewrite. */
  rules: { id: string; about: string; rewritten: boolean; characters: number; changedAt?: string }[]
  dataDir: string
}
