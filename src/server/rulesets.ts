import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import * as privatefiles from './privatefiles'
import { alternateNameProblem, type AlternateSpec } from '../shared/alternates'
import {
  BUILT_IN_TAGS,
  hasUses,
  isBuiltIn,
  isConditional,
  isFact,
  isModelPart,
  isShot,
  isShotPart,
  knownTags,
  MAX_RULESET_LORAS,
  MAX_RULE_TAGS,
  MAX_RULESET_TEXT,
  MAX_RULESETS,
  MAX_TAGS_PER_SET,
  openRulesets,
  RULESET_PARTS,
  rulesetOf,
  stackOf,
  tagKey,
  tagKind,
  tagName,
  tagNamed,
  tagSet,
  tagText,
  usesOf,
  type RulesetLibrary,
  type RulesetLora,
  type RulesetPictureUses,
  type RulesetPart,
  type RulesetStack,
  type RulesetText,
  type RulesetUses,
  type RulesetVideo,
  type RuleTag,
  type Ruleset,
  type UsesStack
} from '../shared/rulesets'
import { familyKey, layerKey } from '../shared/packs'
import { SHOT_CAMERAS, SHOT_OFFERS, type ShotSpec } from '../shared/shots'
import { STARTER_SHOTS, type StarterShot } from './shotstarter'
import { add } from './calls'
import { libraryDir } from './store'
import { notInTrial, trialLibrary } from './trialinputs'
import { checkSlot, cleanVariantValues } from './video'

/**
 * The library of tags and rulesets (shared/rulesets.ts says what they are). Kept in the library
 * folder like the rewritten rule blocks (rulesets.json, every change logged in
 * rulesets-history.jsonl), so it survives updates and a change can be put back by hand.
 *
 * The lab's orchestrator writes it (its ruleset tools), as it writes the rule blocks: it sees what the
 * wording produces. The owner says which tags a chat has.
 */

const file = (): string => join(libraryDir(), 'rulesets.json')
const historyFile = (): string => join(libraryDir(), 'rulesets-history.jsonl')

// Kept in two files by what the screen has rated each tag and ruleset (privatefiles.ts): rulesets.json holds
// those rated public, rulesets-private.json the others. Here they are read and written as one.
const SPLIT: privatefiles.Container[] = [
  { path: ['tags'], key: (t: { name?: string }) => String(t?.name ?? '') },
  { path: ['rulesets'], key: (r: { tags?: string[] }) => (Array.isArray(r?.tags) ? r.tags.join('+') : '') }
]
privatefiles.kept.stores.push({ file: () => file(), containers: SPLIT })
privatefiles.kept.logs.push(() => historyFile())
// The kinds of shot were a store of their own for a few hours of 2026-12-12 (shots.json): what it held is taken into
// this library once (withShots). Its log of changes stays where it is, and stays one of the logs the screen keeps.
const oldShotsFile = (): string => join(libraryDir(), 'shots.json')
const OLD_SHOTS: privatefiles.Container[] = [{ path: ['cards'], key: (c: { id?: string }) => String(c?.id ?? '') }]
privatefiles.kept.logs.push(() => join(libraryDir(), 'shots-history.jsonl'))

let cache: { mtime: string; lib: RulesetLibrary } | undefined

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, max) : '')

/** What a ruleset uses, as it can be used: a model by name, add-ons with a strength, a video workflow with values a render can take. undefined when there is nothing. */
function cleanLoras(raw: unknown): RulesetLora[] {
  const loras: RulesetLora[] = []
  for (const l of Array.isArray(raw) ? (raw as RulesetLora[]) : []) {
    const name = text(l?.name, 300)
    if (!name || loras.some((x) => x.name === name)) continue
    const strength = typeof l.strength === 'number' && Number.isFinite(l.strength) ? Math.min(4, Math.max(-4, l.strength)) : 1
    const trigger = text(l.trigger, 300)
    loras.push({ name, strength, ...(trigger ? { trigger } : {}) })
    if (loras.length >= MAX_RULESET_LORAS) break
  }
  return loras
}

/** A picture pack's id, as shared/packs.ts makes one. */
const PACK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/

function cleanUses(raw: unknown): RulesetUses | undefined {
  const u = (raw && typeof raw === 'object' ? raw : {}) as RulesetUses
  const out: RulesetUses = {}
  const model = text(u.model, 300)
  if (model) out.model = model
  const loras = cleanLoras(u.loras)
  if (loras.length) out.loras = loras
  const video = cleanVariantValues(u.video)
  if (video) out.video = video
  // the picture model and add-ons for an adopted picture workflow's pack (slice 2 of styles)
  const pictureFor: Record<string, RulesetPictureUses> = {}
  for (const [id, v] of Object.entries(u.pictureFor && typeof u.pictureFor === 'object' ? u.pictureFor : {}).slice(0, 60)) {
    if (!PACK_ID.test(id) || !v || typeof v !== 'object') continue
    const m = text(v.model, 300)
    const l = cleanLoras(v.loras)
    if (m || l.length) pictureFor[id] = { ...(m ? { model: m } : {}), ...(l.length ? { loras: l } : {}) }
  }
  if (Object.keys(pictureFor).length) out.pictureFor = pictureFor
  return out.model || out.loras || out.video || out.pictureFor ? out : undefined
}

/** What a tag says of the shot it is a kind of, as it can be used. undefined for a tag that is none (a shot has a camera, and a condition). */
function cleanShot(raw: unknown, when: string): ShotSpec | undefined {
  const o = (raw && typeof raw === 'object' ? raw : undefined) as Partial<ShotSpec> | undefined
  const camera = SHOT_CAMERAS.find((c) => c === o?.camera)
  if (!o || !camera || !when) return undefined
  const title = text(o.title, 60)
  const move = camera === 'moves' ? text(o.move, 300) : ''
  return { ...(title ? { title } : {}), camera, ...(move ? { move } : {}), ...(o.directed === true ? { directed: true } : {}), ...(typeof o.alternate === 'string' && tagName(o.alternate) ? { alternate: tagName(o.alternate)! } : {}), pass: text(o.pass, 4000) }
}

/** A tag as it was read (from the library's file, or from a pack's). undefined for what is none. */
function cleanTag(raw: unknown): RuleTag | undefined {
  const t = (raw && typeof raw === 'object' ? raw : {}) as RuleTag
  const name = tagName(t.name)
  if (!name) return undefined
  const when = text(t.when, 4000)
  const shot = cleanShot(t.shot, when)
  const alternate = shot ? undefined : cleanAlternate(t.alternate, name, when)
  return { name, about: text(t.about, 400), ...(when ? { when } : {}), ...(shot ? { shot } : {}), ...(alternate ? { alternate } : {}) }
}

/** What a tag says of the alternate it is, as it can be used. undefined for a tag that is none (an alternate has a condition, and a name the director can answer under). */
function cleanAlternate(raw: unknown, name: string, when: string): AlternateSpec | undefined {
  if (!raw || typeof raw !== 'object' || !when || alternateNameProblem(name)) return undefined
  const o = raw as AlternateSpec
  const video = text(o.video, 4000)
  const otherwise = text(o.otherwise, 4000)
  const check = text(o.check, 600)
  return { ...(video ? { video } : {}), ...(otherwise ? { otherwise } : {}), ...(o.private === true ? { private: true } : {}), ...(check ? { check } : {}) }
}

