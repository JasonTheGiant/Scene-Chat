import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, type Dirent } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/**
 * File names that say what is in the file. Whatever the library keeps that is not known to be safe
 * for work is kept under a name that ends in "-private": rules-private.json beside rules.json,
 * chat-private.json in place of chat.json. Someone who lists a folder can tell which files to leave
 * closed without opening any, and a file without the suffix holds only what the screen has rated
 * public (shared/screen.ts).
 *
 * The names follow the ratings, and the app keeps them right: nothing here is named by hand. What
 * has no rating yet is under the -private name until it has one.
 *
 * This file only knows the two names and how to keep one thing in two files. What is safe is
 * decided by a judge that server/screenfiles.ts sets (it needs the ratings, which need the store,
 * which needs this file). Without a judge (a script that loads a store by itself) everything stays
 * under the name it has, and what is new goes under the -private name.
 *
 * Three kinds of thing are kept this way:
 * - a record: one thing in one file (a chat, a character card, a lab session, the owner's brief, a
 *   saved trial of the lab).
 *   The file has one of the two names;
 * - a store of entries: one JSON file that holds many things (the rule blocks, the rulesets, the
 *   packs). The entries are divided over two files, and read back as one;
 * - lines: a text of one entry a line (the lab's notes; the logs of changes), divided likewise.
 *
 * Before 2026-12-17 the suffix was "-nsfw". migrateNames renames every such file and folder of the
 * data folder once, at the server's start; until then (a script that loads a store by itself) the
 * readers here find a thing under its old name when it is under neither of the two, and whatever
 * writes it again moves it to the new one.
 */

/** rules.json → rules-private.json */
export const privateName = (file: string): string => file.replace(/(\.[a-z0-9]+)?$/i, (ext) => `-private${ext}`)

/** rules.json → rules-nsfw.json: the name of before 2026-12-17, only ever read. */
const oldName = (file: string): string => file.replace(/(\.[a-z0-9]+)?$/i, (ext) => `-nsfw${ext}`)

/** The file the other half of a thing is in: its -private name, or its old name while only that one is there. */
const otherNow = (file: string): string => {
  const now = privateName(file)
  if (existsSync(now)) return now
  const old = oldName(file)
  return existsSync(old) ? old : now
}

/** Before a write: a thing still under its old name takes its -private name (when that one is not taken). */
function adopt(file: string): void {
  const old = oldName(file)
  if (!existsSync(old) || existsSync(privateName(file))) return
  try {
    renameSync(old, privateName(file))
  } catch {
    // in use: the old file is still read, and tried again with the next write
  }
}

/** A name of a file or a folder that ends in -nsfw (before its ending, when it has one). */
const OLD_SUFFIX = /-nsfw(\.[A-Za-z0-9]+)?$/

export interface NamesMigration {
  /** Files and folders renamed from -nsfw to -private. */
  renamed: number
  /** Ones left under the old name because their -private name was taken. */
  skipped: number
  /** Ones that could not be renamed (in use, no access). */
  failed: number
}

/**
 * Renames every file and folder under root whose name ends in -nsfw (before its ending, when it has
 * one) to its -private name: the deepest first, so that a folder is renamed after what is in it, and
 * none whose -private name is taken already. Links are not followed. Counts only: no name is
 * returned or logged.
 */
export function renameOldNames(root: string): NamesMigration {
  const out: NamesMigration = { renamed: 0, skipped: 0, failed: 0 }
  const walk = (dir: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const path = join(dir, e.name)
      if (e.isDirectory()) walk(path)
      if (!e.isDirectory() && !e.isFile()) continue
      if (!OLD_SUFFIX.test(e.name)) continue
      const target = join(dir, e.name.replace(OLD_SUFFIX, (_, ext: string | undefined) => `-private${ext ?? ''}`))
      if (existsSync(target)) {
        out.skipped++
        continue
      }
      try {
        renameSync(path, target)
        out.renamed++
      } catch {
        out.failed++
      }
    }
  }
  walk(root)
  return out
}

/**
 * Once, at the server's start and before anything reads the library: every -nsfw name in the data
 * folder becomes a -private name (renameOldNames). Done when the record (<library>/private-names.json)
 * is there; a run that could not rename something is not recorded, so the next start tries again.
 */
