import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn } from 'node:child_process'
import { closeSync, existsSync, openSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { type Aspect, type ComfyModelLists, type ComfyStatus, type LoraUse, type Settings } from '../shared/types'
import { BASE_SIZES, sizeFor } from '../shared/size'
import { pictureSettingsFor } from '../shared/alternates'
import * as ledger from './ledger'
import * as local from './local'
import * as timing from './timing'
import * as pictures from './pictures'
import { dataDir } from './store'

/** The sizes at image size 1: what references and thumbnails are rendered at. */
export const ASPECTS: Record<Aspect, [number, number]> = BASE_SIZES

/** Width and height of a scene image: the aspect at the image size set in Settings. */
export const sizeOf = (settings: Settings, aspect: Aspect): [number, number] => sizeFor(aspect, settings.comfy.megapixels)

const clientId = randomUUID()

const trimUrl = (u: string): string => u.replace(/\/+$/, '')

export async function status(settings: Settings): Promise<ComfyStatus> {
  const base = trimUrl(settings.comfy.url)
  try {
    const [stats, queue] = await Promise.all([
      fetch(`${base}/system_stats`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json()),
      fetch(`${base}/queue`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json())
    ])
    const dev = (stats as { devices?: { name: string; vram_free: number; vram_total: number }[] }).devices?.[0]
    const q = queue as { queue_running?: unknown[]; queue_pending?: unknown[] }
    startError = undefined
    return {
      online: true,
      queue: (q.queue_running?.length ?? 0) + (q.queue_pending?.length ?? 0),
      vramFree: dev?.vram_free,
      vramTotal: dev?.vram_total,
      device: dev?.name
    }
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    if (starting) return { online: false, starting: true, waiting: startState?.waiting ?? 'loading', startedAt: startState?.since, error }
    const needsInstall = settings.comfy.startWith !== 'background' && !!launcherOf(settings) && (await desktopInstalled()) === false
    return { online: false, starting: false, error, ...(startError ? { startError } : {}), ...(needsInstall ? { needsInstall } : {}) }
  }
}

/** Whether ComfyUI answers at its address now: one short look. */
async function answers(settings: Settings): Promise<boolean> {
  try {
    const r = await fetch(`${trimUrl(settings.comfy.url)}/system_stats`, { signal: AbortSignal.timeout(2000) })
    return r.ok
  } catch {
    return false
  }
}

/** Whether a path names a program file that is there (Settings shows the start choices only then). */
export function launcherExists(path: string): boolean {
  const p = String(path ?? '').trim()
  return !!p && /\.(exe|app|sh|bat|cmd)$|\/MacOS\//i.test(p) && existsSync(p)
}

/** The program named in Settings, when it is there. */
const launcherOf = (settings: Settings): string | undefined => {
  const exe = settings.comfy.launcherPath?.trim()
  return exe && existsSync(exe) ? exe : undefined
}

/** Runs a short PowerShell script without a window; resolves with what it printed. Windows only. */
function powershell(script: string): Promise<string> {
  return new Promise((done) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true })
    let out = ''
    p.stdout.on('data', (d: Buffer) => (out += d.toString()))
    p.on('error', () => done(''))
    p.on('close', () => done(out))
  })
}

/** Process name of a program file as Windows lists it: the file name without ".exe". */
const processName = (exe: string): string => basename(exe).replace(/\.exe$/i, '').replace(/'/g, "''")

/** Whether the program is already running (Comfy Desktop may be open while its server still starts). */
async function isRunning(exe: string): Promise<boolean> {
  if (process.platform !== 'win32') return false
  return (await powershell(`if (Get-Process -Name '${processName(exe)}' -ErrorAction SilentlyContinue) { 'yes' }`)).includes('yes')
}

/**
 * Minimizes the program's windows without taking focus from what the owner is doing. Returns how many
 * windows it minimized. Windows only; elsewhere nothing happens.
 */
async function minimize(exe: string): Promise<number> {
  if (process.platform !== 'win32') return 0
  const out = await powershell(
    `Add-Type -Name W -Namespace SceneChat -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindowAsync(System.IntPtr h, int c); [DllImport("user32.dll")] public static extern bool IsIconic(System.IntPtr h);'
$n = 0
Get-Process -Name '${processName(exe)}' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { if (-not [SceneChat.W]::IsIconic($_.MainWindowHandle)) { [void][SceneChat.W]::ShowWindowAsync($_.MainWindowHandle, 7) }; $n++ }
$n`
  )
  return Number(out.trim()) || 0
}

/** A start under way, so that a second job that needs ComfyUI waits for it instead of starting the program again. */
let starting: Promise<void> | undefined
/** What the start under way waits for, and since when (ComfyStatus.waiting, startedAt). */
let startState: { since: number; waiting: 'installing' | 'loading' } | undefined
/** Why the last start failed (ComfyStatus.startError): kept until ComfyUI answers or another start begins. */
let startError: string | undefined

/** A start's promise that records how it went: what it waits for while it runs, and why it failed. */
function tracked(run: () => Promise<void>): Promise<void> {
  startError = undefined
  startState = { since: Date.now(), waiting: 'loading' }
  return run()
    .catch((e: unknown) => {
      startError = e instanceof Error ? e.message : String(e)
      throw e
    })
    .finally(() => {
      starting = undefined
      startState = undefined
    })
}

type DesktopInstall = { id?: string; installPath?: string; status?: string; launchArgs?: string; lastLaunchedAt?: number }

/**
 * The ComfyUIs Comfy Desktop has installed on this PC, from its own records, the one opened last first:
 * only those whose folder is there. Undefined when there is no record to read (not Windows, or a
 * Comfy Desktop that keeps none where this looks).
 */
async function desktopInstalls(): Promise<DesktopInstall[] | undefined> {
  if (process.platform !== 'win32') return undefined
  const home = join(process.env.APPDATA ?? '', 'Comfy Desktop')
  const raw = await readFile(join(home, 'installations.json'), 'utf8').then((t) => JSON.parse(t) as DesktopInstall[] | { value?: DesktopInstall[] }, () => undefined)
  if (!raw) return undefined
  return (Array.isArray(raw) ? raw : (raw.value ?? []))
    .filter((i) => i.installPath && i.status === 'installed' && existsSync(join(i.installPath, 'ComfyUI', 'main.py')))
    .sort((a, b) => (b.lastLaunchedAt ?? 0) - (a.lastLaunchedAt ?? 0))
}

/**
 * Whether Comfy Desktop has a ComfyUI installed: false when its records say it has none (it then shows
 * its own installer when opened), undefined when there is no record to go by.
 */
async function desktopInstalled(): Promise<boolean | undefined> {
  const all = await desktopInstalls()
  return all === undefined ? undefined : all.length > 0
}

/** How long a start may take before the job that waits for it gives up (the first start after an update is slow). */
const START_LIMIT_MS = 5 * 60_000

/**
 * Waits until ComfyUI answers, doing `meanwhile` between looks; `what` names the start in the error.
 * While `patient` says so (Comfy Desktop's installer waits for the owner) the time limit does not run:
 * it starts again from when the wait is ordinary again.
 */
async function waitForAnswer(settings: Settings, what: string, meanwhile?: () => Promise<void>, patient?: () => boolean): Promise<void> {
  let began = Date.now()
  for (;;) {
    if (await answers(settings)) return
    if (patient?.()) began = Date.now()
    if (Date.now() - began > START_LIMIT_MS) throw new Error(`${what}, but ComfyUI did not answer at ${settings.comfy.url} within ${START_LIMIT_MS / 60_000} minutes.`)
    await meanwhile?.()
    await new Promise((r) => setTimeout(r, 2000))
  }
}

/**
 * Starts Comfy Desktop, unless it is already running, and waits until ComfyUI answers. With
 * `minimized` its window is minimized as soon as it shows, and once more when ComfyUI answers (the
 * program may bring its window up again when it has loaded).
 */
function start(settings: Settings, exe: string, minimized: boolean): Promise<void> {
  starting ??= tracked(async () => {
    if (!(await isRunning(exe))) {
      // a script is run by its shell (Node does not start .cmd or .bat files by themselves)
      const script = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe)
      const child = script ? spawn('cmd.exe', ['/d', '/c', exe], { detached: true, stdio: 'ignore', windowsHide: true }) : spawn(exe, [], { detached: true, stdio: 'ignore' })
      child.on('error', () => undefined)
      child.unref()
    }
    let hidden = false
    let looked = 0
    await waitForAnswer(
      settings,
      'Comfy Desktop was started',
      async () => {
        // Comfy Desktop with no ComfyUI installed shows its installer: that waits for the owner, however long it takes
        if (Date.now() - looked > 5000) {
          looked = Date.now()
          const installing = (await desktopInstalled()) === false
          // (a program just started may not be listed yet: the first seconds are left to it)
          if (Date.now() - (startState?.since ?? 0) > 15_000 && process.platform === 'win32' && !(await isRunning(exe)))
            throw new Error(
              installing
                ? 'Comfy Desktop was closed before it had installed ComfyUI. Open it again and finish its setup there.'
                : 'Comfy Desktop was closed before ComfyUI answered.'
            )
          if (startState) startState.waiting = installing ? 'installing' : 'loading'
        }
        // the installer's window is left up: it is waiting for the owner
        if (minimized && !hidden && startState?.waiting !== 'installing') hidden = (await minimize(exe)) > 0
      },
      () => startState?.waiting === 'installing'
    )
    if (minimized) setTimeout(() => void minimize(exe), 3000)
  })
  return starting
}

