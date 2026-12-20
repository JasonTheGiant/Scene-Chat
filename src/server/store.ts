import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { cardFormVersion, formVersionOf } from '../shared/cardform'
import { asRating } from '../shared/screen'
import type { Character, Chat, ChatSummary, KeyStatus, SceneState, Settings } from '../shared/types'
import * as privatefiles from './privatefiles'
import { followSaved, switchedPatch } from './picturerecords'
import { encryptionAvailable, protect, unprotect } from './secrets'
import { styleSettings } from './stylescope'
import { inTrial, notInTrial, trialChat, trialSettings } from './trialinputs'

export const uid = (): string => randomUUID().replace(/-/g, '').slice(0, 16)

/** Same place the desktop build used, so existing characters, chats and keys carry over. */
export const dataDir = (): string =>
  process.env.SCENECHAT_DATA ??
  (process.platform === 'win32' ? join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'Scene Chat') : join(homedir(), '.scene-chat'))
export const libraryDir = (): string => join(dataDir(), 'library')
/**
 * IDs arrive from the network, and become folder names. Anything but a plain generated ID (no dots,
 * slashes or empty strings) is refused, so a crafted ID can never point outside its folder.
 */
const SAFE_ID = /^[A-Za-z0-9_-]{4,64}$/
function safeId(id: string): string {
  if (typeof id !== 'string' || !SAFE_ID.test(id)) throw new Error('Invalid id')
  return id
}
export const charDir = (id: string): string => join(libraryDir(), 'characters', safeId(id))
export const chatDir = (id: string): string => join(libraryDir(), 'chats', safeId(id))
/** Images of the default persona (Settings). A character's own persona keeps its images in the character folder. */
export const personaDir = (): string => join(libraryDir(), 'persona')

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T
  } catch {
    return undefined
  }
}

// Write to a temp file and rename, so a crash mid-write never leaves a half-written chat.
async function writeJson(file: string, data: unknown): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
  await rename(tmp, file)
}

/**
 * A character card and a chat are each one file, under a name that says what the screen knows of it
 * (privatefiles.ts): character.json and chat.json when everything in it is rated public,
 * character-private.json and chat-private.json otherwise. This is the file it is in now.
 */
const recordOf = (file: string): string => privatefiles.recordFile(file) ?? file

// ---------- settings ----------

export const DEFAULT_SETTINGS: Settings = {
  persona: { name: 'User', description: '', appearance: '' },
  openrouter: {
    // no model of the app's: at the first start the top model of OpenRouter's roleplay list is picked and the owner asked (firstpick.ts)
    directorModel: '',
    writerModel: '',
    writerTemperature: 0.9,
    writerMaxTokens: 900,
    directorTemperature: 0.6,
    historyMessages: 40,
    replyLength: 'medium',
    globalInstructions: '',
    hideModerated: false,
    imagePromptModel: '',
    directorThinking: 'default',
    writerThinking: 'default',
    captionThinking: 'default',
    replyPlan: 'off',
    modelHistory: []
  },
  // no local server until an address is given; when there is one, it shares the card with ComfyUI unless told otherwise
  local: { url: '', shareGpu: true },
  notifications: { enabled: true, names: true, progress: true },
  eleven: {
    modelId: 'eleven_multilingual_v2',
    autoGenerate: true,
    autoPlay: true,
    narration: 'all'
  },
  // sound made on this PC: nothing until a workflow is adopted for it (the voice then replaces ElevenLabs; videos then get sound)
  sound: {
    voice: { workflow: '', chunk: 0, timeoutMinutes: 10 },
    video: { workflow: '', auto: true, negative: '', timeoutMinutes: 15 }
  },
  comfy: {
    url: 'http://127.0.0.1:8188',
    // set in Settings → Connections (its Find button looks in the usual places)
    launcherPath: '',
    autoStart: false,
    startMinimized: true,
    // 'background' runs ComfyUI's server with no window (filled in from Comfy Desktop in Settings)
    startWith: 'desktop',
    backgroundCommand: '',
    backgroundDir: '',
    // no model files and no picture workflow of the app's: the lab or the owner adopts one; the sampling values are ComfyUI's own defaults
    unet: '',
    clip: '',
    vae: '',
    steps: 20,
    cfg: 8,
    sampler: 'euler',
    scheduler: 'normal',
    negative: '',
    defaultAspect: 'portrait',
    defaultPov: 'first',
    useReference: false,
    referenceWorkflow: '',
    livePreview: true,
    megapixels: 1,
    loras: [],
    loraLibrary: [],
    modelNeeds: [],
    // the negatives of the standard path and of each alternate: the user's to write
    standardNegative: '',
    alternateNegatives: {}
  },
  // off until a video workflow is adopted; the numbers are the common ones for a 480p, 16 fps model
  video: {
    workflow: '',
    endWorkflow: '',
    // no extension workflow: a video is continued by its workflow, from its last frame
    extendWorkflow: '',
    extendContext: 16,
    extendOverlap: 16,
    megapixels: 0.4,
    sizeStep: 16,
    seconds: 5,
    fps: 16,
    frameStep: 4,
    negative: '',
    timeoutMinutes: 45,
    interpolation: '',
    interpolationFactor: 2,
    // one part: a video as long as the clip its model makes in one go
    parts: 1,
    // a longer video is made in one render, not in parts of the model's clip length
    split: false,
    // a video asked for in high quality is twice as long as its workflow is set to
    highLength: 2,
    // a profile per alternate (shared/alternates.ts), by its name; none = the standard profile for every picture
    byAlternate: {},
  },
  // no tags until the owner picks some: a chat is then of no particular kind, and no ruleset applies to it
  chatTags: [],
  // no decision model until one is picked, and no picture is checked until that is turned on; the sizes are what such models commonly take of a picture
  decisions: { model: '', pictures: 'off', floor: 0.3, sure: 0.7, retryOn: [], maxSide: 1568, minSide: 280 },
  // nothing is rated as it is made until this is turned on; what a moderated reader asks for is rated then
  screen: { auto: false, lab: false, model: '', limit: 0.25 },
  ui: { showDirector: false, showScene: true }
}

