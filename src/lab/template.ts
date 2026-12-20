import type { Settings } from '../shared/types'
import { ensureRunning } from '../server/comfy'
import { catalog, type Graph, type NodeDef } from './graph'

/**
 * ComfyUI's own templates, for the lab: the workflows ComfyUI ships for each model family (Image,
 * Video, ...), each made by the people who brought the model to ComfyUI, with the model files it needs
 * and where to download them. A lab model writes a 20-node graph through tool calls badly (2026-12-19:
 * a session asked to set up pictures from nothing read the app's code for 40 steps and never got to a
 * graph); it does well with a graph that works and a few inputs to change. So the lab starts from a
 * template: comfy_templates lists them, and with a name turns one into the API format run_graph and
 * save_workflow take.
 *
 * A template is in the format ComfyUI's editor saves (nodes with widget values in a list, links in a
 * list of their own, groups of nodes folded into subgraphs). The API format is what the editor makes of
 * it when it queues it ("graphToPrompt"); this does the same here, from the node catalogue
 * (object_info), so that no browser is needed: subgraphs are unfolded, links through reroutes,
 * bypassed nodes and the inputs of a subgraph are followed to the node that gives them, notes and
 * primitive nodes are left out, and each node's widget values are given the names of its inputs.
 */

// ---------- the editor's format ----------

interface UiLink {
  id: number
  origin_id: number | string
  origin_slot: number
  target_id: number | string
  target_slot: number
  type?: string
}
interface UiInput {
  name: string
  type?: string
  link?: number | null
  widget?: { name: string }
}
interface UiOutput {
  name?: string
  type?: string
  links?: number[] | null
}
interface UiNode {
  id: number | string
  type: string
  mode?: number
  inputs?: UiInput[]
  outputs?: UiOutput[]
  widgets_values?: unknown[] | Record<string, unknown>
  properties?: Record<string, unknown>
  title?: string
}
interface UiSlot {
  name: string
  type?: string
  linkIds?: number[]
}
interface UiGraph {
  nodes?: UiNode[]
  links?: (unknown[] | UiLink)[]
  definitions?: { subgraphs?: UiSubgraph[] }
}
interface UiSubgraph extends UiGraph {
  id: string
  name?: string
  inputs?: UiSlot[]
  outputs?: UiSlot[]
}

/** The ids the editor gives the two ends of a subgraph: its inputs come from -10, its outputs go to -20. */
const SUB_IN = '-10'
const SUB_OUT = '-20'
/** A node that is left out of the run (muted) or passed through (bypassed). */
const MUTED = 2
const BYPASSED = 4
/** Nodes of the editor alone: they never reach ComfyUI. */
const EDITOR_ONLY = new Set(['Note', 'MarkdownNote', 'Reroute', 'PrimitiveNode', 'GetNode', 'SetNode', 'Label (rgthree)', 'Fast Groups Bypasser (rgthree)', 'Fast Groups Muter (rgthree)', 'Bookmark (rgthree)'])
const WIDGET_TYPES = new Set(['INT', 'FLOAT', 'STRING', 'BOOLEAN', 'COMBO'])
const CONTROL = new Set(['fixed', 'increment', 'decrement', 'randomize'])
const UPLOAD = /^(image|video|audio|file|upload)$/

/** The types some node puts out: an input of any other type is a widget the editor draws, not a socket. */
const produced = new WeakMap<object, Set<string>>()
function producedTypes(nodes: Record<string, NodeDef>): Set<string> {
  let s = produced.get(nodes)
  if (!s) {
    s = new Set(Object.values(nodes).flatMap((d) => (d.output ?? []).flatMap((t) => String(t).split(',').map((x) => x.trim()))))
    produced.set(nodes, s)
  }
  return s
}

const linkOf = (l: unknown[] | UiLink): UiLink =>
  Array.isArray(l) ? { id: Number(l[0]), origin_id: l[1] as number, origin_slot: Number(l[2]), target_id: l[3] as number, target_slot: Number(l[4]), type: l[5] as string | undefined } : l

interface Ctx {
  /** Prefixed to the ids of this graph's nodes: "" at the top, "18:" inside node 18, "18:4:" a level deeper (the editor's own ids). */
  prefix: string
  nodes: Map<string, UiNode>
  links: Map<number, UiLink>
  /** The subgraph node this graph is the inside of. */
  parent?: { ctx: Ctx; node: UiNode; sub: UiSubgraph; values: Map<string, unknown> }
}

/** What feeds an input: an output of a node of the run, a value (a primitive node, a value of a subgraph), or nothing. */
type Source = { link: [string, number] } | { value: unknown } | undefined

const isWidgetType = (t: unknown): boolean => typeof t === 'string' && t.split(',').every((x) => WIDGET_TYPES.has(x.trim()))

