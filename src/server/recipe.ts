import { createHash } from 'node:crypto'
import { open, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { modelLabel, type Recipe, type RecipeGiven, type RecipeLora, type RecipeModel, type RecipePass, type RecipeValue, type TurnRecipes } from '../shared/recipe'
import type { Character, Chat, SceneImage, SceneVideo, Swipe } from '../shared/types'
import { pngText } from './cards'
import { charDir, chatDir, personaDir } from './store'
import { probeMp4 } from './video'

/**
 * What ComfyUI was asked for when it made the picture and the video of a turn, read from the files
 * themselves. ComfyUI writes the graph it ran into every file it saves: into a PNG as a text chunk
 * named "prompt", into an MP4 as a tag of that name. The chat keeps those files as they came, so the
 * graph of a picture or of a part of a video is there for as long as the file is, and says what ran
 * with every value in it, whatever Settings and the workflows are changed to later.
 *
 * A graph is read without knowing what model it is for. It goes by what ComfyUI's nodes call their
 * inputs: a node that has steps or a sampler and is given a latent is a sampling pass; the texts are
 * what its positive and negative inputs lead back to; a file name under lora_name is a LoRA with the
 * strength beside it, any other model file is a model, named by the input or the node that loads it.
 * What cannot be read that way is still in the graph, which goes out whole beside the reading.
 *
 * It is the data of "Prompts and settings" in the chat's "How this turn was made" (TurnFlow.tsx).
 */

interface Node {
  class_type: string
  inputs: Record<string, unknown>
}
export type RanGraph = Record<string, Node>
type Link = [string | number, number]

// ---------- the graph inside a file ----------

/** The boxes inside [from, to) of an MP4: each is a 4-byte size, a 4-byte type, then its body. */
function boxes(file: Buffer, from: number, to: number): { type: string; start: number; end: number }[] {
  const out: { type: string; start: number; end: number }[] = []
  for (let p = from; p + 8 <= to; ) {
    let size = file.readUInt32BE(p)
    let head = 8
    if (size === 1 && p + 16 <= to) {
      size = Number(file.readBigUInt64BE(p + 8))
      head = 16
    } else if (size === 0) size = to - p
    if (size < head || p + size > to) break
    out.push({ type: file.toString('latin1', p + 4, p + 8), start: p + head, end: p + size })
    p += size
  }
  return out
}

/** The header of an MP4 (its moov box) without the pictures, which can be a hundred times its size. */
async function moovOf(path: string): Promise<Buffer | undefined> {
  const fh = await open(path, 'r')
  try {
    const { size } = await fh.stat()
    const head = Buffer.alloc(16)
    for (let p = 0; p + 8 <= size; ) {
      await fh.read(head, 0, 16, p)
      let len = head.readUInt32BE(0)
      let h = 8
      if (len === 1) {
        len = Number(head.readBigUInt64BE(8))
        h = 16
      } else if (len === 0) len = size - p
      if (len < h) return undefined
      if (head.toString('latin1', 4, 8) === 'moov') {
        if (len > 64 * 1024 * 1024) return undefined
        const body = Buffer.alloc(len - h)
        await fh.read(body, 0, len - h, p + h)
        return body
      }
      p += len
    }
    return undefined
  } finally {
    await fh.close()
  }
}

/**
 * The tags of an MP4 that names its tags itself (a list of keys, then a value per key): how ComfyUI's
 * SaveVideo writes what a video was made with. moov is the body of the file's moov box.
 */
export function mp4Tags(moov: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  try {
    const top = boxes(moov, 0, moov.length)
    const udta = top.find((b) => b.type === 'udta')
    const meta = top.find((b) => b.type === 'meta') ?? (udta ? boxes(moov, udta.start, udta.end).find((b) => b.type === 'meta') : undefined)
    if (!meta) return out
    // a meta box starts with four bytes of version in an MP4, and with its first box in a QuickTime file
    let inside = boxes(moov, meta.start + 4, meta.end)
    if (!inside.some((b) => b.type === 'keys')) inside = boxes(moov, meta.start, meta.end)
    const keys = inside.find((b) => b.type === 'keys')
    const ilst = inside.find((b) => b.type === 'ilst')
    if (!keys || !ilst) return out
    const names: string[] = []
    let p = keys.start + 8
    for (let i = 0, n = moov.readUInt32BE(keys.start + 4); i < n && p + 8 <= keys.end; i++) {
      const size = moov.readUInt32BE(p)
      if (size < 8 || p + size > keys.end) break
      names.push(moov.toString('utf8', p + 8, p + size))
      p += size
    }
    for (const item of boxes(moov, ilst.start, ilst.end)) {
      // an item is named by the place of its key in the list, counted from one
      const name = names[Buffer.from(item.type, 'latin1').readUInt32BE(0) - 1]
      const data = boxes(moov, item.start, item.end).find((b) => b.type === 'data')
      if (name && data && data.end - data.start >= 8) out[name] = moov.toString('utf8', data.start + 8, data.end)
    }
  } catch {
    /* not tags this reads */
  }
  return out
}

function asGraph(text: string | undefined): RanGraph | undefined {
  if (!text) return undefined
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    try {
      // Python writes a number that is none as NaN, which JSON does not have
      raw = JSON.parse(text.replace(/\b(NaN|-?Infinity)\b/g, 'null'))
    } catch {
      return undefined
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const graph: RanGraph = {}
  for (const [id, n] of Object.entries(raw as Record<string, { class_type?: unknown; inputs?: unknown } | null>))
    if (n && typeof n.class_type === 'string') graph[id] = { class_type: n.class_type, inputs: n.inputs && typeof n.inputs === 'object' ? (n.inputs as Record<string, unknown>) : {} }
  return Object.keys(graph).length ? graph : undefined
}

/** The graph ComfyUI ran to make a file it saved, when the file holds one: a PNG, or an MP4. */
export async function graphInFile(path: string): Promise<RanGraph | undefined> {
  try {
    if (/\.png$/i.test(path)) return asGraph(pngText(await readFile(path)).prompt)
    if (/\.(mp4|m4v|mov)$/i.test(path)) {
      const moov = await moovOf(path)
      return moov ? asGraph(mp4Tags(moov).prompt) : undefined
    }
  } catch {
    /* a file that is gone or cannot be read has no graph to show */
  }
  return undefined
}

// ---------- reading a graph ----------

const MODEL_FILE = /\.(safetensors|sft|gguf|ckpt|pt|pth|bin|onnx)$/i
/** A file the app handed to ComfyUI: named by its content (comfy.ts uploadFile). */
const UPLOADED = /scene-chat-([0-9a-f]{20})\.([a-z0-9]+)/i

const isLink = (v: unknown): v is Link => Array.isArray(v) && v.length === 2 && (typeof v[0] === 'string' || typeof v[0] === 'number') && typeof v[1] === 'number'
const at = (graph: RanGraph, v: Link): Node | undefined => graph[String(v[0])]
const isValue = (v: unknown): v is string | number | boolean => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'

/**
 * The nodes that took part, each after the nodes it reads from. A graph can hold nodes that nothing
 * reads and that read nothing (a loader left over, a value kept as a mark): they ran nothing.
 */
function usedOrder(graph: RanGraph): string[] {
  const read = new Set<string>()
  for (const n of Object.values(graph)) for (const v of Object.values(n.inputs)) if (isLink(v)) read.add(String(v[0]))
  const ends = Object.keys(graph).filter((id) => !read.has(id) && Object.values(graph[id].inputs).some(isLink))
  if (!ends.length) return Object.keys(graph)
  const order: string[] = []
  const seen = new Set<string>()
  const walk = (id: string, depth: number): void => {
    if (seen.has(id) || !graph[id] || depth > 400) return
    seen.add(id)
    for (const v of Object.values(graph[id].inputs)) if (isLink(v)) walk(String(v[0]), depth + 1)
    order.push(id)
  }
  for (const id of ends) walk(id, 0)
  return order
}

/** The value a link leads to, when the node there does nothing but hold one (a primitive, a constant, a seed). */
function heldValue(graph: RanGraph, v: Link): string | number | boolean | undefined {
  const n = at(graph, v)
  if (!n) return undefined
  const all = Object.values(n.inputs)
  if (all.some(isLink)) return undefined
  if (isValue(n.inputs.value)) return n.inputs.value
  return all.length === 1 && isValue(all[0]) && /primitive|constant|seed|^(int|float|string|boolean|number)/i.test(n.class_type) ? all[0] : undefined
}

/** An input as a text: the string itself, the value of a primitive it is linked to, or two texts a node joins. */
function textOf(graph: RanGraph, v: unknown, depth = 0): string | undefined {
  if (typeof v === 'string') return v
  if (!isLink(v) || depth > 8) return undefined
  const n = at(graph, v)
  if (!n) return undefined
  // ComfyUI's own node for joining two strings: a, the delimiter, b
  if (n.class_type === 'StringConcatenate') {
    const a = textOf(graph, n.inputs.string_a, depth + 1)
    const b = textOf(graph, n.inputs.string_b, depth + 1)
    return a === undefined || b === undefined ? undefined : `${a}${textOf(graph, n.inputs.delimiter, depth + 1) ?? ''}${b}`
  }
  const held = heldValue(graph, v)
  return typeof held === 'string' ? held : undefined
}

/** The inputs a text encoder takes its words by. */
const TEXT_KEY = /^(text|prompt|caption|string|value|text_[a-z0-9]+|string_[a-z0-9]+|clip_[lg]|t5xxl|.*prompt.*)$/i
/** Inputs that lead away from the words: the models, the pictures, the latent. */
const NOT_WORDS = /^(clip|vae|model|image|images|pixels|latent|latent_image|latents|samples|mask|audio|video|start_image|end_image|clip_vision_output|control_net|noise|sampler|sigmas)$/i

/**
 * The texts one side of the conditioning leads back to, from a sampler's positive or negative input.
 * A node between the two that carries both sides (it takes a positive and a negative and hands both
 * on) is followed on that side only. zeroed: the side is the other side's conditioning set to
 * nothing, so no text of its own went in.
 */
function sideTexts(graph: RanGraph, from: unknown, side: 'positive' | 'negative'): { texts: string[]; zeroed: boolean } {
  const texts: string[] = []
  let zeroed = false
  const seen = new Set<string>()
  const mine = new RegExp(side, 'i')
  const walk = (v: unknown, depth: number): void => {
    if (!isLink(v) || depth > 16) return
    const id = String(v[0])
    const n = graph[id]
    if (!n || seen.has(id)) return
    seen.add(id)
    if (/ZeroOut/i.test(n.class_type)) {
      zeroed = true
      return
    }
    const keys = Object.keys(n.inputs)
    const both = keys.some((k) => /positive/i.test(k)) && keys.some((k) => /negative/i.test(k))
    let found = false
    const onward: unknown[] = []
    for (const [k, x] of Object.entries(n.inputs)) {
      if (both && !mine.test(k)) continue
      const text = both || TEXT_KEY.test(k) ? textOf(graph, x) : undefined
      if (text !== undefined && !MODEL_FILE.test(text)) {
        texts.push(text)
        found = true
      } else if (isLink(x) && !NOT_WORDS.test(k)) onward.push(x)
    }
    // the words are here: what lies behind this node is how they were encoded, not more words
    if (found && !both) return
    for (const x of onward) walk(x, depth + 1)
  }
  walk(from, 0)
  return { texts, zeroed }
}

/** Camel case as words: "FrameInterpolationModel" is "Frame interpolation model". */
function words(name: string): string {
  const parts = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_]+/)
    .filter(Boolean)
  return parts.map((w, i) => (i === 0 || /^[A-Z0-9]+$/.test(w) ? w : w.toLowerCase())).join(' ')
}

