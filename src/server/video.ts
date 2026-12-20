import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  MAX_VIDEO_PARTS,
  MAX_CLIP_SECONDS,
  MAX_VIDEO_SECONDS,
  MAX_VIDEO_TIMEOUT,
  MAX_VIDEO_VARIANTS,
  VIDEO_NUMBER_KEYS,
  highLengthOf,
  stretched,
  videoMaking,
  type Settings,
  type VideoNumbers,
  type VideoProfile,
  type VideoQuality,
  type VideoSettings,
  type VideoVariant,
  type VideoWorkflowInfo
} from '../shared/types'
import { checkGraph, fill, placeholdersOf, type Graph } from '../lab/graph'
import * as comfy from './comfy'
import { isPictureWorkflow } from './picturerecords'
import * as sounds from './sound'
import { libraryDir } from './store'
import * as timing from './timing'
import { negativeFloorNote, withNegativeFloor } from './floors'

/**
 * The video stage: a finished scene image set in motion (image-to-video).
 *
 * The app does not know a video model. It runs a video workflow: a ComfyUI graph in API format with
 * placeholders, in the same form as the lab's saved workflows. Which model the graph loads, how it
 * samples and how it saves are the graph's business. The app's side of the deal is fixed and small:
 * it fills in the values below and takes the first video the graph saves. So a change of video model
 * is a change of workflow and of the numbers in Settings (VideoSettings), not of code.
 *
 * A workflow is adopted into the library (library/workflows): the app then runs its own copy, and a
 * later edit of the lab's file changes nothing until it is adopted again.
 *
 * Two things the app does itself, with ComfyUI's own video nodes and no model: it takes the last
 * frame out of a video, and it joins parts into one video. That is how a video is extended: the
 * workflow runs again from the last frame, and the new part is joined on.
 *
 * A part made from one still frame knows nothing of how things were moving, so the movement comes to
 * rest at the end of each part and starts anew in the next. A profile can therefore name a second
 * workflow for every part after the first (extendWorkflow). It is given the part before as a video
 * ({{previous}}) with the place of its last frames ({{contextStart}}, {{contextFrames}}), continues
 * from them by whatever method its graph uses, and the frames it repeats are left out at the join
 * (extendOverlap). The app names no method here either: it hands the frames over and joins.
 *
 * A third it does with a model the owner picks in Settings: frame interpolation. It is a stage of the
 * app's and not of the workflow, so that it is a setting (on, off, how many frames) and goes with
 * whatever workflow is adopted. It runs on the video the workflow saved, in the same graph as the join.
 *
 * What a video model needs is kept with its workflow: the length of the clip it was trained to make
 * (a profile's seconds), its frame rate and the steps of its frame count and frame size. That clip is
 * the shortest video. A longer one (settings.video.parts clip lengths) is one clip that many times as
 * long, made in one render, or with settings.video.split several of them, made one after the other
 * in the way a video is extended, each with a prompt of its own, and joined once at the end
 * (videoSettingsFor turns the one into the other).
 *
 * Sound is a stage of the app's too (sound.ts), and like interpolation it comes after the pictures:
 * a sound workflow is given the video as it will be seen and makes the sound to it, and the app lays
 * that under the pictures in the same graph as the join. A video model that makes sound with its
 * pictures needs none of that: its parts come with sound, and the join keeps it.
 *
 * A profile can hold further workflows beside its own, each with a condition in plain words
 * (VideoVariant): a workflow that is right for one kind of video and wrong for the others, such as one
 * with a LoRA trained on a single motion. Which one makes a video is decided per video by whoever
 * asks for it (pipeline.ts has the director model judge the conditions); here a variant is only a
 * profile like any other (variantProfile), so nothing below knows of it.
 */

/** The values the app fills in, by placeholder name. A workflow may use any of them; it must use image (an extension workflow: previous). */
export const VIDEO_VALUES = {
  image: 'the picture to set in motion, uploaded: the name a LoadImage node takes. It is the first frame. For an extension workflow: the last frame of the part before.',
  previous: 'only for a workflow in the extendWorkflow slot: the part of the video before this one, uploaded as it was saved: the name a LoadVideo node takes',
  previousFrames: 'how many frames previous has',
  contextFrames: 'how many frames at the end of previous to continue from (extendContext of the profile, and no more than previous has)',
  contextStart: 'the index of the first of those frames: previousFrames minus contextFrames. ImageFromBatch with batch_index contextStart and length contextFrames takes them out of the frames of previous (LoadVideo, GetVideoComponents).',
  lastImage: 'the picture the video is to end on, uploaded like image. Only for a workflow in the endWorkflow slot, which runs when the owner picks an end picture.',
  speech:
    'a line the character says in this video, as a sound: spoken beforehand by whoever reads replies aloud (the voice workflow, or ElevenLabs with the voice of the card) and uploaded: the audio of a LoadAudio node. For a video model that is driven by sound, or for the audio input of CreateVideo, to lay the line under the pictures. The graph has to put it into the video it saves. Silence of the length of the clip when nothing is said (a reply without spoken words, a later part of a longer video).',
  speechText:
    "the words of that line, as text ('' when nothing is said). A graph that uses speechText and not speech is taken for a video model that makes the voice itself from its prompt: nothing is spoken beforehand, and the words go into the motion prompt only as the video.dialogue template of the workflow's pack puts them in (at the markers the changes have for them). Such a graph need not use the value: a PrimitiveString node that nothing reads, with speechText as its value, is enough to say so.",
  prompt: 'the motion prompt, written for this picture by the rules in the video.rules block',
  negative: "the negative prompt (negative of the video profile, then the standard negative or the alternate's own, then the negative floor)",
  seed: 'a whole number, new for each video',
  width: 'frame width in pixels: the shape of the picture at megapixels, a multiple of sizeStep',
  height: 'frame height in pixels, likewise',
  frames: 'the number of frames to sample: seconds × fps, rounded to a multiple of frameStep, plus one',
  fps: 'frames per second of the sampling (fps of the profile)',
  seconds: 'the length in seconds that the frame count comes to'
} as const

export interface VideoWorkflow extends VideoWorkflowInfo {
  placeholders: string[]
  graph: Graph
}

const NAME = /^[a-z0-9][a-z0-9-]{1,40}$/
const dir = (): string => join(libraryDir(), 'workflows')
const fileOf = (name: string): string => join(dir(), `${name}.json`)

/** Whether the app can run this graph as a video workflow; the error says what to change. */
export function checkVideoWorkflow(raw: unknown): Graph {
  const graph = checkGraph(raw)
  const used = placeholdersOf(graph)
  if (!used.includes('image') && !used.includes('previous'))
    throw new Error('A video workflow needs the placeholder "{{image}}" as the image input of the node that loads the picture (LoadImage). An extension workflow needs "{{previous}}" as the file of a LoadVideo node instead, or as well.')
  const loose = EXTENSION_VALUES.filter((p) => used.includes(p) && !used.includes('previous'))
  if (loose.length) throw new Error(`${loose.join(', ')}: these describe {{previous}}, the part a video is continued from, and the graph does not load it. Add a LoadVideo node with "{{previous}}" as its file.`)
  const unknown = used.filter((p) => !(p in VIDEO_VALUES))
  if (unknown.length)
    throw new Error(`The app has no value for: ${unknown.join(', ')}. It fills in ${Object.keys(VIDEO_VALUES).join(', ')}. Anything else has to be a fixed value in the graph.`)
  return graph
}

const takesEnd = (graph: Graph): boolean => placeholdersOf(graph).includes('lastImage')
/** The graph is handed a spoken line: the app has one spoken before the pictures are made. */
const takesSpeech = (graph: Graph): boolean => placeholdersOf(graph).some((p) => p === 'speech' || p === 'speechText')
/** What a graph wants of a spoken line: its sound (the line has to be spoken first), only its words, or nothing. */
export const speechUse = (graph: Graph): 'sound' | 'text' | undefined => {
  const used = placeholdersOf(graph)
  return used.includes('speech') ? 'sound' : used.includes('speechText') ? 'text' : undefined
}
/** The graph continues a video: it loads the part before. */
const continuesVideo = (graph: Graph): boolean => placeholdersOf(graph).includes('previous')
/** Values that only an extension workflow is given. */
const EXTENSION_VALUES: (keyof typeof VIDEO_VALUES)[] = ['previousFrames', 'contextFrames', 'contextStart']
/** The graph draws frames in between by itself (ComfyUI's FrameInterpolate, or a custom node for RIFE, FILM and the like). */
const interpolates = (graph: Graph): boolean => Object.values(graph).some((n) => /frame.?interpolat|rife|gimm|vfi/i.test(String((n as { class_type?: unknown })?.class_type ?? '')))

