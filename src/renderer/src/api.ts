import type {
  Aspect,
  AssistField,
  AssistMode,
  Character,
  CharacterImageCandidate,
  CharacterImageKind,
  CharacterImageProgress,
  Chat,
  ChatSummary,
  ComfyModelLists,
  Balance,
  ComfyStatus,
  DirectorStreamEvent,
  LocalServerInfo,
  ElevenModel,
  ElevenVoice,
  Flourish,
  ImagePreviewEvent,
  ImageProgressEvent,
  KeyStatus,
  ORModel,
  PersonaDraft,
  NotifyRecord,
  PushDevice,
  Pov,
  ReferenceSource,
  ReferenceView,
  SceneState,
  Settings,
  TurnFlow,
  StreamEvent,
  ReviseResult,
  FormUpdateResult,
  SoundWorkflowInfo,
  VariantSpec,
  VideoPreviewEvent,
  VideoProgressEvent,
  VideoWorkflowInfo
} from '../../shared/types'
import type { HideFrom, PictureTag, Rating, ScreenCriteria, ScreenSaid, ScreenStatus } from '../../shared/screen'
import { readNumber, type Heard } from './eventnumbers'
import type { DecisionModelInfo, TurnGuide, TurnKind, VideoQuality } from '../../shared/types'
import type { ResourceList, ResourceMark } from '../../shared/resources'
import type { TurnRecipes } from '../../shared/recipe'
import type { LabTransfer, LabTransferEvent } from '../../shared/lab'
import type { LabOffersView, LabPin } from '../../shared/offers'
import type { LabAccountEvent, LabOfferEvent } from '../../shared/lab'
import type { LabConfig, LabDecisions, LabImage, LabImageEvent, LabItemEvent, LabPeg, LabPegEvent, LabProgressEvent, LabRating, LabSession, LabSessionSummary, LabSetup, LabStatusEvent, LabStreamEvent, LabTrialCard, LabTrialEvent, LabVerdict } from '../../shared/lab'
import type { ModelPreset, PresetFetchEvent, PresetProgressEvent, PresetSection, PresetView } from '../../shared/presets'
import type { StyleFileEntry, StyleImportCheck, StyleImportChoices } from '../../shared/stylefile'
import type { RuleBlockView, RulesetLibrary, RulesetLora, RulesetVideo } from '../../shared/rulesets'
import type { ShotTestView } from '../../shared/types'
import type { ShotCard } from '../../shared/shots'
import type { Style, StyleImage, StylePrivacy, StyleVideo } from '../../shared/styles'
import type { OpeningSource, PackInput, PackList } from '../../shared/packs'
import type { ModelRulesView, OwnerWriteResult } from '../../shared/modelrules'
import type { PictureWorkflowInfo } from '../../shared/types'
import type { PictureOptions, StyleOverview, StyleRules, StylesOverview } from '../../shared/stylepage'
export type { PictureOptions, StyleOverview, StyleRules, StylesOverview }
import type { OnboardingState } from '../../shared/onboarding'

/**
 * The browser side of the app talks to the Scene Chat server on the desktop:
 * calls go over HTTP, live updates (streamed text, previews, progress) arrive over Server-Sent Events.
 * The interface matches what the UI used under Electron, so components call `window.api` as before.
 */

export class AuthRequired extends Error {
  constructor() {
    super('Access key required')
  }
}

let onAuthRequired: () => void = () => undefined
export const setAuthHandler = (fn: () => void): void => void (onAuthRequired = fn)

