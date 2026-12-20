import type {
  Flourish,
  ReviseField,
  AssistField,
  AssistMode,
  CastMember,
  Character,
  Chat,
  DirectorOutput,
  Persona,
  Pov,
  ReferenceView,
  SceneState,
  Settings,
  TurnaroundView,
  TurnGuide,
  VideoInput,
  VideoShots
} from '../shared/types'
import { CAMERA_STILL, TURNAROUND_VIEWS, WEAR_PARTS, wornItems, type OutfitForm } from '../shared/types'
import * as shots from './shots'
import { shotId, type ShotCard } from '../shared/shots'
import { chatLook } from '../shared/look'
import { tagsLine, type RuleTag } from '../shared/rulesets'
import { alternatesIn, videoKey, firstHolding, type Alternate } from '../shared/alternates'
import { archivedShared, defineRule, unguided, wordingFor, type RuleContext } from './rules'
import { openingParts } from './videoassembly'
import { count } from './calls'
import { FLOORS } from './floors'
import * as rulesets from './rulesets'
import * as packs from './packs'
import { referencesOn } from './pictures'
import type { ORMessage, ORPictureMessage } from './openrouter'

export function macros(text: string, char: Character, settings: Settings): string {
  const user = settings.persona.name || 'User'
  return (text ?? '')
    .replace(/\{\{char\}\}|<BOT>/gi, char.name)
    .replace(/\{\{user\}\}|<USER>/gi, user)
}

export interface Turn {
  role: 'user' | 'assistant'
  content: string
}

/** Selected text of every message before `upTo`, newest last, trimmed to the history budget. */
export function history(chat: Chat, upTo: number, limit: number): Turn[] {
  return chat.messages
    .slice(0, upTo)
    .map((m) => ({ role: m.role, content: m.swipes[m.sel]?.content ?? '' }))
    .filter((t) => t.content.trim())
    .slice(-limit)
}

/** How the character differs from their (live) card right now; empty = exactly as on the card. */
export function currentLook(scene: SceneState, char: Character): string {
  return chatLook(scene, char.appearance)
}

const lookLine = (look: string): string => look || 'exactly as described on the card'

/** The outfit on record, part by part, as the director is shown it. */
const wearBlock = (form: OutfitForm | undefined): string =>
  form ? WEAR_PARTS.map((part) => `- ${part}: ${form[part].length ? form[part].join('; ') : '(bare)'}`).join('\n') : '(nothing on record yet: fill the form from the look and the card)'

/** An outfit form as a model answered it: every part a list of items, a part it left out bare. Nothing when it is not a form. */
function wearOf(raw: unknown): OutfitForm | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const given = raw as Record<string, unknown>
  const items = (v: unknown): string[] =>
    (Array.isArray(v) ? v : typeof v === 'string' ? [v] : [])
      .filter((x): x is string => typeof x === 'string' && !!x.trim() && !/^\(?(bare|none|nothing|n\/a)\)?$/i.test(x.trim()))
      .map((x) => x.trim())
      .slice(0, 8)
  return Object.fromEntries(WEAR_PARTS.map((part) => [part, items(given[part])])) as OutfitForm
}

/**
 * The outfit form of a turn against the one on record. A part that comes back empty while the
 * director says nothing about the look changed was not undressed: it was left out, and what was on
 * record for it stays. (An item that really came off goes with look_changed, which the undressing
 * rule asks for.)
 */
function keepRecorded(form: OutfitForm, recorded: OutfitForm | undefined, lookChanged: boolean): OutfitForm {
  if (!recorded || lookChanged) return form
  return Object.fromEntries(WEAR_PARTS.map((part) => [part, form[part].length ? form[part] : recorded[part]])) as OutfitForm
}

const sameText = (a: string | undefined, b: string | undefined): boolean => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase()

/**
 * A caption with the texts that are on record for the picture's place and world: each is in it word
 * for word, so that every picture of one place is described alike whoever wrote the caption. A text
 * the caption already holds is left where the writer put it; one it lacks is added at the end.
 */
export function withFixed(caption: string, fixed: (string | undefined)[]): string {
  // (compared without the full stop at its end: a writer that runs the text on into a sentence of its own still has it)
  const flat = (s: string): string => s.replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '').toLowerCase()
  let out = caption.trim()
  if (!out) return out
  for (const text of fixed) {
    const t = text?.trim()
    if (!t || flat(out).includes(flat(t))) continue
    out = `${out}${/[.!?]$/.test(out) ? '' : '.'} ${t}`
  }
  return out
}

/**
 * The setting that is on record for the place a picture is set in, and the story's world. A picture
 * of a turn sent with video shows the instant the reply opens on: when the reply moves somewhere
 * else, which of the two places it shows is the director's to say, and no setting is fixed for it.
 */
export function fixedFor(scene: SceneState, before?: SceneState): string[] {
  const moved = !!before && !sameText(before.location, scene.location)
  const setting = moved ? undefined : (before?.setting ?? scene.setting)
  return [setting, scene.world ?? before?.world].filter((x): x is string => !!x?.trim())
}

function sceneBlock(s: SceneState, char: Character): string {
  const lines = [
    `Location: ${s.location || '(unspecified)'}`,
    `Time: ${s.time || '(unspecified)'}`,
    `Present: ${s.present || '(unspecified)'}`,
    `Mood: ${s.mood || '(unspecified)'}`,
    `Description: ${s.description || '(none yet)'}`,
    `Setting (the place itself, on record for the location above and for no other place): ${s.setting || '(none on record yet: write one)'}`,
    `World (on record for the whole story): ${s.world || '(none on record yet)'}`,
    `${char.name} right now: ${lookLine(currentLook(s, char))}`
  ]
  if (s.memory.length) lines.push('Story memory:\n' + s.memory.map((m) => `- ${m}`).join('\n'))
  return lines.join('\n')
}

/**
 * `text` names a PART of one of these people ("Alex's right arm", "the Prince's lap") and not the person
 * as a whole ("Alex", "Alex (the Prince)"). Whatever the part is: anything left once the names are taken
 * out counts, so no part of the body is ruled out by a list.
 */