// ---------- ComfyUI's own server, with no window ----------

/** Splits a command line into the program and its arguments: spaces separate, double quotes group. */
export function splitCommand(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let quoted = false
  let any = false
  for (const ch of line.trim()) {
    if (ch === '"') {
      quoted = !quoted
      any = true
    } else if (/\s/.test(ch) && !quoted) {
      if (any) out.push(cur)
      cur = ''
      any = false
    } else {
      cur += ch
      any = true
    }
  }
  if (any) out.push(cur)
  return out
}

/** Where the background server's output goes, and the record of the copy this app started. */
const backgroundLog = (): string => join(dataDir(), 'comfyui-background.log')
const backgroundRecord = (): string => join(dataDir(), 'comfyui-background.json')

/** Whether the copy this app started last is still running (a Scene Chat restart does not stop it). */
async function backgroundAlive(): Promise<boolean> {
  const rec = await readFile(backgroundRecord(), 'utf8').then((t) => JSON.parse(t) as { pid: number; started: number }, () => undefined)
  if (!rec?.pid) return false
  try {
    process.kill(rec.pid, 0)
  } catch {
    return false
  }
  if (process.platform !== 'win32') return true
  // the number may since have gone to another program: it has to have started when the record says
  const out = await powershell(`$p = Get-Process -Id ${Number(rec.pid)} -ErrorAction SilentlyContinue; if ($p) { [DateTimeOffset]::new($p.StartTime).ToUnixTimeMilliseconds() }`)
  const began = Number(out.trim())
  return !!began && Math.abs(began - rec.started) < 10_000
}

/** Names of the Comfy Desktop program: the one set in Settings and the names its installers use. */
function desktopNames(settings: Settings): string[] {
  const set = settings.comfy.launcherPath?.trim()
  return [...new Set([...(set ? [processName(set)] : []), 'Comfy Desktop', 'ComfyUI'])]
}

/** Whether Comfy Desktop is open, in any Windows session (it runs a ComfyUI of its own). */
async function desktopOpen(settings: Settings): Promise<boolean> {
  if (process.platform !== 'win32') return false
  const names = desktopNames(settings).map((n) => `'${n.replace(/'/g, "''")}'`).join(',')
  return (await powershell(`if (Get-Process -Name ${names} -ErrorAction SilentlyContinue) { 'yes' }`)).includes('yes')
}

/**
 * Starts ComfyUI's server with the command from Settings, with no window, and waits until it answers.
 * Not while Comfy Desktop is open (it starts a ComfyUI of its own: that one is waited for instead), and
 * not a second time while the copy started before is still loading.
 */
function startBackground(settings: Settings): Promise<void> {
  starting ??= tracked(async () => {
    if (await desktopOpen(settings)) return waitForAnswer(settings, 'Comfy Desktop is open, so its own ComfyUI was waited for')
    if (!(await backgroundAlive())) {
      const [program, ...args] = splitCommand(settings.comfy.backgroundCommand)
      if (!program) throw new Error('No command is set to start ComfyUI with. Set it in Settings → Connections.')
      const cwd = settings.comfy.backgroundDir?.trim() || undefined
      if (cwd && !existsSync(cwd)) throw new Error(`The folder to start ComfyUI in is not there: ${cwd}`)
      await mkdir(dataDir(), { recursive: true })
      // the log of the start before is kept as the old one, so one file never grows without end
      if (existsSync(backgroundLog())) await rename(backgroundLog(), backgroundLog().replace(/\.log$/, '.old.log')).catch(() => undefined)
      const log = openSync(backgroundLog(), 'a')
      const child = spawn(program, args, {
        cwd,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', log, log],
        env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' }
      })
      closeSync(log)
      const failed = new Promise<never>((_, reject) => child.on('error', (e) => reject(new Error(`ComfyUI could not be started with "${program}": ${e.message}`))))
      child.unref()
      if (child.pid) await writeFile(backgroundRecord(), JSON.stringify({ pid: child.pid, started: Date.now() }))
      const ended = new Promise<never>((_, reject) => child.on('exit', (code) => reject(new Error(`ComfyUI stopped while starting (exit code ${code}). What it printed is in ${backgroundLog()}.`))))
      return Promise.race([waitForAnswer(settings, 'ComfyUI was started in the background'), failed, ended])
    }
    return waitForAnswer(settings, 'ComfyUI was already starting in the background')
  })
  return starting
}

/** Whether ComfyUI can be started the way Settings say: the program, or a background command. */
const canStart = (settings: Settings): boolean => (settings.comfy.startWith === 'background' ? !!settings.comfy.backgroundCommand?.trim() : !!launcherOf(settings))

/** The Start button: starts ComfyUI the way Settings say (Comfy Desktop with its window shown). */
export function launch(settings: Settings): void {
  if (settings.comfy.startWith === 'background') {
    if (!canStart(settings)) throw new Error('No command is set to start ComfyUI with. Set it in Settings → Connections.')
    void startBackground(settings).catch((e) => console.error(`  ComfyUI: ${e instanceof Error ? e.message : String(e)}`))
    return
  }
  const exe = launcherOf(settings)
  if (!exe) throw new Error(`Comfy Desktop was not found at ${settings.comfy.launcherPath || '(no program set)'}. Set where it is in Settings → Connections.`)
  // how it went shows in the status (startError), so the page can say it
  void start(settings, exe, false).catch((e) => console.error(`  ComfyUI: ${e instanceof Error ? e.message : String(e)}`))
}

/**
 * Before a job that needs ComfyUI: when it does not answer and Settings say to start it by itself
 * (comfy.autoStart), starts it the way Settings say and waits for it. Otherwise nothing happens, and the
 * job fails as it would have, saying ComfyUI is not reachable.
 */
export async function ensureRunning(settings: Settings): Promise<void> {
  if (starting) return starting
  if (!settings.comfy.autoStart || !canStart(settings) || (await answers(settings))) return
  if (settings.comfy.startWith === 'background') return startBackground(settings)
  return start(settings, launcherOf(settings)!, settings.comfy.startMinimized)
}

/**
 * The background command as Comfy Desktop starts its ComfyUI, read from its own records on this PC:
 * the install it opened last, its Python, its arguments, its model folders and its input and output
 * folders, on the port of the address in Settings. Undefined when Comfy Desktop is not installed here.
 */