// ---------- how long a video is, and at what rate: set by the app, or fixed in the graph ----------

/** An input of a graph that holds, as a plain number, what the app would set: where a video's length or rate stands when the graph takes no placeholder for it. */
export interface FixedInput {
  node: string
  class: string
  input: string
  value: number
}

/** Inputs that hold a frame count (EmptyLTXVLatentVideo.length, WanImageToVideo.length, a wrapper's num_frames), on a node whose class speaks of video or a latent: ImageFromBatch's length is not a video's. */
const LENGTH_INPUT = /^(length|frames|num_frames|frame_count|n_frames|video_length|video_frames)$/i
const LENGTH_NODE = /video|latent|i2v|img2vid|frames/i
/** Inputs that hold a frame rate (CreateVideo.fps, VHS_VideoCombine.frame_rate, LTXVConditioning.frame_rate). */
const RATE_INPUT = /^(fps|frame_rate|framerate)$/i

const fixedInputs = (graph: Graph, input: RegExp, node?: RegExp): FixedInput[] =>
  Object.entries(graph).flatMap(([id, n]) =>
    node && !node.test(String(n?.class_type ?? ''))
      ? []
      : Object.entries(n?.inputs ?? {}).flatMap(([k, v]) => (input.test(k) && typeof v === 'number' && Number.isFinite(v) ? [{ node: id, class: String(n.class_type), input: k, value: v }] : []))
  )

/** Whether the app sets a graph's length and rate: length when it reads {{frames}} or {{seconds}}, rate when it reads {{fps}}; where it does not, the inputs that hold the number instead. */
export interface VideoTiming {
  length: boolean
  fps: boolean
  fixedLength: FixedInput[]
  fixedFps: FixedInput[]
}

export function timingOf(graph: Graph): VideoTiming {
  const used = placeholdersOf(graph)
  const length = used.includes('frames') || used.includes('seconds')
  const fps = used.includes('fps')
  return { length, fps, fixedLength: length ? [] : fixedInputs(graph, LENGTH_INPUT, LENGTH_NODE), fixedFps: fps ? [] : fixedInputs(graph, RATE_INPUT) }
}

const fixedWhere = (list: FixedInput[]): string => list.map((f) => `node ${f.node} (${f.class}) ${f.input} ${f.value}`).join(', ')

/** What a workflow's record says of a length and a rate fixed in its graph (VideoWorkflowInfo.fixedLength, fixedFps), and of a negative prompt it does not take (noNegative). */
const fixedOf = (graph: Graph, name = 'This workflow'): Pick<VideoWorkflowInfo, 'fixedLength' | 'fixedFps' | 'noNegative'> => {
  const t = timingOf(graph)
  const floor = negativeFloorNote(name, graph)
  return { ...(t.length ? {} : { fixedLength: fixedWhere(t.fixedLength) }), ...(!t.fps && t.fixedFps.length ? { fixedFps: fixedWhere(t.fixedFps) } : {}), ...(floor ? { noNegative: floor } : {}) }
}

/**
 * What a video workflow leaves fixed that the app would set, in words, for whoever adopts or lists it:
 * a line for its length when it reads neither {{frames}} nor {{seconds}}, and one for its rate when it
 * does not read {{fps}} and a number it holds differs from the rate it is to run at (fps; any number
 * when none is given). [] when the app sets both.
 */
export function timingNotes(name: string, graph: Graph, fps?: number): string[] {
  const t = timingOf(graph)
  const out: string[] = []
  if (!t.length)
    out.push(
      `"${name}" reads neither {{frames}} nor {{seconds}}, so its length is fixed in the graph (${t.fixedLength.length ? fixedWhere(t.fixedLength) : 'in no input of a video node that the app can name'}): the profile's seconds and high quality ask for a length it does not make, and the reply and the motion prompt are written for that length. Put "{{frames}}" in place of that number to have the app set it.`
    )
  const rates = t.fixedFps.filter((f) => fps === undefined || Math.abs(f.value - fps) > 0.5)
  if (!t.fps && rates.length)
    out.push(
      `"${name}" does not read {{fps}}, and its frame rate is fixed in the graph (${fixedWhere(rates)})${fps === undefined ? '' : `, not the ${fps} of its profile`}: the frame count the app works out goes by the profile's rate, so the video is not as long in seconds as asked. Put "{{fps}}" in place of that number, or give the profile the same fps.`
    )
  return out
}

/**
 * A part as the workflow saved it, held against what it was asked for: the words of a note when the
 * file is not as long (frames, beyond a frame or two) or not at the rate asked, with what in the graph
 * is the likely cause; undefined when it is as asked, or the file says nothing (not mp4).
 */
export function madeAsAsked(name: string, graph: Graph, asked: { frames: number; fps: number }, saved: { frames: number; fps: number } | undefined): string | undefined {
  if (!saved || !(saved.frames > 0) || !(saved.fps > 0) || !(asked.fps > 0)) return undefined
  const long = Math.abs(saved.frames - asked.frames) > Math.max(2, Math.round(asked.frames * 0.05))
  const rate = Math.abs(saved.fps - asked.fps) > 0.5
  if (!long && !rate) return undefined
  const t = timingOf(graph)
  const as = (frames: number, fps: number): string => `${frames} frames at ${Number(fps.toFixed(2))} a second (${(frames / fps).toFixed(1)} s)`
  const why = [
    long ? (t.length ? 'it reads the frame count and saved another' : `it reads neither {{frames}} nor {{seconds}}: its length is fixed in the graph${t.fixedLength.length ? ` (${fixedWhere(t.fixedLength)})` : ''}, so the profile's seconds and high quality do not change it`) : '',
    rate ? (t.fps ? 'it reads {{fps}} and saved another rate' : `it does not read {{fps}}: its rate is fixed in the graph${t.fixedFps.length ? ` (${fixedWhere(t.fixedFps)})` : ''}`) : ''
  ].filter(Boolean)
  return `The video workflow "${name}" saved ${as(saved.frames, saved.fps)} where ${as(asked.frames, asked.fps)} was asked for: ${why.join('; ')}.`
}

/** Copies a workflow into the library, where the app runs it from. Adopting a name again replaces that copy. */
export async function adoptVideoWorkflow(wf: { name: string; description: string; graph: unknown }): Promise<VideoWorkflowInfo> {
  if (!NAME.test(wf.name)) throw new Error('A workflow name is lowercase letters, digits and dashes, 2-41 characters.')
  // a name is a picture workflow's or a video workflow's, never both (pictures.ts)
  if (isPictureWorkflow(wf.name)) throw new Error(`"${wf.name}" is the name of an adopted picture workflow: a name is a picture workflow's or a video workflow's, never both. Save the video workflow under another name (save_workflow), and adopt that. Nothing was adopted.`)
  const graph = checkVideoWorkflow(wf.graph)
  // adopted again (the graph was improved): what its model needs is still what it was
  const was = await loadVideoWorkflow(wf.name).catch(() => undefined)
  const numbers = was?.numbers
  const adopted: VideoWorkflow = {
    name: wf.name,
    description: wf.description.trim().slice(0, 400),
    adoptedAt: new Date().toISOString(),
    end: takesEnd(graph),
    continues: continuesVideo(graph),
    interpolates: interpolates(graph),
    speaks: takesSpeech(graph),
    numbers,
    ...(numbers && was?.numbersFrom ? { numbersFrom: was.numbersFrom } : {}),
    // the longest clip its model makes here is the model's, and stays when the graph is adopted again
    ...(was?.longestFrames ? { longestFrames: was.longestFrames } : {}),
    placeholders: placeholdersOf(graph),
    graph
  }
  await save(adopted)
  return { name: adopted.name, description: adopted.description, adoptedAt: adopted.adoptedAt, end: adopted.end, continues: adopted.continues, interpolates: adopted.interpolates, speaks: adopted.speaks, ...fixedOf(graph, adopted.name), numbers, ...(adopted.longestFrames ? { longestFrames: adopted.longestFrames } : {}) }
}

