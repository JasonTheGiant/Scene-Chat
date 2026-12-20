import type { PackBundle, PackFileView, PackImportCheck, PackImportChoices, WordingMode } from './packs'
import type { RuleTag, RulesetPart, RulesetText } from './rulesets'
import type { StyleImage, StylePrivacy, StyleVideo } from './styles'

/**
 * A style as a file to hand on (slice 6 of styles, docs/styles.md): the style, the packs it is made
 * with (each as a pack file makes it, shared/packs.ts PackBundle), and its own rules. Nothing else: not
 * the text models, characters, chats, keys or the settings of the PC it was written on, not the shared
 * wording of the blocks, not the rulesets of other tags, not saved trials. What a reader might look for
 * and not find is said in leftOut.
 */

export const STYLE_FILE_FORMAT = 'scene-chat-style-file'
export const STYLE_FILE_VERSION = 1

/** The style's own rules: its tag as defined where the file comes from, and the ruleset of that tag alone. */
export interface StyleFileRules {
  tag: RuleTag
  ruleset?: {
    about: string
    parts: Partial<Record<RulesetPart, RulesetText>>
    /** The video part as worded for a family (family:<id>) or for one of the packs in the file (by its id in the file). */
    videoFor?: Record<string, RulesetText>
    /** The caption part, likewise. */
    captionFor?: Record<string, RulesetText>
  }
  /** Which pack ids the keys above name: the file's picture pack and its video pack (builtIn: from before picture workflows were all adopted; not read). */
  keys?: { picture?: string; video?: string; builtIn?: string }
}

export interface StyleBundle {
  format: typeof STYLE_FILE_FORMAT
  version: number
  exportedAt: string
  /** The style as it was: its picture and video values (image.workflow '' names no picture workflow). */
  style: { id: string; name: string; about: string; tag?: string; image?: StyleImage; video?: StyleVideo; privacy?: StylePrivacy }
  /** Written from the default style: its values are what Settings had there. */
  fromDefault?: true
  /** The picture pack of the style's picture workflow, when it names an adopted one. */
  picture?: PackBundle
  /** The pack of the style's video workflow. */
  video?: PackBundle
  rules?: StyleFileRules
  /** What is not in the file and a reader might look for, in words. */
  leftOut: string[]
}

/** What to do where a style file meets something here. Nothing is decided for the reader. */
export interface StyleImportChoices {
  /** A style of the same name is here: bring the file's in under a free name, or beside it under the same name. */
  name?: 'rename' | 'same'
  /** The style's tag is here with other content: give the style a tag of its own under a free name with the file's rules under it, or bring the style in without its own rules. */
  tag?: 'own' | 'skip'
  /** For the picture pack, as for a pack file. */
  picture?: PackImportChoices
  /** For the video pack, as for a pack file. */
  video?: PackImportChoices
}

/** What a style file would do on this PC, before anything is written. */
export interface StyleImportCheck {
  style: { id: string; name: string; about: string; fromDefault?: true; becomes: { id: string; name: string }; sameId?: string; sameName?: string }
  /** What its pictures and videos are made with, in words. */
  madeWith: { picture: string; video: string }
  tag?: { name: string; state: 'new' | 'same' | 'differs'; becomes?: string; rulesetsHere?: string[][] }
  /** Its own rules: each text with its part, the family or pack it is worded for, its length and how it is said. */
  rules: { part: RulesetPart; key?: string; characters: number; mode: WordingMode }[]
  picture?: PackImportCheck
  video?: PackImportCheck
  /** The model files of its packs with what this PC has of each. */
  files: (PackFileView & { pack: string })[]
  conflicts: string[]
  problems: string[]
  notes: string[]
  leftOut: string[]
}

/** A style file in the folder of style files. */
export interface StyleFileEntry {
  file: string
  /** The style in it, when it reads as one. */
  style?: { id: string; name: string }
  exportedAt?: string
  bytes: number
}
