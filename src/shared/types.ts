// Types shared by the main process, preload and renderer.
import type { HideFrom, RatedBy, Rating, ScreenSettings } from './screen'

export type Aspect = 'portrait' | 'landscape' | 'square'
export type NarrationMode = 'all' | 'dialogue' | 'skip-actions'
/**
 * Where the camera of a scene image stands. first: it is the user's eyes. third: it stands outside and
 * shows the user and the character together. second: it stands beside the two and shows the character
 * only, from the side; the user is beyond an edge of the frame, and no more of them is in the picture
 * than the part the action touches.
 */
export type Pov = 'first' | 'second' | 'third'
export type AssistMode = 'optimize' | 'expand'
export type AssistField =
  | 'tagline'
  | 'tags'
  | 'appearance'
  | 'personality'
  | 'scenario'
  | 'firstMessage'
  | 'exampleDialogue'
  | 'systemPrompt'
  | 'imageStyle'
/** The three reference views: the main (front) one, and turnarounds rendered from it. */
export type ReferenceView = 'front' | 'back' | 'side'
/** The extra views; 'front' is the card's own reference / referencePrompt / referenceSeed. */
export type TurnaroundView = Exclude<ReferenceView, 'front'>
export const TURNAROUND_VIEWS: TurnaroundView[] = ['back', 'side']
/** 'persona-reference': the user's persona with this character; 'persona-scene': the user in this character's scenario. */
export type CharacterImageKind = 'reference' | 'reference-back' | 'reference-side' | 'thumbnail' | 'persona-reference' | 'persona-scene'
export type ReferenceSource = 'thumbnail' | 'description'

export interface VoiceSettings {
  voiceId: string
  voiceName?: string
  modelId?: string // overrides the global ElevenLabs model
  stability: number
  similarityBoost: number
  style: number
  speed: number
}

/**
 * A character's voice for a voice workflow: a speech model on the owner's own PC (server/sound.ts).
 * Which of these a model uses is its workflow's business: one clones the recording, another makes
 * a voice from the description.
 */
export interface LocalVoice {
  /** A recording of the voice: a file inside the character folder. */
  sample?: string
  /** What is said in the recording, word for word: some models need it to clone a voice. */
  sampleText?: string
  /** The voice in words (age, pitch, pace, accent, manner): for a model that makes a voice from a description. */
  description?: string
}

/** A character has something a voice workflow can speak with. */
export const hasLocalVoice = (c: { localVoice?: LocalVoice } | undefined): boolean => !!(c?.localVoice?.sample || c?.localVoice?.description?.trim())

/**
 * The user's own character. No personality: that comes out in the chat. The default one lives in
 * Settings (its reference image in the library's persona folder); a character can carry its own.
 */
export interface Persona {
  name: string
  description: string // who they are; on a character: their role with that character
  appearance: string // physical description: what the image model draws when they are in the picture
  reference?: string // neutral-pose, plain-background reference image, rendered from the appearance
  referencePrompt?: string // the caption that rendered it: their identity wording in scene images
  referenceSeed?: number
}

export interface Character {
  id: string
  name: string
  chatName?: string // the name used in chats and stories ('' = same as the card name)
  tagline: string
  appearance: string // physical description: fed to every image prompt
  personality: string
  scenario: string // the opening scene
  firstMessage: string
  exampleDialogue: string
  systemPrompt: string // extra author instructions for the writer
  imageStyle: string // e.g. "anime illustration", "cinematic photograph"
  tags: string[]
  avatar?: string // thumbnail: file name inside the character folder
  avatarPrompt?: string // exact caption that rendered the thumbnail (when known)
  avatarSeed?: number
  reference?: string // neutral-pose, plain-background reference image
  referencePrompt?: string // the caption that rendered it: the identity wording reused in every scene
  referenceSeed?: number
  /** Same setup as the reference (base layer, backdrop, light), turned around: from behind, and in side profile. */
  views?: Partial<Record<TurnaroundView, ReferenceViewImage>>
  voice?: VoiceSettings // the ElevenLabs voice
  /** The voice a voice workflow speaks with, when one is set (Settings → Voice & sound). */
  localVoice?: LocalVoice
  /**
   * The user's persona with this character. Every empty field falls back to the default persona in
   * Settings; with an appearance of its own it also has its own reference image (in the character folder).
   */
  persona?: Partial<Persona>
  /** The user in this character's scenario, dressed for the role they play with them. */
  personaScene?: { file: string; prompt: string; seed: number }
  /**
   * The version of the character form this card was written or last updated for (shared/cardform.ts).
   * Absent on a card from before versions were kept: that is the first version. A card behind the
   * form is offered an update in the editor and on its page.
   */
  formVersion?: number
  /** The owner's switches: everything of this character, and of every chat with them, is withheld from that reader (shared/screen.ts). */
  hideFrom?: HideFrom
  /**
   * The style a new chat with this character starts in (shared/styles.ts), by id. Absent, or a style
   * that is not there any more: the app's default (Settings.style).
   */
  style?: string
  createdAt: number
  updatedAt: number
}

export interface ReferenceViewImage {
  file: string // inside the character folder
  prompt: string // the caption that rendered it
  seed: number
  from?: string // the front reference file it was turned from (a different one now = made from an older reference)
}

/**
 * A character the story introduced along the way (someone the user approached who is not on the card).
 * Kept with the scene so they can be recalled, and drawn the same way, later.
 */
export interface CastMember {
  name: string // their name, or a fixed label ("the bartender") until the story gives one
  appearance: string // permanent physical description: figure, build, face, hair
  personality: string
  outfit: string // what they wear, each garment with its colour: keeps them the same across images
}

export interface SceneState {
  location: string
  time: string
  description: string
  present: string
  mood: string
  memory: string[] // durable story facts the director maintains
  /** How the character differs from their card right now (outfit, hair, state). Empty = as on the card. */
  look?: string
  /** Everyone the story has established besides the card's character and the user. */
  cast?: CastMember[]
  /** What the story calls the user's character when not by the persona's name ("the Prince"). They are never cast, and in 1PV and 2PV never drawn as a figure. */
  userRole?: string
  /** Legacy: older chats stored a full copy of the description here. Read through chatLook(). */
  appearance?: string
  /**
   * The place itself, apart from what happens in it: its permanent, visible facts (what it is built of,
   * its fixed features, where its light comes from). Written when the story arrives somewhere and kept
   * word for word while the location is the same, so that every picture of the place is described
   * alike. Absent on chats from before it existed.
   */
  setting?: string
  /** One sentence that fixes the era and the kind of world for every picture of the story. Written once, at its start, and kept. */
  world?: string
  /** What the character wears, part of the body by part, as last recorded (OutfitForm). Absent on chats from before it existed. */
  wear?: OutfitForm
}

/**
 * The parts of the body an outfit is recorded by. It is a form and not a free list so that no part
 * can go unanswered: what a list leaves out (the legs under a breastplate), a picture model fills in
 * differently every time. 'over' is an outer layer (a cloak, a coat), 'other' whatever is worn or
 * carried on no one part (a belt, jewellery, a scabbard).
 */
export const WEAR_PARTS = ['head', 'torso', 'legs', 'feet', 'hands', 'over', 'other'] as const
export type WearPart = (typeof WEAR_PARTS)[number]
/** The items on each part, each with its colour; [] for a part that is bare. */
export type OutfitForm = Record<WearPart, string[]>

const PART_WORDS: Partial<Record<WearPart, string>> = { head: 'the head', torso: 'the torso', legs: 'the legs', feet: 'the feet', hands: 'the hands' }

/**
 * The items of a form as one list, each once, in the order of the parts. An item entered under more
 * than one part of the body (a suit of armour under torso and legs) says which parts it is on: named
 * once without them, a picture model draws it on the torso and leaves the legs to chance (the same
 * picture made again with only these words added had her legs covered; 2026-12-07).
 */
export const wornItems = (form: OutfitForm | undefined): string[] => {
  const out: { item: string; parts: WearPart[] }[] = []
  for (const part of WEAR_PARTS)
    for (const item of form?.[part] ?? []) {
      const hit = out.find((o) => o.item.toLowerCase() === item.toLowerCase())
      if (hit) hit.parts.push(part)
      else out.push({ item, parts: [part] })
    }
  return out.map(({ item, parts }) => {
    const on = parts.flatMap((p) => PART_WORDS[p] ?? [])
    return on.length > 1 ? `${item} (on ${on.slice(0, -1).join(', ')} and ${on[on.length - 1]})` : item
  })
}

/** An item of such a list without the parts it is on: what it is compared by. */
export const plainItem = (item: string): string => {
  const at = item.lastIndexOf(' (on the ')
  return (at > 0 && item.endsWith(')') ? item.slice(0, at) : item).trim().toLowerCase()
}

/**
 * What a step of a turn was NOT given of the rule blocks: the runs of lines marked "@when" whose
 * condition did not hold for the turn (server/rules.ts). Kept with the turn, so that a picture a rule
 * should have prevented says that the rule was not there.
 */
export interface RuleSelection {
  /** The runs the step was not given, each as "<block>: @when <condition>". */
  leftOut?: string[]
  /** How many characters of instruction that left out. */
  characters?: number
  /** Runs that were left out at first and given after all: what the step wrote without them had their words, so it wrote again with them. */
  givenAfterAll?: string[]
  /**
   * The caption did not have what "@expect" lines of rules it was given ask for, and was written once
   * more, told so (rules.ts). lacked: those lines, each as "<block>: <the rule line> @expect <words>".
   * retry: passed (the second caption has it all), still (it lacks some: left), error (the second call
   * failed). kept: which caption the turn has; the second one only when it lacks less than the first.
   *
   * The same for the director and the "@expect" lines of director.extra (image.rules.director), which
   * can also name fields of the direction ("@expect view=side"): a direction that met none of a
   * line's alternatives was directed once more, in the same second answer as a first-frame correction
   * (image.firstFrame) when there was one. kept is then the same for both: the second answer, unless
   * it had more wrong with it than the first, counting both kinds.
   *
   * retry 'skipped' (the director only): the reply before this one in the chat lacked the same lines
   * after its own second answer, so no second answer was asked for (left: the lines, kept: 'first').
   */
  expected?: { lacked: string[]; retry: 'passed' | 'still' | 'error' | 'skipped'; left?: string[]; kept: 'first' | 'retry' }
}

