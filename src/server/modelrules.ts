import { PACK_BLOCKS, PACK_INPUTS, PACK_KINDS, packKindOfBlock, textKey, type ModelPack, type PackInput, type PackKind } from '../shared/packs'
import type { ArchiveText, GeneratorBlock, ModelRules, ModelRulesInput, ModelRulesView, OwnerWriteResult } from '../shared/modelrules'
import * as packs from './packs'
import { archivedForCopy } from './prompts'
import * as rules from './rules'
import { getSettings } from './store'
import * as styles from './styles'
import { withStyle } from './stylescope'
import * as videos from './video'

/**
 * The owner's side of rule isolation (slice D, docs/rule-isolation.md): what the Rules page reads of the
 * rules written for each generator, and the owner's own writes of them.
 *
 * - modelRules: every model (pack) with its own texts per input type (where each came from, whether it
 *   is untested on this model), the blocks a turn of each input type reads that have no text (such a
 *   turn is made with "no rules for this model"), its regression set, its opening source, its workflows
 *   by role and the styles it makes turns for; and the archive: the shared texts of the generator blocks
 *   and the family texts, told to no turn.
 * - The owner's writes: a model's text written (ownerWrite), taken away (ownerClear), copied from the
 *   archive or from another model (ownerCopy), and a video model's opening source (ownerOpening). The lab
 *   writes a model's text only with a trial as its proof (pack_write); the owner is not the lab and is
 *   not held to that, so ownerWrite writes without one and marks the text untested on this model, and
 *   its answer says so. A copy is untested as the lab's copy is.
 * - The routes that wrote a family's text (packs:familyWrite, packs:familyClear) and a style's own rule
 *   worded for a family (styles:writeOwn with family:<id>) are refused in words: families are retired,
 *   and a rule belongs to one model (familiesRetired, ownRuleKey).
 */

/** The blocks a turn of an input type reads as its base: one of them without a text makes that turn "no rules for this model". */
export function baseBlocks(kind: PackKind, input: PackInput): string[] {
  // a picture is captioned by caption.rules and the standard or the alternate block (pipeline.ts); caption.extra and the director's sheet are additions
  if (kind === 'picture') return ['caption.rules', 'caption.standard', 'caption.alternate']
  // a video's motion prompt reads video.rules, the opening when the clip starts on a picture (not a continued one), and the dialogue template (prompts.ts videoUnguided)
  return input === 'extend' ? ['video.rules', 'video.dialogue'] : ['video.rules', 'video.opening', 'video.dialogue']
}

/** The workflow of a pack that makes an input type: '' when it has none. */
function workflowFor(p: ModelPack, input: PackInput): string {
  if (p.kind === 'picture') return p.picture?.workflow || '(no picture workflow)'
  return input === 'end' ? (p.video.endWorkflow ?? '') : input === 'extend' ? (p.video.extendWorkflow ?? '') : p.video.workflow
}

/** Which styles each model makes turns for now: a style's picture pack, and the pack of its standard video workflow. */
async function stylesByPack(): Promise<Map<string, { id: string; name: string }[]>> {
  const out = new Map<string, { id: string; name: string }[]>()
  const add = (pack: string | undefined, s: { id: string; name: string }): void => {
    if (!pack) return
    const list = out.get(pack) ?? []
    if (!list.some((x) => x.id === s.id)) list.push({ id: s.id, name: s.name })
    out.set(pack, list)
  }
  for (const s of styles.list()) {
    const settings = await withStyle(s, () => getSettings())
    add(packs.ofPicture(settings)?.id, s)
    add(packs.ofWorkflow(videos.profileOf(videos.cleanVideoSettings(settings.video), 'standard').workflow)?.id, s)
  }
  return out
}

