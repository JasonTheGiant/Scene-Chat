import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { LocalVoice, Settings, SoundKind, SoundSettings, SoundWorkflowInfo } from '../shared/types'
import { checkGraph, fill, placeholdersOf, type Graph } from '../lab/graph'
import * as comfy from './comfy'
import { libraryDir } from './store'

/**
 * The sound stage: sound made on the owner's own PC, by models ComfyUI runs.
 *
 * As with video (video.ts), the app does not know a sound model. It runs sound workflows: ComfyUI
 * graphs in API format with placeholders, in the form of the lab's saved workflows. Which model a
 * graph loads and how it works are the graph's business. The app's side is fixed and small: it fills
 * in the values below and takes the first sound file the graph saves. A change of model is a change
 * of workflow, not of code.
 *
 * There are two jobs, and so two kinds of workflow:
 *
 * - voice: a text spoken in a character's voice. This is what reads a reply aloud in place of
 *   ElevenLabs. The character's voice is whatever its card holds for it (Character.localVoice): a
 *   recording to clone, what is said in it, a description in words. The graph uses what its model takes.
 * - video: the sound of a video. It runs after the pictures are finished, on the video as it will be
 *   seen, with a prompt for what is to be heard; the app then lays the sound under the pictures
 *   (comfy.ts joinVideos, with ComfyUI's own nodes). A model that watches the video uses {{video}},
 *   one that only reads uses {{prompt}} and {{seconds}}.
 *
 * A workflow is adopted into the library (library/sound-workflows), like a video workflow: the app
 * runs its own copy, and a later edit of the lab's file changes nothing until it is adopted again.
 *
 * Two things the app does itself, with ComfyUI's own audio nodes and no model: it joins the pieces
 * of a text that was spoken in several runs (and turns a FLAC into an MP3), and it puts sound and
 * pictures into one file.
 */

/** What the app fills into a voice workflow, by placeholder name. A voice workflow must use text. */
export const VOICE_VALUES = {
  text: 'required. The words to speak, with the roleplay markup taken out. A long text arrives in pieces, one run each (the chunk setting), cut at sentence ends',
  voice: "a recording of the character's voice, uploaded: the name a LoadAudio node takes. For a model that clones a voice from a sample. A character without a recording cannot be spoken by a workflow that uses this",
  voiceText: 'what is said in that recording, word for word ("" when the card does not say)',
  description: "the character's voice in words (\"\" when the card has none): for a model that makes a voice from a description, or takes one as a style instruction. A workflow that uses this and not voice needs it",
  seed: 'a whole number: new for each text, and the same for every piece of one text'
} as const

/** What the app fills into a sound workflow for videos. It must use video or prompt (or both). */
export const VIDEO_SOUND_VALUES = {
  video: 'the finished video, without sound, uploaded as it will be seen: the name a LoadVideo node takes. For a model that watches the video and makes the sound to it',
  prompt: 'what is to be heard, written for this video by the rules in the sound.rules block',
  negative: 'the negative prompt of the sound (the video sound setting; "" when none is set)',
  seed: 'a whole number, new for each sound',
  seconds: 'the length of the video in seconds: the sound is to be this long. Sound that is longer is cut where the pictures end; shorter sound ends before they do',
  frames: 'how many frames the video has',
  fps: 'the rate the video plays at'
} as const

const VALUES: Record<SoundKind, Record<string, string>> = { voice: VOICE_VALUES, video: VIDEO_SOUND_VALUES }
export const SOUND_KINDS: SoundKind[] = ['voice', 'video']

export interface SoundWorkflow extends SoundWorkflowInfo {
  graph: Graph
}

const NAME = /^[a-z0-9][a-z0-9-]{1,40}$/
const dir = (): string => join(libraryDir(), 'sound-workflows')
const fileOf = (name: string): string => join(dir(), `${name}.json`)
const WHERE = 'Settings → Voice & sound'

