import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { LabDownload } from '../shared/lab'
import { labDir } from './config'
import { driveOf, gb, KEEP_FREE, needsFree, ollamaModelsDir, spaceAt } from './disk'

/**
 * Ollama, set up by the lab: the program that runs language models on the owner's PC and serves them
 * over the OpenAI API, which is what the app's local models are (server/local.ts). The lab can put it
 * there (through winget, Windows' own package manager: one fixed command, nothing of the model's
 * choosing in it), start it, fetch models into it and give each a context long enough for the app.
 *
 * Why a context of its own per model: Ollama loads a model with a default context of 4k tokens on a
 * card under 24 GB, whatever the model could take, and its OpenAI API has no way to ask for more per
 * call. The director's instructions alone are longer than that, and what does not fit is dropped
 * without an error. So every model the lab pulls gets a variant with num_ctx set (same weights, no
 * second download), and that variant is the one the app is given.
 */

/** Where Ollama listens on the PC it is installed on. */
export const ADDRESS = 'http://127.0.0.1:11434'

/** The context the lab gives a model unless told otherwise: room for the director's instructions, a card and a transcript. */
export const DEFAULT_CONTEXT = 16384

/**
 * The context a model needs to run the lab itself. The orchestrator's standing instructions and its
 * tool list are several thousand tokens before the conversation starts, and the conversation carries
 * tool results: at 16k it reads a fragment of all that and answers from the fragment.
 */
export const ORCHESTRATOR_CONTEXT = 32768

const exe = (): string => join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Ollama', 'ollama.exe')
/** The program is on this PC (in the place its installer puts it). */
export const installed = (): boolean => process.platform === 'win32' && !!process.env.LOCALAPPDATA && existsSync(exe())

async function api<T>(path: string, init?: { method?: string; body?: unknown; ms?: number; signal?: AbortSignal }): Promise<T | undefined> {
  try {
    const timeout = AbortSignal.timeout(init?.ms ?? 5000)
    const res = await fetch(ADDRESS + path, {
      method: init?.method ?? (init?.body ? 'POST' : 'GET'),
      headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
      body: init?.body ? JSON.stringify(init.body) : undefined,
      signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout
    })
    if (!res.ok) return undefined
    const text = await res.text()
    return (text ? JSON.parse(text) : {}) as T
  } catch {
    return undefined
  }
}

export const version = async (): Promise<string | undefined> => (await api<{ version?: string }>('/api/version', { ms: 2500 }))?.version

// ---------- what the lab put there (and may take away again) ----------

const recordFile = (): string => join(labDir(), 'ollama.json')
async function mine(): Promise<string[]> {
  try {
    return (JSON.parse(await readFile(recordFile(), 'utf8')) as { models?: string[] }).models ?? []
  } catch {
    return []
  }
}
/** A model the lab fetched, or a context variant it made: the only ones it removes. */
export const isMine = async (model: string): Promise<boolean> => (await mine()).includes(model)
async function remember(change: (models: string[]) => string[]): Promise<void> {
  await mkdir(labDir(), { recursive: true })
  await writeFile(recordFile(), JSON.stringify({ models: [...new Set(change(await mine()))] }, null, 2), 'utf8')
}

// ---------- status ----------

interface Tag {
  name?: string
  model?: string
  size?: number
  details?: { parameter_size?: string; quantization_level?: string; family?: string }
}

export interface OllamaStatus {
  installed: boolean
  running: boolean
  version?: string
  address: string
  models?: Record<string, unknown>[]
}

const GB = 1024 ** 3

/** Whether Ollama is on this PC and answering, and the models it has, each with what it is set up with. */
export async function status(): Promise<OllamaStatus> {
  const v = await version()
  if (!v) return { installed: installed(), running: false, address: ADDRESS }
  const tags = (await api<{ models?: Tag[] }>('/api/tags'))?.models ?? []
  const loaded = new Map(((await api<{ models?: { model?: string; name?: string; size_vram?: number; context_length?: number }[] }>('/api/ps'))?.models ?? []).map((m) => [m.model ?? m.name, m]))
  const byLab = await mine()
  const models = await Promise.all(
    tags.map(async (t) => {
      const name = t.model ?? t.name ?? ''
      const info = await api<{ capabilities?: string[]; parameters?: string; model_info?: Record<string, unknown> }>('/api/show', { body: { model: name } })
      const set = Number(/^num_ctx\s+(\d+)/m.exec(info?.parameters ?? '')?.[1]) || undefined
      const most = Object.entries(info?.model_info ?? {}).find(([k, x]) => k.endsWith('.context_length') && typeof x === 'number')?.[1]
      const live = loaded.get(name)
      return {
        // what goes into set_text_models
        id: `local:${name}`,
        sizeGB: t.size ? Number((t.size / GB).toFixed(1)) : undefined,
        parameters: t.details?.parameter_size,
        quantization: t.details?.quantization_level,
        context: set ?? "Ollama's default (4k on this card): too little for the director. ollama_pull with this name gives it a variant with more.",
        contextTheModelCouldTake: most,
        tools: info?.capabilities ? info.capabilities.includes('tools') : 'not reported',
        images: info?.capabilities ? info.capabilities.includes('vision') : 'not reported',
        loadedNow: live ? { onGraphicsCardGB: live.size_vram ? Number((live.size_vram / GB).toFixed(1)) : undefined, context: live.context_length } : undefined,
        fetchedByTheLab: byLab.includes(name) || undefined
      }
    })
  )
  return { installed: true, running: true, version: v, address: ADDRESS, models }
}

