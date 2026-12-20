import { basename } from 'node:path'
import { FAMILY_PREFIX, PACK_FILE_FORMAT, PACK_FORMAT, layerKey, modeOf, packKindOfBlock, packWorkflows, type ModelPack, type PackBundle, type PackImportCheck } from '../shared/packs'
import { PRESET_FORMAT } from '../shared/presets'
import { MAX_RULESET_TEXT, RULESET_PARTS, isBuiltIn, isFact, rulesetOf, tagName, tagNamed, type RuleTag, type RulesetPart, type RulesetText } from '../shared/rulesets'
import { STYLE_FILE_FORMAT, STYLE_FILE_VERSION, type StyleBundle, type StyleFileEntry, type StyleFileRules, type StyleImportCheck, type StyleImportChoices } from '../shared/stylefile'
import { DEFAULT_STYLE, MAX_STYLES, STYLE_IMAGE_KEYS, cleanStyleImage, cleanStyleVideo, styleId, stylePrivacy, type Style, type StyleImage, type StyleVideo } from '../shared/styles'
import type { Settings } from '../shared/types'
import * as packfile from './packfile'
import * as packs from './packs'
import { isPictureWorkflow } from './picturerecords'
import * as presets from './presets'
import * as rulesets from './rulesets'
import { DEFAULT_SETTINGS, savedSettings } from './store'
import * as store from './stylefilestore'
import * as styles from './styles'
import { laidOver } from './stylescope'
import * as videos from './video'

/**
 * A style as a file to hand on, and a style made of a model preset (slice 6 of styles; docs/styles.md
 * says what was settled, shared/stylefile.ts what a file holds).
 *
 * A file holds the style (its name, sentence and the values it lays over Settings), the pack of its
 * picture workflow and the pack of its video workflow (each as a pack file makes it, packfile.ts:
 * workflows, kept values, wording, family, the model files), and its own rules: the tag it carries as
 * defined here and the ruleset of that tag alone. A file of the default style carries what Settings
 * has. What a reader might look for and not find is said in the file.
 *
 * A file that comes in is checked whole before anything is written, and what it meets here is said
 * and left to the reader, as for a pack file: a style of the same name, the style's tag defined
 * otherwise here, and everything a pack file meets (a pack, a workflow, a family). The style always
 * comes in under an id that is free here; a tag here with other content is never merged: the style
 * gets a tag of its own under a free name with the file's rules under it. The writes go through the
 * functions that make each thing (packfile.importBundle, rulesets, styles.put), with their change
 * logs; a step that fails takes the steps before it back, and what could not be taken back is named.
 * Model files are never fetched here: the check says which are missing and where they come from, and
 * each pack's own fetch gets them.
 */

const videoCheck = (): { clean: typeof videos.cleanVideoSettings; base: Settings['video'] } => ({ clean: videos.cleanVideoSettings, base: videos.cleanVideoSettings(DEFAULT_SETTINGS.video) })

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.keys(x as Record<string, unknown>)
          .sort()
          .reduce<Record<string, unknown>>((o, k) => ((o[k] = (x as Record<string, unknown>)[k]), o), {})
      : x
  )

const asSettings = (workflow: string): Pick<Settings, 'comfy'> => ({ comfy: { workflow } }) as unknown as Pick<Settings, 'comfy'>

/** The workflows a style's video values name. */
const videoNames = (v: StyleVideo | undefined): string[] =>
  [...new Set([v?.workflow, v?.endWorkflow, v?.extendWorkflow, ...Object.values(v?.byAlternate ?? {}).flatMap((p) => [p.workflow, p.endWorkflow, p.extendWorkflow])].filter((n): n is string => !!n))]

