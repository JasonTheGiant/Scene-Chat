import { LOCAL_PREFIX, isLocalModel, type LocalServerInfo, type ORModel, type Settings } from '../shared/types'
import { getKey, getSettings } from './store'

/**
 * Models on the owner's own hardware. The app talks to them the way it talks to OpenRouter: the
 * OpenAI chat API (/v1/chat/completions), which LM Studio, Ollama, llama.cpp, KoboldCpp,
 * text-generation-webui, vLLM and TabbyAPI all serve. So a local model is a model id with another
 * address behind it: "local:<the name the server lists it under>", picked wherever an OpenRouter
 * model can be. openrouter.ts sends the request; this file knows where to, what the server has, and
 * how the local model and ComfyUI share one graphics card.
 *
 * Two servers say more about their models than the OpenAI API does (does it call tools, does it take
 * pictures, how much context, is it loaded) and can be told to unload one: LM Studio and Ollama.
 * Their own APIs are used for that when the server turns out to be one of them. Any other server
 * works without it: its models are listed by name, and nothing is unloaded.
 */

export const isLocal = isLocalModel
/** The name the local server knows a model by. */
export const localName = (model: string): string => model.slice(LOCAL_PREFIX.length)

/** "http://127.0.0.1:1234", "…:1234/", "…:1234/v1" all mean the same server. */
function addresses(url: string): { root: string; api: string } | undefined {
  let u = url.trim().replace(/\/+$/, '')
  if (!u) return undefined
  if (!/^https?:\/\//i.test(u)) u = `http://${u}`
  const root = u.replace(/\/v\d+$/i, '')
  return { root, api: /\/v\d+$/i.test(u) ? u : `${u}/v1` }
}

const NOT_SET = 'No local model server is set (Settings → Accounts & connections → Local models).'

async function auth(): Promise<Record<string, string>> {
  const key = await getKey('local')
  return key ? { Authorization: `Bearer ${key}` } : {}
}

/** Where a request for a local model goes. */
export async function endpoint(): Promise<{ url: string; headers: Record<string, string> }> {
  const at = addresses((await getSettings()).local?.url ?? '')
  if (!at) throw new Error(NOT_SET)
  return { url: at.api, headers: { 'Content-Type': 'application/json', ...(await auth()) } }
}

/** A request that got no answer at all: the server is not running, or not at that address. */
export async function unreachable(): Promise<Error> {
  const url = (await getSettings()).local?.url?.trim()
  return new Error(url ? `The local model server at ${url} does not answer. Start it, or change the address in Settings → Accounts & connections → Local models.` : NOT_SET)
}

// ---------- what the server has ----------

async function getJson<T>(url: string, headers: Record<string, string>, ms = 4000, init?: RequestInit): Promise<T | undefined> {
  try {
    const res = await fetch(url, { ...init, headers: { ...headers, ...(init?.body ? { 'Content-Type': 'application/json' } : {}) }, signal: AbortSignal.timeout(ms) })
    return res.ok ? ((await res.json()) as T) : undefined
  } catch {
    return undefined
  }
}

const model = (id: string, more: Partial<ORModel> = {}): ORModel => ({
  id: LOCAL_PREFIX + id,
  name: id,
  context: 0,
  promptPrice: 0,
  completionPrice: 0,
  // asked for where the app wants JSON; a server that refuses the schema is asked again without it (openrouter.ts)
  structured: true,
  moderated: false,
  created: 0,
  moderationKnown: true,
  local: true,
  ...more
})

interface LmsModel {
  type?: string
  key?: string
  display_name?: string
  max_context_length?: number | null
  capabilities?: { vision?: boolean; trained_for_tool_use?: boolean }
  loaded_instances?: { id?: string; config?: { context_length?: number } }[]
}

/** LM Studio's own listing (its REST API, from 0.4): everything downloaded, with what each can do. */
async function lmStudio(root: string, headers: Record<string, string>): Promise<ORModel[] | undefined> {
  const data = await getJson<{ models?: LmsModel[] }>(`${root}/api/v1/models`, headers)
  if (!Array.isArray(data?.models)) return undefined
  return data.models
    .filter((m) => m.key && (m.type ?? 'llm') === 'llm')
    .map((m) =>
      model(m.key!, {
        name: m.display_name || m.key!,
        // what it is loaded with when it is loaded: that, not the model's maximum, is what a prompt has to fit
        context: m.loaded_instances?.[0]?.config?.context_length ?? m.max_context_length ?? 0,
        vision: m.capabilities?.vision,
        tools: m.capabilities?.trained_for_tool_use,
        loaded: !!m.loaded_instances?.length
      })
    )
}

/**
 * What Ollama loads a model with when nothing is set for it, on a graphics card under 24 GB (its
 * documentation; more on larger cards). Far less than the director's instructions, which is why the
 * lab makes a variant with a larger num_ctx of every model it pulls (lab/ollama.ts).
 */
export const OLLAMA_DEFAULT_CONTEXT = 4096

/** Ollama's own listing: what is pulled, and per model what it can do. */
async function ollama(root: string, headers: Record<string, string>): Promise<ORModel[] | undefined> {
  const tags = await getJson<{ models?: { name?: string; model?: string }[] }>(`${root}/api/tags`, headers)
  if (!Array.isArray(tags?.models)) return undefined
  const running = new Map(((await getJson<{ models?: { name?: string; model?: string; context_length?: number }[] }>(`${root}/api/ps`, headers))?.models ?? []).map((m) => [m.model ?? m.name, m]))
  const names = tags.models.map((m) => m.model ?? m.name).filter((n): n is string => !!n)
  const shown = await Promise.all(
    names.slice(0, 60).map((name) =>
      getJson<{ capabilities?: string[]; parameters?: string }>(`${root}/api/show`, headers, 4000, { method: 'POST', body: JSON.stringify({ model: name }) })
    )
  )
  return names
    .map((name, i) => {
      const info = shown[i]
      const caps = info?.capabilities
      // the context a model is loaded with is not what it could take (that is in model_info) but what is set for it:
      // its own num_ctx, else Ollama's default, which is small. A model that is loaded says what it got.
      const live = running.get(name)?.context_length
      const set = Number(/^num_ctx\s+(\d+)/m.exec(info?.parameters ?? '')?.[1]) || undefined
      return { name, caps, more: { context: live ?? set ?? OLLAMA_DEFAULT_CONTEXT, defaultContext: !live && !set, vision: caps?.includes('vision'), tools: caps?.includes('tools'), loaded: running.has(name) } }
    })
    .filter((m) => !m.caps || m.caps.includes('completion'))
    .map((m) => model(m.name, m.more))
}

/** Any server with the OpenAI API: the names of its models, and nothing else about them. */
async function openai(api: string, headers: Record<string, string>): Promise<ORModel[] | undefined> {
  const data = await getJson<{ data?: { id?: string }[] }>(`${api}/models`, headers)
  if (!Array.isArray(data?.data)) return undefined
  return data.data.filter((m) => typeof m.id === 'string' && m.id && !/embed/i.test(m.id)).map((m) => model(m.id!))
}

/** What the server at an address has; undefined when nothing there speaks the OpenAI API. */
export async function inspect(url: string): Promise<LocalServerInfo | undefined> {
  const at = addresses(url)
  if (!at) return undefined
  const headers = await auth()
  const lms = await lmStudio(at.root, headers)
  if (lms) return { url: at.root, kind: 'lmstudio', models: lms }
  const oll = await ollama(at.root, headers)
  if (oll) return { url: at.root, kind: 'ollama', models: oll }
  const plain = await openai(at.api, headers)
  return plain && { url: at.root, kind: 'openai', models: plain }
}

let cache: { at: number; url: string; info: LocalServerInfo | undefined } | undefined

/** The server set in Settings, asked at most every few seconds (a model that was just loaded should show). */
export async function server(fresh = false): Promise<LocalServerInfo | undefined> {
  const url = (await getSettings()).local?.url?.trim() ?? ''
  if (!url) return undefined
  if (!fresh && cache && cache.url === url && Date.now() - cache.at < 15_000) return cache.info
  const info = await inspect(url)
  cache = { at: Date.now(), url, info }
  return info
}

export const listModels = async (): Promise<ORModel[]> => (await server())?.models ?? []

/** Where local servers usually listen on this PC: LM Studio, Ollama, llama.cpp, KoboldCpp, text-generation-webui. */
const USUAL = ['http://127.0.0.1:1234', 'http://127.0.0.1:11434', 'http://127.0.0.1:8080', 'http://127.0.0.1:5001', 'http://127.0.0.1:5000']

/** The local servers that answer right now at the usual addresses. */
export async function detect(): Promise<LocalServerInfo[]> {
  return (await Promise.all(USUAL.map((u) => inspect(u)))).filter((s): s is LocalServerInfo => !!s)
}

// ---------- one graphics card, two tenants ----------

/**
 * A local model and ComfyUI's models do not fit on one card together, and neither gives way by
 * itself: with both loaded, whichever comes second runs out of memory or crawls. So (with
 * settings.local.shareGpu on) each is asked to step aside for the other:
 *
 * - before a local model is called, ComfyUI frees what it has loaded (its /free route), unless it is
 *   rendering: then the call goes ahead and the two share what there is;
 * - before ComfyUI renders, the local server unloads its models (LM Studio and Ollama can be told to;
 *   another server keeps its model, and the setting then only frees ComfyUI's side).
 *
 * Each handover costs a model load on the other side, which is the price of one card.
 */
let comfyHolds = true // unknown at start: assume it has something loaded
let localHolds = false
let inFlight = 0
let idle: (() => void)[] = []

/** ComfyUI is about to run something: it will have models in memory afterwards. */
export const comfyUsed = (): void => void (comfyHolds = true)

async function freeComfy(settings: Settings): Promise<void> {
  const base = settings.comfy.url.replace(/\/+$/, '')
  try {
    const queue = await getJson<{ queue_running?: unknown[]; queue_pending?: unknown[] }>(`${base}/queue`, {}, 3000)
    // not running at all: nothing to free. Rendering: it keeps what it needs.
    if (!queue) return void (comfyHolds = false)
    if (queue.queue_running?.length || queue.queue_pending?.length) return
    await fetch(`${base}/free`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(5000) })
    comfyHolds = false
  } catch {
    /* the call that follows says what is wrong, if anything is */
  }
}