let settingsCache: Settings | undefined

function merge<T>(base: T, over: unknown): T {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return (over as T) ?? base
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  for (const [k, v] of Object.entries(over)) {
    const b = (base as Record<string, unknown>)[k]
    out[k] = b && typeof b === 'object' && !Array.isArray(b) ? merge(b, v) : v
  }
  return out as T
}

/**
 * The settings as the work running here sees them: the saved ones, with the values of the style a turn
 * is made in laid over them (stylescope.ts), and inside a variant of a lab trial its own settings laid
 * over those (trialinputs.ts). Neither is ever written: whoever writes settings reads savedSettings.
 */
export async function getSettings(): Promise<Settings> {
  // (read without a wait of its own once loaded, as before: the order of what runs side by side stays as it was)
  if (!settingsCache) await loadSettings()
  return trialSettings(styleSettings(settingsCache!))
}

/** The settings as they are saved, without any style's or trial's values: what a change of them is laid over. */
export async function savedSettings(): Promise<Settings> {
  if (!settingsCache) await loadSettings()
  return settingsCache!
}

/**
 * The saved settings without waiting: what a write that has to stay synchronous reads (styles.put makes
 * a style's values whole from them). Read from the file at once when nothing has read them yet.
 */
export function savedSettingsNow(): Settings {
  if (settingsCache) return settingsCache
  let saved: Partial<Settings> | undefined
  try {
    saved = JSON.parse(readFileSync(join(libraryDir(), 'settings.json'), 'utf8')) as Partial<Settings>
  } catch {
    saved = undefined
  }
  settingsCache = merge(DEFAULT_SETTINGS, saved ?? {})
  const o = settingsCache.openrouter
  if (!o.modelHistory?.length) o.modelHistory = [...new Set([o.writerModel, o.directorModel].filter(Boolean))]
  return settingsCache
}

async function loadSettings(): Promise<void> {
  const saved = await readJson<Partial<Settings>>(join(libraryDir(), 'settings.json'))
  if (settingsCache) return
  settingsCache = merge(DEFAULT_SETTINGS, saved ?? {})
  // start the history with whatever is configured, so the picker isn't empty on first use
  const o = settingsCache.openrouter
  if (!o.modelHistory?.length) o.modelHistory = [...new Set([o.writerModel, o.directorModel].filter(Boolean))]
}

const MODEL_HISTORY_MAX = 30

/** Most-recently-used list: the given models move to the front (first argument ends up first). */
function withRecent(history: string[], ...models: (string | undefined)[]): string[] {
  const fresh = models.map((m) => m?.trim()).filter((m): m is string => !!m)
  return [...new Set([...fresh, ...history])].slice(0, MODEL_HISTORY_MAX)
}

/** Records that these models were just used; skips the write when nothing would change. */
export async function touchModels(...models: (string | undefined)[]): Promise<void> {
  const s = await savedSettings()
  const history = s.openrouter.modelHistory ?? []
  const next = withRecent(history, ...models)
  if (next.join('|') === history.join('|')) return
  await saveSettings({ openrouter: { ...s.openrouter, modelHistory: next } })
}