/** A library as it was read, with everything that is not one left out: a file edited by hand must not break a turn. */
function clean(raw: unknown): RulesetLibrary {
  const o = (raw && typeof raw === 'object' ? raw : {}) as { tags?: unknown; rulesets?: unknown; starters?: unknown }
  const tags: RuleTag[] = []
  for (const t of Array.isArray(o.tags) ? o.tags : []) {
    const tag = cleanTag(t)
    // a name the app has a tag of its own for is that tag, whatever a file says of it
    if (!tag || isBuiltIn(tag.name) || tags.some((x) => x.name === tag.name)) continue
    tags.push(tag)
  }
  // the tags the app has by itself are part of every library
  tags.push(...BUILT_IN_TAGS.map((t) => ({ ...t })))
  const rulesets: Ruleset[] = []
  for (const r of Array.isArray(o.rulesets) ? o.rulesets : []) {
    const set = tagSet((r as Ruleset)?.tags).filter((n) => tags.some((t) => t.name === n))
    if (!set.length || rulesets.some((x) => tagKey(x.tags) === tagKey(set))) continue
    const parts: Ruleset['parts'] = {}
    for (const part of RULESET_PARTS) {
      const p = (r as Ruleset).parts?.[part]
      const body = text(p?.text, MAX_RULESET_TEXT)
      if (body) parts[part] = { text: body, ...(p?.replace ? { replace: true } : {}) }
    }
    const was = r as Ruleset
    const uses = cleanUses(was.uses)
    // the video part as it is worded for one model pack: by pack id, whatever packs there are now (a pack that is gone leaves its text unused, not lost);
    // and for a family of models, by family:<id> (slice 3 of styles). The caption part likewise, for a picture pack or family.
    const byModel = (raw: unknown): Record<string, RulesetText> => {
      const out: Record<string, RulesetText> = {}
      for (const [key, p] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
        const id = layerKey(key)
        const body = text((p as RulesetText)?.text, MAX_RULESET_TEXT)
        if (id && body) out[id] = { text: body, ...((p as RulesetText).replace ? { replace: true } : {}) }
      }
      return out
    }
    const videoFor = byModel(was.videoFor)
    const captionFor = byModel(was.captionFor)
    rulesets.push({
      tags: set,
      about: text(was.about, 400),
      parts,
      ...(Object.keys(videoFor).length ? { videoFor } : {}),
      ...(Object.keys(captionFor).length ? { captionFor } : {}),
      ...(uses ? { uses } : {}),
      createdAt: text(was.createdAt, 40) || new Date(0).toISOString(),
      changedAt: text(was.changedAt, 40) || undefined,
      changedBy: text(was.changedBy, 80) || undefined
    })
  }
  const starters = Array.isArray(o.starters) ? [...new Set(o.starters.filter((x): x is string => typeof x === 'string'))] : []
  return { tags, rulesets, ...(starters.length ? { starters } : {}) }
}

/** A name a kind of shot can take in this library: its own, or, where a tag or a fact of a turn has that name already, the name with "-shot" after it. '' when neither is free. */
function shotName(lib: RulesetLibrary, wanted: string): string {
  for (const name of [tagName(wanted), tagName(`${wanted.slice(0, 25)}-shot`)]) if (name && !isFact(name) && !tagNamed(lib, name)) return name
  return ''
}

/**
 * The kinds of shot a library begins with, given once (RulesetLibrary.starters): each as a tag
 * with the ruleset of that tag alone. A library that had its shots in a store of their own
 * (shots.json, 2026-12-12) is given those as they were, whoever wrote them; any other library is
 * given the starter set (shotstarter.ts). From then on they are the lab's, and a library whose
 * shots were all removed stays without any.
 */
function withShots(lib: RulesetLibrary): { lib: RulesetLibrary; from: 'the store of their own' | 'the starter set'; shots: string[] } {
  const old = privatefiles.readSplit(oldShotsFile(), OLD_SHOTS) as { cards?: unknown } | undefined
  const was = old && Array.isArray(old.cards) ? (old.cards as (StarterShot & { createdAt?: string; changedAt?: string; changedBy?: string })[]) : undefined
  const next = copy(lib)
  const now = new Date().toISOString()
  const shots: string[] = []
  for (const c of was ?? STARTER_SHOTS.map((s) => ({ ...s, createdAt: now, changedAt: now, changedBy: 'starter' }))) {
    const when = text(c?.when, 4000)
    const picture = text(c?.picture, MAX_RULESET_TEXT)
    const name = shotName(next, String(c?.id ?? ''))
    const shot = cleanShot({ title: c?.name, camera: c?.camera, move: c?.move, directed: c?.offered === 'directed', pass: c?.pass }, when)
    if (!name || !shot || !picture || next.tags.length >= MAX_RULE_TAGS || next.rulesets.length >= MAX_RULESETS) continue
    next.tags.push({ name, about: text((c as { about?: string }).about, 400) || shot.title || name, when, shot })
    const parts: Ruleset['parts'] = { picture: { text: picture } }
    const account = text(c.account, MAX_RULESET_TEXT)
    const how = shot.camera === 'still' ? '' : text(c.cameraHow, MAX_RULESET_TEXT)
    if (account) parts.account = { text: account }
    if (how) parts.camera = { text: how }
    next.rulesets.push({ tags: [name], about: `How the shot "${shot.title || name}" is staged.`, parts, createdAt: text(c.createdAt, 40) || now, changedAt: text(c.changedAt, 40) || now, changedBy: text(c.changedBy, 80) || 'starter' })
    shots.push(name)
  }
  next.starters = [...(next.starters ?? []), 'shots']
  return { lib: next, from: was ? 'the store of their own' : 'the starter set', shots }
}

/** The library's file is not there, or it is and can be read: a file that cannot be read is left as it is, for whoever puts it right. */
function readable(): boolean {
  if (!existsSync(file())) return true
  try {
    JSON.parse(readFileSync(file(), 'utf8'))
    return true
  } catch {
    return false
  }
}

/** The library. Read again when the file changes, so a change made by another process (the lab's command line) is picked up. */
export function library(): RulesetLibrary {
  // inside a variant of a lab trial: its own ruleset texts laid over the library, for its calls only (trialinputs.ts)
  return trialLibrary(saved())
}

/** The library as it is kept. */
function saved(): RulesetLibrary {
  const mtime = privatefiles.stamp(file())
  if (cache && cache.mtime === mtime) return cache.lib
  // unreadable or not there: there are no rulesets
  const lib = clean(privatefiles.readSplit(file(), SPLIT))
  if (!lib.starters?.includes('shots') && readable()) {
    const given = withShots(lib)
    write(given.lib, { what: 'kinds of shot given to the library', by: 'the app', from: given.from, shots: given.shots })
    // what the store of their own held is in this library now
    for (const f of [oldShotsFile(), privatefiles.privateName(oldShotsFile())]) if (existsSync(f)) rmSync(f, { force: true })
    return saved()
  }
  cache = { mtime, lib }
  return lib
}