export interface Converted {
  /** The graph in API format, with the editor's ids ("18:7" for node 7 inside node 18). */
  graph: Graph
  /** What did not convert cleanly, in words. */
  warnings: string[]
  /** Node classes this ComfyUI does not have (a custom node pack it lacks). */
  missing: string[]
  /** The model files the template's nodes say they need. */
  models: { name: string; url?: string; directory?: string }[]
  /** The template's notes (Note, MarkdownNote), in order. */
  notes: string[]
}

/** A workflow in the editor's format, in API format: what the editor queues when Run is pressed. */
export function uiToApi(wf: UiGraph, nodes: Record<string, NodeDef>): Converted {
  const subs = new Map<string, UiSubgraph>()
  const collect = (g: UiGraph): void => {
    for (const s of g.definitions?.subgraphs ?? []) {
      subs.set(s.id, s)
      collect(s)
    }
  }
  collect(wf)
  const graph: Graph = {}
  const warnings: string[] = []
  const missing = new Set<string>()
  const models: Converted['models'] = []
  const notes: string[] = []

  const ctxOf = (g: UiGraph, prefix: string, parent?: Ctx['parent']): Ctx => ({
    prefix,
    nodes: new Map((g.nodes ?? []).map((n) => [String(n.id), n])),
    links: new Map((g.links ?? []).map((l) => linkOf(l)).map((l) => [l.id, l])),
    parent
  })
  const enter = (ctx: Ctx, node: UiNode): Ctx => {
    const sub = subs.get(node.type)!
    // the values a subgraph node holds for the inputs of its subgraph that are widgets, in their order (older
    // saves); a newer one holds none and shows the inner nodes' own widgets (proxyWidgets), which then stand
    const values = new Map<string, unknown>()
    const wv = node.widgets_values
    if (Array.isArray(wv) && wv.length) {
      // an input of the subgraph is one of these when what it feeds inside is a widget (a text that feeds an
      // input only a link can fill is not)
      const fedWidget = (k: number): boolean =>
        (sub.links ?? []).map(linkOf).some((l) => String(l.origin_id) === SUB_IN && l.origin_slot === k && !!(sub.nodes ?? []).find((x) => String(x.id) === String(l.target_id))?.inputs?.[l.target_slot]?.widget)
      const named = (sub.inputs ?? []).filter((inp, k) => isWidgetType(inp.type) || fedWidget(k)).filter((inp) => fedWidget((sub.inputs ?? []).indexOf(inp)))
      named.forEach((i, k) => {
        if (k < wv.length && wv[k] !== null && wv[k] !== undefined) values.set(i.name, wv[k])
      })
    } else if (wv && !Array.isArray(wv)) for (const [k, v] of Object.entries(wv)) values.set(k, v)
    return ctxOf(sub, `${ctx.prefix}${node.id}:`, { ctx, node, sub, values })
  }

  const fromLink = (ctx: Ctx, linkId: number | null | undefined, depth: number): Source => {
    if (linkId === null || linkId === undefined) return undefined
    const l = ctx.links.get(linkId)
    return l ? fromOutput(ctx, String(l.origin_id), l.origin_slot, depth + 1) : undefined
  }

  const fromOutput = (ctx: Ctx, id: string, slot: number, depth: number): Source => {
    if (depth > 200) return undefined
    if (id === SUB_IN) {
      const p = ctx.parent
      const name = p?.sub.inputs?.[slot]?.name
      if (!p || !name) return undefined
      const outer = p.node.inputs?.find((i) => i.name === name)
      const linked = fromLink(p.ctx, outer?.link, depth)
      if (linked) return linked
      return p.values.has(name) ? { value: p.values.get(name) } : undefined
    }
    const n = ctx.nodes.get(id)
    if (!n || n.mode === MUTED) return undefined
    if (n.mode === BYPASSED) {
      // a bypassed node hands on what it was given: the input of the output's type, the one in the same place first
      const type = n.outputs?.[slot]?.type
      const fits = (i: UiInput | undefined): boolean =>
        !!i && i.link !== null && i.link !== undefined && (!type || type === '*' || (i.type ?? '').split(',').some((t) => t.trim() === type || t.trim() === '*'))
      const same = n.inputs?.[slot]
      const input = fits(same) ? same : n.inputs?.find(fits)
      return input ? fromLink(ctx, input.link, depth) : undefined
    }
    if (n.type === 'Reroute') return fromLink(ctx, n.inputs?.[0]?.link, depth)
    if (n.type === 'PrimitiveNode') return { value: Array.isArray(n.widgets_values) ? n.widgets_values[0] : undefined }
    if (n.type === 'GetNode') {
      const name = Array.isArray(n.widgets_values) ? n.widgets_values[0] : undefined
      for (let c: Ctx | undefined = ctx; c; c = c.parent?.ctx) {
        const set = [...c.nodes.values()].find((x) => x.type === 'SetNode' && Array.isArray(x.widgets_values) && x.widgets_values[0] === name)
        if (set) return fromLink(c, set.inputs?.[0]?.link, depth)
      }
      return undefined
    }
    if (subs.has(n.type)) {
      const inner = enter(ctx, n)
      const l = [...inner.links.values()].find((x) => String(x.target_id) === SUB_OUT && x.target_slot === slot)
      return l ? fromOutput(inner, String(l.origin_id), l.origin_slot, depth + 1) : undefined
    }
    return { link: [ctx.prefix + id, slot] }
  }

  /** A node's widget values by input name, in the order the catalogue gives its inputs. */
  const widgetValues = (def: NodeDef, n: UiNode, where: string): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    const req = (def.input?.required ?? {}) as Record<string, unknown>
    const opt = (def.input?.optional ?? {}) as Record<string, unknown>
    const order = [...(def.input_order?.required ?? Object.keys(req)), ...(def.input_order?.optional ?? Object.keys(opt))]
    const wv = n.widgets_values
    if (wv && !Array.isArray(wv)) {
      // a node that saves its values by name
      for (const [k, v] of Object.entries(wv)) if (k in req || k in opt || k.includes('.')) out[k] = v
      return out
    }
    const arr = wv ?? []
    let i = 0
    // a value the template was saved without (an input the node gained since) is the input's default, as in the editor
    const fallback = (type: unknown, o: Record<string, unknown>): unknown =>
      o.default !== undefined ? o.default : Array.isArray(type) ? type[0] : Array.isArray(o.options) ? (o.options as unknown[])[0] : undefined
    const take = (name: string, spec: unknown): void => {
      if (!Array.isArray(spec)) return
      const [type, extra] = spec as [unknown, Record<string, unknown> | undefined]
      const o = extra ?? {}
      if (o.forceInput) return
      if (Array.isArray(type) || isWidgetType(type)) {
        // a list as a value would read as a link: the editor wraps it the same way
        const v = i < arr.length ? arr[i] : fallback(type, o)
        if (v !== undefined) out[name] = Array.isArray(v) ? { __value__: v } : v
        i++
        if ((o.control_after_generate || (type === 'INT' && /(^|_)seed$/.test(name))) && typeof arr[i] === 'string' && CONTROL.has(arr[i] as string)) i++
        if (Object.keys(o).some((k) => /_upload$/.test(k) && o[k]) && typeof arr[i] === 'string' && UPLOAD.test(arr[i] as string)) i++
        return
      }
      if (type === 'COMFY_DYNAMICCOMBO_V3') {
        const key = i < arr.length ? arr[i] : (o.default ?? (o.options as { key: string }[] | undefined)?.[0]?.key)
        i++
        out[name] = key
        const choice = (o.options as { key: string; inputs?: { required?: Record<string, unknown>; optional?: Record<string, unknown> } }[] | undefined)?.find((c) => c.key === key)
        for (const [k, v] of Object.entries({ ...choice?.inputs?.required, ...choice?.inputs?.optional })) take(`${name}.${k}`, v)
        return
      }
      // a widget the editor draws for itself (a curve, a colour, a comparison view): a type no node puts out
      if (typeof type === 'string' && type !== '*' && !type.startsWith('COMFY_') && (o.socketless || !type.split(',').some((t) => producedTypes(nodes).has(t.trim())))) {
        if (i >= arr.length) {
          // one ComfyUI asks for, which the template was saved without
          if (name in req) out[name] = {}
          return
        }
        const v = arr[i++]
        out[name] = v === null || v === undefined ? {} : Array.isArray(v) ? { __value__: v } : v
      }
      // anything else only another node can fill (MODEL, IMAGE, a list that grows): no widget value
    }
    for (const name of order) take(name, req[name] ?? opt[name])
    if (!def.output_node && i < arr.length && arr.slice(i).some((v) => v !== null && v !== undefined))
      warnings.push(`${where}: ${arr.length - i} widget value${arr.length - i === 1 ? '' : 's'} left over after its inputs were given theirs: check its values against comfy_nodes`)
    return out
  }

  const walk = (ctx: Ctx): void => {
    for (const [id, n] of ctx.nodes) {
      for (const m of (n.properties?.models as { name?: string; url?: string; directory?: string }[] | undefined) ?? [])
        if (m?.name && !models.some((x) => x.name === m.name)) models.push({ name: m.name, url: m.url, directory: m.directory })
      if (n.type === 'Note' || n.type === 'MarkdownNote') {
        const t = Array.isArray(n.widgets_values) ? n.widgets_values[0] : undefined
        if (typeof t === 'string' && t.trim()) notes.push(t.trim())
        continue
      }
      if (n.mode === MUTED || n.mode === BYPASSED || EDITOR_ONLY.has(n.type)) continue
      if (subs.has(n.type)) {
        walk(enter(ctx, n))
        continue
      }
      const key = ctx.prefix + id
      const def = nodes[n.type]
      if (!def) missing.add(n.type)
      const inputs: Record<string, unknown> = def ? widgetValues(def, n, `node ${key} (${n.type})`) : {}
      for (const input of n.inputs ?? []) {
        if (input.link === null || input.link === undefined) continue
        const name = input.widget?.name ?? input.name
        const src = fromLink(ctx, input.link, 0)
        if (src && 'link' in src) inputs[name] = src.link
        else if (src && src.value !== undefined && src.value !== null) inputs[name] = src.value
        else if (!input.widget) delete inputs[name]
      }
      for (const [k, v] of Object.entries(inputs)) if (v === undefined || v === null) delete inputs[k]
      graph[key] = { class_type: n.type, inputs }
    }
  }
  walk(ctxOf(wf, ''))
  // a link to a node that is not in the graph: drop it
  for (const n of Object.values(graph))
    for (const [k, v] of Object.entries(n.inputs)) if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && !(v[0] in graph)) delete n.inputs[k]
  return { graph, warnings, missing: [...missing], models, notes }
}