/** The models Ollama has, by name, with the size it reports and whether the lab fetched or made each. undefined: Ollama does not answer. */
export async function models(): Promise<{ name: string; bytes: number; byLab: boolean; loaded: boolean }[] | undefined> {
  const tags = (await api<{ models?: Tag[] }>('/api/tags', { ms: 3000 }))?.models
  if (!tags) return undefined
  const loaded = new Set(((await api<{ models?: { model?: string; name?: string }[] }>('/api/ps', { ms: 3000 }))?.models ?? []).map((m) => m.model ?? m.name))
  const byLab = await mine()
  return tags.map((t) => t.model ?? t.name ?? '').filter(Boolean).map((name) => ({ name, bytes: tags.find((t) => (t.model ?? t.name) === name)?.size ?? 0, byLab: byLab.includes(name), loaded: loaded.has(name) }))
}

// ---------- install and start ----------

function run(command: string, args: string[], signal?: AbortSignal, ms = 15 * 60_000): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    const take = (d: Buffer): void => void (output = (output + d.toString('utf8')).slice(-6000))
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    const timer = setTimeout(() => child.kill(), ms)
    const stop = (): void => void child.kill()
    signal?.addEventListener('abort', stop, { once: true })
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
      if (signal?.aborted) reject(new Error('Stopped'))
      else resolve({ code, output })
    })
  })
}

/** The lines of a console program's output worth reading: winget draws progress bars and spinners between them. */
const readable = (output: string): string =>
  output
    .split(/\r?\n|\r/)
    .map((l) => l.replace(/[^\x20-\x7e]/g, '').trim())
    .filter((l) => l.length > 3 && !/^[-\\|/ ]+$/.test(l))
    .slice(-8)
    .join(' | ')

async function waitUntilUp(seconds: number, signal?: AbortSignal): Promise<string | undefined> {
  for (let i = 0; i < seconds; i++) {
    if (signal?.aborted) throw new Error('Stopped')
    const v = await version()
    if (v) return v
    await new Promise((r) => setTimeout(r, 1000))
  }
  return undefined
}

/**
 * Makes sure Ollama is on this PC and answering: installs it when it is missing, starts it when it is
 * not running. Each step says what it did. Installing is one fixed winget command for the package
 * Ollama.Ollama, per user (no administrator rights), which winget checks against the publisher's hash.
 */
