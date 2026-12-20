import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as packs from '../server/packs'
import * as pictures from '../server/pictures'
import * as pipeline from '../server/pipeline'
import { getSettings } from '../server/store'
import * as sounds from '../server/sound'
import * as styles from '../server/styles'
import { withStyle } from '../server/stylescope'
import * as videos from '../server/video'
import { DEFAULT_STYLE, type Style } from '../shared/styles'
import { PICTURE_NUMBER_KEYS } from '../shared/types'
import * as graphs from './graph'
import { lostWords, trialRecord, type KeptTrial } from './trial'
import * as st from './trialstages'

/**
 * trial_adopt (docs/trial-tool.md, slice 5): a variant of a kept trial made live, change by change,
 * through the setters the lab has always had, with the values the trial tested. A rule block's words go
 * through rules_write, a ruleset part's through ruleset_write (their checks, and their change logs with
 * the reason); a model, a workflow or a number through set_text_models, set_app_settings, set_video or
 * set_sound. What belongs to one turn (a word of its reply, caption or prompt, a seed, its own choices)
 * is not a setting, and is said so with the reason without stopping the others. A change already in
 * force is said to be, and nothing is set for it: the same adoption again changes nothing.
 *
 * Styles (docs/styles.md): a picture or video value is written where the trial's base takes it from.
 * A base made in a style other than the default one takes its picture values from the style (Style.image:
 * every style holds its own), and a value adopted from it is written into that style; likewise its video
 * values (Style.video). A base of the default style takes them from Settings, and they are written there. A
 * trial whose bases take a value from different places adopts no value of that kind: it is refused
 * naming them, and the rest is adopted.
 */