export async function fromDesktop(settings: Settings): Promise<{ command: string; dir: string } | undefined> {
  if (process.platform !== 'win32') return undefined
  const home = join(process.env.APPDATA ?? '', 'Comfy Desktop')
  const inst = (await desktopInstalls())?.[0]
  if (!inst?.installPath) return undefined
  const python = [join(inst.installPath, 'ComfyUI', '.venv', 'Scripts', 'python.exe'), join(inst.installPath, 'standalone-env', 'python.exe')].find((p) => existsSync(p))
  if (!python) return undefined
  const desk = await readFile(join(home, 'settings.json'), 'utf8').then((t) => JSON.parse(t) as { inputDir?: string; outputDir?: string }, () => ({}) as { inputDir?: string; outputDir?: string })
  const q = (s: string): string => (/[\s"]/.test(s) ? `"${s}"` : s)
  const parts = [q(python), '-s', q(join('ComfyUI', 'main.py'))]
  if (inst.launchArgs?.trim()) parts.push(inst.launchArgs.trim())
  const paths = inst.id ? join(home, 'instance-model-paths', `${inst.id}.yaml`) : ''
  if (paths && existsSync(paths)) parts.push('--extra-model-paths-config', q(paths))
  if (desk.inputDir) parts.push('--input-directory', q(desk.inputDir))
  if (desk.outputDir) parts.push('--output-directory', q(desk.outputDir))
  try {
    const port = new URL(settings.comfy.url).port
    if (port) parts.push('--port', port)
  } catch {
    /* no port to give: ComfyUI's own (8188) */
  }
  return { command: parts.join(' '), dir: inst.installPath }
}

/** ensureRunning, then the status: for the checks that ask whether ComfyUI is there before they start. */
export async function ready(settings: Settings): Promise<ComfyStatus> {
  await ensureRunning(settings).catch(() => undefined)
  return status(settings)
}

/**
 * Where Comfy Desktop may be on this PC: the program of a running copy first, then the places its
 * installers use. Only files that exist.
 */
export async function findLauncher(): Promise<string[]> {
  const found: string[] = []
  if (process.platform === 'win32') {
    const running = await powershell(
      // a program with a window of its own: ComfyUI also runs helper programs with "comfy" in their names, which have none
      `Get-Process | Where-Object { $_.Path -and ($_.ProcessName -match 'comfy') -and ($_.MainWindowHandle -ne 0) } | Select-Object -ExpandProperty Path -Unique`
    )
    found.push(...running.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))
    const local = process.env.LOCALAPPDATA ?? ''
    const programs = process.env.ProgramFiles ?? 'C:\\Program Files'
    found.push(
      join(local, 'Programs', 'ComfyUI', 'ComfyUI.exe'),
      join(local, 'Programs', '@comfyorgcomfyui-electron', 'ComfyUI.exe'),
      join(programs, 'ComfyUI', 'ComfyUI.exe')
    )
  } else if (process.platform === 'darwin') {
    found.push('/Applications/ComfyUI.app/Contents/MacOS/ComfyUI')
  }
  return [...new Set(found)].filter((p) => existsSync(p))
}

export async function modelLists(settings: Settings): Promise<ComfyModelLists> {
  const base = trimUrl(settings.comfy.url)
  const get = async (node: string): Promise<Record<string, unknown>> => {
    const r = await fetch(`${base}/object_info/${node}`, { signal: AbortSignal.timeout(5000) })
    const j = (await r.json()) as Record<string, { input: { required: Record<string, unknown> } }>
    return j[node]?.input?.required ?? {}
  }
  // Combo inputs come back as [[options...], {...}] or, in newer builds, ["COMBO", {options:[...]}]
  const options = (v: unknown): string[] => {
    if (!Array.isArray(v)) return []
    if (Array.isArray(v[0])) return v[0] as string[]
    const o = v[1] as { options?: string[] } | undefined
    return o?.options ?? []
  }
  const [unet, clip, vae, ks, lora, interp] = await Promise.all([
    get('UNETLoader'),
    get('CLIPLoader'),
    get('VAELoader'),
    get('KSampler'),
    get('LoraLoaderModelOnly'),
    // a ComfyUI without this node answers with nothing: no models to offer
    get('FrameInterpolationModelLoader')
  ])
  return {
    unet: options(unet.unet_name),
    loras: options(lora.lora_name),
    clip: options(clip.clip_name),
    vae: options(vae.vae_name),
    samplers: options(ks.sampler_name),
    schedulers: options(ks.scheduler),
    interpolation: options(interp.model_name)
  }
}

/**
 * The choices ComfyUI offers for the inputs of one node class (its node info), by input name: what a
 * loader node of an adopted picture workflow can be given (slice 5 of styles). Inputs that are not a
 * list of choices are left out. One request, so that the callers can ask one class at a time.
 */
export async function nodeOptions(settings: Settings, classType: string): Promise<Record<string, string[]>> {
  const r = await fetch(`${trimUrl(settings.comfy.url)}/object_info/${encodeURIComponent(classType)}`, { signal: AbortSignal.timeout(5000) })
  const j = (await r.json()) as Record<string, { input?: { required?: Record<string, unknown>; optional?: Record<string, unknown> } }>
  const inputs = { ...(j[classType]?.input?.optional ?? {}), ...(j[classType]?.input?.required ?? {}) }
  const out: Record<string, string[]> = {}
  for (const [k, v] of Object.entries(inputs)) {
    if (!Array.isArray(v)) continue
    const list = Array.isArray(v[0]) ? (v[0] as unknown[]) : ((v[1] as { options?: unknown[] } | undefined)?.options ?? [])
    const names = list.filter((x): x is string => typeof x === 'string')
    if (names.length) out[k] = names
  }
  return out
}

export type { LoraUse }

export interface RenderJob {
  prompt: string
  negative: string
  width: number
  height: number
  seed: number
  /**
   * Reference pictures (already uploaded, as LoadImage names): the picture is built on them, with the
   * reference workflow (settings.comfy.referenceWorkflow), which takes the first as {{reference}} and the
   * second, when it has the input, as {{reference2}}.
   */
  references?: string[]
  /** Diffusion model for this job; defaults to settings.comfy.unet. */
  unet?: string
  /** Add-ons (LoRAs) on the diffusion model, applied in order. */
  loras?: LoraUse[]
  /** Sampler overrides for this job; each defaults to the setting of the workflow it runs in. */
  steps?: number
  cfg?: number
  sampler?: string
  scheduler?: string
  /**
   * The picture workflow the job runs on, when it names one itself (the lab tries one): an adopted
   * picture workflow by name. Absent or '': the one in force (settings.comfy.workflow, or
   * referenceWorkflow for a job with references).
   */
  workflow?: string
  /**
   * The alternate the picture is of, when it has one: the job runs with that alternate's picture profile
   * (comfy.byAlternate) when it has one, its workflow and the numbers of it (alternates.pictureSettingsFor).
   */
  alternate?: string
}

/**
 * Uploads an image into ComfyUI's temp folder (not input/), named by content hash so repeats are free.
 * Returns the annotated name LoadImage accepts.
 */
export function uploadImage(settings: Settings, png: Buffer): Promise<string> {
  return uploadFile(settings, png, 'png', 'image/png')
}

/** The same for any file a loader node reads (a video for LoadVideo). ComfyUI's upload route takes them all. */
export async function uploadFile(settings: Settings, data: Buffer, ext: string, mime: string): Promise<string> {
  const base = trimUrl(settings.comfy.url)
  await ensureRunning(settings)
  const name = `scene-chat-${createHash('sha1').update(data).digest('hex').slice(0, 20)}.${ext}`
  const form = new FormData()
  form.append('image', new Blob([new Uint8Array(data)], { type: mime }), name)
  form.append('type', 'temp')
  form.append('overwrite', 'true')
  const res = await fetch(`${base}/upload/image`, { method: 'POST', body: form })
  if (!res.ok) throw new Error(`ComfyUI upload failed (${res.status})`)
  const j = (await res.json()) as { name: string; subfolder?: string }
  return `${j.subfolder ? `${j.subfolder}/` : ''}${j.name} [temp]`
}

/**
 * The graph a picture job runs: the adopted picture workflow it is for (pictures.jobWorkflow) with the
 * job's values in it, and the values kept with that workflow when it is another than the settings are
 * for. Throws, in words, when there is none to run it on.
 */
function workflow(settings: Settings, job: RenderJob): Record<string, unknown> {
  const name = pictures.jobWorkflow(settings, job)
  return pictures.pictureGraph(pictures.settingsForJob(settings, { workflow: name }), job, name)
}

// ---------- progress over the websocket (best effort; completion is detected by polling) ----------

/**
 * How far a run is, 0 to 1, over the whole graph: every node in it, by what each took the last time
 * (timing.ts). It is first called when ComfyUI takes the run from its queue. sampling: a node has
 * reported progress of its own, so loading is over and the work the graph is for has begun.
 */
export type ProgressFn = timing.ProgressFn
/** Live preview frame of an image being sampled, as a data: URL. */
export type PreviewFn = (dataUrl: string) => void
interface Listener {
  preview?: PreviewFn
  clock: timing.GraphClock
  /** Tells the caller how far the run is now. */
  tell: () => void
}
interface RunMessage {
  type: string
  data: { prompt_id?: string; value?: number; max?: number; node?: string | null; nodes?: string[] }
}
const listeners = new Map<string, Listener>()
/**
 * What ComfyUI said about a run before this module knew its id: with an empty queue a run starts
 * while the answer to the request that queued it is still on its way. Kept until the run is known.
 */
const early = new Map<string, RunMessage[]>()
let runningPrompt: string | undefined

function onRunMessage(l: Listener, msg: RunMessage): void {
  if (msg.type === 'execution_start') l.clock.start()
  else if (msg.type === 'execution_cached') l.clock.cached(Array.isArray(msg.data.nodes) ? msg.data.nodes.map(String) : [])
  else if (msg.type === 'executing') l.clock.executing(msg.data.node == null ? null : String(msg.data.node))
  else if (msg.type === 'progress' && msg.data.max) l.clock.progress(msg.data.value ?? 0, msg.data.max)
  else return
  l.tell()
}
let socket: WebSocket | undefined
let socketBase = ''

function onBinary(buf: ArrayBuffer): void {
  const view = new DataView(buf)
  if (buf.byteLength < 8) return
  const event = view.getUint32(0)
  let promptId = runningPrompt
  let mime = 'image/jpeg'
  let image: Uint8Array
  if (event === 4) {
    // [event][metadata length][metadata json][image bytes]
    const len = view.getUint32(4)
    try {
      const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, len))) as { prompt_id?: string; image_type?: string }
      promptId = meta.prompt_id ?? promptId
      mime = meta.image_type ?? mime
    } catch {
      return
    }
    image = new Uint8Array(buf, 8 + len)
  } else if (event === 1) {
    // [event][image type: 1 jpeg, 2 png][image bytes]
    mime = view.getUint32(4) === 2 ? 'image/png' : 'image/jpeg'
    image = new Uint8Array(buf, 8)
  } else return
  const fn = promptId ? listeners.get(promptId)?.preview : undefined
  if (fn) fn(`data:${mime};base64,${Buffer.from(image).toString('base64')}`)
}