export function migrateNames(dataDir: string, libraryDir: string): { ran: boolean } & NamesMigration {
  const record = join(libraryDir, 'private-names.json')
  if (existsSync(record)) return { ran: false, renamed: 0, skipped: 0, failed: 0 }
  const r = renameOldNames(dataDir)
  if (!r.failed) writeWhole(record, JSON.stringify({ at: new Date().toISOString(), ...r }, null, 2))
  return { ran: true, ...r }
}

export type RecordKind = 'chat' | 'character' | 'session' | 'text' | 'trial' | 'style'

export interface Judge {
  /** Everything in this value is rated public. */
  clean(value: unknown): boolean
  /** The same for a whole record, which may be hidden by its owner and may have pictures. */
  record(kind: RecordKind, value: unknown, dir: string): Promise<boolean>
}
let judge: Judge | undefined
export function setJudge(j: Judge | undefined): void {
  judge = j
}
export const judged = (): boolean => !!judge

const mtime = (file: string): number => {
  try {
    return statSync(file).mtimeMs
  } catch {
    return 0
  }
}
const writeWhole = (file: string, text: string): void => {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, text, 'utf8')
  renameSync(tmp, file)
}
const readWhole = (file: string): string | undefined => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}

/** Changes when either of the two files does: what a cache of the two goes by. */
export const stamp = (file: string): string => `${mtime(file)}:${mtime(otherNow(file))}`

// ---------------------------------------------------------------- a record: one thing, one file

/**
 * The file a record is in now: the name given or its -private name (the newer, should both be there),
 * else its old -nsfw name when only that is there, or undefined when it is in none.
 */
export function recordFile(file: string): string | undefined {
  const a = mtime(file)
  const b = mtime(privateName(file))
  if (!a && !b) return mtime(oldName(file)) ? oldName(file) : undefined
  return b >= a ? privateName(file) : file
}

/** The name a record belongs under as it stands. */
export async function recordName(kind: RecordKind, file: string, value: unknown): Promise<string> {
  if (!judge) return recordFile(file) ?? privateName(file)
  return (await judge.record(kind, value, dirname(file))) ? file : privateName(file)
}

/** Writes a record under the name it belongs under, and takes the other name away. */
export async function writeRecord(kind: RecordKind, file: string, value: unknown, write: (file: string) => Promise<void>): Promise<string> {
  adopt(file)
  const target = await recordName(kind, file, value)
  await write(target)
  const other = target === file ? privateName(file) : file
  if (existsSync(other)) await rm(other, { force: true })
  return target
}

/** Gives a record that is on disk the name it belongs under, without writing it again. True when it was renamed. */
export async function nameRecord(kind: RecordKind, file: string, value: unknown): Promise<boolean> {
  adopt(file)
  const now = recordFile(file)
  if (!now) return false
  const target = await recordName(kind, file, value)
  if (target === now) return false
  // read again: a save may have come in between, under either name
  const still = recordFile(file)
  if (still !== now) return false
  await rename(now, target)
  return true
}

// ---------------------------------------------------------------- a store of entries, in two files

/**
 * Where a store's entries are, and what tells one from another. path [] is the store itself when it
 * is a record of entries by key; any other path leads to a list, whose entries are told apart by key().
 */
export interface Container {
  path: string[]
  key?: (entry: any) => string
}

interface Parted {
  in: string[]
  key: string
  /** A list entry's place in the whole list. */
  at?: number
  value: unknown
  /** Rated safe since: it is in the other file too by now, and leaves this one with the next step of the same write. */
  leaving?: true
}
interface PrivateFile {
  split: 1
  entries: Parted[]
}

const at = (root: any, path: string[]): any => path.reduce((node, k) => (node && typeof node === 'object' ? node[k] : undefined), root)
const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((k, i) => k === b[i])

function readParted(file: string): Parted[] {
  const text = readWhole(otherNow(file))
  if (!text) return []
  try {
    const data = JSON.parse(text) as PrivateFile
    return Array.isArray(data?.entries) ? data.entries.filter((e) => e && Array.isArray(e.in) && typeof e.key === 'string') : []
  } catch {
    return []
  }
}