function write(next: RulesetLibrary, entry: Record<string, unknown>): void {
  // a lab trial's ruleset texts hold for its own calls only (trialinputs.ts)
  notInTrial('ruleset')
  mkdirSync(libraryDir(), { recursive: true })
  privatefiles.writeSplit(file(), next, SPLIT)
  cache = undefined
  privatefiles.appendLog(historyFile(), JSON.stringify({ at: new Date().toISOString(), ...entry }), entry)
}

const copy = (lib: RulesetLibrary): RulesetLibrary => ({
  ...(lib.starters ? { starters: [...lib.starters] } : {}),
  tags: lib.tags.map((t) => ({ ...t, ...(t.shot ? { shot: { ...t.shot } } : {}) })),
  rulesets: lib.rulesets.map((r) => ({ ...r, tags: [...r.tags], parts: { ...r.parts }, ...(r.videoFor ? { videoFor: { ...r.videoFor } } : {}), ...(r.captionFor ? { captionFor: { ...r.captionFor } } : {}), ...(r.uses ? { uses: { ...r.uses, loras: r.uses.loras?.map((l) => ({ ...l })), video: r.uses.video && { ...r.uses.video } } } : {}) }))
})

const tagsList = (lib: RulesetLibrary): string => (lib.tags.length ? lib.tags.map((t) => `${t.name} (${tagKind(t) === 'shot' ? 'a kind of shot' : tagKind(t)}: ${t.about || 'no description'})`).join('; ') : 'none yet')

// ---------- tags ----------

/** What of a kind of shot a call can set (ShotSpec, with offered for its directed mark). A text that is given replaces the one there; "-" takes title or move away. */
export interface ShotChange {
  title?: unknown
  camera?: unknown
  move?: unknown
  offered?: unknown
  alternate?: unknown
  pass?: unknown
}
const SHOT_FIELDS = ['title', 'camera', 'move', 'offered', 'alternate', 'pass'] as const

/** What of an alternate a call can set (AlternateSpec). A text that is given replaces the one there; "-" takes it away. */
export interface AlternateChange {
  video?: unknown
  otherwise?: unknown
  private?: unknown
  check?: unknown
}
const ALTERNATE_FIELDS = ['video', 'otherwise', 'private', 'check'] as const
const given = (v: unknown): boolean => v !== undefined && v !== null && !(typeof v === 'string' && !v.trim())

/**
 * Makes a tag, or changes one. about and when: what is given replaces what was there, what is not
 * given stays. kind says which of the three kinds it is, and has to agree with when: a conditional
 * tag and a kind of shot need their condition, and an always-on tag has none. A kind of shot has
 * what shot says of it beside (its camera and what a pass looks like are needed for a new one), and
 * a tag stays the kind it was made as where that is a shot or stops being one.
 */
export function saveTag(o: { name: unknown; about?: unknown; kind?: unknown; when?: unknown; shot?: ShotChange; alternate?: AlternateChange }, by: string): { tag: RuleTag; created: boolean } {
  const name = tagName(o.name)
  if (!name) throw new Error(`"${String(o.name ?? '')}" cannot be the name of a tag: one word of letters, digits and hyphens, at most 30 characters (e.g. realistic, slow-burn).`)
  if (isBuiltIn(name)) throw new Error(`"${name}" is a tag the app has by itself (${BUILT_IN_TAGS.find((t) => t.name === name)!.when}) It cannot be made or changed; a ruleset can be of it like of any tag. Nothing was saved.`)
  const lib = copy(library())
  const was = tagNamed(lib, name)
  if (!was && isFact(name)) throw new Error(`"${name}" is a fact the app knows of a turn by itself, and an "@when" line of a rule block can name it as it is: a tag cannot have this name. Nothing was saved.`)
  const about = typeof o.about === 'string' ? text(o.about, 400) : (was?.about ?? '')
  if (!about) throw new Error(`The tag "${name}" needs its description (about): one sentence on what it stands for. Nothing was saved.`)
  const kind = o.kind === 'conditional' || o.kind === 'always-on' || o.kind === 'shot' || o.kind === 'alternate' ? o.kind : undefined
  let when = typeof o.when === 'string' ? text(o.when, 4000) : (was?.when ?? '')
  const sent = SHOT_FIELDS.filter((f) => given(o.shot?.[f]))
  const asShot = kind === 'shot' || (!kind && !!was?.shot)
  if (was && kind && (kind === 'shot') !== !!was.shot)
    throw new Error(`"${name}" is ${was.shot ? 'a kind of shot' : `${tagKind(was) === 'conditional' ? 'a conditional' : 'an always-on'} tag`}, and a tag does not become ${kind === 'shot' ? 'a kind of shot' : 'another kind'} afterwards: turns were made with it as what it is. Make a tag of another name. Nothing was saved.`)
  if (!asShot && sent.length) throw new Error(`${sent.join(', ')} ${sent.length === 1 ? 'is' : 'are'} what a kind of shot has, and "${name}" is ${was ? 'none' : 'not being made as one'}: say kind "shot" to make a kind of shot. Nothing was saved.`)
  const asAlternate = kind === 'alternate' || (!kind && !!was?.alternate)
  const alternateSent = ALTERNATE_FIELDS.filter((f) => o.alternate?.[f] !== undefined && o.alternate?.[f] !== null)
  if (was && kind && (kind === 'alternate') !== !!was.alternate)
    throw new Error(`"${name}" is ${was.alternate ? 'an alternate' : `${tagKind(was) === 'conditional' ? 'a conditional' : tagKind(was) === 'shot' ? 'a kind of shot' : 'an always-on'} tag`}, and a tag does not become ${kind === 'alternate' ? 'an alternate' : 'another kind'} afterwards: pictures were made with it as what it is. Make a tag of another name. Nothing was saved.`)
  if (!asAlternate && alternateSent.length) throw new Error(`${alternateSent.join(', ')} ${alternateSent.length === 1 ? 'is' : 'are'} what an alternate has, and "${name}" is ${was ? 'none' : 'not being made as one'}: say kind "alternate" to make an alternate. Nothing was saved.`)
  if (asAlternate) {
    if (!when) throw new Error(`An alternate needs its condition (when): in plain words, what has to be true of a picture for it to be made this other way. The director answers it for every picture. Nothing was saved.`)
    const problem = alternateNameProblem(name)
    if (problem) throw new Error(`${problem}. Nothing was saved.`)
    if (!was && lib.tags.length >= MAX_RULE_TAGS) throw new Error(`There are ${MAX_RULE_TAGS} tags, which is the most. Remove one that no ruleset uses first.`)
    const a = o.alternate ?? {}
    const keep = (f: 'video' | 'otherwise' | 'check'): string => {
      const v = a[f]
      if (v === undefined || v === null) return was?.alternate?.[f] ?? ''
      return typeof v === 'string' && v.trim() === '-' ? '' : text(v, f === 'check' ? 600 : 4000)
    }
    const video = keep('video')
    const otherwise = keep('otherwise')
    const check = keep('check')
    const isPrivate = a.private === undefined || a.private === null ? was?.alternate?.private === true : a.private === true || a.private === 'true'
    const tag: RuleTag = { name, about, when, alternate: { ...(video ? { video } : {}), ...(otherwise ? { otherwise } : {}), ...(isPrivate ? { private: true } : {}), ...(check ? { check } : {}) } }
    if (was) lib.tags[lib.tags.indexOf(was)] = tag
    else lib.tags.push(tag)
    write(lib, { what: was ? 'tag changed' : 'tag made', by, tag: name, from: was, to: tag })
    return { tag, created: !was }
  }
  if (asShot) {
    const s = o.shot ?? {}
    if (!when) throw new Error(`A kind of shot needs its condition (when): one line the director chooses it by, which tells this kind of moment from the other shots. Nothing was saved.`)
    if (given(s.camera) && !SHOT_CAMERAS.some((c) => c === s.camera)) throw new Error(`camera is one of ${SHOT_CAMERAS.map((c) => `"${c}"`).join(', ')}; "${String(s.camera)}" is none of them. Nothing was saved.`)
    if (given(s.offered) && !SHOT_OFFERS.some((c) => c === s.offered)) throw new Error(`offered is one of ${SHOT_OFFERS.map((c) => `"${c}"`).join(', ')}; "${String(s.offered)}" is none of them. Nothing was saved.`)
    const missing = (['camera', 'pass'] as const).filter((f) => !given(s[f]) && !was?.shot)
    if (missing.length) throw new Error(`A new kind of shot needs its camera ("still", "moves" or "asked") and its pass (what a pass looks like on the video): ${missing.join(', ')} did not arrive. Nothing was saved. Send the whole tag in one call.`)
    if (given(s.pass) && text(s.pass, 10) === '-') throw new Error('A kind of shot cannot be without its pass. Nothing was saved.')
    if (!was && lib.tags.length >= MAX_RULE_TAGS) throw new Error(`There are ${MAX_RULE_TAGS} tags, which is the most. Remove one that no ruleset uses first.`)
    const cleared = (v: unknown): boolean => typeof v === 'string' && v.trim() === '-'
    const before = was?.shot
    const title = given(s.title) ? (cleared(s.title) ? '' : text(s.title, 60)) : (before?.title ?? '')
    const move = given(s.move) ? (cleared(s.move) ? '' : text(s.move, 300)) : (before?.move ?? '')
    const shot = cleanShot(
      {
        title,
        camera: given(s.camera) ? s.camera : before?.camera,
        move,
        directed: given(s.offered) ? s.offered === 'directed' : before?.directed,
        alternate: given(s.alternate) ? (cleared(s.alternate) ? undefined : s.alternate) : before?.alternate,
        pass: given(s.pass) ? s.pass : before?.pass
      } as ShotSpec,
      when
    )!
    const tag: RuleTag = { name, about, when, shot }
    if (was) lib.tags[lib.tags.indexOf(was)] = tag
    else lib.tags.push(tag)
    write(lib, { what: was ? 'tag changed' : 'tag made', by, tag: name, from: was, to: tag })
    return { tag, created: !was }
  }
  if (kind === 'always-on') when = ''
  if (kind === 'conditional' && !when)
    throw new Error(`A conditional tag needs its condition (when): in plain words, what has to be true of a turn for it to be of this kind, and what does not count. Nothing was saved.`)
  if (!was && !kind) throw new Error(`Say which kind of tag "${name}" is (kind): "always-on" for a tag that holds for every turn of a chat it is on, "conditional" with a condition (when) that the director judges turn by turn, or "alternate" for a kind of picture that is made another way (its own models, negative and wording). Nothing was saved.`)
  if (!was && lib.tags.length >= MAX_RULE_TAGS) throw new Error(`There are ${MAX_RULE_TAGS} tags, which is the most. Remove one that no ruleset uses first.`)
  const tag: RuleTag = { name, about, ...(when ? { when } : {}) }
  if (was) lib.tags[lib.tags.indexOf(was)] = tag
  else lib.tags.push(tag)
  write(lib, { what: was ? 'tag changed' : 'tag made', by, tag: name, from: was, to: tag })
  return { tag, created: !was }
}