/** What runs after the settings are written (styles.fillDefaultPrivate): the settings now and before. A hook that fails changes nothing of the write. */
const afterSaved: ((next: Settings, prev: Settings) => void)[] = []
export const afterSettingsSaved = (hook: (next: Settings, prev: Settings) => void): void => {
  afterSaved.push(hook)
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  // a lab trial changes no setting: what it would write is left out (a model it tries is not one the owner used),
  // and the settings it was given are not written either, since prev would have them laid over
  if (inTrial()) return getSettings()
  // merged into the settings as saved: inside a turn the ones read have its style's values laid over them, and none of those may be written
  const prev = await savedSettings()
  // picking a model in Settings counts as using it
  if (patch.openrouter) {
    const o = patch.openrouter
    const changed = [o.writerModel, o.directorModel, o.imagePromptModel].filter(
      (m, i) => m && m !== [prev.openrouter.writerModel, prev.openrouter.directorModel, prev.openrouter.imagePromptModel][i]
    )
    if (changed.length) patch = { ...patch, openrouter: { ...o, modelHistory: withRecent(o.modelHistory ?? prev.openrouter.modelHistory ?? [], ...changed) } }
  }
  // another picture workflow picked: the values of the one in force are kept with it, and those of the new one come back (picturerecords.ts)
  if (patch.comfy) patch = { ...patch, comfy: switchedPatch(prev.comfy, patch.comfy) as Settings['comfy'] }
  const next = merge(prev, patch)
  settingsCache = next
  await writeJson(join(libraryDir(), 'settings.json'), next)
  if (patch.comfy) followSaved(next.comfy)
  for (const hook of afterSaved) {
    try {
      hook(next, prev)
    } catch (e) {
      console.error(`  After the settings were saved: ${(e as Error).message}`)
    }
  }
  return next
}

/**
 * The settings as the page's form sends them. The form of the image settings shows the values of the
 * picture workflow it names (picking another one there brings that one's kept values into the form
 * first), so when it names another than the saved one, the switch is saved first and the form after it,
 * as that workflow's own values: none of them is taken for a value of the workflow it left because it
 * happens to be the same (a file two workflows share, a number picked to match).
 */
export async function saveSettingsForm(patch: Partial<Settings>): Promise<Settings> {
  const to = patch.comfy?.workflow
  if (to !== undefined && to !== ((await savedSettings()).comfy.workflow ?? '')) await saveSettings({ comfy: { workflow: to } as Settings['comfy'] })
  return saveSettings(patch)
}

// ---------- API keys (Windows DPAPI, see secrets.ts) — never sent to the browser ----------

/** 'civitai' is only used by the lab (src/lab), for model downloads. 'local': for a local model server that asks for a key (most do not). */
export type KeyName = 'openrouter' | 'eleven' | 'civitai' | 'local'
const keysFile = (): string => join(libraryDir(), 'keys.json')
const keyCache = new Map<KeyName, string>()

export async function getKey(name: KeyName): Promise<string> {
  const cached = keyCache.get(name)
  if (cached !== undefined) return cached
  const stored = (await readJson<Record<string, string>>(keysFile())) ?? {}
  const value = stored[name] ? await unprotect(stored[name]) : ''
  keyCache.set(name, value)
  return value
}

export async function setKey(name: KeyName, value: string): Promise<void> {
  const stored = (await readJson<Record<string, string>>(keysFile())) ?? {}
  const trimmed = value.trim()
  if (!trimmed) delete stored[name]
  else stored[name] = await protect(trimmed)
  await writeJson(keysFile(), stored)
  keyCache.set(name, trimmed)
}

export async function keyStatus(): Promise<KeyStatus> {
  return {
    openrouter: !!(await getKey('openrouter')),
    eleven: !!(await getKey('eleven')),
    local: !!(await getKey('local')),
    encrypted: encryptionAvailable
  }
}

// ---------- characters ----------

export function blankCharacter(): Character {
  const now = Date.now()
  return {
    id: uid(),
    name: '',
    tagline: '',
    appearance: '',
    personality: '',
    scenario: '',
    firstMessage: '',
    exampleDialogue: '',
    systemPrompt: '',
    imageStyle: 'cinematic digital painting',
    tags: [],
    // a card made now is written for the form as it stands
    formVersion: cardFormVersion(),
    createdAt: now,
    updatedAt: now
  }
}

