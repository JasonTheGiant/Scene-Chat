/**
 * Reading what the author of a picture published about how it was made (civitai_image): the
 * fields their tool wrote, and the ComfyUI graph when the picture came out of ComfyUI. Nothing here
 * knows a model: a graph is read by what its nodes are given (files, numbers, texts), whatever the
 * nodes are called.
 */

/**
 * For JSON.parse: a whole number too large for a JavaScript number is kept as its digits, in a
 * string. A seed can be that large, and one that is off in its last digits is another picture.
 */
function exactNumbers(this: unknown, _key: string, value: unknown, context?: { source?: string }): unknown {
  return typeof value === 'number' && !Number.isSafeInteger(value) && context?.source && /^-?\d+$/.test(context.source) ? context.source : value
}
export const parseExact = (json: string): unknown => JSON.parse(json, exactNumbers as (key: string, value: unknown) => unknown)

/**
 * A graph as ComfyUI wrote it can hold NaN and Infinity, which are not JSON. They become null,
 * outside of texts only: a prompt may say "Infinity".
 */
function withoutNotNumbers(json: string): string {
  let out = ''
  let from = 0
  let inText = false
  for (let i = 0; i < json.length; i++) {
    const c = json[i]
    if (inText) {
      if (c === '\\') i++
      else if (c === '"') inText = false
      continue
    }
    if (c === '"') {
      inText = true
      continue
    }
    if (c !== 'N' && c !== 'I' && c !== '-') continue
    const word = ['NaN', '-Infinity', 'Infinity'].find((w) => json.startsWith(w, i))
    if (!word) continue
    out += `${json.slice(from, i)}null`
    i += word.length - 1
    from = i + 1
  }
  return from ? out + json.slice(from) : json
}

/** A published value made short enough to read: long texts cut (and said so), long lists cut, nothing deeper than four levels. */
export function shortened(v: unknown, textMax: number, depth = 0): unknown {
  if (typeof v === 'string') return v.length > textMax ? `${v.slice(0, textMax)}… (cut here: ${v.length} characters in all)` : v
  if (v === null || typeof v !== 'object') return v
  if (depth >= 3) return '…'
  const inner = Math.min(textMax, 300)
  if (Array.isArray(v)) return [...v.slice(0, 30).map((x) => shortened(x, inner, depth + 1)), ...(v.length > 30 ? [`… and ${v.length - 30} more`] : [])]
  const entries = Object.entries(v)
  return Object.fromEntries([...entries.slice(0, 60).map(([k, x]): [string, unknown] => [k.slice(0, 80), shortened(x, inner, depth + 1)]), ...(entries.length > 60 ? [['…', `and ${entries.length - 60} more`] as [string, unknown]] : [])])
}

const isEmpty = (v: unknown): boolean => v === null || v === undefined || v === '' || (typeof v === 'object' && !Object.keys(v as object).length)

/**
 * The fields an author's tool wrote with the picture, whatever they are called (each tool has its
 * own names: "Schedule type", scheduler, "Denoising strength", denoise), without the graph, which
 * is read by itself, and without what is empty.
 */
export function publishedFields(meta: Record<string, unknown>, leaveOut: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(meta)) {
    if (leaveOut.includes(k) || isEmpty(v)) continue
    out[k] = shortened(v, /prompt/i.test(k) ? 2500 : 300)
  }
  return out
}

// ---------- a ComfyUI graph ----------

interface Node {
  class_type: string
  inputs: Record<string, unknown>
  title?: string
}

const isLink = (v: unknown): v is [string | number, number] => Array.isArray(v) && v.length === 2 && (typeof v[0] === 'string' || typeof v[0] === 'number') && typeof v[1] === 'number'
const isScalar = (v: unknown): v is string | number | boolean => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'

/** A value that names a model file. */
const MODEL_FILE = /\.(safetensors|sft|gguf|ckpt|pth?|bin|onnx)$/i
/** An input that is a setting of the sampling, the size or a strength, by its name. */
const SETTING = /steps?$|cfg|guidance|sampler|scheduler|denois|seed|shift|^width$|^height$|length|frames|fps|frame_rate|megapixel|resolution|aspect|dimension|scale|strength|clip_skip|clip_layer/i
const STRENGTH = /strength|weight/i
/** An input that holds a text written for the model. */
const TEXT = /text|prompt|positive|negative|caption|string/i
const TEXT_FROM = 20

const FILES_MOST = 40
const SETTING_NODES_MOST = 30
const VALUES_MOST = 14
const TEXTS_MOST = 8
const TEXT_MOST = 1500
const WORKFLOW_ROOM = 6000

