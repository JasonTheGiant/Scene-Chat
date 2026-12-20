import { existsSync } from 'node:fs'
import { readdir, readFile, realpath, stat, statfs } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, parse } from 'node:path'

/**
 * Room on the PC's drives, for the lab: how much is free where its downloads land, what takes the
 * space there, and which of those files are the lab's own (the only ones it may ask to remove).
 *
 * A download is checked against the free space of the drive it lands on before it starts (roomFor),
 * wherever it comes from. A models folder can hold links to other drives, so space is always asked
 * for the folder a file goes into, never for the models folder as a whole.
 */

const GB = 1024 ** 3
/** Bytes as GB, with the digits worth reading. */
export const gb = (bytes: number): number => Number((bytes / GB).toFixed(bytes < 10 * GB ? 2 : 1))

/** A size as a person reads it: "2.31 GB", "412 MB". */
export const sizeText = (bytes: number): string => (bytes >= GB ? `${gb(bytes)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`)

/** What a download leaves free on its drive, beside a twentieth of its own size. */
export const KEEP_FREE = 2 * GB
/** What a file of this size needs free before it is fetched. */
export const needsFree = (bytes: number): number => bytes * 1.05 + KEEP_FREE

/** Free and total bytes of the drive a path is on (the path itself need not exist yet). undefined when the system does not say. */
export async function spaceAt(path: string): Promise<{ free: number; total: number } | undefined> {
  let at = path
  while (!existsSync(at)) {
    const up = dirname(at)
    if (up === at) return undefined
    at = up
  }
  try {
    const s = await statfs(at)
    const size = Number(s.bsize)
    return { free: Number(s.bavail) * size, total: Number(s.blocks) * size }
  } catch {
    return undefined
  }
}

/** The drive a path is really on ("F:"), links followed. */
export async function driveOf(path: string): Promise<string> {
  let at = path
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at)
  const real = await realpath(at).catch(() => at)
  return parse(real).root.replace(/[\\/]+$/, '') || '/'
}

/**
 * Refuses a download its drive has no room for, before anything is fetched. Resolves with the free
 * bytes there (undefined when the system does not say: then nothing is checked).
 */
export async function roomFor(dir: string, bytes: number, name: string): Promise<number | undefined> {
  const space = await spaceAt(dir)
  if (!space) return undefined
  if (space.free < needsFree(bytes))
    throw new Error(
      `Not enough disk space for ${name}: it is ${gb(bytes)} GB, and drive ${await driveOf(dir)} has ${gb(space.free)} GB free (a download needs its own size and a twentieth more, and leaves ${gb(KEEP_FREE)} GB free). Nothing was downloaded. disk_space shows what takes the room there, the lab's own downloads among it; tell the owner the numbers, since making room is theirs to decide.`
    )
  return space.free
}

/** What a finished download says about the drive it went to. */
export async function roomNow(dir: string, before: number | undefined): Promise<Record<string, unknown> | undefined> {
  const space = await spaceAt(dir)
  if (!space) return undefined
  return { drive: await driveOf(dir), freeGBBefore: before === undefined ? undefined : gb(before), freeGBNow: gb(space.free) }
}

// ---------- what is in the models folder ----------

const SIDECAR = '.civitai.json'
/** How long after its last write an unfinished download counts as still being written. */
const BEING_WRITTEN_MS = 3 * 60_000

export interface FolderSize {
  folder: string
  bytes: number
  files: number
}
/** A model file the lab downloaded: it has the record a lab download leaves beside it. */
export interface OwnFile {
  folder: string
  /** Inside the folder, as ComfyUI lists it. */
  name: string
  bytes: number
  downloadedAt?: string
  from?: string
  source?: string
}
/** What an interrupted download left behind. */
export interface PartFile {
  folder: string
  name: string
  bytes: number
  /** Written to in the last minutes: a download is probably running into it. */
  active: boolean
}

interface Found {
  bytes: number
  files: number
  sidecars: string[]
  parts: { file: string; bytes: number; at: number }[]
}

async function walk(dir: string, out: Found, seen: Set<string>, depth = 0): Promise<void> {
  if (depth > 8) return
  // a folder reached twice (a link back into the tree) is counted once
  const real = await realpath(dir).catch(() => dir)
  if (seen.has(real)) return
  seen.add(real)
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const e of entries) {
    const path = join(dir, e.name)
    // a link is what it points to
    const info = await stat(path).catch(() => undefined)
    if (!info) continue
    if (info.isDirectory()) await walk(path, out, seen, depth + 1)
    else if (info.isFile()) {
      out.bytes += info.size
      out.files++
      if (e.name.endsWith(SIDECAR)) out.sidecars.push(path)
      else if (e.name.endsWith('.part')) out.parts.push({ file: path, bytes: info.size, at: info.mtimeMs })
    }
  }
}

/** The size of everything under a folder. */
export async function sizeOf(dir: string): Promise<{ bytes: number; files: number }> {
  const out: Found = { bytes: 0, files: 0, sidecars: [], parts: [] }
  await walk(dir, out, new Set())
  return { bytes: out.bytes, files: out.files }
}

/**
 * The models folder, folder by folder: how much each holds, the files the lab downloaded, and
 * downloads that were cut off. Sizes are read from the file system; no file is opened but the
 * lab's own records.
 */