/** A style's video values with its workflows under the names they have here. */
function videoRenamed(v: StyleVideo | undefined, names: Record<string, string>): StyleVideo | undefined {
  if (!v || !Object.keys(names).length) return v
  const to = (n: string | undefined): string | undefined => (n ? (names[n] ?? n) : n)
  const profile = <T extends { workflow?: string; endWorkflow?: string; extendWorkflow?: string }>(p: T): T => ({
    ...p,
    ...(p.workflow !== undefined ? { workflow: to(p.workflow) } : {}),
    ...(p.endWorkflow !== undefined ? { endWorkflow: to(p.endWorkflow) } : {}),
    ...(p.extendWorkflow !== undefined ? { extendWorkflow: to(p.extendWorkflow) } : {})
  })
  return { ...profile(v), ...(v.byAlternate ? { byAlternate: Object.fromEntries(Object.entries(v.byAlternate).map(([name, p]) => [name, profile(p)])) } : {}) }
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

// ---------- out ----------

/** The texts of a pack file's rulesets that are not of the style's tag alone: they stay out of a style's file. */
function takeTexts(bundle: PackBundle, tag: string | undefined): number {
  const n = (bundle.rulesets?.texts ?? []).filter((t) => !(tag && t.tags.length === 1 && t.tags[0] === tag)).length
  delete bundle.rulesets
  return n
}

/** The style as a file: what it is made with, its packs as pack files make them, and its own rules. */
export async function exportStyle(raw: unknown, by: string, tell?: (text: string, fraction: number) => void): Promise<StyleBundle> {
  const s = styles.need(raw)
  const saved = await savedSettings()
  const fromDefault = s.id === DEFAULT_STYLE
  const leftOut: string[] = []
  // the default style is made with what Settings has: those values are its own in a file
  const image: StyleImage | undefined = fromDefault
    ? cleanStyleImage(Object.fromEntries(STYLE_IMAGE_KEYS.map((k) => [k, k === 'workflow' ? (saved.comfy.workflow ?? '') : (saved.comfy as unknown as Record<string, unknown>)[k]])))
    : s.image
  const video: StyleVideo | undefined = fromDefault ? cleanStyleVideo(saved.video, videoCheck().clean, videoCheck().base) : s.video
  const keys: NonNullable<StyleFileRules['keys']> = {}
  let otherTexts = 0

  // ----- the picture pack
  let picture: PackBundle | undefined
  const pictureWorkflow = image?.workflow
  if (image?.referenceWorkflow)
    leftOut.push(`The style's reference workflow (${image.referenceWorkflow}) is named, not carried: on the PC the file is read on, a picture is built on a reference picture only when a picture workflow of that name is adopted there.`)
  if (pictureWorkflow === undefined)
    leftOut.push("The style names no picture workflow: on the PC the file is read on, its pictures are made with the picture workflow that PC's Settings name, with its values there and the style's laid over them.")
  else if (!pictureWorkflow) {
    leftOut.push("The style has no picture workflow set up: on the PC the file is read on, its pictures are made with the picture workflow that PC's Settings name, with its values there and the style's laid over them.")
  } else {
    let pack = packs.ofPicture(asSettings(pictureWorkflow))
    if (!pack) {
      packs.ensurePictures(by)
      pack = packs.ofPicture(asSettings(pictureWorkflow))
    }
    if (!pack) throw new Error(`The style names the picture workflow "${pictureWorkflow}", which is not adopted here: a file of the style would make no pictures anywhere. Pick another picture workflow for it, or adopt that one again. Nothing was written.`)
    picture = await packfile.exportBundle(pack.id, by, tell)
    keys.picture = pack.id
    otherTexts += takeTexts(picture, s.tag)
  }

  // ----- the video pack
  let videoPack: PackBundle | undefined
  const videoWorkflow = video?.workflow
  if (!videoWorkflow)
    leftOut.push(
      videoWorkflow === undefined
        ? "The style names no video workflow: on the PC the file is read on, its videos are made with the video workflow that PC's Settings name, with the style's values laid over them."
        : 'The style names no video workflow.'
    )
  else {
    // a workflow in use has a pack (packs.ensure, as for Settings): the style's are made one when they have none
    await packs.ensure(laidOver(saved, { image: undefined, video }), rulesets.library(), by).catch(() => undefined)
    const pack = packs.ofWorkflow(videoWorkflow)
    if (!pack) throw new Error(`The style names the video workflow "${videoWorkflow}", which is in no model pack here and could not be put in one (it is not adopted, or it does not start a video): a file of the style would make no videos anywhere. Nothing was written.`)
    videoPack = await packfile.exportBundle(pack.id, by, tell)
    keys.video = pack.id
    otherTexts += takeTexts(videoPack, s.tag)
    const outside = videoNames(video).filter((n) => !packWorkflows(pack).includes(n))
    if (outside.length)
      leftOut.push(
        `The style also names ${outside.map((n) => `the video workflow ${n}`).join(', ')}, which ${outside.length === 1 ? 'is' : 'are'} not in its video pack (${pack.id}) and so not in the file: on the PC it is read on, the workflow of that name is used when there is one.`
      )
  }
  if (otherTexts)
    leftOut.push(`${plural(otherTexts, 'text of a ruleset', 'texts of rulesets')} of other tags worded for the style's packs ${otherTexts === 1 ? 'is' : 'are'} not in the file: a style's file carries its own rules and no other ruleset.`)

  // ----- its own rules: its tag and the ruleset of that tag alone
  const lib = rulesets.library()
  const tag = s.tag ? tagNamed(lib, s.tag) : undefined
  let rules: StyleFileRules | undefined
  if (tag) {
    const r = rulesetOf(lib, [tag.name])
    // a text worded for a family goes as it is; one for a pack only when that pack is in the file
    const ours = new Set([keys.picture, keys.video].filter((k): k is string => !!k))
    let dropped = 0
    const keep = (m: Record<string, RulesetText> | undefined): Record<string, RulesetText> | undefined => {
      if (!m) return undefined
      const out: Record<string, RulesetText> = {}
      for (const [k, v] of Object.entries(m))
        if (k.startsWith(FAMILY_PREFIX) || ours.has(k)) out[k] = { ...v }
        else dropped++
      return Object.keys(out).length ? out : undefined
    }
    const videoFor = keep(r?.videoFor)
    const captionFor = keep(r?.captionFor)
    rules = {
      tag: { ...tag },
      ...(r ? { ruleset: { about: r.about, parts: structuredClone(r.parts), ...(videoFor ? { videoFor } : {}), ...(captionFor ? { captionFor } : {}) } } : {}),
      ...(Object.keys(keys).length ? { keys } : {})
    }
    if (dropped) leftOut.push(`${plural(dropped, 'text', 'texts')} of the style's own rules worded for a pack that is not in the file ${dropped === 1 ? 'is' : 'are'} left out (a pack's id means nothing on another PC unless the pack goes with it).`)
    if (r?.uses) leftOut.push("What the ruleset of the style's tag uses (a picture model, add-ons, a video workflow) is not in the file: what a style is made with is its picture and video values.")
    const others = lib.rulesets.filter((x) => x.tags.includes(tag.name) && x.tags.length > 1)
    if (others.length) leftOut.push(`${plural(others.length, 'ruleset', 'rulesets')} of the style's tag with other tags (${others.map((x) => `{${x.tags.join(', ')}}`).join(', ')}) ${others.length === 1 ? 'is' : 'are'} not in the file: a style's file carries the ruleset of its tag alone.`)
  } else leftOut.push('The style has no tag of its own, so it has no own rules to carry.')
  leftOut.push(
    "The shared wording of the blocks (the app's own, and any rewritten on this PC) is not in the file: on the PC it is read on, the wording there stands.",
    "The writer's and the director's models, keys, characters, chats, this PC's settings and the lab's saved trials are not in a style's file."
  )
  if (fromDefault)
    leftOut.push(
      pictureWorkflow === ''
        ? "This is the default style: the file carries the picture and video values Settings has. It names no picture workflow: read on another PC, the style lays its values over that PC's picture settings and does not change which picture workflow they name."
        : 'This is the default style: the file carries the picture and video values Settings has.'
    )

  return {
    format: STYLE_FILE_FORMAT,
    version: STYLE_FILE_VERSION,
    exportedAt: new Date().toISOString(),
    style: { id: s.id, name: s.name, about: s.about, ...(s.tag ? { tag: s.tag } : {}), ...(image ? { image } : {}), ...(video ? { video } : {}), ...(s.privacy ? { privacy: s.privacy } : {}) },
    ...(fromDefault ? { fromDefault: true as const } : {}),
    ...(picture ? { picture } : {}),
    ...(videoPack ? { video: videoPack } : {}),
    ...(rules ? { rules } : {}),
    leftOut
  }
}

/** Writes the style's file into the folder of style files (stylefilestore.ts), and says its name and where it is. */
export async function writeStyleFile(raw: unknown, by: string, tell?: (text: string, fraction: number) => void): Promise<{ file: string; path: string; bundle: StyleBundle }> {
  const bundle = await exportStyle(raw, by, tell)
  const path = await store.write(`${bundle.style.id}.style.json`, bundle)
  return { file: basename(path), path, bundle }
}

/** The style files in the folder, with the style each holds. */
export const listFiles = (): Promise<StyleFileEntry[]> => store.list()

// ---------- in ----------

const record = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)
const line = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