async function save(wf: VideoWorkflow): Promise<void> {
  await mkdir(dir(), { recursive: true })
  const tmp = `${fileOf(wf.name)}.${process.pid}.tmp`
  // what is fixed in the graph is read from the graph each time (fixedOf), and not kept in the record
  const { fixedLength: _length, fixedFps: _fps, noNegative: _negative, ...kept } = wf
  await writeFile(tmp, JSON.stringify(kept, null, 2), 'utf8')
  await rename(tmp, fileOf(wf.name))
}

const numbersOf = (p: VideoProfile): VideoNumbers => Object.fromEntries(VIDEO_NUMBER_KEYS.map((k) => [k, p[k]])) as unknown as VideoNumbers

/**
 * Keeps what a video model needs with its workflow: the numbers of every profile that runs one are
 * written into that workflow's record, so they come back when the workflow is picked again (a
 * profile that is switched to another workflow and back does not lose them). Called whenever the
 * video settings are saved.
 */
export async function rememberNumbers(v: VideoSettings): Promise<void> {
  const clean = cleanVideoSettings(v)
  // everyday: the numbers of a profile (the standard one, an alternate's). They are the model's own (what a model pack puts on a job,
  // packs.profileWith), and are not replaced by those of a variant that runs the same workflow with other values
  const keep = async (name: string, numbers: VideoNumbers, everyday: boolean): Promise<void> => {
    const wf = await loadVideoWorkflow(name).catch(() => undefined)
    if (!wf || (!everyday && wf.numbers && wf.numbersFrom === 'everyday')) return
    const numbersFrom = everyday ? 'everyday' : 'other'
    if (JSON.stringify(wf.numbers) !== JSON.stringify(numbers) || wf.numbersFrom !== numbersFrom) await save({ ...wf, numbers, numbersFrom })
  }
  // a workflow that is a profile's own keeps that profile's numbers, also when it is a variant somewhere else
  const own = new Set<string>()
  for (const slot of slotsOf(clean)) {
    const p = profileOf(clean, slot)
    // the workflows for an end picture and for continuing a video run with the numbers of the profile's workflow: the same numbers
    for (const name of new Set([p.workflow, p.endWorkflow, p.extendWorkflow].filter(Boolean))) {
      // a workflow that both profiles run keeps the numbers of the first of them
      if (own.has(name)) continue
      own.add(name)
      await keep(name, numbersOf(p), true)
    }
  }
  // a variant's workflow: the numbers it runs with as that variant
  for (const p of profilesOf(clean)) for (const variant of p.variants ?? []) if (!own.has(variant.workflow)) await keep(variant.workflow, numbersOf(variantProfile(p, variant)), false)
}

export async function loadVideoWorkflow(name: string): Promise<VideoWorkflow> {
  if (!NAME.test(name)) throw new Error(`No video workflow named "${name}".`)
  try {
    const wf = JSON.parse(await readFile(fileOf(name), 'utf8')) as VideoWorkflow
    // what is fixed in the graph is read from the graph, never from the record
    return { ...wf, end: takesEnd(wf.graph), continues: continuesVideo(wf.graph), interpolates: interpolates(wf.graph), speaks: takesSpeech(wf.graph), fixedLength: undefined, fixedFps: undefined, noNegative: undefined, ...fixedOf(wf.graph, wf.name) }
  } catch {
    throw new Error(`The video workflow "${name}" is not in the library. Adopt it again, or pick another in Settings → Video.`)
  }
}

// ---------- the longest clip a workflow makes ----------

/** The most frames in one clip that a video, a part of one or a test may ask for. */
export const MAX_LONGEST_FRAMES = 2000

/** A record's longest clip, when it holds a usable one (a whole number of frames, 2 or more). */
const longestOf = (wf: Pick<VideoWorkflowInfo, 'longestFrames'> | undefined): number | undefined => {
  const n = wf?.longestFrames
  return typeof n === 'number' && Number.isInteger(n) && n >= 2 && n <= MAX_LONGEST_FRAMES ? n : undefined
}

const secondsOf = (frames: number, fps: number): string => (fps > 0 ? `${((frames - 1) / fps).toFixed(1)} s at ${Number(fps.toFixed(2))} a second` : `${frames} frames`)

/**
 * The words that refuse a clip longer than its workflow's model makes on this PC (longestFrames), or
 * undefined when it fits or no limit is known. Said to the owner in the chat and to the lab, so it
 * says what to do instead.
 */
export function tooLong(wf: Pick<VideoWorkflowInfo, 'name' | 'longestFrames'>, frames: number, fps: number): string | undefined {
  const most = longestOf(wf)
  if (!most || !(frames > most)) return undefined
  return (
    `The video workflow "${wf.name}" makes at most ${most} frames in one clip on this PC (${secondsOf(most, fps)}), and this video asks for ${frames} (${secondsOf(frames, fps)}). ` +
    'Nothing was written or queued: a clip that long does not fit its model in the graphics card, and the render would crawl for most of an hour. ' +
    'Make it in standard quality (high quality makes a video longer), with fewer seconds, or in more parts (each part is one clip of its own), or with another workflow. ' +
    `Sending the same request again is refused the same way. The limit is kept with the workflow (the lab's video_longest; ${most} frames).`
  )
}

/**
 * Refuses a video job whose clip is longer than the workflow that makes it, or the one that continues
 * it, makes on this PC (tooLong). Called before a prompt is written, and again in renderVideoJob for
 * every part, so no path queues such a clip. A workflow that is not adopted has no limit.
 */
export async function checkLength(job: Pick<VideoJob, 'workflow' | 'frames' | 'fps' | 'extend'>): Promise<void> {
  for (const name of new Set([job.workflow, job.extend?.workflow].filter((n): n is string => !!n))) {
    const wf = await loadVideoWorkflow(name).catch(() => undefined)
    const words = wf && tooLong(wf, job.frames, job.fps)
    if (words) throw new Error(words)
  }
}

/** Keeps (or, with 0, takes away) the longest clip an adopted workflow's model makes on this PC. Answers the record as it now is. */
export async function setLongest(name: string, frames: number): Promise<VideoWorkflowInfo & { was?: number }> {
  if (!Number.isFinite(frames) || frames < 0 || (frames > 0 && (!Number.isInteger(frames) || frames < 2 || frames > MAX_LONGEST_FRAMES)))
    throw new Error(`The longest clip is a whole number of frames from 2 to ${MAX_LONGEST_FRAMES} (or 0, for no limit), and ${JSON.stringify(frames)} is not one. Nothing was changed.`)
  const wf = await loadVideoWorkflow(name)
  const was = longestOf(wf)
  const { longestFrames: _old, ...rest } = wf
  const next: VideoWorkflow = frames ? { ...rest, longestFrames: frames } : rest
  if (was !== (frames || undefined)) await save(next)
  const { graph: _graph, placeholders: _placeholders, ...info } = next
  return { ...info, ...(was ? { was } : {}) }
}

export async function listVideoWorkflows(): Promise<VideoWorkflowInfo[]> {
  let names: string[] = []
  try {
    names = (await readdir(dir())).filter((n) => n.endsWith('.json')).sort()
  } catch {
    return []
  }
  const out: VideoWorkflowInfo[] = []
  for (const n of names) {
    try {
      const wf = JSON.parse(await readFile(join(dir(), n), 'utf8')) as VideoWorkflow
      if (NAME.test(wf.name) && wf.graph) out.push({ name: wf.name, description: wf.description ?? '', adoptedAt: wf.adoptedAt ?? '', end: takesEnd(wf.graph), continues: continuesVideo(wf.graph), interpolates: interpolates(wf.graph), speaks: takesSpeech(wf.graph), ...fixedOf(wf.graph, wf.name), numbers: wf.numbers, ...(longestOf(wf) ? { longestFrames: longestOf(wf) } : {}) })
    } catch {
      /* not a workflow file */
    }
  }
  return out
}

/**
 * A workflow goes where it fits: one that takes an end picture into endWorkflow, one that continues
 * a video into extendWorkflow, any other into workflow. Said when a slot is set, so the mistake does
 * not wait for the first video.
 */