export async function ensure(signal?: AbortSignal): Promise<{ did: string[]; version: string }> {
  const did: string[] = []
  let v = await version()
  if (v) return { did: ['Ollama was already running'], version: v }
  if (process.platform !== 'win32') throw new Error('The lab installs and starts Ollama on Windows only. Install it from ollama.com and start it; ollama (the status tool) then finds it.')
  if (!installed()) {
    const found = await run('winget', ['--version'], signal, 20_000).catch(() => undefined)
    if (!found || found.code !== 0) throw new Error('winget (the Windows package manager) is not available here, so the lab cannot install Ollama. The owner installs it from https://ollama.com/download; nothing else is needed after that.')
    const r = await run('winget', ['install', '--id', 'Ollama.Ollama', '--exact', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'], signal)
    if (!installed()) throw new Error(`winget did not install Ollama (exit code ${r.code}). It said: ${readable(r.output) || 'nothing'}`)
    did.push('installed Ollama with winget')
    // its installer starts it
    v = await waitUntilUp(25, signal)
  }
  if (!v) {
    // the server alone, without its tray window; it keeps running after this call (and after the app)
    spawn(exe(), ['serve'], { detached: true, windowsHide: true, stdio: 'ignore' }).unref()
    v = await waitUntilUp(30, signal)
    if (!v) throw new Error(`Ollama is installed (${exe()}) but did not answer at ${ADDRESS} within half a minute of being started. The owner can start it from the Start menu.`)
    did.push('started Ollama')
  }
  return { did, version: v }
}

// ---------- models ----------

/** The name of the variant of a model with a context of its own: "gemma3:12b" at 16384 is "gemma3:12b-16k". */
export function variantName(model: string, context: number): string {
  const k = `${Math.round(context / 1024)}k`
  const slash = model.lastIndexOf('/')
  const colon = model.indexOf(':', slash + 1)
  return colon < 0 ? `${model}:${k}` : `${model}-${k}`
}

/**
 * Fetches a model into Ollama, with progress, and refuses one that is larger than the lab's limit per
 * download (found out from the sizes Ollama announces as it starts on each part). name is whatever
 * Ollama pulls: a model of its library ("gemma3:12b"), or a GGUF file of a Hugging Face repository
 * ("hf.co/<user>/<repo>:<quantization>").
 *
 * Room on the drive of Ollama's models is checked the same way: Ollama says how large a part is only
 * as it starts on it, so a pull is cut off there, with the part's first megabytes fetched at most
 * (Ollama clears those away itself). A library model's size is known beforehand from its page, and
 * the caller checks that before calling this (roomForPull).
 */
export async function pull(model: string, onProgress: (d: LabDownload) => void, signal?: AbortSignal): Promise<{ bytes: number; seconds: number }> {
  const space = await spaceAt(ollamaModelsDir())
  if (space && space.free < KEEP_FREE) throw new Error(await noRoom(model, undefined, space.free))
  let short: { needs: number; free: number } | undefined
  const ctl = new AbortController()
  const stop = (): void => ctl.abort()
  signal?.addEventListener('abort', stop, { once: true })
  const started = Date.now()
  const layers = new Map<string, { total: number; completed: number }>()
  const sum = (): { total: number; got: number } => [...layers.values()].reduce((a, l) => ({ total: a.total + l.total, got: a.got + l.completed }), { total: 0, got: 0 })
  const samples: { at: number; got: number }[] = [{ at: started, got: 0 }]
  const report = (): void => {
    const now = Date.now()
    const { total, got } = sum()
    samples.push({ at: now, got })
    while (samples.length > 2 && now - samples[0].at > 8000) samples.shift()
    const span = (now - samples[0].at) / 1000
    const rate = span > 0 ? Math.max(0, got - samples[0].got) / span : 0
    onProgress({ name: model, received: got, total, rate, eta: total && rate > 0 ? Math.max(0, total - got) / rate : undefined })
  }
  const tick = setInterval(report, 1000)
  try {
    const res = await fetch(`${ADDRESS}/api/pull`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, stream: true }), signal: ctl.signal })
    if (!res.ok || !res.body) throw new Error(`Ollama refused to pull "${model}" (${res.status}): ${(await res.text().catch(() => '')).slice(0, 300)}`)
    const decoder = new TextDecoder()
    let buf = ''
    let done = false
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true })
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        let evt: { status?: string; digest?: string; total?: number; completed?: number; error?: string }
        try {
          evt = JSON.parse(line)
        } catch {
          continue
        }
        if (evt.error) throw new Error(`Ollama could not pull "${model}": ${evt.error}`)
        const announced = !!evt.digest && !!evt.total && !layers.has(evt.digest)
        if (evt.digest && evt.total) layers.set(evt.digest, { total: evt.total, completed: evt.completed ?? layers.get(evt.digest)?.completed ?? 0 })
        if (evt.status === 'success') done = true
        // a part was just announced with its size: is there room for what is still to come?
        if (announced) {
          const left = sum().total - sum().got
          const now = await spaceAt(ollamaModelsDir())
          if (now && left > 0 && now.free < needsFree(left)) {
            short = { needs: left, free: now.free }
            ctl.abort()
          }
        }
      }
    }
    if (!done) throw new Error(`The pull of "${model}" ended without Ollama saying it succeeded.`)
  } catch (e) {
    if (short) throw new Error(await noRoom(model, short.needs, short.free))
    if (signal?.aborted) throw new Error('Stopped')
    throw e
  } finally {
    clearInterval(tick)
    signal?.removeEventListener('abort', stop)
  }
  report()
  await remember((m) => [...m, model])
  return { bytes: sum().total, seconds: Math.max(1, Math.round((Date.now() - started) / 1000)) }
}

