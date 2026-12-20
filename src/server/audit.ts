import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, relative, resolve, sep } from 'node:path'
import * as labConfig from '../lab/config'
import * as lab from '../lab/session'
import * as testchats from '../lab/testchats'
import type { LabSession } from '../shared/lab'
import type { ScreenCount, ScreenStatus } from '../shared/screen'
import type { Chat } from '../shared/types'
import * as gate from './gate'
import * as notify from './notify'
import * as ratings from './ratings'
import * as savedTrialFiles from './savedtrialfiles'
import * as styleFileStore from './stylefilestore'
import * as screenfiles from './screenfiles'
import * as store from './store'

/**
 * The audit API: how the engineer (the coding agent that works on this repository) reads the live
 * app's data and tries things on it, without being handed what the owner keeps private. See shared/screen.ts.
 *
 * It is the app's own calls behind the gate (gate.ts). Whatever a call answers is gone through
 * value by value, and a text is handed over only when it is rated public and belongs to nothing the
 * owner hid from the engineer. Everything that is not content arrives whole: ids, counts, states,
 * times, tokens, prices, the names of models and workflows.
 *
 * It is also a playground with one rule: the engineer changes only what it made itself. It may
 * start a chat or branch one of the owner's (chats:fork), and send turns, regenerate, render and
 * delete in those; it may open a lab session and talk to the orchestrator there. A chat or a lab
 * session of the owner's is read-only to it. What it made is on record in
 * <library>/screen/engineer.json.
 *
 * Served in live mode only (SCENECHAT_DEV, set by scripts/dev.mjs), and only to this PC.
 *   POST /api/audit/call/<name>   { "args": [...], "wait": <seconds to wait for ratings, at most 60> }
 *   GET  /api/audit/media/<path>  a picture or a video, when it is rated public
 *   GET  /api/audit               what there is to call
 */

export const DEV = process.env.SCENECHAT_DEV === '1'

/** One of the app's own calls (the handlers of index.ts). */
export type Base = (name: string, ...args: unknown[]) => Promise<unknown>

/** A refusal of the audit API itself: its words are the app's own and are answered as they are. */
export class Refused extends Error {}

/**
 * An error as the engineer is handed it. One of the app's calls can fail with words that quote what it was working on
 * (a model's answer, a prompt), so such a message goes through the gate like any other text.
 */
export async function errorSeen(e: unknown): Promise<unknown> {
  const text = e instanceof Error ? e.message : String(e)
  if (e instanceof Refused) return text
  return (await gate.revealWhenRated(text, {}, 8000)).value
}

// ---------- what the engineer made ----------

interface Mine {
  chats: string[]
  labs: string[]
}
const mineFile = (): string => join(store.libraryDir(), 'screen', 'engineer.json')
function mine(): Mine {
  try {
    const m = JSON.parse(readFileSync(mineFile(), 'utf8')) as Partial<Mine>
    return { chats: Array.isArray(m.chats) ? m.chats.map(String) : [], labs: Array.isArray(m.labs) ? m.labs.map(String) : [] }
  } catch {
    return { chats: [], labs: [] }
  }
}
function keep(kind: keyof Mine, id: string, there = true): void {
  const m = mine()
  m[kind] = there ? [...new Set([...m[kind], id])] : m[kind].filter((x) => x !== id)
  mkdirSync(join(store.libraryDir(), 'screen'), { recursive: true })
  writeFileSync(mineFile(), JSON.stringify(m, null, 2))
}
/** A test chat the lab made (lab/testchats.ts) in a session the engineer opened: the engineer's too. */
function madeInMyLab(id: string): boolean {
  const made = testchats.madeChat(id)
  return !!made && mine().labs.includes(made.session)
}
/** The owner's chat, lab session or character: not the engineer's to change. */
function own(kind: keyof Mine, id: unknown): string {
  const key = String(id ?? '')
  if (!mine()[kind].includes(key) && !(kind === 'chats' && madeInMyLab(key)))
    throw new Refused(
      kind === 'chats'
        ? `The chat ${key} is the owner's, and the engineer changes only chats it made itself. Branch it first (chats:fork with the chat and a message id), or start one (chats:create with a character id), and work in that.`
        : `The lab session ${key} is the owner's, and the engineer writes only into sessions it opened itself (lab:create).`
    )
  return key
}

