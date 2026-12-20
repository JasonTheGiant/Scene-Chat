import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Settings } from '../shared/types'
import { ensureRunning } from '../server/comfy'
import { workflowsDir } from './config'

/**
 * Beyond the app's own render path: the orchestrator can look up what nodes this ComfyUI has, run a
 * graph it writes itself (another model family, a different sampler chain, a ControlNet), and save a
 * graph that works as a named workflow. A saved workflow is how a proven idea reaches the engineer:
 * a change request names it, and the file holds the graph with placeholders where the prompt goes.
 */

export type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>

// ---------- the node catalogue ----------

export interface NodeDef {
  input?: { required?: Record<string, unknown>; optional?: Record<string, unknown> }
  input_order?: { required?: string[]; optional?: string[] }
  output_node?: boolean
  output?: string[]
  output_name?: string[]
  display_name?: string
  description?: string
  category?: string
  /** A node that does its work on a remote service, paid for through a ComfyUI account (the "partner" nodes). */
  api_node?: boolean
}

/**
 * Partner nodes are not for the lab: they run on someone else's servers and are billed to a ComfyUI
 * account the app does not have (through the API they fail with "please log in"). An orchestrator
 * asked for an ElevenLabs control took ComfyUI's ElevenLabs nodes for the app's own ElevenLabs
 * (2026-12-05) and spent a turn on them.
 */
const REMOTE = "a partner node: it runs on a remote service billed to a ComfyUI account, which the lab does not have. For ElevenLabs speech use eleven_speak (the app's own ElevenLabs); for anything else, a model on this PC"

let catalogCache: { at: number; url: string; nodes: Record<string, NodeDef> } | undefined

export async function catalog(settings: Settings): Promise<Record<string, NodeDef>> {
  const url = settings.comfy.url.replace(/\/+$/, '')
  if (catalogCache && catalogCache.url === url && Date.now() - catalogCache.at < 60_000) return catalogCache.nodes
  await ensureRunning(settings)
  const res =await fetch(`${url}/object_info`, { signal: AbortSignal.timeout(20_000) }).catch(() => {
    throw new Error(`ComfyUI is not reachable at ${url}. The owner has to start Comfy Desktop.`)
  })
  const nodes = (await res.json()) as Record<string, NodeDef>
  catalogCache = { at: Date.now(), url, nodes }
  return nodes
}

/** One input as the API describes it: [type or list of options, extras]. */
function inputView(spec: unknown): unknown {
  if (!Array.isArray(spec)) return 'unknown'
  const [type, extra] = spec as [unknown, Record<string, unknown> | undefined]
  const options = Array.isArray(type) ? (type as unknown[]) : type === 'COMBO' && Array.isArray(extra?.options) ? (extra.options as unknown[]) : undefined
  if (options) return { choose: options.slice(0, 60), ...(options.length > 60 ? { more: options.length - 60 } : {}) }
  const out: Record<string, unknown> = { type }
  for (const k of ['default', 'min', 'max', 'step', 'multiline'] as const) if (extra?.[k] !== undefined) out[k] = extra[k]
  return Object.keys(out).length === 1 ? type : out
}

