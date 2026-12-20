import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import type { LabDownload } from '../shared/lab'

/**
 * The part of a model download that is the same wherever the file comes from: the response body goes
 * into a .part file while its SHA-256 is computed, and once a second the caller is told how far it is,
 * how fast it is going and how long the rest will take. The .part file is removed unless every byte
 * arrived and the hash is the one the site lists.
 *
 * A connection that turns out slow is given up for a new one, when the caller can open one from the
 * middle of the file (again). Seen 2026-12-05 with Hugging Face: one file, one client, 4 MB/s on one
 * connection and 100 MB/s on the next four, so a 17 GB download was an hour or three minutes by luck.
 */

/** Over how long the rate is averaged: long enough to be steady, short enough to follow a change. */
const WINDOW_MS = 8000
/** Below this a connection counts as slow (bytes per second). A line that is never faster is left alone after two tries. */
const SLOW = 8 * 1024 * 1024
/** How often a download changes its connection at most. */
const MAX_RECONNECTS = 10
/** With less than this left, the connection there is finishes the file. */
const WORTH = 64 * 1024 * 1024

export async function saveVerified(
  first: Response,
  o: {
    part: string
    name: string
    total: number
    sha256: string
    onProgress: (d: LabDownload) => void
    /** Opens the file again from that byte on (a Range request): the answer has to be 206, the rest of the same file. */
    again?: (from: number) => Promise<Response>
  }
): Promise<{ bytes: number; seconds: number }> {
  const out = createWriteStream(o.part)
  const hash = createHash('sha256')
  const started = Date.now()
  let got = 0
  let samples: { at: number; got: number }[] = [{ at: started, got: 0 }]
  // the connection in use: since when, and whether it is being given up for a new one
  let since = started
  let dropping = false
  let reconnects = 0
  let best = 0
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  const report = (): void => {
    const now = Date.now()
    samples.push({ at: now, got })
    while (samples.length > 2 && now - samples[0].at > WINDOW_MS) samples.shift()
    const span = (now - samples[0].at) / 1000
    const rate = span > 0 ? (got - samples[0].got) / span : 0
    const left = Math.max(0, o.total - got)
    o.onProgress({ name: o.name, received: got, total: o.total, rate, eta: o.total && rate > 0 ? left / rate : undefined })
    // Judged on the timer and not per chunk, so that a connection that delivers nothing is judged too. A slow one is
    // dropped twice on its slowness alone; after that only when another connection has shown that the line is faster.
    if (!o.again || dropping || now - since < WINDOW_MS + 2000) return
    best = Math.max(best, rate)
    if (rate < SLOW && left > WORTH && reconnects < MAX_RECONNECTS && (reconnects < 2 || rate < best / 4)) {
      dropping = true
      void reader?.cancel().catch(() => undefined)
    }
  }
  report()
  // on a timer, not per chunk: a download that stalls then shows 0 B/s instead of its last numbers
  const tick = setInterval(report, 1000)
  try {
    let res = first
    for (;;) {
      if (!res.body) throw new Error(`Download failed: ${o.name} came without a body.`)
      reader = (res.body as ReadableStream<Uint8Array>).getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        hash.update(value)
        got += value.length
        if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()))
      }
      if (!dropping || !o.again) break
      // the same file from where this connection left off, on a new one
      reconnects++
      res = await o.again(got)
      if (res.status !== 206) throw new Error(`The download of ${o.name} could not be continued on a new connection (${res.status} ${res.statusText}). Nothing was kept.`)
      since = Date.now()
      samples = [{ at: since, got }]
      dropping = false
    }
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())))
    if (hash.digest('hex').toUpperCase() !== o.sha256.toUpperCase()) throw new Error(`Hash mismatch for ${o.name}: the download is corrupt or not the listed file. Nothing was kept.`)
  } catch (e) {
    out.destroy()
    await rm(o.part, { force: true })
    throw e
  } finally {
    clearInterval(tick)
  }
  report()
  return { bytes: got, seconds: Math.max(1, Math.round((Date.now() - started) / 1000)) }
}

