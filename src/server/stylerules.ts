import { familyOfKey, PACK_INPUTS, packKindOfBlock, textKey, type ModelPack } from '../shared/packs'
import { isConditional, knownTags, openRulesets, stackOf, tagNamed, tagText, type RulesetPart } from '../shared/rulesets'
import { DEFAULT_STYLE, type Style } from '../shared/styles'
import { STYLE_STEPS, type LevelName, type LevelText, type StyleRules, type StyleStep, type StyleStepRules } from '../shared/stylepage'
import * as packs from './packs'
import * as rules from './rules'
import * as rulesets from './rulesets'
import { getSettings } from './store'
import * as styles from './styles'
import { withStyle } from './stylescope'
import * as videos from './video'

/**
 * What each step of a turn in a style is told, level by level (slice 3 of styles, docs/styles.md and
 * docs/architecture.md "The levels of a style's rules"): the wording every style shares (the rule
 * blocks as they stand), one model's (for the generator blocks: the caption blocks and the director's
 * picture sheet for the style's picture pack, the video blocks and the director's video sheet for its
 * video pack), and the style's own rulesets (the open rulesets that have the style's tag), beside the
 * rulesets of the moment's tags a caller names. Since rule isolation (docs/rule-isolation.md) a
 * generator block's shared and family texts and a ruleset's general text of a generator part are
 * listed as the archive (archive, told false): only the pack's own text is told. Nothing is written;
 * it is read as a turn in the style would read it.
 */

export { STYLE_STEPS }
export type { StyleStep, LevelName, LevelText, StyleStepRules, StyleRules }

/** The rule blocks each step is told (rules.ts), in the order its instructions have them. */
const STEP_BLOCKS: Record<StyleStep, string[]> = {
  writer: ['writer.video'],
  director: ['director.extra', 'director.picture', 'director.video'],
  caption: ['caption.rules', 'caption.extra', 'caption.standard', 'caption.alternate'],
  motion_prompt: ['video.rules', 'video.default'],
  line: ['video.line']
}

/** The ruleset part each step is told after its blocks. */
const STEP_PART: Record<StyleStep, RulesetPart> = { writer: 'writer', director: 'director', caption: 'caption', motion_prompt: 'video', line: 'line' }

/** What each step is, in words. */
const STEP_ABOUT: Record<StyleStep, string> = {
  writer: 'the story writer: the reply',
  director: 'the director: the scene, the picture it stages and its shot brief',
  caption: 'the caption writer: the picture caption (the director writes it itself when no caption model is set)',
  motion_prompt: 'the writer of the motion prompt of a video',
  line: 'the pick of the line said in a video'
}

export const stepOf = (raw: unknown): StyleStep | undefined => {
  const s = String(raw ?? '').trim().toLowerCase()
  if (s === 'reply') return 'writer'
  if (s === 'direction') return 'director'
  if (s === 'motion' || s === 'video') return 'motion_prompt'
  return STYLE_STEPS.find((x) => x === s)
}

export const LEVEL_ABOUT: Record<LevelName, string> = {
  shared: 'every style: the rule block as it stands (rules_write)',
  family: 'a family of models: its archived text of a block worded for a model (rule isolation: told to no turn; rules_archive reads it, pack_copy copies it)',
  pack: "one model: its pack's own text of such a block for one input type, all the model is told of it (pack_write with its trial, pack_copy)",
  style: "the style's own: a ruleset that has the style's tag (ruleset_write)",
  tags: "the moment's tags: a ruleset of other tags open for the turn (ruleset_write)"
}

const levelName: Record<'shared' | 'family' | 'pack', LevelName> = { shared: 'shared', family: 'family', pack: 'pack' }

/**
 * The texts of the rule blocks of a step, level by level, for the packs that make what the step words
 * (a picture block for the picture pack, a video block for the video pack). A generator block's archived
 * levels are listed with told false; its pack's own text (main input type) is the one told.
 */