/**
 * The editor's ids as plain numbers: "18:7" (node 7 inside node 18) is 18007. A lab model writes an id
 * with a colon back with a space in it, or as a number, and a set or a link then misses it.
 */
export function plainIds(graph: Graph): Graph {
  const ids = Object.keys(graph)
  const top = new Set(ids.filter((id) => !id.includes(':')))
  const map = new Map<string, string>()
  let next = Math.max(0, ...ids.flatMap((id) => id.split(':').map(Number)).filter(Number.isFinite)) + 1
  const used = new Set(top)
  for (const id of ids) {
    if (!id.includes(':')) {
      map.set(id, id)
      continue
    }
    const parts = id.split(':').map(Number)
    let plain = parts.every((p) => Number.isInteger(p) && p >= 0 && p < 1000) ? String(parts.reduce((a, p) => a * 1000 + p)) : ''
    if (!plain || used.has(plain)) {
      while (used.has(String(next))) next++
      plain = String(next++)
    }
    used.add(plain)
    map.set(id, plain)
  }
  const out: Graph = {}
  for (const [id, n] of Object.entries(graph))
    out[map.get(id)!] = {
      class_type: n.class_type,
      inputs: Object.fromEntries(Object.entries(n.inputs).map(([k, v]) => [k, Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && map.has(v[0]) ? [map.get(v[0]), v[1]] : v]))
    }
  return out
}