/** The graph as ComfyUI runs it (node id to class and inputs), out of whatever was published under that name. */
function apiGraph(raw: unknown): Record<string, Node> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const nodes: Record<string, Node> = {}
  for (const [id, n] of Object.entries(raw as Record<string, unknown>)) {
    const node = n as { class_type?: unknown; inputs?: unknown; _meta?: { title?: unknown } } | null
    if (!node || typeof node !== 'object' || typeof node.class_type !== 'string') continue
    const inputs = node.inputs && typeof node.inputs === 'object' && !Array.isArray(node.inputs) ? (node.inputs as Record<string, unknown>) : {}
    const title = typeof node._meta?.title === 'string' ? node._meta.title : undefined
    nodes[id] = { class_type: node.class_type, inputs, title }
  }
  return Object.keys(nodes).length ? nodes : undefined
}

/** The numbers beside a file's name that say how strongly it is applied. */
const strengthsOf = (inputs: Record<string, unknown>): Record<string, number> => Object.fromEntries(Object.entries(inputs).filter((e): e is [string, number] => typeof e[1] === 'number' && STRENGTH.test(e[0])))

/** Which nodes a prompt input (positive, negative) is fed from, through any number of nodes in between. */
function feeding(nodes: Record<string, Node>, side: RegExp): Set<string> {
  const seen = new Set<string>()
  let front: string[] = []
  for (const n of Object.values(nodes)) for (const [k, v] of Object.entries(n.inputs)) if (side.test(k) && isLink(v)) front.push(String(v[0]))
  for (let depth = 0; depth < 12 && front.length; depth++) {
    const next: string[] = []
    for (const id of front) {
      if (seen.has(id) || !nodes[id]) continue
      seen.add(id)
      for (const v of Object.values(nodes[id].inputs)) if (isLink(v)) next.push(String(v[0]))
    }
    front = next
  }
  return seen
}

/**
 * What a ComfyUI graph says about how a picture was made: the model files it loads (with the
 * strength of each LoRA that is switched on), the nodes that carry sampling settings with their
 * values, and the texts. comfy: what the author's ComfyUI saved with the picture, as text.
 * prompts: texts that are published already beside the graph, so that they are not given twice.
 */