export async function listCharacters(): Promise<Character[]> {
  const root = join(libraryDir(), 'characters')
  if (!existsSync(root)) return []
  const read = await Promise.all((await readdir(root)).map((id) => readJson<Character>(recordOf(join(root, id, 'character.json')))))
  return read
    .filter((c): c is Character => !!c)
    .map((c) => ({ ...blankCharacter(), ...c, formVersion: formVersionOf(c) }))
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function getCharacter(id: string): Promise<Character | undefined> {
  const c = await readJson<Character>(recordOf(join(charDir(id), 'character.json')))
  return c ? { ...blankCharacter(), ...c, formVersion: formVersionOf(c) } : undefined
}

export async function saveCharacter(c: Character): Promise<Character> {
  notInTrial('character card')
  const next = { ...c, updatedAt: Date.now() }
  await mkdir(charDir(c.id), { recursive: true })
  await privatefiles.writeRecord('character', join(charDir(c.id), 'character.json'), next, (file) => writeJson(file, next))
  return next
}

export async function deleteCharacter(id: string): Promise<void> {
  for (const s of await listChats(id)) await deleteChat(s.id)
  await rm(charDir(id), { recursive: true, force: true })
}

// ---------- chats ----------

export function emptyScene(): SceneState {
  return { location: '', time: '', description: '', present: '', mood: '', memory: [], look: '' }
}

const chatCache = new Map<string, Chat>()

export async function getChat(id: string): Promise<Chat | undefined> {
  // a chat a lab trial holds in memory (a script base): for that trial's own calls only, never written (trialinputs.ts)
  const held = trialChat(id)
  if (held) return held
  const cached = chatCache.get(id)
  if (cached) return cached
  const c = await readJson<Chat>(recordOf(join(chatDir(id), 'chat.json')))
  if (!c) return undefined
  // another caller may have loaded it while this one was reading: everyone must share one object
  const raced = chatCache.get(id)
  if (raced) return raced
  chatCache.set(id, settleChat(migrateChat(c)))
  return c
}

/**
 * A chat read from disk has nothing running, whatever it says: a turn, render or voice job that was
 * in flight when the server stopped would otherwise show as busy forever, with nothing to stop.
 */
function settleChat(chat: Chat): Chat {
  chat.establishing = false
  for (const m of chat.messages)
    for (const s of m.swipes) {
      if (s.status === 'directing' || s.status === 'writing') s.status = 'stopped'
      if (s.image && (s.image.status === 'queued' || s.image.status === 'running')) {
        s.image.status = 'error'
        s.image.error = 'Interrupted: the server restarted while this image was rendering. Re-roll to render it again.'
      }
      const v = s.image?.video
      if (v && (v.status === 'queued' || v.status === 'running')) {
        // a longer version was being made: the video is still what it was
        v.status = v.file ? 'done' : 'error'
        v.error = v.file ? 'Interrupted: the server restarted while this video was being extended.' : 'Interrupted: the server restarted while this video was rendering.'
        v.extending = undefined
        v.interpolating = undefined
        v.joining = undefined
        v.making = undefined
        v.progress = undefined
        v.barStart = undefined
      }
      if (s.audioStatus === 'generating') s.audioStatus = undefined
    }
  return chat
}

/**
 * Older chats copied the card's whole physical description into every scene snapshot, which froze
 * card edits out of the chat. Convert each snapshot to a `look` (only what changed in the story):
 * if the director never reported an appearance change up to that point, the snapshot follows the
 * live card; once it did, the stored text is kept as the in-chat change. Older chats also stamped
 * the Settings camera at creation; that stamp is ignored so they follow Settings (see povOverride).
 * A tag of the screen written before the ratings were named public and private (sfw, nsfw) is read
 * as the new word (asRating), and one that is no rating is taken away.
 */
function migrateChat(chat: Chat): Chat {
  const toLook = (s: SceneState | undefined, changed: boolean): void => {
    if (!s || s.look !== undefined || s.appearance === undefined) return
    s.look = changed ? s.appearance : ''
    delete s.appearance
  }
  toLook(chat.initialScene, false)
  const retag = (media: { rating?: unknown } | undefined): void => {
    if (!media || media.rating === undefined) return
    const r = asRating(media.rating)
    if (r) media.rating = r
    else delete media.rating
  }
  for (const m of chat.messages) for (const s of m.swipes ?? []) for (const media of [s.image, s.image?.video, s.endImage, s.endImage?.video]) retag(media)
  let changedBefore = false
  for (const m of chat.messages) {
    if (m.role !== 'assistant') continue
    let selectedChanged: boolean = changedBefore
    m.swipes.forEach((s, i) => {
      const legacy = s.director as { appearance_changed?: boolean } | undefined
      const changed = changedBefore || !!legacy?.appearance_changed
      toLook(s.sceneBefore, changedBefore)
      toLook(s.sceneAfter, changed)
      if (i === m.sel) selectedChanged = changed
    })
    changedBefore = selectedChanged
  }
  delete (chat as { pov?: unknown }).pov
  return chat
}

// Saves are serialized per chat so rapid updates never interleave on disk, and coalesced: a save
// still waiting its turn writes the chat as it is when it runs, so later saves simply join it.
const saveChains = new Map<string, Promise<void>>()
const saveWaiting = new Set<string>()

export function saveChat(chat: Chat): Promise<void> {
  // a lab trial reads the owner's chats and never writes one
  if (inTrial()) return Promise.reject(new Error('A trial writes no chat: nothing was written.'))
  chat.updatedAt = Date.now()
  chatCache.set(chat.id, chat)
  const queued = saveChains.get(chat.id)
  if (queued && saveWaiting.has(chat.id)) return queued
  saveWaiting.add(chat.id)
  const next = (queued ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      saveWaiting.delete(chat.id)
      await mkdir(chatDir(chat.id), { recursive: true })
      // serialized synchronously, right there; under chat.json or chat-private.json, as the screen has rated what it holds
      await privatefiles.writeRecord('chat', join(chatDir(chat.id), 'chat.json'), chat, (file) => writeJson(file, chat))
    })
  saveChains.set(chat.id, next)
  return next
}

