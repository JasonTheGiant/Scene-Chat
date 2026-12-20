import { notInTrial } from '../server/trialinputs'
import * as packs from '../server/packs'
import * as files from '../server/savedtrialfiles'
import { lostWords, trial, trialRecord, TrialRefused, type TrialHost } from './trial'
import { regressionCall, shotScenes } from './shotrun'

/**
 * Saved trials (slice 6, docs/trial-tool.md): a trial call kept under a name in the library, to be run
 * again as it is or with more changes. A check the lab runs again and again (the shot library's
 * regression set) is one call, not a list of calls the lab has to write each time.
 *
 * They live in the library folder (library/trials/<name>.json, or <name>-private.json until everything
 * in it is rated public: server/savedtrialfiles.ts), beside the rulesets and the packs they
 * test, so they go wherever the library goes. A saved trial may say which pack it tests (pack):
 * that is kept with it and shown; a pack file does not carry saved trials yet.
 *
 * The regression set is saved as what it is, not as its scenes: {"shotScenes": {"chat", "message"}}.
 * Its scenes are read from scripts/shotscenes.json each time it runs, so a scene added or moved is run
 * as it is then, and every scene is checked as scripts/shotset.mjs checks it (shotrun.ts).
 */

const FORMAT = 'scenechat-saved-trial'
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/
/** Arguments of a trial call that are of one call, not of the trial: they are not saved. */
const NOT_SAVED = ['of', 'planOnly', 'rating']

export interface SavedTrial {
  format: typeof FORMAT
  name: string
  /** What it is for, in a sentence. */
  about?: string
  /** The trial call as saved: its changes (none: the baseline alone, a check of the app as it is), its base or bases, make, repeats... */
  call?: Record<string, unknown>
  /** The shot library's regression set: its scenes are played after this message of this chat (a chat with a made-up character). */
  shotScenes?: { chat: string; message: string; only?: string[] }
  /** The model pack it tests, when it tests one. */
  pack?: string
  /** The kept trial it was saved from, when it was. */
  from?: string
  savedAt: string
  savedBy: string
}


const SAVE_HOW =
  'trial_save is written {"trial": {<a trial call as the trial tool takes it: changes, base or bases, make...>}, "name": "<a short name>"}, trial first. trial may be the id of a trial of this session ("trl-003"), whose call is saved; changes may be left out of a saved trial (it then makes the baseline alone, a check of the app as it is). The shot library\'s regression set is {"trial": {"shotScenes": {"chat": "<the test chat>", "message": "<its opening message>"}}, "name": "shot-regression"}.'
const RUN_HOW =
  'trial_run is written {"name": "<a saved trial>", "changes": [<more changes, as the trial tool takes them>]}: name first; changes, repeats, label and planOnly may be given, the rest is the saved trial\'s. trial_saved lists the saved trials.'

const refuse = (what: string, a: Record<string, unknown>, how: string, nothing = 'SAVED'): TrialRefused => {
  const r = new TrialRefused(lostWords(what, a, how, nothing))
  r.broken = true
  return r
}

const read = (name: string): Promise<SavedTrial | undefined> => files.readSaved<SavedTrial>(name)

/** Every saved trial, by name, whichever of its two files it is in. */
export const list = (): Promise<SavedTrial[]> => files.readAll<SavedTrial>()

const asStr = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** A short account of a saved trial, as the lookup lists it. */
function summary(t: SavedTrial): Record<string, unknown> {
  const c = t.call ?? {}
  const bases = Array.isArray(c.bases) ? c.bases.length : c.base !== undefined ? 1 : 0
  const changes = Array.isArray(c.changes) ? c.changes.length : 0
  return {
    name: t.name,
    ...(t.about ? { about: t.about } : {}),
    is: t.shotScenes
      ? `the shot library's regression set: every scene of scripts/shotscenes.json (${(() => {
          try {
            return shotScenes().length
          } catch {
            return '?'
          }
        })()} now${t.shotScenes.only?.length ? `, of them ${t.shotScenes.only.join(', ')}` : ''}) played as a script after the message ${t.shotScenes.message} of the chat ${t.shotScenes.chat}, sent with video; each checked as shotset.mjs checks it, and the run handed to the Rules page`
      : `${String(c.make ?? '?')} on ${bases} base${bases === 1 ? '' : 's'}, ${changes ? `${changes} change${changes === 1 ? '' : 's'}` : 'no changes (the baseline alone)'}`,
    ...(t.pack ? { pack: t.pack } : {}),
    ...(t.from ? { savedFrom: t.from } : {}),
    savedAt: t.savedAt
  }
}

