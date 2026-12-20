import { PACK_INPUTS, textKey, type ModelPack, type PackInput } from '../shared/packs'
import * as savedtrials from './savedtrials'
import { regressionCall } from './shotrun'
import { basesOfCall, basesOfKept, trialRecord, type KeptTrial } from './trial'

/**
 * The proof a write of a model's rules names (rule isolation, docs/rule-isolation.md "A new model starts
 * from a copy"): pack_write of a generator block takes trial, a trial of this session that is finished
 * and tried the very key that is written (rule:<block>[#<input>]@<pack>); when the pack has a regression
 * set for the input type (ModelPack.regression, the name of a saved trial), the trial's bases include
 * every base of that saved trial. Anything else is refused in words, and nothing is written.
 *
 * What it does not judge: which variant won. That is the owner's and the lab's reading of the trial; the
 * proof only makes sure there is one, made on the model's own cases.
 */

/** The change a trial makes of the key, as the trial reads it ("rule:video.rules#end@pack-a"). */
export const proofWhat = (block: string, input: PackInput, pack: string): string => `rule:${textKey(block, input)}@${pack}`

const norm = (what: string): string => what.trim().toLowerCase().replace(/\s+/g, '')

/** The bases of a saved trial, as a trial call reads them; undefined when it is not there. */
async function savedBases(name: string): Promise<string[] | undefined> {
  const t = (await savedtrials.list()).find((x) => x.name === name)
  if (!t) return undefined
  if (t.shotScenes) return basesOfCall(regressionCall(t.shotScenes.chat, t.shotScenes.message, { only: t.shotScenes.only }))
  return t.call ? basesOfCall(t.call) : []
}

/**
 * The trial that proves a write of a pack's text of a block for an input type, or a refusal in words.
 * dir: the session's folder, where its trials are kept.
 */
export async function proofOf(dir: string, rawTrial: unknown, pack: ModelPack, block: string, input: PackInput): Promise<{ trial: KeptTrial; change: string; regression?: { name: string; bases: number } }> {
  const what = proofWhat(block, input, pack.id)
  const how = `Make a trial on this model that tries ${what} against the text it has now (trial, with a change {"name": "...", "what": "${what}", "text": "..."} or find and put; blind where it can be)${pack.regression?.[input] ? `, on the bases of its regression set (the saved trial ${pack.regression[input]}: trial_run with that name and the change)` : ''}, read it, and write the variant that won with trial: "<its id>". trial_adopt of the variant does the same in one call.`
  const id = typeof rawTrial === 'string' ? rawTrial.trim().toLowerCase() : ''
  if (!id)
    throw new Error(
      `NOTHING WAS WRITTEN: a write of a model's rules names its proof (trial), and this call came without one. Since rule isolation every change of a generator block (${block}) is proven by a trial on the model it is for. ${how}`
    )
  const t = /^trl-\d+$/.test(id) ? await trialRecord(dir, id) : undefined
  if (!t) throw new Error(`NOTHING WAS WRITTEN: there is no trial ${id} in this session. trial is the id of a trial of this session (trl-003). ${how}`)
  if (t.making || t.stopped || !t.answer) throw new Error(`NOTHING WAS WRITTEN: ${t.id} is ${t.making ? 'still being made' : t.stopped ? 'stopped before it was finished' : 'not finished'}: a proof is a trial that was made whole and read. ${how}`)
  if (t.call.blind && !t.blind?.revealed) throw new Error(`NOTHING WAS WRITTEN: ${t.id} is a blind trial whose labels are not back: nobody knows yet which variant won. Write once the owner has judged it.`)
  const change = t.call.changes.find((c) => norm(c.what) === norm(what))
  if (!change)
    throw new Error(
      `NOTHING WAS WRITTEN: ${t.id} did not try ${what}${t.call.changes.length ? ` (it tried ${[...new Set(t.call.changes.map((c) => c.what))].join(', ')})` : ''}. The proof of a write is a trial of the very text written, for this model and input type. ${how}`
    )
  const name = pack.regression?.[input]
  if (!name) return { trial: t, change: change.name }
  const want = await savedBases(name)
  if (!want) throw new Error(`NOTHING WAS WRITTEN: the regression set of ${pack.id} for the input type ${input} is the saved trial "${name}", which is not saved any more. Set it again (pack_regression) or take it away, then write.`)
  const have = new Set(basesOfKept(t))
  const missing = want.filter((b) => !have.has(b))
  if (missing.length)
    throw new Error(
      `NOTHING WAS WRITTEN: ${t.id} was not made on the regression set of ${pack.id} (${input}): ${missing.length} of the ${want.length} bases of the saved trial "${name}" are not among its bases. A change is adopted only when it loses nothing on the set. ${how}`
    )
  return { trial: t, change: change.name, regression: { name, bases: want.length } }
}

/** Every input type of a pack's kind, for a refusal that names them. */
export const inputsOfKind = (pack: ModelPack): readonly PackInput[] => PACK_INPUTS[pack.kind]
