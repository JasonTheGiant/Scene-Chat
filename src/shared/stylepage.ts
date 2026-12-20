import type { PackInput, WordingMode } from './packs'
import type { RulesetPart } from './rulesets'
import type { Style } from './styles'
import type { PictureNumbers, VideoProfile } from './types'

/**
 * The shapes the Styles page reads (slice 5 of styles): what each step of a turn in a style is told,
 * level by level (server/stylerules.ts, the call styles:rules), every style with what it is made with
 * (server/stylepage.ts, styles:overview), and what Settings, Images offers for a picture workflow
 * (server/pictures.ts, picture:options). Types only: the server makes them, the page reads them.
 */

/** The steps of a turn that read wording, as a style's rules are looked at. */
export const STYLE_STEPS = ['writer', 'director', 'caption', 'motion_prompt', 'line'] as const
export type StyleStep = (typeof STYLE_STEPS)[number]

/** The levels, by their names in an answer (one token each, so that the audit API hands them over unrated). */
export type LevelName = 'shared' | 'family' | 'pack' | 'style' | 'tags'

/** One text a step is told, with where it comes from. */
export interface LevelText {
  level: LevelName
  /** The block (a rule block) or the ruleset part ("<tags>.<part>"). */
  of: string
  /** The family or the pack it is of, for those levels; for a ruleset part worded for a model, the pack (<id>) or the family (family:<id>). */
  key?: string
  /** In place of what is above it, or after it. */
  mode: WordingMode
  characters: number
  /** It is said: no lower level stands in place of it, and it has words. */
  told: boolean
  /** The block was rewritten from what the app ships. */
  rewritten?: boolean
  /**
   * Rule isolation: a generator block's shared or family text, or a ruleset's general text of a generator
   * part (video, caption), kept as the archive and told to no turn (told is false).
   */
  archive?: true
  /** A pack's text: the input type it is for (main when absent). */
  input?: PackInput
  /** A pack's text that is a copy (origin copied), with where it came from, and not yet tried on this model. */
  copiedFrom?: string
  untested?: true
  text?: string
  // ---- for the Styles page only (styleRules with page)
  /** The family's or the pack's name, for those levels and for a ruleset part worded for one. */
  name?: string
  /** A ruleset's text: the tags of the ruleset and its part. */
  tags?: string[]
  part?: RulesetPart
  /** It is the style's own rule: the part of the ruleset of exactly the style's tag, edited on the Styles page. */
  own?: boolean
  /** A text that is not told although it has words: the one that stands in place of it. */
  replacedBy?: { level: LevelName; of: string; key?: string; name?: string }
  /** How many styles a change of it reaches, of how many there are. */
  reach?: { styles: number; of: number }
  /** Where it is edited: on the Rules page, at a block ("caption.rules", "caption.rules@family:<id>", "caption.rules@<pack>") or at the rulesets of a tag ("tag:<name>"). */
  edit?: { page: 'rules'; at: string }
}

export interface StyleStepRules {
  step: StyleStep
  about: string
  /** Every text of the step, in the order it is said. */
  texts: LevelText[]
  /** The Styles page only: where this style's own rule of the step is written (the part, and for the caption and the motion prompt the family it is worded for). */
  own?: { part: RulesetPart; key?: string; name?: string }
}

export interface StyleRules {
  style: { id: string; name: string; tag?: string }
  /** The tags its turns are looked at with: the tags a chat of the style with no tags of its own carries (the default style: Settings' default chat tags; every style: its own tag), and those the caller named. */
  tags: string[]
  /** Of those, the default chat tags of Settings (the default style's only, rule isolation slice C). */
  fromSettings?: string[]
  picture: { workflow: string; pack?: string; family?: string; packName?: string; familyName?: string }
  video: { workflow: string; pack?: string; family?: string; packName?: string; familyName?: string }
  steps: StyleStepRules[]
  /** The Styles page only: how many styles there are. */
  styles?: number
}

export interface StyleMadeWith {
  /** The picture workflow or the video workflow ('' none set). */
  workflow: string
  pack?: { id: string; name: string }
  family?: { id: string; name: string }
}

export interface StyleOverview {
  style: Style
  /** The style a chat follows when neither it nor its character names one (Settings, Chat; else the default style). */
  appDefault: boolean
  /** Chats made in it from now on: those that name it, and those that follow it (their character's default, or the app's). */
  chats: number
  /** Chats that name it as their own. */
  ownChats: number
  /** Characters whose new chats start in it: those that name it, and those that name none while it is the app's default. */
  cards: number
  /** Characters that name it as their default style. */
  ownCards: number
  picture: StyleMadeWith & { values: PictureNumbers & { workflow: string } }
  video: StyleMadeWith & { values: Pick<VideoProfile, 'workflow' | 'seconds' | 'fps' | 'megapixels' | 'frameStep' | 'negative' | 'endWorkflow' | 'extendWorkflow'> }
  /** What it is made with in one answer: its one picture checkpoint, its video model and the video model of each alternate (its profile, of any checkpoint) with their roles, and per condition the add-ons or same-checkpoint workflows (server/stylemodels.ts). */
  models?: StyleModels
}

