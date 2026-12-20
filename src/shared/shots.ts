/**
 * The kinds of shot (docs/shot-library.md): the kinds of moment a turn sent with video can be filmed
 * as. A kind of shot is a tag of the ruleset library (shared/rulesets.ts, RuleTag.shot) and the
 * wording of the rulesets it is one of the tags of: the lab's orchestrator writes both, as it writes
 * every tag and ruleset. The app has no shot of its own. What the app knows is the blank card: which
 * fields a kind of shot has, where each is kept, and what it does with each.
 *
 * The director chooses a shot first (image.shot), exactly one; where the picture's instant lies,
 * what the picture shows, how what happens is told and what the camera does follow from it. The
 * shot it chose is then one of the turn's tags, so the rulesets it is of are open for the steps
 * after the director like those of any tag (the video part, per model pack; what a turn is made with).
 */

/**
 * What the camera does in a shot, which the app holds a direction to:
 * - still: it stays where the picture's camera stands, whatever the director wrote of it;
 * - moves: it makes one move, which the director says in image.camera (the shot's own move when it said none);
 * - asked: it does what the player asked of it, as the director wrote that down.
 */
export const SHOT_CAMERAS = ['still', 'moves', 'asked'] as const
export type ShotCamera = (typeof SHOT_CAMERAS)[number]

/** When a shot is among those the director chooses from: on every turn sent with video, or only on one whose player said something of how its video is made. */
export const SHOT_OFFERS = ['always', 'directed'] as const
export type ShotOffer = (typeof SHOT_OFFERS)[number]

/** What a tag that is a kind of shot says beside its name, its description and its condition (RuleTag.shot). */
export interface ShotSpec {
  /** What the app calls it where the owner reads it; its name when there is none. */
  title?: string
  camera: ShotCamera
  /** For a camera that moves: the move the video gets when the director chose the shot and said no move. */
  move?: string
  /** Offered only on a turn whose player said something of how its video is made. */
  directed?: boolean
  /** Offered only while the library has this alternate (shared/alternates.ts): a shot made for its pictures. */
  alternate?: string
  /** What a pass looks like, in terms a person can check on the video. */
  pass: string
}

/** The parts of a ruleset that word the director's staging of a shot. Only a ruleset one of whose tags is a kind of shot has them. */
export const SHOT_PARTS = ['picture', 'account', 'camera'] as const
export type ShotPart = (typeof SHOT_PARTS)[number]

/**
 * A kind of shot as a turn is given it: its tag, with what the rulesets open for it say (the
 * ruleset of the shot alone, and those of the shot together with always-on tags of the chat).
 */
export interface ShotCard {
  /** The tag's name: what the director answers to choose it. */
  id: string
  /** What the app calls it where the owner reads it. */
  name: string
  about: string
  when: string
  picture: string
  account?: string
  /** What the story's writer is told of a reply filmed as this shot: the writer part of the shot's rulesets. */
  reply?: string
  camera: ShotCamera
  cameraHow?: string
  move?: string
  offered: ShotOffer
  alternate?: string
  pass: string
  changedAt?: string
  /** Who wrote its own ruleset last: a lab session's id, or "starter" for a shot of the set a library begins with. */
  changedBy?: string
}

/**
 * The blank card: every field of a kind of shot, where it is kept, and what the app does with it.
 * This is all the app says of a shot; the lab's tools and the Rules page show it. {user} in a text
 * is replaced by the name of the player's character, {account} by the key the director tells what
 * happens under.
 */
export const SHOT_TEMPLATE: { field: string; kept: 'tag' | 'ruleset'; needed: boolean; about: string }[] = [
  { field: 'name', kept: 'tag', needed: true, about: 'The word the director answers to choose this shot: lowercase letters, digits and hyphens. It is kept with every turn filmed this way, so it is not changed afterwards.' },
  { field: 'about', kept: 'tag', needed: true, about: 'What this kind of shot is, in one sentence.' },
  { field: 'title', kept: 'tag', needed: false, about: 'What the app calls the shot where the owner reads it (on a reply, on the Rules page). Without one it goes by its name.' },
  { field: 'when', kept: 'tag', needed: true, about: 'One line for the director: when this is the shot. The director reads the "when" of every shot it is offered and chooses exactly one, so it says what tells this kind of moment from the others.' },
  {
    field: 'camera',
    kept: 'tag',
    needed: true,
    about:
      '"still": the camera stays where the picture\'s camera stands, whatever the director writes of it. "moves": it makes one move, which the director says in a sentence. "asked": it does what the player asked of it. The app holds every direction of this shot to it.'
  },
  { field: 'move', kept: 'tag', needed: false, about: 'For a camera that moves: the move the video gets when the director chose the shot and said no move.' },
  { field: 'offered', kept: 'tag', needed: false, about: '"always": on every turn sent with video (what a new shot is). "directed": only on a turn whose player said something of how its video is made, in the turn\'s direction or in their direction for the chat.' },
  { field: 'alternate', kept: 'tag', needed: false, about: "An alternate's name: the shot is offered only while the library has that alternate (a shot made for its pictures). Absent: offered whatever alternates there are." },
  { field: 'pass', kept: 'tag', needed: true, about: 'What a pass looks like, in terms a person can check on the video. The test videos of the shot are judged by it.' },
  {
    field: 'picture',
    kept: 'ruleset',
    needed: true,
    about: "The part \"picture\" of the shot's ruleset: where the picture's instant lies and what the picture shows. The picture is the video's first frame, and it decides most of the video. A shot is offered to the director once it has this part."
  },
  {
    field: 'writer (what a reply of this shot is)',
    kept: 'ruleset',
    needed: false,
    about:
      'The part "writer" of the shot\'s ruleset: one or two sentences for the story\'s writer on what a reply filmed as this shot has happen from its first sentence to its last (and what it leaves out). The reply is written before the director chooses, so on a turn sent with video the writer is given every shot offered, each with this text, and told that the reply is filmed as exactly one of them. It is how a reply comes to fit one shot whole: the director films what the reply has happen, and follows the reply where the reply and a shot disagree. Once one shot has this part, give it to every shot that is always offered. {user} stands for the player\'s character.'
  },
  { field: 'account', kept: 'ruleset', needed: false, about: 'The part "account": how what happens is told and timed, where the shot has something to say of it. Write {account} for the key it is told under.' },
  {
    field: 'camera (how it is said)',
    kept: 'ruleset',
    needed: false,
    about: 'The part "camera", for a camera that moves or does what was asked: how the director says the move, with example sentences. It is read after the words: For "<name>". The director copies examples closely, so each shot needs examples of its own move.'
  }
]

/** A word as a shot can be named by it, or '' for a value that is none (the form of a tag's name). */
export const shotId = (v: unknown): string => {
  const id = typeof v === 'string' ? v.trim().toLowerCase() : ''
  return /^[a-z0-9][a-z0-9-]{0,29}$/.test(id) ? id : ''
}

/** A shot's text as a model reads it. */
export const fillShot = (text: string, user: string, account: string): string => text.replaceAll('{user}', user).replaceAll('{account}', account)

/** What the camera does, in a few words for the owner. */
export const SHOT_CAMERA_WORDS: Record<ShotCamera, string> = { still: 'camera holds still', moves: 'camera makes one move', asked: 'camera does what you asked' }