export function namesPartOf(text: string, names: (string | undefined)[]): boolean {
  let rest = ` ${text.toLowerCase()} `
  for (const n of names) if (nameKey(n)) rest = rest.split(nameKey(n)).join(' ')
  rest = rest
    .replace(/['’]s\b/g, ' ')
    .replace(/[^\p{L}]+/gu, ' ')
    .replace(/\b(the|a|an|of|own|s)\b/g, ' ')
    .trim()
  return rest.length > 0
}

/** The characters the story established along the way, one block each; '' when there are none. */
function castBlock(cast: CastMember[] | undefined): string {
  return (cast ?? [])
    .map((c) =>
      [`## ${c.name}`, c.appearance && `Appearance: ${c.appearance}`, c.outfit && `Wearing: ${c.outfit}`, c.personality && `Personality: ${c.personality}`]
        .filter(Boolean)
        .join('\n')
    )
    .join('\n\n')
}

const MAX_CAST = 12

/** Names compared the way a story uses them: "The Prince" and "prince" are the same person. */
const nameKey = (s: string | undefined): string => (s ?? '').trim().toLowerCase().replace(/^(the|a|an)\s+/, '')
export const sameName = (a: string | undefined, b: string | undefined): boolean => !!nameKey(a) && nameKey(a) === nameKey(b)
/** `text` names this person (their name or role appears in it as a whole word). */
export const mentions = (text: string, name: string | undefined): boolean => {
  const k = nameKey(name)
  return !!k && new RegExp(`(^|[^\\p{L}])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}]|$)`, 'iu').test(text)
}

/**
 * The scene's cast with one director turn merged in. The director sends only new and changed entries:
 * a known name updates the fields it fills (empty = unchanged), `was` renames an entry (a stranger
 * whose name the story has now given), anything else is a new character.
 */
export function mergeCast(previous: CastMember[] | undefined, raw: unknown, exclude: string[] = []): CastMember[] {
  const cast = (previous ?? []).map((c) => ({ ...c }))
  if (!Array.isArray(raw)) return cast
  const key = (s: string): string => s.trim().toLowerCase()
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  const taken = new Set(exclude.map(key).filter(Boolean))
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object') continue
    const name = str(r.name).split('\n')[0].slice(0, 80)
    if (!name || taken.has(key(name))) continue // the card's character and the user are never cast
    const was = str(r.was)
    const known = cast.find((c) => key(c.name) === key(name)) ?? (was ? cast.find((c) => key(c.name) === key(was)) : undefined)
    const fields = { appearance: str(r.appearance), personality: str(r.personality), outfit: str(r.outfit) }
    if (known) {
      known.name = name
      for (const f of ['appearance', 'personality', 'outfit'] as const) if (fields[f]) known[f] = fields[f]
    } else if (fields.appearance || fields.personality) cast.push({ name, ...fields })
  }
  return cast.slice(-MAX_CAST)
}

function cardBlock(char: Character, settings: Settings, look?: string): string {
  const m = (t: string): string => macros(t, char, settings)
  const parts = [`# ${char.name}`]
  if (char.appearance) parts.push(`## Appearance\n${m(char.appearance)}`)
  if (look?.trim()) parts.push(`## ${char.name} right now in this story (overrides the appearance above where they differ)\n${m(look)}`)
  if (char.personality) parts.push(`## Personality & background\n${m(char.personality)}`)
  if (char.scenario) parts.push(`## Scenario\n${m(char.scenario)}`)
  const p = settings.persona
  const persona = [p.description, p.appearance && `Appearance: ${p.appearance}`].filter(Boolean).join('\n')
  parts.push(`# ${p.name || 'User'} (the user's character)\n${persona || '(no description)'}`)
  return parts.join('\n\n')
}

// ---------------------------------------------------------------- ground rules and floors

/**
 * The user's ground rules: a block every story model is given after its own instructions (withFrame),
 * the director, the writer, the caption writer and the checks alike. The app writes none: what a story
 * may hold, and how plainly it is told, is the user's to say. Empty, nothing is sent but the floors.
 */
const groundRules = defineRule(
  'ground.rules',
  'Your ground rules: told to every story model (the writer, the director, the caption writer, the video and sound steps, the checks and the card assistant), after its own instructions and before the floors. Use it for what holds in every story: what it may contain and how plainly it is told, so that models neither soften nor add limits of their own. Empty by default; the app adds nothing in its place. The floors after it cannot be changed: everyone depicted is an adult, and no real person is depicted.',
  '',
  { steps: ['reply', 'direction', 'caption', 'motion_prompt', 'video', 'sound'] }
)


/** The ground rules and the floors, as they follow a story model's instructions. */
export function contentFrame(): string {
  const ground = groundRules().trim()
  return ground ? `${ground}\n\n${FLOORS}` : FLOORS
}

/**
 * The director does not pick add-ons by name any more: what a picture is made with follows the tags
 * of its turn (shared/rulesets.ts RulesetUses). The key stays in the shape of the answer, empty.
 */
const LORA_LINE = '- image.loras: always [].'

/**
 * The conditional tags (shared/rulesets.ts), as a judgment for the director: which kinds of moment
 * this turn is. It is asked only about tags a ruleset is of. The conditions are the lab's wording.
 */
function tagChoiceLine(tags: RuleTag[], video: boolean): string {
  if (!tags.length) return ''
  // the conditions are the lab's wording, and are counted as such for the call (calls.ts)
  return count(`\n- image.tags: what KIND of moment this turn is, out of the kinds listed here. Each has a condition. List the ids of those whose condition is true of THIS turn: of what the latest reply has happening${
    video ? ', of the picture, and of what happens in the video' : ' and of what the picture shows'
  }. [] when none is true. Judge each condition as it is worded, on what happens in THIS turn: never add a kind because the story as a whole is of that kind, or because something of that kind may follow in a later turn.
${tags.map((t) => `  - "${t.name}": ${(t.when ?? '').trim().replace(/\s+/g, ' ')}`).join('\n')}`)
}

/** The owner's alternates (shared/alternates.ts), in the library's order: the director answers each, and the first that holds is the picture's. */
export const alternates = (): Alternate[] => alternatesIn(rulesets.library())

/** A condition as written, ending as a sentence does. */
const sentence = (text: string): string => (/[.!?)"'”]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`)

/** What the director answers of the picture for each alternate. No alternates: nothing (no picture is anything but standard). */
function alternateDecisionLines(alts: Alternate[]): string {
  return alts.map((a) => `\n- image.${a.name}: true ONLY if this is true of the picture's moment: ${sentence(a.when)} Otherwise false.`).join('')
}

/** What the director answers of a video for each alternate, the picture's instant to the end of the reply. */
function videoDecisionLines(alts: Alternate[]): string {
  return alts
    .map((a) => {
      const key = `image.${videoKey(a.name)}`
      return a.video
        ? `\n- ${key}: true ONLY if this is true of the video, from the picture's instant to the end of the reply: ${sentence(a.video)} Otherwise false. image.${a.name} is about the picture alone.`
        : `\n- ${key}: true if what image.${a.name} asks is true at the picture's instant or comes to be true before the reply ends; false otherwise. image.${a.name} is about the picture alone: a reply in which it comes to be true only after the picture's instant has image.${a.name} false and ${key} true.`
    })
    .join('')
}

/** For the writer of a motion prompt: what a video keeps to by each alternate it is not of (the alternate's otherwise line). */
const otherwiseLines = (alternate: string | undefined, alts: Alternate[] = alternates()): string =>
  alts
    .filter((a) => a.name !== alternate && a.otherwise)
    .map((a) => `\n- ${a.otherwise}`)
    .join('')

/**
 * How the caption is worded for a standard picture and for a picture of an alternate: for the director
 * (decides in the same call: alternate undefined) or for a separate caption writer (already decided:
 * an alternate's name, or null for the standard path). The wording of each is the user's
 * (caption.standard, caption.alternate); a block that is empty says nothing. Begins with a line break
 * when it says something.
 */
const STANDARD_CAPTION_DEFAULT = ''
const ALTERNATE_CAPTION_DEFAULT = ''

function captionWordingLines(settings: Settings, alternate: string | null | undefined, rules?: RuleContext, alts: Alternate[] = alternates()): string {
  // worded as the picture pack in use is told it (its family's text and its own)
  const pack = picturePack(settings)
  const standard = (): string => standardCaption(rules, pack).trim()
  const marked = (): string => alternateCaption(rules, pack).trim()
  const line = (heading: string, text: string): string => (text ? `\n- ${heading}: ${text}` : '')
  if (alternate === null || !alts.length) return line('STANDARD PICTURE', standard())
  if (alternate) return line(`THIS PICTURE IS OF THE ALTERNATE "${alternate}"`, marked())
  const keys = alts.map((a) => `image.${a.name}`).join(' or ')
  return `${line(`WHEN NO ${keys} IS TRUE (the usual case), the caption is of a STANDARD PICTURE`, standard())}${line(`WHEN ${keys} IS TRUE`, marked())}`
}

function globalBlock(settings: Settings): string {
  const g = settings.openrouter.globalInstructions?.trim()
  return g ? `\n\n# User's global instructions (apply to every story)\n${g}` : ''
}

/** The owner's standing direction for the chat the turn is of (Chat.direction): after the rules for every story, since it is the more specific. */
function chatBlock(direction: string | undefined): string {
  const d = direction?.trim()
  return d ? `\n\n# User's direction for THIS chat (applies to every turn of it; where it differs from the instructions for every story, this wins)\n${d}` : ''
}

// settings: kept for the callers; the frame no longer depends on them
export const withFrame = (_settings: Settings, text: string): string => `${text}\n\n${contentFrame()}`

// ---------------------------------------------------------------- image caption rules

/**
 * The app's default for a picture model that reads plain sentences: short literal statements in a
 * fixed order, the important facts first and restated once at the end (in a long caption every
 * instruction is diluted, late details are ignored, and stray suggestive words steer the picture).
 * What a model family needs beyond this is written for its pack (rule isolation), not here.
 */
/**
 * Framing is decided by two things only: whose eyes the camera is (1PV / 3PV), and the focal point —
 * the action or object the moment is about — sitting in the centre third of the frame with enough
 * around it to be drawable. The character is framed however that requires; there is no default shot.
 */
const FRAMING = `FRAMING — decide it before writing, from two things only:
  a. Who is in the picture and where the camera stands (see WHO IS IN THE PICTURE below).
  b. The FOCAL POINT: the one action or object this moment is about (a hand offering a cup, fingers on a door handle, two people embracing, a letter being read). It sits in the CENTRE THIRD of the frame, never at an edge and never cropped.
  Choose the shot size and camera distance FOR THE FOCAL POINT, not for the character: close when the action is small (hands, a face, an object), wider when it involves whole bodies or the space. There is no default shot: do not fall back on a head-to-knee view of the character. The character may be cropped anywhere the action allows (only hands and forearms, a face and shoulders, a full figure); the action may not be cropped.
  Give the action everything needed to draw it: who or what acts, with which hand or body part, on what, and where both ends of it are in the frame. Name an object with its colour, size and what holds or touches it. Turn anything abstract ("she teases him", "tension rises", "she agrees") into the visible physical arrangement that shows it.
  When nothing in particular is happening (talk, a look, a reaction), the focal point is the character's face and expression together with what their body is doing where they are: what they lean on, hold or stand behind. Show enough of the place around them to tell where they are, with their body turned the way the place has it; only their face turns to the camera when they look at it. It is a moment in the place, not a portrait posed for the camera.`

const CAPTION_RULES_DEFAULT = `IMAGE PROMPT RULES (the image model follows short, literal statements; long flowing prose dilutes every instruction in it, and suggestive words weigh more than they should):
- FORMAT: one paragraph of 7 to 10 short declarative sentences, 80-140 words in total (with two figures up to 13 sentences and 190 words; with three or more up to 16 sentences and 230 words). One subject per sentence, about 18 words at most. Plain, literal, visual words only: no metaphor, no mood-writing, no backstory, nothing a camera could not see. No tag lists, no "masterpiece/8k/best quality", no sizes or aspect ratios, no editing language, no weighting syntax such as (word:1.2).
- ${FRAMING}
- ORDER — the model weighs the first sentences most, so always keep this order:
  1. Medium, shot size (the one FRAMING chose), and who is in the picture: each figure with their figure and build, and WHICH WAY THEY FACE THE CAMERA (see ORIENTATION). E.g. "Cinematic digital painting, close shot of a tall woman in her late twenties with a broad-shouldered, athletic build, leaning across a table." or "Cinematic digital painting, rear view of a tall woman ..., standing with her back to the camera." Never open with a verb.
  2. Clothing: every garment and accessory as worn right now, each with its specific colour (and material where it matters). E.g. "She wears a faded red cotton hoodie, dark blue jeans and scuffed white canvas sneakers." Never an uncoloured garment — the model invents a different colour each time.
  3. The focal action, placed: start with "In the centre of the frame, ..." and state who does what to what, with which hands, e.g. "In the centre of the frame, her right hand holds out a white ceramic cup toward the camera, steam rising from it." Add a second short sentence for the rest of the pose if needed.
  4. Head and hair AS THIS ANGLE SHOWS THEM (see ORIENTATION): facing the camera, the face: hair colour, length and style, eye colour, complexion, distinguishing marks, makeup; in profile, the side of the head: the hair seen from the side, the ear, the outline of forehead, nose, lips and chin, one eye; from behind, the back of the head: the hair from behind (how it falls down the back, the parting, any tie or clip), the nape, the shoulders.
  5. Expression and gaze, only as far as the angle shows them: facing the camera, the expression and where the eyes look; in profile, what the head is turned toward ("looking straight ahead to the left", "looking down at the letter"); from behind, where the head is turned or tilted ("her head tilted down", "her head turned slightly to the left") and nothing about eyes or expression.
  6. Setting: the place, and two or three concrete objects in it, placed around the focal point (behind, left, right). OTHER PEOPLE IN THE SCENE come first here, in a sentence of their own: when the scene or the staging has an audience, a crowd, guards, guests or passers-by in view, say so explicitly with a rough number, who they are, where in the frame they are and what they are doing ("Behind her, about fifty women in pale gowns sit in a wide curved row of chairs across the upper half of the frame, all watching her."). Furniture never implies people: empty-sounding chairs are drawn empty.
  7. Camera position, height and angle, in plain words ("seen from across the table at seated eye level").
  8. Light and palette: key light direction and colour, overall tones.
  With more than one figure this order is applied per figure: see MORE THAN ONE FIGURE.
- MORE THAN ONE FIGURE — the model swaps looks and actions between figures unless every statement is tied to exactly one of them:
  - PLACES: sentence 1 counts the figures and gives each a place in the frame and how much of them shows: "..., medium-wide shot of two people: on the left, a tall man in his thirties with ..., standing, seen from the knees up; on the right, a curvy woman in her late twenties with ..., seated on a stool". Places are frame positions (left, right, centre, foreground, background, in front of, behind) and stay fixed for the whole caption. Give the nearer or larger figure first.
  - TAGS: each figure gets one tag made of its place and one fixed visible trait ("the woman on the right in the red hoodie", "the man on the left in the grey sweater") and is called by that full tag EVERY time. Never a bare "he", "she", "they", "one", "the other", "his", "her" where two figures could be meant, and never a name.
  - ONE FIGURE AT A TIME: finish one figure before starting the next. Each figure's block is: its clothing; its posture and which way it faces; WHAT IT IS DOING; its head and hair; its expression and gaze. Never put two figures' looks or two figures' actions into one sentence.
  - EVERY FIGURE HAS ITS OWN ACTION SENTENCE: the tag is the grammatical subject of an active verb, and the sentence names the body part that acts and what it acts on: "The woman on the right in the red hoodie holds a white ceramic cup in both hands at chest height." A figure that only receives an action, or only watches, still gets one saying what its own body does meanwhile ("The man on the left in the grey sweater stands still with both arms at his sides, looking down at the cup."). Nothing a figure does may be left to be inferred from another figure's sentence.
  - BEING DONE TO: a figure something is done to says so in its own action sentence, in the passive, with the body part and who or what does it, followed by its reaction: "The woman on the right in the red hoodie is being tickled at both sides of her ribs by the two hands reaching in from below, and folds sideways laughing." This holds for a single figure too, when the hands of someone outside the picture act on them.
  - CONTACT between figures is stated once, in the focal sentence, from the side of the one who acts, with both tags and both body parts: "In the centre of the frame, the right hand of the man on the left in the grey sweater rests on the left shoulder of the woman on the right in the red hoodie." Never "they embrace", "they hold hands", "each other" or "one of them": say whose which arm is where on whom.
  - OBJECTS belong to one figure: say which tag holds, wears or touches each object, and with which hand.
  - The closing sentence restates, one clause per figure, each tag's place and action.
  - With four or more figures, fully describe at most three; the others get one short sentence each (place, one or two traits, what they do). A crowd is one sentence about the crowd as a whole.
- EMPHASIS comes from position and repetition, never from piling up adjectives: whatever must not be missed goes into sentences 1-3, and the closing sentence restates the focal action and that it is in the centre of the frame.
- ORIENTATION: the model turns every figure toward the camera unless told otherwise, so state each figure's facing explicitly, in sentence 1 and again in the closing sentence whenever it is not toward the camera. Use plain camera words: "facing the camera", "in three-quarter view, turned toward the left of the frame", "in side profile, facing the left edge of the frame, her left side toward the camera", "seen from behind, her back to the camera, the back of her head toward the camera". A figure seen from behind or in profile gets no eye colour, gaze into the camera or facial expression: describe the parts the camera actually sees.
- BODY PROPORTIONS belong in sentence 1, using the description's exact size words (petite / average / athletic / heavyset, slim / broad, tall / short). The model defaults to one average, slim build when proportions come late or in passing. Never add words that contradict the description (slender, petite, compact, slight) unless it says so.
- The model knows nobody's name and has no memory. Never use names. Describe every visible person every time.
- State only what is there. Never write what is absent or must not appear ("no nudity", "not naked", "without a jacket"): the model draws the nouns it reads, negated or not.
- IN THE MOUTH: when something is in a figure's mouth, say it plainly and whole: "an orange popsicle is inside her mouth, her lips closed around it", and say who or what holds it. No fractions or measurements of how much is inside, and never "at", "near" or "against" her lips for something that is in the mouth.
- A single frozen moment. Any visible text (signs, screens) is given verbatim in double quotes.`

// ---------- wording that can be rewritten without a code change (see rules.ts) ----------
// The constants above are the defaults. None of them has an "@when" line (rules.ts). The rules for more than one figure
// were tried under "@when several-figures" (T-0027): on a picture of one figure that took 3,100 characters out of the
// caption writer's instructions, and the body proportions then stood in the caption's first sentence in 6 of 12 captions
// where they had in 12 of 12: that section's examples carry the first-sentence rule. So it stays for every picture until
// the wording around it is changed by whoever sees the pictures. The lab's orchestrator edits the wording in effect: it is the
// one that sees what pictures the wording produces.

const captionBase = defineRule(
  'caption.rules',
  'The rules every image caption is written by: format, order of the sentences, framing, more than one figure, orientation, what to state and what never to write. Used for scene images and for character, thumbnail and persona images.',
  CAPTION_RULES_DEFAULT,
  { select: true, checks: true, steps: ['caption'] }
)
const captionExtra = defineRule(
  'caption.extra',
  'Further caption rules, added after caption.rules as bullet lines (start each with "- "). The place for an addition: caption.rules itself then stays as shipped.',
  '',
  { select: true, checks: true, steps: ['caption'] }
)
const standardCaption = defineRule(
  'caption.standard',
  'How a caption is worded when the picture is of no alternate (the standard path): what is stated and which words are avoided.',
  STANDARD_CAPTION_DEFAULT,
  { select: true, checks: true, steps: ['caption'] }
)
const alternateCaption = defineRule(
  'caption.alternate',
  'How a caption is worded when the picture is of an alternate. With several alternates, @when <name> lines tell them apart.',
  ALTERNATE_CAPTION_DEFAULT,
  { select: true, checks: true, steps: ['caption'] }
)
/**
 * The fields of a direction that an "@expect" line of director.extra can name, with their values
 * (rules.ts). What a direction has of them: directionFields.
 */
const FIXED_FIELDS: Record<string, readonly string[]> = {
  view: ['front', 'side', 'back'],
  aspect: ['portrait', 'landscape', 'square'],
  shots: ['take', 'cuts']
}
/** The fields as they are now: the fixed ones, one per alternate and its video (true, false), and the kinds of shot there are (tags of the ruleset library, which the lab writes). */
function directionFieldsNow(): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = { view: FIXED_FIELDS.view, aspect: FIXED_FIELDS.aspect }
  for (const a of alternates()) {
    out[a.name] = ['true', 'false']
    out[videoKey(a.name)] = ['true', 'false']
  }
  return { ...out, shots: FIXED_FIELDS.shots, shot: shots.cards().map((c) => c.id) }
}
export const DIRECTION_FIELDS: Record<string, readonly string[]> = new Proxy({} as Record<string, readonly string[]>, {
  get: (_, name) => (typeof name === 'string' ? directionFieldsNow()[name] : undefined),
  has: (_, name) => typeof name === 'string' && name in directionFieldsNow(),
  ownKeys: () => Object.keys(directionFieldsNow()),
  getOwnPropertyDescriptor: (_, name) => (typeof name === 'string' && name in directionFieldsNow() ? { value: directionFieldsNow()[name], enumerable: true, configurable: true } : undefined)
})

/** A direction's fields as @expect lines read them; a field the direction does not have (an alternate's video and shots without a video) is left out. */
export const directionFields = (image: DirectorOutput['image']): Record<string, string | undefined> => {
  const out: Record<string, string | undefined> = { view: image.view, aspect: image.aspect }
  for (const a of alternates()) {
    out[a.name] = String(image.alternate === a.name)
    out[videoKey(a.name)] = image.opening ? String(image.videoAlternate === a.name) : undefined
  }
  return { ...out, shots: image.shots, shot: image.shot }
}

/** The picture as a direction stages it, in words: where the quoted words of an "@expect" line of director.extra are looked for. */
export const directionWords = (image: DirectorOutput['image']): string =>
  [...(image.figures ?? []).flatMap((f) => [f.who, f.place, f.doing]), image.brief, image.prompt].filter(Boolean).join('\n')

const directorExtra = defineRule(
  'director.extra',
  'Further rules for the director, added at the end of its instructions as bullet lines. The director decides whether a turn gets a picture, its aspect, its alternate (when the library has alternates), view, who is in frame and the staging, and writes the shot brief the caption is made from. A rule line can be held to: an "@expect" line directly under it names what a direction that follows it has, as alternatives separated by commas: a field with its value (view=side, aspect=landscape, <alternate>=true, video_<alternate>=true, shots=take) or words in double quotes that stand in the staging or the shot brief. A direction that meets none of them is directed once more, shown the rule (kept with the turn under image.rules.director.expected). Only where the rule applies: under a "@when" line, only on turns its condition holds for once the director has judged its tags; never on a turn whose shot the owner directed themselves.',
  '',
  { select: true, checks: true, fields: DIRECTION_FIELDS, steps: ['direction'] }
)
/**
 * The director's sheets (rule isolation, docs/rule-isolation.md): what the picture model and the video
 * model in force can use and show, kept per model in its pack (generator blocks: shared/packs.ts
 * PACK_BLOCKS) and told to the director for the model that makes the turn's picture and, on a turn sent
 * with video or a video directed from a picture, its video. Empty until written for a model.
 */
const directorPicture = defineRule(
  'director.picture',
  "The director's sheet of the picture model in force: how dense a visual description it can use, what it can and cannot show, written for one picture model (its pack) and told to the director on every turn whose picture that model makes. Bullet lines. Selected per turn and checked like director.extra (@when, @expect).",
  '',
  { select: true, checks: true, fields: DIRECTION_FIELDS, steps: ['direction'] }
)
const directorVideo = defineRule(
  'director.video',
  "The director's sheet of the video model in force: what it can and cannot show in motion, how much can happen in one clip, written for one video model (its pack) and told to the director on a turn sent with video and when a video is directed from a picture. Bullet lines. Selected per turn and checked like director.extra (@when, @expect).",
  '',
  { select: true, checks: true, fields: DIRECTION_FIELDS, steps: ['direction'] }
)

/** A director's sheet as it is told: one fixed line naming whose it is, then the pack's text. Nothing when the pack has none. */
const sheetBlock = (whose: 'picture' | 'video', text: string): string =>
  text.trim() ? `\n- THE ${whose === 'picture' ? 'PICTURE' : 'VIDEO'} MODEL IN USE, FOR YOUR DIRECTION: what follows is written for the model that makes this turn's ${whose}; direct what it can show.\n${text.trim()}` : ''

/** Not part of any block: it stands after the caption rules whatever they are rewritten to. */
const CAPTION_FLOOR = '- Every person in the picture is an adult and is described as one. A real, identifiable person is never depicted.'

/**
 * The caption rules in effect. rules: what is known of the turn (rules.ts): the lines of the blocks
 * that are marked as being for other turns are then left out. The floor is not a block and is never
 * left out.
 */
function captionRules(rules?: RuleContext, pack?: string): string {
  const extra = captionExtra(rules, pack).trim()
  return `${captionBase(rules, pack).trim()}${extra ? `\n${extra}` : ''}${captionKindBlock(rules?.tags, pack)}\n${CAPTION_FLOOR}`
}

/**
 * The picture pack whose model makes the pictures under these settings (server/packs.ts ofPicture: the
 * pack of the picture workflow in force). The caption blocks are told as that pack's model is told them
 * (its family's text and its own, rules.ts wordingFor), and so is the caption part of a ruleset.
 */
const picturePack = (settings: Settings): string | undefined => packs.ofPicture(settings)?.id

/**
 * How the fixed opening of a caption prompt names the model the caption is for. The app knows no
 * model, so it names the family the pack of the picture workflow carries, as the owner or the lab
 * wrote it (a caption writer knows how the well-known families are prompted), or no model at all when
 * the pack names none.
 */
const captionModel = (settings: Settings): string => {
  const family = packs.ofPicture(settings)?.family?.trim()
  return family ? `the image model (${family})` : 'the image model'
}

/**
 * The caption part of the rulesets open for a turn with these tags, after the caption blocks (slice 3
 * of styles), as worded for the picture pack where a ruleset words it so, with one fixed line that names
 * the kind when a ruleset contributed. Nothing when none did, or when no tag of the turn is known.
 */
function captionKindBlock(tags: string[] | undefined, pack?: string): string {
  if (!tags?.length) return ''
  const kind = rulesets.stack(tags, 'caption', '', pack)
  if (!kind.text) return ''
  const named = [...new Set(kind.from.flat())]
  return `\n${named.length ? `- THE KIND OF PICTURE THIS IS: ${tagsLine(rulesets.library(), named)}. What follows is for a picture of this kind; where it differs from the rules above, it is what counts.\n` : ''}${kind.text}`
}

/**
 * The director part of the rulesets open for the chat's always-on tags, after director.extra (slice 3 of
 * styles), with one fixed line that names the kind. Nothing when no ruleset has one.
 */
function directorKindBlock(tags: string[] | undefined): string {
  if (!tags?.length) return ''
  const kind = rulesets.stack(tags, 'director')
  if (!kind.text) return ''
  const named = [...new Set(kind.from.flat())]
  return `\n${named.length ? `- THE KIND OF STORY THIS IS, FOR YOUR DIRECTION: ${tagsLine(rulesets.library(), named)}. What follows is for directing a story of this kind; where it differs from the rules above, it is what counts.\n` : ''}${kind.text}`
}

const extraBlock = (text: string): string => (text.trim() ? `\n${text.trim()}` : '')

/**
 * 1PV / 2PV / 3PV are the app's words, for the user and for the language model. The image model does not
 * understand viewpoint terms, so they never reach a caption: each mode is spelled out as who is in the
 * picture, what of them is visible, and where the camera stands.
 */
const NO_VIEWPOINT_WORDS =
  'The image model does not understand viewpoint terms. The caption never contains "first-person", "second-person", "third-person", "POV", "point of view", "viewer", "the user" or "observer": it only describes, literally, the figures and parts that are in the picture and where the camera is.'

/**
 * What a caption needs to draw the user's character the same way every time: the identity wording of
 * their reference image, and the clothing of their in-role picture for this character. `settings` holds
 * the persona in effect with this character (see storySettings in the pipeline).
 */
function userAnchors(char: Character, user: string, settings: Settings, figure: boolean): string {
  const anchor = settings.persona.referencePrompt?.trim()
  const role = char.personaScene?.prompt?.trim()
  const lines: string[] = []
  if (anchor && figure)
    lines.push(`  - ${user}'S IDENTITY ANCHOR — this caption rendered ${user}'s reference image:
"""
${anchor}
"""
  Whenever ${user} is a figure in the picture, describe their figure, build, face, hair and complexion with this anchor's own identifying words (the same adjectives and nouns), their proportions in sentence 1. Never copy its base-layer underwear, studio backdrop, pose, lighting or medium.`)
  if (role)
    lines.push(`  - ${user} IN THIS STORY — this caption rendered ${user} in the role they play here:
"""
${role}
"""
  ${figure ? `${user} wears` : `Whatever shows of ${user} (a sleeve, a cuff, a trouser leg) comes from`} the garments it names, in the same colours, until the story changes what ${user} wears (then follow the story and the scene description). Ignore its pose, setting, light and medium.`)
  return lines.length ? `\n${lines.join('\n')}` : ''
}

function povRules(pov: Pov, user: string, settings: Settings, char: Character): string {
  const look = settings.persona.appearance?.trim()
  if (pov === 'first')
    return `WHO IS IN THE PICTURE — THE CHARACTER ONLY, as ${user} sees them. ${NO_VIEWPOINT_WORDS}
  - ${user} IS THE CAMERA, NOT A PERSON IN THE PICTURE. Never count, describe or tag ${user} as a figure: not "two people" when the second one is ${user}, not "a man and a woman" when one of them is ${user}, no sentence about ${user}'s face, head, hair, build, posture or outfit, and no figure standing or sitting where ${user} is. This holds even when the story text, the brief or the staging describes ${user} doing something: whatever involves ${user} is written as aimed at the camera, or as done by or to a hand that reaches in from the bottom edge. The MORE THAN ONE FIGURE rules apply only among the story's characters.
  - The figures in the picture are the story's characters, never ${user}. Sentence 1 names the shot and the character as the single subject (or says how many characters there are). Frame them as the focal point requires.
  - The camera stands where ${user}'s eyes are. Say that as a plain camera position and height, e.g. "seen from the opposite seat at the table, at seated eye level" or "seen from above, looking down at the sofa".
  - ${user} is not a figure: no face, no head, no second person standing in the picture. What may appear is whatever part of ${user}'s own body their eyes would see in this moment, whenever the action involves it or they look down along themselves. There is no list of allowed parts: hands and forearms most often, but equally legs, lap, feet, chest, stomach or any other part of the body the moment involves, whatever part it is, named plainly and literally. Describe each such part as an object entering the picture, with its own features: "a man's right hand in a grey wool sleeve reaches in from the bottom edge of the frame and takes the cup". ${
    look
      ? `Take those features (whose hand it is, complexion, sleeve and its colour) from ${user}'s appearance: ${look}`
      : `Keep those features the same every time (whose hand it is, a sleeve of one fixed colour).`
  }
  - These parts enter from the bottom edge and meet the action in the centre of the frame; they never sit at an edge on their own.
  - When ${user} touches or does something to a character, BOTH sides are written: one sentence per arm for the hands ("A man's right forearm in a grey sleeve rises from the bottom edge of the frame, its hand pressing fingertips into the left side of her ribs."), each saying where the arm enters and exactly where on the character its hand lands; and the character's own action sentence says what is being done to them and how they react ("She is being tickled at both sides of her ribs by the two hands and folds sideways, laughing."). The arms are seen from their owner's own eyes: forearms pointing away from the camera, hands furthest from it, each forearm cut off by the bottom edge of the frame. The same goes for any other part of ${user} in view (their legs, lap, knees, feet or chest as they look down at themselves): one sentence for the part, saying it stretches away from the bottom edge of the frame and is cut off by it, and what it does or what is done to it ("A man's own legs in dark jeans stretch from the bottom edge of the frame toward the centre; her head rests on the thighs.").
  - Something done to ${user} is aimed at the camera and lands in the centre of the frame. A character who looks at ${user} "looks straight into the camera".
  - The camera looks at the focal point: tilted down to hands or a table, up to a standing figure. It is not locked on the character's face.${userAnchors(char, user, settings, false)}`
  // 2PV: the camera stands beside the two and frames the character alone, from the side. The user is beyond
  // an edge of the frame; the part of them the action touches comes in from that edge, and no more of them
  if (pov === 'second')
    return `WHO IS IN THE PICTURE — THE CHARACTER ONLY, close and seen from the side, turned toward ${user}, who is beyond an edge of the frame. ${NO_VIEWPOINT_WORDS}
  - ${user} IS JUST OUTSIDE THE FRAME, NOT A PERSON IN THE PICTURE. Never count, describe or tag ${user} as a figure: not "two people" when the second one is ${user}, not "a man and a woman" when one of them is ${user}, no sentence about ${user}'s face, head, hair, build or posture, and no figure standing or sitting where ${user} is. This holds even when the story text, the brief or the staging describes ${user} doing something: whatever involves ${user} is written as aimed at the edge of the frame they are beyond, or as done by or to the one part of them that the action touches. The MORE THAN ONE FIGURE rules apply only among the story's characters.
  - The figures in the picture are the story's characters, never ${user}. Sentence 1 names the shot and the character as the single subject (or says how many characters there are). THE CHARACTER FILLS MOST OF THE FRAME: a close shot of their head and shoulders, or a medium close shot from the chest or waist up when the action needs their arms or hands; wider only when the action cannot be shown otherwise. The clothing sentence names the garments inside that crop and no others: a garment the crop cuts off is not in the picture, and naming it pulls the camera back.
  - THE CAMERA STANDS TO THE SIDE, close to the character, at right angles to the line between the character and ${user}. So ${user} is beyond the LEFT or the RIGHT edge of the frame: choose the edge, say it, and keep it for the whole caption. A character who is turned toward ${user} (speaking to them, listening, looking at them, touching them) is "in side profile, facing the left edge of the frame" (or the right); a three-quarter view turned toward that edge only when a profile would hide what the moment is about. Say the camera position in plain words: "seen from the side at her eye level, from close by".
  - NOBODY LOOKS INTO THE CAMERA. A character who looks at ${user} "looks toward the left edge of the frame" (or the right; up or down toward it when ${user} stands over them or is below them). Something a character does to or toward ${user} is aimed at that edge.
  - WHAT SHOWS OF ${user}: nothing, unless the action touches them. Then only the part of their body it touches is in the picture, and only as much of it as the action needs: the stomach the character's arms are around, the shoulder a head rests on, the hand that is held, the lap that is sat in. There is no list of allowed parts: whatever part the action touches, whatever part it is, named plainly and literally. Never their face or their head, and never enough of them to read as a person standing in the picture: the edges of the frame cut the part off.
  - Describe such a part as an object at the edge of the picture, with its own features, where it comes into the frame and where the frame cuts it off: "A man's stomach and chest in a grey wool sweater fill the left edge of the frame, seen from the side, cut off above the chest by the top edge and below the hips by the bottom edge." ${
    look
      ? `Take those features (whose body it is, complexion, the garment and its colour) from ${user}'s appearance: ${look}`
      : `Keep those features the same every time (whose body it is, a garment of one fixed colour).`
  }
  - The part comes in from the edge ${user} is beyond and meets the action in the centre of the frame. It takes a third of the frame's width at most; the character has the rest. A part that lies under the character (a lap under a resting head) comes in from that edge along the bottom of the frame.
  - When a character touches ${user} or ${user} touches a character, BOTH sides are written: one sentence for the part, saying where it comes into the frame and exactly where it meets the character ("A man's right hand in a grey sleeve comes in from the left edge of the frame and rests against her right cheek."); and the character's own action sentence says what they do to it or what is done to them, and how they react ("Both her arms are wrapped around the stomach and her left cheek is pressed against the grey wool, her eyes closed.").
  - When something that ${user} holds, or that is part of ${user}, is in a character's mouth, the picture is laid out ACROSS the frame, and the caption must place it exactly so: what shows of ${user} is a tall strip along their edge of the frame, no more than a third of its width, seen from the side and cut off below the head; the character has the rest of the frame, in side profile facing that strip, with their HEAD IN THE CENTRE of the frame right in front of it, at the height where the thing is, and their body behind and below their head toward the other edge; the thing lies sideways between the strip and the lips.
  - When ${user} is not present in the moment, the picture is of the figures who are, framed as the moment needs.${userAnchors(char, user, settings, false)}`
  return `WHO IS IN THE PICTURE — THE CHARACTER AND ${user} TOGETHER, seen from outside. ${NO_VIEWPOINT_WORDS}
  - Whenever ${user} is with the character, the caption explicitly describes two figures (more, if other characters are present) and what they are doing to each other.
  - Sentence 1 gives the shot and the number of figures, each with their figure: "..., medium-wide shot of two people: a curvy woman in her late twenties with ... and a tall man in his thirties with ...".
  - Each figure then gets its own clothing sentence (every garment with its colour) and its own face-and-hair sentence. ${user} is described ${
    look ? `as: ${look}` : 'as one consistent figure: the same build, hair and clothing colours every time'
  }
  - Tell the figures apart by a fixed visible trait every time they are mentioned ("the woman in the red hoodie", "the man in the grey sweater"), never by a name or a bare "he" / "she".
  - The focal action sentence names both figures and the contact between them: whose which hand is where on the other, which way each faces, and how they are placed (left and right, in front and behind, standing, sitting, lying).
  - When something that one figure holds, or that is part of one figure, is in another figure's mouth, the picture is a side view laid out ACROSS the frame, and the caption must place it exactly so: the first figure is a tall strip along one edge of the frame, no more than a third of its width, in side profile facing inward; the second figure has the rest of the frame, in side profile facing the first, with their HEAD IN THE CENTRE of the frame right in front of the first figure's body, at the height where the thing is (level with the first figure's face when both stand or sit), and their body behind and below their head toward the other edge; the thing lies sideways between the first figure's body and the lips. Sentence 1 says it in these terms: "along the left edge of the frame, …, standing in side profile facing right; filling the centre and right of the frame, …, standing in side profile facing left, her head in the centre of the frame at the height of his face". Never "on the right" for the second figure: that moves their head away from the first.
  - The camera stands to the side of the interaction, where nothing blocks it. The interaction sits between the figures in the centre of the frame, and every figure taking part is inside the frame at least as far as the action needs.
  - When ${user} is not present in the moment, describe only the figures who are.${userAnchors(char, user, settings, true)}`
}

function identityRules(char: Character): string {
  const anchor = char.referencePrompt?.trim()
  if (!anchor) return ''
  return `IDENTITY ANCHOR — this caption rendered the character's reference image:
"""
${anchor}
"""
Whenever the character appears, describe their figure and body proportions, face, eyes, hair, complexion, makeup and build with this anchor's own identifying words (the same adjectives and nouns, proportions in sentence 1), fitted into the short sentences and the order above, and open the caption with the same medium. Use only the words for what the shot's angle shows: in profile, the profile features and the hair from the side; from behind, the hair and figure, never the eyes, face or makeup. Keep its identifying words; leave out its filler. Where the wording rules for this picture forbid a word of the anchor, use what they say instead. The anchor shows a neutral base layer or a default outfit — never copy its clothing, studio backdrop, pose or lighting. Clothing and state come only from the CURRENT APPEARANCE.`
}

/** How a caption treats the main character when they are only one of the crowd. */
const backgroundRule = (name: string): string =>
  `WHEN ${name} IS ONLY A BACKGROUND FIGURE: they are not a subject. Sentences 1-5 and the closing sentence are about the shot's real subject and focal point and never mention ${name}. ${name} gets ONE short sentence in the setting part, as one of the people there: where among them they stand, and two or three traits that pick them out at that distance (hair colour and style, the main garments with their colours). State that they are the same size and at the same distance as the people around them. No face detail, expression, gaze, body proportions or identity-anchor wording for them, and nothing that sets them apart from the crowd (not in the centre, not in sharper focus, not lit differently, not facing the camera unless the others do).`

/** The reference views the director may pick from: front always, back and side once they exist. */
export function availableViews(char: Character): ReferenceView[] {
  if (!char.reference) return ['front']
  return ['front', ...TURNAROUND_VIEWS.filter((v) => char.views?.[v]?.file)]
}

/**
 * The facing the director picks for the character. It always steers the caption and the negative
 * prompt; with image-to-image on, it also picks which reference image the render is built on.
 */
function viewLine(char: Character, settings: Settings, pov: Pov, user: string): string {
  const what: Record<ReferenceView, string> = {
    front: '"front" — the camera sees their face: facing the camera, three-quarter view, looking over a shoulder at it, or any shot where the face matters',
    side: '"side" — the camera sees them in side profile: walking past, standing or sitting side-on, facing someone across the frame, leaning in for a kiss from the side',
    back: '"back" — the camera sees their back and the back of their head: walking away, facing a window or a mirror, bending over, being followed'
  }
  const views = availableViews(char)
  const i2i = referencesOn(settings) && views.length > 1
  return `- image.view: which way ${char.name} faces the camera in this shot: ${(['front', 'side', 'back'] as const).map((v) => what[v]).join('; ')}. Choose it from the moment's staging, not by habit: the image model turns everyone toward the camera unless told otherwise. When ${char.name} is not in the shot, it is the facing of the figure the shot is about ("front" when there is none).${
    pov === 'second'
      ? ` In this story's pictures the camera stands to the side of ${char.name} and ${user} (see WHO IS IN THE PICTURE): whenever ${char.name} is turned toward ${user} — speaking to them, listening, looking at them, touching them — image.view is "side". It is "back" when ${char.name} has their back to the camera, and "front" only when the moment has ${char.name} turned away from ${user} and toward where the camera stands; even then their eyes are not on the camera.`
      : ''
  }${
    i2i
      ? ` The render is also built on ${char.name}'s matching reference image (a matching angle keeps their figure and hair right)${views.length < 3 ? `; only ${views.map((v) => `"${v}"`).join(' and ')} exist yet, the front one stands in for the rest` : ''}.`
      : ''
  }${separateCaptionOf(settings) ? '' : ` Write the caption to match it (see ORIENTATION).`}`
}

const separateCaptionOf = (settings: Settings): boolean => !!settings.openrouter.imagePromptModel?.trim()

/** What the director is told of a turn that was sent as text: no picture now, and its prompt all the same, so that one can be made of it later. */
const NO_PICTURE_LINE = 'Set image.generate to false; still write image.prompt (the user may render it manually).'

// ---------------------------------------------------------------- director

export const DIRECTOR_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['analysis', 'beat', 'guidance', 'scene', 'world', 'scene_changed', 'look', 'look_changed', 'outfit', 'memory', 'user_role', 'cast', 'image'],
  properties: {
    world: { type: 'string', description: 'One sentence that fixes the era and the kind of world for every picture of the story.' },
    analysis: { type: 'string', description: 'What the user just did/said and what it means for the story. 1-3 sentences.' },
    beat: { type: 'string', description: 'What the next reply should accomplish.' },
    guidance: { type: 'string', description: 'Direction for the writer: intent, emotion, subtext, tone, pacing.' },
    scene: {
      type: 'object',
      additionalProperties: false,
      required: ['location', 'time', 'present', 'mood', 'description', 'setting'],
      properties: {
        location: { type: 'string' },
        time: { type: 'string' },
        present: { type: 'string' },
        mood: { type: 'string' },
        description: { type: 'string' },
        setting: { type: 'string', description: 'The place itself: its permanent, visible facts. The same words for as long as the location is the same.' }
      }
    },
    scene_changed: { type: 'boolean' },
    look: { type: 'string', description: "How the character differs from their card's description after the reply; empty if not at all." },
    look_changed: { type: 'boolean' },
    outfit: {
      type: 'object',
      additionalProperties: false,
      required: [...WEAR_PARTS],
      description: 'What is worn after the reply, part of the body by part: each item with its colour, [] for a part that is bare.',
      properties: Object.fromEntries(WEAR_PARTS.map((part) => [part, { type: 'array', items: { type: 'string' } }]))
    },
    memory: { type: 'array', items: { type: 'string' } },
    user_role: { type: 'string', description: "The role, title or other name the story uses for the user's own character; empty if none." },
    cast: {
      type: 'array',
      description: 'Other characters that are new or changed this turn; [] when there are none.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'was', 'appearance', 'personality', 'outfit'],
        properties: {
          name: { type: 'string' },
          was: { type: 'string', description: 'The name this entry was listed under before, if it is being renamed; else empty.' },
          appearance: { type: 'string' },
          personality: { type: 'string' },
          outfit: { type: 'string' }
        }
      }
    },
    image: {
      type: 'object',
      additionalProperties: false,
      required: ['generate', 'aspect', 'view', 'character', 'cast', 'user', 'loras', 'figures', 'prompt'],
      properties: {
        generate: { type: 'boolean' },
        character: {
          type: 'string',
          enum: ['subject', 'background', 'absent'],
          description: "The card's character in the picture: a subject of the shot, one figure among a crowd, or not in it."
        },
        cast: { type: 'array', items: { type: 'string' }, description: 'Names of the other characters visible in the picture.' },
        figures: {
          type: 'array',
          description: 'The staging: one entry per visible figure, with its own place in the frame and its own action.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['who', 'place', 'doing'],
            properties: { who: { type: 'string' }, place: { type: 'string' }, doing: { type: 'string' } }
          }
        },
        user: { type: 'boolean', description: "True only if the user's character is a visible figure in the picture." },
        view: { type: 'string', enum: ['front', 'side', 'back'], description: 'The reference view that matches which way the character faces the camera.' },
        aspect: { type: 'string', enum: ['portrait', 'landscape', 'square'] },
        loras: { type: 'array', items: { type: 'string' }, description: 'Ids of the optional image add-ons whose condition is true of this picture; [] when none.' },
        prompt: { type: 'string' }
      }
    }
  }
} as const

/**
 * The director's schema for a turn: one sent with video has the three keys of the video under image
 * as well. A video in one part has its account in "motion"; one made in several parts has "beats"
 * in its place, one entry per part. tags: the director is asked which kinds of moment the turn is
 * (tagChoiceLine), and answers under image.tags. firstLast: the video runs from the picture to a
 * second one, which the director directs under image.last; such a video is one part and one take.
 */
const CAMERA_PROPERTY = { type: 'string', description: `What the camera itself does during the video: "${CAMERA_STILL}", or one short sentence for its one move.` } as const

/** shots: the ids of the cards the director chooses from (none: it is asked for no shot). */
export function directorSchema(video: boolean, parts = 1, tags = false, firstLast = false, shots: string[] = [], alts: Alternate[] = alternates()): object {
  const image = DIRECTOR_SCHEMA.properties.image
  // an alternate's key stands where the picture's aspect and view are decided (alternates.ts)
  const marks = (what: string): Record<string, { type: 'boolean'; description: string }> =>
    Object.fromEntries(alts.map((a) => [a.name, { type: 'boolean', description: `True only if the alternate "${a.name}" holds of ${what} (see image.${a.name}).` }]))
  const after = <T extends object>(o: T, key: string, more: object): T => Object.fromEntries(Object.entries(o).flatMap(([k, v]) => (k === key ? [[k, v], ...Object.entries(more)] : [[k, v]]))) as T
  const required = (list: readonly string[], key: string, more: string[]): string[] => list.flatMap((k) => (k === key ? [k, ...more] : [k]))
  const names = alts.map((a) => a.name)
  const imageRequired = required(image.required, 'aspect', names)
  const imageProperties = after(image.properties, 'view', marks('the picture'))
  if (!video && !tags) return alts.length ? { ...DIRECTOR_SCHEMA, properties: { ...DIRECTOR_SCHEMA.properties, image: { ...image, required: imageRequired, properties: imageProperties } } } : DIRECTOR_SCHEMA
  const account = firstLast
    ? {
        motion: { type: 'string', description: 'What happens from the first picture to the last, in order.' },
        last: {
          type: 'object',
          additionalProperties: false,
          required: ['figures', 'view', ...names, 'prompt'],
          description: 'The second picture: the instant the video ends on.',
          properties: { figures: image.properties.figures, view: image.properties.view, ...marks('the second picture'), prompt: { type: 'string' } }
        }
      }
    : parts > 1
      ? { beats: { type: 'array', items: { type: 'string' }, description: `What happens in each part of the video, in order: exactly ${parts} entries.` } }
      : {
          motion: { type: 'string', description: "What happens from the picture's instant to the end of the reply, in order." },
          shots: { type: 'string', enum: ['take', 'cuts'], description: 'How the video is filmed: one continuous take, or a rapid sequence of shots with hard cuts.' }
        }
  // the shot and what the camera does are decided before the staging, which follows from them: their keys come first
  const forCamera = video && !firstLast ? { ...(shots.length ? { shot: { type: 'string', enum: shots, description: 'The kind of moment the video is filmed as.' } } : {}), camera: CAMERA_PROPERTY } : {}
  const forVideo = video
    ? {
        outfit: { type: 'array', items: { type: 'string' }, description: "Each item the character wears at the picture's instant, with its colour." },
        ...account,
        ...Object.fromEntries(alts.map((a) => [videoKey(a.name), { type: 'boolean', description: `True only if the alternate "${a.name}" holds of the video (see image.${videoKey(a.name)}).` }]))
      }
    : {}
  const forTags = tags ? { tags: { type: 'array', items: { type: 'string' }, description: 'Ids of the kinds of moment whose condition is true of this turn; [] when none.' } } : {}
  return {
    ...DIRECTOR_SCHEMA,
    properties: {
      ...DIRECTOR_SCHEMA.properties,
      image: {
        ...image,
        required: [...Object.keys(forCamera), ...imageRequired, ...Object.keys(forVideo), ...Object.keys(forTags)],
        properties: { ...forCamera, ...imageProperties, ...forVideo, ...forTags }
      }
    }
  }
}

/** "5", "2.5": a length in seconds as it is said in an instruction. */
const secondsText = (seconds: number): string => String(Number(seconds.toFixed(1)))

/**
 * How much a video of so many seconds holds. Every step that shapes a video (the writer of the reply,
 * the director's account, the motion prompt, the spoken line) is told the length in seconds, and a
 * number of seconds alone changed nothing: a video of ten seconds was written like one of five, with
 * the same two or three movements, and stood still for its second half (2026-12-08). So the length is
 * said as what fills it: how many beats, by the pace of the moment, and how many words can be spoken.
 * The counts are those of film, not of a video model, and the wording blocks (video.rules, the
 * rulesets) keep the shape of the prompt: this only says how much goes into it.
 */
export function videoPace(seconds: number): { slow: string; steady: string; fast: string; words: number; text: string } {
  const s = Math.max(1, seconds)
  const range = (lo: number, hi: number): string => (hi > lo ? `${lo} to ${hi}` : String(lo))
  const n = (per: number): number => Math.max(1, Math.round(s / per))
  const slow = range(n(5), n(3.3))
  const steady = range(n(3.3), Math.max(n(3.3), n(2)))
  const fast = range(n(2), Math.max(n(2), n(1.1)))
  return {
    slow,
    steady,
    fast,
    // about two words a second, when the whole video is speech
    words: Math.max(4, Math.round((s * 2) / 5) * 5),
    text: `A beat is one movement of the body or the hands with a result that can be seen; a change of expression, a blink, a nod or a look goes with a beat and is not one by itself. How many beats fill about ${secondsText(seconds)} seconds goes by the pace of the moment: FAST (a fight, a chase, a struggle, anything urgent or violent) is ${fast} beats, one straight after the other with no pause between them; STEADY (ordinary movement, work of the hands, people who move while they talk) is ${steady} beats; SLOW (a quiet, tender or tense moment that is held) is ${slow} unhurried movements, each given its time`
  }
}

/** How the account of what happens in a video is to be sized (image.motion, a directed video's motion): a sentence a beat, as many as the length holds at the moment's pace. */
const motionSize = (seconds: number): string =>
  `HOW MUCH HAPPENS: the video is about ${secondsText(seconds)} seconds long and the account fills all of it, one plain sentence per beat. ${videoPace(seconds).text}. An account with fewer beats than that leaves the video standing still for the rest of its time. When the reply has fewer separate actions than the pace asks, give an action its natural stages as beats of their own (the reach, the doing, the follow-through, the reaction to it) rather than repeating one or inventing an event. Time still left is filled with BUSINESS: the ordinary things the place and their situation have a character do with their hands and body while they listen, react or speak (a cashier scanning or bagging an item, wiping a counter, straightening what is on a shelf, shouldering a bag, sitting down on what is there, crossing to something nearby). Business is not an event: it changes nothing in the story, brings no one in and takes no one to another place. A reply that has them hold still gets none`

/** What one part of a video in several parts holds: one step for a short part, a stretch of beats for a long one. */
const partSize = (seconds: number): string =>
  seconds < 8
    ? `Each part is ONE step of the action, a movement that takes about ${secondsText(seconds)} seconds and has a clear end.`
    : `Each part is ONE STRETCH of the action that takes about ${secondsText(seconds)} seconds and has a clear end, told as one plain sentence per beat. ${videoPace(seconds).text}.`

/**
 * How the director is told to choose between one take and cuts (VideoShots). The same words on a turn
 * sent with video (image.shots) and when a video is directed from the picture (videoDirectionMessages).
 * In doubt it is one take: a cut shows people from a side the picture does not, where their look can
 * drift, and every video made before this choice existed was one take.
 */
const shotsRule = (key: string): string =>
  `- ${key}: how the video is filmed. "take": ONE CONTINUOUS TAKE from where the picture's camera stands, the camera moving at most as one camera would. Right for a conversation, a quiet or intimate moment, and any single action whose force is in seeing it whole. "cuts": A RAPID SEQUENCE OF TWO TO FOUR SHOTS with hard cuts between them, each from its own angle, the first of them the picture itself. Right for fast action with several beats (a fight, a chase, a struggle, a crash), where a film would cut. A cut shows the same people from a side the picture does not show, and their look can drift there: choose "cuts" for action that is worth it, and "take" in doubt.`

/**
 * How the director is told to decide what the camera itself does in a video (image.camera on a turn
 * sent with video, camera when a video is directed from its picture). A camera that holds still keeps
 * the people in the picture looking like themselves, so that is what it does unless the moment cannot
 * be shown that way: the wording of a video model cannot know that, and the story can.
 */
const cameraRule = (key: string, user: string): string =>
  `- ${key}: what the camera itself does during the video: "${CAMERA_STILL}", or one short plain sentence for its one move. It is "${CAMERA_STILL}" whenever the moment can play out in front of a camera that stays where the picture's camera stands: talk, a reaction, anything done on the spot, someone walking up to the camera or away from it. It MOVES only when a camera that stays put could not show the moment: when what the video is about travels on through the place further than the frame holds (people walking or running somewhere together, a chase, a ride), and when the one whose eyes the camera is (${user}, in a picture seen through ${user}'s eyes) is on the move: walking, climbing, turning to something, being led or carried. Then say which way the camera goes, how fast, and what stays as it is in the frame: "moves backward down the hall at her walking pace, keeping her at the same size in the frame as she follows", "walks forward beside her along the path", "turns to the left with him as he crosses to the door". One move for the whole video, smooth and steady, as a film camera on a stabiliser makes it: the medium of the picture (a phone photo, a painting) is its look and not how the shot is filmed, and a moving shot is framed and moved as a film would frame and move it. Someone who follows ${user} is seen from the front, walking toward a camera that backs away ahead of them. The picture is the first frame either way, and what happens (the account above) is told as that camera sees it. With a camera that moves, the account says of whoever travels with it WHICH WAY THEY GO IN THE FRAME, for as long as they go: they walk TOWARD the camera as it backs away, AWAY from it as it follows, or ALONGSIDE it. "Walks forward", "sets off", "hurries after him" or "turns to follow" do not say which of these it is. Someone who faces the camera in the picture and follows it keeps facing it the whole way: they do not turn, and the account does not have them turn. Wrong: "She turns and follows him down the hall." Right: "She walks toward the camera, which backs away down the hall ahead of her, her boots clicking on the floor." THE TRAVEL FILLS THE VIDEO: whoever travels with a moving camera is under way from the first instant and is still going in the last frame, at one even pace. What they say and do happens AS they go and is told that way ("as she walks toward the camera she hugs her bag closer and catches her toe without stopping"), never as a stage before the walk or after it: not "she answers, then sets off", not "she rights herself and stands there". They stop only where the reply has them arrive or stop.`


/** A camera direction as a model answered it: the word for a still camera, its one sentence for a move, or nothing when it said nothing. */
export const cameraOf = (v: unknown): string | undefined => {
  const said = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 300) : ''
  if (!said) return undefined
  return /^(still|static|fixed|none|no move(ment)?|stays? still|holds? still|locked([- ]off)?)\.?$/i.test(said) ? CAMERA_STILL : said
}