/** trial_saved: the saved trials, or one of them whole. A lookup. */
export async function saved(a: Record<string, unknown>): Promise<Record<string, unknown>> {
  const name = asStr(a.name)
  const all = await list()
  if (!name) return { saved: all.map(summary), ...(all.length ? {} : { none: 'No trial is saved yet. trial_save keeps a trial call under a name.' }), where: 'in the library, beside the rulesets and packs a saved trial tests.' }
  const t = all.find((x) => x.name === name)
  if (!t) throw new Error(`No saved trial is named "${name}". ${all.length ? `There are: ${all.map((x) => x.name).join(', ')}.` : 'None is saved yet.'} Nothing was looked up.`)
  return { ...summary(t), ...(t.call ? { call: t.call } : {}), ...(t.shotScenes ? { shotScenes: t.shotScenes } : {}) }
}

/**
 * trial_save: keeps a trial call under a name. trial is the call (as the trial tool takes it), the id
 * of a trial of this session (its call is saved), or the regression set ({"shotScenes": {...}}).
 * Refused in words before anything is written; a name that is taken is written over only with
 * replace true.
 */
export async function save(a: Record<string, unknown>, o: { dir: string; by: string }): Promise<Record<string, unknown>> {
  notInTrial('saved trial')
  let raw = a.trial
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      raw = JSON.parse(raw)
    } catch {
      /* said below */
    }
  }
  if (raw === undefined || raw === null || raw === '')
    throw refuse('No trial arrived with this call: trial is the call to keep (the long argument), or the id of a trial of this session.', a, SAVE_HOW)
  const name = asStr(a.name)
  if (!name) throw refuse('No name arrived with this call: a saved trial is run by its name.', a, SAVE_HOW)
  if (!NAME.test(name) || /-(private|nsfw)$/i.test(name)) throw refuse(`The name is "${name}": a saved trial's name is one word of letters, digits, - and _ (at most 48), so that it is a file name too, and does not end in -private (or -nsfw, the old name of that ending).`, a, SAVE_HOW)
  const pack = asStr(a.pack)
  if (pack && !packs.library().some((p) => p.id === pack || p.name === pack)) throw refuse(`pack is "${pack}", and there is no model pack of that id or name. pack names the pack a saved trial tests; leave it out when it tests none.`, a, SAVE_HOW)
  let entry: Omit<SavedTrial, 'format' | 'name' | 'savedAt' | 'savedBy'>
  if (typeof raw === 'string') {
    const id = raw.trim().toLowerCase()
    const kept = /^trl-\d+$/.test(id) ? await trialRecord(o.dir, id) : undefined
    if (!kept) throw refuse(`trial is "${raw}", which is neither a trial call nor a trial of this session.`, a, SAVE_HOW)
    if (kept.making) throw refuse(`${id} is still being made: save it when it has ended.`, a, SAVE_HOW)
    // a blind trial's call names what it compares: kept off the record until the owner has the labels back
    if (kept.call.blind && !kept.blind?.revealed)
      throw refuse(`${id} is a blind trial whose labels are not back: its call names the variants, and it is not saved until the owner has given every tile a verdict or pressed Reveal. Save it then; the saved trial makes a new blind trial each time it runs.`, a, SAVE_HOW)
    const c = kept.call as unknown as Record<string, unknown>
    entry = {
      call: {
        changes: c.changes,
        ...(c.bases ? { bases: (c.bases as { name: string; base: Record<string, unknown> }[]).map((b) => ({ name: b.name, ...b.base })) } : { base: c.base }),
        make: c.make,
        ...(c.from ? { from: c.from } : {}),
        ...(Array.isArray(c.variants) && c.variants.length ? { variants: c.variants } : {}),
        baseline: c.baseline,
        repeats: c.repeats,
        ...(c.seed !== undefined ? { seed: c.seed } : {}),
        ...(Array.isArray(c.rewrite) && c.rewrite.length ? { rewrite: c.rewrite } : {}),
        ...(c.blind ? { blind: true } : {}),
        ...(c.label ? { label: c.label } : {})
      },
      from: id
    }
  } else if (isObj(raw) && raw.shotScenes !== undefined) {
    const s = raw.shotScenes
    if (!isObj(s) || !asStr(s.chat) || !asStr(s.message))
      throw refuse('The regression set arrived without the chat and the message its scenes are played after: {"shotScenes": {"chat": "<the test chat with the made-up character>", "message": "<its opening message>"}}.', a, SAVE_HOW)
    const only = Array.isArray(s.only) ? s.only.map(String) : undefined
    regressionCall(String(s.chat), String(s.message), { only })
    entry = { shotScenes: { chat: asStr(s.chat)!, message: asStr(s.message)!, ...(only?.length ? { only } : {}) } }
  } else if (isObj(raw)) {
    if (raw.base === undefined && raw.bases === undefined && raw.chat === undefined && raw.turn === undefined)
      throw refuse(`The trial arrived without a base (it came with ${Object.keys(raw).join(', ') || 'nothing'}): a saved trial is a whole trial call, made of something.`, a, SAVE_HOW)
    if (raw.make === undefined) throw refuse(`The trial arrived without make (it came with ${Object.keys(raw).join(', ')}): make is the stage the trial makes.`, a, SAVE_HOW)
    entry = { call: Object.fromEntries(Object.entries(raw).filter(([k]) => !NOT_SAVED.includes(k))) }
  } else throw refuse(`trial arrived as ${JSON.stringify(raw)?.slice(0, 60)}, not as a trial call or a trial's id.`, a, SAVE_HOW)
  const was = await read(name)
  if (was && a.replace !== true && a.replace !== 'true') throw refuse(`A trial is saved as "${name}" already (${summary(was).is}). Another name, or replace true to write over it.`, a, SAVE_HOW)
  const t: SavedTrial = { format: FORMAT, name, ...(asStr(a.about) ? { about: asStr(a.about)!.slice(0, 300) } : {}), ...entry, ...(pack ? { pack } : {}), savedAt: new Date().toISOString(), savedBy: o.by }
  await files.writeSaved(name, t)
  return {
    saved: name,
    ...summary(t),
    note: `${was ? 'Written over the trial saved under this name before. ' : ''}Nothing was made: trial_run {"name": "${name}"} runs it, with changes to try something against it. It is not checked until it runs: a base that is gone by then is refused then.`
  }
}

