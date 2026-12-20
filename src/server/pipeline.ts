import { broadcast } from './events'
import { chatNameOf } from '../shared/names'
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  Aspect,
  AssistField,
  AssistMode,
  Character,
  CharacterImageCandidate,
  CharacterImageKind,
  Chat,
  DirectorOutput,
  Flourish,
  ImageProgressEvent,
  Message,
  PersonaDraft,
  Pov,
  ReplyPlan,
  RuleSelection,
  LoraUse,
  ReferenceSource,
  ReferenceView,
  PictureCheck,
  SceneImage,
  SceneState,
  SceneVideo,
  VideoPart,
  Settings,
  StreamEvent,
  Swipe,
  ReviseField,
  ReviseResult,
  FormUpdateResult,
  TurnaroundView,
  VariantSpec,
  VideoPreviewEvent,
  VideoNumbers,
  VideoProfile,
  VideoProgressEvent,
  VideoVariant,
  VideoInput,
  VideoPromptPieces,
  DirectorStreamEvent,
  Thinking
} from '../shared/types'
import { formVersionOf, pendingFormChanges } from '../shared/cardform'
import { formUpdateFieldMessages, formUpdatePlanMessages } from './formprompts'
import { cleanGuide, hasFirstLast, highLengthOf, profileOfAlternate, stretched, MAX_CHAT_DIRECTION, MAX_VIDEO_PARTS, TURN_KINDS, TURNAROUND_VIEWS, turnKindOf, wornItems, plainItem, videoPartsWanted, type TurnGuide, type TurnKind, type VideoQuality, type VideoShots } from '../shared/types'
import { DEFAULT_PERSONA_ID, personaFor } from '../shared/persona'
import { askedTags, isConditional, isShot, knownTags, MAX_CHAT_TAGS, tagNamed, tagSet, tagText, turnTags, type RulesetVideo, type UsesStack } from '../shared/rulesets'
import { directionCorrection, expectCorrection, expectLabel, hasPhrase, holds, meets, missed, namedTags, selectionOf, stillHolds, turnContext, unguided, unmet, wordingLevels, type ExpectUse, type RuleContext } from './rules'
import * as comfy from './comfy'
import * as gate from './gate'
import * as ratings from './ratings'
import { asRating, cleanHide, cleanScreen, type RatedBy, type Rating } from '../shared/screen'
import * as eleven from './eleven'
import * as or from './openrouter'
import * as calls from './calls'
import { AsyncLocalStorage } from 'node:async_hooks'
import { flowOf } from './turnflow'
import { recipesOf } from './recipe'
import type { TurnRecipes } from '../shared/recipe'
import {
  ESTABLISHED_SCHEMA,
  FIRST_MOVE_SCHEMA,
  RELEASED_SCHEMA,
  STAGING_SCHEMA,
  UNDER_WAY_SCHEMA,
  establishedCorrection,
  establishedFaults,
  establishedMessages,
  firstFrameCorrection,
  firstFrameFaults,
  firstMoveCorrection,
  firstMoveFaults,
  firstMoveMessages,
  parseEstablished,
  parseFirstMoves,
  parseReleased,
  parseShown,
  parseStaging,
  releasedCorrection,
  releasedFaults,
  releasedMessages,
  releasedOf,
  releasedPromptCorrection,
  shownReminder,
  parseUnderWay,
  stagingCorrection,
  stagingFaults,
  stagingMessages,
  underWayCorrection,
  underWayFaults,
  underWayMessages,
  type Established,
  type FirstMove,
  type Released,
  type UnderWay
} from './firstframe'
import {
  assistMessages,
  checkEdit,
  DESCRIBE_INSTRUCTION,
  directionFields,
  directionWords,
  directorMessages,
  directorSchema,
  history,
  macros,
  withFrame,
  parseDirector,
  referenceMessages,
  referenceViewMessages,
  sceneFrom,
  mentions,
  namesPartOf,
  FIELD_GUIDE,
  GENERATE_SCHEMA,
  GENERATED_IMAGE_STYLE,
  generateCharacterMessages,
  generatePersonaMessages,
  PERSONA_SCHEMA,
  personaReferenceMessages,
  personaSceneMessages,
  imagePromptMessages,
  fixedFor,
  withFixed,
  variantMessages,
  videoChangesMessages,
  videoOpeningMessages,
  openingOf,
  dialogueOf,
  videoUnguided,
  soundPromptMessages,
  videoBeatsMessages,
  VIDEO_BEATS_SCHEMA,
  parseBeats,
  videoDirectionMessages,
  VIDEO_DIRECTION_SCHEMA,
  parseVideoDirection,
  cameraOf,
  shotCardsFor,
  alternates,
  videoLineMessages,
  VIDEO_LINE_SCHEMA,
  parseVideoLine,
  type SpokenCue,
  turnTagsMessages,
  TURN_TAGS_SCHEMA,
  parseTurnTags,
  REVISE_PLAN_SCHEMA,
  reviseFieldMessages,
  firstMessageMessages,
  OPENING_LENGTH,
  reviseFieldText,
  revisePlanMessages,
  reviseVoiceMessages,
  thumbnailMessages,
  writerMessages,
  replyPlanMessages,
  currentLook
} from './prompts'
import { plannedShot, shotCamera } from './shots'
import {
  blankCharacter,
  charDir,
  chatDir,
  currentScene,
  emptyScene,
  getCharacter,
  getChat,
  getSettings,
  personaDir,
  saveCharacter,
  saveChat,
  saveSettings,
  touchModels,
  uid
} from './store'
import * as videos from './video'
import { assembleVideoPrompt, fillOpening, placesOf } from './videoassembly'
import * as rulesets from './rulesets'
import * as packs from './packs'
import * as pictures from './pictures'
import * as styles from './styles'
import * as stylemodels from './stylemodels'
import { styleChat, styleNow, withStyle } from './stylescope'
import type { Style } from '../shared/styles'
import { pictureSettingsFor } from '../shared/alternates'
import { PACK_BLOCKS, PACK_ORIGIN_LABEL, type ModelPack } from '../shared/packs'
import * as sounds from './sound'
import * as timing from './timing'
import * as notify from './notify'
import * as pictureCheck from './picturecheck'

// ---------- plumbing ----------

function emit(chat: Chat): void {
  broadcast('chat:update', chat)
}

async function persist(chat: Chat): Promise<void> {
  emit(chat)
  tagTexts(chat)
  await saveChat(chat)
}

// ---------- the screen: what a turn makes is rated beside it (shared/screen.ts, ratings.ts) ----------
// Nothing here is awaited by a turn: a rating arrives when it arrives, and until then the thing has
// none, which a moderated reader is handed as "not rated yet".

const screenAuto = async (): Promise<boolean> => cleanScreen((await getSettings()).screen).auto

const tagTimers = new Map<string, NodeJS.Timeout>()
/**
 * The texts of a chat's latest turns are asked to be rated: a moment after the chat was last saved,
 * so that a turn is asked about once and not with every step, and only while no reply is being
 * written (a half-written reply is another text than the finished one).
 */
function tagTexts(chat: Chat): void {
  clearTimeout(tagTimers.get(chat.id))
  const timer = setTimeout(() => {
    tagTimers.delete(chat.id)
    void (async () => {
      if (!(await screenAuto())) return
      // hidden from moderated models is hidden from every reader the screen has: nothing of it would ever be handed over
      if (chat.hideFrom?.moderated || (await getCharacter(chat.characterId))?.hideFrom?.moderated) return
      // a chat in a private style is private whole: nothing of it is put to the decision model
      if (await gate.inPrivateStyle(chat)) return
      if (chat.messages.some((m) => m.swipes.some((s) => s.status === 'writing' || s.status === 'directing'))) return
      ratings.want(gate.unratedIn({ title: chat.title, direction: chat.direction, scene: chat.initialScene, messages: chat.messages.slice(-2) }))
    })().catch(() => undefined)
  }, 1500)
  timer.unref()
  tagTimers.set(chat.id, timer)
}

/** A rating that came in after the turn went on: kept with the chat, if the chat is still the one in use. */
async function tagged(chat: Chat): Promise<void> {
  if ((await getChat(chat.id)) === chat) await persist(chat)
}

/** An alternate whose pictures and videos are private (AlternateSpec.private). */
const privateAlternate = (name: string | undefined): boolean => !!name && alternates().some((a) => a.name === name && a.private)

/**
 * What is made now is made in a style the owner marked private (Style.privacy): the style in force for
 * it (stylescope), else the one its turn was made in, else its chat's own.
 */
const madeInPrivateStyle = (chat: Pick<Chat, 'style'>, swipe?: Pick<Swipe, 'style'>): boolean => {
  const id = styleNow()?.id ?? swipe?.style ?? chat.style
  return !!id && styles.privateStyles().has(id)
}

/**
 * An alternate's name while the library has that alternate: a picture directed as one that has since
 * gone is made the standard way (as a picture directed before alternates were set up).
 */
const liveAlternate = (name: string | undefined): string | undefined => (name && alternates().some((a) => a.name === name) ? name : undefined)

/**
 * A picture that was just made gets its tag. One made as an alternate whose media are held is held at
 * once, with no model asked; any other is rated by the decision model in the background, when rating is on.
 */
function tagPicture(chat: Chat, img: SceneImage, png: Buffer, swipe?: Pick<Swipe, 'style'>): void {
  // a new file: whatever the picture before it was rated says nothing of this one
  img.rating = img.ratedBy = undefined
  if (madeInPrivateStyle(chat, swipe)) {
    img.rating = 'private'
    img.ratedBy = 'style'
    ratings.setFile(png, 'private', 'style')
    return
  }
  if (privateAlternate(img.alternate)) {
    img.rating = 'private'
    img.ratedBy = 'direction'
    ratings.setFile(png, 'private', 'direction')
    return
  }
  const known = ratings.fileRating(png)
  if (known) {
    img.rating = known.r
    img.ratedBy = known.by
    return
  }
  void (async () => {
    if (!(await screenAuto())) return
    const entry = await ratings.ratePicture(png)
    if (!entry) return
    img.rating = entry.r
    img.ratedBy = entry.by
    await tagged(chat)
  })().catch(() => undefined)
}

/**
 * A video that was just made gets its tag. Held at once when it was made as an alternate whose media are held. Else,
 * in the background: private when its picture is (the picture is its first frame), and otherwise by
 * six frames taken evenly along it, any of which makes it private.
 */
function tagVideo(chat: Chat, image: SceneImage, vid: SceneVideo, file: comfy.VideoFile, alternate: string | undefined, swipe?: Pick<Swipe, 'style'>): void {
  const set = (rating: Rating, by: RatedBy): void => {
    vid.rating = rating
    vid.ratedBy = by
  }
  vid.rating = vid.ratedBy = undefined
  if (madeInPrivateStyle(chat, swipe)) {
    set('private', 'style')
    ratings.setFile(file.data, 'private', 'style')
    return
  }
  if (privateAlternate(alternate) || privateAlternate(image.alternate)) {
    set('private', 'direction')
    ratings.setFile(file.data, 'private', 'direction')
    return
  }
  void (async () => {
    if (!(await screenAuto())) return
    let first = image.rating
    if (!first && image.file) first = (await ratings.ratePicture(await readFile(join(chatDir(chat.id), image.file))))?.r
    if (first === 'private') {
      set('private', 'picture')
      ratings.setFile(file.data, 'private', 'picture')
    } else {
      // a picture that could not be rated: the video's own first frame is rated with the other two
      const entry = await ratings.rateVideo(file, { first: first !== 'public' })
      if (!entry) return
      set(entry.r, entry.by)
    }
    await tagged(chat)
  })().catch(() => undefined)
}

/** The owner's own tag for a picture or a video of a chat (the scene panel), or (anything but public and private) that tag taken away. */
export async function rateMedia(chatId: string, swipeId: string, what: unknown, rating: unknown): Promise<void> {
  const { chat } = await load(chatId)
  const swipe = findSwipe(chat, swipeId)
  const target = what === 'video' ? swipe?.image?.video : what === 'endImage' ? swipe?.endImage : swipe?.image
  if (!swipe || !target?.file) throw new Error('There is nothing finished there to tag.')
  const mine = asRating(rating) ?? null
  const data = await readFile(join(chatDir(chat.id), target.file))
  ratings.setOwner(data, mine)
  target.rating = mine ?? undefined
  target.ratedBy = mine ? 'owner' : undefined
  await persist(chat)
  if (mine) return
  // without the owner's tag it is rated like any other
  if (what === 'video') tagVideo(chat, swipe.image!, swipe.image!.video!, { data, ext: target.file.split('.').pop() ?? 'mp4' }, videoAlternateOf(swipe, swipe.image!), swipe)
  else tagPicture(chat, target as SceneImage, data, swipe)
}

/** The owner's switches on a chat: hidden from the engineer, hidden from moderated models (shared/screen.ts). */
export async function setHidden(chatId: string, hide: unknown): Promise<void> {
  const { chat } = await load(chatId)
  chat.hideFrom = cleanHide(hide)
  await persist(chat)
}

const controllers = new Map<string, AbortController>()

function controllerFor(chatId: string): AbortController {
  controllers.get(chatId)?.abort()
  const c = new AbortController()
  controllers.set(chatId, c)
  return c
}

export function stop(chatId: string): void {
  controllers.get(chatId)?.abort()
  controllers.delete(chatId)
}

/**
 * The character as stories see it: `name` is the chat name ("Emmie"), not the card name ("Hypno
 * Emmie"), so prompts, {{char}} and reply clean-up all use it. Never save this object.
 */
function storyChar(c: Character): Character {
  return { ...c, name: chatNameOf(c) }
}

/**
 * Settings as one character's stories see them: the persona is the one the user has with that
 * character (their own fields, the default persona for the rest), so prompts, {{user}} and image
 * captions all use it. Never save this object.
 */
function storySettings(settings: Settings, char: Character): Settings {
  return { ...settings, persona: personaFor(char, settings.persona) }
}

/** The reference image of the user's persona with a character: the character's own, or the default persona's. */
function personaReferenceFile(char: Character, settings: Settings): string | undefined {
  const persona = personaFor(char, settings.persona)
  if (!persona.reference) return undefined
  return join(persona.own ? charDir(char.id) : personaDir(), persona.reference)
}

async function load(chatId: string): Promise<{ chat: Chat; char: Character }> {
  const chat = await getChat(chatId)
  if (!chat) throw new Error('Chat not found')
  const char = await getCharacter(chat.characterId)
  if (!char) throw new Error('Character not found')
  return { chat, char: storyChar(char) }
}

function newSwipe(content = '', status: Swipe['status'] = 'directing'): Swipe {
  return { id: uid(), content, status, createdAt: Date.now() }
}