export interface DirectorOutput {
  analysis?: string
  scene: Omit<SceneState, 'memory'>
  memory: string[]
  scene_changed: boolean
  look: string
  look_changed: boolean
  /** Every item the character is wearing after the reply, each with its colour. */
  outfit: string[]
  /** beat, guidance: since the director runs after the reply, its idea of where the story could go next. */
  beat: string
  guidance: string
  /** Written after the reply it belongs to (the current order). Absent on older turns, whose beat and guidance steered that reply itself. */
  after?: boolean
  /** The role or title the story gives the user's character, if any (see SceneState.userRole). */
  user_role?: string
  /** The story's other characters after this turn: the scene's cast with this turn's additions and changes merged in. */
  cast?: CastMember[]
  /** character: the card's character is a visible figure in the picture (absent = true); false when they are not in the moment. */
  /** cast: names of the other characters (see CastMember) visible in the picture. */
  /** alternate: the alternate the director found to hold of the picture (shared/alternates.ts), the first in the library's order; absent: the standard path. */
  /** view: which reference view the picture is built from (image-to-image), by which way the character faces. */
  /** user: the user's character is a visible figure in the picture (3PV); their reference image joins the render. */
  image: {
    generate: boolean
    aspect: Aspect
    alternate?: string
    prompt: string
    brief?: string
    view?: ReferenceView
    user?: boolean
    /** Ids (file names without extension) of the conditional LoRAs the director chose for this picture. */
    loras?: string[]
    character?: boolean
    /** The character is in the picture only as one of the crowd: no framing priority, no reference image fed. */
    background?: boolean
    cast?: string[]
    /** The staging: per visible figure, where in the frame they are and what they themselves are doing. */
    figures?: { who: string; place: string; doing: string }[]
    /**
     * Sent with video: the picture is the instant the reply opens on (the first frame of its video),
     * not its most telling one. Everything else under image describes that instant.
     */
    opening?: boolean
    /** Sent with video: what happens from the picture's instant to the end of the reply. The motion prompt is written from it. */
    motion?: string
    /**
     * Sent with video, when the video is made in several parts (VideoSettings.parts): what happens in
     * each part, in order, one entry per part. Each part gets its own motion prompt, written from its entry.
     */
    beats?: string[]
    /** Sent with video: every item the character wears at the picture's instant (the top-level outfit is as at the end of the reply). */
    outfit?: string[]
    /** Sent with video: the alternate the director found to hold of the video (at the picture's instant or later in the reply); absent: the standard path. */
    videoAlternate?: string
    /**
     * Sent with video: the director's first answer staged the picture as the instant after the
     * motion's first beat, as the instant before a position the user's message states as already
     * reached (established, below) or before a contact or an activity it says is under way (underWay,
     * below), staged a figure in two postures or places at once, already had a figure in the position
     * its first move ends in, or had the video let go of an object the picture did not show in a hand,
     * so it was directed once more, told what was wrong (server/firstframe.ts).
     * found: what the first answer had. retry: 'passed' the second answer had none of it; 'still' it
     * had some (left); 'error' the second call failed. kept: whose answer the turn goes on with (the
     * second unless it failed or came back with more faults).
     */
    firstFrame?: {
      found: string[]
      retry: 'passed' | 'still' | 'error'
      left?: string[]
      kept: 'first' | 'retry'
      /** What it was about: the instant after the first beat, the instant before a stated position, the instant before a contact or an activity that is under way, a staging at odds with itself, a figure already in the position its first move in the video ends in ('first-move'), an object the video lets go of that the picture does not show held ('released'); one or several. Absent (a turn made before this was kept): the first beat. Empty with found empty: the first answer had none of these, and the second, made for a rule (rules.director.expected), came back with what is under left. */
      about?: ('first-beat' | 'position' | 'action' | 'staging' | 'first-move' | 'released')[]
    }
    /**
     * Sent with video: the user's own message states a position as already reached (said: its
     * sentence; position: the same in plain words), as the director's model found when it was asked
     * (server/firstframe.ts establishedMessages). The first frame starts from that position. A first
     * answer that staged the instant before it, or had the video play the way into it again, was
     * directed once more: firstFrame then says so, with the conflicting parts under found.
     */
    established?: { said: string; position: string; /** Whose position it is, by name: the direction is held to it for them only. */ who?: string[] }
    /**
     * Sent with video: the user's own message says that a contact is made or an activity is going on
     * when it ends (said: its sentence; what: the same in plain words; not: the words with which it
     * rules a step out), as the director's model found when it was asked (server/firstframe.ts
     * underWayMessages). The first frame is an instant in the middle of it, and the video carries it
     * on. A first answer that staged the instant before it, or started it over, was directed once
     * more: firstFrame then says so.
     */
    underWay?: { said: string; what: string; not?: string }
    /** Sent with video, for a video in one part: how the director wants it filmed (VideoShots). The motion prompt is written in that shape. */
    shots?: VideoShots
    /** Sent with video: the card of the shot library the director chose to film it as (its id), before it staged the picture. Absent on turns directed before the shot library, or with no cards. */
    shot?: string
    /** That card's name when the turn was directed, for the owner to read. */
    shotName?: string
    /**
     * Sent with video: what the camera itself does during the video, as the director decided it
     * (CAMERA_STILL, or one short sentence for its one move). The motion prompt's writer is handed it
     * as given, over whatever the video wording says of the camera. Absent on turns directed before
     * the director was asked: the video wording then decides, as it used to.
     */
    camera?: string
    /**
     * The conditional tags (shared/rulesets.ts) the director found true of this turn, out of the ones
     * it was asked about. Absent when it was asked about none.
     */
    tags?: string[]
    /** The conditional tags it was asked about: one of them that is not among tags was judged not to hold, any other was not judged. */
    asked?: string[]
    /**
     * What each step of the picture was not given of the rule blocks (RuleSelection); a step that was
     * given every line has no entry. lastCaption: the caption of image.last.
     */
    rules?: { director?: RuleSelection; caption?: RuleSelection; lastCaption?: RuleSelection }
    /**
     * Sent with a video that runs from a first picture to a last one (TurnGuide.firstLast): the second
     * picture, the instant the video ends on. Everything else under image is the first.
     */
    last?: LastPicture
  }
  // brief: with a separate image-prompt model, the director's shot brief (prompt is written from it later)
}

/**
 * The picture a first-and-last video ends on, as the director directs it: how things stand when the
 * reply's action is done, from where the first picture's camera stands. It is dressed per the
 * top-level outfit (the end of the reply) and shares aspect, cast and LoRAs with the first picture.
 */
export interface LastPicture {
  /** The caption, or '' while only the brief is there (a separate image-prompt model writes it). */
  prompt: string
  brief?: string
  figures?: { who: string; place: string; doing: string }[]
  view?: ReferenceView
  /** The alternate of that picture alone (DirectorOutput image.alternate). */
  alternate?: string
}

/**
 * How a video is filmed, which the director decides video by video: 'take' is one continuous take
 * from where the picture's camera stands; 'cuts' is a rapid sequence of shots with hard cuts, each
 * from its own angle, the first being the picture. A fight wants cuts and a quiet moment does not,
 * and which a moment is, is a judgment of the story.
 */
export type VideoShots = 'take' | 'cuts'

// The kinds of moment a turn sent with video is filmed as are the cards of the shot library, which is
// data the lab writes (shared/shots.ts, server/shots.ts).

/**
 * One saved test video of the shot library (shots:tests): what the regression set
 * (scripts/shotset.mjs) made of one test scene on a made-up character, in one run.
 */
export interface ShotTestView {
  /** The run's folder name, and what the run was called. */
  run: string
  label: string
  at: number
  scene: string
  /** The id of the card the scene is a test of. */
  card: string
  /** The message the scene sends (made up). */
  text?: string
  /** What a person has to see in the video. */
  eye?: string
  /** What the runner checked by rule: "pass", "FAIL" or "not checked" per check. */
  checks: Record<string, string>
  byRule: 'pass' | 'fail'
  /** The shot and the camera the director chose. */
  shot?: string
  camera?: string
  /** The owner's own verdict on the video. */
  verdict?: 'pass' | 'fail'
  /** Media paths (lib.ts media()). */
  video?: string
  picture?: string
  sheet?: string
}

/** What the director answers for a camera that stays where the picture's camera stands for the whole video. */
export const CAMERA_STILL = 'still'

export type ImageStatus ='queued' | 'running' | 'done' | 'error'

