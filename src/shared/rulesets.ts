/**
 * Rulesets: instruction wording that holds for some stories and some turns and not for others.
 *
 * The rule blocks (server/rules.ts) are one wording for everything the app makes. A ruleset is wording
 * for a kind of story or a kind of moment: a realistic fight, a cartoon, a tender scene. What kind a
 * turn is, is said with tags.
 *
 * - A TAG is a word with a meaning ("realistic", "action"). It is one of three kinds. An always-on tag
 *   has no condition: it holds for every turn of a chat it is on, and only the owner puts it there. A
 *   conditional tag has a condition in plain words: the director says turn by turn whether it is true,
 *   whether or not the tag is on the chat. A kind of shot (shared/shots.ts) has a condition too, but
 *   of the kinds of shot a turn sent with video has exactly one, which the director chooses before it
 *   stages the picture, where it may find any number of conditional tags true afterwards.
 * - A RULESET belongs to a set of tags, and there is one ruleset per set: asking for a new one whose
 *   set exists gives the one that exists. It is open for a turn when every one of its tags is on the
 *   turn, so with the tags realistic, action and karate the rulesets of {realistic}, {action},
 *   {realistic, action} and {realistic, action, karate} are all open, the ones with fewer tags first.
 * - A ruleset holds text for PARTS, each a place in the app's instructions (RULESET_PARTS). The texts
 *   of the open rulesets stand one after the other, fewest tags first; one marked `replace` stands
 *   in place of everything before it.
 *
 * Which tags a turn has: the chat's tags (Chat.tags, or the default in Settings) as far as they are
 * always-on, the conditional tags the director found true of the turn, and the kind of shot it
 * chose. The story writer runs before the director, so its part goes by the chat's tags alone,
 * conditional ones included. The parts that word the director's own staging (SHOT_PARTS) are read
 * before the director has said anything of the turn: they go by the shot they are for and the
 * always-on tags of the chat.
 */

import type { VideoVariant } from './types'
import { SHOT_PARTS, type ShotCard, type ShotPart, type ShotSpec } from './shots'
import type { AlternateSpec } from './alternates'

/**
 * What makes a turn of a ruleset's kind, beside how it is worded: the model that draws its picture,
 * add-ons laid over that model, the workflow that makes its video. Before 2026-12-07 these were
 * three settings for all chats, each with a condition of its own (the model and LoRAs of marked
 * pictures, the LoRAs with a condition, the variants of a video profile); they are one thing, and
 * what a turn is decides them like it decides the wording.
 *
 * Of the open rulesets the more specific one wins: the model and the video workflow are those of
 * the ruleset with the most tags that names one, and of two with as many tags the one made first
 * (as the first of a profile's variants whose condition held used to win). Add-ons add up; one
 * named twice has the strength of the later ruleset.
 */
export interface RulesetLora {
  /** The file, as ComfyUI lists it. */
  name: string
  strength: number
  /** Words the add-on was trained to respond to: added to the picture's caption when it is used. */
  trigger?: string
}
/** A video workflow with what its model needs where that differs from the profile it stands in for (a VideoVariant without its condition: the tags are the condition). */
export type RulesetVideo = Omit<VideoVariant, 'when'>
export interface RulesetUses {
  /** A picture model with no picture pack: from before every picture was made by an adopted workflow. Not applied to a workflow's pictures (passedOver); pictureFor holds the ones that are. */
  model?: string
  /** Add-ons with no picture pack: likewise, from before; not applied. */
  loras?: RulesetLora[]
  /** The workflow that makes the video, in place of the one of the profile. */
  video?: RulesetVideo
  /**
   * The picture model and add-ons for pictures made by an adopted picture workflow, by the id of that
   * workflow's picture pack (shared/packs.ts): one workflow's model files are not another's. A picture
   * of a workflow whose pack has nothing here is made without the ruleset's model and add-ons, and its
   * record says so.
   */
  pictureFor?: Record<string, RulesetPictureUses>
}
/** What a ruleset uses for the pictures of one picture pack. */
export interface RulesetPictureUses {
  model?: string
  loras?: RulesetLora[]
}
export const MAX_RULESET_LORAS = 8