/**
 * trial_run: runs a saved trial, as it is or with more changes (and repeats, label, planOnly). Its
 * call goes through the trial tool as any other: the same refusals, the estimate and the owner's
 * question, the card. The regression set's scenes are read and checked when it runs.
 */
export async function run(a: Record<string, unknown>, host: TrialHost): Promise<Record<string, unknown>> {
  const name = asStr(a.name)
  if (!name) throw refuse('No name arrived with this call: name is the saved trial to run (trial_saved lists them).', a, RUN_HOW, 'RUN')
  const t = await read(name)
  if (!t || t.format !== FORMAT) {
    const all = await list()
    const r = new TrialRefused(lostWords(`No saved trial is named "${name}". ${all.length ? `There are: ${all.map((x) => x.name).join(', ')}.` : 'None is saved yet: trial_save keeps one.'}`, a, RUN_HOW, 'RUN'))
    r.merits = true
    throw r
  }
  let changes = a.changes
  if (typeof changes === 'string' && changes.trim().startsWith('[')) {
    try {
      changes = JSON.parse(changes)
    } catch {
      /* said by the trial */
    }
  }
  if (isObj(changes)) changes = [changes]
  if (changes !== undefined && changes !== null && !Array.isArray(changes)) throw refuse(`changes arrived as ${JSON.stringify(changes)?.slice(0, 60)}, not as a list of changes.`, a, RUN_HOW, 'RUN')
  const base: Record<string, unknown> = t.shotScenes ? regressionCall(t.shotScenes.chat, t.shotScenes.message, { only: t.shotScenes.only }) : { ...(t.call ?? {}) }
  const savedChanges = Array.isArray(base.changes) ? (base.changes as Record<string, unknown>[]) : []
  const more = (changes as Record<string, unknown>[] | undefined) ?? []
  for (const c of more) if (isObj(c) && savedChanges.some((s) => s.name === c.name)) throw refuse(`The saved trial "${name}" has a change named "${String(c.name)}" already. Give the new change another name.`, a, RUN_HOW, 'RUN')
  const call: Record<string, unknown> = {
    ...base,
    changes: [...savedChanges, ...more],
    ...(a.repeats !== undefined ? { repeats: a.repeats } : {}),
    label: asStr(a.label) ?? (typeof base.label === 'string' ? base.label : name),
    ...(a.planOnly !== undefined ? { planOnly: a.planOnly } : {}),
    ...(a.rating !== undefined ? { rating: a.rating } : {})
  }
  const out = await trial(call, host, { ...(t.shotScenes ? { checks: 'shot-scenes' as const } : {}) })
  return { savedTrial: name, ...(more.length ? { withChanges: more.map((c) => String(c.name)) } : {}), ...out }
}