/** What a model file is loaded as, by the input it stands under and the node that loads it. */
function roleOf(key: string, type: string): string {
  if (key === 'unet_name') return 'Diffusion model'
  if (key === 'ckpt_name' && /^(ImageOnly)?Checkpoint/.test(type)) return 'Checkpoint'
  if (/^clip_name\d*$/.test(key) || key === 'text_encoder') return 'Text encoder'
  if (key === 'vae_name') return 'VAE'
  return words(type.replace(/Loader(Simple|ModelOnly)?$/, '')) || 'Model'
}

/** The model files a node names: LoRAs with the strengths beside them, anything else by its role. */
function filesOf(graph: RanGraph, n: Node): { models: RecipeModel[]; loras: RecipeLora[] } {
  const models: RecipeModel[] = []
  const loras: RecipeLora[] = []
  const number = (v: unknown): number | undefined => {
    const x = isLink(v) ? heldValue(graph, v) : v
    return typeof x === 'number' && Number.isFinite(x) ? x : undefined
  }
  const visit = (key: string, v: unknown, beside: Record<string, unknown>, depth: number): void => {
    if (typeof v === 'string') {
      if (v.length > 300 || !MODEL_FILE.test(v)) return
      const lora = /lora/i.test(key) || (/lora/i.test(n.class_type) && !/^(unet|ckpt|clip|vae)_name/.test(key))
      if (!lora) return void models.push({ role: roleOf(key, n.class_type), name: v })
      // a loader of several LoRAs has a switch per LoRA
      if (beside.on === false || beside.enabled === false) return
      const strength = number(beside.strength_model ?? beside.strength ?? beside.weight ?? beside.lora_strength)
      const clip = number(beside.strength_clip ?? beside.strengthTwo)
      loras.push({ name: v, ...(strength === undefined ? {} : { strength }), ...(clip === undefined || clip === strength ? {} : { clip }) })
    } else if (v && typeof v === 'object' && !Array.isArray(v) && depth < 2) for (const [k, x] of Object.entries(v)) visit(k, x, v as Record<string, unknown>, depth + 1)
  }
  for (const [k, v] of Object.entries(n.inputs)) visit(k, v, n.inputs, 0)
  return { models, loras }
}