export interface SceneImage {
  id: string
  file?: string // relative to the chat folder
  prompt: string
  negative: string
  seed: number
  width: number
  height: number
  status: ImageStatus
  alternate?: string // the alternate it was made as (shared/alternates.ts); absent: the standard path, with the standard negative
  unet?: string // the diffusion model that rendered it
  loras?: LoraUse[] // the LoRAs it was rendered with
  /** i2i: built on a reference picture, with the reference workflow (settings.comfy.referenceWorkflow); t2i: from its caption alone. */
  mode?: 't2i' | 'i2i'
  view?: ReferenceView // which way the character faces (steers the negative prompt; i2i: the reference view fed)
  withUser?: boolean // the user's character is a figure in the picture (i2i: their reference image was fed too, as the second reference)
  withCharacter?: boolean // false: the card's character is not a subject of the picture (absent, or one of the crowd), so their reference image was not fed
  /** The picture workflow it was made with: settings.comfy.workflow, or referenceWorkflow when it was built on a reference picture. */
  workflow?: string
  /** What was asked of the picture and left out, in words: because its workflow has no input for it (add-ons with no slot, a model its graph fixes), or because a ruleset named a picture model of another checkpoint than the style's, which is not swapped in by condition (rule isolation, slice C). */
  leftOut?: string[]
  /** Rule isolation: the generator blocks its caption step reads that had no text for its picture model's pack (rules.unguided): it was captioned without model guidance, "no rules for this model". */
  unguided?: string[]
  /** While it renders: how far the render is, 0 to 1, over every node of its graph by the time each took before (server/timing.ts). */
  progress?: number
  /**
   * While it renders, for the picture of a reply sent with a video: the part of the bar that is the
   * picture's. Picture and video share one bar, each with the share of it that its expected time is
   * of both; the video goes on from here (SceneVideo.barStart).
   */
  barShare?: number
  /** While it renders, for the last picture of a first-and-last video: where its part of that bar starts, the first picture having had the part before. */
  barStart?: number
  error?: string
  createdAt: number
  /** The picture set in motion ("see a video"): made from this image, and gone with it when it is rendered again. */
  video?: SceneVideo
  /** What a decision model made of the picture against its direction, when pictures are checked (server/picturecheck.ts). */
  check?: PictureCheck
  /**
   * The screen's tag (shared/screen.ts): public, private, or none while nothing has rated the picture. A
   * picture that is not public is withheld from moderated readers; on the owner's screens the tag shows in
   * the scene panel and changes nothing else. ratedBy: who gave it (the owner's own tag stands).
   */
  rating?: Rating
  ratedBy?: RatedBy
}

/**
 * One point a picture was checked on: a statement about the picture, and how strongly the decision
 * model found that what was wanted of it holds.
 * - about: where the point comes from. people: how many figures the staging has. doing, place: a
 *   figure's entry of the staging. worn: an item of the outfit at the picture's instant. alternate:
 *   the direction's word on the picture's alternate. view: which way the character faces. rule: a line of the lab's
 *   picture.check block. body: in first person, that a part of the viewer's own body reaches into
 *   the frame (the viewer is no person of the count). state: an item of the outfit worn the way its
 *   words say (open, pulled aside), asked apart from whether the item is there at all.
 * - want: what the direction asks for ("yes", "no", or the option of a choice).
 * - strength: the probability, 0 to 1, that the picture has what is wanted. Absent: not answered
 *   (refused, or the answer could not be read), or it cannot be told from this picture (unseen,
 *   unclear).
 * - saw: for a choice, the option the model found most likely.
 * A strength is read in three: below the floor the point is missed, from "sure" up the picture is
 * taken to have it, and between the two nothing is concluded (unsure).
 */
export type PictureCheckKind = 'people' | 'doing' | 'place' | 'body' | 'worn' | 'state' | 'alternate' | 'view' | 'rule'
/** The kinds of point the app builds from a direction: the ones a setting can make decisive (a line of the lab's is made so with "must"). */
export const PICTURE_CHECK_KINDS = ['people', 'doing', 'place', 'body', 'worn', 'state', 'alternate', 'view'] as const satisfies readonly PictureCheckKind[]

export interface PictureCheckPoint {
  key: string
  about: PictureCheckKind
  text: string
  want: string
  strength?: number
  saw?: string
  /** A miss on this point has the picture rendered once more in the mode "retry", and a second render that is worse on it is never kept. Every other point is advice. */
  decisive?: boolean
  /** The item's part of the body is outside the frame or hidden: nothing to hold against the picture. */
  unseen?: boolean
  /** The model answered that it cannot be told from the picture: the point is not judged. */
  unclear?: boolean
  refused?: boolean
  /** Its strength is below the floor in Settings: the picture is taken not to have it. */
  missed?: boolean
  /** Its strength is at or above the floor and below "sure": nothing is concluded either way. */
  unsure?: boolean
}

/** A picture's check as it is kept with the picture. */
export interface PictureCheck {
  /** The decision model that answered, as its service names it. */
  model: string
  at: number
  ms: number
  /** What the service charged, in dollars, for every call of this check together. */
  cost?: number
  /** The floor the points were held to. */
  floor: number
  /** The strength from which a point was taken as shown (a check kept before there was one has none). */
  sure?: number
  points: PictureCheckPoint[]
  /** How many points fell below the floor. */
  missed: number
  /**
   * The picture was rendered once more with another seed because a decisive point was missed (the
   * mode "retry"). kept: which of the two is the turn's picture. The second is kept only when it
   * misses fewer decisive points, stands no worse on any of them and misses no more points in all
   * (picturecheck.ts better). other: the one that was not kept.
   */
  again?: { kept: 'first' | 'second'; other: { seed: number; missed: number; mean: number; lacked: string[] }; error?: string }
  /** The check could not be made (the service, the picture's format): the picture stands unchecked. */
  error?: string
}

/**
 * A few seconds of video made from a scene image (image-to-video). The image is the first frame; the
 * prompt says what moves. Which model makes it is not the app's business: it runs the video workflow
 * named in Settings (see server/video.ts).
 */
export interface SceneVideo {
  id: string
  /** Made in high quality: each part is so many times the length its workflow is set to (VideoSettings.highLength), and a part added later is as long. Absent = standard. */
  quality?: 'high'
  /**
   * Relative to the chat folder. While a longer version is being made (extending), this is still the
   * video as it was: it stays on screen until the longer one replaces it.
   */
  file?: string
  prompt: string // the motion prompt (of the first part, when the video was extended)
  negative: string
  seed: number
  width: number
  height: number
  /** As saved: read from the file, so an interpolated video shows the rate it plays at, not the rate that was sampled. */
  frames: number
  fps: number
  workflow: string // the video workflow that made it
  /** The app interpolated its frames after sampling: frames out per sampled frame (see VideoProfile.interpolation). */
  interpolated?: number
  /**
   * The parts the video was made in, in order. An extended video is its parts joined: each part after
   * the first was made from the last frame of the video before it. Absent on a video that is the file
   * its workflow saved: made in one go and not interpolated.
   */
  parts?: VideoPart[]
  /** The image (by id) the video was made to end on, when it was given an end picture. */
  endImage?: string
  /** queued / running with a file: a longer version of this video is being made. */
  extending?: boolean
  /** running: sampling is over, and the frames in between are being drawn (frame interpolation). */
  interpolating?: boolean
  /** running: sampling is over, and the parts are being joined (without interpolation). */
  joining?: boolean
  /** queued / running, for a video made in several parts in one go: which part is being written or sampled, of how many. */
  making?: { part: number; of: number }
  /**
   * The sound the app gave it: made by the sound workflow for videos (SoundSettings.video), from the
   * finished pictures. Absent on a silent video, and on one whose own video workflow saved it with sound.
   */
  sound?: VideoSound
  /**
   * The line said in it: spoken before the pictures were made and handed to the video workflow
   * ({{speech}}), which moves the figure to it or lays it under the pictures. Absent when nothing is said.
   */
  speech?: VideoSpeech
  /**
   * How each of its motion prompts was put together (server/videoassembly.ts), in the order of the
   * prompts (prompt, or parts): the opening, the changes the model wrote, where each piece of the line
   * went. Absent on a video made before prompts were put together, and for a prompt that was not
   * written by the app (the caption fallen back on, a prompt the lab gave).
   */
  pieces?: (VideoPromptPieces | null)[]
  /**
   * The generator blocks its motion prompt reads that had no text for the model that made it (the
   * pack of its workflow): it was written without model guidance (docs/rule-isolation.md, "A model
   * with no rules yet"). Absent when every block had one.
   */
  unguided?: string[]
  /** running: the pictures are done, and the sound is being made. */
  sounding?: boolean
  /** queued / running with a file: new sound is being made for this video. The pictures stay as they are. */
  resounding?: boolean
  status: ImageStatus
  /**
   * While it is made: how far, 0 to 1, over everything it takes (writing the prompts, every part,
   * the join, the interpolation), each by the time it took before (server/timing.ts).
   */
  progress?: number
  /** While it is made, for the video of a reply sent with one: where its bar starts, the picture having had the part before (SceneImage.barShare). */
  barStart?: number
  error?: string
  createdAt: number
  /** The screen's tag, as on a picture: private when its picture is, or when one of the frames taken along it is rated so. */
  rating?: Rating
  ratedBy?: RatedBy
}

/** The sound of a video, as the app's sound stage made it: what it was asked for. */
export interface VideoSound {
  workflow: string // the sound workflow that made it
  prompt: string // what was to be heard
  seed: number
}

/** A line said in a video: the character's words, spoken by whoever reads replies aloud and handed to the video workflow. */
export interface VideoSpeech {
  text: string
}

/**
 * What a video workflow is to its model, for the wording it is told (docs/rule-isolation.md, input
 * types): main starts from a picture (every part of a video in parts too), end runs from a first
 * picture to a last one, extend continues a video that exists. A pack's text of a generator block is
 * kept under <block> for main and <block>#end, <block>#extend for the others.
 */
export type VideoInput = 'main' | 'end' | 'extend'

/** Where a piece of a video's line went in its prompt (server/videoassembly.ts). */
export interface VideoPromptLine {
  /** The words, as they were picked. */
  say: string
  /**
   * marker: put in at the marker the changes have for it, by the dialogue template; end: the changes
   * had no marker for it, so it was put in after them, by the template; in the changes: no marker, but
   * the changes hold the words themselves, so it was not put in again; left out: the template is
   * empty, so no words went into the prompt (the workflow may still be handed the line as sound).
   */
  at: 'marker' | 'end' | 'in the changes' | 'left out'
}

/** A motion prompt in the pieces the app put it together from (docs/rule-isolation.md, "How a video prompt is put together"). */
export interface VideoPromptPieces {
  input: VideoInput
  /** The first frame as it was put in through the video.opening template ('' none: a clip that continues another, or a template without {{first}}). */
  opening: string
  /** Where the first frame's text came from: the picture's caption word for word, or a model's rewriting of it. */
  openingFrom?: 'caption' | 'converted'
  /** Something worth knowing of the opening: a rewriting that failed and the caption that stood in, a template without a place for the first or the last frame. */
  openingNote?: string
  /** The changes as the model wrote them, markers and all. */
  changes: string
  /** The pieces of the line, in order, and where each went. */
  lines?: VideoPromptLine[]
  /** Markers that had no piece (a number past the last piece, or one said twice): taken out. */
  markersRemoved?: number
}