export function removeTag(rawName: unknown, by: string): RuleTag {
  const name = tagName(rawName)
  if (isBuiltIn(name)) throw new Error(`"${name}" is a tag the app has by itself: it cannot be removed.`)
  const lib = copy(library())
  const was = tagNamed(lib, name)
  if (!was) throw new Error(`There is no tag "${String(rawName ?? '')}". The tags: ${tagsList(lib)}.`)
  const users = lib.rulesets.filter((r) => r.tags.includes(name))
  if (users.length) throw new Error(`The tag "${name}" is one of the tags of ${users.length === 1 ? 'a ruleset' : `${users.length} rulesets`} (${users.map((r) => tagText(r.tags)).join(', ')}). Remove ${users.length === 1 ? 'it' : 'them'} first. Nothing was removed.`)
  lib.tags = lib.tags.filter((t) => t.name !== name)
  write(lib, { what: 'tag removed', by, tag: name, from: was })
  return was
}

// ---------- rulesets ----------

/** A set of tags as someone gave it, checked against the library: for a caller that names the tags of a turn. */
export const checkTags = (raw: unknown, max: number): string[] => setOf(library(), raw, max)

/** A set of tags as someone gave it, checked: every one a tag of the library. */
function setOf(lib: RulesetLibrary, raw: unknown, max = MAX_TAGS_PER_SET): string[] {
  const given = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(/[,+;\s]+/).filter(Boolean) : []
  if (!given.length) throw new Error('No tags were given.')
  const bad = given.filter((g) => !tagName(g))
  if (bad.length) throw new Error(`${bad.map((b) => `"${b}"`).join(', ')} cannot be the name of a tag. The tags: ${tagsList(lib)}.`)
  const set = tagSet(given)
  const unknown = set.filter((n) => !tagNamed(lib, n))
  if (unknown.length)
    throw new Error(
      `${unknown.map((u) => `"${u}"`).join(', ')}: no such tag. A ruleset is of tags that exist. The tags: ${tagsList(lib)}. If one of these already means what you want, use it; only when none does, make the tag first (ruleset_tag).`
    )
  if (set.length > max) throw new Error(`At most ${max} tags; ${set.length} were given.`)
  return set
}

/** The ruleset of exactly these tags. */
export function getRuleset(rawTags: unknown): Ruleset {
  const lib = library()
  const set = setOf(lib, rawTags)
  const r = rulesetOf(lib, set)
  if (!r) throw new Error(`There is no ruleset of ${tagText(set)}. The rulesets: ${lib.rulesets.map((x) => tagText(x.tags)).join(', ') || 'none yet'}. ruleset_create makes one.`)
  return r
}

/**
 * The ruleset of these tags: made when there is none, and the one that exists otherwise (existed).
 * There is one ruleset per set of tags, so asking for a second gives the first.
 */
