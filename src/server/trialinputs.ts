import { AsyncLocalStorage } from 'node:async_hooks'
import type { Chat, Settings } from '../shared/types'
import type { Graph } from '../lab/graph'
import { tagKey, type RulesetLibrary, type RulesetPart } from '../shared/rulesets'
import { comfyFor, numbersOf } from './picturerecords'
import { ALTERNATE_PICTURE_KEYS } from '../shared/styles'

/**
 * Trial-only inputs (the lab's trial tool, docs/trial-tool.md): wording and settings that hold for
 * the calls of one variant of a trial and for nothing else, also while another variant with another
 * copy runs beside it, and that never reach disk.
 *
 * The rules are one live copy (rules.ts), the rulesets one library (rulesets.ts), and the settings are
 * read where they are needed (store.getSettings). A trial does not hand a parameter through every
 * function down to them: it runs a variant's calls inside withTrialInputs, and those three places ask
 * here first. An AsyncLocalStorage keeps two variants that run at the same time apart.
 *
 * Nothing of a trial is written: while one runs, a write of settings is left out (store.saveSettings),
 * and a write of a rule block, the ruleset library, a pack, a chat or a character card is refused
 * (inTrial, asked by each of those writers), so a trial's wording can never end up in the live files.
 */

/**
 * A ruleset part's text in place of the one the library has, for one variant. pack: the video part as
 * worded for that pack's model (Ruleset.videoFor), or the caption part as worded for a picture pack
 * (Ruleset.captionFor); family:<id> for a family's wording of either.
 */
export interface TrialRulesetText {
  tags: string[]
  part: RulesetPart
  pack?: string
  text: string
}

export interface TrialInputs {
  /** What the calls are, for a refusal that names them: "trl-003, variant word+flow". */
  label: string
  /** Rule block id → its text in place of the shared wording in effect; "<block>@<pack>" (and "<block>#<input>@<pack>") for a pack's own text of a generator block (rule isolation: the only text of it a model is told). */
  rules?: Record<string, string>
  /** "<tags>.<part>" (or "<tags>.video@<pack>") → that part's text in place of the library's (a ruleset that is not there is added). */
  rulesets?: Record<string, TrialRulesetText>
  /** Settings in place of the saved ones, laid over them as a patch. */
  settings?: DeepPartial<Settings>
  /**
   * Chats the trial holds in memory, by id, in place of the library's (a script base, slice 6: the
   * chat a script's messages are played in). Read by store.getChat for this trial's calls only, never
   * written, never listed: they are not among the owner's chats or the lab's test chats.
   */
  chats?: Record<string, Chat>
  /**
   * Picture workflows tried by this trial without being adopted (a saved lab workflow named by a
   * picture_workflow change), by name: read by pictures.ts in place of the library's for these calls.
   */
  pictureWorkflows?: Record<string, { description: string; graph: Graph }>
}

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? (T[K] extends unknown[] ? T[K] : DeepPartial<T[K]>) : T[K] }

const store = new AsyncLocalStorage<TrialInputs>()

/** Runs the calls of one variant of a trial with its own inputs. Nested: the inner inputs are laid over the outer ones. */
export function withTrialInputs<T>(inputs: TrialInputs, run: () => Promise<T>): Promise<T> {
  const outer = store.getStore()
  const joined: TrialInputs = outer
    ? {
        label: inputs.label,
        rules: { ...outer.rules, ...inputs.rules },
        rulesets: { ...outer.rulesets, ...inputs.rulesets },
        settings: outer.settings || inputs.settings ? (mergeInto(outer.settings ?? {}, inputs.settings ?? {}) as DeepPartial<Settings>) : undefined,
        chats: outer.chats || inputs.chats ? { ...outer.chats, ...inputs.chats } : undefined,
        pictureWorkflows: outer.pictureWorkflows || inputs.pictureWorkflows ? { ...outer.pictureWorkflows, ...inputs.pictureWorkflows } : undefined
      }
    : inputs
  return store.run(joined, run)
}

/** A trial is running here: nothing may be written to the library. */
export const inTrial = (): boolean => !!store.getStore()

/** What the trial running here is called, for a refusal. */
export const trialLabel = (): string => store.getStore()?.label ?? ''