/** An id as the app makes them. Anything else could name the same folder by another spelling (other case, a short name), and is not looked up. */
const ID = /^[A-Za-z0-9_-]{1,80}$/

async function notHidden(id: unknown, what: string): Promise<string> {
  const key = String(id ?? '')
  if (!ID.test(key)) throw new Refused(`That is not the id of a ${what}.`)
  // the folders of this PC do not tell capitals from small letters, so neither does this
  const lower = key.toLowerCase()
  for (const h of await gate.hiddenIds('engineer')) if (h.toLowerCase() === lower) throw new Refused(`This ${what} is hidden from the engineer by its owner. Nothing was done.`)
  return key
}

/** A file as the disk names it (its true capitals, no short names, no links), and where that is inside a folder; nothing when it is not inside. */
function insideOf(root: string, file: string): string[] | undefined {
  try {
    const parts = relative(realpathSync.native(root), realpathSync.native(file)).split(sep)
    return parts[0] === '..' || parts[0] === '' || /^[A-Za-z]:/.test(parts[0]) ? undefined : parts
  } catch {
    return undefined
  }
}
/** The character or chat a file of the library belongs to, by the folder it is really in. */
function ownerOf(file: string): string | undefined {
  const parts = insideOf(store.libraryDir(), file)
  return parts && parts.length > 2 && (parts[0] === 'characters' || parts[0] === 'chats') ? parts[1] : undefined
}

// ---------- the calls ----------