// ---------- which inputs the app would fill ----------

const isLink = (v: unknown): v is [string, number] => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'number'
const MODEL_FILE = /\.(safetensors|sft|gguf|ckpt|pt|pth|bin)$/i
/** A text written to a language model rather than a picture model: the instructions of a prompt enhancer. */
const INSTRUCTION = /^\s*(you are|your (job|task|role)|#|system:)/i
/** Inputs that hand a language model its instructions: the texts behind them are not the picture's prompt. */
const INSTRUCTION_INPUT = /system/i
const LANGUAGE_MODEL = /^TextGenerate/
/** Inputs that take a video's frame count, and its frame rate. */
const FRAME_COUNT = /^(length|frames_number|num_frames|frame_count|video_length)$/
const FRAME_RATE = /^(fps|frame_rate)$/

/**
 * Where a video graph's sound comes from: made by the model with the pictures (own: an audio decoder
 * upstream of the video's sound), a recording it is given (given: a LoadAudio upstream, which the app's
 * {{speech}} can be), or none.
 */
export function soundOf(graph: Graph): 'own' | 'given' | 'none' {
  const audio = Object.values(graph).filter((n) => /^(CreateVideo|SaveVideo|VHS_VideoCombine)/.test(n.class_type) && isLink(n.inputs.audio))
  if (!audio.length) return 'none'
  const from = audio.flatMap((n) => upstream(graph, n.inputs.audio))
  return from.some((u) => /^LoadAudio/.test(graph[u].class_type)) ? 'given' : 'own'
}

/** The nodes upstream of a link, nearest first, not through the inputs that skip says. */
function upstream(graph: Graph, start: unknown, skip?: RegExp): string[] {
  if (!isLink(start)) return []
  const out: string[] = []
  const queue = [start[0]]
  while (queue.length) {
    const id = queue.shift()!
    if (out.includes(id) || !graph[id]) continue
    out.push(id)
    for (const [k, v] of Object.entries(graph[id].inputs)) if (isLink(v) && !skip?.test(k)) queue.push(v[0])
  }
  return out
}

/** The texts written into the graph upstream of a link, as "<id>.<input>", with their text. */
function textsUpstream(graph: Graph, start: unknown): { at: string; text: string }[] {
  return upstream(graph, start, INSTRUCTION_INPUT).flatMap((id) =>
    Object.entries(graph[id].inputs)
      .filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].trim().length > 0 && !MODEL_FILE.test(e[1]) && !INSTRUCTION_INPUT.test(e[0]))
      .filter(([k]) => /^(text|prompt|value|string|string_[ab]|text_[gl]|t5xxl|clip_l|positive|negative|caption|instruction|on_true|on_false)$/.test(k))
      .map(([k, v]) => ({ at: `${id}.${k}`, text: v }))
  )
}