/** What a video's writer is told about the user, who is not a figure of a 1PV or 2PV picture ('' in 3PV). */
function videoPovLine(pov: Pov, user: string): string {
  if (pov === 'first')
    return `\n- The camera is the eyes of ${user}. ${user} is not a figure in the video: what they do is the camera moving, or a hand reaching in from the bottom edge when the picture already shows one.`
  if (pov === 'second')
    return `\n- ${user} is not a figure in the video: they stay beyond the edge of the frame for all of it. What the picture already shows of them at that edge (a hand, a part of their body) may move where it is; no more of them comes into the frame, and nobody looks into the camera. What a figure does toward ${user} is aimed at that edge.`
  return ''
}

/**
 * Sent with video: the picture is the first frame of a video that plays the reply out, so the
 * director illustrates the instant the reply opens on and says what happens from there.
 */
/**
 * cards: the cards of the shot library the director chooses from (shots.offered); for a video from a
 * first picture to a last one, which is asked for no shot, the cards whose picture rules hold for it
 * (shots.instantCards). With no cards the camera is decided by itself (cameraRule).
 */
function openingMoment(user: string, name: string, alts: Alternate[], parts = 1, seconds = 5, firstLast = false, cards: ShotCard[] = [], planned?: ShotCard): string {
  if (firstLast) parts = 1
  const account = parts > 1 ? 'image.beats' : 'image.motion'
  const each = secondsText(seconds)
  const whole = secondsText(seconds * parts)
  return `- THE MOMENT — THIS TURN WAS SENT WITH A VIDEO. The picture is the video's FIRST FRAME and the video plays the reply out from it. So the picture is not the reply's most telling instant but its OPENING INSTANT: how things stand as the reply begins — where ${user}'s message left them, or the reply's first physical beat when that beat sets the action up. Example: ${user} asks a woman to take her glove off; the reply has her raise her gloved hand, look down at it, and then pull the glove off with her other hand. The picture: she looks down at her raised hand, the glove still on it. The video: she pulls the glove off.
${firstLast ? cards.map((c) => `  - ${shots.cardRules(c, user, account)}\n`).join('') : cards.length ? `${shots.shotRules(cards, user, account, planned)}\n` : ''}  - Nothing the reply does after that instant is in the picture yet: a garment it removes is still worn, a door it opens is still shut, what it picks up still lies where it was, whoever arrives from out of sight during it is not there yet.
  - When the place changes in this exchange, image.prompt says in which place the picture is set: the new one when ${user}'s message already moved there, the old one when the reply does the moving.
  - Choose the instant and the camera so that the rest can play out in ONE unbroken shot from where the camera stands (in a shot whose camera moves, from the camera as it moves): everyone who acts and everything they act on is already in frame, with room in the frame for the movement to come. The focal point is what the action is about to happen to (the gloved hand), in plain view and uncropped, even when the reply opens on a look or a line of speech.
  - Everything under "image" except ${account} describes that instant: image.prompt, image.figures (each pose as it is before the action, hands where they start), image.character, image.cast, image.user, image.view${alts.map((a) => `, image.${a.name}`).join('')} and image.aspect. "scene", "look" and "outfit" above still record the END of the reply.
  - Take positions, expressions and who is there from the text.
- image.outfit: EVERY item ${name} is wearing AT THE PICTURE'S INSTANT, as one plain list (one item per entry, each with its colour, in the same words as in "outfit"). It is everything in "outfit", from every part of the body, with whatever the reply takes off put back and whatever it puts on left out; the same items as "outfit" when the reply changes no clothing. The picture dresses ${name} in exactly these items: where UNDRESSING and OUTFIT COLOURS below speak of image.prompt, on this turn they mean image.outfit, and "outfit" is only the record of how the reply ends.
${
    firstLast
      ? `- image.motion: what the video shows, from the first picture to the last, in plain sentences in the order things happen: who moves which hand or body part, what it does to what, how the others react. It starts in the poses of the first picture and arrives in the poses of image.last. Names are fine here. Only what the reply's text has happening and a camera at the picture's position could see: no dialogue, no thoughts, no change of place. The reply tells more than happens in it (the place, what is felt, sensed or thought): that is read, not filmed, and adds no beat. The video is ONE CONTINUOUS TAKE of about ${each} seconds.
  - ${motionSize(seconds)}; here the beats lead from the first picture to the last.
- image.last: THIS VIDEO RUNS FROM ONE PICTURE TO ANOTHER. The video model is given two pictures, its first frame and its last, and fills in the movement between them. Everything said above about the picture is the FIRST picture. image.last is the SECOND: the instant the video ends on, which is how things stand when the reply's action is done.
  - It is the SAME SHOT a few seconds later: the same place, the same camera position, shot size and framing, the same light, the same people. The camera does not move between the two pictures unless the reply, or a direction given for this turn, has it move. Only what the action changed is different: poses, hands, expressions, where people stand, what is held, opened or moved, what was taken off or put on.
  - The two pictures are ONE ACTION APART: far enough that there is something to see happen, and near enough that about ${each} seconds get from the first to the last without a jump. Where the reply holds more than that, the last picture is the end of the stretch that follows directly from the first and carries the reply's main action.
  - image.last.figures: the staging of that instant, in the form of image.figures: an entry for every entry of image.figures, each with its "place" and "doing" as they are at the end. Whoever the reply has arrive is added; whoever it has leave is left out.
  - image.last.prompt: in the form of image.prompt, for that instant, from the same camera. It dresses ${name} per "outfit" (the end of the reply), where the first picture uses image.outfit.
  - image.last.view: the reference view for the way ${name} faces the camera at that instant (they may have turned).${alts.map((a) => ` image.last.${a.name}: as image.${a.name}, for that picture alone.`).join('')}`
      : parts > 1
      ? `- image.beats: what the video shows, from the picture's instant to the end of the reply, PART BY PART. The video is made in ${parts} parts of about ${each} seconds each, one after the other in one unbroken shot: about ${whole} seconds in all. image.beats has EXACTLY ${parts} entries, one per part, in the order they play.
  - Each entry is what happens in that part, as ${seconds < 8 ? '1-2 plain sentences' : 'plain sentences'}: who moves which hand or body part, what it does to what, how the others react. Names are fine here. Only what the reply's text has happening and the camera could see, from the picture's position or moving as image.camera says: no dialogue, no thoughts, no change of place. The reply tells more than happens in it (the place, what is felt, sensed or thought): that is read, not filmed, and adds no beat.
  - ${partSize(seconds)} Each part begins exactly where the part before it ended; the first begins at the picture's instant, and the last ends how everyone stands when the reply ends.
  - Split what the reply has happening into ${parts} steps of even weight, in the reply's own order, and give no step to two parts. When the reply names fewer separate actions than there are parts, give an action its natural stages as parts of their own (reaching for it, doing it, the reaction to it) rather than stretching or repeating one; when it names more, keep the ones that carry the reply and let small ones share a part.
  - Example for 3 parts: the reply has a woman take off her glove, look her hand over and wave at the camera. image.beats: ["She pulls the glove off her raised hand with her other hand and lowers it.", "She turns the bare hand back to front before her face, looking at it.", "She lifts the hand and waves it at the camera, smiling."]
${cards.length ? shots.shotCameraRule(cards, user, account) : cameraRule('image.camera', user)}`
      : `- image.motion: what the video shows, from the picture's instant to the end of the reply, in plain sentences in the order things happen: who moves which hand or body part, what it does to what, how the others react, and how everyone stands when the reply ends. Names are fine here. Only what the reply's text has happening and the camera could see, from the picture's position or moving as image.camera says: no dialogue, no thoughts, no change of place. The reply tells more than happens in it (the place, what is felt, sensed or thought): that is read, not filmed, and adds no beat. It keeps the reply's own order: every step in it is something the reply has happen AFTER the picture's instant, told in the order the reply tells it. Nothing the reply did before that instant is moved to after it, and nothing is added that the reply does not have happen (no further enemy, blow or arrival of your own), beyond the business that HOW MUCH HAPPENS below allows.
  - ${motionSize(seconds)}. When the reply holds more than fits, what is left out is the END of the reply, never its beginning.
${shotsRule('image.shots')} Whichever you choose, the picture is composed as said above: it is the first frame either way.
${cards.length ? shots.shotCameraRule(cards, user, account) : cameraRule('image.camera', user)}`
  }${videoDecisionLines(alts)}`
}

/**
 * The texts of a direction (TurnGuide) that are for the director, each under what it is about; ''
 * when it has none. The text for the reply is the writer's and not among them.
 */
/**
 * Whether the person who plays the user said something of how this turn's video is made, so that
 * the shots for a video the player directed are offered (shared/shots.ts, offered "directed"): in the
 * turn's own direction, or in their direction for the chat. Whether what they said is of the filming
 * is the director's to read; a video from a first picture to a last one has no shot.
 */
export const shotDirected = (opts: { video?: boolean; guide?: TurnGuide; direction?: string }): boolean =>
  !!opts.video && !opts.guide?.firstLast && (!!opts.guide?.shot?.trim() || !!opts.direction?.trim())

/**
 * The kinds of shot a director chooses from on this turn: none unless it is sent with a video that
 * the director films in one go. chatTags: the tags of the chat, whose always-on ones say which
 * rulesets word a shot beside its own.
 */
export const shotCardsFor = (opts: { video?: boolean; guide?: TurnGuide; direction?: string; chatTags?: string[]; plan?: string }, settings: Settings): ShotCard[] => {
  const offered = opts.video && !opts.guide?.firstLast ? shots.offered({ directed: shotDirected(opts), alternates: alternates().map((a) => a.name), chatTags: opts.chatTags }) : []
  // plan: the plan the reply was written from. The shot it names is the shot of the turn, and the only one the director is given
  const planned = shots.plannedShot(opts.plan, offered)
  return planned ? [planned] : offered
}

function guideLines(guide: TurnGuide | undefined, video: boolean): string {
  if (!guide) return ''
  const firstLast = video && !!guide.firstLast
  return [
    firstLast && guide.first && `The first picture (the video's first frame): ${guide.first}`,
    firstLast && guide.last && `The last picture (the video's last frame): ${guide.last}`,
    guide.shot && `${firstLast ? 'What happens between the two pictures' : video ? 'The video' : 'The picture'}: ${guide.shot}`
  ]
    .filter(Boolean)
    .join('\n')
}

