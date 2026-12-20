import { open, stat } from 'node:fs/promises'

interface Tensor {
  dtype: string
  shape: number[]
}

export interface Header {
  metadata: Record<string, string>
  tensors: Record<string, Tensor>
}

/** A safetensors file starts with an 8-byte little-endian length, then that many bytes of JSON. Nothing is executed. */
export async function readHeader(file: string): Promise<Header> {
  const fh = await open(file, 'r')
  try {
    const head = Buffer.alloc(8)
    await fh.read(head, 0, 8, 0)
    const n = Number(head.readBigUInt64LE(0))
    if (!Number.isFinite(n) || n < 2 || n > 200 * 1024 * 1024) throw new Error('Not a safetensors file (bad header length)')
    const json = Buffer.alloc(n)
    await fh.read(json, 0, n, 8)
    const parsed = JSON.parse(json.toString('utf8')) as Record<string, unknown>
    const { __metadata__, ...tensors } = parsed
    return { metadata: (__metadata__ as Record<string, string>) ?? {}, tensors: tensors as Record<string, Tensor> }
  } finally {
    await fh.close()
  }
}

/** A LoRA weight key without its LoRA suffix: the module it patches. */
const SUFFIX =
  /[._](lora_down|lora_up|lora_A|lora_B|lora_mid|lora\.down|lora\.up|alpha|dora_scale|diff|diff_b|hada_w[12]_[ab]|hada_t[12]|lokr_w[12](_[ab])?|lokr_t2|w_norm|b_norm)(\.weight|\.bias)?$|\.(weight|bias)$/
/** Module names differ by trainer (dots or underscores, different roots): reduce them to something comparable. */
function moduleOf(key: string): string {
  return key
    .replace(SUFFIX, '')
    .replace(/^(lora_unet_|lora_transformer_|lora_te\d?_|diffusion_model[._]|transformer[._]|model[._]diffusion_model[._]|unet[._]|base_model[._]model[._])/, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .toLowerCase()
}

const countBy = <T>(items: T[], key: (t: T) => string): Record<string, number> => {
  const out: Record<string, number> = {}
  for (const i of items) out[key(i)] = (out[key(i)] ?? 0) + 1
  return out
}
const top = (counts: Record<string, number>, n: number): Record<string, number> =>
  Object.fromEntries(
    Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
  )

const KEEP_META = /^(ss_(base_model_version|sd_model_name|network_(dim|alpha|module|args)|resolution|num_train_images|steps|epoch|learning_rate|output_name|training_comment|v2|clip_skip)|modelspec\..*|format|name|description|trigger_words?|base_model|architecture)$/

export interface Inspection {
  sizeMB: number
  tensors: number
  dtypes: Record<string, number>
  /** How the weight keys start: tells the trainer and the architecture family. */
  keyRoots: Record<string, number>
  sampleKeys: string[]
  /** LoRA ranks found (rank: number of modules). Empty for a full model. */
  ranks: Record<string, number>
  modules: number
  metadata: Record<string, string>
  /** Most frequent training tags, when the trainer recorded them. */
  trainingTags?: Record<string, number>
  /** Against a LoRA known to load on the model in use: how many of this file's modules exist there (by normalised name). A heuristic; a with/without render is the proof. */
  compatibility?: { reference: string; modulesInCommon: number; ofThisFile: number; note: string }
}

function modulesOf(h: Header): Set<string> {
  return new Set(Object.keys(h.tensors).map(moduleOf))
}

export async function inspect(file: string, reference?: { name: string; file: string }): Promise<Inspection> {
  const [h, st] = await Promise.all([readHeader(file), stat(file)])
  const keys = Object.keys(h.tensors)
  const down = keys.filter((k) => /lora_down|lora_A|lora\.down/.test(k) && h.tensors[k].shape.length >= 2)
  const metadata: Record<string, string> = {}
  for (const [k, v] of Object.entries(h.metadata)) if (KEEP_META.test(k)) metadata[k] = String(v).slice(0, 300)

  let trainingTags: Record<string, number> | undefined
  try {
    const freq = JSON.parse(h.metadata.ss_tag_frequency ?? 'null') as Record<string, Record<string, number>> | null
    if (freq) {
      const all: Record<string, number> = {}
      for (const set of Object.values(freq)) for (const [tag, n] of Object.entries(set)) all[tag.trim()] = (all[tag.trim()] ?? 0) + n
      trainingTags = top(all, 30)
    }
  } catch {
    /* not recorded */
  }

  const mine = modulesOf(h)
  let compatibility: Inspection['compatibility']
  if (reference) {
    try {
      const theirs = modulesOf(await readHeader(reference.file))
      const common = [...mine].filter((m) => theirs.has(m)).length
      compatibility = {
        reference: reference.name,
        modulesInCommon: common,
        ofThisFile: mine.size,
        note:
          common === 0
            ? 'No module names in common: a different architecture, or a naming scheme this check cannot map. Confirm with a with/without render and compare_images.'
            : common < mine.size * 0.5
              ? 'Partial overlap: it may patch modules the reference does not, or be for a related architecture.'
              : 'Most modules match the reference: same architecture family.'
      }
    } catch {
      /* reference unreadable: skip */
    }
  }

  return {
    sizeMB: Math.round(st.size / 1024 / 1024),
    tensors: keys.length,
    dtypes: countBy(keys, (k) => h.tensors[k].dtype),
    keyRoots: top(
      countBy(keys, (k) => k.split(/[.]|_(?=\d)/)[0].split('_').slice(0, 3).join('_')),
      8
    ),
    sampleKeys: keys.slice(0, 4).concat(keys.slice(-2)),
    ranks: countBy(down, (k) => String(Math.min(...h.tensors[k].shape.slice(0, 2)))),
    modules: mine.size,
    metadata,
    trainingTags,
    compatibility
  }
}