/** Calls that only read: the app's own, answered through the gate. */
const READS: Record<string, string> = {
  'chars:list': '() Every character card. A hidden one arrives with its ids and numbers only.',
  'chats:list': '(characterId?) Every chat, newest first: id, character, message count, when it last changed.',
  'chats:get': '(chatId) A whole chat: its messages with every variant, the direction, the scene, the picture and video records, and what each step cost.',
  'turn:flow': '(chatId, messageId | "last") How a reply was made, step by step: models, tokens, prices, seconds.',
  'turn:recipes': '(chatId, messageId | "last") What ComfyUI made for a reply: prompts, model files, sampler settings.',
  'settings:get': '() The settings.',
  'keys:status': '() Which keys are set (never the keys).',
  'comfy:status': '() Whether ComfyUI answers, and its queue.',
  'onboarding:get': '() The first-times record: what has been seen, the first-time questions, the answers of the first start.',
  'comfy:models': '() The model files ComfyUI lists.',
  'balances:list': '() What the accounts have left.',
  'video:workflows': '() The adopted video workflows.',
  'picture:workflows': '() The adopted picture workflows (styles, slice 2): what each takes and the values kept with it.',
  'sound:workflows': '() The adopted sound workflows.',
  'packs:list': '() The model packs.',
  'presets:list': '() The model presets.',
  'rules:list': '() The rule blocks as they stand. A block the screen rates private arrives as withheld, with its length.',
  'rulesets:get': '() The tags and the rulesets.',
  'styles:list': '() The styles a chat can be in, the default one first: id, name, a sentence, the tag every turn of the style carries, and the picture and video values it lays over Settings. A name or a sentence that is not rated yet arrives as withheld.',
  'styles:rules':
    "(styleId, step?) What each step of a turn in a style is told, level by level: the shared wording, one model's text of the generator blocks (with the archived shared and family texts, told false), the style's own rulesets and those of other tags, each with its length, how it is said (in place or after) and whether it is told. The steps: writer, director, caption, motion_prompt, line. A text that is not rated yet arrives as withheld.",
  'styles:overview':
    "() The Styles page's list: every style with what its pictures and videos are made with (workflow, pack and family by name, and the values a turn in it reads), how many chats are in it and name it, how many characters start a chat in it and name it, and which one is the app's default. A name or a sentence that is not rated yet arrives as withheld.",
  'styles:models':
    "(styleId?) A style's models in one answer (rule isolation): its picture checkpoint (workflow, pack, model, add-ons), its video model (main, end and extension workflows, pack) and its alternate video model (the alternate's profile: its own workflows and pack, which may be another checkpoint, and any of its other workflows that is of another model and not used), per condition (a ruleset's tags) the LoRAs or the workflow of the same pack it adds, and what is kept and not applied. Ids and names only.",
  'isolation:migration': '() The switch to rule isolation at the first start (isolationmigrate.migrateAtStart): when it ran, the files it backed up and where, and its counts (packs by kind, texts written, kept, with the former advice added and empty, per block, ruleset parts), with each text written by pack id, key and length. No text. {ran: false} while it has not run.',
  'styles:pinning':
    '() The switch to styles that own their values, at the first start (stylepin.pinAtStart): when it ran, the styles files it backed up and where, how many styles other than the default one there were, how many were made to hold all their own picture and video values and how many did already, and the ids made whole. No text. {ran: false} while it has not run.',
  'styles:notApplied':
    "() What the library holds that would swap a model in by condition and is kept, not applied (rule isolation): rulesets' picture models and video workflows of another checkpoint (by tags, with the styles they are not applied in), alternate profiles (a style's alternate video model, its own of any pack) whose workflow for an end picture or for continuing is of another pack than the profile's own workflow (by style id and slot), and how many chats no longer carry Settings' default chat tags (in a style other than the default one, with none of their own). Counts and ids only.",
  'styles:files': '() The style files in the folder of style files (slice 6 of styles): each file\'s name, the style it holds (id and name), when it was written and its size. A name that is not rated yet arrives as withheld.',
  'styles:check':
    "(file, choices?) What a style file of that folder (by its name) would do on this PC, before anything is written: the style and what it is made with, its tag and own rules (part, family or pack, length, how each is said), its packs as a pack file's check gives them (workflows, family, model files here or missing with where they come from), and what it meets here with the choices it needs. Nothing is written. A text that is not rated yet arrives as withheld.",
  'picture:options':
    "(workflow) What Settings, Images offers for a picture workflow ('' none): the values it takes, the choices of its own loader nodes as ComfyUI's node info gives them, and the values kept with it.",
  'packs:families': '() The families of models: each with its packs and its archived text of the blocks worded for a model (rule isolation: told to no turn).',
  'rules:archive': '(block) The archive of a generator block (rule isolation): its shared text and every family\'s text of it, each told to no turn. A text that is not rated yet arrives as withheld.',
  'shots:list': '() The kinds of shot a video turn is filmed as: each shot tag with the wording its ruleset holds for the director, as the lab wrote them.',
  'resources:list': '() The Models view: every model on this PC and the sets they form.',
  'lab:sessions': '() The lab sessions: id, state, model, what each has cost.',
  'lab:get': '(sessionId) A lab session: its messages, tool calls with arguments and results, image records, costs.',
  'lab:trialCard':
    "(sessionId, trialId) A lab trial's card as the owner's page gets it: its tiles by variant and run with their state, text and media, the details per tile (seconds, memory, model files, text models with tokens and cost), the totals. A blind trial whose labels are not back arrives as the owner sees it: shuffled tiles with nothing that tells them apart. A trial of a hidden chat is hidden whole.",
  'lab:setup': "() The lab's settings, notes, brief, tickets and rule list."
}

/** Calls that change a chat, by its id as their first argument: only in a chat the engineer made. */
const IN_MY_CHAT: Record<string, string> = {
  'turn:send': '(chatId, text, { kind: "text" | "image" | "video", quality?, guide? }) Sends a message. Returns at once: follow it with wait.',
  'turn:regenerate': '(chatId, messageId?, "all" | "text", guide?, { kind?: "text" | "image" | "video", quality?: "standard" | "high", parts? }) Another variant of a reply, sent as it was or as kind says.',
  'media:redo': '(chatId, swipeId, { image?: boolean, video?: boolean, quality?, parts? }) The picture, the video or both made again in place; the text stays.',
  'turn:stop': '(chatId) Stops the turn under way.',
  'turn:retry': '(chatId, messageId) Makes a failed reply again.',
  'turn:continue': '(chatId) Continues a reply that was cut off.',
  'image:rerender': '(chatId, swipeId, prompt?, aspect?, keepSeed?, alternate?, view?) Renders a picture again (alternate: a name, or null for the standard path).',
  'image:rerenderEnd': '(chatId, swipeId) Renders the last picture of a first-and-last turn again.',
  'image:cancel': '(chatId, swipeId) Stops a render.',
  'video:make': '(chatId, swipeId, { endSwipeId?, extend?, sound?, quality?, line? }) A video of a picture.',
  'video:cancel': '(chatId, swipeId) Stops a video.',
  'video:delete': '(chatId, swipeId) Removes a video.',
  'msg:edit': '(chatId, messageId, content)',
  'msg:delete': '(chatId, messageId, andAfter)',
  'msg:swipe': '(chatId, messageId, index) Picks a variant.',
  'chats:delete': '(chatId) Deletes a chat the engineer made.',
  'chats:rename': '(chatId, title)',
  'chats:setPov': '(chatId, "first" | "second" | "third")',
  'chats:setTags': '(chatId, tags | null)',
  'chats:setStyle': '(chatId, styleId | null) The style its new turns are made in (styles:list); null: it follows its character\'s default style and the app\'s again.',
  'chats:setDirection': '(chatId, direction)',
  'scene:establish': '(chatId) Sets the opening scene up again.'
}