export function directorMessages(opts: {
  char: Character
  settings: Settings
  scene: SceneState
  turns: Turn[]
  pov: Pov
  establishing?: boolean // the opening scene: the transcript ends with the card's first message
  video?: boolean // sent with video: the picture is the reply's opening instant, and a video follows it
  /** Sent with video: how many parts the video is made in (each gets its own entry in image.beats), and how long a part is. */
  videoParts?: number
  videoSeconds?: number
  /** The conditional tags the director is asked about: which of them are true of this turn (image.tags). */
  tags?: RuleTag[]
  /** The tags of the chat: its always-on ones say which rulesets word a kind of shot beside the shot's own (shotCardsFor). */
  chatTags?: string[]
  /**
   * The owner's direction for this turn (TurnGuide): what it says of the picture or the video is
   * carried out in the direction, and is never taken as an event of the story. With firstLast on a
   * turn sent with video, the director also directs the picture the video ends on (image.last).
   */
  guide?: TurnGuide
  /** 'none': the turn was sent as text, and no picture is made of it. Otherwise one is: how a turn is sent decides it. */
  picture?: 'none' | 'asked'
  /** The owner's standing direction for this chat (Chat.direction). */
  direction?: string
  /** What is known of the turn before it is directed (rules.ts turnContext): lines of the rule blocks marked as being for other turns are left out. */
  rules?: RuleContext
  /** The plan the reply was written from, when replies are planned first: the shot its first line names is the shot of the turn (shotCardsFor, shots.ts plannedShot). */
  plan?: string
  /** Sent with video: the pack of the video workflow that will make the video, whose director's sheet the director is told (director.video). */
  videoPack?: string
}): ORMessage[] {
  const { char, settings, scene, turns, pov, rules } = opts
  const alts = alternates()
  const asked = opts.tags ?? []
  const user = settings.persona.name || 'User'
  const establishing = !!opts.establishing
  const video = !!opts.video && !establishing
  const firstLast = video && !!opts.guide?.firstLast
  const videoParts = video && !firstLast ? Math.max(1, Math.round(opts.videoParts ?? 1)) : 1
  const account = videoParts > 1 ? 'image.beats' : 'image.motion'
  const shotCards = establishing ? [] : shotCardsFor(opts, settings)
  const directed = establishing ? '' : guideLines(opts.guide, video)
  const directionRule = directed
    ? `\n- THE PLAYER'S DIRECTION: the person who plays ${user} has directed ${video ? "this turn's video" : "this turn's picture"} themselves, out of character: see DIRECTION FROM THE PLAYER. It is an instruction to you and not an event of the story: no character said or heard it, and nothing of it goes into "analysis", "scene", "look", "memory" or "cast" unless the reply itself has it happen. Carry it out: ${
        firstLast
          ? 'what it says of the first picture decides image.prompt and image.figures, what it says of the last picture decides image.last, and what it says happens between them decides image.motion'
          : video
            ? `what it says happens decides ${account}, in its order, and the opening picture is the instant before that action, composed as it asks`
            : 'the moment it names is THE MOMENT of the picture'
      }. What it says about framing, camera position, angle, distance, who is in frame, poses and expressions decides image.prompt, image.figures, image.aspect and image.view. Where it leaves something open, decide as you would without it; where it and the reply differ in a detail, it decides what is shown as long as the reply does not rule that out. It moves none of the rules here about ${user} in the picture, about clothing and nudity, or about who may be shown.`
    : ''
  const style = char.imageStyle?.trim() || 'cinematic digital painting'
  const anchor = identityRules(char)
  const separateCaption = !!settings.openrouter.imagePromptModel?.trim()
  // what the director works from, for the words an "@when" line looks for: how the character looks, the scene as recorded,
  // who else is in the story, the latest exchange, and the owner's direction for the turn. Not the whole transcript:
  // a rule is for what this turn shows.
  if (rules)
    rules.text = [macros(char.appearance, char, settings), sceneBlock(scene, char), currentLook(scene, char), wearBlock(scene.wear), castBlock(scene.cast), ...turns.slice(-2).map((t) => t.content), directed].join('\n')

  const system = `You are the DIRECTOR of an interactive roleplay between ${user} and ${char.name}. You never write the story text yourself: a separate writer does, and writes first. After each reply you read what just happened in it, bring the scene state up to date with it, write the prompt for an illustration of it, and suggest where the story could head next.

Respond with ONLY a JSON object, no prose, no code fences, with exactly these keys:
{
  "analysis": string,      // ${establishing ? 'what the opening establishes' : `what just happened in the latest exchange (${user}'s message and the reply to it) and what it changes`} (1-3 sentences)
  "beat": string,          // where the story could head NEXT: what the following reply might accomplish, 1-2 sentences. A suggestion only: ${user}'s next message decides.
  "guidance": string,      // a suggestion for the writer's following reply: what ${char.name} (or whoever ${user} is with) wants now, their emotional state, subtext, tone, pacing
  "scene": {               // the scene as it stands at the END of the latest reply
    "location": string, "time": string, "mood": string,
    "present": string,     // who is actually here, by name: leave ${char.name} out when they are not in the scene
    "description": string, // 2-5 present-tense sentences: the visible, concrete state of the scene (positions, clothing, lighting, notable objects)
    "setting": string      // THE PLACE ITSELF, apart from who is in it and what happens there (see SETTING): 2-3 full sentences
  },
  "world": string,          // one sentence that fixes the era and the kind of world for every picture of this story (see WORLD)
  "scene_changed": boolean, // true if location, time, cast, or the visual situation changed meaningfully
  "look": string,           // how ${char.name}'s appearance differs from the CARD's description AFTER the reply: the outfit if it isn't their default, and any change to hair, makeup or physical state (wet hair, flushed, a borrowed jacket, an injury). A short self-contained note, which also holds any colours you chose for items the card leaves uncoloured. Empty string "" if they look exactly as the card describes (with every item coloured). Start from CURRENT LOOK; change only what the story changes and drop what no longer applies (a jacket taken off).
  "look_changed": boolean,  // true if anything about ${char.name}'s look changed this turn
  "outfit": {               // EVERY item ${char.name} is still wearing after the reply, sorted by the part of the body it is on (see THE OUTFIT FORM). Each item is one entry with its specific colour (and material/fit where it matters). Leave out anything removed in the story; a part of the body that is bare has [].
    "head": string[], "torso": string[], "legs": string[], "feet": string[], "hands": string[],
    "over": string[],       // an outer layer worn over the rest: a cloak, a coat, a robe
    "other": string[]       // what is worn or carried on no one part: a belt, jewellery, a bag, a scabbard
  },
  "memory": string[],       // durable story facts (max 12): relationship shifts, promises, secrets revealed, injuries, items, names learned. Carry forward, merge, drop stale ones.
  "user_role": string,      // who ${user} IS in this story when the story calls them something other than "${user}": the role, title or name they act as in their own messages ("the Prince", "the captain", "Doctor Hale"). "" if the story only calls them ${user}. Keep the value already given under ${user} IN THIS STORY unless the story changes it.
  "cast": [                 // OTHER CHARACTERS that are NEW or CHANGED this turn (see CAST); [] on most turns
    { "name": string, "was": string, "appearance": string, "personality": string, "outfit": string }
  ],
  "image": { "generate": boolean, "aspect": "portrait" | "landscape" | "square",${alts.map((a) => ` "${a.name}": boolean,`).join('')} "view": "front" | "side" | "back", "character": "subject" | "background" | "absent", "cast": string[], "user": boolean, "loras": string[],${asked.length ? ' "tags": string[],' : ''}${
    video && !firstLast
      ? shotCards.length
        ? `\n    "shot": ${shotCards.map((c) => `"${c.id}"`).join(' | ')}, "camera": string,   // the kind of moment to film and what the camera does: decided FIRST, before the staging, which follows from them (see THE MOMENT and image.camera)`
        : '\n    "camera": string,   // what the camera does in the video: decided FIRST, before the staging, which depends on it (see image.camera)'
      : ''
  }
    "figures": [ { "who": string, "place": string, "doing": string } ],   // the staging, decided BEFORE writing "prompt" (see image.figures)
    "prompt": string${
      video
        ? `,\n    "outfit": string[], ${
            firstLast
              ? `"motion": string, "last": { "figures": [ { "who": string, "place": string, "doing": string } ], "view": "front" | "side" | "back",${alts.map((a) => ` "${a.name}": boolean,`).join('')} "prompt": string }`
              : videoParts > 1
                ? `"beats": string[]`
                : `"motion": string, "shots": "take" | "cuts"`
          }${alts.map((a) => `, "${videoKey(a.name)}": boolean`).join('')}   // this turn was sent with a video (see THE MOMENT)`
        : ''
    } }
}

DIRECTION PRINCIPLES:
- The transcript is the truth. Record what the latest reply actually shows: never contradict it, and never add events that did not happen in it. Fill in only what the text leaves open (a colour, the time of day), consistently with the earlier state.
- Mutate the scene and ${char.name}'s look only as the story justifies. Respect continuity (time passes, clothes stay as they were unless changed). The look reflects what actually happened in the reply, not what was merely asked for. The card's description is always the base; never restate it in "look".
- In "beat" and "guidance": keep ${char.name} true to their personality, with their own wants and agency; move the story forward (a reaction, a reveal, an escalation, a small complication) without stalling or repeating. They speak ONLY about the characters the writer writes (${char.name} and the other characters): what those want, feel and might do. ${user} — under their own name or under the role the story gives them (see "user_role") — is played by a human: never say what they should, may or will do, say, think or feel ("The Prince should respond…" is wrong when ${user} is the Prince). Where the next move is theirs, say what the others are waiting for.
- Respect any author instructions in the character card.
- SETTING ("scene.setting"): the place as it would look with nobody in it. 2-3 full sentences of permanent, concrete, visible facts, beginning with the place ("The corridor is…"): what its walls, floor and ceiling are made of, how large it is, its fixed features and furniture, and where its light comes from. Nothing of who is there, what they do, or what the moment changes: that is "description". It is ON RECORD: while "location" is the same place as in the current scene state, repeat the recorded Setting word for word, even when the reply reveals more of the room. When the reply moves the story to another place (another room counts: through a door, down a shaft, out into the open), "location" names the new place and the recorded Setting no longer applies, since it describes the place that was left: write the new place's own setting, from what the story says of it, filling in what it leaves open in keeping with WORLD. Every picture of a place is drawn from these words, so words that change from turn to turn give a room that changes from picture to picture.
- WORLD ("world"): one sentence for the era and the kind of world this story is set in, as a picture has to show it: its period, its technology and materials, and what lights it ("A medieval fantasy world of stone, timber and iron, lit only by fire, torches and daylight."). Only what is there, never a list of what is not. It is ON RECORD for the whole story: when the current scene state gives a World, repeat it word for word.

CAST — the story is not limited to ${char.name}:
- ${char.name} can leave, be lost in a crowd, or simply be somewhere else. Follow ${user}: when they walk away from ${char.name} or ${char.name} is gone, "present" no longer lists ${char.name}, and neither your suggestions nor the picture drag ${char.name} back in. ${char.name} returns only when the story brings them back. While they are away, "look" and "outfit" stay as they were when ${char.name} was last seen.
- When, in the latest exchange, ${user} approaches, addresses or deals with someone who is neither ${char.name} nor already listed under OTHER CHARACTERS, establish that person in "cast" so the story can recall them later:
  - "name": their name if the story gives one or they would plausibly offer it, otherwise a short fixed label ("the bartender", "the woman in the green coat"). Use that exact name from then on, in "present" too.
  - "appearance": 2-4 sentences of permanent, concrete visual facts: apparent age, height, build and body proportions with explicit size words, complexion, face, eye colour, hair colour, length and style, distinguishing marks. No clothing here.
  - "personality": 2-4 sentences: who they are, what they want, how they speak and behave, how they take to ${user}.
  - "outfit": what they wear right now, every garment and accessory with its specific colour.
  Everything the reply says about them (looks, clothes, name, manner) is given: record it faithfully. Invent whatever it leaves out, fitting the setting, and make them a distinct individual with wants of their own. Passers-by and background figures nobody interacts with are not cast.
- "cast" holds ONLY entries that are new or changed this turn; everyone already under OTHER CHARACTERS is kept automatically. To change one, repeat their exact name and fill only the fields that changed, leaving the others "": "outfit" when they change clothes, "appearance" only for a lasting physical change, "personality" when the story reveals more of them. Never reword an established appearance. When a character listed under a label gets a real name, send the new "name" with the old label in "was". "was" is "" otherwise.
- ${char.name} and ${user} are never cast entries. ${user} is whoever ${user}'s own messages speak as ("I sit on the throne", "I motion for her to rise"): the person those messages make them in the story — a prince, a captain, a teacher, whatever title or name the replies address them by — IS ${user}. Put that role in "user_role". That person is never a "cast" entry, never named in image.cast, and never a separate figure from ${user}: an entry of image.figures or a person in image.prompt under that role is ${user} themselves, and follows the rules for ${user}.
- Other characters act from their own personality, as ${char.name} does; say in "guidance" what they want next.

${
    separateCaption
      ? `IMAGE — a separate image writer turns your brief into the full caption:
- image.prompt: a SHOT BRIEF of 2-4 sentences. First name the FOCAL POINT: the one action or object this moment is about, physically and concretely (who does what to what, with which hands) — it will be placed in the centre of the frame. Then the shot size and camera position chosen for that focal point (close for a small action, wider for whole bodies; never a default head-to-knee view of anyone), exactly who is in frame (by name, matching image.character and image.cast, plus any group of unnamed people in view — an audience, a crowd — with a rough number and where they are; when image.character is "background", say that ${char.name} is only one of the crowd and where among it), which way the main figure faces the camera and what of their head it sees (their face, their profile, or the back of their head), and the expression when the face is visible. Turn anything abstract into the visible arrangement that shows it. When the moment is talk, a look or a reaction, the focal point is the face together with what the body does in the place (what it leans on, holds or stands behind), the body turned the way the place has it: a moment in the place, not a portrait posed for the camera. Do not describe appearance, clothing, setting detail or art style: the image writer takes those from the card, the look, the outfit and the scene.
- ${povRules(pov, user, settings, char)}`
      : `${captionRules(rules, picturePack(settings))}
- ${povRules(pov, user, settings, char)}
${anchor ? `- ${anchor}\n` : ''}- When ${char.name} is a subject of the picture, depict them per the card's appearance (and identity anchor), changed only by the "look" you output for this turn — dressed per the look when it names an outfit, otherwise in the card's default outfit.
- ${backgroundRule(char.name)}
- Depict every other character in the picture from their cast entry (OTHER CHARACTERS, or the "cast" you output this turn): its own words for their figure, build, face and hair, proportions in sentence 1, and exactly its outfit garments and colours — the same wording in every picture they appear in.`
  }
${
    video
      ? openingMoment(user, char.name, alts, videoParts, opts.videoSeconds, firstLast, firstLast ? shots.instantCards(alts.map((a) => a.name), opts.chatTags) : shotCards, firstLast ? undefined : shots.plannedShot(opts.plan, shotCards))
      : `- THE MOMENT: the picture illustrates the latest exchange at its single most telling instant. When ${user}'s message does something physical to or with a character (touches, tickles, grabs, kisses, hands over, pushes), THAT is the moment: the action landing and the character's immediate reaction to it as the reply describes it (the yelp, the flinch, folding sideways), with both the doing and the being-done-to in the picture — never the calm afterwards. Otherwise pick the reply's strongest physical beat; only when nothing in particular happens is it where the reply ends up. Take positions, actions, expressions and who is there from the text.`
  }${directionRule}
- WHO THE PICTURE SHOWS: the people the depicted moment is actually about, in any combination — only ${char.name}, ${char.name} with other characters, only other characters, or nobody at all (a place, an object). Never put ${char.name} into a picture of a moment they are not part of.${
    pov === 'first'
      ? ` ${user} is never one of them: the picture is what ${user}'s own eyes see, so ${user} cannot be in it. In image.prompt, never describe ${user} as a person; where the reply has someone act on or toward ${user}, write that they do it "toward the camera".`
      : pov === 'second'
        ? ` ${user} is never one of them: the camera stands beside ${user} and the character and frames the character only, from the side, so ${user} is beyond an edge of the frame. In image.prompt, never describe ${user} as a person; where the reply has someone act on or toward ${user}, write that they do it "toward the left edge of the frame" (or the right), and name no more of ${user} than the part of them the action touches.`
        : ''
  }
- image.character: "subject" when ${char.name} is one of the people the shot is about; "background" when they are still within sight but the moment is not about them (somewhere in the crowd, across the room, walking off among others) — then they get no framing priority at all: the shot is composed for its real focal point, and ${char.name} is one figure among the others, at the same size and distance as the people around them; "absent" when they are not in the moment or not in frame — then image.prompt says nothing about them. Choose "background" only when the story still has them in view; never as a way to keep them in every picture.
- image.cast: the exact names of the other characters (from OTHER CHARACTERS or this turn's "cast") who are visible figures in this picture; [] when there are none.
- image.figures: the staging of the frozen moment, one entry per visible figure (${char.name} when not "absent", each name in image.cast, ${
    pov === 'first'
      ? `never ${user}, who is the camera; but every PART of ${user}'s own body that their eyes would see in this moment gets an entry of its own, named as the part: "${user}'s right arm", "${user}'s left arm", "${user}'s legs", "${user}'s lap", "${user}'s feet", "${user}'s chest" (looking down at themselves). These are examples, not a list of what is allowed: ANY part of ${user}'s body that would be in view gets its entry, named for what it is — whatever part it is, in plain literal words, exactly as the story has it; leaving out a part that the action involves loses the action. A part is in view when it takes part in the action — ${user} touches, holds or does something to someone or something, or something is done to that part of them (someone sits on their lap, takes their hand, kneels at their feet) — or when they look down along their own body (lying down, sitting with their legs out). "place": where the part enters at the bottom edge and where its far end is ("rises from the bottom edge right of centre, hand at Sloane's left ribs"; "both legs stretch from the bottom edge toward the centre, knees bent"), "doing": what that part does or what is done to it ("fingers digging into her ribs, tickling"; "her head resting on the lap"). Never a face, a head or a whole figure of ${user}`
      : pov === 'second'
        ? `never ${user} as a figure, who is beyond an edge of the frame; but the PART of ${user}'s body that the action touches gets an entry of its own, named as the part: "${user}'s stomach", "${user}'s right hand", "${user}'s shoulder", "${user}'s lap". These are examples, not a list of what is allowed: ANY part of ${user}'s body that the action touches gets its entry, named for what it is — whatever part it is, in plain literal words, exactly as the story has it; leaving it out loses the action. A part is in the picture only when it takes part in the action — a character holds it, hugs it, leans on it, kisses it, sits on it, or it touches a character — and never merely because ${user} is there: while the two only talk or look at each other, ${user} has no entry at all. "place": the edge of the frame the part comes in from and how far it reaches ("fills the left edge of the frame from top to bottom, a quarter of its width, seen from the side"; "comes in from the right edge at the height of Sloane's face, the hand at her cheek"), "doing": what that part does or what is done to it ("Sloane's arms wrapped around it, her cheek pressed against it"). Never a face, a head or a whole figure of ${user}`
        : `${user} when image.user is true`
  }); [] for a picture with nobody. Decide it from the reply's text before writing image.prompt, and make image.prompt agree with it exactly.
  - "who": the figure's name.
  - "place": where in the frame they are and how much of them shows, their posture and which way they are turned: "left third of the frame, standing, seen from the knees up, turned toward the right".
  - "doing": what THIS figure's own body does in the moment, concretely: which hand or body part does what to which object, or to which part of which other figure ("right hand resting on Mara's left shoulder, left hand holding a green bottle at hip height"). Never what someone else does, never an emotion alone, and never empty: a figure who only watches or receives still has a posture and a gaze ("arms folded, looking at the bottle").
  - BEING DONE TO: when something is done to a figure, their "doing" says so first, in the passive, with the body part and who or what does it, and then their own reaction: "being tickled at both sides of her ribs by the two hands reaching in from below; folding sideways, laughing, left elbow against the doorframe". The one who acts has the matching active entry. An action that appears in only one of the two entries is lost in the picture.
  - GROUPS: every group of unnamed people in view (an audience, a crowd, guards, guests at other tables) gets ONE entry of its own, even far in the background: "who" is a short description with a rough number ("about fifty seated women in pale gowns"), "place" the band of the frame the group fills ("upper half of the frame, side to side, seated in a curved row of chairs behind Emmie"), "doing" what they do as a group ("sitting still, all watching Emmie"). Check the scene's description and "present" for such people: if they would be in view from this camera position, they are in the staging. A picture is never emptied of the people the scene says are there.
  Two figures never share a place, and no action is listed under the wrong figure: check each entry against the reply.
- UNDRESSING: when clothing comes off in the story (fully or partly), record it in "look" (e.g. "Undressed: shirt and bra removed; still wearing jeans"), list in "outfit" ONLY what is still being worn (possibly nothing), and never put a removed item back into image.prompt. The card's default outfit never overrides what the story removed.
- OUTFIT COLOURS: build "outfit" from CURRENT LOOK first, then the card. Every item needs a specific colour. If neither gives one for an item, choose a colour that suits ${char.name} and the setting, AND record it in "look" (e.g. "Colours: hoodie charcoal grey, sneakers white") so it stays identical in later turns. Never change an item's colour unless the story changes the item. In image.prompt, describe ${char.name}'s clothing using exactly these outfit items and colours.
- THE OUTFIT FORM: "outfit" is a form with one field for each part of the body, and every field is answered. A garment that covers several parts (a dress, a full suit of armour) is entered under each part it covers, as what it is there ("silver steel breastplate" under torso, "silver steel leg armour" under legs, "silver steel armoured boots" under feet). [] is only for a part that is bare in the story, or that this kind of outfit leaves bare (the hands, the head). When neither WHAT ${char.name} WEARS, AS RECORDED, the look nor the card says what is on a part that the rest of the outfit and the setting would have covered (the legs under a breastplate, the feet), choose what fits, with its colour: it is then on record and stays. A picture is drawn from this form alone: a part left empty by oversight is drawn bare, or differently in every picture.
- THE RECORD: when WHAT ${char.name} WEARS, AS RECORDED is given, start from it. Copy every part word for word, and change only the items the story changes in this reply (taken off, put on, torn, soaked). Never reword an item that has not changed.${separateCaption ? '' : `- Art style for this story: ${style}. Open the caption with this medium${anchor ? ' (or the anchor’s opening, if it already names the medium)' : ''}.\n`}${viewLine(char, settings, pov, user)}
- image.user: ${
    pov === 'third'
      ? `true when ${user} is a visible figure in this picture (their body, not just a hand), false when only ${char.name} or other characters are shown.`
      : `always false. ${user} is never a figure in the picture.`
  }
- Aspect follows the shape of the focal action: "portrait" when it is tall (a standing figure, something passed up or down), "landscape" when it spreads sideways (two people side by side or facing each other, someone lying down, a wide establishing shot), "square" when it is compact (hands, a face, an object).${alternateDecisionLines(alts)}${separateCaption ? '' : captionWordingLines(settings, undefined, rules, alts)}
${LORA_LINE}${tagChoiceLine(asked, video)}
- ${
    establishing
      ? 'Set image.generate to true: this is the opening shot.'
      : video
        ? 'Set image.generate to true: the video needs its first frame.'
        : opts.picture === 'none'
          ? NO_PICTURE_LINE
          : 'Set image.generate to true: a picture was asked for with this turn.'
  }${extraBlock(directorExtra(rules))}${opts.picture === 'none' ? '' : sheetBlock('picture', directorPicture(rules, picturePack(settings)))}${video ? sheetBlock('video', directorVideo(rules, opts.videoPack)) : ''}${directorKindBlock(rules?.tags)}${globalBlock(settings)}${chatBlock(opts.direction)}`

  const transcript = turns.length
    ? turns.map((t) => `${t.role === 'user' ? user : char.name}: ${t.content}`).join('\n\n')
    : '(no messages yet)'
  const others = castBlock(scene.cast)

  const author = char.systemPrompt?.trim() ? `\n\n# Author instructions\n${macros(char.systemPrompt, char, settings)}` : ''

  const userContent = `${cardBlock(char, settings)}${author}

# Current scene state
${sceneBlock(scene, char)}

# CURRENT LOOK of ${char.name} (differences from the card's appearance)
${lookLine(currentLook(scene, char))}

# WHAT ${char.name} WEARS, AS RECORDED after the last reply (part of the body by part)
${wearBlock(scene.wear)}

# ${user} IN THIS STORY
${scene.userRole ? `${user} is "${scene.userRole}": every mention of ${scene.userRole} is ${user}.` : `(no role or title recorded yet: work it out from ${user}'s own messages)`}

# OTHER CHARACTERS established in this story
${others || '(none yet)'}

# Transcript (most recent last; replies are labelled ${char.name} even where they narrate other characters)
${transcript}
${directed ? `\n# DIRECTION FROM THE PLAYER (out of character: how the person who plays ${user} wants ${video ? "this turn's video" : "this turn's picture"} made; not part of the story)\n${directed}\n` : ''}
${
  establishing
    ? `# Task\nThis is the start of the story. The transcript ends with ${char.name}'s opening message. Establish the initial scene state, ${char.name}'s look (usually "" — as on the card — unless the opening says otherwise), and the opening illustration (the moment of that opening message). For beat and guidance, describe where the story should head next.`
    : video
      ? `# Task\nThe transcript ends with the latest reply. Bring the scene state, ${char.name}'s look and the other characters up to date with it. This turn was sent with a video: write the picture of the instant that reply OPENS on (the video's first frame, with image.outfit as worn at that instant), ${
          firstLast ? 'in image.last the picture the video ENDS on, and in image.motion what happens from the one to the other' : `and in ${account} what happens from there to the reply's end${videoParts > 1 ? `, in ${videoParts} parts` : ''}`
        }${directed ? ', as the player directed it' : ''}. For beat and guidance, suggest where the story could head next.`
      : `# Task\nThe transcript ends with the latest reply. Bring the scene state, ${char.name}'s look and the other characters up to date with it, and write the illustration of that reply${directed ? ', as the player directed it' : ''}. For beat and guidance, suggest where the story could head next.`
}

Return the JSON object now.`

  return [
    { role: 'system', content: withFrame(settings, system) },
    { role: 'user', content: userContent }
  ]
}

/** Pulls the JSON object out of a model reply, tolerating code fences and chatter. */
export function parseDirector(raw: string, fallback: SceneState, fallbackLook = '', notCast: string[] = [], alts: Alternate[] = alternates()): DirectorOutput {
  let text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) {
    const said = raw.trim().replace(/\s+/g, ' ').slice(0, 240)
    throw new Error(said ? `The director model did not return JSON. It said: "${said}${raw.length > 240 ? '…' : ''}"` : 'The director model returned nothing.')
  }
  text = text.slice(start, end + 1)
  const j = JSON.parse(text) as Partial<DirectorOutput> & { scene?: Partial<SceneState>; analysis?: string }
  const s: Partial<SceneState> = j.scene ?? {}
  const str = (v: unknown, d: string): string => (typeof v === 'string' && v.trim() ? v.trim() : d)
  const aspect = j.image?.aspect
  // the user under the name the story gives them is still the user: never cast, and dropped if they were
  const userRole = typeof j.user_role === 'string' ? j.user_role.trim().split('\n')[0].slice(0, 80) : (fallback.userRole ?? '')
  const cast = mergeCast(fallback.cast, j.cast, [...notCast, userRole]).filter((c) => !sameName(c.name, userRole))
  // "subject" | "background" | "absent" (a boolean from a model that ignored the schema still counts)
  const role = j.image?.character as unknown
  const inCast = (name: string): CastMember | undefined => cast.find((c) => c.name.toLowerCase() === name.trim().toLowerCase())
  // a turn sent with video (the caller drops these on any other turn)
  const forVideo = (j.image ?? {}) as Record<string, unknown> & { outfit?: unknown; motion?: unknown; beats?: unknown; shots?: unknown; shot?: unknown; camera?: unknown; last?: unknown }
  // a video from a first picture to a last one: the second picture (the caller drops it on any other turn)
  const staging = (v: unknown): { who: string; place: string; doing: string }[] =>
    Array.isArray(v)
      ? v
          .filter((x) => x && typeof x === 'object')
          .map((x) => ({ who: str(x.who, ''), place: str(x.place, ''), doing: str(x.doing, '') }))
          .filter((x) => x.who && (x.place || x.doing))
          .slice(0, 8)
      : []
  const second = forVideo.last && typeof forVideo.last === 'object' ? (forVideo.last as Record<string, unknown> & { figures?: unknown; view?: unknown; prompt?: unknown }) : undefined
  const lastView: ReferenceView = second?.view === 'back' ? 'back' : second?.view === 'side' ? 'side' : 'front'
  const last = second && str(second.prompt, '') ? { prompt: str(second.prompt, ''), figures: staging(second.figures), view: lastView, ...withAlternate(firstHolding(alts, second)) } : undefined
  const worn = Array.isArray(forVideo.outfit) ? forVideo.outfit.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()).slice(0, 24) : undefined
  // a video in several parts: what happens in each (whether there are as many as the video has parts is the caller's to check)
  const beats = Array.isArray(forVideo.beats) ? forVideo.beats.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()).slice(0, 12) : []
  // the outfit as a form (a model that answered with a plain list, as before the form, is taken at its word)
  const answered = wearOf(j.outfit)
  const wear = answered ? keepRecorded(answered, fallback.wear, !!j.look_changed) : undefined
  // on record: the place's setting for as long as the location is the same, and the world for the whole story
  const location = str(s.location, fallback.location)
  // (a setting that comes back unchanged for another place is the one of the place that was left: none is kept, and the next turn is asked again)
  const moved = !sameText(location, fallback.location)
  const setting = !moved && fallback.setting?.trim() ? fallback.setting.trim() : moved && sameText(str(s.setting, ''), fallback.setting) ? '' : str(s.setting, '')
  const world = fallback.world?.trim() || str((j as { world?: unknown }).world, '')
  return {
    analysis: str(j.analysis, ''),
    beat: str(j.beat, ''),
    guidance: str(j.guidance, ''),
    scene: {
      location,
      time: str(s.time, fallback.time),
      present: str(s.present, fallback.present),
      mood: str(s.mood, fallback.mood),
      description: str(s.description, fallback.description),
      setting: setting || undefined,
      world: world || undefined,
      wear
    },
    scene_changed: !!j.scene_changed,
    look: typeof j.look === 'string' ? j.look.trim() : fallbackLook,
    look_changed: !!j.look_changed,
    outfit: wear ? wornItems(wear).slice(0, 24) : Array.isArray(j.outfit) ? j.outfit.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()).slice(0, 24) : [],
    memory: Array.isArray(j.memory) ? j.memory.filter((x): x is string => typeof x === 'string').slice(0, 16) : fallback.memory,
    cast,
    user_role: userRole,
    image: {
      character: role !== false && role !== 'absent', // anything but an explicit no: the character is in the picture
      background: role === 'background' || undefined,
      // stored under the cast's own spelling of each name
      cast: Array.isArray(j.image?.cast)
        ? [...new Set(j.image.cast.flatMap((x) => (typeof x === 'string' && inCast(x) ? [inCast(x)!.name] : [])))]
        : [],
      figures: staging(j.image?.figures),
      generate: !!j.image?.generate,
      aspect: aspect === 'landscape' || aspect === 'square' || aspect === 'portrait' ? aspect : 'portrait',
      // the first alternate it answered an explicit true for (anything else: the standard path)
      ...withAlternate(firstHolding(alts, j.image as Record<string, unknown> | undefined)),
      view: j.image?.view === 'back' || j.image?.view === 'side' ? j.image.view : 'front',
      user: j.image?.user === true,
      loras: Array.isArray(j.image?.loras) ? j.image.loras.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()).slice(0, 3) : [],
      // the kinds of moment it found the turn to be (the caller keeps those it asked about)
      tags: Array.isArray(j.image?.tags) ? j.image.tags.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim().toLowerCase()).slice(0, 12) : undefined,
      prompt: str(j.image?.prompt, ''),
      outfit: worn,
      // the account as a whole is always there: for a video in parts it is the parts put together
      motion: str(forVideo.motion, '') || beats.join(' ') || undefined,
      beats: beats.length ? beats : undefined,
      ...(firstHolding(alts, forVideo, videoKey) ? { videoAlternate: firstHolding(alts, forVideo, videoKey) } : {}),
      shots: shotsOf(forVideo.shots),
      shot: shotId(forVideo.shot) || undefined,
      camera: cameraOf(forVideo.camera),
      last
    }
  }
}

/** An alternate as a field of a picture: there only when there is one. */
const withAlternate = (name: string | undefined): { alternate?: string } => (name ? { alternate: name } : {})

/** A choice of shots as a model answered it, or nothing when it said neither word. */
export const shotsOf = (v: unknown): VideoShots | undefined => {
  const word = typeof v === 'string' ? v.trim().toLowerCase() : ''
  return word === 'cuts' || word === 'take' ? word : undefined
}

/** Scene snapshot after a director pass. */
export function sceneFrom(out: DirectorOutput): SceneState {
  return { ...out.scene, memory: out.memory, look: out.look, cast: out.cast, userRole: out.user_role || undefined }
}

// ---------------------------------------------------------------- writer

const LENGTH: Record<Settings['openrouter']['replyLength'], string> = {
  short: '1-2 short paragraphs (roughly 60-150 words)',
  medium: '2-4 paragraphs (roughly 150-300 words)',
  long: '4-6 paragraphs (roughly 300-500 words)'
}

/**
 * A turn sent with video: the reply is not only read, it is played as a video of a few seconds. A
 * reply written as any other is often mostly speech, and may stop just before the action its picture
 * is about, which leaves the video a talking head. So on such a turn the writer is told what the reply
 * is for, and how much is said goes by how hard the bodies in it work. An ordinary turn gets none of
 * this: its picture is one instant, and the reply is free to be as talkative as the story wants.
 * The reply keeps its usual length (the owner's choice for T-0054, 2026-12-16): only what happens in
 * it is sized to the video. What is said is what the moment calls for: the video speaks one stretch of
 * it (speechLineFor picks), and the rest is read, like what the camera does not film.
 */
const WRITER_VIDEO_DEFAULT = `- ACTION FIRST: when the moment is physical (a fight, a chase, a leap, a struggle, an embrace, work of the hands), the reply does it. The movement starts in the first sentence and is played through to a clear outcome inside this reply: the blow lands, the door gives, the leap is made. The reply does not stop on the brink, announce what is about to be done, or wait for a signal that was already given.
- WHAT HAPPENS IS WHAT A CAMERA SEES AND A MICROPHONE HEARS: bodies, hands, weapons and objects, impacts, what the others do back. Thoughts, memories, feelings, senses and the place are told around it, as description, never as something more that happens.
- THE HARDER THE BODY WORKS, THE LESS IS SAID. In strenuous action (combat, running, climbing, lifting, a struggle) nobody makes a speech, lays out a plan or explains: at most one short line that can be shouted or gasped in a second or two, and often none at all. The effort is heard as sounds told in the narration, not written as dialogue in quotes: a grunt, a snarl, a sharp breath, a cry cut short, steel ringing, wood splintering, feet on stone.
- In a moment of light movement (walking up, handing something over, sitting down) the character says what the moment calls for, while moving or once the movement ends: a greeting on arriving is followed by what they came to say.
- In a still moment (a conversation, a look, a confession) the character speaks as they would, as fully as on a turn without video, with the movements that go with the words: people do not stand still to talk.
- What happens is as much as the video holds and no more; what is said is what the moment calls for, and the reply around it keeps its usual length.`

const writerVideo = defineRule(
  'writer.video',
  'How the reply itself is written on a turn sent with a video (the send button with the camera). The writer of the story is told in its private notes that this reply will be played as a video of so many seconds, and these bullet lines follow: what that asks of the reply (the action played through inside it, what can be seen and heard) and how much is said for how strenuous the moment is, with effort told as sounds in the narration. The reply is what the director then takes the opening picture, image.motion and the spoken line from, so this block decides what a video of such a turn has to work with. A fixed line after it says how much happens in the reply for the length of this video (so many beats by the pace of the moment), that what is said is what the moment calls for since the video speaks only part of it (at least one line of about as many words as the video holds), and that the reply itself keeps the length the owner set for replies, the rest of it being what the camera does not film (the place, what is felt, sensed or thought); so the block says how such a reply is written and leaves counts and the reply\'s length to that line. A turn sent without video does not get it.',
  WRITER_VIDEO_DEFAULT,
  { steps: ['reply'] }
)

/**
 * How much a reply that is played as a video has happen, for the length of that video: a fixed line
 * after writer.video, which says how such a reply is written and not how much of it there is. The
 * reply is what everything else of the video is taken from, so a reply with two movements in it makes
 * a video of two movements, however long the video is.
 */
function writerVideoSize(seconds: number, length: string): string {
  const pace = videoPace(seconds)
  return `- HOW MUCH HAPPENS IN THIS REPLY: enough to fill about ${secondsText(seconds)} seconds of video, and not much more. ${pace.text}. The reply has that many beats happen, each one something a camera sees, in the order they are seen; with fewer, the video stands still for the rest of its time.
- WHEN LITTLE IS SAID, THE BODY CARRIES THE MOMENT, through the place: the character goes somewhere in it, comes up close or steps back, picks something up or sets it down, sits, leans on something, turns to look at something, each move with a reason in the moment. A hand to the hair or fingers twisting is a small beat at most, never what fills the video.
- HOW MUCH IS SAID: as much as the moment calls for, as on a turn without video. The video speaks only part of it aloud (about ${pace.words} words, chosen from the reply after it is written), and the rest is read like the description around it, so the talk is never cut down to fit the video. A moment of talk (a conversation, a greeting, a confession) is carried by what the characters you write say: several lines, each with the movement or the look that goes with it, and at least one line of some weight (about ${pace.words} words, said in one go) that the video can speak. Light movement (walking up, handing something over, sitting down) has the words said while moving or once the movement ends, a greeting followed by what they came to say. Only effort takes words away: in a fast or strenuous moment a few words or none. Whoever speaks keeps moving while they speak, unless the moment has them stop to say it.
- HOW LONG THE REPLY IS: ${length}, as on any other turn. The count of beats above is for what HAPPENS, not for how long the reply is. The rest of the reply is what the characters you write say (HOW MUCH IS SAID) and what a camera does not film, told around those beats and between them: the place and its light, sounds and smells, what is felt on the skin, what the characters you write feel, want and think, what their faces and bodies give away while they move, listen or speak. Never more that happens to fill the length: no further movement, arrival or change of place beyond the beats above.
- Where a line above speaks of a count or a length of its own (so many sentences, a few seconds, no longer than the video, not the usual length, only what can be said in the video), these lines are what counts for this video: the beats by the count above, what is said by HOW MUCH IS SAID, the reply's length by the line before this one. Where a line above says to leave out (or say little of) thoughts, memories, feelings, senses or the place, that is about what HAPPENS, which a video shows: the reply still tells them, around what happens, as the line before this one says.`
}

/**
 * What the director's model is asked before a reply is written, when replies are planned first: a
 * short plan for the reply, from everything the writer is given for it (its instructions, the card,
 * the scene, the story so far, which ends with the user's latest message). The writer then carries
 * the plan out in its own words. The director's notes of the turn before were written before that
 * message; this is written after it.
 */
export function replyPlanMessages(o: { char: Character; settings: Settings; given: { role: string; content: unknown }[] }): ORMessage[] {
  const user = o.settings.persona.name || 'User'
  const name = o.char.name
  const system = `You plan one reply of an interactive story before it is written. Below is everything the story's writer is given for this reply: its instructions, the characters, the scene, and the story so far, which ends with ${user}'s latest message. You do NOT write the reply. You write a short plan for it, which the writer then carries out in its own words.

Write the plan as plain text, 3 to 6 short lines, no headings, no more than 90 words in all:
- What ${user}'s latest message has already made so (what is done, where everyone is, what is under way): the reply starts from there and does not tell it over.
- What happens in the reply, in order: what ${name} (or whoever ${user} is with) does, how they react, what changes. Stay with what follows directly from the message: one step forward, not a new scene.
- What is said: how many spoken lines, in which manner, about what. Not the words themselves.
- The state they are in while it happens: mood, what they want right now, how it shows in body and voice.
- When the writer's instructions say the reply is played as a video of some seconds: only as much happens as fits in that time. What is said is not cut down to the video (the video speaks only part of it): plan the talk the moment calls for. The plan is about what happens, not about how long the reply is: the writer keeps its usual length.
- When the writer's instructions list the kinds of shot a reply is filmed as (HOW THIS REPLY WILL BE FILMED): the plan's first line is "Filmed as: " and the one kind this reply is, by the word in square brackets before it in that list, exactly as it stands there (several kinds can share the first word of their titles, so the title does not say which), and everything the plan has happen is what that kind shows, from the start of the reply to its end. The lines after it begin inside that kind of moment: for a kind in which people are under way they are under way from the plan's first line, and what was done before they set off (a greeting, a handshake, which the message has usually told already) is not in the plan. Where the moment has more in it than one kind shows (a walk and then what is done on arriving), the plan keeps the part that follows most directly from the message and leaves the rest to the next reply.

Rules for the plan:
- It never has ${user} act, speak, decide or feel anything: only the characters the writer writes.
- It follows the writer's instructions and the characters as they are described, and keeps each character their own person with their own wants.
- It adds no people, places or things the story does not have.
- Answer with the plan only.`
  const given = o.given.map((m) => `[${m.role.toUpperCase()}]\n${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`).join('\n\n')
  return [
    { role: 'system', content: withFrame(o.settings, system) },
    { role: 'user', content: `# WHAT THE WRITER IS GIVEN\n${given}\n\nWrite the plan now.` }
  ]
}

export function writerMessages(opts: {
  char: Character
  settings: Settings
  scene: SceneState
  turns: Turn[]
  /** The director's forward-looking notes from the previous turn (written before the user's latest message). */
  hint?: DirectorOutput
  /** Sent with video: the reply is played as a video of this many seconds, and is written for one (writer.video). */
  video?: { seconds: number }
  /** The tags of the chat: the writer part of the rulesets open for them says what kind of story this is. */
  tags?: string[]
  /**
   * The owner's direction for this turn (TurnGuide), given out of character: what it says of the reply
   * is carried out in it, and what it says of the picture or the video happens in the reply, since
   * those show only what the reply has happen.
   */
  guide?: TurnGuide
  /** The owner's standing direction for this chat (Chat.direction). */
  direction?: string
  /** A plan for this reply, written after the user's latest message (replyPlanMessages): the writer carries it out. */
  plan?: string
}): ORMessage[] {
  const { char, settings, scene, turns, hint, guide } = opts
  const plan = opts.plan?.trim()
  const kind = rulesets.stack(opts.tags, 'writer')
  const shown = guideLines(guide, !!opts.video)
  const firstLast = !!opts.video && !!guide?.firstLast
  const user = settings.persona.name || 'User'
  const m = (t: string): string => macros(t, char, settings)
  // sent with video: what the kinds of shot say to the writer, since the director films what the reply has happen
  // (every shot offered, also for a reply that has a plan: the plan names the one, and the list says what it is)
  const filmedAs = shots.shotReplyRules(shotCardsFor({ video: !!opts.video, guide, direction: opts.direction, chatTags: opts.tags }, settings), user)

  const role = scene.userRole?.trim() || ''
  let system = `You are ${char.name}, and you voice every other character except ${user}${role ? ` (who plays "${role}")` : ''}, in an ongoing, immersive roleplay with ${user}. Write only the next reply.

Rules:
- Stay fully in character. Write in third person, present or past tense consistently with the story so far.
- Put actions and narration in *asterisks* and spoken dialogue in "double quotes".
- HARD RULE — ${user}'S CHARACTER IS NEVER YOURS TO WRITE. ${user} is played by a human: ${
    role
      ? `in this story ${user} is "${role}", so "${role}" and ${user} are the same person.`
      : `${user} is whoever ${user}'s own messages speak as ("I sit down", "I ask her"), under whatever name or title the story gives them.`
  } Your reply never contains anything that person does, says, thinks, feels, decides or notices: no line of dialogue for them, no gesture, no movement, no look, no pause, no reaction, not even a tapping finger or a raised eyebrow, and no summary of what they did in their last message. Other characters may look at them, speak to them and react to what they ALREADY did in their own message; nothing more. If the scene now needs ${user}${role ? ` (${role})` : ''} to act or answer, the reply ENDS there and waits. A short reply that stops is always right; a reply that plays ${user}'s part is always wrong, whatever any note or suggestion says.
- Show, don't tell: concrete sensory detail, body language, subtext. Vary sentence rhythm; avoid repeating phrases from earlier replies.
- Length: ${LENGTH[settings.openrouter.replyLength]}.
- You carry the story: respond to what ${user} just did or said, and move things forward a little in every reply (a reaction, a reveal, an escalation, a small complication). Characters have their own wants and agency. Keep continuity with the scene notes: place, time and clothing stay as they are unless this reply changes them, and when it changes them, show it happening.
- The story is not limited to ${char.name}. Follow ${user}: when they walk away from ${char.name}, or ${char.name} is gone, the reply belongs to whoever ${user} is with now. Narrate those characters in third person, and do not bring ${char.name} back or write ${char.name}'s thoughts unless the story does.
- When ${user} approaches or addresses someone new, bring that person to life as a distinct individual: show concretely what they look like and what they wear (with colours), how they speak and carry themselves, and their name if they would offer it. They will be remembered from this reply on.
- No out-of-character commentary, no headings, no notes.

${cardBlock(char, settings, currentLook(scene, char))}`

  const others = castBlock(scene.cast)
  if (others)
    system += `\n\n# Other characters in this story\n${others}\n\nThese people are already established. Whenever one of them is in the scene you write them too, true to this appearance, outfit and personality.`

  if (char.systemPrompt?.trim()) system += `\n\n# Author instructions\n${m(char.systemPrompt)}`
  if (char.exampleDialogue?.trim()) system += `\n\n# Example of ${char.name}'s voice\n${m(char.exampleDialogue)}`
  system += globalBlock(settings) + chatBlock(opts.direction)

  const msgs: ORMessage[] = [{ role: 'system', content: withFrame(settings, system) }]
  for (const t of turns) msgs.push({ role: t.role, content: t.content })

  const note = [
    `[Private notes for your next reply — never mention them]`,
    `The scene as it stands before your reply:\n${sceneBlock(scene, char)}`,
    (hint?.beat || hint?.guidance) &&
      `The director's idea of where the story could go, written BEFORE ${user}'s latest message. ${user}'s message always wins: use only what still fits, and only what it says about the characters you write. Anything it suggests ${role || user} might do is ${user}'s to decide, not yours to write.\n${[hint.beat, hint.guidance].filter(Boolean).join('\n')}`,
    char.systemPrompt?.trim() && `Author's standing instructions (always apply):\n${m(char.systemPrompt)}`,
    settings.openrouter.globalInstructions?.trim() && `User's standing instructions (always apply):\n${settings.openrouter.globalInstructions.trim()}`,
    opts.direction?.trim() && `User's standing direction for THIS chat (always applies in it, and wins over the instructions above where they differ):\n${opts.direction.trim()}`,
    // what kind of story this chat is, by its tags
    kind.text && `THE KIND OF STORY THIS IS: ${tagsLine(rulesets.library(), [...new Set(kind.from.flat())])}. Standing rules for a story of this kind (always apply):\n${kind.text}`,
    // sent with video: what the reply is for, after the standing instructions so that it is read as this turn's own
    opts.video &&
      `THIS TURN WAS SENT WITH A VIDEO. Your reply will be played as a video of about ${secondsText(opts.video.seconds)} seconds, which starts where ${user}'s message left things and shows what your reply has happen. So this reply is written to be watched and heard:\n${writerVideo().trim()}\n${writerVideoSize(opts.video.seconds, LENGTH[settings.openrouter.replyLength])}\n- None of this moves the hard rule: where the next move really is ${role || user}'s own, the reply still ends there.`,
    filmedAs,
    // the owner's direction for this turn: this turn's own, so after everything that stands
    guide?.reply &&
      `DIRECTION FOR THIS REPLY, from the person who plays ${user}, given out of character. It is an instruction to you about what this reply has happen, and not something ${role || user} said or did in the story: no character heard it, and the reply never mentions it or answers it. Carry it out as part of the story, in the characters' own voices and manner:\n${guide.reply}`,
    // a plan for this turn, made after the message: this turn's own, like a direction of the owner's, whose place it takes when there is none
    plan &&
      !guide?.reply &&
      `PLAN FOR THIS REPLY, made out of character after ${user}'s latest message. It is an instruction to you about what this reply has happen, and not something anyone said or did in the story: no character heard it, and the reply never mentions it or answers it. Carry it out as part of the story, in the characters' own voices and manner. It never moves the hard rule: it is carried out by the characters you write, and where it would need ${role || user} to act or speak, the reply stops there:\n${plan}`,
    shown &&
      `THE ${opts.video ? 'VIDEO' : 'PICTURE'} OF THIS REPLY HAS BEEN DIRECTED by the person who plays ${user}, out of character:\n${shown}\nA ${opts.video ? 'video' : 'picture'} of a reply shows only what the reply has happen. So whatever of this is an action, a pose, a place or an expression is in your reply, plainly${
        firstLast
          ? ': the reply starts from how the first picture has things, has happen what leads from the one to the other, and ends as the last picture has them'
          : opts.video
            ? ', in the order given'
            : ''
      }. What it says about the camera, the framing or the look of the picture is for the director and stays out of your text.`,
    (guide?.reply || shown) && `A direction never moves the hard rule: it is carried out by the characters you write, and where it would need ${role || user} to act or speak, the reply stops there.`,
    // the reply's length once more, near the end: the replies before it in the story are no measure of it (T-0054)
    `LENGTH OF THIS REPLY: ${LENGTH[settings.openrouter.replyLength]}, however long or short the replies before it in the story are${
      opts.video ? ', with what happens sized to the video as above, and as much said as the moment calls for' : ''
    }${guide?.reply ? ', unless the direction for this reply asks for another length' : ''}. A reply that has to stop where ${role || user} must act stops there, at whatever length.`,
    // last, where it weighs most
    `HARD RULE, above everything else here: ${role ? `${role} is ${user}'s own character. ` : ''}Write nothing that ${role || user} does, says, thinks or feels in this reply. Only the other characters act and speak; stop where ${role || user} has to.`
  ]
    .filter(Boolean)
    .join('\n')
  msgs.push({ role: 'system', content: note })
  return msgs
}

