import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Graph } from '../lab/graph'
import { PICTURE_NUMBER_KEYS, type PictureNumbers, type Settings } from '../shared/types'
import { DEFAULT_SETTINGS, libraryDir } from './store'

/**
 * The records of the picture workflows on disk (library/picture-workflows), read synchronously with a
 * stamp cache, and the values that belong to each workflow (PICTURE_NUMBER_KEYS): kept with it, and
 * brought back when it is picked again, as a video model's numbers are kept with its workflow.
 *
 * A module of its own, and a small one, because the settings are read through it: a style that names
 * another picture workflow than Settings has (stylescope.ts) and a trial that tries one
 * (trialinputs.ts) are laid over that workflow's values, never over the values Settings holds for
 * another. pictures.ts checks, adopts and fills the graphs.
 *
 * With no picture workflow set (''), the values Settings holds belong to none, and are not kept.
 */

/** A picture workflow's name: as a video workflow's. */
export const PICTURE_NAME = /^[a-z0-9][a-z0-9-]{1,40}$/
export const pictureDir = (): string => join(libraryDir(), 'picture-workflows')
export const pictureFile = (name: string): string => join(pictureDir(), `${name}.json`)

/** A picture workflow as the library keeps it. */
export interface PictureRecord {
  name: string
  description: string
  adoptedAt: string
  placeholders: string[]
  graph: Graph
  /** The values that belong to it, as it was last in force. */
  numbers?: PictureNumbers
}

const cache = new Map<string, { stamp: string; value: unknown }>()
const stampOf = (file: string): string => {
  try {
    const s = statSync(file)
    return `${s.mtimeMs}:${s.size}`
  } catch {
    return ''
  }
}

/** A JSON file as it is on disk now: read once for each change of it. undefined: none, or not JSON. */
function readCached(file: string): unknown {
  const stamp = stampOf(file)
  if (!stamp) {
    cache.delete(file)
    return undefined
  }
  const had = cache.get(file)
  if (had && had.stamp === stamp) return had.value
  let value: unknown
  try {
    value = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    value = undefined
  }
  cache.set(file, { stamp, value })
  return value
}

/** Writes a file whole: a temporary file renamed over it, so a reader never finds half of one. */
function writeWhole(file: string, value: unknown): void {
  mkdirSync(pictureDir(), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  renameSync(tmp, file)
  cache.delete(file)
}

/** The record of an adopted picture workflow, or undefined when there is none of that name. */
export function readRecord(name: string): PictureRecord | undefined {
  if (!PICTURE_NAME.test(name)) return undefined
  const v = readCached(pictureFile(name)) as PictureRecord | undefined
  return v && typeof v === 'object' && v.name === name && v.graph && typeof v.graph === 'object' ? v : undefined
}

export function writeRecord(r: PictureRecord): void {
  if (!PICTURE_NAME.test(r.name)) throw new Error(`"${r.name}" is not a workflow name.`)
  writeWhole(pictureFile(r.name), r)
}

/** Whether an adopted picture workflow of this name is in the library. */
export const isPictureWorkflow = (name: string): boolean => PICTURE_NAME.test(name) && existsSync(pictureFile(name))

/** The values of the picture workflow in force, as Settings has them. */
export const numbersOf = (c: Settings['comfy']): PictureNumbers => Object.fromEntries(PICTURE_NUMBER_KEYS.map((k) => [k, structuredClone(c[k])])) as unknown as PictureNumbers

/**
 * What a workflow that has never been in force starts with: no model files (the app knows no file of
 * any graph's), no add-ons, and the numbers the app starts with.
 */
export function freshNumbers(_name: string): PictureNumbers {
  return { ...numbersOf(DEFAULT_SETTINGS.comfy), unet: '', clip: '', vae: '', loras: [] }
}

/** The values kept with a picture workflow, or what it starts with when it has none kept ('' is none: nothing is kept with it). */
export function keptNumbers(name: string): PictureNumbers {
  const kept = name ? readRecord(name)?.numbers : undefined
  return { ...freshNumbers(name), ...(kept && typeof kept === 'object' ? kept : {}) }
}

/** Keeps these values with a picture workflow: written only when they differ from what it has. '' and a workflow that is not in the library keep nothing. */
export function keepNumbers(name: string, numbers: PictureNumbers): void {
  if (!name) return
  const r = readRecord(name)
  if (r && JSON.stringify(r.numbers) !== JSON.stringify(numbers)) writeRecord({ ...r, numbers })
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/**
 * A change of the image settings as it is saved (store.saveSettings). When it picks another picture
 * workflow, the values of the one in force are kept with it, and those kept with the new one come back
 * in their place. A value the change itself sets to something else than it was is the caller's own
 * and stands; one it only repeats (a whole settings form sent back) is the old workflow's, and the
 * kept one takes its place. While an adopted workflow is in force, every change of its values is
 * kept with it as it is saved (follow).
 */
export function switchedPatch(prev: Settings['comfy'], patch: Partial<Settings['comfy']>): Partial<Settings['comfy']> {
  const from = prev.workflow ?? ''
  const to = patch.workflow ?? from
  if (to === from) return patch
  keepNumbers(from, numbersOf(prev))
  const back = keptNumbers(to)
  const out: Record<string, unknown> = { ...patch }
  for (const k of PICTURE_NUMBER_KEYS) {
    if (k in patch && !same(patch[k], prev[k])) continue
    out[k] = structuredClone(back[k])
  }
  return out as Partial<Settings['comfy']>
}

/** After a save: the values of the adopted workflow in force are kept with it. */
export function followSaved(next: Settings['comfy']): void {
  const name = next.workflow ?? ''
  if (name) keepNumbers(name, numbersOf(next))
}

/**
 * The image settings laid over for a picture workflow that is not the one they are for (a style that
 * names another, a trial that tries one): the values kept with that workflow in place of the ones
 * given. The same workflow: the settings as they are.
 */
export function comfyFor(c: Settings['comfy'], name: string): Settings['comfy'] {
  if (name === (c.workflow ?? '')) return c
  return { ...c, ...keptNumbers(name), workflow: name }
}