const OWN: Record<string, string> = {
  help: '() This list.',
  status: '() How the screen stands: whether the owner has said what is private (criteria: unset, set or everything; while unset nothing is rated and no content is handed over), how many questions and terms (counts only), the model that rates, how many ratings hold, how many are waiting, what it has cost, the last failure.',
  mine: '() The chats and lab sessions the engineer made.',
  wait: '({ chat?, lab?, seconds? }) Waits (at most 100 s a call) until that chat has nothing under way (no reply being written, no picture or video being made) or that lab session is no longer running, and until what it holds has been rated. Answers { settled, busy, unrated }.',
  'chars:get': '(characterId) One character card.',
  'chars:pictures': '(characterId) The pictures of a character that is not hidden (thumbnail, reference, turned views, the persona\'s pictures with it), each with its file name, its tag (public or private), who gave the tag, and for a tag of the checking model its highest yes to the owner\'s questions (p). A picture without a tag is put to the checking model now; pass "wait" to have its tag in the answer. The files themselves are asked for at /api/audit/media/characters/<id>/<file>.',
  'chats:create': '(characterId, styleId?) A new chat with a character that is not hidden, in the style given (styles:list), else in the character\'s default style, else the app\'s. It is the engineer\'s from then on, unless the owner hides it.',
  'chats:fork': '(chatId, messageId, content?, generate?) A branch of a chat up to that message, with its pictures. The branch is the engineer\'s; the chat it was made from is not changed.',
  'lab:create': '() A new lab session, the engineer\'s.',
  'lab:send':
    '(sessionId, text) Writes to the orchestrator as the engineer, in a session the engineer opened. The orchestrator is told who is asking and that its reply passes the screen; a reply rated private is not handed over, and it is asked to say it again without the content. Returns at once: follow it with wait.',
  'lab:stop': '(sessionId)',
  'lab:rename': '(sessionId, title)',
  'lab:delete': '(sessionId) Deletes a lab session the engineer opened.',
  file: '(path) A text file of the library folder or of .lab in the repository (tickets, saved workflows, notes), through the gate: JSON value by value, any other text paragraph by paragraph. Paths are relative to "library/" or ".lab/", e.g. ".lab/tickets/T-0044.md" or "library/rules.json".',
  sweep: '(scope?: "rules" | "characters" | "chats" | "lab" | "names" | "all") Asks for everything of that scope that is not hidden and has no rating yet to be rated, in the background. Answers how much was asked for. Nothing of it is returned.'
}