export function createRuleset(rawTags: unknown, about: unknown, by: string): { ruleset: Ruleset; existed: boolean } {
  const lib = copy(library())
  const set = setOf(lib, rawTags)
  const was = rulesetOf(lib, set)
  if (was) return { ruleset: was, existed: true }
  const shots = set.filter((n) => isShot(tagNamed(lib, n)))
  if (shots.length > 1)
    throw new Error(`${shots.map((n) => `"${n}"`).join(' and ')} are kinds of shot, and a turn is filmed as exactly one: a ruleset of two of them would never be open. Make one ruleset for each. Nothing was made.`)
  if (lib.rulesets.length >= MAX_RULESETS) throw new Error(`There are ${MAX_RULESETS} rulesets, which is the most. Remove one first.`)
  const ruleset: Ruleset = { tags: set, about: text(about, 400), parts: {}, createdAt: new Date().toISOString(), changedBy: by }
  lib.rulesets.push(ruleset)
  write(lib, { what: 'ruleset made', by, tags: set, about: ruleset.about })
  return { ruleset, existed: false }
}

const partOf = (raw: unknown): RulesetPart => {
  const part = RULESET_PARTS.find((p) => p === String(raw ?? '').trim().toLowerCase())
  if (!part) throw new Error(`"${String(raw ?? '')}" is not a part of a ruleset. The parts: ${RULESET_PARTS.join(', ')}.`)
  return part
}

/** Where a part's text for one model is kept: the video part's in videoFor, the caption part's in captionFor. */
const modelTexts = (r: Ruleset, part: RulesetPart): Record<string, RulesetText> | undefined => (part === 'video' ? r.videoFor : part === 'caption' ? r.captionFor : undefined)
function setModelTexts(r: Ruleset, part: 'video' | 'caption', texts: Record<string, RulesetText>): void {
  const key = part === 'video' ? 'videoFor' : 'captionFor'
  if (Object.keys(texts).length) r[key] = texts
  else delete r[key]
}

/**
 * Writes the text of one part of a ruleset that exists. replace: given, it sets the mark; not given,
 * the mark stays as it is. pack: for the video part and the caption part only, the id of a model pack
 * or a family of them (family:<id>): the text is then the part as it is worded for that model or
 * family (Ruleset.videoFor, Ruleset.captionFor), and the general text stays as it is.
 */
export function writePart(rawTags: unknown, rawPart: unknown, rawText: unknown, replace: boolean | undefined, by: string, reason = '', rawPack?: string): { ruleset: Ruleset; part: RulesetPart; before: string; replace: boolean } {
  const lib = copy(library())
  const set = setOf(lib, rawTags)
  const part = partOf(rawPart)
  const r = rulesetOf(lib, set)
  if (!r) throw new Error(`There is no ruleset of ${tagText(set)} to write into. Make it first (ruleset_create), then write. Nothing was written.`)
  const full = typeof rawText === 'string' ? rawText.replace(/\r\n/g, '\n').trim() : ''
  if (!full) throw new Error('No text was given. Nothing was written.')
  if (full.length > MAX_RULESET_TEXT) throw new Error(`The text is ${full.length} characters; a part holds at most ${MAX_RULESET_TEXT}. Nothing was written.`)
  if (rawPack && !isModelPart(part)) throw new Error(`Only the video part and the caption part are worded for a model: the ${part} part is one text for every model. Leave pack out. Nothing was written.`)
  const pack = rawPack ? layerKey(rawPack) : undefined
  if (rawPack && !pack) throw new Error(`"${rawPack}" is neither a pack's id nor a family (family:<id>). Nothing was written.`)
  if (part === 'director') {
    // the director reads it before it has judged any conditional tag, and before it has chosen a shot: it goes by what the chat is
    const judged = set.filter((n) => isConditional(tagNamed(lib, n)) || isShot(tagNamed(lib, n)))
    if (judged.length)
      throw new Error(
        `The director part is read by the director before it has judged any conditional tag or chosen a shot, so in a ruleset of ${tagText(set)} it would never be read: ${judged.map((n) => `"${n}"`).join(', ')} ${judged.length === 1 ? 'is' : 'are'} found only in the director's answer. Write it into a ruleset of always-on tags; what a kind of moment adds goes into its picture, caption, video or line part. Nothing was written.`
      )
  }
  if (isShotPart(part)) {
    // the director reads these before it has said anything of the turn: they go by the shot they are for and by what the chat is
    const shot = set.map((n) => tagNamed(lib, n)).find((t) => isShot(t))
    if (!shot) throw new Error(`The ${part} part words the director's staging of a kind of shot, and none of ${tagText(set)} is one. Write it into the ruleset of a shot (rulesets lists the tags by kind). Nothing was written.`)
    const judged = set.filter((n) => n !== shot.name && isConditional(tagNamed(lib, n)))
    if (judged.length)
      throw new Error(
        `The ${part} part is read by the director before it has judged any conditional tag, so in a ruleset of ${tagText(set)} it would never be read: ${judged.map((n) => `"${n}"`).join(', ')} ${judged.length === 1 ? 'is' : 'are'} found true only in the director's answer. Write it into the ruleset of {${shot.name}} alone, or of the shot with always-on tags; what a conditional tag adds to this shot goes into the video part. Nothing was written.`
      )
    if (part === 'camera' && shot.shot!.camera === 'still')
      throw new Error(`The camera of the shot "${shot.name}" holds still, and the camera part says how a move is put: there is none to put. Change the shot's camera first (shot_tag), or leave this part out. Nothing was written.`)
  }
  const was = pack ? modelTexts(r, part)?.[pack] : r.parts[part]
  // a text for one model that has no mark of its own starts with the mark of the general text it stands in for
  const mark = replace ?? (was ? !!was.replace : pack ? !!r.parts[part]?.replace : false)
  const next: RulesetText = { text: full, ...(mark ? { replace: true } : {}) }
  if (pack) setModelTexts(r, part as 'video' | 'caption', { ...modelTexts(r, part), [pack]: next })
  else r.parts = { ...r.parts, [part]: next }
  r.changedAt = new Date().toISOString()
  r.changedBy = by
  write(lib, { what: 'part written', by, reason, tags: set, part, ...(pack ? { pack } : {}), replace: mark, from: was?.text ?? '', to: full })
  return { ruleset: r, part, before: was?.text ?? '', replace: mark }
}

export function clearPart(rawTags: unknown, rawPart: unknown, by: string, rawPack?: string): { ruleset: Ruleset; part: RulesetPart; before: string } {
  const lib = copy(library())
  const set = setOf(lib, rawTags)
  const part = partOf(rawPart)
  const r = rulesetOf(lib, set)
  if (!r) throw new Error(`There is no ruleset of ${tagText(set)}.`)
  const pack = rawPack ? layerKey(rawPack) : undefined
  if (rawPack) {
    // the part as it is worded for one model or family: taken away, the family's text (or the general one) words that model's videos or captions again
    const own = pack ? modelTexts(r, part)?.[pack] : undefined
    if (!isModelPart(part) || !pack || !own) return { ruleset: r, part, before: '' }
    const rest = { ...modelTexts(r, part) }
    delete rest[pack]
    setModelTexts(r, part, rest)
    r.changedAt = new Date().toISOString()
    r.changedBy = by
    write(lib, { what: 'part cleared', by, tags: set, part, pack, from: own.text })
    return { ruleset: r, part, before: own.text }
  }
  const was = r.parts[part]
  if (!was) return { ruleset: r, part, before: '' }
  const parts = { ...r.parts }
  delete parts[part]
  r.parts = parts
  r.changedAt = new Date().toISOString()
  r.changedBy = by
  write(lib, { what: 'part cleared', by, tags: set, part, from: was.text })
  return { ruleset: r, part, before: was.text }
}