/** One stretch of a video, as its workflow saved it. Kept so that a longer version is joined (and interpolated) from the originals. */
export interface VideoPart {
  file: string // relative to the chat folder
  prompt: string
  seed: number
  /**
   * How many frames at its start repeat the end of the part before it, and are left out where the two
   * are joined. Absent = 1: a part made from the last frame of the one before begins with that frame.
   * A part made by an extension workflow begins with the frames it continued from (VideoProfile.extendOverlap).
   */
  skip?: number
}

/**
 * What the "see a video" button runs. Everything here is shaped by the video model in use, so it is
 * set together with the workflow (by the lab, or in Settings).
 */
export interface VideoProfile {
  workflow: string // name of the adopted video workflow ('' = none)
  /**
   * The workflow for a video that is given an end picture as well as its first frame ('' = none: the
   * chat then offers no end picture). It runs with the same numbers as workflow.
   */
  endWorkflow: string
  /**
   * The workflow that continues a video ('' = none). Without one, a later part of a video is made by
   * workflow again, from the last frame of the part before: one still picture, which carries no
   * motion, so the movement ends with each part and starts anew in the next. An extension workflow is
   * given the part before it as a video ({{previous}}) and continues from its last frames, with the
   * same numbers as workflow. It runs for every part after the first: of a video made in several
   * parts, and when a video is made longer.
   */
  extendWorkflow: string
  /** How many frames at the end of the part before the extension workflow continues from ({{contextFrames}}, and {{contextStart}} for where they begin). */
  extendContext: number
  /**
   * How many frames at the start of the video the extension workflow saves repeat frames of the part
   * before. They are left out at the join. As many as extendContext for a workflow that puts its
   * context frames out again in front of the new ones; 0 for one that saves only new frames.
   */
  extendOverlap: number
  megapixels: number // size of a video frame in total pixels; the shape follows the picture
  sizeStep: number // width and height are multiples of this (what the model's latent needs)
  seconds: number // length asked for
  fps: number // frames per second the model makes
  frameStep: number // the frame count is a multiple of this, plus one (4 for Wan: 81 frames; 8 for LTX: 97)
  negative: string // negative prompt of every video ('' when the model takes none)
  timeoutMinutes: number // a video render is given up after this long
  /**
   * Frame interpolation: a model of ComfyUI's frame_interpolation folder ('' = off). The app runs it
   * itself on the video the workflow saved (server/video.ts), so it goes with any workflow, and a
   * workflow that is used with it does not interpolate on its own.
   */
  interpolation: string
  /** Frames out per sampled frame, 2-8: 2 plays a video sampled at 16 fps at 32. The length stays. */
  interpolationFactor: number
  /**
   * Further workflows of this profile, each for the videos a stated condition is true of (absent or
   * empty = workflow makes every video of the profile). Per video at most one is used: the first in
   * the list whose condition holds, as the director model judges it when the video is asked for.
   */
  variants?: VideoVariant[]
}

/**
 * A workflow of a video profile that is used only for some videos: what a LoRA of the image stage's
 * library (ConditionalLora) is to a picture. It is a whole workflow and not a list of LoRAs, because
 * where a LoRA goes is the graph's business (one model chain, or a high and a low half), and because
 * a variant may differ in more than a LoRA: another model family, other fixed values.
 *
 * It runs in place of the profile's workflow for a new video, and makes the later parts of that video
 * too, from the last frame of the part before (the profile's extension workflow belongs to the
 * profile's own model). A video that ends on a picture is made by the profile's endWorkflow, whatever
 * the conditions say.
 */
export interface VideoVariant {
  workflow: string // name of the adopted video workflow
  /** The condition, in plain words, as the owner or the lab wrote it: what has to be true of the picture and of what happens in the video. */
  when: string
  // What this workflow's model needs where that differs from the profile; absent = the profile's value.
  megapixels?: number
  sizeStep?: number
  seconds?: number
  fps?: number
  frameStep?: number
  negative?: string
  timeoutMinutes?: number
  interpolation?: string
  interpolationFactor?: number
}

/** The values a variant may have of its own. */
export const VIDEO_VARIANT_KEYS = ['megapixels', 'sizeStep', 'seconds', 'fps', 'frameStep', 'negative', 'timeoutMinutes', 'interpolation', 'interpolationFactor'] as const satisfies readonly (keyof VideoVariant & keyof VideoProfile)[]

/** The most variants a profile holds. */
export const MAX_VIDEO_VARIANTS = 6

/**
 * The standard profile (workflow '' = the feature is off), and one for the videos of each alternate
 * (shared/alternates.ts) by its name: an alternate's video model (byAlternate[name].workflow '' or no
 * entry = the standard profile for its videos).
 */
export interface VideoSettings extends VideoProfile {
  byAlternate: Record<string, VideoProfile>
  /**
   * High quality (VideoQuality 'high'), asked for by name: how many times as long as a standard video
   * such a video is (2 = twice). It is a number laid over whichever workflow makes the video (the
   * profile's own, or the one a ruleset names), not a workflow of its own: the clip is that many times
   * the length its workflow is set to, and everything that is written for the video (the reply, the
   * direction, the motion prompt, the spoken line) is written for that length. 1 = there is no high
   * quality, and nothing offers it.
   */
  highLength: number
  /**
   * From before 2026-12-13, when high quality was two whole profiles with workflows of their own. Only
   * server/legacy.ts reads them, to move what they hold; they are then left without a workflow.
   */
  high?: VideoProfile
  /**
   * How long a new video is, in lengths of the clip the video model was trained on (the profile's
   * seconds): 1 is that clip, the shortest video; 3 is three times as long. How a longer one is made
   * is split's to say.
   */
  parts: number
  /**
   * How a video longer than one clip is made. false (the default): in one render, the model asked
   * for the whole length at once (the clip's seconds times parts), with one prompt. true: in parts,
   * each one clip long, each continued from the last frame of the one before and each with its own
   * prompt, joined into one video. One value for every style: it is not a style's own.
   */
  split: boolean
}

/** The most parts a video is made of in one go. */
export const MAX_VIDEO_PARTS = 6

/**
 * The numbers that belong to the video model a workflow loads. They are kept with the adopted
 * workflow as it was last used, and recalled when that workflow is picked for a profile.
 */
export type VideoNumbers = Pick<VideoProfile, 'megapixels' | 'sizeStep' | 'seconds' | 'fps' | 'frameStep' | 'negative'>
export const VIDEO_NUMBER_KEYS = ['megapixels', 'sizeStep', 'seconds', 'fps', 'frameStep', 'negative'] as const satisfies readonly (keyof VideoNumbers)[]

/** How long a video is: as its workflow is set, or (high quality) so many times that (VideoSettings.highLength). */
export type VideoQuality = 'standard' | 'high'

/** The longest clip a profile can ask for, in seconds, and the longest a render is waited for, in minutes. */
export const MAX_VIDEO_SECONDS = 20
export const MAX_VIDEO_TIMEOUT = 240

/** The most times the standard length a high quality video can be. */
export const MAX_HIGH_LENGTH = 4

/**
 * The longest one clip can be once it is made longer (a whole video in one render, high quality on
 * top of that), in seconds. What a model really holds on this PC is its workflow's longest clip
 * (VideoWorkflowInfo.longestFrames), which refuses a longer one in words.
 */
export const MAX_CLIP_SECONDS = 120

/** How many times the standard length a high quality video is: from 1 (off) to MAX_HIGH_LENGTH, in quarters; 2 when nothing is said. */
export const highLengthOf = (v: Partial<VideoSettings> | undefined): number => {
  const n = v?.highLength
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(MAX_HIGH_LENGTH, Math.max(1, Math.round(n * 4) / 4)) : 2
}

/**
 * The length and the time limit of a clip made so many times as long: what high quality does to a
 * profile, and to the values a ruleset's workflow has of its own. A value that is not given stays
 * not given.
 */
export const stretched = <T extends { seconds?: number; timeoutMinutes?: number }>(p: T, times: number): T =>
  times === 1
    ? p
    : {
        ...p,
        ...(typeof p.seconds === 'number' ? { seconds: Math.min(MAX_CLIP_SECONDS, Math.round(p.seconds * times * 100) / 100) } : {}),
        ...(typeof p.timeoutMinutes === 'number' ? { timeoutMinutes: Math.min(MAX_VIDEO_TIMEOUT, p.timeoutMinutes * times) } : {})
      }

/** The length of a new video in clip lengths (VideoSettings.parts), a turn's own or the setting: a whole number from 1 to MAX_VIDEO_PARTS. */
export const videoPartsWanted = (v: Partial<VideoSettings> | undefined, parts?: number): number => {
  const n = typeof parts === 'number' && Number.isFinite(parts) ? parts : v?.parts
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(MAX_VIDEO_PARTS, Math.max(1, Math.round(n))) : 1
}

/**
 * How a new video is made, for the quality asked for: how many times as long as its workflow is set
 * to each clip is (times), and in how many clips (parts). High quality makes the video highLength
 * times as long. A video of several clip lengths (parts, a turn's own or the setting) is one clip
 * that many times as long, unless split says to make it in parts: then each part is one clip long.
 * end: a video that ends on a picture, which the end workflow makes in one go: made in one render it
 * is the whole length; made in parts it is one part, one clip long, as it always was.
 */
export const videoMaking = (v: Partial<VideoSettings> | undefined, quality?: VideoQuality, parts?: number, end = false): { times: number; parts: number } => {
  const n = videoPartsWanted(v, parts)
  const high = quality === 'high' ? highLengthOf(v) : 1
  if (v?.split !== true) return { times: high * n, parts: 1 }
  return { times: high, parts: end ? 1 : n }
}