/** A node's own values, by the names of its inputs: the numbers, switches and short choices, not the long texts and not the files. */
function valuesOf(graph: RanGraph, n: Node, on?: string): RecipeValue[] {
  const out: RecipeValue[] = []
  for (const [name, v] of Object.entries(n.inputs)) {
    if (name === 'control_after_generate') continue
    const value = isLink(v) ? heldValue(graph, v) : v
    if (typeof value === 'string') {
      if (!value.trim() || value.length > 160 || MODEL_FILE.test(value) || UPLOADED.test(value)) continue
    } else if (typeof value !== 'number' && typeof value !== 'boolean') continue
    out.push({ name, value, ...(on ? { on } : {}) })
  }
  return out
}

/** The inputs a sampler is given a latent by. */
const LATENT = ['latent_image', 'latent', 'latents', 'samples', 'image_embeds']
/** The inputs a sampler built of parts takes them by: each leads to a node that holds some of its numbers. */
const SAMPLER_PARTS = ['noise', 'guider', 'sampler', 'sigmas']

/** A node that samples: it is given a latent, and has steps or a sampler of its own or is given them as parts. */
const isSampler = (n: Node): boolean =>
  LATENT.some((k) => isLink(n.inputs[k])) && ('steps' in n.inputs || 'sampler_name' in n.inputs || isLink(n.inputs.sigmas) || isLink(n.inputs.guider))