/** One model's rules, input type by input type. */
function rulesOf(p: ModelPack, usedBy: { id: string; name: string }[]): ModelRules {
  const inputs: ModelRulesInput[] = PACK_INPUTS[p.kind].map((input) => {
    const texts = PACK_BLOCKS[p.kind].flatMap((block) => {
      const key = textKey(block, input)
      const t = p.wording[key]
      if (!t) return []
      return [
        {
          block,
          input,
          key,
          text: t.text,
          origin: t.origin,
          ...(t.copiedFrom ? { copiedFrom: t.copiedFrom } : {}),
          ...(t.untested ? { untested: true as const } : {}),
          ...(t.link ? { link: t.link } : {}),
          ...(t.note ? { note: t.note } : {}),
          ...(t.changedAt ? { changedAt: t.changedAt } : {}),
          ...(t.changedBy ? { changedBy: t.changedBy } : {})
        }
      ]
    })
    const missing = baseBlocks(p.kind, input).filter((b) => !p.wording[textKey(b, input)]?.text.trim())
    const regression = p.regression?.[input]
    return { input, workflow: workflowFor(p, input), texts, missing, ...(regression ? { regression } : {}) }
  })
  const workflows = p.kind === 'picture' ? [{ name: p.picture?.workflow || '(no picture workflow)', role: 'main' as const }] : workflowsOf(p)
  return {
    id: p.id,
    name: p.name,
    about: p.about,
    kind: p.kind,
    ...(p.family ? { family: p.family } : {}),
    workflows,
    ...(p.kind === 'video' ? { opening: p.video.opening ?? 'caption' } : {}),
    inputs,
    styles: usedBy
  }
}

function workflowsOf(p: ModelPack): ModelRules['workflows'] {
  const out: ModelRules['workflows'] = []
  if (p.video.workflow) out.push({ name: p.video.workflow, role: 'main' })
  if (p.video.endWorkflow) out.push({ name: p.video.endWorkflow, role: 'end' })
  if (p.video.extendWorkflow) out.push({ name: p.video.extendWorkflow, role: 'extend' })
  for (const m of p.video.more ?? []) out.push({ name: m, role: 'more' })
  return out
}

/** The archive: every generator block's shared text and every family's text of it, told to no turn. */
export function archive(): ArchiveText[] {
  const names = new Map(packs.families().map((f) => [`${f.kind}:${f.id}`, f.name]))
  const out: ArchiveText[] = []
  for (const kind of PACK_KINDS)
    for (const block of PACK_BLOCKS[kind]) {
      if (!rules.isBlock(block)) continue
      for (const a of packs.archiveOf(block, rules.archivedShared(block)))
        out.push({
          block,
          kind,
          from: a.from,
          ...(a.family ? { family: a.family, familyName: names.get(`${kind}:${a.family}`) ?? a.family } : {}),
          text: a.text,
          ...(a.rewritten ? { rewritten: true as const } : {}),
          ...(a.changedAt ? { changedAt: a.changedAt } : {})
        })
    }
  return out
}

/** The generator blocks, with what each is for and whether a turn reads it as a base. */
export function generatorBlocks(): GeneratorBlock[] {
  const about = new Map(rules.listRules().map((b) => [b.id, b.about]))
  return PACK_KINDS.flatMap((kind) =>
    PACK_BLOCKS[kind].filter((id) => rules.isBlock(id)).map((id) => ({ id, kind, about: about.get(id) ?? '', base: baseBlocks(kind, 'main').includes(id) || baseBlocks(kind, 'end').includes(id) }))
  )
}

/** The Rules page's reading of the rules written for each generator (packs:rules). Nothing is written. */
export async function modelRules(): Promise<ModelRulesView> {
  const used = await stylesByPack()
  const list = packs.library()
  // picture models first, then video models; within each, those that make a style's turns first
  const order = (p: ModelPack): number => (p.kind === 'picture' ? 0 : 2) + (used.get(p.id)?.length ? 0 : 1)
  const models = [...list].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name)).map((p) => rulesOf(p, used.get(p.id) ?? []))
  return { models, archive: archive(), blocks: generatorBlocks() }
}

/** What a write of the owner's says of a text's length, in words. */
const lengthWords = (before: number, after: number): string => (!before ? `${after.toLocaleString('en')} characters, new` : before === after ? `${after.toLocaleString('en')} characters, as before` : `${before.toLocaleString('en')} → ${after.toLocaleString('en')} characters`)

/**
 * The owner's own write of a model's text from the Rules page: written without a trial, marked untested
 * on this model (origin owner), and said so. Lines starting with @ that cannot be read are refused, as
 * the lab's writes refuse them.
 */