// ---------- several connections at once ----------

/**
 * A file fetched in pieces over several connections at once, each piece a Range request, written to
 * its place in the .part file.
 *
 * Why: the speed of one connection to a model host is a draw. Measured 2026-12-06 on Civitai's file
 * host: four connections one after the other gave 38, 0 (failed), 0.5 and 40 MB/s, and eight at once
 * 97 MB/s together with three of them standing still. A download on one connection was as fast as
 * its draw, which is why stopping one and starting it again "fixed" a slow one. With several, the
 * slow ones do not decide the speed, and a connection that stands still or crawls beside the others
 * is given up for a new one.
 *
 * It also makes a download something that can be picked up again: which pieces are there is kept
 * beside the .part file (<part>.json), so a download cut off by a restart of the app goes on from
 * the pieces it has. The SHA-256 is taken over the whole file at the end, as the pieces do not
 * arrive in order. A .part file is removed only when that hash is wrong; a download that is stopped
 * or fails leaves its pieces for the next try.
 */

/** The size of a piece. Large enough that a request is not all overhead, small enough that a slow connection costs little. */
const PIECE = 64 * 1024 * 1024
const CONNECTIONS = 8
/** A connection that delivers nothing for this long is given up; one that has not delivered its first byte, sooner. */
const STALL_MS = 20_000
const FIRST_BYTE_MS = 8000
/** A connection is judged against the others once it has run this long. */
const JUDGE_AFTER_MS = 6000
/** How often a piece is asked for again without a byte arriving, before the download fails. */
const MAX_TRIES = 6

export class NoRanges extends Error {}

export interface RangedSource {
  /** Opens bytes from..to (inclusive) of the file on a connection of its own: the answer has to be 206. */
  open(from: number, to: number, signal: AbortSignal): Promise<Response>
}

/**
 * A download link as a source of ranges. The link of a model site redirects to the file's real
 * address on a storage host, signed for a while: that address is asked directly from then on (no
 * detour and no account header for every piece), and looked up again through the link when the
 * storage host refuses it (the signature ran out).
 */
export function rangedSource(link: string, headers: Record<string, string>, auth: Record<string, string> = {}): RangedSource {
  let direct: string | undefined
  return {
    async open(from, to, signal) {
      const range = { Range: `bytes=${from}-${to}` }
      if (direct) {
        const res = await fetch(direct, { headers: { ...headers, ...range }, signal })
        if (res.status === 206) return res
        await res.body?.cancel().catch(() => undefined)
        direct = undefined
      }
      // the account header is for the site: fetch drops it by itself on the redirect to the storage host
      const res = await fetch(link, { headers: { ...headers, ...auth, ...range }, signal })
      if (res.status === 206 && res.url && new URL(res.url).origin !== new URL(link).origin) direct = res.url
      return res
    }
  }
}

interface Kept {
  total: number
  sha256: string
  piece: number
  done: number[]
}

async function sha256OfFile(file: string, onBytes: (n: number) => void, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file, { highWaterMark: 4 * 1024 * 1024, signal })) {
    hash.update(chunk as Buffer)
    onBytes((chunk as Buffer).length)
  }
  return hash.digest('hex').toUpperCase()
}

/**
 * Fetches a file of a known size over several connections. Resolves once every byte is there and the
 * hash is right. Throws NoRanges (with nothing written) when the host does not answer a Range
 * request with the range: the caller then fetches the file in one stream (saveVerified).
 */
