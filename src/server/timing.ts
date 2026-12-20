import { mkdirSync, readFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dataDir } from './store'

/**
 * How long things took, so that the next time shows one bar that moves with the clock.
 *
 * ComfyUI reports progress node by node: a sampler counts its steps from 0 to 100 %, the next one
 * starts again at 0, and a node that loads a model or decodes the frames says nothing at all. Nothing
 * in a graph says ahead of time which nodes will report or what share of the time each one takes.
 * Both are learned here: every run of a graph is timed node by node and kept under a key that says
 * what was run (the workflow, the frame size, the number of frames). From the second run on, the bar
 * is the time gone by over the time the whole is expected to take, across every node of the graph
 * (GraphClock), and across the graphs and model calls of a job that has several (meter).
 *
 * Kept in <data>/timings.json. It is this machine's speed, not part of the library.
 */

/**
 * How far a run is, 0 to 1, over the whole of it. sampling: a node of the graph being run has
 * reported progress of its own, so loading is over and the work the graph is for has begun.
 */
export type ProgressFn = (fraction: number, info?: { sampling: boolean }) => void

/** What one node took. lead: from its start to its first progress report, or all of it when it reported none. work: from there to its end. */
interface NodeTime {
  lead: number
  work: number
  /** How often its progress started over from the beginning, when more than once (a node that samples twice). */
  passes?: number
}

interface Entry {
  /** The whole run, in seconds. */
  seconds: number
  runs: number
  /** When it was last run: the oldest entries make room for new ones. */
  at: number
  nodes?: Record<string, NodeTime>
}

const MAX_ENTRIES = 300
/** A new time counts as much as all the ones before it: the last run says most about the next one. */
const mix = (old: number | undefined, now: number): number => (old === undefined ? now : (old + now) / 2)

const file = (): string => join(dataDir(), 'timings.json')
let entries: Record<string, Entry> | undefined
let saving: NodeJS.Timeout | undefined

function all(): Record<string, Entry> {
  if (entries) return entries
  try {
    const read = JSON.parse(readFileSync(file(), 'utf8')) as unknown
    entries = read && typeof read === 'object' && !Array.isArray(read) ? (read as Record<string, Entry>) : {}
  } catch {
    entries = {}
  }
  return entries
}

function save(): void {
  if (saving) return
  saving = setTimeout(() => {
    saving = undefined
    const keys = Object.keys(all())
    if (keys.length > MAX_ENTRIES) for (const k of keys.sort((a, b) => all()[a].at - all()[b].at).slice(0, keys.length - MAX_ENTRIES)) delete all()[k]
    const tmp = `${file()}.${process.pid}.tmp`
    try {
      mkdirSync(dataDir(), { recursive: true })
    } catch {
      /* said by the write */
    }
    // a lost write costs one run's learning, nothing else
    void writeFile(tmp, JSON.stringify(all()))
      .then(() => rename(tmp, file()))
      .catch(() => undefined)
  }, 1500)
  saving.unref()
}

/** What a run under this key is expected to take, in seconds: what it took before, or the guess given. */
export const expected = (key: string, guess: number): number => {
  const s = all()[key]?.seconds
  return typeof s === 'number' && s > 0 ? s : guess
}

/** Remembers what a run under this key took. */
export function record(key: string, seconds: number, nodes?: Record<string, NodeTime>): void {
  if (!(seconds >= 0)) return
  const old = all()[key]
  all()[key] = { seconds: mix(old?.seconds, seconds), runs: (old?.runs ?? 0) + 1, at: Date.now(), nodes: nodes ?? old?.nodes }
  save()
}

/**
 * How far something is that says nothing of its own progress: by the clock, against what it took
 * before. Nine tenths at the time it is expected to end, and ever closer to the end after that, so
 * a slow run never shows as finished before it is.
 */
export const byClock = (elapsed: number, expectedSeconds: number): number => {
  const t = elapsed / Math.max(expectedSeconds, 0.001)
  return t < 1 ? 0.9 * t : 1 - 0.1 / t
}