export async function nodes(settings: Settings, a: { search?: string; node?: string }): Promise<unknown> {
  const all = await catalog(settings)
  if (a.node) {
    const name = Object.keys(all).find((k) => k === a.node) ?? Object.keys(all).find((k) => k.toLowerCase() === a.node!.toLowerCase())
    if (!name) throw new Error(`This ComfyUI has no node "${a.node}". Search for it by part of its name.`)
    const d = all[name]
    const view = (group?: Record<string, unknown>): Record<string, unknown> | undefined => (group && Object.keys(group).length ? Object.fromEntries(Object.entries(group).map(([k, v]) => [k, inputView(v)])) : undefined)
    return {
      class_type: name,
      title: d.display_name,
      category: d.category,
      description: d.description?.slice(0, 400) || undefined,
      ...(d.api_node ? { notForTheLab: REMOTE } : {}),
      required: view(d.input?.required),
      optional: view(d.input?.optional),
      // an input of another node refers to one of these as ["<node id>", <index>]
      outputs: (d.output ?? []).map((type, i) => `${i}: ${type}${d.output_name?.[i] && d.output_name[i] !== type ? ` (${d.output_name[i]})` : ''}`)
    }
  }
  const words = (a.search ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) {
    const counts: Record<string, number> = {}
    for (const d of Object.values(all)) counts[d.category ?? ''] = (counts[d.category ?? ''] ?? 0) + 1
    const top = Object.entries(counts)
      .filter(([c]) => !/^partner|^comfy cloud|^3d/.test(c))
      .sort((x, y) => y[1] - x[1])
      .slice(0, 60)
    return { nodes: Object.keys(all).length, categories: Object.fromEntries(top), hint: 'Search by part of a name or category ("checkpoint", "sampler", "controlnet", "latent", "video", "audio"), then ask for one node to see its inputs.' }
  }
  const hits = Object.entries(all)
    .filter(([k, d]) => {
      const hay = `${k} ${d.display_name ?? ''} ${d.category ?? ''}`.toLowerCase()
      return words.every((w) => hay.includes(w))
    })
    // nodes the lab can run come first: a search for "audio" finds dozens of partner nodes
    .sort((x, y) => Number(!!x[1].api_node) - Number(!!y[1].api_node))
    .map(([k, d]) => ({ class_type: k, title: d.display_name !== k ? d.display_name : undefined, category: d.category, ...(d.api_node ? { partner: true } : {}) }))
  const partner = hits.filter((h) => 'partner' in h).length
  return { found: hits.length, nodes: hits.slice(0, 80), ...(partner ? { note: `${partner} of these are partner nodes (partner: true): remote services billed to a ComfyUI account, which run_graph does not run. The others run on this PC.` } : {}) }
}

const PRIMITIVE = new Set(['INT', 'FLOAT', 'STRING', 'BOOLEAN', 'COMBO'])
/** The type of an input that only another node's output can fill (MODEL, IMAGE, VIDEO, …), or undefined for a value written into the graph. */
function socketType(spec: unknown): string | undefined {
  const type = Array.isArray(spec) ? (spec[0] as unknown) : undefined
  if (typeof type !== 'string' || type === '*' || type.startsWith('COMFY_')) return undefined
  return type.split(',').every((t) => PRIMITIVE.has(t.trim())) ? undefined : type
}
const isLink = (v: unknown): boolean => Array.isArray(v) && v.length === 2 && (typeof v[0] === 'string' || typeof v[0] === 'number') && typeof v[1] === 'number'

/**
 * A graph checked against the nodes this ComfyUI has, before it is sent. ComfyUI checks too, but what
 * it says about the commonest slip is no help to the one who made it: an input that takes another
 * node's output, given that node's id instead of a link, comes back as "'int' object has no
 * attribute 'get_dimensions'" (2026-12-04: an orchestrator took that for a fault of the tool, three
 * times). So that slip, and a class this ComfyUI does not have, are refused here in plain words.
 * With them, as notes: required inputs that are missing, and inputs the node does not have (ComfyUI
 * ignores those without a word, so a misnamed input looks like one that was set).
 */