function cleanTexts(v: unknown, keys: boolean): Record<string, RulesetText> | undefined {
  const o = record(v)
  if (!o) return undefined
  const out: Record<string, RulesetText> = {}
  for (const [k, x] of Object.entries(o)) {
    const key = keys ? layerKey(k) : k
    const t = record(x)
    const body = typeof t?.text === 'string' ? t.text.replace(/\r\n/g, '\n').trim() : ''
    if (key && body) out[key] = { text: body, ...(t?.replace === true ? { replace: true } : {}) }
  }
  return Object.keys(out).length ? out : undefined
}

/** A style file as it was given: nothing in it is taken on trust, and what is not a style file is refused in words. */
function incoming(raw: unknown): StyleBundle & { pictureRaw?: unknown; videoRaw?: unknown } {
  let data: unknown = raw
  if (typeof raw === 'string') {
    if (raw.length > 30_000_000) throw new Error('That is not a style file: it is far larger than one can be.')
    try {
      data = JSON.parse(raw)
    } catch {
      throw new Error('That is not a style file: it could not be read as JSON.')
    }
  }
  const o = record(data) ?? {}
  if (o.format === PACK_FILE_FORMAT || o.format === PACK_FORMAT) throw new Error('That is a pack file, not a style file: a pack file is brought in as a pack (pack_import_check, pack_import).')
  if (o.format === PRESET_FORMAT) throw new Error('That is a model preset, not a style file: a preset is brought in under Models, and a style can be made of it there (Make a style of it, style_from_preset).')
  if (o.format !== STYLE_FILE_FORMAT) throw new Error(`That is not a style file (its format is ${JSON.stringify(o.format ?? null)}, a style file says "${STYLE_FILE_FORMAT}").`)
  if (typeof o.version === 'number' && o.version > STYLE_FILE_VERSION)
    throw new Error(`The style file was written by a newer version of the app (file version ${o.version}; this app reads up to ${STYLE_FILE_VERSION}). Update the app first.`)
  const s = record(o.style)
  const id = styleId(s?.id) || styleId(s?.name)
  if (!s || !id) throw new Error('The style in the file could not be read: it has no id or name.')
  const fromDefault = o.fromDefault === true
  const image = cleanStyleImage(s.image)
  // a file of the default style that names no picture workflow lays nothing over the reader's picture settings but its values
  if (fromDefault && image?.workflow === '') delete image.workflow
  const video = cleanStyleVideo(s.video, videoCheck().clean, videoCheck().base)
  let rules: StyleFileRules | undefined
  const r = record(o.rules)
  const t = record(r?.tag)
  if (r && t) {
    const tag: RuleTag = { name: tagName(t.name), about: typeof t.about === 'string' ? t.about.replace(/\s+/g, ' ').trim().slice(0, 400) : '' }
    if (typeof t.when === 'string' && t.when.trim()) tag.when = t.when.trim().slice(0, 400)
    if (t.shot) tag.shot = t.shot as RuleTag['shot']
    const rs = record(r.ruleset)
    const parts: Partial<Record<RulesetPart, RulesetText>> = {}
    for (const [k, v] of Object.entries(cleanTexts(rs?.parts, false) ?? {})) if ((RULESET_PARTS as readonly string[]).includes(k)) parts[k as RulesetPart] = v
    const videoFor = cleanTexts(rs?.videoFor, true)
    const captionFor = cleanTexts(rs?.captionFor, true)
    const k = record(r.keys)
    const keys = Object.fromEntries((['picture', 'video'] as const).filter((x) => typeof k?.[x] === 'string' && k[x]).map((x) => [x, String(k![x])]))
    rules = {
      tag,
      ...(rs ? { ruleset: { about: line(rs.about, 400), parts, ...(videoFor ? { videoFor } : {}), ...(captionFor ? { captionFor } : {}) } } : {}),
      ...(Object.keys(keys).length ? { keys } : {})
    }
  }
  return {
    format: STYLE_FILE_FORMAT,
    version: typeof o.version === 'number' ? o.version : STYLE_FILE_VERSION,
    exportedAt: line(o.exportedAt, 40),
    style: { id, name: line(s.name, 80) || id, about: line(s.about, 400), ...(image ? { image } : {}), ...(video ? { video } : {}), ...(stylePrivacy(s.privacy) ? { privacy: stylePrivacy(s.privacy) } : {}) },
    ...(fromDefault ? { fromDefault: true as const } : {}),
    ...(rules ? { rules } : {}),
    leftOut: (Array.isArray(o.leftOut) ? o.leftOut : []).filter((x): x is string => typeof x === 'string').slice(0, 40).map((x) => x.slice(0, 1000)),
    // a style's file carries its own rules alone: texts of other rulesets in its packs' files are not read
    pictureRaw: record(o.picture) ? { ...record(o.picture), rulesets: undefined } : undefined,
    videoRaw: record(o.video) ? { ...record(o.video), rulesets: undefined } : undefined
  }
}