/**
 * Sets what a ruleset uses (shared/rulesets.ts RulesetUses). Each of model, loras and video: given, it
 * replaces what was there; null (or '' for the model, [] for the add-ons), it is taken away; not
 * given, it stays. A video workflow has to be one the library holds, and one that starts a video from
 * a picture.
 */
export async function writeUses(rawTags: unknown, change: { model?: unknown; loras?: unknown; video?: unknown; pack?: string }, by: string, reason = ''): Promise<{ ruleset: Ruleset; before?: RulesetUses }> {
  const set = setOf(library(), rawTags)
  // checked before anything is written: a name the library does not hold is said, not saved
  let video: RulesetVideo | null | undefined
  if (change.video !== undefined) {
    const wanted = change.video && typeof change.video === 'object' ? cleanVariantValues(change.video) : undefined
    if (change.video && !wanted) throw new Error('The video workflow did not arrive as a name the library could hold: give video as { "workflow": "<an adopted video workflow>" }, with the values of its own beside it. Nothing was written.')
    if (wanted) await checkSlot('workflow', wanted.workflow)
    video = wanted ?? null
  }
  const lib = copy(library())
  const r = rulesetOf(lib, set)
  if (!r) throw new Error(`There is no ruleset of ${tagText(set)} to write into. Make it first (ruleset_create), then write. Nothing was written.`)
  const before = r.uses
  const next: RulesetUses = { ...r.uses }
  // pack: the model and add-ons are those for the pictures of that picture pack's workflow (RulesetUses.pictureFor)
  if (change.pack) {
    if (!PACK_ID.test(change.pack)) throw new Error(`"${change.pack}" is not a pack id. Nothing was written.`)
    const own: RulesetPictureUses = { ...next.pictureFor?.[change.pack] }
    if (change.model !== undefined) {
      const model = text(change.model, 300)
      if (model) own.model = model
      else delete own.model
    }
    if (change.loras !== undefined) {
      const loras = cleanLoras(change.loras)
      if (Array.isArray(change.loras) && change.loras.length && !loras.length) throw new Error('None of the add-ons arrived with a name: give loras as [{ "name": "<file as list_models shows it>", "strength": 0.8 }]. Nothing was written.')
      if (loras.length) own.loras = loras
      else delete own.loras
    }
    const rest = { ...next.pictureFor }
    if (own.model || own.loras?.length) rest[change.pack] = own
    else delete rest[change.pack]
    next.pictureFor = rest
    change = { video: change.video }
  }
  if (change.model !== undefined) {
    const model = text(change.model, 300)
    if (model) next.model = model
    else delete next.model
  }
  if (change.loras !== undefined) {
    const loras = cleanUses({ loras: change.loras as RulesetLora[] })?.loras
    if (Array.isArray(change.loras) && change.loras.length && !loras) throw new Error('None of the add-ons arrived with a name: give loras as [{ "name": "<file as list_models shows it>", "strength": 0.8 }]. Nothing was written.')
    if (loras) next.loras = loras
    else delete next.loras
  }
  if (video !== undefined) {
    if (video) next.video = video
    else delete next.video
  }
  const uses = cleanUses(next)
  if (uses) r.uses = uses
  else delete r.uses
  r.changedAt = new Date().toISOString()
  r.changedBy = by
  write(lib, { what: 'uses written', by, reason, tags: set, from: before ?? null, to: uses ?? null })
  return { ruleset: r, before }
}

export function describeRuleset(rawTags: unknown, about: unknown, by: string): Ruleset {
  const lib = copy(library())
  const r = rulesetOf(lib, setOf(lib, rawTags))
  if (!r) throw new Error('There is no ruleset of these tags.')
  const was = r.about
  r.about = text(about, 400)
  r.changedAt = new Date().toISOString()
  r.changedBy = by
  write(lib, { what: 'ruleset described', by, tags: r.tags, from: was, to: r.about })
  return r
}

/**
 * Copies every ruleset whose tags include one tag into a ruleset of the same tags with another tag in
 * its place, with everything it holds (its parts, its texts for packs and families, what it uses), in
 * one write: what a duplicated style's tag is worded with (slice 3 of styles). The other tag must be
 * on no ruleset yet. The sets copied, as their new tags.
 */
export function copyForTag(rawFrom: unknown, rawTo: unknown, by: string, reason = ''): string[][] {
  const lib = copy(library())
  const from = tagName(rawFrom)
  const to = tagName(rawTo)
  if (!from || !tagNamed(lib, from)) throw new Error(`There is no tag "${String(rawFrom ?? '')}". Nothing was copied.`)
  if (!to || !tagNamed(lib, to)) throw new Error(`There is no tag "${String(rawTo ?? '')}" to copy the rulesets to: make it first. Nothing was copied.`)
  if (lib.rulesets.some((r) => r.tags.includes(to))) throw new Error(`Rulesets of "${to}" are there already: the rulesets of "${from}" are copied only to a tag that has none. Nothing was copied.`)
  const of = lib.rulesets.filter((r) => r.tags.includes(from))
  if (!of.length) return []
  if (lib.rulesets.length + of.length > MAX_RULESETS) throw new Error(`Copying ${of.length} rulesets would make more than ${MAX_RULESETS}, which is the most. Nothing was copied.`)
  const now = new Date().toISOString()
  const made = of.map((r) => {
    const twin: Ruleset = JSON.parse(JSON.stringify(r)) as Ruleset
    twin.tags = tagSet(r.tags.map((t) => (t === from ? to : t)))
    twin.createdAt = now
    delete twin.changedAt
    twin.changedBy = by
    return twin
  })
  lib.rulesets.push(...made)
  write(lib, { what: 'rulesets copied to another tag', by, reason, from, to, rulesets: made.map((r) => r.tags) })
  return made.map((r) => r.tags)
}

export function removeRuleset(rawTags: unknown, by: string): Ruleset {
  const lib = copy(library())
  const set = setOf(lib, rawTags)
  const r = rulesetOf(lib, set)
  if (!r) throw new Error(`There is no ruleset of ${tagText(set)}. The rulesets: ${lib.rulesets.map((x) => tagText(x.tags)).join(', ') || 'none'}.`)
  lib.rulesets = lib.rulesets.filter((x) => x !== r)
  write(lib, { what: 'ruleset removed', by, tags: set, from: r })
  return r
}

// ---------- what a turn is given ----------

/**
 * What the open rulesets of these tags give for a part (base: the part's default block, which a ruleset
 * marked replace displaces). pack: the pack that makes the video (the video part) or the picture (the
 * caption part); a ruleset's text for it stands in place of the general one, else its text for the
 * pack's family.
 */
