/**
 * The kinds of shot (shared/shots.ts says what one is; docs/shot-library.md has the plan), as the
 * director is told of them. A kind of shot is a tag of the ruleset library with the wording the
 * rulesets of that tag hold for the director (rulesets.ts keeps both, and the lab's orchestrator
 * writes them with its ruleset tools). The app has no shot of its own: a library is given a
 * starter set once (shotstarter.ts), and one whose shots were all removed has none, so that a turn
 * sent with video is then directed without a shot.
 *
 * A shot names no video model. How a decision is said to a model is that model's video wording
 * (video.rules, in its pack), and what a shot adds to it is the video part of the shot's ruleset.
 */
import * as rulesets from './rulesets'
import { CAMERA_STILL } from '../shared/types'
import { shotCards } from '../shared/rulesets'
import { fillShot, shotId, type ShotCamera, type ShotCard } from '../shared/shots'

/** The kinds of shot there are, as a chat with these tags is given them (its always-on tags count). */
export const cards = (chatTags: string[] = []): ShotCard[] => shotCards(rulesets.library(), chatTags)

export const cardOf = (id: unknown, chatTags: string[] = []): ShotCard | undefined => cards(chatTags).find((c) => c.id === shotId(id))

/** The shots a director chooses from on a turn sent with video. directed: the player said something of how its video is made. alternates: the names of the alternates the library has (a shot made for one is offered only while it is there). */
export const offered = (o: { directed: boolean; alternates: string[]; chatTags?: string[] }): ShotCard[] => cards(o.chatTags).filter((c) => (c.offered === 'always' || o.directed) && (!c.alternate || o.alternates.includes(c.alternate)))

/** The shots whose picture rules hold for a video that is asked for no shot (one from a first picture to a last one): those of every turn whose camera holds still. */
export const instantCards = (alternates: string[], chatTags: string[] = []): ShotCard[] => cards(chatTags).filter((c) => c.offered === 'always' && c.camera === 'still' && (!c.alternate || alternates.includes(c.alternate)))

/**
 * What the camera does, given the shot the director chose and what it wrote of the camera. The shot
 * was decided first and the staging was made for it, so it stands: a shot whose camera holds still
 * has a still camera whatever was written after it, one whose camera moves has a move (the one the
 * director said, or the shot's own), and one filmed as the player asked has the camera the director
 * wrote down. With no shot (a direction from before there were any, or a library without any) what
 * was written stands.
 */
export function shotCamera(card: ShotCard | undefined, camera: string | undefined): string | undefined {
  if (!card) return camera
  if (card.camera === 'still') return CAMERA_STILL
  if (card.camera === 'asked') return camera ?? CAMERA_STILL
  return camera && camera !== CAMERA_STILL ? camera : (card.move ?? 'moves with them at their pace')
}

const CAMERA_OF: Record<ShotCamera, string> = {
  still: `The camera holds still: it stays where the picture's camera stands, and the people move in front of it.`,
  moves: 'The camera moves: image.camera says how.',
  asked: 'The camera does what they asked of it: image.camera says so.'
}

/** A shot's rules on the picture's instant and on the account, as one text. */
export const cardRules = (c: ShotCard, user: string, account: string): string => fillShot(`${c.picture}${c.account ? ` ${c.account}` : ''}`, user, account)

/**
 * The director's rules for choosing the shot and for what follows from each (prompts.ts
 * openingMoment). account: image.motion or image.beats.
 */
export function shotRules(cards: ShotCard[], user: string, account: string, planned?: ShotCard): string {
  // a reply planned for a shot is filmed as it: the director reads a finished reply from its first sentence, and one
  // that first answers what came before the planned moment (a handshake) was filmed as that earlier moment
  if (planned)
    return `  - THE SHOT IS "${planned.id}" (image.shot): the reply was planned and written to be filmed as this kind of moment, so it is not chosen again. Where the picture's instant lies, what the picture shows, how what happens is told and what the camera does all follow from it.
  - THE VIDEO FILMS THE PART OF THE REPLY THAT IS THIS KIND OF MOMENT. Where the reply first tells of something that is not it (an answer to a greeting or a handshake before anyone sets off, a look, a word said on the spot), that part is read and not filmed: the picture's instant lies where this shot's own moment begins and not at the reply's first sentence, ${account} starts there, and nothing from before it is shown in the picture or told in ${account}.
  - THE SHOT "${planned.id}". ${cardRules(planned, user, account)} ${CAMERA_OF[planned.camera]}`
  const choice = cards.map((c) => `    - "${c.id}": ${fillShot(c.when, user, account)}`).join('\n')
  const each = cards.map((c) => `  - THE SHOT "${c.id}". ${cardRules(c, user, account)} ${CAMERA_OF[c.camera]}`).join('\n')
  return `  - FIRST CHOOSE THE SHOT (image.shot): the kind of moment this is to film. Where the picture's instant lies, what the picture shows, how what happens is told and what the camera does all follow from it, so it is decided before anything else under "image":
${choice}
${each}`
}