/** The profile of an alternate's videos by itself: its own when it has a workflow, else the standard one. */
export const profileOfAlternate = (v: VideoSettings, alternate: string | undefined): VideoProfile => {
  const own = alternate ? v.byAlternate?.[alternate] : undefined
  return own?.workflow ? own : v
}

/** The profile a picture's video is made with: its alternate's when that has a workflow, with each clip as long as the quality asked for and the length (parts) make it. */
export const videoProfileFor = (v: VideoSettings, alternate: string | undefined, quality?: VideoQuality, parts?: number, end = false): VideoProfile =>
  stretched(profileOfAlternate(v, alternate), videoMaking(v, quality, parts, end).times)

/** How long a new video of a picture is, in seconds, and in how many parts it is made: for what a page says of it. */
export const videoLengthOf = (v: VideoSettings, alternate: string | undefined, quality?: VideoQuality, parts?: number, end = false): { seconds: number; parts: number } => {
  const making = videoMaking(v, quality, parts, end)
  return { seconds: Number((videoProfileFor(v, alternate, quality, parts, end).seconds * making.parts).toFixed(1)), parts: making.parts }
}

/** High quality can be asked for: videos are on, and a high quality video is longer than a standard one. */
export const hasHighQuality = (v: VideoSettings | undefined): boolean => !!v && (!!v.workflow || Object.values(v.byAlternate ?? {}).some((p) => !!p?.workflow)) && highLengthOf(v) > 1

/**
 * A turn can be sent with a video that runs from a first picture to a last one: the profile has a
 * workflow for videos with an end picture. (Whether the video turns out of an alternate is known
 * only once the turn is directed; that alternate's profile then needs such a workflow of its own.)
 */
export const hasFirstLast = (v: VideoSettings | undefined): boolean => !!v?.endWorkflow

/** A video workflow the app can run: adopted from the lab's saved workflows into the library. */
export interface VideoWorkflowInfo {
  name: string
  description: string
  adoptedAt: string
  /** It takes an end picture ({{lastImage}}): one for the endWorkflow slot, not for workflow. */
  end: boolean
  /** It continues a video: it takes the part before ({{previous}}). One for the extendWorkflow slot, and for no other. */
  continues: boolean
  /** The graph interpolates frames itself: with the profile's interpolation on as well, it would happen twice. */
  interpolates: boolean
  /** It is handed a spoken line ({{speech}}): a model driven by sound, or a graph that lays the line under its pictures. */
  speaks: boolean
  /**
   * It reads neither {{frames}} nor {{seconds}}, so its length is fixed in the graph and the profile's
   * seconds and high quality do not change it: the inputs that hold it ("node 12 (EmptyLTXVLatentVideo)
   * length 121"), or '' when none can be named. Absent when the app sets its length.
   */
  fixedLength?: string
  /** It does not read {{fps}} and an input holds a frame rate: that input, as fixedLength names one. */
  fixedFps?: string
  /** It takes no {{negative}}: no negative prompt reaches it, the negative floor included (server/floors.ts). The line that says so. */
  noNegative?: string
  /** What its model needs, as the workflow was last used: recalled when it is picked. Absent until it has been used in a profile. */
  numbers?: VideoNumbers
  /** Where those numbers are from: a profile (the standard one, an alternate's), or something else (a variant; a high quality profile from before 2026-12-13). A profile's are not replaced by the others. */
  numbersFrom?: 'everyday' | 'other'
  /**
   * The most frames its model makes in one go on this PC (at the size its profile asks for): what the
   * lab (video_longest) or the owner found. A clip asked for longer (high quality doubles the length)
   * does not fit the graphics card: ComfyUI then moves the model in and out of memory for every step
   * and a render that takes minutes runs on for most of an hour. Such a video is refused in words
   * before its prompt is written or anything is queued (videos.tooLong). Absent: no limit is known.
   */
  longestFrames?: number
}

/**
 * Sound made on the owner's own PC. As with video, the app knows no sound model: it runs sound
 * workflows, ComfyUI graphs with placeholders that the lab tries and adopts (server/sound.ts). There
 * are two kinds, for two jobs.
 */
export type SoundKind = 'voice' | 'video'

export interface SoundSettings {
  /** Speech: a reply read aloud by a speech model on this PC, in the character's voice (Character.localVoice). */
  voice: {
    /** Name of the adopted voice workflow ('' = none: ElevenLabs reads, for characters with a voice there). */
    workflow: string
    /**
     * The most characters of text the workflow is given in one run (0 = the whole text at once). A
     * speech model reads well up to the length it was trained on; a longer text is read in pieces,
     * cut at sentence ends, and the pieces are joined.
     */
    chunk: number
    timeoutMinutes: number // one run is given up after this long
  }
  /** The sound of a video: made after the pictures, from the finished video and a prompt, and laid under it. */
  video: {
    /** Name of the adopted sound workflow for videos ('' = none: a video has the sound its own workflow gave it, or none). */
    workflow: string
    /** Every new video is given sound. Off: only when it is asked for on a video. */
    auto: boolean
    negative: string // negative prompt of the sound ('' when the model takes none)
    timeoutMinutes: number
  }
}

/**
 * The picture values that belong to the picture workflow in force (settings.comfy.workflow), as a video
 * model's numbers belong to its workflow: the model files, how they are sampled, the negative prompt,
 * the size and the add-ons. They are kept with their workflow, and come back when it is picked again
 * (server/pictures.ts). What is not among them (what single model files need, which goes by file
 * name; whether pictures are built on reference pictures, the standard and alternate negatives) stays in Settings whatever
 * workflow is in force.
 */
export const PICTURE_NUMBER_KEYS = ['unet', 'clip', 'vae', 'steps', 'cfg', 'sampler', 'scheduler', 'negative', 'megapixels', 'loras'] as const
export type PictureNumbers = Pick<Settings['comfy'], (typeof PICTURE_NUMBER_KEYS)[number]>

/**
 * The picture profile of an alternate (Settings.comfy.byAlternate): the adopted picture workflow its
 * pictures are made with ('' none), the one they are built on a reference picture with ('' none: they
 * are not), and the numbers of that workflow, each held (a profile is whole when it is written, so a
 * change of the standard pictures never moves it).
 */
export type AlternatePicture = { workflow: string; referenceWorkflow?: string } & Partial<PictureNumbers>

/** A picture workflow the app can run: adopted from the lab's saved workflows into the library (library/picture-workflows). */
export interface PictureWorkflowInfo {
  name: string
  description: string
  adoptedAt: string
  /** The placeholders its graph uses: what it takes of what the app offers (PICTURE_VALUES). */
  placeholders: string[]
  /** It has a slot for add-ons (a node with {{lora}}): the add-ons of a picture are chained there. None: a picture is made without add-ons. */
  addOns: boolean
  /** It takes the model file from the app ({{model}}). Not: its model is fixed in its graph (model), and another one cannot be given. */
  takesModel: boolean
  /** The diffusion model its graph loads, when it is fixed in the graph. */
  model?: string
  /** The values that belong to it, as it was last in force: recalled when it is picked. Absent until it has been in force. */
  numbers?: PictureNumbers
  /** It takes no {{negative}}: no negative prompt reaches it, the negative floor included (server/floors.ts). The line that says so. */
  noNegative?: string
  /** It builds a picture on a reference picture ({{reference}}): a reference workflow (settings.comfy.referenceWorkflow), never the one pictures are made from their caption with. */
  reference?: boolean
}

/** A sound workflow the app can run: adopted from the lab's saved workflows into the library. */
export interface SoundWorkflowInfo {
  name: string
  description: string
  adoptedAt: string
  kind: SoundKind
  /** The placeholders its graph uses: what it takes of what the app offers. */
  placeholders: string[]
}

export interface AudioRef {
  file: string // relative to the chat folder
  key: string // hash of text + voice; a mismatch means the audio is stale
}

export type SwipeStatus = 'directing' | 'writing' | 'done' | 'error' | 'stopped'

export interface Swipe {
  id: string
  content: string
  status: SwipeStatus
  error?: string
  truncated?: boolean // the writer hit its token limit mid-reply; "Continue" extends this same message
  /**
   * The plan this reply was written from, when replies are planned first (Settings openrouter.replyPlan):
   * a few lines by the director's model, written after the owner's message and before the reply.
   */
  plan?: string
  director?: DirectorOutput
  directorRaw?: string
  /** What the director model reasoned before it answered, when it is a model that reasons. */
  directorThinking?: string
  sceneBefore?: SceneState
  sceneAfter?: SceneState
  image?: SceneImage
  audio?: AudioRef
  audioStatus?: 'generating' | 'error'
  audioError?: string
  model?: string
  /** Sent with video: the director illustrates the instant the reply opens on, and a video of the rest of the reply follows the picture by itself. */
  withVideo?: boolean
  /** Sent with video in high quality: the reply is written and directed for the longer video, and the video is made that long. */
  videoQuality?: 'high'
  /**
   * Sent with video at a length of its own (picked when the reply is made again): so many parts of
   * the model's clip length, in place of Settings → Video's. Absent: the setting.
   */
  videoParts?: number
  /**
   * The tags the turn was made with (shared/rulesets.ts): the always-on tags its chat had then, and the
   * conditional ones found true of it. Its picture and its videos go by these, whatever the chat's
   * tags are changed to later. Absent on a turn from before there were tags: then they are worked
   * out when a video of it is asked for.
   */
  tags?: string[]
  /**
   * The style the turn was made in (shared/styles.ts), by id: kept when the turn is made, as its tags
   * are. Its picture and its videos are made again in that style, whatever style its chat is in by
   * then. Absent on a turn from before there were styles: its chat's style stands for it.
   */
  style?: string
  /**
   * How the turn was sent (the three send buttons): the reply alone, the reply with its picture, or
   * with a picture and a video of it. A new variant of the reply is made the same way. Absent on a
   * turn from before the buttons: see turnKindOf.
   */
  kind?: TurnKind
  /** What the owner told the makers of this turn, when it was sent with Direct on. A new variant starts from it. */
  guide?: TurnGuide
  /**
   * The picture the video of this turn ends on, when it was sent as a first-and-last video
   * (TurnGuide.firstLast): image is the first frame, this is the last.
   */
  endImage?: SceneImage
  /**
   * What each step's calls to a text model were given and what they cost (server/calls.ts): one entry
   * per step, of the last time the step was made. Absent on a turn from before these were kept.
   */
  calls?: ModelCalls[]
  createdAt: number
}