export const stack = (tags: string[] | undefined, part: RulesetPart, base = '', pack?: string): RulesetStack => {
  const s = stackOf(library(), knownTags(library(), tags), part, base, pack)
  // the lab's wording, for the count of the call it goes into (calls.ts); the base was counted when its block was read
  add(s.text.length - base.length)
  return s
}

/** What the rulesets open for these tags use: the picture model, the add-ons, the video workflow (shared/rulesets.ts usesOf). */
export const usesFor = (tags: string[] | undefined, picture?: { workflow: string; pack: string }, videoFits?: Parameters<typeof usesOf>[3]): UsesStack => usesOf(library(), knownTags(library(), tags), picture, videoFits)

/** The ruleset whose video workflow this is, if one names it: how a video that such a workflow made is continued by the same one. */
export const videoUseOf = (workflow: string | undefined): RulesetVideo | undefined => (workflow ? library().rulesets.find((r) => r.uses?.video?.workflow === workflow)?.uses?.video : undefined)

/** Some ruleset names a video workflow: only then does a video's workflow depend on the tags of its turn. */
export const anyVideoUse = (): boolean => library().rulesets.some((r) => !!r.uses?.video?.workflow)

/** The rulesets open for these tags, as they are told to whoever asks why a prompt came out as it did. pack: the video's pack (the picture's for the caption part: picturePack). */
export function openView(tags: string[], pack?: string, picturePack?: string): { tags: string[]; parts: string[] }[] {
  const lib = library()
  const keyOf = (p: RulesetPart): string | undefined => (p === 'video' ? pack : p === 'caption' ? picturePack : undefined)
  // the text of a generator part for its model: the pack's (rule isolation: a general or family text of such a part is told to no model)
  const ownOf = (r: Ruleset, p: RulesetPart): { text: RulesetText; as: string } | undefined => {
    const key = keyOf(p)
    const texts = modelTexts(r, p)
    if (!key || !texts) return undefined
    return texts[key] ? { text: texts[key], as: `the pack ${key}` } : undefined
  }
  return openRulesets(lib, knownTags(lib, tags)).map((r) => ({
    tags: r.tags,
    parts: [
      ...RULESET_PARTS.filter((p) => r.parts[p] || ownOf(r, p)).map((p) => {
        const own = ownOf(r, p)
        if (isModelPart(p) && !own) return `${p} (not told: no text worded for ${keyOf(p) ? `the pack ${keyOf(p)}` : 'a pack, and none makes it'})`
        return `${p}${own ? ` (as worded for ${own.as})` : ''}${(own?.text ?? r.parts[p])!.replace ? ' (replaces)' : ''}`
      }),
      ...(hasUses(r) ? ['uses'] : [])
    ]
  }))
}

// ---------- the video parts worded for one model pack: out to a file, in from one (server/packfile.ts) ----------

/** The parts of rulesets as they are worded for one pack (and its family), with the tags they are of. */
export interface PackTexts {
  tags: RuleTag[]
  /** part: 'caption' for the caption part (absent: the video part); family: worded for the pack's family (absent: for the pack). */
  texts: { tags: string[]; about?: string; text: string; replace?: boolean; part?: 'caption'; family?: true }[]
}

/**
 * What goes into a pack's file: every video part and caption part that is worded for it (videoFor,
 * captionFor), and for its family when family is given (family:<id>), with the tags those rulesets are
 * of as they are defined here. A video part for the pack is written as it was in a file of version 1.
 */
export function ofPack(pack: string, family?: string): PackTexts | undefined {
  const lib = library()
  const texts: PackTexts['texts'] = []
  const keys: { key: string; family?: true }[] = [{ key: pack }, ...(family ? [{ key: familyKey(family), family: true as const }] : [])]
  for (const r of lib.rulesets)
    for (const part of ['video', 'caption'] as const)
      for (const k of keys) {
        const t = modelTexts(r, part)?.[k.key]
        if (t) texts.push({ tags: [...r.tags], ...(r.about ? { about: r.about } : {}), text: t.text, ...(t.replace ? { replace: true } : {}), ...(part === 'caption' ? { part } : {}), ...(k.family ? { family: true } : {}) })
      }
  if (!texts.length) return undefined
  const named = new Set(texts.flatMap((t) => t.tags))
  // the tags the app has by itself are on every PC, and are not a file's to define
  return { tags: lib.tags.filter((t) => named.has(t.name) && !isBuiltIn(t.name)).map((t) => ({ ...t })), texts }
}

export interface PackTextsPlan {
  tags: { name: string; state: 'new' | 'same' | 'differs' | 'built in'; here?: string; inTheFile?: string }[]
  rulesets: { tags: string[]; part?: 'video' | 'caption'; for?: string; state: 'new ruleset' | 'added to a ruleset here' | 'replaces the text for this pack' | 'same' | 'left out'; why?: string }[]
  conflicts: string[]
  problems: string[]
}

/** Where a pack file's texts for a family go, and what to do with one the family has here in other words (PackImportChoices.family). */
export interface PackTextsFamily {
  /** The family the pack is of here (its label as a slug); absent: the pack names none, and texts for a family are left out. */
  id?: string
  choice?: 'mine' | 'replace'
}

const tagSays = (t: RuleTag): string => (isShot(t) ? `a kind of shot: ${t.when}` : isConditional(t) ? `conditional: ${t.when}` : `always-on: ${t.about || 'no description'}`)

/**
 * What taking in a file's texts for a pack does to the library: the library as it would be, and the
 * account of it. Nothing is written. A text only ever becomes the video part worded for this pack
 * (Ruleset.videoFor): the general wording of a ruleset, and what it holds for other packs, is not
 * touched. A tag that is here keeps its definition; where the file defines it otherwise, the choice
 * says whether its texts come in under the definition here ("mine") or stay out ("skip").
 */
