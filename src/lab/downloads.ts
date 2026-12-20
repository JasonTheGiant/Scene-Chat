import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { broadcast } from '../server/events'
import type { LabDownload, LabTransfer, LabTransferState } from '../shared/lab'
import * as civitai from './civitai'
import { labDir, loadConfig, type LabConfig } from './config'
import * as disk from './disk'
import * as hf from './huggingface'
import { removePartial, type Prepared } from './transfer'

/**
 * Downloads that run by themselves, beside the lab's conversation.
 *
 * A download used to be one tool call: the orchestrator sat in it until the file was there, one file
 * after the other, and nothing else could be said or done meanwhile. Here it asks for all the files
 * it wants at once (download_start) and gets its turn back. The files come in the background, two at
 * a time, shown above the message box of the lab chat; and the session is told, as a message from the
 * app, each time something it asked for can be used.
 *
 * "Can be used" is what `needs` is for. A file can name other files of the set it is of no use
 * without (a diffusion model and its text encoder; a high-noise and a low-noise half). It is ready
 * when it is there and so is everything it needs, through as many steps as that takes. The session is
 * told once per download that finishes and makes at least one file ready: a file nobody waits on is
 * told when it arrives, two that need each other when the second arrives, and a file that arrives
 * before what it needs is told together with that.
 *
 * The queue is kept in <data>/lab/downloads.json. A download that was under way when the app stopped
 * goes on when it starts again (index.ts calls resume), from the pieces it has (transfer.ts).
 */

export type Spec = { site: 'huggingface'; repo: string; path: string; dest: string; sha256?: string } | { site: 'civitai'; versionId: number; file?: string; dest?: string; sha256?: string }

interface Job extends Omit<LabTransfer, 'ready'> {
  spec: Spec
  /** Its session has been told how it ended. */
  announced?: boolean
  /** Nobody is told by message: a tool call waits for it (hf_download, civitai_download) and its result is the news. */
  quiet?: boolean
  result?: Record<string, unknown>
  /** Where its pieces lie while it is not finished. */
  part?: string
}

/** How many files come at once. Each has several connections of its own. */
const CONCURRENT = 2
const UNFINISHED: LabTransferState[] = ['queued', 'downloading', 'checking']
const unfinished = (j: Job): boolean => UNFINISHED.includes(j.state)
const settled = (j: Job): boolean => !unfinished(j)

const file = (): string => join(labDir(), 'downloads.json')
let jobs: Map<string, Job> | undefined
const running = new Map<string, AbortController>()
/** Stopped on purpose: by the owner, by the orchestrator, or with the turn that was waiting for it. keep: the pieces stay for a later try. */
const stopping = new Map<string, { keep: boolean; by: string }>()
const waiters = new Map<string, ((job: Job) => void)[]>()
const watchers = new Map<string, Set<(d: LabDownload) => void>>()

async function all(): Promise<Map<string, Job>> {
  if (jobs) return jobs
  let saved: Job[] = []
  try {
    saved = JSON.parse(await readFile(file(), 'utf8')) as Job[]
  } catch {
    /* none yet */
  }
  jobs ??= new Map(saved.filter((j) => j?.id && j.spec).map((j) => [j.id, j]))
  return jobs
}

let writing: Promise<void> = Promise.resolve()
function persist(): void {
  writing = writing
    .catch(() => undefined)
    .then(async () => {
      const list = [...(jobs ?? new Map<string, Job>()).values()]
      // what is over is kept a week, so that a session opened later still shows how its downloads ended
      const keep = list.filter((j) => unfinished(j) || Date.now() - (j.finishedAt ?? j.createdAt) < 7 * 86400_000).slice(-200)
      await mkdir(labDir(), { recursive: true })
      const tmp = `${file()}.${process.pid}.tmp`
      // the progress of the moment is not worth keeping: the pieces on disk say how far it is
      await writeFile(tmp, JSON.stringify(keep.map(({ download: _d, ...j }) => j), null, 1), 'utf8')
      await rename(tmp, file())
    })
}