function findSwipe(chat: Chat, swipeId: string): Swipe | undefined {
  for (const m of chat.messages) for (const s of m.swipes) if (s.id === swipeId) return s
  return undefined
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

// ---------- director ----------

async function directed(opts: {
  char: Character
  scene: SceneState
  turns: ReturnType<typeof history>
  pov: Pov
  establishing?: boolean
  /** Sent with video: the picture is the instant the reply opens on, and the director says what happens from there. */
  video?: boolean
  signal?: AbortSignal
  /** Another model than the one set as director (the lab trying one on a turn). */
  model?: string
  /** The answer as it is written, and what the model reasons before it (a model that reasons): everything so far. */
  onStream?: (text: string, thinking: string) => void
  /** The owner's direction for the turn (TurnGuide): its texts for the picture or the video, and first-and-last. */
  guide?: TurnGuide
  /** The plan the reply was written from, when replies are planned first: the shot it names is the shot of the turn. */
  plan?: string
  /** 'none': sent as text, no picture is made. Otherwise one is. */
  picture?: 'none' | 'asked'
  /**
   * The "@expect" lines (as expectLabel writes them) that the chat's reply before this one still
   * lacked after its own second answer (futileExpects). A first answer that lacks only these, and has
   * nothing else wrong, is not directed again: a second answer did not get them last time either.
   */
  futile?: string[]
  /** The standing direction of the chat the turn is of (Chat.direction). */
  direction?: string
  /** The tags of the chat the turn is of (chatTagsOf): lines of the director's rule blocks that are for chats of other tags are left out. Absent: nothing is known of the chat's tags, and such lines are given. */
  chatTags?: string[]
  /** Sent with video in high quality: the video is then so many times as long (highLength), and that length is the one the director is told. */
  quality?: VideoQuality
  /** Sent with video at a length of its own (Swipe.videoParts): the parts the video is made in, in place of the setting. */
  parts?: number
  /** The settings to direct by, in place of the saved ones (the lab making a turn again with other story models: withStoryModels). */
  settings?: Settings
}): Promise<{ out: DirectorOutput; raw: string; thinking: string; /** How long its instructions were, in characters, and what it was given of the rule blocks. */ instructions: number; rules: RuleContext; /** The "@expect" lines of director.extra its first answer was held to, and whether the direction returned meets each. */ held: { line: string; met: boolean }[] }> {
  const settings = storySettings(opts.settings ?? (await getSettings()), opts.char)
  const model = opts.model || settings.openrouter.directorModel
  // the length the director is told: that of the standard profile at the turn's quality (a high quality video is so
  // many times as long), since whether it is a video of an alternate and which ruleset's workflow
  // makes it are the director's own to say. A video made in parts (Settings → Video, split): this is the length of one
  // part; a longer video made in one render is one clip of the whole length (videoSettingsFor)
  const video = videos.videoSettingsFor(settings.video, opts.quality, opts.parts)
  // a video from a first picture to a last one is one part: the two pictures say where it starts and ends
  const firstLast = !!opts.video && !opts.establishing && !!opts.guide?.firstLast
  const videoParts = opts.video && !firstLast ? video.parts : 1
  // which kinds of moment the turn is: the conditional tags a ruleset is of, or that a rule block has lines for
  const lib = rulesets.library()
  const asked = askedTags(lib, namedTags())
  // the video model in force, whose director's sheet a turn sent with video is told (rule isolation): the standard profile's, as the length is
  const videoPack = opts.video && !opts.establishing ? videoPackOf(settings, undefined)?.id : undefined
  // What is known of the turn before it is directed: the camera, whether a video follows, and the always-on tags of
  // the chat. Which conditional tags hold, which alternate the picture is of and how many figures it has are the
  // director's own to say, so lines of its blocks that wait on those are given. (Without alternates every picture is standard.)
  const known = (force?: string[]): RuleContext =>
    turnContext({
      pov: opts.pov,
      video: !!opts.video && !opts.establishing,
      alternate: alternates().length ? undefined : null,
      tags: opts.chatTags?.filter((n) => !isConditional(tagNamed(lib, n))),
      force
    })
  let rules = known()
  let messages = directorMessages({ ...opts, settings, videoParts, videoSeconds: video.seconds, tags: asked, rules, videoPack })
  // in 1PV and 2PV the user is never a figure, whatever the model answers
  const parse = (text: string): DirectorOutput => {
    const out = parseDirector(text, opts.scene, currentLook(opts.scene, opts.char), [opts.char.name, settings.persona.name])
    if (opts.pov !== 'third') {
      out.image.user = false
      // the user is the camera (1PV) or beyond the edge of the frame (2PV): only parts of them may be staged
      // (under their persona's name or under the role the story gives them)
      const isUser = (who: string): boolean => mentions(who, settings.persona.name || 'User') || mentions(who, out.user_role)
      // "Alex's right arm", "the Prince's lap": a part of their own body may be in view; they as a figure may not
      // (any part at all: no list of allowed parts, which would censor by leaving one out)
      const names = [settings.persona.name || 'User', out.user_role]
      out.image.figures = out.image.figures?.filter((f) => !isUser(f.who) || namesPartOf(f.who, names))
      if (out.image.last) out.image.last.figures = out.image.last.figures?.filter((f) => !isUser(f.who) || namesPartOf(f.who, names))
    }
    out.after = true // beat and guidance look ahead of the transcript's last reply
    // the kinds of moment: of the ones it was asked about; absent when it was asked about none
    out.image.tags = asked.length ? (out.image.tags ?? []).filter((t) => asked.some((a) => a.name === t)) : undefined
    // and which ones it was asked about: one of those it did not name was judged not to hold
    out.image.asked = asked.length ? asked.map((a) => a.name) : undefined
    // what a turn sent with video adds; on any other turn the picture is the reply's telling instant
    if (opts.video) {
      out.image.opening = true
      // An item that was on record before the reply and is still worn after it is worn at the instant the
      // reply opens on too: the list for that instant is the director's own, and it has left such items out.
      const has = (list: string[], item: string): boolean => list.some((x) => plainItem(x) === plainItem(item))
      const before = wornItems(opts.scene.wear)
      if (out.image.outfit) {
        // an item of that list is said as "outfit" says it: with the parts of the body it is on, where it is on several
        out.image.outfit = out.image.outfit.map((x) => out.outfit.find((o) => plainItem(o) === plainItem(x)) ?? x)
        for (const item of out.outfit) if (has(before, item) && !has(out.image.outfit, item)) out.image.outfit.push(item)
      }
    } else {
      out.image.outfit = out.image.motion = out.image.videoAlternate = undefined
      out.image.beats = undefined
    }
    // one take or cuts is the director's to say for a video in one part that it directed
    if (!opts.video || videoParts > 1) out.image.shots = undefined
    // the shot and what the camera does are the director's to say for any video it directed, but one that runs from a picture to another;
    // the shot was decided first and the picture staged for it, so the camera goes by it (shots.ts shotCamera)
    if (!opts.video || firstLast) out.image.shot = out.image.camera = undefined
    else {
      // a shot is one of the cards this turn was offered; anything else is no shot, and what was said of the camera stands by itself
      // a reply planned for a shot is filmed as it, whatever was answered
      const cards = shotCardsFor(opts, settings)
      const card = plannedShot(opts.plan, cards) ?? cards.find((c) => c.id === out.image.shot)
      out.image.shot = card?.id
      out.image.shotName = card?.name
      out.image.camera = shotCamera(card, out.image.camera)
    }
    // the second picture belongs to a video from a first picture to a last one, which is one take between the two
    if (!firstLast) out.image.last = undefined
    else {
      out.image.shots = undefined
      if (!out.image.last) throw new Error('The director did not direct the last picture of the video (image.last).')
    }
    return out
  }
  const structured = await or.supportsStructured(model)
  // streamed, so that the owner can read along: the answer is only used once it is complete
  let thinking = ''
  const call = async (format: boolean): Promise<string> => {
    const reply = await or.stream(
      {
        model, thinking: thinkingFor(settings, 'director', model),
        messages,
        temperature: settings.openrouter.directorTemperature,
        // a model that reasons spends part of this before it answers
        maxTokens: 2000 + (videoParts > 1 ? 400 : 0) + (firstLast ? 600 : 0),
        signal: opts.signal,
        responseFormat: format ? { type: 'json_schema', json_schema: { name: 'direction', strict: true, schema: directorSchema(!!opts.video, videoParts, asked.length > 0, firstLast, shotCardsFor(opts, settings).map((c) => c.id)) } } : undefined
      },
      (text) => opts.onStream?.(text, thinking),
      (thought) => opts.onStream?.('', (thinking = thought))
    )
    thinking = reply.thinking
    return reply.text
  }

  let raw = ''
  const direct = async (): Promise<DirectorOutput> => {
    try {
      raw = await call(structured)
      return parse(raw)
    } catch (e) {
      if (opts.signal?.aborted) throw e
      // one retry without the schema constraint (some providers reject it) and with a nudge
      raw = await call(false)
      return parse(raw)
    }
  }
  let out = await direct()
  // A run of lines that was left out because none of its words stood in what the director read, and whose words
  // stand in what the director then wrote of the picture: the rule applied after all. It directs once more, with it.
  let again = missed(rules, pictureWords(out))
  if (again.length) {
    const first = { out, raw, thinking, rules }
    try {
      rules = known(again.map((u) => u.key))
      messages = directorMessages({ ...opts, settings, videoParts, videoSeconds: video.seconds, tags: asked, rules, videoPack })
      out = await direct()
    } catch (e) {
      if (opts.signal?.aborted) throw e
      // the first answer stands, and what it was not given is on record
      ;({ out, raw, thinking, rules } = first)
      again = []
    }
  }
  // A turn sent with video whose picture is already the instant after the motion's first beat (firstframe.ts):
  // the video would start at its end. It directs once more, told so; only once, and the first answer stands
  // when that fails or comes back with more faults.
  //
  // The other way round (T-0037, T-0038): the picture is still the instant BEFORE something the user's own message
  // has already established, and the video plays its beginning again, because the reply told it over: a position
  // the message states as reached, or a contact or an activity it says is under way. And a staging that gives a
  // figure two postures or places for the one instant (T-0039), or one that already has the position a figure's
  // first move in the video ends in (T-0040), or a video that has someone let go of an object the picture does
  // not show in their hand (T-0042). These are matters of meaning, so the director's
  // model is asked in short calls of their own, side by side (firstframe.ts). The first two are about the message
  // the reply answers, and are not asked for a video the owner directed themselves; none is asked for the opening
  // scene or a video from a first picture to a last one.
  //
  // And, on any turn with a picture (T-0041): a direction that does not meet an "@expect" line of a rule of
  // director.extra it was given (rules.ts) is told so in the same second answer: the rule, and what a direction
  // that follows it has. Only for a rule that applies now that the director has judged the turn's tags, and
  // never on a turn whose shot the owner directed themselves: there the owner's words decide.
  const user = settings.persona.name || 'User'
  const reply = opts.turns[opts.turns.length - 1]
  const answered = opts.turns[opts.turns.length - 2]
  const checked = !!opts.video && !opts.establishing && !firstLast
  const message = checked && !opts.guide?.shot?.trim() && reply?.role === 'assistant' && answered?.role === 'user' ? answered.content.trim() : ''
  /** One short question to the director's model, answered as JSON; nothing when it fails: a check is an extra, and a turn does not fail for it. */
  const askModel = async (name: string, schema: object, messages: { role: 'system' | 'user'; content: string }[]): Promise<string | undefined> => {
    const ask = (format: boolean): Promise<string> =>
      or.complete({
        model, thinking: thinkingFor(settings, 'director', model),
        messages,
        temperature: 0,
        maxTokens: 900,
        signal: opts.signal,
        responseFormat: format ? { type: 'json_schema', json_schema: { name, strict: true, schema } } : undefined
      })
    try {
      return await ask(structured)
    } catch (e) {
      if (opts.signal?.aborted) throw e
      if (!structured) return undefined
      // once without the schema constraint, as the director itself is asked
      try {
        return await ask(false)
      } catch (e2) {
        if (opts.signal?.aborted) throw e2
        return undefined
      }
    }
  }
  interface Faults {
    beat: string[]
    stated?: Established
    position: string[]
    underWay?: UnderWay
    action: string[]
    staging: string[]
    moves: FirstMove[]
    move: string[]
    things: Released[]
    released: string[]
    /** The objects the video moves away that the picture does show: a second answer is reminded of them. */
    shown: { thing: string; from: string }[]
  }
  /** What is wrong with a direction's first frame: by its words (the first beat), and by what the model answers to each question that is asked. */
  const faultsOf = async (image: DirectorOutput['image'], ask: { position: boolean; action: boolean; staging: boolean }, known?: Established): Promise<Faults> => {
    const hasAccount = !!(image.motion?.trim() || image.beats?.length)
    const turn = { user, message, reply: reply?.content ?? '', image, camera: opts.pov === 'third' ? undefined : opts.pov, frame: (text: string) => withFrame(settings, text) }
    const let_go = releasedOf(image)
    const [stated, underWay, conflicts, firstMoves, let_gone] = await Promise.all([
      ask.position && message && hasAccount ? askModel('established_position', ESTABLISHED_SCHEMA, establishedMessages(turn)).then((raw) => (raw === undefined ? undefined : parseEstablished(raw, message, image))) : undefined,
      ask.action && message && hasAccount ? askModel('action_under_way', UNDER_WAY_SCHEMA, underWayMessages(turn)).then((raw) => (raw === undefined ? undefined : parseUnderWay(raw, message, image))) : undefined,
      ask.staging && checked && image.figures?.length ? askModel('staging_conflicts', STAGING_SCHEMA, stagingMessages(turn)).then((raw) => (raw === undefined ? [] : parseStaging(raw, image))) : [],
      checked && hasAccount && image.figures?.length ? askModel('first_move', FIRST_MOVE_SCHEMA, firstMoveMessages(turn)) : undefined,
      checked && hasAccount ? askModel('let_go', RELEASED_SCHEMA, releasedMessages({ ...let_go, frame: turn.frame })) : undefined
    ])
    const things = let_gone === undefined ? [] : parseReleased(let_gone, let_go.picture, let_go.motion)
    // a position the message states as reached is the message's to decide: for its persons the position check has it
    const moves = firstMoves === undefined ? [] : parseFirstMoves(firstMoves, image, (stated ?? known)?.who)
    return {
      beat: firstLast ? [] : firstFrameFaults(image),
      stated,
      position: establishedFaults(image, stated),
      underWay,
      action: underWayFaults(image, underWay),
      staging: stagingFaults(conflicts ?? []),
      moves,
      move: firstMoveFaults(image, moves),
      things,
      released: releasedFaults(image.beats?.length ? 'image.beats' : 'image.motion', things),
      shown: let_gone === undefined ? [] : parseShown(let_gone, let_go.motion)
    }
  }
  const all = (f: Faults): string[] => [...f.beat, ...f.position, ...f.action, ...f.staging, ...f.move, ...f.released]
  // The "@expect" lines of director.extra the direction is held to: those of the lines it was given that apply
  // now that it has answered (a run under a tag it judged not to hold does not), and none when the owner
  // directed the shot themselves or no picture is made.
  const owned = !!opts.guide?.shot?.trim()
  const heldTo = (o: DirectorOutput): ExpectUse[] => {
    if (owned || !o.image.generate || !rules.expects.length) return []
    const before = turnContext({
      pov: opts.pov,
      video: !!opts.video && !opts.establishing,
      alternate: o.image.alternate ?? null,
      figures: o.image.figures?.length || undefined,
      // and what it staged, now that it has: a line that waits on the user's body in the picture, or on words of the staging
      userInView: userStaged(o, o.image, settings),
      places: directionPlaces(o, o.image),
      tags: opts.chatTags?.filter((n) => !isConditional(tagNamed(lib, n))),
      force: again.map((u) => u.key)
    })
    // a conditional tag is what the director says of it, once it was asked
    const after: RuleContext = { ...before, text: rules.text, is: (name) => before.is(name) ?? (o.image.asked?.includes(name) ? !!o.image.tags?.includes(name) : undefined) }
    return rules.expects.filter((e) => {
      const run = e.run ? rules.used.find((u) => u.key === e.run) : undefined
      return !run || stillHolds(run, after)
    })
  }
  const lacking = (o: DirectorOutput, lines: ExpectUse[]): ExpectUse[] => lines.filter((e) => !meets(e, directionWords(o.image), directionFields(o.image)))
  const lines = heldTo(out)
  const lacked = lacking(out, lines)
  const one = await faultsOf(out.image, { position: true, action: true, staging: true })
  const found = all(one)
  let stated = one.stated
  let underWay = one.underWay
  let firstFrame: NonNullable<DirectorOutput['image']['firstFrame']> | undefined
  let expected: NonNullable<RuleSelection['expected']> | undefined
  // Seen 2026-12-11: a rule whose @expect words fit only some pictures (its condition was in its prose)
  // had every turn of a chat directed twice, 14 to 33 s a turn, and the second answer never had them.
  const futile = !found.length && lacked.length > 0 && !!opts.futile?.length && lacked.every((e) => opts.futile!.includes(expectLabel(e)))
  if (futile) expected = { lacked: lacked.map(expectLabel), retry: 'skipped', left: lacked.map(expectLabel), kept: 'first' }
  else if (found.length || lacked.length) {
    const first = { out, raw, thinking, messages }
    const about: NonNullable<typeof firstFrame>['about'] = [
      ...(one.beat.length ? (['first-beat'] as const) : []),
      ...(one.position.length ? (['position'] as const) : []),
      ...(one.action.length ? (['action'] as const) : []),
      ...(one.staging.length ? (['staging'] as const) : []),
      ...(one.move.length ? (['first-move'] as const) : []),
      ...(one.released.length ? (['released'] as const) : [])
    ]
    try {
      const which = one.position.length || one.action.length
      const told = [
        one.beat.length ? firstFrameCorrection(out.image, one.beat, alternates().map((a) => a.name)) : '',
        one.stated && one.position.length ? establishedCorrection(user, out.image, one.stated, one.position) : '',
        one.underWay && one.action.length ? underWayCorrection(user, out.image, one.underWay, one.action) : '',
        // which instant the first frame is, is said by the corrections above when there are any
        one.staging.length ? `${stagingCorrection(out.image, one.staging)}${which ? ' Which instant the first frame is, the correction above says: make the staging agree with itself at that instant.' : ''}` : '',
        one.move.length ? firstMoveCorrection(out.image, one.moves, one.move) : '',
        one.released.length ? releasedCorrection(out.image, one.things, one.released) : '',
        lacked.length ? directionCorrection(lacked, directionFields(out.image)) : '',
        // a second answer that restages the picture tends to drop an object from it that the motion still moves away
        one.shown.length ? shownReminder(out.image, one.shown) : ''
      ]
        .filter(Boolean)
        .join('\n\n')
      messages = messages.map((m, i) => (i === messages.length - 1 && m.role === 'user' ? { ...m, content: `${m.content}\n\n${told}` } : m))
      const retried = await direct()
      // the message is the same one: it is asked about again only for what it established the first time
      const two = await faultsOf(retried.image, { position: !!one.stated, action: !!one.underWay, staging: true }, one.stated)
      const left = all(two)
      // the second answer is held to the same rule lines as the first: one that drops the tag a rule waits on has not followed it
      const lacks = lacking(retried, lines)
      // whose answer the turn goes on with: the second, unless it has more wrong with it than the first, counting both kinds
      const kept = left.length + lacks.length <= found.length + lacked.length ? 'retry' : 'first'
      if (found.length) firstFrame = { found, retry: left.length ? 'still' : 'passed', left: left.length ? left : undefined, kept, about }
      else if (left.length && kept === 'retry') firstFrame = { found: [], retry: 'still', left, kept, about: [] }
      if (lacked.length || (lacks.length && kept === 'retry')) expected = { lacked: lacked.map(expectLabel), retry: lacks.length ? 'still' : 'passed', ...(lacks.length ? { left: lacks.map(expectLabel) } : {}), kept }
      if (kept === 'retry') {
        out = retried
        stated = two.stated ?? one.stated
        underWay = two.underWay ?? one.underWay
      } else ({ raw, thinking } = first)
    } catch (e) {
      if (opts.signal?.aborted) throw e
      ;({ out, raw, thinking } = first)
      if (found.length) firstFrame = { found, retry: 'error', kept: 'first', about }
      if (lacked.length) expected = { lacked: lacked.map(expectLabel), retry: 'error', kept: 'first' }
    }
    messages = first.messages
    if (firstFrame) out.image.firstFrame = firstFrame
  }
  if (stated) out.image.established = { said: stated.said, position: stated.position, who: stated.who.length ? stated.who : undefined }
  if (underWay) out.image.underWay = { said: underWay.said, what: underWay.what, not: underWay.not || undefined }
  const director = selectionOf(rules, again)
  if (director || expected) out.image.rules = { director: { ...director, ...(expected ? { expected } : {}) } }
  const held = lines.map((e) => ({ line: expectLabel(e), met: meets(e, directionWords(out.image), directionFields(out.image)) }))
  return { out, raw, thinking, instructions: String(messages[0].content).length, rules, held }
}

/** Directs a turn. Its calls to the model are the turn's "director" step (calls.ts), when a turn is being made. */
const runDirector = (opts: Parameters<typeof directed>[0]): ReturnType<typeof directed> =>
  calls.step('director', () => {
    calls.begin('director')
    return directed(opts)
  })

/** What the director wrote of the picture and the video: where the words of a rule that was left out are looked for (not in beat and guidance, which look ahead of the turn). */
const pictureWords = (out: DirectorOutput): string =>
  [
    out.image.prompt,
    out.image.brief,
    ...(out.image.figures ?? []).flatMap((f) => [f.who, f.place, f.doing]),
    out.image.motion,
    ...(out.image.beats ?? []),
    out.image.last?.prompt,
    out.image.last?.brief,
    ...(out.image.last?.figures ?? []).flatMap((f) => [f.who, f.place, f.doing]),
    out.look,
    ...(out.outfit ?? [])
  ]
    .filter(Boolean)
    .join('\n')

type Shot = Pick<DirectorOutput['image'], 'figures' | 'brief' | 'prompt'>

/**
 * The parts of a direction that the quoted words of an "@when" line can be confined to (rules.ts
 * PLACES). staging: each figure's who, place and doing, and the shot brief, which is what the caption
 * is written from; not the caption itself, which image.prompt holds once a separate caption writer
 * has written it, or a rule that waits on a word would be given for the word its own last caption
 * added. motion: what the video does after its first frame.
 */
const directionPlaces = (d: DirectorOutput, shot: Shot): { staging: string; motion: string } => ({
  staging: [...(shot.figures ?? []).flatMap((f) => [f.who, f.place, f.doing]), shot.brief || shot.prompt].filter(Boolean).join('\n'),
  motion: [d.image.motion, ...(d.image.beats ?? [])].filter(Boolean).join('\n')
})

/**
 * Whether a staging has the user in the picture (the fact user-in-view): one of its entries is theirs,
 * under their persona's name or the role the story gives them. In first and second person such an
 * entry is a part of their own body, since they are never staged as a figure there (directed, parse);
 * in third person they can be a figure, which the director marks (image.user). A staging without
 * entries says nothing of it.
 */
function userStaged(d: DirectorOutput, shot: Shot, settings: Settings): boolean | undefined {
  if (d.image.user) return true
  if (!shot.figures?.length) return undefined
  return shot.figures.some((f) => mentions(f.who, settings.persona.name || 'User') || mentions(f.who, d.user_role))
}

/**
 * What is known of a turn that has been directed, for the lines of the rule blocks that are for some
 * turns only (rules.ts): the camera, whether it was sent with a video, the picture's alternate and the
 * staging, and its tags. last: of the picture its first-and-last video ends on. tried: tags someone
 * names in place of the turn's own (the lab trying a rule on a turn): every other tag then does not hold.
 * A conditional tag the director was not asked about for this turn cannot be known, so lines that
 * wait on it are given: a turn from before a line was marked is captioned as it was.
 * caption: for the caption of the turn, where the quoted words of a line are looked for in what the
 * owner said of the turn as well (ownerWords).
 */
function rulesFor(chat: Chat, swipe: Swipe, settings: Settings, o: { last?: boolean; tried?: string[]; force?: string[]; alternate?: string | null; caption?: boolean } = {}): RuleContext {
  const d = swipe.director
  const shot = o.last ? d?.image.last : d?.image
  const lib = rulesets.library()
  const ctx = turnContext({
    pov: chat.povOverride ?? settings.comfy.defaultPov,
    video: d ? !!d.image.opening : undefined,
    alternate: o.alternate !== undefined ? o.alternate : shot ? (liveAlternate(shot.alternate) ?? null) : undefined,
    // a staging without entries says nothing of how many figures there are
    figures: shot?.figures?.length || undefined,
    userInView: d && shot ? userStaged(d, shot, settings) : undefined,
    places: d && shot ? directionPlaces(d, shot) : undefined,
    tags: o.tried ? knownTags(lib, o.tried) : (swipe.tags ?? turnTags(lib, chatTagsOf(chat, settings), d?.image.tags, d?.image.shot)),
    judged: o.tried ? 'all' : d?.image.asked,
    force: o.force
  })
  if (o.caption) ctx.said = ownerWords(chat, swipe) || undefined
  return ctx
}

/**
 * What the owner said of a turn, in their own words: the message the reply answers, and the
 * direction they gave the turn (what the reply has happen, the shot, the first and the last picture).
 * It is the same however the writer and the director word the turn after it, so a rule line that
 * waits on a word of it is given every time the turn is made (T-0046). Not the chat's standing
 * direction, which is of no turn in particular, and not the director's beat and guidance, which
 * look ahead of the turn.
 */
function ownerWords(chat: Chat, swipe: Swipe): string {
  const at = chat.messages.findIndex((m) => m.swipes.some((s) => s.id === swipe.id))
  const answered = at > 0 ? chat.messages[at - 1] : undefined
  const g = swipe.guide
  return [answered?.role === 'user' ? answered.swipes[answered.sel]?.content : undefined, g?.reply, g?.shot, g?.first, g?.last].filter((t): t is string => !!t?.trim()).join('\n')
}

type Expected = NonNullable<NonNullable<NonNullable<DirectorOutput['image']['rules']>['caption']>['expected']>

/**
 * A caption held to the "@expect" lines of the rules it was written by (rules.ts): one that has none
 * of the words of such a line is written once more, told which rule it does not follow. Only once.
 * The second caption is taken when it lacks less than the first; when it lacks as much, or the second
 * call fails, the first stands. Nothing is checked, and no call is made, for a caption whose rules
 * have no such line.
 */
async function heldToRules<T extends { caption: string; rules: RuleContext }>(first: T, rewrite: (told: string) => Promise<T>, signal?: AbortSignal): Promise<{ got: T; expected?: Expected }> {
  const lacking = first.caption ? unmet(first.rules, first.caption) : []
  if (!lacking.length) return { got: first }
  const lacked = lacking.map(expectLabel)
  let second: T | undefined
  try {
    second = await rewrite(expectCorrection(first.caption, lacking))
  } catch (e) {
    if (signal?.aborted) throw e
  }
  if (!second?.caption) return { got: first, expected: { lacked, retry: 'error', kept: 'first' } }
  const left = unmet(second.rules, second.caption)
  const kept = left.length < lacking.length ? 'retry' : 'first'
  return { got: kept === 'retry' ? second : first, expected: { lacked, retry: left.length ? 'still' : 'passed', ...(left.length ? { left: left.map(expectLabel) } : {}), kept } }
}

/** A correction added to what a step was asked: it stands after the last thing the step was given. */
const toldAlso = <M extends { role: string; content: unknown }>(messages: M[], told?: string): M[] =>
  told ? messages.map((m, i) => (i === messages.length - 1 && m.role === 'user' && typeof m.content === 'string' ? { ...m, content: `${m.content}\n\n${told}` } : m)) : messages

/** Keeps with a turn what a step of its picture was not given of the rule blocks (DirectorOutput image.rules); a step that was given everything has no entry. */
function keepSelection(swipe: Swipe, step: keyof NonNullable<DirectorOutput['image']['rules']>, rules: RuleContext | undefined, again?: ReturnType<typeof missed>, expected?: Expected): void {
  const image = swipe.director?.image
  if (!image) return
  const next = { ...image.rules }
  const selection = expected ? { ...selectionOf(rules, again), expected } : selectionOf(rules, again)
  if (selection) next[step] = selection
  else delete next[step]
  image.rules = Object.keys(next).length ? next : undefined
}

// ---------- tags (shared/rulesets.ts) ----------

/**
 * The tags of a chat: its own, or (a chat of the default style) the default in Settings, as a turn in the style it is made in carries
 * them (styles.tagsInStyle: the style's tag, and no tag that is another style's). Only tags that exist.
 * The style is the one the work running here is made in; outside a turn, the chat's own or the app's.
 */
export const chatTagsOf = (chat: Chat, settings: Settings): string[] => {
  const style = styleNow() ?? styles.styleFor(chat, undefined, settings)
  // the default chat tags of Settings are the default style's (rule isolation, slice C): a chat of another style with none of its own carries its style's tag alone
  return knownTags(rulesets.library(), styles.tagsInStyle(styles.ownOrDefaultTags(chat.tags, style, settings), style))
}

/**
 * The tags a character's greeting is written with (writeFirstMessage): those a new chat with the card
 * carries in the style it starts in, which has no tags of its own yet (rule isolation, slice D). Before,
 * Settings' default chat tags whatever the style.
 */
export const firstMessageTags = (style: Style, settings: Pick<Settings, 'chatTags'>): string[] => knownTags(rulesets.library(), styles.tagsInStyle(styles.ownOrDefaultTags(undefined, style, settings), style))

/**
 * Keeps with a turn the tags it was made with, once it is directed: the always-on tags of its chat,
 * and the conditional ones the director found true of it. Nothing is kept while there is nothing to
 * keep (no tag on the chat, and the director was asked about none): such a turn is like one from
 * before there were tags, and what holds for it is worked out when a video of it is asked for.
 */
function recordTags(chat: Chat, swipe: Swipe, settings: Settings): void {
  const found = swipe.director?.image.tags
  // the kind of shot the director chose for its video is one of the turn's tags: the rulesets it is of are open for the steps after the director
  const tags = turnTags(rulesets.library(), chatTagsOf(chat, settings), found, swipe.director?.image.shot)
  swipe.tags = tags.length || found ? tags : undefined
}

/** What turnTagsFor had the director model judge lately, by picture: a video asks twice within moments (its workflow, then its prompt). */
const judgedLately = new Map<string, { at: number; choice: TagChoice }>()

/** The tags a video goes by, and who said so (for the lab, which reads why a prompt came out as it did). */
export interface TagChoice {
  tags: string[]
  by: string
  reason?: string
  /** The director model was asked now which conditional tags hold, and answered. */
  judged?: boolean
}

/**
 * The tags the video of a turn is made by. forced: the caller's own (the lab trying a ruleset on a
 * turn). Otherwise the ones kept with the turn (recordTags). A turn that has none kept goes by the
 * tags its chat has now, and the director model is asked which conditional tags are true of it
 * (turnTagsMessages); when that fails, none is.
 */
async function turnTagsFor(chat: Chat, swipe: Swipe, image: SceneImage, settings: Settings, signal?: AbortSignal, forced?: string[]): Promise<TagChoice> {
  const lib = rulesets.library()
  if (forced) return { tags: knownTags(lib, forced), by: 'you (tags)' }
  if (swipe.tags) return { tags: knownTags(lib, swipe.tags), by: 'the turn: kept with it when it was directed (the always-on tags its chat had then, and the conditional ones the director found true of it)' }
  const onChat = chatTagsOf(chat, settings)
  const asked = askedTags(lib, namedTags())
  if (!asked.length) return { tags: turnTags(lib, onChat, [], swipe.director?.image.shot), by: 'the tags the chat has now: none are kept with this turn, and no conditional tag has a ruleset' }
  const model = settings.openrouter.directorModel
  // judged a moment ago for this picture (which workflow makes its video, then how its prompt is worded): the same answer, not a second call.
  // By the model asked and the tags asked about too: a lab trial asks for one picture with other director models or other rulesets side by side
  const key = `${image.id}|${model}|${asked.map((t) => t.name).join(',')}`
  const lately = judgedLately.get(key)
  if (lately && Date.now() - lately.at < 180_000) return lately.choice
  try {
    const answer = parseTurnTags(
      await calls.step('turnTags', async () => {
        calls.begin('turnTags')
        return or.complete({
          model, thinking: thinkingFor(settings, 'director'),
          messages: turnTagsMessages({ settings, caption: image.prompt, moment: swipe.content, opening: !!swipe.director?.image.opening, motion: swipe.director?.image.motion, tags: asked }),
          temperature: 0,
          maxTokens: 400,
          signal,
          responseFormat: (await or.supportsStructured(model)) ? { type: 'json_schema', json_schema: { name: 'turn_tags', strict: true, schema: TURN_TAGS_SCHEMA } } : undefined
        })
      }),
      asked.map((t) => t.name)
    )
    if (!answer) throw new Error('its answer could not be read')
    used(model)
    const choice: TagChoice = {
      tags: turnTags(lib, onChat, answer.tags, swipe.director?.image.shot),
      by: `the tags the chat has now, and the director model (${model}), asked now which conditional tags are true of the turn: none were kept with it`,
      reason: answer.reason || undefined,
      judged: true
    }
    if (judgedLately.size > 200) judgedLately.clear()
    judgedLately.set(key, { at: Date.now(), choice })
    return choice
  } catch (e) {
    if (signal?.aborted) throw e
    return { tags: turnTags(lib, onChat, [], swipe.director?.image.shot), by: `the tags the chat has now: none are kept with this turn, and which conditional tags hold could not be judged (${errText(e)})` }
  }
}

/** The tags a video goes by and the rulesets open for them, as the lab is told. */
const kindView = (kind: TagChoice, pack?: string): Record<string, unknown> => ({
  tags: kind.tags.length ? kind.tags : '(none)',
  decidedBy: kind.by,
  reason: kind.reason,
  openRulesets: rulesets.openView(kind.tags, pack).map((r) => `${tagText(r.tags)}: ${r.parts.join(', ') || 'no text yet'}`)
})

/**
 * Whose wording a video's prompt is written by, as the lab is told: the model pack of the workflow
 * that makes it, and for each block that is worded for a model whether the pack has its own version
 * or the shared block stands.
 */
function packView(workflow: string | undefined): Record<string, unknown> {
  const pack = packs.ofWorkflow(workflow)
  if (!pack) return { pack: `(none: ${workflow ? `the workflow ${workflow} is in no pack` : 'no workflow'}, so no rules for this model word this video)` }
  return toldView(pack)
}

/**
 * Whose wording a pack's model is told of a generator block (rule isolation): its pack's own text for
 * the main input type, or nothing at all (no rules for this model); the shared and family texts are the
 * archive and told to no turn.
 */
function levelWords(pack: ModelPack, id: string): string {
  const told = wordingLevels(id, pack.id).find((l) => l.told)
  if (!told) return 'nothing: no rules for this model (rules_archive has the archived texts, pack_copy copies one)'
  const own = pack.wording[id]
  if (told.trial) return `a trial's own text of the pack's (${told.characters} characters)`
  return `the pack's own text (${told.characters} characters${own ? `, from ${PACK_ORIGIN_LABEL[own.origin]}${own.copiedFrom ? ` (${own.copiedFrom})` : ''}${own.untested ? ', untested on this model' : ''}` : ''})`
}

/** Whose wording a pack's model is told, block by block, as the lab is told it. */
const toldView = (pack: ModelPack): Record<string, unknown> => ({
  pack: `${pack.id} (${pack.name})`,
  wording: Object.fromEntries(PACK_BLOCKS[pack.kind].map((id) => [id, levelWords(pack, id)]))
})

/** Whose wording the caption writer is told under these settings: the picture pack of the workflow in force. */
function pictureToldAs(settings: Settings): Record<string, unknown> {
  const pack = packs.ofPicture(settings)
  return pack ? toldView(pack) : { pack: '(none yet: no rules for this model, the caption is written without model guidance)' }
}

/** Sets the tags of a chat. null: it has none of its own again, and follows the default in Settings. */
export async function setTags(chatId: string, tags: unknown): Promise<void> {
  const { chat } = await load(chatId)
  // a kind of shot is chosen by the director for one video: it is not a tag a chat has
  const lib = rulesets.library()
  chat.tags =
    tags === null || tags === undefined
      ? undefined
      : knownTags(lib, tagSet(tags))
          .filter((n) => !isShot(tagNamed(lib, n)))
          .slice(0, MAX_CHAT_TAGS)
  await persist(chat)
}

// ---------- styles (shared/styles.ts, styles.ts, stylescope.ts) ----------

/** The style a chat is in now: its own, its character's default, the app's, the default one. */
export async function styleOfChat(chat: Pick<Chat, 'style' | 'characterId'>): Promise<Style> {
  const card = chat.characterId ? await getCharacter(chat.characterId).catch(() => undefined) : undefined
  return styles.styleFor(chat, card, await getSettings())
}

/** The style a new chat with a character would start in: the card's default, else the app's. No card: the app's. */
export async function styleOfCard(characterId: string | undefined): Promise<Style> {
  const card = characterId ? await getCharacter(characterId).catch(() => undefined) : undefined
  return styles.styleFor(undefined, card, await getSettings())
}

/**
 * The style of a turn: the one it was made in, when that style is still there; else its chat's. What
 * is made again for a variant (its picture, its video, its caption) is made in this; what is new for a
 * chat (a turn, a variant of a reply) in its chat's.
 */
export async function styleOfTurn(chat: Pick<Chat, 'style' | 'characterId'>, swipe: Pick<Swipe, 'style'> | undefined): Promise<Style> {
  const kept = swipe?.style ? styles.library().find((s) => s.id === swipe.style) : undefined
  return kept ?? styleOfChat(chat)
}

/** A style is in force for this chat already: an entry point inside another, or the lab's call around it (lab/trialstages.ts, lab/shots.ts). */
const styled = (chatId: string): boolean => !!styleNow() && styleChat() === chatId

/**
 * Runs an entry point of a chat in its style (stylescope.ts): the style of the variant which picks
 * names when it names one (something made again for that variant), else the chat's (something new).
 * Called as the first thing of an entry point that is not styled yet, with the entry point itself as
 * run; a chat that is not there runs it in the app's default style (a scope all the same, or the entry
 * point would come back here), and it says itself that there is no such chat.
 */
async function inStyleOf<T>(chatId: string, which: (chat: Chat) => Pick<Swipe, 'style'> | undefined, run: () => Promise<T>): Promise<T> {
  const chat = await getChat(chatId).catch(() => undefined)
  if (!chat) return withStyle(await styleOfCard(undefined), run, chatId)
  const swipe = which(chat)
  return withStyle(swipe ? await styleOfTurn(chat, swipe) : await styleOfChat(chat), run, chatId)
}

/** Something new for a chat: made in its style. */
const newWork = (): undefined => undefined
/** The variant on screen of a reply, by id ("last": the last reply with a picture), when there is one. */
const replyIn = (chat: Chat, messageId: string): Swipe | undefined => {
  try {
    return replyOf(chat, messageId).swipe
  } catch {
    return undefined
  }
}

/** Keeps with a turn the style it is being made in (Swipe.style), as its tags are kept. */
function keepStyle(swipe: Swipe): void {
  const s = styleNow()
  if (s) swipe.style = s.id
}

/** Puts a chat in a style (Chat.style). null: it follows its character's default and the app's again. */
export async function setStyle(chatId: string, style: unknown): Promise<void> {
  const { chat } = await load(chatId)
  if (style === null || style === undefined || style === '') chat.style = undefined
  else {
    const id = styles.known(style)
    if (!id) throw new Error(`There is no style "${String(style)}". The styles: ${styles.list().map((s) => s.id).join(', ')}.`)
    chat.style = id
  }
  await persist(chat)
}

/** The owner's standing direction for a chat (Chat.direction); an empty text takes it away. It applies from the next turn on. */
export async function setDirection(chatId: string, direction: unknown): Promise<void> {
  const { chat } = await load(chatId)
  const text = typeof direction === 'string' ? direction.replace(/\r\n/g, '\n').trim().slice(0, MAX_CHAT_DIRECTION) : ''
  chat.direction = text || undefined
  await persist(chat)
}

/** What a model reasoned, as it is kept with a reply: enough to see how it got there, not a transcript without end. */
/**
 * The thinking choice of the job a call does (Settings → Story models). The caption job falls to the
 * director when there is no separate caption writer, and so does its choice. A call given a model of
 * its own (the lab's) keeps that model's default unless it is the job's own model.
 */
function thinkingFor(settings: Settings, job: 'director' | 'writer' | 'caption', model?: string): Thinking | undefined {
  const o = settings.openrouter
  const [own, choice] =
    job === 'writer'
      ? [o.writerModel, o.writerThinking]
      : job === 'caption' && o.imagePromptModel?.trim()
        ? [o.imagePromptModel.trim(), o.captionThinking]
        : [o.directorModel, o.directorThinking]
  return model && model !== own ? undefined : choice
}

const keptThinking = (thinking: string): string | undefined => thinking.trim().slice(0, 24_000) || undefined

// ---------- images ----------

/** The reference view a render actually gets: the one asked for if the character has it, else the front. */
function viewFor(char: Character | undefined, view: ReferenceView | undefined): ReferenceView {
  return view && view !== 'front' && char?.views?.[view]?.file ? view : 'front'
}

/** The file of one reference view (the front one is the card's own reference). */
function viewFile(char: Character, view: ReferenceView): string | undefined {
  return view === 'front' ? char.reference : char.views?.[view]?.file
}

/** Uploads one of the character's reference views to ComfyUI, for image-to-image. */
async function uploadView(char: Character, view: ReferenceView): Promise<string[]> {
  const file = viewFile(char, view)
  if (!file) throw new Error('This character has no reference image yet.')
  const png = await readFile(join(charDir(char.id), file))
  return [await comfy.uploadImage(await getSettings(), png)]
}

/** Upload the character's reference image (the chosen view) for a picture built on it, when that is on. */
async function referencesFor(char: Character | undefined, view?: ReferenceView): Promise<string[] | undefined> {
  const settings = await getSettings()
  // pictures.referencesOn: on in Settings, and a reference workflow is set up
  if (!pictures.referencesOn(settings) || !char?.reference) return undefined
  return uploadView(char, viewFor(char, view))
}

/**
 * What the rulesets open for a picture's turn bring to its render: a model in place of the standard
 * one, and add-ons (shared/rulesets.ts RulesetUses). The turn's tags are the ones kept with it, or
 * what its chat and its direction say; the picture's alternate is one of them when it has one.
 */
function pictureUses(chat: Chat, swipe: Swipe | undefined, settings: Settings, alternate: string | undefined): UsesStack {
  const tags = swipe?.tags ?? turnTags(rulesets.library(), chatTagsOf(chat, settings), swipe?.director?.image.tags, swipe?.director?.image.shot)
  // a style has one picture checkpoint (rule isolation, slice C): a ruleset's model of another is not applied, and the picture says so; its add-ons are
  return stylemodels.withoutPictureSwap(rulesets.usesFor([...tags, ...(alternate ? [alternate] : [])], picturePackIn(settings)), settings)
}

/**
 * The picture workflow in force and its picture pack: a ruleset's picture model and add-ons are the
 * ones it has for that pack (RulesetUses.pictureFor). Undefined while no picture workflow is set up.
 */
function picturePackIn(settings: Settings): { workflow: string; pack: string } | undefined {
  const workflow = pictures.workflowIn(settings)
  return workflow ? { workflow, pack: packs.ofPicture(settings)?.id ?? '' } : undefined
}

/**
 * A picture's model and add-ons as the picture workflow in force can take them (pictures.fitTo), with
 * the workflow and what was left out kept on its record. With none set up, nothing is fitted: the
 * picture cannot be made, and says so when it is rendered.
 */
function fitPicture(img: SceneImage, settings: Settings, uses: UsesStack): void {
  const workflow = pictures.workflowIn(settings)
  if (!workflow) return
  const fit = pictures.fitTo(settings, { unet: img.unet ?? '', loras: img.loras ?? [], askedModel: uses.model?.trim() || undefined })
  img.unet = fit.unet
  img.loras = fit.loras
  img.workflow = workflow
  const leftOut = [...(uses.notApplied ?? []), ...(uses.passedOver ?? []), ...fit.leftOut]
  if (leftOut.length) img.leftOut = leftOut
  else delete img.leftOut
}

/**
 * The add-ons for a render: the ones Settings has for every picture, then the ones the rulesets of
 * the turn bring. Each file once; one named by both has the strength the ruleset gives it.
 */
export function lorasFor(settings: Settings, uses?: UsesStack): LoraUse[] {
  const out: LoraUse[] = (settings.comfy.loras ?? []).filter((l, i, all) => all.findIndex((x) => x.name === l.name) === i).map((l) => ({ name: l.name, strength: l.strength }))
  for (const l of uses?.loras ?? []) {
    const at = out.findIndex((x) => x.name === l.name)
    if (at >= 0) out[at] = { name: l.name, strength: l.strength }
    else out.push({ name: l.name, strength: l.strength })
  }
  return out
}

/** The picture model for a render: the one a ruleset of the turn names, else the standard one of Settings. */
export function unetFor(settings: Settings, uses?: UsesStack): string {
  return uses?.model?.trim() || settings.comfy.unet
}

/** Added to the negative prompt when the character is meant to face away: the model's pull is toward the camera. */
const FACING_NEGATIVE: Record<ReferenceView, string> = {
  front: '',
  side: 'facing the camera, front view, looking at the viewer, eye contact, frontal face',
  back: 'facing the camera, front view, looking at the viewer, eye contact, face, looking over the shoulder'
}

/** The negative of the standard path, or of the alternate a picture or a video is of (the user's own, comfy.standardNegative and comfy.alternateNegatives). */
const pathNegative = (settings: Settings, alternate: string | undefined): string | undefined =>
  (alternate ? settings.comfy.alternateNegatives?.[alternate] : settings.comfy.standardNegative)?.trim()

export function negativeFor(settings: Settings, alternate: string | undefined, view: ReferenceView = 'front'): string {
  const extra = pathNegative(settings, liveAlternate(alternate))
  return [settings.comfy.negative?.trim(), extra, FACING_NEGATIVE[view]].filter(Boolean).join(', ')
}


/** Added to the negative prompt of a 2PV picture: nobody looks into the camera, whichever way the character faces. */
const BESIDE_NEGATIVE = 'looking at the viewer, eye contact'

/** With whatever of `more` the negative prompt does not hold yet. */
const withNegative = (negative: string, more: string): string => {
  const has = negative.toLowerCase()
  const missing = more.split(',').map((t) => t.trim()).filter((t) => t && !has.includes(t.toLowerCase()))
  return [negative, ...missing].filter(Boolean).join(', ')
}

/**
 * Who is never a figure of a chat's pictures, as the director is told it: in 1PV the camera is their
 * eyes, in 2PV they are beyond an edge of the frame (beside). Nobody in 3PV.
 */
function unseenIn(chat: Chat, char: Character | undefined, settings: Settings, role: string | undefined): { camera?: string; beside: boolean } {
  const pov = chat.povOverride ?? settings.comfy.defaultPov
  if (!char || pov === 'third') return { beside: false }
  return { camera: `${personaFor(char, settings.persona).name || 'User'}${role ? ` (called "${role}" in this story)` : ''}`, beside: pov === 'second' }
}

const asView =(v: unknown): ReferenceView | undefined => (v === 'front' || v === 'back' || v === 'side' ? v : undefined)

/**
 * The card's character is a subject of the picture: not absent, and not just one of the crowd. Only
 * then is the render built on their reference image, which would otherwise pull them to the front.
 */
const charIsSubject = (image: DirectorOutput['image'] | undefined): boolean => image?.character !== false && !image?.background

const replaces = new WeakMap<SceneImage, SceneImage>()

/**
 * Scene-image renders in flight, so they can be cancelled: by message variant for its picture, and by
 * endKey of the variant for the last picture of its first-and-last video.
 */
const renders = new Map<string, { chatId: string; ctl: AbortController }>()

/** Which picture of a variant a render is: its picture, or the one its first-and-last video ends on. */
type PictureSlot = 'image' | 'endImage'
const endKey = (swipeId: string): string => `${swipeId}:end`
const renderKey = (swipeId: string, slot: PictureSlot): string => (slot === 'image' ? swipeId : endKey(swipeId))

/** Cancels the renders of one message variant: out of ComfyUI's queue, or interrupted mid-sampling. */
export function cancelRender(swipeId: string): void {
  renders.get(swipeId)?.ctl.abort()
  renders.get(endKey(swipeId))?.ctl.abort()
}

export function cancelRenders(chatId: string): void {
  for (const r of renders.values()) if (r.chatId === chatId) r.ctl.abort()
  for (const r of videoRenders.values()) if (r.chatId === chatId) r.ctl.abort()
}

/** What a picture of a turn is made with, settled before anything is asked of ComfyUI or of a model. */
interface PictureDraft {
  /** The picture's record: its caption (with the trigger words of its add-ons), negative prompt, model, add-ons, seed and size. */
  img: SceneImage
  /** It is built on the character's reference image. */
  charRef: boolean
  /** And on the user's, which is this file. */
  userRef?: string
  /** Who is never a figure of it (unseenIn). */
  unseen: { camera?: string; beside: boolean }
}

/**
 * The record a picture of a turn starts from: what the rulesets open for the turn bring to it (a
 * model, add-ons and their trigger words), whose reference images it is built on, its negative
 * prompt, seed and size. settings: the saved ones, not those of one character's stories.
 */
function draftPicture(
  chat: Chat,
  char: Character | undefined,
  swipe: Swipe | undefined,
  settings: Settings,
  o: { prompt: string; aspect: Aspect; alternate?: string; seed?: number; view?: ReferenceView; withUser?: boolean; withCharacter?: boolean }
): PictureDraft {
  const withUser = o.withUser ?? false
  const withCharacter = o.withCharacter ?? true
  const alternate = liveAlternate(o.alternate)
  // a picture of an alternate with a picture model of its own (comfy.byAlternate) is drafted with that one: its workflow, model, numbers, size and pack
  settings = pictureSettingsFor(settings, alternate)
  // what the rulesets open for this turn bring to its picture: a model, add-ons
  const uses = pictureUses(chat, swipe, settings, alternate)
  // an add-on brings its trigger words into the caption (once: a re-render already has them)
  let prompt = o.prompt
  for (const l of uses.loras) {
    const trigger = l.trigger?.trim()
    if (trigger && !prompt.toLowerCase().includes(trigger.toLowerCase())) prompt = `${prompt.trim()} ${trigger}`
  }
  // a picture the character is not in (or only a face in the crowd of) is never built on their reference image
  const charRef = pictures.referencesOn(settings) && !!char?.reference && withCharacter
  const userRef = pictures.referencesOn(settings) && withUser && char ? personaReferenceFile(char, settings) : undefined
  const facing = asView(o.view) ?? 'front'
  // 2PV: the user is beyond the edge of the frame, which the negative prompt keeps
  const unseen = unseenIn(chat, char, settings, swipe?.sceneAfter?.userRole)
  const [width, height] = comfy.sizeOf(settings, o.aspect)
  const img: SceneImage = {
    id: uid(),
    prompt,
    negative: unseen.beside ? withNegative(negativeFor(settings, alternate, facing), BESIDE_NEGATIVE) : negativeFor(settings, alternate, facing),
    ...(alternate ? { alternate } : {}),
    unet: unetFor(settings, uses),
    loras: lorasFor(settings, uses),
    seed: o.seed ?? Math.floor(Math.random() * 2 ** 48),
    width,
    height,
    status: 'queued',
    mode: charRef || userRef ? 'i2i' : 't2i',
    view: facing,
    withUser: withUser || undefined,
    withCharacter: withCharacter ? undefined : false,
    createdAt: Date.now()
  }
  fitPicture(img, settings, uses)
  // rule isolation: the caption blocks it was written by that have no text for the picture model in force (the base block and the
  // standard or alternate block it reads; the extra blocks are additions and need none): it was captioned without model guidance
  const missing = unguided(['caption.rules', alternate ? 'caption.alternate' : 'caption.standard'], packs.ofPicture(settings)?.id)
  if (missing.length) img.unguided = missing
  return { img, charRef, userRef, unseen }
}

/**
 * The render job of a drafted picture. Its reference images are uploaded when it is built on them
 * (the reference workflow), and the record says how it was made (mode, workflow).
 */
async function pictureJob(char: Character | undefined, settings: Settings, draft: PictureDraft): Promise<comfy.RenderJob> {
  const { img } = draft
  // the alternate's picture model, when it has one (the render applies it too, from job.alternate)
  settings = pictureSettingsFor(settings, img.alternate)
  let references = draft.charRef ? await referencesFor(char, img.view) : undefined
  // the user is a figure in the picture: their reference goes in beside the character's (or alone)
  if (draft.userRef) {
    const png = await readFile(draft.userRef).catch(() => undefined)
    if (png) references = [...(references ?? []), await comfy.uploadImage(settings, png)]
  }
  if (!references?.length) img.mode = 't2i'
  const job: comfy.RenderJob = { prompt: img.prompt, negative: img.negative, width: img.width, height: img.height, seed: img.seed, references, unet: img.unet, loras: img.loras, ...(img.alternate ? { alternate: img.alternate } : {}) }
  const workflow = pictures.jobWorkflow(settings, job, { quiet: true })
  if (workflow) img.workflow = workflow
  return job
}

/**
 * What the picture of a turn is to show, as its direction says it (picturecheck.ts Asked), with the
 * lab's own statements for this turn (the picture.check block). alternate: how the picture is rendered.
 */
function pictureAsked(chat: Chat, swipe: Swipe, settings: Settings, alternate: string | undefined): pictureCheck.Asked | undefined {
  const d = swipe.director
  if (!d) return undefined
  const image = d.image
  const figures = image.figures ?? []
  // a figure that is a part of the user's own body (the camera's hand, a lap) is staged, and is no person in the frame
  const isUser = (who: string): boolean => mentions(who, settings.persona.name || 'User') || mentions(who, d.user_role)
  const firstPerson = (chat.povOverride ?? settings.comfy.defaultPov) !== 'third'
  const whole = firstPerson ? figures.filter((f) => !isUser(f.who)) : figures
  const rules = rulesFor(chat, swipe, settings, { alternate: alternate ?? null })
  rules.text = directionWords(image)
  return {
    // in first person the user's figure is the viewer's own body: asked about as parts that reach into the frame
    figures: figures.map((f) => ({ who: f.who, place: f.place, doing: f.doing, ...(firstPerson && isUser(f.who) ? { viewer: true } : {}) })),
    retryOn: settings.decisions.retryOn,
    // a staging without entries says nothing of how many there are, and a crowd cannot be counted
    people: figures.length && whole.length <= 3 && !image.background ? whole.length : undefined,
    // sent with video: the picture is the instant the reply opens on, and what is worn then
    worn: image.opening && image.outfit?.length ? image.outfit : d.outfit,
    alternates: alternates().flatMap((a) => (a.check ? [{ name: a.name, check: a.check, want: a.name === alternate }] : [])),
    view: charIsSubject(image) ? image.view : undefined,
    lines: pictureCheck.linesFor(rules)
  }
}

/**
 * The picture of a turn, held against its direction by the decision model when pictures are checked
 * (Settings.decisions; picturecheck.ts). What was found is kept with the picture (img.check). In the
 * mode "retry", a picture that misses a decisive point (a kind Settings.decisions.retryOn names, or
 * a line the lab marked "must") is rendered once more with another seed (again), checked the same
 * way, and the second is returned only when it is better on the decisive points and worse on none
 * (picturecheck.ts better). A miss on any other point is advice and renders nothing. Only once. A check that cannot be made, and a second
 * render that fails, change nothing: the first picture is the turn's. Throws only when the render is
 * stopped.
 */
async function checkedPicture(
  chat: Chat,
  swipe: Swipe,
  settings: Settings,
  img: SceneImage,
  png: Buffer,
  o: { signal: AbortSignal; again?: (seed: number) => Promise<Buffer>; doing: (label: string) => void }
): Promise<Buffer> {
  const mode = settings.decisions.pictures
  if (mode === 'off' || !settings.decisions.model.trim()) return png
  const asked = pictureAsked(chat, swipe, settings, img.alternate)
  const wanted = asked ? pictureCheck.pointsFor(asked) : []
  if (!wanted.length) return png
  // what an earlier picture of this turn cost to check goes with that picture
  calls.forget(swipe, 'pictureCheck')
  const look = (picture: Buffer): Promise<PictureCheck> => calls.turn(swipe, () => calls.step('pictureCheck', () => pictureCheck.check(picture, wanted, settings, { signal: o.signal })))
  o.doing('Checking the picture')
  const first = await look(png)
  img.check = first
  if (mode !== 'retry' || !o.again || first.error || !pictureCheck.decisiveMisses(first).length) return png
  const lacked = (c: PictureCheck): string[] => c.points.filter((p) => p.missed).map(pictureCheck.pointLine)
  const seed = randomSeed()
  try {
    const second = await o.again(seed)
    o.doing('Checking the picture')
    const found = await look(second)
    const cost = first.cost === undefined && found.cost === undefined ? undefined : (first.cost ?? 0) + (found.cost ?? 0)
    if (found.error) {
      // a second picture nobody could check is not known to be better
      img.check = { ...first, cost, again: { kept: 'first', other: { seed, missed: 0, mean: 0, lacked: [] }, error: `the second render could not be checked: ${found.error}` } }
      return png
    }
    if (pictureCheck.better(found, first)) {
      img.check = { ...found, cost, again: { kept: 'second', other: { seed: img.seed, missed: first.missed, mean: pictureCheck.meanOf(first.points), lacked: lacked(first) } } }
      img.seed = seed
      return second
    }
    img.check = { ...first, cost, again: { kept: 'first', other: { seed, missed: found.missed, mean: pictureCheck.meanOf(found.points), lacked: lacked(found) } } }
  } catch (e) {
    if (o.signal.aborted) throw e
    img.check = { ...first, again: { kept: 'first', other: { seed, missed: 0, mean: 0, lacked: [] }, error: errText(e) } }
  }
  return png
}

async function renderInto(
  chat: Chat,
  swipeId: string,
  prompt: string,
  aspect: Aspect,
  alternate: string | undefined,
  seed?: number,
  view?: ReferenceView,
  withUser = false,
  withCharacter = true,
  _reuseBoxes?: undefined, // not read any more: pictures are not blocked into boxes
  _chosen?: string[], // not read any more: what a picture is made with follows the tags of its turn (pictureUses)
  videoFollows = false, // the reply was sent with a video: picture and video share one bar
  slot: PictureSlot = 'image' // 'endImage': the picture the variant's first-and-last video ends on
): Promise<void> {
  const settings = await getSettings()
  const char = await getCharacter(chat.characterId)
  const draft = draftPicture(chat, char, findSwipe(chat, swipeId), settings, { prompt, aspect, alternate, seed, view, withUser, withCharacter })
  const img = draft.img
  const target = findSwipe(chat, swipeId)
  if (!target) return
  if (videoFollows) {
    // one bar for the picture and the video that follows it; with a last picture as well, each picture has its own part of it
    const share = pictureShare(settings, target, img)
    if (share !== undefined && target.guide?.firstLast) {
      const each = share / (1 + share)
      if (slot === 'endImage') img.barStart = each
      img.barShare = slot === 'endImage' ? 2 * each : each
    } else img.barShare = share
  }
  // the finished picture this render replaces: when it supersedes a render still in flight, that
  // one's predecessor, so its file is cleaned up (or kept on failure) all the same
  const was = target[slot]
  const previous = was && (was.file ? was : replaces.get(was))
  if (previous) replaces.set(img, previous)
  // a video being made from the picture this render replaces is given up, while that picture is still the variant's
  if (slot === 'image') dropVideoInFlight(swipeId, target.image)
  target[slot] = img
  emit(chat)
  // one render per picture of a variant: a new one takes the old one out of ComfyUI instead of racing it
  const key = renderKey(swipeId, slot)
  renders.get(key)?.ctl.abort()
  const ctl = new AbortController()
  renders.set(key, { chatId: chat.id, ctl })

  // still the render this variant is waiting for? (not replaced by a newer one, message not deleted)
  const current = (): boolean => findSwipe(chat, swipeId)?.[slot] === img
  let lastEmit = 0
  let failed = false
  notify.began(swipeId, 'picture')
  notify.doing(chat, swipeId, 'Preparing the picture')
  try {
    const job = await pictureJob(char, settings, draft)
    if (ctl.signal.aborted) throw new Error('Cancelled')
    let doing = 'Rendering the picture'
    const rendered = (withSeed: number): Promise<Buffer> =>
      comfy.render(
        settings,
        { ...job, seed: withSeed },
        (p) => {
          img.status = 'running'
          img.progress = p
          if (current()) notify.doing(chat, swipeId, doing, p)
          // progress goes out as a small event of its own, not as the whole chat several times a second
          if (current() && Date.now() - lastEmit > 200) {
            lastEmit = Date.now()
            broadcast('image:progress', { chatId: chat.id, swipeId, imageId: img.id, progress: p } satisfies ImageProgressEvent)
          }
        },
        ctl.signal,
        (dataUrl) => current() && broadcast('image:preview', { chatId: chat.id, swipeId, dataUrl })
      )
    let png = await rendered(job.seed)
    if (!current()) return // superseded while rendering: the newer render owns the variant
    // held against its direction by the decision model, when pictures are checked: before the picture
    // is the turn's, and so before a video is made from it. A render asked for with a seed of its own
    // is that render and is never made a second time.
    if (slot === 'image') {
      png = await checkedPicture(chat, target, settings, img, png, {
        signal: ctl.signal,
        again:
          seed === undefined
            ? (other) => {
                doing = 'Rendering the picture again'
                return rendered(other)
              }
            : undefined,
        doing: (label) => {
          if (current()) notify.doing(chat, swipeId, label)
        }
      })
      if (!current()) return
    }
    const rel = `images/${img.id}.png`
    await mkdir(join(chatDir(chat.id), 'images'), { recursive: true })
    await writeFile(join(chatDir(chat.id), rel), png)
    img.file = rel
    img.status = 'done'
    img.progress = 1
    // its tag for the screen: at once when it was made as an alternate whose media are held, else rated beside the turn
    tagPicture(chat, img, png, findSwipe(chat, swipeId))
    // replace the old render of this variant
    if (previous?.file && previous.file !== rel) await rm(join(chatDir(chat.id), previous.file), { force: true })
    // its video was of the old picture
    await removeVideoFiles(chat.id, previous?.video)
  } catch (e) {
    if (!current()) return
    // cancelled: back to how it was (the previous picture, or none); nothing to report
    if (ctl.signal.aborted) {
      target[slot] = previous
      await persist(chat)
      return
    }
    failed = true
    // a failed re-roll keeps the picture that was there; the error goes back to whoever asked
    if (previous?.file && previous.status === 'done') {
      target[slot] = previous
      await persist(chat)
      throw e
    }
    img.status = 'error'
    img.error = errText(e)
  } finally {
    if (renders.get(key)?.ctl === ctl) renders.delete(key)
    // cancelled, or replaced by a newer render (which is told of in its own turn)
    notify.ended(chat, swipeId, { cancelled: ctl.signal.aborted || (!failed && !img.file), failed: failed ? 'picture' : undefined })
  }
  await persist(chat)
}

const separateCaption = (settings: Settings): boolean => !!settings.openrouter.imagePromptModel?.trim()

/** With a separate image-prompt model, the director's image.prompt is a shot brief: keep it as the brief. */
function takeBrief(settings: Settings, out: DirectorOutput): void {
  if (!separateCaption(settings)) return
  out.image.brief = out.image.prompt
  out.image.prompt = ''
  if (out.image.last) {
    out.image.last.brief = out.image.last.prompt
    out.image.last.prompt = ''
  }
}

/**
 * The direction of a turn as the caption of its LAST picture is written from it (a first-and-last
 * video): the last picture's staging, brief, view and alternate stand where the first picture's do, and
 * it is not an opening instant, so it is dressed and set as the reply ends.
 */
const lastDirection = (d: DirectorOutput): DirectorOutput => ({ ...d, image: { ...d.image, ...d.image.last, opening: undefined, outfit: undefined, last: undefined } })

/**
 * The scene a variant's caption is written from: as it stands after the reply. For a turn sent with
 * video the picture is the instant the reply opens on, so the character's look is the one from before it.
 */
function captionScene(chat: Chat, swipe: Swipe): SceneState {
  const after = swipe.sceneAfter ?? currentScene(chat)
  return swipe.director?.image.opening && swipe.sceneBefore ? { ...after, look: swipe.sceneBefore.look, appearance: swipe.sceneBefore.appearance } : after
}

/**
 * The caption for a swipe's image: the director's own (single-call mode), or one written now by the
 * image-prompt model from the shot brief. Falls back to the brief if that call fails. last: the
 * caption of the picture the turn's first-and-last video ends on (image.last), which is written
 * knowing the first picture's caption, so that the two describe what stays in the same words.
 */
async function captionFor(
  chat: Chat,
  char: Character,
  swipe: Swipe,
  last = false,
  /**
   * For a turn the lab makes again (turnAgain). settings: the ones to write by, in place of the saved
   * ones. signal: stops the call. failed: the caption writer failed, and the brief stands in as the caption.
   * tried: tags to write it by in place of the turn's own (as recaption takes them). held: told the
   * rules the caption that stands was written by, with that caption (its @expect lines are in rules.expects).
   */
  o: { settings?: Settings; signal?: AbortSignal; failed?: (e: unknown) => void; tried?: string[]; held?: (rules: RuleContext, caption: string) => void } = {}
): Promise<string> {
  const d = swipe.director
  const shot = last ? d?.image.last : d?.image
  if (!d || !shot) return ''
  // what is on record for the picture's place and world is in its caption word for word, whoever wrote it
  const fixed = last ? fixedFor(swipe.sceneAfter ?? currentScene(chat)) : fixedFor(captionScene(chat, swipe), d.image.opening ? swipe.sceneBefore : undefined)
  if (shot.prompt?.trim()) return (shot.prompt = withFixed(shot.prompt, fixed))
  const brief = shot.brief?.trim()
  if (!brief) return ''
  // a picture of an alternate with a picture model of its own is captioned by that model's wording (its pack's)
  const settings = pictureSettingsFor(storySettings(o.settings ?? (await getSettings()), char), liveAlternate(shot.alternate))
  const model = settings.openrouter.imagePromptModel?.trim() || settings.openrouter.directorModel
  const pov = chat.povOverride ?? settings.comfy.defaultPov
  // its calls are the turn's caption step (calls.ts)
  const step = last ? 'lastCaption' : 'caption'
  calls.forget(swipe, step)
  try {
    // the caption writer is given the lines of the caption blocks that this turn needs (rules.ts)
    const write = (force?: string[], told?: string): Promise<{ caption: string; rules: RuleContext }> => calls.turn(swipe, () => calls.step(step, () => written(force, told)))
    const written = async (force?: string[], told?: string): Promise<{ caption: string; rules: RuleContext }> => {
      const rules = rulesFor(chat, swipe, settings, { last, force, tried: o.tried, caption: true })
      const caption = cleanAssist(
        await or.complete({
          model, thinking: thinkingFor(settings, 'caption'),
          messages: toldAlso(
            last
              ? imagePromptMessages({ char, settings, scene: swipe.sceneAfter ?? currentScene(chat), director: lastDirection(d), pov, lastOf: swipe.image?.prompt || d.image.prompt, rules })
              : imagePromptMessages({
                  char,
                  settings,
                  scene: captionScene(chat, swipe),
                  before: d.image.opening ? swipe.sceneBefore : undefined,
                  director: d,
                  pov,
                  rules
                }),
            told
          ),
          temperature: 0.4,
          maxTokens: 700,
          signal: o.signal
        })
      )
      return { caption, rules }
    }
    let { caption, rules } = await write()
    // A run that was left out, and whose words the caption then has: the rule applied after all, and the caption
    // was written without it. It is written once more, with it; when that fails the first caption stands.
    let again = caption ? missed(rules, caption) : []
    if (again.length) {
      const second = await write(again.map((u) => u.key)).catch(() => undefined)
      if (second?.caption) ({ caption, rules } = second)
      else again = []
    }
    // what "@expect" lines of the rules it was given ask of it: written once more when it has none of their words
    const held = await heldToRules({ caption, rules }, (told) => write(again.length ? again.map((u) => u.key) : undefined, told), o.signal)
    ;({ caption, rules } = held.got)
    keepSelection(swipe, last ? 'lastCaption' : 'caption', rules, again, held.expected)
    if (!caption) o.failed?.(new Error(`${model} returned no caption.`))
    shot.prompt = withFixed(caption || brief, fixed)
    if (caption) o.held?.(rules, caption)
    used(model)
  } catch (e) {
    if (o.signal?.aborted) throw e
    o.failed?.(e)
    shot.prompt = withFixed(brief, fixed) // render something rather than nothing
  }
  return shot.prompt
}

export async function rerenderImage(
  chatId: string,
  swipeId: string,
  prompt?: string,
  aspect?: Aspect,
  keepSeed = false,
  /** The alternate to make it as: a name, null for the standard path; absent keeps the picture's own. */
  alternate?: string | null,
  view?: ReferenceView,
  /** A video is made of the new picture once it is there (redoMedia): picture and video share one bar. */
  videoFollows = false
): Promise<void> {
  if (!styled(chatId)) return inStyleOf(chatId, (c) => findSwipe(c, swipeId), () => rerenderImage(chatId, swipeId, prompt, aspect, keepSeed, alternate, view, videoFollows))
  const { chat, char } = await load(chatId)
  const swipe = findSwipe(chat, swipeId)
  if (!swipe) throw new Error('Message not found')
  // a director brief that was never captioned (separate image-prompt model, image not rendered yet)
  const p = prompt?.trim() || swipe.image?.prompt || (swipe.director ? await captionFor(chat, char, swipe) : '')
  if (!p) throw new Error('This message has no image prompt yet.')
  if (swipe.director && prompt) swipe.director.image.prompt = p
  const a = aspect ?? swipe.director?.image.aspect ?? (await getSettings()).comfy.defaultAspect
  // keep the image's own decision unless the user overrides it in the prompt editor
  const n = alternate === null ? undefined : (alternate ?? (swipe.image ? swipe.image.alternate : swipe.director?.image.alternate))
  if (swipe.director && alternate !== undefined) swipe.director.image.alternate = alternate ?? undefined
  // the view: the user's pick in the prompt editor, else the one the image was rendered from, else the
  // director's (arguments arrive as JSON: a missing one is null)
  const picked = asView(view)
  const v = picked ?? swipe.image?.view ?? swipe.director?.image.view
  if (swipe.director && picked) swipe.director.image.view = picked
  const withUser = swipe.image?.withUser ?? swipe.director?.image.user ?? false
  const withCharacter = charIsSubject(swipe.director?.image)
  await renderInto(chat, swipeId, p, a, n, keepSeed ? swipe.image?.seed : undefined, v, withUser, withCharacter, undefined, swipe.director?.image.loras, videoFollows === true)
}

/**
 * Renders the picture a variant's first-and-last video ends on, from the director's image.last: at
 * the shape, with the seed, the people and the LoRAs of the first picture, so that the two differ in
 * what the direction has differently and in little else. A render that fails is recorded on the
 * picture (renderInto).
 */
async function renderEndInto(chat: Chat, char: Character, swipe: Swipe, videoFollows = false, seed?: number): Promise<void> {
  const d = swipe.director
  const last = d?.image.last
  if (!d || !last) throw new Error('This turn has no last picture directed.')
  const caption = await captionFor(chat, char, swipe, true)
  if (!caption) throw new Error('The last picture has no caption.')
  await renderInto(chat, swipe.id, caption, d.image.aspect, last.alternate, seed ?? swipe.image?.seed, last.view ?? d.image.view, d.image.user, charIsSubject(d.image), undefined, d.image.loras, videoFollows, 'endImage')
}

/** Renders the last picture of a first-and-last turn again, from a new seed. A video made to the one before stays until another is asked for. */
export async function rerenderEnd(chatId: string, swipeId: string): Promise<void> {
  if (!styled(chatId)) return inStyleOf(chatId, (c) => findSwipe(c, swipeId), () => rerenderEnd(chatId, swipeId))
  const { chat, char } = await load(chatId)
  const swipe = findSwipe(chat, swipeId)
  if (!swipe?.director?.image.last) throw new Error('This message has no last picture.')
  await renderEndInto(chat, char, swipe, false, Math.floor(Math.random() * 2 ** 48))
}

// ---------- video ("see a video": a finished scene image set in motion) ----------

/** Video renders in flight, by message variant, so they can be cancelled. */
const videoRenders = new Map<string, { chatId: string; ctl: AbortController }>()
/** The finished video a render in flight replaces or extends: it comes back when that render is cancelled or fails. */
const replacedVideos = new WeakMap<SceneVideo, SceneVideo>()

/** Cancels the video being made for one message variant. The video it was to replace or extend, if any, stays. */
export function cancelVideo(swipeId: string): void {
  videoRenders.get(swipeId)?.ctl.abort()
}

const videoInFlight = (v: SceneVideo | undefined): boolean => !!v && (v.status === 'queued' || v.status === 'running')
/** The finished video a picture has, whatever is being made for it at the moment. */
const finishedVideo = (v: SceneVideo | undefined): SceneVideo | undefined => (v && videoInFlight(v) ? replacedVideos.get(v) : v?.file ? v : undefined)

/** Every file of a video: the video itself, and the parts an extended one was joined from. */
const videoFiles = (v: SceneVideo | undefined): string[] => [...new Set([v?.file, ...(v?.parts ?? []).map((p) => p.file)].filter((f): f is string => !!f))]
/** The parts of a video: a video made in one go is its own only part. */
const partsOf = (v: SceneVideo): VideoPart[] => (v.parts?.length ? v.parts : [{ file: v.file!, prompt: v.prompt, seed: v.seed }])

/** Removes a video's files, except those another video (the longer version of it) still uses. */
async function removeVideoFiles(chatId: string, v: SceneVideo | undefined, keep?: SceneVideo): Promise<void> {
  const kept = videoFiles(keep)
  for (const f of videoFiles(v)) if (!kept.includes(f)) await rm(join(chatDir(chatId), f), { force: true })
}

/** Gives up the video being made from a picture, at once: the picture is left with the finished video it had, or none. */
function dropVideoInFlight(swipeId: string, image: SceneImage | undefined): void {
  const v = image?.video
  if (!image || !v || !videoInFlight(v)) return
  image.video = replacedVideos.get(v)
  cancelVideo(swipeId)
}

/**
 * The alternate the video of a variant's picture is of: the picture's, or (sent with video) the one
 * the director found to hold on the way from the picture to the end of the reply. None: the standard path.
 */
const videoAlternateOf = (swipe: Swipe, image: SceneImage): string | undefined =>
  liveAlternate(image.alternate) ?? liveAlternate(swipe.director?.image.videoAlternate)

/**
 * The profile a video is made with: its alternate's when it is of one and that profile has a workflow. As the
 * settings hold it: of settings as videoSettingsFor gives them, at the length the video is made at.
 */
const videoProfileOf = (settings: Settings, alternate: string | undefined): VideoProfile => profileOfAlternate(videos.cleanVideoSettings(settings.video), alternate)

/** The negative prompt of a video: the profile's, then the negative of the standard path or of its alternate. */
const videoNegative = (settings: Settings, profile: VideoProfile, alternate: string | undefined): string =>
  [profile.negative, pathNegative(settings, alternate)]
    .map((t) => t?.trim())
    .filter(Boolean)
    .join(', ')

/**
 * The model pack that makes a video of this picture: the pack of the workflow its profile runs, as
 * the settings stand here (with a ruleset's workflow already in place).
 * A profile's workflows for an end picture and for continuing a video belong to the same model.
 */
const videoPackOf = (settings: Settings, alternate: string | undefined, runs?: string): ModelPack | undefined => packs.ofWorkflow(runs || videoProfileOf(settings, alternate).workflow)

/** Which profile that is, by name: the alternate's only when it has a workflow of its own, else "standard". */
const profileName = (settings: Settings, alternate: string | undefined): string => (alternate && videos.cleanVideoSettings(settings.video).byAlternate[alternate]?.workflow ? alternate : 'standard')

/** Which of its profile's workflows makes a video, and on whose word. */
export interface VariantChoice {
  /** The variant that makes it; absent = the profile's own workflow. */
  variant?: VideoVariant
  /** Who decided, and why: for whoever is told of it (the lab's chat_video). */
  by: string
  reason: string
  /** Video workflows of open rulesets that were passed over, being of another checkpoint than the one they would stand in for (rule isolation, slice C), in words. */
  notApplied?: string[]
}

/**
 * A ruleset's video workflow as the variant of a profile it comes to stand as. It has no condition
 * of its own: the tags were the condition. times (videos.clipTimes): for a high quality video, and a
 * longer one made in one render, the length and the time limit it has of its own are so many times
 * what the ruleset says, like the profile's are, so one ruleset serves every length.
 */
const asVariant = (video: RulesetVideo | undefined, times = 1): VideoVariant | undefined => (video ? { ...stretched(video, times), when: '' } : undefined)

/**
 * Which workflow makes a new video of this picture, when it is not the profile's own: the video
 * workflow of the most specific ruleset open for the turn (shared/rulesets.ts RulesetUses). The
 * turn's tags are the ones kept with it, or judged now (turnTagsFor); the video's alternate and the
 * built-in tags come from what is known of the video: its alternate, and high quality when that was asked for. Nobody is asked
 * anything while no ruleset names a video workflow: the answer is then undefined. times: how many
 * times as long as its workflow is set to a clip of this video is (videos.clipTimes, of the settings
 * before videoSettingsFor; settings here are after it, so they cannot say it).
 */
async function videoUseFor(chat: Chat, swipe: Swipe, image: SceneImage, settings: Settings, quality: VideoQuality | undefined, times: number, signal?: AbortSignal, forced?: string[]): Promise<VariantChoice | undefined> {
  if (!rulesets.anyVideoUse()) return undefined
  const kind = await turnTagsFor(chat, swipe, image, settings, signal, forced)
  const alternate = videoAlternateOf(swipe, image)
  const tags = [...kind.tags, ...(alternate ? [alternate] : []), ...(quality === 'high' ? ['high-quality'] : [])]
  // only a workflow of the checkpoint of the one it stands in for (rule isolation, slice C): another is passed over and said
  const fits = await stylemodels.videoFits(videoProfileOf(settings, alternate).workflow)
  const uses = rulesets.usesFor(tags, undefined, fits)
  const notApplied = uses.notApplied?.length ? { notApplied: uses.notApplied } : {}
  if (!uses.video || !uses.from.video) return { by: 'the rulesets', reason: `no ruleset open for this turn (${tags.join(', ') || 'no tags'}) names a video workflow${notApplied.notApplied ? ' of the checkpoint the video is made with' : ''}, so the profile's own makes the video`, ...notApplied }
  return { variant: asVariant(uses.video, times), by: `the ruleset ${tagText(uses.from.video)}`, reason: `it is the most specific ruleset open for this turn (${tags.join(', ')}) that names a video workflow`, ...notApplied }
}

/**
 * The settings with a variant standing where the workflow of this picture's profile does, with its
 * own values: everything that then reads the profile of this picture reads the variant.
 */
function withVariant(settings: Settings, swipe: Swipe, image: SceneImage, variant: VideoVariant | undefined): Settings {
  if (!variant) return settings
  const alternate = videoAlternateOf(swipe, image)
  return { ...settings, video: videos.withProfileValues(settings.video, alternate, videos.variantProfile(videoProfileOf(settings, alternate), variant)) }
}

/**
 * A motion prompt as the app put it together (docs/rule-isolation.md, "How a video prompt is put
 * together"): the prompt, the pieces it was put together from, and the generator blocks it was
 * written without (no text for the model that makes the video).
 */
export interface WrittenPrompt {
  prompt: string
  pieces?: VideoPromptPieces
  unguided?: string[]
  /** The prompt without its opening: what a later part of the same video is told of this one (THE VIDEO SO FAR). */
  told: string
}

/** A prompt that was not written by the app (the caption fallen back on, a beat of the plan): no pieces. */
const plainPrompt = (prompt: string): WrittenPrompt => ({ prompt, told: prompt })

/** A part of a video as a later part is told of it: its prompt after its opening, when it was put together with one. */
const toldOf = (prompt: string, pieces: VideoPromptPieces | null | undefined): string =>
  pieces?.opening && prompt.startsWith(pieces.opening) ? prompt.slice(pieces.opening.length).trim() || prompt : prompt

/** The input type of the workflow a clip is made by: end for a video given an end picture, extend for a further part of a video that exists, main for every other (the parts of a video in parts too). */
const inputOf = (o: { last?: string; before?: string[]; part?: unknown }): VideoInput => (o.last !== undefined ? 'end' : o.before?.length && !o.part ? 'extend' : 'main')

/**
 * The opening of a clip that starts on the picture: the first frame (and for a video given an end
 * picture, the last) put into the checkpoint's video.opening template. Its text is the picture prompt
 * word for word, or for a pack whose opening is converted, that prompt rewritten by one model call into
 * the video model's format by the rules of video.opening. A template that is empty (a model with no
 * rules yet) puts the first frame in by itself. A rewriting that fails, or that has no rules to go by,
 * leaves the caption standing, and says so.
 */
async function openingFor(settings: Settings, caption: string, pack: string | undefined, input: VideoInput, last: string | undefined, signal?: AbortSignal): Promise<{ text: string; from: 'caption' | 'converted'; note?: string }> {
  const { template: written, rules: convertBy } = openingOf(pack, input)
  const template = written || '{{first}}'
  const notes: string[] = []
  let first = caption
  let lastText = last
  let from: 'caption' | 'converted' = 'caption'
  const source = packs.openingSourceOf(pack)
  if (source === 'converted') {
    if (!convertBy) notes.push('the opening is to be converted, and video.opening has no rules to convert by (after a line "---"), so the caption stands')
    else {
      const model = settings.openrouter.imagePromptModel?.trim() || settings.openrouter.directorModel
      const convert = async (text: string): Promise<string> => {
        const out = cleanAssist(
          await calls.step('videoOpening', () => or.complete({ model, thinking: thinkingFor(settings, 'caption'), messages: videoOpeningMessages({ settings, caption: text, rules: convertBy }), temperature: 0.2, maxTokens: 900, signal }))
        )
        if (!out) throw new Error(`${model} returned nothing`)
        used(model)
        return out
      }
      try {
        first = await convert(caption)
        if (last?.trim() && placesOf(template).includes('last')) lastText = await convert(last)
        from = 'converted'
      } catch (e) {
        if (signal?.aborted) throw e
        first = caption
        lastText = last
        notes.push(`the rewriting into the video model's format failed (${errText(e)}), so the caption stands`)
      }
    }
  }
  const filled = fillOpening(template, first, lastText)
  if (!filled.firstSaid) notes.push('the video.opening template has no {{first}}, so the first frame is not said')
  if (last?.trim() && !filled.lastSaid) notes.push('the video.opening template has no {{last}}, so the last frame is not said')
  return { text: filled.text, from, ...(notes.length ? { note: notes.join('; ') } : {}) }
}

/**
 * The motion prompt for a picture, put together: the opening (openingFor), the changes written by the
 * image-prompt model (videoChangesMessages), and the line said, put in at the markers of the changes by
 * the checkpoint's video.dialogue template (videoassembly.ts). before: the prompts of the parts a video
 * already has, when it is extended. For a turn sent with video the picture is where the reply begins,
 * and the director's account of what happens from there (image.motion) goes in as well.
 */
async function videoPromptFor(
  chat: Chat,
  swipe: Swipe,
  image: SceneImage,
  settings: Settings,
  before?: string[],
  signal?: AbortSignal,
  /** The video is made in several parts, and this is the prompt of one of them (videoChangesMessages). */
  part?: { index: number; beats: string[] },
  /** A line the character says in this video (speechLineOf), when its workflow is handed one: its pieces are put in at the markers. */
  line?: SpokenLine,
  /** How a new video in one part is directed (videoDirectionOf): what happens in it, and one take or cuts. */
  direction?: VideoDirection,
  /** The tags the video goes by (turnTagsFor): the rulesets open for them say how a video of this kind is prompted. */
  tags?: string[],
  /** The video is given an end picture: the caption that picture was made from. */
  last?: string,
  /** The workflow that makes the video when it is not the profile's own (one the lab tries): its pack is the one whose wording counts. */
  runs?: string
): Promise<WrittenPrompt> {
  const model = settings.openrouter.imagePromptModel?.trim() || settings.openrouter.directorModel
  const alternate = videoAlternateOf(swipe, image)
  const seconds = videoProfileOf(settings, alternate).seconds
  // how the model that makes this video is told: the pack of the workflow that renders it, and what that workflow is to it
  const pack = videoPackOf(settings, alternate, runs)?.id
  const input = inputOf({ last, before, part })
  // a clip that starts on the picture has an opening; one that continues another starts on the last frame of what is before it
  const startsOnPicture = !before?.length && (!part || part.index === 1)
  const opening = startsOnPicture ? await openingFor(settings, image.prompt, pack, input, last, signal) : undefined
  const cues: SpokenCue[] = line ? (line.cues?.length ? line.cues : [{ say: line.text, when: '' }]) : []
  const messages = videoChangesMessages({
    settings,
    caption: image.prompt,
    opening: opening?.text || (startsOnPicture ? image.prompt : undefined),
    brief: swipe.director?.image.brief,
    moment: swipe.content,
    alternate,
    seconds,
    pov: chat.povOverride ?? settings.comfy.defaultPov,
    before,
    sentWithVideo: !!swipe.director?.image.opening,
    motion: direction?.motion ?? swipe.director?.image.motion,
    directed: direction?.directed,
    shots: direction?.shots,
    // the director's camera, also for a video in parts (which has no direction of its own: its plan is the director's beats)
    camera: direction ? direction.camera : swipe.director?.image.opening ? swipe.director.image.camera : undefined,
    part,
    speech: cues,
    tags,
    last,
    pack,
    input
  })
  const write = (told?: string): Promise<string> =>
    calls
      .step('videoPrompt', () =>
        or.complete({
          model, thinking: thinkingFor(settings, 'caption'),
          messages: toldAlso(messages, told),
          temperature: 0.4,
          // a longer video has more beats in its prompt: room for them, or a timed prompt is cut off before its last beats
          maxTokens: Math.round(500 * Math.max(1, seconds / 5)),
          signal
        })
      )
      .then(cleanAssist)
  let changes = await write()
  if (!changes) throw new Error(`${model} returned no video prompt.`)
  used(model)
  // A turn sent with video, the prompt its video starts with: what it lets go of, the picture has to show held
  // (T-0042). The caption is what the picture was made from, so the changes are held to the caption: the director's
  // own account was held to its staging when the turn was directed, and the caption writer and this writer, who
  // reads the reply, can each undo that. Not for an account that is not the turn's own (the lab trying one).
  const own = !direction || direction.motion === swipe.director?.image.motion
  if (swipe.director?.image.opening && own && !before?.length && (!part || part.index === 1) && !last) {
    const let_go = await lettingGo(settings, image.prompt, changes, signal)
    if (let_go.length) {
      const found = releasedFaults('the motion prompt', let_go)
      let record: NonNullable<VideoDirection['released']> = { found, retry: 'error', kept: 'first' }
      try {
        const second = await write(`Your text was:\n${changes}\n\n${releasedPromptCorrection(let_go, found)}`)
        if (second) {
          const left = releasedFaults('the motion prompt', await lettingGo(settings, image.prompt, second, signal))
          const kept = left.length < found.length ? 'retry' : 'first'
          record = { found, retry: left.length ? 'still' : 'passed', ...(left.length ? { left } : {}), kept }
          if (kept === 'retry') changes = second
        }
      } catch (e) {
        if (signal?.aborted) throw e
      }
      if (direction) direction.released = record
    }
  }
  // the line goes in by the checkpoint's template, at the markers the changes have for it
  const pieces = cues.map((c) => c.say)
  const put = assembleVideoPrompt({ opening: opening?.text ?? '', changes, pieces, dialogue: pieces.length ? dialogueOf(pack, input) : '', who: line?.who, voice: line?.voice, quoted: line?.quoted })
  const told = assembleVideoPrompt({ opening: '', changes, pieces, dialogue: pieces.length ? dialogueOf(pack, input) : '', who: line?.who, voice: line?.voice, quoted: line?.quoted }).prompt
  const unguided = videoUnguided(pack, input, { opening: startsOnPicture, dialogue: pieces.length > 0 })
  return {
    prompt: put.prompt,
    told,
    pieces: {
      input,
      opening: opening?.text ?? '',
      ...(opening ? { openingFrom: opening.from } : {}),
      ...(opening?.note ? { openingNote: opening.note } : {}),
      changes,
      ...(put.lines.length ? { lines: put.lines } : {}),
      ...(put.markersRemoved ? { markersRemoved: put.markersRemoved } : {})
    },
    ...(unguided.length ? { unguided } : {})
  }
}

/**
 * The objects a motion prompt has someone let go of that the caption of its first frame does not show
 * in their hand (firstframe.ts releasedMessages), as the director's model answers at temperature 0.
 * Nothing when the question fails: it is an extra, and a video is not held up for it.
 */
async function lettingGo(settings: Settings, caption: string, prompt: string, signal?: AbortSignal): Promise<Released[]> {
  const model = settings.openrouter.directorModel
  const picture = `CAPTION (what the picture was made from):\n${caption.trim()}`
  const ask = (format: boolean): Promise<string> =>
    calls.step('videoPrompt', () =>
      or.complete({
        model, thinking: thinkingFor(settings, 'director', model),
        messages: releasedMessages({ picture, motion: prompt, frame: (t) => withFrame(settings, t) }),
        temperature: 0,
        maxTokens: 900,
        signal,
        responseFormat: format ? { type: 'json_schema', json_schema: { name: 'let_go', strict: true, schema: RELEASED_SCHEMA } } : undefined
      })
    )
  try {
    const structured = await or.supportsStructured(model)
    let raw: string
    try {
      raw = await ask(structured)
    } catch (e) {
      if (signal?.aborted || !structured) throw e
      raw = await ask(false)
    }
    return parseReleased(raw, picture, prompt)
  } catch (e) {
    if (signal?.aborted) throw e
    return []
  }
}

/**
 * How a new video in one part is directed: what happens in it and how it is filmed, and who said so
 * (for the lab, which reads why a prompt came out as it did).
 */
export interface VideoDirection {
  /** What happens in the video. Absent: the motion writer works from the caption and the reply alone. */
  motion?: string
  /** motion was directed now, from the picture itself (not image.motion of a turn sent with video). */
  directed?: boolean
  /** One take or cuts. Absent: nobody chose, and the video.rules wording decides. */
  shots?: VideoShots
  /** What the camera itself does: CAMERA_STILL or its one move. Absent: nobody decided, and the video.rules wording does. */
  camera?: string
  by: string
  /**
   * The motion prompt written from this had someone let go of an object that the picture's caption does
   * not show in their hand, and was written once more without it (videoPromptFor, T-0042). found: what
   * the first prompt had; retry, left, kept: as for a direction's firstFrame.
   */
  released?: { found: string[]; retry: 'passed' | 'still' | 'error'; left?: string[]; kept: 'first' | 'retry' }
}

/**
 * The direction of a new video in one part. A turn sent with video has it from its director
 * (image.motion, image.shots). For any other picture the director is shown the picture now and
 * directs the video from it (videoDirectionMessages), when its model takes pictures; when it does
 * not, or the call fails, there is no direction and the video is written as it always was, from the
 * caption and the reply. shots, happens: the caller's own in place of the director's (the lab trying
 * a wording on a turn whose own reply does not have what it wants to test).
 */
async function videoDirectionOf(chat: Chat, swipe: Swipe, image: SceneImage, settings: Settings, signal?: AbortSignal, shots?: VideoShots, happens?: string, camera?: string, runs?: string): Promise<VideoDirection> {
  const directed = swipe.director?.image
  // the caller's own camera in place of the director's (the lab trying a move, or a still camera, on a picture)
  const own = cameraOf(camera)
  const yours = (by: string): string => by + (shots ? '; one take or cuts: you (shots)' : '') + (own ? '; the camera: you (camera)' : '')
  if (happens?.trim()) return { motion: happens.trim(), directed: !directed?.opening, shots: shots ?? directed?.shots, camera: own ?? directed?.camera, by: yours('you (happens)') }
  const chosen = (said: VideoShots | undefined, by: string, cam?: string): Pick<VideoDirection, 'shots' | 'camera' | 'by'> => ({ shots: shots ?? said, camera: own ?? cam, by: yours(by) })
  if (directed?.opening) return { motion: directed.motion, ...chosen(directed.shots, 'the director, when the turn was sent with video (image.motion, image.shots, image.camera)', directed.camera) }
  const model = settings.openrouter.directorModel
  if (!hasPicture(image) || !(await or.supportsImages(model)))
    return chosen(undefined, `nobody: the turn was not sent with video, and the director model (${model}) is not known to take pictures, so the motion writer worked from the caption and the reply`)
  try {
    const alternate = videoAlternateOf(swipe, image)
    const picture = await pictureOf(chat, image)
    // what the user asked for: the message this reply answers
    const at = chat.messages.findIndex((m) => m.swipes.includes(swipe))
    const asked = at > 0 && chat.messages[at - 1].role === 'user' ? chat.messages[at - 1].swipes[chat.messages[at - 1].sel]?.content : undefined
    const answer = parseVideoDirection(
      await calls.step('videoDirection', async () => or.complete({
        model, thinking: thinkingFor(settings, 'director'),
        messages: videoDirectionMessages({
          settings,
          picture: `data:image/png;base64,${picture.toString('base64')}`,
          caption: image.prompt,
          brief: swipe.director?.image.brief,
          asked,
          moment: swipe.content,
          seconds: videoProfileOf(settings, alternate).seconds,
          alternate,
          pov: chat.povOverride ?? settings.comfy.defaultPov,
          // the director's sheet of the video model that makes it (rule isolation)
          videoPack: videoPackOf(settings, alternate, runs)?.id
        }),
        temperature: 0.4,
        maxTokens: 600,
        signal,
        responseFormat: (await or.supportsStructured(model)) ? { type: 'json_schema', json_schema: { name: 'video_direction', strict: true, schema: VIDEO_DIRECTION_SCHEMA } } : undefined
      }))
    )
    if (!answer) throw new Error('it answered with no account of what happens')
    used(model)
    return { motion: answer.motion, directed: true, ...chosen(answer.shots, `the director model (${model}), now, looking at the picture`, answer.camera) }
  } catch (e) {
    if (signal?.aborted) throw e
    return chosen(undefined, `nobody: the director model (${model}) could not direct it from the picture (${errText(e)}), so the motion writer worked from the caption and the reply`)
  }
}

/**
 * How many parts a new video of a picture is made in, of settings as videoSettingsFor gives them
 * (which hold the turn's own length, and 1 for a longer video made in one render): one for a video
 * that ends on a picture.
 */
const videoPartsOf = (settings: Settings, end = false): number => (end ? 1 : videos.cleanVideoSettings(settings.video).parts)

/** A number of parts as asked for (from a page or the API): a whole number within what one video may have, or none. */
const partsAsked = (n: unknown): number | undefined => (typeof n === 'number' && Number.isFinite(n) ? Math.min(MAX_VIDEO_PARTS, Math.max(1, Math.round(n))) : undefined)

/** A video's quality as asked for: 'high', 'standard' (none), or not said, which keeps what it was. */
const qualityAsked = (q: unknown, was: Swipe['videoQuality']): Swipe['videoQuality'] => (q === 'high' ? 'high' : q === 'standard' ? undefined : was)

/**
 * What happens in each part of a video made in several parts. The director's own division, when the
 * turn was sent with video and directed for this number of parts; otherwise the director model
 * divides the moment now (a picture from an ordinary turn, or a length that was changed since).
 */
async function videoBeatsFor(chat: Chat, swipe: Swipe, image: SceneImage, settings: Settings, parts: number, signal?: AbortSignal): Promise<string[]> {
  const directed = swipe.director?.image.beats
  if (directed?.length === parts) return directed
  const model = settings.openrouter.directorModel
  const alternate = videoAlternateOf(swipe, image)
  const beats = parseBeats(
    await calls.step('videoBeats', async () => or.complete({
      model, thinking: thinkingFor(settings, 'director'),
      messages: videoBeatsMessages({
        settings,
        caption: image.prompt,
        brief: swipe.director?.image.brief,
        moment: swipe.content,
        parts,
        seconds: videoProfileOf(settings, alternate).seconds,
        alternate,
        pov: chat.povOverride ?? settings.comfy.defaultPov,
        opening: !!swipe.director?.image.opening,
        motion: swipe.director?.image.motion
      }),
      temperature: 0.4,
      maxTokens: 900,
      signal,
      responseFormat: (await or.supportsStructured(model)) ? { type: 'json_schema', json_schema: { name: 'video_plan', strict: true, schema: VIDEO_BEATS_SCHEMA } } : undefined
    }))
  )
  if (beats.length !== parts) throw new Error(`${model} planned ${beats.length} parts for a video of ${parts}.`)
  return beats
}

/**
 * A line said in a video: the writer of the changes places a marker for each of its pieces, and the
 * app puts the words in by the checkpoint's video.dialogue template ({{who}}, {{voice}}).
 */
interface SpokenLine {
  text: string
  /** The video model makes the voice itself, from what its prompt says (a workflow that takes only {{speechText}}); else the line is spoken beforehand and handed to the workflow. */
  quoted: boolean
  /** How the character's voice sounds, in the words of their card ({{voice}}). */
  voice?: string
  /** The character who says it, by the name the chat uses ({{who}}). */
  who?: string
  /** The pieces the line was picked as, each with the point of the action at which it is said (speechLineFor). */
  cues?: SpokenCue[]
}

/** The line of a video as its writer is told of it, for a character. */
const spokenLineOf = (char: Character, text: string, quoted: boolean, cues?: SpokenCue[]): SpokenLine => ({ text, quoted, voice: char.localVoice?.description, who: chatNameOf(char), cues })

/** The prompts of a new video: one per part, each written knowing the ones before it. */
export interface VideoPlan {
  /** What happens in each part, when the video has several and they could be planned. */
  beats?: string[]
  prompts: string[]
  /** Each prompt as it was put together. */
  written: WrittenPrompt[]
  /** How a video in one part was directed (videoDirectionOf). */
  direction?: VideoDirection
}

/**
 * Writes the prompts of a new video of a picture, part by part. Each step has something to fall back
 * on, so a video is made whatever fails: without a plan the parts are written one after the other
 * like extensions of a video; a part whose prompt cannot be written takes its entry of the plan, and
 * without one the picture's caption, which at least says what is in the frame. onPart: which part is
 * being written.
 */
async function videoPlanFor(
  chat: Chat,
  swipe: Swipe,
  image: SceneImage,
  settings: Settings,
  parts: number,
  signal?: AbortSignal,
  onPart?: (part: number) => void,
  /** A line said in the video: in its first part. */
  line?: SpokenLine,
  /**
   * For a video in one part. direct false: it is not directed (a video with an end picture, which
   * says by itself where things go). shots: one take or cuts, in place of the director's choice.
   * tags: the tags the video goes by, for every part. last: the caption of the end picture the video
   * is given.
   */
  how: { direct?: boolean; shots?: VideoShots; camera?: string; tags?: string[]; last?: string; /** The workflow that makes the video when it is not the profile's own (videoPromptFor). */ runs?: string } = {}
): Promise<VideoPlan> {
  if (parts <= 1) {
    const direction = how.direct === false ? undefined : await videoDirectionOf(chat, swipe, image, settings, signal, how.shots, undefined, how.camera, how.runs)
    const one = await videoPromptFor(chat, swipe, image, settings, undefined, signal, undefined, line, direction, how.tags, how.last, how.runs).catch((e) => {
      if (signal?.aborted) throw e
      return plainPrompt(image.prompt)
    })
    return { prompts: [one.prompt], written: [one], direction }
  }
  const beats = await videoBeatsFor(chat, swipe, image, settings, parts, signal).catch(() => undefined)
  const written: WrittenPrompt[] = []
  for (let i = 0; i < parts; i++) {
    if (signal?.aborted) throw new Error('Cancelled')
    onPart?.(i + 1)
    // a later part is told the parts before it as they were said after their opening: what moved, and the words
    written.push(
      await videoPromptFor(chat, swipe, image, settings, written.length ? written.map((w) => w.told) : undefined, signal, beats && { index: i + 1, beats }, i ? undefined : line, undefined, how.tags, undefined, how.runs).catch((e) => {
        if (signal?.aborted) throw e
        return plainPrompt(beats?.[i] ?? image.prompt)
      })
    )
  }
  return { beats, prompts: written.map((w) => w.prompt), written }
}

/** How each prompt of a video was put together, in order (SceneVideo.pieces), and the blocks any of them had no text for (SceneVideo.unguided). */
function piecesOf(written: WrittenPrompt[]): Pick<SceneVideo, 'pieces' | 'unguided'> {
  const unguided = [...new Set(written.flatMap((w) => w.unguided ?? []))]
  return { ...(written.some((w) => w.pieces) ? { pieces: written.map((w) => w.pieces ?? null) } : {}), ...(unguided.length ? { unguided } : {}) }
}

/**
 * The video job of a picture with the settings in effect now; the prompt is written separately.
 * end: the video is given an end picture, so the profile's endWorkflow runs. size: the frame size of
 * the video being extended, which the next part has to keep. Every part after the first is made by
 * the profile's extension workflow when it has one. workflow, extendWorkflow: others in their place
 * (the lab trying one); a workflow tried in place of the adopted one also makes the later parts, from
 * the last frame, unless an extension workflow is named with it.
 */
function videoJobOf(settings: Settings, swipe: Swipe, image: SceneImage, o: { workflow?: string; extendWorkflow?: string; end?: boolean; size?: [number, number] } = {}): videos.VideoJob {
  const alternate = videoAlternateOf(swipe, image)
  const p = videoProfileOf(settings, alternate)
  const [width, height] = o.size ?? videos.videoSize(p, image.width, image.height)
  return {
    workflow: o.workflow || (o.end ? p.endWorkflow : p.workflow),
    prompt: '',
    negative: videoNegative(settings, p, alternate),
    seed: randomSeed(),
    width,
    height,
    frames: videos.videoFrameCount(p),
    fps: p.fps,
    timeoutMinutes: p.timeoutMinutes,
    interpolation: videos.interpolationOf(p),
    extend: o.end ? undefined : o.extendWorkflow ? { workflow: o.extendWorkflow, context: p.extendContext, overlap: p.extendOverlap } : o.workflow ? undefined : videos.extensionOf(p)
  }
}

/**
 * What writing the prompts of a video is, for the times kept of it (timing.ts): so many parts, new or
 * a further one, and whether a sound prompt is written with them. count 0: the sound prompt alone
 * (new sound for a video that exists).
 */
const videoPromptKey = (count: number, extend: boolean, sound = false): string => `llm:video-prompt:${extend ? 'extend' : count}${sound ? ':sound' : ''}`
const videoPromptSeconds = (count: number, extend: boolean, sound = false): number => timing.expected(videoPromptKey(count, extend, sound), 10 * (count + (sound ? 1 : 0)))

// ---------- the sound of a video ----------

const NO_SOUND_WORKFLOW = 'No sound workflow is set for videos yet. The lab adopts one when it has settled on a sound model; Settings → Voice & sound shows which one is in use.'

/**
 * The sound job of a video with the settings in effect now, or nothing when it gets no sound; the
 * prompt is written separately. A new video gets sound when a sound workflow is set and sound is on
 * for every video; a longer version of a video also when the video has sound, so that extending it
 * does not take the sound away; 'asked': the owner asked for sound on this video. workflow: another
 * in place of the one that is set (the lab trying one).
 */
function videoSoundOf(settings: Settings, why: 'new' | 'extend' | 'asked', before?: SceneVideo, workflow?: string): sounds.SoundJob | undefined {
  const s = sounds.cleanSoundSettings(settings.sound).video
  const name = workflow || s.workflow
  if (!name) return undefined
  if (why !== 'asked' && !workflow && !s.auto && !(why === 'extend' && before?.sound)) return undefined
  // sound that nobody asked for on this video is for a video that has none: one whose workflow saved it with sound keeps that
  return { workflow: name, prompt: '', negative: s.negative, seed: randomSeed(), timeoutMinutes: s.timeoutMinutes, ifSilent: why !== 'asked' && !workflow ? true : undefined }
}

/**
 * The sound prompt for a video: written by the image-prompt model from what the video shows (the
 * picture's caption, the motion prompts of its parts) and the reply it belongs to, by the
 * sound.rules wording. seconds: the length of the whole video.
 */
async function soundPromptFor(swipe: Swipe, image: SceneImage, settings: Settings, motions: string[], seconds: number, signal?: AbortSignal): Promise<string> {
  const model = settings.openrouter.imagePromptModel?.trim() || settings.openrouter.directorModel
  const scene = swipe.sceneAfter
  const text = cleanAssist(
    await calls.step('sound', () => or.complete({
      model, thinking: thinkingFor(settings, 'caption'),
      messages: soundPromptMessages({ settings, caption: image.prompt, moment: swipe.content, place: [scene?.location, scene?.time].filter(Boolean).join(', '), motions, seconds }),
      temperature: 0.4,
      maxTokens: 400,
      signal
    }))
  )
  if (!text) throw new Error(`${model} returned no sound prompt.`)
  used(model)
  return text
}

/** What a sound prompt falls back on when it cannot be written: what moves says most about what is heard. */
const soundFallback = (image: SceneImage, motions: string[]): string => motions.filter(Boolean).join(' ') || image.prompt

/**
 * A reply sent with a video shows one bar for its picture and its video. This is the part of the bar
 * that is the picture's: what the picture is expected to take, of that and what the video is expected
 * to take (its prompts, its parts, the join), each as it went the last time. Nothing when no video
 * can follow.
 */
function pictureShare(all: Settings, swipe: Swipe, img: SceneImage): number | undefined {
  try {
    const settings: Settings = { ...all, video: videos.videoSettingsFor(all.video, swipe.videoQuality === 'high' ? 'high' : undefined, swipe.videoParts) }
    // a video from a first picture to a last one is made by the end workflow, in one part
    const end = !!swipe.guide?.firstLast
    const job = videoJobOf(settings, swipe, img, { end })
    if (!job.workflow) return undefined
    job.sound = videoSoundOf(settings, 'new')
    const count = videoPartsOf(settings, end)
    const video = videoPromptSeconds(count, false, !!job.sound) + videos.expectedSeconds(job, count)
    const picture = timing.expected(comfy.imageKey(settings, { references: img.mode === 'i2i' ? ['reference'] : undefined, unet: img.unet, width: img.width, height: img.height }), 20)
    return picture / (picture + video)
  } catch {
    return undefined
  }
}

/** What a video that is being made is doing, in the words of the notification that stays while it is (notify.doing). */
function videoDoing(v: SceneVideo): string {
  if (v.status === 'queued')
    return v.resounding
      ? 'Writing what the video is to sound like'
      : v.extending
        ? 'Extending the video'
        : v.prompt
          ? 'The video is waiting for ComfyUI'
          : v.making
            ? `Writing the video prompts: part ${v.making.part} of ${v.making.of}`
            : 'Writing the video prompt'
  if (v.interpolating) return 'Drawing the frames in between'
  if (v.joining) return 'Joining the parts of the video'
  if (v.sounding) return 'Making the sound of the video'
  if (v.making) return `Making the video: part ${v.making.part} of ${v.making.of}`
  return v.extending ? 'Extending the video' : 'Making the video'
}

// ---------- a line said in a video ----------

/** About how many characters of speech fit into a second. The readers in use speak 13 to 16; a video model that makes the voice itself sounded rushed at 11 (2026-12-05), so the line is picked a little short. */
const SPEECH_RATE = 12

/**
 * The line of a reply that is said in a video of so many seconds: the character's own words (what
 * stands in quotes), as the run of sentences one after the other that fills the length best (the
 * earliest of those that fill it equally). The first sentence that fits is not it: "You're late,"
 * before a longer sentence left four of five seconds silent (2026-12-05). When no sentence fits: the
 * first one, up to its last pause inside the length. Undefined when nothing is said in the reply. Which words a video should have is decided by rule here; whoever
 * knows better gives the line (video:make and the lab's chat_video: line).
 */
/** Said with a video of a reply that has a line, made by a workflow that takes none: its model was never given the words, though it may make sound of its own. */
export const lineLeftOut = (workflow: string): string =>
  `The reply has a spoken line, and the video workflow "${workflow}" takes none (no {{speech}} for its sound, no {{speechText}} for its words): its model was not given the words, so the line is not said as written.`

export function speechLineOf(content: string, seconds: number): string | undefined {
  const quotes = [...content.replace(/\r/g, '').matchAll(/["“]([^"”]+)["”]/g)].map((m) => m[1].replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim()).filter((q) => /\p{L}/u.test(q))
  if (!quotes.length) return undefined
  const room = Math.max(24, Math.round((seconds - 0.4) * SPEECH_RATE))
  const sentences = quotes
    .flatMap((q) => q.match(/[^.!?…]+[.!?…]*/g) ?? [q])
    .map((s) => s.trim())
    .filter((s) => /\p{L}/u.test(s))
  // a quote that breaks off for "she says" ends on a comma: spoken by itself, it ends there
  const closed = (line: string): string => line.replace(/[,;:—-]+$/, '').trim()
  let best = ''
  for (let start = 0; start < sentences.length; start++) {
    if (sentences[start].length > room) continue
    let line = sentences[start]
    for (const next of sentences.slice(start + 1)) {
      if (line.length + 1 + next.length > room) break
      line += ' ' + next
    }
    if (line.length > best.length) best = line
  }
  if (best) return closed(best)
  const head = sentences[0].slice(0, room)
  const pause = Math.max(head.lastIndexOf(','), head.lastIndexOf(';'), head.lastIndexOf('—'), head.lastIndexOf(' - '))
  return closed(head.slice(0, pause > 12 ? pause : Math.max(head.lastIndexOf(' '), 12)))
}

/**
 * The line of a video, spoken: by whoever reads the character's replies aloud, or, with voice, by
 * that ElevenLabs voice of the owner's account (an id or a name): for a card that has no voice, and
 * for trying a workflow on a chat whose character has none.
 */
async function spokenLine(settings: Settings, char: Character, line: string, voice?: string): Promise<comfy.AudioFile> {
  if (!voice?.trim()) return (await speakerFor(settings, char, line)).speak()
  return { data: await eleven.synthesize(line, await eleven.voiceNamed(voice), settings.eleven.modelId), ext: 'mp3' }
}

/** Letters and digits only, lower case: what two texts are compared by when quotes, dashes and spacing may differ. */
const bare = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/**
 * The line said in a video of a reply, picked by the director model (the video.line wording): which
 * of several things said is the one for the video is a judgment of the story. What it answers is
 * used only when it is the character's own words from the reply (every word of it, in order, inside
 * what stands in quotes) and fits the clip; otherwise, and when the call fails, the rule of thumb
 * (speechLineOf) picks. Undefined when nothing is said in the reply: then no model is asked.
 *
 * The director may answer with several pieces from different places of the reply, each with the
 * point of the action at which it is said (cues): a reply often says more than a video holds, and
 * the words that matter are not always next to each other. Each piece is checked by itself, and the
 * pieces are kept in their order for as long as they fit together. The line is the pieces one after
 * the other; the cues are for the writer of the motion prompt, who places each.
 */
async function speechLineFor(swipe: Swipe, image: SceneImage, settings: Settings, seconds: number, signal?: AbortSignal, tags?: string[]): Promise<{ text: string; cues?: SpokenCue[] } | undefined> {
  const fallback = speechLineOf(swipe.content, seconds)
  if (!fallback) return undefined
  const room = Math.max(24, Math.round((seconds - 0.4) * SPEECH_RATE))
  try {
    const model = settings.openrouter.directorModel
    // what happens in the video, where the turn's director already said (sent with video): the pieces are placed on it
    const directed = swipe.director?.image
    const motion = directed?.opening ? directed.motion || directed.beats?.join(' ') : undefined
    const picked = parseVideoLine(
      await calls.step('videoLine', async () => or.complete({
        model, thinking: thinkingFor(settings, 'director'),
        messages: videoLineMessages({ settings, caption: image.prompt, moment: swipe.content, seconds, room, motion, tags }),
        temperature: 0.2,
        maxTokens: 500,
        signal,
        responseFormat: (await or.supportsStructured(model)) ? { type: 'json_schema', json_schema: { name: 'video_line', strict: true, schema: VIDEO_LINE_SCHEMA } } : undefined
      }))
    )
    const said = [...swipe.content.replace(/\r/g, '').matchAll(/["“]([^"”]+)["”]/g)].map((m) => bare(m[1])).join(' ')
    const cues: SpokenCue[] = []
    let length = 0
    for (const cue of picked) {
      const say = cue.say.replace(/\s+/g, ' ').replace(/^["“]|["”]$/g, '').replace(/[,;:—-]+$/, '').trim()
      // words that are not the character's own in the reply end the pick: what came before them stands
      if (!bare(say) || !said.includes(bare(say))) break
      // a little over the length is let through: the count is a guess at how fast the line is spoken
      if (length + say.length + (cues.length ? 1 : 0) > room * 1.2) break
      length += say.length + (cues.length ? 1 : 0)
      cues.push({ say, when: cue.when.replace(/\s+/g, ' ').slice(0, 160) })
    }
    // one after the other as one line: a piece that was a clause ends as a sentence does
    if (cues.length) return { text: cues.map((c, i) => (i < cues.length - 1 && !/[.!?…]$/.test(c.say) ? `${c.say}.` : c.say)).join(' '), cues }
  } catch (e) {
    if (signal?.aborted) throw e
  }
  return { text: fallback }
}

/** The clip length a line has to fit: the seconds of the profile this picture's video is made with. */
const speechSeconds = (settings: Settings, swipe: Swipe, image: SceneImage): number => videoProfileOf(settings, videoAlternateOf(swipe, image)).seconds

const NO_VIDEO_WORKFLOW = 'No video workflow is set yet. The lab adopts one when it has settled on a video model; Settings → Video shows which one is in use.'
const NO_HIGH_QUALITY = 'High quality is switched off: its length in Settings → Video ("High quality") is 1, that of a standard video. Set it to 2 for a video twice as long.'
const NO_END_WORKFLOW = 'No workflow is set for videos that end on a picture (Settings → Video, "With an end picture"). The lab adopts one that takes a last frame.'
/**
 * Why a video cannot end on its picture: for a video of an alternate made by that alternate's video
 * model (its profile), that model has no workflow of its own for it, and the video model's is not used in its
 * place (one video is made by one model: stylemodels.videoInForce); else NO_END_WORKFLOW.
 */
function noEndWorkflow(settings: Settings, swipe: Swipe, image: SceneImage, notApplied?: string[]): string {
  const alternate = videoAlternateOf(swipe, image)
  if (!alternate || profileName(settings, alternate) !== alternate) return NO_END_WORKFLOW
  const why = notApplied?.find((x) => x.includes('end on a picture'))
  return `This is a video of the alternate "${alternate}", made by that alternate's own video model, and that model has no workflow of its own for videos that end on a picture, so this video cannot end on one. The video model's workflow is not used in its place: one video is made by one model.${why ? ` ${why}` : ''} Make it without an end picture, or give that alternate's video model such a workflow (the lab: set_video or pack_use with slot "${alternate}").`
}

/**
 * Starts a video of a message variant's picture and returns once it is queued: a video takes minutes,
 * so what happens next (progress, preview frames, the video, a failure) reaches the browser as events.
 *
 * - plain: a new video; it replaces the one the picture had, which stays until the new one is finished.
 *   It is as long as Settings say: one part of the model's clip length, or several (settings.video.parts),
 *   each with its own prompt and each continued from the last frame of the part before it.
 * - endSwipeId: the video is to end on that variant's picture (the profile's endWorkflow). One part.
 * - extend: the video the picture has is made longer. The workflow runs from its last frame, and the
 *   new part is joined on; until then the video stays as it is.
 * - sound: the video the picture has is given new sound (the sound workflow of Settings → Voice &
 *   sound). Nothing is sampled: the sound is made to the video, and the video is put together again
 *   from its parts with the sound under it; until then, and if it fails, the video stays as it is.
 *
 * A new video and a longer one get sound by themselves when sound is on for every video
 * (videoSoundOf): it is made once the pictures are finished, for the whole video.
 */
export async function makeVideo(
  chatId: string,
  swipeId: string,
  /**
   * line: the words said in the video, for a workflow that is handed a spoken line, in place of the
   * line the app picks ('' = nothing is said). voice: an ElevenLabs voice (id or name) to speak it
   * with, in place of whoever reads this character's replies.
   */
  opts: { endSwipeId?: string; extend?: boolean; sound?: boolean; quality?: string; barStart?: number; line?: string; voice?: string; parts?: number } = {}
): Promise<void> {
  if (!styled(chatId)) return inStyleOf(chatId, (c) => findSwipe(c, swipeId), () => makeVideo(chatId, swipeId, opts))
  const { chat, char } = await load(chatId)
  const swipe = findSwipe(chat, swipeId)
  const image = swipe?.image
  if (!swipe || !image?.file || image.status !== 'done') throw new Error('There is no finished picture here to make a video from.')
  const before = finishedVideo(image.video)
  const extend = opts?.extend === true
  const resound = !extend && opts?.sound === true
  // both work on the video there is
  const onward = extend || resound
  if (onward && !before?.file) throw new Error(extend ? 'There is no finished video here to extend.' : 'There is no finished video here to give sound to.')
  // a longer version is made the way the video was made; a new video the way it is asked for
  const quality: VideoQuality | undefined = (onward ? before?.quality : opts?.quality) === 'high' ? 'high' : undefined
  const all = storySettings(await getSettings(), char)
  // (a video made in high quality before that was switched off is still made longer: by parts of the standard length)
  if (quality === 'high' && !onward && highLengthOf(all.video) <= 1) throw new Error(NO_HIGH_QUALITY)
  // for a high quality video the profiles are so many times as long, for everything below;
  // a new video asked for at a length of its own (parts) is that long, whatever Settings say, in one render or in parts
  // as Settings say (split); a part added to a video there is is one clip long
  // an alternate's profile is that alternate's video model, of any checkpoint; its workflows for an end picture or for continuing of another model are not used (one video, one model); a video goes on with the profile that made it
  const inForce = await stylemodels.videoInForce(videos.cleanVideoSettings(all.video), { continuing: onward ? before?.workflow : undefined, end: !onward && !!opts?.endSwipeId })
  const length = onward ? 1 : partsAsked(opts?.parts)
  const standing: Settings = { ...all, video: videos.videoSettingsFor(inForce.video, quality, length) }
  const times = videos.clipTimes(inForce.video, quality, length)

  // the picture it ends on: another variant's or a later turn's, or (the variant's own id) the last picture of this first-and-last turn
  const ownEnd = !onward && !!opts?.endSwipeId && String(opts.endSwipeId) === swipeId
  const endImage = ownEnd ? swipe.endImage : !onward && opts?.endSwipeId ? findSwipe(chat, String(opts.endSwipeId))?.image : undefined
  if (!onward && opts?.endSwipeId && (!endImage?.file || endImage.status !== 'done' || endImage === image))
    throw new Error(ownEnd ? 'The last picture of this turn is not there, so a video cannot end on it.' : 'That picture cannot be the end of the video. Pick another finished picture of this chat.')
  const lastPicture = endImage?.file ? await readFile(join(chatDir(chat.id), endImage.file)) : undefined

  // Which workflow makes it. A new video: the one a ruleset open for the turn names (videoUseFor), else the
  // profile's own; a video that ends on a picture is the end workflow's whatever the tags say. A longer version
  // of a video, and new sound for one, go by the workflow the video was made with. A ruleset's workflow then
  // stands where the profile's does, for everything below.
  const chosen = onward || lastPicture ? undefined : await calls.turn(swipe, () => videoUseFor(chat, swipe, image, standing, quality, times))
  const variant = onward ? asVariant(rulesets.videoUseOf(before?.workflow), times) : chosen?.variant
  const settings = withVariant(standing, swipe, image, variant)
  // what would have swapped in another checkpoint, in words for the video's note: the alternate's profile (for a video of it), a ruleset's workflow
  const forAlternate = videoAlternateOf(swipe, image)
  const notApplied = [...(forAlternate ? (inForce.notApplied[forAlternate] ?? []) : []), ...(chosen?.notApplied ?? [])]

  const job = videoJobOf(settings, swipe, image, { end: !!lastPicture, size: onward && before ? [before.width, before.height] : undefined })
  job.sound = videoSoundOf(settings, resound ? 'asked' : extend ? 'extend' : 'new', before)
  let speaks: ReturnType<typeof videos.speechUse>
  if (resound) {
    // nothing is sampled, so no video workflow is needed: only the one that makes the sound
    if (!job.sound) throw new Error(NO_SOUND_WORKFLOW)
    await sounds.loadSoundWorkflow(job.sound.workflow, 'video')
  } else {
    if (!job.workflow) throw new Error(lastPicture ? noEndWorkflow(settings, swipe, image, notApplied) : NO_VIDEO_WORKFLOW)
    speaks = videos.speechUse((await videos.loadVideoWorkflow(job.workflow)).graph) // a missing workflow is said now, not after the prompt is written
    if (job.extend) await videos.loadVideoWorkflow(job.extend.workflow) // the one that makes the later parts, likewise
    // and a clip longer than its model makes on this PC (a high quality video on a model that cannot hold it)
    await videos.checkLength(job)
  }
  if (job.interpolation) await videos.checkInterpolation(settings, job.interpolation.model) // and so is a missing interpolation model
  // A workflow that is handed a spoken line: the line is picked now and spoken before the pictures are made (in run,
  // with the prompts; not spoken for a workflow that takes only its words). It is then the sound of the video: no
  // sound is made to the pictures on top of it.
  // (Whether there is one is known now, by rule; which words it is, the director says in run, before the prompts.)
  const lineGiven = typeof opts.line === 'string'
  let line = !onward && speaks ? (lineGiven ? opts.line!.trim() : speechLineOf(swipe.content, speechSeconds(settings, swipe, image))) || undefined : undefined
  if (line) job.sound = undefined
  // a line the video would have, made by a workflow that takes none: said with the video when it has sound (lineLeftOut)
  const unsaid = !onward && !speaks ? (lineGiven ? opts.line!.trim() : speechLineOf(swipe.content, speechSeconds(settings, swipe, image))) || undefined : undefined
  const picture = await readFile(join(chatDir(chat.id), image.file))
  // the originals of every part so far: the longer video is joined from them, not from the last join
  const parts = onward && before ? partsOf(before) : []
  const partFiles = await Promise.all(parts.map(async (p) => ({ data: await readFile(join(chatDir(chat.id), p.file)), ext: p.file.split('.').pop()!.toLowerCase() })))
  // a new video is as long as Settings say; an extension adds one part; new sound adds none
  const count = resound ? 0 : extend ? 1 : videoPartsOf(settings, !!lastPicture)

  const vid: SceneVideo =
    onward && before
      ? {
          ...before,
          id: uid(),
          status: 'queued',
          progress: undefined,
          barStart: undefined,
          error: undefined,
          extending: extend || undefined,
          resounding: resound || undefined,
          interpolating: undefined,
          joining: undefined,
          sounding: undefined,
          making: undefined
        }
      : {
          id: uid(),
          quality: quality === 'high' ? 'high' : undefined,
          workflow: job.workflow,
          prompt: '',
          negative: job.negative,
          seed: job.seed,
          width: job.width,
          height: job.height,
          frames: job.frames,
          fps: job.fps,
          endImage: endImage?.id,
          making: count > 1 ? { part: 1, of: count } : undefined,
          // the video of a reply sent with one: its bar goes on from where the picture's part of it ended
          barStart: typeof opts.barStart === 'number' && opts.barStart > 0 && opts.barStart < 1 ? opts.barStart : undefined,
          status: 'queued',
          createdAt: Date.now()
        }
  if (before) {
    before.error = undefined
    replacedVideos.set(vid, before)
  }
  image.video = vid
  emit(chat)
  // one video render per variant
  videoRenders.get(swipeId)?.ctl.abort()
  const ctl = new AbortController()
  videoRenders.set(swipeId, { chatId: chat.id, ctl })

  // still the video this picture is waiting for? (not replaced by a newer one, picture not rendered again, message not deleted)
  const current = (): boolean => findSwipe(chat, swipeId)?.image === image && image.video === vid
  const run = async (): Promise<void> => {
    let lastEmit = 0
    // how it ended, for whoever is told of it: nothing said = given up (cancelled, or replaced by a newer one)
    let outcome: 'made' | 'failed' | undefined
    try {
      const onPart = (part: number): void => {
        if (!vid.making || vid.making.part === part) return
        vid.making = { part, of: count }
        if (current()) emit(chat)
      }
      // One bar over all of it: writing the prompts, then the video (its parts, the join), each with the
      // share that its time was of the whole the last time. It goes out as a small event of its own.
      const bar = timing.meter(
        (p) => {
          vid.progress = p
          if (current()) notify.doing(chat, swipeId, videoDoing(vid), p)
          if (current() && Date.now() - lastEmit > 400) {
            lastEmit = Date.now()
            broadcast('video:progress', { chatId: chat.id, swipeId, videoId: vid.id, progress: p } satisfies VideoProgressEvent)
          }
        },
        [videoPromptSeconds(count, extend, !!job.sound), resound ? videos.expectedSoundSeconds(job, parts.length) : videos.expectedSeconds(job, count, parts.length)]
      )
      const sampling = bar.stage(1)
      let soundPrompt = ''
      let speech: videos.VideoRun['speech']
      let unspoken = ''
      // without a written prompt the model still has the picture, and the caption says what is in it
      // the calls that word it are kept with the turn (calls.ts): of a new video in place of the old one's, of a longer one beside them
      const writtenPrompts = await bar.timed(0, videoPromptKey(count, extend, !!job.sound), () => calls.turn(swipe, async (): Promise<WrittenPrompt[]> => {
        calls.begin(...(onward ? (['sound'] as const) : (['videoLine', 'videoDirection', 'videoBeats', 'videoOpening', 'videoPrompt', 'sound'] as const)))
        // the tags the video goes by: the ones kept with the turn, or what is found for it now, which is then kept
        const kind = resound ? undefined : await turnTagsFor(chat, swipe, image, settings, ctl.signal)
        if (kind?.judged && !swipe.tags) swipe.tags = kind.tags
        const tags = kind?.tags
        let cues: SpokenCue[] | undefined
        if (line && !lineGiven) {
          const picked = await speechLineFor(swipe, image, settings, speechSeconds(settings, swipe, image), ctl.signal, tags)
          line = picked?.text ?? line
          cues = picked?.cues
        }
        const written: WrittenPrompt[] = resound
          ? []
          : extend
            ? [
                await videoPromptFor(chat, swipe, image, settings, parts.map((p, i) => toldOf(p.prompt, before?.pieces?.[i])), ctl.signal, undefined, undefined, undefined, tags).catch((e) => {
                  if (ctl.signal.aborted) throw e
                  return plainPrompt(image.prompt)
                })
              ]
            : (await videoPlanFor(chat, swipe, image, settings, count, ctl.signal, onPart, line ? spokenLineOf(char, line, speaks === 'text', cues) : undefined, { direct: !lastPicture, tags, last: endImage?.prompt })).written
        if (line && speaks === 'text') speech = { text: line }
        else if (line) {
          // a line that cannot be spoken (no voice on the card, the reader fails) costs the line and not the video
          try {
            speech = { text: line, audio: await spokenLine(settings, char, line, opts.voice) }
          } catch (e) {
            if (ctl.signal.aborted) throw e
            unspoken = `The line was left out (${errText(e)}).`
          }
        }
        if (job.sound) {
          // the sound is for the whole video: the parts it has and the ones it is getting
          const motions = [...parts.map((p) => p.prompt), ...written.map((w) => w.prompt)]
          const seconds = (onward && before && before.fps > 0 ? before.frames / before.fps : 0) + (written.length * (job.frames - 1)) / job.fps
          soundPrompt = await soundPromptFor(swipe, image, settings, motions, seconds, ctl.signal).catch(() => soundFallback(image, motions))
        }
        return written
      }))
      const prompts = writtenPrompts.map((w) => w.prompt)
      // how each prompt was put together: a new video's, or a longer one's after those of the parts it has
      if (!resound) {
        const now = piecesOf(writtenPrompts)
        const had = extend && before ? (before.pieces ?? []).slice(0, Math.max(1, parts.length)) : []
        while (extend && had.length < Math.max(1, parts.length)) had.push(null)
        const all = [...had, ...writtenPrompts.map((w) => w.pieces ?? null)]
        vid.pieces = all.some(Boolean) ? all : undefined
        const unguided = [...new Set([...(extend ? (before?.unguided ?? []) : []), ...(now.unguided ?? [])])]
        vid.unguided = unguided.length ? unguided : undefined
      }
      const prompt = prompts[0] ?? ''
      // each part is sampled from its own seed: the same one would repeat the first part's noise on a frame it was not made for
      const more: videos.PartPlan[] = prompts.slice(1).map((p) => ({ prompt: p, seed: randomSeed() }))
      if (ctl.signal.aborted) throw new Error('Cancelled')
      if (!onward) vid.prompt = prompt
      if (vid.making) vid.making = { part: 1, of: count }
      if (current()) emit(chat)
      const how: videos.VideoRun & { onPart: (part: number, of: number) => void } = {
        // a part goes to ComfyUI: said at once, since a workflow need not report progress of its own
        onPart: (part, of) => {
          if (of <= 1) return
          vid.status = 'running'
          vid.making = { part, of }
          if (current()) emit(chat)
        },
        // first called when ComfyUI takes the video from its queue
        onProgress: (p, info) => {
          if (vid.status !== 'running') {
            vid.status = 'running'
            if (current()) emit(chat)
          }
          sampling(p, info)
        },
        onPreview: (dataUrl) => current() && broadcast('video:preview', { chatId: chat.id, swipeId, videoId: vid.id, dataUrl } satisfies VideoPreviewEvent),
        onJoining: () => {
          vid.joining = true
          if (current()) emit(chat)
        },
        onInterpolating: () => {
          vid.interpolating = true
          if (current()) emit(chat)
        },
        onSounding: () => {
          vid.sounding = true
          if (current()) emit(chat)
        },
        signal: ctl.signal,
        lastPicture,
        speech
      }
      const asked: videos.VideoJob = { ...job, prompt, sound: job.sound && { ...job.sound, prompt: soundPrompt } }
      const skipsSoFar = parts.map((p) => p.skip ?? 1)
      const made = resound
        ? await videos.resoundVideo(settings, asked, partFiles, how, skipsSoFar)
        : extend
          ? await videos.extendVideo(settings, asked, partFiles, how, skipsSoFar)
          : await videos.makeVideo(settings, asked, picture, how, more)
      const saved = made.whole
      if (!current()) return
      await mkdir(join(chatDir(chat.id), 'videos'), { recursive: true })
      const rel = `videos/${vid.id}.${saved.ext}`
      await writeFile(join(chatDir(chat.id), rel), saved.data)
      // what the workflow saved is kept beside a video that is not that file (joined, interpolated): a longer one is made from it
      if (made.parts?.length) {
        const plans: videos.PartPlan[] = [{ prompt, seed: job.seed }, ...more]
        const fresh: VideoPart[] = []
        for (const [i, part] of made.parts.entries()) {
          const partRel = `videos/${vid.id}-part${made.parts.length > 1 ? i + 1 : ''}.${part.ext}`
          await writeFile(join(chatDir(chat.id), partRel), part.data)
          // how many of its first frames repeat the part before: kept with the part, for every later join (1 is what a part has that says nothing)
          const skip = made.skips?.[i]
          const first = !parts.length && i === 0
          fresh.push({ file: partRel, ...plans[i], ...(first || skip === undefined || skip === 1 ? {} : { skip }) })
        }
        vid.parts = [...parts, ...fresh]
      } else if (resound) {
        // the video with its new sound is put together from the parts; a video that was its own only part has that file as its part from now on
        vid.parts = parts
      }
      // what is in the file: interpolation makes more frames of it than were sampled, at a higher rate
      const real = videos.probeMp4(saved.data)
      vid.frames = real?.frames ?? (resound && before ? before.frames : extend && before ? before.frames + job.frames - 1 : (job.frames - 1) * prompts.length + 1)
      vid.making = undefined
      vid.fps = real?.fps ?? vid.fps
      vid.interpolated = made.interpolated
      // what it was asked to sound like, when it has the app's sound (a video whose own workflow gave it sound records none)
      vid.sound = made.sounded && asked.sound ? { workflow: asked.sound.workflow, prompt: asked.sound.prompt, seed: asked.sound.seed } : undefined
      // the line said in it; new sound for a video takes the place of the line it had
      if (!onward) vid.speech = speech ? { text: speech.text } : undefined
      else if (resound) vid.speech = undefined
      vid.error = [...notApplied, made.note, unspoken, unsaid && (real?.sound || made.sounded) ? lineLeftOut(job.workflow) : ''].filter(Boolean).join(' ') || undefined
      vid.file = rel
      vid.status = 'done'
      vid.progress = 1
      vid.barStart = undefined
      vid.extending = undefined
      vid.resounding = undefined
      vid.interpolating = undefined
      vid.joining = undefined
      vid.sounding = undefined
      // its tag for the screen: a longer or re-sounded version is another file, and is rated as that
      tagVideo(chat, image, vid, saved, videoAlternateOf(swipe, image), swipe)
      // of the video before, whatever the new one does not use
      await removeVideoFiles(chat.id, before, vid)
      outcome = 'made'
    } catch (e) {
      if (!current()) return
      if (!ctl.signal.aborted) outcome = 'failed'
      // cancelled: back to how it was. Failed: the video that was there stays, with a line saying so.
      if (ctl.signal.aborted) image.video = before
      else if (before?.file) {
        before.error = `${extend ? 'Extending it' : resound ? 'New sound for it' : 'A new version'} failed: ${errText(e)}`
        image.video = before
      } else {
        vid.status = 'error'
        vid.error = errText(e)
        vid.interpolating = undefined
        vid.joining = undefined
        vid.sounding = undefined
        vid.making = undefined
      }
    } finally {
      if (videoRenders.get(swipeId)?.ctl === ctl) videoRenders.delete(swipeId)
      notify.ended(chat, swipeId, { cancelled: !outcome, failed: outcome === 'failed' ? 'video' : undefined })
    }
    await persist(chat)
  }
  notify.began(swipeId, 'video')
  notify.doing(chat, swipeId, videoDoing(vid))
  void run().catch(() => undefined)
}

/**
 * Sent with video: once the reply's picture is there, its video starts by itself. A video that cannot
 * be started (no workflow for it) is said on the picture, where a failed video is.
 */
async function videoAfterPicture(chat: Chat, swipeId: string): Promise<void> {
  const swipe = findSwipe(chat, swipeId)
  const image = swipe?.image
  // no picture (failed, cancelled, rendered again meanwhile), or a video was asked for by hand already
  if (!swipe || !image?.file || image.status !== 'done' || image.video) return
  // a video from a first picture to a last one ends on the turn's own last picture
  const firstLast = !!swipe.guide?.firstLast
  const end = firstLast ? swipe.endImage : undefined
  // one bar for all of it: the video's goes on from where the pictures' part of it ended
  const barStart = (end ?? image).barShare
  image.barShare = undefined
  if (end) end.barShare = end.barStart = undefined
  try {
    if (firstLast && (!end?.file || end.status !== 'done'))
      throw new Error(`The video was to end on a last picture, and that picture ${end?.error ? `could not be made (${end.error})` : 'is not there'}. The camera on this picture makes a video without one.`)
    await makeVideo(chat.id, swipeId, { quality: swipe.videoQuality, barStart, endSwipeId: firstLast ? swipeId : undefined, parts: swipe.videoParts })
  } catch (e) {
    if (findSwipe(chat, swipeId)?.image !== image || image.video || (await getChat(chat.id)) !== chat) return
    image.video = { id: uid(), workflow: '', prompt: '', negative: '', seed: 0, width: image.width, height: image.height, frames: 0, fps: 0, status: 'error', error: errText(e), createdAt: Date.now() }
    await persist(chat)
  }
}

/** Takes a picture's video away (and stops the one being made). The picture stays. */
export async function deleteVideo(chatId: string, swipeId: string): Promise<void> {
  const { chat } = await load(chatId)
  const image = findSwipe(chat, swipeId)?.image
  const v = image?.video
  if (!image || !v) return
  const finished = finishedVideo(v)
  image.video = undefined
  cancelVideo(swipeId)
  await persist(chat)
  await removeVideoFiles(chat.id, finished)
}

// ---------- voice ----------

const audioJobs = new Map<string, Promise<string>>()

/** A character's voice as a voice workflow is given it: the recording read from the character folder. */
export async function voiceSourceOf(char: Character): Promise<sounds.VoiceSource> {
  const v = char.localVoice
  const sample = v?.sample ? { data: await readFile(join(charDir(char.id), v.sample)), ext: v.sample.split('.').pop()!.toLowerCase() } : undefined
  return { sample, sampleText: v?.sampleText, description: v?.description }
}

/**
 * Who reads a reply aloud, and the key of what they would say: a voice workflow on this PC when one
 * is set (Settings → Voice & sound), else ElevenLabs with the character's voice there. The key
 * tells whether sound that is kept is still the sound this would make.
 */
async function speakerFor(settings: Settings, char: Character, text: string): Promise<{ key: string; speak: () => Promise<comfy.AudioFile> }> {
  const local = sounds.cleanSoundSettings(settings.sound).voice
  if (local.workflow) {
    const wf = await sounds.loadSoundWorkflow(local.workflow, 'voice')
    return {
      key: sounds.voiceKey(text, wf, char.localVoice, local.chunk),
      speak: async () =>
        sounds.speak(settings, { workflow: wf.name, text, voice: await voiceSourceOf(char), seed: randomSeed(), chunk: local.chunk, timeoutMinutes: local.timeoutMinutes, who: char.name })
    }
  }
  const voice = char.voice
  if (!voice?.voiceId)
    throw new Error(`${char.name} has no ElevenLabs voice. Pick one in the character editor, or have a model on this PC read: the lab adopts a voice workflow for that (Settings → Voice & sound).`)
  const modelId = voice.modelId || settings.eleven.modelId
  return { key: eleven.audioKey(text, voice, modelId), speak: async () => ({ data: await eleven.synthesize(text, voice, modelId), ext: 'mp3' }) }
}

/**
 * Whether a reply of this character can be read aloud without being asked for: there is a voice for
 * whoever reads. Asked before a reply is voiced by itself, so that a character without a voice does
 * not get an error on every reply.
 */
async function canSpeak(settings: Settings, char: Character): Promise<boolean> {
  const local = sounds.cleanSoundSettings(settings.sound).voice
  if (!local.workflow) return !!char.voice?.voiceId
  const wf = await sounds.loadSoundWorkflow(local.workflow, 'voice').catch(() => undefined)
  return !!wf && !sounds.voiceLacks(wf.placeholders, { sample: char.localVoice?.sample, description: char.localVoice?.description })
}

/** Returns the chat-relative audio path for a message variant, generating and caching it if needed. */
export function ensureAudio(chatId: string, swipeId: string): Promise<string> {
  const running = audioJobs.get(swipeId)
  if (running) return running
  const job = (async () => {
    const { chat, char } = await load(chatId)
    const swipe = findSwipe(chat, swipeId)
    if (!swipe) throw new Error('Message not found')
    const settings = await getSettings()
    const text = eleven.speechText(swipe.content, settings.eleven.narration)
    if (!text) throw new Error('Nothing to speak')
    const speaker = await speakerFor(settings, char, text)
    const key = speaker.key
    if (swipe.audio?.key === key) return swipe.audio.file

    swipe.audioStatus = 'generating'
    swipe.audioError = undefined
    emit(chat)
    try {
      const spoken = await speaker.speak()
      const rel = `audio/${swipe.id}-${key}.${spoken.ext}`
      await mkdir(join(chatDir(chat.id), 'audio'), { recursive: true })
      await writeFile(join(chatDir(chat.id), rel), spoken.data)
      if (swipe.audio?.file && swipe.audio.file !== rel) await rm(join(chatDir(chat.id), swipe.audio.file), { force: true })
      swipe.audio = { file: rel, key }
      swipe.audioStatus = undefined
      await persist(chat)
      return rel
    } catch (e) {
      swipe.audioStatus = 'error'
      swipe.audioError = errText(e)
      await persist(chat)
      throw e
    }
  })()
  audioJobs.set(swipeId, job)
  job.finally(() => audioJobs.delete(swipeId)).catch(() => undefined)
  return job
}

// ---------- turns ----------

/**
 * The director's forward-looking notes from the reply before `index`: a hint for the writer. Only notes
 * written after their reply count; older ones steered that reply itself and would repeat it.
 */
function hintBefore(chat: Chat, index: number): DirectorOutput | undefined {
  for (let i = index - 1; i >= 0; i--) {
    const m = chat.messages[i]
    if (m.role !== 'assistant') continue
    const d = m.swipes[m.sel]?.director
    return d?.after ? d : undefined
  }
  return undefined
}

/**
 * What a turn runs:
 *   'all'    — the writer, then the director on what was written (scene, cast, picture)
 *   'text'   — the writer only: the variant keeps the direction, scene and picture it already has
 *   'direct' — the director only, on the text the variant already has (a retry after the director failed)
 */
type TurnMode = 'all' | 'text' | 'direct'

/**
 * One turn into a message variant: the writer first, then the director reads the finished reply and
 * brings the scene up to date and illustrates it; voice starts as soon as the text is there.
 */
/**
 * What the writer is asked for a turn: the reply at msgIndex, from the story up to it. A turn sent
 * with video (or new text for a variant that was directed for one) is written to be played as one,
 * at the length the director is told too: that of the quality it was sent with (a high quality video
 * is so many times as long as a standard one, and a reply written for the short one leaves the rest
 * of the long one empty). settings: those of the character's stories (storySettings).
 */
function writerRequest(chat: Chat, char: Character, settings: Settings, msgIndex: number, swipe: Swipe, scene: SceneState, signal?: AbortSignal): Parameters<typeof or.stream>[0] {
  const guide = swipe.guide
  const firstLast = turnKindOf(swipe) === 'video' && !!guide?.firstLast
  const length = videos.videoSettingsFor(settings.video, swipe.videoQuality, swipe.videoParts)
  const forVideo = swipe.withVideo || swipe.director?.image.opening ? { seconds: length.seconds * (firstLast ? 1 : length.parts) } : undefined
  return {
    model: settings.openrouter.writerModel,
    thinking: thinkingFor(settings, 'writer'),
    messages: writerMessages({
      char,
      settings,
      scene,
      turns: history(chat, msgIndex, settings.openrouter.historyMessages),
      hint: hintBefore(chat, msgIndex),
      video: forVideo,
      tags: chatTagsOf(chat, settings),
      guide,
      direction: chat.direction,
      plan: swipe.plan
    }),
    temperature: settings.openrouter.writerTemperature,
    maxTokens: settings.openrouter.writerMaxTokens,
    limitIsLength: true,
    signal
  }
}

/**
 * A reply planned before it is written, when the settings say so (openrouter.replyPlan: for turns sent
 * with a video, or for every turn): the director's model reads what the writer is given and writes a
 * few lines on what the reply has happen, and the writer is then given them (Swipe.plan). Not for a
 * reply the owner directed themselves: there the plan is theirs. A plan is an extra: when the call
 * fails or comes back empty the reply is written without one.
 */
/** Whether a reply is planned before it is written: by the setting, and never when the owner directed the reply themselves. */
export const replyIsPlanned = (when: ReplyPlan | undefined, swipe: Pick<Swipe, 'withVideo' | 'guide'>): boolean =>
  (when === 'all' || (when === 'video' && !!swipe.withVideo)) && !swipe.guide?.reply?.trim()

async function planReply(chat: Chat, char: Character, settings: Settings, msgIndex: number, swipe: Swipe, scene: SceneState, signal?: AbortSignal): Promise<void> {
  swipe.plan = undefined
  calls.begin('plan')
  if (!replyIsPlanned(settings.openrouter.replyPlan, swipe)) return
  const model = settings.openrouter.directorModel
  try {
    const given = writerRequest(chat, char, settings, msgIndex, swipe, scene).messages
    const text = await calls.step('plan', () =>
      or.complete({ model, thinking: thinkingFor(settings, 'director', model), messages: replyPlanMessages({ char, settings, given }), temperature: 0.4, maxTokens: 400, signal })
    )
    const plan = text
      .replace(/^```\w*\n?|```$/g, '')
      .trim()
      .slice(0, 1500)
    if (plan) swipe.plan = plan
  } catch (e) {
    if (signal?.aborted) throw e
  }
}

/**
 * What the director is asked for a turn whose reply is written: the transcript up to and including
 * the reply (the variant being made is the selected one), the camera, and how the turn was sent
 * (with a video, its quality, the owner's direction; sent as text: no picture).
 */
function directorRequest(chat: Chat, char: Character, settings: Settings, msgIndex: number, swipe: Swipe, scene: SceneState): Parameters<typeof directed>[0] {
  const guide = swipe.guide
  return {
    char,
    scene,
    turns: history(chat, msgIndex + 1, settings.openrouter.historyMessages),
    pov: chat.povOverride ?? settings.comfy.defaultPov,
    video: !!swipe.withVideo,
    quality: swipe.videoQuality,
    parts: swipe.videoParts,
    guide,
    direction: chat.direction,
    chatTags: chatTagsOf(chat, settings),
    plan: swipe.plan,
    picture: turnKindOf(swipe) === 'text' ? 'none' : guide?.shot ? 'asked' : undefined,
    futile: futileExpects(chat, msgIndex)
  }
}

/**
 * The "@expect" lines a second answer did not get in the chat's latest directed reply before this
 * one: its selected variant, when its direction made a picture. A reply whose direction met every
 * line (or was held to none) clears them, so a line is tried again once it has been met; an edited
 * rule line is another line. Lines skipped there are carried on as they were.
 */
export function futileExpects(chat: Chat, msgIndex: number): string[] {
  for (let i = msgIndex - 1; i >= 0; i--) {
    const m = chat.messages[i]
    if (m.role !== 'assistant') continue
    const d = m.swipes[m.sel]?.director
    if (!d?.image?.generate) continue
    const e = d.image.rules?.director?.expected
    return e && (e.retry === 'still' || e.retry === 'skipped') ? (e.left ?? []) : []
  }
  return []
}

/** Makes a turn. What its calls to the text models were given and cost is kept with it (calls.ts). */
const runTurn =(chat: Chat, char: Character, msgIndex: number, swipe: Swipe, mode: TurnMode = 'all'): Promise<void> => calls.turn(swipe, () => turnOf(chat, char, msgIndex, swipe, mode))

async function turnOf(chat: Chat, char: Character, msgIndex: number, swipe: Swipe, mode: TurnMode): Promise<void> {
  const settings = storySettings(await getSettings(), char)
  const ctl = controllerFor(chat.id)
  const signal = ctl.signal
  // the reply is under way: when the last of it ends (its picture, its video), whoever is not looking is told
  notify.began(swipe.id, 'reply')

  const scene = currentScene(chat, msgIndex)
  swipe.sceneBefore = scene
  swipe.error = undefined
  keepStyle(swipe)
  let written = mode === 'direct'
  // how the turn was sent (the three send buttons), and what the owner directed of it
  const kind = turnKindOf(swipe)
  const guide = swipe.guide
  const firstLast = kind === 'video' && !!guide?.firstLast

  try {
    // 1. writer, streamed: the narrative comes first
    if (mode !== 'direct') {
      swipe.status = 'writing'
      swipe.model = settings.openrouter.writerModel
      swipe.content = ''
      notify.doing(chat, swipe.id, 'Writing the reply')
      await persist(chat)
      // planned first, when the settings say so: the plan is made after the message, and the writer carries it out
      await planReply(chat, char, settings, msgIndex, swipe, scene, signal)
      let last = 0
      calls.begin('writer')
      const { text, truncated } = await calls.step('writer', () =>
        or.stream(
          writerRequest(chat, char, settings, msgIndex, swipe, scene, signal),
          (full) => {
            swipe.content = full
            if (Date.now() - last > 40) {
              last = Date.now()
              broadcast('chat:stream', { chatId: chat.id, messageId: chat.messages[msgIndex].id, swipeId: swipe.id, text: full } satisfies StreamEvent)
            }
          }
        )
      )
      swipe.content = cleanReply(text, char.name)
      if (!swipe.content) throw new Error('The writer model returned an empty reply.')
      swipe.truncated = truncated || undefined
      written = true
      void touchModels(settings.openrouter.writerModel).catch(() => undefined)

      // voice needs only the text: it does not wait for the director
      if (settings.eleven.autoGenerate && (await canSpeak(settings, char)))
        void ensureAudio(chat.id, swipe.id)
          .then((file) => {
            if (settings.eleven.autoPlay) broadcast('audio:autoplay', { chatId: chat.id, swipeId: swipe.id, file })
          })
          .catch(() => undefined) // the error is recorded on the swipe
    }

    // 2. director: reads the reply, updates scene and cast from it, and writes its illustration
    if (mode !== 'text') {
      swipe.status = 'directing'
      notify.doing(chat, swipe.id, 'Directing the scene')
      await persist(chat)
      // sent with video: the picture is the instant the reply opens on, and its video follows it
      const video = !!swipe.withVideo
      let told = 0
      const directed = await runDirector({
        ...directorRequest(chat, char, settings, msgIndex, swipe, scene),
        signal,
        onStream: (text, thinking) => {
          if (Date.now() - told < 80) return
          told = Date.now()
          broadcast('director:stream', { chatId: chat.id, swipeId: swipe.id, text, thinking } satisfies DirectorStreamEvent)
        }
      })
      const out = directed.out
      takeBrief(settings, out)
      swipe.director = out
      swipe.directorRaw = directed.raw
      swipe.directorThinking = keptThinking(directed.thinking)
      swipe.sceneAfter = sceneFrom(out)
      recordTags(chat, swipe, settings)
      void touchModels(settings.openrouter.directorModel).catch(() => undefined)

      // 3. image, from the direction of the finished reply
      // how the turn was sent says whether it has a picture: with one, or with a video (which needs its first frame),
      // and none for a turn sent as text (its prompt is still written, so a picture can be asked for later)
      const wantImage = kind !== 'text'
      if (wantImage && (out.image.prompt || out.image.brief)) {
        // the reply is not done with its text: held open until the picture (and the video) have had their turn
        notify.began(swipe.id)
        void captionFor(chat, char, swipe)
          .then(async (caption) => {
            if (!caption || signal.aborted) return
            await renderInto(chat, swipe.id, caption, out.image.aspect, out.image.alternate, undefined, out.image.view, out.image.user, charIsSubject(out.image), undefined, out.image.loras, video)
            // a video from a first picture to a last one: the last picture follows the first, whose seed and wording it takes
            if (firstLast && !signal.aborted && findSwipe(chat, swipe.id)?.image?.status === 'done') await renderEndInto(chat, char, swipe, true).catch(() => undefined)
            if (video && !signal.aborted) await videoAfterPicture(chat, swipe.id)
          })
          .catch(() => undefined)
          .finally(() => notify.ended(chat, swipe.id, { cancelled: signal.aborted }))
      }
    }
    swipe.status = 'done'
    await persist(chat)
  } catch (e) {
    swipe.status = signal.aborted ? 'stopped' : 'error'
    // a reply that is written stays; only its scene update is missing
    if (!signal.aborted) swipe.error = written ? `The reply is written, but the scene update failed: ${errText(e)}` : errText(e)
    else cancelRender(swipe.id) // Stop means stop: the picture for this reply too
    await persist(chat)
  } finally {
    if (controllers.get(chat.id) === ctl) controllers.delete(chat.id)
    // a reply that is written counts as there, whatever became of its scene update
    notify.ended(chat, swipe.id, { cancelled: signal.aborted, failed: swipe.status === 'error' && !written ? 'reply' : undefined })
  }
}

function cleanReply(text: string, name: string): string {
  let t = text.trim()
  // some models prefix their reply with "Name:"
  const prefix = new RegExp(`^\\**${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\**\\s*:\\s*`, 'i')
  t = t.replace(prefix, '')
  return t.trim()
}

/**
 * Sends the user's message (or none: the character carries on) and runs the turn. withVideo: the
 * reply's picture is the instant the reply opens on, and a video of the rest of it follows the picture.
 */
export async function send(chatId: string, text: string, opts: SendOptions = {}): Promise<void> {
  if (!styled(chatId)) return inStyleOf(chatId, newWork, () => send(chatId, text, opts))
  const { chat, char } = await load(chatId)
  const kind: TurnKind = TURN_KINDS.includes(opts.kind as TurnKind) ? (opts.kind as TurnKind) : 'image'
  const withVideo = kind === 'video'
  const high = withVideo && opts.quality === 'high'
  const guide = cleanGuide(opts.guide, kind)
  if (withVideo) await checkVideoTurn(high, guide)
  const trimmed = text.trim()
  if (trimmed) {
    const user: Message = { id: uid(), role: 'user', swipes: [newSwipe(trimmed, 'done')], sel: 0, createdAt: Date.now() }
    chat.messages.push(user)
  }
  const reply: Message = { id: uid(), role: 'assistant', swipes: [newSwipe()], sel: 0, createdAt: Date.now() }
  const swipe = reply.swipes[0]
  swipe.kind = kind
  if (withVideo) swipe.withVideo = true
  if (high) swipe.videoQuality = 'high'
  if (guide) swipe.guide = guide
  chat.messages.push(reply)
  await runTurn(chat, char, chat.messages.length - 1, swipe)
}

/**
 * How a turn is sent. kind: the reply alone ('text': no picture is made of it), the reply with its
 * picture ('image', the default), or with a
 * picture and a video ('video'). quality 'high': that video is so many times as long (Settings → Video), and the reply is written for that length.
 * guide: the owner's direction for the turn (TurnGuide), kept with it.
 */
export interface SendOptions {
  kind?: TurnKind
  quality?: VideoQuality
  guide?: unknown
}

/** What a turn sent with a video needs is said before anything is sent, not minutes later on the picture. */
async function checkVideoTurn(high: boolean, guide: TurnGuide | undefined): Promise<void> {
  const v = videos.cleanVideoSettings((await getSettings()).video)
  if (!v.workflow && !Object.values(v.byAlternate).some((p) => p.workflow)) throw new Error(NO_VIDEO_WORKFLOW)
  if (high && highLengthOf(v) <= 1) throw new Error(NO_HIGH_QUALITY)
  if (guide?.firstLast && !hasFirstLast(v)) throw new Error(NO_END_WORKFLOW)
}

/**
 * Tries a failed reply again, in the same variant. When the director's part succeeded, only the
 * writer runs again; when the director itself failed, the whole turn does.
 */
export async function retryReply(chatId: string, messageId: string): Promise<void> {
  if (!styled(chatId)) return inStyleOf(chatId, (c) => replyIn(c, messageId), () => retryReply(chatId, messageId))
  const { chat, char } = await load(chatId)
  const index = chat.messages.findIndex((m) => m.id === messageId)
  const message = chat.messages[index]
  const swipe = message?.role === 'assistant' ? message.swipes[message.sel] : undefined
  if (!swipe) throw new Error('Message not found')
  if (swipe.status === 'directing' || swipe.status === 'writing') return
  const text = !!swipe.content.trim()
  if (swipe.status !== 'error' && text && swipe.director) throw new Error('This reply did not fail. Use regenerate for a new variant.')
  // the text is there: only the director's pass over it is missing; no text but a direction: a failed text-only variant
  await runTurn(chat, char, index, swipe, text ? 'direct' : swipe.director ? 'text' : 'all')
}

/** Adds a new variant to the last assistant message (or answers a trailing user message). */
/**
 * Regenerates a reply as a new variant (the old one stays reachable with the variant arrows). Any reply
 * can be regenerated, not just the last; without a message id it is the last one.
 *   'all'  — a fresh turn: new direction, new picture, new text
 *   'text' — new text only: the variant keeps the same direction and scene, and a copy of the picture
 * (Image only is a re-roll of the picture in place: see rerenderImage.)
 * The new variant is made the way the reply was sent (text, picture or video: turnKindOf), or as
 * o.kind says (the owner's checklist: a reply sent with video made again without one is a picture turn,
 * and so on). guide: the owner's direction for it; not given, it is the one the reply was made with,
 * and an empty one is none. o.quality: the quality of its video ('standard' or 'high', as the send button
 * offers them; not given, the reply's own). o.parts: a video's length in parts, in place of the setting.
 *   'text' with kind 'video' — new text, the same picture, and a new video of it made once the text is there.
 */
export async function regenerate(chatId: string, messageId?: string, mode: 'all' | 'text' = 'all', guide?: unknown, o: { kind?: unknown; quality?: unknown; parts?: unknown } = {}): Promise<void> {
  if (!styled(chatId)) return inStyleOf(chatId, newWork, () => regenerate(chatId, messageId, mode, guide, o))
  const { chat, char } = await load(chatId)
  const index = messageId ? chat.messages.findIndex((m) => m.id === messageId) : chat.messages.length - 1
  const message = chat.messages[index]
  const isLast = index === chat.messages.length - 1
  if (messageId && !message) throw new Error('Message not found')
  if (!message || message.role === 'user') {
    if (isLast) return send(chatId, '') // nothing yet, or the user's message is still unanswered
    throw new Error('Only replies can be regenerated.')
  }
  const current = message.swipes[message.sel]
  if (current.status === 'directing' || current.status === 'writing') return
  // the card's own opening message was never written by a model: only its scene and picture can be redone
  if (index === 0 && !current.model) {
    if (mode === 'text') throw new Error("The opening message is the card's own text. Edit it instead.")
    if (!isLast) throw new Error('The opening scene can only be set up again before the story continues. Re-roll its image instead.')
    return establish(chatId)
  }

  const swipe = newSwipe()
  const textOnly = mode === 'text' && !!current.director
  // a variant is made the way the reply was sent (as text, with its picture, or with a picture and a video),
  // unless the owner picked another way; new text alone keeps the picture, so it is never a text turn
  const asked = o?.kind === 'text' || o?.kind === 'image' || o?.kind === 'video' ? (o.kind as TurnKind) : undefined
  const kind: TurnKind = textOnly && asked === 'text' ? 'image' : (asked ?? turnKindOf(current))
  swipe.kind = kind
  // (arguments arrive as JSON: one that was not given is null)
  swipe.guide =
    guide === undefined || guide === null ? current.guide && (asked ? cleanGuide(structuredClone(current.guide), kind) : structuredClone(current.guide)) : cleanGuide(guide, kind)
  // A reply sent with video is regenerated with video: a new opening picture, and the video of the new text.
  // New text only, of a turn that stays one sent with video: the same picture, and a new video of it once the
  // text is there; of one that was not asked to (an old variant, the API without a kind): no video of its own.
  const video = kind === 'video'
  const videoAfterText = textOnly && video && asked === 'video'
  if ((!textOnly || videoAfterText) && video) swipe.withVideo = true
  if (video) swipe.videoQuality = qualityAsked(o?.quality, current.videoQuality)
  if (video) swipe.videoParts = partsAsked(o?.parts)
  if (swipe.withVideo) await checkVideoTurn(swipe.videoQuality === 'high', swipe.guide)
  if (textOnly) {
    swipe.director = structuredClone(current.director)
    swipe.tags = current.tags && [...current.tags]
    swipe.directorRaw = current.directorRaw
    swipe.directorThinking = current.directorThinking
    swipe.sceneAfter = structuredClone(current.sceneAfter)
    // each variant owns its picture file, so deleting or re-rolling one never touches the other
    if (current.image?.file && current.image.status === 'done') {
      const id = uid()
      const file = `images/${id}.png`
      const copied = await copyFile(join(chatDir(chat.id), current.image.file), join(chatDir(chat.id), file)).then(
        () => true,
        () => false
      )
      // the copy is a picture of its own: the video stays with the variant it was made for
      if (copied) swipe.image = { ...current.image, id, file, video: undefined }
    }
    // and so is the last picture of a first-and-last video
    if (current.endImage?.file && current.endImage.status === 'done') {
      const id = uid()
      const file = `images/${id}.png`
      const copied = await copyFile(join(chatDir(chat.id), current.endImage.file), join(chatDir(chat.id), file)).then(
        () => true,
        () => false
      )
      if (copied) swipe.endImage = { ...current.endImage, id, file, video: undefined }
    }
  }
  message.swipes.push(swipe)
  message.sel = message.swipes.length - 1
  await runTurn(chat, char, index, swipe, textOnly ? 'text' : 'all')
  // new text of the same picture, with a new video of it: the video is made of the text once it is written
  if (videoAfterText && swipe.status === 'done' && swipe.image?.file) await videoAfterPicture(chat, swipe.id)
}

/**
 * Makes a reply's picture, its video, or both, again in place (the checklist of regenerate with the
 * text left as it is). The picture: rendered again from its caption, which takes the video made of the
 * old one with it; with video as well, a new video follows the new picture. The video alone: a new
 * one of the picture there is (it replaces the old one once it is finished), in o.quality. A reply whose
 * picture is made again without a video is a picture turn from then on; one given a video, a video turn.
 * Returns once the work is started.
 */
export async function redoMedia(chatId: string, swipeId: string, o: { image?: unknown; video?: unknown; quality?: unknown; parts?: unknown } = {}): Promise<void> {
  if (!styled(chatId)) return inStyleOf(chatId, (c) => findSwipe(c, swipeId), () => redoMedia(chatId, swipeId, o))
  const { chat } = await load(chatId)
  const swipe = findSwipe(chat, swipeId)
  if (!swipe) throw new Error('Message not found')
  const image = o?.image === true
  const video = o?.video === true
  if (!image && !video) throw new Error('Nothing was picked to make again.')
  if (swipe.status === 'directing' || swipe.status === 'writing' || swipe.image?.status === 'queued' || swipe.image?.status === 'running' || videoInFlight(swipe.image?.video))
    throw new Error('This reply is still being made. Wait for it, or cancel it first.')
  if (!image && (!swipe.image?.file || swipe.image.status !== 'done')) throw new Error('There is no finished picture here to make a video from.')
  if (image && !(swipe.image?.prompt || swipe.director?.image.prompt || swipe.director?.image.brief)) throw new Error('This message has no image prompt yet.')
  const parts = partsAsked(o?.parts)
  const quality = qualityAsked(o?.quality, swipe.videoQuality)
  // a first-and-last video ends on the turn's own last picture, when it still has one
  const firstLast = !!swipe.guide?.firstLast && !!swipe.endImage?.file
  if (video) await checkVideoTurn(quality === 'high', firstLast ? swipe.guide : undefined)
  // the turn is one sent with video once its video is under way (a video that cannot be started changes nothing)
  const asVideo = async (): Promise<void> => {
    swipe.kind = 'video'
    swipe.withVideo = true
    swipe.videoQuality = quality
    swipe.videoParts = parts
    await persist(chat)
  }
  if (!image) {
    await makeVideo(chatId, swipeId, { quality, parts, endSwipeId: firstLast ? swipeId : undefined })
    return asVideo()
  }
  // with a video to follow, the picture's bar is the first part of one bar for both
  if (video) await asVideo()
  // without: no video follows this picture (what its bar says while it renders)
  const wasVideo = !video && !!swipe.withVideo
  if (wasVideo) swipe.withVideo = undefined
  void rerenderImage(chatId, swipeId, undefined, undefined, false, undefined, undefined, video)
    .then(() => (video ? videoAfterPicture(chat, swipeId) : undefined))
    .catch(() => undefined) // a picture that fails is said on the picture
    .finally(async () => {
      if (video) return
      // the new picture took the video of the old one with it: a picture turn from now on; a render that
      // failed brings the old picture back, video and all, and the turn stays as it was
      const now = findSwipe(chat, swipeId)
      if (!now || turnKindOf(now) !== 'video') return
      if (now.image?.status === 'done' && !now.image.video) {
        now.kind = 'image'
        now.videoParts = undefined
      } else if (wasVideo) now.withVideo = true
      await persist(chat)
    })
    .catch(() => undefined)
}

/** Joins a continuation onto a reply that stopped anywhere, even mid-sentence or inside *an action*. */
function joinContinuation(base: string, more: string): string {
  const b = base.trimEnd()
  const m = more.trim()
  if (!m) return b
  if (/^[.,;:!?…)\]]/.test(m)) return b + m
  const open = (ch: string): boolean => (b.split(ch).length - 1) % 2 === 1
  // a leading * or " closes what the reply left open: it belongs right against the last word
  if ((m[0] === '*' && open('*')) || (m[0] === '"' && open('"'))) return b + m
  return `${b} ${m}`
}

/**
 * Extends the selected variant of the last reply in place: for a reply the writer's token limit cut
 * off, or simply to have the character keep going. Same direction and scene as the reply itself.
 */
export async function continueReply(chatId: string): Promise<void> {
  if (!styled(chatId)) return inStyleOf(chatId, (c) => (c.messages[c.messages.length - 1]?.role === 'assistant' ? c.messages[c.messages.length - 1].swipes[c.messages[c.messages.length - 1].sel] : undefined), () => continueReply(chatId))
  const { chat, char } = await load(chatId)
  const index = chat.messages.length - 1
  const message = chat.messages[index]
  const swipe = message?.role === 'assistant' ? message.swipes[message.sel] : undefined
  if (!swipe?.content.trim()) throw new Error('There is no reply to continue.')
  if (swipe.status === 'directing' || swipe.status === 'writing') return
  // one more call of the turn's writer (calls.ts)
  await calls.turn(swipe, () => calls.step('writer', () => continued(chat, char, index, message, swipe)))
}

async function continued(chat: Chat, char: Character, index: number, message: Chat['messages'][number], swipe: Swipe): Promise<void> {
  const settings = storySettings(await getSettings(), char)
  const ctl = controllerFor(chat.id)
  const base = swipe.content
  const user = settings.persona.name || 'User'
  const messages = writerMessages({
    char,
    settings,
    scene: swipe.sceneBefore ?? currentScene(chat, index),
    turns: history(chat, index, settings.openrouter.historyMessages),
    hint: hintBefore(chat, index),
    tags: chatTagsOf(chat, settings),
    direction: chat.direction
  })
  messages.push(
    { role: 'assistant', content: base },
    {
      role: 'user',
      content: `[Continue the reply from the exact point where it stops${swipe.truncated ? ' (it was cut off mid-way)' : ''}. Write ONLY the new text that follows — never repeat or rephrase what is already written, no preamble. If it stops mid-sentence, finish that sentence first. Keep the same voice, tense and formatting, bring it to a natural stopping point where ${user} can respond, and never write ${user}'s words or actions.]`
    }
  )
  swipe.status = 'writing'
  swipe.error = undefined
  await persist(chat)
  let last = 0
  try {
    const { text, truncated } = await or.stream(
      { model: settings.openrouter.writerModel, thinking: thinkingFor(settings, 'writer'), messages, temperature: settings.openrouter.writerTemperature, maxTokens: settings.openrouter.writerMaxTokens, limitIsLength: true, signal: ctl.signal },
      (full) => {
        swipe.content = joinContinuation(base, full)
        if (Date.now() - last > 40) {
          last = Date.now()
          broadcast('chat:stream', { chatId: chat.id, messageId: message.id, swipeId: swipe.id, text: swipe.content } satisfies StreamEvent)
        }
      }
    )
    swipe.content = joinContinuation(base, cleanReply(text, char.name))
    swipe.truncated = truncated || undefined
  } catch (e) {
    // whatever arrived stays; the reply is still a reply
    if (!ctl.signal.aborted) swipe.error = `Could not continue: ${errText(e)}`
  } finally {
    if (controllers.get(chat.id) === ctl) controllers.delete(chat.id)
  }
  swipe.status = 'done'
  await persist(chat)
}

// ---------- chat lifecycle ----------

/**
 * Branches a chat: a new chat holding everything up to and including the given message, with its
 * images and audio copied. The original is untouched. Optionally the branch point gets new text
 * (edit and resend) and the next reply is generated straight away (a fresh variant when the branch
 * ends on a reply, an answer when it ends on the user's message).
 */
export async function forkChat(chatId: string, messageId: string, content?: string, generate = false): Promise<Chat> {
  const { chat } = await load(chatId)
  const i = chat.messages.findIndex((m) => m.id === messageId)
  if (i < 0) throw new Error('Message not found')
  const now = Date.now()
  const copy = JSON.parse(JSON.stringify({ ...chat, messages: chat.messages.slice(0, i + 1) })) as Chat
  copy.id = uid()
  copy.forkedFrom = chat.id
  copy.title = `${chat.title.replace(/ \(branch\)$/, '')} (branch)`
  copy.createdAt = now
  copy.establishing = false
  for (const m of copy.messages) {
    m.id = uid()
    for (const s of m.swipes) {
      s.id = uid()
      // nothing is running in the copy
      if (s.status === 'directing' || s.status === 'writing') s.status = 'stopped'
      if (s.image && !s.image.file) s.image = undefined
      if (s.endImage && !s.endImage.file) s.endImage = undefined
      // a video being made is not in the copy; one being extended is still the video it was
      const v = s.image?.video
      if (v && videoInFlight(v)) {
        if (v.file) Object.assign(v, { status: 'done', extending: undefined, interpolating: undefined, joining: undefined, making: undefined, progress: undefined, barStart: undefined })
        else s.image!.video = undefined
      }
      s.audioStatus = undefined
      s.audioError = undefined
      for (const rel of [s.image?.file, s.endImage?.file, ...videoFiles(s.image?.video), s.audio?.file]) {
        if (!rel) continue
        await mkdir(dirname(join(chatDir(copy.id), rel)), { recursive: true })
        await copyFile(join(chatDir(chat.id), rel), join(chatDir(copy.id), rel)).catch(() => undefined)
      }
    }
  }
  const last = copy.messages[copy.messages.length - 1]
  if (content !== undefined && content.trim()) {
    const s = last.swipes[last.sel]
    s.content = content.trim()
    s.truncated = undefined
  }
  await saveChat(copy)
  if (generate) void regenerate(copy.id).catch(() => undefined)
  return copy
}

export async function createChat(characterId: string, style?: string): Promise<Chat> {
  const chat = await chatOfCard(characterId, uid(), style)
  await saveChat(chat)
  void establish(chat.id).catch(() => undefined)
  return chat
}

/**
 * A new chat with a character as createChat starts one (the card's scenario as its scene, the card's
 * opening message), neither saved nor directed: createChat saves it and directs its opening, and a lab
 * trial's script played from a character holds it in memory for its own calls (trialinputs.ts).
 */
export async function chatOfCard(characterId: string, id: string, style?: string): Promise<Chat> {
  const card = await getCharacter(characterId)
  if (!card) throw new Error('Character not found')
  const char = storyChar(card)
  const settings = storySettings(await getSettings(), char)
  const now = Date.now()
  const initial: SceneState = { ...emptyScene(), description: macros(char.scenario, char, settings) }
  const chat: Chat = {
    id,
    characterId,
    // the character's name is shown live next to the title, so a rename applies everywhere
    title: new Date(now).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
    initialScene: initial,
    messages: [],
    // the style it is made in, written now (the one picked, else the card's default, else the app's): a later change of those does not move it
    style: styles.startStyle(style, card, settings),
    createdAt: now,
    updatedAt: now
  }
  if (char.firstMessage.trim()) {
    const s = newSwipe(macros(char.firstMessage, char, settings), 'done')
    s.sceneBefore = initial
    s.sceneAfter = initial
    chat.messages.push({ id: uid(), role: 'assistant', swipes: [s], sel: 0, createdAt: now })
  }
  return chat
}

/** Director pass over the scenario + opening message: structured initial scene and the opening image. */
export async function establish(chatId: string): Promise<void> {
  if (!styled(chatId)) return inStyleOf(chatId, newWork, () => establish(chatId))
  const { chat, char } = await load(chatId)
  const settings = await getSettings()
  chat.establishing = true
  emit(chat)
  // the greeting the direction is kept with, when the chat has nothing else yet: its calls are that turn's (calls.ts)
  const greeting = chat.messages[0]?.role === 'assistant' && chat.messages.length === 1 ? chat.messages[0].swipes[chat.messages[0].sel] : undefined
  const direct = (): ReturnType<typeof runDirector> =>
    runDirector({
      char,
      scene: chat.initialScene,
      turns: history(chat, chat.messages.length, settings.openrouter.historyMessages),
      pov: chat.povOverride ?? settings.comfy.defaultPov,
      establishing: true,
      direction: chat.direction,
      chatTags: chatTagsOf(chat, settings)
    })
  try {
    const { out, raw, thinking } = await (greeting ? calls.turn(greeting, direct) : direct())
    takeBrief(settings, out)
    const scene = sceneFrom(out)
    chat.initialScene = scene
    const first = chat.messages[0]
    const swipe = first?.role === 'assistant' && chat.messages.length === 1 ? first.swipes[first.sel] : undefined
    if (swipe) {
      swipe.error = undefined
      swipe.director = out
      swipe.directorRaw = raw
      swipe.directorThinking = keptThinking(thinking)
      swipe.sceneBefore = scene
      swipe.sceneAfter = scene
      recordTags(chat, swipe, settings)
      keepStyle(swipe)
    }
    chat.establishing = false
    await persist(chat)
    if (swipe && (out.image.prompt || out.image.brief)) {
      const caption = await captionFor(chat, char, swipe)
      // a failed render is recorded on the image (or keeps the previous one); the scene itself is set
      if (caption)
        await renderInto(chat, swipe.id, caption, out.image.aspect, out.image.alternate, undefined, out.image.view, out.image.user, charIsSubject(out.image), undefined, out.image.loras).catch(() => undefined)
    }
  } catch (e) {
    chat.establishing = false
    const first = chat.messages[0]
    if (first?.role === 'assistant') first.swipes[first.sel].error = `Scene setup failed: ${errText(e)}`
    await persist(chat)
  }
}

export async function editMessage(chatId: string, messageId: string, content: string): Promise<void> {
  const { chat } = await load(chatId)
  const m = chat.messages.find((x) => x.id === messageId)
  if (!m) return
  const swipe = m.swipes[m.sel]
  // a reply rewritten by hand is no longer the one its plan was made for: the shot the plan named does not bind its video
  if (swipe.content !== content) swipe.plan = undefined
  swipe.content = content
  await persist(chat)
}

export async function deleteMessage(chatId: string, messageId: string, andAfter: boolean): Promise<void> {
  const { chat } = await load(chatId)
  const i = chat.messages.findIndex((x) => x.id === messageId)
  if (i < 0) return
  stop(chatId)
  const removed = chat.messages.splice(i, andAfter ? chat.messages.length - i : 1)
  for (const m of removed)
    for (const s of m.swipes) {
      cancelRender(s.id)
      dropVideoInFlight(s.id, s.image)
    }
  await persist(chat)
  for (const m of removed)
    for (const s of m.swipes) {
      if (s.image?.file) await rm(join(chatDir(chat.id), s.image.file), { force: true })
      if (s.endImage?.file) await rm(join(chatDir(chat.id), s.endImage.file), { force: true })
      await removeVideoFiles(chat.id, s.image?.video)
      if (s.audio?.file) await rm(join(chatDir(chat.id), s.audio.file), { force: true })
    }
}

export async function selectSwipe(chatId: string, messageId: string, index: number): Promise<void> {
  const { chat } = await load(chatId)
  const m = chat.messages.find((x) => x.id === messageId)
  if (!m || index < 0 || index >= m.swipes.length) return
  m.sel = index
  await persist(chat)
}

/** Manual scene edit: applies to the latest scene snapshot so the next turn starts from it. */
export async function updateScene(chatId: string, scene: SceneState): Promise<void> {
  const { chat } = await load(chatId)
  // a location the owner changed by hand is another place: the setting on record belongs to the one before, and the next turn writes a new one
  const edited = (was: SceneState): SceneState => (was.location.trim().toLowerCase() === (scene.location ?? '').trim().toLowerCase() ? scene : { ...scene, setting: undefined })
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const m = chat.messages[i]
    const s = m.swipes[m.sel]
    if (m.role === 'assistant' && s?.sceneAfter) {
      s.sceneAfter = edited(s.sceneAfter)
      await persist(chat)
      return
    }
  }
  chat.initialScene = edited(chat.initialScene)
  await persist(chat)
}

/** Choosing the Settings default clears the override, so the chat follows Settings again. */
export async function setPov(chatId: string, pov: Pov): Promise<void> {
  const { chat } = await load(chatId)
  chat.povOverride = pov === (await getSettings()).comfy.defaultPov ? undefined : pov
  await persist(chat)
}

export async function renameChat(chatId: string, title: string): Promise<void> {
  const { chat } = await load(chatId)
  chat.title = title.trim() || chat.title
  await persist(chat)
}

// ---------- character card assistant ----------

const cleanAssist = (text: string): string =>
  text
    .trim()
    .replace(/^```[a-z]*\s*/i, '')
    .replace(/```$/, '')
    .replace(/^"""\s*|\s*"""$/g, '')
    .trim()

/**
 * A card's first message, written by the writer model as it writes every reply of a chat
 * (firstMessageMessages): from the director's plan for a new card (write), or as a revision of the
 * message the card has (revise). The user's character is named {{user}} for it, so that the message
 * keeps the placeholder; persona: what stands for the user's character instead of the settings' one
 * (a new card's "Who are you"). If the writer fails or returns nothing, the director's model is asked
 * the same once, so that a card is not lost to the writer alone.
 */
async function writeFirstMessage(
  char: Character,
  settings: Settings,
  job: { write?: { plan: string; length: string }; revise?: { instruction: string; plan: string; replacement: string } },
  persona?: Partial<Settings['persona']>,
  signal?: AbortSignal
): Promise<string> {
  const o = settings.openrouter
  const writing: Settings = { ...settings, persona: { ...settings.persona, ...persona, name: '{{user}}' } }
  // the tags a new chat with the card starts with, as a turn in its style carries them (rule isolation, slice D): the style the card's new
  // chats start in (the one in force, else the card's default, else the app's), its tag, and Settings' default chat tags only for the
  // default style (styles.ownOrDefaultTags), as pipeline.chatTagsOf gives them for a chat with no tags of its own
  const style = styleNow() ?? styles.styleFor(undefined, char, settings)
  const messages = firstMessageMessages({ char, settings: writing, tags: firstMessageTags(style, settings), ...job })
  const ask = (model: string, role: 'writer' | 'director'): Promise<string> =>
    or
      .complete({
        model,
        thinking: thinkingFor(settings, role),
        messages,
        // a revision keeps what it does not touch, so it is not written at the writer's own temperature
        temperature: job.revise ? 0.4 : role === 'writer' ? o.writerTemperature : 0.8,
        maxTokens: Math.max(o.writerMaxTokens || 0, 2500),
        signal
      })
      .then(cleanAssist)
  let failed: unknown
  try {
    const text = await ask(o.writerModel, 'writer')
    if (text) {
      void touchModels(o.writerModel).catch(() => undefined)
      return text
    }
  } catch (e) {
    if (signal?.aborted) throw e
    failed = e
  }
  const text = await ask(o.directorModel, 'director').catch((e: unknown) => {
    throw new Error(`The writer (${o.writerModel}) ${failed ? `failed: ${errText(failed)}` : 'returned nothing'}, and so did the director (${o.directorModel}): ${errText(e)}`)
  })
  if (!text) throw new Error(`Neither the writer (${o.writerModel}) nor the director (${o.directorModel}) wrote the first message. Try again.`)
  return text
}

/** The character's name written out in a new card's text, put back as {{char}} (the writer is asked for the placeholder, and does not always keep to it). */
function asCharPlaceholder(text: string, name: string): string {
  const n = name.trim()
  if (!n) return text
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'gu'), '{{char}}')
}