/** The most likely prompt of a set of texts: every copy of the longest one that is not an instruction to a language model. */
function promptOf(texts: { at: string; text: string }[]): string[] {
  const plain = texts.filter((t) => !INSTRUCTION.test(t.text))
  const longest = plain.reduce((m, t) => Math.max(m, t.text.length), 0)
  return longest ? plain.filter((t) => t.text.length === longest).map((t) => t.at) : []
}

export interface PlaceholderPlan {
  /** For save_workflow (and comfy_templates save_as): "<node id>.<input>": placeholder or value. */
  set: Record<string, unknown>
  /** What the set does not settle, in words. */
  notes: string[]
  /** The other texts the prompt passes, with their start: what the lab may want to look at. */
  otherTexts: { at: string; starts: string; length: number }[]
}

/**
 * The placeholders a picture workflow made of this graph would most likely take, as a set for
 * save_workflow: the caption where the text reaching the sampler's positive input is written (each
 * copy of it), the negative where its negative's is, every seed, and the size of the empty latent. A
 * switch that sends the caption through a language model first (a prompt enhancer) is turned to the
 * way around it: the app's caption is already a whole prompt, and the enhancer is a second large model
 * to load for every picture. Steps, guidance, the sampler and the model files stay as the template has
 * them: they are tuned for its model.
 */