/** The refusal of a write from inside a trial. */
export function notInTrial(what: string): void {
  const now = store.getStore()
  if (now) throw new Error(`A trial writes no ${what} (${now.label}): nothing was written. Its wording and settings hold for its own calls only.`)
}

/** A rule block's text for the trial running here, or undefined: the live wording stands. */
export const trialRule = (id: string): string | undefined => store.getStore()?.rules?.[id]

/** The ruleset library as the trial running here sees it: the live one with its texts laid over. The live object is not touched. */
export function trialLibrary(lib: RulesetLibrary): RulesetLibrary {
  const texts = Object.values(store.getStore()?.rulesets ?? {})
  if (!texts.length) return lib
  const rulesets = lib.rulesets.map((r) => ({ ...r, parts: { ...r.parts }, ...(r.videoFor ? { videoFor: { ...r.videoFor } } : {}), ...(r.captionFor ? { captionFor: { ...r.captionFor } } : {}) }))
  for (const t of texts) {
    let r = rulesets.find((x) => tagKey(x.tags) === tagKey(t.tags))
    if (!r) {
      r = { tags: [...t.tags].sort(), about: '', parts: {}, createdAt: new Date(0).toISOString() }
      rulesets.push(r)
    }
    // pack: a pack's id or a family's key (family:<id>), of the video part (videoFor) or the caption part (captionFor)
    const into: Partial<Record<string, { text: string; replace?: boolean }>> = t.pack ? (t.part === 'caption' ? (r.captionFor ??= {}) : (r.videoFor ??= {})) : r.parts
    const key = t.pack ?? t.part
    const was = into[key] ?? (t.pack ? r.parts[t.part] : undefined)
    if (t.text.trim()) into[key] = { text: t.text.trim(), ...(was?.replace ? { replace: true } : {}) }
    else delete into[key]
  }
  return { ...lib, rulesets }
}

/** A chat the trial running here holds in memory (a script base's), as a copy: whatever its calls do to it stays with them. Undefined: the library's chat stands. */
export function trialChat(id: string): Chat | undefined {
  const held = store.getStore()?.chats?.[id]
  return held ? structuredClone(held) : undefined
}

/** A picture workflow this trial tries without adopting it, or undefined. */
export const trialPictureWorkflow = (name: string): { description: string; graph: Graph } | undefined => store.getStore()?.pictureWorkflows?.[name]

/**
 * The settings as the trial running here sees them: the saved ones with its patch laid over. The saved
 * object is not touched. A patch that names another picture workflow is laid over the values kept with
 * that workflow (picturerecords.ts), as a style that names one is.
 */
export function trialSettings(saved: Settings): Settings {
  const patch = store.getStore()?.settings
  if (!patch) return saved
  const workflow = patch.comfy?.workflow
  const base = workflow === undefined ? saved : { ...saved, comfy: comfyFor(saved.comfy, workflow) }
  const out = mergeInto(base, patch) as Settings
  // what a trial tries of the pictures is tried on the pictures of an alternate with a picture model of its own too
  // (its profile would stand in for it, and every variant would make the same picture), unless it names that profile itself
  const c = patch.comfy as Record<string, unknown> | undefined
  const keys = c ? ALTERNATE_PICTURE_KEYS.filter((k) => c[k] !== undefined) : []
  const by = out.comfy.byAlternate
  if (keys.length && by && Object.keys(by).length) {
    const given = Object.fromEntries(keys.map((k) => [k, c![k]]))
    const switched = typeof workflow === 'string' ? numbersOf(comfyFor(saved.comfy, workflow)) : {}
    const named = (patch.comfy?.byAlternate ?? {}) as Record<string, unknown>
    out.comfy = { ...out.comfy, byAlternate: Object.fromEntries(Object.entries(by).map(([name, p]) => [name, p.workflow?.trim() && !named[name] ? { ...p, ...switched, ...given } : p])) }
  }
  return out
}

/** A copy of base with over laid on it: objects are merged key by key, anything else (arrays included) is replaced. */
function mergeInto(base: unknown, over: unknown): unknown {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return over === undefined ? base : over
  if (!base || typeof base !== 'object' || Array.isArray(base)) return over
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  for (const [k, v] of Object.entries(over)) out[k] = mergeInto(out[k], v)
  return out
}
