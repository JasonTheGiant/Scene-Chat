import { readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import * as privatefiles from './privatefiles'
import { libraryDir } from './store'

/**
 * Where the lab's saved trials are kept (lab/savedtrials.ts): one record a trial in the library's
 * folder trials/, under the name the screen allows (privatefiles.ts, docs/screen.md "File names"). A
 * saved trial holds wording (rule words, words found and put, a script's messages, its label and
 * what it is for), so it is <name>.json only when everything in it is rated public, and
 * <name>-private.json in every other case, until its rating settles (screenfiles.ts settleNames).
 *
 * This module only reads and writes the files. It imports nothing of the lab, so the server's
 * settling of names and the audit API's sweep can reach it without loading the trial code.
 */

const FORMAT = 'scenechat-saved-trial'
// -nsfw: the name such a file had before 2026-12-17 (privatefiles.ts migrateNames renames it at the start; a script that does not run that still finds it)
const SUFFIX = /-(?:private|nsfw)$/

export const dir = (): string => join(libraryDir(), 'trials')
/** The plain name of a saved trial's file: the record is there, or beside it under its -private name. */
export const fileOf = (name: string): string => join(dir(), `${name}.json`)

/** The file a saved trial is in now, either name, or undefined. */
export const fileNow = (name: string): string | undefined => privatefiles.recordFile(fileOf(name))

/** A saved trial as it is on disk, from whichever of its two names it has. */
export async function readSaved<T = Record<string, unknown>>(name: string): Promise<T | undefined> {
  const file = fileNow(name)
  if (!file) return undefined
  try {
    const t = JSON.parse(await readFile(file, 'utf8')) as { format?: unknown }
    return t?.format === FORMAT ? (t as T) : undefined
  } catch {
    return undefined
  }
}

/** The names of the saved trials: each once, whichever of its two files it is in. */
export async function savedNames(): Promise<string[]> {
  const files = await readdir(dir()).catch(() => [] as string[])
  const names = files.filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5).replace(SUFFIX, ''))
  return [...new Set(names)].sort()
}

/** Every saved trial, by name. */
export async function readAll<T = Record<string, unknown>>(): Promise<T[]> {
  const out: T[] = []
  for (const n of await savedNames()) {
    const t = await readSaved<T>(n)
    if (t) out.push(t)
  }
  return out
}

/**
 * Writes a saved trial under the name it belongs under, and takes the other name away (privatefiles
 * writeRecord): never two files for one trial. Which name that is: where it is now.
 */
export async function writeSaved(name: string, value: unknown): Promise<string> {
  await mkdir(dir(), { recursive: true })
  const text = JSON.stringify(value, null, 1)
  return privatefiles.writeRecord('trial', fileOf(name), value, async (file) => {
    const tmp = `${file}.${process.pid}.tmp`
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, file)
  })
}

/** Gives every saved trial the name its ratings call for now. How many were renamed. */
export async function settleSavedNames(): Promise<number> {
  let n = 0
  for (const name of await savedNames()) {
    const t = await readSaved(name)
    if (t && (await privatefiles.nameRecord('trial', fileOf(name), t).catch(() => false))) n++
  }
  return n
}