/** A revised field's text put into a card, as the editor puts it into its draft. */
function withField(char: Character, field: ReviseField, text: string): Character {
  if (field === 'tags') return { ...char, tags: text.split(',').map((t) => t.trim()).filter(Boolean) }
  return { ...char, [field]: text }
}

/**
 * Optimize / Add for one card field. The result is checked against the author's text (how many of
 * their words survive, how much it grew); an over-eager rewrite gets one corrective retry, and the
 * attempt closest to the author's text wins.
 */
// ---------- whole-card revision ----------

const REVISE_FIELDS: ReviseField[] = [
  'tagline',
  'tags',
  'appearance',
  'personality',
  'scenario',
  'firstMessage',
  'exampleDialogue',
  'systemPrompt',
  'imageStyle',
  'referencePrompt'
]

/**
 * Applies one instruction across the card: a planning pass picks the affected fields and a single
 * replacement, then each affected field is rewritten in parallel. Works on the editor's draft and
 * returns proposed changes; nothing is saved here.
 */
export async function reviseCharacter(card: Character, instruction: string, replacement: string): Promise<ReviseResult> {
  if (!instruction.trim()) throw new Error('Say what should change.')
  const char = storyChar(card)
  const settings = await getSettings()
  const model = settings.openrouter.directorModel
  const present = REVISE_FIELDS.filter((f) => reviseFieldText(char, f).trim())
  const structured = await or.supportsStructured(model)

  const planRaw = await or.complete({
    model, thinking: thinkingFor(settings, 'director'),
    messages: revisePlanMessages(char, present, instruction, replacement, settings),
    temperature: 0.4,
    maxTokens: 1500,
    responseFormat: structured ? { type: 'json_schema', json_schema: { name: 'revision', strict: true, schema: REVISE_PLAN_SCHEMA } } : undefined
  })
  const json = planRaw.slice(planRaw.indexOf('{'), planRaw.lastIndexOf('}') + 1)
  let parsed: { plan?: string; impacted?: { field?: string; reason?: string }[] }
  try {
    parsed = JSON.parse(json)
  } catch {
    throw new Error('The model did not return a revision plan. Try again or rephrase.')
  }
  const plan = (parsed.plan ?? '').trim()
  const impacted = (parsed.impacted ?? []).filter((x): x is { field: ReviseField; reason: string } =>
    present.includes(x.field as ReviseField)
  )
  const seen = new Set<string>()
  const unique = impacted.filter((x) => !seen.has(x.field) && seen.add(x.field))

  // every field but the first message by the director, at once
  const changes = await Promise.all(
    unique
      .filter((x) => x.field !== 'firstMessage')
      .map(async ({ field, reason }) => {
        const before = reviseFieldText(char, field)
        const after = cleanAssist(
          await or.complete({
            model, thinking: thinkingFor(settings, 'director'),
            messages: reviseFieldMessages(char, field, instruction, replacement, plan, settings),
            temperature: 0.4,
            maxTokens: 2500
          })
        )
        return { field, reason: reason ?? '', before, after }
      })
  )
  // the first message by the writer, as it writes the chat that follows, once the rest of the card
  // is rewritten: it sets the revised scenario in motion with the revised character
  const opening = unique.find((x) => x.field === 'firstMessage')
  if (opening) {
    const revised = changes.reduce((c, ch) => (ch.after ? withField(c, ch.field, ch.after) : c), char)
    const after = await writeFirstMessage(revised, storySettings(settings, char), { revise: { instruction, plan, replacement } })
    changes.push({ field: 'firstMessage', reason: opening.reason ?? '', before: reviseFieldText(char, 'firstMessage'), after })
  }
  const order = (f: ReviseField): number => unique.findIndex((x) => x.field === f)
  return { plan, changes: changes.filter((c) => c.after && c.after.trim() !== c.before.trim()).sort((a, b) => order(a.field) - order(b.field)) }
}