/** What is left of something expected to take x seconds, e seconds into it. Past its time, a tenth of what has gone by. */
const left = (x: number, e: number): number => Math.max(x - e, 0.1 * e)

/**
 * A node that has never been timed, guessed from its name: enough for the first run of a graph to
 * show a bar whose parts are roughly in proportion. Samplers take the time; decoding, encoding and
 * drawing frames some of it; the rest next to none.
 */
function guess(classType: string): NodeTime {
  if (/sampl/i.test(classType)) return { lead: 4, work: 30 }
  if (/interpolat|upscale|vaedecode|vaeencode|texttovideo|imagetovideo|textgenerate/i.test(classType)) return { lead: 4, work: 0 }
  if (/load|save|encode|createvideo/i.test(classType)) return { lead: 0.5, work: 0 }
  return { lead: 0.05, work: 0 }
}

/**
 * One run of a graph in ComfyUI, followed through the messages ComfyUI sends about it (comfy.ts):
 * which nodes it takes from its cache, which node is running, and a node's own progress. fraction()
 * is how far the whole run is: the time gone by over that time plus what the nodes still to run took
 * the last time. A node that reports is counted at its own pace once it has started reporting.
 */
export class GraphClock {
  private readonly classes = new Map<string, string>()
  private readonly known: Record<string, NodeTime>
  private readonly cachedIds = new Set<string>()
  private readonly ran: Record<string, NodeTime> = {}
  private startedAt?: number
  private endedAt?: number
  private current?: {
    id: string
    startedAt: number
    /** Its first progress report: when, and how far that already was. */
    firstAt?: number
    first?: number
    value: number
    max: number
    pass: number
  }

  constructor(
    private readonly key: string,
    graph: Record<string, unknown>,
    private readonly now: () => number = Date.now
  ) {
    for (const [id, node] of Object.entries(graph)) this.classes.set(id, String((node as { class_type?: unknown } | undefined)?.class_type ?? ''))
    this.known = all()[key]?.nodes ?? {}
  }

  /** Some node has reported progress of its own: sampling (or whatever the graph spends its time on) is under way. */
  reported = false

  /** ComfyUI has taken the run from its queue. */
  start(): void {
    this.startedAt ??= this.now()
  }

  /** These nodes are answered from ComfyUI's cache: they take no time in this run. */
  cached(ids: string[]): void {
    this.start()
    for (const id of ids) this.cachedIds.add(id)
  }

  /** A node starts (and the one before it has ended). null: the run is over. */
  executing(id: string | null): void {
    this.start()
    this.close()
    if (id === null) this.endedAt ??= this.now()
    else this.current = { id, startedAt: this.now(), value: 0, max: 0, pass: 0 }
  }

  /** The running node says how far it is. */
  progress(value: number, max: number): void {
    this.start()
    const c = this.current
    if (!c || !(max > 0)) return
    // it counts from the beginning again: another pass of the same node
    if (c.firstAt !== undefined && value < c.value) c.pass++
    c.value = value
    c.max = max
    if (c.firstAt === undefined) {
      c.firstAt = this.now()
      c.first = this.share(c)
    }
    this.reported = true
  }

  private expect(id: string): NodeTime {
    return this.known[id] ?? guess(this.classes.get(id) ?? '')
  }

  /** How far the running node's own count is, over all of its passes. */
  private share(c: NonNullable<GraphClock['current']>): number {
    const passes = Math.max(this.expect(c.id).passes ?? 1, c.pass + 1)
    return Math.min(1, (c.pass + Math.min(1, c.value / c.max)) / passes)
  }

  private close(): void {
    const c = this.current
    if (!c) return
    this.current = undefined
    const end = this.now()
    this.ran[c.id] = {
      lead: ((c.firstAt ?? end) - c.startedAt) / 1000,
      work: c.firstAt === undefined ? 0 : (end - c.firstAt) / 1000,
      ...(c.pass > 0 ? { passes: c.pass + 1 } : {})
    }
  }