/** A step of a turn that calls a text model. */
export type TurnStep = 'plan' | 'writer' | 'director' | 'caption' | 'lastCaption' | 'turnTags' | 'videoDirection' | 'videoBeats' | 'videoOpening' | 'videoPrompt' | 'videoLine' | 'sound' | 'pictureCheck'

/** The calls one step of a turn made to its text model, added up. */
export interface ModelCalls {
  step: TurnStep
  model: string
  /** When the last of them answered. */
  at: number
  /** How long they took together, in milliseconds. */
  ms: number
  /** How many there were: more than one when a step was made again (an answer that could not be read, a rule that turned out to be needed), and one per part of a video. */
  calls: number
  /** As the model's service counted them, added up. Absent when it gave no count. */
  promptTokens?: number
  completionTokens?: number
  /** What the service charged for them, in dollars. Absent for a model of this PC, and when the service did not say. */
  cost?: number
  /**
   * The text of the last call, in characters: instructions written into the code, wording the lab
   * edits (rule blocks, the questions about tags, ruleset texts), everything that is not an
   * instruction (card, scene, story, brief), and what the model wrote.
   */
  fixed: number
  rules: number
  material: number
  wrote: number
  /** The service's count for that last call alone: what the three parts above are shares of. */
  lastPromptTokens?: number
  lastCompletionTokens?: number
}

export type FlowStepId = 'writer' | 'director' | 'caption' | 'picture' | 'lastCaption' | 'lastPicture' | 'videoWording' | 'video'
export type FlowOutputId = 'reply' | 'answers' | 'direction' | 'scene' | 'caption' | 'picture' | 'lastCaption' | 'lastPicture' | 'prompts' | 'video'

/** What a step's calls to its text model came to (from ModelCalls). */
export interface FlowUse {
  model: string
  calls: number
  seconds: number
  promptTokens?: number
  completionTokens?: number
  cost?: number
  /**
   * What the last call was given, in three parts: instructions written into the code, wording the
   * lab edits, and the turn's own material. In tokens when the service counted (its count, shared
   * out by length), in characters otherwise.
   */
  given: { fixed: number; rules: number; material: number; unit: 'tokens' | 'characters' }
  wrote: { characters: number; tokens?: number }
}

/** One step of a turn as it was made (server/turnflow.ts). */
export interface FlowStep {
  id: FlowStepId
  title: string
  /** model: it calls a text model. render: ComfyUI makes it, and no text is paid for. */
  kind: 'model' | 'render'
  /** The text model that ran it, or what a render was made with (the picture model, the video workflow). */
  model?: string
  /** What the step decides, in a sentence or two. */
  worksOut: string
  /** What it is given that no step of this turn made (the card, the story so far), in words. */
  reads: string[]
  use?: FlowUse
  /** Its calls kind by kind, for a step made of several (the video wording). */
  parts?: (FlowUse & { name: string })[]
  /** Lines of the rule blocks it was not given, being for other turns (rules.ts), and any it was given on a second try. */
  leftOut?: { characters: number; lines: string[]; givenAfterAll?: string[] }
  /** Rule isolation: it wrote for a model that has no rules yet: "no rules for this model", with the generator blocks it read that had no text (SceneImage.unguided, SceneVideo.unguided). */
  unguided?: { says: string; blocks: string[] }
  /** It answered once more: its first answer contradicted itself (the director: DirectorOutput image.firstFrame), or lacked what "@expect" lines of its rules ask for (the caption writer: RuleSelection expected). Why, and how that went. */
  retried?: { why: string; found: string[]; outcome: string; left?: string[] }
  /** The picture: what a decision model found when it was held against its direction (SceneImage.check), point by point. */
  checked?: { summary: string; lines: string[] }
  /** The video wording: how the app put each motion prompt together (SceneVideo.pieces), piece by piece, in lengths; and the generator blocks it had no text for (SceneVideo.unguided). */
  assembled?: { summary: string; lines: string[]; unguided?: string[] }
  /** The writer: the plan it was given for this reply, when replies are planned first (Swipe.plan). */
  plan?: string
  /** What it takes of earlier outputs. given: it reads it. picks: it decides what the step is given or made with. */
  inputs: { output: FlowOutputId; part: string; how: 'given' | 'picks' }[]
  writes: FlowOutputId[]
  /** Absent: made. making: under way. failed: it ended in an error, which is said. */
  state?: 'making' | 'failed'
  error?: string
}

/** Something a step wrote or made. */
export interface FlowOutput {
  id: FlowOutputId
  title: string
  about: string
  /** The step that made it. Absent: it was there before the turn (a greeting, which is the card's). */
  by?: FlowStepId
  /** A text: how long it is. tokens: its share of what the service counted for the call that wrote it. */
  characters?: number
  tokens?: number
  /** Anything else: how much there is of it, in words ("3 boxes", "832 x 1216", "5.2 seconds"). */
  size?: string
  /** What it says, where that is short (the director's answers). */
  says?: string
  /** What it is made up of, for an output of several things. */
  parts?: { name: string; characters: number }[]
  /** The steps that take it. None: nothing later in the turn reads it. */
  usedBy: FlowStepId[]
  /** Kept with the chat: the next message's writer and director start from it. */
  kept?: boolean
}

/** How a turn was made, step by step: what each step was given, what it wrote and what it cost. */
export interface TurnFlow {
  chat: string
  message: string
  position: number
  sentAs: TurnKind
  viewpoint: Pov
  /** false: the turn was made before the app kept counts. The steps and outputs are there, the tokens and prices are not. */
  recorded: boolean
  totals: { calls: number; promptTokens?: number; completionTokens?: number; cost?: number; seconds: number }
  steps: FlowStep[]
  outputs: FlowOutput[]
}

/** How a turn is sent: the reply alone, the reply with its picture, or the reply with a picture and a video of it. */
export type TurnKind = 'text' | 'image' | 'video'

export const TURN_KINDS: readonly TurnKind[] = ['text', 'image', 'video']

/** How a variant was sent. One from before there were three buttons was sent with a video or as an ordinary turn, which has its picture. */
export const turnKindOf = (s: Pick<Swipe, 'kind' | 'withVideo'>): TurnKind => s.kind ?? (s.withVideo ? 'video' : 'image')

/**
 * The owner's direction for one turn, given out of character with Direct on: instructions to the
 * models that make the turn, never part of the story. Every text is optional.
 */
export interface TurnGuide {
  /** For the story writer: what the reply has happen, what the character does and says. */
  reply?: string
  /**
   * For the director. A turn with a picture: what the picture shows and how (the moment, framing,
   * angle). A turn with a video: what happens in the video and how it is filmed; with firstLast, what
   * happens between the two pictures.
   */
  shot?: string
  /**
   * A turn with a video: the video runs from a first picture to a last one. Both are made for the
   * turn, and a video workflow that takes an end picture fills in what lies between them.
   */
  firstLast?: boolean
  /** With firstLast: what the first picture shows, and what the last one shows. */
  first?: string
  last?: string
}

/** The most characters a chat's standing direction holds (Chat.direction). */
export const MAX_CHAT_DIRECTION = 4000

/** The most characters one text of a direction holds. */
export const MAX_GUIDE_CHARS = 2000

/**
 * A direction as it is kept with a turn of that kind: trimmed, only the texts that kind has, and
 * nothing at all when it says nothing.
 */
export function cleanGuide(raw: unknown, kind: TurnKind): TurnGuide | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const g = raw as Record<string, unknown>
  const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, MAX_GUIDE_CHARS) : undefined)
  const out: TurnGuide = { reply: text(g.reply) }
  if (kind !== 'text') out.shot = text(g.shot)
  if (kind === 'video' && g.firstLast === true) {
    out.firstLast = true
    out.first = text(g.first)
    out.last = text(g.last)
  }
  for (const k of Object.keys(out) as (keyof TurnGuide)[]) if (out[k] === undefined) delete out[k]
  return Object.keys(out).length ? out : undefined
}

export interface Message {
  id: string
  role: 'user' | 'assistant'
  swipes: Swipe[]
  sel: number
  createdAt: number
}

export interface Chat {
  id: string
  characterId: string
  title: string
  initialScene: SceneState
  /** Set only when the user toggles the camera in this chat; otherwise the Settings default applies live. */
  povOverride?: Pov
  /**
   * The tags of this chat (shared/rulesets.ts): what kind of story it is, which rulesets apply to it.
   * Set only when the owner picked tags in this chat; otherwise the Settings default applies live
   * (Settings.chatTags). An empty list is a choice too: this chat has none.
   */
  tags?: string[]
  /**
   * The style of this chat (shared/styles.ts), by id: what its new turns are made in. Written when the
   * chat is made (the one picked, else its character's default, else the app's), so that a later change
   * of those defaults does not move it. Absent (a chat from before there were styles, or one set to
   * follow again): it follows its character's default and the app's, live. A style that is not there
   * any more is passed over the same way.
   */
  style?: string
  /**
   * The owner's standing direction for this chat, in their words: what holds for every turn of it and
   * of no other chat ("slow burn, no romance before the storm breaks"). Given to the director and the
   * writer after the rules for every story and the card's own, so it is the most specific of the three.
   */
  direction?: string
  /** The owner's switches: everything of this chat is withheld from that reader (shared/screen.ts). A chat of a hidden character is hidden too. */
  hideFrom?: HideFrom
  /** A branch: the id of the chat it was made from. A branch of a chat that is hidden from a reader is hidden from them too. */
  forkedFrom?: string
  establishing?: boolean
  messages: Message[]
  createdAt: number
  updatedAt: number
}