/**
 * One pass of a form update (shared/cardform.ts): what the card needs for the change to the form that
 * takes it to the version given, as a revision for the owner to review. Nothing is saved: the editor
 * puts what the owner takes into its draft, together with the version. The version has to be the
 * next one the card is behind, so that the passes run in order, each on the result of the one before.
 * A card that already says what the change asks for comes back with no changes.
 */
export async function formUpdate(card: Character, version: number): Promise<FormUpdateResult> {
  const change = pendingFormChanges(card)[0]
  if (!change) throw new Error('This card is up to date with the character form.')
  if (change.version !== Number(version)) throw new Error('The next update for this card is version ' + change.version + ': the updates run in order.')
  const char = storyChar(card)
  const settings = await getSettings()
  const model = settings.openrouter.directorModel
  // only what the change concerns, and of that only what the card has: an empty field is not written by an update
  const fields = change.fields.filter((f) => reviseFieldText(char, f).trim())
  const none: FormUpdateResult = { version: change.version, plan: '', changes: [] }
  if (!fields.length) return none
  const structured = await or.supportsStructured(model)
  const planRaw = await or.complete({
    model, thinking: thinkingFor(settings, 'director'),
    messages: formUpdatePlanMessages(char, fields, change, settings),
    temperature: 0.3,
    maxTokens: 1200,
    responseFormat: structured ? { type: 'json_schema', json_schema: { name: 'form_update', strict: true, schema: REVISE_PLAN_SCHEMA } } : undefined
  })
  let parsed: { plan?: string; impacted?: { field?: string; reason?: string }[] }
  try {
    parsed = JSON.parse(planRaw.slice(planRaw.indexOf('{'), planRaw.lastIndexOf('}') + 1))
  } catch {
    throw new Error('The model did not say what the card needs. Try again.')
  }
  const plan = (parsed.plan ?? '').trim()
  const seen = new Set<string>()
  const impacted = (parsed.impacted ?? []).filter((x): x is { field: ReviseField; reason: string } => fields.includes(x.field as ReviseField) && !seen.has(x.field as string) && !!seen.add(x.field as string))
  if (!plan || !impacted.length) return none
  const changes = await Promise.all(
    impacted.map(async ({ field, reason }) => {
      const before = reviseFieldText(char, field)
      const after = cleanAssist(await or.complete({ model, thinking: thinkingFor(settings, 'director'), messages: formUpdateFieldMessages(char, field, change, plan, settings), temperature: 0.3, maxTokens: 2500 }))
      return { field, reason: reason ?? '', before, after }
    })
  )
  return { version: change.version, plan, changes: changes.filter((c) => c.after && c.after.trim() !== c.before.trim()) }
}