/** Runs one of the lab's setters (a tool entry of tools.ts) as the orchestrator would call it, and gives its answer. */
export type Setter = (tool: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>

/** A value of a trial and the setter that sets it for good: the tool, its argument, and where the value in force is read. */
interface ValueSetter {
  tool: string
  arg: string
  now: () => Promise<unknown>
}

const settings = getSettings
const video = async (): Promise<ReturnType<typeof videos.cleanVideoSettings>> => videos.cleanVideoSettings((await settings()).video)
const standard = async (): Promise<Record<string, unknown>> => videos.profileOf(await video(), 'standard') as unknown as Record<string, unknown>

/** Whether a picture workflow (a saved one of the lab, or an adopted one) takes a reference picture. */
const isReferenceWorkflow = async (name: string): Promise<boolean> => {
  const graph = (await graphs.loadWorkflow(name).catch(() => undefined))?.graph ?? st.pictureGraphOf(name)
  return !!graph && graphs.placeholdersOf(graph).includes('reference')
}

const VALUE_SETTERS: Record<string, ValueSetter> = {
  writer: { tool: 'set_text_models', arg: 'writer', now: async () => (await settings()).openrouter.writerModel },
  director: { tool: 'set_text_models', arg: 'director', now: async () => (await settings()).openrouter.directorModel },
  caption_model: { tool: 'set_text_models', arg: 'caption', now: async () => (await settings()).openrouter.imagePromptModel },
  unet: { tool: 'set_app_settings', arg: 'unet', now: async () => (await settings()).comfy.unet },
  loras: { tool: 'set_app_settings', arg: 'loras', now: async () => (await settings()).comfy.loras },
  steps: { tool: 'set_app_settings', arg: 'steps', now: async () => (await settings()).comfy.steps },
  cfg: { tool: 'set_app_settings', arg: 'cfg', now: async () => (await settings()).comfy.cfg },
  sampler: { tool: 'set_app_settings', arg: 'sampler', now: async () => (await settings()).comfy.sampler },
  scheduler: { tool: 'set_app_settings', arg: 'scheduler', now: async () => (await settings()).comfy.scheduler },
  picture_workflow: { tool: 'set_app_settings', arg: 'workflow', now: async () => (await settings()).comfy.workflow ?? '' },
  workflow: { tool: 'set_video', arg: 'workflow', now: async () => (await standard()).workflow },
  extend_workflow: { tool: 'set_video', arg: 'extendWorkflow', now: async () => (await standard()).extendWorkflow },
  fps: { tool: 'set_video', arg: 'fps', now: async () => (await standard()).fps },
  seconds: { tool: 'set_video', arg: 'seconds', now: async () => (await standard()).seconds },
  megapixels: { tool: 'set_video', arg: 'megapixels', now: async () => (await standard()).megapixels },
  frame_step: { tool: 'set_video', arg: 'frameStep', now: async () => (await standard()).frameStep },
  size_step: { tool: 'set_video', arg: 'sizeStep', now: async () => (await standard()).sizeStep },
  parts: { tool: 'set_video', arg: 'parts', now: async () => (await video()).parts },
  sound: { tool: 'set_sound', arg: 'videoWorkflow', now: async () => sounds.cleanSoundSettings((await settings()).sound).video.workflow },
  voice: { tool: 'set_sound', arg: 'voiceWorkflow', now: async () => sounds.cleanSoundSettings((await settings()).sound).voice.workflow }
}

/** The values a style can hold, by what they are of: a picture value lives in Style.image, a video value in Style.video. */
const STYLE_KIND: Record<string, 'image' | 'video'> = {
  unet: 'image',
  loras: 'image',
  steps: 'image',
  cfg: 'image',
  sampler: 'image',
  scheduler: 'image',
  picture_workflow: 'image',
  workflow: 'video',
  extend_workflow: 'video',
  fps: 'video',
  seconds: 'video',
  megapixels: 'video',
  frame_step: 'video',
  size_step: 'video',
  parts: 'video'
}

/** Where a value of a kind is taken from for a base made in this style: the style itself, or Settings (undefined). */
const holderOf = (s: Style, kind: 'image' | 'video'): Style | undefined => (s.id !== DEFAULT_STYLE && s[kind] && Object.keys(s[kind]!).length ? s : undefined)

/** The style each base of a kept trial is made in, as the trial made it (trialstages.styleOfBase). A base that cannot be read now (its chat is gone): the app's default style. */
async function stylesOfBases(t: KeptTrial, dir: string): Promise<Style[]> {
  const bases = t.call.bases?.length ? t.call.bases.map((b) => b.base) : [t.call.base]
  const out: Style[] = []
  for (const b of bases) {
    const record = await (async (): Promise<st.BaseRecord | undefined> => {
      if (b.turn) {
        const kept = JSON.parse(await readFile(join(dir, `${b.turn}.json`), 'utf8')) as pipeline.TurnMadeAgain
        return st.turnBase(b.turn, kept, undefined)
      }
      if (b.script) return st.scriptBase(b.script)
      if (b.chat) return st.chatBase(b.chat, b.message ?? 'last')
      return undefined
    })().catch(() => undefined)
    out.push(record ? await st.styleOfBase(record) : await pipeline.styleOfCard(undefined))
  }
  return out
}

/** Where a value of a kind is written for this trial: one style, Settings (undefined), or a refusal when its bases take it from different places. */
function targetOf(kind: 'image' | 'video', of: Style[]): { style?: Style; error?: string } {
  const holders = of.map((s) => holderOf(s, kind))
  const ids = [...new Set(holders.map((h) => h?.id ?? ''))]
  if (ids.length > 1) {
    const where = ids.map((id) => (id ? `the style ${holders.find((h) => h?.id === id)!.name} (${id})` : 'Settings')).join(' and ')
    const made = [...new Set(of.map((s) => `${s.name} (${s.id})`))].join(', ')
    return { error: `The bases of this trial were made in the styles ${made}, which take their ${kind === 'image' ? 'picture' : 'video'} values from ${where}: one value cannot be adopted for all of them. Nothing was set for it. Set it where it is wanted with the setter of that place, or run the trial on bases of one style.` }
  }
  return { style: holders[0] }
}

/** A picture or video value written into a style (styles.put, cleaned as every style is): what changed, as the setters answer it. */
async function setInStyle(style: Style, kind: 'image' | 'video', arg: string, to: unknown, by: string, why: string): Promise<Record<string, unknown>> {
  if (kind === 'video' && /workflow$/i.test(arg) && typeof to === 'string' && to.trim()) {
    // as set_video: a saved workflow is copied into the app, one the app has adopted is picked as it holds it
    const name = to.trim()
    const saved = await graphs.loadWorkflow(name).catch(async (e: unknown) => {
      if (await videos.loadVideoWorkflow(name).then(() => true, () => false)) return undefined
      throw e
    })
    if (saved) await videos.adoptVideoWorkflow(saved)
    await videos.checkSlot(arg === 'workflow' ? 'workflow' : 'extendWorkflow', name)
  }
  if (kind === 'image' && (arg === 'workflow' || arg === 'referenceWorkflow') && typeof to === 'string' && to.trim()) {
    // as set_app_settings: a saved picture workflow is copied into the app, one the app has adopted is picked as it holds it
    const name = to.trim()
    const saved = await graphs.loadWorkflow(name).catch((e: unknown) => {
      if (pictures.pictureInfo(name)) return undefined
      throw e
    })
    if (saved) {
      pictures.adoptPictureWorkflow(saved)
      packs.ensurePictures()
    }
  }
  // the style as it is now: an earlier change of the same adoption may have written it
  const was = (styles.need(style.id)[kind] ?? {}) as Record<string, unknown>
  // another picture workflow: the style's values of the old one are left out, so those kept with the new one come back (as set_app_settings does)
  const carried = { ...was }
  if (kind === 'image' && arg === 'workflow' && to !== (was.workflow ?? '')) for (const k of PICTURE_NUMBER_KEYS) delete carried[k]
  const next = styles.put({ id: style.id, [kind]: { ...carried, [arg]: to } }, by, why)
  const now = ((next[kind] ?? {}) as Record<string, unknown>)[arg]
  return JSON.stringify(was[arg] ?? null) === JSON.stringify(now ?? null) ? {} : { [arg]: { from: was[arg], to: now } }
}

const TURN_TEXT = "a text of that one turn, not a setting: it is made anew for every turn. What makes such words is a rule block (rule:) or a ruleset part (ruleset:): a trial of that wording is adopted."
/** What a trial can change that is not a setting, and why. */
const NOT_ADOPTABLE: Record<string, string> = {
  message: "the owner's message of that turn: it is theirs, and no setting holds it.",
  reply: TURN_TEXT,
  caption: TURN_TEXT,
  prompt: TURN_TEXT,
  motion_prompt: TURN_TEXT,
  line: TURN_TEXT,
  sound_prompt: TURN_TEXT,
  negative: "that turn's own negative prompt. The app's negative prompt is set with set_app_settings (negative) if it is meant for every picture.",
  seed: 'a seed is chance: no setting holds one, and the next turn draws its own.',
  end_image: 'a picture of this session the video was made to end on: it belongs to that one video.',
  references: 'how that one picture was built (on its reference images or not): it follows from the turn and from whether Settings build scene pictures on reference pictures (set_app_settings useReference), not from this change.',
  tags: "the tags of that turn: they are the director's and the owner's for each turn.",
  sent_as: 'how that turn was sent (text, picture, video): the owner chooses it for each message.',
  quality: 'the quality the owner asks for with a message: chosen for each message.',
  shots: "how that one video was filmed: the director's decision for each turn (the shot kinds' wording is a ruleset part).",
  camera: "what the camera did in that one video: the director's decision for each turn.",
  happens: 'what happens in that one video: the director words it for each turn.',
  width: "the size of that one picture. The app's picture size is megapixels (set_app_settings).",
  height: "the size of that one picture. The app's picture size is megapixels (set_app_settings).",
  aspect: 'the shape of that one picture: the app chooses it for each turn.'
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const same = (x: unknown, y: unknown): boolean => JSON.stringify(x ?? null) === JSON.stringify(y ?? null) || (typeof x === 'string' && typeof y === 'string' && x.trim() === y.trim())

const HOW = 'trial_adopt is written {"trial": "trl-003", "variant": "word+flow", "reason": "<one line on why>"}: the kept trial, and the name of one of its variants as its answer gives it.'

/** A refused adoption, in the common words. */
const refused = (what: string, a: Record<string, unknown>, how = HOW): Error => new Error(lostWords(what, a, how, 'CHANGED'))

/** The changes of a variant, as the call of the trial gave them: a sweep's value (name=value) picked out of its values. */
function changesOf(t: KeptTrial, variant: string): { name: string; what: string; find?: string; put?: string; text?: string; to?: unknown }[] {
  const out: { name: string; what: string; find?: string; put?: string; text?: string; to?: unknown }[] = []
  for (const part of variant.split('+').map((p) => p.trim())) {
    const eq = part.indexOf('=')
    const name = eq < 0 ? part : part.slice(0, eq)
    const raw = t.call.changes.find((c) => c.name === name)
    if (!raw) continue
    if (eq >= 0 && raw.values) {
      const label = part.slice(eq + 1)
      const to = raw.values.find((v) => (typeof v === 'string' ? v : JSON.stringify(v)) === label)
      out.push({ name: part, what: raw.what, to })
    } else out.push({ name: raw.name, what: raw.what, find: raw.find, put: raw.put, text: raw.text, to: raw.to })
  }
  return out
}

/** One change of the variant made live: what became of it, in words. */
async function adoptOne(c: ReturnType<typeof changesOf>[number], reason: string, set: Setter, of: Style[], trialId: string): Promise<Record<string, unknown>> {
  const what = c.what
  const base = { change: c.name, what }
  const lower = what.toLowerCase()
  if (lower.startsWith('graph:')) return { ...base, outcome: 'not adoptable', why: 'an input of a graph as one run had it: save the workflow with that input (save_workflow) and adopt the workflow (set_video or set_sound).' }
  if (lower.startsWith('value:')) return { ...base, outcome: 'not adoptable', why: "a value given to a saved workflow for one run: a workflow's values are given with each run, not set." }
  if (lower.startsWith('rule:') || lower.startsWith('ruleset:')) {
    const rule = lower.startsWith('rule:')
    let spec: st.WhatSpec
    try {
      spec = st.whatOf(what)
    } catch (e) {
      return { ...base, outcome: 'refused', error: (e as Error).message }
    }
    const now = spec.textOf?.(undefined as never) ?? ''
    let text: string
    if (c.text !== undefined) text = c.text
    else {
      if (c.find === undefined || !now.includes(c.find)) {
        // its words are not there: put in already (the same adoption again), or the block was rewritten since the trial
        if (c.put && now.includes(c.put)) return { ...base, outcome: 'already in force', said: 'The words the trial put in are in the text already: nothing was written.' }
        return { ...base, outcome: 'refused', error: `The words the trial found ("${st.clip(c.find, 80)}") are no longer in ${what}: it was written again after the trial. Nothing was written. Read it (${rule ? 'rules_read' : 'ruleset_read'}), and write the change on the text as it stands now.` }
      }
      text = st.edited(now, { name: c.name, find: c.find, put: c.put }, what).text
    }
    if (same(text, now)) return { ...base, outcome: 'already in force', said: 'The text in force is the one the trial tested: nothing was written.' }
    try {
      // a level of a block worded for a model (slice 3 of styles): rule:<block>@family:<id> through family_write, rule:<block>@<pack> through
      // pack_write, each said as the trial said it (the mode of the text it stood in for, else in place); a pack's text as one the lab tested
      const [head, level] = ((): [string, string | undefined] => {
        const body = spec.what.slice(rule ? 'rule:'.length : 'ruleset:'.length)
        const at = body.indexOf('@')
        return at < 0 ? [body, undefined] : [body.slice(0, at), body.slice(at + 1)]
      })()
      // families are retired (rule isolation): a family's text is the archive, and nothing adopts into it
      if (level?.startsWith('family:')) return { ...base, outcome: 'refused', error: 'Families are retired (rule isolation): a family\'s text is the archive and is told to no turn. Try the change on one model (rule:<block>@<pack>) and adopt that.' }
      // a generator block's text of one pack and input type (rule:<block>[#<input>]@<pack>): through pack_write, with this trial as its proof
      if (rule && level) {
        const hash = head.indexOf('#')
        const block = hash < 0 ? head : head.slice(0, hash)
        const input = hash < 0 ? 'main' : head.slice(hash + 1)
        const answer = await set('pack_write', { pack: level, block, input, text, origin: 'tested', trial: trialId, note: `adopted from a trial`, reason })
        return { ...base, outcome: 'adopted', by: 'pack_write', origin: 'tested', proof: answer.proof, charactersBefore: answer.charactersBefore, charactersNow: answer.charactersNow, lengthChange: answer.lengthChange, ...(answer.untested ? { untested: answer.untested } : {}) }
      }
      if (rule) {
        const answer = await set('rules_write', { text, id: head.trim(), reason })
        return { ...base, outcome: 'adopted', by: 'rules_write', charactersBefore: answer.charactersBefore, charactersNow: answer.charactersNow }
      }
      const at = head.lastIndexOf('.')
      // a part worded for a pack or a family keeps the mark the trial tested it with (that of the text it stood in for): replace is left to ruleset_write
      const answer = await set('ruleset_write', { tags: head.slice(0, at).split('+').map((x) => x.trim()), part: head.slice(at + 1), text, ...(level ? { pack: level } : { replace: true }), reason })
      return { ...base, outcome: 'adopted', by: 'ruleset_write', ...(isObj(answer) ? { answer: Object.fromEntries(Object.entries(answer).filter(([k]) => k !== 'now').slice(0, 6)) } : {}) }
    } catch (e) {
      return { ...base, outcome: 'refused', error: (e as Error).message }
    }
  }
  // a picture workflow with {{reference}} is a reference workflow: adopted as one (set_app_settings refuses it as the picture workflow)
  const setter =
    lower === 'picture_workflow' && typeof c.to === 'string' && c.to.trim() && (await isReferenceWorkflow(c.to.trim()))
      ? { tool: 'set_app_settings', arg: 'referenceWorkflow', now: async () => (await settings()).comfy.referenceWorkflow ?? '' }
      : VALUE_SETTERS[lower]
  if (setter) {
    if (c.to === undefined) return { ...base, outcome: 'refused', error: 'The trial has no value of this change to set.' }
    const kind = STYLE_KIND[lower]
    const target = kind ? targetOf(kind, of) : {}
    if (target.error) return { ...base, outcome: 'refused', error: target.error }
    if (target.style) {
      const style = target.style
      const into = `the style ${style.name} (${style.id})`
      try {
        // in force: the value the base's style has, read as a turn in it reads it
        if (same(await withStyle(style, setter.now), c.to)) return { ...base, outcome: 'already in force', in: into, said: `${setter.arg} is ${JSON.stringify(c.to)} in ${into} already: nothing was set.` }
        const changed = await setInStyle(style, kind!, setter.arg, c.to, 'the lab (trial_adopt)', reason)
        if (!Object.keys(changed).length) return { ...base, outcome: 'already in force', in: into, said: `${into} holds this value already: nothing was set.` }
        return { ...base, outcome: 'adopted', in: into, by: 'the style', changed }
      } catch (e) {
        return { ...base, outcome: 'refused', error: (e as Error).message }
      }
    }
    try {
      const into = kind ? { in: 'Settings' } : {}
      if (same(await setter.now(), c.to)) return { ...base, outcome: 'already in force', ...into, said: `${setter.arg} is ${JSON.stringify(c.to)} already: nothing was set.` }
      // Settings holds it: the default style's values (set_app_settings and set_video name the style they write, rule isolation slice C)
      const answer = await set(setter.tool, { [setter.arg]: c.to, ...(kind ? { style: DEFAULT_STYLE } : {}) })
      const changed = isObj(answer.changed) ? answer.changed : {}
      if (!Object.keys(changed).length) return { ...base, outcome: 'already in force', ...into, said: `${setter.tool} found nothing to change: it is the value in use.` }
      return { ...base, outcome: 'adopted', ...into, by: setter.tool, changed, ...(answer.profile ? { profile: answer.profile } : {}) }
    } catch (e) {
      return { ...base, outcome: 'refused', error: (e as Error).message }
    }
  }
  const why = NOT_ADOPTABLE[lower]
  return { ...base, outcome: 'not adoptable', why: why ?? `${what} is not something trial_adopt can set.` }
}

/** trial_adopt: a variant of a kept trial made live through the setters. */
export async function adopt(a: Record<string, unknown>, dir: string, set: Setter): Promise<Record<string, unknown>> {
  const id = str(a.trial)?.toLowerCase()
  const variant = str(a.variant)
  if (!id && !variant) throw refused('No trial and no variant arrived with this call: trial_adopt makes a variant of a kept trial live.', a)
  if (!id) throw refused(`No trial arrived with this call${a.trial !== undefined ? ` (trial arrived as ${JSON.stringify(a.trial)?.slice(0, 40)})` : ''}: it names the kept trial the variant is of (trl-003).`, a)
  if (!variant) throw refused(`No variant arrived with this call${a.variant !== undefined ? ` (variant arrived as ${JSON.stringify(a.variant)?.slice(0, 40)})` : ''}: it names the variant whose changes are made live, as the trial's answer names it (word, flow, word+flow).`, a)
  const t = /^trl-\d+$/.test(id) ? await trialRecord(dir, id) : undefined
  if (!t) throw refused(`There is no trial ${id} in this session.`, a)
  if (t.making) throw refused(`${t.id} is still being made: a variant is adopted once the trial has been made and read.`, a)
  if (t.call.blind && !t.blind?.revealed)
    throw refused(`${t.id} is a blind trial, and its labels are not back: the owner has not yet judged every tile or pressed Reveal. Until then nobody knows which variant is which, and none is adopted.`, a, 'Wait until the labels are back (you are told when), then adopt the variant the owner chose.')
  if (variant.toLowerCase() === 'baseline') throw refused(`The baseline is what is in force already: it has no change to adopt.`, a, `Name a variant of ${t.id}: ${(t.layout?.variants ?? []).map((v) => v.name).filter((n) => n !== 'baseline').join(', ')}.`)
  const names = (t.layout?.variants ?? []).map((v) => v.name)
  const named = names.find((n) => n === variant) ?? names.find((n) => n.toLowerCase() === variant.toLowerCase())
  if (!named) throw refused(`${t.id} has no variant named "${variant}". Its variants: ${names.filter((n) => n !== 'baseline').join(', ') || 'none'}.`, a)
  const reason = str(a.reason) ?? `adopted from ${t.id}, variant ${named}`
  const changes: Record<string, unknown>[] = []
  const list = changesOf(t, named)
  // the styles its bases were made in: only a picture or video value asks where it is written
  const of = list.some((c) => STYLE_KIND[c.what.toLowerCase()]) ? await stylesOfBases(t, dir) : []
  for (const c of list) changes.push(await adoptOne(c, `${reason} (trial_adopt ${t.id} ${named})`, set, of, t.id))
  const count = (o: string): number => changes.filter((c) => c.outcome === o).length
  return {
    trial: t.id,
    variant: named,
    changes,
    ...(t.call.from ? { from: `from (${t.call.from}) is how the trial made its turns, not a change: there is nothing of it to adopt.` } : {}),
    summary: `${count('adopted')} adopted, ${count('already in force')} already in force, ${count('not adoptable')} not adoptable, ${count('refused')} refused.`,
    note: count('adopted') ? 'In force for what the app makes from now on. Each setter answered as it does when called itself; a rule or ruleset part is in its change log with the reason.' : 'Nothing was changed.'
  }
}