export async function checkSlot(slot: 'workflow' | 'endWorkflow' | 'extendWorkflow', name: string): Promise<void> {
  if (!name) return
  // a workflow that is no longer in the library is said when a video is asked for, not here
  const wf = await loadVideoWorkflow(name).catch(() => undefined)
  if (!wf) return
  if (slot === 'extendWorkflow') {
    if (!wf.continues) throw new Error(`"${name}" has no {{previous}} placeholder, so it is not given the video it is to continue and cannot be the extension workflow. Without an extension workflow a video is continued by workflow, from its last frame.`)
    if (wf.end) throw new Error(`"${name}" takes an end picture ({{lastImage}}), and a part that continues a video is given none.`)
    return
  }
  if (wf.continues) throw new Error(`"${name}" continues a video ({{previous}}), and there is none when a video starts or ends on a picture. Set it as extendWorkflow: it then runs for every part after the first.`)
  if (slot === 'workflow' && wf.end) throw new Error(`"${name}" takes an end picture ({{lastImage}}), so every video would need one. Set it as endWorkflow: it then runs when the owner picks an end picture, and workflow runs otherwise.`)
  if (slot === 'endWorkflow' && !wf.end) throw new Error(`"${name}" has no {{lastImage}} placeholder, so it cannot be the workflow for videos with an end picture.`)
}

// ---------- the numbers of a video ----------

/** The most frames of the part before that an extension workflow is handed, or repeats. */
const MAX_CONTEXT = 128

const within = (n: unknown, min: number, max: number, fallback: number): number => (typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback)
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** The limits of the numbers of a profile: lowest, highest, and whether it is a whole number. */
const LIMITS = {
  megapixels: [0.1, 2.5, false],
  sizeStep: [2, 64, true],
  // up to the longest clip of a whole video in one render: the settings as a video sees them (videoSettingsFor) are read
  // through here again, so a model's own clip length is held to MAX_VIDEO_SECONDS where it is typed in, not here
  seconds: [1, MAX_CLIP_SECONDS, false],
  fps: [1, 60, false],
  // up to 32: a model's frame grid can be wider than 16 (MiniMax H3 counts in 17s)
  frameStep: [1, 32, true],
  timeoutMinutes: [1, MAX_VIDEO_TIMEOUT, false],
  interpolationFactor: [2, 8, true]
} as const

const limited = (key: keyof typeof LIMITS, n: unknown, fallback: number): number => {
  const [min, max, whole] = LIMITS[key]
  const value = within(n, min, max, fallback)
  return whole ? Math.round(value) : value
}

function cleanProfile(v: Partial<VideoProfile> | undefined, timeout = 45): VideoProfile {
  return {
    workflow: text(v?.workflow),
    endWorkflow: text(v?.endWorkflow),
    extendWorkflow: text(v?.extendWorkflow),
    extendContext: Math.round(within(v?.extendContext, 1, MAX_CONTEXT, 16)),
    extendOverlap: Math.round(within(v?.extendOverlap, 0, MAX_CONTEXT, 16)),
    megapixels: limited('megapixels', v?.megapixels, 0.4),
    sizeStep: limited('sizeStep', v?.sizeStep, 16),
    seconds: limited('seconds', v?.seconds, 5),
    fps: limited('fps', v?.fps, 16),
    frameStep: limited('frameStep', v?.frameStep, 4),
    negative: text(v?.negative),
    timeoutMinutes: limited('timeoutMinutes', v?.timeoutMinutes, timeout),
    interpolation: text(v?.interpolation),
    interpolationFactor: limited('interpolationFactor', v?.interpolationFactor, 2),
    variants: cleanVariants(v?.variants)
  }
}

/**
 * The variants of a profile as they can be used: each a workflow by a name the library could hold,
 * each workflow once, a value of its own only where one is given and inside the limits of a profile's.
 * One without a condition is kept (it is being written in Settings) and never picked.
 */
function cleanVariants(list: unknown): VideoVariant[] {
  const out: VideoVariant[] = []
  for (const raw of Array.isArray(list) ? list : []) {
    const v = (raw ?? {}) as Partial<VideoVariant>
    const workflow = text(v.workflow)
    if (!NAME.test(workflow) || out.some((x) => x.workflow === workflow)) continue
    const variant: VideoVariant = { workflow, when: text(v.when).replace(/\s+/g, ' ').slice(0, 600) }
    for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) if (typeof v[key] === 'number' && Number.isFinite(v[key])) variant[key] = limited(key, v[key], 0)
    if (typeof v.negative === 'string') variant.negative = text(v.negative)
    if (typeof v.interpolation === 'string') variant.interpolation = text(v.interpolation)
    out.push(variant)
    if (out.length >= MAX_VIDEO_VARIANTS) break
  }
  return out
}

/** A video workflow with values of its own, as a ruleset holds it (RulesetVideo), inside what a render can use; undefined when it names no workflow. */
export function cleanVariantValues(raw: unknown): Omit<VideoVariant, 'when'> | undefined {
  const [v] = cleanVariants([raw])
  if (!v) return undefined
  const { when: _when, ...values } = v
  return values
}

/**
 * A variant as the profile it comes to: its workflow, its own values where it has them and the
 * profile's elsewhere. It has no workflow for an end picture and none that continues a video (those
 * of the profile belong to the profile's model), and no variants of its own.
 */
export function variantProfile(p: VideoProfile, variant: VideoVariant): VideoProfile {
  const { workflow } = variant
  const values = Object.fromEntries(Object.entries(variant).filter(([key, value]) => key !== 'workflow' && key !== 'when' && value !== undefined)) as Partial<VideoProfile>
  return cleanProfile({ ...p, ...values, workflow, endWorkflow: '', extendWorkflow: '', variants: [] }, p.timeoutMinutes)
}

/**
 * The video settings with other values in the profile that makes this picture's video (its
 * alternate's profile when that has a workflow, else the standard one): a variant put where
 * the profile's own workflow stands, or numbers that are being tried. Like videoSettingsFor, this is
 * how everything that reads "the profile of this picture" comes to read it without knowing. Never
 * save this object.
 */
export function withProfileValues(v: VideoSettings, alternate: string | undefined, values: Partial<VideoProfile>): VideoSettings {
  const c = cleanVideoSettings(v)
  // a value that is not given is the profile's: laid over as undefined it would become the default of its kind
  const given = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Partial<VideoProfile>
  const own = alternate ? c.byAlternate[alternate] : undefined
  return own?.workflow
    ? { ...c, byAlternate: { ...c.byAlternate, [alternate!]: cleanProfile({ ...own, ...given }, own.timeoutMinutes) } }
    : { ...c, ...cleanProfile({ ...c, ...given }, c.timeoutMinutes) }
}

/** An alternate's name as a key of byAlternate: a tag's name (lower case, letters, digits and hyphens), never "standard". */
const ALTERNATE_KEY = /^[a-z0-9][a-z0-9-]{0,39}$/
export const isAlternateSlot = (name: string): boolean => ALTERNATE_KEY.test(name) && name !== 'standard'

/** The profiles of the alternates, each cleaned; an entry under a name no alternate can have is dropped. */
function cleanByAlternate(raw: unknown): Record<string, VideoProfile> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>)
      .filter(([name, p]) => isAlternateSlot(name) && !!p && typeof p === 'object')
      .map(([name, p]) => [name, cleanProfile(p as Partial<VideoProfile>)])
  )
}

/**
 * The video settings with every number inside what a render can use. Applied where they are saved and where they are used.
 * The high quality profile of before 2026-12-13 is kept only while it still holds something, for legacy.ts to move.
 */
export function cleanVideoSettings(v: Partial<VideoSettings> | undefined): VideoSettings {
  const old = !!v?.high?.workflow?.trim() || !!v?.high?.variants?.length
  return {
    ...cleanProfile(v),
    byAlternate: cleanByAlternate(v?.byAlternate),
    parts: Math.round(within(v?.parts, 1, MAX_VIDEO_PARTS, 1)),
    split: v?.split === true,
    highLength: highLengthOf(v),
    ...(old ? { high: cleanProfile(v?.high, 90) } : {})
  }
}

/**
 * The video settings as they are saved: each profile's clip length is what its model makes in one go,
 * no more than MAX_VIDEO_SECONDS. (cleanVideoSettings lets a longer clip through, since the settings
 * as a video sees them, a whole video in one render or high quality, are read through it again.)
 * Changes the object it is given, and gives it back.
 */
export function heldToClipLength(v: VideoSettings): VideoSettings {
  for (const p of profilesOf(v)) p.seconds = Math.min(MAX_VIDEO_SECONDS, p.seconds)
  return v
}

/**
 * The names of the profiles, as settings and tools say them: "standard", or an alternate's name (the
 * profile of its videos, video.byAlternate).
 */