/** Whether the app can run this graph as a sound workflow of that kind; the error says what to change. */
export function checkSoundWorkflow(raw: unknown, kind: SoundKind): Graph {
  const graph = checkGraph(raw)
  const used = placeholdersOf(graph)
  if (kind === 'voice' && !used.includes('text'))
    throw new Error('A voice workflow needs the placeholder "{{text}}" where the speech model takes the words to speak.')
  if (kind === 'video' && !used.includes('video') && !used.includes('prompt'))
    throw new Error('A sound workflow for videos needs "{{video}}" as the file of a LoadVideo node (a model that watches the video), or "{{prompt}}" where the model takes its text (one that only reads), or both.')
  const unknown = used.filter((p) => !(p in VALUES[kind]))
  if (unknown.length)
    throw new Error(`The app has no value for: ${unknown.join(', ')}. ${kind === 'voice' ? 'A voice workflow' : 'A sound workflow for videos'} is filled in with ${Object.keys(VALUES[kind]).join(', ')}. Anything else has to be a fixed value in the graph.`)
  return graph
}

const infoOf = (wf: SoundWorkflow): SoundWorkflowInfo => ({ name: wf.name, description: wf.description, adoptedAt: wf.adoptedAt, kind: wf.kind, placeholders: placeholdersOf(wf.graph) })