export async function checkAgainstNodes(settings: Settings, graph: Graph): Promise<void> {
  const all = await catalog(settings)
  const wrong: string[] = []
  const notes: string[] = []
  for (const [id, node] of Object.entries(graph)) {
    const def = all[node.class_type]
    if (!def) {
      wrong.push(`node "${id}": this ComfyUI has no node "${node.class_type}" (comfy_nodes with search finds the name)`)
      continue
    }
    if (def.api_node) {
      wrong.push(`node "${id}" (${node.class_type}) is ${REMOTE}`)
      continue
    }
    const declared = { ...def.input?.optional, ...def.input?.required }
    for (const [name, raw] of Object.entries(node.inputs)) {
      // A number that arrived as text ("25" for 25: some models write every value of a call in quotes). ComfyUI
      // turns it back for an input that is INT or FLOAT, but not for one that takes either ("FLOAT,INT"), nor for an
      // input of a choice that has inputs of its own ("resize_type.width"): there it fails with "'<' not supported
      // between instances of 'str' and 'float'" (2026-12-05, LTXVEmptyLatentAudio frame_rate).
      let value = raw
      if (typeof raw === 'string' && NUMERIC.test(raw.trim())) {
        const type = Array.isArray(declared[name]) ? (declared[name] as unknown[])[0] : undefined
        const numeric = typeof type === 'string' && type.split(',').every((t) => ['INT', 'FLOAT'].includes(t.trim()))
        if (numeric || (name.includes('.') && !(name in declared))) value = node.inputs[name] = Number(raw)
      }
      // an input of a choice with inputs of its own is written "<choice>.<input>": the node lists only the choice
      if (!(name in declared) && name.includes('.') && name.split('.')[0] in declared) continue
      if (!(name in declared)) {
        notes.push(`node "${id}" (${node.class_type}) has no input "${name}": ComfyUI ignores it`)
        continue
      }
      // A choice that arrived cut at a comma ("Sarah (female" for "Sarah (female, american)", see unquoted):
      // when exactly one of the node's choices begins with it, that one was meant.
      const spec = declared[name] as [unknown, { options?: unknown[] }?] | undefined
      const options = Array.isArray(spec?.[0]) ? (spec[0] as unknown[]) : spec?.[0] === 'COMBO' && Array.isArray(spec[1]?.options) ? spec[1].options : undefined
      if (options && typeof value === 'string' && value && !options.includes(value)) {
        const begun = options.filter((o): o is string => typeof o === 'string' && o.startsWith(value))
        if (begun.length === 1) {
          node.inputs[name] = begun[0]
          continue
        }
      }
      const type = socketType(declared[name])
      if (type && !isLink(value))
        wrong.push(`node "${id}" (${node.class_type}) input "${name}" takes the ${type} output of another node, written as a link ["<node id>", <output number>], for example ["6", 0]. It was given ${JSON.stringify(value)?.slice(0, 60)}`)
    }
    const missing = Object.keys(def.input?.required ?? {}).filter((name) => !(name in node.inputs))
    if (missing.length) notes.push(`node "${id}" (${node.class_type}) lacks required input${missing.length > 1 ? 's' : ''} ${missing.join(', ')}`)
  }
  if (!wrong.length) return
  throw new Error(
    `The graph was not sent to ComfyUI: ${wrong.slice(0, 10).join('; ')}.${notes.length ? ` Also: ${notes.slice(0, 12).join('; ')}.` : ''} comfy_nodes with node shows a node's inputs and the numbers of its outputs.`
  )
}

// ---------- graphs ----------

const PLACEHOLDER = /^\{\{([a-z][A-Za-z0-9_]{0,30})\}\}$/
/**
 * "@img-007" as an input value: that image of the session, uploaded for LoadImage. A video
 * ("@vid-012", for LoadVideo) and a sound ("@aud-015", for LoadAudio) are named the same way.
 */
export const IMAGE_REF = /^@((?:img|vid|aud)-\d{3})$/

/**
 * Some models' tool calls arrive with the quotes of nested keys and strings doubled: the key "0" as
 * "\"0\"", the value "LoadImage" as "\"LoadImage\"" (seen 2026-12-04 with a 31b model on OpenRouter,
 * which then failed the same call seven times and filed a ticket against the parser). An object
 * whose keys all come wrapped like that is taken as what was meant, and so is everything under it:
 * - the wrapping comes off the keys and off the strings;
 * - a string that has no wrapping was not a string when it was written: "4" and "1.0" are the
 *   numbers, "true" and "false" the booleans (in those calls every number arrived as text, which
 *   ComfyUI refuses);
 * - a pair such as ["3", "0"] is a link to another node's output: the node id stays text, the
 *   output index is a number;
 * - a placeholder that lost its end ("\"{{image" for "{{image}}") gets it back.
 * Anything outside such an object is returned as it came.
 */