export type VideoSlot = string
export const STANDARD_SLOT = 'standard'

/** The profiles there are by name: the standard one, then each alternate's that the settings hold. */
export const slotsOf = (v: VideoSettings): VideoSlot[] => [STANDARD_SLOT, ...Object.keys(v.byAlternate ?? {})]

/** One profile of the video settings by its name; an alternate without one has an empty profile (its videos are the standard profile's). */
export const profileOf = (v: VideoSettings, slot: VideoSlot): VideoProfile => (slot === STANDARD_SLOT ? v : (v.byAlternate?.[slot] ?? cleanProfile(undefined)))

/** Every profile there is: for what has to be done to each (a slot check, the numbers kept with a workflow). */
export const profilesOf = (v: VideoSettings): VideoProfile[] => [v, ...Object.values(v.byAlternate ?? {})]

/** The video settings with one profile replaced. */
export function withProfile(v: VideoSettings, slot: VideoSlot, profile: VideoProfile): VideoSettings {
  return slot === STANDARD_SLOT ? { ...v, ...profile } : { ...v, byAlternate: { ...v.byAlternate, [slot]: profile } }
}

/**
 * The video settings as a new video of that quality and length sees them. A video of several clip
 * lengths (parts: the turn's own, else the setting) is made in one render unless split says to make
 * it in parts: then both profiles are that many times as long and parts becomes 1. High quality
 * makes both profiles so many times as long again (highLength). Each is waited for that much longer.
 * So everything that reads "the profile of this picture" (the frames of the clip, the length a
 * reply, a direction, a prompt and a spoken line are written for) and "the parts of a new video"
 * (parts) reads what is made without knowing of it. A workflow that comes to stand where a
 * profile's does afterwards (a ruleset's, variantProfile) brings values of its own, which were set
 * for one clip of a standard video: lengthen those the same way (clipTimes, stretched) before they
 * are laid over. A video that is made longer (a part added to one there is) is one clip: give parts 1.
 * Read again without a quality or parts, the object is as it was (its parts is 1, or split is on).
 * Never save this object.
 */
export function videoSettingsFor(v: Partial<VideoSettings> | undefined, quality?: VideoQuality, parts?: number): VideoSettings {
  const c = cleanVideoSettings(parts === undefined ? v : { ...v, parts })
  const making = videoMaking(c, quality)
  const out = { ...c, parts: making.parts }
  if (making.times === 1) return out
  const byAlternate = Object.fromEntries(Object.entries(c.byAlternate).map(([name, p]) => [name, stretched(p, making.times)]))
  return { ...out, ...stretched({ seconds: c.seconds, timeoutMinutes: c.timeoutMinutes }, making.times), byAlternate }
}

/** How many times as long as its workflow is set to one clip of a new video of that quality and length is (videoSettingsFor): for the values a ruleset's workflow has of its own. */
export const clipTimes = (v: Partial<VideoSettings> | undefined, quality?: VideoQuality, parts?: number): number => videoMaking(cleanVideoSettings(parts === undefined ? v : { ...v, parts }), quality).times

/** Frame size for a picture: its shape at the video size, both sides on the model's step. */
export function videoSize(p: VideoProfile, width: number, height: number): [number, number] {
  const c = cleanProfile(p)
  const k = Math.sqrt((c.megapixels * 1024 * 1024) / (width * height))
  const side = (n: number): number => Math.max(c.sizeStep * 4, Math.round((n * k) / c.sizeStep) * c.sizeStep)
  return [side(width), side(height)]
}

/** How many frames the length comes to: a multiple of the model's frame step, plus the first frame. */
export function videoFrameCount(p: VideoProfile): number {
  const c = cleanProfile(p)
  return Math.max(c.frameStep, Math.round((c.seconds * c.fps) / c.frameStep) * c.frameStep) + 1
}

/** The highest rate ComfyUI's CreateVideo builds a video at. */
const MAX_FPS = 120

/**
 * The interpolation a profile comes to: nothing when it is off, and never more frames than a video
 * can be played at (a factor of 8 on 24 fps would be 192 a second; it becomes 5, for 120).
 */
export function interpolationOf(p: VideoProfile): { model: string; factor: number } | undefined {
  const c = cleanProfile(p)
  const factor = Math.min(c.interpolationFactor, Math.floor(MAX_FPS / c.fps))
  return c.interpolation && factor >= 2 ? { model: c.interpolation, factor } : undefined
}

/**
 * Said before a video is sampled, not after: the interpolation model has to be one ComfyUI lists.
 * When ComfyUI does not answer, the render that follows says so.
 */
export async function checkInterpolation(settings: Settings, model: string): Promise<void> {
  const lists = await comfy.modelLists(settings).catch(() => undefined)
  if (lists && !lists.interpolation.includes(model))
    throw new Error(
      lists.interpolation.length
        ? `The frame interpolation model "${model}" is not in ComfyUI's models/frame_interpolation folder (it lists ${lists.interpolation.join(', ')}). Pick one in Settings → Video, or turn interpolation off there.`
        : `Frame interpolation is on, but ComfyUI lists no model for it: models/frame_interpolation is empty, or this ComfyUI has no node for it (FrameInterpolationModelLoader). Turn it off in Settings → Video, or add a model.`
    )
}

// ---------- what a saved video is ----------

/**
 * Frame count and frame rate of an MP4, read from its sample table. The app asks for a number of
 * frames at a rate; a workflow may put out something else (frame interpolation after sampling), and
 * the record of a video says what is in the file. sound: the file has a sound track. Undefined for
 * anything this cannot read.
 */
export function probeMp4(file: Buffer): { frames: number; fps: number; sound: boolean } | undefined {
  try {
    // the boxes inside [from, to): each is a 4-byte size, a 4-byte type, then its body
    const boxes = (from: number, to: number): { type: string; start: number; end: number }[] => {
      const out: { type: string; start: number; end: number }[] = []
      for (let p = from; p + 8 <= to; ) {
        let size = file.readUInt32BE(p)
        let head = 8
        if (size === 1) {
          size = Number(file.readBigUInt64BE(p + 8))
          head = 16
        } else if (size === 0) size = to - p
        if (size < head || p + size > to) break
        out.push({ type: file.toString('latin1', p + 4, p + 8), start: p + head, end: p + size })
        p += size
      }
      return out
    }
    const inside = (b: { start: number; end: number } | undefined, type: string): { start: number; end: number } | undefined => (b ? boxes(b.start, b.end).find((x) => x.type === type) : undefined)
    const moov = boxes(0, file.length).find((b) => b.type === 'moov')
    const traks = moov ? boxes(moov.start, moov.end).filter((b) => b.type === 'trak') : []
    // what a track holds is the handler type of its media: 'vide' for pictures, 'soun' for sound
    const handler = (trak: { start: number; end: number }): string => {
      const hdlr = inside(inside(trak, 'mdia'), 'hdlr')
      return hdlr ? file.toString('latin1', hdlr.start + 8, hdlr.start + 12) : ''
    }
    const sound = traks.some((t) => handler(t) === 'soun')
    for (const trak of traks) {
      const mdia = inside(trak, 'mdia')
      if (handler(trak) !== 'vide') continue
      const mdhd = inside(mdia, 'mdhd')
      const stts = inside(inside(inside(mdia, 'minf'), 'stbl'), 'stts')
      if (!mdhd || !stts) continue
      const timescale = file.readUInt32BE(mdhd.start + (file[mdhd.start] === 1 ? 20 : 12))
      let frames = 0
      let ticks = 0
      for (let i = 0, n = file.readUInt32BE(stts.start + 4); i < n; i++) {
        const count = file.readUInt32BE(stts.start + 8 + i * 8)
        frames += count
        ticks += count * file.readUInt32BE(stts.start + 12 + i * 8)
      }
      if (frames > 0 && ticks > 0 && timescale > 0) return { frames, fps: Number(((frames * timescale) / ticks).toFixed(3)), sound }
    }
  } catch {
    /* not an MP4 this reads */
  }
  return undefined
}

// ---------- a render ----------

export interface VideoJob {
  workflow: string
  prompt: string
  negative: string
  seed: number
  width: number
  height: number
  frames: number
  fps: number
  timeoutMinutes: number
  /** Frame interpolation after sampling (interpolationOf); absent = the video is what the workflow saved. */
  interpolation?: { model: string; factor: number }
  /**
   * What makes every part after the first (extensionOf); absent = workflow again, from the last frame
   * of the part before. context: the frames of that part it continues from. overlap: the frames at
   * the start of what it saves that repeat them.
   */
  extend?: { workflow: string; context: number; overlap: number }
  /**
   * The sound the video is given (sound.ts): made by this job's workflow once the pictures are
   * finished, and laid under them. Absent = the video has the sound its parts came with, or none.
   */
  sound?: sounds.SoundJob
}