async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const res = await fetch(`/api/call/${encodeURIComponent(channel)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ args })
  }).catch(() => {
    throw new Error('Cannot reach the Scene Chat server on your desktop. Is it running?')
  })
  if (res.status === 401) {
    onAuthRequired()
    throw new AuthRequired()
  }
  const body = (await res.json().catch(() => ({}))) as { result?: T; error?: string }
  if (!res.ok) throw new Error(body.error ?? `Server error ${res.status}`)
  return body.result as T
}

async function upload<T>(path: string, file: File, params: Record<string, string>): Promise<T> {
  const q = new URLSearchParams({ ...params, name: file.name })
  const res = await fetch(`${path}?${q}`, { method: 'PUT', body: file, headers: { 'Content-Type': 'application/octet-stream' } })
  if (res.status === 401) {
    onAuthRequired()
    throw new AuthRequired()
  }
  const body = (await res.json().catch(() => ({}))) as { result?: T; error?: string }
  if (!res.ok) throw new Error(body.error ?? `Upload failed (${res.status})`)
  return body.result as T
}

export async function submitAccessKey(key: string): Promise<boolean> {
  const res = await fetch('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) })
  return res.ok
}

// ---------------------------------------------------------------- live events (SSE)

type Listener = (payload: never) => void
const listeners = new Map<string, Set<Listener>>()
const reconnectHooks = new Set<() => void>()
let source: EventSource | undefined
/** The stream failed since the page last caught up: read everything again when it is back. */
let dropped = false
/** Where the server's numbers stood at the last event this page was given (server/events.ts): its run, and the number. */
let heard: Heard | undefined
/** When the stream last said anything, a tick included. */
let lastFrame = 0
/** When the page went out of sight (a phone put it to sleep, another tab); 0 while it is on screen. */
let hiddenAt = 0

/**
 * A device that has not entered its access key yet is refused the event stream, and the browser does
 * not retry a refused stream. Call this once access is granted, or live updates never start.
 */
export function ensureEvents(): void {
  if (!source || source.readyState === EventSource.CLOSED) connectEvents()
}

/**
 * Every page that shows something it read once and keeps current by events reads it again
 * (onReconnect): the stream dropped, or it skipped a number, or it came from a server that restarted.
 */
function catchUp(): void {
  dropped = false
  for (const fn of reconnectHooks) fn()
}

/** A stream the browser gave up on is opened again after this long, twice as long each time it fails, up to a minute. */
let retryMs = 2000
let retryTimer: ReturnType<typeof setTimeout> | undefined

export function connectEvents(): void {
  source?.close()
  clearTimeout(retryTimer)
  lastFrame = Date.now()
  const es = new EventSource('/events')
  source = es
  es.onerror = () => {
    dropped = true
    // the browser retries a stream that broke off by itself, but not one that was refused or never reached
    // the server (an access key not yet given, the server down, the phone with no network yet): this page does
    if (es.readyState !== EventSource.CLOSED || source !== es) return
    clearTimeout(retryTimer)
    retryTimer = setTimeout(() => source === es && connectEvents(), retryMs)
    retryMs = Math.min(retryMs * 2, 60_000)
  }
  es.onmessage = (ev) => {
    lastFrame = Date.now()
    retryMs = 2000
    const { channel, payload } = JSON.parse(ev.data) as { channel: string; payload: never }
    // the server numbers every event that is not superseded by the next one: a page that did not hear
    // each of them missed something, and a stream that opens says where they stand (hello)
    const read = readNumber(heard, channel, ev.lastEventId)
    heard = read.heard
    const missed = read.missed || (channel === 'hello' && dropped)
    if (channel !== 'hello' && channel !== 'tick') for (const fn of listeners.get(channel) ?? []) fn(payload)
    if (missed) catchUp()
  }
}

/**
 * A phone that puts the page to sleep can leave its stream open but dead, or hand it back with what it
 * had buffered and nothing after: when the page comes back into sight after a while, it opens a fresh
 * stream, whose hello says whether anything was missed meanwhile. A page in sight whose stream has said
 * nothing for longer than two ticks does the same.
 */
function watchStream(): void {
  const AWAY_MS = 3000
  const SILENT_MS = 50_000
  const fresh = (): void => {
    if (source) connectEvents()
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') return void (hiddenAt = Date.now())
    const away = hiddenAt ? Date.now() - hiddenAt : 0
    hiddenAt = 0
    if (away >= AWAY_MS || Date.now() - lastFrame > SILENT_MS || source?.readyState === EventSource.CLOSED) fresh()
  })
  // brought back from the browser's page cache, or the network came back
  window.addEventListener('pageshow', (e) => e.persisted && fresh())
  window.addEventListener('online', fresh)
  setInterval(() => {
    if (document.visibilityState === 'visible' && source && Date.now() - lastFrame > SILENT_MS) {
      dropped = true
      fresh()
    }
  }, 10_000)
}
watchStream()

/**
 * The chats and characters this page asked the server to delete. The server tells every page of a deletion (chat:deleted,
 * char:deleted); the page that asked for it has its own way out of what it deleted, so it is not told again (store.ts).
 */
const deletedHere = new Set<string>()
export const deletedOnThisPage = (id: string): boolean => deletedHere.has(id)

function on<T>(channel: string, fn: (payload: T) => void): () => void {
  if (!listeners.has(channel)) listeners.set(channel, new Set())
  listeners.get(channel)!.add(fn as Listener)
  return () => listeners.get(channel)?.delete(fn as Listener)
}

export const onReconnect = (fn: () => void): (() => void) => {
  reconnectHooks.add(fn)
  return () => reconnectHooks.delete(fn)
}

export interface AppInfo {
  urls: string[]
  accessKey: string
  link?: string
  qr?: string
  devices: number
}

/** What the Notifications tab shows: the devices that have them on, and what a phone needs before it can. */
export interface PushInfo {
  /** The server's key a browser subscribes with. */
  publicKey: string
  devices: PushDevice[]
  /** What became of the last notifications, newest first, since the server started. */
  recent: NotifyRecord[]
  /** The app over https, with the certificate it made itself; absent when https is not running. */
  https?: {
    port: number
    urls: string[]
    /** The https address with the access key, and its QR code. */
    link?: string
    qr?: string
    /** Where a phone fetches the certificate to trust (over plain http), and its QR code. */
    certLink?: string
    certQr?: string
    /** The certificate's name as a phone lists it, and its fingerprint. */
    caName: string
    fingerprint: string
  }
  /** Why https is not running, when it is not. */
  httpsError?: string
}

export const api = {
  /** Notifications: this browser's subscription, and the list of devices that have them on. */
  push: {
    info: () => call<PushInfo>('push:info'),
    subscribe: (subscription: PushSubscriptionJSON, label: string) => call<PushDevice>('push:subscribe', subscription, label),
    /** By the device's id in the list, or by a subscription's address. */
    unsubscribe: (idOrEndpoint: string) => call<void>('push:unsubscribe', idOrEndpoint),
    /** Sends a test notification to one device (by id) or to all of them. */
    test: (id?: string) => call<{ sent: number; failed: string[] }>('push:test', id)
  },
  settings: {
    get: () => call<Settings>('settings:get'),
    save: (patch: Partial<Settings>) => call<Settings>('settings:save', patch)
  },
  keys: {
    status: () => call<KeyStatus>('keys:status'),
    set: (name: 'openrouter' | 'eleven' | 'local', value: string) => call<KeyStatus>('keys:set', name, value)
  },
  /** Models on your own hardware, behind a server that speaks the OpenAI API. */
  local: {
    /** What answers at an address: the kind of server and its models. null when nothing there does. */
    inspect: (url: string) => call<LocalServerInfo | null>('local:inspect', url),
    /** The local servers that answer right now at the usual addresses on the desktop. */
    detect: () => call<LocalServerInfo[]>('local:detect')
  },
  chars: {
    list: () => call<Character[]>('chars:list'),
    blank: () => call<Character>('chars:blank'),
    save: (c: Character) => call<Character>('chars:save', c),
    pictureTags: (id: string, files: { what: string; file: string }[]) => call<PictureTag[]>('chars:pictureTags', id, files),
    tagPicture: (id: string, file: string, rating: Rating | null) => call<void>('chars:tagPicture', id, file, rating),
    remove: (id: string) => {
      deletedHere.add(id)
      return call<void>('chars:delete', id)
    },
    importCards: async (files: File[]) => {
      const out: Character[] = []
      for (const f of files) out.push(await upload<Character>('/api/upload/card', f, {}))
      return out
    },
    uploadAvatar: (c: Character, file: File) => upload<Character>('/api/upload/avatar', file, { id: c.id }),
    /** A recording of the character's voice, for a voice workflow on this PC that clones one. The card must be saved first. */
    uploadVoice: (c: Character, file: File) => upload<Character>('/api/upload/voice', file, { id: c.id }),
    /** Takes that recording away again. */
    dropVoice: (id: string) => call<Character | undefined>('chars:dropVoice', id),
    assist: (c: Character, field: AssistField, mode: AssistMode) => call<string>('chars:assist', c, field, mode),
    /**
     * A whole card written from one prompt; an unsaved draft for the editor. who: who you are to this
     * character. The card is then written for that, and the draft comes with your persona for it.
     */
    generate: (prompt: string, flourish: Flourish, who?: string) => call<Character>('chars:generate', prompt, flourish, who),
    makeVariant: (spec: VariantSpec) => call<Character>('chars:makeVariant', spec),
    revise: (c: Character, instruction: string, replacement: string) => call<ReviseResult>('chars:revise', c, instruction, replacement),
    formUpdate: (c: Character, version: number) => call<FormUpdateResult>('chars:formUpdate', c, version),
    renderImage: (id: string, kind: CharacterImageKind, source?: ReferenceSource, freshSeed?: boolean) =>
      call<CharacterImageCandidate>('chars:renderImage', id, kind, source, freshSeed),
    adoptImage: (id: string, candidate: CharacterImageCandidate) => call<Character>('chars:adoptImage', id, candidate),
    discardImage: (id: string, file: string) => call<void>('chars:discardImage', id, file)
  },
  persona: {
    /** A persona written from a prompt: the default one, or (given a card) the one for that character. Nothing is saved. */
    generate: (prompt: string, card?: Character) => call<PersonaDraft>('persona:generate', prompt, card),
    /** The default persona's reference image, from its saved physical description. */
    renderImage: (freshSeed?: boolean) => call<CharacterImageCandidate>('persona:renderImage', freshSeed),
    adoptImage: (candidate: CharacterImageCandidate) => call<Settings>('persona:adoptImage', candidate),
    discardImage: (file: string) => call<void>('persona:discardImage', file)
  },
  /** The library of tags and rulesets (shared/rulesets.ts): the lab writes it, the owner picks tags out of it. */
  /** The styles there are, the default one first (shared/styles.ts). */
  styles: {
    list: () => call<Style[]>('styles:list'),
    /** The Styles page's list: every style with what it is made with and who is in it. */
    overview: () => call<StylesOverview>('styles:overview'),
    /** What each step of a turn in a style is told, level by level, with where each text is edited. */
    rules: (id: string, tags?: string[]) => call<StyleRules>('styles:rules', id, null, tags ?? []),
    /** A new style with this name; it gets a tag of its own for its own rules. */
    create: (name: string) => call<Style>('styles:create', name),
    /** A style's name, sentence, or what it is made with (image, video: null takes them away). */
    save: (change: { id: string; name?: string; about?: string; image?: StyleImage | null; video?: StyleVideo | null; privacy?: StylePrivacy | null }) => call<Style>('styles:save', change),
    /** A copy under a new name, with a tag and own rules of its own. */
    duplicate: (id: string, name: string) => call<Style>('styles:duplicate', id, name),
    /** Removes a style (not the default one). Resolves with how many chats and characters named it. */
    remove: (id: string) => call<{ removed: string; chats: number; cards: number; settings: boolean; styles: Style[] }>('styles:remove', id),
    /** Writes one part of the style's own rules (key: the version for one family or pack, for the caption and video parts). */
    writeOwn: (id: string, part: string, text: string, key?: string) => call<{ style: Style; tag: string; madeTag: boolean }>('styles:writeOwn', id, part, text, key),
    clearOwn: (id: string, part: string, key?: string) => call<{ style: Style }>('styles:clearOwn', id, part, key),
    /** Writes a style as a file into the folder of style files (slice 6 of styles). */
    exportFile: (id: string) => call<{ file: string; path: string }>('styles:export', id),
    /** The style files in that folder. */
    files: () => call<StyleFileEntry[]>('styles:files'),
    /** What a style file (its name in the folder, or its text) would do here, with the choices given. Nothing is written. */
    check: (file: string, choices?: StyleImportChoices) => call<StyleImportCheck>('styles:check', file, choices),
    /** Brings a style file in with the choices given: whole, or not at all. */
    importFile: (file: string, choices?: StyleImportChoices) => call<{ style: Style; check: StyleImportCheck; packs: string[]; adopted: string[]; tag: string }>('styles:import', file, choices),
    /** A style made of a model preset (the preset stays as it is); existed: it was made before, and nothing new was. */
    fromPreset: (id: string) =>
      call<{ style: Style; existed: boolean; adopted: string[]; renamed: Record<string, string>; notCarried: string[]; wording: { block: string; level: string }[] }>('styles:fromPreset', id)
  },
  /** The model packs, with their families (for their names). */
  packs: {
    list: () => call<PackList>('packs:list'),
    /** Starts the download of a pack's missing model files that name a place to fetch them from. */
    fetch: (id: string) => call<{ started: string[]; cannot: string[] }>('packs:fetch', id),
    /** The rules written for each model, per input type, and the archive (rule isolation, slice D). */
    rules: () => call<ModelRulesView>('packs:rules'),
    /** Your own edit of a model's text: written without a trial, and marked untested on that model. */
    ownerWrite: (pack: string, block: string, input: PackInput, text: string) => call<OwnerWriteResult>('packs:ownerWrite', pack, block, input, text),
    /** Takes a model's text away: that model is told nothing of it for that input type then. */
    ownerClear: (pack: string, block: string, input: PackInput) => call<{ model: string; key: string; before: number }>('packs:ownerClear', pack, block, input),
    /** Copies texts into a model, from the archive (archive, archive:family:<id>) or from another model: each copy is untested there. */
    copy: (o: { from: string; to: string; input?: PackInput; fromInput?: PackInput; blocks?: string[]; overwrite?: boolean }) =>
      call<{ model: string; written: { key: string; characters: number; before?: number }[]; leftOut: { block: string; why: string }[] }>('packs:copy', o),
    /** Where a video model's opening comes from: caption (the picture prompt word for word) or converted. */
    opening: (pack: string, source: OpeningSource) => call<{ model: string; was: string; now: string }>('packs:opening', pack, source)
  },
  rulesets: {
    get: () => call<RulesetLibrary>('rulesets:get'),
    /** Sets what a ruleset uses. model '' and video null take them away; loras replaces the list. Resolves with the library as it is then. */
    setUses: (tags: string[], change: { model?: string; loras?: RulesetLora[]; video?: RulesetVideo | null }) => call<RulesetLibrary>('rulesets:setUses', tags, change),
    /** Makes the ruleset of these tags (they have to exist). Resolves with the library as it is then. */
    create: (tags: string[], about?: string) => call<RulesetLibrary>('rulesets:create', tags, about),
    remove: (tags: string[]) => call<RulesetLibrary>('rulesets:remove', tags),
    /** Makes or changes an alternate (shared/alternates.ts); an extra given as "" or "-" is taken away. Resolves with the library as it is then. */
    saveAlternate: (change: { name: string; about: string; when: string; video?: string; otherwise?: string; private?: boolean; check?: string }) => call<RulesetLibrary>('alternates:save', change),
    /** Removes an alternate no ruleset is of. */
    removeAlternate: (name: string) => call<RulesetLibrary>('alternates:remove', name),
    /** The wording the app ships with for each step, as it stands. */
    blocks: () => call<RuleBlockView[]>('rules:list'),
    /** The kinds of shot a turn sent with video is filmed as: the cards of the shot library, as the lab wrote them. */
    shots: () => call<ShotCard[]>('shots:list'),
    /** The saved test videos of the cards, newest run first. */
    shotTests: () => call<ShotTestView[]>('shots:tests'),
    /** Your own verdict on a test video ('pass', 'fail', or null to take it back). Resolves with the tests as they are then. */
    judgeShot: (run: string, scene: string, verdict: 'pass' | 'fail' | null) => call<ShotTestView[]>('shots:judge', run, scene, verdict),
    /** Puts a block the lab rewrote back to the original. Resolves with the blocks as they are then. */
    resetBlock: (id: string) => call<RuleBlockView[]>('rules:reset', id)
  },
  chats: {
    list: (characterId?: string) => call<ChatSummary[]>('chats:list', characterId),
    get: (id: string) => call<Chat | undefined>('chats:get', id),
    /** A new chat, in the style given (by id), else in its character's default style, else the app's. */
    create: (characterId: string, style?: string) => call<Chat>('chats:create', characterId, style),
    remove: (id: string) => {
      deletedHere.add(id)
      return call<void>('chats:delete', id)
    },
    rename: (id: string, title: string) => call<void>('chats:rename', id, title),
    setPov: (id: string, pov: Pov) => call<void>('chats:setPov', id, pov),
    /** The tags of a chat: what kind of story it is. null: it follows the default in Settings again. */
    setTags: (id: string, tags: string[] | null) => call<void>('chats:setTags', id, tags),
    /** The style of a chat, by id. null: it follows its character's default style and the app's again. */
    setStyle: (id: string, style: string | null) => call<void>('chats:setStyle', id, style),
    /** The chat's own standing direction, in your words ('' takes it away). */
    setDirection: (id: string, direction: string) => call<void>('chats:setDirection', id, direction),
    /** The chat's switches for the screen: hidden from moderated models, hidden from the engineer. */
    setHidden: (id: string, hide: HideFrom) => call<void>('chats:setHidden', id, hide),
    /** New chat holding everything up to this message; optionally with new text for it and the next reply generated. */
    fork: (id: string, messageId: string, content?: string, generate?: boolean) => call<Chat>('chats:fork', id, messageId, content, generate)
  },
  turn: {
    /**
     * kind: the reply alone ('text'), with its picture ('image', the default), or with a picture and a
     * video ('video': the picture is the instant the reply opens on, and a video of the rest follows it).
     * quality 'high': that video is so many times as long (Settings → Video). guide: your direction for the
     * turn, given out of character (Direct).
     */
    send: (chatId: string, text: string, opts?: { kind?: TurnKind; quality?: VideoQuality; guide?: TurnGuide }) => call<void>('turn:send', chatId, text, opts),
    /**
     * New variant of a reply (the last one when no message is given): everything, or only the text. It
     * is made the way the reply was sent. guide: your direction for it; left out, it is the one the
     * reply was made with, and an empty one ({}) is none. opts.kind: made another way than the reply
     * was sent (the checklist); opts.quality: its video's quality (standard or high, as on the send button).
     */
    regenerate: (chatId: string, messageId?: string, mode?: 'all' | 'text', guide?: TurnGuide, opts?: { kind?: TurnKind; quality?: VideoQuality; parts?: number }) =>
      call<void>('turn:regenerate', chatId, messageId, mode, guide ?? null, opts),
    stop: (chatId: string) => call<void>('turn:stop', chatId),
    continue: (chatId: string) => call<void>('turn:continue', chatId),
    /** Try a failed reply again in place (just the writer, when the director's part succeeded). */
    retry: (chatId: string, messageId: string) => call<void>('turn:retry', chatId, messageId),
    /** How a reply was made, step by step, with what each call to a text model was given and cost. */
    flow: (chatId: string, messageId: string) => call<TurnFlow>('turn:flow', chatId, messageId),
    /** What ComfyUI was asked for when it made the picture and the video of a reply: prompts, models, LoRAs, sampler settings, read from the files. */
    recipes: (chatId: string, messageId: string) => call<TurnRecipes>('turn:recipes', chatId, messageId)
  },
  msg: {
    edit: (chatId: string, id: string, content: string) => call<void>('msg:edit', chatId, id, content),
    remove: (chatId: string, id: string, andAfter: boolean) => call<void>('msg:delete', chatId, id, andAfter),
    swipe: (chatId: string, id: string, index: number) => call<void>('msg:swipe', chatId, id, index)
  },
  scene: {
    update: (chatId: string, scene: SceneState) => call<void>('scene:update', chatId, scene),
    establish: (chatId: string) => call<void>('scene:establish', chatId)
  },
  image: {
    /** alternate: the alternate to make it as, null for the standard path; absent keeps the picture's own. */
    rerender: (chatId: string, swipeId: string, prompt?: string, aspect?: Aspect, keepSeed?: boolean, alternate?: string | null, view?: ReferenceView) =>
      call<void>('image:rerender', chatId, swipeId, prompt, aspect, keepSeed, alternate, view),
    /** Renders the last picture of a first-and-last turn again. */
    rerenderEnd: (chatId: string, swipeId: string) => call<void>('image:rerenderEnd', chatId, swipeId),
    /** The picture, the video or both made again in place; the text stays. quality: the new video's, standard or high. */
    redo: (chatId: string, swipeId: string, opts: { image?: boolean; video?: boolean; quality?: VideoQuality; parts?: number }) => call<void>('media:redo', chatId, swipeId, opts),
    cancel: (chatId: string, swipeId: string) => call<void>('image:cancel', chatId, swipeId)
  },
  video: {
    /**
     * Starts a video of a message's picture; it returns once queued, and the rest arrives as chat updates.
     * endSwipeId: the video is to end on that variant's picture. extend: the video there is gets another
     * part, continued from its last frame and joined on.
     */
    /** quality 'high': so many times as long (Settings → Video). A video that is extended keeps the quality it was made in. */
    /** sound: the video there is gets new sound (the sound workflow for videos); its pictures stay as they are. */
    make: (chatId: string, swipeId: string, opts?: { endSwipeId?: string; extend?: boolean; sound?: boolean; quality?: VideoQuality }) => call<void>('video:make', chatId, swipeId, opts),
    /** Stops the video being made; the one it was to replace or extend stays. */
    cancel: (chatId: string, swipeId: string) => call<void>('video:cancel', chatId, swipeId),
    remove: (chatId: string, swipeId: string) => call<void>('video:delete', chatId, swipeId),
    /** The video workflows adopted into the library. */
    workflows: () => call<VideoWorkflowInfo[]>('video:workflows')
  },
  picture: {
    /** The picture workflows adopted into the library (the app has no graph of its own). */
    workflows: () => call<PictureWorkflowInfo[]>('picture:workflows'),
    /** What a picture workflow takes, the choices of its own loaders, and the values kept with it ('' none: it takes nothing). */
    options: (name: string) => call<PictureOptions>('picture:options', name)
  },
  audio: {
    ensure: (chatId: string, swipeId: string) => call<string>('audio:ensure', chatId, swipeId)
  },
  sound: {
    /** The sound workflows adopted into the library: the ones that speak a text, and the ones that make the sound of a video. */
    workflows: () => call<SoundWorkflowInfo[]>('sound:workflows')
  },
  comfy: {
    status: () => call<ComfyStatus>('comfy:status'),
    launch: () => call<void>('comfy:launch'),
    /** Where Comfy Desktop may be on this PC: a running copy's program first, then the usual install places. */
    findLauncher: () => call<string[]>('comfy:findLauncher'),
    launcherExists: (path: string) => call<boolean>('comfy:launcherExists', path),
    /** The command Comfy Desktop starts its ComfyUI with, from its records on this PC (null when it is not installed). */
    fromDesktop: () => call<{ command: string; dir: string } | null>('comfy:fromDesktop'),
    models: () => call<ComfyModelLists>('comfy:models')
  },
  /** What the accounts the app pays from have left (OpenRouter, ElevenLabs): one entry per service that has a key. */
  balances: {
    list: () => call<Balance[]>('balances:list')
  },
  decisions: {
    models: () => call<DecisionModelInfo[]>('decisions:models')
  },
  /** The screen (shared/screen.ts): how it stands, and your own tag for a picture or a video of a chat (null: rated automatically again). */
  screen: {
    status: () => call<ScreenStatus>('screen:status'),
    /** What you count as private, in your own words; never handed to the engineer (the lab reads it with private_get, screened like any tool result). */
    criteria: () => call<ScreenCriteria>('screen:criteria'),
    saveCriteria: (c: ScreenCriteria) => call<ScreenCriteria>('screen:saveCriteria', c),
    said: (of: { chatId: string; swipeId: string } | { characterId: string }) => call<ScreenSaid>('screen:said', of),
    rate: (chatId: string, swipeId: string, what: 'image' | 'endImage' | 'video', rating: Rating | null) => call<void>('media:rate', chatId, swipeId, what, rating)
  },
  openrouter: {
    models: () => call<ORModel[]>('or:models'),
    rankings: (category: string) => call<string[]>('or:rankings', category)
  },
  eleven: {
    voices: () => call<ElevenVoice[]>('eleven:voices'),
    models: () => call<ElevenModel[]>('eleven:models')
  },
  /** Conversations with the lab's orchestrator (models, LoRAs, test renders). */
  lab: {
    sessions: () => call<LabSessionSummary[]>('lab:sessions'),
    get: (id: string) => call<LabSession>('lab:get', id),
    create: () => call<LabSession>('lab:create'),
    remove: (id: string) => call<void>('lab:delete', id),
    rename: (id: string, title: string) => call<void>('lab:rename', id, title),
    /** Conversation only: from the next turn, calls send the conversation's words and nothing of the lab's setup (no tools). Resolves with the switch as it now stands. */
    conversationOnly: (id: string, on: boolean) => call<boolean>('lab:conversationOnly', id, on),
    /** Which provider serves a lab chat: the offer its steps ask for, every offer of its model judged and priced, and what a change would cost now. fresh: read OpenRouter's list again. */
    offers: (id: string, fresh?: boolean) => call<LabOffersView>('lab:offers', id, fresh),
    /** Your own choice of offer for a lab chat, from its next step on; null gives the choice back to the app. Resolves with the offer as it now stands. */
    pinOffer: (id: string, tag: string | null) => call<LabPin | null>('lab:pinOffer', id, tag),
    /** The offers of a model, judged by your limits for it: for the lab's settings. */
    modelOffers: (model: string) => call<LabOffersView>('lab:modelOffers', model),
    /** Starts a turn, answers its question, or (while it works) queues the message for after the step in progress. */
    send: (id: string, text: string, opts?: { peg?: string }) => call<void>('lab:send', id, text, opts),
    /**
     * The pegged message (the tab on the message box): open it, so that your next message answers it and the
     * lab cannot change it meanwhile; close it again; or dismiss it, which takes it down and tells the lab you read it.
     * Resolves with the pegged message as it now stands (null: none).
     */
    peg: (id: string, pegId: string, action: 'open' | 'close' | 'dismiss') => call<LabPeg | null>('lab:peg', id, pegId, action),
    /** Stops a download the lab runs in the background, and removes what had arrived of it. */
    cancelDownload: (id: string) => call<LabTransfer>('lab:cancelDownload', id),
    /** Answers a delete that names several things, each by itself: yes, no, or a question about that one. */
    decide: (id: string, itemId: string, decisions: LabDecisions) => call<void>('lab:decide', id, itemId, decisions),
    /**
     * Sends a turn of a chat to the lab with what you want to talk about: the reply, its picture, its
     * video and how they were made go along. Into the session named, or a new one; resolves with its id.
     */
    fromChat: (o: { chat: string; message: string; note: string; session?: string }) => call<string>('lab:fromChat', o),
    stop: (id: string) => call<void>('lab:stop', id),
    /** Blanks an image out on your screens, or shows it again. The lab is not told and still sees it. */
    hide: (id: string, imageId: string, hidden: boolean) => call<LabImage>('lab:hide', id, imageId, hidden),
    /** Your own tag for a picture or a video (null takes it away). It stands: the lab's tagging leaves the image alone from then on. */
    rate: (id: string, imageId: string, rating: LabRating | null) => call<LabImage>('lab:rate', id, imageId, rating),
    /** Takes one entry out of the queued message before the lab reads it. */
    unqueue: (id: string, partId: string) => call<void>('lab:unqueue', id, partId),
    /** Sends the staged message (reviews and notes the lab has not read): after the step in progress, or it starts a turn. */
    sendQueued: (id: string) => call<void>('lab:sendQueued', id),
    /** Your verdict and note on an image; neither takes the review away. The orchestrator reads it at its next step and with the image from then on. */
    review: (id: string, imageId: string, review: { verdict?: LabVerdict; note: string }) => call<LabImage>('lab:review', id, imageId, review),
    /** A trial's card as it stands (null for a trial kept before cards). */
    trialCard: (id: string, trialId: string) => call<LabTrialCard | null>('lab:trialCard', id, trialId),
    /** A single shot's one tile (a trial of one) for the row of the call that made it. */
    shotCard: (id: string, itemId: string) => call<LabTrialCard | null>('lab:shotCard', id, itemId),
    /** Your verdict and note on a tile of a trial's card: a review of what the tile shows. Resolves with the card as it then stands. */
    trialReview: (id: string, trialId: string, tile: string, review: { verdict?: LabVerdict; note: string }) => call<LabTrialCard | null>('lab:trialReview', id, trialId, tile, review),
    /** Ends the blind of a blind trial: the labels come back. */
    trialReveal: (id: string, trialId: string) => call<LabTrialCard | null>('lab:trialReveal', id, trialId),
    setup: () => call<LabSetup>('lab:setup'),
    /** Puts an instruction block the lab rewrote back to the wording the app ships with. */
    resetRule: (id: string) => call<LabSetup>('lab:resetRule', id),
    /** civitaiToken: '' removes it; leave it out to keep the stored one. */
    saveSetup: (patch: { config?: Partial<LabConfig>; brief?: string; civitaiToken?: string }) => call<LabSetup>('lab:saveSetup', patch)
  },
  /** The Models view: every model on this PC with where it stands, and your marks on them. */
  resources: {
    list: () => call<ResourceList>('resources:list'),
    /** Sets your mark on a model (keep: the lab can never ask to delete it), or takes it away (null). Resolves with the list as it is then. */
    mark: (key: string, mark: ResourceMark | null) => call<ResourceList>('resources:mark', key, mark),
    /** Asks the lab what a set of models (its id) or one model (its key) is, in plain words. Resolves with the lab session the question went to. */
    ask: (id: string) => call<string>('resources:ask', id)
  },
  /** The owner's first times: what has been seen, and the questions asked the first time something happens (shared/onboarding.ts). */
  onboarding: {
    get: () => call<OnboardingState>('onboarding:get'),
    /** Notes that something (a tour, a hint) has been seen. */
    seen: (id: string) => call<OnboardingState>('onboarding:seen', id),
    /** The answer to a first-time question: one of its choices. */
    answer: (id: string, choice: string) => call<OnboardingState>('onboarding:answer', id, choice),
    /** Forgets one record, or all of them, so that it is shown or asked again. */
    reset: (id?: string) => call<OnboardingState>('onboarding:reset', id),
    /** The answers of the first start; none (skipped): the defaults. */
    experience: (answer?: { chat: string; models: string }) => call<OnboardingState>('onboarding:experience', answer),
    /** Every hint card shows again, and the setup checklist. */
    resetHints: () => call<OnboardingState>('onboarding:resetHints')
  },
  /** The setup guides (docs/guides/<slug>.md, 'index' for their list), as Markdown. */
  guides: {
    get: (slug: string) => call<string>('guides:get', slug)
  },
  /** Model presets: the models in use and the settings that belong to them, saved under a name. */
  presets: {
    /** Every preset, with what this PC has of it. */
    list: () => call<PresetView[]>('presets:list'),
    /** Saves the models that are set now. Large model files are read through once for their hash, which takes a while. */
    save: (o: { name: string; description: string; sections: PresetSection[]; wording?: boolean }) => call<PresetView>('presets:save', o),
    /** A preset from a file (its text). Nothing is applied or fetched yet. */
    import: (file: string) => call<PresetView>('presets:import', file),
    /** The preset as it is handed on. */
    export: (id: string) => call<ModelPreset>('presets:export', id),
    remove: (id: string) => call<void>('presets:delete', id),
    /**
     * Switches to it: the parts it holds replace those settings. wording false leaves the instruction
     * wording it carries out. Resolves with the settings as they are then.
     */
    apply: (id: string, sections?: PresetSection[], wording = true) => call<Settings>('presets:apply', id, sections, wording),
    /** Where a file of the preset can be fetched from: a Civitai or Hugging Face link, or '' for none. */
    setSource: (id: string, index: number, link: string) => call<PresetView>('presets:source', id, index, link),
    /** Starts downloading the missing files that name a place; progress arrives as events. */
    fetch: (id: string) => call<void>('presets:fetch', id),
    cancelFetch: (id: string) => call<void>('presets:cancelFetch', id),
    /** Sends the lab after what the app cannot fetch. Resolves with the lab session that is working on it. */
    askLab: (id: string) => call<string>('presets:askLab', id)
  },
  app: {
    openData: () => call<void>('app:openData'),
    /** Opens Explorer, on the PC that runs the app, on the folder of a file under /media, with the file selected. */
    showFile: (media: string) => call<void>('app:showFile', media),
    info: () => call<AppInfo>('app:info')
  },
  events: {
    onChat: (fn: (c: Chat) => void) => on('chat:update', fn),
    onStream: (fn: (e: StreamEvent) => void) => on('chat:stream', fn),
    /** The director's answer as it is written, and its reasoning. */
    onDirector: (fn: (e: DirectorStreamEvent) => void) => on('director:stream', fn),
    onComfy: (fn: (s: ComfyStatus) => void) => on('comfy:status', fn),
    /** What an account has left changed (after a reply, a line read aloud, a key set or removed). */
    onBalances: (fn: (b: Balance[]) => void) => on('balances:update', fn),
    /** Settings changed on the server side (the lab adopted a model or a LoRA). */
    onSettings: (fn: (s: Settings) => void) => on('settings:update', fn),
    /** The owner's first times changed: something was seen, a first-time question came up or was answered. */
    onOnboarding: (fn: (s: OnboardingState) => void) => on('onboarding:update', fn),
    onAutoplay: (fn: (e: { chatId: string; swipeId: string; file: string }) => void) => on('audio:autoplay', fn),
    onCharImage: (fn: (e: CharacterImageProgress) => void) => on('charimg:progress', fn),
    onImagePreview: (fn: (e: ImagePreviewEvent) => void) => on('image:preview', fn),
    onImageProgress: (fn: (e: ImageProgressEvent) => void) => on('image:progress', fn),
    onVideoProgress: (fn: (e: VideoProgressEvent) => void) => on('video:progress', fn),
    onVideoPreview: (fn: (e: VideoPreviewEvent) => void) => on('video:preview', fn),
    onLabItem: (fn: (e: LabItemEvent) => void) => on('lab:item', fn),
    onLabImage: (fn: (e: LabImageEvent) => void) => on('lab:image', fn),
    onLabStatus: (fn: (e: LabStatusEvent) => void) => on('lab:status', fn),
    /** The pegged message of a lab session was put up, changed, opened, closed or taken down. */
    onLabPeg: (fn: (e: LabPegEvent) => void) => on('lab:peg', fn),
    /** The offer a lab session's steps ask for changed: the app picked one, or you did. */
    onLabOffer: (fn: (e: LabOfferEvent) => void) => on('lab:offer', fn),
    /** The turn under way of a lab session used something more: its account so far, or none once the turn is over without a row. */
    onLabAccount: (fn: (e: LabAccountEvent) => void) => on('lab:account', fn),
    onLabStream: (fn: (e: LabStreamEvent) => void) => on('lab:stream', fn),
    onLabProgress: (fn: (e: LabProgressEvent) => void) => on('lab:progress', fn),
    /** A trial's card changed: a tile started or finished, got a verdict, or the labels came back. */
    onLabTrial: (fn: (e: LabTrialEvent) => void) => on('lab:trial', fn),
    /** A download the lab runs in the background: its progress (about once a second) and each change of its state. */
    onLabTransfer: (fn: (e: LabTransferEvent) => void) => on('lab:transfer', fn),
    /** A download of a preset's file: its state, and how far it is. */
    onPresetFetch: (fn: (e: PresetFetchEvent) => void) => on('presets:fetching', fn),
    /** A preset changed on the server: its downloads ended, or the lab recorded something about it. */
    /** A character's card was changed on the server side (the lab's character_edit). */
    onCharsChanged: (fn: (e: { id: string; name: string; by: string }) => void) => on('chars:changed', fn),
    /** A chat was deleted, from any device or by the audit API. */
    onChatDeleted: (fn: (e: { id: string }) => void) => on('chat:deleted', fn),
    /** A character was deleted, and with them the chats named. */
    onCharDeleted: (fn: (e: { id: string; chats: string[] }) => void) => on('char:deleted', fn),
    onPresetsChanged: (fn: (e: { id: string }) => void) => on('presets:changed', fn),
    /** A preset being saved: which model file is being read. */
    onPresetProgress: (fn: (e: PresetProgressEvent) => void) => on('presets:progress', fn)
  }
}

export type Api = typeof api