export function placeholderPlan(graph: Graph, kind = 'image'): PlaceholderPlan {
  const set: Record<string, unknown> = {}
  const notes: string[] = []
  const samplers = Object.values(graph).filter((n) => isLink(n.inputs.positive) || isLink(n.inputs.conditioning) || isLink(n.inputs.guider))
  const positive = samplers.flatMap((n) => textsUpstream(graph, n.inputs.positive ?? n.inputs.conditioning ?? n.inputs.guider))
  const prompt = promptOf(positive)
  for (const at of prompt) set[at] = '{{prompt}}'
  const negative = promptOf(samplers.flatMap((n) => textsUpstream(graph, n.inputs.negative)).filter((t) => !prompt.includes(t.at) && !positive.some((p) => p.at === t.at)))
  for (const at of negative) set[at] = '{{negative}}'
  if (!prompt.length) notes.push('No text of its own reaches the sampler: find the node that encodes the prompt (comfy_nodes) and set its text to "{{prompt}}".')
  // prompt enhancers: switch around them
  for (const [id, n] of Object.entries(graph)) {
    if (!/Switch/.test(n.class_type) || !('on_true' in n.inputs) || !('on_false' in n.inputs)) continue
    const llm = (v: unknown): boolean => upstream(graph, v).some((u) => LANGUAGE_MODEL.test(graph[u].class_type))
    const onTrue = llm(n.inputs.on_true)
    if (onTrue === llm(n.inputs.on_false)) continue
    const want = !onTrue
    const sw = n.inputs.switch
    if (typeof sw === 'boolean') {
      if (sw !== want) set[`${id}.switch`] = want
    } else if (isLink(sw) && graph[sw[0]] && typeof graph[sw[0]].inputs.value === 'boolean') {
      if (graph[sw[0]].inputs.value !== want) set[`${sw[0]}.value`] = want
    } else continue
    notes.push(`Node ${id} (${n.class_type}) sends the prompt through a language model (a prompt enhancer) when it is ${!want}: the set turns it to ${want}, around it. Turn it back only to try the enhancer: it is a second large model loaded every time the workflow runs.`)
  }
  if (samplers.some((n) => upstream(graph, n.inputs.positive ?? n.inputs.conditioning ?? n.inputs.guider).some((u) => LANGUAGE_MODEL.test(graph[u].class_type))) && !notes.some((x) => x.includes('enhancer')))
    notes.push('The prompt passes through a language model on its way to the sampler (a TextGenerate node): it rewrites the caption the app wrote. Look at whether a node can route around it.')
  for (const [id, n] of Object.entries(graph)) {
    for (const k of ['seed', 'noise_seed']) {
      const v = n.inputs[k]
      if (typeof v === 'number') set[`${id}.${k}`] = '{{seed}}'
      // a seed given by a primitive node
      else if (isLink(v) && graph[v[0]] && typeof graph[v[0]].inputs.value === 'number' && !/sampling_mode/.test(k)) set[`${v[0]}.value`] = '{{seed}}'
    }
    // the size: an empty latent's, and in a video graph the node that makes the video at a size of its own
    const sized = kind === 'video' ? /latent|video|i2v/i.test(n.class_type) && !/^Primitive/.test(n.class_type) : /latent/i.test(n.class_type) && /empty/i.test(n.class_type)
    if (sized && 'width' in n.inputs && 'height' in n.inputs) {
      set[`${id}.width`] = '{{width}}'
      set[`${id}.height`] = '{{height}}'
    }
  }
  // a template that loads a picture: the picture is the reference the app builds on
  const loads = Object.entries(graph).filter(([, n]) => /^LoadImage/.test(n.class_type) && typeof n.inputs.image === 'string')
  if (loads.length && kind === 'video') {
    set[`${loads[0][0]}.image`] = '{{image}}'
    notes.push(`The video starts from the picture of node ${loads[0][0]} ({{image}}).`)
    // the length: the frame count straight into the nodes that take it, as the app works it out (seconds x fps, plus one)
    const lengths = Object.entries(graph).flatMap(([id, n]) =>
      /latent|video|i2v|audio/i.test(n.class_type) && !/^Primitive/.test(n.class_type) ? Object.keys(n.inputs).filter((k) => FRAME_COUNT.test(k)).map((k) => `${id}.${k}`) : []
    )
    for (const at of lengths) set[at] = '{{frames}}'
    // the rate: the number every frame-rate input is given, where it is written into the graph
    const rates = new Set<string>()
    for (const [id, n] of Object.entries(graph))
      for (const [k, v] of Object.entries(n.inputs)) {
        if (!FRAME_RATE.test(k)) continue
        if (typeof v === 'number') rates.add(`${id}.${k}`)
        else if (isLink(v)) {
          const src = upstream(graph, v).find((u) => typeof graph[u].inputs.value === 'number' && /^Primitive/.test(graph[u].class_type))
          if (src) rates.add(`${src}.value`)
        }
      }
    for (const at of rates) set[at] = '{{fps}}'
    notes.push(
      lengths.length
        ? `The length: {{frames}} on ${lengths.join(', ')}, {{fps}} on ${[...rates].join(', ') || 'nothing (no frame rate was found written into the graph: look for it)'}. The app works the frame count out from the profile's seconds and fps (set_video), so give the profile the frame rate the template has${rates.size ? ` (${[...rates].map((r) => graph[r.split('.')[0]].inputs[r.split('.').slice(1).join('.')]).join(', ')})` : ''} and the seconds its model was trained for.`
        : 'No input that takes the frame count was found: find where the template sets the length and put {{frames}} there (save_workflow with from and set), or the profile\'s seconds will not reach the video.'
    )
  } else if (loads.length) {
    set[`${loads[0][0]}.image`] = '{{reference}}'
    notes.push(
      `It loads a picture (node ${loads.map(([id]) => id).join(', ')}): with "{{reference}}" there it is a reference workflow (set_app_settings referenceWorkflow), for pictures built on a character's reference picture, and not one for pictures from their caption alone.${loads.length > 1 ? ' A second LoadImage can take "{{reference2}}" only where it feeds an optional input; otherwise give it a fixed picture or leave it as it is.' : ''}`
    )
  }
  if (kind === 'image' && !Object.values(set).includes('{{width}}')) notes.push('No empty latent with a width and height was found: the size the app asks for will not reach this graph unless {{width}} and {{height}} are set where the size is made.')
  const otherTexts = positive
    .filter((t) => !(t.at in set))
    .filter((t, i, all) => all.findIndex((x) => x.at === t.at) === i)
    .map((t) => ({ at: t.at, starts: t.text.slice(0, 60), length: t.text.length }))
  return { set, notes, otherTexts }
}

// ---------- saving ----------

/** Output nodes that only show something in ComfyUI's window: the app takes nothing from them. */
const DISPLAY_ONLY = /^(PreviewAny|ImageCompare|MaskPreview|PreviewText|ShowText|Display)/