export async function saveRanged(o: {
  part: string
  name: string
  /** The size in bytes as the listing gives it; 0 where the listing is not exact to the byte (the host then says). */
  total: number
  sha256: string
  source: RangedSource
  onProgress: (d: LabDownload) => void
  signal?: AbortSignal
  connections?: number
  /** The first answer, for the caller to look at before anything is written (a web page instead of the file). */
  check?: (first: Response) => void
}): Promise<{ bytes: number; seconds: number; resumedBytes: number }> {
  const stopped = (): boolean => !!o.signal?.aborted
  const keptFile = `${o.part}.json`

  // does the host give ranges at all? Asked before the .part file is touched.
  const probe = new AbortController()
  const first = await o.source.open(0, 0, o.signal ? AbortSignal.any([o.signal, probe.signal]) : probe.signal)
  o.check?.(first)
  const whole = Number(/\/(\d+)\s*$/.exec(first.headers.get('content-range') ?? '')?.[1])
  await first.body?.cancel().catch(() => undefined)
  if (first.status !== 206) {
    if (first.status === 200) throw new NoRanges(`${o.name}: the host does not give parts of the file`)
    throw new Error(`Download failed: ${first.status} ${first.statusText}`)
  }
  if (whole && o.total && whole !== o.total) throw new Error(`${o.name} is ${whole} bytes on the host and ${o.total} in its listing: not the listed file. Nothing was kept.`)
  const total = o.total || whole
  if (!total) throw new NoRanges(`${o.name}: the host does not say how large the file is`)
  const count = Math.max(1, Math.ceil(total / PIECE))
  const span = (i: number): [number, number] => [i * PIECE, Math.min(total, (i + 1) * PIECE) - 1]

  // what an earlier try left: the same file (size and hash), cut the same way
  const done = new Uint8Array(count)
  let resumedBytes = 0
  try {
    const kept = JSON.parse(await readFile(keptFile, 'utf8')) as Kept
    const size = (await stat(o.part)).size
    if (kept.total === total && kept.sha256 === o.sha256.toUpperCase() && kept.piece === PIECE)
      for (const i of kept.done) {
        const [from, to] = span(i)
        // a piece counts only when the file reaches to its end
        if (i >= 0 && i < count && size > to) {
          done[i] = 1
          resumedBytes += to - from + 1
        }
      }
  } catch {
    /* nothing to go on from */
  }

  const handle = await open(o.part, resumedBytes ? 'r+' : 'w+')
  const started = Date.now()
  let got = resumedBytes
  let checked = 0
  let checking = false
  let failed: Error | undefined
  let nextPiece = 0
  const take = (): number => {
    while (nextPiece < count && done[nextPiece]) nextPiece++
    return nextPiece < count ? nextPiece++ : -1
  }
  /** The connections in use: what each has fetched lately, and the handle to give it up. */
  const live = new Set<{ since: number; got: number; samples: { at: number; got: number }[]; last: number; left: number; redraws: number; drop: AbortController; dropped?: boolean }>()
  const rateOf = (c: { samples: { at: number; got: number }[]; got: number }, now: number): number => {
    const from = c.samples[0]
    const seconds = (now - from.at) / 1000
    return seconds > 0 ? (c.got - from.got) / seconds : 0
  }
  /** What the connections that finished a piece lately made of it, bytes a second. */
  const finished: { at: number; rate: number }[] = []
  let samples: { at: number; got: number }[] = [{ at: started, got }]
  let keptAt = 0
  // one write at a time: which pieces are there is noted as each arrives, and an older note must not land on a newer one
  let keeping: Promise<void> = Promise.resolve()
  const keep = (): Promise<void> =>
    (keeping = keeping.then(async () => {
      const kept: Kept = { total, sha256: o.sha256.toUpperCase(), piece: PIECE, done: [...done].flatMap((d, i) => (d ? [i] : [])) }
      await writeFile(keptFile, JSON.stringify(kept), 'utf8').catch(() => undefined)
    }))
  const report = (): void => {
    const now = Date.now()
    if (checking) return o.onProgress({ name: o.name, received: total, total: total, rate: 0, checked: checked / total })
    samples.push({ at: now, got })
    while (samples.length > 2 && now - samples[0].at > WINDOW_MS) samples.shift()
    const seconds = (now - samples[0].at) / 1000
    const rate = seconds > 0 ? (got - samples[0].got) / seconds : 0
    // never "all there" while pieces are still coming: that reads as checking
    o.onProgress({ name: o.name, received: Math.min(got, total - 1), total: total, rate, eta: rate > 0 ? (total - got) / rate : undefined, connections: live.size })
    // which connections to give up: one that stands still, and one that crawls beside the others
    // against what a connection does here: the ones that have run a while, and the pieces fetched in the last half minute
    // (a fast connection is through its piece before it is old enough to be counted among the running ones)
    while (finished.length && now - finished[0].at > 30_000) finished.shift()
    const rates = [...[...live].filter((c) => now - c.since > JUDGE_AFTER_MS).map((c) => rateOf(c, now)), ...finished.map((f) => f.rate)]
    const median = rates.length >= 3 ? [...rates].sort((a, b) => a - b)[Math.floor(rates.length / 2)] : 0
    for (const c of live) {
      c.samples.push({ at: now, got: c.got })
      while (c.samples.length > 2 && now - c.samples[0].at > WINDOW_MS) c.samples.shift()
      if (c.dropped) continue
      const still = now - c.last > (c.got ? STALL_MS : FIRST_BYTE_MS)
      // crawling beside the others; or slow by any measure, which is given up twice on that alone (a line that is
      // never faster is then left alone)
      const rate = rateOf(c, now)
      const crawls = now - c.since > JUDGE_AFTER_MS && c.left > 4 * 1024 * 1024 && ((median > 0 && rate < median / 4) || (rate < SLOW && c.redraws < 2))
      if (still || crawls) {
        c.dropped = true
        c.drop.abort()
      }
    }
    if (now - keptAt > 3000) {
      keptAt = now
      void keep()
    }
  }

  const piece = async (i: number): Promise<void> => {
    const [from, to] = span(i)
    let at = from
    let tries = 0
    /** How often a connection for this piece was given up for being slow. */
    let redraws = 0
    while (at <= to) {
      if (stopped()) throw new Error('Stopped')
      if (failed) throw failed
      const drop = new AbortController()
      const c = { since: Date.now(), got: 0, samples: [{ at: Date.now(), got: 0 }], last: Date.now(), left: to - at + 1, redraws, drop }
      live.add(c)
      try {
        const res = await o.source.open(at, to, o.signal ? AbortSignal.any([o.signal, drop.signal]) : drop.signal)
        if (res.status !== 206 || !res.body) {
          await res.body?.cancel().catch(() => undefined)
          throw new Error(`the host answered ${res.status} ${res.statusText} for a part of ${o.name}`)
        }
        const reader = (res.body as ReadableStream<Uint8Array>).getReader()
        for (;;) {
          const { done: end, value } = await reader.read()
          if (end) break
          // never past the piece, whatever the host sends
          const bytes = value.length > to - at + 1 ? value.subarray(0, to - at + 1) : value
          await handle.write(bytes, 0, bytes.length, at)
          at += bytes.length
          got += bytes.length
          c.got += bytes.length
          c.left = to - at + 1
          c.last = Date.now()
          tries = 0
          if (at > to) {
            void reader.cancel().catch(() => undefined)
            break
          }
        }
        if (at <= to && !c.got) throw new Error(`the host ended a part of ${o.name} early`)
      } catch (e) {
        if (stopped()) throw new Error('Stopped')
        // Given up on purpose: the rest of the piece on a new connection, at once. A try counts when it brought nothing,
        // so that a piece no connection can fetch ends the download instead of being asked for without end.
        if (drop.signal.aborted && c.got) redraws++
        if (!drop.signal.aborted || !c.got) {
          if (++tries >= MAX_TRIES) throw new Error(`The download of ${o.name} failed: ${drop.signal.aborted ? 'no connection delivered anything for a part of it' : e instanceof Error ? e.message : String(e)} (${MAX_TRIES} tries). What arrived is kept, and the next try goes on from it.`)
          if (!drop.signal.aborted) await new Promise((r) => setTimeout(r, Math.min(15_000, 500 * 2 ** tries)))
        }
      } finally {
        live.delete(c)
        const seconds = (Date.now() - c.since) / 1000
        if (c.got > 4 * 1024 * 1024 && seconds > 0.2 && !drop.signal.aborted) finished.push({ at: Date.now(), rate: c.got / seconds })
      }
    }
    done[i] = 1
    void keep()
  }

  report()
  const tick = setInterval(report, 1000)
  try {
    const worker = async (): Promise<void> => {
      for (let i = take(); i >= 0; i = take()) await piece(i)
    }
    await Promise.all(
      Array.from({ length: Math.min(o.connections ?? CONNECTIONS, count) }, () =>
        worker().catch((e: unknown) => {
          failed ??= e instanceof Error ? e : new Error(String(e))
          // the others stop where they are
          for (const c of live) c.drop.abort()
          throw failed
        })
      )
    ).catch(() => {
      throw failed ?? new Error('Stopped')
    })
    await handle.sync().catch(() => undefined)
    await keep()
    // the pieces did not arrive in order: the hash is taken over the file as it lies
    checking = true
    report()
    const sum = await sha256OfFile(o.part, (n) => (checked += n), o.signal).catch((e: unknown) => {
      throw stopped() ? new Error('Stopped') : e
    })
    if (sum !== o.sha256.toUpperCase()) {
      await handle.close().catch(() => undefined)
      await rm(o.part, { force: true })
      await rm(keptFile, { force: true })
      throw new Error(`Hash mismatch for ${o.name}: the download is corrupt or not the listed file. Nothing was kept.`)
    }
  } catch (e) {
    await keep()
    throw e
  } finally {
    clearInterval(tick)
    await handle.close().catch(() => undefined)
  }
  await rm(keptFile, { force: true })
  o.onProgress({ name: o.name, received: total, total: total, rate: 0, checked: 1 })
  return { bytes: total, seconds: Math.max(1, Math.round((Date.now() - started) / 1000)), resumedBytes }
}