const ROLE_ORDER = ['Checkpoint', 'Diffusion model', 'Text encoder', 'VAE']
const rank = (role: string): number => (ROLE_ORDER.indexOf(role) + 1 || ROLE_ORDER.length + 1) - 1

/** Each file once, under the plainest of the roles it was loaded as, the model before what serves it. */
function distinctModels(list: RecipeModel[]): RecipeModel[] {
  const out: RecipeModel[] = []
  for (const m of list) {
    const had = out.find((x) => x.name === m.name)
    if (!had) out.push({ ...m })
    else if (rank(m.role) < rank(had.role)) had.role = m.role
  }
  return out.map((m, i) => ({ m, i })).sort((a, b) => rank(a.m.role) - rank(b.m.role) || a.i - b.i).map((x) => x.m)
}

const distinctLoras = (list: RecipeLora[]): RecipeLora[] => list.filter((l, i) => list.findIndex((x) => x.name === l.name && x.strength === l.strength && x.clip === l.clip) === i)

export interface GraphRead {
  /** As the model was given it. Absent: the graph's texts could not be told apart. */
  prompt?: string
  negative?: string
  models: RecipeModel[]
  loras: RecipeLora[]
  passes: RecipePass[]
  /** Files the app handed over, by the hash in their names (comfy.ts uploadFile). */
  uploads: { kind: 'picture' | 'video' | 'sound'; hash: string }[]
  notes: string[]
}