function blockTexts(step: StyleStep, picture: ModelPack | undefined, video: ModelPack | undefined, withText: boolean, page = false): LevelText[] {
  const out: LevelText[] = []
  // the Styles page (rule isolation, slice D): the motion prompt's two templates as well, which the app puts the prompt together with
  const ids = page && step === 'motion_prompt' ? [...STEP_BLOCKS[step], ...PAGE_MOTION_BLOCKS] : STEP_BLOCKS[step]
  for (const id of ids) {
    const block = rules.listRules().find((b) => b.id === id)
    if (!block) continue
    const kind = packKindOfBlock(id)
    const pack = kind === 'picture' ? picture : kind === 'video' ? video : undefined
    const parts = rules.wordingParts(id, pack?.id)
    const levels = rules.wordingLevels(id, pack?.id)
    parts.forEach((p, i) => {
      const own = p.level === 'pack' && !p.trial ? pack?.wording[id] : undefined
      out.push({
        level: levelName[p.level],
        of: id,
        ...(p.key ? { key: p.key } : {}),
        mode: p.mode,
        characters: p.text.trim().length,
        told: levels[i].told,
        ...(p.level === 'shared' && block.overridden ? { rewritten: true } : {}),
        ...(p.archive ? { archive: true as const } : {}),
        ...(p.input ? { input: p.input } : {}),
        ...(own?.copiedFrom ? { copiedFrom: own.copiedFrom } : {}),
        ...(own?.untested ? { untested: true as const } : {}),
        ...(withText ? { text: p.text } : {})
      })
    })
    // the Styles page: the video model's own texts for its other input types (first-and-last, continue), each told to a workflow of that role
    if (page && step === 'motion_prompt' && pack && kind === 'video')
      for (const input of PACK_INPUTS.video.filter((i) => i !== 'main')) {
        const parts2 = rules.wordingParts(id, pack.id, input)
        const levels2 = rules.wordingLevels(id, pack.id, input)
        parts2.forEach((p, i) => {
          if (p.level !== 'pack') return
          const own = p.trial ? undefined : pack.wording[textKey(id, input)]
          out.push({
            level: 'pack',
            of: id,
            ...(p.key ? { key: p.key } : {}),
            mode: p.mode,
            characters: p.text.trim().length,
            told: levels2[i].told,
            input,
            ...(own?.copiedFrom ? { copiedFrom: own.copiedFrom } : {}),
            ...(own?.untested ? { untested: true as const } : {}),
            ...(withText ? { text: p.text } : {})
          })
        })
      }
  }
  return out
}

/** The blocks the Styles page shows for the motion prompt beside those the lab's reading has: the templates of the opening and of the line. */
const PAGE_MOTION_BLOCKS = ['video.opening', 'video.dialogue']

/** The ruleset texts of a step: every ruleset open for the tags, the style's own and the moment's; of a generator part the text worded for the pack, and a general one as the archive (told false). */
function rulesetTexts(step: StyleStep, tags: string[], styleTag: string | undefined, pack: ModelPack | undefined, withText: boolean, page = false): LevelText[] {
  const part = STEP_PART[step]
  const lib = rulesets.library()
  // the director part goes by what the chat is: the always-on tags
  const open = part === 'director' ? tags.filter((n) => !isConditional(tagNamed(lib, n))) : tags
  const generator = part === 'video' || part === 'caption'
  const modelKey = generator ? pack?.id : undefined
  const told = stackOf(lib, open, part, '', modelKey)
  const out: LevelText[] = []
  for (const r of openRulesets(lib, open)) {
    const byModel = part === 'video' ? r.videoFor : part === 'caption' ? r.captionFor : undefined
    const own = modelKey ? byModel?.[modelKey] : undefined
    const t = own ?? r.parts[part]
    if (!t?.text.trim()) continue
    // a generator part's general text (rule isolation): the archive, told to no model
    const archived = generator && !own
    out.push({
      level: styleTag && r.tags.includes(styleTag) ? 'style' : 'tags',
      of: `${tagText(r.tags)}.${part}`,
      ...(own ? { key: modelKey } : {}),
      mode: t.replace ? 'in place' : 'after',
      characters: t.text.trim().length,
      told: !archived && told.from.some((f) => f.join('+') === r.tags.join('+')),
      ...(archived ? { archive: true as const } : {}),
      ...(withText ? { text: t.text } : {}),
      ...(page ? { tags: [...r.tags], part, ...(styleTag && r.tags.length === 1 && r.tags[0] === styleTag ? { own: true } : {}) } : {})
    })
  }
  return out
}

/** What each style is made with, for how far a change reaches: its tag, and the pack and family of its pictures and of its videos. */
interface StyleModels {
  id: string
  tag?: string
  picture?: string
  pictureFamily?: string
  video?: string
  videoFamily?: string
}
async function modelsOfStyles(): Promise<StyleModels[]> {
  const out: StyleModels[] = []
  for (const s of styles.list()) {
    const settings = await withStyle(s, () => getSettings())
    const picture = packs.ofPicture(settings)
    const video = packs.ofWorkflow(videos.profileOf(videos.cleanVideoSettings(settings.video), 'standard').workflow)
    out.push({ id: s.id, ...(s.tag ? { tag: s.tag } : {}), ...(picture ? { picture: picture.id, pictureFamily: packs.familyOf(picture.id)?.id } : {}), ...(video ? { video: video.id, videoFamily: packs.familyOf(video.id)?.id } : {}) })
  }
  return out
}