/**
 * The tags the app has by itself. Nobody is asked about them and they cannot be changed or removed:
 * each follows something the app already knows of a turn. A ruleset can be of them like of any tag.
 * (An alternate is the owner's own tag, shared/alternates.ts: a ruleset of it is how "the model for
 * pictures of that kind" is said.)
 */
export const BUILT_IN_TAGS: RuleTag[] = [
  { name: 'high-quality', about: 'You asked for the video in high quality: it is made longer, whichever workflow makes it.', when: 'You pick high quality when you ask for a video. This tag follows that pick.' }
]
export const isBuiltIn = (name: string): boolean => BUILT_IN_TAGS.some((t) => t.name === name)

/**
 * What the app knows of a turn without asking anyone, by the names an "@when" line of a rule block
 * calls it (server/rules.ts): lines under such a line are given only to the turns the fact is true
 * of. They are not tags of the library (no ruleset is of them), and a tag cannot take one of these
 * names. An alternate (shared/alternates.ts) is a tag, and "@when <its name>" holds when it is the
 * picture's alternate.
 */
export const TURN_FACTS: { name: string; about: string }[] = [
  { name: 'first-person', about: "The chat's camera is first person: the picture is what the user's own eyes see." },
  { name: 'second-person', about: "The chat's camera is second person: it stands beside the user and frames the character." },
  { name: 'third-person', about: "The chat's camera is third person: the user can be a figure in the picture." },
  { name: 'with-video', about: 'The turn was sent with a video: its picture is the first frame, the instant the reply opens on.' },
  { name: 'standard', about: 'No alternate holds of the picture: it is made the standard way. (Without alternates every picture is.)' },
  { name: 'several-figures', about: "The director's staging of the picture has two or more entries (figures, groups, or parts of the user's own body in view)." },
  {
    name: 'user-in-view',
    about: "The director's staging has the user in the picture: an entry for a part of their own body (first and second person, where they are never a whole figure), or the user as a figure (third person)."
  }
]
export const isFact = (name: string): boolean => TURN_FACTS.some((f) => f.name === name)

export interface RuleTag {
  /** Lower case, letters, digits and hyphens. */
  name: string
  /** What it stands for, in a sentence: what the owner picks it by, and what the lab reads before it makes another. */
  about: string
  /** A conditional tag: when a turn is of this kind, in plain words (the director reads it). Absent or empty = always-on. */
  when?: string
  /** A kind of shot: the director chooses exactly one of these for a turn sent with video, by their when. */
  shot?: ShotSpec
  /**
   * An alternate (shared/alternates.ts): the director answers of every picture whether its when holds,
   * and the first alternate that holds is the picture's. Its when is required.
   */
  alternate?: AlternateSpec
}

/** The places a ruleset can hold text for. */
export const RULESET_PARTS = ['writer', 'video', 'line', 'picture', 'account', 'camera', 'caption', 'director'] as const
export type RulesetPart = (typeof RULESET_PARTS)[number]

/**
 * The parts that can be worded for one model as well as in general (slice 3 of styles): the video part
 * for a video pack or family (Ruleset.videoFor), the caption part for a picture pack or family
 * (Ruleset.captionFor). The pack's wording stands in place of the general one, else the family's.
 */
export const MODEL_PARTS = ['video', 'caption'] as const
export type ModelPart = (typeof MODEL_PARTS)[number]
export const isModelPart = (part: string): part is ModelPart => (MODEL_PARTS as readonly string[]).includes(part)

/** A part the director reads before it has judged a conditional tag: it goes by the always-on tags of the chat (and the shot it is for). */
export const isChatTagPart = (part: string): boolean => isShotPart(part) || part === 'director'