/** What a graph that ran was made of. */
export function readGraph(graph: RanGraph): GraphRead {
  const order = usedOrder(graph)
  const notes: string[] = []
  const models: RecipeModel[] = []
  const loras: RecipeLora[] = []
  const uploads: GraphRead['uploads'] = []
  for (const id of order) {
    const n = graph[id]
    const files = filesOf(graph, n)
    models.push(...files.models)
    loras.push(...files.loras)
    for (const v of Object.values(n.inputs)) {
      const m = typeof v === 'string' ? UPLOADED.exec(v) : null
      if (!m || uploads.some((u) => u.hash === m[1].toLowerCase())) continue
      const ext = m[2].toLowerCase()
      uploads.push({ kind: /^(mp4|webm|mov|m4v|mkv|gif)$/.test(ext) ? 'video' : /^(mp3|flac|opus|ogg|wav|m4a|aac)$/.test(ext) ? 'sound' : 'picture', hash: m[1].toLowerCase() })
    }
  }

  const passes: RecipePass[] = []
  const positives: string[] = []
  const negatives: string[] = []
  let sided = false
  let zeroed = false
  let same = false
  for (const id of order) {
    const n = graph[id]
    if (!isSampler(n)) continue
    const values = valuesOf(graph, n)
    // a sampler built of parts: the nodes its noise, guider, sampler and sigmas come from hold the rest of its numbers
    const parts: Node[] = []
    const gather = (from: Node, depth: number): void => {
      for (const key of SAMPLER_PARTS) {
        const v = from.inputs[key]
        const part = isLink(v) ? at(graph, v) : undefined
        if (!part || parts.includes(part) || depth > 4) continue
        parts.push(part)
        values.push(...valuesOf(graph, part, part.class_type))
        gather(part, depth + 1)
      }
    }
    gather(n, 0)
    const holder = (key: string): Node | undefined => [n, ...parts].find((x) => isLink(x.inputs[key]))

    // what it samples with: the way back from its model input, loader first
    const way: Node[] = []
    const back = (v: unknown, depth: number): void => {
      const node = isLink(v) ? at(graph, v) : undefined
      if (!node || way.includes(node) || depth > 80) return
      for (const [k, x] of Object.entries(node.inputs)) if (/^model/i.test(k)) back(x, depth + 1)
      way.push(node)
    }
    back(holder('model')?.inputs.model, 0)
    const pass: RecipePass = { node: n.class_type, models: [], loras: [], values }
    const onTheWay: RecipeValue[] = []
    for (const node of way) {
      const files = filesOf(graph, node)
      pass.models.push(...files.models)
      pass.loras.push(...files.loras)
      // a node on the way that loads nothing changes how the model samples (a shift, a guidance): its numbers belong to the pass
      if (!files.models.length && !files.loras.length) onTheWay.push(...valuesOf(graph, node, node.class_type))
    }
    pass.values = [...values, ...onTheWay]
    pass.models = distinctModels(pass.models)
    passes.push(pass)

    const positive = holder('positive') ?? holder('conditioning')
    const negative = holder('negative')
    const from = positive?.inputs.positive ?? positive?.inputs.conditioning
    if (positive) {
      sided = true
      const read = sideTexts(graph, from, 'positive')
      for (const t of read.texts) if (!positives.includes(t)) positives.push(t)
    }
    // a graph for a model that takes no negative prompt can give the sampler the one conditioning on both sides
    if (negative && JSON.stringify(negative.inputs.negative) === JSON.stringify(from)) same = true
    else if (negative) {
      const read = sideTexts(graph, negative.inputs.negative, 'negative')
      zeroed ||= read.zeroed
      for (const t of read.texts) if (!negatives.includes(t)) negatives.push(t)
    }
  }

  // a sampler that is given its texts some other way: nodes that hold a text for each side by name
  if (!positives.length && !negatives.length) {
    for (const id of order)
      for (const [k, v] of Object.entries(graph[id].inputs)) {
        const text = /positive|negative/i.test(k) ? textOf(graph, v) : undefined
        if (text === undefined || MODEL_FILE.test(text)) continue
        const to = /negative/i.test(k) ? negatives : positives
        if (!to.includes(text)) to.push(text)
        sided = true
      }
  }
  if (positives.length > 1) notes.push('The graph gives its sampling passes different texts: they are shown one after the other.')
  if (zeroed && !negatives.length) notes.push('The graph sets the negative side to nothing instead of giving it a text: no negative prompt went in.')
  if (same && !negatives.length) notes.push('The graph gives the sampler the same conditioning on both sides: there is no negative prompt of its own.')
  // ComfyUI samples without the negative side when the guidance is exactly 1, unless a node in the graph turns that off
  const guidance = passes.flatMap((p) => p.values.filter((v) => v.name === 'cfg').map((v) => v.value))
  if (negatives.some((t) => t.trim()) && guidance.length && guidance.every((c) => c === 1)) notes.push('Every pass samples at CFG 1, where ComfyUI normally leaves the negative prompt out: it is in the graph, and most likely had no effect.')
  return {
    prompt: positives.length ? positives.join('\n\n') : undefined,
    negative: sided ? negatives.filter((t) => t.trim()).join('\n\n') : undefined,
    // in the order they are sampled with, then what serves them (the text encoder, the VAE)
    models: distinctModels([...passes.flatMap((p) => p.models), ...models]),
    loras: distinctLoras([...passes.flatMap((p) => p.loras), ...loras]),
    passes,
    uploads,
    notes
  }
}