function ensureSocket(base: string): void {
  if (socket && socketBase === base && socket.readyState <= 1) return
  try {
    socket?.close()
  } catch {
    /* ignore */
  }
  socketBase = base
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?clientId=${clientId}`)
  ws.binaryType = 'arraybuffer'
  // Ask for preview frames tagged with their prompt id.
  ws.onopen = () => ws.send(JSON.stringify({ type: 'feature_flags', data: { supports_preview_metadata: true } }))
  ws.onmessage = (ev) => {
    if (ev.data instanceof ArrayBuffer) return onBinary(ev.data)
    if (typeof ev.data !== 'string') return
    try {
      const msg = JSON.parse(ev.data) as RunMessage
      const id = msg.data?.prompt_id
      if (!id) return
      if (msg.type === 'execution_start' || msg.type === 'progress') runningPrompt = id
      const l = listeners.get(id)
      if (l) onRunMessage(l, msg)
      else if (/^(execution_start|execution_cached|executing|progress)$/.test(msg.type)) {
        // a handful of runs at most: the oldest goes when a run was never claimed
        if (!early.has(id) && early.size >= 8) early.delete(early.keys().next().value!)
        const kept = early.get(id) ?? []
        if (kept.length < 200) kept.push(msg)
        early.set(id, kept)
      }
    } catch {
      /* ignore */
    }
  }
  ws.onerror = () => undefined
  ws.onclose = () => {
    if (socket === ws) socket = undefined
  }
  socket = ws
}

/** Opens the progress/preview socket early so it is ready before the first job is queued. */
async function socketReady(base: string): Promise<void> {
  ensureSocket(base)
  const ws = socket
  if (!ws || ws.readyState === 1) return
  await new Promise<void>((resolve) => {
    const t = setTimeout(resolve, 1500)
    ws.addEventListener('open', () => {
      clearTimeout(t)
      setTimeout(resolve, 50)
    })
  })
}

interface HistoryEntry {
  status?: { status_str?: string; completed?: boolean; messages?: [string, { exception_message?: string }][] }
  /** Per output node: lists of files under a key of the node's choosing (images, gifs, video, …), text, flags. */
  outputs?: Record<string, Record<string, unknown>>
}

interface OutputFile {
  /** The node that put it out. */
  node: string
  filename: string
  subfolder: string
  type: string
  /** The node marked its files as moving pictures (an animated WebP or PNG looks like a still by its name). */
  animated: boolean
}

/** Every file a finished job put out, in node order. Nodes disagree on the key they list files under, so all of them are read. */
function outputFiles(entry: HistoryEntry): OutputFile[] {
  const out: OutputFile[] = []
  for (const [id, node] of Object.entries(entry.outputs ?? {})) {
    const animated = Array.isArray(node.animated) && node.animated.some(Boolean)
    for (const value of Object.values(node)) {
      if (!Array.isArray(value)) continue
      for (const f of value as Partial<OutputFile>[])
        if (f && typeof f === 'object' && typeof f.filename === 'string') out.push({ node: id, filename: f.filename, subfolder: f.subfolder ?? '', type: f.type ?? 'output', animated })
    }
  }
  return out
}

/**
 * The video a job saved. A node that loads a video lists the file it loaded among the job's results
 * too, so a saved one (in the output folder) is taken before anything else.
 */
const savedVideo = (entry: HistoryEntry): OutputFile | undefined => {
  const all = outputFiles(entry).filter(isVideo)
  return all.find((f) => f.type === 'output') ?? all[0]
}

const outputTexts = (entry: HistoryEntry): string[] => Object.values(entry.outputs ?? {}).flatMap((o) => (Array.isArray(o.text) ? (o.text as unknown[]).filter((t): t is string => typeof t === 'string') : []))

const extOf = (name: string): string => /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? ''
const isVideo = (f: OutputFile): boolean => /^(mp4|webm|mov|m4v|mkv|gif)$/.test(extOf(f.filename)) || (f.animated && /^(webp|png)$/.test(extOf(f.filename)))
/** A sound file: what SaveAudio, SaveAudioMP3 and SaveAudioOpus write, and what a custom node may. */
const AUDIO_EXT = /^(mp3|flac|opus|ogg|wav|m4a|aac)$/
const isAudio = (f: OutputFile): boolean => AUDIO_EXT.test(extOf(f.filename))
/** A still picture: whatever a job put out that neither moves nor sounds. */
const isImage = (f: OutputFile): boolean => !isVideo(f) && !isAudio(f)

async function fetchOutput(base: string, f: OutputFile): Promise<Buffer> {
  const q = new URLSearchParams({ filename: f.filename, subfolder: f.subfolder, type: f.type })
  const r = await fetch(`${base}/view?${q}`)
  if (!r.ok) throw new Error(`Could not download ${f.filename} from ComfyUI (${r.status})`)
  return Buffer.from(await r.arrayBuffer())
}

/**
 * Takes a job out of ComfyUI: removed from the queue while it waits, interrupted when it is the one
 * sampling. Interrupt stops whatever is running, so it is only sent when this job is the running one.
 */
async function cancelPrompt(base: string, id: string): Promise<void> {
  const post = (path: string, body: unknown): Promise<unknown> =>
    fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(4000) }).catch(
      () => undefined
    )
  await post('/queue', { delete: [id] })
  try {
    const q = (await fetch(`${base}/queue`, { signal: AbortSignal.timeout(4000) }).then((r) => r.json())) as { queue_running?: unknown[][] }
    if (q.queue_running?.some((entry) => entry[1] === id)) await post('/interrupt', { prompt_id: id })
  } catch {
    /* ComfyUI went away: nothing left to cancel */
  }
}

/** The inputs that decide how long a node takes: how many steps, whether guidance doubles each one, how much is sampled. */
const WORK_INPUTS = ['steps', 'cfg', 'width', 'height', 'length', 'frames', 'batch_size']

/**
 * A graph with no name of its own is known by its nodes, and by the numbers that decide how long
 * they take: the same nodes at the same numbers are the same work. Without the numbers a workflow
 * run at 20 steps was timed by its run at 4 (2026-12-05), and the bar was at three quarters after a
 * tenth of the time. The value of a primitive node counts too, since a graph often keeps its steps
 * and its length in one (not a large one: that is a seed, and new every run).
 */
export const graphKey = (graph: Record<string, unknown>): string =>
  `graph:${createHash('sha1')
    .update(
      Object.entries(graph)
        .map(([id, node]) => {
          const n = node as { class_type?: unknown; inputs?: Record<string, unknown> } | undefined
          const type = String(n?.class_type)
          const names = /^Primitive/.test(type) ? ['value'] : WORK_INPUTS
          const numbers = names.map((k) => n?.inputs?.[k]).filter((v): v is number => typeof v === 'number' && Math.abs(v) < 1e6)
          return `${id}=${type}${numbers.length ? `:${numbers.join(',')}` : ''}`
        })
        .sort()
        .join('|')
    )
    .digest('hex')
    .slice(0, 16)}`

interface RunOptions {
  onProgress?: ProgressFn
  signal?: AbortSignal
  onPreview?: PreviewFn
  timeoutMinutes?: number
  /** What is run, for the times kept of it (timing.ts): the same key is the same work. Absent = known by its nodes. */
  key?: string
  /** Called with the job's id in ComfyUI as soon as it is queued there. */
  onQueued?: (promptId: string) => void
  /**
   * Called with what the PC's memory holds about once a second while the job runs (memoryNow), for a
   * lab trial that reports the peaks. Asked in the same loop that asks ComfyUI whether the job is
   * done, one question after the other, never beside it: a burst of connections takes ComfyUI's web
   * server down on Windows.
   */
  memory?: (m: MemoryNow) => void
}

/**
 * What a caller wants to know of every ComfyUI job that runs inside it, however deep down the job is
 * queued: a lab trial's video is several jobs one after the other (videos.makeVideo: each part, the
 * last frame, the join, the sound), and none of those functions hands RunOptions through. queued: the
 * job is in ComfyUI (its id, for collecting it after a restart); settled: it is no longer waited for
 * (finished, failed or taken out); memory: as RunOptions.memory, for a job that was given none.
 */
export interface JobHooks {
  queued?(promptId: string): void
  settled?(promptId: string): void
  memory?(m: MemoryNow): void
}
const jobHooks = new AsyncLocalStorage<JobHooks>()
/** Runs work whose ComfyUI jobs report to hooks (JobHooks). */
export const withJobHooks = <T>(hooks: JobHooks, run: () => Promise<T>): Promise<T> => jobHooks.run(hooks, run)

/** Queues an API-format graph and resolves with its history entry once it has finished. */
async function runGraph(settings: Settings, graph: Record<string, unknown>, given: RunOptions = {}): Promise<HistoryEntry> {
  const hooks = jobHooks.getStore()
  const o: RunOptions = hooks ? { ...given, memory: given.memory ?? hooks.memory } : given
  const { onProgress, signal, onPreview, timeoutMinutes = 15 } = o
  const base = trimUrl(settings.comfy.url)
  // ComfyUI not running and Settings say to start it: started here, and the job waits for it
  await ensureRunning(settings)
  // a local text model on the same graphics card steps aside first (settings.local.shareGpu)
  await local.makeRoomForComfy(settings)
  await socketReady(base)
  const preview = !!onPreview && settings.comfy.livePreview
  // the model files this graph names are in use as of now (the Models view, the lab's resources)
  ledger.noteGraph(graph)

  const res = await fetch(`${base}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt: graph,
      client_id: clientId,
      extra_data: { preview_method: preview ? 'auto' : 'none' }
    })
  }).catch((e: unknown) => {
    throw new Error(`ComfyUI is not reachable at ${base} (${e instanceof Error ? e.message : e}). Start Comfy Desktop.`)
  })
  const queued = (await res.json()) as { prompt_id?: string; error?: { message?: string }; node_errors?: unknown }
  if (!res.ok || !queued.prompt_id) {
    const detail = queued.error?.message ?? ''
    const nodeErr = queued.node_errors ? ` ${JSON.stringify(queued.node_errors).slice(0, 1500)}` : ''
    throw new Error(`ComfyUI rejected the workflow: ${detail}${nodeErr}`)
  }
  const id = queued.prompt_id
  o.onQueued?.(id)
  hooks?.queued?.(id)
  const clock = new timing.GraphClock(o.key ?? graphKey(graph), graph)
  let top = -1
  const listener: Listener = {
    preview: preview ? onPreview : undefined,
    clock,
    tell: () => {
      const f = clock.fraction()
      // the bar does not go back when a node turns out slower than it was
      if (f === undefined || f <= top) return
      top = f
      onProgress?.(f, { sampling: clock.reported })
    }
  }
  listeners.set(id, listener)
  for (const msg of early.get(id) ?? []) onRunMessage(listener, msg)
  early.delete(id)
  // a node that reports nothing moves the bar with the clock
  const tick = setInterval(listener.tell, 300)
  let ok = false

  try {
    const started = Date.now()
    for (;;) {
      if (signal?.aborted) {
        await cancelPrompt(base, id)
        throw new Error('Cancelled')
      }
      if (Date.now() - started > timeoutMinutes * 60_000) {
        // still in ComfyUI: take it out, or it holds the GPU for a result nobody is waiting for
        await cancelPrompt(base, id)
        throw new Error(`ComfyUI job timed out after ${timeoutMinutes} minutes`)
      }
      // wake early when cancelled, so the GPU is freed right away
      await new Promise<void>((r) => {
        const t = setTimeout(done, 1000)
        function done(): void {
          clearTimeout(t)
          signal?.removeEventListener('abort', done)
          r()
        }
        signal?.addEventListener('abort', done, { once: true })
      })
      if (signal?.aborted) continue
      if (o.memory) {
        const m = await memoryAt(base).catch(() => undefined)
        if (m) o.memory(m)
      }
      const entry = ((await fetch(`${base}/history/${id}`).then((r) => r.json())) as Record<string, HistoryEntry>)[id]
      if (!entry) continue
      if (entry.status?.status_str === 'error') {
        const err = entry.status.messages?.find((m) => m[0] === 'execution_error')?.[1]?.exception_message
        throw new Error(`ComfyUI error: ${err ?? 'execution failed'}`)
      }
      if (entry.status?.completed || Object.keys(entry.outputs ?? {}).length) {
        ok = true
        return entry
      }
    }
  } finally {
    clearInterval(tick)
    listeners.delete(id)
    early.delete(id)
    clock.finish(ok)
    hooks?.settled?.(id)
  }
}