const BUSY_STATES = new Set(['queued', 'running'])
/** What a chat has under way, in words; empty when nothing. */
function busyIn(chat: Chat): string[] {
  const out: string[] = []
  if (chat.establishing) out.push('the opening scene')
  for (const m of chat.messages)
    for (const s of m.swipes) {
      if (s.status === 'writing' || s.status === 'directing') out.push(`a reply (${s.status})`)
      // a reply is done before its caption is written and its picture queued: the turn is under way until its last part ends
      else if (notify.isWorking(s.id)) out.push('a reply (its picture or video to come)')
      if (s.image && BUSY_STATES.has(s.image.status)) out.push('a picture')
      if (s.endImage && BUSY_STATES.has(s.endImage.status)) out.push('a last picture')
      if (s.image?.video && BUSY_STATES.has(s.image.video.status)) out.push('a video')
      if (s.audioStatus === 'generating') out.push('a voice')
    }
  return out
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

async function waitFor(o: { chat?: unknown; lab?: unknown; seconds?: unknown }, hidden: Set<string>): Promise<unknown> {
  const until = Date.now() + Math.min(100, Math.max(1, Number(o.seconds) || 60)) * 1000
  for (;;) {
    let busy: string[] = []
    let holds: unknown
    if (o.chat) {
      const chat = await store.getChat(String(o.chat))
      if (!chat) throw new Refused('No such chat.')
      busy = busyIn(chat)
      holds = chat
    } else if (o.lab) {
      const session = await lab.getSession(String(o.lab))
      if (session.status === 'running') busy = ['a lab turn']
      holds = session
    }
    const unrated = busy.length ? [] : gate.unratedIn(holds, { hiddenIds: hidden })
    if (!busy.length) ratings.want(unrated)
    const waiting = ratings.pending()
    if (!busy.length && !(unrated.length && waiting)) return { settled: true, busy: [], unrated: unrated.length }
    if (Date.now() >= until) return { settled: false, busy, unrated: unrated.length, rating: waiting }
    await sleep(500)
  }
}

/** A lab session as the engineer is handed it: a tool call on a hidden chat or character, and a picture that came from one, are hidden whole. */
async function labSeen(session: LabSession, hidden: Set<string>): Promise<gate.Seen> {
  // where each picture came from; when that cannot be looked up, every picture counts as hidden
  const from = await lab.mediaSources(session.id).catch(() => undefined)
  const names = (text: string): boolean => {
    if (!hidden.size) return false
    for (const id of hidden) if (text.includes(id)) return true
    return false
  }
  const total: ScreenCount = { private: 0, unrated: 0, hidden: 0 }
  const unrated: string[] = []
  const part = (value: unknown, hide: boolean): unknown => {
    const seen = gate.reveal(value, { hiddenIds: hidden, hidden: hide })
    for (const k of Object.keys(total) as (keyof ScreenCount)[]) total[k] += seen.withheld[k]
    unrated.push(...seen.unrated)
    return seen.value
  }
  const value = {
    ...(part({ ...session, items: undefined, images: undefined }, false) as object),
    items: session.items.map((item) => part(item, item.kind === 'tool' && names(item.args))),
    images: Object.fromEntries(Object.entries(session.images ?? {}).map(([id, image]) => [id, part(image, !from || (!!from[id] && hidden.has(from[id])))]))
  }
  return { value, withheld: total, unrated: [...new Set(unrated)] }
}

const REPO_LAB = resolve(__dirname, '../../.lab')
// keys, and the owner's own words for what is private (screencriteria.ts)
const NOT_SERVED = /(^|[\\/])(keys|access|push|tls|engineer)\.json$|\.(pem|key|crt)$|(^|[\\/])screen[\\/]criteria/i

/** A text file of the library or of .lab, as the gate hands it over. */
async function fileSeen(path: unknown, hidden: Set<string>): Promise<gate.Seen> {
  const rel = String(path ?? '').replace(/\\/g, '/')
  const split = /^(library|\.lab|lab)\/(.+)$/.exec(rel)
  if (!split) throw new Refused('A path starts with "library/" (the library folder), "lab/" (the lab\'s folder beside it) or ".lab/" (tickets and workflows in the repository).')
  const at = [split[1] === 'library' ? store.libraryDir() : split[1] === 'lab' ? labConfig.labDir() : REPO_LAB, split[2]]
  const file = resolve(at[0], at[1])
  if (!(file === at[0] || file.startsWith(at[0] + sep))) throw new Refused('That path leaves its folder.')
  if (NOT_SERVED.test(file)) throw new Refused('That file holds keys or the screen\'s own records, and is not served.')
  if (!['.json', '.jsonl', '.md', '.txt'].includes(extname(file).toLowerCase())) throw new Refused('Only text files are read this way (.json, .jsonl, .md, .txt). A picture or a video is asked for at /api/audit/media/.')
  if ((await stat(file)).size > 8e6) throw new Refused('That file is over 8 MB.')
  if (!existsSync(file)) throw new Refused('No such file.')
  // a file inside a hidden character's or chat's folder, by the folder it is really in and not by how the path was written
  if (!insideOf(at[0], file)) throw new Refused('That path leaves its folder.')
  const folder = ownerOf(file)
  const hide = !!folder && hidden.has(folder)
  const text = await readFile(file, 'utf8')
  const ext = extname(file).toLowerCase()
  let value: unknown
  if (ext === '.json') value = JSON.parse(text)
  else if (ext === '.jsonl')
    value = text
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => {
        try {
          return JSON.parse(l) as unknown
        } catch {
          return l
        }
      })
  // any other text paragraph by paragraph, so that one private paragraph does not take the file with it
  else value = { paragraphs: text.split(/\n\s*\n/).filter((p) => p.trim()) }
  // a lab session's own record is read as the call lab:get reads it: a tool call on a hidden chat is hidden whole
  const ofSession = insideOf(labConfig.sessionsDir(), file)
  if (ofSession?.length === 2 && /^session(-private)?\.json$/.test(ofSession[1]) && value && typeof value === 'object' && Array.isArray((value as LabSession).items)) return labSeen(value as LabSession, hidden)
  return gate.reveal(value, { hiddenIds: hidden, hidden: hide })
}