/** Copies a workflow into the library, where the app runs it from. Adopting a name again replaces that copy. */
export async function adoptSoundWorkflow(wf: { name: string; description: string; graph: unknown }, kind: SoundKind): Promise<SoundWorkflowInfo> {
  if (!NAME.test(wf.name)) throw new Error('A workflow name is lowercase letters, digits and dashes, 2-41 characters.')
  const graph = checkSoundWorkflow(wf.graph, kind)
  const adopted: SoundWorkflow = { name: wf.name, description: wf.description.trim().slice(0, 400), adoptedAt: new Date().toISOString(), kind, placeholders: placeholdersOf(graph), graph }
  await mkdir(dir(), { recursive: true })
  const tmp = `${fileOf(wf.name)}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(adopted, null, 2), 'utf8')
  await rename(tmp, fileOf(wf.name))
  return infoOf(adopted)
}

const isKind = (v: unknown): v is SoundKind => v === 'voice' || v === 'video'

/** kind: the job it is wanted for. A workflow of the other kind is refused, with what it is. */
export async function loadSoundWorkflow(name: string, kind?: SoundKind): Promise<SoundWorkflow> {
  let wf: SoundWorkflow | undefined
  if (NAME.test(name)) {
    try {
      wf = JSON.parse(await readFile(fileOf(name), 'utf8')) as SoundWorkflow
    } catch {
      /* said below */
    }
  }
  if (!wf?.graph || !isKind(wf.kind)) throw new Error(`The sound workflow "${name}" is not in the library. Adopt it again, or pick another in ${WHERE}.`)
  if (kind && wf.kind !== kind)
    throw new Error(kind === 'voice' ? `"${name}" makes the sound of a video, not speech: it cannot read a reply aloud.` : `"${name}" is a voice workflow: it speaks a text, and cannot make the sound of a video.`)
  return wf
}

export async function listSoundWorkflows(): Promise<SoundWorkflowInfo[]> {
  let names: string[] = []
  try {
    names = (await readdir(dir())).filter((n) => n.endsWith('.json')).sort()
  } catch {
    return []
  }
  const out: SoundWorkflowInfo[] = []
  for (const n of names) {
    try {
      const wf = JSON.parse(await readFile(join(dir(), n), 'utf8')) as SoundWorkflow
      if (NAME.test(wf.name) && wf.graph && isKind(wf.kind)) out.push(infoOf(wf))
    } catch {
      /* not a workflow file */
    }
  }
  return out
}

/** A workflow goes into the slot of its kind. Said when the slot is set, so the mistake does not wait for the first reply or video. */
export async function checkSoundSlot(kind: SoundKind, name: string): Promise<void> {
  if (!name) return
  // one that is no longer in the library is said when it is needed, not here
  const wf = await loadSoundWorkflow(name).catch(() => undefined)
  if (wf) await loadSoundWorkflow(name, kind)
}

// ---------- the settings ----------

const within = (n: unknown, min: number, max: number, fallback: number): number => (typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback)
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** The fewest characters a piece of spoken text has: a setting below it would cut sentences into words. */
const MIN_CHUNK = 40

/** The sound settings with every value inside what a run can use. Applied where they are saved and where they are used. */
export function cleanSoundSettings(v: Partial<SoundSettings> | undefined): SoundSettings {
  const chunk = Math.round(within(v?.voice?.chunk, 0, 5000, 0))
  return {
    voice: { workflow: text(v?.voice?.workflow), chunk: chunk > 0 ? Math.max(MIN_CHUNK, chunk) : 0, timeoutMinutes: within(v?.voice?.timeoutMinutes, 1, 120, 10) },
    video: { workflow: text(v?.video?.workflow), auto: v?.video?.auto !== false, negative: text(v?.video?.negative), timeoutMinutes: within(v?.video?.timeoutMinutes, 1, 240, 15) }
  }
}

// ---------- speech ----------

/**
 * A text in pieces of at most max characters, cut where a sentence ends (a sentence that is longer
 * than a piece by itself: at a comma, else between words). max 0: the text as one piece.
 */
export function chunksOf(spoken: string, max: number): string[] {
  const clean = spoken.trim()
  const limit = Math.round(max)
  if (!clean) return []
  if (!(limit > 0) || clean.length <= limit) return [clean]
  const sentences = clean
    .split(/(?<=[.!?…]["”’)]?)\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const out: string[] = []
  let piece = ''
  const close = (): void => {
    if (piece) out.push(piece)
    piece = ''
  }
  for (let sentence of sentences) {
    while (sentence.length > limit) {
      close()
      const head = sentence.slice(0, limit + 1)
      const comma = Math.max(head.lastIndexOf(', '), head.lastIndexOf('; '), head.lastIndexOf(': '))
      const space = head.lastIndexOf(' ')
      const cut = comma > limit * 0.4 ? comma + 1 : space > limit * 0.4 ? space : limit
      out.push(sentence.slice(0, cut).trim())
      sentence = sentence.slice(cut).trim()
    }
    if (piece && piece.length + 1 + sentence.length > limit) close()
    piece = piece ? `${piece} ${sentence}` : sentence
  }
  close()
  return out
}

/** A character's voice as a workflow is given it. */
export interface VoiceSource {
  sample?: comfy.AudioFile
  sampleText?: string
  description?: string
}

/**
 * What the spoken sound of a text depends on: the text, the workflow as it was adopted, the voice
 * and how the text is cut. The same key is the same sound, so it is not made twice.
 */
export function voiceKey(spoken: string, wf: Pick<SoundWorkflowInfo, 'name' | 'adoptedAt'>, voice: LocalVoice | undefined, chunk: number): string {
  return createHash('sha1')
    .update(JSON.stringify(['local', spoken, wf.name, wf.adoptedAt, voice?.sample ?? '', voice?.sampleText ?? '', voice?.description ?? '', chunk]))
    .digest('hex')
    .slice(0, 16)
}

/**
 * What a card lacks of what a voice workflow needs, or nothing: the recording, for a workflow that
 * clones one; the description, for a workflow that uses it and no recording. used: the workflow's
 * placeholders.
 */
export function voiceLacks(used: string[], voice: { sample?: unknown; description?: string }): 'recording' | 'description' | undefined {
  if (used.includes('voice')) return voice.sample ? undefined : 'recording'
  return used.includes('description') && !voice.description?.trim() ? 'description' : undefined
}

export interface SoundRun {
  onProgress?: comfy.ProgressFn
  signal?: AbortSignal
  /** A graph to run in place of the adopted workflow of that name (the lab trying one before it is adopted). */
  template?: Graph
}

export interface SpeakJob {
  workflow: string
  /** What is spoken, markup already taken out. */
  text: string
  voice: VoiceSource
  seed: number
  /** The most characters per run (SoundSettings.voice.chunk; 0 = all at once). */
  chunk: number
  timeoutMinutes: number
  /** Whose voice it is, for what is said when the card lacks what the workflow needs. */
  who?: string
}

/**
 * Speaks a text with a voice workflow and resolves with the sound: the file the workflow saved, or,
 * when the text was spoken in pieces or the file is not an MP3, the pieces joined as one MP3.
 */
export async function speak(settings: Settings, job: SpeakJob, run: SoundRun = {}): Promise<comfy.AudioFile> {
  const wf = run.template ? { name: job.workflow, graph: checkSoundWorkflow(run.template, 'voice') } : await loadSoundWorkflow(job.workflow, 'voice')
  const used = placeholdersOf(wf.graph)
  const who = job.who || 'This character'
  const lacks = voiceLacks(used, job.voice)
  if (lacks === 'recording') throw new Error(`${who} has no voice recording, and the voice workflow "${wf.name}" clones a voice from one. Add a recording in the character editor (Voice on this PC).`)
  if (lacks === 'description') throw new Error(`${who} has no voice description, and the voice workflow "${wf.name}" makes its voice from one. Describe the voice in the character editor (Voice on this PC).`)
  const pieces = chunksOf(job.text, job.chunk)
  if (!pieces.length) throw new Error('Nothing to speak')
  const sample = used.includes('voice') && job.voice.sample ? await comfy.uploadAudio(settings, job.voice.sample) : ''
  const spoken: comfy.AudioFile[] = []
  for (const [i, piece] of pieces.entries()) {
    if (run.signal?.aborted) throw new Error('Cancelled')
    const graph = await fill(wf.graph, { text: piece, voice: sample, voiceText: job.voice.sampleText?.trim() ?? '', description: job.voice.description?.trim() ?? '', seed: job.seed }, async (id) => {
      throw new Error(`The voice workflow "${wf.name}" names a lab file (${id}) where a value goes. Use a placeholder there.`)
    })
    // the pieces share the bar evenly: a piece is about as long as the next
    const onProgress = run.onProgress && ((p: number, info?: { sampling: boolean }): void => run.onProgress!((i + p) / pieces.length, info))
    spoken.push(await comfy.renderAudio(settings, graph, { onProgress, signal: run.signal, timeoutMinutes: job.timeoutMinutes, key: `voice:${wf.name}` }))
  }
  // one file every browser plays: several pieces are joined, and anything but an MP3 is made one
  return spoken.length === 1 && spoken[0].ext === 'mp3' ? spoken[0] : comfy.joinAudio(settings, spoken, { signal: run.signal })
}

// ---------- the sound of a video ----------

export interface SoundJob {
  workflow: string
  /** What is to be heard (written by the sound.rules block). */
  prompt: string
  negative: string
  seed: number
  timeoutMinutes: number
  /**
   * The sound is the one every video gets (SoundSettings.video.auto) and nobody asked for it on this
   * video: it is for a video that has none. A video whose parts came out of their workflow with sound
   * keeps that sound, and this job does not run (video.ts finishVideo).
   */
  ifSilent?: boolean
}

/**
 * What making a video's sound is, for the times kept of it (timing.ts): the workflow and how long the
 * video is, in whole seconds (the exact frame count is known only once the video is there, and the
 * time is asked for before).
 */
export const soundKey = (job: Pick<SoundJob, 'workflow'>, seconds: number): string => `sound:${job.workflow}:${Math.round(seconds)}s`

/**
 * Makes the sound of a finished video: the job's workflow, given the video as it will be seen and
 * what is known of it. Resolves with the sound file the workflow saved; laying it under the pictures
 * is the caller's (video.ts).
 */
export async function videoSound(settings: Settings, job: SoundJob, video: comfy.VideoFile, about: { frames: number; fps: number }, run: SoundRun = {}): Promise<comfy.AudioFile> {
  const wf = run.template ? { name: job.workflow, graph: checkSoundWorkflow(run.template, 'video') } : await loadSoundWorkflow(job.workflow, 'video')
  const used = placeholdersOf(wf.graph)
  const fps = about.fps > 0 ? about.fps : 16
  const graph = await fill(
    wf.graph,
    {
      video: used.includes('video') ? await comfy.uploadVideo(settings, video) : '',
      prompt: job.prompt,
      negative: job.negative,
      seed: job.seed,
      seconds: Number((about.frames / fps).toFixed(3)),
      frames: about.frames,
      fps
    },
    async (id) => {
      throw new Error(`The sound workflow "${wf.name}" names a lab file (${id}) where the video goes. Use the placeholder "{{video}}" there.`)
    }
  )
  return comfy.renderAudio(settings, graph, { onProgress: run.onProgress, signal: run.signal, timeoutMinutes: job.timeoutMinutes, key: soundKey(job, about.frames / fps) })
}