/**
 * One field of a card rewritten to an instruction, with the wording the instruction does not touch
 * kept as it is: the second pass of reviseCharacter on its own. Nothing is saved. For the lab's
 * character_edit, which changes one field and has no other fields to keep in step.
 */
export async function reviseField(card: Character, field: ReviseField, instruction: string, replacement = '', signal?: AbortSignal): Promise<string> {
  if (!instruction.trim()) throw new Error('Say what should change.')
  const char = storyChar(card)
  if (!reviseFieldText(char, field).trim()) throw new Error('That field is empty: there is nothing to revise. Give the text itself.')
  const settings = await getSettings()
  // the first message is the writer's, as in reviseCharacter
  if (field === 'firstMessage')
    return writeFirstMessage(char, storySettings(settings, char), { revise: { instruction, plan: replacement.trim() || instruction.trim(), replacement } }, undefined, signal)
  const after = cleanAssist(
    await or.complete({
      model: settings.openrouter.directorModel, thinking: thinkingFor(settings, 'director'),
      messages: reviseFieldMessages(char, field, instruction, replacement, replacement.trim() || instruction.trim(), settings),
      temperature: 0.4,
      maxTokens: 2500,
      signal
    })
  )
  if (!after) throw new Error('The model returned nothing. Try again, or give the text itself.')
  return after
}