  /** How far the run is, 0 to 1; undefined while it waits in ComfyUI's queue. */
  fraction(): number | undefined {
    if (this.startedAt === undefined) return undefined
    if (this.endedAt !== undefined) return 1
    const t = this.now()
    const elapsed = (t - this.startedAt) / 1000
    let remaining = 0
    for (const id of this.classes.keys()) {
      if (this.cachedIds.has(id) || id in this.ran || id === this.current?.id) continue
      const x = this.expect(id)
      remaining += x.lead + x.work
    }
    const c = this.current
    if (c) {
      const x = this.expect(c.id)
      // Never timed, and guessed to be one that reports (a sampler): nothing says how long its steps are, and a slow
      // one says nothing for a minute. A bar that takes the guess for it runs to three quarters in that minute and
      // then stands still for ten (seen 2026-12-05 on a 20-step video model: "stuck at 77%"). So it is counted at no
      // less than four times what it has taken so far, and from its first report at the pace of its first step, which
      // has the loading in it and so errs on the long side.
      const untimed = !(c.id in this.known) && x.work > 0
      const waited = (t - c.startedAt) / 1000
      if (c.firstAt === undefined) remaining += untimed ? Math.max(left(x.lead, waited) + x.work, 4 * waited) : left(x.lead, waited) + x.work
      else {
        const at = this.share(c)
        const gained = at - (c.first ?? 0)
        const before = (c.firstAt - c.startedAt) / 1000
        const known = (x.work || 30) * (1 - at)
        // its own pace, once enough of it has been seen; until then, what it took the last time
        remaining += gained > 0.08 ? (((t - c.firstAt) / 1000) * (1 - at)) / gained : untimed && c.first ? Math.max(known, (before * (1 - at)) / c.first) : known
      }
    }
    return elapsed + remaining > 0 ? elapsed / (elapsed + remaining) : 0
  }

  /** The run is over. A run that finished is remembered; one that failed or was cancelled says nothing about the next. */
  finish(ok: boolean): void {
    this.close()
    if (!ok || this.startedAt === undefined) return
    const end = this.endedAt ?? this.now()
    const nodes: Record<string, NodeTime> = {}
    for (const id of this.classes.keys()) {
      const now = this.ran[id]
      const old = this.known[id]
      if (!now) {
        // from the cache this time: what it took when it last ran still stands
        if (old) nodes[id] = old
        continue
      }
      // a node that reported before and not now (or the other way round) is taken as it was now
      const same = !!old && old.work > 0 === now.work > 0
      nodes[id] = { lead: mix(same ? old.lead : undefined, now.lead), work: mix(same ? old.work : undefined, now.work), ...(now.passes ? { passes: now.passes } : {}) }
    }
    record(this.key, (end - this.startedAt) / 1000, nodes)
  }
}

/**
 * One bar over a job of several stages (a model call, a graph, another graph), each given the share
 * of the bar that its expected time is of the whole. The bar never goes back.
 */
export function meter(report: ProgressFn, seconds: number[]): { stage: (i: number) => ProgressFn; timed: <T>(i: number, key: string, run: () => Promise<T>) => Promise<T> } {
  const total = seconds.reduce((a, b) => a + b, 0) || 1
  let top = 0
  const set = (i: number, f: number, info?: { sampling: boolean }): void => {
    const before = seconds.slice(0, i).reduce((a, b) => a + b, 0)
    const at = (before + (seconds[i] ?? 0) * Math.min(1, Math.max(0, f))) / total
    if (at > top) report((top = at), info)
  }
  return {
    /** Where stage i reports how far it is, 0 to 1. */
    stage: (i) => (f, info) => set(i, f, info),
    /** Runs a stage that reports nothing: it moves with the clock, and what it took is remembered under its key. */
    timed: async (i, key, run) => {
      const started = Date.now()
      const tick = setInterval(() => set(i, byClock((Date.now() - started) / 1000, seconds[i])), 400)
      try {
        const out = await run()
        record(key, (Date.now() - started) / 1000)
        set(i, 1)
        return out
      } finally {
        clearInterval(tick)
      }
    }
  }
}