interface Plan {
  check: StyleImportCheck
  file: ReturnType<typeof incoming>
  id: string
  name: string
  /** The tag the style comes in with: its name here, whether the file's rules go under it. */
  tag: { name: string; rules: boolean; madeFree: boolean }
}

/** A tag name that is free here, made from a name. */
function freeTag(base: string): string {
  const lib = rulesets.library()
  const start = tagName(base) || 'style'
  let tag = start
  for (let i = 2; tagNamed(lib, tag) || isFact(tag) || isBuiltIn(tag); i++) tag = `${start.slice(0, 26)}-${i}`
  return tag
}

/** A style name that no style here has. */
function freeName(name: string): string {
  const taken = new Set(styles.list().map((s) => s.name.toLowerCase()))
  for (let i = 2; i < 500; i++) {
    const next = `${name.slice(0, 74)} ${i}`
    if (!taken.has(next.toLowerCase())) return next
  }
  return `${name.slice(0, 70)} ${Date.now() % 10000}`
}

/** What a pack's check says, for the style's check: under whose choices its conflicts are. */
function packInto(check: StyleImportCheck, c: PackImportCheck, which: 'picture' | 'video'): void {
  const label = which === 'picture' ? 'The picture pack' : 'The video pack'
  check.conflicts.push(...c.conflicts.map((x) => `${label} (choices under ${which}): ${x}`))
  check.problems.push(...c.problems.map((x) => `${label}: ${x}`))
  check.notes.push(...c.notes.map((x) => `${label}: ${x}`))
  check.files.push(...c.files.map((f) => ({ ...f, pack: c.pack.becomes ?? c.pack.id })))
}