/**
 * What a render is, for the times kept of it: the workflow, the model, the size and the steps. A
 * render with the same key is expected to take what the last one took.
 */
export function imageKey(settings: Settings, job: Pick<RenderJob, 'references' | 'unet' | 'width' | 'height' | 'steps' | 'workflow'>): string {
  const name = pictures.jobWorkflow(settings, job, { quiet: true })
  if (!name) return `image:none:${job.width}x${job.height}`
  return pictures.pictureKey(pictures.settingsForJob(settings, { workflow: name }), job, name)
}

/**
 * What a render makes: a print of the whole graph it runs, with every value in it (caption, seed,
 * models, LoRAs, reference images by their content, and the sampler settings in effect). Two jobs
 * with the same print give the same picture, and ComfyUI answers the second from its cache. With no
 * picture workflow to run it on, a print of the job alone (it cannot be made).
 */
export function renderPrint(settings: Settings, job: RenderJob): string {
  const graph = pictures.jobWorkflow(settings, job, { quiet: true }) ? workflow(settings, job) : { none: job }
  return createHash('sha1').update(JSON.stringify(graph)).digest('hex')
}

/** The graph a render job runs: the picture workflow it is for with the job's values in it. */
export const renderGraph = (settings: Settings, job: RenderJob): Record<string, unknown> => workflow(settings, job)

/** The sampler settings a render job runs with, as the graph of its picture workflow says them once it is filled: a field its graph does not say (a sampler of its own kind) is left out. */
export function samplingOf(settings: Settings, job: RenderJob): { steps?: number; cfg?: number; sampler?: string; scheduler?: string } {
  const name = pictures.jobWorkflow(settings, job, { quiet: true })
  return name ? pictures.pictureSampling(pictures.settingsForJob(settings, { workflow: name }), job, name) : {}
}

/** The model files a render job loads, by the names ComfyUI lists them under and their kind, as the graph of its picture workflow loads them. */
export function modelsOf(settings: Settings, job: RenderJob): { kind: 'diffusion_model' | 'checkpoint' | 'text_encoder' | 'vae' | 'lora'; name: string }[] {
  const name = pictures.jobWorkflow(settings, job, { quiet: true })
  return name ? pictures.pictureModels(pictures.settingsForJob(settings, { workflow: name }), job, name) : []
}

/**
 * A render job of a prompt on its own, on the app's picture workflow (the lab's render, a trial of a
 * prompt): what the call leaves out is what the app renders with (Settings: the model, the negative
 * prompt, the size of the aspect), except the add-ons, which are none unless named. Sampler settings
 * left out stay out, so the workflow takes the ones of the model or of Settings.
 */
export function jobOf(
  settings: Settings,
  o: { prompt: string; negative?: string; aspect?: Aspect; width?: number; height?: number; seed: number; unet?: string; loras?: LoraUse[]; steps?: number; cfg?: number; sampler?: string; scheduler?: string; references?: string[] }
): RenderJob {
  const [width, height] = o.width && o.height ? [o.width, o.height] : sizeOf(settings, o.aspect ?? 'portrait')
  return {
    prompt: o.prompt,
    negative: o.negative ?? settings.comfy.negative,
    width,
    height,
    seed: o.seed,
    unet: o.unet ?? settings.comfy.unet,
    loras: o.loras ?? [],
    steps: o.steps,
    cfg: o.cfg,
    sampler: o.sampler,
    scheduler: o.scheduler,
    references: o.references
  }
}

/** What the PC's memory holds, as ComfyUI reports it (system_stats): the RAM in use on the whole PC and the graphics card's memory in use, in GB. */
export interface MemoryNow {
  ramUsedGB?: number
  vramUsedGB?: number
}

const GB = 1024 ** 3
const toGB = (n: number | undefined): number | undefined => (typeof n === 'number' && Number.isFinite(n) ? Math.round((n / GB) * 100) / 100 : undefined)

async function memoryAt(base: string): Promise<MemoryNow> {
  const s = (await fetch(`${base}/system_stats`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json())) as {
    system?: { ram_total?: number; ram_free?: number }
    devices?: { vram_total?: number; vram_free?: number }[]
  }
  const dev = s.devices?.[0]
  const ram = s.system && typeof s.system.ram_total === 'number' && typeof s.system.ram_free === 'number' ? s.system.ram_total - s.system.ram_free : undefined
  const vram = dev && typeof dev.vram_total === 'number' && typeof dev.vram_free === 'number' ? dev.vram_total - dev.vram_free : undefined
  return { ramUsedGB: toGB(ram), vramUsedGB: toGB(vram) }
}

/** The PC as ComfyUI sees it: the graphics card and its memory, the RAM, ComfyUI's version. For the lab, to pick a model that fits. */
export interface Machine {
  gpu?: string
  vramGB?: number
  vramFreeGB?: number
  ramGB?: number
  ramFreeGB?: number
  comfyui?: string
}

export async function machine(settings: Settings): Promise<Machine> {
  const s = (await fetch(`${trimUrl(settings.comfy.url)}/system_stats`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json())) as {
    system?: { ram_total?: number; ram_free?: number; comfyui_version?: string }
    devices?: { name?: string; type?: string; vram_total?: number; vram_free?: number }[]
  }
  const dev = s.devices?.[0]
  return {
    // "cuda:0 NVIDIA GeForce RTX 4090 : cudaMallocAsync": the card's own name
    gpu: dev?.name?.replace(/^\S+:\d+\s+/, '').replace(/\s+:\s+\S+$/, '') || dev?.type,
    vramGB: toGB(dev?.vram_total),
    vramFreeGB: toGB(dev?.vram_free),
    ramGB: toGB(s.system?.ram_total),
    ramFreeGB: toGB(s.system?.ram_free),
    comfyui: s.system?.comfyui_version
  }
}