/** Everything of a scope that is not rated yet, asked for. */
async function sweep(scope: unknown, base: Base, hidden: Set<string>): Promise<unknown> {
  const want = String(scope ?? 'all')
  const all = want === 'all'
  const o = { hiddenIds: hidden }
  const found: Record<string, number> = {}
  const add = (name: string, value: unknown): void => {
    const texts = gate.unratedIn(value, o)
    found[name] = (found[name] ?? 0) + texts.length
    ratings.want(texts)
  }
  if (all || want === 'rules') {
    add('rules', await base('rules:list'))
    add('rules', await base('rulesets:get'))
    add('rules', await base('styles:list'))
    add('rules', await base('shots:list'))
    add('rules', await base('packs:list'))
    // the style files (slice 6 of styles): nothing hands them out whole, but their file names wait for their ratings
    add('rules', await styleFileStore.readAll())
  }
  if (all || want === 'characters') add('characters', await store.listCharacters())
  if (all || want === 'chats') for (const s of await store.listChats()) if (!hidden.has(s.id) && !hidden.has(s.characterId)) add('chats', await store.getChat(s.id))
  if (all || want === 'lab') {
    add('lab', await base('lab:setup'))
    // the lab's saved trials: nothing hands them out, but their file names wait for their ratings
    add('lab', await savedTrialFiles.readAll())
  }
  // the names of models, files and workflows: identifiers that are not made of the app's own words wait for a rating too
  if (all || want === 'names')
    for (const name of ['settings:get', 'comfy:models', 'resources:list', 'video:workflows', 'picture:workflows', 'sound:workflows', 'presets:list', 'lab:sessions']) add('names', await base(name).catch(() => null))
  return { askedFor: found, waiting: ratings.pending() }
}

export interface Answer {
  result: unknown
  screen: { withheld: ScreenCount; rating: number; note?: string }
}

const noneWithheld = (): ScreenCount => ({ private: 0, unrated: 0, hidden: 0 })

