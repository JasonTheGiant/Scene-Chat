import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import * as privatefiles from './privatefiles'
import { dataDir } from './store'

/**
 * Where style files are kept (stylefile.ts): the folder styles/ beside the folder of pack files. A
 * style file holds wording (the style's name and sentence, its own rules, its packs' wording), so a
 * file the app writes is <id>.style.json only when everything in it is rated public, and
 * <id>.style-private.json in every other case, until its rating settles (screenfiles.ts settleNames), as
 * a saved trial is named (savedtrialfiles.ts, docs/screen.md "File names"). A file the owner puts there
 * keeps the name it came with until the app settles it.
 *
 * This module only reads and writes the files. It imports nothing of the packs or the rulesets, so the
 * server's settling of names and the audit API's sweep can reach it cheaply.
 */

const FORMAT = 'scene-chat-style-file'
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,80}\.json$/
// -nsfw: the name such a file had before 2026-12-17 (privatefiles.ts migrateNames renames it at the start; a script that does not run that still finds it)
const SUFFIX = /-(?:private|nsfw)(\.json)$/
const MAX_CHARACTERS = 30_000_000

export const folder = (): string => join(dataDir(), 'styles')

/** The plain name of a file: the one without -private. */
const plainOf = (name: string): string => name.replace(SUFFIX, '$1')

/** The style files in the folder: each once, under the name it has on disk now. */
export async function fileNames(): Promise<string[]> {
  const names = (await readdir(folder()).catch(() => [] as string[])).filter((n) => FILE_NAME.test(n))
  return names.sort()
}

/** A file of the folder by its name, under either of its two names. */
export function pathOf(rawName: unknown): string | undefined {
  const name = typeof rawName === 'string' ? basename(rawName.trim()) : ''
  if (!FILE_NAME.test(name)) return undefined
  return privatefiles.recordFile(join(folder(), plainOf(name)))
}

/** The text of a file of the folder, by its name (either name). */
export async function readNamed(rawName: unknown): Promise<string> {
  const path = pathOf(rawName)
  const there = await fileNames()
  if (!path)
    throw new Error(
      `There is no style file "${String(rawName ?? '')}" in ${folder()}. The files there: ${there.join(', ') || 'none'}. A file from someone else has to be put into that folder first (the owner does that), or brought in through the app.`
    )
  const text = await readFile(path, 'utf8')
  if (text.length > MAX_CHARACTERS) throw new Error('That is not a style file: it is far larger than one can be.')
  return text
}

/** A file of the folder as a style file, or undefined when it is not one. */
async function readValue(path: string): Promise<Record<string, unknown> | undefined> {
  try {
    const v = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    return v && typeof v === 'object' && v.format === FORMAT ? v : undefined
  } catch {
    return undefined
  }
}

/** The files of the folder with the style each holds. */
export async function list(): Promise<{ file: string; style?: { id: string; name: string }; exportedAt?: string; bytes: number }[]> {
  const out: { file: string; style?: { id: string; name: string }; exportedAt?: string; bytes: number }[] = []
  for (const file of await fileNames()) {
    const path = join(folder(), file)
    const v = await readValue(path)
    const s = v?.style as { id?: unknown; name?: unknown } | undefined
    const bytes = (await stat(path).catch(() => undefined))?.size ?? 0
    out.push({
      file,
      ...(s && typeof s.id === 'string' ? { style: { id: s.id, name: typeof s.name === 'string' ? s.name : s.id } } : {}),
      ...(typeof v?.exportedAt === 'string' ? { exportedAt: v.exportedAt } : {}),
      bytes
    })
  }
  return out
}

/** Every style file of the folder as it is on disk (for the audit API's sweep). */
export async function readAll(): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = []
  for (const file of await fileNames()) {
    const v = await readValue(join(folder(), file))
    if (v) out.push(v)
  }
  return out
}

/**
 * Writes a style file under the name it belongs under (<name>.json or <name>-private.json), and takes the
 * other name away (privatefiles writeRecord): never two files for one. The path it is at.
 */
export async function write(name: string, value: unknown): Promise<string> {
  await mkdir(folder(), { recursive: true })
  const text = JSON.stringify(value, null, 2)
  return privatefiles.writeRecord('style', join(folder(), plainOf(name)), value, async (file) => {
    const tmp = `${file}.${process.pid}.tmp`
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, file)
  })
}

/** Gives every style file of the folder the name its ratings call for now. How many were renamed. */
export async function settleNames(): Promise<number> {
  let n = 0
  for (const file of await fileNames()) {
    const v = await readValue(join(folder(), file))
    if (v && (await privatefiles.nameRecord('style', join(folder(), plainOf(file)), v).catch(() => false))) n++
  }
  return n
}