/** reviseField for the card's voice description (Character.localVoice.description), which may be empty. */
export async function reviseVoice(card: Character, instruction: string, replacement = '', signal?: AbortSignal): Promise<string> {
  if (!instruction.trim()) throw new Error('Say what should change.')
  const settings = await getSettings()
  const after = cleanAssist(
    await or.complete({
      model: settings.openrouter.directorModel, thinking: thinkingFor(settings, 'director'),
      messages: reviseVoiceMessages(storyChar(card), instruction, replacement, settings),
      temperature: 0.4,
      maxTokens: 600,
      signal
    })
  )
  if (!after) throw new Error('The model returned nothing. Try again, or give the text itself.')
  return after
}

// ---------- character from one prompt ----------

/**
 * Writes a whole card from one prompt. Returns an unsaved draft for the editor: nothing is stored
 * until the author saves it. Example dialogue and author instructions are deliberately left blank.
 * The director's model writes the card with a plan for the first message, and the writer's model
 * writes the message from that plan (writeFirstMessage).
 *
 * who ("Who are you" in the dialog): who the user is to this character. The card is written for that
 * relationship, and the draft comes with the user's persona for this character (Character.persona),
 * written from the same words and the finished card, as the editor's own persona "Generate" would.
 */
export async function generateCharacter(prompt: string, flourish: Flourish, who?: string): Promise<Character> {
  if (!prompt?.trim()) throw new Error('Describe the character first.')
  const level: Flourish = flourish === 'none' || flourish === 'lot' ? flourish : 'some'
  const role = typeof who === 'string' ? who.trim() : ''
  const settings = await getSettings()
  const model = settings.openrouter.directorModel
  const messages = generateCharacterMessages(prompt, level, settings, role)
  const call = (format: boolean): Promise<string> =>
    or.complete({
      model, thinking: thinkingFor(settings, 'director'),
      messages,
      temperature: 0.8,
      maxTokens: 3500,
      responseFormat: format ? { type: 'json_schema', json_schema: { name: 'character', strict: true, schema: GENERATE_SCHEMA } } : undefined
    })
  const parse = (raw: string): Record<string, unknown> => {
    const text = raw.trim()
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end <= start) {
      const said = text.replace(/\s+/g, ' ').slice(0, 240)
      throw new Error(said ? `The model did not return a character. It said: "${said}"` : 'The model returned nothing.')
    }
    return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>
  }
  let j: Record<string, unknown>
  try {
    j = parse(await call(await or.supportsStructured(model)))
  } catch {
    j = parse(await call(false)) // one more try without the schema constraint (some providers reject it)
  }
  void touchModels(model).catch(() => undefined)

  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  const name = str(j.name)
  const chatName = str(j.chatName)
  const draft: Character = {
    ...blankCharacter(),
    name,
    chatName: chatName && chatName !== name ? chatName : '',
    tagline: str(j.tagline).split('\n')[0].slice(0, 160),
    tags: Array.isArray(j.tags) ? j.tags.map(str).filter(Boolean).slice(0, 8) : [],
    appearance: str(j.appearance),
    personality: str(j.personality),
    scenario: str(j.scenario),
    firstMessage: '',
    exampleDialogue: '',
    systemPrompt: '',
    imageStyle: str(j.imageStyle) || GENERATED_IMAGE_STYLE
  }
  if (!draft.name || !(draft.appearance || draft.personality)) throw new Error('The model returned an incomplete character. Try again.')
  // The director planned the opening; the writer writes it, as it writes the chat that follows. With a
  // "Who are you", that is who the user's character is to it (the persona itself is written below).
  const plan = str(j.opening) || str(j.firstMessage) // a model that ignored the schema may still have written the message itself
  const opening = await writeFirstMessage(storyChar(draft), settings, { write: { plan, length: OPENING_LENGTH[level] } }, role ? { description: role } : undefined)
  draft.firstMessage = asCharPlaceholder(opening, chatNameOf(draft))
  if (role) {
    // The persona is a second call, with the card it has to fit in front of it. If it fails the card
    // is not lost with it: the author's own words stand as the role, to be reworked in the editor.
    const persona = await generatePersona(role, draft).catch(() => undefined)
    draft.persona = persona
      ? { ...(persona.name ? { name: persona.name } : {}), description: persona.description || role, ...(persona.appearance ? { appearance: persona.appearance } : {}) }
      : { description: role }
  }
  return draft
}

// ---------- character variants ----------

const VARIANT_FIELDS: AssistField[] = [
  'tagline',
  'tags',
  'appearance',
  'personality',
  'scenario',
  'firstMessage',
  'exampleDialogue',
  'systemPrompt',
  'imageStyle'
]

/**
 * Creates a new character from another one. The reference image (and its identity caption and seed)
 * is always copied. Each field is blank, copied, or rewritten by the model from the author's notes.
 */
export async function makeVariant(spec: VariantSpec): Promise<Character> {
  const source = await getCharacter(spec.sourceId)
  if (!source) throw new Error('Source character not found')
  const settings = await getSettings()
  // a variant keeps the source's name in chats unless the author gives it a new one
  const target: Character = {
    ...blankCharacter(),
    id: spec.targetId,
    // a variant is written from its source's fields: it is as far along the form as its source
    formVersion: formVersionOf(source),
    name: spec.name.trim() || `${source.name} (variant)`,
    chatName: spec.chatName?.trim() || chatNameOf(source)
  }
  charDir(target.id) // validates the id

  const label = (f: AssistField): string => FIELD_GUIDE[f].label
  const allChanges = VARIANT_FIELDS.filter((f) => spec.fields[f]?.include && spec.fields[f]?.change.trim()).map((f) => ({
    label: label(f),
    change: spec.fields[f]!.change.trim()
  }))

  await Promise.all(
    VARIANT_FIELDS.map(async (field) => {
      const opt = spec.fields[field]
      let text = ''
      if (opt?.include) {
        const original = field === 'tags' ? source.tags.join(', ') : String(source[field] ?? '')
        text = opt.change.trim()
          ? cleanAssist(
              await or.complete({
                model: settings.openrouter.directorModel, thinking: thinkingFor(settings, 'director'),
                messages: variantMessages({ source: storyChar(source), variantName: chatNameOf(target), field, change: opt.change, allChanges, settings }),
                temperature: 0.5,
                maxTokens: 2000
              })
            )
          : original
      }
      if (field === 'tags') target.tags = text.split(',').map((t) => t.trim()).filter(Boolean)
      else target[field] = text
    })
  )

  if (spec.voice && source.voice) target.voice = { ...source.voice }
  // the voice on this PC goes with it: the description, and the recording as a copy of its own
  if (spec.voice && source.localVoice) {
    const { sample, ...words } = source.localVoice
    target.localVoice = words
    if (sample) {
      const file = `voice-${Date.now()}.${sample.split('.').pop()}`
      await mkdir(charDir(target.id), { recursive: true })
      const ok = await copyFile(join(charDir(source.id), sample), join(charDir(target.id), file)).then(
        () => true,
        () => false
      )
      if (ok) target.localVoice = { ...words, sample: file }
    }
  }

  // the user's persona with the source carries over (its own reference too); the in-scenario picture
  // does not, since the variant's scenario may differ
  if (source.persona) {
    const { reference, referencePrompt, referenceSeed, ...text } = source.persona
    target.persona = text
    if (reference) {
      const file = `persona-reference-${Date.now()}.png`
      await mkdir(charDir(target.id), { recursive: true })
      const ok = await copyFile(join(charDir(source.id), reference), join(charDir(target.id), file)).then(
        () => true,
        () => false
      )
      if (ok) target.persona = { ...text, reference: file, referencePrompt, referenceSeed }
    }
  }

  // always carry the identity anchor over
  if (source.reference) {
    const file = `reference-${Date.now()}.png`
    await mkdir(charDir(target.id), { recursive: true })
    await copyFile(join(charDir(source.id), source.reference), join(charDir(target.id), file))
    target.reference = file
    target.referencePrompt = source.referencePrompt
    target.referenceSeed = source.referenceSeed
    // and its back and side views, still marked as turned from that (copied) front reference
    for (const v of TURNAROUND_VIEWS) {
      const img = source.views?.[v]
      if (!img?.file) continue
      const copy = `reference-${v}-${Date.now()}.png`
      const ok = await copyFile(join(charDir(source.id), img.file), join(charDir(target.id), copy)).then(
        () => true,
        () => false
      )
      if (ok) target.views = { ...target.views, [v]: { ...img, file: copy, from: img.from === source.reference ? file : img.from } }
    }
  }
  return saveCharacter(target)
}

export async function assist(card: Character, field: AssistField, mode: AssistMode): Promise<string> {
  const char = storyChar(card)
  const settings = await getSettings()
  const original = (field === 'tags' ? char.tags.join(', ') : String(char[field] ?? '')).trim()
  const messages = assistMessages(char, field, mode, settings)
  const call = (msgs: typeof messages): Promise<string> =>
    or
      .complete({
        model: settings.openrouter.directorModel, thinking: thinkingFor(settings, 'director'),
        messages: msgs,
        temperature: mode === 'optimize' ? 0.2 : 0.4,
        maxTokens: 1800
      })
      .then(cleanAssist)

  const first = await call(messages)
  const check1 = checkEdit(original, first, field, mode)
  if (check1.ok || !original) return first

  const second = await call([...messages, { role: 'assistant', content: first }, { role: 'user', content: check1.feedback }])
  const check2 = checkEdit(original, second, field, mode)
  if (check2.ok) return second
  // neither passed: keep whichever stayed closest to the author's text
  const score = (c: typeof check1): number => c.kept - Math.max(0, c.growth - 1) * 0.25
  return score(check2) >= score(check1) ? second : first
}

// ---------- character images: reference + thumbnail ----------

const randomSeed = (): number => Math.floor(Math.random() * 2 ** 48)

/** Art style of a persona reference that belongs to no character (the default persona's). */
const PERSONA_STYLE = 'cinematic digital painting'

/**
 * Renders a candidate reference or thumbnail into the character folder. Nothing on the card changes
 * until the candidate is adopted.
 *
 * Reference "from thumbnail" is a reverse-generation: the thumbnail's caption (stored, or recovered by
 * a model that can see it) is rewritten into a neutral studio reference with the person's wording
 * kept verbatim and the same seed, which is what keeps the model on the same identity.
 */
export async function renderCharacterImage(
  characterId: string,
  kind: CharacterImageKind,
  source: ReferenceSource = 'description',
  freshSeed = false
): Promise<CharacterImageCandidate> {
  // a card's own pictures are made in its default style (styleOfCard: else the app's, else the default one), as its new chats are
  return withStyle(await styleOfCard(characterId), () => characterImageIn(characterId, kind, source, freshSeed))
}

/** renderCharacterImage, in the style it was entered in. */
async function characterImageIn(characterId: string, kind: CharacterImageKind, source: ReferenceSource, freshSeed: boolean): Promise<CharacterImageCandidate> {
  const card = await getCharacter(characterId)
  if (!card) throw new Error('Save the character first.')
  const char = storyChar(card)
  const base = await getSettings()
  const settings = storySettings(base, char)
  const persona = personaFor(char, base.persona)
  const stage = (label: string, progress = 0, preview?: string): void =>
    broadcast('charimg:progress', { characterId, kind, stage: label, progress, preview })
  let lastPreview: string | undefined
  const llm = (messages: ReturnType<typeof referenceMessages>): Promise<string> =>
    or
      .complete({ model: settings.openrouter.imagePromptModel?.trim() || settings.openrouter.directorModel, thinking: thinkingFor(settings, 'caption'), messages, temperature: 0.4, maxTokens: 1400 })
      .then((t) => t.trim())

  let prompt: string
  let seed = randomSeed()
  let references: string[] | undefined
  const turnaround = turnaroundOf(kind)

  if (turnaround) {
    // the same person turned around: the front reference goes in as the image (whatever the
    // image-to-image setting), with its caption re-angled and its seed
    if (!char.reference || !char.referencePrompt) throw new Error('Create the front reference first.')
    // a turned view is the front reference turned: a picture workflow that takes no reference picture cannot make one
    if (!pictures.takesReferences(settings)) throw new Error(pictures.noReference(settings, `The ${turnaround === 'back' ? 'back view' : 'side profile'} of ${char.name || 'the character'}`))
    stage(`Writing the ${turnaround === 'back' ? 'back view' : 'side profile'} caption`)
    prompt = await llm(referenceViewMessages(char, settings, turnaround))
    if (char.referenceSeed !== undefined && !freshSeed) seed = char.referenceSeed
    references = await uploadView(char, 'front')
    // kept at the scene size, not full size: a full-size reference pins its forward-facing pose
  } else if (kind === 'persona-reference') {
    // the persona's own looks with this character; without any, the default persona's reference applies
    if (!persona.own) throw new Error('Write a physical description for your persona with this character first. Without one, your default persona (Settings) is used.')
    stage('Writing the reference caption')
    prompt = await llm(personaReferenceMessages(persona, char.imageStyle?.trim() || PERSONA_STYLE, settings))
  } else if (kind === 'persona-scene') {
    const you = persona.name || 'your persona'
    if (!persona.referencePrompt) throw new Error(`Create the reference of ${you} first${persona.own ? '' : ' (Settings → You)'}.`)
    if (!char.scenario.trim()) throw new Error('Write a scenario first.')
    stage('Writing the scene caption')
    prompt = await llm(personaSceneMessages(char, settings))
    if (persona.referenceSeed !== undefined && !freshSeed) seed = persona.referenceSeed
    const file = pictures.referencesOn(settings) ? personaReferenceFile(char, base) : undefined
    if (file) references = [await comfy.uploadImage(settings, await readFile(file))]
  } else if (kind === 'reference') {
    let sourceCaption: string | undefined
    if (source === 'thumbnail') {
      if (!char.avatar) throw new Error('This character has no thumbnail to work from.')
      sourceCaption = char.avatarPrompt
      if (!sourceCaption) {
        stage('Reading the thumbnail')
        const instruction = `${DESCRIBE_INSTRUCTION} Describe everything that is visible plainly and literally; do not omit or soften anything.`
        sourceCaption = await comfy.describeImage(settings, await readFile(join(charDir(char.id), char.avatar)), instruction)
      }
      if (char.avatarSeed !== undefined && !freshSeed) seed = char.avatarSeed
    } else if (!char.appearance.trim()) {
      throw new Error('Write a physical description first.')
    }
    stage('Writing the reference caption')
    prompt = await llm(referenceMessages(char, settings, sourceCaption))
  } else {
    // with a reference its wording and seed (and, with image-to-image on, its image) keep the identity; without one the description does
    if (!char.referencePrompt && !char.appearance.trim()) throw new Error('Write a physical description or create a reference first.')
    if (!char.scenario.trim()) throw new Error('Write a scenario first.')
    stage('Writing the scene caption')
    prompt = await llm(thumbnailMessages(char, settings))
    if (char.referenceSeed !== undefined && !freshSeed) seed = char.referenceSeed
    references = await referencesFor(char)
  }

  stage('Rendering')
  const [width, height] = comfy.ASPECTS.portrait
  // the model and add-ons as the picture workflow in force takes them (what it has no input for is left out)
  const fit = pictures.fitTo(settings, { unet: unetFor(settings), loras: lorasFor(settings) })
  const png = await comfy.render(
    settings,
    { prompt, negative: negativeFor(settings, undefined, turnaround), width, height, seed, references, unet: fit.unet, loras: fit.loras },
    (p) => stage('Rendering', p, lastPreview),
    undefined,
    (dataUrl) => {
      lastPreview = dataUrl
      stage('Rendering', -1, dataUrl)
    }
  )
  const file = `candidate-${kind}-${Date.now()}.png`
  await mkdir(charDir(char.id), { recursive: true })
  await writeFile(join(charDir(char.id), file), png)
  return { kind, file, prompt, seed }
}

const IMAGE_KINDS: CharacterImageKind[] = ['reference', 'reference-back', 'reference-side', 'thumbnail', 'persona-reference', 'persona-scene']
const CANDIDATE_FILE = /^candidate-(reference|reference-back|reference-side|thumbnail|persona-reference|persona-scene)-\d+\.png$/

/** 'reference-back' -> 'back'; the front reference and the thumbnail are not turnarounds. */
function turnaroundOf(kind: CharacterImageKind): TurnaroundView | undefined {
  return TURNAROUND_VIEWS.find((v) => kind === `reference-${v}`)
}

/** Makes a candidate the character's reference, back/side view or thumbnail; the previous image is kept in history/. */
export async function adoptCharacterImage(characterId: string, candidate: CharacterImageCandidate): Promise<Character> {
  const char = await getCharacter(characterId)
  if (!char) throw new Error('Character not found')
  // the candidate comes back from the browser: accept only a file this server generated, of its own kind
  const match = CANDIDATE_FILE.exec(candidate.file)
  if (!match || !IMAGE_KINDS.includes(candidate.kind) || match[1] !== candidate.kind) throw new Error('Invalid candidate')
  const dir = charDir(char.id)
  const final = `${candidate.kind}-${Date.now()}.png`
  await rename(join(dir, candidate.file), join(dir, final))
  const turnaround = turnaroundOf(candidate.kind)
  const previous = turnaround
    ? char.views?.[turnaround]?.file
    : candidate.kind === 'reference'
      ? char.reference
      : candidate.kind === 'persona-reference'
        ? char.persona?.reference
        : candidate.kind === 'persona-scene'
          ? char.personaScene?.file
          : char.avatar
  if (previous) {
    await mkdir(join(dir, 'history'), { recursive: true })
    await rename(join(dir, previous), join(dir, 'history', previous)).catch(() => undefined)
  }
  const next: Character = turnaround
    ? { ...char, views: { ...char.views, [turnaround]: { file: final, prompt: candidate.prompt, seed: candidate.seed, from: char.reference } } }
    : candidate.kind === 'reference'
      ? { ...char, reference: final, referencePrompt: candidate.prompt, referenceSeed: candidate.seed }
      : candidate.kind === 'persona-reference'
        ? { ...char, persona: { ...char.persona, reference: final, referencePrompt: candidate.prompt, referenceSeed: candidate.seed } }
        : candidate.kind === 'persona-scene'
          ? { ...char, personaScene: { file: final, prompt: candidate.prompt, seed: candidate.seed } }
          : { ...char, avatar: final, avatarPrompt: candidate.prompt, avatarSeed: candidate.seed }
  return saveCharacter(next)
}

export async function discardCharacterImage(characterId: string, file: string): Promise<void> {
  if (!CANDIDATE_FILE.test(file)) return
  await rm(join(charDir(characterId), file), { force: true })
}

// ---------- the user's persona ----------

/**
 * Writes a persona from one prompt: the default one, or (given a character's card, saved or still a
 * draft in the editor) the one the user has with that character, where an empty name or appearance
 * means "keep the default persona's". Returns a draft; nothing is saved here.
 */
export async function generatePersona(prompt: string, card?: Character): Promise<PersonaDraft> {
  const char = card?.name?.trim() || card?.scenario?.trim() || card?.personality?.trim() ? storyChar(card!) : undefined
  if (!char && !prompt?.trim()) throw new Error('Describe the persona first.')
  const settings = await getSettings()
  const model = settings.openrouter.directorModel
  const messages = generatePersonaMessages(prompt ?? '', settings, char)
  const call = (format: boolean): Promise<string> =>
    or.complete({
      model, thinking: thinkingFor(settings, 'director'),
      messages,
      temperature: 0.7,
      maxTokens: 1200,
      responseFormat: format ? { type: 'json_schema', json_schema: { name: 'persona', strict: true, schema: PERSONA_SCHEMA } } : undefined
    })
  const parse = (raw: string): Record<string, unknown> => {
    const text = raw.trim()
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end <= start) {
      const said = text.replace(/\s+/g, ' ').slice(0, 240)
      throw new Error(said ? `The model did not return a persona. It said: "${said}"` : 'The model returned nothing.')
    }
    return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>
  }
  let j: Record<string, unknown>
  try {
    j = parse(await call(await or.supportsStructured(model)))
  } catch {
    j = parse(await call(false)) // one more try without the schema constraint (some providers reject it)
  }
  void touchModels(model).catch(() => undefined)
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  const draft: PersonaDraft = { name: str(j.name).split('\n')[0].slice(0, 80), description: str(j.description), appearance: str(j.appearance) }
  if (!draft.name && !draft.description && !draft.appearance) throw new Error('The model returned an empty persona. Try again.')
  return draft
}

const PERSONA_CANDIDATE = /^candidate-persona-reference-\d+\.png$/

/** Renders a candidate reference for the default persona, from its physical description. Adopt it to use it. */
export async function renderPersonaImage(freshSeed = false): Promise<CharacterImageCandidate> {
  const settings = await getSettings()
  const persona = settings.persona
  if (!persona.appearance?.trim()) throw new Error('Describe your appearance first.')
  const kind: CharacterImageKind = 'persona-reference'
  let lastPreview: string | undefined
  const stage = (label: string, progress = 0, preview?: string): void =>
    broadcast('charimg:progress', { characterId: DEFAULT_PERSONA_ID, kind, stage: label, progress, preview })
  stage('Writing the reference caption')
  const prompt = (
    await or.complete({
      model: settings.openrouter.imagePromptModel?.trim() || settings.openrouter.directorModel, thinking: thinkingFor(settings, 'caption'),
      messages: personaReferenceMessages(persona, PERSONA_STYLE, settings),
      temperature: 0.4,
      maxTokens: 1400
    })
  ).trim()
  // the same seed re-renders the same person after a small edit to the description
  const seed = persona.referenceSeed !== undefined && !freshSeed ? persona.referenceSeed : randomSeed()
  stage('Rendering')
  const [width, height] = comfy.ASPECTS.portrait
  const fit = pictures.fitTo(settings, { unet: unetFor(settings), loras: lorasFor(settings) })
  const png = await comfy.render(
    settings,
    { prompt, negative: negativeFor(settings, undefined), width, height, seed, unet: fit.unet, loras: fit.loras },
    (p) => stage('Rendering', p, lastPreview),
    undefined,
    (dataUrl) => {
      lastPreview = dataUrl
      stage('Rendering', -1, dataUrl)
    }
  )
  const file = `candidate-${kind}-${Date.now()}.png`
  await mkdir(personaDir(), { recursive: true })
  await writeFile(join(personaDir(), file), png)
  return { kind, file, prompt, seed }
}

/** Makes a candidate the default persona's reference; the previous one is kept in history/. */
export async function adoptPersonaImage(candidate: CharacterImageCandidate): Promise<Settings> {
  if (!PERSONA_CANDIDATE.test(candidate.file)) throw new Error('Invalid candidate')
  const settings = await getSettings()
  const dir = personaDir()
  const final = `reference-${Date.now()}.png`
  await rename(join(dir, candidate.file), join(dir, final))
  const previous = settings.persona.reference
  if (previous) {
    await mkdir(join(dir, 'history'), { recursive: true })
    await rename(join(dir, previous), join(dir, 'history', previous)).catch(() => undefined)
  }
  return saveSettings({ persona: { ...settings.persona, reference: final, referencePrompt: candidate.prompt, referenceSeed: candidate.seed } })
}

export async function discardPersonaImage(file: string): Promise<void> {
  if (!PERSONA_CANDIDATE.test(file)) return
  await rm(join(personaDir(), file), { force: true })
}

// ---------------------------------------------------------------- for the lab: a turn, looked at and rendered again elsewhere
// Read-only as far as the chat goes: nothing here saves, emits or renders into a chat.

type Reply = Chat['messages'][number]

function replyOf(chat: Chat, messageId: string): { message: Reply; swipe: Swipe; index: number } {
  const hasPicture = (m: Reply): boolean => m.role === 'assistant' && !!(m.swipes[m.sel] ?? m.swipes[0])?.image
  const message = messageId === 'last' ? [...chat.messages].reverse().find(hasPicture) : chat.messages.find((m) => m.id === messageId)
  if (!message || message.role !== 'assistant') throw new Error(messageId === 'last' ? 'This chat has no reply with a picture yet.' : 'No reply with that id in this chat. chat_turns lists them.')
  return { message, swipe: message.swipes[message.sel] ?? message.swipes[0], index: chat.messages.indexOf(message) }
}