const NUMERIC = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
const BARE = /^(?:true|false|null)$/
const OPEN_PLACEHOLDER = /^\{\{[a-z][A-Za-z0-9_]{0,30}$/

/**
 * The same fault, read from its cause (2026-12-05, the same model: a ticket against ComfyUI's
 * validation, because every text with a comma in it came out as a missing input). The model writes a
 * nested object as JSON inside a call format that has its own string marks, and what reads the call
 * on the way here takes the JSON quotes for part of the names and cuts at every comma and colon:
 *   "text": "Hello, I am here", "voice": "x"
 * arrives as the pair  "text" → "Hello  and the pair  I am here", "voice" → "x".
 * Nothing is lost by that except the space after the comma, so the pieces written out again in their
 * order, with the commas and colons put back, are the JSON the model wrote: that text is rebuilt
 * here and parsed. What is lost is the end of a text that was the last input of its node (the rest
 * after its last comma had no colon to be a pair with): such a text is closed where it was cut and
 * named in cut, for the model to be told.
 * Returns undefined when what comes out is not JSON: the caller then repairs piece by piece.
 */
function rebuilt(value: object, cut: string[]): unknown {
  let text = ''
  let open = false // inside a text whose closing quote has not come yet
  let last = '' // the piece a text was left open by
  const add = (s: string): void => {
    let quotes = 0
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\\') i++
      else if (s[i] === '"') quotes++
    }
    if (quotes % 2) open = !open
    if (open) last = quotes ? s.slice(s.lastIndexOf('"') + 1) : last + s
    text += s
  }
  const write = (v: unknown): void => {
    if (typeof v === 'string') add(open || v.startsWith('"') || NUMERIC.test(v) || BARE.test(v) ? v : JSON.stringify(v))
    else if (Array.isArray(v)) {
      add('[')
      v.forEach((item, i) => {
        if (i) add(', ')
        write(item)
      })
      add(']')
    } else if (v && typeof v === 'object') {
      add('{')
      Object.entries(v).forEach(([k, item], i) => {
        if (i) add(', ')
        add(open || k.startsWith('"') ? k : JSON.stringify(k))
        add(open ? ': ' : ':')
        write(item)
      })
      if (open) {
        // the text ran into the end of its object: the rest of it did not arrive
        if (!OPEN_PLACEHOLDER.test(last)) cut.push(last)
        add('"')
      }
      add('}')
    } else add(v === undefined ? 'null' : String(v))
  }
  write(value)
  // as written, and then with the call format's own string marks read as the quotes they stand for
  for (const candidate of [text, text.split('<|"|>').join('"')]) {
    try {
      return whole(JSON.parse(candidate))
    } catch {
      /* the next reading */
    }
  }
  return undefined
}

/** A placeholder that lost its end ("{{image" for "{{image}}") gets it back, anywhere under a value. */
function whole(value: unknown): unknown {
  if (typeof value === 'string') return OPEN_PLACEHOLDER.test(value) ? `${value}}}` : value
  if (Array.isArray(value)) return value.map(whole)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, whole(v)]))
  return value
}

/**
 * cut collects the texts that arrived without their end (see rebuilt): the caller says so in the
 * tool's answer, because the call ran with less than was written.
 */
export function unquoted<T>(value: T, inside = false, cut: string[] = []): T {
  if (typeof value === 'string') {
    if (!inside) return value
    if (!value.startsWith('"')) return (NUMERIC.test(value) ? Number(value) : value === 'true' ? true : value === 'false' ? false : value) as T
    const bare = value.endsWith('"') && value.length >= 2 ? value.slice(1, -1) : value.slice(1)
    return (OPEN_PLACEHOLDER.test(bare) ? `${bare}}}` : bare) as T
  }
  if (Array.isArray(value)) {
    const items = value.map((v) => unquoted(v, inside, cut))
    // a link: [node id, output index]
    if (inside && items.length === 2 && ['string', 'number'].includes(typeof items[0]) && typeof items[1] === 'number' && Number.isInteger(items[1])) items[0] = String(items[0])
    return items as T
  }
  if (!value || typeof value !== 'object') return value
  const entries = Object.entries(value)
  const quoted = (s: string): boolean => s.length >= 2 && s.startsWith('"') && s.endsWith('"')
  // the outermost object with a name in a second pair of quotes: what was written is rebuilt from there down
  // (a name that came apart at a colon inside it has its quote at one end only: "92:99.cfg" arrives as "92 and 99.cfg")
  if (!inside && entries.some(([k]) => k.length >= 2 && (k.startsWith('"') || k.endsWith('"')))) {
    const found: string[] = []
    const again = rebuilt(value, found)
    if (again !== undefined) {
      cut.push(...found)
      return again as T
    }
  }
  const wrapped = entries.length > 0 && entries.every(([k]) => quoted(k))
  // the same fault with the keys spared: a node whose class_type still carries its second pair of quotes
  const node = value as { class_type?: unknown }
  const wrappedValues = !wrapped && typeof node.class_type === 'string' && quoted(node.class_type)
  return Object.fromEntries(entries.map(([k, v]) => [wrapped ? k.slice(1, -1) : k, unquoted(v, inside || wrapped || wrappedValues, cut)])) as T
}