/** The store as one value, from its two files. undefined when there is neither (or the plain one cannot be read and nothing is beside it). */
export function readSplit(file: string, containers: Container[]): unknown | undefined {
  const text = readWhole(file)
  const parted = readParted(file)
  let root: any
  try {
    root = text === undefined ? undefined : JSON.parse(text)
  } catch {
    root = undefined
  }
  if (root === undefined && !parted.length) return undefined
  if (root === undefined || root === null || typeof root !== 'object') root = {}
  for (const c of containers) {
    const mine = parted.filter((e) => same(e.in, c.path))
    if (!mine.length) continue
    if (!c.path.length) {
      // a record of entries by key: an entry that is in both files is the same entry, mid-write
      for (const e of mine) root[e.key] = e.value
      continue
    }
    const parent = at(root, c.path.slice(0, -1))
    if (!parent || typeof parent !== 'object') continue
    const last = c.path[c.path.length - 1]
    const list: unknown[] = Array.isArray(parent[last]) ? parent[last] : (parent[last] = [])
    const keyOf = c.key ?? ((x: any) => String(x?.id ?? ''))
    for (const e of [...mine].sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))) {
      const twin = list.findIndex((x) => keyOf(x) === e.key)
      if (twin >= 0) list[twin] = e.value
      else list.splice(Math.min(e.at ?? list.length, list.length), 0, e.value)
    }
  }
  return root
}

/** The store divided: what goes into the plain file, and the entries for the other. */
function divide(file: string, value: unknown, containers: Container[]): { plain: any; parted: Parted[]; leaving: Parted[] } {
  const before = readParted(file)
  const was = (c: Container, key: string): boolean => before.some((e) => same(e.in, c.path) && e.key === key)
  // without a judge an entry stays where it is, and a new one is not known to be safe
  const plainBefore: any = judge ? undefined : (() => {
    try {
      return JSON.parse(readWhole(file) ?? 'null')
    } catch {
      return undefined
    }
  })()
  const safe = (c: Container, key: string, entry: unknown, known: boolean): boolean => (judge ? judge.clean(entry) : known && !was(c, key))
  const plain: any = JSON.parse(JSON.stringify(value ?? {}))
  const parted: Parted[] = []
  const leaving: Parted[] = []
  for (const c of containers) {
    if (!c.path.length) {
      for (const [key, entry] of Object.entries(plain as Record<string, unknown>)) {
        if (safe(c, key, entry, !!plainBefore && key in plainBefore)) {
          if (was(c, key)) leaving.push({ in: c.path, key, value: entry, leaving: true })
          continue
        }
        parted.push({ in: c.path, key, value: entry })
        delete plain[key]
      }
      continue
    }
    const parent = at(plain, c.path.slice(0, -1))
    const last = c.path[c.path.length - 1]
    const list: unknown[] | undefined = parent && Array.isArray(parent[last]) ? parent[last] : undefined
    if (!list) continue
    const keyOf = c.key ?? ((x: any) => String(x?.id ?? ''))
    const listBefore: unknown[] = Array.isArray(at(plainBefore, c.path)) ? at(plainBefore, c.path) : []
    const kept: unknown[] = []
    list.forEach((entry, i) => {
      const key = keyOf(entry)
      if (safe(c, key, entry, listBefore.some((x) => keyOf(x) === key))) {
        if (was(c, key)) leaving.push({ in: c.path, key, at: i, value: entry, leaving: true })
        kept.push(entry)
      } else parted.push({ in: c.path, key, at: i, value: entry })
    })
    parent[last] = kept
  }
  return { plain, parted, leaving }
}

/**
 * Writes the store as its two files. In three steps, so that a stop between any two of them loses
 * nothing: an entry that moves is in both files before it leaves the one it was in, and reading
 * takes an entry that is in both as one.
 */
export function writeSplit(file: string, value: unknown, containers: Container[]): void {
  adopt(file)
  const { plain, parted, leaving } = divide(file, value, containers)
  const other = privateName(file)
  const put = (entries: Parted[]): void => writeWhole(other, JSON.stringify({ split: 1, entries } satisfies PrivateFile, null, 2))
  if (parted.length || leaving.length) put([...parted, ...leaving])
  writeWhole(file, JSON.stringify(plain, null, 2))
  if (!parted.length) rmSync(other, { force: true })
  else if (leaving.length) put(parted)
}