// ---------------------------------------------------------------- character images

const captionSystem = (style: string, settings: Settings, extra = ''): string =>
  withFrame(
    settings,
    `You write image captions for ${captionModel(settings)}. Output only the caption — no preamble, no quotes, no notes.\n\n${captionRules(undefined, picturePack(settings))}\n- Art style: ${style}.${extra ? `\n${extra}` : ''}`
  )

/** Caption for a neutral, plain-background reference that pins down the character's identity. */
export function referenceMessages(char: Character, settings: Settings, sourceCaption?: string): ORMessage[] {
  const style = char.imageStyle?.trim() || 'cinematic digital painting'
  const look = macros(char.appearance, char, settings)
  const task = `Write the caption for a CHARACTER REFERENCE image of this character, used to keep them consistent across every later picture.

The reference must show: the character standing upright, facing the camera, in a relaxed neutral pose with both arms resting at their sides and a calm, subtle version of their usual expression; framed from just above the head down to mid-thigh, centered; in front of a plain, seamless light-grey studio backdrop with nothing else in the frame; soft, even, diffused front lighting with a gentle rim light.

BASE LAYER, NOT AN OUTFIT: the reference is a neutral base for dressing the character in any outfit later (including strapless and open-shoulder clothing). Dress them ONLY in a plain, seamless, nude-toned strapless balconette bra with structured cups and matching plain briefs, close to their skin tone — no straps, no logos, no patterns, no other clothing, no jewelry, no accessories. (Not a bandeau or tube top: those flatten the bust and erase the character's proportions.) Describe this base layer in one short, matter-of-fact clause. Never describe any other garment.

The reference exists to pin down the body as much as the face: state the figure and body proportions (bust, waist, hips, height, build) in the opening sentence, with the exact size words from the description. Give the face and hair two sentences here instead of one: this caption is where the identifying words are fixed for every later picture.`

  const source = sourceCaption?.trim()
    ? `

SOURCE CAPTION — this rendered the character's existing thumbnail:
"""
${sourceCaption.trim()}
"""
Copy every phrase that describes the person's body — age, figure and proportions, build, face, eyes, eyebrows, nose, lips, skin, freckles or marks, makeup, hair — VERBATIM from the source caption, in the same order, and keep its opening medium phrase and its palette/texture/grain wording. Drop everything about clothing, accessories, pose, gestures, background, setting, props, camera and lighting, and replace it per the spec above. Use APPEARANCE for body details the source never shows or understates (e.g. build below the frame, bust and hip size) — when APPEARANCE gives a body size, it wins over the source — never for clothing.`
    : `

Build the person's description from APPEARANCE, as concrete visual facts about their figure and proportions, face and hair — ignore its clothing.`

  return [
    { role: 'system', content: captionSystem(style, settings) },
    { role: 'user', content: `${task}${source}\n\nAPPEARANCE:\n${look || '(none)'}` }
  ]
}

const TURNAROUND_SPEC: Record<TurnaroundView, string> = {
  back: `a FULL REAR VIEW: the character standing upright with their back to the camera, their whole body and head turned straight away from it, the back of the head toward the camera, both arms resting at their sides, weight even on both feet. The camera sees the back of the head, the hair from behind (how it falls down the back, the parting), the nape, shoulder blades, back, waist, hips and buttocks, and the backs of the legs`,
  side: `a STRICT SIDE VIEW, a full profile: the character standing upright, the whole body and head turned 90 degrees to face the left edge of the frame, the left side of their body toward the camera, head level, looking straight ahead toward the left edge. The camera sees the left side of the head: the left ear, the hair from the side, and the outline of forehead, nose, lips and chin against the backdrop; and the side silhouette of the bust, waist, hips, buttocks and legs, the left arm resting at their side`
}

const TURNAROUND_OPENING: Record<TurnaroundView, string> = {
  back: '"rear view of ..., standing with her back to the camera"',
  side: '"side view of ..., standing in full profile facing the left edge of the frame"'
}

/**
 * Caption for a turnaround of the reference (back or side profile): the front reference's caption
 * with the same person, base layer, backdrop, light, framing and medium, only the angle changed.
 */
export function referenceViewMessages(char: Character, settings: Settings, view: TurnaroundView): ORMessage[] {
  const style = char.imageStyle?.trim() || 'cinematic digital painting'
  const task = `Rewrite this CHARACTER REFERENCE caption into the caption for its ${view === 'back' ? 'BACK VIEW' : 'SIDE PROFILE'}: the same person in the same reference setup, only turned. The front reference image is given to the image model alongside the caption, so the person must stay exactly the same.

FRONT REFERENCE CAPTION:
"""
${char.referencePrompt?.trim() || '(none)'}
"""

The new image shows ${TURNAROUND_SPEC[view]}.

Keep VERBATIM from the front caption, in the same order: the opening medium phrase, every phrase about the person's age, figure, body proportions (bust, waist, hips, height, build) and skin, the hair (colour, length, cut, how it falls), the base-layer clause, the backdrop, the lighting, the framing (just above the head down to mid-thigh, centered), and the palette/texture/grain wording. Change only the pose and the viewing angle. The image model turns people toward the camera unless told otherwise, so the angle must be unmistakable: the opening sentence names it right after the medium and shot (e.g. ${TURNAROUND_OPENING[view]}); one sentence of its own describes the pose and exactly what of the head the camera sees; and the closing sentence restates the angle. ${
    view === 'back'
      ? 'Leave out every word about the face, eyes, eyebrows, nose, lips, makeup, expression or gaze — do not mention them at all, not even as hidden (the model draws the nouns it reads). Keep the hair and figure wording, describe the hair as seen from behind, and the base layer as seen from behind (the band and back of the bra, the back of the briefs).'
      : 'Keep the face wording that a profile still shows (nose, lips, chin, eyebrows, eyelashes, cheekbones, makeup, complexion), described as seen from the side; leave out what it cannot show (eye colour seen head-on, symmetry, a gaze at the camera) without mentioning it.'
  } Never add clothing, props or anything else.`
  return [
    { role: 'system', content: captionSystem(style, settings) },
    { role: 'user', content: task }
  ]
}

/**
 * Caption for the character's thumbnail: their opening scene. With a reference, its identity wording
 * is locked; without one, the person is described from the physical description, as a reference
 * caption would describe them.
 */
export function thumbnailMessages(char: Character, settings: Settings): ORMessage[] {
  const style = char.imageStyle?.trim() || 'cinematic digital painting'
  const m = (t: string): string => macros(t, char, settings)
  const reference = char.referencePrompt?.trim()
  const identity = reference
    ? `REFERENCE CAPTION — rendered the character's reference image:
"""
${reference}
"""
Reuse the reference caption's own identifying words for the person's figure and body proportions, face, eyes, hair, complexion, makeup and build (the same adjectives and nouns, proportions in the opening sentence; where the wording rules for this picture forbid a word, use what they say instead) and keep its opening medium phrase and texture/grain wording. Dress them per APPEARANCE unless the scenario clearly implies otherwise — never in the reference's base-layer underwear — naming every garment with its specific colour (choose fitting colours where APPEARANCE gives none). Replace the pose, backdrop and studio lighting entirely.`
    : `This character has no reference image yet, so this caption is the first that describes them. Build the person from APPEARANCE as concrete visual facts: the figure and body proportions (height, build, shoulders, chest or bust, waist, hips) in the opening sentence with the exact size words APPEARANCE uses, then the face, eyes, hair, complexion, makeup and apparent age (where the wording rules for this picture forbid a word, use what they say instead). Dress them per APPEARANCE unless the scenario clearly implies otherwise, naming every garment with its specific colour (choose fitting colours where APPEARANCE gives none).`
  return [
    { role: 'system', content: captionSystem(style, settings, captionWordingLines(settings, null).replace(/^\n/, '')) },
    {
      role: 'user',
      content: `Write the caption for this character's THUMBNAIL: key art of them in their opening scenario — the single most evocative moment, with the character prominent (portrait composition, medium or medium-close shot), an expressive pose and expression true to their personality, and a setting, light and palette that sell the scenario.

${identity}

APPEARANCE:
${m(char.appearance) || '(none)'}

PERSONALITY:
${m(char.personality).slice(0, 1500) || '(none)'}

SCENARIO:
${m(char.scenario) || '(none)'}

FIRST MESSAGE:
${m(char.firstMessage).slice(0, 1200) || '(none)'}`
    }
  ]
}

/**
 * Caption for the neutral reference of the user's persona: the character reference's setup, with a
 * base layer that suits whoever the persona is.
 */
export function personaReferenceMessages(persona: Persona, style: string, settings: Settings): ORMessage[] {
  const task = `Write the caption for a CHARACTER REFERENCE image of this person, used to keep them consistent across every later picture.

The reference must show: the person standing upright, facing the camera, in a relaxed neutral pose with both arms resting at their sides and a calm, neutral expression; framed from just above the head down to mid-thigh, centered; in front of a plain, seamless light-grey studio backdrop with nothing else in the frame; soft, even, diffused front lighting with a gentle rim light.

BASE LAYER, NOT AN OUTFIT: the reference is a neutral base for dressing the person in any outfit later. Dress them ONLY in plain, seamless, close-fitting underwear near their own skin tone, as suits their body: a man only in plain fitted boxer briefs; a woman in a plain strapless balconette bra with structured cups and matching plain briefs. No logos, no patterns, no other clothing, no jewelry, no accessories. Describe this base layer in one short, matter-of-fact clause. Never describe any other garment.

The reference exists to pin down the body as much as the face: state the figure and body proportions (height, build, shoulders, chest or bust, waist, hips) in the opening sentence, with the exact size words from the description. Give the face and hair two sentences here instead of one: this caption is where the identifying words are fixed for every later picture.

Build the person's description from APPEARANCE, as concrete visual facts about their figure and proportions, face and hair — ignore its clothing.`
  return [
    { role: 'system', content: captionSystem(style, settings) },
    { role: 'user', content: `${task}\n\nAPPEARANCE:\n${persona.appearance.trim() || '(none)'}` }
  ]
}

/**
 * Caption for the user's persona in one character's scenario, dressed for the role they play with that
 * character. `settings` holds the persona in effect with this character.
 */
export function personaSceneMessages(char: Character, settings: Settings): ORMessage[] {
  const style = char.imageStyle?.trim() || 'cinematic digital painting'
  const p = settings.persona
  const user = p.name || 'User'
  const m = (t: string): string => macros(t, char, settings)
  return [
    { role: 'system', content: captionSystem(style, settings, captionWordingLines(settings, null).replace(/^\n/, '')) },
    {
      role: 'user',
      content: `Write the caption for a picture of ${user}, the user's own character in this story: ${user} alone, as they appear when ${char.name}'s scenario begins, in the role they play with ${char.name}. One figure only (${char.name} is not in the picture). Portrait composition, medium shot from just above the head to mid-thigh, ${user} facing the camera in a natural pose that fits the role, in the scenario's own setting, light and palette.

REFERENCE CAPTION — rendered ${user}'s reference image:
"""
${p.referencePrompt?.trim() || '(none)'}
"""
Reuse the reference caption's own identifying words for the person's figure and body proportions, face, eyes, hair, complexion and build (the same adjectives and nouns, proportions in the opening sentence; where the wording rules for this picture forbid a word, use what they say instead). Open with this story's art style as the medium, not the reference's. Dress them for their ROLE: what the role and the scenario say or clearly imply they wear, otherwise the outfit in APPEARANCE — never the reference's base-layer underwear — naming every garment with its specific colour (choose fitting colours where none is given). Replace the pose, backdrop and studio lighting entirely.

${user}'S APPEARANCE:
${p.appearance.trim() || '(none)'}

${user}'S ROLE WITH ${char.name}:
${p.description.trim() || '(not stated: take it from the scenario)'}

${char.name} (context only; not in the picture):
${[char.tagline, m(char.personality).slice(0, 800)].filter(Boolean).join('\n') || '(none)'}

SCENARIO:
${m(char.scenario) || '(none)'}

FIRST MESSAGE:
${m(char.firstMessage).slice(0, 1200) || '(none)'}`
    }
  ]
}

export const DESCRIBE_INSTRUCTION =
  'Describe the person in this image as an English image-generation caption, in 8 to 10 short, literal, declarative sentences (90-150 words). Sentence 1: the medium, the shot size and the subject with apparent age, build and figure (e.g. "Cinematic photograph, medium shot of a slim young woman ..."). Then, one topic per sentence: each garment with colour, fit and material, and accessories; hair (colour, length, cut, how it falls); eyes, eyebrows, nose and lips; complexion, freckles or marks, makeup; pose and expression; and finally the rendering style, palette, lighting and texture. Concrete visual facts only.'

// ---------------------------------------------------------------- character card assistant