/** The PC's memory as ComfyUI reports it now: one question. */
export const memoryNow = (settings: Settings): Promise<MemoryNow> => memoryAt(trimUrl(settings.comfy.url))

/**
 * Asks ComfyUI to let go of the models it holds and of the memory it keeps (POST /free). ComfyUI does
 * it when it is next idle; the answer comes at once. A model the owner's chat uses has to be loaded
 * again for its next picture after this.
 */
export async function freeMemory(settings: Settings): Promise<void> {
  const r = await fetch(`${trimUrl(settings.comfy.url)}/free`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ unload_models: true, free_memory: true }),
    signal: AbortSignal.timeout(5000)
  })
  if (!r.ok) throw new Error(`ComfyUI did not take the request to free its memory (${r.status})`)
}

/** Queues a render, reports progress, and resolves with the PNG bytes. more.memory: the PC's memory about once a second while it runs (RunOptions.memory). */
export async function render(
  settings: Settings,
  job: RenderJob,
  onProgress: ProgressFn,
  signal?: AbortSignal,
  onPreview?: PreviewFn,
  more: { memory?: (m: MemoryNow) => void } = {}
): Promise<Buffer> {
  // a picture of an alternate with a picture model of its own is made with that one
  settings = pictureSettingsFor(settings, job.alternate)
  const base = trimUrl(settings.comfy.url)
  const entry = await runGraph(settings, workflow(settings, job), { onProgress, signal, onPreview, key: imageKey(settings, job), memory: more.memory })
  const img = outputFiles(entry).find(isImage)
  if (!img) throw new Error('ComfyUI finished without an image')
  return fetchOutput(base, img)
}

export interface VideoFile {
  data: Buffer
  /** As ComfyUI saved it: mp4, webm, or an animated webp/gif. */
  ext: string
}

/**
 * Runs a video graph (the app's video workflow, filled in) and resolves with the video it saved. The
 * graph is whatever the workflow says: this only needs one node in it that saves a video.
 */
export async function renderVideo(
  settings: Settings,
  graph: Record<string, unknown>,
  onProgress: ProgressFn,
  signal: AbortSignal | undefined,
  timeoutMinutes: number,
  onPreview?: PreviewFn,
  /** What is run, for the times kept of it (timing.ts). */
  key?: string
): Promise<VideoFile> {
  const base = trimUrl(settings.comfy.url)
  // Each run saves under a name of its own. ComfyUI answers a graph it has run before from its cache,
  // and would name a file this app has already taken out of the output folder (removeOutput). With a
  // new name only the saving node runs again; whatever was sampled before still comes from the cache.
  const run = structuredClone(graph) as Record<string, { inputs?: Record<string, unknown> }>
  const tag = randomUUID().slice(0, 8)
  for (const node of Object.values(run)) if (typeof node?.inputs?.filename_prefix === 'string') node.inputs.filename_prefix = `${node.inputs.filename_prefix}-${tag}`
  const entry = await runGraph(settings, run, { onProgress, signal, onPreview, timeoutMinutes, key })
  const file = savedVideo(entry)
  if (!file) throw new Error('The video workflow finished without a video. It needs a node that saves one (SaveVideo, SaveWEBM).')
  const data = await fetchOutput(base, file)
  await removeOutput(base, file).catch(() => undefined)
  return { data, ext: extOf(file.filename) }
}

const videoMime = (ext: string): string => (ext === 'webm' ? 'video/webm' : 'video/mp4')

// ---------- sound ----------

export interface AudioFile {
  data: Buffer
  /** As ComfyUI saved it (flac, mp3, opus), or as the owner uploaded it. */
  ext: string
}

const AUDIO_MIME: Record<string, string> = { mp3: 'audio/mpeg', flac: 'audio/flac', opus: 'audio/ogg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac' }
/** A sound file uploaded for a LoadAudio node: the name it takes. */
export const uploadAudio = (settings: Settings, audio: AudioFile): Promise<string> => uploadFile(settings, audio.data, audio.ext, AUDIO_MIME[audio.ext] ?? 'application/octet-stream')
/** A video uploaded for a LoadVideo node: the name it takes. */
export const uploadVideo = (settings: Settings, video: VideoFile): Promise<string> => uploadFile(settings, video.data, video.ext, videoMime(video.ext))

/**
 * Runs a graph that makes sound (a sound workflow of the app, filled in) and resolves with the sound
 * file it saved. As with a video, the graph is whatever the workflow says: this only needs one node
 * in it that saves audio.
 */
export async function renderAudio(settings: Settings, graph: Record<string, unknown>, o: { onProgress?: ProgressFn; signal?: AbortSignal; timeoutMinutes?: number; key?: string } = {}): Promise<AudioFile> {
  const base = trimUrl(settings.comfy.url)
  // a name of its own per run, for the reason given in renderVideo
  const run = structuredClone(graph) as Record<string, { inputs?: Record<string, unknown> }>
  const tag = randomUUID().slice(0, 8)
  for (const node of Object.values(run)) if (typeof node?.inputs?.filename_prefix === 'string') node.inputs.filename_prefix = `${node.inputs.filename_prefix}-${tag}`
  const entry = await runGraph(settings, run, o)
  const all = outputFiles(entry).filter(isAudio)
  const file = all.find((f) => f.type === 'output') ?? all[0]
  if (!file) throw new Error('The sound workflow finished without a sound file. It needs a node that saves one (SaveAudioMP3, SaveAudio, SaveAudioOpus).')
  const data = await fetchOutput(base, file)
  await removeOutput(base, file).catch(() => undefined)
  return { data, ext: extOf(file.filename) }
}

/** The key the times of joinAudio are kept under (timing.ts). */
export const JOIN_AUDIO_KEY = 'audio:join'

/**
 * One MP3 of several sound files, played one after the other: a text that was spoken in pieces. One
 * file is that file as an MP3, which every browser plays (ComfyUI's own SaveAudio writes FLAC).
 * ComfyUI's own nodes do it, with no model.
 */
export async function joinAudio(settings: Settings, pieces: AudioFile[], o: { signal?: AbortSignal; onProgress?: ProgressFn } = {}): Promise<AudioFile> {
  if (!pieces.length) throw new Error('No sound to join')
  const base = trimUrl(settings.comfy.url)
  const graph: Record<string, unknown> = {}
  let all: [string, number] | undefined
  for (const [i, piece] of pieces.entries()) {
    graph[`${10 + i}`] = { class_type: 'LoadAudio', inputs: { audio: await uploadAudio(settings, piece) } }
    if (all) graph[`${200 + i}`] = { class_type: 'AudioConcat', inputs: { audio1: all, audio2: [`${10 + i}`, 0], direction: 'after' } }
    all = all ? [`${200 + i}`, 0] : [`${10 + i}`, 0]
  }
  graph['800'] = { class_type: 'SaveAudioMP3', inputs: { audio: all, filename_prefix: `scene-chat/spoken-${randomUUID().slice(0, 8)}`, quality: 'V0' } }
  const entry = await runGraph(settings, graph, { signal: o.signal, onProgress: o.onProgress, key: JOIN_AUDIO_KEY })
  const file = outputFiles(entry).find((f) => f.node === '800' && isAudio(f))
  if (!file) throw new Error('ComfyUI joined the sound but saved no file')
  const data = await fetchOutput(base, file)
  await removeOutput(base, file).catch(() => undefined)
  return { data, ext: extOf(file.filename) }
}

/** The key the times of lastFrame are kept under (timing.ts). */
export const LAST_FRAME_KEY = 'video:last-frame'

/** The last frame of a video, as a PNG: what the next part of an extended video starts from. */
export async function lastFrame(settings: Settings, video: VideoFile, signal?: AbortSignal, onProgress?: ProgressFn): Promise<Buffer> {
  const base = trimUrl(settings.comfy.url)
  const entry = await runGraph(
    settings,
    {
      '1': { class_type: 'LoadVideo', inputs: { file: await uploadFile(settings, video.data, video.ext, videoMime(video.ext)) } },
      '2': { class_type: 'GetVideoComponents', inputs: { video: ['1', 0] } },
      // an index past the end is taken as the last frame
      '3': { class_type: 'ImageFromBatch', inputs: { image: ['2', 0], batch_index: 16384, length: 1 } },
      '4': { class_type: 'PreviewImage', inputs: { images: ['3', 0] } }
    },
    { signal, onProgress, key: LAST_FRAME_KEY }
  )
  const img = outputFiles(entry).find(isImage)
  if (!img) throw new Error('ComfyUI read no frame from the video')
  return fetchOutput(base, img)
}