export async function survey(modelsDir: string): Promise<{ folders: FolderSize[]; own: OwnFile[]; parts: PartFile[] }> {
  const folders: FolderSize[] = []
  const own: OwnFile[] = []
  const parts: PartFile[] = []
  const seen = new Set<string>()
  const top = await readdir(modelsDir, { withFileTypes: true }).catch(() => [])
  for (const e of top) {
    const dir = join(modelsDir, e.name)
    if (!(await stat(dir).catch(() => undefined))?.isDirectory()) continue
    const found: Found = { bytes: 0, files: 0, sidecars: [], parts: [] }
    await walk(dir, found, seen)
    folders.push({ folder: e.name, bytes: found.bytes, files: found.files })
    const inside = (file: string): string => file.slice(dir.length + 1)
    for (const side of found.sidecars) {
      const file = side.slice(0, -SIDECAR.length)
      const info = await stat(file).catch(() => undefined)
      if (!info?.isFile()) continue
      let record: { modelName?: string; source?: string; downloadedAt?: string } = {}
      try {
        record = JSON.parse(await readFile(side, 'utf8')) as typeof record
      } catch {
        /* a record that cannot be read still marks the file */
      }
      own.push({ folder: e.name, name: inside(file), bytes: info.size, downloadedAt: record.downloadedAt, from: record.modelName, source: record.source })
    }
    for (const p of found.parts) parts.push({ folder: e.name, name: inside(p.file), bytes: p.bytes, active: Date.now() - p.at < BEING_WRITTEN_MS })
  }
  folders.sort((a, b) => b.bytes - a.bytes)
  own.sort((a, b) => b.bytes - a.bytes)
  return { folders, own, parts }
}

const MODEL_FILE = /\.(safetensors|sft|gguf|ckpt|pt|pth|bin|onnx)$/i

/** A model file of the models folder, whoever put it there. */
export interface ModelFile {
  folder: string
  /** Inside the folder, as ComfyUI lists it. */
  name: string
  bytes: number
  modified: number
  /** The record a lab download leaves beside the file: present when the lab downloaded it. */
  lab?: { from?: string; source?: string; downloadedAt?: string }
}

/** Every model file of the models folder (by its ending: weights, not the notes and previews beside them). */
export async function modelFiles(modelsDir: string): Promise<ModelFile[]> {
  const out: ModelFile[] = []
  const seen = new Set<string>()
  const visit = async (top: string, dir: string, depth: number): Promise<void> => {
    if (depth > 8) return
    const real = await realpath(dir).catch(() => dir)
    if (seen.has(real)) return
    seen.add(real)
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = join(dir, e.name)
      const info = await stat(path).catch(() => undefined)
      if (!info) continue
      if (info.isDirectory()) await visit(top, path, depth + 1)
      else if (info.isFile() && MODEL_FILE.test(e.name)) {
        let lab: ModelFile['lab']
        try {
          const record = JSON.parse(await readFile(path + SIDECAR, 'utf8')) as { modelName?: string; source?: string; downloadedAt?: string }
          lab = { from: record.modelName, source: record.source, downloadedAt: record.downloadedAt }
        } catch {
          /* not one the lab downloaded */
        }
        out.push({ folder: top, name: path.slice(join(modelsDir, top).length + 1), bytes: info.size, modified: info.mtimeMs, lab })
      }
    }
  }
  for (const e of await readdir(modelsDir, { withFileTypes: true }).catch(() => [])) {
    const dir = join(modelsDir, e.name)
    if ((await stat(dir).catch(() => undefined))?.isDirectory()) await visit(e.name, dir, 0)
  }
  return out
}

/** Whether a file was written to in the last minutes. */
export async function beingWritten(file: string): Promise<boolean> {
  const info = await stat(file).catch(() => undefined)
  return !!info && Date.now() - info.mtimeMs < BEING_WRITTEN_MS
}

// ---------- the drives ----------

/** Where Ollama keeps its models: where the owner pointed it (OLLAMA_MODELS), or its place in the user folder. */
export const ollamaModelsDir = (): string => process.env.OLLAMA_MODELS?.trim() || join(homedir(), '.ollama', 'models')

export interface Drive {
  drive: string
  free: number
  total: number
}

/** Every drive of the PC that answers, with its free and total space. On Windows the lettered drives; elsewhere the drives of the paths given. */
export async function drives(paths: string[]): Promise<Drive[]> {
  const roots = process.platform === 'win32' ? [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((l) => `${l}:\\`) : [...new Set(await Promise.all(paths.map(driveOf)))]
  const found = await Promise.all(
    roots.map(async (root) => {
      // a drive that does not answer at once (an empty card reader, a network drive that is away) is left out
      const space = await Promise.race([statfs(root).then((s) => ({ free: Number(s.bavail) * Number(s.bsize), total: Number(s.blocks) * Number(s.bsize) })).catch(() => undefined), new Promise<undefined>((r) => setTimeout(() => r(undefined), 1500))])
      return space?.total ? { drive: root.replace(/[\\/]+$/, '') || '/', ...space } : undefined
    })
  )
  return found.filter((d): d is Drive => !!d)
}
