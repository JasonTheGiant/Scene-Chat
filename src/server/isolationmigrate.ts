/**
 * Rule isolation's migration (docs/rule-isolation.md, slice A): every model a style uses today keeps
 * being told what it was told before the switch, as its own rules.
 *
 * Before rule isolation a model was told a block worded for a model (PACK_BLOCKS) in levels: the shared
 * block, its family's text and its pack's own version, each in place of what is above it or after it.
 * Since then a model is told its pack's own text for the input type and nothing else. So, for every pack
 * a style uses today (the picture pack of each style; the packs of the
 * video workflows of both video profiles in every role, and of the workflows rulesets name), the text
 * those levels came to is written as the pack's own text of each block and each input type the pack
 * runs (main, and end and extend where it has such a workflow), marked copied from the archive and
 * untested; a pack's own text that already stood in place of the levels is kept as it is. Likewise the
 * general video and caption parts of rulesets (or a family's text of them) are written into videoFor /
 * captionFor of those packs, where the ruleset has no text for the pack yet. Nothing is deleted: the
 * shared blocks, the family texts and the general parts stay where they are, as the archive.
 *
 * A dry run by default: it writes nothing and prints counts only, never a text, a pack's id or a
 * model's name. --apply writes. Running it twice writes nothing the second time.
 * The server runs it once at its start, after a backup of the files it writes (migrateAtStart). A dry run
 * on a scratch folder: SCENECHAT_DATA=<folder> npx tsx scripts/isolationmigrate.ts [--apply]
 */
import type { ModelPack, PackInput, PackKind, PackText } from '../shared/packs'

export interface MigrationReport {
  apply: boolean
  /** The packs a style uses today, by kind; and workflows of a style in no pack yet (the app makes their packs at the start, and --apply does). */
  packs: Record<PackKind, number>
  packsToMake: number
  /** Texts of blocks: written (or to be written), kept (a pack's own text that already stood in place), legacy (such a text of video.rules with the code's former advice added after it), empty (the levels come to nothing). */
  texts: { write: number; kept: number; legacy: number; empty: number }
  /** Per block id: texts written or to be written. */
  byBlock: Record<string, number>
  /** Ruleset parts copied into a pack's own text (or to be), and those that had one for the pack already. */
  rulesetParts: { write: number; kept: number }
  /** What was written, for a check that reads the library (no text): pack id, key, characters. Only with --apply. */
  written?: { pack: string; key: string; characters: number }[]
}

/** The input type a workflow is to its pack: main for a workflow that starts a video (main, more), end, extend. */
function inputsOf(p: ModelPack): PackInput[] {
  if (p.kind === 'picture') return ['main']
  return ['main', ...(p.video.endWorkflow ? (['end'] as const) : []), ...(p.video.extendWorkflow ? (['extend'] as const) : [])]
}