/** The extension a profile comes to: nothing without an extension workflow. */
export function extensionOf(p: VideoProfile): VideoJob['extend'] {
  const c = cleanProfile(p)
  return c.extendWorkflow ? { workflow: c.extendWorkflow, context: c.extendContext, overlap: c.extendOverlap } : undefined
}

export interface VideoRun {
  /** How far the whole video is, 0 to 1: every part, the join and the interpolation, each by the time it is expected to take. */
  onProgress: comfy.ProgressFn
  /** Sampling is over and the parts are being joined. */
  onJoining?: () => void
  /** Sampling is over and the frames in between are being drawn. */
  onInterpolating?: () => void
  /** Sampling is over and the sound is being made (a job with sound). */
  onSounding?: () => void
  /** A graph to run in place of the adopted sound workflow (job.sound.workflow): the lab trying one. */
  soundTemplate?: Graph
  /** The sound is what is asked for (new sound for a video that exists): a sound that fails is a failure, not a note on a silent video. */
  soundOnly?: boolean
  /** Preview frames while it samples (only asked for when given, and when live preview is on in Settings). */
  onPreview?: comfy.PreviewFn
  signal?: AbortSignal
  /** The picture the video is to end on: for a workflow with {{lastImage}}. */
  lastPicture?: Buffer
  /**
   * A line said in the video: for a workflow with {{speech}} (the sound of it, already spoken) or
   * {{speechText}} (the words). It belongs to the first part; without one such a workflow is given
   * silence. audio is absent when the workflow only takes the words: nothing was spoken then.
   */
  speech?: { text: string; audio?: comfy.AudioFile }
  /** A graph to run in place of the adopted workflow of that name (the lab trying one before it is adopted). */
  template?: Graph
  /** The same for the extension workflow (job.extend.workflow). */
  extendTemplate?: Graph
  /** Set by this module for a part that continues a video: the part before, and how many of its last frames to continue from. */
  previous?: { video: comfy.VideoFile; context: number }
  /** A part came out other than asked (madeAsAsked): makeVideo and extendVideo put it into the note of what they made. */
  onNote?: (note: string) => void
}

/** Runs a video job's workflow on a picture (PNG bytes) and resolves with the video it saved: one part, not interpolated. */
export async function renderVideoJob(settings: Settings, job: VideoJob, picture: Buffer, run: VideoRun): Promise<comfy.VideoFile> {
  const wf = run.template ? { name: job.workflow, graph: checkVideoWorkflow(run.template) } : await loadVideoWorkflow(job.workflow)
  const wantsEnd = takesEnd(wf.graph)
  if (wantsEnd && !run.lastPicture) throw new Error(`The video workflow "${wf.name}" takes an end picture ({{lastImage}}) and none was given.`)
  if (!wantsEnd && run.lastPicture) throw new Error(`The video workflow "${wf.name}" has no {{lastImage}} placeholder, so it cannot end on a picture.`)
  const continues = continuesVideo(wf.graph)
  if (continues && !run.previous) throw new Error(`The video workflow "${wf.name}" continues a video ({{previous}}) and there is none to continue. It belongs in the extension slot of the profile (Settings → Video, "Continuing a video").`)
  if (!continues && run.previous) throw new Error(`The video workflow "${wf.name}" has no {{previous}} placeholder, so it cannot continue a video from its last frames.`)
  // a clip longer than its model makes on this PC is not queued (a graph that is tried in place of an adopted one keeps that one's limit)
  const record: Pick<VideoWorkflowInfo, 'longestFrames'> | undefined = run.template ? await loadVideoWorkflow(job.workflow).catch(() => undefined) : (wf as VideoWorkflow)
  const words = record && tooLong({ name: wf.name, longestFrames: record.longestFrames }, job.frames, job.fps)
  if (words) throw new Error(words)
  const values: Partial<Record<keyof typeof VIDEO_VALUES, unknown>> = {
    image: await comfy.uploadImage(settings, picture),
    prompt: job.prompt,
    negative: withNegativeFloor(job.negative),
    seed: job.seed,
    width: job.width,
    height: job.height,
    frames: job.frames,
    fps: job.fps,
    seconds: Number(((job.frames - 1) / job.fps).toFixed(3))
  }
  if (run.lastPicture) values.lastImage = await comfy.uploadImage(settings, run.lastPicture)
  // A line said in the video: its sound for a graph that takes one, and silence of the clip's length when nothing
  // is said, so that the graph's LoadAudio always has a file.
  const used = placeholdersOf(wf.graph)
  if (used.includes('speech')) values.speech = await comfy.uploadAudio(settings, run.speech?.audio ?? silence((job.frames - 1) / job.fps))
  if (used.includes('speechText')) values.speechText = run.speech?.text ?? ''
  if (run.previous) {
    const { video, context } = run.previous
    // where the last frames begin is arithmetic on the frame count, and the count is read from the file
    const frames = probeMp4(video.data)?.frames
    if (!frames) throw new Error(`The part to continue from is a .${video.ext} file whose frame count the app cannot read. A workflow whose videos are to be continued has to save mp4 (SaveVideo, format mp4).`)
    const contextFrames = Math.min(Math.max(1, Math.round(context)), frames)
    values.previous = await comfy.uploadFile(settings, video.data, video.ext, video.ext === 'webm' ? 'video/webm' : 'video/mp4')
    values.previousFrames = frames
    values.contextFrames = contextFrames
    values.contextStart = frames - contextFrames
  }
  // "@img-007" is the lab's way to name a session image; an adopted workflow has the placeholder instead
  const graph = await fill(wf.graph, values, async (id) => {
    throw new Error(`The video workflow "${wf.name}" names a lab image (${id}) where the picture goes. Use the placeholder "{{image}}" there.`)
  })
  const made = await comfy.renderVideo(settings, graph, run.onProgress, run.signal, job.timeoutMinutes, run.onPreview, partKey(job))
  // not as long, or not at the rate, it was asked for: said with the video (a part that continues another may repeat
  // frames of it, and a graph that draws frames in between saves more of them: neither is held to the count)
  if (!run.previous && !interpolates(wf.graph)) {
    const note = madeAsAsked(wf.name, wf.graph, job, probeMp4(made.data))
    if (note) run.onNote?.(note)
  }
  return made
}

/** So many seconds of silence, as a sound file (WAV, 16 kHz, one channel): what a graph that takes a spoken line is given when nothing is said. */
function silence(seconds: number): comfy.AudioFile {
  const rate = 16000
  const samples = Math.max(rate / 2, Math.round(seconds * rate))
  const data = Buffer.alloc(44 + samples * 2)
  data.write('RIFF', 0, 'latin1')
  data.writeUInt32LE(36 + samples * 2, 4)
  data.write('WAVEfmt ', 8, 'latin1')
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20) // PCM
  data.writeUInt16LE(1, 22) // one channel
  data.writeUInt32LE(rate, 24)
  data.writeUInt32LE(rate * 2, 28)
  data.writeUInt16LE(2, 32)
  data.writeUInt16LE(16, 34)
  data.write('data', 36, 'latin1')
  data.writeUInt32LE(samples * 2, 40)
  return { data, ext: 'wav' }
}

// ---------- one bar over everything a video takes ----------

/** What a part is, for the times kept of it (timing.ts): the workflow, the frame size and the number of frames. */
const partKey = (job: VideoJob): string => `video:${job.workflow}:${job.width}x${job.height}:${job.frames}`
/** The same for what follows sampling: so many parts joined, or joined with the frames in between drawn. */
const finishKey = (job: VideoJob, parts: number, interpolated: boolean): string =>
  `video:finish:${parts}:${interpolated && job.interpolation ? `${job.interpolation.model}x${job.interpolation.factor}` : 'join'}:${job.width}x${job.height}:${job.frames}`

/**
 * What the stages of making a video are expected to take, in the order they run: for each new part
 * the last frame of the part before (not for the first part of a new video) and the part itself,
 * then the join and the interpolation when there is one. Each is what it took the last time, and a
 * guess until it has run once. existing: the parts a video has that is being made longer.
 */