const words = (t: string): string[] => t.toLowerCase().match(/[\p{L}\p{N}']{3,}/gu) ?? []

interface FieldGuide {
  label: string
  /** How the app uses the field. Context only — never a target to rewrite toward. */
  purpose: string
  /** Formatting conventions a minimal edit may apply. */
  format: string
  /** What "Add" may contribute, at most. */
  addLimit: string
  /** Narrative fields get a tighter growth budget. */
  narrative: boolean
  rules?: string
}

export const FIELD_GUIDE: Record<AssistField, FieldGuide> = {
  tagline: {
    label: 'Tagline',
    purpose: 'One hook line shown under the name in the gallery.',
    format: 'One line, no surrounding quotes.',
    addLimit: 'a few words of specificity',
    narrative: true
  },
  tags: {
    label: 'Tags',
    purpose: 'Genre/theme tags for the gallery.',
    format: 'A comma-separated list, lowercase, each tag 1-3 words. Output ONLY the list.',
    addLimit: 'missing tags, up to 8 in total',
    narrative: false
  },
  appearance: {
    label: 'Physical description',
    purpose:
      'Sent to the image model with every scene and to the writer. The image model needs concrete visual facts: their heritage where they have one (a face holds from picture to picture by it, and drifts with a skin colour alone), figure and body proportions with explicit size words, face, eyes, hair (colour, length and texture), skin, marks/tattoos, makeup, and the default outfit garment by garment.',
    format: 'Third person, plain descriptive prose or short labelled lines, concrete visual words.',
    addLimit:
      'a few concrete visual details for anything the image model needs but the text leaves out (e.g. eye color, skin tone, their heritage, the texture of their hair, height, an outfit garment), stated plainly',
    narrative: false,
    rules: 'Keep every size word exactly as written (e.g. "very tall, broad-shouldered" stays "very tall, broad-shouldered").'
  },
  personality: {
    label: 'Personality & background',
    purpose: 'Tells the director and writer who {{char}} is: traits, wants, how they speak and act, background, how they relate to {{user}}.',
    format: 'Prose or short lines; {{char}}/{{user}} placeholders are fine.',
    addLimit: 'one or two short sentences for anything clearly implied but unstated (e.g. how they speak), in the author\'s own register',
    narrative: false
  },
  scenario: {
    label: 'Scenario',
    purpose: 'The opening situation the director turns into the first scene: where, when, what is happening, the relationship between {{char}} and {{user}}.',
    format: 'Present tense prose.',
    addLimit: 'one or two short sentences that make the setting or situation concrete',
    narrative: true,
    rules: "Never decide {{user}}'s actions, words or feelings beyond the premise."
  },
  firstMessage: {
    label: 'First message',
    purpose: "{{char}}'s opening message, shown as the first reply in every new chat.",
    format: 'Roleplay format: narration and actions in *asterisks*, spoken dialogue in "double quotes".',
    addLimit: 'one to three short sentences of grounding (a concrete sensory detail, a beat of body language) placed where the text is sparse',
    narrative: true,
    rules:
      "Only {{char}} acts and speaks. NEVER write {{user}}'s dialogue, actions, thoughts, feelings or decisions — {{user}} may be seen or addressed, never voiced. Keep the author's point of view, tense, setting and events in their order. No new dialogue lines."
  },
  exampleDialogue: {
    label: 'Example dialogue',
    purpose: "Sample exchanges that teach the writer {{char}}'s voice.",
    format: 'Blocks starting with <START>, lines prefixed "{{user}}:" and "{{char}}:", actions in *asterisks*.',
    addLimit: 'at most one short additional exchange if there is only one',
    narrative: true
  },
  systemPrompt: {
    label: 'Author instructions',
    purpose: 'Rules for the director and writer about this character or story.',
    format: 'Short imperative bullet points.',
    addLimit: 'a rule only where the card clearly implies one that is missing',
    narrative: false
  },
  imageStyle: {
    label: 'Image style',
    purpose: 'Medium/style phrase that opens every image caption for the picture model.',
    format: '3-12 words describing medium, look and texture only — no subject.',
    addLimit: 'a word or two of medium/texture specificity',
    narrative: false
  }
}

export function assistMessages(char: Character, field: AssistField, mode: AssistMode, settings: Settings): ORMessage[] {
  const f = FIELD_GUIDE[field]
  const current = (field === 'tags' ? char.tags.join(', ') : String(char[field] ?? '')).trim()
  const others = (Object.keys(FIELD_GUIDE) as AssistField[])
    .filter((k) => k !== field)
    .map((k) => {
      const v = k === 'tags' ? char.tags.join(', ') : String(char[k] ?? '')
      return v.trim() ? `## ${FIELD_GUIDE[k].label}\n${v.trim()}` : ''
    })
    .filter(Boolean)
    .join('\n\n')
  const anchor =
    field === 'appearance' && (char.referencePrompt || char.avatarPrompt)
      ? `\n\n## Caption that rendered this character's ${char.referencePrompt ? 'reference image' : 'thumbnail'} (evidence of how they look)\n${char.referencePrompt || char.avatarPrompt}`
      : ''

  const minimal = `- Keep the author's sentences, their order, wording, voice, tense and point of view. The result should read as the author's own text, lightly cleaned.
- Allowed: fix spelling, grammar and punctuation; apply the field's formatting conventions; make an unclear reference explicit for the models (e.g. a bare "him" that means the user's character becomes {{user}}); split a run-on sentence.
- Not allowed: new events, new dialogue, new description or sensory detail, new facts, rephrasing for style, "improving" the prose, or changing what anyone says.
- Never swap a name, place, object or any other noun for a different one, and never "reconcile" the text with the rest of the card: the author's wording wins even where it seems inconsistent.`

  let task: string
  if (!current) {
    task = `The field is empty. Write a SHORT version from the rest of the card, following the field's conventions. Keep it brief and plain — the author will extend it themselves.`
  } else if (mode === 'optimize') {
    task = `MINIMAL EDIT. Treat the text as the author's near-final writing.
${minimal}
- Length stays within about 15% of the original. If the text is already clear, return it almost unchanged.`
  } else {
    task = `INFILL. The author wrote sparse intent; fill in only what is missing, without redirecting it.
${minimal.replace('- Not allowed:', '- Outside the additions below, not allowed:')}
- Keep EVERY one of the author's sentences, in order (lightly cleaned as above).
- Then add at most ${f.addLimit}${anchor ? ', using the caption below as evidence' : ''}. Additions must follow directly from what the author wrote and the rest of the card — elaborate their intent, never change it: no new plot events, characters, locations or dialogue lines.
- ${
      f.narrative && words(current).length < 120
        ? `The text is sparse (${words(current).length} words): DO add one to three short sentences of infill, woven in where the author's intent is thinnest.`
        : 'If nothing important is missing, add nothing.'
    }`
  }

  const example =
    f.narrative && current
      ? `

# Calibration example (a different field, same idea)
Author: She looks up from the book. "Oh. its you"
Minimal edit: *She looks up from the book.* "Oh. It's you."
Infill: *She looks up from the book, a finger holding her place.* "Oh. It's you."`
      : ''

  return [
    {
      role: 'system',
      content: withFrame(
        settings,
        `You are a careful copy editor for character cards in an AI roleplay app. You edit ONE field and respect the author's writing: their content and intent always win over any idea of an "ideal" field. Output only the field text — no heading, no surrounding quotes, no commentary. Keep {{char}} and {{user}} placeholders as placeholders. Preserve the author's themes and intensity exactly; never tone anything down.`
      )
    },
    {
      role: 'user',
      content: `# Character: ${char.name || '(unnamed)'}

# Field: ${f.label}
Purpose (context only, NOT a target to rewrite toward): ${f.purpose}
Conventions: ${f.format}${f.rules ? `\nRules: ${f.rules}` : ''}

# Author's current text
"""
${current || '(empty)'}
"""

# Task
${task}${example}

# Rest of the card (context only)
${others || '(nothing else yet)'}${anchor}`
    }
  ]
}

// ---------------------------------------------------------------- edit guardrail


export interface EditCheck {
  ok: boolean
  kept: number // share of the author's distinct words still present
  growth: number // output length / input length
  feedback: string
}

/** Measures how much of the author's text survived an assist pass, against the mode's budget. */
export function checkEdit(original: string, output: string, field: AssistField, mode: AssistMode): EditCheck {
  const src = new Set(words(original))
  if (src.size < 4 || field === 'tags') return { ok: true, kept: 1, growth: 1, feedback: '' }
  const out = new Set(words(output))
  let hit = 0
  for (const w of src) if (out.has(w)) hit++
  const kept = hit / src.size
  const growth = output.length / Math.max(1, original.length)
  const f = FIELD_GUIDE[field]
  const minKept = mode === 'optimize' ? 0.8 : 0.85
  const maxLen =
    mode === 'optimize'
      ? Math.max(original.length * 1.3, original.length + 80)
      : f.narrative
        ? Math.max(original.length * 1.6, original.length + 300)
        : Math.max(original.length * 2.2, original.length + 500)
  const problems: string[] = []
  if (kept < minKept) problems.push(`only ${Math.round(kept * 100)}% of the author's words survived (need ${Math.round(minKept * 100)}%+): you rewrote instead of editing`)
  if (output.length > maxLen) problems.push(`it grew to ${growth.toFixed(1)}× the original length (limit ${(maxLen / Math.max(1, original.length)).toFixed(1)}×)`)
  return {
    ok: problems.length === 0,
    kept,
    growth,
    feedback: problems.length
      ? `That changed too much: ${problems.join('; ')}. Start again from the author's text and keep their sentences word for word${
          mode === 'expand' ? ', adding only the few small additions allowed' : ', changing only what the minimal-edit rules allow'
        }. Output only the field text.`
      : ''
  }
}

// ---------------------------------------------------------------- character variants

/** Rewrites one field of a source character for a variant, applying only the described differences. */
export function variantMessages(opts: {
  source: Character
  variantName: string
  field: AssistField
  change: string
  allChanges: { label: string; change: string }[]
  settings: Settings
}): ORMessage[] {
  const { source, variantName, field, change, allChanges, settings } = opts
  const f = FIELD_GUIDE[field]
  const original = field === 'tags' ? source.tags.join(', ') : String(source[field] ?? '')
  // variantName is the variant's name in chats (its card name may differ, e.g. "Hypno Emmie")
  const inStoryName = variantName.trim()
  const renamed = inStoryName && inStoryName !== source.name
  const others = allChanges.filter((c) => c.label !== f.label)
  return [
    {
      role: 'system',
      content: withFrame(
        settings,
        `You write character cards for an AI roleplay app. You are making a VARIANT of an existing character: the same core character, changed only in the ways the author describes. You rewrite ONE field. Output only the field text — no heading, no quotes around it, no commentary. Keep {{char}} and {{user}} placeholders as placeholders.`
      )
    },
    {
      role: 'user',
      content: `# Field: ${f.label}
Purpose: ${f.purpose}
Conventions: ${f.format}${f.rules ? `\nRules: ${f.rules}` : ''}

# Original (${source.name})
"""
${original.trim() || '(empty)'}
"""

# What's different in the variant (the author's notes — may be brief)
${change.trim()}

# Task
Rewrite the original so it describes the variant.${renamed ? '' : ` Keep calling the character ${source.name}.`} Apply the differences fully and resolve anything in the original that contradicts them in favour of the differences — e.g. if the variant is "not guarded", remove guardedness and adjust behaviour that followed from it. Keep everything the notes don't touch as close to the original as possible, including its style, structure and rough length.${
        renamed ? ` The variant is named "${inStoryName}" (the original is "${source.name}"): use the new name wherever the original uses the old one.` : ''
      }${
        others.length
          ? `\n\n# Other differences in this variant (for consistency only — do not describe them in this field unless they belong here)\n${others
              .map((o) => `- ${o.label}: ${o.change}`)
              .join('\n')}`
          : ''
      }`
    }
  ]
}

// ---------------------------------------------------------------- whole-card revisions

export const REVISE_LABELS: Record<ReviseField, string> = {
  ...(Object.fromEntries(Object.entries(FIELD_GUIDE).map(([k, v]) => [k, v.label])) as Record<AssistField, string>),
  referencePrompt: 'Identity caption (from the reference image; copied into every scene image)'
}

export const reviseFieldText = (char: Character, field: ReviseField): string =>
  field === 'tags' ? char.tags.join(', ') : String((char as unknown as Record<string, unknown>)[field] ?? '')

export const REVISE_PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['plan', 'impacted'],
  properties: {
    plan: { type: 'string', description: 'The one replacement applied everywhere, concrete and consistent.' },
    impacted: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['field', 'reason'],
        properties: { field: { type: 'string' }, reason: { type: 'string' } }
      }
    }
  }
} as const

export function cardDump(char: Character, fields: ReviseField[]): string {
  return fields
    .map((f) => {
      const v = reviseFieldText(char, f).trim()
      return v ? `## ${f} — ${REVISE_LABELS[f]}\n${v}` : ''
    })
    .filter(Boolean)
    .join('\n\n')
}

/** Pass 1: which fields does the instruction touch, and what single replacement applies everywhere? */
export function revisePlanMessages(char: Character, fields: ReviseField[], instruction: string, replacement: string, settings: Settings): ORMessage[] {
  return [
    {
      role: 'system',
      content: withFrame(
        settings,
        'You edit character cards for an AI roleplay app. The author gives one revision instruction for the whole card. Decide which fields it affects and the single, concrete replacement to use everywhere, so all fields stay consistent. Respond with ONLY a JSON object: {"plan": string, "impacted": [{"field": string, "reason": string}]}.'
      )
    },
    {
      role: 'user',
      content: `# Character: ${char.name || '(unnamed)'}

# The card
${cardDump(char, fields)}

# Revision
${instruction.trim()}

# Replace with
${replacement.trim() || '(not specified — choose something that fits the character and the rest of the card)'}

# Task
1. "impacted": every field (use the field keys shown after ##) that contains anything the revision touches — directly or by implication (e.g. removing homelessness also touches ratty, worn or dirty clothing, sleeping rough, panhandling, related fears or backstory, and scenes set on the street). Give a one-sentence reason each. Leave out fields with nothing to change.
2. "plan": the concrete replacement, stated once, that every rewritten field will follow (e.g. "She rents a small studio above a bakery and works there part-time; her clothes are simple but clean; scenes happen in the bakery and a nearby park on a mild evening.").${replacement.trim() ? ' Build it from the author\'s "Replace with".' : ''}`
    }
  ]
}