/** Frame interpolation of a video: the model, the frames out per frame in, and the rate the frames in are played at. */
export interface Interpolation {
  model: string
  factor: number
  fps: number
}

/**
 * Makes one video of the parts of a video, at the frame rate of the first. Every part after the
 * first was made from the last frame of the one before it, so it begins with that same frame: it is
 * left out, or the video would stand still for a frame at each join. A part made by an extension
 * workflow begins with several frames of the part before; skips says for each part how many frames
 * to leave out at its start (1 where it says nothing, and never any of the first part). The parts
 * are decoded and encoded once more as one video (H.264).
 *
 * interpolation: the frames in between are drawn as well (ComfyUI's FrameInterpolate, over the whole
 * video, joins included), and the video plays at factor times the rate, so its length stays. One
 * part with interpolation is that part interpolated.
 *
 * Sound, one of two ways, or none. audio: a sound file for the whole video (the app's sound stage
 * made it): it is laid under the pictures, and cut where the pictures end. ownSound: every part came
 * out of its workflow with sound of its own (a video model that makes both): the sound of the parts
 * is joined as the pictures are, each later part's without the time its left-out frames took
 * (fps: the rate the parts play at). Without either the video is silent. One part with audio is
 * that part with the sound laid under it.
 */
export async function joinVideos(
  settings: Settings,
  parts: VideoFile[],
  o: { signal?: AbortSignal; interpolation?: Interpolation; onProgress?: ProgressFn; skips?: number[]; key?: string; audio?: AudioFile; ownSound?: { fps: number } } = {}
): Promise<VideoFile> {
  const { signal, interpolation } = o
  const base = trimUrl(settings.comfy.url)
  const graph: Record<string, unknown> = {}
  let all: [string, number] | undefined
  let sound: [string, number] | undefined
  const own = !o.audio && o.ownSound && o.ownSound.fps > 0 ? o.ownSound : undefined
  for (const [i, part] of parts.entries()) {
    graph[`${10 + i}`] = { class_type: 'LoadVideo', inputs: { file: await uploadFile(settings, part.data, part.ext, videoMime(part.ext)) } }
    graph[`${200 + i}`] = { class_type: 'GetVideoComponents', inputs: { video: [`${10 + i}`, 0] } }
    if (!all) {
      all = [`${200 + i}`, 0]
      if (own) sound = [`${200 + i}`, 1]
      continue
    }
    const skip = Math.max(0, Math.round(o.skips?.[i] ?? 1))
    // nothing to leave out: the part's frames as they are
    if (skip > 0) graph[`${400 + i}`] = { class_type: 'ImageFromBatch', inputs: { image: [`${200 + i}`, 0], batch_index: skip, length: 4096 } }
    graph[`${600 + i}`] = { class_type: 'ImageBatch', inputs: { image1: all, image2: skip > 0 ? [`${400 + i}`, 0] : [`${200 + i}`, 0] } }
    all = [`${600 + i}`, 0]
    if (own && sound) {
      // the sound of the frames left out goes with them (the duration is "to the end": the node cuts it to what there is)
      if (skip > 0) graph[`${900 + i}`] = { class_type: 'TrimAudioDuration', inputs: { audio: [`${200 + i}`, 1], start_index: Number((skip / own.fps).toFixed(4)), duration: 100000 } }
      graph[`${950 + i}`] = { class_type: 'AudioConcat', inputs: { audio1: sound, audio2: skip > 0 ? [`${900 + i}`, 0] : [`${200 + i}`, 1], direction: 'after' } }
      sound = [`${950 + i}`, 0]
    }
  }
  if (!all) throw new Error('No parts to join')
  if (interpolation) {
    graph['700'] = { class_type: 'FrameInterpolationModelLoader', inputs: { model_name: interpolation.model } }
    graph['701'] = { class_type: 'FrameInterpolate', inputs: { interp_model: ['700', 0], images: all, multiplier: interpolation.factor } }
    all = ['701', 0]
  }
  if (o.audio) {
    graph['750'] = { class_type: 'LoadAudio', inputs: { audio: await uploadAudio(settings, o.audio) } }
    sound = ['750', 0]
  }
  // CreateVideo cuts sound that is longer than the pictures; shorter sound ends before they do
  graph['800'] = { class_type: 'CreateVideo', inputs: { images: all, fps: interpolation ? interpolation.fps * interpolation.factor : ['200', 2], ...(sound ? { audio: sound } : {}) } }
  graph['801'] = { class_type: 'SaveVideo', inputs: { video: ['800', 0], filename_prefix: `scene-chat/joined-${randomUUID().slice(0, 8)}`, format: 'mp4', 'format.codec': 'h264' } }
  const entry = await runGraph(settings, graph, { onProgress: o.onProgress, signal, key: o.key })
  const file = outputFiles(entry).find((f) => f.node === '801' && isVideo(f))
  if (!file) throw new Error('ComfyUI joined the parts but saved no video')
  const data = await fetchOutput(base, file)
  await removeOutput(base, file).catch(() => undefined)
  return { data, ext: extOf(file.filename) }
}

/**
 * Video savers write into ComfyUI's output folder (there is no preview node for video, as there is
 * for pictures). Once the app has its copy, the one in the output folder is removed, so the only
 * permanent copy lives in the chat folder, as with pictures. Only when ComfyUI runs on this machine
 * and says where its output folder is; otherwise the file stays where ComfyUI put it.
 */
async function removeOutput(base: string, f: OutputFile): Promise<void> {
  if (f.type !== 'output' || !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(base)) return
  const stats = (await fetch(`${base}/system_stats`, { signal: AbortSignal.timeout(4000) }).then((r) => r.json())) as { system?: { argv?: string[] } }
  const argv = stats.system?.argv ?? []
  const at = argv.indexOf('--output-directory')
  const root = at >= 0 ? argv[at + 1] : undefined
  if (!root) return
  const target = resolve(root, f.subfolder, f.filename)
  if (target.startsWith(resolve(root) + sep)) await rm(target, { force: true })
}

/**
 * Still frames of a video, evenly spaced from the first to the last, as PNGs. ComfyUI does the
 * decoding (LoadVideo), so nothing else has to be installed. For looking at a video frame by frame.
 * count: how many, evenly spaced; or the frames themselves, as positions counted from 0 (ones past
 * the end are left out).
 */
export async function videoFrames(settings: Settings, video: VideoFile, count: number | number[], signal?: AbortSignal): Promise<{ total: number; frames: { index: number; png: Buffer }[] }> {
  const base = trimUrl(settings.comfy.url)
  const name = await uploadFile(settings, video.data, video.ext, videoMime(video.ext))
  const entry = await runGraph(
    settings,
    {
      '1': { class_type: 'LoadVideo', inputs: { file: name } },
      '2': { class_type: 'GetVideoComponents', inputs: { video: ['1', 0] } },
      '3': { class_type: 'PreviewImage', inputs: { images: ['2', 0] } }
    },
    { signal }
  )
  const all = outputFiles(entry).filter(isImage)
  if (!all.length) throw new Error('ComfyUI read no frames from the video')
  let picks: number[]
  if (Array.isArray(count)) picks = [...new Set(count.map((i) => Math.round(i)).filter((i) => i >= 0 && i < all.length))]
  else {
    const n = Math.min(Math.max(Math.round(count), 1), all.length)
    picks = [...new Set(Array.from({ length: n }, (_, i) => (n === 1 ? 0 : Math.round((i * (all.length - 1)) / (n - 1)))))]
  }
  // one after another, see videoSmallFrames
  const frames: { index: number; png: Buffer }[] = []
  for (const index of picks) frames.push({ index, png: await fetchOutput(base, all[index]) })
  return { total: all.length, frames }
}

/**
 * Every frame of a video, in order, scaled down to the width given: for measuring a video frame by
 * frame (cuts.ts), where its size on screen does not matter and all of its frames do. ComfyUI decodes
 * and scales. The frames are fetched one after another, over one connection, never all at once: a
 * burst of connections takes ComfyUI's web server down on Windows (seen 2026-12-07: 141 fetches at a
 * time, "WinError 64 ... Accept failed on a socket" in its log, and the port refused everything until
 * ComfyUI was started again).
 */
export async function videoSmallFrames(settings: Settings, video: VideoFile, width: number, signal?: AbortSignal): Promise<Buffer[]> {
  const base = trimUrl(settings.comfy.url)
  const name = await uploadFile(settings, video.data, video.ext, videoMime(video.ext))
  const entry = await runGraph(
    settings,
    {
      '1': { class_type: 'LoadVideo', inputs: { file: name } },
      '2': { class_type: 'GetVideoComponents', inputs: { video: ['1', 0] } },
      // height 0: it follows the width
      '3': { class_type: 'ImageScale', inputs: { image: ['2', 0], upscale_method: 'area', width, height: 0, crop: 'disabled' } },
      '4': { class_type: 'PreviewImage', inputs: { images: ['3', 0] } }
    },
    { signal }
  )
  const all = outputFiles(entry).filter(isImage)
  if (!all.length) throw new Error('ComfyUI read no frames from the video')
  const frames: Buffer[] = []
  for (const f of all) {
    if (signal?.aborted) throw new Error('Cancelled')
    frames.push(await fetchOutput(base, f))
  }
  return frames
}