const clip = (text: string | undefined, max: number): string => ((text ?? '').length > max ? `${text!.slice(0, max)}…` : (text ?? ''))

/** The replies of a chat that have a picture, oldest first. */
export async function turnList(chatId: string): Promise<unknown> {
  const { chat, char } = await load(chatId)
  const turns = chat.messages.flatMap((m, i) => {
    const s = m.swipes[m.sel] ?? m.swipes[0]
    if (m.role !== 'assistant' || !s?.image) return []
    const before = chat.messages[i - 1]
    return [
      {
        message: m.id,
        position: i + 1,
        userSaid: before?.role === 'user' ? clip((before.swipes[before.sel] ?? before.swipes[0])?.content, 200) : undefined,
        reply: clip(s.content, 200),
        sentAs: turnKindOf(s),
        picture: { status: s.image.status, ...(s.image.alternate ? { alternate: s.image.alternate } : {}), mode: s.image.mode, view: s.image.view, model: s.image.unet, loras: s.image.loras?.map((l) => l.name), error: s.image.error },
        // only on a turn that has one, so that the turn with the video is found without opening every turn
        video: videoLine(s.image.video)
      }
    ]
  })
  return { chat: chat.id, character: char.name, title: chat.title, turns: turns.slice(-30), earlier: turns.length > 30 ? turns.length - 30 : undefined }
}

/** A turn's video as the list of turns shows it. */
function videoLine(v: SceneImage['video']): Record<string, unknown> | undefined {
  if (!v) return undefined
  return {
    status: v.status,
    workflow: v.workflow,
    size: v.width && v.height ? `${v.width}x${v.height}` : undefined,
    seconds: v.frames && v.fps ? Math.round((v.frames / v.fps) * 10) / 10 : undefined,
    error: v.error
  }
}

/** Everything that produced a reply's picture, and where the picture is. */
export async function turnDetail(chatId: string, messageId: string): Promise<{ detail: Record<string, unknown>; imageFile?: string; videoFile?: string }> {
  if (!styled(chatId)) return inStyleOf(chatId, (c) => replyIn(c, messageId), () => turnDetail(chatId, messageId))
  const { chat, char } = await load(chatId)
  const { message, swipe, index } = replyOf(chat, messageId)
  const settings = await getSettings()
  const before = chat.messages[index - 1]
  const image = swipe.image
  const d = swipe.director
  const c = settings.comfy
  return {
    detail: {
      chat: chat.id,
      character: char.name,
      message: message.id,
      position: index + 1,
      viewpoint: chat.povOverride ?? c.defaultPov,
      userSaid: before?.role === 'user' ? clip((before.swipes[before.sel] ?? before.swipes[0])?.content, 1500) : undefined,
      reply: clip(swipe.content, 3000),
      // how the owner sent the turn (text, picture or video), and what they directed of it out of character
      sentAs: turnKindOf(swipe),
      ownerDirection: swipe.guide,
      // the plan the reply was written from, when replies are planned first (Settings, Story models)
      plan: swipe.plan,
      director: d && { analysis: d.analysis, beat: d.beat, guidance: d.guidance, image: d.image },
      // which rulesets apply: the tags of the chat (the story writer goes by them), and the ones kept with this turn (its videos go by them)
      tags: { chat: chatTagsOf(chat, settings), chatHasItsOwn: !!chat.tags, turn: swipe.tags ?? '(none kept: worked out when a video of this turn is asked for)' },
      sceneAfter: swipe.sceneAfter && { ...swipe.sceneAfter, memory: undefined },
      picture: image && { ...image, progress: undefined, file: undefined },
      // a first-and-last video: the picture it ends on
      lastPicture: swipe.endImage && { ...swipe.endImage, progress: undefined, file: undefined },
      // whose wording the caption writer is told now, block by block and level by level (the picture pack in force, its family, the shared blocks)
      captionToldAs: pictureToldAs(settings),
      // the picture records its caption, seed, model and LoRAs; the sampler settings are not recorded with it
      settingsNow: {
        steps: c.steps,
        cfg: c.cfg,
        sampler: c.sampler,
        scheduler: c.scheduler,
        unet: c.unet,
        loras: c.loras,
        loraLibrary: c.loraLibrary,
        useReference: c.useReference,
        pictureWorkflow: pictures.workflowIn(settings) || '(none set up: no picture can be made)',
        referenceWorkflow: pictures.referenceWorkflowIn(settings) || '(none set up: nothing is built on a reference picture, whatever useReference says)',
        picturePack: packs.ofPicture(settings)?.id ?? '(none yet)',
        negative: c.negative,
        directorModel: settings.openrouter.directorModel,
        captionModel: settings.openrouter.imagePromptModel || settings.openrouter.directorModel
      }
    },
    imageFile: image?.file ? join(chatDir(chat.id), image.file) : undefined,
    videoFile: image?.video?.file ? join(chatDir(chat.id), image.video.file) : undefined
  }
}

/**
 * How a reply was made, step by step: the steps it had, what each wrote and which later step took
 * it, and what each call to a text model was given and cost (turnflow.ts). The chat shows it ("How
 * this turn was made") and the lab reads the same (chat_turn_flow). message "last": the latest reply.
 */
export async function turnFlow(chatId: string, messageId: string): Promise<ReturnType<typeof flowOf>> {
  const { chat } = await load(chatId)
  const message = messageId === 'last' ? [...chat.messages].reverse().find((m) => m.role === 'assistant') : chat.messages.find((m) => m.id === messageId)
  if (!message || message.role !== 'assistant') throw new Error(messageId === 'last' ? 'This chat has no reply yet.' : 'No reply with that id in this chat. chat_turns lists them.')
  return flowOf({ chat, message, index: chat.messages.indexOf(message), swipe: message.swipes[message.sel] ?? message.swipes[0], settings: await getSettings() })
}

/** What ComfyUI was asked for when it made the picture and the video of a reply, read from the files themselves (recipe.ts). */
export async function turnRecipes(chatId: string, messageId: string): Promise<TurnRecipes> {
  const { chat, char } = await load(chatId)
  const message = messageId === 'last' ? [...chat.messages].reverse().find((m) => m.role === 'assistant') : chat.messages.find((m) => m.id === messageId)
  if (!message || message.role !== 'assistant') throw new Error(messageId === 'last' ? 'This chat has no reply yet.' : 'No reply with that id in this chat.')
  return recipesOf({ chat, char, message, index: chat.messages.indexOf(message), swipe: message.swipes[message.sel] ?? message.swipes[0] })
}

/**
 * The check of a turn's picture as a chat makes it, for the lab: the points the direction and the
 * picture.check block give for this turn, and, unless only the points are asked for, what the
 * decision model finds on the turn's stored picture, or on a picture given in its place. The mode set
 * for chats does not matter here, and nothing is saved.
 */