async function plan(raw: unknown, choices: StyleImportChoices = {}): Promise<Plan> {
  const file = incoming(raw)
  const here = styles.list()
  const id = styles.freeIdFor(file.style.name || file.style.id)
  const sameId = here.find((s) => s.id === file.style.id)
  const sameName = here.find((s) => s.name.toLowerCase() === file.style.name.toLowerCase())
  let name = file.style.name
  const check: StyleImportCheck = {
    style: { id: file.style.id, name: file.style.name, about: file.style.about, ...(file.fromDefault ? { fromDefault: true as const } : {}), becomes: { id, name }, ...(sameId ? { sameId: sameId.id } : {}), ...(sameName ? { sameName: sameName.id } : {}) },
    madeWith: { picture: '', video: '' },
    rules: [],
    files: [],
    conflicts: [],
    problems: [],
    notes: [],
    leftOut: file.leftOut
  }
  if (here.length >= MAX_STYLES) check.problems.push(`There are ${MAX_STYLES} styles here, the most there can be. Remove one first.`)
  if (sameId && !sameName) check.notes.push(`A style of the id ${sameId.id} (${sameId.name}) is here: the file's comes in beside it as ${id}.`)
  if (sameName) {
    if (choices.name === 'rename') name = freeName(file.style.name)
    else if (choices.name !== 'same')
      check.conflicts.push(
        `A style named "${sameName.name}" (${sameName.id}) is here already. name "rename" brings the file's in under a free name ("${freeName(file.style.name)}"); name "same" brings it in beside it under the same name (as ${id}).`
      )
  }
  check.style.becomes = { id, name }

  // ----- what it is made with, and its packs
  const image = file.style.image
  const video = file.style.video
  const pictureWorkflow = image?.workflow
  check.madeWith.picture =
    pictureWorkflow === undefined
      ? `the picture workflow this PC's Settings name${image && Object.keys(image).length ? ', with the values in the file laid over it' : ''}`
      : pictureWorkflow
        ? `the picture workflow ${pictureWorkflow}${file.pictureRaw ? ', which is in the file with its pack' : ''}`
        : 'no picture workflow: pictures of the style need one set up on this PC'
  check.madeWith.video = video?.workflow ? `the video workflow ${video.workflow}${file.videoRaw ? ', which is in the file with its pack' : ''}` : "the video workflow this PC's Settings name"
  const read = async (raw: unknown, which: 'picture' | 'video', c?: StyleImportChoices['picture']): Promise<PackImportCheck | undefined> => {
    try {
      return await packfile.check(raw, c)
    } catch (e) {
      check.problems.push(`The ${which} pack in the file cannot be read: ${e instanceof Error ? e.message : String(e)}`)
      return undefined
    }
  }
  if (file.pictureRaw) {
    const c = await read(file.pictureRaw, 'picture', choices.picture)
    if (c) {
      check.picture = c
      if (c.pack.kind !== 'picture') check.problems.push('The picture pack in the file is not a picture pack.')
      else if (pictureWorkflow && !c.workflows.some((w) => w.name === pictureWorkflow)) check.problems.push(`The style names the picture workflow "${pictureWorkflow}", and the picture pack in the file is of another one.`)
      packInto(check, c, 'picture')
    }
  } else if (pictureWorkflow) {
    if (isPictureWorkflow(pictureWorkflow)) check.notes.push(`The style names the picture workflow "${pictureWorkflow}", which is not in the file: the one of that name adopted here is used.`)
    else check.problems.push(`The style names the picture workflow "${pictureWorkflow}", which is neither in the file nor adopted here: it could make no pictures.`)
  }
  if (file.videoRaw) {
    const c = await read(file.videoRaw, 'video', choices.video)
    if (c) {
      check.video = c
      if (c.pack.kind === 'picture') check.problems.push('The video pack in the file is a picture pack.')
      else if (video?.workflow && !c.workflows.some((w) => w.name === video.workflow)) check.problems.push(`The style names the video workflow "${video.workflow}", and the video pack in the file does not hold it.`)
      packInto(check, c, 'video')
    }
  }
  const inPack = new Set(check.video?.workflows.map((w) => w.name) ?? [])
  const adopted = new Set((await videos.listVideoWorkflows()).map((w) => w.name))
  for (const n of videoNames(video).filter((x) => !inPack.has(x)))
    check.notes.push(
      adopted.has(n)
        ? `The style names the video workflow "${n}", which is not in the file: the one of that name adopted here is used.`
        : `The style names the video workflow "${n}", which is neither in the file nor adopted here: the videos that need it cannot be made until it is.`
    )

  // ----- its own rules, and its tag
  let tag: Plan['tag'] = { name: freeTag(id), rules: false, madeFree: true }
  const rules = file.rules
  if (rules) {
    const t = rules.tag
    const rs = rules.ruleset
    for (const [part, x] of Object.entries(rs?.parts ?? {})) check.rules.push({ part: part as RulesetPart, characters: x.text.length, mode: modeOf({ after: !x.replace }) })
    for (const [key, x] of Object.entries(rs?.captionFor ?? {})) check.rules.push({ part: 'caption', key, characters: x.text.length, mode: modeOf({ after: !x.replace }) })
    for (const [key, x] of Object.entries(rs?.videoFor ?? {})) check.rules.push({ part: 'video', key, characters: x.text.length, mode: modeOf({ after: !x.replace }) })
    const long = check.rules.filter((x) => x.characters > MAX_RULESET_TEXT)
    if (long.length) check.problems.push(`${plural(long.length, 'text', 'texts')} of the style's own rules ${long.length === 1 ? 'is' : 'are'} longer than a part holds (${MAX_RULESET_TEXT} characters).`)
    const ours = new Set(Object.values(rules.keys ?? {}))
    const stray = [...Object.keys(rs?.captionFor ?? {}), ...Object.keys(rs?.videoFor ?? {})].filter((k) => !k.startsWith(FAMILY_PREFIX) && !ours.has(k))
    if (stray.length) check.notes.push(`${plural(stray.length, 'text', 'texts')} of the style's own rules ${stray.length === 1 ? 'is' : 'are'} worded for a pack that is not in the file (${stray.join(', ')}): left out.`)
    if (!t.name || isBuiltIn(t.name) || isFact(t.name)) check.problems.push(`The style's tag in the file ("${t.name}") cannot be a tag here.`)
    else if (t.when || t.shot) check.problems.push(`The style's tag in the file ("${t.name}") is not an always-on tag: a style's tag holds for every turn of the style.`)
    else {
      const lib = rulesets.library()
      const mine = tagNamed(lib, t.name)
      if (!mine) {
        tag = { name: t.name, rules: true, madeFree: false }
        check.tag = { name: t.name, state: 'new' }
      } else {
        const rulesetsHere = lib.rulesets.filter((r) => r.tags.includes(t.name)).map((r) => r.tags)
        const r = rulesetOf(lib, [t.name])
        const sameRules =
          rulesetsHere.length <= 1 &&
          stable({ about: r?.about ?? '', parts: r?.parts ?? {}, videoFor: r?.videoFor ?? {}, captionFor: r?.captionFor ?? {} }) ===
            stable({ about: rs?.about ?? '', parts: rs?.parts ?? {}, videoFor: rs?.videoFor ?? {}, captionFor: rs?.captionFor ?? {} }) &&
          !!r === !!rs
        const same = mine.about === t.about && !mine.when && !mine.shot && sameRules
        const free = freeTag(t.name)
        if (same) {
          // the same tag with the same rules: the style still gets its own, so that a change to one style's rules is not the other's
          tag = { name: free, rules: true, madeFree: true }
          check.tag = { name: t.name, state: 'same', becomes: free, rulesetsHere }
        } else if (choices.tag === 'own') {
          tag = { name: free, rules: true, madeFree: true }
          check.tag = { name: t.name, state: 'differs', becomes: free, rulesetsHere }
        } else if (choices.tag === 'skip') {
          tag = { name: freeTag(id), rules: false, madeFree: true }
          check.tag = { name: t.name, state: 'differs', becomes: `${tag.name}, a tag of its own without the file's rules`, rulesetsHere }
        } else {
          check.tag = { name: t.name, state: 'differs', rulesetsHere }
          check.conflicts.push(
            `The style's tag "${t.name}" is here with other content (${rulesetsHere.length ? `the rulesets ${rulesetsHere.map((x) => `{${x.join(', ')}}`).join(', ')}` : 'another definition'}), and a tag is never merged. tag "own" gives the style a tag of its own ("${free}") with the file's rules under it; tag "skip" brings the style in without its own rules (with a tag of its own that has none).`
          )
        }
      }
    }
  } else check.notes.push(`The file has no own rules for the style: it comes in with a tag of its own (${tag.name}) that has none yet.`)
  return { check, file, id, name, tag }
}