/** One call of the audit API. wait: how long (seconds) to wait for texts that are not rated yet before answering. */
export async function call(name: string, args: unknown[], wait: number, base: Base): Promise<Answer> {
  const hidden = await gate.hiddenIds('engineer')
  const o = { hiddenIds: hidden }
  const ms = Math.min(60, Math.max(0, wait || 0)) * 1000
  const plain = (result: unknown): Answer => ({ result, screen: { withheld: noneWithheld(), rating: ratings.pending() } })
  const through = async (value: unknown): Promise<Answer> => {
    const first = gate.reveal(value, o)
    if (!ms || !first.unrated.length) return answered(await gate.revealWhenRated(value, o, 0))
    await ratings.settle(first.unrated, ms)
    // what the owner hid while this waited is hidden in the answer
    return answered(await gate.revealWhenRated(value, { hiddenIds: await gate.hiddenIds('engineer') }, 0))
  }
  const answered = (seen: gate.Seen): Answer => ({
    result: seen.value ?? null,
    screen: {
      withheld: seen.withheld,
      rating: ratings.pending(),
      ...(seen.withheld.unrated ? { note: 'Some of this is not rated yet and has been asked for: call again in a few seconds, or pass "wait".' } : {})
    }
  })

  if (name === 'help') return plain({ reads: READS, inAChatTheEngineerMade: IN_MY_CHAT, other: OWN, media: 'GET /api/audit/media/<chats|characters|persona>/<id>/<file> or /api/audit/media/lab/<session>/<file>: served when rated public, else 403 (private, hidden) or 409 (not rated).' })
  if (name === 'status') {
    // the last failure is the words of a service, which can quote what it was sent: a text like any other
    const status = await ratings.status()
    return plain({ dev: DEV, ...status, lastError: status.lastError ? (await gate.revealWhenRated(status.lastError, {}, 5000)).value : undefined })
  }
  if (name === 'mine') return plain(mine())
  if (name === 'wait') return plain(await waitFor((args[0] ?? {}) as Record<string, unknown>, hidden))
  if (name === 'sweep') return plain(await sweep(args[0], base, hidden))
  if (name === 'file') {
    const seen = await fileSeen(args[0], hidden)
    if (ms && seen.unrated.length) {
      await ratings.settle(seen.unrated, ms)
      return answered(await fileSeen(args[0], hidden))
    }
    ratings.want(seen.unrated)
    return answered(seen)
  }
  if (name === 'chars:pictures') return plain(await screenfiles.pictureTags(await notHidden(args[0], 'character'), { rate: true, wait: ms }))
  if (name === 'chars:get') return through((await store.getCharacter(String(args[0] ?? ''))) ?? null)
  if (name === 'lab:get') {
    let seen = await labSeen((await base('lab:get', args[0])) as LabSession, hidden)
    if (ms && seen.unrated.length) {
      await ratings.settle(seen.unrated, ms)
      seen = await labSeen((await base('lab:get', args[0])) as LabSession, hidden)
    }
    ratings.want(seen.unrated)
    return answered(seen)
  }
  if (name === 'lab:trialCard') {
    // a trial made from a hidden chat is hidden whole, as a tool call that names one is in lab:get
    const chat = await lab.trialChat(String(args[0] ?? ''), args[1]).catch(() => undefined)
    const card = await base(name, ...args)
    if (chat && hidden.has(chat)) return answered(gate.reveal(card, { hiddenIds: hidden, hidden: true }))
    return through(card)
  }
  if (name in READS) return through(await base(name, ...args))

  // ----- what changes something: only in what the engineer made -----
  if (name === 'chats:create') {
    const chat = (await base('chats:create', await notHidden(args[0], 'character'), ...(args[1] === undefined ? [] : [args[1]]))) as Chat
    keep('chats', chat.id)
    return through(chat)
  }
  if (name === 'chats:fork') {
    const chat = (await base('chats:fork', await notHidden(args[0], 'chat'), ...args.slice(1))) as Chat
    keep('chats', chat.id)
    return through(chat)
  }
  if (name in IN_MY_CHAT) {
    // its own chat, unless the owner has hidden it since
    const id = await notHidden(own('chats', args[0]), 'chat')
    const result = await base(name, id, ...args.slice(1))
    if (name === 'chats:delete') keep('chats', id, false)
    return through(result)
  }
  if (name === 'lab:create') {
    const session = (await base('lab:create')) as LabSession
    keep('labs', session.id)
    return through(session)
  }
  if (name === 'lab:send') {
    const text = String(args[1] ?? '').trim()
    if (!text) throw new Refused('Write a message first.')
    await lab.send(own('labs', args[0]), text, { engineer: true })
    return plain(null)
  }
  if (name === 'lab:stop' || name === 'lab:rename' || name === 'lab:delete') {
    const id = own('labs', args[0])
    const result = await base(name, id, ...args.slice(1))
    if (name === 'lab:delete') keep('labs', id, false)
    return through(result)
  }
  throw new Refused(`"${name}" is not a call of the audit API. The call "help" lists them.`)
}

// ---------- pictures and videos ----------

const PICTURE = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const VIDEO = new Set(['.mp4', '.m4v', '.mov', '.webm'])