function isReady(j: Job, map: Map<string, Job>, seen = new Set<string>()): boolean {
  if (j.state !== 'done') return false
  seen.add(j.id)
  return j.needs.every((id) => {
    if (seen.has(id)) return true // two that need each other: the other is being looked at already
    const need = map.get(id)
    return !!need && isReady(need, map, seen)
  })
}
/** A file this one needs, directly or through others, that will not come (it failed or was cancelled). */
function lostNeed(j: Job, map: Map<string, Job>, seen = new Set<string>()): Job | undefined {
  seen.add(j.id)
  for (const id of j.needs) {
    if (seen.has(id)) continue
    const need = map.get(id)
    if (!need || need.state === 'error' || need.state === 'cancelled') return need ?? j
    const further = lostNeed(need, map, seen)
    if (further) return further
  }
  return undefined
}

const view = (j: Job, map: Map<string, Job>): LabTransfer => {
  const { spec: _s, announced: _a, quiet: _q, result: _r, part: _p, ...shown } = j
  return { ...shown, ready: isReady(j, map) }
}
const emit = (j: Job): void => void (jobs && broadcast('lab:transfer', { transfer: view(j, jobs) }))

const prepare = (config: LabConfig, spec: Spec, signal?: AbortSignal): Promise<Prepared> =>
  spec.site === 'huggingface' ? hf.prepare(config, { repo: spec.repo, path: spec.path, dest: spec.dest, sha256: spec.sha256 }, signal) : civitai.prepare(config, { versionId: spec.versionId, file: spec.file, dest: spec.dest, sha256: spec.sha256 }, signal)

// ---------- told to the session ----------

let tell: ((session: string, text: string) => void) | undefined
/** Who is told that files can be used: the lab's sessions (session.ts). */
export const onNews = (fn: (session: string, text: string) => void): void => void (tell = fn)

const sizeOf = (j: Job): string => disk.sizeText(j.bytes)
const where = (j: Job): string => `${j.folder}/${j.file}`
function standing(j: Job, map: Map<string, Job>): string {
  if (j.state === 'queued') {
    const waits = j.needs.map((id) => map.get(id)).filter((n): n is Job => !!n && unfinished(n))
    return `\`${j.label}\` waits for its turn${waits.length ? ` (of use together with ${waits.map((n) => `\`${n.label}\``).join(', ')})` : ''}`
  }
  const d = j.download
  const percent = d?.total ? Math.floor((d.received / d.total) * 100) : 0
  return `\`${j.label}\` ${j.state === 'checking' ? 'is being checked' : `${percent}%${d?.eta ? `, about ${Math.max(1, Math.round(d.eta / 60))} min left` : ''}`}`
}