export interface ChatSummary {
  id: string
  characterId: string
  title: string
  preview: string
  messageCount: number
  updatedAt: number
}

/**
 * Whether a model reasons before it answers. default: whatever the model does unasked. off / on: the
 * request asks for it to be turned off or on (openrouter.ts, thinkingFields). A model that cannot do
 * without it is asked again without the request.
 */
export type Thinking = 'default' | 'off' | 'on'
export const THINKING_CHOICES: Thinking[] = ['default', 'off', 'on']

/**
 * Whether a reply is planned before it is written: the director's model reads the owner's message and
 * writes a few lines on what the reply has happen, and the writer carries them out. Never, for turns
 * sent with a video, or for every turn. A turn whose reply the owner directed themselves is not planned.
 */
export type ReplyPlan = 'off' | 'video' | 'all'
export const REPLY_PLAN_CHOICES: ReplyPlan[] = ['off', 'video', 'all']

export interface Settings {
  persona: Persona // the default persona; a character can override it (Character.persona)
  openrouter: {
    directorModel: string
    writerModel: string
    writerTemperature: number
    writerMaxTokens: number
    directorTemperature: number
    historyMessages: number
    replyLength: 'short' | 'medium' | 'long'
    globalInstructions: string // the user's own rules, appended to every director and writer call
    hideModerated: boolean // model picker: hide models behind provider-side moderation
    imagePromptModel: string // '' = the director writes image captions itself; else this model writes them from a shot brief
    /** Whether each job's model thinks before it answers: as the model does by default, or turned off or on (Thinking). Absent = default. */
    directorThinking?: Thinking
    writerThinking?: Thinking
    captionThinking?: Thinking
    /** Whether a reply is planned before it is written (ReplyPlan). Absent = off. */
    replyPlan?: ReplyPlan
    modelHistory: string[] // models picked or used (OpenRouter and local), most recent first
  }
  /**
   * Models that run on the owner's own hardware, behind a server that speaks the OpenAI chat API
   * (LM Studio, Ollama, llama.cpp, KoboldCpp, …). A model of it is named "local:<its name there>" and
   * can be picked wherever an OpenRouter model can.
   */
  local: {
    url: string // where the server listens, e.g. http://127.0.0.1:1234 ('' = none)
    /**
     * The model runs on the graphics card ComfyUI renders on. Each then makes room for the other:
     * ComfyUI's memory is freed before a local model is called, and the local model is unloaded
     * before ComfyUI renders.
     */
    shareGpu: boolean
  }
  /**
   * modelId is ElevenLabs' own. The other three are about reading a reply aloud whoever does it,
   * ElevenLabs or a voice workflow (sound.voice): they kept their place when the second one came.
   */
  eleven: {
    modelId: string
    autoGenerate: boolean
    autoPlay: boolean
    narration: NarrationMode
  }
  sound: SoundSettings
  comfy: {
    url: string
    /** The Comfy Desktop program on this PC ('' = not set): what the Start button and autoStart run. */
    launcherPath: string
    /**
     * Start Comfy Desktop by itself: when Scene Chat starts, and whenever a picture, video, sound or
     * lab job needs ComfyUI and it does not answer (the job then waits for it instead of failing).
     */
    autoStart: boolean
    /** A start by itself minimizes Comfy Desktop's window (the Start button shows it). */
    startMinimized: boolean
    /**
     * What the Start button and autoStart run. 'desktop': the Comfy Desktop program (launcherPath),
     * which has a window and so needs someone signed in to Windows. 'background': ComfyUI's own server
     * (backgroundCommand), with no window, which also runs while the PC waits at the sign-in screen.
     * It is not started while Comfy Desktop is open: Comfy Desktop runs its own ComfyUI.
     */
    startWith: 'desktop' | 'background'
    /**
     * The command line that starts ComfyUI's server by itself, e.g. `python.exe -s main.py --port 8188`
     * ('' = not set), run in backgroundDir. Settings fills both in from Comfy Desktop's records.
     */
    backgroundCommand: string
    backgroundDir: string
    unet: string
    clip: string
    vae: string
    steps: number
    cfg: number
    sampler: string
    scheduler: string
    negative: string
    defaultAspect: Aspect
    defaultPov: Pov
    /** Scene pictures of a character with a reference picture are built on it, with the reference workflow (referenceWorkflow), when one is set. */
    useReference: boolean
    livePreview: boolean // stream sampler preview frames while an image renders
    standardNegative: string // added to the negative prompt of a picture or video of no alternate (the standard path)
    alternateNegatives: Record<string, string> // by alternate: added to the negative prompt of its pictures and videos
    megapixels: number // size of scene images in total pixels; 1 = the sizes the app was built on (see shared/size.ts)
    loras: LoraUse[] // applied to every image the app renders, in order
    loraLibrary: ConditionalLora[] // the director adds one to a picture when its condition is true of that picture
    modelNeeds: ModelNeeds[] // what single model files need to work as trained (see ModelNeeds)
    /**
     * The picture workflow pictures are made with: the name of an adopted picture workflow
     * (server/pictures.ts); '' = none is set up, and no picture can be made. The values of
     * PICTURE_NUMBER_KEYS belong to it, and come back with it when it is picked again.
     */
    workflow?: string
    /**
     * The picture workflow a picture is built on a reference picture with (a character's back and side
     * views, and scene pictures when useReference is on): an adopted picture workflow that takes
     * {{reference}}. '' = none: nothing is built on a reference picture.
     */
    referenceWorkflow?: string
    /**
     * A picture profile per alternate (shared/alternates.ts), by its name: the pictures of that alternate
     * are made with it, its workflow and the numbers that belong to it (another checkpoint allowed), as
     * the videos of an alternate are made with video.byAlternate. A profile with no workflow ('' ) is
     * none: those pictures are made like every other. A style holds its own (StyleImage.byAlternate).
     */
    byAlternate?: Record<string, AlternatePicture>
  }
  video: VideoSettings
  /**
   * Telling the owner that a reply is done when no device has its chat on screen (server/notify.ts).
   * Which devices are told is not a setting: each browser turns notifications on for itself.
   */
  notifications: {
    /** Off: nothing is sent to any device. */
    enabled: boolean
    /** The notification is headed with the character's name; off, with the app's name only (what shows on a lock screen). */
    names: boolean
    /**
     * While a reply is being made, a notification says what it is doing (writing, directing, its
     * picture, its video) and how far that is; it stays until the one that says the reply is ready
     * takes its place. Off: only that last one is sent.
     */
    progress: boolean
  }
  /** The tags of a chat that has none of its own (Chat.tags): what kind of story a chat is unless it says otherwise. */
  chatTags: string[]
  /** The style of a new chat whose character names none (Character.style), by id. Absent: the default style. */
  style?: string
  /** The decision model and what the app has it check (DecisionSettings). */
  decisions: DecisionSettings
  /** The screen: what moderated readers are handed, and whether a turn's pictures, videos and texts are rated as they are made (shared/screen.ts). Absent in settings from before it. */
  screen?: ScreenSettings
  ui: { showDirector: boolean; showScene: boolean }
}

/**
 * What is done with a decision model's findings on the picture of a turn.
 * - off: pictures are not checked.
 * - record: each picture of a turn is held against its direction, and what was found is kept with it.
 * - retry: as record, and a picture with points below the floor is rendered once more with another
 *   seed, before its video starts; the one with fewer points missed is kept.
 */
/** A decision model as the service lists it (server/decisions.ts listModels). */
export interface DecisionModelInfo {
  id: string
  name: string
  /** What it takes beside text: image, audio, video, file. */
  takes: string[]
  context: number
  /** Dollars per million tokens read. */
  price?: number
  about: string
}

export type PictureCheckMode = 'off' | 'record' | 'retry'
export const PICTURE_CHECK_MODES: PictureCheckMode[] = ['off', 'record', 'retry']

/**
 * A decision model answers typed questions about what it is shown (yes or no, one of several options,
 * a place on a scale, where something is) with probabilities, and writes no text. The app asks one
 * whether a picture shows what was asked of it. Which model that is, is a setting: the code names none.
 */
export interface DecisionSettings {
  /** The model, as the service's Decisions API names it ('' = none: nothing is checked, and the lab's checking tools say so). */
  model: string
  pictures: PictureCheckMode
  /** A point of a check whose strength is below this (0 to 1) counts as missed. */
  floor: number
  /** A point whose strength is at or above this counts as shown; between floor and this, nothing is concluded. */
  sure: number
  /**
   * The kinds of point a miss on which has a picture rendered again in the mode "retry". Empty as
   * shipped: until the model has been held against pictures the owner reviewed (the lab's check
   * suite), only the lines the lab marked "must" in picture.check cause a second render.
   */
  retryOn: PictureCheckKind[]
  /** What the model takes of a picture: no side longer than maxSide or shorter than minSide, in pixels. A picture outside that is resized for the call. */
  maxSide: number
  minSide: number
}

export interface KeyStatus {
  openrouter: boolean
  eleven: boolean
  local: boolean // a key for the local model server (most need none)
  encrypted: boolean
}

export interface ComfyStatus {
  online: boolean
  /** Not answering yet, but Scene Chat has started Comfy Desktop and waits for it. */
  starting?: boolean
  /**
   * What a start waits for: Comfy Desktop's own setup, which has not installed ComfyUI yet and waits for
   * the owner in its window ('installing'), or ComfyUI to load ('loading').
   */
  waiting?: 'installing' | 'loading'
  /** When the start began (ms), so the page can say when it is taking long. */
  startedAt?: number
  /** Why the last start failed, until ComfyUI answers or another start begins. */
  startError?: string
  /** Comfy Desktop is on this PC (the program in Settings) but has not installed a ComfyUI yet. */
  needsInstall?: boolean
  queue?: number
  vramFree?: number
  vramTotal?: number
  device?: string
  error?: string
}