// ---------- the recipes of a turn ----------

/** What a file the graph was handed is, by the hash of its content. */
type Known = Map<string, RecipeGiven>

const hashOf = (data: Buffer): string => createHash('sha1').update(data).digest('hex').slice(0, 20)

async function know(known: Known, path: string, given: RecipeGiven): Promise<void> {
  const data = await readFile(path).catch(() => undefined)
  if (data && !known.has(hashOf(data))) known.set(hashOf(data), given)
}

/** The pictures of a folder, each known as the same thing (the reference images of a card). */
async function knowFolder(known: Known, dir: string, media: string, label: (file: string) => string): Promise<void> {
  const files = await readdir(dir).catch(() => [] as string[])
  for (const f of files.filter((x) => /\.(png|jpe?g|webp)$/i.test(x)).slice(0, 40)) await know(known, join(dir, f), { label: label(f), media: `${media}/${f}` })
}

const seconds = (frames: number, fps: number): string => `${Math.round((frames / fps) * 10) / 10} s`

async function pictureRecipe(o: { id: string; title: string; chat: Chat; char: Character | undefined; image: SceneImage }): Promise<Recipe> {
  const { chat, char, image } = o
  const graph = image.file ? await graphInFile(join(chatDir(chat.id), image.file)) : undefined
  const read = graph ? readGraph(graph) : undefined
  const given: RecipeGiven[] = []
  if (read?.uploads.length) {
    // image to image: the reference images it was built on are files of the card and of the persona
    const known: Known = new Map()
    if (char) await knowFolder(known, charDir(char.id), `characters/${char.id}`, (f) => (f === char.reference ? "The character's reference image" : 'A reference image of the card'))
    await knowFolder(known, personaDir(), 'persona', () => "Your persona's reference image")
    for (const u of read.uploads) given.push(known.get(u.hash) ?? { label: u.kind === 'picture' ? 'A reference image that is no longer kept as it was' : `A ${u.kind} the graph was handed` })
  }
  const prompt = read?.prompt ?? image.prompt
  const seeded = read?.passes.some((p) => p.values.some((v) => /^(noise_)?seed$/.test(v.name)))
  const notes = [...(read?.notes ?? [])]
  if (!read) notes.push(image.file ? 'The picture file holds no graph that can be read: shown is what the app kept with the turn.' : 'The picture is not there yet: shown is what the app keeps with the turn.')
  return {
    id: o.id,
    title: o.title,
    kind: 'picture',
    from: read ? 'file' : 'record',
    media: image.file ? `chats/${chat.id}/${image.file}` : undefined,
    file: image.file ? `chats/${chat.id}/${image.file}` : undefined,
    given,
    prompt,
    negative: read ? read.negative : image.negative,
    written: prompt !== image.prompt ? image.prompt : undefined,
    models: read?.models ?? (image.unet ? [{ role: 'Diffusion model', name: image.unet }] : []),
    loras: read?.loras ?? image.loras ?? [],
    facts: [
      ...(seeded ? [] : [{ name: 'Seed', value: String(image.seed) }]),
      { name: 'Size', value: `${image.width} × ${image.height}` },
      { name: 'Made as', value: image.mode === 'i2i' ? 'image to image, on a reference image' : 'text to image' },
      ...(image.workflow ? [{ name: 'Picture workflow', value: image.workflow }] : [])
    ],
    passes: read?.passes ?? [],
    notes,
    graph
  }
}

