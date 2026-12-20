import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import * as privatefiles from '../server/privatefiles'
import { dataDir, getSettings } from '../server/store'
import type { LabConfig } from '../shared/lab'

/**
 * The lab: an orchestrator model (OpenRouter, the owner's choice) that drives model downloads, LoRA
 * validation and test renders through tools, and judges the results itself. Everything it produces
 * (renders, conversations, notes) lives under the data folder, not in the repository. The one thing that
 * crosses into the repository is the ticket queue: engineering requests, with no images or prompts.
 */
export type { LabConfig } from '../shared/lab'

export const DEFAULT_CONFIG: LabConfig = {
  orchestratorModel: '',
  visionModel: '',
  clerkModel: '',
  civitaiHost: 'civitai.com',
  civitaiAdult: false,
  // '' = the folder ComfyUI itself says its models are in (modelsDirOfComfy); set to name another
  modelsDir: '',
  maxSteps: 40,
  maxRenders: 24,
  goOn: true,
  skipProviders: [],
  toolList: 'short',
  trialAskMinutes: 10,
  trialRelease: false
}

export const labDir = (): string => join(dataDir(), 'lab')
/** One folder per conversation: its record and the images it made. */
export const sessionsDir = (): string => join(labDir(), 'sessions')
/** The owner's standing preferences for the orchestrator, in their own words. */
export const briefFile = (): string => join(labDir(), 'brief.md')
/** What the orchestrator has learned, carried from run to run. */
export const notesFile = (): string => join(labDir(), 'notes.md')
/** In the repository (git-ignored), where the engineer reads them. */
export const ticketsDir = (): string => resolve(__dirname, '../../.lab/tickets')
/** Beside the tickets: graphs the orchestrator proved, as templates the engineer can read. */
export const workflowsDir = (): string => resolve(__dirname, '../../.lab/workflows')

// The notes and the brief are kept under names that say what the screen knows of them (server/privatefiles.ts):
// a note rated public is a line of notes.md, any other a line of notes-private.md; the brief is brief.md
// when it is rated safe, brief-private.md otherwise. These read and write them as one.
privatefiles.kept.lines.push(notesFile)

/** The notes, oldest first. */
export const readNotes = async (): Promise<string> => privatefiles.readLines(notesFile())
/** One note more. */
export async function appendNote(line: string): Promise<void> {
  await mkdir(labDir(), { recursive: true })
  privatefiles.appendLine(notesFile(), line)
}
export const readBrief = async (): Promise<string> => readText(privatefiles.recordFile(briefFile()) ?? briefFile())
export async function writeBrief(text: string): Promise<void> {
  await mkdir(labDir(), { recursive: true })
  await privatefiles.writeRecord('text', briefFile(), text, (file) => writeFile(file, text, 'utf8'))
}

const configFile = (): string => join(labDir(), 'config.json')

/** What the file holds, as set (no folder looked up). */
export async function savedConfig(): Promise<Partial<LabConfig>> {
  try {
    return JSON.parse(await readFile(configFile(), 'utf8')) as Partial<LabConfig>
  } catch {
    return {} // first run
  }
}

let comfyModels: { at: number; dir: string } | undefined

/**
 * Where ComfyUI keeps its models, as ComfyUI says (its folder list, /internal/folder_paths): the folder
 * that holds its first checkpoints folder, which is where a Comfy Desktop install and a plain one alike
 * put downloads. '' while ComfyUI does not answer; asked again a minute later.
 */
export async function modelsDirOfComfy(): Promise<string> {
  if (comfyModels && (comfyModels.dir || Date.now() - comfyModels.at < 60_000)) return comfyModels.dir
  let dir = ''
  try {
    const url = (await getSettings()).comfy.url.replace(/\/+$/, '')
    const r = await fetch(`${url}/internal/folder_paths`, { signal: AbortSignal.timeout(4000) })
    const paths = r.ok ? ((await r.json()) as Record<string, unknown>) : {}
    const first = Array.isArray(paths.checkpoints) ? paths.checkpoints.find((p): p is string => typeof p === 'string' && /[\\/]checkpoints$/i.test(p)) : undefined
    if (first) dir = first.replace(/[\\/]checkpoints$/i, '')
  } catch {
    /* ComfyUI not running */
  }
  comfyModels = { at: Date.now(), dir }
  return dir
}

/** The lab's settings; a models folder left empty is ComfyUI's own (modelsDirOfComfy). */
export async function loadConfig(): Promise<LabConfig> {
  const config = { ...DEFAULT_CONFIG, ...(await savedConfig()) }
  if (!config.modelsDir.trim()) config.modelsDir = await modelsDirOfComfy()
  return config
}

/** Why a download has nowhere to go: the folder named, or none found. */
export const noModelsDir = (modelsDir: string): string =>
  modelsDir ? `Models folder not found: ${modelsDir} (Settings → Lab, or npm run lab -- config modelsDir <path>)` : 'No models folder: ComfyUI did not say where its models are (is it running?), and none is set (npm run lab -- config modelsDir <path>).'

export async function saveConfig(patch: Partial<LabConfig>): Promise<LabConfig> {
  // the file keeps what was set, not what was found: an empty models folder stays empty
  const next = { ...DEFAULT_CONFIG, ...(await savedConfig()), ...patch }
  await mkdir(labDir(), { recursive: true })
  const tmp = `${configFile()}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(next, null, 2), 'utf8')
  await rename(tmp, configFile())
  return next
}

export async function readText(file: string): Promise<string> {
  try {
    return await readFile(file, 'utf8')
  } catch {
    return ''
  }
}
