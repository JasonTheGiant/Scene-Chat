import { mkdirSync, readFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ResourceMark } from '../shared/resources'
import { libraryDir } from './store'
import { inTrial } from './trialinputs'

/**
 * What is remembered about the models on this PC, beside what can be read off the settings: the
 * owner's marks (keep, may go) and when each model was last used. The list of models itself is put
 * together in src/lab/inventory.ts; this file only keeps the two things that cannot be worked out.
 *
 * Uses are noted where they happen: every graph sent to ComfyUI is read for the model files it names
 * (comfy.ts runGraph), and every call of a local language model is counted (openrouter.ts). A graph
 * names a file as ComfyUI lists it, without its folder, so uses are kept by that name.
 *
 * Kept in <data>/library/models.json. Nothing here imports anything but the store, so that the
 * modules that render and that call models can note a use without pulling the inventory in.
 */

export interface Mark {
  mark: ResourceMark
  note?: string
  at: number
}
interface Use {
  last: number
  count: number
}
interface Ledger {
  /** By resource key ("file:<folder>/<name>", "text:<name>"). */
  marks: Record<string, Mark>
  /** By the name a graph gives a file (lower case, forward slashes), or "text:<name>" for a language model. */
  uses: Record<string, Use>
  /** Since when uses are noted as they happen. */
  since: number
  /** What was read into it once from what was already there (the pictures of chats, the model history). */
  seeded?: string[]
}

const file = (): string => join(libraryDir(), 'models.json')
let ledger: Ledger | undefined
let saving: NodeJS.Timeout | undefined

function all(): Ledger {
  if (ledger) return ledger
  let read: Partial<Ledger> = {}
  try {
    read = JSON.parse(readFileSync(file(), 'utf8')) as Partial<Ledger>
  } catch {
    /* first run */
  }
  ledger = { marks: read.marks ?? {}, uses: read.uses ?? {}, since: read.since ?? Date.now(), seeded: read.seeded }
  return ledger
}

function save(soon = true): void {
  clearTimeout(saving)
  const write = (): void => {
    mkdirSync(libraryDir(), { recursive: true })
    const tmp = `${file()}.${process.pid}.tmp`
    void writeFile(tmp, JSON.stringify(all(), null, 1), 'utf8')
      .then(() => rename(tmp, file()))
      .catch(() => undefined)
  }
  if (soon) write()
  // uses come in bursts (every call of a reply, every graph of a video): written once they have settled
  else saving = setTimeout(write, 5000)
}

/** A file's name as a graph gives it, made comparable: "Sub\\File.safetensors" is "sub/file.safetensors". */
export const fileUseKey = (name: string): string => name.replace(/\\/g, '/').toLowerCase()
export const textUseKey = (name: string): string => `text:${name.replace(/^local:/, '')}`

const MODEL_FILE = /\.(safetensors|sft|gguf|ckpt|pt|pth|bin|onnx)$/i

function note(key: string, at: number, count: number): void {
  const uses = all().uses
  const u = uses[key]
  uses[key] = { last: Math.max(u?.last ?? 0, at), count: (u?.count ?? 0) + count }
}

/** A graph is about to run in ComfyUI: every model file it names was used now. */
export function noteGraph(graph: unknown): void {
  // a lab trial leaves the library as it was, byte for byte: its renders are tries, and the owner's record of uses is not written from them
  if (inTrial()) return
  try {
    const names = new Set<string>()
    for (const node of Object.values((graph ?? {}) as Record<string, { inputs?: Record<string, unknown> } | undefined>))
      for (const v of Object.values(node?.inputs ?? {})) if (typeof v === 'string' && v.length < 300 && MODEL_FILE.test(v)) names.add(fileUseKey(v))
    if (!names.size) return
    for (const n of names) note(n, Date.now(), 1)
    save(false)
  } catch {
    /* a use that could not be noted is not worth failing a render for */
  }
}

/** A language model of the local server was called. */
export function noteText(model: string): void {
  // a lab trial leaves the library as it was, byte for byte: a model it tries is not one the owner used (as pipeline.ts used())
  if (inTrial()) return
  note(textUseKey(model), Date.now(), 1)
  save(false)
}

/** Uses found in what was there before records began (the pictures and replies of chats, ComfyUI's history), by use key: kept unless a later one is known. */
export function noteEarlier(found: { key: string; at: number; count: number }[]): void {
  for (const f of found) note(f.key, f.at, f.count)
  save()
}

export const useOf = (key: string): Use | undefined => all().uses[key]
export const markOf = (key: string): Mark | undefined => all().marks[key]
export const marks = (): Record<string, Mark> => all().marks
export const recordsSince = (): number => all().since

/** Sets the owner's mark on a model, or takes it away (mark undefined). */
export function setMark(key: string, mark: ResourceMark | undefined, noteText?: string): void {
  if (mark) all().marks[key] = { mark, at: Date.now(), ...(noteText ? { note: noteText } : {}) }
  else delete all().marks[key]
  save()
}

/** Something that is read in once (see seeded): true the first time it is asked for, and never again. */
export function firstTime(what: string): boolean {
  const l = all()
  if (l.seeded?.includes(what)) return false
  l.seeded = [...(l.seeded ?? []), what]
  save()
  return true
}