/** What a pull that its drive has no room for is refused with. bytes: what was still to fetch, where that is known. */
async function noRoom(model: string, bytes: number | undefined, free: number): Promise<string> {
  const where = `drive ${await driveOf(ollamaModelsDir())}, where Ollama keeps its models (${ollamaModelsDir()}),`
  return `Not enough disk space for "${model}": ${bytes === undefined ? '' : `${gb(bytes)} GB of it are still to fetch, and `}${where} has ${gb(free)} GB free (a download needs its own size and a twentieth more, and leaves ${gb(KEEP_FREE)} GB free). The pull was not ${bytes === undefined ? 'started' : 'carried on, and nothing of it is in use'}. disk_space shows what takes the room; tell the owner the numbers, since making room is theirs to decide.`
}

/**
 * Before a pull: refuses a model of Ollama's library whose file, as its page lists it, does not fit
 * the drive of Ollama's models. Nothing has been fetched then. A name the page does not list (a file
 * from Hugging Face, a tag the page words differently) is not checked here: pull does, as the sizes
 * are announced.
 */
export async function roomForPull(model: string, signal?: AbortSignal): Promise<void> {
  if (/^hf\.co\/|^huggingface\.co\//i.test(model)) return
  const space = await spaceAt(ollamaModelsDir())
  if (!space) return
  // already there: nothing is fetched
  const have = (await api<{ models?: Tag[] }>('/api/tags'))?.models ?? []
  if (have.some((t) => (t.model ?? t.name) === model || (t.model ?? t.name) === `${model}:latest`)) return
  const timeout = AbortSignal.timeout(8000)
  const listed = await tags(model.replace(/:.*$/, ''), signal ? AbortSignal.any([signal, timeout]) : timeout).catch(() => [])
  const sizeGB = listed.find((t) => t.model === model || t.model === `${model}:latest`)?.sizeGB
  if (sizeGB && space.free < needsFree(sizeGB * GB)) throw new Error(await noRoom(model, sizeGB * GB, space.free))
}

/**
 * Makes the variant of a model that Ollama loads with the given context (the same weights under a
 * second name, with num_ctx set), and resolves with its name. Checked afterwards: a variant that
 * does not carry the setting would be the silent failure this is here to prevent.
 */
export async function withContext(model: string, context: number, signal?: AbortSignal): Promise<string> {
  const name = variantName(model, context)
  const made = await api<{ status?: string; error?: string }>('/api/create', { body: { model: name, from: model, parameters: { num_ctx: context }, stream: false }, ms: 120_000, signal })
  const shown = await api<{ parameters?: string }>('/api/show', { body: { model: name } })
  const set = Number(/^num_ctx\s+(\d+)/m.exec(shown?.parameters ?? '')?.[1])
  if (set !== context) throw new Error(`Ollama did not make "${name}" with a context of ${context} (${made?.error ?? made?.status ?? 'no answer'}; it shows num_ctx ${set || 'unset'}).`)
  await remember((m) => [...m, name])
  return name
}

/** The model a context variant was made from: "qwen3:14b-16k" is "qwen3:14b", "gemma3:8k" is "gemma3". A name that is no variant is itself. */
export const baseName = (model: string): string => model.replace(/-\d+k$/, '').replace(/:\d+k$/, '')

// ---------- what Ollama offers (its library, on ollama.com) ----------

/**
 * Ollama has no API for what its library holds, so this reads the two pages a person would: the
 * search page, filtered by what a model can do, and a model's page of tags with their sizes. The
 * text of the pages is read, not their markup, so a restyling does not break it; a page that no
 * longer says these things in this order gives an error that says so.
 */
const SITE = 'https://ollama.com'
export const CAPABILITIES = ['vision', 'tools', 'thinking', 'embedding', 'audio'] as const

async function page(url: string, signal?: AbortSignal): Promise<string> {
  const timeout = AbortSignal.timeout(20_000)
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Scene Chat lab)' }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout }).catch(() => undefined)
  if (!res) throw new Error(`ollama.com did not answer (${url}).`)
  if (res.status === 404) throw new Error(`Ollama's library has no such page: ${url}`)
  if (!res.ok) throw new Error(`ollama.com answered ${res.status} for ${url}.`)
  return res.text()
}

const unescape = (s: string): string => s.replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
/** A stretch of a page as the pieces of text in it, in order. */
const pieces = (html: string): string[] =>
  html
    .replace(/<(svg|script|style)[\s\S]*?<\/\1>/g, '')
    .split(/<[^>]+>/)
    .map((p) => unescape(p).replace(/\s+/g, ' ').trim())
    .filter(Boolean)