export function ownerWrite(rawPack: unknown, rawBlock: unknown, rawInput: unknown, rawText: unknown): OwnerWriteResult {
  const block = typeof rawBlock === 'string' ? rawBlock.trim() : ''
  if (!packKindOfBlock(block)) throw new Error(`"${block}" is not a block a model has its own text of. Nothing was written.`)
  const text = typeof rawText === 'string' ? rawText : ''
  const problems = text.trim() ? rules.problemsWith(block, text) : []
  if (problems.length) throw new Error(`Nothing was written: the text has lines starting with @ that cannot be used as written. ${problems.join(' ')}`)
  const r = packs.writeOwnerText(rawPack, block, text, rawInput, 'the owner')
  return {
    model: r.pack.id,
    key: r.key,
    before: r.before.length,
    after: r.after.length,
    untested: true,
    says: `Saved for ${r.pack.name} (${lengthWords(r.before.length, r.after.length)}). It is marked untested on this model: no trial has compared it with what it replaces. The lab writes a model's rules only with a trial as its proof; your own edit needs none, and the mark goes once a trial passes with it.`
  }
}

/** Takes a model's text of a block for an input type away: that model is told nothing of the block for it then. */
export function ownerClear(rawPack: unknown, rawBlock: unknown, rawInput: unknown): { model: string; key: string; before: number } {
  const r = packs.clearText(rawPack, rawBlock, 'the owner', rawInput)
  return { model: r.pack.id, key: r.key, before: r.before.length }
}

/** Copies texts into a model: from the archive ('archive', 'archive:family:<id>') or another model. Each copy is untested on the model it is copied into. */
// a copy from the archive takes the shared text as prompts.archivedForCopy gives it (the code's former video advice added once, as the migration does)
export function ownerCopy(o: { from: unknown; to: unknown; input?: unknown; fromInput?: unknown; blocks?: unknown; overwrite?: unknown }): { model: string; written: { key: string; characters: number; before?: number }[]; leftOut: { block: string; why: string }[] } {
  const r = packs.copyTexts({ from: o.from, to: o.to, input: o.input, fromInput: o.fromInput, blocks: o.blocks, overwrite: o.overwrite === true }, archivedForCopy, 'the owner', 'copied on the Rules page')
  return { model: r.pack.id, written: r.written, leftOut: r.leftOut }
}

/** A video model's opening source: caption (the picture prompt word for word) or converted. */
export function ownerOpening(rawPack: unknown, rawSource: unknown): { model: string; was: string; now: string } {
  const r = packs.setOpening(rawPack, rawSource, 'the owner')
  return { model: r.pack.id, was: r.was, now: r.pack.video.opening ?? 'caption' }
}

/** The words a write of a family's text is refused with (packs:familyWrite, packs:familyClear): families are retired. */
export function familiesRetired(what: 'written' | 'taken away'): never {
  throw new Error(
    `Families of models are retired (rule isolation): the rules written for a generator belong to one model and one kind of input, and a family's text is told to no turn. Its text is kept in the archive: copy it into a model on the Rules page (Archive, Copy to a model…) and edit it there. Nothing was ${what}.`
  )
}

/**
 * The key of a style's own rule as the owner's route takes it (styles:writeOwn, styles:clearOwn): a
 * family (family:<id>) is refused, and the picture prompt and motion prompt parts (caption, video) name
 * the model they are worded for (the pack's id): a text of them for every model is the archive, told to
 * no turn. The other parts are one text for every model, as before.
 */
export function ownRuleKey(rawPart: unknown, rawKey: unknown, what: 'written' | 'taken away'): void {
  const part = String(rawPart ?? '').trim().toLowerCase()
  const key = typeof rawKey === 'string' ? rawKey.trim() : ''
  if (/^family:/i.test(key))
    throw new Error(`Families of models are retired (rule isolation): a style's own rule for the picture prompt or the motion prompt is worded for one model, the one the style is made with, by its id. "${key}" names a family. Nothing was ${what}.`)
  if ((part === 'caption' || part === 'video') && !key)
    throw new Error(
      `A style's own rule for the ${part === 'caption' ? 'picture prompt' : 'motion prompt'} is worded for one model (rule isolation): name the model it is for, the one the style is made with. A text for every model is the archive and is told to no turn. Nothing was ${what}.`
    )
}