/** After a download ended: what of its session's files can be used now that could not before, and what will not come. */
function announce(session: string | undefined, map: Map<string, Job>): void {
  if (!session || !tell) return
  const mine = [...map.values()].filter((j) => j.session === session && !j.quiet)
  const fresh = mine.filter((j) => !j.announced)
  const ready = fresh.filter((j) => isReady(j, map))
  const lost = fresh.filter((j) => j.state === 'error' || j.state === 'cancelled')
  const stuck = fresh.filter((j) => j.state === 'done' && !isReady(j, map) && lostNeed(j, map))
  if (!ready.length && !lost.length && !stuck.length) return
  for (const j of [...ready, ...lost, ...stuck]) j.announced = true
  const coming = mine.filter(unfinished)
  const lines = [
    '[Downloads] This message is from the app, not from the owner: it says where the downloads you started stand.',
    ready.length ? `Ready to use now: ${ready.map((j) => `\`${j.label}\` (${where(j)}, ${sizeOf(j)}${j.result?.already ? ', it was there already' : ''})`).join('; ')}.` : '',
    lost.length ? `Not downloaded: ${lost.map((j) => `\`${j.label}\` (${where(j)}): ${j.state === 'cancelled' ? j.error || 'it was cancelled' : j.error}`).join('; ')}.` : '',
    stuck.length ? `There, but of no use by itself: ${stuck.map((j) => `\`${j.label}\` needs \`${lostNeed(j, map)?.label}\`, which did not come`).join('; ')}.` : '',
    coming.length ? `Still coming: ${coming.map((j) => standing(j, map)).join('; ')}.` : 'Nothing else is on its way.',
    coming.length ? 'Go on with what the ready files make possible. When you need the rest, end your turn: you are told again when more of it can be used.' : 'Go on with the work these were for.'
  ]
  tell(session, lines.filter(Boolean).join('\n'))
}

// ---------- running them ----------

function settle(j: Job): void {
  for (const fn of waiters.get(j.id) ?? []) fn(j)
  waiters.delete(j.id)
  watchers.delete(j.id)
}

async function run(j: Job, ctl: AbortController): Promise<void> {
  const map = await all()
  j.state = 'downloading'
  emit(j)
  try {
    const prepared = await prepare(await loadConfig(), j.spec, ctl.signal)
    j.part = join(prepared.dir, `${prepared.name}.part`)
    j.bytes = prepared.bytes
    j.result = await prepared.run((d) => {
      j.download = d
      j.state = d.total && d.received >= d.total ? 'checking' : 'downloading'
      emit(j)
      for (const fn of watchers.get(j.id) ?? []) fn(d)
    }, ctl.signal)
    j.state = 'done'
  } catch (e) {
    const stop = stopping.get(j.id)
    j.state = stop ? 'cancelled' : 'error'
    j.error = stop ? `cancelled by ${stop.by}` : e instanceof Error ? e.message : String(e)
    if (stop && !stop.keep && j.part) await removePartial(j.part).catch(() => undefined)
  } finally {
    running.delete(j.id)
    stopping.delete(j.id)
    j.finishedAt = Date.now()
    j.download = undefined
    persist()
    emit(j)
    // files that waited on this one may be usable now
    for (const other of map.values()) if (other.id !== j.id && other.needs.includes(j.id)) emit(other)
    settle(j)
    announce(j.session, map)
    pump()
  }
}

function pump(): void {
  if (!jobs) return
  const queued = [...jobs.values()].filter((j) => j.state === 'queued' && !running.has(j.id)).sort((a, b) => a.createdAt - b.createdAt)
  while (running.size < CONCURRENT && queued.length) {
    const j = queued.shift()!
    // counted as running from here, before anything is awaited: else every queued file would start at once
    const ctl = new AbortController()
    running.set(j.id, ctl)
    void run(j, ctl)
  }
}

// ---------- the API ----------

export interface Wanted {
  /** What the asker calls it, to name it in needs and to be told about it by. */
  label: string
  spec: Spec
  /** Labels of other files of this call, or ids of earlier downloads, it is of no use without. */
  needs?: string[]
}

const textOf = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const listOf = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v.trim() ? [v.trim()] : undefined)
const given = (v: unknown): boolean => v !== undefined && v !== null && !(typeof v === 'string' && !v.trim())

/** A call of download_start as it is written, one file from each site. */
export const DOWNLOAD_EXAMPLE = `download_start is written {"huggingface": [{"id": "unet", "repo": "<owner>/<name>", "path": "<folder>/<file>.safetensors", "dest": "diffusion_models", "needs": ["vae"]}], "civitai": [{"id": "lora", "versionId": 123456}]}: path as hf_files lists it, and either list left out when it has no file.`

/**
 * The files of a download_start call, as Wanted, or one refusal that names every problem of every
 * file at once, with what each file came with.
 *
 * Files from Hugging Face and from Civitai come in two lists, each with what a file of its site
 * cannot do without required in the schema (repo, path, dest; versionId). Before 2026-12-14 they
 * came in one list, files, whose entries required only an id: a model sent
 * {"repo": ..., "versionId": 0} with no path and no dest, twelve times over two turns, on two
 * providers, while it said it was queueing four files with their paths; a clearer refusal did not
 * change the call. A call in that shape is refused, naming the two lists.
 */
export function wantedOf(a: Record<string, unknown>): Wanted[] {
  const keysOf = (o: Record<string, unknown>): string => (Object.keys(o).length ? Object.keys(o).join(', ') : 'nothing')
  if (a.files !== undefined)
    throw new Error(
      `download_start takes no files list any more: Hugging Face files go in huggingface, each with id, repo, path and dest, and Civitai files in civitai, each with id and versionId. This call came with ${keysOf(a)}. Nothing was started, and this same call will be refused the same way. ${DOWNLOAD_EXAMPLE}`
    )
  const problems: string[] = []
  const wanted: Wanted[] = []
  const lists: { key: 'huggingface' | 'civitai'; raw: unknown }[] = [
    { key: 'huggingface', raw: a.huggingface },
    { key: 'civitai', raw: a.civitai }
  ]
  for (const { key, raw } of lists) {
    if (raw === undefined || raw === null) continue
    if (!Array.isArray(raw)) {
      problems.push(`${key} is not a list (it arrived as ${JSON.stringify(raw)?.slice(0, 80) ?? String(raw)})`)
      continue
    }
    raw.forEach((entry, i) => {
      const where = `${key} ${i + 1}`
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        problems.push(`${where} is not an object (it arrived as ${JSON.stringify(entry)?.slice(0, 80) ?? String(entry)})`)
        return
      }
      const f = entry as Record<string, unknown>
      const id = textOf(f.id)
      const name = id ? `"${id}" (${where})` : where
      const wrong: string[] = []
      if (!id) wrong.push('id did not arrive (a short name of your own, which needs refers to)')
      const needs = listOf(f.needs)
      const dest = textOf(f.dest)
      if (key === 'huggingface') {
        const repo = textOf(f.repo)
        const path = textOf(f.path)
        if (!repo) wrong.push('repo did not arrive ("<owner>/<name>")')
        if (!path) wrong.push('path did not arrive (the file inside the repository, as hf_files lists it)')
        if (!dest) wrong.push(`dest did not arrive (the models folder it goes to: one of ${hf.HF_DESTS.join(', ')})`)
        else if (!(hf.HF_DESTS as readonly string[]).includes(dest)) wrong.push(`dest "${dest}" is no folder a Hugging Face file goes to (one of ${hf.HF_DESTS.join(', ')})`)
        if (given(f.versionId)) wrong.push('versionId has no place here (a Civitai file goes in the civitai list)')
        if (wrong.length) problems.push(`${name} came with ${keysOf(f)}: ${wrong.join('; ')}`)
        else wanted.push({ label: id!, needs, spec: { site: 'huggingface', repo: repo!, path: path!, dest: dest! } })
      } else {
        const version = typeof f.versionId === 'number' ? f.versionId : textOf(f.versionId) !== undefined ? Number(textOf(f.versionId)) : undefined
        if (!given(f.versionId)) wrong.push('versionId did not arrive (the version id, as civitai_model lists it)')
        else if (version === undefined || !Number.isInteger(version) || version <= 0) wrong.push(`versionId ${JSON.stringify(f.versionId)} is not a Civitai version (those are whole numbers above 0)`)
        if (given(f.repo) || given(f.path)) wrong.push('repo and path have no place here (a Hugging Face file goes in the huggingface list)')
        if (wrong.length) problems.push(`${name} came with ${keysOf(f)}: ${wrong.join('; ')}`)
        else wanted.push({ label: id!, needs, spec: { site: 'civitai', versionId: version!, file: textOf(f.file), dest } })
      }
    })
  }
  const seen = new Set<string>()
  for (const w of wanted) {
    if (seen.has(w.label)) problems.push(`the id "${w.label}" is given to two files: each file needs an id of its own`)
    seen.add(w.label)
  }
  if (!problems.length && !wanted.length)
    problems.push(`no file arrived: this call came with ${keysOf(a)}${Array.isArray(a.huggingface) || Array.isArray(a.civitai) ? ' (and its lists are empty)' : ''}`)
  if (problems.length)
    throw new Error(
      `Nothing was started, and this same call will be refused the same way. ${problems.length === 1 ? 'The problem' : 'The problems'}: ${problems.join('. ')}. ${DOWNLOAD_EXAMPLE}`
    )
  return wanted
}

/**
 * Queues files. Everything is looked at first, and nothing is queued unless all of it can be: each
 * file has to exist, pass the site's checks and be within the limit, and the drives have to have room
 * for the whole set beside what is already on its way.
 */
export async function start(session: string | undefined, wanted: Wanted[], o: { quiet?: boolean; signal?: AbortSignal } = {}): Promise<{ transfers: LabTransfer[]; queuedBytes: number; drives: { drive: string; needsGB: number; freeGB: number }[] }> {
  const map = await all()
  if (!wanted.length) throw new Error('files is required: at least one file to download.')
  const labels = wanted.map((w) => w.label)
  const twice = labels.find((l, i) => labels.indexOf(l) !== i)
  if (twice) throw new Error(`Two files are called "${twice}": give each its own id.`)
  for (const w of wanted)
    for (const n of w.needs ?? []) if (n === w.label || (!labels.includes(n) && !map.has(n))) throw new Error(`"${w.label}" needs "${n}", which is ${n === w.label ? 'itself' : 'neither a file of this call nor an earlier download'}. needs names the ids of other files of the same call.`)

  const config = await loadConfig()
  const looked = await Promise.all(wanted.map((w) => prepare(config, w.spec, o.signal).then((p) => ({ p }), (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }))))
  const bad = looked.flatMap((l, i) => ('error' in l ? [`"${wanted[i].label}": ${l.error}`] : []))
  if (bad.length) throw new Error(`Nothing was queued, because ${bad.length === 1 ? 'one file' : `${bad.length} files`} cannot be downloaded. ${bad.join(' | ')}${wanted.length > bad.length ? ' Put that right or leave it out, and start the set again.' : ''}`)
  const prepared = looked.map((l) => (l as { p: Prepared }).p)

  // the very file is queued or coming already: that download is the one
  const same = (p: Prepared): Job | undefined => [...map.values()].find((j) => unfinished(j) && j.folder === p.folder && j.file === p.name)

  // room on each drive for the whole set, beside what is already on its way there
  const need = new Map<string, number>()
  const onDrive = async (dir: string, bytes: number): Promise<void> => {
    const drive = await disk.driveOf(dir)
    need.set(drive, (need.get(drive) ?? 0) + bytes * 1.05)
  }
  for (const p of prepared) if (!p.already && !same(p)) await onDrive(p.dir, p.bytes)
  const fresh = new Map(need)
  for (const j of map.values()) if (unfinished(j)) await onDrive(join(config.modelsDir, j.folder), Math.max(0, j.bytes - (j.download?.received ?? 0)))
  const drives: { drive: string; needsGB: number; freeGB: number }[] = []
  const short: string[] = []
  for (const [drive, bytes] of need) {
    const space = await disk.spaceAt(`${drive}\\`)
    if (!space || !fresh.has(drive)) continue
    drives.push({ drive, needsGB: disk.gb(bytes), freeGB: disk.gb(space.free) })
    if (space.free < bytes + disk.KEEP_FREE)
      short.push(`drive ${drive} has ${disk.gb(space.free)} GB free, and these files with what is already on its way there come to ${disk.gb(bytes)} GB (a twentieth more than their size; ${disk.gb(disk.KEEP_FREE)} GB stay free)`)
  }
  if (short.length) throw new Error(`Nothing was queued: not enough disk space for the set. ${short.join('; ')}. disk_space shows what takes the room; tell the owner the numbers, since making room is theirs to decide, or start a smaller set.`)

  const made: Job[] = []
  const idOf = new Map<string, string>()
  wanted.forEach((w, i) => {
    const p = prepared[i]
    const existing = same(p)
    if (existing) {
      // someone asked for it before: whoever asks now is told as well, unless a tool call is waiting for it
      if (session && !existing.session && !o.quiet) existing.session = session
      idOf.set(w.label, existing.id)
      made.push(existing)
      return
    }
    const j: Job = {
      id: `dl-${randomBytes(3).toString('hex')}`,
      session,
      label: w.label,
      file: p.name,
      from: p.from,
      folder: p.folder,
      bytes: p.bytes,
      state: p.already ? 'done' : 'queued',
      needs: [],
      createdAt: Date.now() + i,
      finishedAt: p.already ? Date.now() : undefined,
      spec: w.spec,
      quiet: o.quiet || undefined,
      result: p.already ? { already: true, folder: p.folder, name: p.name } : undefined
    }
    idOf.set(w.label, j.id)
    map.set(j.id, j)
    made.push(j)
  })
  wanted.forEach((w, i) => {
    const j = made[i]
    for (const n of w.needs ?? []) {
      const id = idOf.get(n) ?? n
      if (id !== j.id && !j.needs.includes(id)) j.needs.push(id)
    }
  })
  persist()
  for (const j of made) emit(j)
  pump()
  // what was there already may be usable at once: said in the answer to this call, not by a message
  for (const j of made) if (j.state === 'done' && isReady(j, map)) j.announced = true
  return { transfers: made.map((j) => view(j, map)), queuedBytes: made.filter(unfinished).reduce((n, j) => n + j.bytes, 0), drives }
}

/** The downloads of a session (or, without one, all of them), oldest first. */
export async function list(session?: string): Promise<LabTransfer[]> {
  const map = await all()
  return [...map.values()]
    .filter((j) => !session || j.session === session)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((j) => view(j, map))
}

/** What the lab chat shows above its message box: the session's downloads that are not over, and the ones that failed in the last hour. */
export async function shown(session: string): Promise<LabTransfer[]> {
  const map = await all()
  return [...map.values()]
    .filter((j) => j.session === session && !j.quiet && (unfinished(j) || (j.state === 'error' && Date.now() - (j.finishedAt ?? 0) < 3600_000)))
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((j) => view(j, map))
}

/** Whether a session has downloads on their way that it will be told about: it is waiting, not done. */
export const pending = (session: string): boolean => !!jobs && [...jobs.values()].some((j) => j.session === session && !j.quiet && unfinished(j))

/** The result of a download that ended well, as the site's download call gives it. */
export const resultOf = (id: string): Record<string, unknown> | undefined => jobs?.get(id)?.result

/**
 * Stops a download. by: who did, in words, for the message to the session. keep: its pieces stay, so
 * that asking for the file again goes on from them (a turn that was stopped); otherwise they are removed.
 * told: the session is not told by message (it did this itself).
 */
export async function cancel(id: string, o: { by: string; keep?: boolean; told?: boolean }): Promise<LabTransfer> {
  const map = await all()
  const j = map.get(id)
  if (!j) throw new Error(`No download ${id}. downloads lists them.`)
  if (settled(j)) return view(j, map)
  if (o.told) j.announced = true
  const ctl = running.get(id)
  if (ctl) {
    stopping.set(id, { keep: !!o.keep, by: o.by })
    ctl.abort()
    await new Promise<void>((resolve) => waiters.set(id, [...(waiters.get(id) ?? []), () => resolve()]))
  } else {
    j.state = 'cancelled'
    j.error = `cancelled by ${o.by}`
    j.finishedAt = Date.now()
    if (!o.keep && j.part) await removePartial(j.part).catch(() => undefined)
    persist()
    emit(j)
    for (const other of map.values()) if (other.needs.includes(j.id)) emit(other)
    settle(j)
    announce(j.session, map)
  }
  return view(j, map)
}

/** Resolves when a download is over, however it ended. */
export async function whenSettled(id: string): Promise<LabTransfer> {
  const map = await all()
  const j = map.get(id)
  if (!j) throw new Error(`No download ${id}.`)
  if (unfinished(j)) await new Promise<void>((resolve) => waiters.set(id, [...(waiters.get(id) ?? []), () => resolve()]))
  return view(j, map)
}

/** The progress of one download as it comes, for a tool call that waits for it. */
export function watch(id: string, fn: (d: LabDownload) => void): void {
  watchers.set(id, (watchers.get(id) ?? new Set()).add(fn))
}

/** At the start of the app: what was queued or under way when it stopped goes on. */
export async function resume(): Promise<void> {
  const map = await all()
  let any = false
  for (const j of map.values())
    if (unfinished(j) && !running.has(j.id)) {
      // a tool call was waiting for it, and that call is gone with the app: nobody would be told, so it is told by message
      if (j.quiet && j.session) j.quiet = undefined
      j.state = 'queued'
      j.download = undefined
      any = true
    }
  if (any) persist()
  pump()
}