/**
 * What a style is made with, in one answer (rule isolation, slice C as corrected; server/stylemodels.ts).
 * A style has one picture checkpoint, its video model (the pack of its main workflow) and a video model
 * per alternate (that alternate's profile, which may be another checkpoint: the style's own). What varies by a
 * ruleset's tags is add-ons, included or left out: a ruleset's LoRAs, or a video workflow of the same pack
 * as the model it stands in for, whose graph holds them. A ruleset's model or workflow of another
 * checkpoint is never swapped in: it is listed with applies false and why.
 */
export interface StyleModels {
  picture: {
    /** The picture workflow ('' none set up). */
    workflow: string
    pack?: string
    /** The checkpoint file every picture of the style loads ('' when the workflow loads its own and names none). */
    model: string
    /** The add-ons on every picture. */
    loras: { name: string; strength: number }[]
    /**
     * The picture model of each alternate that has one of its own in the style (comfy.byAlternate), by its
     * name: it makes every picture of that alternate. sameModel: the checkpoint of the style's other pictures
     * (other add-ons or numbers), so the characters keep their look; otherwise they come out differently.
     */
    alternates?: Record<string, { workflow: string; pack?: string; model: string; loras: { name: string; strength: number }[]; sameModel: boolean }>
  }
  video: {
    /** The main video workflow ('' none set), its pack and its roles. */
    workflow: string
    pack?: string
    /** First-and-last: the workflow of a video that ends on a picture. */
    endWorkflow?: string
    /** Continue: the workflow that makes the parts after the first. */
    extendWorkflow?: string
    /**
     * The video model of each alternate (its profile) that names a workflow of some kind, by the alternate's name:
     * the style's own, of any checkpoint, and it makes every video of that alternate (applies) with its own
     * workflows for an end picture and for continuing. sameModel: of the video model's pack (with other
     * add-ons). notUsed: those of its other workflows that are of another model than its own workflow, which
     * are not used (one video is made by one model).
     */
    alternates?: Record<string, AlternateModel>
  }
  /** The rulesets that can be open for a turn of the style and use something: per set of tags, what it adds or names. */
  byCondition: StyleCondition[]
  /** Everything that is kept but not applied, in words. */
  notApplied: string[]
}

/** The video model of one alternate in a style (StyleModels.video.alternates). */
export interface AlternateModel {
  workflow?: string
  endWorkflow?: string
  extendWorkflow?: string
  pack?: string
  sameModel?: boolean
  applies: boolean
  notUsed?: ('endWorkflow' | 'extendWorkflow')[]
  why?: string
}

export interface StyleCondition {
  tags: string[]
  /** Add-ons for its pictures (those for the style's picture pack under an adopted workflow). */
  loras?: { name: string; strength: number }[]
  /** Whether those add-ons reach the picture: not when the workflow has no slot for them. */
  lorasApply?: boolean
  /**
   * A video workflow for its videos: applied only when it is of the pack of one of the style's video models;
   * of: the profiles whose videos it is for ('standard', alternate names) when that is not every profile
   * with a workflow, absent when it is all of them or none.
   */
  video?: { workflow: string; pack?: string; applies: boolean; of?: string[]; why?: string }
  /** A picture model the ruleset names: never applied (a style has one picture checkpoint). */
  model?: { name: string; applies: false; why: string }
}

/** What is kept in the library and not applied any more since rule isolation slice C, by kind: counts and ids only (styles:notApplied). */
export interface NotAppliedReport {
  /** Picture models of rulesets that differ from the checkpoint of a style the ruleset reaches. */
  pictureModels: { count: number; items: { tags: string; kind: string; styles: string[] }[] }
  /** Video workflows of rulesets of another pack than the video models (main and alternates') of a style they reach. */
  videoWorkflows: { count: number; items: { tags: string; workflow: string; pack?: string; notAppliedIn: string[]; appliedIn: string[] }[] }
  /**
   * Alternates' profiles (Settings' for the default style, a style's own) whose workflow for an end picture or
   * for continuing (slots) is of another pack (pack) than the profile's own workflow (mainPack): not used. The
   * profile's own workflow is that alternate's video model in the style, of any pack, and is never listed here.
   */
  alternateProfiles: { count: number; items: { id: string; alternate: string; slots: string[]; pack?: string; mainPack?: string }[] }
  /** Chats with no tags of their own in a style other than the default one: they no longer carry Settings' default chat tags. */
  chatsWithoutDefaultTags: { count: number; defaultTags: number }
}

export interface StylesOverview {
  styles: StyleOverview[]
  appDefault: string
}

/** The values a page offers a choice of files or names for. */
export type PickedValue = 'model' | 'clip' | 'vae' | 'lora' | 'sampler' | 'scheduler'

/** What Settings, Images offers for a picture workflow. */
export interface PictureOptions {
  /** '' when none is set up: it takes nothing and offers nothing. */
  workflow: string
  /** The placeholders its graph uses: the values it takes. */
  takes: string[]
  /** The choices of its own loader nodes, as ComfyUI's node info gives them. */
  options: Partial<Record<PickedValue, string[]>>
  /** ComfyUI answered. */
  comfy: boolean
  /** The values kept with it: what comes back when it is picked. */
  kept: PictureNumbers
  /** The model its graph loads by itself, when it takes none. */
  model?: string
}