/**
 * Runs a graph given in ComfyUI's API format and returns every image (and text) it produced. For work
 * outside the app's own workflows: the lab trying another model family or node chain. The app itself
 * renders through render().
 */
export async function runCustom(
  settings: Settings,
  graph: Record<string, unknown>,
  onProgress?: ProgressFn,
  signal?: AbortSignal,
  onPreview?: PreviewFn,
  timeoutMinutes?: number,
  /** ComfyUI took the job: its id there, by which finishedOutputs finds it again if this process does not live to see it done. */
  onQueued?: (promptId: string) => void,
  /** The PC's memory about once a second while it runs (RunOptions.memory). */
  memory?: (m: MemoryNow) => void
): Promise<CustomOutputs> {
  const entry = await runGraph(settings, graph, { onProgress, signal, onPreview, timeoutMinutes, onQueued, memory })
  return customOutputs(trimUrl(settings.comfy.url), entry)
}

export interface CustomOutputs {
  images: Buffer[]
  videos: VideoFile[]
  audios: AudioFile[]
  texts: string[]
}

async function customOutputs(base: string, entry: HistoryEntry): Promise<CustomOutputs> {
  const files = outputFiles(entry)
  const images: Buffer[] = []
  for (const img of files.filter(isImage).slice(0, 8)) images.push(await fetchOutput(base, img))
  const videos: VideoFile[] = []
  // saved ones only: a node that loads a video lists that file too
  for (const v of files.filter((f) => isVideo(f) && f.type === 'output').slice(0, 2)) videos.push({ data: await fetchOutput(base, v), ext: extOf(v.filename) })
  // sound, saved (SaveAudio and its kin) or only previewed (PreviewAudio, which writes to the temp folder)
  const audios: AudioFile[] = []
  for (const a of files.filter(isAudio).slice(0, 4)) audios.push({ data: await fetchOutput(base, a), ext: extOf(a.filename) })
  return { images, videos, audios, texts: outputTexts(entry) }
}

/**
 * What a job that was queued by an earlier run of this server put out, once ComfyUI has finished it:
 * ComfyUI goes on with a job when the server that asked for it is restarted, and without this its
 * video would lie in ComfyUI's output folder with nothing pointing to it. Waits while the job is
 * running or queued there. Throws when ComfyUI does not know the job any more (it was restarted
 * too, or the job was taken out), when the job failed, and when it is not done in time.
 */
export async function finishedOutputs(settings: Settings, promptId: string, timeoutMinutes = 20, signal?: AbortSignal): Promise<CustomOutputs> {
  const base = trimUrl(settings.comfy.url)
  const started = Date.now()
  for (;;) {
    if (signal?.aborted) throw new Error('Cancelled')
    const entry = ((await fetch(`${base}/history/${promptId}`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.json())) as Record<string, HistoryEntry>)[promptId]
    if (entry) {
      if (entry.status?.status_str === 'error') {
        const err = entry.status.messages?.find((m) => m[0] === 'execution_error')?.[1]?.exception_message
        throw new Error(`ComfyUI error: ${err ?? 'execution failed or was interrupted'}`)
      }
      if (entry.status?.completed || Object.keys(entry.outputs ?? {}).length) return customOutputs(base, entry)
    } else {
      const queue = (await fetch(`${base}/queue`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.json())) as { queue_running?: unknown[][]; queue_pending?: unknown[][] }
      const waiting = [...(queue.queue_running ?? []), ...(queue.queue_pending ?? [])].some((job) => job[1] === promptId)
      if (!waiting) {
        // it may have finished between the two questions: asked once more before it is given up
        const again = ((await fetch(`${base}/history/${promptId}`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.json())) as Record<string, HistoryEntry>)[promptId]
        if (!again) throw new Error('ComfyUI no longer has this job: it is neither in its queue nor among what it finished')
        continue
      }
    }
    if (Date.now() - started > timeoutMinutes * 60_000) throw new Error(`ComfyUI had not finished the job after ${timeoutMinutes} minutes`)
    await new Promise((r) => setTimeout(r, 2000))
  }
}

// ---------- text from a text encoder (ComfyUI as a language model) ----------

/**
 * The text encoders that may write, not only read: those the picture workflow in force loads with a
 * single-file loader, with the family type it loads them as (pictures.textEncodersOf). Some families
 * come with a full language model as their text encoder, one that also takes pictures; an
 * encoder-only one (a T5) cannot generate, and ComfyUI says so when it is asked to. Each is offered as
 * a text model under the id "comfy:<file>" (openrouter.ts).
 */
export const textEncoders = (settings: Settings): string[] => pictures.textEncodersOf(settings).map((e) => e.file)

export interface TextJob {
  /** The text encoder file, as ComfyUI lists it (one of textEncoders). */
  clip: string
  system: string
  prompt: string
  /** The most tokens it may write (the node's max_length; at most 32768). */
  maxTokens?: number
  /** Absent: no sampling, the most likely word each time (the same text for the same question). */
  temperature?: number
  /** Pictures the question is about (PNG or JPEG bytes). */
  images?: Buffer[]
  /** Let the model reason before it answers; the reasoning comes back apart from the answer. */
  thinking?: boolean
}

/**
 * Has a text encoder write: ComfyUI's TextGenerateV2 node, in a graph of its own. The model is the
 * one the image stage loads anyway, so it costs no software and no memory of its own. The price is in
 * how a graph runs: the answer comes in one piece when it is finished (no streaming), behind whatever
 * ComfyUI is rendering at that moment, and the node knows nothing of tool calls or JSON schemas.
 */
export async function generateText(settings: Settings, job: TextJob, signal?: AbortSignal): Promise<{ text: string; thinking: string }> {
  // loaded as the picture workflow loads it: the type is its model family's
  const encoder = pictures.textEncodersOf(settings).find((e) => e.file === job.clip)
  if (!encoder) throw new Error(`"${job.clip}" is not a text encoder the picture workflow in force loads, so it is not known how to load it. Nothing was asked.`)
  const images = await Promise.all((job.images ?? []).slice(0, 8).map((png) => uploadImage(settings, png)))
  const graph: Record<string, unknown> = {
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: job.clip, type: encoder.type, device: 'default' } },
    '11': {
      class_type: 'TextGenerateV2',
      inputs: {
        clip: ['2', 0],
        ...Object.fromEntries(images.map((_, i) => [`images.image${i + 1}`, [`${20 + i}`, 0]])),
        prompt: job.prompt,
        system_prompt: job.system,
        max_length: Math.min(32768, Math.max(16, Math.round(job.maxTokens ?? 1200))),
        ...(job.temperature === undefined
          ? { sampling_mode: 'off' }
          : {
              sampling_mode: 'on',
              'sampling_mode.temperature': Math.min(2, Math.max(0.01, job.temperature)),
              'sampling_mode.top_k': 64,
              'sampling_mode.top_p': 0.95,
              'sampling_mode.min_p': 0.05,
              'sampling_mode.repetition_penalty': 1.05,
              'sampling_mode.presence_penalty': 0,
              // a new seed each time: ComfyUI answers a graph it has run before from its cache, and a reply asked for again has to be a new one
              'sampling_mode.seed': Math.floor(Math.random() * 2 ** 48)
            }),
        thinking: !!job.thinking,
        use_default_template: true
      }
    },
    // two outputs, kept apart by the node that shows each
    '13': { class_type: 'PreviewAny', inputs: { source: ['11', 0] } },
    '14': { class_type: 'PreviewAny', inputs: { source: ['11', 1] } }
  }
  images.forEach((name, i) => (graph[`${20 + i}`] = { class_type: 'LoadImage', inputs: { image: name } }))
  const entry = await runGraph(settings, graph, { signal })
  const shown = (id: string): string => {
    const text = (entry.outputs?.[id] as { text?: unknown } | undefined)?.text
    return Array.isArray(text) ? text.filter((t): t is string => typeof t === 'string').join('') : ''
  }
  return { text: shown('13').trim(), thinking: shown('14').trim() }
}

/**
 * Describes an image with the picture model's own text encoder through ComfyUI's TextGenerateV2 node,
 * so the picture never leaves the machine: the first that the picture workflow in force loads
 * (textEncoders). Refused in words when it loads none.
 */
export async function describeImage(settings: Settings, png: Buffer, instruction: string): Promise<string> {
  const clip = textEncoders(settings)[0]
  if (!clip) throw new Error('The picture workflow in force loads no text encoder that could look at a picture. Set a vision model (one that takes images) for this instead.')
  const { text } = await generateText(settings, {
    clip,
    system: 'You write precise English captions for a text-to-image model. Output only what is asked for.',
    prompt: instruction,
    images: [png],
    maxTokens: 1200
  })
  if (!text) throw new Error('ComfyUI returned no description')
  return text
}