/** Which way a switch goes, when the graph says so plainly (a value, or a primitive node's value). */
function switchValue(graph: Graph, v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v
  if (isLink(v) && graph[v[0]] && typeof graph[v[0]].inputs.value === 'boolean') return graph[v[0]].inputs.value as boolean
  return undefined
}

/**
 * The graph with only what its outputs need: display-only outputs (a text preview, a comparison view)
 * left out, and the way a switch does not go (its other side is never run: a switch is lazy). What a
 * template carries for its demonstrations (a prompt enhancer's long instructions, a comparison) then
 * does not go into the saved workflow.
 */
export function prunedForSaving(graph: Graph, nodes: Record<string, NodeDef>): { graph: Graph; removed: string[] } {
  const outputs = Object.entries(graph).filter(([, n]) => (nodes[n.class_type]?.output_node || /^(Save|Preview)/.test(n.class_type)) && !DISPLAY_ONLY.test(n.class_type))
  if (!outputs.length) return { graph, removed: [] }
  const keep = new Set<string>()
  const dropInput = new Map<string, Set<string>>()
  const queue = outputs.map(([id]) => id)
  while (queue.length) {
    const id = queue.shift()!
    if (keep.has(id) || !graph[id]) continue
    keep.add(id)
    const n = graph[id]
    const way = /Switch/.test(n.class_type) ? switchValue(graph, n.inputs.switch) : undefined
    for (const [k, v] of Object.entries(n.inputs)) {
      if (!isLink(v)) continue
      if (way !== undefined && ((way && k === 'on_false') || (!way && k === 'on_true'))) {
        if (!dropInput.has(id)) dropInput.set(id, new Set())
        dropInput.get(id)!.add(k)
        continue
      }
      queue.push(v[0])
    }
  }
  const out: Graph = {}
  for (const [id, n] of Object.entries(graph)) {
    if (!keep.has(id)) continue
    out[id] = { class_type: n.class_type, inputs: Object.fromEntries(Object.entries(n.inputs).filter(([k, v]) => !dropInput.get(id)?.has(k) && !(isLink(v) && !keep.has(v[0])))) }
  }
  return { graph: out, removed: Object.keys(graph).filter((id) => !keep.has(id)) }
}

