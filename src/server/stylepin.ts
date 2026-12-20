import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_STYLE } from '../shared/styles'
import { libraryDir, savedSettings } from './store'
import * as styles from './styles'

/**
 * Every style owns its values (docs/styles.md, "Every style owns its values"): the switch, once.
 *
 * Before it, a style other than the default one held only the values it set and read the rest from
 * Settings, so a change of Settings (the lab's set_video with style "default") moved every such style
 * with it. From now on such a style holds all its picture and video values (styles.put makes them
 * whole), and at the first start of the app with this build every style from before is made whole as
 * it is made at that moment (styles.makeWhole): nothing any style makes changes at the switch, and
 * after it a change of Settings reaches the default style only.
 *
 * As isolationmigrate.migrateAtStart: the styles files are copied first, as they are, into
 * library/before-style-pinning; the record is written last, so a run that fails is tried again at the
 * next start, and a library that has the record is not touched again. A library with no styles file
 * (a new one) gets the record and nothing else. The log line and the record hold counts and ids only.
 */

export interface PinningRecord {
  at: string
  backup: { folder: string; files: string[] }
  /** Styles other than the default one; how many were made whole, and how many held every value already; the ids made whole. */
  styles: { count: number; pinned: number; alreadyWhole: number; ids: string[] }
}

const RECORD = 'style-pinning.json'
const BACKUP = 'before-style-pinning'
// the files a style lives in (styles.ts, kept in two by the screen); the change log is only appended to
const WRITES = ['styles.json', 'styles-private.json']

/** The start-up run's record, or undefined while it has not run (the audit call styles:pinning). */
export function pinningRecord(): PinningRecord | undefined {
  const f = join(libraryDir(), RECORD)
  if (!existsSync(f)) return undefined
  return JSON.parse(readFileSync(f, 'utf8')) as PinningRecord
}

/** Makes every style whole once (see above). { ran: false } when the library has the record already. */
export async function pinAtStart(): Promise<{ ran: false } | { ran: true; record: PinningRecord }> {
  const lib = libraryDir()
  if (existsSync(join(lib, RECORD))) return { ran: false }
  const folder = join(lib, BACKUP)
  const files: string[] = []
  for (const name of WRITES) {
    const from = join(lib, name)
    if (!existsSync(from)) continue
    mkdirSync(folder, { recursive: true })
    // a backup from an earlier run that failed is kept: it is the one from before any write
    const to = join(folder, name)
    if (!existsSync(to)) copyFileSync(from, to)
    files.push(name)
  }
  const done = files.length ? styles.makeWhole(await savedSettings(), 'the app (every style owns its values, at the start)') : { pinned: [], already: [] }
  const record: PinningRecord = {
    at: new Date().toISOString(),
    backup: { folder: BACKUP, files },
    styles: { count: styles.list().filter((s) => s.id !== DEFAULT_STYLE).length, pinned: done.pinned.length, alreadyWhole: done.already.length, ids: done.pinned }
  }
  mkdirSync(lib, { recursive: true })
  const tmp = join(lib, `${RECORD}.tmp`)
  writeFileSync(tmp, JSON.stringify(record, null, 1))
  renameSync(tmp, join(lib, RECORD))
  return { ran: true, record }
}