export const RULESET_PART_ABOUT: Record<RulesetPart, string> = {
  writer:
    'For the story writer: what a story of this kind reads like (tone, pacing, what it dwells on). Bullet lines starting with "- ". It goes by the tags of the chat, since the reply is written before the director says what kind of turn it is. In a ruleset one of whose tags is a kind of shot it is something else: one or two plain sentences, no bullets, on what a reply filmed as this shot has happen from its first sentence to its last. The writer reads it on a turn sent with video, for every shot offered, under HOW THIS REPLY WILL BE FILMED, and writes a reply that is one of them whole.',
  video:
    'For the writer of a motion prompt, after the video.rules block: how a video of this kind is prompted (its look line, its shape, an example). Since rule isolation it is told only as worded for one video model (the pack of the workflow that makes the video): the general text is kept and told to no video. Marked replace, it stands in place of the video.default block and of the less specific rulesets; otherwise it follows them.',
  line: 'For the pick of the line said in a video, after the video.line block: which line a video of this kind has. Bullet lines starting with "- ".',
  picture:
    "Only in a ruleset one of whose tags is a kind of shot. For the director, under THE SHOT \"<name>\": where the picture's instant lies and what the picture shows when this is the shot. One paragraph, no bullets. {user} stands for the player's character. A shot is offered to the director once a ruleset gives it this part.",
  account:
    'Only in a ruleset one of whose tags is a kind of shot. For the director, after the picture part: how what happens is told and timed in this shot. One paragraph. {account} stands for the key it is told under (image.motion or image.beats).',
  camera:
    'Only in a ruleset one of whose tags is a kind of shot whose camera moves or does what was asked. For the director, under image.camera, read after the words: For "<name>". How the move is said, with example sentences of this shot\'s own move.',
  caption:
    'For the caption writer, after the caption blocks (caption.rules and caption.extra) and before the fixed lines that close them: how a picture of this kind is captioned (its look, what to name, what to leave out). Since rule isolation it is told only as worded for one picture model (the pack of the picture workflow in force): the general text and a family text are kept and told to no picture. Marked replace, it stands in place of the less specific rulesets; otherwise it follows them.',
  director:
    "For the director, after the director.extra block: how a turn of this kind is directed (what its pictures stage, frame and leave out). It goes by the chat's always-on tags, since the director reads it before it has judged a conditional tag: a ruleset with a conditional tag or a kind of shot cannot hold it. Marked replace, it stands in place of the less specific rulesets; otherwise it follows them."
}
export const isShotPart = (part: string): part is ShotPart => (SHOT_PARTS as readonly string[]).includes(part)

export interface RulesetText {
  text: string
  /** It stands in place of what the less specific rulesets (and, for video, the video.default block) give, not after it. */
  replace?: boolean
}

export interface Ruleset {
  /** Its identity: sorted, at least one. */
  tags: string[]
  /** What it is for, in a sentence. */
  about: string
  parts: Partial<Record<RulesetPart, RulesetText>>
  /**
   * The video part as it is worded for one model, by the id of its pack (shared/packs.ts): how a
   * video of this kind is prompted when that pack makes it. It stands in place of parts.video for
   * such a video and nowhere else, so a kind of moment can be worded once for each model that
   * wants another shape, and a job that is switched to another model keeps the wording of both.
   */
  videoFor?: Record<string, RulesetText>
  /**
   * The caption part as it is worded for one picture model, by the id of its picture pack, or for a
   * family of picture models (family:<id>). For a picture of that pack the pack's wording stands in
   * place of parts.caption, else its family's (slice 3 of styles). videoFor takes family:<id> keys
   * as well, for a family of video models.
   */
  captionFor?: Record<string, RulesetText>
  /** What makes a turn of this kind: a picture model, add-ons, a video workflow. */
  uses?: RulesetUses
  createdAt: string
  changedAt?: string
  changedBy?: string
}

export interface RulesetLibrary {
  tags: RuleTag[]
  rulesets: Ruleset[]
  /** The sets a library begins with that this one was given already (server/rulesets.ts): each is given once, and is the lab's from then on. */
  starters?: string[]
}

/** One block of the wording the app ships with for a step (server/rules.ts), as the Rules view reads it: the text in effect, and whether the lab rewrote it. */
export interface RuleBlockView {
  id: string
  about: string
  text: string
  rewritten: boolean
  changedAt?: string
  changedBy?: string
}

export const MAX_RULE_TAGS = 60
export const MAX_RULESETS = 200
/** The most tags one ruleset is of, and the most a chat has. */
export const MAX_TAGS_PER_SET = 6
export const MAX_CHAT_TAGS = 12
export const MAX_RULESET_TEXT = 30_000