/**
 * Runs a call to a local model: ComfyUI makes room first, and the call is counted, so that the model
 * is not unloaded under it.
 */
export async function use<T>(call: () => Promise<T>): Promise<T> {
  // counted from the first moment: a render that starts while this call is still getting ready waits for it too
  inFlight++
  localHolds = true
  try {
    const settings = await getSettings()
    if (settings.local?.shareGpu && comfyHolds) await freeComfy(settings)
    return await call()
  } finally {
    inFlight--
    if (!inFlight) {
      for (const done of idle) done()
      idle = []
    }
  }
}

/** Tells the local server to take its models out of memory. Resolves when it has, or cannot. */
async function unload(): Promise<void> {
  const info = await server(true)
  if (!info) return
  const headers = await auth()
  const post = (path: string, body: unknown): Promise<unknown> => getJson(`${info.url}${path}`, headers, 20_000, { method: 'POST', body: JSON.stringify(body) })
  if (info.kind === 'lmstudio') {
    const data = await getJson<{ models?: LmsModel[] }>(`${info.url}/api/v1/models`, headers)
    for (const m of data?.models ?? []) for (const inst of m.loaded_instances ?? []) if (inst.id) await post('/api/v1/models/unload', { instance_id: inst.id })
  } else if (info.kind === 'ollama') {
    const running = await getJson<{ models?: { name?: string; model?: string }[] }>(`${info.url}/api/ps`, headers)
    for (const m of running?.models ?? []) await post('/api/generate', { model: m.model ?? m.name, keep_alive: 0 })
  }
  cache = undefined
}

/**
 * Called before ComfyUI runs a graph: the local model steps aside. A call to it that is still under
 * way is waited for first (the writer finishing its reply), for a few minutes at most.
 */
export async function makeRoomForComfy(settings: Settings): Promise<void> {
  comfyUsed()
  if (!settings.local?.shareGpu || !settings.local.url?.trim() || !localHolds) return
  if (inFlight) await Promise.race([new Promise<void>((done) => idle.push(done)), new Promise<void>((done) => setTimeout(done, 180_000).unref())])
  // still writing after all that: it is not cut off, and the two share the card this once
  if (inFlight) return
  localHolds = false
  await unload().catch(() => undefined)
}