const familyName = (id: string | undefined): string | undefined => (id ? (packs.families().find((f) => f.id === id)?.name ?? id) : undefined)
const packName = (id: string | undefined): string | undefined => (id ? (packs.library().find((p) => p.id === id)?.name ?? id) : undefined)
const nameOfKey = (key: string | undefined): string | undefined => (key ? (familyOfKey(key) ? familyName(familyOfKey(key)) : packName(key)) : undefined)

/**
 * The Styles page's reading of a step's texts (slice 5 of styles): beside what the lab reads, each text's
 * family or pack by name, what stands in place of a text that is not told, how many styles a change of it
 * reaches, and where it is edited. Nothing here changes what is told.
 */
function forPage(step: StyleStep, texts: LevelText[], all: StyleModels[]): LevelText[] {
  const stepKind = step === 'caption' ? 'picture' : step === 'motion_prompt' ? 'video' : undefined
  const styleTags = new Set(all.map((m) => m.tag).filter((t): t is string => !!t))
  const reachOf = (t: LevelText): number => {
    // the kind of model a text is for: its block's (the director's two sheets), else the step's
    const kind = (t.level === 'shared' || t.level === 'family' || t.level === 'pack' ? packKindOfBlock(t.of) : undefined) ?? stepKind
    const packOf = (m: StyleModels): string | undefined => (kind === 'picture' ? m.picture : kind === 'video' ? m.video : undefined)
    const famOf = (m: StyleModels): string | undefined => (kind === 'picture' ? m.pictureFamily : kind === 'video' ? m.videoFamily : undefined)
    // a text worded for a family or a pack is told to the styles whose model is of it
    const byKey = (m: StyleModels): boolean => !t.key || (familyOfKey(t.key) ? famOf(m) === familyOfKey(t.key) : packOf(m) === t.key)
    // an archived text (rule isolation) is told to no style
    if (t.archive) return 0
    if (t.level === 'shared' || t.level === 'family' || t.level === 'pack') return all.filter(byKey).length
    // a ruleset of a style's tag is told to that style only; one of other tags to any style whose chat has them
    const ofStyles = (t.tags ?? []).filter((x) => styleTags.has(x))
    return all.filter((m) => (!ofStyles.length || (!!m.tag && ofStyles.includes(m.tag) && ofStyles.length === 1)) && byKey(m)).length
  }
  const out = texts.map((t) => ({
    ...t,
    ...(t.key ? { name: nameOfKey(t.key) } : {}),
    reach: { styles: reachOf(t), of: all.length },
    edit: { page: 'rules' as const, at: t.level === 'shared' ? t.of : t.level === 'family' || t.level === 'pack' ? `${t.of}${t.input ? `#${t.input}` : ''}@${t.key}` : `tag:${(t.tags ?? [])[0] ?? ''}` }
  }))
  // a block's levels: a text not told (with words) is stood in for by the last level said in place of what is above it
  const blocks = [...new Set(out.filter((t) => t.level === 'shared' || t.level === 'family' || t.level === 'pack').map((t) => t.of))]
  for (const of of blocks) {
    const group = out.filter((t) => t.of === of && (t.level === 'shared' || t.level === 'family' || t.level === 'pack'))
    const last = group.reduce((at, t, i) => (t.level === 'shared' || t.mode === 'in place' ? i : at), 0)
    group.forEach((t, i) => {
      // an archived level is not stood in for: it is told to no turn whatever the levels below hold
      if (!t.told && t.characters && i < last && !t.archive) t.replacedBy = { level: group[last].level, of: group[last].of, ...(group[last].key ? { key: group[last].key, name: group[last].name } : {}) }
    })
  }
  // the rulesets' texts: one not told is stood in for by the first one after it that is said in place of what is before it
  const sets = out.filter((t) => t.level === 'style' || t.level === 'tags')
  // the motion prompt's writer is given the video.default block as the base of the rulesets' video part (prompts.ts videoKindBlock):
  // a ruleset said in place of what is before it displaces the block, every level of it
  const displaces = step === 'motion_prompt' ? sets.find((x) => x.told && x.mode === 'in place') : undefined
  if (displaces)
    for (const t of out)
      if (t.of === 'video.default' && t.told) {
        t.told = false
        t.replacedBy = { level: displaces.level, of: displaces.of, ...(displaces.key ? { key: displaces.key, name: displaces.name } : {}) }
      }
  sets.forEach((t, i) => {
    if (t.told || !t.characters || t.archive) return
    const by = sets.slice(i + 1).find((x) => x.told && x.mode === 'in place')
    if (by) t.replacedBy = { level: by.level, of: by.of, ...(by.key ? { key: by.key, name: by.name } : {}) }
  })
  return out
}

/**
 * The rules of a style, step by step and level by level. step: one step only. tags: tags of a moment
 * (conditional ones, a kind of shot, other always-on ones) to look at the style's turns with, beside
 * the style's own tag. texts: the texts themselves, beside their lengths.
 */
export async function styleRules(rawStyle: unknown, o: { step?: unknown; tags?: unknown; texts?: boolean; page?: boolean } = {}): Promise<StyleRules> {
  const style: Style = styles.need(rawStyle === undefined || rawStyle === null || rawStyle === '' ? DEFAULT_STYLE : rawStyle)
  const step = o.step === undefined || o.step === null || o.step === '' ? undefined : stepOf(o.step)
  if (o.step !== undefined && o.step !== null && o.step !== '' && !step) throw new Error(`"${String(o.step)}" is not a step. The steps: ${STYLE_STEPS.join(', ')}.`)
  const lib = rulesets.library()
  const asked = Array.isArray(o.tags) ? o.tags.map((t) => String(t)) : typeof o.tags === 'string' ? [o.tags] : []
  const unknown = asked.filter((t) => !tagNamed(lib, t.trim().toLowerCase()))
  if (unknown.length) throw new Error(`No tag ${unknown.map((t) => `"${t}"`).join(', ')} in the ruleset library. rulesets lists the tags.`)
  // the settings as a turn in this style has them: the style's picture and video values laid over Settings
  const settings = await withStyle(style, () => getSettings())
  // every tag a turn of the style carries (rule isolation, slice C): those of a chat with no tags of its own, as pipeline.chatTagsOf gives
  // them (the default style: Settings' default chat tags; every style: its own tag, and no tag of another style), and the moment's
  const carried = knownTags(lib, styles.tagsInStyle(styles.ownOrDefaultTags(undefined, style, settings), style))
  const tags = knownTags(lib, [...carried, ...asked.map((t) => t.trim().toLowerCase())])
  const fromSettings = knownTags(lib, settings.chatTags ?? []).filter((t) => carried.includes(t) && t !== style.tag)
  const picture = packs.ofPicture(settings)
  const workflow = videos.profileOf(videos.cleanVideoSettings(settings.video), 'standard').workflow
  const video = packs.ofWorkflow(workflow)
  const withText = !!o.texts
  const page = !!o.page
  const all = page ? await modelsOfStyles() : []
  const steps = (step ? [step] : [...STYLE_STEPS]).map((s) => {
    const pack = s === 'caption' ? picture : s === 'motion_prompt' ? video : undefined
    const texts = [...blockTexts(s, picture, video, withText, page), ...rulesetTexts(s, tags, style.tag, pack, withText, page)]
    if (!page) {
      // the motion prompt: a ruleset's video part said in place of what is before it stands in place of the video.default block
      // too (prompts.ts), so no level of that block is told (the page's reading says the same, with what stands in its place)
      if (s === 'motion_prompt' && texts.some((t) => (t.level === 'style' || t.level === 'tags') && t.told && t.mode === 'in place')) for (const t of texts) if (t.of === 'video.default') t.told = false
      return { step: s, about: STEP_ABOUT[s], texts }
    }
    // where the style's own rule of this step is written: for a step worded for a model, the version for the pack in use (rule isolation)
    const ownPack = pack && (s === 'caption' || s === 'motion_prompt') ? pack : undefined
    return { step: s, about: STEP_ABOUT[s], texts: forPage(s, texts, all), own: { part: STEP_PART[s], ...(ownPack ? { key: ownPack.id, name: ownPack.name } : {}) } }
  })
  const fam = (p: ModelPack | undefined): { family?: string } => (p && packs.familyOf(p.id) ? { family: packs.familyOf(p.id)!.id } : {})
  const names = (p: ModelPack | undefined): { packName?: string; familyName?: string } =>
    page && p ? { packName: p.name, ...(packs.familyOf(p.id) ? { familyName: familyName(packs.familyOf(p.id)!.id) } : {}) } : {}
  return {
    style: { id: style.id, name: style.name, ...(style.tag ? { tag: style.tag } : {}) },
    tags,
    ...(fromSettings.length ? { fromSettings } : {}),
    picture: { workflow: settings.comfy.workflow || '(none set up)', ...(picture ? { pack: picture.id } : {}), ...fam(picture), ...names(picture) },
    video: { workflow: workflow || '(none set)', ...(video ? { pack: video.id } : {}), ...fam(video), ...names(video) },
    steps,
    ...(page ? { styles: all.length } : {})
  }
}