function planIn(pack: string, raw: unknown, choice: 'mine' | 'skip' | undefined, by: string, family: PackTextsFamily = {}): { lib: RulesetLibrary; plan: PackTextsPlan; changed: boolean } {
  const lib = copy(library())
  const o = (raw && typeof raw === 'object' ? raw : {}) as { tags?: unknown; texts?: unknown }
  const plan: PackTextsPlan = { tags: [], rulesets: [], conflicts: [], problems: [] }
  let changed = false

  const theirs = new Map<string, RuleTag>()
  for (const t of Array.isArray(o.tags) ? (o.tags as RuleTag[]) : []) {
    const tag = cleanTag(t)
    if (!tag || isBuiltIn(tag.name) || theirs.has(tag.name)) continue
    theirs.set(tag.name, tag)
  }

  const texts: PackTexts['texts'] = []
  for (const x of Array.isArray(o.texts) ? (o.texts as PackTexts['texts']) : []) {
    const set = tagSet(x?.tags)
    const body = typeof x?.text === 'string' ? x.text.replace(/\r\n/g, '\n').trim() : ''
    if (!set.length || !body) {
      plan.problems.push('A ruleset text of the file has no tags or no text.')
      continue
    }
    if (body.length > MAX_RULESET_TEXT) {
      plan.problems.push(`The text for ${tagText(set)} is ${body.length} characters; a part holds at most ${MAX_RULESET_TEXT}.`)
      continue
    }
    if (set.length > MAX_TAGS_PER_SET) {
      plan.problems.push(`${tagText(set)} is ${set.length} tags; a ruleset is of at most ${MAX_TAGS_PER_SET}.`)
      continue
    }
    // a file of version 1 holds video parts for the pack alone; since slice 6 of styles also caption parts, and parts for the pack's family
    const part = x.part === 'caption' ? ('caption' as const) : undefined
    const forFamily = x.family === true ? (true as const) : undefined
    if (texts.some((t) => tagKey(t.tags) === tagKey(set) && t.part === part && t.family === forFamily)) continue
    texts.push({ tags: set, about: text(x.about, 400), text: body, ...(x.replace === true ? { replace: true } : {}), ...(part ? { part } : {}), ...(forFamily ? { family: forFamily } : {}) })
  }
  const familyDiffers: string[] = []

  // the tags that are here already, against what the file says of them
  const differing = new Set<string>()
  const named = [...new Set(texts.flatMap((t) => t.tags))].sort()
  for (const name of named) {
    const mine = tagNamed(lib, name)
    const their = theirs.get(name)
    if (isBuiltIn(name)) plan.tags.push({ name, state: 'built in' })
    else if (mine && their && (their.when ?? '') !== (mine.when ?? '')) {
      differing.add(name)
      plan.tags.push({ name, state: 'differs', here: tagSays(mine), inTheFile: tagSays(their) })
    } else if (mine) plan.tags.push({ name, state: 'same' })
  }
  if (differing.size && !choice)
    plan.conflicts.push(
      `${[...differing].map((n) => `"${n}"`).join(', ')}: a tag of this name is here with another condition than the file gives it. tags "mine" words the file's texts for the tag as it is here; tags "skip" leaves the texts of such tags out.`
    )

  for (const t of texts) {
    const part = t.part ?? 'video'
    // where the text goes: the part as worded for the pack, or for the pack's family
    const key = t.family ? (family.id ? familyKey(family.id) : '') : pack
    const marks: { part?: 'video' | 'caption'; for?: string } = { ...(t.part ? { part } : {}), ...(t.family ? { for: key || 'family' } : {}) }
    if (!key) {
      plan.rulesets.push({ tags: t.tags, ...marks, state: 'left out', why: 'it is worded for the family of the pack, and the pack names no family' })
      continue
    }
    const clash = t.tags.filter((n) => differing.has(n))
    if (clash.length && choice === 'skip') {
      plan.rulesets.push({ tags: t.tags, ...marks, state: 'left out', why: `${clash.map((n) => `"${n}"`).join(', ')} means something else here` })
      continue
    }
    // the tags it is of that are not here yet come in with it, as the file defines them
    const missing = t.tags.filter((n) => !tagNamed(lib, n))
    const undefinedOnes = missing.filter((n) => !theirs.get(n)?.about || isFact(n))
    if (undefinedOnes.length) {
      plan.problems.push(`The text for ${tagText(t.tags)} names ${undefinedOnes.map((n) => `"${n}"`).join(', ')}, which is not a tag here and which the file does not define (or which cannot be a tag's name).`)
      continue
    }
    const next: RulesetText = { text: t.text, ...(t.replace ? { replace: true } : {}) }
    const r = rulesetOf(lib, t.tags)
    const was = r ? modelTexts(r, part)?.[key] : undefined
    if (was && was.text === next.text && !!was.replace === !!next.replace) {
      plan.rulesets.push({ tags: t.tags, ...marks, state: 'same' })
      continue
    }
    // a family's text here is every pack of that family's: another one in its place is the reader's choice (family), never taken by itself
    if (was && t.family) {
      if (family.choice === 'mine') {
        plan.rulesets.push({ tags: t.tags, ...marks, state: 'left out', why: 'the text for the family that is here is kept (family "mine")' })
        continue
      }
      if (family.choice !== 'replace') {
        familyDiffers.push(`${tagText(t.tags)} (${part})`)
        plan.rulesets.push({ tags: t.tags, ...marks, state: 'replaces the text for this pack', why: 'it needs a choice (family)' })
        continue
      }
    }
    for (const n of missing) {
      if (tagNamed(lib, n)) continue
      lib.tags.push({ ...theirs.get(n)! })
      plan.tags.push({ name: n, state: 'new', inTheFile: tagSays(theirs.get(n)!) })
      changed = true
    }
    if (!r) {
      lib.rulesets.push({ tags: t.tags, about: t.about ?? '', parts: {}, ...(part === 'video' ? { videoFor: { [key]: next } } : { captionFor: { [key]: next } }), createdAt: new Date().toISOString(), changedBy: by })
      plan.rulesets.push({ tags: t.tags, ...marks, state: 'new ruleset' })
      changed = true
      continue
    }
    setModelTexts(r, part, { ...modelTexts(r, part), [key]: next })
    r.changedAt = new Date().toISOString()
    r.changedBy = by
    plan.rulesets.push({ tags: t.tags, ...marks, state: was ? 'replaces the text for this pack' : 'added to a ruleset here' })
    changed = true
  }
  if (familyDiffers.length)
    plan.conflicts.push(
      `${familyDiffers.join(', ')}: a ruleset text worded for the family ${family.id} is here with other wording than the file's, and every pack of that family is told it. family "mine" keeps the one here; family "replace" puts the file's in its place.`
    )
  plan.tags.sort((a, b) => a.name.localeCompare(b.name))
  if (lib.tags.length > MAX_RULE_TAGS) plan.problems.push(`With the file's tags there would be more than ${MAX_RULE_TAGS} tags. Remove one that no ruleset uses first.`)
  if (lib.rulesets.length > MAX_RULESETS) plan.problems.push(`With the file's rulesets there would be more than ${MAX_RULESETS}. Remove one first.`)
  return { lib, plan, changed }
}

/** What a file's texts for a pack would do here, without doing it. */
export const checkIn = (pack: string, raw: unknown, choice?: 'mine' | 'skip', family?: PackTextsFamily): PackTextsPlan => planIn(pack, raw, choice, '', family).plan

/**
 * Takes a file's texts for a pack in, in one write, or not at all: it throws while a problem or an
 * open choice stands. undo puts the library back as it was before (for a caller whose next step fails).
 */
export function takeIn(pack: string, raw: unknown, choice: 'mine' | 'skip' | undefined, by: string, family?: PackTextsFamily): { plan: PackTextsPlan; undo: () => void } {
  const before = copy(library())
  const { lib, plan, changed } = planIn(pack, raw, choice, by, family)
  if (plan.problems.length || plan.conflicts.length) throw new Error([...plan.problems, ...plan.conflicts].join(' '))
  if (!changed) return { plan, undo: () => undefined }
  write(lib, { what: 'texts of a pack taken in from a file', by, pack, tags: plan.tags.filter((t) => t.state === 'new').map((t) => t.name), rulesets: plan.rulesets.filter((r) => r.state !== 'same' && r.state !== 'left out').map((r) => ({ tags: r.tags, state: r.state })) })
  return { plan, undo: () => write(before, { what: 'texts of a pack taken out again (the pack did not come in)', by, pack }) }
}