/**
 * Gives every character card and chat on disk the name it belongs under as the ratings stand, without
 * writing any of them again (so nothing counts as changed). How many were renamed.
 */
export async function settleRecordNames(): Promise<number> {
  let n = 0
  const chars = join(libraryDir(), 'characters')
  if (existsSync(chars))
    for (const id of await readdir(chars)) {
      const file = join(chars, id, 'character.json')
      const c = await readJson<Character>(recordOf(file))
      if (c && (await privatefiles.nameRecord('character', file, c).catch(() => false))) n++
    }
  const chats = join(libraryDir(), 'chats')
  if (existsSync(chats))
    for (const id of await readdir(chats)) {
      const chat = await getChat(id).catch(() => undefined)
      if (!chat) continue
      // in line with the chat's saves, so that a save and a rename never cross
      const next = (saveChains.get(id) ?? Promise.resolve())
        .catch(() => undefined)
        .then(async () => {
          if (await privatefiles.nameRecord('chat', join(chatDir(id), 'chat.json'), chat).catch(() => false)) n++
        })
      saveChains.set(id, next)
      await next
    }
  return n
}

export function summarize(chat: Chat): ChatSummary {
  const last = chat.messages[chat.messages.length - 1]
  const text = last ? (last.swipes[last.sel]?.content ?? '') : ''
  return {
    id: chat.id,
    characterId: chat.characterId,
    title: chat.title,
    preview: text.replace(/\s+/g, ' ').slice(0, 120),
    messageCount: chat.messages.length,
    updatedAt: chat.updatedAt
  }
}

export async function listChats(characterId?: string): Promise<ChatSummary[]> {
  const root = join(libraryDir(), 'chats')
  if (!existsSync(root)) return []
  // a stray folder with an odd name is not a chat: skip it rather than fail the whole list
  const all = await Promise.all((await readdir(root)).map((id) => getChat(id).catch(() => undefined)))
  return all
    .filter((c): c is Chat => !!c && (!characterId || c.characterId === characterId))
    .map(summarize)
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/** The style each chat names as its own (Chat.style; undefined for one that names none): how many chats a style has (styles.usesOf). */
export async function chatStyles(): Promise<(string | undefined)[]> {
  const root = join(libraryDir(), 'chats')
  if (!existsSync(root)) return []
  const all = await Promise.all((await readdir(root)).map((id) => getChat(id).catch(() => undefined)))
  return all.filter((c): c is Chat => !!c).map((c) => c.style)
}

export async function deleteChat(id: string): Promise<void> {
  chatCache.delete(id)
  await saveChains.get(id)?.catch(() => undefined)
  await rm(chatDir(id), { recursive: true, force: true })
}

/** The scene as of the end of the chat: the selected variant of the last assistant message. */
export function currentScene(chat: Chat, beforeIndex = chat.messages.length): SceneState {
  for (let i = beforeIndex - 1; i >= 0; i--) {
    const m = chat.messages[i]
    if (m.role !== 'assistant') continue
    const s = m.swipes[m.sel]
    if (s?.sceneAfter) return s.sceneAfter
  }
  return chat.initialScene
}