export async function pictureCheckOf(chatId: string, messageId: string, o: { model?: string; picture?: Buffer; pointsOnly?: boolean; signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
  const { chat } = await load(chatId)
  const { message, swipe } = replyOf(chat, messageId)
  const d = swipe.director
  if (!d) throw new Error('This reply has no stored direction to hold a picture against.')
  const settings = await getSettings()
  const image = swipe.image
  const asked = pictureAsked(chat, swipe, settings, image ? image.alternate : liveAlternate(d.image.alternate))
  const wanted = asked ? pictureCheck.pointsFor(asked) : []
  const unusable = pictureCheck.unusableLines(asked?.lines ?? [])
  const base = {
    chat: chat.id,
    message: message.id,
    inChats: { pictures: settings.decisions.pictures, floor: settings.decisions.floor, sure: pictureCheck.boundsOf(settings).sure, retryOn: settings.decisions.retryOn, model: settings.decisions.model || '(none set)' },
    points: wanted.map((w) => ({ key: w.point.key, about: w.point.about, statement: w.point.text, wanted: w.point.want, ...(w.point.decisive ? { decisive: true } : {}), asked: w.question.ask })),
    ...(unusable.length ? { linesOfPictureCheckNotUsed: unusable } : {}),
    // what the turn's own picture was found to have when it was made, if pictures were checked then
    keptWithTheTurn: image?.check ? pictureCheck.view(image.check) : undefined
  }
  if (o.pointsOnly) return { ...base, note: 'Nothing was asked of the decision model: these are the points the picture of this turn is checked on.' }
  if (!wanted.length) return { ...base, note: 'The direction of this turn gives no point to check (no staging, nothing worn, no view), and no line of picture.check applies to it.' }
  const png = o.picture ?? (image?.file && image.status === 'done' ? await readFile(join(chatDir(chat.id), image.file)) : undefined)
  if (!png) throw new Error('This turn has no finished picture to check. Give one of this session with image, or ask for the points alone with pointsOnly.')
  const found = await pictureCheck.check(png, wanted, settings, { signal: o.signal, model: o.model })
  return { ...base, checked: o.picture ? 'the picture given with the call' : "the turn's own picture", result: pictureCheck.view(found) }
}

/**
 * What the picture of a turn is asked to show, as the app reads its direction now, and the turn's
 * own picture: what a case of the lab's check suite keeps of a turn (lab/checksuite.ts).
 */
export async function pictureAskedOf(chatId: string, messageId: string): Promise<{ chat: string; message: string; asked: pictureCheck.Asked; imageFile?: string }> {
  const { chat } = await load(chatId)
  const { message, swipe } = replyOf(chat, messageId)
  const d = swipe.director
  if (!d) throw new Error('This reply has no stored direction to hold a picture against.')
  const settings = await getSettings()
  const image = swipe.image
  const asked = pictureAsked(chat, swipe, settings, image ? image.alternate : liveAlternate(d.image.alternate))
  if (!asked) throw new Error('This reply has no stored direction to hold a picture against.')
  // which kinds are decisive is a setting of the day the case is run, not of the day it was made
  const { retryOn: _retryOn, ...kept } = asked
  return { chat: chat.id, message: message.id, asked: kept, imageFile: image?.file && image.status === 'done' ? join(chatDir(chat.id), image.file) : undefined }
}

/** The caption the rules in effect now produce for a reply's stored direction. Nothing is saved. */
/** Every run of lines of the rule blocks that is for some turns only, as one step of one turn met it: whether the step was given it, and why. */
const rulesView = (rules: RuleContext): Record<string, unknown>[] | string =>
  rules.used.length ? rules.used.map((u) => ({ lines: `${u.block}: @when ${u.when}`, given: u.given, why: u.why, characters: u.characters })) : '(no block this step reads has @when lines: it was given every line)'

/**
 * tried: tags named in place of the turn's own, to see what the caption writer is given for a turn of
 * those tags (every tag not named then does not hold). The facts (camera, alternate, figures) stay the turn's.
 */
export async function recaption(chatId: string, messageId: string, signal?: AbortSignal, withModel?: string, tried?: string[]): Promise<Record<string, unknown>> {
  if (!styled(chatId)) return inStyleOf(chatId, (c) => replyIn(c, messageId), () => recaption(chatId, messageId, signal, withModel, tried))
  const { chat, char } = await load(chatId)
  const { swipe } = replyOf(chat, messageId)
  const d = swipe.director
  if (!d) throw new Error('This reply has no stored direction to write a caption from.')
  const brief = d.image.brief?.trim() || d.image.prompt?.trim()
  if (!brief) throw new Error('This reply has neither a shot brief nor a caption to start from.')
  const settings = storySettings(await getSettings(), char)
  // another model than the one set: how a model is tried as caption writer before it is given the job
  const model = withModel || settings.openrouter.imagePromptModel?.trim() || settings.openrouter.directorModel
  const write = async (force?: string[], told?: string): Promise<{ caption: string; rules: RuleContext; instructions: number }> => {
    const rules = rulesFor(chat, swipe, settings, { tried, force, caption: true })
    const messages = toldAlso(imagePromptMessages({ char, settings, scene: captionScene(chat, swipe), before: d.image.opening ? swipe.sceneBefore : undefined, director: { ...d, image: { ...d.image, brief } }, pov: chat.povOverride ?? settings.comfy.defaultPov, rules }), told)
    return { caption: cleanAssist(await or.complete({ model, thinking: thinkingFor(settings, 'caption', model), messages, temperature: 0.4, maxTokens: 700, signal })), rules, instructions: String(messages[0].content).length }
  }
  let { caption, rules, instructions } = await write()
  // as for the caption of a turn (captionFor): written once more when it has the words of a run it was not given
  let again = caption ? missed(rules, caption) : []
  if (again.length) {
    const second = await write(again.map((u) => u.key)).catch(() => undefined)
    if (second?.caption) ({ caption, rules, instructions } = second)
    else again = []
  }
  // and held to the "@expect" lines of the rules it was given, as the caption of a turn is
  const first = caption
  const held = await heldToRules({ caption, rules, instructions }, (told) => write(again.length ? again.map((u) => u.key) : undefined, told), signal)
  ;({ caption, rules, instructions } = held.got)
  if (!caption) throw new Error(`${model} returned no caption.`)
  return {
    // what the caption writer was given of the rule blocks for this turn, and how long its instructions were
    instructionCharacters: instructions,
    rules: rulesView(rules),
    ...(again.length ? { writtenTwice: `The first caption had words of ${again.map((u) => `"${u.block}: @when ${u.when}"`).join(', ')}, which it had not been given: it was written again with ${again.length === 1 ? 'it' : 'them'}. This is the second caption.` } : {}),
    // what "@expect" lines ask of a caption: which there were for this turn, and what happened when the caption had none of their words
    // (a line of a run given for the owner's words alone holds the caption only once the caption has one of the run's quoted words)
    ...(rules.expects.length
      ? {
          expected: rules.expects.map((e) => ({
            rule: `${e.block}: ${e.rule}`,
            oneOf: e.any,
            inCaption: e.any.some((w) => hasPhrase(caption, w)),
            ...(e.ifWritten ? { held: holds(e, caption) ? 'yes: the caption has a quoted word of its @when line' : 'no: its lines were given for what the owner said of the turn, and the caption has none of the quoted words of its @when line, so nothing says the picture shows it' } : {})
          }))
        }
      : {}),
    ...(held.expected
      ? {
          writtenAgainForExpect: {
            lacked: held.expected.lacked,
            outcome:
              held.expected.retry === 'error'
                ? 'The second call failed: this is the first caption.'
                : held.expected.kept === 'retry'
                  ? held.expected.retry === 'passed'
                    ? 'The second caption has all of it: this is the second caption.'
                    : 'The second caption still lacks some of it, but less: this is the second caption.'
                  : 'The second caption lacks as much as the first: this is the first caption. The rule line or its @expect words need another look.',
            ...(held.expected.left ? { stillLacking: held.expected.left } : {}),
            ...(held.expected.kept === 'retry' ? { firstCaption: first } : {})
          }
        }
      : {}),
    ...(tried ? { tagsTried: knownTags(rulesets.library(), tried) } : {}),
    // with what is on record for the picture's place and world in it, as a caption the app renders from has
    caption: withFixed(caption, fixedFor(captionScene(chat, swipe), d.image.opening ? swipe.sceneBefore : undefined)),
    writtenFrom: d.image.brief?.trim() ? "the director's shot brief for this turn" : 'the caption stored with this turn (it has no separate shot brief)',
    brief,
    captionBefore: swipe.image?.prompt ?? d.image.prompt,
    model
  }
}

export interface ReplayChanges {
  prompt?: string
  negative?: string
  seed?: number
  unet?: string
  loras?: LoraUse[]
  steps?: number
  cfg?: number
  sampler?: string
  scheduler?: string
  /** same: the reference images the picture was built on; none: text-to-image. */
  references?: 'same' | 'none'
  /** Another size of the picture, in pixels. */
  width?: number
  height?: number
}

/** A turn the lab holds (a reply of a chat as it was read, or a turn it made again): where it stands, and its variant. */
export type HeldTurn = Pick<TurnMadeAgain, 'chat' | 'index' | 'message' | 'swipe'>

/** The chat as a turn the lab holds sees it (chatWith), its character, and the turn's variant. A copy: the chat is not touched. */
async function standOf(chatId: string, turn: HeldTurn): Promise<{ chat: Chat; char: Character; swipe: Swipe }> {
  const { chat, char } = await load(chatId)
  if (turn.chat !== chat.id) throw new Error(`That turn was made of another chat (${turn.chat}).`)
  return { chat: chatWith(chat, turn), char, swipe: turn.swipe }
}

/** The reference images a picture on record was built on, uploaded to ComfyUI: the character's for its view, and the user's when they are in it. */
async function referencesOfImage(char: Character, image: SceneImage, settings: Settings): Promise<string[] | undefined> {
  let references: string[] | undefined
  if (image.withCharacter !== false) references = await referencesFor(char, image.view)
  const userRef = image.withUser ? personaReferenceFile(char, settings) : undefined
  const png = userRef ? await readFile(userRef).catch(() => undefined) : undefined
  if (png) references = [...(references ?? []), await comfy.uploadImage(settings, png)]
  return references
}

/** The render job of a picture on record with changes, the reference images given. */
async function replayOf(chat: Chat, char: Character, swipe: Swipe, settings: Settings, changes: ReplayChanges, references: string[] | undefined, signal: AbortSignal): Promise<{ job: comfy.RenderJob; summary: Record<string, unknown> }> {
  const image = swipe.image
  if (!image) throw new Error('This reply has no picture.')
  // a picture of an alternate with a picture model of its own is made again with that one
  const alternate = liveAlternate(image.alternate)
  settings = pictureSettingsFor(settings, alternate)
  const prompt = changes.prompt?.trim() || image.prompt
  // the model, add-ons and negative prompt on record belong to the picture workflow that made it: under another one (a style or a trial that names it) they are that one's
  const sameWorkflow = (image.workflow ?? '') === pictures.jobWorkflow(settings, { references }, { quiet: true })
  const negative = changes.negative?.trim() || (sameWorkflow ? image.negative : negativeFor(settings, image.alternate, image.view))

  const job: comfy.RenderJob = {
    prompt,
    negative,
    width: changes.width ?? image.width,
    height: changes.height ?? image.height,
    seed: changes.seed ?? image.seed,
    references,
    unet: changes.unet ?? (sameWorkflow ? image.unet : undefined) ?? unetFor(settings),
    loras: changes.loras ?? (sameWorkflow ? image.loras : lorasFor(settings)) ?? [],
    steps: changes.steps,
    cfg: changes.cfg,
    sampler: changes.sampler,
    scheduler: changes.scheduler,
    ...(alternate ? { alternate } : {})
  }
  return {
    job,
    summary: {
      mode: references?.length ? 'image-to-image' : 'text-to-image',
      referenceImages: references?.length ?? 0,
      seed: job.seed,
      unet: job.unet,
      loras: job.loras,
      captionChanged: prompt !== image.prompt
    }
  }
}

/**
 * The render job of a reply's picture as it was made (caption, seed, model, LoRAs, reference
 * images), with the given changes. The caller renders it wherever it likes; the chat is not touched.
 * again: a turn the lab holds in place of the reply of the chat (a turn of its session).
 */
export async function replayJob(chatId: string, messageId: string, changes: ReplayChanges, signal: AbortSignal, again?: HeldTurn): Promise<{ job: comfy.RenderJob; summary: Record<string, unknown> }> {
  if (!styled(chatId)) return inStyleOf(chatId, (c) => (again ? again.swipe : replyIn(c, messageId)), () => replayJob(chatId, messageId, changes, signal, again))
  const { chat, char, swipe } = again ? await standOf(chatId, again) : await load(chatId).then(({ chat, char }) => ({ chat, char, swipe: replyOf(chat, messageId).swipe }))
  const image = swipe.image
  if (!image) throw new Error('This reply has no picture.')
  const settings = pictureSettingsFor(await getSettings(), liveAlternate(image.alternate))
  // with no reference workflow set up, it is made from its caption alone (pictures.takesReferences)
  const references = image.mode === 'i2i' && changes.references !== 'none' && pictures.takesReferences(settings) ? await referencesOfImage(char, image, settings) : undefined
  return replayOf(chat, char, swipe, settings, changes, references, signal)
}

/**
 * A held turn's picture made again for a lab trial: from the picture on record when the turn has one
 * (its caption, model, add-ons, size and reference images, as a replay takes them), otherwise drafted
 * from its direction as a turn of the chat drafts one (what the rulesets of its tags bring, whose
 * reference images it is built on, the negative prompt). image is the picture's record, settled now; job uploads the reference images when it is
 * called, so that the caller can hand ComfyUI one thing at a time.
 */
export async function pictureAgain(
  chatId: string,
  turn: HeldTurn,
  o: { caption: string; seed: number; changes: Omit<ReplayChanges, 'prompt' | 'seed'> },
  signal: AbortSignal
): Promise<{ image: SceneImage; job: () => Promise<comfy.RenderJob> }> {
  if (!styled(chatId)) return inStyleOf(chatId, () => turn.swipe, () => pictureAgain(chatId, turn, o, signal))
  const { chat, char, swipe } = await standOf(chatId, turn)
  const settings = await getSettings()
  const c = o.changes
  const onRecord = swipe.image
  if (onRecord) {
    // a picture of an alternate with a picture model of its own: that one's (replayOf lays it over as well)
    const settings = pictureSettingsFor(await getSettings(), liveAlternate(onRecord.alternate))
    const i2i = onRecord.mode === 'i2i' && c.references !== 'none' && pictures.takesReferences(settings)
    const changes: ReplayChanges = { ...c, prompt: o.caption, seed: o.seed }
    // settled without the reference images, which are uploaded only when the job is wanted
    const { job } = await replayOf(chat, char, swipe, settings, changes, i2i ? ['(reference)'] : undefined, signal)
    const image: SceneImage = { ...onRecord, id: uid(), file: undefined, prompt: job.prompt, negative: job.negative, seed: job.seed, unet: job.unet, loras: job.loras, width: job.width, height: job.height, mode: i2i ? 'i2i' : 't2i', status: 'queued', createdAt: Date.now(), video: undefined, check: undefined, rating: undefined, ratedBy: undefined }
    // the workflow it is made with now (a style's or a trial's)
    const now = pictures.jobWorkflow(settings, job, { quiet: true })
    if (now !== (image.workflow ?? '')) {
      if (now) image.workflow = now
      else delete image.workflow
      delete image.leftOut
    }
    return {
      image,
      job: async () => {
        const references = i2i ? await referencesOfImage(char, onRecord, settings) : undefined
        return (await replayOf(chat, char, swipe, settings, changes, references, signal)).job
      }
    }
  }
  const d = swipe.director
  if (!d) throw new Error('The turn has no direction to make a picture from.')
  const draft = draftPicture(chat, char, swipe, settings, { prompt: o.caption, aspect: d.image.aspect, alternate: d.image.alternate, seed: o.seed, view: d.image.view, withUser: d.image.user, withCharacter: charIsSubject(d.image) })
  if (c.references === 'none') {
    draft.charRef = false
    draft.userRef = undefined
    draft.img.mode = 't2i'
  }
  const img = draft.img
  if (c.negative !== undefined) img.negative = c.negative
  if (c.unet) img.unet = c.unet
  if (c.loras) img.loras = c.loras
  if (c.width && c.height) [img.width, img.height] = [c.width, c.height]
  const sampling = { steps: c.steps, cfg: c.cfg, sampler: c.sampler, scheduler: c.scheduler }
  return {
    image: { ...img },
    job: async () => {
      const job = await pictureJob(char, settings, { ...draft, img: { ...img } })
      return { ...job, negative: img.negative, ...sampling }
    }
  }
}

/** How a video of a reply's picture is set up when someone tries something on it (the lab): what stands in place of what the app would use. */
export interface VideoSetupChanges {
  /** A workflow of the caller's own in place of the profile's: the conditions of the variants are then not asked. */
  workflow?: string
  end?: boolean
  /** The prompts of the parts of the video that is continued. */
  before?: string[]
  quality?: VideoQuality
  /** The length of a new video in clip lengths, in place of the setting (made in one render or in parts, as Settings say). */
  parts?: number
  /** Made in parts whatever Settings say: prompts written for parts, one each, that are rendered again. */
  split?: boolean
  /**
   * The variant of the profile that makes it, by the name of its workflow, whatever the conditions say;
   * 'none' = the profile's own workflow. Absent = the conditions decide, as in the chat.
   */
  variant?: string
  /** The workflow that made the video that is continued: when it is a variant of the profile, that variant makes the next part. */
  continues?: string
  /** Numbers to try in place of those the profile (or the variant) has. */
  numbers?: Partial<VideoNumbers>
  /** The tags the video goes by, in place of the ones kept with the turn: how a ruleset is tried on a turn. */
  tags?: string[]
}

/** What a choice of variant is, as the lab is told of it. */
const choiceView = (choice: VariantChoice | undefined): Record<string, unknown> | undefined =>
  choice && { workflow: choice.variant?.workflow ?? "(none: the profile's own workflow)", when: choice.variant?.when, decidedBy: choice.by, reason: choice.reason, ...(choice.notApplied?.length ? { passedOver: choice.notApplied } : {}) }

/**
 * The settings a video of this picture is made with, for the quality asked for and with the variant
 * of its profile that makes it: the one the conditions give, as in the chat, or what the caller says
 * in their place (VideoSetupChanges).
 */
async function videoSetupFor(chat: Chat, all: Settings, swipe: Swipe, image: SceneImage, changes: VideoSetupChanges, signal?: AbortSignal): Promise<{ settings: Settings; choice?: VariantChoice; notApplied?: string[] }> {
  // the alternates' profiles (their video models) as in the chat: their own, with their workflows of another model not used
  const inForce = await stylemodels.videoInForce(videos.cleanVideoSettings(all.video), { continuing: changes.before?.length ? changes.continues : undefined, end: !!changes.end })
  // a video that is continued is made longer by one clip; a new one is as long as asked, else as Settings say
  const length = changes.before?.length ? 1 : partsAsked(changes.parts)
  const own = changes.split ? { ...inForce.video, split: true } : inForce.video
  const standing: Settings = { ...all, video: videos.videoSettingsFor(own, changes.quality, length) }
  const times = videos.clipTimes(own, changes.quality, length)
  const alternate = videoAlternateOf(swipe, image)
  const forced = changes.variant?.trim()
  let choice: VariantChoice | undefined
  if (changes.workflow || changes.end) {
    if (forced && forced !== 'none') throw new Error(changes.end ? 'A video that ends on a picture is made by the end workflow of the profile: no variant makes it.' : 'workflow and variant do not go together: a workflow of your own runs in place of whatever the profile would have used.')
  } else if (forced) {
    const variant = forced === 'none' ? undefined : asVariant(rulesets.videoUseOf(forced), times)
    if (forced !== 'none' && !variant) {
      const names = [...new Set(rulesets.library().rulesets.flatMap((r) => (r.uses?.video ? [r.uses.video.workflow] : [])))]
      throw new Error(`No ruleset names "${forced}" as its video workflow. ${names.length ? `The video workflows rulesets name: ${names.join(', ')}.` : 'No ruleset names a video workflow.'} To try a saved workflow that is not one of them, give it as workflow; to try a ruleset on this turn, give its tags as tags.`)
    }
    choice = { variant, by: 'you (variant)', reason: 'forced: the conditions were not asked' }
  } else if (changes.before?.length) {
    const variant = asVariant(rulesets.videoUseOf(changes.continues), times)
    choice = variant && { variant, by: 'the video that is continued', reason: 'a longer version of a video is made by the workflow that made it' }
  } else choice = await videoUseFor(chat, swipe, image, standing, changes.quality === 'high' ? 'high' : undefined, times, signal, changes.tags)
  let settings = withVariant(standing, swipe, image, choice?.variant)
  if (changes.numbers && Object.values(changes.numbers).some((v) => v !== undefined)) settings = { ...settings, video: videos.withProfileValues(settings.video, alternate, changes.numbers) }
  // a workflow of the caller's own is the caller's: nothing of the profile is said of it
  const notApplied = changes.workflow ? [] : [...(alternate ? (inForce.notApplied[alternate] ?? []) : []), ...(choice?.notApplied ?? [])]
  return { settings, choice, ...(notApplied.length ? { notApplied } : {}) }
}

/** What a tried workflow wants of a spoken line (the lab knows its graph), or what the adopted workflow's graph says. */
type Speaks = 'sound' | 'text' | false | undefined

/**
 * The line said in a new video of this picture and how the writer of the motion prompt is told of
 * it, when the video's workflow is handed one. line: the caller's own words in place of the app's
 * pick ('' = nothing is said).
 */
async function spokenFor(char: Character, swipe: Swipe, image: SceneImage, settings: Settings, workflow: string, o: { speaks?: Speaks; line?: string; before?: string[]; tags?: string[] }, signal?: AbortSignal): Promise<{ speaks: Speaks; line?: string; told?: SpokenLine }> {
  const speaks: Speaks =
    !o.before?.length &&
    (o.speaks ??
      (await videos.loadVideoWorkflow(workflow).then(
        (w) => videos.speechUse(w.graph),
        () => undefined
      )))
  const picked = speaks && o.line === undefined ? await speechLineFor(swipe, image, settings, speechSeconds(settings, swipe, image), signal, o.tags) : undefined
  const line = speaks ? (o.line !== undefined ? o.line.trim() : picked?.text) || undefined : undefined
  return { speaks, line, told: line ? spokenLineOf(char, line, speaks === 'text', picked?.cues) : undefined }
}

/**
 * The motion prompt the rules in effect now give for a reply's picture, written as it would be for a
 * render: for the workflow that would make the video (the variant the conditions give, or what the
 * caller says in their place), and with the line said in it when that workflow is handed one. before:
 * the prompts of the parts of a video that is being extended. Nothing is saved, and nothing is spoken.
 */
export async function videoPrompt(
  chatId: string,
  messageId: string,
  signal?: AbortSignal,
  o: VideoSetupChanges & {
    parts?: number
    sound?: boolean
    speaks?: Speaks
    line?: string
    shots?: VideoShots
    happens?: string
    camera?: string
    /** A turn the lab made again, in place of a reply of the chat (labTurn). */
    turn?: TurnWithPicture
    /** Story models to write it with, in place of Settings' (a lab trial trying a director or a caption writer); a turn's own models give way to them. */
    models?: StoryModels
  } = {}
): Promise<Record<string, unknown>> {
  if (!styled(chatId)) return inStyleOf(chatId, (c) => (o.turn ? o.turn.swipe : replyIn(c, messageId)), () => videoPrompt(chatId, messageId, signal, o))
  const models = o.models ?? o.turn?.models
  if (namesModels(models) && !trying.getStore()) return trying.run(true, () => videoPrompt(chatId, messageId, signal, o))
  const { before, quality, sound = false } = o
  const { chat, char, swipe, message: turn } = await labTurn(chatId, messageId, o.turn)
  const image = swipe.image
  if (!image?.prompt) throw new Error('This reply has no picture to write a video prompt for.')
  const all = storySettings(withStoryModels(await getSettings(), models), char)
  // the length it is written for, in clip lengths (a continuation is one clip): what a replay of these words is rendered at
  const length = before?.length ? 1 : videoPartsWanted(all.video, o.parts)
  const { settings, choice, notApplied } = await videoSetupFor(chat, all, swipe, image, o, signal)
  const alternate = videoAlternateOf(swipe, image)
  const profile = videoProfileOf(settings, alternate)
  const workflow = o.workflow || (o.end ? profile.endWorkflow : profile.workflow)
  // the tags the video goes by: the caller's, or what the chat would use
  const kind = await turnTagsFor(chat, swipe, image, settings, signal, o.tags)
  const { line, told, speaks } = await spokenFor(char, swipe, image, settings, workflow, { ...o, tags: kind.tags }, signal)
  // a new video in several parts: the plan, and the prompt of each part (an extension is one part, written as before);
  // the settings hold the length asked for (o.parts), and a longer video made in one render is one part (videoSetupFor)
  const count = before?.length ? 1 : videoPartsOf(settings, !!o.end)
  const plan = count > 1 ? await videoPlanFor(chat, swipe, image, settings, count, signal, undefined, told, { tags: kind.tags, runs: workflow }) : undefined
  // a new video in one part is directed first: what happens in it, and one take or cuts
  const direction = plan || before?.length || o.end ? undefined : await videoDirectionOf(chat, swipe, image, settings, signal, o.shots, o.happens, o.camera, workflow)
  const written = plan ? plan.written : [await videoPromptFor(chat, swipe, image, settings, before, signal, undefined, told, direction, kind.tags, o.end ? (swipe.endImage?.prompt ?? '') : undefined, workflow)]
  const prompt = written[0].prompt
  // the sound prompt the sound.rules wording gives for the video these prompts would make
  const motions = [...(before ?? []), ...(plan?.prompts ?? [prompt])]
  const soundPrompt = sound ? await soundPromptFor(swipe, image, settings, motions, motions.length * profile.seconds, signal) : undefined
  const { pieces, unguided } = piecesOf(written)
  return {
    prompt,
    // how the app put it together, part by part: the opening, the changes the model wrote (markers and all), where each piece of the line went
    pieces,
    // generator blocks the model that makes this video has no text of: it was written without model guidance
    unguided: unguided?.length ? { blocks: unguided, means: 'no rules for this model: these blocks have no text for its pack, so the prompt was written without model guidance (the opening and the line are still put in)' } : undefined,
    // the turn it was written for, by its id ("last" is whichever turn is last when it is asked)
    message: turn.id,
    // how long a video it was written for, in clip lengths (Settings → Video: one render, or that many parts when split)
    length,
    tags: kind.tags,
    workflow: workflow || undefined,
    variant: choiceView(choice),
    // what would have swapped in another checkpoint and was not applied (rule isolation, slice C)
    notApplied,
    // which model the prompt was written for, and whose wording that is
    toldAs: packView(workflow),
    // which rulesets the prompt was written by: the tags the video goes by, who said so, and what is open for them
    rulesets: kindView(kind, packs.ofWorkflow(workflow)?.id),
    // the line the writer was told of, as it would be for a render of this workflow
    line,
    lineIs: line
      ? `${speaks === 'text' ? "this workflow's model makes the voice from what its prompt says" : 'spoken beforehand and handed to the workflow as a sound'}; in the prompt, the words are put in at the markers by the video.dialogue template of its pack (an empty template puts none in): pieces says where each went`
      : speaks
        ? 'nothing is said in this reply'
        : undefined,
    writtenForSeconds: profile.seconds,
    // how the video was directed before its prompt was written: what happens in it, one take or cuts, and who said so
    direction: direction && {
      happens: direction.motion,
      shots: direction.shots ?? 'not chosen: the video.rules wording decides',
      camera: direction.camera ?? 'not decided: the video.rules wording decides',
      by: direction.by,
      // the prompt's first writing let go of an object the picture's caption does not show held, and was written once more without it
      promptWrittenAgain: direction.released
    },
    soundPrompt,
    soundWrittenFrom: sound ? "the caption of the picture, the reply, the place, and the motion prompts of the video's parts" : undefined,
    parts: plan?.prompts.map((prompt, i) => ({ part: i + 1, happens: plan.beats?.[i], prompt })),
    plannedBy: plan && (plan.beats ? (swipe.director?.image.beats?.length === count ? "the director, when the turn was sent with video (image.beats)" : 'the director model, now (videoBeatsMessages): the turn has no division into this number of parts') : 'nothing: the plan could not be written, so each part was written from the prompts before it'),
    writtenFrom: `put together by the app: the opening (the first frame, by video.opening), the changes written by the model from ${before?.length ? 'the caption of the picture, the reply it belongs to, and the prompts of the video so far' : 'the opening and the reply the picture belongs to'}, and the line by video.dialogue${
      swipe.director?.image.opening ? "; the turn was sent with video, so the picture is the instant the reply opens on, and the director's account of what happens from there (image.motion) is given too" : ''
    }`,
    promptBefore: image.video?.prompt,
    profile: `${quality === 'high' ? 'high quality, ' : ''}${profileName(settings, alternate)}`,
    model: settings.openrouter.imagePromptModel?.trim() || settings.openrouter.directorModel
  }
}

/**
 * The video job of a reply's picture as the app would run it now, with the given changes, and the
 * picture itself. end: the job for a video with an end picture (the profile's endWorkflow). before
 * and size: for the next part of a video that is being extended. parts: how many parts a new video is
 * made in (default: the setting); the job is the first, and more holds the others with their prompts
 * (videos.makeVideo takes them). A prompt of the caller's own, an end picture and an extension are
 * one part. The caller renders it wherever it likes; the chat is not touched.
 *
 * sound: the job is to give the video sound as well, whatever the setting for every video says: true
 * for the sound workflow that is set, or the name of another to run in its place (the lab trying one,
 * which then hands its graph to videos.makeVideo as soundTemplate). The sound prompt is written here.
 */
export async function videoJobFor(
  chatId: string,
  messageId: string,
  changes: {
    prompt?: string
    /**
     * Prompts that are already written, one per part, to render word for word (the lab replaying what a
     * preview or an earlier render wrote, T-0035): nothing is directed, planned or written again, so
     * two renders differ only by what the caller changed between them. seeds: for the parts after the first.
     */
    prompts?: string[]
    seeds?: number[]
    seed?: number
    workflow?: string
    extendWorkflow?: string
    end?: boolean
    before?: string[]
    size?: [number, number]
    parts?: number
    quality?: VideoQuality
    sound?: boolean | string
    soundPrompt?: string
    /** What the workflow that is tried wants of a spoken line (the lab knows its graph; default: what the adopted workflow's graph says). */
    speaks?: 'sound' | 'text' | false
    /** The words said in the video, in place of the line the app picks from the reply ('' = nothing is said). */
    line?: string
    /** An ElevenLabs voice (id or name) to speak the line with, in place of whoever reads this character's replies. */
    voice?: string
    /** Which variant of the profile makes it, in place of what the conditions give; what the continued video was made with; numbers to try (VideoSetupChanges). */
    variant?: string
    continues?: string
    numbers?: Partial<VideoNumbers>
    /** One take or cuts, in place of the director's choice, for a new video in one part whose prompt the app writes. */
    shots?: VideoShots
    /** What happens in the video, in place of the director's account, for the same kind of video. */
    happens?: string
    /** What the camera does, in place of the director's decision, for the same kind of video: "still", or its one move in a sentence. */
    camera?: string
    /** The tags the video goes by, in place of the ones kept with the turn (VideoSetupChanges). */
    tags?: string[]
    /** A turn the lab made again, in place of a reply of the chat: the video is of its picture, and worded by the story models it was made with (labTurn). */
    turn?: TurnWithPicture
  },
  signal?: AbortSignal
): Promise<{ job: videos.VideoJob; picture: Buffer; more: videos.PartPlan[]; beats?: string[]; speech?: videos.VideoRun['speech']; variant?: Record<string, unknown>; direction?: VideoDirection; rulesets?: Record<string, unknown>; lineLeftOut?: string; pieces?: SceneVideo['pieces']; unguided?: string[]; notApplied?: string[] }> {
  if (!styled(chatId)) return inStyleOf(chatId, (c) => (changes.turn ? changes.turn.swipe : replyIn(c, messageId)), () => videoJobFor(chatId, messageId, changes, signal))
  if (namesModels(changes.turn?.models) && !trying.getStore()) return trying.run(true, () => videoJobFor(chatId, messageId, changes, signal))
  const { chat, char, swipe } = await labTurn(chatId, messageId, changes.turn)
  const image = swipe.image
  if (!image || !hasPicture(image)) throw new Error('This reply has no finished picture.')
  const all = storySettings(withStoryModels(await getSettings(), changes.turn?.models), char)
  if (changes.quality === 'high' && highLengthOf(all.video) <= 1) throw new Error(NO_HIGH_QUALITY)
  // prompts written for parts, rendered again: in those parts, whatever Settings say now
  const inParts = (changes.prompts?.filter((p) => typeof p === 'string' && p.trim()).length ?? 0) > 1
  const { settings, choice, notApplied } = await videoSetupFor(chat, all, swipe, image, inParts ? { ...changes, split: true } : changes, signal)
  const variant = choiceView(choice)
  const job = videoJobOf(settings, swipe, image, { workflow: changes.workflow, extendWorkflow: changes.extendWorkflow, end: changes.end, size: changes.size })
  if (!job.workflow) throw new Error(changes.end ? noEndWorkflow(settings, swipe, image, notApplied) : NO_VIDEO_WORKFLOW)
  // a clip longer than its model makes on this PC: said before anything is directed or written
  await videos.checkLength(job)
  if (changes.seed !== undefined) job.seed = changes.seed
  const picture = await pictureOf(chat, image)
  // the tags the video goes by: the caller's, or what the chat would use (the prompt and the pick of the line are written by them)
  const kind = await turnTagsFor(chat, swipe, image, settings, signal, changes.tags)
  const kindOf = { ...kindView(kind, packs.ofWorkflow(job.workflow)?.id), toldAs: packView(job.workflow) }
  // a workflow that is handed a spoken line: the line is spoken here, as the app does before it makes the pictures
  const { speaks, line, told } = await spokenFor(char, swipe, image, settings, job.workflow, { ...changes, tags: kind.tags }, signal)
  const speech = !line ? undefined : speaks === 'text' ? { text: line } : { text: line, audio: await spokenLine(settings, char, line, changes.voice) }
  // the line the video would have, when the workflow takes none (a later part of a video is given none anyway)
  const leftOut = {
    ...(!speaks && !changes.before?.length && (changes.line !== undefined ? changes.line.trim() : speechLineOf(swipe.content, speechSeconds(settings, swipe, image))) ? { lineLeftOut: lineLeftOut(job.workflow) } : {}),
    // what would have swapped in another checkpoint and was not applied (rule isolation, slice C)
    ...(notApplied?.length ? { notApplied } : {})
  }
  // the settings hold the length asked for (changes.parts), and a longer video made in one render is one part (videoSetupFor)
  const count = changes.prompt?.trim() || changes.before?.length ? 1 : videoPartsOf(settings, !!changes.end)
  // the sound of the whole video: every part it has, and the ones this job makes
  const withSound = async (written: string[]): Promise<void> => {
    if (!changes.sound) return
    const sound = videoSoundOf(settings, 'asked', undefined, typeof changes.sound === 'string' ? changes.sound : undefined)
    if (!sound) throw new Error(NO_SOUND_WORKFLOW)
    const motions = [...(changes.before ?? []), ...written]
    const seconds = (motions.length * (job.frames - 1)) / job.fps
    job.sound = { ...sound, prompt: changes.soundPrompt?.trim() || (await soundPromptFor(swipe, image, settings, motions, seconds, signal).catch(() => soundFallback(image, motions))) }
  }
  // prompts that are already written: rendered as they stand, every part
  const replayed = changes.prompts?.filter((p) => typeof p === 'string' && p.trim())
  if (replayed?.length) {
    job.prompt = replayed[0]
    await withSound(replayed)
    return { job, picture, more: replayed.slice(1).map((prompt, i) => ({ prompt, seed: changes.seeds?.[i] ?? randomSeed() })), speech, variant, rulesets: kindOf, ...leftOut }
  }
  if (count > 1) {
    const plan = await videoPlanFor(chat, swipe, image, settings, count, signal, undefined, told, { tags: kind.tags, runs: job.workflow })
    job.prompt = plan.prompts[0]
    await withSound(plan.prompts)
    return { job, picture, more: plan.prompts.slice(1).map((prompt) => ({ prompt, seed: randomSeed() })), beats: plan.beats, speech, variant, rulesets: kindOf, ...leftOut, ...piecesOf(plan.written) }
  }
  // a new video in one part, written by the app: directed first, as in the chat
  const direction = changes.prompt?.trim() || changes.before?.length || changes.end ? undefined : await videoDirectionOf(chat, swipe, image, settings, signal, changes.shots, changes.happens, changes.camera, job.workflow)
  const one = changes.prompt?.trim() ? undefined : await videoPromptFor(chat, swipe, image, settings, changes.before, signal, undefined, told, direction, kind.tags, changes.end ? (swipe.endImage?.prompt ?? '') : undefined, job.workflow)
  job.prompt = changes.prompt?.trim() || one!.prompt
  await withSound([job.prompt])
  return { job, picture, more: [], speech, variant, direction, rulesets: changes.prompt?.trim() ? undefined : kindOf, ...leftOut, ...(one ? piecesOf([one]) : {}) }
}

/**
 * What a new video of a picture would be made with now, worked out without writing or asking
 * anything: the profile (for the quality and the picture's alternate, numbers laid over), the workflow
 * that would run and the one that continues it, the number of parts, the frame size, and what it is
 * expected to take (videos.expectedSeconds, from what the same work took the last time). A lab trial
 * reads it for the values a change of a video value is a change from, and for its estimate.
 * A ruleset's workflow for the tags the turn keeps is laid over as videoSetupFor lays it. rulesets: a
 * ruleset may name another workflow for this turn, which only judging its tags would tell (the turn
 * keeps none; a workflow named or an end picture is never replaced by one).
 */
export async function videoNow(
  swipe: Swipe,
  picture: Pick<SceneImage, 'width' | 'height' | 'alternate'>,
  o: { quality?: VideoQuality; workflow?: string; extendWorkflow?: string; numbers?: Partial<VideoNumbers>; parts?: number; end?: boolean; sound?: boolean } = {}
): Promise<{ profile: VideoProfile; workflow: string; extendWorkflow?: string; parts: number; size: [number, number]; frames: number; seconds: number; rulesets: boolean }> {
  const all = await getSettings()
  const image = picture as SceneImage
  // as videoSetupFor: an alternate profile's workflows of another model than its own are not used, nor a ruleset's workflow of another checkpoint (rule isolation, slice C)
  const inForce = (await stylemodels.videoInForce(videos.cleanVideoSettings(all.video), { end: o.end })).video
  const length = partsAsked(o.parts)
  let settings: Settings = { ...all, video: videos.videoSettingsFor(inForce, o.quality, length) }
  const alternate = videoAlternateOf(swipe, image)
  // a ruleset's workflow, as videoSetupFor picks it: known now when the turn keeps its tags; judged only when a video is made otherwise
  const choosing = !o.workflow && !o.end && rulesets.anyVideoUse()
  if (choosing && swipe.tags) {
    const fits = await stylemodels.videoFits(videoProfileOf(settings, alternate).workflow)
    const uses = rulesets.usesFor([...swipe.tags, ...(alternate ? [alternate] : []), ...(o.quality === 'high' ? ['high-quality'] : [])], undefined, fits)
    if (uses.video && uses.from.video) settings = withVariant(settings, swipe, image, asVariant(uses.video, videos.clipTimes(inForce, o.quality, length)))
  }
  if (o.numbers && Object.values(o.numbers).some((v) => v !== undefined)) settings = { ...settings, video: videos.withProfileValues(settings.video, alternate, o.numbers) }
  const job = videoJobOf(settings, swipe, image, { workflow: o.workflow, extendWorkflow: o.extendWorkflow, end: o.end })
  if (o.sound) job.sound = videoSoundOf(settings, 'asked')
  const parts = videoPartsOf(settings, !!o.end)
  return {
    profile: videoProfileOf(settings, alternate),
    workflow: job.workflow,
    extendWorkflow: job.extend?.workflow,
    parts,
    size: [job.width, job.height],
    frames: job.frames,
    seconds: videos.expectedSeconds(job, parts),
    rulesets: choosing && !swipe.tags
  }
}

/**
 * What the app would have a voice workflow speak for a reply, with the settings in effect now: the
 * reply's text as it is spoken (the "what gets spoken" setting applied), the character's voice from
 * its card, and the job. workflow: a name to run in place of the adopted one (the lab trying a saved
 * workflow, whose graph it hands to sounds.speak as template). text: other words in place of the
 * reply's. The caller runs it wherever it likes; the chat is not touched.
 */
export async function voiceJobFor(chatId: string, messageId: string, changes: { workflow?: string; text?: string; seed?: number; chunk?: number; reply?: string } = {}): Promise<{ job: sounds.SpeakJob; character: string }> {
  const { chat, char } = await load(chatId)
  // reply: a reply that is in no chat (a lab trial wrote it), spoken as the chat's own reply would be
  const content = changes.reply ?? replyOf(chat, messageId).swipe.content
  const settings = await getSettings()
  const local = sounds.cleanSoundSettings(settings.sound).voice
  const workflow = changes.workflow || local.workflow
  if (!workflow) throw new Error('No voice workflow is set yet (set_sound: voiceWorkflow). Name a saved one to try (workflow).')
  const text = changes.text?.trim() || eleven.speechText(content, settings.eleven.narration)
  if (!text) throw new Error('This reply has nothing to speak.')
  return {
    job: { workflow, text, voice: await voiceSourceOf(char), seed: changes.seed ?? randomSeed(), chunk: changes.chunk ?? local.chunk, timeoutMinutes: local.timeoutMinutes, who: char.name },
    character: char.name
  }
}

/** What of a direction is worth laying side by side with another. */
const directionView = (d: DirectorOutput): Record<string, unknown> => ({ analysis: d.analysis, beat: d.beat, guidance: d.guidance, scene: d.scene, look: d.look, outfit: d.outfit, userRole: d.user_role || undefined, image: d.image })

/**
 * The director run again on a reply, as the turn stood when it was directed: with the director model
 * that is set, or with another one (model), which is how a model is tried for the job before it is
 * given it. Nothing is saved: the answer is the new direction, how long it took, what the model
 * reasoned, and the direction the reply has, for comparison.
 */
export async function redirect(chatId: string, messageId: string, model?: string, signal?: AbortSignal, think?: Thinking): Promise<Record<string, unknown>> {
  if (!styled(chatId)) return inStyleOf(chatId, (c) => replyIn(c, messageId), () => redirect(chatId, messageId, model, signal, think))
  const { chat, char } = await load(chatId)
  const { swipe, index } = replyOf(chat, messageId)
  // another model is tried with the thinking asked for, or with its own default
  const saved = model ? withStoryModels(await getSettings(), { director: model, thinking: think }) : await getSettings()
  const settings = storySettings(saved, char)
  const started = Date.now()
  const { out, raw, thinking, instructions, rules, held } = await runDirector({
    char,
    scene: swipe.sceneBefore ?? currentScene(chat, index),
    turns: history(chat, index + 1, settings.openrouter.historyMessages),
    pov: chat.povOverride ?? settings.comfy.defaultPov,
    // the card's own opening message was directed as the opening scene
    establishing: index === 0 && !swipe.model,
    video: !!swipe.withVideo,
    quality: swipe.videoQuality,
    guide: swipe.guide,
    picture: turnKindOf(swipe) === 'text' ? 'none' : swipe.guide?.shot ? 'asked' : undefined,
    direction: chat.direction,
    chatTags: chatTagsOf(chat, settings),
    // as the chat itself would direct it now: lines a second answer did not get in the reply before are not asked again
    futile: futileExpects(chat, index),
    model,
    settings: saved,
    signal
  })
  takeBrief(settings, out)
  return {
    model: model || settings.openrouter.directorModel,
    ...(model ? { thinkingAsked: think && think !== 'default' ? think : "the model's own default" } : {}),
    seconds: Math.round((Date.now() - started) / 1000),
    // how long the director's instructions were for this turn, and what it was given of the rule blocks
    instructionCharacters: instructions,
    rules: rulesView(rules),
    // the @expect lines of director.extra this direction was held to, and whether it meets each (what a second answer did: direction.image.rules.director.expected)
    heldTo: held.length ? held : swipe.guide?.shot?.trim() ? '(nothing: the owner directed this shot themselves, and no @expect line is held against their words)' : undefined,
    direction: directionView(out),
    reasoning: thinking.trim() ? clip(thinking.trim(), 4000) : undefined,
    // an answer that had to be repaired to be read is worth seeing as it came
    rawAnswer: clip(raw, 6000),
    directionOfTheReply: swipe.director ? directionView(swipe.director) : undefined,
    directedThenBy: 'the director model set at the time (not recorded with the reply)'
  }
}

// ---------------------------------------------------------------- for the lab: a whole turn made again
// Nothing here saves, emits or renders into a chat either. The turn that is made stands in a copy of
// the chat that exists only while it is made, and the caller keeps it wherever it likes.

/**
 * Other story models for a turn the lab makes again, in place of the ones set in Settings.
 * caption '': no caption writer of its own, so the director writes the caption itself.
 */
export interface StoryModels {
  writer?: string
  director?: string
  caption?: string
  /**
   * Whether the models named here think (on, off), for the jobs given one of them; absent: each
   * model's own default. A job left with the model of Settings keeps its Settings choice. Many local
   * models think by default, and on a long instruction can spend a whole reply's tokens on it.
   */
  thinking?: Thinking
}

/**
 * Settings with other story models, as if the owner had picked them in Settings: every call of the
 * job goes to the model named (the caption writer also words the video,
 * and does so here). A job given another model than its own thinks as models.thinking says, and
 * keeps that model's default when it says nothing, as a model tried with chat_direct does: the job's
 * Thinking choice was made for the model that is set. Never saved.
 */
function withStoryModels(settings: Settings, models: StoryModels = {}): Settings {
  const o = settings.openrouter
  const set = { writer: o.writerModel, director: o.directorModel, caption: o.imagePromptModel?.trim() ?? '' }
  const writer = models.writer?.trim() || set.writer
  const director = models.director?.trim() || set.director
  const caption = models.caption === undefined ? set.caption : models.caption.trim()
  if (writer === set.writer && director === set.director && caption === set.caption) return settings
  return {
    ...settings,
    openrouter: {
      ...o,
      writerModel: writer,
      directorModel: director,
      imagePromptModel: caption,
      writerThinking: writer === set.writer ? o.writerThinking : models.thinking,
      directorThinking: director === set.director ? o.directorThinking : models.thinking,
      captionThinking: caption === set.caption ? o.captionThinking : models.thinking
    }
  }
}

/**
 * Set while a lab call works with story models it named in place of the ones of Settings. A model
 * that is only tried on a turn is not one the owner used, so nothing is added to the recent models
 * of Settings while this is set (used): trying a model changes nothing there.
 */
const trying = new AsyncLocalStorage<true>()
const namesModels = (m: StoryModels | undefined): boolean => !!m && [m.writer, m.director, m.caption].some((v) => v !== undefined)

/** Records a model as used (the recent models of Settings), unless it is being tried. */
function used(model: string): void {
  if (!trying.getStore()) void touchModels(model).catch(() => undefined)
}

/**
 * A turn the lab made again (turnAgain), as its session keeps it: where in the chat it stands, the
 * variant that was made, and the story models the call named. It is in no chat.
 */
export interface TurnMadeAgain {
  chat: string
  /** The reply of the chat it was made in place of. None: the owner's latest message had no reply. */
  message?: string
  /** Where in the chat's messages the reply stands. */
  index: number
  swipe: Swipe
  models?: StoryModels
}

/** Such a turn handed back for a video of it, with its picture: that is in the lab's session, not in the chat's folder. */
export type TurnWithPicture = TurnMadeAgain & { picture: Buffer }

/** Pictures that are in no chat's folder: those of turns the lab made again. */
const picturesHeld = new WeakMap<SceneImage, Buffer>()
const hasPicture = (image: SceneImage): boolean => !!image.file || picturesHeld.has(image)
const pictureOf = async (chat: Chat, image: SceneImage): Promise<Buffer> => picturesHeld.get(image) ?? (await readFile(join(chatDir(chat.id), image.file!)))

/**
 * The chat as a turn made again sees it: everything before the reply, and the reply as that variant
 * alone. A copy: the chat itself is one object shared by everyone who loads it, and is not touched.
 */
function chatWith(chat: Chat, turn: Pick<TurnMadeAgain, 'index' | 'message' | 'swipe'>): Chat {
  return { ...chat, messages: [...chat.messages.slice(0, turn.index), { id: turn.message ?? `again-${turn.swipe.id}`, role: 'assistant', swipes: [turn.swipe], sel: 0, createdAt: turn.swipe.createdAt }] }
}

/**
 * A reply of a chat as a lab trial starts from it (src/lab/trial.ts): where it stands ("last": the
 * reply to the owner's latest message, as turnAgain reads it), the owner's message it answers, and a
 * copy of the variant on screen with its picture, if it has them. A copy: whatever is made of it
 * leaves the chat's own object, which everyone who loads the chat shares, as it was.
 */
export async function turnOnRecord(chatId: string, messageId: string | { index: number }): Promise<{ chat: string; character: string; index: number; message?: string; said?: string; turn?: TurnWithPicture | TurnMadeAgain }> {
  const { chat, char } = await load(chatId)
  const end = chat.messages.length - 1
  if (end < 0) throw new Error('This chat has no messages yet.')
  const index = typeof messageId === 'object' ? messageId.index : messageId === 'last' ? (chat.messages[end].role === 'user' ? end + 1 : end) : chat.messages.findIndex((m) => m.id === messageId)
  const at: Message | undefined = chat.messages[index]
  if (typeof messageId === 'string' && messageId !== 'last' && at?.role !== 'assistant') throw new Error('No reply with that id in this chat. chat_turns lists the replies that have a picture; "last" is the reply to the latest message of the owner.')
  const before = chat.messages[index - 1]
  const said = before?.role === 'user' ? (before.swipes[before.sel] ?? before.swipes[0])?.content : undefined
  const current = at?.role === 'assistant' ? (at.swipes[at.sel] ?? at.swipes[0]) : undefined
  const head = { chat: chat.id, character: char.name, index, message: at?.role === 'assistant' ? at.id : undefined, said }
  if (!current) return head
  const turn: TurnMadeAgain = { chat: chat.id, message: at!.id, index, swipe: structuredClone(current) }
  const image = turn.swipe.image
  if (!image || !current.image || !hasPicture(current.image)) return { ...head, turn }
  const picture = await pictureOf(chat, current.image).catch(() => undefined)
  return { ...head, turn: picture ? { ...turn, picture } : turn }
}

/** The turn a call of the lab's is about: a reply of the chat, or a turn it made again and hands back. */
async function labTurn(chatId: string, messageId: string, again?: TurnWithPicture): Promise<{ chat: Chat; char: Character; swipe: Swipe; message: Reply }> {
  const { chat, char } = await load(chatId)
  if (!again) {
    const { swipe, message } = replyOf(chat, messageId)
    return { chat, char, swipe, message }
  }
  if (again.chat !== chat.id) throw new Error(`That turn was made of another chat (${again.chat}).`)
  if (!again.swipe.image) throw new Error('That turn has no picture: it was sent as text, or it was stopped before its picture.')
  picturesHeld.set(again.swipe.image, again.picture)
  const stand = chatWith(chat, again)
  return { chat: stand, char, swipe: again.swipe, message: stand.messages[again.index] }
}

/** What a turn made again came to (turnAgain). */
export interface TurnAgain {
  turn: TurnMadeAgain
  /** What was made, as the lab is told. */
  view: Record<string, unknown>
  /**
   * The render job of its picture, and of the picture its first-and-last video ends on. None for a
   * turn sent as text, for one that stops after the caption, and when the director failed.
   */
  picture?: comfy.RenderJob
  lastPicture?: comfy.RenderJob
  /** It was sent with video: a video of its picture follows. */
  video: boolean
  /**
   * The @expect lines the direction and the caption were held to, as they were written by the rules in
   * effect for this turn, and whether each is met. Only the steps that were made here.
   */
  expects?: { direction?: { line: string; met: boolean }[]; caption?: { line: string; met: boolean }[] }
}

/**
 * The turn as far as it is made already (a lab trial: the steps before its earliest change come from
 * the turn's record, and what its variants share is made once): the swipe with its steps up to upTo,
 * which turnAgain takes as they are and does not make again.
 */
export interface TurnGiven {
  swipe: Swipe
  /**
   * reply: the swipe's reply stands. direction: its reply and its direction stand, and its caption is
   * written anew by the caption writer (with none, the director's caption stands: it is part of the direction).
   */
  upTo: 'reply' | 'direction'
}

/**
 * A copy of a swipe with what it has up to a step, and nothing after it: the steps after are made
 * anew. A caption that is to be written anew (recaption: there is a caption writer) is written from
 * the shot brief, or from the caption on record where there is no brief (as recaption does).
 */
function madeUpTo(s: Swipe, upTo: TurnGiven['upTo'], recaption: boolean): Swipe {
  const c = structuredClone(s)
  c.id = newSwipe().id
  c.status = 'done'
  c.error = undefined
  for (const k of ['calls', 'image', 'endImage', 'audio', 'audioStatus', 'audioError'] as const) delete c[k]
  if (upTo === 'reply') for (const k of ['director', 'directorRaw', 'directorThinking', 'sceneAfter', 'tags'] as const) delete c[k]
  else if (c.director && recaption) {
    const img = c.director.image
    img.brief = img.brief?.trim() || img.prompt?.trim() || undefined
    img.prompt = ''
    if (img.last) {
      img.last.brief = img.last.brief?.trim() || img.last.prompt?.trim() || undefined
      img.last.prompt = ''
    }
  }
  return c
}

/** A render job as the lab is told of it before the picture is there. */
const jobView = (job: comfy.RenderJob, img: SceneImage): Record<string, unknown> => ({
  mode: job.references?.length ? 'image-to-image' : 'text-to-image',
  referenceImages: job.references?.length ?? 0,
  size: `${job.width}x${job.height}`,
  seed: job.seed,
  ...(img.alternate ? { alternate: img.alternate } : {}),
  unet: job.unet,
  loras: job.loras,
  negative: job.negative
})

/**
 * A whole turn made again, as the chat makes one, without touching the chat: the writer answers what
 * the owner said, the director reads that reply and directs it, the caption writer captions the
 * picture. messageId: the reply to make again, or 'last' for the reply to
 * the owner's latest message (the chat's last reply, or the one a still unanswered message would
 * get). The turn is made the way the reply was sent (as text, with a picture, with a video; its
 * quality and the owner's direction), or as o.sentAs says, from the story as it stood before the
 * reply, by the story models of Settings or the ones o.models names.
 *
 * Nothing is rendered here: the answer has the render jobs, and the caller renders them wherever it
 * likes (and makes the video of a turn sent with one: videoJobFor takes the turn back). A writer
 * that fails throws. A director that fails does not: what the writer wrote is in the answer.
 */
export async function turnAgain(
  chatId: string,
  messageId: string,
  o: {
    models?: StoryModels
    sentAs?: TurnKind
    quality?: VideoQuality
    seed?: number
    /** The last step made: the reply, its direction, or its caption (no picture is set up). Absent: everything up to the render jobs. */
    stopAfter?: 'reply' | 'direction' | 'caption'
    /** Steps that are made already and are taken as they are (TurnGiven). */
    given?: TurnGiven
    /** The owner's message the reply answers, in other words than the chat has (a lab trial trying a word of it). */
    said?: string
    /** The tags the caption is written by, in place of the turn's own (as recaption takes them). */
    tags?: string[]
    /** Where the turn stands when it is no reply of the chat (a turn the lab made again, which keeps its place): messageId is then not read. */
    at?: { index: number; message?: string }
    /** The owner's direction for a turn the chat has no reply of yet (a lab trial's script: a message sent with a direction, as send takes it). A reply on record keeps its own. */
    guide?: TurnGuide
  },
  signal: AbortSignal
): Promise<TurnAgain> {
  // a whole turn made again is new for the chat: in its style; a turn made on from given steps, in the style they were made in
  if (!styled(chatId)) return inStyleOf(chatId, () => o.given?.swipe, () => turnAgain(chatId, messageId, o, signal))
  if (namesModels(o.models) && !trying.getStore()) return trying.run(true, () => turnAgain(chatId, messageId, o, signal))
  const { chat, char } = await load(chatId)
  const end = chat.messages.length - 1
  if (end < 0) throw new Error('This chat has no messages yet.')
  const index = o.at ? o.at.index : messageId === 'last' ? (chat.messages[end].role === 'user' ? end + 1 : end) : chat.messages.findIndex((m) => m.id === messageId)
  const at: Message | undefined = chat.messages[index]
  const original: Message | undefined = o.at ? (o.at.message && at?.id === o.at.message ? at : undefined) : at
  if (!o.at && messageId !== 'last' && original?.role !== 'assistant') throw new Error('No reply with that id in this chat. chat_turns lists the replies that have a picture; "last" is the reply to the latest message of the owner.')
  if (o.at && (index < 0 || index > chat.messages.length)) throw new Error(`The chat has no place ${index + 1} any more: it is ${chat.messages.length} messages long.`)
  const current = original && (original.swipes[original.sel] ?? original.swipes[0])
  // the card's own opening message was never written by a model, and answers nothing
  if (index === 0 && current && !current.model && !o.given) throw new Error("This is the chat's opening message: the card's own text, which no writer wrote and which answers nothing the owner said. Nothing was made. chat_direct directs its scene again.")

  // steps that are made already: taken as they are, and what comes after them is made anew
  const saved = await getSettings()
  const all = withStoryModels(saved, o.models)
  const settings = storySettings(all, char)
  const m = settings.openrouter
  const separate = !!m.imagePromptModel?.trim()
  // without a caption writer of its own the director writes the caption in its own call: a direction that is given keeps its caption then
  const given = o.given ? madeUpTo(o.given.swipe, o.given.upTo, separate) : undefined
  if (o.given?.upTo === 'direction' && !given?.director) throw new Error('The turn given has no direction to go on from.')
  // made the way the reply was sent, unless the caller says otherwise
  const kind: TurnKind = o.sentAs ?? (given ? turnKindOf(given) : current ? turnKindOf(current) : 'image')
  const swipe = given ?? newSwipe()
  swipe.kind = kind
  if (!given || o.sentAs || o.quality) {
    swipe.withVideo = kind === 'video' || undefined
    swipe.videoQuality = kind === 'video' && (o.quality ?? (given ?? current)?.videoQuality) === 'high' ? 'high' : undefined
  }
  const guide = given ? given.guide : current?.guide ? cleanGuide(structuredClone(current.guide), kind) : o.guide ? cleanGuide(structuredClone(o.guide), kind) : undefined
  if (guide && !given) swipe.guide = guide
  const firstLast = kind === 'video' && !!guide?.firstLast
  if (kind === 'video') await checkVideoTurn(swipe.videoQuality === 'high', guide)

  keepStyle(swipe)
  const turn: TurnMadeAgain = { chat: chat.id, message: original?.id, index, swipe, models: namesModels(o.models) ? o.models : undefined }
  const stand = chatWith(chat, turn)
  // the owner's message in other words: in the copy of the chat the turn is made in, never in the chat
  if (o.said !== undefined) {
    const asked = stand.messages[index - 1]
    if (asked?.role !== 'user') throw new Error('The message before this reply is not one the owner wrote, so there is no message of theirs to put in other words.')
    stand.messages[index - 1] = { ...asked, swipes: asked.swipes.map((s, i) => (i === asked.sel ? { ...s, content: o.said! } : s)) }
  }
  const scene = currentScene(stand, index)
  if (!swipe.sceneBefore) swipe.sceneBefore = scene
  const expects: NonNullable<TurnAgain['expects']> = {}

  let directorFailed: string | undefined
  let captionFailed: string | undefined
  let lastCaptionFailed: string | undefined
  let picture: comfy.RenderJob | undefined
  let lastPicture: comfy.RenderJob | undefined
  let noPicture: string | undefined
  // its calls to the text models are counted step by step, as a turn's are (calls.ts)
  await calls.turn(swipe, async () => {
    // 1. the writer, unless the reply is given
    if (!given) {
      swipe.status = 'writing'
      swipe.model = m.writerModel
      try {
        await planReply(stand, char, settings, index, swipe, scene, signal)
        calls.begin('writer')
        const { text, truncated } = await calls.step('writer', () => or.stream(writerRequest(stand, char, settings, index, swipe, scene, signal), () => undefined))
        swipe.content = cleanReply(text, char.name)
        swipe.truncated = truncated || undefined
      } catch (e) {
        if (signal.aborted) throw e
        throw new Error(`The writer (${m.writerModel}) failed, so nothing was made: ${errText(e)}`)
      }
      if (!swipe.content) throw new Error(`The writer (${m.writerModel}) returned an empty reply, so nothing was made.`)
    }
    if (o.stopAfter === 'reply') {
      swipe.status = 'done'
      return
    }

    // 2. the director, on what was written, unless the direction is given
    let out: DirectorOutput
    if (o.given?.upTo === 'direction' && swipe.director) out = swipe.director
    else {
      swipe.status = 'directing'
      try {
        const directed = await runDirector({ ...directorRequest(stand, char, settings, index, swipe, scene), settings: all, signal })
        out = directed.out
        takeBrief(settings, out)
        swipe.director = out
        swipe.directorRaw = directed.raw
        swipe.directorThinking = keptThinking(directed.thinking)
        swipe.sceneAfter = sceneFrom(out)
        recordTags(stand, swipe, settings)
        expects.direction = directed.held
      } catch (e) {
        if (signal.aborted) throw e
        directorFailed = errText(e)
        swipe.status = 'error'
        swipe.error = `The reply is written, but the scene update failed: ${directorFailed}`
        return
      }
    }
    if (o.stopAfter === 'direction') {
      swipe.status = 'done'
      return
    }

    // 3. the caption, and what the picture is made with
    if (kind === 'text') noPicture = 'none: the turn was sent as text, and a turn sent as text has no picture'
    else if (!out.image.prompt && !out.image.brief) noPicture = 'none: the director wrote neither a caption nor a brief for a picture'
    else {
      const caption = await captionFor(stand, char, swipe, false, {
        settings: all,
        signal,
        failed: (e) => (captionFailed = errText(e)),
        tried: o.tags,
        held: (rules, written) => (expects.caption = rules.expects.map((e) => ({ line: expectLabel(e), met: meets(e, written) })))
      })
      const drafted = (c: string, last: boolean): PictureDraft =>
        draftPicture(stand, char, swipe, all, {
          prompt: c,
          aspect: out.image.aspect,
          alternate: last ? out.image.last?.alternate : out.image.alternate,
          // the last picture takes the seed of the first, as in the chat
          seed: last ? (swipe.image?.seed ?? o.seed) : o.seed,
          view: last ? (out.image.last?.view ?? out.image.view) : out.image.view,
          withUser: out.image.user,
          withCharacter: charIsSubject(out.image)
        })
      if (!caption) noPicture = 'none: no caption came of the direction'
      else if (o.stopAfter === 'caption') noPicture = 'not rendered: this call stops after the caption (stopAfter)'
      else {
        // what a picture needs of ComfyUI before it renders (its reference images) can fail: the turn's text stays
        const draft = drafted(caption, false)
        swipe.image = draft.img
        try {
          picture = await pictureJob(char, all, draft)
        } catch (e) {
          if (signal.aborted) throw e
          swipe.image = undefined
          noPicture = `not made: the picture could not be set up (${errText(e)})`
        }
      }
      // a video from a first picture to a last one: the last picture's caption is written knowing the first
      if (caption && firstLast && out.image.last) {
        const lastCaption = await captionFor(stand, char, swipe, true, { settings: all, signal, failed: (e) => (lastCaptionFailed = errText(e)) })
        if (lastCaption && picture) {
          const draft = drafted(lastCaption, true)
          swipe.endImage = draft.img
          try {
            lastPicture = await pictureJob(char, all, draft)
          } catch (e) {
            if (signal.aborted) throw e
            swipe.endImage = undefined
          }
        }
      }
    }
    swipe.status = 'done'
  })

  const d = swipe.director
  const before = chat.messages[index - 1]
  const said = before?.role === 'user' ? (before.swipes[before.sel] ?? before.swipes[0])?.content : undefined
  const flow = flowOf({ chat: stand, message: stand.messages[index], index, swipe, settings: all })
  const failedAs = (what: string, why: string | undefined): string | undefined => (why ? `${what} failed (${why}): the director's brief stands in as the caption.` : undefined)
  const view: Record<string, unknown> = {
    chat: chat.id,
    character: char.name,
    position: index + 1,
    inPlaceOf: original ? `message ${original.id}, the reply at position ${index + 1} of the chat, which stays as it is` : "no reply: the owner's latest message has none in the chat, and this is the reply it would get",
    answers: said !== undefined ? clip(said, 1500) : "(nothing the owner wrote: the message before it is the character's own, and the reply carries the story on)",
    sentAs: kind,
    sentAsBy: o.sentAs ? 'you (sentAs)' : current ? 'the reply of the chat: it was sent this way' : 'the default: the message has no reply in the chat yet',
    videoQuality: kind === 'video' ? (swipe.videoQuality ?? 'standard') : undefined,
    ownerDirection: guide,
    viewpoint: chat.povOverride ?? settings.comfy.defaultPov,
    // who did which job: the model named in the call, or the one set in Settings
    models: {
      writer: { model: m.writerModel, chosenBy: o.models?.writer?.trim() ? 'you (writer)' : 'Settings' },
      director: { model: m.directorModel, chosenBy: o.models?.director?.trim() ? 'you (director)' : 'Settings' },
      caption: {
        model: separate ? m.imagePromptModel.trim() : `(none of its own: the director, ${m.directorModel}, writes the caption in its own call and words the video)`,
        chosenBy: o.models?.caption !== undefined ? 'you (caption)' : 'Settings'
      }
    },
    reply: clip(swipe.content, 6000),
    replyCutOff: swipe.truncated ? 'The writer reached its token limit before it had finished (writerMaxTokens in Settings).' : undefined,
    directorFailed: directorFailed ? `The director (${m.directorModel}) failed, so the turn has no direction, caption or picture: ${directorFailed}` : undefined,
    // the caption and the last caption stand by themselves below
    direction: d && { ...directionView(d), image: { ...d.image, prompt: undefined, last: d.image.last && { ...d.image.last, prompt: undefined } } },
    tags: d ? (swipe.tags ?? '(none)') : undefined,
    caption: d?.image.prompt || undefined,
    captionWrittenBy: d?.image.prompt ? (separate ? `the caption writer (${m.imagePromptModel.trim()}), from the director's brief` : `the director itself (${m.directorModel}), in its own call`) : undefined,
    captionFailed: failedAs(`The caption writer (${m.imagePromptModel?.trim() || m.directorModel})`, captionFailed),
    lastCaption: d?.image.last?.prompt || undefined,
    lastCaptionFailed: failedAs('The caption writer, on the last picture,', lastCaptionFailed),
    picture: picture && swipe.image ? jobView(picture, swipe.image) : d ? noPicture : undefined,
    lastPicture: lastPicture && swipe.endImage ? jobView(lastPicture, swipe.endImage) : undefined,
    // what each step's calls to its text model came to, as chat_turn_flow shows them for a turn of the chat
    steps: flow.steps
      .filter((s) => s.kind === 'model')
      .map((s) => ({ step: s.title, model: s.model, calls: s.use?.calls, seconds: s.use?.seconds, tokensRead: s.use?.promptTokens, tokensWritten: s.use?.completionTokens, cost: s.use?.cost, answeredOnceMore: s.retried && { why: s.retried.why, outcome: s.retried.outcome } })),
    textTotals: flow.totals,
    // the reply the chat has, for comparison, and who made it where that was kept with it
    inTheChat: current && {
      reply: clip(current.content, 3000),
      caption: current.image?.prompt ?? current.director?.image.prompt ?? undefined,
      models: { writer: current.model, director: current.calls?.find((c) => c.step === 'director')?.model, caption: current.calls?.find((c) => c.step === 'caption')?.model }
    }
  }
  return { turn, view, picture, lastPicture, video: kind === 'video' && !directorFailed, expects }
}