const TAG = /^[a-z0-9][a-z0-9-]{0,29}$/

/** A tag as it is stored: lower case, spaces and underscores as hyphens. '' for what cannot be a tag. */
export function tagName(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const name = raw
    .trim()
    .toLowerCase()
    .replace(/^#/, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return TAG.test(name) ? name : ''
}

/** A set of tags as it is stored: each once, sorted. Accepts a list, or one text with commas, pluses or spaces between the tags. */
export function tagSet(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,+;\s]+/) : []
  return [...new Set(list.map(tagName).filter(Boolean))].sort()
}

/** A set of tags as one word: what two sets are the same by. */
export const tagKey = (tags: string[]): string => [...tags].sort().join('+')

/** "{action, realistic}" */
export const tagText = (tags: string[]): string => `{${tags.join(', ')}}`

export const isConditional = (tag: RuleTag | undefined): boolean => !!tag?.when?.trim()

/** The tag is a kind of shot: chosen by the director, one per turn sent with video, before it stages the picture. */
export const isShot = (tag: RuleTag | undefined): boolean => !!tag?.shot

/** The tag is an alternate (shared/alternates.ts): the director answers it under a key of its own, never under image.tags. */
export const isAlternateTag = (tag: RuleTag | undefined): boolean => !!tag?.alternate && isConditional(tag)

/** Which of the four kinds a tag is. */
export const tagKind = (tag: RuleTag): 'always-on' | 'conditional' | 'shot' | 'alternate' =>
  isShot(tag) ? 'shot' : isAlternateTag(tag) ? 'alternate' : isConditional(tag) ? 'conditional' : 'always-on'

export const tagNamed = (lib: RulesetLibrary, name: string): RuleTag | undefined => lib.tags.find((t) => t.name === name)

export const rulesetOf = (lib: RulesetLibrary, tags: string[]): Ruleset | undefined => lib.rulesets.find((r) => tagKey(r.tags) === tagKey(tags))

/** Of these names, the ones that are tags of the library. */
export const knownTags = (lib: RulesetLibrary, names: string[] | undefined): string[] => tagSet(names ?? []).filter((n) => !!tagNamed(lib, n))

/**
 * The conditional tags the director is asked about: those that a ruleset is of, and those that an
 * "@when" line of a rule block names (named: server/rules.ts namedTags). A tag neither names
 * changes nothing, so nobody is asked whether it holds.
 */
export function askedTags(lib: RulesetLibrary, named: string[] = []): RuleTag[] {
  const used = new Set([...lib.rulesets.flatMap((r) => r.tags), ...named])
  // the built-in tags follow what the app knows already: nobody is asked about them
  // and a kind of shot is not found true or false: it is chosen, one of them, before the picture is staged;
  // an alternate is answered under a key of its own, whether or not anything names it
  return lib.tags.filter((t) => isConditional(t) && !isShot(t) && !isAlternateTag(t) && used.has(t.name) && !isBuiltIn(t.name))
}

/** The ruleset has something under uses. */
export const hasUses = (r: Pick<Ruleset, 'uses'>): boolean => !!(r.uses?.model || r.uses?.loras?.length || r.uses?.video?.workflow || Object.keys(r.uses?.pictureFor ?? {}).length)

export interface UsesStack {
  model?: string
  loras: RulesetLora[]
  video?: RulesetVideo
  /** The rulesets each came from: of the model and of the video the one that won, of the add-ons every one that brought some. */
  from: { model?: string[]; video?: string[]; loras: string[][] }
  /**
   * Under an adopted picture workflow: the rulesets whose picture model or add-ons were left out, in
   * words (they are for another picture pack, or for none). Absent while no picture workflow is set up.
   */
  passedOver?: string[]
  /**
   * What a ruleset names that is not applied because it would swap in another checkpoint (rule
   * isolation, slice C), in words: a video workflow of another pack than the one it stands in for
   * (videoFits), a picture model of another checkpoint (server/stylemodels.ts). Absent when nothing was.
   */
  notApplied?: string[]
}