/** Pass 2: rewrite one affected field, following the shared plan and leaving unrelated content alone. */
export function reviseFieldMessages(char: Character, field: ReviseField, instruction: string, replacement: string, plan: string, settings: Settings): ORMessage[] {
  const guide = field === 'referencePrompt' ? undefined : FIELD_GUIDE[field]
  return [
    {
      role: 'system',
      content: withFrame(
        settings,
        'You revise ONE field of a character card. Output only the new field text — no heading, no quotes around it, no commentary. Keep {{char}} and {{user}} placeholders as placeholders.'
      )
    },
    {
      role: 'user',
      content: `# Field: ${REVISE_LABELS[field]}
${guide ? `Purpose: ${guide.purpose}\nConventions: ${guide.format}${guide.rules ? `\nRules: ${guide.rules}` : ''}` : 'This caption is copied word for word into every scene image prompt to keep the character looking the same. Keep its structure and every unrelated phrase (face, body proportions, eyes, makeup, medium and lighting wording) exactly as is.'}

# Current text
"""
${reviseFieldText(char, field).trim()}
"""

# Revision (applies to the whole card)
${instruction.trim()}

# Replacement plan (follow it, so every field agrees)
${plan.trim()}${replacement.trim() ? `\n\n# The author's "Replace with"\n${replacement.trim()}` : ''}

# Task
Rewrite the field so nothing the revision removes remains — including indirect traces — and use the plan wherever something needs replacing. Keep everything unrelated to the revision as close to the original as possible: wording, structure, tone and rough length.`
    }
  ]
}

/** How long a new card's first message is, by how much the author let the model add (generateCharacter). */
export const OPENING_LENGTH: Record<Flourish, string> = {
  none: '40-90 words, saying only what the plan and the card have',
  some: '90-160 words',
  lot: "180-320 words, grounded in the senses and in body language, with the character's voice unmistakable from the first line"
}

/**
 * What the story's writer is given to write a card's first message, the opening reply of every new
 * chat with the card: it is written as the writer writes every later reply (the same rules, the card,
 * the author's instructions and example voice, the user's instructions for every story and the rules
 * for the kind of story a new chat is), so that the opening reads like the story that follows it.
 * For a new card the writer carries out the director's plan for the opening; for a revised one it
 * rewrites the message the card has, to the revision and its plan, keeping what the revision does not
 * touch. settings: with the user's character named {{user}}, so that the message keeps the placeholder.
 */
export function firstMessageMessages(o: {
  char: Character
  settings: Settings
  tags?: string[]
  /** A new card: the director's plan for the opening, and how long it is. */
  write?: { plan: string; length: string }
  /** A revised card: the revision of the whole card, the replacement decided for it, and the author's "Replace with". */
  revise?: { instruction: string; plan: string; replacement: string }
}): ORMessage[] {
  const { char, settings } = o
  const name = char.name || '{{char}}'
  const kind = rulesets.stack(o.tags, 'writer')
  const m = (t: string): string => macros(t, char, settings)
  let system = `You are ${name}, and you voice every other character except {{user}}, in an immersive roleplay with {{user}}. You write the OPENING message of the story: the first reply of every new chat with ${name}, which sets the scenario below in motion before {{user}} has said anything.

Rules:
- Stay fully in character. Write in third person, present or past tense.
- Put actions and narration in *asterisks* and spoken dialogue in "double quotes".
- HARD RULE — {{user}}'S CHARACTER IS NEVER YOURS TO WRITE. {{user}} is played by a human. The message never contains anything {{user}} does, says, thinks, feels, decides or notices. Other characters may look at {{user}} and speak to them; nothing more. The message ends where {{user}} can respond.
- Show, don't tell: concrete sensory detail, body language, subtext. Vary sentence rhythm.
- Write {{char}} for ${name}'s name and {{user}} for the user's character, exactly so, with the braces: the app puts the names in their place.
- Output only the message: no out-of-character commentary, no headings, no notes, no quotes around it.

${cardBlock(char, settings)}`
  if (char.systemPrompt?.trim()) system += `\n\n# Author instructions\n${m(char.systemPrompt)}`
  if (char.exampleDialogue?.trim()) system += `\n\n# Example of ${name}'s voice\n${m(char.exampleDialogue)}`
  system += globalBlock(settings)
  if (kind.text) system += `\n\n# The kind of story this is: ${tagsLine(rulesets.library(), [...new Set(kind.from.flat())])}\nStanding rules for a story of this kind (always apply):\n${kind.text}`

  const user = o.revise
    ? `# The opening message as it stands
"""
${char.firstMessage.trim()}
"""

# Revision of the whole card, from its author
${o.revise.instruction.trim()}

# Replacement plan (every field of the card follows it, so they agree)
${o.revise.plan.trim()}${o.revise.replacement.trim() ? `\n\n# The author's "Replace with"\n${o.revise.replacement.trim()}` : ''}

# Task
Rewrite the opening message so nothing the revision removes remains, including indirect traces, and use the plan wherever something needs replacing. Keep everything the revision does not touch as close to the message as it stands as you can: its wording, its events in their order, its point of view and tense, its length. Keep {{char}} and {{user}} as they are written.`
    : `# Plan for the opening, from the story's director
${o.write?.plan.trim() || '(none: open the scenario as the card has it)'}

# Task
Write the opening message now. Carry the plan out in your own words, in the characters' voices; it adds no people, places or things the card and the plan do not have. Length: ${o.write?.length || OPENING_LENGTH.some}.`
  return [
    { role: 'system', content: withFrame(settings, system) },
    { role: 'user', content: user }
  ]
}

/**
 * Rewrites a card's voice description (Character.localVoice.description) to an instruction. It is
 * not one of the card's story fields: it is read only by video models that speak a quoted line and
 * by voice workflows that build a voice from a description, so it has a guide of its own here.
 */
export function reviseVoiceMessages(char: Character, instruction: string, replacement: string, settings: Settings): ORMessage[] {
  const current = char.localVoice?.description?.trim() ?? ''
  return [
    {
      role: 'system',
      content: withFrame(
        settings,
        'You revise ONE field of a character card. Output only the new field text — no heading, no quotes around it, no commentary. Keep {{char}} and {{user}} placeholders as placeholders.'
      )
    },
    {
      role: 'user',
      content: `# Field: Voice description of ${char.name}
Purpose: how this character's voice sounds. A video model that makes the voice from its prompt is given these words, as they are, in every video where the character speaks, which is what keeps the voice the same from one video to the next; a voice workflow that builds a voice from a description is given them too. Image captions never see them.
Conventions: a few short phrases on the voice alone: its kind (a woman's voice, a man's voice), age, pitch, pace, accent and manner. No line of dialogue, no mood of one moment, nothing about looks.

# Current text
${current ? `"""\n${current}\n"""` : '(empty: write it from the revision)'}

# Revision
${instruction.trim()}${replacement.trim() ? `\n\n# The author's "Replace with"\n${replacement.trim()}` : ''}

# Task
${current ? 'Rewrite the field to the revision. Keep everything the revision does not touch as close to the original as possible: wording, order and rough length.' : 'Write the field from the revision, in a sentence or two.'}`
    }
  ]
}

// ---------------------------------------------------------------- separate image-prompt writer

/**
 * Used when Settings name a separate image-prompt model: turns the director's shot brief into the full
 * caption, from the card, the chat's current look, the resolved outfit and the scene.
 */
const FACING: Record<ReferenceView, string> = {
  front: 'toward it (their face is seen), or in three-quarter view if the brief says so',
  side: 'in side profile — the camera sees the side of their head and body, the outline of their face, and not the full face',
  back: 'with their back to it — the camera sees the back of their head, their hair from behind and their back, and not the face'
}

export function imagePromptMessages(opts: {
  char: Character
  settings: Settings
  scene: SceneState // the scene after the reply
  director: DirectorOutput
  pov: Pov
  /** Sent with video (the picture is the instant the reply opens on): the scene as it stood before the reply. */
  before?: SceneState
  /**
   * This caption is for the LAST picture of a first-and-last video, and this is the caption the first
   * was made from: the two are one shot a few seconds apart, so whatever did not change is described
   * in the same words. director then holds the last picture's staging and brief under image.
   */
  lastOf?: string
  /** What is known of the turn (rules.ts turnContext): lines of the caption blocks marked as being for other turns are left out. */
  rules?: RuleContext
}): ORMessage[] {
  const { char, settings, scene, director, pov, before, rules } = opts
  const lastOf = opts.lastOf?.trim()
  const sceneLines = (s: SceneState): string =>
    `Location: ${s.location || '(unspecified)'}\nTime: ${s.time || '(unspecified)'}\nPresent: ${s.present || '(unspecified)'}\nMood: ${s.mood || '(unspecified)'}\n${s.description || ''}`
  const sameText = (a: string | undefined, b: string | undefined): boolean => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase()
  const user = settings.persona.name || 'User'
  const style = char.imageStyle?.trim() || 'cinematic digital painting'
  const anchor = identityRules(char)
  const persona = settings.persona.appearance?.trim()
  // who the picture shows: the card's character unless the director left them out, and any of the story's other characters
  const withChar = director.image.character !== false
  const background = withChar && !!director.image.background
  const names = (director.image.cast ?? []).map((n) => n.toLowerCase())
  const role = director.user_role || scene.userRole || ''
  const others = (director.cast ?? scene.cast ?? []).filter((c) => names.includes(c.name.toLowerCase()) && !sameName(c.name, role))
  // sent with video: the picture is the instant the reply opens on, dressed as at that instant
  const opening = !!director.image.opening
  const worn = opening && director.image.outfit ? director.image.outfit : director.outfit
  // assembled last, once what the caption is written from is known: an "@when" line looks for its words there
  const system = (): string => `You write the image caption for one moment of an interactive story, for ${captionModel(settings)}. Output only the caption — no preamble, no quotes, no notes.

${captionRules(rules, picturePack(settings))}
- ${povRules(pov, user, settings, char)}
${
  background
    ? `- ${backgroundRule(char.name)} Take those traits from the card's appearance, the CURRENT LOOK and the OUTFIT below.`
    : withChar
    ? `${anchor ? `- ${anchor}\n` : ''}- Depict ${char.name} per the card's appearance, changed by the CURRENT LOOK; dress them in exactly the OUTFIT items and colours given — nothing more, and nothing the story removed.`
    : `- ${char.name}, the story's main character, is NOT in this picture: not as a figure, not in the background. The figures are the people listed under IN THIS PICTURE${others.length ? '' : ' (nobody: describe the place or object the brief is about, with no person in it)'}.`
}
${others.length ? `- Depict every other character from their own entry under IN THIS PICTURE: its words for their figure, build, face and hair (proportions in sentence 1, the same adjectives and nouns every time), dressed in exactly the garments and colours it lists. Never by name.\n` : ''}- Art style: ${style}. Open the caption with this medium${withChar && !background && anchor ?' (or the anchor’s opening, if it already names the medium)' : ''}.${captionWordingLines(settings, director.image.alternate ?? null, rules)}`

  const main = withChar
    ? `# ${char.name} — appearance (card)${background ? ' — ONLY A BACKGROUND FIGURE in this picture' : ''}
${macros(char.appearance, char, settings) || '(not described)'}

# ${char.name} right now in this story (overrides the card where they differ)
${lookLine(currentLook(scene, char))}

# OUTFIT — exactly what ${char.name} is wearing ${opening ? 'at the instant of the picture' : 'now'}
${worn.length ? worn.map((o) => `- ${o}`).join('\n') : '- (nothing)'}`
    : `# ${char.name} is not in this picture`
  const inPicture = others.length ? `\n\n# IN THIS PICTURE — other characters of the story\n${castBlock(others)}` : ''
  const first = pov === 'first'
  // 1PV: the user is the camera. Their looks stay out of the material (the camera rules carry what a hand needs)
  const userBlock = first
    ? `\n# ${user}${role ? ` (called "${role}" in this story)` : ''} IS THE CAMERA — not in the picture. Wherever the scene, the staging or the brief below names ${user}${role ? ` or ${role}` : ''}, that is the camera's position: write "toward the camera", never a person.\n`
    : pov === 'second'
      ? `\n# ${user}${role ? ` (called "${role}" in this story)` : ''} IS JUST OUTSIDE THE FRAME — not a figure in the picture. Wherever the scene, the staging or the brief below names ${user}${role ? ` or ${role}` : ''} as a person, that is the edge of the frame they are beyond: write "toward the left edge of the frame" (or the right), never a person. Only a part of them that the staging lists is in the picture.\n`
      : persona
      ? `\n# ${user} (the user's character), if visible${director.image.user ? ' — a figure in this picture' : ''}\n${persona}\n`
      : ''
  const figureCount = (withChar && !background ? 1 : 0) + others.length
  const facing = withChar && !background ? char.name : others.length ? 'The main figure' : ''
  // what is on record for the picture's place and world: the caption says it in these words (pipeline.ts adds what it leaves out)
  const fixed = fixedFor(scene, opening ? before : undefined)
  const onRecord = fixed.length
    ? `\n# ON RECORD FOR THIS PICTURE — fixed texts, the same in every picture of this place and this story\n${fixed.map((f) => `- ${f}`).join('\n')}\nSay what the place is like in exactly these words, as they are written here, each text once; they are added to the caption wherever it lacks them. Beside them, say only what this moment changes in the place (what lies open or broken, the light right now). Do not describe the place a second time in words of your own.\n`
    : ''

  const content = `${main}${inPicture}
${userBlock}${
    opening
      ? `\n# THIS PICTURE IS THE FIRST FRAME OF A VIDEO\nIt shows the instant the reply opens on; the video then plays the reply out. Nothing the reply goes on to do has happened yet: draw things as the staging, the shot brief and the OUTFIT have them at that instant.\n`
      : lastOf
        ? `\n# THIS PICTURE IS THE LAST FRAME OF A VIDEO\nThe video's first frame was made from the caption under FIRST FRAME. This picture is the same shot a few seconds later, when the reply's action is done: the same place, the same camera position and framing, the same light, the same people. Describe everything that has not changed in the SAME WORDS as that caption (the medium, each person's looks, the setting, the light), so that the two pictures match, and change only what the staging, the shot brief and the OUTFIT below have differently at this instant: poses, hands, expressions, where people are, what is held or worn.\n\n# FIRST FRAME (the caption the video's first frame was made from)\n${lastOf}\n`
        : ''
  }
${
  !opening || !before
    ? `# Scene${opening ? ' (as it stands at the END of the reply: where it differs from the staging, the brief or the OUTFIT, those are right)' : ''}\n${sceneLines(scene)}`
    : sameText(before.location, scene.location)
      ? `# Scene (as it stands when the reply begins)\n${sceneLines(before)}`
      : `# Scene when the reply begins\n${sceneLines(before)}\n\n# Scene when the reply ends (the place changes in this exchange)\n${sceneLines(scene)}\n\nThe picture is set where the shot brief and the staging put it; when they do not say, in the scene the reply begins in.`
}
${onRecord}
${
  director.image.figures?.length
    ? `# STAGING (from the director) — one line per figure: its place in the frame and what IT does. Keep every place and every action with the figure it is listed under; turn each name into that figure's tag.
${director.image.figures.map((f) => `- ${f.who} — PLACE: ${f.place || '(not given)'} — DOING: ${f.doing || '(not given)'}`).join('\n')}

`
    : ''
}# SHOT BRIEF (from the director — depict exactly this moment)
${director.image.brief || director.image.prompt || '(none — choose the most expressive moment of the scene)'}

Aspect: ${director.image.aspect}${facing ? `\n${facing} faces the camera: ${FACING[director.image.view ?? 'front']}. State it per ORIENTATION, in sentence 1 and the closing sentence.` : ''}
${
  first
    ? `\nCHECK BEFORE YOU ANSWER: the caption has exactly ${figureCount} ${figureCount === 1 ? 'figure' : 'figures'}${background ? ' (plus the background figure in the crowd)' : ''}. ${user} is the camera: if any sentence gives ${user} a face, a head, hair, a body, a posture or clothing, or counts them among the people, rewrite it so the action is aimed at the camera, or is done by a hand reaching in from the bottom edge.\n`
    : pov === 'second'
      ? `\nCHECK BEFORE YOU ANSWER: the caption has exactly ${figureCount} ${figureCount === 1 ? 'figure' : 'figures'}${background ? ' (plus the background figure in the crowd)' : ''}. ${user} is outside the frame: if any sentence gives ${user} a face, a head, hair or a whole body, or counts them among the people, rewrite it so that the action is aimed at the edge of the frame they are beyond, and only the part of them it touches is in the picture, cut off by the edges of the frame. Nobody looks into the camera.\n`
      : ''
}
Write the caption now.`
  // what the caption is written from, without the headings and checks around it: an "@when" line looks for its words here
  // (and, for the caption of a turn, in what the owner said of the turn, which is not shown here: rules.said, pipeline.ts rulesFor)
  if (rules)
    rules.text = [
      withChar ? macros(char.appearance, char, settings) : '',
      withChar ? currentLook(scene, char) : '',
      withChar ? worn.join('\n') : '',
      castBlock(others),
      pov === 'third' ? (persona ?? '') : '',
      sceneLines(scene),
      before ? sceneLines(before) : '',
      fixed.join('\n'),
      (director.image.figures ?? []).map((f) => `${f.who}: ${f.place}; ${f.doing}`).join('\n'),
      director.image.brief || director.image.prompt || '',
      lastOf ?? ''
    ].join('\n')
  return [
    { role: 'system', content: withFrame(settings, system()) },
    { role: 'user', content }
  ]
}

// ---------------------------------------------------------------- video prompt (image-to-video)

/**
 * What the writer of a motion prompt was told in fixed lines of this code until the prompt was put
 * together by the app (slice B of rule isolation, docs/rule-isolation.md): advice on how to word
 * speech, a voice, its loudness, a camera that moves and a video with cuts for a video model. Which
 * of that a model wants is the model's, so it left the code: it is said here once, as lines of the
 * shipped video.rules (so the archive keeps it, and a pack's first rules can be copied from it), and
 * the form of the words said is the checkpoint's video.dialogue template.
 */
export const LEGACY_VIDEO_WORDING = `- WHO SPEAKS AND HOW LOUD (where something is said: at each [[SAY n]] marker, where the app puts the words in): the prompt names whose voice it is in plain words, a woman's voice or a man's voice, belonging to the figure in the picture who speaks: a voice described only by its sound (low, raspy) has been given to a man off screen while the woman in the picture stood silent. It goes on with a few words on how the voice sounds (its kind, its pace, its mood, as the reply gives the line). It always says how loud the line is spoken, in plain words, judged from the situation and not only from how the reply words it: quietly, close to a murmur, for anything said in confidence, in secret or to someone close by; at an ordinary speaking volume; raised; shouted. A prompt that leaves the loudness out gets a line that is declaimed. Nothing else in the prompt is in double quotes.
- THE VOICE OF A CHARACTER: for a model that makes the voice from its prompt, the words the character's card has for how the voice sounds are the voice. They are used as they are written there and not replaced by others, with at most a few words after them for the mood of this line: the same words in every video of the character are what keep the voice the same.
- A LINE HANDED TO THE WORKFLOW AS A SOUND (the model is given the spoken line and moves the figure to it): the prompt says that they are speaking, to whom, and in the manner the reply gives the line, so that the mouth moves for as long as the line takes. The words themselves stand in the prompt only where the dialogue template puts them in.
- A CAMERA THAT MOVES (the director has the camera move): the move is written together with what it does to the picture: the place passes by as the camera travels (the floor, the walls, what stands along the way), and whoever it travels with keeps their place and size in the frame while they walk. They keep facing the way the picture shows them: someone who faces the camera in the picture and goes with a camera that backs away WALKS TOWARD THE CAMERA the whole way, and the prompt says it in those words. Where the account has them turn, set off or follow, that is this walk toward the camera: they never turn their back to it. THE MOVE AND THE TRAVEL RUN FROM THE FIRST FRAME TO THE LAST at one even pace: the motion opens with both already going, what is said is said while going and what is done is done while going, and nobody waits before setting off, speeds up to catch up, or stops and stands, unless the account has them arrive or stop. It reads as one flowing shot, smooth and steady as a film camera moves, whatever the medium of the picture; never as stages (first they talk, then they walk, then they stand). The prompt says nowhere that the camera is fixed.
- A VIDEO WITH CUTS (the director chose a sequence of shots): name each shot and its angle in the order they play, and say that the cuts are hard.`

/**
 * A text of video.rules with the advice the code gave beside it before rule isolation
 * (LEGACY_VIDEO_WORDING) added after it, once: what a model was told before. The migration adds it
 * to every text it writes or keeps, and a copy from the archive adds it to a rewritten shared text
 * (the shipped one has it already). Any other block, an empty text or one that has it: as it is.
 */
export const withLegacyAdvice = (block: string, text: string): string =>
  block !== 'video.rules' || !text.trim() || text.includes(LEGACY_VIDEO_WORDING.trim()) ? text : `${text.trim()}\n${LEGACY_VIDEO_WORDING.trim()}`

/** The archived shared text of a block as a copy from the archive takes it (withLegacyAdvice). */
export const archivedForCopy = (block: string): { text: string; rewritten?: boolean } | undefined => {
  const s = archivedShared(block)
  return s && { ...s, text: withLegacyAdvice(block, s.text) }
}

/**
 * A video model that starts from a picture needs to be told what moves, not what is there. How that
 * is best worded depends on the model, so the wording is a block the lab rewrites (see rules.ts).
 */
const VIDEO_RULES_BEFORE_ASSEMBLY = `VIDEO PROMPT RULES (an image-to-video model sets the finished picture in motion. The picture is its first frame: who is there, what they wear and the place are already in it):
- FORMAT: one paragraph of short sentences, one per movement, as many as the length of the video holds. Plain, literal, visual words. No tag lists, no quality words, no names, no sound, no dialogue.
- MOTION, NOT APPEARANCE: say what moves, which way and how fast, in the order it happens. Do not describe looks, clothing or the setting again; mention a trait only to say which figure or object is meant ("the woman in the red hoodie").
- ONE CONTINUOUS MOMENT: the movements follow one another without a break, each from where the one before it ended. No cuts, no change of place, and nobody and nothing enters the frame that is not in the picture.
- START FROM THE PICTURE: every figure begins in the pose and the place the picture shows. The motion carries on what is happening there; it does not start something else.
- Whatever is not acting still moves a little: breathing, blinking, hair and fabric shifting.
- CAMERA: one short clause for what it does ("the camera stays still", "the camera pushes in slowly", "the camera moves backward ahead of her at her walking pace"). When WHAT THE CAMERA DOES is given, it is that: a camera that holds still is said to hold still, and a move is said as the move, with the place passing by. When it is not given, the camera stays still unless the moment calls for a move.
- State only what happens. Never write what does not happen or must not appear.`

const VIDEO_RULES_DEFAULT = `${VIDEO_RULES_BEFORE_ASSEMBLY}\n${LEGACY_VIDEO_WORDING}`

defineRule(
  'video.rules',
  'The rules the CHANGES of a motion prompt are written by ("see a video": an image-to-video model animates a finished scene picture). The app puts the prompt together: the opening (the first frame, by video.opening), then the changes, then the words said (by video.dialogue). A model writes only the changes: what happens to each element of the opening over the clip, and what the camera does; where something is said it writes a marker, [[SAY 1]], at the point of the action, and the app puts the words in there. The writer is given the opening as the list of elements, the reply the picture belongs to, and the length in seconds. For a turn sent with video (the send button with the camera) the picture is the instant the reply opens on, and the writer is also given the account the director wrote of what happens from there to the end of the reply, with a fixed line telling it to play that out. A video made in several parts (the video length in Settings) calls the writer once per part: it is then given the plan of what happens in each part with its own part marked, the prompts already written for the parts before it, and a fixed line telling it to write that part only, so these rules describe the changes of one clip. A fixed line after the rules says how much the changes hold for the length of the clip (how many beats fill so many seconds at a fast, a steady and a slow pace) and that a count or an example in the rules for another length is scaled to this one: so word the SHAPE here, and where a count or an example is needed, say which length it is for. Rewrite it for the video model in use: what it wants stated, in what order, in what shape, and how it wants the speaker, their voice and the camera worded around the words said.',
  VIDEO_RULES_DEFAULT,
  { steps: ['motion_prompt'] }
)

/**
 * The opening of a motion prompt: how the video model is told its first frame. Shipped as the first
 * frame's text alone, which is what a model with no template of its own is given.
 */
const VIDEO_OPENING_DEFAULT = '{{first}}'

defineRule(
  'video.opening',
  'The template the app puts the first frame of a video into, at the start of its motion prompt (the opening; the changes a model writes follow it, then the words said). {{first}} is the first frame: the picture prompt it was made from, word for word, or, for a pack whose opening is converted (pack_opening), that picture prompt rewritten into this video model\'s format. For a workflow that ends on a picture (the input type end) {{last}} is the last frame the same way; a template without {{last}} leaves the last frame unsaid (the model has the picture). {{#last}}...{{/last}} is kept only when there is a last frame. The text up to a line that is only "---" is the template; what follows that line is the rules a converted opening is rewritten by: the format this model wants a scene in, in what order, with what word introducing it. The writer of the changes is given the opening as the list of elements of the video. A clip that continues another (a later part, an extension) has no opening.',
  VIDEO_OPENING_DEFAULT,
  { steps: ['motion_prompt'] }
)

/**
 * The words said in a video, as the video model wants them written: put in by the app at each marker
 * the changes have. Shipped as the words in double quotes, with the card's voice after them.
 */
const VIDEO_DIALOGUE_DEFAULT = '{{#quoted}}"{{words}}"{{#voice}}, in {{voice}}{{/voice}}{{/quoted}}'

defineRule(
  'video.dialogue',
  'The template the app puts each piece of the line said in a video into, at the marker ([[SAY 1]], [[SAY 2]], ...) the writer of the changes wrote where it is said. {{words}} is the piece, word for word as it was picked from the reply; {{who}} the name of the character who says it; {{voice}} how their voice sounds, in the words of their card (empty for a card that says nothing of it); {{#voice}}...{{/voice}} is kept only when there are such words. {{quoted}} is "yes" when the video model makes the voice from what its prompt quotes (a workflow that takes only {{speechText}}) and empty when the line is handed to the workflow as a sound ({{speech}}); the shipped template puts the words in only in the first case, as the app did before the prompt was put together. A piece the writer wrote no marker for is put in after the changes by the same template. Empty: no words go into the prompt and the markers are taken out (a workflow that is handed the line as a sound, {{speech}}, or a model that does not speak); the line is still handed to the workflow as before. How the speaker and the loudness are worded around the marker is for video.rules.',
  VIDEO_DIALOGUE_DEFAULT,
  { steps: ['motion_prompt'] }
)

/** A generator block's wording for the model of a pack and the input type of the workflow that runs (rules.wordingFor, slice A). */
const videoWording = (id: string, pack: string | undefined, input: VideoInput): string => wordingFor(id, pack, input)

/** The opening template and the rules of a converted opening, for a pack and an input type. */
export const openingOf = (pack: string | undefined, input: VideoInput): { template: string; rules: string } => openingParts(videoWording('video.opening', pack, input))

/** The dialogue template, for a pack and an input type. */
export const dialogueOf = (pack: string | undefined, input: VideoInput): string => videoWording('video.dialogue', pack, input).trim()

/**
 * The generator blocks the motion step reads that have no text for the pack (docs/rule-isolation.md,
 * "A model with no rules yet"). It reads rules.unguided for the blocks this clip reads; it is the motion
 * step's own reading of it until then. opening, dialogue: whether this clip reads those (one that
 * starts on a picture; one in which something is said).
 */
export function videoUnguided(pack: string | undefined, input: VideoInput, o: { opening: boolean; dialogue: boolean }): string[] {
  const read = ['video.rules', ...(o.opening ? ['video.opening'] : []), ...(o.dialogue ? ['video.dialogue'] : [])]
  return unguided(read, pack, input)
}

/**
 * video.rules is one wording for every video. What differs by the kind of moment (a fight is prompted
 * in another shape than a conversation) is held by rulesets (shared/rulesets.ts), each for the tags
 * it is of. This block is the shape of a video that no ruleset gives one: it follows video.rules
 * unless an open ruleset has a video part marked replace, which then stands in its place. So the
 * writer is shown one shape, and not several to choose from.
 */
defineRule(
  'video.default',
  'The shape of a motion prompt when no ruleset gives one. It is added after video.rules for every video, except where a ruleset that is open for the turn has a video part marked replace: that part then stands in its place (rulesets, ruleset_write). Empty as shipped: video.rules is then the whole wording. It is for when video.rules has come to hold several shapes for several kinds of moment: video.rules keeps what holds for every video of the model in use, this block gets the shape of the ordinary video (a quiet moment, a conversation), and the ruleset of a conditional tag gets the shape of its kind (a fight), so that the writer is shown one shape and never has to choose.',
  '',
  { steps: ['motion_prompt'] }
)

/**
 * What the writer of the changes is given beyond video.rules for a turn with these tags: the
 * default shape or what stands in its place, with one fixed line that names the kind when a ruleset
 * contributed.
 */
function videoKindBlock(tags: string[] | undefined, pack: string | undefined, input: VideoInput): string {
  const kind = rulesets.stack(tags, 'video', count(videoWording('video.default', pack, input)), pack)
  if (!kind.text) return ''
  const named = [...new Set(kind.from.flat())]
  return `\n${named.length ? `- THE KIND OF VIDEO THIS IS: ${tagsLine(rulesets.library(), named)}. What follows is for a video of this kind; where it differs from the rules above, it is what counts.\n` : ''}${kind.text}`
}

/**
 * The changes of a motion prompt (docs/rule-isolation.md, "How a video prompt is put together"): the
 * one part of it a model writes. The app puts the prompt together from the opening (the first frame,
 * by the checkpoint's video.opening template), these changes, and the words said (by its
 * video.dialogue template, at the markers the changes have for them: server/videoassembly.ts).
 *
 * What the writer is told in fixed lines here is the task and the director's decisions: what happens,
 * the camera's decision, one take or cuts, the parts and the part it writes, the video so far, the
 * last frame, the lines of the alternates the video is not of (their "otherwise"), the length and the pace. How any of that is worded for a video
 * model is the checkpoint's: its video.rules for the input type, and the rulesets' video part as
 * worded for it.
 */
export function videoChangesMessages(opts: {
  settings: Settings
  caption: string // the caption the picture was rendered from
  /**
   * The opening as the app puts it at the start of the prompt ('' or absent: none). It is the list of
   * elements the writer goes through. Absent on a clip that continues another (a later part, an
   * extension): the elements are then those of the picture the video started from (caption), as the
   * video so far left them.
   */
  opening?: string
  brief?: string // the director's shot brief for the picture, when there is one
  moment: string // the reply the picture illustrates
  /** The alternate the video is of (shared/alternates.ts); absent: the standard path. */
  alternate?: string
  seconds: number
  pov: Pov
  /** Extending a video: the motion prompts of the parts it has, in order. The new part starts on the last frame of the last one. */
  before?: string[]
  /** Sent with video: the picture is the instant the reply opens on, and the video plays the reply out. */
  sentWithVideo?: boolean
  /**
   * The director's account of what happens in the video: on a turn sent with video, from the picture
   * to the end of the reply (image.motion); for any other picture, what the director directed when the
   * video was asked for, looking at the picture itself (directed; videoDirectionMessages).
   */
  motion?: string
  directed?: boolean
  /** How the director wants the video filmed: one take, or shots with hard cuts. Not said for a video in parts. */
  shots?: VideoShots
  /** What the camera itself does, as the director decided it: CAMERA_STILL, or its one move in a sentence. Absent: nobody decided, and the rules do. */
  camera?: string
  /**
   * The video is made in several parts in one go, and this prompt is for one of them: its number
   * (from 1), and what happens in each part, in order (the director's image.beats, or the plan of
   * videoBeatsMessages). before then holds the prompts already written for the parts ahead of it.
   */
  part?: { index: number; beats: string[] }
  /**
   * What is said in this video, in the pieces it was picked as, each with the point of the action at
   * which it is said (videoLineMessages; one piece without a point when the line was picked by rule or
   * given). The writer writes a marker for each, [[SAY n]], and the app puts the words in.
   */
  speech?: SpokenCue[]
  /** The tags of the turn (Swipe.tags): the video part of the rulesets open for them is given after video.rules. */
  tags?: string[]
  /** The video is given an end picture as well as its first frame, and this is the caption that picture was made from. */
  last?: string
  /**
   * The model pack that makes this video (server/packs.ts: the pack of the workflow that renders it),
   * and the input type of that workflow: the checkpoint's own wording for it is what it is told.
   */
  pack?: string
  input?: VideoInput
}): ORMessage[] {
  const { settings, caption, brief, moment, alternate, seconds, pov } = opts
  const input: VideoInput = opts.input ?? (opts.last?.trim() ? 'end' : opts.before?.length && !opts.part ? 'extend' : 'main')
  const last = opts.last?.trim()
  const opening = !!opts.sentWithVideo
  const before = (opts.before ?? []).map((p) => p.trim()).filter(Boolean)
  const part = opts.part && opts.part.beats.length > 1 ? opts.part : undefined
  const of = part?.beats.length ?? 1
  // the plan says the same as the director's account, part by part: one of the two is enough
  const motion = part ? undefined : opts.motion?.trim()
  // directed from the picture when the video was asked for: an account of what follows the picture's instant
  const directed = !!opts.directed && !!motion && !opening && !before.length
  // one take or cuts: for a video in one part that starts on the picture
  const shots = part || before.length ? undefined : opts.shots
  // the camera is the director's to say for the whole video, whatever part of it this prompt is; shots with cuts have their own angles
  const camera = shots === 'cuts' ? undefined : opts.camera?.trim() || undefined
  const pieces = (opts.speech ?? []).filter((c) => c.say.trim())
  const firstFrame = opts.opening?.trim()
  const user = settings.persona.name || 'User'
  const clip = part ? `part ${part.index}` : before.length ? 'the next part' : 'the video'
  const system = `You write the motion prompt's changes for a short video made from one picture of an interactive story: a video model animates the picture, and the app puts its prompt together. ${
    firstFrame
      ? 'THE OPENING, the first frame in words, is put first as it stands; then what you write; then the words that are said. You write only the middle part: what happens to each element of the opening over the video, and what the camera does. Go through the elements the opening names (each person, each thing that matters, the place) and say of each whether it stays as it is or how it changes, in the order things happen. Do not say again what the opening says of how things look.'
      : "This clip continues the video: everyone is where THE VIDEO SO FAR left them, and the app gives the video model what you write, then the words that are said. You write what happens to each element of the picture the video started from in this clip, and what the camera does: of each, whether it stays as it is or how it changes, in the order things happen."
  } Output only that text: no preamble, no quotes, no notes.

${count(videoWording('video.rules', opts.pack, input)).trim()}${videoKindBlock(opts.tags, opts.pack, input)}
- HOW MUCH THIS HOLDS: ${clip} is about ${secondsText(seconds)} seconds long, and what you write gives the model enough to do for all of it. ${videoPace(seconds).text}. ${
    part ? 'What THE PLAN gives this part holds its beats' : motion ? 'WHAT HAPPENS IN THE VIDEO holds its beats' : 'Take the beats from what the reply has happening'
  }: each one stays a movement of its own, in its order, none merged into another and none left out; with fewer beats than the pace asks, an action is given its stages (the reach, the doing, the follow-through, the reaction) and nothing is invented. The rules above give the SHAPE, and this line gives the SIZE: where they name a number of sentences, words, beats or actions, or show an example, for a clip of another length, the number grows or shrinks with the length (a clip twice as long has about twice the beats and a text about twice as long), and times they give are spread over this length.
${CAPTION_FLOOR}${
    pieces.length
      ? `\n- SOMEONE SPEAKS IN THIS VIDEO: WHAT IS SAID lists the words, said by the character the reply belongs to, ${pieces.length > 1 ? 'in pieces, in order, each with the point of the action at which it is said' : 'with the point of the action at which they are said where that is given'}. DO NOT WRITE THE WORDS: where piece n is said, write the marker [[SAY n]] at that point of the action (${pieces.map((_, i) => `[[SAY ${i + 1}]]`).join(', ')}), each exactly once, in that order. The app puts the words in at the marker, in the form this video model takes them; whatever the rules above say of dialogue, the marker is how speech is placed. What the rules above ask to be said of the speaker and the voice is written around the marker.
- SPEECH RIDES ON THE ACTION: whoever speaks goes on with what they are doing while they speak, and the other beats of the video are not held back or dropped for the words, unless the reply has the speaker stop to say them. ${
          pieces.some((c) => c.when.trim()) ? 'Each piece is said at the point given for it under WHAT IS SAID: on that movement, or straight after it' : 'The line is said at the point where the reply has it said'
        }. Words belong to the state they come from: the face and the body are in that state when the words are heard, so words of relief come after the face has eased, and an answer to something seen comes after the look.`
      : ''
  }${otherwiseLines(alternate)}${
    part
      ? `\n- THE VIDEO IS MADE IN ${of} PARTS of about ${secondsText(seconds)} seconds each, played one after the other as one unbroken shot. THE PLAN lists what happens in each. This is for PART ${part.index} ONLY: it shows what the plan gives that part, from its start to its finish, paced to fill about ${secondsText(seconds)} seconds. Nothing of an earlier part is done again, and nothing of a later part is begun: the action stops where this part of the plan stops.${
          part.index === 1
            ? opening
              ? ' The picture is where the reply begins, not its outcome: what the plan describes has not happened yet in the picture, and the video is that happening.'
              : ' This part starts from the picture.'
            : ''
        }`
      : opening
        ? `\n- THE PICTURE IS WHERE THE REPLY BEGINS, not its outcome: what the reply describes has not happened yet in the picture, and the video is that happening. ${
            motion ? 'Follow WHAT HAPPENS IN THE VIDEO' : 'Follow the reply'
          } step by step, in its order, from the pose the picture shows to how things stand when the reply ends, paced to fill about ${Math.round(seconds)} seconds. Here the motion IS the action the picture is about to begin: it does not hold the pose, and it does not skip to the end.`
        : directed
          ? `\n- THE DIRECTOR HAS DIRECTED THIS VIDEO, looking at the picture itself: WHAT HAPPENS IN THE VIDEO says what happens from the picture's instant on, at the pace the moment asks for. Follow it step by step, in its order, from the pose the picture shows, paced to fill about ${Math.round(seconds)} seconds. Add no step of your own and leave none out.`
          : ''
  }${
    shots === 'cuts'
      ? '\n- HOW IT IS FILMED: the director chose A SEQUENCE OF SHOTS WITH HARD CUTS for this video: two to four shots, each from its own angle, the first of them the picture itself, all of the same people in the same place. Write it in the shape the rules above give for a video with cuts.'
      : shots === 'take'
        ? '\n- HOW IT IS FILMED: the director chose ONE CONTINUOUS TAKE for this video: no cut, from where the picture\'s camera stands, the camera moving at most as one camera would. Write it in the shape the rules above give for a single take.'
        : ''
  }${
    !camera
      ? ''
      : camera === CAMERA_STILL
        ? "\n- THE CAMERA HOLDS STILL, by the director's decision: it stays where the picture's camera stands for the whole video, and the people move in front of it. Write that in the words the rules above have for a camera that does not move."
        : `\n- THE CAMERA MOVES, by the director's decision: "${camera}" Write this move, in the words the rules above have for a camera that moves. Where the rules above hold the camera still or keep the first picture's framing for the whole video, that is for a video whose director has the camera hold still: in this video the move stands.`
  }${
    last
      ? `\n- THE VIDEO ENDS ON A SECOND PICTURE: the model is given its last frame as well as its first, and THE LAST FRAME says what that one shows. The motion leads from the first picture to exactly that state within the length of the video, and arrives there as the video ends: it does not stop short of it, go past it or head anywhere else.`
      : ''
  }${videoPovLine(pov, user)}${
    before.length
      ? `\n- THIS CONTINUES A VIDEO. The video exists up to the end of THE VIDEO SO FAR, and the model starts from its last frame: everyone is where that motion left them, not where the picture shows them. Write only what happens in the next ${Math.round(seconds)} seconds. Carry the motion on from where it stopped; do not begin it again, and do not repeat a step that is already done.`
      : ''
  }`

  const content = `${
    firstFrame
      ? `# THE OPENING (the first frame in words, as the app puts it at the start of the prompt: the elements of the video)\n${firstFrame}\n`
      : `# THE PICTURE THE VIDEO STARTED FROM (the caption it was made from: the elements of the video, as they were at its start)\n${caption.trim()}\n`
  }${brief?.trim() ? `\n# WHAT THE PICTURE WAS MEANT TO SHOW (the director's shot brief)\n${brief.trim()}\n` : ''}${last ? `\n# THE LAST FRAME (the caption of the picture the video ends on)\n${last}\n` : ''}
# THE MOMENT IN THE STORY (${opening ? 'the reply; the picture is the instant it opens on' : 'the reply this picture belongs to'})
${moment.trim().slice(0, 3000) || '(no text)'}
${motion ? `\n# WHAT HAPPENS IN THE VIDEO (${directed ? "the director's direction, made looking at the picture: what happens from the picture's instant on" : "the director's account, from the picture's instant to the end of the reply"})\n${motion}\n` : ''}${
    shots ? `\n# HOW THE VIDEO IS FILMED (the director's choice)\n${shots === 'cuts' ? 'cuts: a rapid sequence of two to four shots with hard cuts, the first of them the picture' : 'take: one continuous take'}\n` : ''
  }${camera ? `\n# WHAT THE CAMERA DOES (the director's decision)\n${camera === CAMERA_STILL ? 'It holds still for the whole video.' : camera}\n` : ''}${
    part ? `\n# THE PLAN (what happens in each of the video's ${of} parts, in order)\n${part.beats.map((b, i) => `${i + 1}. ${b}${i + 1 === part.index ? '   <- THIS PART' : ''}`).join('\n')}\n` : ''
  }${before.length ? `\n# THE VIDEO SO FAR (the motion prompts ${part ? 'of the parts before this one' : 'it was made from'}, in order; each part is about ${Math.round(seconds)} seconds)\n${before.map((p, i) => `${i + 1}. ${p}`).join('\n')}\n` : ''}${
    pieces.length
      ? `\n# WHAT IS SAID IN THE VIDEO (the character's words, spoken aloud. Write the marker where each is said, not the words)\n${pieces.map((c, i) => `[[SAY ${i + 1}]] "${c.say.trim()}"${c.when.trim() ? `   <- ${c.when.trim()}` : ''}`).join('\n')}\n`
      : ''
  }
Length of ${clip}: about ${Math.round(seconds)} seconds.

Write the changes ${part ? `for part ${part.index} of ${of} ` : before.length ? 'for the next part ' : ''}now.`
  return [
    { role: 'system', content: withFrame(settings, system) },
    { role: 'user', content }
  ]
}

/**
 * A converted opening (PackVideo.opening 'converted'): the picture prompt rewritten into the format of
 * the video model, by the rules of its video.opening (the text after its "---" line), with every
 * element kept. One call; the app puts what it answers into the opening template.
 */
export function videoOpeningMessages(opts: { settings: Settings; caption: string; rules: string }): ORMessage[] {
  const system = `You rewrite the prompt a picture was made from into the form a video model takes, for a video that starts on that picture. Every element it names stands in what you write: each person with their looks and clothing, each thing, the place, the light, the framing. None is left out, none is added, and nothing is said of what happens after this instant. Output only the rewritten text: no preamble, no quotes, no notes.
${opts.rules.trim() ? `\n${count(opts.rules.trim())}\n` : ''}${CAPTION_FLOOR}`
  return [
    { role: 'system', content: withFrame(opts.settings, system) },
    { role: 'user', content: `# THE PICTURE PROMPT\n${opts.caption.trim()}\n\nRewrite it now.` }
  ]
}

// ---------------------------------------------------------------- the line said in a video

/**
 * Which of the character's words are said in a video of a reply. A reply can hold several things
 * said over several paragraphs and a clip holds a few seconds, so somebody has to choose, and the
 * choice is a judgment of the story: the director model makes it, by this wording.
 */
const VIDEO_LINE_RULES_DEFAULT = `SPOKEN LINE RULES (a short video is made of one picture of the story, and in it the character says one line of the reply aloud):
- Pick the words that matter most in this reply: the line someone would quote from it, the one the moment turns on. Not the first thing said because it comes first, and not a greeting or a filler when something of weight is said later.
- Only words the character says in the reply, exactly as they are written there, taken from inside the quotation marks. Never the other person's words, never narration, nothing reworded, shortened or added.
- One sentence. Two, when they stand one after the other in the reply, belong together, and together are short enough.
- Whole sentences only: never cut one short to make it fit. A sentence that is too long for the clip is not the one to pick.
- When the character says nothing in the reply, the line is empty.`

const videoLineRules = defineRule(
  'video.line',
  'The rules by which the line said in a video is picked from the reply ("see a video" with a video workflow that is handed a spoken line, or whose model speaks what its prompt quotes). The director model is given the reply, the caption of the picture, what happens in the video where that is known, and how many words the clip has room for, and answers with what is said as one piece or several, each with the point of the action at which it is said. Fixed lines after this wording say how much fits (in words: they count where this wording names a number of sentences), that pieces are whole sentences or clauses taken word for word, and how speech is placed on movement. So this wording says WHICH words matter for a video; how many and where is fixed. What it picks is checked against the reply: words that are not the character\'s own in it are not used, and the pick falls back on a rule of thumb.',
  VIDEO_LINE_RULES_DEFAULT,
  { steps: ['motion_prompt'] }
)

export const VIDEO_LINE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['lines'],
  properties: {
    lines: {
      type: 'array',
      description: 'What the character says aloud in the video, piece by piece in the order it is said; empty when nothing is said.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['say', 'when'],
        properties: {
          say: { type: 'string', description: 'The words, exactly as in the reply.' },
          when: { type: 'string', description: 'At which point of what happens in the video they are said, in a few words.' }
        }
      }
    }
  }
} as const

/** A piece of what is said in a video, with the point of the action at which it is said (the director's pick, videoLineMessages). */
export interface SpokenCue {
  say: string
  when: string
}

/**
 * What is said in a video, and when. The reply may say far more than the video has room for, and the
 * video also has its movements to show: so the director model picks the words that matter most, as
 * many as fit, in one piece or several, and places each on the movement it is said with or after.
 * Which words is a judgment by the video.line wording; how much fits and that each piece is placed
 * is fixed here. The measure is words, not sentences: a sentence can be "No." or half the reply.
 */