export interface LibraryModel {
  name: string
  about: string
  can: string[]
  /** Parameter sizes it comes in ("9b", "27b"), where the page lists them: each is a tag, "name:9b". */
  sizes: string[]
  pulls?: string
  updated?: string
}

/** Models of Ollama's library that run on the PC, newest and most used first, as its search page lists them. */
export async function library(o: { query?: string; can?: string[] }, signal?: AbortSignal): Promise<LibraryModel[]> {
  const q = new URLSearchParams()
  if (o.query?.trim()) q.set('q', o.query.trim())
  for (const c of o.can ?? []) q.append('c', c)
  const html = await page(`${SITE}/search?${q}`, signal)
  const items = html.split('<a href="/library/').slice(1)
  const out: LibraryModel[] = []
  for (const item of items) {
    const name = /^([^"/?#]+)"/.exec(item)?.[1]
    if (!name) continue
    const text = pieces(`<a href="/library/${item.split('</li>')[0]}`)
    const can = text.filter((t) => (CAPABILITIES as readonly string[]).includes(t))
    // a model that runs on Ollama's servers is not a local model, whatever the list calls it
    if (text.includes('cloud')) continue
    out.push({
      name,
      about: text.filter((t) => t.length > 40).sort((a, b) => b.length - a.length)[0] ?? '',
      can,
      // "9b", "270m", "e4b": lower case, unlike the count of pulls beside them ("8.2M")
      sizes: text.filter((t) => /^e?\d+(\.\d+)?[bm]$/.test(t)),
      pulls: text.find((t) => /^[\d.,]+[KMB]?$/.test(t) && t !== name),
      updated: text.find((t) => /^\d+(h|d|w|mo|y)$/.test(t))
    })
  }
  if (!items.length && !/data-result-count="0"/.test(html)) throw new Error("ollama.com's search page no longer reads the way this tool expects. File a change request (lab-tools) naming ollama_library.")
  return out
}

export interface LibraryTag {
  /** What ollama_pull takes. */
  model: string
  sizeGB?: number
  context?: string
  input?: string
}

/** The tags of one model of the library: each a size and quantization, with the size of its file. */
export async function tags(name: string, signal?: AbortSignal): Promise<LibraryTag[]> {
  if (!/^[\w.-]+(\/[\w.-]+)?$/.test(name)) throw new Error('name is a model of the library, like "qwen3" (without a tag).')
  const html = await page(`${SITE}/library/${name}/tags`, signal)
  const text = pieces(html)
  const out = new Map<string, LibraryTag>()
  text.forEach((t, i) => {
    if (!t.startsWith(`${name}:`) || /\s/.test(t) || out.has(t)) return
    // what follows a tag's name, up to the next tag: its size, its context window, what it takes
    const after = text.slice(i + 1, i + 8)
    const stop = after.findIndex((x) => x.startsWith(`${name}:`))
    const own = (stop < 0 ? after : after.slice(0, stop)).join(' ')
    // a tag whose parts differ in size says a range ("36GB - 37GB"): the larger is what has to fit
    const sizes = [...own.matchAll(/(\d+(?:\.\d+)?)\s*(GB|MB)\b/g)].map((m) => (m[2] === 'GB' ? Number(m[1]) : Number(m[1]) / 1024))
    out.set(t, {
      model: t,
      sizeGB: sizes.length ? Number(Math.max(...sizes).toFixed(1)) : undefined,
      context: /\b(\d+(?:\.\d+)?[KM])\b/.exec(own.replace(/\d+(?:\.\d+)?\s*(GB|MB)\b/g, ''))?.[1],
      input: /(Text(?:, (?:Image|Audio|Video))*)/.exec(own)?.[1]
    })
  })
  if (!out.size) throw new Error(`The page of ${name}'s tags no longer reads the way this tool expects (or the model has none). File a change request (lab-tools) naming ollama_library.`)
  // builds for Apple's MLX do not run on this PC
  return [...out.values()].filter((t) => !/mlx/i.test(t.model))
}

/** Takes a model out of Ollama: only one the lab fetched or made. */
export async function remove(model: string): Promise<void> {
  if (!(await mine()).includes(model)) throw new Error(`"${model}" was not fetched by the lab, so the lab does not remove it. ollama lists the models and marks the lab's own.`)
  const res = await fetch(`${ADDRESS}/api/delete`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }), signal: AbortSignal.timeout(30_000) }).catch(() => undefined)
  if (!res) throw new Error(`Ollama does not answer at ${ADDRESS}.`)
  if (!res.ok && res.status !== 404) throw new Error(`Ollama could not delete "${model}" (${res.status}).`)
  await remember((m) => m.filter((x) => x !== model))
}