/**
 * A file by its link: over several connections where the host gives parts of a file, else in one
 * stream as before. total: 0 where the listing is not exact to the byte.
 */
export async function fetchFile(o: {
  link: string
  headers: Record<string, string>
  /** For the site the link is on, not for where it redirects to. */
  auth?: Record<string, string>
  part: string
  name: string
  total: number
  sha256: string
  onProgress: (d: LabDownload) => void
  signal?: AbortSignal
  /** Looks at an answer before anything of it is kept, and throws when it is not the file. */
  check?: (res: Response) => void
}): Promise<{ bytes: number; seconds: number; resumedBytes: number }> {
  try {
    return await saveRanged({ ...o, source: rangedSource(o.link, o.headers, o.auth) })
  } catch (e) {
    if (!(e instanceof NoRanges)) throw e
  }
  const res = await fetch(o.link, { headers: { ...o.headers, ...o.auth }, signal: o.signal })
  o.check?.(res)
  if (!res.ok || !res.body) throw new Error(`Download failed: ${res.status} ${res.statusText}`)
  const done = await saveVerified(res, { part: o.part, name: o.name, total: o.total || Number(res.headers.get('content-length')) || 0, sha256: o.sha256, onProgress: o.onProgress })
  return { ...done, resumedBytes: 0 }
}

/**
 * A download as a site has worked it out before anything is fetched: which file, where it goes, how
 * large it is, the hash it has to have. run fetches it. Split so that a set of files can be looked
 * at as a whole first (do they all exist, is there room for all of them) and fetched afterwards.
 */
export interface Prepared {
  site: 'huggingface' | 'civitai'
  /** The folder of the models folder, and the file's name in it. */
  folder: string
  name: string
  dir: string
  bytes: number
  sha256: string
  /** Where it comes from, in words. */
  from: string
  /** The very file is there already. */
  already: boolean
  run(onProgress: (d: LabDownload) => void, signal?: AbortSignal): Promise<{ folder: string; name: string; already?: boolean; [more: string]: unknown }>
}

/** What a cut-off download left beside a file: the pieces and the note of which are there. */
export async function removePartial(part: string): Promise<void> {
  await rm(part, { force: true })
  await rm(`${part}.json`, { force: true })
}