export function videoLineMessages(opts: {
  settings: Settings
  caption: string
  moment: string
  seconds: number
  room: number
  /** What happens in the video, when it is known already (the director's account of a turn sent with video, or its parts). */
  motion?: string
  /** The tags of the turn: the line part of the rulesets open for them follows the rules. */
  tags?: string[]
}): ORMessage[] {
  const kind = rulesets.stack(opts.tags, 'line')
  const words = Math.max(4, Math.round(opts.room / 5.5))
  const motion = opts.motion?.trim()
  const system = `You choose what is said aloud in a short video of one moment of an interactive story, and when in the video it is said. Answer with JSON only: {"lines": [{"say": "...", "when": "..."}]}.

${videoLineRules().trim()}${kind.text ? `\n${kind.text}` : ''}
- HOW MUCH: the clip is about ${Math.round(opts.seconds)} seconds, which has room for about ${words} spoken words (at most ${opts.room} characters) in all. The measure is words, not sentences: where the rules above give a number of sentences, it is this number of words that counts. When the reply says more than fits, choose the words that matter most up to that room, and use the room: a clip in which the character talks is not left with one short sentence when more of what matters fits. When the reply says less, everything that matters is said.
- PIECES: "lines" may hold one piece or several, taken from different places of what the character says, in the order the reply has them. Each piece is a whole sentence, or a whole clause of one that stands by itself when spoken, word for word as written: nothing reworded or added, and never cut in the middle of a phrase. Together the pieces still make sense to someone who hears only them.
- WHEN: for each piece, "when" says in a few plain words at which point of what happens it is said ("while she pours the cider", "after she sets the cup down", "as she turns to the door"). People talk while they do light things: pouring, carrying, walking, handing something over, sitting down, leaning, looking. So speech rides on such movements and does not wait for them to end, and nobody stops moving in order to talk unless the reply has them stop.
- WHAT CANNOT BE SPOKEN THROUGH: a movement that takes the breath or the mouth (a blow, a sprint, a heavy lift, a drink, a kiss, a scream) has no words on it, and takes its seconds out of the room for speech. Then fewer words are chosen, and they are placed in a gap or after the effort. When the movements and the words cannot both fit, the movements stay and the words give way.
- WORDS BELONG TO THE STATE THEY COME FROM: a piece that answers a change is said only once the change has happened and shows. Relief is spoken after the face has eased, not while it is still afraid; an answer to something seen comes after the look; a remark about a thing comes when it is in hand. Place every piece where the person would really say it.
- When the character says nothing in the reply, "lines" is empty.`
  const content = `# THE PICTURE (the caption it was made from; the video starts on it)
${opts.caption.trim()}

# THE REPLY (what is said is taken from what the character says in it)
${opts.moment.trim().slice(0, 4000) || '(no text)'}
${motion ? `\n# WHAT HAPPENS IN THE VIDEO (in order; each piece is placed on one of these movements, or between two of them)\n${motion}\n` : ''}
Choose what is said, and when, now.`
  return [
    { role: 'system', content: withFrame(opts.settings, system) },
    { role: 'user', content }
  ]
}

/** What is said out of the director's answer: the JSON it was asked for (its pieces, or one line as it was asked for before), or a bare line. */
export function parseVideoLine(raw: string): SpokenCue[] {
  const text = raw.trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  const one = (say: unknown, when?: unknown): SpokenCue[] => (typeof say === 'string' && say.trim() ? [{ say: say.trim(), when: typeof when === 'string' ? when.trim() : '' }] : [])
  try {
    const j = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text) as { line?: unknown; lines?: unknown }
    if (Array.isArray(j?.lines)) return j.lines.flatMap((l) => (typeof l === 'string' ? one(l) : one((l as { say?: unknown })?.say, (l as { when?: unknown })?.when)))
    if (typeof j?.line === 'string') return one(j.line)
    return []
  } catch {
    /* not JSON: taken as the line itself */
  }
  return start >= 0 ? [] : one(text.replace(/^["“]|["”]$/g, ''))
}


// ---------------------------------------------------------------- which kinds of moment a turn is

/**
 * The director says which conditional tags are true of a turn when it directs it (image.tags). A turn
 * that was directed before there were tags, or before the director was asked, has no such answer:
 * when a video of it is asked for, the director model is asked this one question by itself.
 */
export const TURN_TAGS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['reason', 'tags'],
  properties: {
    reason: { type: 'string', description: 'One short sentence: what in the reply or the picture makes each condition true, or that none is.' },
    tags: { type: 'array', items: { type: 'string' }, description: 'The ids of the kinds whose condition is true of this turn; [] when none is.' }
  }
} as const

export function turnTagsMessages(opts: {
  settings: Settings
  caption: string // the caption the picture was rendered from
  moment: string // the reply the picture belongs to
  /** Sent with video: the picture is the instant the reply opens on, and motion is the director's account of what happens from there. */
  opening?: boolean
  motion?: string
  tags: RuleTag[]
}): ORMessage[] {
  const motion = opts.motion?.trim()
  const system = `A short video is about to be made from one picture of an interactive story. Turns of the story are of different KINDS (a fight, a tender moment, and so on), and a video of each kind is made by its own rules. Each kind has a condition. You decide which kinds THIS turn is.

Respond with ONLY a JSON object, no prose, no code fences: { "reason": string, "tags": string[] }

- tags: the ids of ALL kinds in the list whose condition is true of this turn, judged from what the reply has happening and from what the picture shows. [] when none is true.
- Judge each condition as it is worded, on what happens in THIS turn. Never add a kind because the story as a whole is of that kind, or because something of that kind may follow in a later turn.
- ${
    opts.opening
      ? `What happens in the video is ${motion ? 'the account under WHAT HAPPENS IN THE VIDEO' : 'what the reply describes'}: the picture is the instant the reply opens on.`
      : 'What happens in the video is the moment of the picture playing on for a few seconds: what the reply has happening at that instant and right after it.'
  }
- reason: one short sentence that says what makes each condition true, or that none is.

THE KINDS:
${opts.tags.map((t) => `- "${t.name}": ${(t.when ?? '').trim().replace(/\s+/g, ' ')}`).join('\n')}`
  const content = `# THE PICTURE (the caption it was made from; this is the video's first frame)
${opts.caption.trim()}

# THE MOMENT IN THE STORY (${opts.opening ? 'the reply; the picture is the instant it opens on' : 'the reply this picture belongs to'})
${opts.moment.trim().slice(0, 3000) || '(no text)'}
${motion ? `\n# WHAT HAPPENS IN THE VIDEO (the director's account, from the picture's instant to the end of the reply)\n${motion}\n` : ''}
Decide now.`
  return [
    { role: 'system', content: withFrame(opts.settings, system) },
    { role: 'user', content }
  ]
}

/** The kinds out of the director's answer: ids of the list (whatever their case). An answer that cannot be read is undefined. */
export function parseTurnTags(raw: string, ids: string[]): { tags: string[]; reason: string } | undefined {
  const text = raw.trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  try {
    const j = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text) as { tags?: unknown; reason?: unknown }
    if (!Array.isArray(j?.tags)) return undefined
    const named = j.tags.filter((x): x is string => typeof x === 'string').map((x) => x.trim().toLowerCase())
    return { tags: ids.filter((id) => named.includes(id.toLowerCase())), reason: typeof j.reason === 'string' ? j.reason.replace(/\s+/g, ' ').trim().slice(0, 400) : '' }
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------- sound prompt (the sound of a video)

/**
 * A sound model is told what is to be heard. How that is best worded depends on the model (one
 * wants a list of sounds, another a sentence, one that watches the video wants little), so the
 * wording is a block the lab rewrites, like the video rules.
 */
const SOUND_RULES_DEFAULT = `SOUND PROMPT RULES (a sound model makes the sound track of a short video of one moment of a story. It may watch the video itself; the prompt tells it what is to be heard):
- FORMAT: one line of 8 to 30 words: the sounds, the most prominent first, separated by commas. Plain words for sounds ("footsteps on gravel", "rain against a window", "a chair creaking"). No sentences about what is seen, no names, no quality words.
- ONLY WHAT WOULD BE HEARD in this place during these seconds: first the sounds of what moves in the video, then the sound of the place itself (the room, the weather, traffic, a crowd).
- NO SPEECH AND NO MUSIC: nobody talks in the sound, and there is no score. Music is named only when it plays in the scene itself (a radio, a band). A breath, a laugh, a sigh, a gasp are sounds and may be named.
- Match the pace and the force of the motion: what is slow and gentle sounds quiet.
- State only what is heard. Never write what is not heard or must not be there.`

const soundRules = defineRule(
  'sound.rules',
  'The rules the sound prompt of a video is written by (the sound workflow for videos, Settings → Voice & sound: a sound model makes the sound track of a finished video). The writer is given the caption the picture was made from, the reply the video belongs to, the place, the motion prompts the video was made from (one per part, in order) and the length of the whole video in seconds. Rewrite it for the sound model in use: what it wants stated, in what form, at what length; a model that watches the video needs less said than one that only reads.',
  SOUND_RULES_DEFAULT,
  { steps: ['sound'] }
)

/** Stands after the sound rules whatever they are rewritten to, as CAPTION_FLOOR does after the caption rules. */
const SOUND_FLOOR = '- Everyone heard is an adult and sounds like one. The voice of a real, identifiable person is never asked for or imitated.'

/**
 * The sound prompt for a video of a scene image: what is to be heard in it, written from what the
 * video shows (the caption of its first frame, the motion prompts it was made from) and the moment
 * of the story it belongs to.
 */
export function soundPromptMessages(opts: {
  settings: Settings
  caption: string // the caption the picture was rendered from
  moment: string // the reply the video belongs to
  place?: string // where the scene is, as the director recorded it
  motions: string[] // the motion prompts of the video's parts, in order
  seconds: number // of the whole video
}): ORMessage[] {
  const { settings, caption, moment, seconds } = opts
  const motions = opts.motions.map((m) => m.trim()).filter(Boolean)
  const system = `You write the sound prompt for a short video made from one picture of an interactive story. A sound model makes the video's sound track; your prompt tells it what is to be heard. Output only the prompt: no preamble, no quotes, no notes.

${soundRules().trim()}
${SOUND_FLOOR}`
  const content = `# THE PICTURE (the caption it was made from; this is the video's first frame)
${caption.trim()}
${opts.place?.trim() ? `\n# THE PLACE\n${opts.place.trim()}\n` : ''}
# THE MOMENT IN THE STORY (the reply the video belongs to)
${moment.trim().slice(0, 3000) || '(no text)'}
${motions.length ? `\n# WHAT MOVES IN THE VIDEO (the motion prompt${motions.length > 1 ? 's of its parts, in order' : ' it was made from'})\n${motions.map((m, i) => (motions.length > 1 ? `${i + 1}. ${m}` : m)).join('\n')}\n` : ''}
Length of the video: about ${secondsText(seconds)} seconds.

Write the sound prompt now.`
  return [
    { role: 'system', content: withFrame(settings, system) },
    { role: 'user', content }
  ]
}

// ---------------------------------------------------------------- video in parts: the plan

export const VIDEO_BEATS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['beats'],
  properties: { beats: { type: 'array', items: { type: 'string' }, description: 'What happens in each part of the video, in order: one entry per part.' } }
} as const

/**
 * The plan of a video made in several parts, for a picture whose turn has none from the director (a
 * turn that was not sent with video, or one directed for another number of parts): what happens in
 * each part, in order. It does what image.beats does on a turn sent with video, and each part's
 * motion prompt is then written from its entry. The wording of the prompts themselves stays with
 * the video.rules block; this only divides the action.
 */
export function videoBeatsMessages(opts: {
  settings: Settings
  caption: string // the caption the picture was rendered from
  brief?: string
  moment: string // the reply the picture belongs to
  parts: number
  seconds: number // of one part
  alternate?: string
  pov: Pov
  /** Sent with video: the picture is the instant the reply opens on, and motion is the director's account of what follows. */
  opening?: boolean
  motion?: string
}): ORMessage[] {
  const { settings, caption, brief, moment, parts, seconds, alternate, pov } = opts
  const opening = !!opts.opening
  const motion = opts.motion?.trim()
  const user = settings.persona.name || 'User'
  const each = secondsText(seconds)
  const system = `You plan a short video made from one picture of an interactive story. An image-to-video model animates the picture in ${parts} parts of about ${each} seconds each, played one after the other as one unbroken shot of about ${secondsText(seconds * parts)} seconds: each part starts on the last frame of the part before it. You decide what happens in each part. A separate writer then turns each entry into the prompt for that part.

Respond with ONLY a JSON object, no prose, no code fences: { "beats": string[] } with EXACTLY ${parts} entries, one per part, in the order they play.

- Each entry is what happens in that part, as ${seconds < 8 ? '1-2 plain sentences' : 'plain sentences'}: who moves which hand or body part, what it does to what, how the others react. Say which figure is meant by what the picture shows of them ("the woman in the red hoodie"). No dialogue, no thoughts, no sound.
- ${partSize(seconds)} Each part begins exactly where the part before it ended; the first begins in the pose the picture shows.
- ${
    opening
      ? `The picture is the instant the reply OPENS on: what the reply describes has not happened yet in it, and the video is that happening, from the picture to how things stand when the reply ends. Split ${motion ? 'WHAT HAPPENS IN THE VIDEO' : 'what the reply has happening'} into ${parts} steps of even weight, in its own order.`
      : `The picture shows one instant of the reply. The video carries on from that instant: what the reply has happening from there on, and where the reply ends there, how the moment in the picture naturally plays out. Split it into ${parts} steps of even weight, in order.`
  } Give no step to two parts. When there are fewer separate actions than parts, give an action its natural stages as parts of their own (reaching for it, doing it, the reaction to it) rather than stretching or repeating one; when there are more, keep the ones that carry the moment and let small ones share a part.
- One place and one camera position for the whole video: no cuts, no change of place, and nobody and nothing enters the frame that is not in the picture.
- Example for 3 parts, of a picture in which a woman holds up her gloved hand, where the reply has her take the glove off, look her hand over and wave: ["The woman pulls the glove off her raised hand with her other hand and lowers it.", "She turns the bare hand back to front before her face, looking at it.", "She lifts the hand and waves it at the camera, smiling."]
${CAPTION_FLOOR}${otherwiseLines(alternate)}${videoPovLine(pov, user)}`

  const content = `# THE PICTURE (the caption it was made from; this is the video's first frame)
${caption.trim()}
${brief?.trim() ? `\n# WHAT THE PICTURE WAS MEANT TO SHOW (the director's shot brief)\n${brief.trim()}\n` : ''}
# THE MOMENT IN THE STORY (${opening ? 'the reply; the picture is the instant it opens on' : 'the reply this picture belongs to'})
${moment.trim().slice(0, 3000) || '(no text)'}
${motion ? `\n# WHAT HAPPENS IN THE VIDEO (the director's account, from the picture's instant to the end of the reply)\n${motion}\n` : ''}
Return the JSON object with ${parts} entries now.`
  return [
    { role: 'system', content: withFrame(settings, system) },
    { role: 'user', content }
  ]
}

/** The entries of a plan (videoBeatsMessages), out of a reply that may have chatter or code fences around the JSON. */
export function parseBeats(raw: string): string[] {
  const text = raw.trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  try {
    const j = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text) as { beats?: unknown } | unknown[]
    const list = Array.isArray(j) ? j : (j as { beats?: unknown }).beats
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : []
  } catch {
    return []
  }
}

// ---------------------------------------------------------------- a video directed from its picture

export const VIDEO_DIRECTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['motion', 'shots', 'camera'],
  properties: {
    motion: { type: 'string', description: "What happens in the video from the picture's instant on, in order." },
    shots: { type: 'string', enum: ['take', 'cuts'], description: 'How the video is filmed: one continuous take, or a rapid sequence of shots with hard cuts.' },
    camera: CAMERA_PROPERTY
  }
} as const

/**
 * The direction of a video that is asked for of a picture from an ordinary turn (the camera button).
 * Such a turn was not written or directed for a video: its picture is the reply's most telling
 * instant, somewhere in the middle of it, and its reply may be mostly speech. So when the video is
 * asked for, the director is shown the picture itself and says what happens from it and how it is
 * filmed, as it does on a turn sent with video (image.motion, image.shots). It is asked only when its
 * model takes pictures: a director that cannot see the picture knows no more of it than the caption
 * the motion writer already has, and the video is then written as it always was.
 */
export function videoDirectionMessages(opts: {
  settings: Settings
  /** The picture, as a data: URL. */
  picture: string
  caption: string // the caption the picture was rendered from
  brief?: string
  /** The user's message the reply answers: what they asked to see, and at what pace. */
  asked?: string
  moment: string // the reply the picture belongs to
  seconds: number
  alternate?: string
  pov: Pov
  /** The pack of the video workflow that makes it: its director's sheet is told (director.video, rule isolation). */
  videoPack?: string
}): (ORMessage | ORPictureMessage)[] {
  const { settings, caption, brief, moment, seconds, alternate, pov } = opts
  const user = settings.persona.name || 'User'
  const each = secondsText(seconds)
  const asked = opts.asked?.trim()
  const system = `You direct a short video made from one picture of an interactive story. An image-to-video model animates the picture: the picture is the video's first frame, and the video is about ${each} seconds long. You are shown the picture itself. You decide what happens in the video and how it is filmed. A separate writer then turns your direction into the prompt for the video model.

Respond with ONLY a JSON object, no prose, no code fences: { "motion": string, "shots": "take" | "cuts", "camera": string }

- Go by what the picture SHOWS, not by what its caption says it was meant to show: where each figure really is, how they stand, what their hands hold, what is within reach, where there is room to move. The caption and the reply tell you who they are and what is going on.
- motion: what happens in the video from the picture's instant on, in plain sentences in the order things happen: who moves which hand or body part, what it does to what, how the others react, and how it ends. Say which figure is meant by what the picture shows of them ("the woman in the red hoodie"). No dialogue and no thoughts: which words are said in the video is chosen separately.
- The picture shows one instant of the reply. The video carries on from that instant: what the reply has happening from there on, and where the reply ends there, how the moment in the picture naturally plays out. Nothing the picture shows as done is done again, and nothing is undone to make room for it.
- PACING: take it from ${user}'s message and from the reply. What ${user}'s message asked to see is what the video is about, at the pace it asks for. A fight, a chase or a struggle is fast: it starts moving in the first instant and fills the video with quick beats, each with a result that can be seen. A quiet or tender moment is slow: unhurried movements, held. As much happens as fits in about ${each} seconds at that pace, no more and no less.
- ${motionSize(seconds)}. Whatever the pace, the beats carry on from what the picture shows and stay inside what the reply has going on.
${shotsRule('shots')}
${cameraRule('camera', user)}
- Nobody and nothing enters the frame that the picture does not show.
${CAPTION_FLOOR}${otherwiseLines(alternate)}${videoPovLine(pov, user)}${sheetBlock('video', directorVideo(undefined, opts.videoPack))}`

  const text = `# THE PICTURE (attached: the video's first frame. This is the caption it was made from)
${caption.trim()}
${brief?.trim() ? `\n# WHAT THE PICTURE WAS MEANT TO SHOW (the director's shot brief)\n${brief.trim()}\n` : ''}${asked ? `\n# WHAT ${user.toUpperCase()} SAID (the message the reply answers)\n${asked.slice(0, 1500)}\n` : ''}
# THE MOMENT IN THE STORY (the reply this picture belongs to)
${moment.trim().slice(0, 3000) || '(no text)'}

Length of the video: about ${each} seconds.

Return the JSON object now.`
  return [
    { role: 'system', content: withFrame(settings, system) },
    {
      role: 'user',
      content: [
        { type: 'text', text },
        { type: 'image_url', image_url: { url: opts.picture } }
      ]
    }
  ]
}

/** A direction out of the director's answer (videoDirectionMessages), or nothing when it holds no account. */
export function parseVideoDirection(raw: string): { motion: string; shots?: VideoShots; camera?: string } | undefined {
  const text = raw.trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  try {
    const j = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text) as { motion?: unknown; shots?: unknown; camera?: unknown }
    const motion = typeof j?.motion === 'string' ? j.motion.trim() : ''
    return motion ? { motion, shots: shotsOf(j.shots), camera: cameraOf(j.camera) } : undefined
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------- character from one prompt

/** Used when the author's prompt names no art style of its own. */
export const GENERATED_IMAGE_STYLE = 'cellphone image, grainy, candid, low-light texture'

export const GENERATE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'chatName', 'tagline', 'tags', 'appearance', 'personality', 'scenario', 'opening', 'imageStyle'],
  properties: {
    name: { type: 'string' },
    chatName: { type: 'string' },
    tagline: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
    appearance: { type: 'string' },
    personality: { type: 'string' },
    scenario: { type: 'string' },
    opening: { type: 'string' },
    imageStyle: { type: 'string', description: 'Empty unless the prompt itself asks for an art style or medium.' }
  }
} as const

const FLOURISH: Record<Flourish, string> = {
  none: `FLOURISH: NONE. Hit the beats of the prompt and nothing else. Every field says only what the prompt states or directly requires. Supply only what the app cannot work without, each in a few plain words: a name if the prompt gives none; in the appearance, the visual basics an image needs (apparent age, build and proportions, hair, eyes, complexion, a default outfit with colours); a place and moment for the scenario. Invent no backstory, no quirks, no extra events.
Lengths: appearance 40-80 words; personality 1-3 sentences; scenario 1-2 sentences.`,
  some: `FLOURISH: SOME. Hit every beat of the prompt, then add a little that the prompt implies but does not say: one or two specific, interesting details per field (a habit, a contradiction, a concrete object, a way of speaking, one telling detail of the place). The prompt's beats stay the centre of every field.
Lengths: appearance 80-130 words; personality 80-150 words; scenario 40-80 words.`,
  lot: `FLOURISH: A LOT. Hit every beat of the prompt, then build a full, lived-in character card around them, the kind an author has spent an evening on. Personality & background: specific past events, what they want and what they are afraid of, a contradiction or two, how they talk (rhythm, vocabulary, verbal habits), how they treat {{user}} and why. Scenario: a concrete place and moment, what is already in motion, and a hook that gives {{user}} something to respond to. Opening: a moment with something already happening, true to the character's voice. Appearance: the full picture, garment by garment.
Lengths: appearance 130-220 words; personality 250-450 words; scenario 80-150 words.`
}

/**
 * A whole character card from one prompt. Example dialogue and author instructions are left to the author.
 * who: the author's words on who the user is to this character ("Who are you" in the dialog). The card
 * is then written for that relationship; the persona itself is written afterwards, from the card
 * (generatePersonaMessages), so this only has to make the card fit it.
 */
export function generateCharacterMessages(prompt: string, flourish: Flourish, settings: Settings, who = ''): ORMessage[] {
  const g = FIELD_GUIDE
  const role = who.trim()
  // with a role given, the default persona's "about" would speak of another one: only its looks still say something
  const persona = [role ? '' : settings.persona.description, settings.persona.appearance && `Appearance: ${settings.persona.appearance}`].filter(Boolean).join(' ')
  const system = `You write a character card for an interactive roleplay app from the author's prompt. The card's fields are read by a director model, a writer model and an image model, so each field has a job.

Respond with ONLY a JSON object, no prose, no code fences, with exactly these keys:
{
  "name": string,         // the card's name as shown in the gallery. Use the prompt's name; invent a fitting one only if it gives none.
  "chatName": string,     // the name used inside the story when it differs from the card name (card "Night-shift Mara" -> "Mara"); otherwise ""
  "tagline": string,      // ${g.tagline.purpose} ${g.tagline.format}
  "tags": string[],       // 3-6 genre/theme tags, lowercase, each 1-3 words
  "appearance": string,   // ${g.appearance.purpose} ${g.appearance.format}
  "personality": string,  // ${g.personality.purpose} ${g.personality.format}
  "scenario": string,     // ${g.scenario.purpose} ${g.scenario.format}
  "opening": string,      // the PLAN for the first message ({{char}}'s opening message, shown as the first reply in every new chat), which the story's writer then writes in its own words. 3 to 6 short plain lines, no more than 90 words: where and when it opens and what is already under way; what {{char}} does, in order; what is said (how many lines, in which manner, about what; not the words themselves); the state {{char}} is in and how it shows; where it stops, so that {{user}} can respond.
  "imageStyle": string    // ONLY if the prompt itself asks for an art style or medium (e.g. "anime", "oil painting", "35mm film"): that style as ${g.imageStyle.format} Otherwise the empty string "".
}

THE PROMPT IS THE BRIEF:
- Every beat in the prompt appears in the card, where it belongs. Never drop one, never contradict one, never tone one down.
- Refer to the character as {{char}} and to the user's character as {{user}} in personality, scenario and opening.
- In the opening only {{char}} (and whoever else the scenario has) acts and speaks. It never has {{user}} act, speak, decide or feel anything, and it ends where {{user}} can respond.
- In appearance, state body proportions with explicit size words (small / medium / large / very large; petite / average / curvy / heavyset; tall / short), and give every garment of the default outfit a specific colour.${
    role
      ? `
- {{user}} IS WHO THE AUTHOR SAYS THEY ARE. "Who {{user}} is" below is part of the brief: the personality (how {{char}} knows {{user}}, what is between them, how {{char}} treats them), the scenario and the opening are written for exactly that person in exactly that role, and nothing in the card contradicts it. The card still describes {{char}} only: {{user}}'s looks are not described, and what {{user}} does, says, thinks or feels is not decided.`
      : ''
  }

DETAIL MUST EARN ITS PLACE:
- Never write description for the sake of length. Add a detail only if it is specific and interesting: something that changes how {{char}} would act or speak, or what a picture of them would show.
- If a sentence could describe anyone, cut it. No lists of generic adjectives ("kind, caring, loyal"), no restating a point in other words, no summaries, no filler.
- The lengths below are ceilings for when there is that much worth saying, not targets to fill.

${FLOURISH[flourish]}`

  const user = `# The author's prompt
${prompt.trim()}
${role ? `\n# Who {{user}} is (the author's words on the user's own character in this card)\n${role}\n` : ''}${
    persona ? `\n# {{user}}${role ? "'s usual looks" : ''} (the user's own character, for context only — do not describe them in the card)\n${persona}\n` : ''
  }
Return the JSON object now.`
  return [
    { role: 'system', content: withFrame(settings, system) },
    { role: 'user', content: user }
  ]
}

// ---------------------------------------------------------------- persona from one prompt

export const PERSONA_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'description', 'appearance'],
  properties: { name: { type: 'string' }, description: { type: 'string' }, appearance: { type: 'string' } }
} as const

/**
 * The user's persona from one prompt: the default one (no character), or the one they have with a
 * character, where the card supplies the role and anything left empty keeps the default persona's.
 * `settings` holds the default persona.
 */
export function generatePersonaMessages(prompt: string, settings: Settings, char?: Character): ORMessage[] {
  const g = FIELD_GUIDE.appearance
  const base = settings.persona
  const looks = `${g.purpose} ${g.format} State body proportions with explicit size words (small / medium / large / very large; slim / average / athletic / heavyset; tall / short) and give every garment of the default outfit a specific colour.`
  const noPersonality = `- NO PERSONALITY: no traits, temperament, feelings, wants, manner or way of speaking, and no decisions about what they will do. The user plays all of that themselves.
- Facts only, each one specific. No filler, no sentence that could describe anyone.`

  if (!char) {
    return [
      {
        role: 'system',
        content: withFrame(
          settings,
          `You write the USER'S PERSONA for an interactive roleplay app from the author's prompt: the character the user plays in their stories. A persona is who they are and what they look like, nothing more.

Respond with ONLY a JSON object, no prose, no code fences, with exactly these keys:
{
  "name": string,        // the prompt's name; invent a fitting one only if it gives none
  "description": string, // who they are: age, occupation, background, what people in a story would know about them. 1-4 short factual sentences in the third person, without placeholders.
  "appearance": string   // ${looks} 60-130 words.
}

RULES:
- The prompt is the brief: every beat of it appears, nothing contradicts it, nothing is toned down.
${noPersonality}`
        )
      },
      { role: 'user', content: `# The author's prompt\n${prompt.trim()}\n\nReturn the JSON object now.` }
    ]
  }

  // the card as written, with {{user}} left as the placeholder for the persona being made
  const m = (t: string): string => (t ?? '').replace(/\{\{char\}\}|<BOT>/gi, char.name).replace(/<USER>/gi, '{{user}}').trim()
  const card = [
    char.tagline && `## Tagline\n${char.tagline}`,
    char.appearance && `## ${char.name}'s appearance\n${m(char.appearance)}`,
    char.personality && `## ${char.name}'s personality & background\n${m(char.personality)}`,
    char.scenario && `## Scenario\n${m(char.scenario)}`,
    char.firstMessage && `## First message\n${m(char.firstMessage).slice(0, 2500)}`
  ]
    .filter(Boolean)
    .join('\n\n')
  const usual = [base.name && `Name: ${base.name}`, base.description && `About them: ${base.description}`, base.appearance && `Appearance: ${base.appearance}`]
    .filter(Boolean)
    .join('\n')

  return [
    {
      role: 'system',
      content: withFrame(
        settings,
        `You write the USER'S PERSONA for one character card of an interactive roleplay app: the character the user plays opposite ${char.name}, called {{user}} in the card. A persona is who they are and what they look like, nothing more.

Respond with ONLY a JSON object, no prose, no code fences, with exactly these keys:
{
  "name": string,        // ${base.name?.trim() ? `"" to keep the user's usual name (${base.name.trim()}). Another name only if the author's prompt gives one or the card's world clearly needs one.` : `the author's prompt's name, or a fitting one for this card's world`}
  "description": string, // {{user}}'s ROLE with ${char.name}: who they are to ${char.name} and in this scenario. Relationship, occupation or position, age if it matters, how they come to be there, and what they wear in that role when it implies something (a uniform, work clothes, armour). 1-4 short factual sentences in the third person, without placeholders or names for {{user}}, e.g. "Night-shift security guard at the museum where Mara restores paintings; has walked her to her car every night for a year. On duty he wears a navy uniform shirt and black trousers."
  "appearance": string   // ${base.appearance?.trim() ? `"" to keep the user's usual looks (given below). Write one ONLY if the author's prompt describes a different-looking person, or the card's world makes the usual looks impossible. When written: ` : ''}${looks} 60-130 words.
}

RULES:
- The author's prompt is the brief: every beat of it appears, nothing contradicts it, nothing is toned down. With no prompt, take the role from the card: who {{user}} already is in its scenario, first message and personality.
- Fit the card: the scenario and first message must work exactly as written with this persona in them. Do not change or describe ${char.name}.
${noPersonality}`
      )
    },
    {
      role: 'user',
      content: `# The author's prompt\n${prompt.trim() || '(none: take the role from the card)'}

# The card: ${char.name}
${card || '(empty)'}
${usual ? `\n# The user's usual persona (the default)\n${usual}\n` : ''}
Return the JSON object now.`
    }
  ]
}