/**
 * What an account the app pays from has left, as its service reports it: shown in the sidebar under
 * the ComfyUI status. One entry per service that has a key here and can say such a thing
 * (src/server/balances.ts).
 */
export type BalanceUnit = 'usd' | 'credits'
export interface Balance {
  /** The service: 'openrouter', 'eleven'. */
  id: string
  name: string
  unit: BalanceUnit
  /** What is left. Absent: the service was asked and did not say (see error). */
  remaining?: number
  /** What it is left of: everything bought (OpenRouter), the period's allowance (ElevenLabs). */
  total?: number
  /** Spent today, in the same unit, where the service says. */
  today?: number
  /** When the allowance starts over (ms), for one that does. */
  resetsAt?: number
  /** Where the account is topped up: the row links there. */
  link: string
  /** When the numbers were read (ms). */
  at: number
  /** The last look failed, and why. The numbers, if there are any, are from the look before. */
  error?: string
}

/** How much is left, in words that fit a row: "$22.34", "1,239 credits". */
export function balanceText(b: Balance): string {
  if (b.remaining === undefined) return 'unknown'
  if (b.unit === 'usd') {
    const v = b.remaining
    return `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString('en-US', Math.abs(v) >= 1000 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  }
  return `${Math.round(b.remaining).toLocaleString('en-US')} credits`
}

/**
 * Whether it is running out. low: time to top up. empty: the next call may be refused.
 * Dollars by amount (a long reply with its direction costs a few cents, a lab turn a dollar or more);
 * an allowance by how many replies read aloud it still covers (one is around a thousand credits).
 */
export function balanceLevel(b: Balance): 'ok' | 'low' | 'empty' {
  if (b.remaining === undefined) return 'ok'
  const [low, empty] = b.unit === 'usd' ? [5, 0.5] : [5000, 500]
  return b.remaining <= empty ? 'empty' : b.remaining <= low ? 'low' : 'ok'
}

/** Card fields a revision may touch: the text fields plus the reference's identity caption. */
export type ReviseField = AssistField | 'referencePrompt'

/** "Revise": one instruction applied across every affected field (nothing is saved until the user applies + saves). */
export interface ReviseResult {
  plan: string // the single replacement decided for the whole card
  changes: { field: ReviseField; reason: string; before: string; after: string }[]
}

/** One pass of a form update (shared/cardform.ts): what the card needs for the change that takes it to this version. plan: the facts decided for this character. */
export interface FormUpdateResult extends ReviseResult {
  version: number
}

/** "Generate": how much the model may add beyond the beats of the author's prompt. */
export type Flourish = 'none' | 'some' | 'lot'

/** "Make variant": start a new character from another one. */
export interface VariantSpec {
  sourceId: string
  targetId: string // the new character's id (the editor's unsaved character)
  name: string // card name
  chatName: string // name in chats ('' = keep the source's)
  /** Per field: include it at all, and what's different (empty = copy as is). Missing/excluded = blank. */
  fields: Partial<Record<AssistField, { include: boolean; change: string }>>
  voice: boolean
}

/** A persona written from a prompt. On a character, an empty name or appearance means "keep the default persona's". */
export interface PersonaDraft {
  name: string
  description: string
  appearance: string
}

export interface CharacterImageCandidate {
  kind: CharacterImageKind
  file: string // inside the character folder
  prompt: string
  seed: number
}

/**
 * A LoRA for one kind of picture. A LoRA changes every picture it is loaded for, so a specialty one is
 * not left on: the director is given its condition and adds it only to pictures the condition fits.
 */
export interface ConditionalLora extends LoraUse {
  when: string // when a picture should use it, in plain words (this is what the director reads)
  trigger?: string // words the LoRA was trained to respond to; added to the caption when it is used
}

/**
 * What one model file needs to work as it was trained: recalled wherever that file is used, whatever
 * the general settings say. Set by the lab (it reads the model's page) or in Settings → Pictures.
 * Every value is optional; one that is absent leaves the general setting in charge.
 */
export interface ModelNeeds {
  name: string // the file, as ComfyUI lists it (a diffusion model or a LoRA)
  /** A diffusion model: the sampler settings it was made for (a distilled model wants few steps and no guidance). They replace the general ones for pictures rendered with this model. */
  steps?: number
  cfg?: number
  sampler?: string
  scheduler?: string
  /** A LoRA: the strength it is meant to be used at, and the words it was trained to respond to. Filled in where the LoRA is added. */
  strength?: number
  trigger?: string
  /** Anything else worth knowing where the file is picked, in a sentence. */
  note?: string
}

/** What a model file needs, if anything is recorded for it. */
export const modelNeedsOf = (list: ModelNeeds[] | undefined, name: string | undefined): ModelNeeds | undefined => (name ? (list ?? []).find((n) => n.name === name) : undefined)

/** A LoRA applied to the diffusion model at a strength. */
export interface LoraUse {
  name: string // as ComfyUI lists it (LoraLoaderModelOnly)
  strength: number
}

export interface ComfyModelLists {
  unet: string[]
  loras: string[]
  clip: string[]
  vae: string[]
  samplers: string[]
  schedulers: string[]
  interpolation: string[] // frame interpolation models (empty too when this ComfyUI has no node for them)
}

export interface ORModel {
  id: string
  name: string
  context: number
  promptPrice: number // USD per 1M tokens
  completionPrice: number
  structured: boolean
  /** OpenRouter says the model can think before it answers (it takes the reasoning parameter). */
  reasons?: boolean
  moderated: boolean // OpenRouter routes it through provider-side moderation
  created: number // when OpenRouter added the model (ms since epoch; 0 if unknown)
  /** "~" aliases (e.g. ~anthropic/claude-sonnet-latest) have no providers of their own: the model they likely resolve to. */
  aliasOf?: string
  /** false when moderation can't be determined (an alias with no identifiable target). */
  moderationKnown: boolean
  /** A model of the local server (its id starts with "local:"). No price, no moderation; context is 0 when the server does not say. */
  local?: boolean
  /** Local models, where the server says: it calls tools, it takes pictures, it is in memory right now. Absent = not known. */
  tools?: boolean
  vision?: boolean
  loaded?: boolean
  /**
   * A local model that its server loads with the server's default context, not one set for the model:
   * for Ollama that is 4k tokens on a card under 24 GB, too little for the director's instructions.
   * context is then that default, not what the model could take.
   */
  defaultContext?: boolean
  /**
   * A text encoder that ComfyUI runs as a language model (its id starts with "comfy:"): no extra
   * software and no memory of its own, but the answer comes in one piece, and it calls no tools.
   */
  comfy?: boolean
}

/** Ids of local models: "local:" and the name the local server lists the model under. */
export const LOCAL_PREFIX = 'local:'
export const isLocalModel = (id: string | undefined): boolean => !!id && id.startsWith(LOCAL_PREFIX)

/** Ids of models ComfyUI runs itself: "comfy:" and the text encoder's file name, as ComfyUI lists it. */
export const COMFY_PREFIX = 'comfy:'
export const isComfyModel = (id: string | undefined): boolean => !!id && id.startsWith(COMFY_PREFIX)

/** A model that runs on the owner's own hardware, whichever way: nothing sent to it goes to a provider. */
export const isOwnModel = (id: string | undefined): boolean => isLocalModel(id) || isComfyModel(id)

/** What a local model server answered when asked what it has. */
export interface LocalServerInfo {
  url: string
  /** Which kind of server it is, as far as that can be told: it decides what else is known about its models. */
  kind: 'lmstudio' | 'ollama' | 'openai'
  models: ORModel[]
}

export interface ElevenVoice {
  id: string
  name: string
  category?: string
  previewUrl?: string
  labels?: Record<string, string>
}

export interface ElevenModel {
  id: string
  name: string
}

/** Sampling progress of a scene image (0..1); the image itself arrives with the next chat update. */
export interface ImageProgressEvent {
  chatId: string
  swipeId: string
  imageId: string
  progress: number
}

/** Sampling progress of a video (0..1); the video itself arrives with the next chat update. */
export interface VideoProgressEvent {
  chatId: string
  swipeId: string
  videoId: string
  progress: number
}

/** Live preview frame of a video being sampled, as a data: URL. */
export interface VideoPreviewEvent {
  chatId: string
  swipeId: string
  videoId: string
  dataUrl: string
}

export interface ImagePreviewEvent {
  chatId: string
  swipeId: string
  dataUrl: string
}

export interface CharacterImageProgress {
  characterId: string
  kind: CharacterImageKind
  stage: string
  progress: number
  preview?: string
}

/** The director's answer as it is written: everything so far, and what it reasoned before answering (a model that reasons). */
export interface DirectorStreamEvent {
  chatId: string
  swipeId: string
  text: string
  thinking: string
}

export interface StreamEvent {
  chatId: string
  messageId: string
  swipeId: string
  text: string // full text so far
}

/** What became of one notification (server/notify.ts): sent, or why not. For the list in Settings → Notifications. */
export interface NotifyRecord {
  at: number
  /** Whose it was: the character's name, or "Lab: <session>". Shown in Settings whatever the notification itself was headed with. */
  about: string
  /** What it said. */
  text: string
  /**
   * sent: handed to the push service for at least one device. on-screen: not sent, a visible page
   * showed it. no-devices: no browser has notifications on. off: switched off in Settings. failed:
   * no device could be reached.
   */
  outcome: 'sent' | 'on-screen' | 'no-devices' | 'off' | 'failed'
  /** sent: to how many devices. */
  devices?: number
  /** on-screen: where (browser and device). sent or failed: what went wrong with the devices it did not reach. */
  detail?: string
}

/** A browser that has notifications turned on (server/push.ts). */
export interface PushDevice {
  id: string
  /** Its address at the browser maker's push service: how a browser recognises its own entry in the list. */
  endpoint: string
  /** What it called itself when it subscribed: the browser and the kind of device. */
  label: string
  addedAt: number
  /** Why the last notification did not get through, when it did not. */
  lastError?: string
}