export function checkGraph(raw: unknown): Graph {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('graph must be an object: { "<node id>": { "class_type": "...", "inputs": { ... } }, ... } (ComfyUI API format), or that object as one JSON text')
  const graph = raw as Graph
  const ids = Object.keys(graph)
  if (!ids.length) throw new Error('graph is empty')
  if (ids.length > 200) throw new Error('graph has more than 200 nodes')
  for (const id of ids) {
    const n = graph[id]
    if (!n || typeof n !== 'object' || typeof n.class_type !== 'string' || !n.inputs || typeof n.inputs !== 'object' || Array.isArray(n.inputs))
      throw new Error(`node "${id}" needs a class_type (a string) and an inputs object. If the graph you wrote has them, it is not arriving as you wrote it: write the graph as an object in plain JSON: every name and every text in ordinary double quotes, and no other marks around a text inside the graph.`)
    for (const [key, v] of Object.entries(n.inputs)) {
      if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'number' && !(v[0] in graph)) throw new Error(`node "${id}" input "${key}" refers to node "${v[0]}", which is not in the graph`)
    }
  }
  if (JSON.stringify(graph).length > 120_000) throw new Error('graph is larger than 120 KB')
  return graph
}

/** Placeholder names a graph uses, in order of appearance. */
/**
 * A graph with single inputs given other values: { "9.end_at_step": 2, "7.unet_name": "x.safetensors" }.
 * This is how a workflow that works is varied without writing it again: a graph rewritten from
 * memory comes back with other nodes and other faults (2026-12-04: an orchestrator spent a turn of
 * failed graphs on a model family whose working workflow was saved next door). A change names an
 * input the node already has; a new node or a new input is a new graph. The graph given is not touched.
 */
export function withChanges(graph: Graph, raw: unknown): Graph {
  if (raw === undefined || raw === null) return graph
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('set is an object of "<node id>.<input>": value, for example {"9.end_at_step": 2}')
  const out: Graph = Object.fromEntries(Object.entries(graph).map(([id, n]) => [id, { class_type: n.class_type, inputs: { ...n.inputs } }]))
  for (const [key, value] of Object.entries(raw)) {
    const dot = key.indexOf('.')
    // an id with a colon in it (a node of a subgraph, "92:99") can come back from repair with a space after the colon
    const id = key.slice(0, dot).replace(/\s+/g, '')
    const input = key.slice(dot + 1)
    if (dot < 1 || !input) throw new Error(`set: "${key}" is not "<node id>.<input>" (for example "9.end_at_step")`)
    const node = out[id]
    if (!node) throw new Error(`set: the graph has no node "${id}". Its nodes: ${Object.entries(out).map(([i, n]) => `${i} ${n.class_type}`).join(', ')}`)
    if (!(input in node.inputs))
      throw new Error(`set: node "${id}" (${node.class_type}) has no input "${input}" in this graph. It has: ${Object.keys(node.inputs).join(', ')}. To add an input or a node, send the whole graph (workflows with name gives you this one to start from).`)
    node.inputs[input] = value
  }
  return out
}

export function placeholdersOf(graph: Graph): string[] {
  const out: string[] = []
  for (const n of Object.values(graph))
    for (const v of Object.values(n.inputs)) {
      const m = typeof v === 'string' ? PLACEHOLDER.exec(v) : null
      if (m && !out.includes(m[1])) out.push(m[1])
    }
  return out
}

/**
 * Fills placeholders and image references. upload turns an image id into the name LoadImage accepts.
 * Returns a new graph; the template is not touched.
 */
export async function fill(graph: Graph, values: Record<string, unknown>, upload: (imageId: string) => Promise<string>): Promise<Graph> {
  const missing = placeholdersOf(graph).filter((p) => values[p] === undefined || values[p] === null)
  if (missing.length) throw new Error(`The workflow needs values for: ${missing.join(', ')}`)
  const out: Graph = {}
  for (const [id, n] of Object.entries(graph)) {
    const inputs: Record<string, unknown> = {}
    for (const [key, raw] of Object.entries(n.inputs)) {
      let v = raw
      const m = typeof v === 'string' ? PLACEHOLDER.exec(v) : null
      if (m) v = values[m[1]]
      const ref = typeof v === 'string' ? IMAGE_REF.exec(v) : null
      inputs[key] = ref ? await upload(ref[1]) : v
    }
    out[id] = { class_type: n.class_type, inputs }
  }
  return out
}