/** What a style file would do on this PC. Nothing is written. */
export const check = async (raw: unknown, choices?: StyleImportChoices): Promise<StyleImportCheck> => (await plan(raw, choices)).check

/**
 * Brings a style file in: its packs (as pack files come in), its tag and own rules, and the style under
 * a free id. It throws, with nothing changed, while the file has a problem or meets something here that
 * no choice was made for. A step that fails takes the steps before it back; what could not be taken
 * back is named. The style is no chat's yet: putting a chat in it is a decision of its own.
 */
export async function importStyle(
  raw: unknown,
  choices: StyleImportChoices | undefined,
  by: string
): Promise<{ style: Style; check: StyleImportCheck; packs: string[]; adopted: string[]; tag: string }> {
  const p = await plan(raw, choices)
  if (p.check.problems.length) throw new Error(`The style file cannot be brought in. ${p.check.problems.join(' ')} Nothing was changed.`)
  if (p.check.conflicts.length) throw new Error(`The style file meets something that is here already, and each of these needs a choice: ${p.check.conflicts.join(' ')} Nothing was changed.`)
  const undo: { what: string; back: () => unknown }[] = []
  const madePacks: string[] = []
  const adopted: string[] = []
  try {
    // ----- the packs, as pack files come in
    let picturePack: ModelPack | undefined
    let pictureNames: Record<string, string> = {}
    if (p.file.pictureRaw) {
      const r = await packfile.importBundle(p.file.pictureRaw, choices?.picture, by)
      undo.push({ what: `the picture pack ${r.pack.id} and its workflow`, back: r.undo })
      picturePack = r.pack
      pictureNames = r.renamed
      madePacks.push(r.pack.id)
      adopted.push(...r.adopted)
    }
    let videoPack: ModelPack | undefined
    let videoNamesHere: Record<string, string> = {}
    if (p.file.videoRaw) {
      const r = await packfile.importBundle(p.file.videoRaw, choices?.video, by)
      undo.push({ what: `the video pack ${r.pack.id} and its workflows`, back: r.undo })
      videoPack = r.pack
      videoNamesHere = r.renamed
      madePacks.push(r.pack.id)
      adopted.push(...r.adopted)
    }
    const image = p.file.style.image ? { ...p.file.style.image } : undefined
    if (image?.workflow && pictureNames[image.workflow]) image.workflow = pictureNames[image.workflow]
    const video = videoRenamed(p.file.style.video, videoNamesHere)

    // ----- the tag, and the rules under it
    const rules = p.tag.rules ? p.file.rules : undefined
    const about = rules?.tag.about || `Every turn made in the style "${p.name}".`
    rulesets.saveTag({ name: p.tag.name, about, kind: 'always-on' }, by)
    undo.push({ what: `the tag ${p.tag.name}`, back: () => rulesets.removeTag(p.tag.name, by) })
    const rs = rules?.ruleset
    if (rs) {
      rulesets.createRuleset([p.tag.name], rs.about, by)
      undo.push({ what: `the ruleset {${p.tag.name}}`, back: () => rulesets.removeRuleset([p.tag.name], by) })
      const keys = rules.keys ?? {}
      // a pack's key in the file is the id that pack has here now
      const keyHere = (k: string): string | undefined => {
        if (k.startsWith(FAMILY_PREFIX)) return k
        if (k === keys.picture) return picturePack?.id
        if (k === keys.video) return videoPack?.id
        return undefined
      }
      for (const [part, t] of Object.entries(rs.parts)) rulesets.writePart([p.tag.name], part, t.text, !!t.replace, by, 'from a style file')
      for (const [part, m] of [
        ['caption', rs.captionFor],
        ['video', rs.videoFor]
      ] as const)
        for (const [k, t] of Object.entries(m ?? {})) {
          const key = keyHere(k)
          if (key) rulesets.writePart([p.tag.name], part, t.text, !!t.replace, by, 'from a style file', key)
        }
    }

    // ----- the style
    // its mark comes with it: a style written as private stays private on this PC too; a file never takes a mark away
    const style = styles.put({ id: p.id, name: p.name, about: p.file.style.about, tag: p.tag.name, image: image ?? null, video: video ?? null, ...(p.file.style.privacy ? { privacy: p.file.style.privacy } : {}) }, by, 'from a style file')
    undo.push({ what: `the style ${style.id}`, back: () => styles.remove(style.id, by, true) })
    return { style, check: p.check, packs: madePacks, adopted, tag: p.tag.name }
  } catch (e) {
    const left: string[] = []
    for (const u of undo.reverse()) {
      try {
        await Promise.resolve(u.back())
      } catch {
        left.push(u.what)
      }
    }
    throw new Error(
      `${e instanceof Error ? e.message : String(e)} The style did not come in${left.length ? `; what had been written was taken back except ${left.join(', ')}, which ${left.length === 1 ? 'is' : 'are'} still here` : ', and what had been written of it was taken back'}.`
    )
  }
}