/**
 * What the story's writer is told of the shots, on a turn sent with video (prompts.ts writerMessages):
 * the reply is written before the director chooses a shot, and the director films what the reply has
 * happen, so a reply that is half one kind of moment and half another cannot be filmed whole. Nothing
 * unless a shot offered says something to the writer (the writer part of its ruleset): the shots are
 * the lab's, and so is whether the writer hears of them.
 */
export function shotReplyRules(cards: ShotCard[], user: string): string {
  if (!cards.some((c) => c.reply)) return ''
  const about = (c: ShotCard): string => fillShot(c.about, user, 'what happens').trim().replace(/\.$/, '')
  // each with its name in square brackets: titles can share their first word ("Travel: ..."), and a plan that named a shot by that word named none
  const each = cards.map((c) => `- [${c.id}] ${c.name}${about(c) ? ` (${about(c)})` : ''}${c.reply ? `: ${fillShot(c.reply, user, 'what happens')}` : ''}`).join('\n')
  return `HOW THIS REPLY WILL BE FILMED. The video is one unbroken shot, filmed as exactly one of the kinds of shot below. Which one is decided after you have written, by what your reply has happen, so the reply is one of them from its first sentence to its last: a reply that begins as one kind and ends as another cannot be filmed whole, and part of it is lost or rushed through. Which kind it is follows from the story and from ${user}'s message. The reply never names a shot or a camera, and never has the word in square brackets in it.
${each}`
}

/** Letters and digits of a text, lowercase: how a shot named in a plan is matched to a card. */
const plain = (s: string): string =>
  s
    .toLowerCase()
    .split('')
    .filter((ch) => (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9'))
    .join('')

/**
 * The shot a reply was planned for: the first line of its plan, "Filmed as: " and a shot's title or
 * name (prompts.ts replyPlanMessages), when it is one of the cards the turn is offered. It is then
 * the shot of the turn: the director is offered no other (prompts.ts shotCardsFor), and is told that
 * the video films the part of the reply that is that kind of moment (shotRules).
 */
export function plannedShot(plan: string | undefined, cards: ShotCard[]): ShotCard | undefined {
  const first = (plan ?? '').trim().split('\n')[0] ?? ''
  const at = first.toLowerCase().indexOf('filmed as')
  if (at < 0) return undefined
  const named = plain(first.slice(at + 'filmed as'.length))
  if (!named) return undefined
  const exact = cards.find((c) => plain(c.id) === named) ?? cards.find((c) => plain(c.name) === named)
  if (exact) return exact
  // the name in square brackets with its title after it ("[travel-lead] Travel: camera leads")
  const byId = cards.filter((c) => named.startsWith(plain(c.id))).sort((a, b) => b.id.length - a.id.length)[0]
  if (byId) return byId
  // a line that says a little more than the name ("Travel: camera leads, in the hall"): the longest name it begins with
  return cards
    .filter((c) => named.startsWith(plain(c.name)) || named.startsWith(plain(c.id)))
    .sort((a, b) => plain(b.name).length - plain(a.name).length)[0]
}

const quoted = (ids: string[]): string => (ids.length > 1 ? `${ids.slice(0, -1).map((i) => `"${i}"`).join(', ')} and "${ids[ids.length - 1]}"` : `"${ids[0]}"`)

/** What the director is told of image.camera, which goes by the shot it chose. */
export function shotCameraRule(cards: ShotCard[], user: string, account: string): string {
  const still = cards.filter((c) => c.camera === 'still').map((c) => c.id)
  const others = cards
    .filter((c) => c.camera !== 'still')
    .map((c) => `For "${c.id}" ${fillShot(c.cameraHow ?? (c.camera === 'moves' ? 'it is one short plain sentence for its one move.' : `it is what the player asked of the camera, in one short plain sentence, or "${CAMERA_STILL}" when they asked for a camera that stays put.`), user, account)}`)
  return `- image.camera: what the camera itself does during the video. ${still.length ? `For the shot${still.length > 1 ? 's' : ''} ${quoted(still)} it is "${CAMERA_STILL}". ` : ''}${others.join(' ')}${
    others.length ? ' ' : ''
  }One move for the whole video, smooth and steady, as a film camera on a stabiliser makes it: the medium of the picture (a phone photo, a painting) is its look and not how the shot is filmed, and a moving shot is framed and moved as a film would frame and move it. The picture is the first frame either way, and what happens (${account}) is told as that camera sees it.`
}

/** The kinds of shot as the Rules page shows them: as a model reads them, with the player's character named in general terms. */
export const shotCardViews = (user: string): ShotCard[] =>
  cards().map((c) => ({
    ...c,
    when: fillShot(c.when, user, 'The account of what happens'),
    picture: fillShot(c.picture, user, 'The account of what happens'),
    ...(c.account ? { account: fillShot(c.account, user, 'The account of what happens') } : {}),
    ...(c.reply ? { reply: fillShot(c.reply, user, 'The account of what happens') } : {}),
    ...(c.cameraHow ? { cameraHow: fillShot(c.cameraHow, user, 'The account of what happens') } : {})
  }))