export function graphDigest(comfy: unknown, prompts: string[] = []): Record<string, unknown> | undefined {
  let parsed: unknown = comfy
  if (typeof comfy === 'string') {
    try {
      parsed = parseExact(withoutNotNumbers(comfy))
    } catch (e) {
      return { unreadable: `The picture came with a ComfyUI graph of ${comfy.length} characters that could not be read: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}` }
    }
  }
  if (!parsed || typeof parsed !== 'object') return undefined
  const both = parsed as { prompt?: unknown; workflow?: unknown }
  const nodes = apiGraph(both.prompt) ?? apiGraph(parsed)
  if (!nodes) return editorDigest(both.workflow ?? parsed)

  const files: Record<string, unknown>[] = []
  const settings: Record<string, unknown>[] = []
  const texts: Record<string, unknown>[] = []
  const shown = new Set<string>()
  const positive = feeding(nodes, /positive/i)
  const negative = feeding(nodes, /negative/i)
  const label = (id: string): Record<string, unknown> => ({ node: id, class: nodes[id].class_type, ...(nodes[id].title && nodes[id].title !== nodes[id].class_type ? { title: nodes[id].title!.slice(0, 60) } : {}) })

  for (const [id, n] of Object.entries(nodes)) {
    const before = files.length
    // a file named on the node itself, or in one entry of a list the node holds (a loader of many LoRAs, each with a switch)
    for (const [k, v] of Object.entries(n.inputs)) {
      if (typeof v === 'string' && MODEL_FILE.test(v)) files.push({ ...label(id), input: k, file: v, ...strengthsOf(n.inputs) })
      else if (v && typeof v === 'object' && !isLink(v)) {
        for (const [at, entry] of Array.isArray(v) ? v.map((x, i): [string, unknown] => [`${k}[${i}]`, x]) : ([[k, v]] as [string, unknown][])) {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
          const e = entry as Record<string, unknown>
          if (e.on === false || e.enabled === false) continue
          for (const [field, name] of Object.entries(e)) if (typeof name === 'string' && MODEL_FILE.test(name)) files.push({ ...label(id), input: `${at}.${field}`, file: name, ...strengthsOf(e) })
        }
      }
    }
    const hasFiles = files.length > before

    for (const [k, v] of Object.entries(n.inputs)) {
      if (typeof v !== 'string' || v.trim().length < TEXT_FROM || !TEXT.test(k) || MODEL_FILE.test(v)) continue
      const side = positive.has(id) === negative.has(id) ? undefined : positive.has(id) ? 'positive' : 'negative'
      const start = v.trim().slice(0, 200)
      const given = prompts.some((p) => p.includes(start))
      texts.push({ ...label(id), input: k, ...(side ? { feeds: side } : {}), ...(given ? { text: `as published above (it starts "${v.trim().slice(0, 40)}…")` } : { text: shortened(v, TEXT_MOST) }) })
      shown.add(id)
    }

    const keys = Object.keys(n.inputs).filter((k) => SETTING.test(k) && (isScalar(n.inputs[k]) || isLink(n.inputs[k])))
    // a loader whose only settings are the strengths of its files is listed with the files
    if (keys.length && !(hasFiles && keys.every((k) => STRENGTH.test(k)))) {
      const values: Record<string, unknown> = {}
      const rest = Object.keys(n.inputs).filter((k) => !keys.includes(k) && isScalar(n.inputs[k]) && !(typeof n.inputs[k] === 'string' && ((n.inputs[k] as string).length > 120 || MODEL_FILE.test(n.inputs[k] as string))))
      for (const k of [...keys, ...rest].slice(0, VALUES_MOST)) {
        const v = n.inputs[k]
        if (!isLink(v)) {
          values[k] = typeof v === 'string' ? shortened(v, 120) : v
          continue
        }
        // a setting that comes from another node: that node, and the values set on it
        const from = nodes[String(v[0])]
        const set = from ? Object.entries(from.inputs).filter(([, x]) => isScalar(x) && !(typeof x === 'string' && x.length > 80)) : []
        values[k] = from ? { from: `node ${String(v[0])}, ${from.class_type}`, ...(set.length && set.length <= 4 ? Object.fromEntries(set) : {}) } : { from: `node ${String(v[0])}, which is not in the graph` }
      }
      const more = keys.length + rest.length - VALUES_MOST
      settings.push({ ...label(id), values, ...(more > 0 ? { more: `${more} more values on this node are not shown` } : {}) })
      shown.add(id)
    }
    if (hasFiles) shown.add(id)
  }

  const others = new Map<string, number>()
  for (const [id, n] of Object.entries(nodes)) if (!shown.has(id)) others.set(n.class_type, (others.get(n.class_type) ?? 0) + 1)
  return {
    nodes: Object.keys(nodes).length,
    files: files.slice(0, FILES_MOST),
    ...(files.length > FILES_MOST ? { filesNotShown: files.length - FILES_MOST } : {}),
    settings: settings.slice(0, SETTING_NODES_MOST),
    ...(settings.length > SETTING_NODES_MOST ? { settingNodesNotShown: settings.length - SETTING_NODES_MOST } : {}),
    texts: texts.slice(0, TEXTS_MOST),
    ...(texts.length > TEXTS_MOST ? { textsNotShown: texts.length - TEXTS_MOST } : {}),
    otherNodes: [...others].slice(0, 50).map(([name, count]) => (count > 1 ? `${name} x${count}` : name)).join(', ') || undefined,
    readAs:
      'This is the graph as the author\'s ComfyUI saved it: every node that was not muted, so branches behind a switch that was off are in it too. files lists the model files it loads (a LoRA that is switched off in its loader is left out). settings lists the nodes that carry sampling settings, sizes or strengths; a value given as { from } comes from another node. Follow from to see which sampler a value belongs to when there are several.'
  }
}

/** A graph published only in the editor's form: the nodes with the values of their widgets, in each node's own order and without names. */
function editorDigest(raw: unknown): Record<string, unknown> | undefined {
  const list = (raw as { nodes?: unknown } | null)?.nodes
  if (!Array.isArray(list)) return undefined
  const nodes: Record<string, unknown>[] = []
  let size = 0
  let left = 0
  for (const n of list as { id?: unknown; type?: unknown; title?: unknown; mode?: unknown; widgets_values?: unknown }[]) {
    // 2: muted, 4: bypassed
    if (!n || typeof n !== 'object' || typeof n.type !== 'string' || n.mode === 2 || n.mode === 4 || isEmpty(n.widgets_values)) continue
    const entry = { node: String(n.id ?? ''), class: n.type, ...(typeof n.title === 'string' && n.title !== n.type ? { title: n.title.slice(0, 60) } : {}), values: shortened(n.widgets_values, 600) }
    const length = JSON.stringify(entry).length
    if (size + length > WORKFLOW_ROOM) {
      left++
      continue
    }
    size += length
    nodes.push(entry)
  }
  if (!nodes.length) return undefined
  return {
    nodes: list.length,
    editorNodes: nodes,
    ...(left ? { nodesNotShown: left } : {}),
    readAs: 'Only the editor\'s form of the graph was published: each node with the values of its widgets, in the order the node shows them and without their names. comfy_nodes says what the widgets of a node class are.'
  }
}