// ---------- saved workflows ----------

export interface Workflow {
  name: string
  description: string
  placeholders: string[]
  graph: Graph
  savedAt: string
  session: string
}

const NAME = /^[a-z0-9][a-z0-9-]{1,40}$/
const TEXT_INPUT = /^(text|prompt|caption|negative|positive|clip_l|clip_g|t5xxl|system_prompt|instruction)/i

/**
 * A saved workflow is read by the engineer, so it carries structure and not content: wherever a graph
 * takes prompt text it must have a placeholder, filled in when the workflow is run.
 */
function requireTemplate(graph: Graph, kept?: Map<string, string>): void {
  for (const [id, n] of Object.entries(graph))
    for (const [key, v] of Object.entries(n.inputs)) {
      if (typeof v !== 'string' || !v.trim() || PLACEHOLDER.test(v)) continue
      // a text ComfyUI's own template holds at this input, unchanged: not the owner's (comfy_templates)
      if (kept?.get(`${id}.${key}`) === v) continue
      // (an input that names a model file is not prompt text, whatever it is called: text_encoder, clip_name)
      if (/\.(safetensors|gguf|ckpt|pt|pth|bin)$/i.test(v)) continue
      if (TEXT_INPUT.test(key) || v.length > 160)
        throw new Error(`node "${id}" (${n.class_type}) input "${key}" holds text. In a saved workflow that has to be a placeholder such as "{{prompt}}" or "{{negative}}"; the text is given when the workflow is run.`)
      if (IMAGE_REF.test(v)) throw new Error(`node "${id}" input "${key}" names a file of this session. Use a placeholder such as "{{image}}" and pass "@img-007" as its value when running.`)
    }
}

const fileOf = (name: string): string => join(workflowsDir(), `${name}.json`)

/** kept: texts a graph may hold as they are, by "<id>.<input>": those of a ComfyUI template it was made from. */
export async function saveWorkflow(name: string, description: string, raw: unknown, session: string, kept?: Map<string, string>): Promise<Workflow> {
  if (!NAME.test(name)) throw new Error('name: lowercase letters, digits and dashes, 2-41 characters (e.g. photo-base-txt2img)')
  const desc = description.trim()
  if (!desc || desc.length > 400) throw new Error('description: what the workflow is for and which model family, in at most 400 characters')
  const graph = checkGraph(raw)
  requireTemplate(graph, kept)
  const wf: Workflow = { name, description: desc, placeholders: placeholdersOf(graph), graph, savedAt: new Date().toISOString(), session }
  await mkdir(workflowsDir(), { recursive: true })
  await writeFile(fileOf(name), JSON.stringify(wf, null, 2), 'utf8')
  return wf
}

export async function loadWorkflow(name: string): Promise<Workflow> {
  if (!NAME.test(name)) throw new Error(`No workflow named "${name}"`)
  try {
    return JSON.parse(await readFile(fileOf(name), 'utf8')) as Workflow
  } catch {
    throw new Error(`No workflow named "${name}". Saved: ${(await listWorkflows()).map((w) => w.name).join(', ') || 'none'}`)
  }
}

export async function listWorkflows(): Promise<Omit<Workflow, 'graph'>[]> {
  let names: string[] = []
  try {
    names = (await readdir(workflowsDir())).filter((n) => n.endsWith('.json')).sort()
  } catch {
    return []
  }
  const out: Omit<Workflow, 'graph'>[] = []
  for (const n of names) {
    try {
      const { graph: _graph, ...rest } = JSON.parse(await readFile(join(workflowsDir(), n), 'utf8')) as Workflow
      out.push(rest)
    } catch {
      /* not a workflow file */
    }
  }
  return out
}

export const workflowExists = async (name: string): Promise<boolean> => NAME.test(name) && (await listWorkflows()).some((w) => w.name === name)

/** Of these node classes, the ones this ComfyUI does not have (a custom node that is not installed); undefined when ComfyUI cannot be asked. */
export async function missingNodes(settings: Settings, classes: string[]): Promise<string[] | undefined> {
  const all = await catalog(settings).catch(() => undefined)
  return all ? [...new Set(classes)].filter((c) => !all[c]).sort() : undefined
}