/**
 * What the rulesets open for a set of tags use, the more specific over the more general (see
 * RulesetUses). picture: an adopted picture workflow is in force, and this is its pack ('' when it has
 * none yet): a ruleset's picture model and add-ons are those it has for that pack (pictureFor), and
 * the ones it has for another pack, or for none, are left out and said (passedOver).
 * videoFits: whether a ruleset's video workflow may stand where it would (a workflow of the same pack as
 * the one it stands in for: rule isolation, slice C); one that may not is passed over, so a less specific
 * ruleset's that may wins, and said in notApplied (why: the words for it).
 */
export function usesOf(lib: RulesetLibrary, tags: string[], picture?: { workflow: string; pack: string }, videoFits?: { fits: (workflow: string) => boolean; why: (workflow: string, tags: string[]) => string }): UsesStack {
  const out: UsesStack = { loras: [], from: { loras: [] }, ...(picture ? { passedOver: [] } : {}) }
  // openRulesets gives the ones with fewer tags first, and of those with as many the older first
  for (const r of openRulesets(lib, tags)) {
    const plain = r.uses
    if (!plain) continue
    let u: Pick<RulesetUses, 'model' | 'loras' | 'video'> = plain
    if (picture) {
      const own = picture.pack ? plain.pictureFor?.[picture.pack] : undefined
      const others = [plain.model || plain.loras?.length ? 'no picture pack (from before picture packs)' : '', ...Object.keys(plain.pictureFor ?? {}).filter((id) => id !== picture.pack).map((id) => `the picture pack ${id}`)].filter(Boolean)
      if (others.length && !(own?.model || own?.loras?.length))
        out.passedOver!.push(`the picture model and add-ons of the ruleset ${tagText(r.tags)}: they are for ${others.join(' and ')}, and the picture workflow "${picture.workflow}" is in force${picture.pack ? ` (its pack ${picture.pack} has none of its own there)` : ' (it has no picture pack yet)'}`)
      u = { model: own?.model, loras: own?.loras, video: plain.video }
    }
    if (u.model && r.tags.length > (out.from.model?.length ?? 0)) {
      out.model = u.model
      out.from.model = r.tags
    }
    if (u.video?.workflow && videoFits && !videoFits.fits(u.video.workflow)) out.notApplied = [...(out.notApplied ?? []), videoFits.why(u.video.workflow, r.tags)]
    else if (u.video?.workflow && r.tags.length > (out.from.video?.length ?? 0)) {
      out.video = u.video
      out.from.video = r.tags
    }
    if (u.loras?.length) {
      for (const l of u.loras) {
        const at = out.loras.findIndex((x) => x.name === l.name)
        if (at >= 0) out.loras[at] = l
        else out.loras.push(l)
      }
      out.from.loras.push(r.tags)
    }
  }
  return out
}

/**
 * The tags of a turn: the always-on tags of its chat, and the conditional tags found true of it
 * (picked: by the director, whether or not they are on the chat), and the kind of shot the director
 * chose for its video (shot).
 */
export function turnTags(lib: RulesetLibrary, chatTags: string[], picked: string[] | undefined, shot?: string): string[] {
  const on = knownTags(lib, chatTags).filter((n) => !isConditional(tagNamed(lib, n)))
  const found = knownTags(lib, picked).filter((n) => isConditional(tagNamed(lib, n)) && !isShot(tagNamed(lib, n)) && !isAlternateTag(tagNamed(lib, n)))
  const filmed = shot && isShot(tagNamed(lib, shot)) ? [shot] : []
  return tagSet([...on, ...found, ...filmed])
}

/**
 * The kinds of shot as a turn is given them (ShotCard): each shot tag with what the rulesets open
 * for it say of the picture, of the account and of how the camera's move is said. chatTags: the tags
 * of the chat, of which the always-on ones count (the director reads this before it has judged a
 * conditional one). A shot no ruleset gives a picture part is not among them: nothing would follow
 * from choosing it.
 */