/** A model file's address on Hugging Face as download_start takes it, when it is one. */
export function hfFile(url: string | undefined): { repo: string; path: string } | undefined {
  const m = url ? /^https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/resolve\/[^/]+\/([^?#]+)/.exec(url) : null
  return m ? { repo: m[1], path: decodeURIComponent(m[2]) } : undefined
}

// ---------- ComfyUI's list of templates ----------

interface TemplateEntry {
  name: string
  title?: string
  description?: string
  tags?: string[]
  models?: string[]
  date?: string
  size?: number
  openSource?: boolean
  usage?: number
  isApp?: boolean
  minComfyUIVersion?: string
  io?: { inputs?: { nodeType?: string; mediaType?: string }[] }
}
interface Category {
  title?: string
  type?: string
  templates?: TemplateEntry[]
}

const base = (settings: Settings): string => settings.comfy.url.replace(/\/+$/, '')
let indexCache: { at: number; url: string; list: (TemplateEntry & { category: string; kind: string })[] } | undefined

async function index(settings: Settings): Promise<(TemplateEntry & { category: string; kind: string })[]> {
  const url = base(settings)
  if (indexCache && indexCache.url === url && Date.now() - indexCache.at < 10 * 60_000) return indexCache.list
  await ensureRunning(settings)
  const res = await fetch(`${url}/templates/index.json`, { signal: AbortSignal.timeout(20_000) }).catch(() => {
    throw new Error(`ComfyUI is not reachable at ${url}. The owner has to start Comfy Desktop.`)
  })
  if (!res.ok) throw new Error(`This ComfyUI has no list of templates (it answered ${res.status}): it is older than the template library, or was installed without it. Build the graph from comfy_nodes and a model's own example workflow instead.`)
  const cats = (await res.json()) as Category[]
  const list = cats.flatMap((c) => (c.templates ?? []).map((t) => ({ ...t, category: c.title ?? '', kind: c.type ?? '' })))
  indexCache = { at: Date.now(), url, list }
  return list
}

/** A template that runs on a remote service billed to a ComfyUI account (ComfyUI's "API" templates): not for the lab. */
const isPartner = (t: TemplateEntry): boolean => t.openSource === false || t.name.startsWith('api_') || (t.tags ?? []).includes('API')
const GB = 1e9

export async function listTemplates(settings: Settings, a: { search?: string; kind?: string }): Promise<unknown> {
  const all = await index(settings)
  const kind = (a.kind ?? 'image').toLowerCase()
  const words = (a.search ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const of = all.filter((t) => kind === 'all' || t.kind === kind)
  const hits = of.filter((t) => {
    const hay = `${t.name} ${t.title ?? ''} ${t.description ?? ''} ${(t.tags ?? []).join(' ')} ${(t.models ?? []).join(' ')} ${t.category}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  })
  const local = hits.filter((t) => !isPartner(t) && !t.isApp)
  return {
    found: local.length,
    templates: local.slice(0, 40).map((t) => ({
      name: t.name,
      title: t.title,
      models: t.models,
      tags: t.tags,
      // what the template's model files come to on disk, all of them
      downloadGB: t.size ? Math.round((t.size / GB) * 10) / 10 : undefined,
      date: t.date,
      ...((t.io?.inputs ?? []).some((i) => i.mediaType === 'image' || /LoadImage/.test(i.nodeType ?? '')) ? { takesPicture: true } : {}),
      description: t.description && t.description.length > 220 ? `${t.description.slice(0, 220)}…` : t.description
    })),
    ...(local.length > 40 ? { more: local.length - 40, hint: 'Narrow it with search: a model family, or words like "text to image", "edit", "turbo".' } : {}),
    ...(hits.length > local.length ? { leftOut: `${hits.length - local.length} more are partner templates (remote services billed to a ComfyUI account) or apps: not for the lab.` } : {}),
    kinds: [...new Set(all.map((t) => t.kind))].filter(Boolean)
  }
}

/** The files of one folder of ComfyUI's models, as it lists them; undefined when it does not answer. */
async function filesIn(settings: Settings, folder: string): Promise<string[] | undefined> {
  try {
    const r = await fetch(`${base(settings)}/models/${encodeURIComponent(folder)}`, { signal: AbortSignal.timeout(5000) })
    return r.ok ? ((await r.json()) as string[]) : undefined
  } catch {
    return undefined
  }
}

export interface TemplateGraph {
  name: string
  title?: string
  graph: Graph
  warnings: string[]
  missingNodes: string[]
  models: { name: string; folder?: string; url?: string; installed?: boolean }[]
  notes: string[]
  plan: PlaceholderPlan
  kind: string
  /** A video template: where its sound comes from. */
  sound?: 'own' | 'given' | 'none'
  tags?: string[]
}

/** One template as an API graph, with what it needs. Asks ComfyUI one thing at a time. */
export async function templateGraph(settings: Settings, name: string): Promise<TemplateGraph> {
  if (!/^[A-Za-z0-9_.-]{1,120}$/.test(name)) throw new Error(`"${name}" is not a template name: comfy_templates without name lists them.`)
  const all = await index(settings)
  const entry = all.find((t) => t.name === name)
  if (!entry) {
    const near = all.filter((t) => t.name.includes(name.toLowerCase().split(/[_-]/)[0] ?? '')).slice(0, 8).map((t) => t.name)
    throw new Error(`ComfyUI has no template "${name}".${near.length ? ` Near it: ${near.join(', ')}.` : ''} comfy_templates with search lists them.`)
  }
  if (isPartner(entry)) throw new Error(`"${name}" is a partner template: it runs on a remote service billed to a ComfyUI account, which the lab does not have. Pick one that runs on this PC.`)
  const res = await fetch(`${base(settings)}/templates/${encodeURIComponent(name)}.json`, { signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(`ComfyUI did not hand over the template "${name}" (it answered ${res.status}).`)
  const wf = (await res.json()) as UiGraph
  const converted = uiToApi(wf, await catalog(settings))
  const graph = plainIds(converted.graph)
  const folders = new Map<string, string[] | undefined>()
  const models: TemplateGraph['models'] = []
  for (const m of converted.models) {
    if (m.directory && !folders.has(m.directory)) folders.set(m.directory, await filesIn(settings, m.directory))
    const files = m.directory ? folders.get(m.directory) : undefined
    models.push({ name: m.name, folder: m.directory, url: m.url, ...(files ? { installed: files.some((f) => f === m.name || f.endsWith(`/${m.name}`) || f.endsWith(`\\${m.name}`)) } : {}) })
  }
  return {
    name,
    title: entry.title,
    graph,
    warnings: converted.warnings,
    missingNodes: converted.missing,
    models,
    notes: converted.notes,
    plan: placeholderPlan(graph, entry.kind),
    kind: entry.kind,
    ...(entry.kind === 'video' ? { sound: soundOf(graph) } : {}),
    tags: entry.tags
  }
}

/** The texts a template graph holds as ComfyUI wrote them: kept when it is saved, as they are not the owner's. */
export function textsOf(graph: Graph): Map<string, string> {
  const out = new Map<string, string>()
  for (const [id, n] of Object.entries(graph)) for (const [k, v] of Object.entries(n.inputs)) if (typeof v === 'string') out.set(`${id}.${k}`, v)
  return out
}
