/**
 * What ComfyUI was asked for when it made one thing of a turn (its picture, a part of its video): the
 * prompts as the model was given them, the model files, the LoRAs with their strengths and the
 * sampler's numbers. It is read from the graph ComfyUI writes into every file it saves
 * (server/recipe.ts), so it says what ran, whatever the settings and workflows are changed to later.
 *
 * Nothing here knows a model family: a recipe is whatever the graph holds, sorted by what ComfyUI's
 * nodes call their inputs (a file under lora_name is a LoRA, a node with steps and a latent samples).
 */

/** A model file the graph loads, and what it loads it as. */
export interface RecipeModel {
  /** In words: "Diffusion model", "Checkpoint", "Text encoder", "VAE", or the loading node's name. */
  role: string
  name: string
}

export interface RecipeLora {
  name: string
  /** On the model. Absent when the graph gives none that can be read. */
  strength?: number
  /** On the text encoder, where the loader has a strength for it and it differs. */
  clip?: number
}

/** One value of a sampling pass, by the name its input has in the graph. */
export interface RecipeValue {
  name: string
  value: string | number | boolean
  /** The node it stands on, when that is not the sampler itself (a guider, a scheduler, a node on the model's way). */
  on?: string
}

/** One sampling pass: a node of the graph that samples. A graph has several when it samples in stages. */
export interface RecipePass {
  /** The sampler node, by its class in ComfyUI. */
  node: string
  /** What this pass samples with: the files on the way from its loader to it, in that order. */
  models: RecipeModel[]
  loras: RecipeLora[]
  values: RecipeValue[]
}

/** Something the graph was given beside text: a picture, a video, a sound. */
export interface RecipeGiven {
  label: string
  /** Where it is, under /media, when it is a file the library keeps. */
  media?: string
}

export interface Recipe {
  id: string
  title: string
  kind: 'picture' | 'video' | 'sound'
  /** file: read from the graph inside the file ComfyUI saved. record: the file holds none; this is what the app kept with the turn. */
  from: 'file' | 'record'
  /** What was made, under /media, when it is a picture. */
  media?: string
  /** The file on disk this card describes, under /media: what "Open file location" shows in Explorer. For the sound, the video it is laid under. */
  file?: string
  given: RecipeGiven[]
  /** As the model was given it. */
  prompt: string
  /** '' when the graph gives the model none. Absent when it cannot be told. */
  negative?: string
  /** The text as it was written, where the model was given it in another form. */
  written?: string
  models: RecipeModel[]
  loras: RecipeLora[]
  /** What else there is to say of it, in words: seed, size, frames, workflow. */
  facts: { name: string; value: string }[]
  passes: RecipePass[]
  notes: string[]
  /** The graph itself, in ComfyUI's API format. */
  graph?: Record<string, unknown>
}

/** The recipes of everything ComfyUI made for one reply. */
export interface TurnRecipes {
  chat: string
  message: string
  position: number
  recipes: Recipe[]
}

/** A model file's name without its folder and ending: how a list of resources names it. */
export const modelLabel = (name: string): string => (name.replace(/\\/g, '/').split('/').pop() ?? name).replace(/\.(safetensors|sft|gguf|ckpt|pt|pth|bin|onnx)$/i, '')

/** The names a settings line gives the sampler's inputs: the ones picture sites and other tools read. */
const LINE_NAMES: Record<string, string> = { steps: 'Steps', sampler_name: 'Sampler', scheduler: 'Schedule type', cfg: 'CFG scale', seed: 'Seed', noise_seed: 'Seed', denoise: 'Denoising strength' }

/** An input's name for a person: "sampler_name" is "Sampler", "start_at_step" is "Start at step". */
export function valueLabel(name: string): string {
  const known: Record<string, string> = { steps: 'Steps', sampler_name: 'Sampler', scheduler: 'Scheduler', cfg: 'CFG', seed: 'Seed', noise_seed: 'Seed', denoise: 'Denoise' }
  if (known[name]) return known[name]
  const words = name.replace(/_/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const lorasLine = (loras: RecipeLora[]): string =>
  loras
    .filter((l) => l.strength !== 0)
    .map((l) => `${modelLabel(l.name)}${l.strength === undefined ? '' : ` (${l.strength}${l.clip === undefined ? '' : `, text encoder ${l.clip}`})`}`)
    .join(', ')

const passLine = (p: RecipePass): string =>
  p.values
    // a pass that takes all of the noise out says nothing by it
    .filter((v) => !(v.name === 'denoise' && v.value === 1) && v.name !== 'control_after_generate')
    // a value of another node than the sampler says which, unless its name is one everybody knows
    .map((v) => `${LINE_NAMES[v.name] ?? `${valueLabel(v.name)}${v.on ? ` (${v.on})` : ''}`}: ${String(v.value)}`)
    .join(', ')

/**
 * A recipe as one block of text: the prompt, the negative prompt, then the settings on one line, in
 * the layout that picture sites and other tools read. A graph that samples in several passes has a
 * line per pass, each with the files that pass samples with where the passes differ in them.
 */
export function recipeText(r: Recipe): string {
  const lines: string[] = [r.prompt.trim()]
  if (r.negative?.trim()) lines.push(`Negative prompt: ${r.negative.trim()}`)
  const fact = (name: string): string | undefined => r.facts.find((f) => f.name === name)?.value
  // passes that sample with different files name theirs each: the line for all of them has only what they share
  const same = r.passes.every((p) => JSON.stringify([p.models, p.loras]) === JSON.stringify([r.passes[0].models, r.passes[0].loras]))
  const inPass = (name: string): boolean => !same && r.passes.some((p) => [...p.models, ...p.loras].some((x) => x.name === name))
  const models = r.models.filter((m) => !inPass(m.name)).map((m) => `${m.role}: ${modelLabel(m.name)}`)
  const loras = lorasLine(r.loras.filter((l) => !inPass(l.name)))
  const rest = [fact('Size') && `Size: ${fact('Size')!.replace(/\s*×\s*/, 'x')}`, ...models, loras && `Lora: ${loras}`, ...r.facts.filter((f) => f.name !== 'Size' && f.name !== 'Seed').map((f) => `${f.name}: ${f.value}`)].filter(Boolean)
  const seeded = r.passes.some((p) => p.values.some((v) => v.name === 'seed' || v.name === 'noise_seed'))
  const seed = !seeded && fact('Seed') ? [`Seed: ${fact('Seed')}`] : []
  if (r.passes.length <= 1) {
    lines.push([r.passes[0] ? passLine(r.passes[0]) : '', ...seed, ...rest].filter(Boolean).join(', '))
  } else {
    r.passes.forEach((p, i) => {
      const own = same ? [] : [...p.models.map((m) => `${m.role}: ${modelLabel(m.name)}`), lorasLine(p.loras) && `Lora: ${lorasLine(p.loras)}`].filter(Boolean)
      lines.push(`Pass ${i + 1} of ${r.passes.length} (${p.node}): ${[passLine(p), ...own].filter(Boolean).join(', ')}`)
    })
    lines.push([...seed, ...rest].join(', '))
  }
  return lines.filter(Boolean).join('\n')
}