async function videoRecipes(o: { chat: Chat; image: SceneImage; end: SceneImage | undefined; video: SceneVideo }): Promise<Recipe[]> {
  const { chat, image, end, video } = o
  const dir = chatDir(chat.id)
  // the parts as their workflow saved them; a video that is the file its workflow saved is its own only part
  const parts = video.parts?.length ? video.parts : video.file ? [{ file: video.file, prompt: video.prompt, seed: video.seed }] : []
  const known: Known = new Map()
  if (image.file) await know(known, join(dir, image.file), { label: "First frame: the turn's picture", media: `chats/${chat.id}/${image.file}` })
  if (end?.file) await know(known, join(dir, end.file), { label: "Last frame: the turn's last picture", media: `chats/${chat.id}/${end.file}` })

  // what was done to the parts afterwards is in the graph of the video as it plays: the model that drew the frames in between
  const joined = video.file && video.parts?.length ? await graphInFile(join(dir, video.file)) : undefined
  const finishers = joined ? readGraph(joined).models : []
  const whole = [
    parts.length > 1 ? `${parts.length} parts joined` : '',
    video.frames && video.fps ? `${video.frames} frames at ${video.fps} a second (${seconds(video.frames, video.fps)})` : '',
    video.interpolated ? `frames in between drawn, ${video.interpolated} for each one sampled${finishers.length ? `, by ${finishers.map((m) => modelLabel(m.name)).join(', ')}` : ''}` : ''
  ]
    .filter(Boolean)
    .join(' · ')

  const out: Recipe[] = []
  for (const [i, part] of parts.entries()) {
    const path = join(dir, part.file)
    const graph = await graphInFile(path)
    const read = graph ? readGraph(graph) : undefined
    const saved = /\.(mp4|m4v|mov)$/i.test(part.file) ? probeMp4(await readFile(path).catch(() => Buffer.alloc(0))) : undefined
    const given: RecipeGiven[] = []
    for (const u of read?.uploads ?? [])
      given.push(
        known.get(u.hash) ?? {
          label: u.kind === 'video' ? 'The part before, as a video: it continues from its last frames' : u.kind === 'sound' ? 'The line said, as a sound (silence when nothing is said)' : i ? 'The last frame of the part before' : 'A picture that is no longer kept as it was'
        }
      )
    if (!read && i === 0 && image.file) given.push({ label: "First frame: the turn's picture", media: `chats/${chat.id}/${image.file}` })
    const seeded = read?.passes.some((p) => p.values.some((v) => /^(noise_)?seed$/.test(v.name)))
    const notes = [...(read?.notes ?? [])]
    if (!read) notes.push('The video file holds no graph that can be read: shown is what the app kept with the turn.')
    out.push({
      id: parts.length > 1 ? `video-${i + 1}` : 'video',
      title: parts.length > 1 ? `Video, part ${i + 1} of ${parts.length}` : 'Video',
      kind: 'video',
      from: read ? 'file' : 'record',
      file: `chats/${chat.id}/${part.file}`,
      given,
      prompt: read?.prompt ?? part.prompt,
      negative: read ? read.negative : video.negative,
      models: read?.models ?? [],
      loras: read?.loras ?? [],
      facts: [
        ...(seeded ? [] : [{ name: 'Seed', value: String(part.seed) }]),
        { name: 'Size', value: `${video.width} × ${video.height}` },
        ...(saved ? [{ name: 'Sampled', value: `${saved.frames} frames at ${saved.fps} a second (${seconds(saved.frames, saved.fps)})` }] : []),
        // the workflow the record names made the first part; a later part can be the work of the profile's extension workflow
        ...(i === 0 && video.workflow ? [{ name: 'Workflow', value: video.workflow }] : []),
        ...(video.quality === 'high' ? [{ name: 'Quality', value: 'high' }] : []),
        ...(i === 0 && video.speech?.text ? [{ name: 'Line said', value: video.speech.text }] : []),
        ...(whole && (parts.length > 1 || video.interpolated) ? [{ name: 'The video as it plays', value: whole }] : [])
      ],
      passes: read?.passes ?? [],
      notes,
      graph
    })
  }
  if (video.sound)
    out.push({
      id: 'sound',
      title: 'Sound',
      kind: 'sound',
      from: 'record',
      // the sound is kept only inside the finished video
      file: video.file ? `chats/${chat.id}/${video.file}` : undefined,
      given: [{ label: 'The finished video, to make the sound to' }],
      prompt: video.sound.prompt,
      models: [],
      loras: [],
      facts: [
        { name: 'Seed', value: String(video.sound.seed) },
        { name: 'Workflow', value: video.sound.workflow }
      ],
      passes: [],
      notes: ['The sound is laid under the video, and the file its own graph saved is not kept: shown is what the app kept with the turn.']
    })
  return out
}

/** The recipes of everything ComfyUI made for one reply: its picture, the last picture of a first-and-last video, each part of its video, the sound. */
export async function recipesOf(o: { chat: Chat; char: Character | undefined; message: { id: string }; index: number; swipe: Swipe }): Promise<TurnRecipes> {
  const { chat, char, swipe } = o
  const recipes: Recipe[] = []
  if (swipe.image) recipes.push(await pictureRecipe({ id: 'picture', title: 'Picture', chat, char, image: swipe.image }))
  if (swipe.endImage) recipes.push(await pictureRecipe({ id: 'lastPicture', title: 'Last picture', chat, char, image: swipe.endImage }))
  if (swipe.image?.video) recipes.push(...(await videoRecipes({ chat, image: swipe.image, end: swipe.endImage, video: swipe.image.video })))
  return { chat: chat.id, message: o.message.id, position: o.index + 1, recipes }
}