const within = <T>(job: Promise<T>, ms: number): Promise<T | undefined> => {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([job, new Promise<undefined>((done) => (timer = setTimeout(() => done(undefined), ms)))]).finally(() => clearTimeout(timer))
}

/**
 * Whether a media file is handed to the engineer. rel: its path as /media/ has it
 * ("chats/<id>/images/x.png", "lab/<session>/img-007.png"); file: where it is on disk.
 * Served only when the file is rated public. One that has no rating is rated now, and waited for.
 */
export async function media(rel: string, file: string): Promise<{ serve: true } | { serve: false; status: number; body: Record<string, unknown> }> {
  const refuse = (status: number, why: string, more?: string): { serve: false; status: number; body: Record<string, unknown> } => ({ serve: false, status, body: { withheld: why, ...(more ? { note: more } : {}) } })
  // a path names its file directly: one that climbs out of a folder and into another is not looked up
  if (/(^|[\\/])\.\.([\\/]|$)/.test(rel) || rel.includes('\\')) return refuse(403, 'not served', 'A path names its file directly, without "..".')
  const ext = extname(file).toLowerCase()
  if (!PICTURE.has(ext) && !VIDEO.has(ext)) return refuse(403, 'not served', 'Only pictures and videos are served through the screen. A sound follows the text it speaks.')
  if (!existsSync(file)) return { serve: false, status: 404, body: { error: 'Not found' } }
  // whose file it is goes by the folder it is really in, not by how the path was written
  const hiddenNow = async (): Promise<boolean> => {
    const hidden = await gate.hiddenIds('engineer')
    const owner = ownerOf(file)
    if (owner && hidden.has(owner)) return true
    const ofLab = insideOf(labConfig.sessionsDir(), file)
    if (ofLab?.length === 2) {
      // a picture the lab loaded from a chat: hidden with that chat, and when its source cannot be looked up
      const from = await lab.mediaSources(ofLab[0]).catch(() => undefined)
      const id = ofLab[1].replace(/\.[^.]+$/, '')
      if (!from || (from[id] && hidden.has(from[id]))) return true
    }
    return false
  }
  if (await hiddenNow()) return refuse(403, 'hidden')
  // a file of a chat in a style the owner marked private, and a picture the lab loaded from one: private, unasked (hiddenNow has just read them)
  const privateNow = async (): Promise<boolean> => {
    const chats = gate.privateChatIds()
    if (!chats.size) return false
    const owner = ownerOf(file)
    if (owner && chats.has(owner)) return true
    const ofLab = insideOf(labConfig.sessionsDir(), file)
    if (ofLab?.length !== 2) return false
    const from = await lab.mediaSources(ofLab[0]).catch(() => undefined)
    const source = from?.[ofLab[1].replace(/\.[^.]+$/, '')]
    return !!source && chats.has(source)
  }
  if (await privateNow()) return { serve: false, status: 403, body: { withheld: 'private', ratedBy: 'style' } }
  const data = await readFile(file)
  if (PICTURE.has(ext) && ratings.animated(data) && ratings.fileRating(data)?.r !== 'public') return refuse(403, 'not served', 'A picture that moves (a GIF, an animated WebP or PNG) is served only with the owner\'s own tag: the checking model is shown one frame of it.')
  const entry = ratings.fileRating(data) ?? (PICTURE.has(ext) ? await within(ratings.ratePicture(data), 30_000) : await within(ratings.rateVideo({ data, ext: ext.slice(1) }, { first: true }), 90_000))
  // what the owner hid while this was being rated is not served
  if (entry?.r === 'public') return (await hiddenNow()) ? refuse(403, 'hidden') : (await privateNow()) ? { serve: false, status: 403, body: { withheld: 'private', ratedBy: 'style' } } : { serve: true }
  // why, in numbers: who tagged it, and how sure the checking model was
  if (entry?.r === 'private') return { serve: false, status: 403, body: { withheld: 'private', ratedBy: entry.by, ...(entry.by === 'model' && entry.p !== undefined ? { p: entry.p } : {}) } }
  return refuse(409, 'unrated', 'It could not be rated yet. Ask again later; the call "status" says what failed last.')
}

/** For the settings page and the scene panel: how the screen stands. */
export const status = async (): Promise<ScreenStatus> => ({ dev: DEV, ...(await ratings.status()) })