/** Whether the two files divide the store as the ratings stand; false = writing it again would move something. */
export function settledSplit(file: string, containers: Container[]): boolean {
  const whole = readSplit(file, containers)
  if (whole === undefined) return true
  const { parted } = divide(file, whole, containers)
  const now = readParted(file)
  const name = (e: Parted): string => `${e.in.join('/')}#${e.key}`
  const a = new Set(parted.map(name))
  const b = new Set(now.filter((e) => !e.leaving).map(name))
  return a.size === b.size && [...a].every((k) => b.has(k)) && !now.some((e) => e.leaving)
}

// ---------------------------------------------------------------- lines, in two files

/** One line more of a log that is only written (the logs of changes): under the plain name when what it records is safe. */
export function appendLog(file: string, line: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  adopt(file)
  appendFileSync(judge?.clean(value) ? file : privateName(file), line.endsWith('\n') ? line : `${line}\n`, 'utf8')
}

/** A log from before its two files: nobody has rated what it records, so it goes under the -private name as it is. Once. */
export function retireLog(file: string): void {
  adopt(file)
  if (!existsSync(file) || existsSync(privateName(file))) return
  try {
    renameSync(file, privateName(file))
  } catch {
    // in use: the next start tries again
  }
}

const DATED = /^- (\d{4}-\d{2}-\d{2})\b/
const linesOf = (text: string | undefined): string[] => (text ?? '').split(/\r?\n/).filter((l) => l.trim())

/**
 * A text of dated lines ("- 2026-12-11 …") from its two files, as one text: in the order of the
 * dates (a line with no date goes with the dated line before it), a line that is in both taken once.
 */
export function readLines(file: string): string {
  const keyed = (lines: string[], rank: number): { line: string; date: string; rank: number; i: number }[] => {
    let date = ''
    return lines.map((line, i) => {
      date = DATED.exec(line)?.[1] ?? date
      return { line, date, rank, i }
    })
  }
  const all = [...keyed(linesOf(readWhole(file)), 0), ...keyed(linesOf(readWhole(otherNow(file))), 1)]
  all.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.rank - b.rank || a.i - b.i))
  const seen = new Set<string>()
  const out = all.filter((x) => !seen.has(x.line) && seen.add(x.line)).map((x) => x.line)
  return out.length ? `${out.join('\n')}\n` : ''
}

/** One line more: under the plain name when it is rated safe, else under the other until it is. */
export function appendLine(file: string, line: string): void {
  const text = line.replace(/\r?\n/g, ' ').trim()
  if (!text) return
  mkdirSync(dirname(file), { recursive: true })
  adopt(file)
  appendFileSync(judge?.clean(text) ? file : privateName(file), `${text}\n`, 'utf8')
}

/** Moves the lines to the file each belongs in as the ratings stand. True when something moved. */
export function settleLines(file: string): boolean {
  if (!judge) return false
  adopt(file)
  const plain = linesOf(readWhole(file))
  const other = linesOf(readWhole(privateName(file)))
  const toOther = plain.filter((l) => !judge!.clean(l))
  const toPlain = other.filter((l) => judge!.clean(l))
  if (!toOther.length && !toPlain.length) return false
  const join = (lines: string[]): string => (lines.length ? `${lines.join('\n')}\n` : '')
  const dedupe = (lines: string[]): string[] => [...new Set(lines)]
  // as with a store: a line that moves is in both files before it leaves the one it was in
  if (toOther.length) writeWhole(privateName(file), join(dedupe([...other, ...toOther])))
  writeWhole(file, join(dedupe([...plain.filter((l) => !toOther.includes(l)), ...toPlain])))
  const rest = dedupe([...other.filter((l) => !toPlain.includes(l)), ...toOther])
  if (rest.length) writeWhole(privateName(file), join(rest))
  else rmSync(privateName(file), { force: true })
  return true
}

// ---------------------------------------------------------------- what there is to keep right

/** The stores, texts of lines and logs there are, as the modules that keep them say: what settling the names goes through. */
export const kept: { stores: { file: () => string; containers: Container[] }[]; lines: (() => string)[]; logs: (() => string)[] } = { stores: [], lines: [], logs: [] }

/** Divides every store and every text of lines as the ratings stand now. How many were written again. */
export function settleStores(): number {
  if (!judge) return 0
  let n = 0
  for (const s of kept.stores) {
    if (settledSplit(s.file(), s.containers)) continue
    writeSplit(s.file(), readSplit(s.file(), s.containers), s.containers)
    n++
  }
  for (const f of kept.lines) if (settleLines(f())) n++
  for (const f of kept.logs) retireLog(f())
  return n
}