function stageSeconds(job: VideoJob, count: number, existing = 0): number[] {
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    const later = existing + i > 0
    if (later) out.push(timing.expected(comfy.LAST_FRAME_KEY, 3))
    out.push(timing.expected(partKey(later && job.extend ? { ...job, workflow: job.extend.workflow } : job), 90))
  }
  return [...out, ...finishSeconds(job, existing + count)]
}

/**
 * The three stages that follow sampling, in the order finishVideo runs them, each at what it is
 * expected to take and at nothing when it does not run: the parts joined for the sound model to
 * watch, the sound, and the video as it is kept (joined, interpolated, the sound laid under it).
 */
function finishSeconds(job: VideoJob, parts: number): [number, number, number] {
  const length = (parts * (job.frames - 1)) / job.fps
  return [
    job.sound && parts > 1 ? timing.expected(finishKey(job, parts, false), 6) : 0,
    job.sound ? timing.expected(sounds.soundKey(job.sound, length), 30) : 0,
    parts > 1 || job.interpolation || job.sound ? timing.expected(finishKey(job, parts, !!job.interpolation), job.interpolation ? 30 : 6) : 0
  ]
}

/** What making a video is expected to take, in seconds: for the share of a bar that a video gets beside what comes before it. */
export const expectedSeconds = (job: VideoJob, count: number, existing = 0): number => stageSeconds(job, count, existing).reduce((a, b) => a + b, 0)

/** One part of a video that is made in several: what it shows, and the seed it is sampled with. */
export interface PartPlan {
  prompt: string
  seed: number
}

/** A video as the app shows it. */
export interface MadeVideo {
  whole: comfy.VideoFile
  /**
   * What the workflow saved for this video, part by part in order (for a longer version of a video:
   * the new part only), when the video is not that file itself: it was interpolated or joined. They
   * are kept, so that a longer version can be made from the originals.
   */
  parts?: comfy.VideoFile[]
  /** For each of parts: how many frames at its start repeat the part before and were left out at the join (VideoPart.skip). */
  skips?: number[]
  /** Frames out per sampled frame, when the frames were interpolated. */
  interpolated?: number
  /** The sound the job asked for was made and is in the video. */
  sounded?: boolean
  /** The video is there, but not as asked: said with it. */
  note?: string
}

/**
 * One video of the parts as their workflow saved them: joined when there are several, interpolated
 * when the job says so, the sound laid under it when the job asks for sound, all in one graph, so a
 * frame is decoded and encoded again once. An interpolation that fails costs the smoothness and not
 * the video that was sampled for minutes: the parts are then joined as they are, with a note. The
 * same holds for a sound that fails: the video is kept, silent, with a note (unless the sound is
 * what was asked for: run.soundOnly).
 *
 * The sound comes first, because it is made to the pictures: the sound workflow is given the video
 * as it will be seen (the parts joined, when there are several; not interpolated, which changes
 * nothing a sound model looks at). That join is for the model's eyes only: the video that is kept
 * is made from the parts again, with the sound in it.
 *
 * bar: the progress of the three stages of finishSeconds, by their place in it.
 */
async function finishVideo(
  settings: Settings,
  job: VideoJob,
  parts: comfy.VideoFile[],
  run: VideoRun,
  skips: number[],
  bar: (stage: 0 | 1 | 2) => comfy.ProgressFn
): Promise<Pick<MadeVideo, 'whole' | 'interpolated' | 'sounded' | 'note'>> {
  const first = probeMp4(parts[0].data)
  const notes: string[] = []
  const said = (e: unknown): string => (e instanceof Error ? e.message : String(e))
  let audio: comfy.AudioFile | undefined
  // Sound that every video gets is for the videos that have none: a part that came out of its workflow
  // with sound (a video model that makes sound with its pictures) keeps that sound.
  const hasOwn = !!job.sound?.ifSilent && parts.every((p) => probeMp4(p.data)?.sound)
  if (job.sound && !hasOwn) {
    run.onSounding?.()
    try {
      const watched = parts.length > 1 ? await comfy.joinVideos(settings, parts, { signal: run.signal, skips, onProgress: bar(0), key: finishKey(job, parts.length, false) }) : parts[0]
      bar(0)(1)
      const seen = probeMp4(watched.data)
      audio = await sounds.videoSound(
        settings,
        job.sound,
        watched,
        { frames: seen?.frames ?? (job.frames - 1) * parts.length + 1, fps: seen?.fps ?? job.fps },
        { signal: run.signal, onProgress: bar(1), template: run.soundTemplate }
      )
      bar(1)(1)
    } catch (e) {
      if (run.signal?.aborted || run.soundOnly) throw e
      notes.push(`The sound was left out (${said(e)}).`)
    }
  }
  // Parts that came out of their workflow with sound of their own keep it across the join, when every
  // part has it and nothing was made to take its place.
  const ownSound = !audio && first && parts.every((p) => probeMp4(p.data)?.sound) ? { fps: first.fps } : undefined
  const sound = { audio, ownSound }
  const done = { sounded: audio ? true : undefined }
  const note = (): string | undefined => notes.join(' ') || undefined
  const plain = async (): Promise<comfy.VideoFile> =>
    parts.length > 1 || audio ? comfy.joinVideos(settings, parts, { signal: run.signal, skips, ...sound, onProgress: bar(2), key: finishKey(job, parts.length, false) }) : parts[0]
  if (!job.interpolation) {
    if (parts.length > 1) run.onJoining?.()
    return { whole: await plain(), ...done, note: note() }
  }
  run.onInterpolating?.()
  // the rate the parts play at is in the file (a workflow need not save at the rate it was asked for)
  const fps = first?.fps ?? job.fps
  const factor = Math.min(job.interpolation.factor, Math.floor(MAX_FPS / fps))
  try {
    if (factor < 2) throw new Error(`the video already plays at ${fps} frames per second`)
    const whole = await comfy.joinVideos(settings, parts, {
      signal: run.signal,
      skips,
      ...sound,
      interpolation: { model: job.interpolation.model, factor, fps },
      onProgress: bar(2),
      key: finishKey(job, parts.length, true)
    })
    return { whole, interpolated: factor, ...done, note: note() }
  } catch (e) {
    if (run.signal?.aborted) throw e
    notes.push(`Frame interpolation was left out (${said(e)}): the video is as it was sampled.`)
    return { whole: await plain(), ...done, note: note() }
  }
}

/**
 * The part of a video that follows `before`, and how many frames at its start repeat it. With an
 * extension workflow (job.extend) that workflow is given the part before and continues from its last
 * frames; without one the job's own workflow runs again from the last frame, a still picture.
 * onFrame: the progress of taking that frame out; run.onProgress is the progress of the part.
 */
async function nextPart(settings: Settings, job: VideoJob, before: comfy.VideoFile, run: VideoRun, onFrame?: comfy.ProgressFn): Promise<{ part: comfy.VideoFile; skip: number }> {
  const from = await comfy.lastFrame(settings, before, run.signal, onFrame)
  onFrame?.(1)
  // the line of a video is said in its first part: a part that follows is given none
  if (!job.extend) return { part: await renderVideoJob(settings, job, from, { ...run, previous: undefined, speech: undefined }), skip: 1 }
  const part = await renderVideoJob(settings, { ...job, workflow: job.extend.workflow }, from, { ...run, template: run.extendTemplate, previous: { video: before, context: job.extend.context }, speech: undefined })
  // The frames it repeats are left out at the join, and something has to be left of it. Said here, where the numbers are
  // known: the join itself would quietly keep one frame.
  const frames = probeMp4(part.data)?.frames
  if (frames !== undefined && job.extend.overlap >= frames)
    throw new Error(
      `The extension workflow "${job.extend.workflow}" saved ${frames} frames, and the profile says that the first ${job.extend.overlap} of them repeat the part before: nothing new would be left. Lower "frames it repeats" in Settings → Video, or have the workflow save its new frames after the ones it was given.`
    )
  return { part, skip: job.extend.overlap }
}

/**
 * Makes a video of a picture: the job's workflow, then the frame interpolation the job asks for.
 * The progress is one bar over all of it, each stage by the time it is expected to take (stageSeconds).
 *
 * more: the video is made in several parts in one go. The job is the first part; each further part
 * continues the part before it (nextPart), with its own prompt and seed, and all of them are joined
 * (and interpolated) once at the end. onPart says which part is being sampled.
 */