export async function migrate(o: { apply: boolean; by?: string }): Promise<MigrationReport> {
  // the rule blocks are declared where they are used
  await import('./prompts')
  const store = await import('./store')
  const packs = await import('./packs')
  const rules = await import('./rules')
  // video.rules with the advice the code gave beside it before isolation, once (the same as a copy from the archive)
  const { withLegacyAdvice: withLegacy } = await import('./prompts')
  const rulesets = await import('./rulesets')
  const styles = await import('./styles')
  const videos = await import('./video')
  const { withStyle } = await import('./stylescope')
  const { PACK_BLOCKS, textKey, inputOfRole, packRoleOf } = await import('../shared/packs')
  const by = o.by ?? 'the isolation migration'

  const report: MigrationReport = { apply: o.apply, packs: { video: 0, picture: 0 }, packsToMake: 0, texts: { write: 0, kept: 0, legacy: 0, empty: 0 }, byBlock: {}, rulesetParts: { write: 0, kept: 0 }, ...(o.apply ? { written: [] } : {}) }

  // every style's settings, as a turn in it reads them
  const settingsOf = async (): Promise<Awaited<ReturnType<typeof store.getSettings>>[]> => {
    const out = []
    for (const s of styles.list()) out.push(await withStyle(s, () => store.getSettings()))
    return out
  }
  if (o.apply) {
    // the packs the app makes at the start for every model in use (index.ts), so that each has a place for its texts
    for (const settings of await settingsOf()) await packs.ensure(settings, rulesets.library(), by)
    packs.ensurePictures(by)
  }

  // the packs in use, and the input types each runs
  const inUse = new Map<string, Set<PackInput>>()
  const use = (p: ModelPack | undefined, input: PackInput): void => {
    if (!p) return
    if (!inUse.has(p.id)) inUse.set(p.id, new Set())
    inUse.get(p.id)!.add(input)
  }
  const loose = new Set<string>()
  const byWorkflow = (workflow: string | undefined): void => {
    if (!workflow) return
    const p = packs.ofWorkflow(workflow)
    if (!p) return void loose.add(workflow)
    use(p, inputOfRole(packRoleOf(p, workflow) ?? 'main'))
  }
  for (const settings of await settingsOf()) {
    const picture = packs.ofPicture(settings)
    if (picture) use(picture, 'main')
    else if (settings.comfy.workflow) loose.add(`picture:${settings.comfy.workflow}`)
    const v = videos.cleanVideoSettings(settings.video)
    for (const slot of videos.slotsOf(v)) {
      const p = videos.profileOf(v, slot)
      byWorkflow(p.workflow)
      byWorkflow(p.endWorkflow)
      byWorkflow(p.extendWorkflow)
    }
  }
  for (const r of rulesets.library().rulesets) byWorkflow(r.uses?.video?.workflow)
  report.packsToMake += loose.size

  // every role a pack in use runs
  const used = packs.library().filter((p) => inUse.has(p.id))
  for (const p of used) for (const i of inputsOf(p)) inUse.get(p.id)!.add(i)
  for (const p of used) report.packs[p.kind]++

  // ---- the blocks
  for (const p of used) {
    const next: Record<string, PackText> = {}
    const now = new Date().toISOString()
    for (const block of PACK_BLOCKS[p.kind]) {
      if (!rules.isBlock(block)) continue
      // what the levels came to for this model before isolation, and its own text as it stood. The motion prompt's
      // writer was also given advice from the code beside video.rules (how to word speech and a travelling camera),
      // which left the code when the prompt came to be put together (prompts.ts LEGACY_VIDEO_WORDING): it is
      // carried over with the text, so that the model is told what it was told before
      const told = withLegacy(block, rules.composedArchive(block, p.id).trim())
      const own = p.wording[block]
      const ownInPlace = !!own && !own.after
      for (const input of [...inUse.get(p.id)!]) {
        const key = textKey(block, input)
        // a pack's own text for the key that stands already: told before as it is, or written by an earlier run
        if (p.wording[key] && (key !== block || ownInPlace)) {
          const stands = p.wording[key]!
          const added = withLegacy(block, stands.text)
          if (added !== stands.text) {
            report.texts.legacy++
            next[key] = { ...stands, text: added, note: 'the advice the app gave every motion prompt from its code before rule isolation, added after this text', changedAt: new Date().toISOString(), changedBy: by }
          } else report.texts.kept++
          continue
        }
        if (!told) {
          report.texts.empty++
          continue
        }
        report.texts.write++
        report.byBlock[block] = (report.byBlock[block] ?? 0) + 1
        next[key] = {
          text: told,
          origin: 'copied',
          copiedFrom: key !== block && ownInPlace ? p.id : 'archive',
          untested: true,
          note: 'carried over at the switch to rule isolation: what this model was told before',
          changedAt: now,
          changedBy: by
        }
      }
    }
    if (o.apply && Object.keys(next).length) {
      packs.setTexts(p.id, next, by, 'rule isolation: what the model was told before, as its own rules')
      for (const [key, t] of Object.entries(next)) report.written!.push({ pack: p.id, key, characters: t.text.length })
    }
  }

  // ---- the rulesets' video and caption parts
  for (const r of rulesets.library().rulesets) {
    for (const part of ['video', 'caption'] as const) {
      const byModel = part === 'video' ? r.videoFor : r.captionFor
      for (const p of used) {
        if (p.kind !== (part === 'video' ? 'video' : 'picture')) continue
        if (byModel?.[p.id]) {
          report.rulesetParts.kept++
          continue
        }
        const fam = packs.familyOf(p.id)?.id
        const told = (fam ? byModel?.[`family:${fam}`] : undefined) ?? r.parts[part]
        if (!told?.text.trim()) continue
        report.rulesetParts.write++
        if (o.apply) rulesets.writePart(r.tags, part, told.text, !!told.replace, by, 'rule isolation: the part this model was told before, as worded for it', p.id)
      }
    }
  }
  return report
}


/** What the start-up run left: when, the files it backed up, and the report (counts, pack ids and keys; no text). */
export interface MigrationRecord {
  at: string
  backup: { folder: string; files: string[] }
  report: MigrationReport
}

const RECORD = 'isolation-migration.json'
const BACKUP = 'before-isolation'
// the files the migration writes (packs.ts, rulesets.ts, each kept in two by the screen); the change logs are only appended to
const WRITES = ['packs.json', 'packs-private.json', 'rulesets.json', 'rulesets-private.json']

/** The start-up run's record, or undefined while it has not run (the audit call isolation:migration). */
export async function migrationRecord(): Promise<MigrationRecord | undefined> {
  const { existsSync, readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { libraryDir } = await import('./store')
  const f = join(libraryDir(), RECORD)
  if (!existsSync(f)) return undefined
  return JSON.parse(readFileSync(f, 'utf8')) as MigrationRecord
}

/**
 * Rule isolation's switch, once: on the first start of the app with rule isolation, every model a style
 * uses keeps being told what it was told before, as its own rules (migrate). The files it writes are
 * copied first, as they are, into library/before-isolation; the record of the run is written last, so a
 * run that fails is tried again at the next start, and a library that has the record is not touched
 * again. A library with no packs and no rulesets yet (a new one) gets the record and nothing else.
 */
export async function migrateAtStart(): Promise<{ ran: false } | { ran: true; record: MigrationRecord }> {
  const { copyFileSync, existsSync, mkdirSync, writeFileSync, renameSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { libraryDir } = await import('./store')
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
  const report = await migrate({ apply: true, by: 'the switch to rule isolation, at the start of the app' })
  const record: MigrationRecord = { at: new Date().toISOString(), backup: { folder: BACKUP, files }, report }
  const tmp = join(lib, `${RECORD}.tmp`)
  writeFileSync(tmp, JSON.stringify(record, null, 1))
  renameSync(tmp, join(lib, RECORD))
  return { ran: true, record }
}