/** A style file of the folder by its name, as text (for check and import by name). */
export const readFileNamed = (name: unknown): Promise<string> => store.readNamed(name)

// ---------- a style made of a model preset ----------

/** Where a preset's saved wording of a block could be written in a style's world, in words. */
function levelFor(block: string): string {
  const kind = packKindOfBlock(block)
  if (kind === 'picture') return "the picture pack's own wording of it, or its family's (the level for one picture model or a family of them)"
  if (kind === 'video') return "the video pack's own wording of it, or its family's (the level for one video model or a family of them)"
  return "a shared block, said in every style: it is not a style's to carry (rules_write writes it for all)"
}

/**
 * A style made of a model preset (presets stay as they are): its name and description, its picture
 * part as the style's picture values, with no picture workflow named (a preset names none),
 * its video part as the style's video values, with the workflows it carries adopted where they are not
 * here (one of the same name with another graph comes in under a free name, and the style names that
 * one), and a tag of its own. It remembers the preset, so a second call makes none. What a preset holds
 * that a style does not take is said, and its saved wording of blocks is written nowhere.
 */
export async function fromPreset(
  raw: unknown,
  by: string
): Promise<{ style: Style; existed: boolean; adopted: string[]; renamed: Record<string, string>; notCarried: string[]; wording: { block: string; level: string }[] }> {
  const wanted = String(raw ?? '').trim()
  const all = await presets.saved()
  const byName = all.filter((x) => x.name.toLowerCase() === wanted.toLowerCase())
  const p = all.find((x) => x.id === wanted) ?? (byName.length === 1 ? byName[0] : undefined)
  if (!p)
    throw new Error(
      byName.length > 1
        ? `${byName.length} presets are named "${wanted}": give the id. No style was made.`
        : `There is no model preset "${wanted}". The presets: ${all.map((x) => `${x.name} (${x.id})`).join(', ') || 'none'}. No style was made.`
    )
  const wording = (p.wording?.rewritten ?? []).map((w) => ({ block: w.id, level: levelFor(w.id) }))
  const was = styles.list().find((s) => s.fromPreset === p.id)
  if (was)
    return {
      style: was,
      existed: true,
      adopted: [],
      renamed: {},
      notCarried: [`The preset "${p.name}" was made into the style ${was.id} (${was.name}) before: that style is it, and no other was made.`],
      wording
    }
  if (!p.image && !p.video)
    throw new Error(
      `The preset "${p.name}" holds ${p.text ? 'the text models alone' : 'neither picture nor video values'}: a style is made of a preset's picture part or its video part, and it has neither. No style was made.${p.text ? " The text models are not part of a style: they are set in Settings, and stay there (the preset's text part can still be applied under Models)." : ''}`
    )
  if (styles.list().length >= MAX_STYLES) throw new Error(`There are ${MAX_STYLES} styles, the most there can be. Remove one first. No style was made.`)

  // the files of the preset as this PC names them, as applying it names them
  const names = await presets.localNames(p.files)
  const sub = (n: string | undefined): string | undefined => (n ? (names.get(n) ?? n) : n)
  const notCarried: string[] = []

  let image: StyleImage | undefined
  if (p.image) {
    const i = p.image as unknown as Record<string, unknown>
    const picked: Record<string, unknown> = Object.fromEntries(STYLE_IMAGE_KEYS.filter((k) => k !== 'workflow' && i[k] !== undefined).map((k) => [k, structuredClone(i[k])]))
    for (const k of ['unet', 'clip', 'vae'] as const) if (typeof picked[k] === 'string') picked[k] = sub(picked[k] as string)
    if (Array.isArray(picked.loras)) picked.loras = (picked.loras as { name: string }[]).map((l) => ({ ...l, name: sub(l.name) }))
    if (Array.isArray(picked.modelNeeds)) picked.modelNeeds = (picked.modelNeeds as { name: string }[]).map((n) => ({ ...n, name: sub(n.name) }))
    // a preset names no picture workflow: its values are laid over the one the style is used with
    image = cleanStyleImage(picked)
    const legacy = (['loraLibrary'] as const).filter((k) => (Array.isArray(i[k]) ? (i[k] as unknown[]).length : !!i[k]))
    if (legacy.length) notCarried.push(`The preset's ${legacy.join(', ')} ${legacy.length === 1 ? 'is' : 'are'} not a style's: rulesets name the models and add-ons of a kind of moment now.`)
  }

  let video: StyleVideo | undefined
  const renamed: Record<string, string> = {}
  const toAdopt: { name: string; description: string; graph: Record<string, unknown> }[] = []
  if (p.video) {
    const taken = new Set((await videos.listVideoWorkflows()).map((w) => w.name))
    for (const w of p.video.workflows) {
      const graph = structuredClone(w.graph) as Record<string, { inputs?: Record<string, unknown> }>
      for (const node of Object.values(graph)) for (const [k, v] of Object.entries(node?.inputs ?? {})) if (typeof v === 'string' && names.has(v)) node.inputs![k] = names.get(v)
      const mine = await videos.loadVideoWorkflow(w.name).catch(() => undefined)
      if (mine && stable(mine.graph) === stable(graph)) continue
      let name = w.name
      if (mine || isPictureWorkflow(w.name)) {
        for (let n = 2; n < 200; n++) {
          const next = `${w.name.slice(0, 37)}-${n}`
          if (!taken.has(next) && !isPictureWorkflow(next)) {
            name = next
            break
          }
        }
        if (name === w.name) throw new Error(`No free name for the workflow "${w.name}". No style was made.`)
        renamed[w.name] = name
      }
      taken.add(name)
      toAdopt.push({ name, description: w.description, graph })
    }
    const v = cleanStyleVideo(p.video.settings, videoCheck().clean, videoCheck().base)
    video = videoRenamed(v, renamed)
    if (video?.interpolation) video.interpolation = sub(video.interpolation)
    for (const p of Object.values(video?.byAlternate ?? {})) if (p.interpolation) p.interpolation = sub(p.interpolation)
  }
  if (p.text) notCarried.push("The preset's text models (the writer's, the director's, the caption writer's) are not part of a style: they stay as Settings has them.")
  if (wording.length)
    notCarried.push(
      `The preset has its own wording of ${wording.map((w) => w.block).join(', ')}. It was not written anywhere: a style's wording lives at a level of its own (the pack's or the family's for the blocks worded for a model), and writing it there is a decision of its own.`
    )

  const adoptedAll = await videos.adoptTogether(toAdopt)
  const id = styles.freeIdFor(p.name)
  let tag: string | undefined
  try {
    tag = styles.ownTagFor(id, `Every turn made in the style "${p.name}".`, by)
    const style = styles.put({ id, name: p.name, about: p.description, tag, image: image ?? null, video: video ?? null, fromPreset: p.id }, by, `made of the model preset ${p.id}`)
    // its video workflows get the packs a workflow in use has (as Settings' do)
    if (style.video) await packs.ensure(laidOver(await savedSettings(), style), rulesets.library(), by).catch(() => undefined)
    return { style, existed: false, adopted: toAdopt.map((w) => w.name), renamed, notCarried, wording }
  } catch (e) {
    if (tag) {
      const t = tag
      await Promise.resolve()
        .then(() => rulesets.removeTag(t, by))
        .catch(() => undefined)
    }
    await adoptedAll.undo().catch(() => undefined)
    throw new Error(`${e instanceof Error ? e.message : String(e)} No style was made, and the workflows adopted for it were taken back.`)
  }
}