export async function makeVideo(settings: Settings, job: VideoJob, picture: Buffer, given: VideoRun & { onPart?: (part: number, of: number) => void }, more: PartPlan[] = []): Promise<MadeVideo> {
  const { run, noted } = withNotes(given)
  if (!more.length && !job.interpolation && !job.sound) return noted({ whole: await renderVideoJob(settings, job, picture, run) })
  // in several parts: a later part's workflow too long for its clip is said before the first part is made
  if (more.length) await checkLength(job)
  return noted(await partsOfVideo(settings, job, picture, run, more))
}

/** A run whose parts' notes (VideoRun.onNote) are gathered, each once, and put before the note of what was made. */
function withNotes<R extends VideoRun>(given: R): { run: R; noted: <M extends MadeVideo>(made: M) => M } {
  const notes = new Set<string>()
  const run: R = {
    ...given,
    onNote: (n: string) => {
      notes.add(n)
      given.onNote?.(n)
    }
  }
  const noted = <M extends MadeVideo>(made: M): M => {
    const all = [...notes, ...(made.note ? [made.note] : [])]
    return all.length ? { ...made, note: all.join(' ') } : made
  }
  return { run, noted }
}

async function partsOfVideo(settings: Settings, job: VideoJob, picture: Buffer, run: VideoRun & { onPart?: (part: number, of: number) => void }, more: PartPlan[]): Promise<MadeVideo> {
  if (more.length && run.lastPicture) throw new Error('A video that ends on a picture is made in one part: only its last frame is given, and that belongs to the one part there is.')
  if (job.interpolation) await checkInterpolation(settings, job.interpolation.model)
  const plans: PartPlan[] = [{ prompt: job.prompt, seed: job.seed }, ...more]
  const parts: comfy.VideoFile[] = []
  const skips: number[] = []
  const bar = timing.meter(run.onProgress, stageSeconds(job, plans.length))
  let stage = 0
  for (const [i, plan] of plans.entries()) {
    if (run.signal?.aborted) throw new Error('Cancelled')
    run.onPart?.(i + 1, plans.length)
    const onFrame = i ? bar.stage(stage++) : undefined
    const how: VideoRun = { ...run, onProgress: bar.stage(stage++) }
    const next = i ? await nextPart(settings, { ...job, ...plan }, parts[i - 1], how, onFrame) : { part: await renderVideoJob(settings, { ...job, ...plan }, picture, { ...how, previous: undefined }), skip: 0 }
    how.onProgress(1)
    parts.push(next.part)
    skips.push(next.skip)
  }
  const done = await finishVideo(settings, job, parts, run, skips, (i) => bar.stage(stage + i))
  // one part, neither interpolated nor given sound after all: the video is the part, and there is nothing else to keep
  return done.whole === parts[0] ? done : { ...done, parts, skips }
}

/**
 * Makes a video longer: a new part continues the last one (nextPart: the extension workflow from its
 * last frames, or the workflow again from its last frame), and is joined to the parts there are.
 * parts are the originals, as their workflow saved them (never the interpolated video), so however
 * often a video is extended each frame is encoded again only once, and the frames in between are
 * drawn across the joins too. skips: for each of parts, the frames at its start that repeat the part
 * before (VideoPart.skip; 1 where none is given). The progress is one bar over the last frame, the
 * new part and the join, each by the time it is expected to take.
 */
export async function extendVideo(settings: Settings, job: VideoJob, parts: comfy.VideoFile[], given: VideoRun, skips: number[] = []): Promise<MadeVideo & { parts: comfy.VideoFile[]; skips: number[] }> {
  const { run, noted } = withNotes(given)
  return noted(await extendedVideo(settings, job, parts, run, skips))
}

async function extendedVideo(settings: Settings, job: VideoJob, parts: comfy.VideoFile[], run: VideoRun, skips: number[]): Promise<MadeVideo & { parts: comfy.VideoFile[]; skips: number[] }> {
  if (!parts.length) throw new Error('There is no video to extend.')
  if (job.interpolation) await checkInterpolation(settings, job.interpolation.model)
  const bar = timing.meter(run.onProgress, stageSeconds(job, 1, parts.length))
  const onPart = bar.stage(1)
  const { part, skip } = await nextPart(settings, job, parts[parts.length - 1], { ...run, onProgress: onPart }, bar.stage(0))
  onPart(1)
  // joined frame after frame at the rate of the first part: a part saved at another rate would play at the wrong speed
  const was = probeMp4(parts[0].data)?.fps
  const now = probeMp4(part.data)?.fps
  if (was && now && Math.abs(was - now) > 0.5)
    throw new Error(
      `The new part was saved at ${now} frames per second and the video so far at ${was}: the video workflow, or its frame rate, is not the one this video was made with, so the two would not play at the same speed. Make a new video of the picture instead.`
    )
  const before = parts.map((_, i) => (i ? (skips[i] ?? 1) : 0))
  return { ...(await finishVideo(settings, job, [...parts, part], run, [...before, skip], (i) => bar.stage(2 + i))), parts: [part], skips: [skip] }
}

/**
 * New sound for a video that exists: nothing is sampled. The sound workflow is given the video
 * again (job.sound: a new prompt and seed), and the video is put together again from its parts, as
 * their workflow saved them, with that sound under it. parts and skips as for extendVideo. A sound
 * that cannot be made is an error here, and the video stays as it was.
 */
export async function resoundVideo(settings: Settings, job: VideoJob, parts: comfy.VideoFile[], run: VideoRun, skips: number[] = []): Promise<MadeVideo> {
  if (!parts.length) throw new Error('There is no video to give sound to.')
  if (!job.sound) throw new Error('No sound workflow is set for videos.')
  if (job.interpolation) await checkInterpolation(settings, job.interpolation.model)
  const bar = timing.meter(run.onProgress, finishSeconds(job, parts.length))
  return finishVideo(
    settings,
    job,
    parts,
    { ...run, soundOnly: true },
    parts.map((_, i) => (i ? (skips[i] ?? 1) : 0)),
    (i) => bar.stage(i)
  )
}

/** What giving a video new sound is expected to take, in seconds (the bar of resoundVideo). */
export const expectedSoundSeconds = (job: VideoJob, parts: number): number => finishSeconds(job, parts).reduce((a, b) => a + b, 0)

// ---------- workflows that come in together (a model pack from a file: server/packfile.ts) ----------

/** A workflow's numbers as a file from somewhere else gives them: inside the limits of a profile's; undefined when it gives none. */
export function cleanNumbers(raw: unknown): VideoNumbers | undefined {
  const v = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<VideoProfile>) : undefined
  if (!v || !VIDEO_NUMBER_KEYS.some((k) => k !== 'negative' && typeof v[k] === 'number' && Number.isFinite(v[k]))) return undefined
  return numbersOf(cleanProfile(v))
}

/**
 * Adopts several workflows, all or none. Every graph is checked before one is written, and a write
 * that fails takes the ones before it out again. The answer's undo puts the library back as it was:
 * a copy that was replaced returns, a new one goes (for a caller whose own next step fails).
 */
export async function adoptTogether(list: { name: string; description: string; graph: unknown; numbers?: VideoNumbers }[]): Promise<{ undo: () => Promise<void> }> {
  for (const wf of list) {
    if (!NAME.test(wf.name)) throw new Error(`"${wf.name}" cannot be the name of a workflow: lowercase letters, digits and dashes, 2-41 characters.`)
    try {
      checkVideoWorkflow(wf.graph)
    } catch (e) {
      throw new Error(`The workflow "${wf.name}" cannot be run by the app: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  const before: { name: string; was?: string }[] = []
  const undo = async (): Promise<void> => {
    for (const b of before.reverse()) {
      if (b.was === undefined) await rm(fileOf(b.name), { force: true })
      else await writeFile(fileOf(b.name), b.was, 'utf8')
    }
    before.length = 0
  }
  try {
    for (const wf of list) {
      before.push({ name: wf.name, was: await readFile(fileOf(wf.name), 'utf8').catch(() => undefined) })
      await adoptVideoWorkflow(wf)
      // the numbers the file gives are the model's own, as the one who made the pack ran it
      if (wf.numbers) await save({ ...(await loadVideoWorkflow(wf.name)), numbers: wf.numbers, numbersFrom: 'everyday' })
    }
  } catch (e) {
    await undo().catch(() => undefined)
    throw e
  }
  return { undo }
}
