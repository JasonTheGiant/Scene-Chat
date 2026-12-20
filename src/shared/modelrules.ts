import type { OpeningSource, PackInput, PackKind, PackOrigin, PackRole } from './packs'

/**
 * What the Rules page reads of the rules written for each generator (rule isolation, slice D;
 * server/modelrules.ts, the call packs:rules): every model (pack) with its own texts per input type,
 * where each came from and whether it is untested on this model, its regression set, its opening
 * source and its workflows; and the archive (the shared texts of the generator blocks and the family
 * texts), told to no turn, read and copied from. Types only: the server makes them, the page reads them.
 */

/** One of a model's own texts: a generator block for one input type. */
export interface ModelRulesText {
  block: string
  input: PackInput
  /** The key it is kept under (<block>, <block>#end, <block>#extend). */
  key: string
  text: string
  origin: PackOrigin
  /** A copy: where it was copied from (a pack's id, archive, archive:family:<id>). */
  copiedFrom?: string
  /** Not yet tried on this model by a trial. */
  untested?: true
  link?: string
  note?: string
  changedAt?: string
  changedBy?: string
}

/** A model's rules for one input type. */
export interface ModelRulesInput {
  input: PackInput
  /** The workflow of the pack that makes this input type ('' none: a video model with no first-and-last or continue workflow). */
  workflow: string
  /** Its own texts, in the order of the blocks of its kind. */
  texts: ModelRulesText[]
  /** The blocks a turn of this input type reads that have no text here: such a turn is made with "no rules for this model". */
  missing: string[]
  /** The regression set: the name of a saved trial every proof of a write for this input type includes. */
  regression?: string
}

/** One model (pack) with its rules. */
export interface ModelRules {
  id: string
  name: string
  about: string
  kind: PackKind
  /** The family label it names (descriptive: families are retired as a level of rules). */
  family?: string
  /** Its workflows by role. A picture model: its one picture workflow. */
  workflows: { name: string; role: PackRole }[]
  /** A video model: where the opening of its video prompts comes from. */
  opening?: OpeningSource
  inputs: ModelRulesInput[]
  /** The styles whose turns it makes now: its picture model, or the video model of the standard profile. */
  styles: { id: string; name: string }[]
}

/** A text of the archive: told to no turn since rule isolation, read and copied into a model. */
export interface ArchiveText {
  block: string
  kind: PackKind
  /** 'archive' for the shared text, 'archive:family:<id>' for a family's: what a copy names as its source. */
  from: string
  /** A family's text: the family's id and name. */
  family?: string
  familyName?: string
  text: string
  /** The shared text: rewritten from what the app ships. */
  rewritten?: boolean
  changedAt?: string
}

/** A block of the generator blocks, in words, with whether a turn reads it as a base (its absence is "no rules for this model"). */
export interface GeneratorBlock {
  id: string
  kind: PackKind
  about: string
  base: boolean
}

export interface ModelRulesView {
  models: ModelRules[]
  archive: ArchiveText[]
  blocks: GeneratorBlock[]
}

/** What the owner's own write of a model's text answers (packs:ownerWrite): the text as it is now, and what it says about it. */
export interface OwnerWriteResult {
  model: string
  key: string
  /** Length of the text before ('' had none) and after. */
  before: number
  after: number
  /** Always: the owner's write is not proven by a trial, so the text is marked untested on this model. */
  untested: true
  says: string
}