export function shotCards(lib: RulesetLibrary, chatTags: string[] = []): ShotCard[] {
  const on = knownTags(lib, chatTags).filter((n) => !isConditional(tagNamed(lib, n)))
  const line = (text: string): string => text.replace(/\s*\n\s*/g, ' ').trim()
  const out: ShotCard[] = []
  for (const t of lib.tags) {
    if (!t.shot) continue
    const of = (part: ShotPart): string => line(stackOf(lib, [...on, t.name], part).text)
    const picture = of('picture')
    if (!picture) continue
    const account = of('account')
    // for the writer: only what the rulesets of the shot itself say (the always-on tags have writer parts of their own, which the writer has already)
    const reply = line(
      openRulesets(lib, [...on, t.name])
        .filter((r) => r.tags.includes(t.name))
        .map((r) => r.parts.writer?.text.trim() ?? '')
        .filter(Boolean)
        .join(' ')
    )
    const cameraHow = t.shot.camera === 'still' ? '' : of('camera')
    const own = rulesetOf(lib, [t.name])
    out.push({
      id: t.name,
      name: t.shot.title || t.name,
      about: t.about,
      when: t.when ?? '',
      picture,
      ...(account ? { account } : {}),
      ...(reply ? { reply } : {}),
      camera: t.shot.camera,
      ...(cameraHow ? { cameraHow } : {}),
      ...(t.shot.move && t.shot.camera === 'moves' ? { move: t.shot.move } : {}),
      offered: t.shot.directed ? 'directed' : 'always',
      ...(t.shot.alternate ? { alternate: t.shot.alternate } : {}),
      pass: t.shot.pass,
      changedAt: own?.changedAt ?? own?.createdAt,
      changedBy: own?.changedBy
    })
  }
  return out
}

/** The rulesets open for a set of tags: every one all of whose tags are in the set, the ones with fewer tags first, then the older first. */
export function openRulesets(lib: RulesetLibrary, tags: string[]): Ruleset[] {
  const have = new Set(tags)
  return lib.rulesets
    .filter((r) => r.tags.length > 0 && r.tags.every((t) => have.has(t)))
    .sort((a, b) => a.tags.length - b.tags.length || a.createdAt.localeCompare(b.createdAt) || tagKey(a.tags).localeCompare(tagKey(b.tags)))
}

export interface RulesetStack {
  /** The texts in the order they stand, joined; '' when there is nothing. */
  text: string
  /** The rulesets whose text is in it, in that order. */
  from: string[][]
  /** The text given as the start (the default block) is still in it: no ruleset replaced it. */
  keepsBase: boolean
}

/**
 * What the open rulesets give for one part. base: a text that stands first, for a part that has a
 * default of its own (the video.default block), and that a ruleset marked replace takes the place of.
 * pack: for the video and caption parts (the generator parts), the model pack that makes the video or
 * the picture. Since rule isolation only a ruleset's text worded for that pack (Ruleset.videoFor,
 * captionFor) is told of a generator part: its general text and a family's are not, and without a pack
 * nothing is.
 */
export function stackOf(lib: RulesetLibrary, tags: string[], part: RulesetPart, base = '', pack?: string): RulesetStack {
  let texts: string[] = base.trim() ? [base.trim()] : []
  let from: string[][] = []
  let keepsBase = !!base.trim()
  for (const r of openRulesets(lib, tags)) {
    // a generator part (rule isolation): the ruleset's wording for the model pack that makes the video or the picture, and nothing else
    const byModel = part === 'video' ? r.videoFor : part === 'caption' ? r.captionFor : undefined
    const p = isModelPart(part) ? (pack ? byModel?.[pack] : undefined) : r.parts[part]
    if (!p?.text.trim()) continue
    if (p.replace) {
      texts = []
      from = []
      keepsBase = false
    }
    texts.push(p.text.trim())
    from.push(r.tags)
  }
  return { text: texts.join('\n'), from, keepsBase }
}

/** The tags as they are named to a model: "realistic (photographic, live-action); action (bodies fight...)". */
export const tagsLine = (lib: RulesetLibrary, tags: string[]): string =>
  tags
    .map((n) => {
      const about = tagNamed(lib, n)?.about.trim().replace(/\s+/g, ' ').replace(/\.$/, '')
      return about ? `${n} (${about})` : n
    })
    .join('; ')
