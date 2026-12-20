/**
 * A check of what "Prompts and settings" reads (server/recipe.ts): the graph ComfyUI writes into a
 * PNG and into an MP4, and what is made of a graph without knowing its model. The graphs here are
 * made up, in the shapes that graphs have: one sampler, two passes that each sample with files of
 * their own, a sampler built of parts with a phrase joined to the prompt, one conditioning on both
 * sides. Nothing is rendered and nothing outside the temp folder is written.
 * Run: npx tsx scripts/recipetest.ts
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { graphInFile, mp4Tags, readGraph, type RanGraph } from '../src/server/recipe'
import { recipeText, type Recipe } from '../src/shared/recipe'

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}`}`)
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

// ---- one sampler, a LoRA on the way to it, a loader that nothing reads
const one: RanGraph = {
  '1': { class_type: 'UNETLoader', inputs: { unet_name: 'picture-model.safetensors', weight_dtype: 'default' } },
  '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'encoder.safetensors', type: 'any', device: 'default' } },
  '3': { class_type: 'VAELoader', inputs: { vae_name: 'vae.safetensors' } },
  '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: 'a lighthouse at dusk' } },
  '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: 'blurry' } },
  '6': { class_type: 'EmptyLatentImage', inputs: { width: 896, height: 1152, batch_size: 1 } },
  '40': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: 'styles\\ink.safetensors', strength_model: 0.7 } },
  '7': { class_type: 'KSampler', inputs: { model: ['40', 0], positive: ['4', 0], negative: ['5', 0], latent_image: ['6', 0], seed: 42, steps: ['90', 0], cfg: 2.5, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
  '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['3', 0] } },
  '9': { class_type: 'PreviewImage', inputs: { images: ['8', 0] } },
  '90': { class_type: 'PrimitiveInt', inputs: { value: 25 } },
  '99': { class_type: 'UNETLoader', inputs: { unet_name: 'left-over.safetensors', weight_dtype: 'default' } }
}
const r1 = readGraph(one)
check('one sampler: the prompt and the negative prompt', r1.prompt === 'a lighthouse at dusk' && r1.negative === 'blurry', r1)
check('one sampler: its models by role, the model first; a loader nothing reads is left out', same(r1.models, [{ role: 'Diffusion model', name: 'picture-model.safetensors' }, { role: 'Text encoder', name: 'encoder.safetensors' }, { role: 'VAE', name: 'vae.safetensors' }]), r1.models)
check('one sampler: the LoRA with its strength', same(r1.loras, [{ name: 'styles\\ink.safetensors', strength: 0.7 }]), r1.loras)
check('one sampler: one pass, steps read through the primitive they are linked to', r1.passes.length === 1 && r1.passes[0].values.find((v) => v.name === 'steps')?.value === 25 && r1.passes[0].values.find((v) => v.name === 'seed')?.value === 42, r1.passes)

// ---- two passes, each with a model and a LoRA strength of its own; a node between that carries both sides
const pass = (id: string, model: string, lora: number, from: number, to: number, latent: [string, number]): RanGraph => ({
  [`u${id}`]: { class_type: 'UNETLoader', inputs: { unet_name: model, weight_dtype: 'default' } },
  [`l${id}`]: { class_type: 'LoraLoaderModelOnly', inputs: { model: [`u${id}`, 0], lora_name: 'motion.safetensors', strength_model: lora } },
  [`m${id}`]: { class_type: 'ModelSamplingSD3', inputs: { model: [`l${id}`, 0], shift: 5 } },
  [`k${id}`]: { class_type: 'KSamplerAdvanced', inputs: { model: [`m${id}`, 0], positive: ['i2v', 0], negative: ['i2v', 1], latent_image: latent, noise_seed: 7, steps: 4, cfg: 1, sampler_name: 'euler', scheduler: 'simple', start_at_step: from, end_at_step: to } }
})
const two: RanGraph = {
  img: { class_type: 'LoadImage', inputs: { image: 'scene-chat-0123456789abcdef0123.png [temp]' } },
  clip: { class_type: 'CLIPLoader', inputs: { clip_name: 'encoder.safetensors' } },
  pos: { class_type: 'CLIPTextEncode', inputs: { clip: ['clip', 0], text: 'the beam sweeps' } },
  neg: { class_type: 'CLIPTextEncode', inputs: { clip: ['clip', 0], text: 'static' } },
  vae: { class_type: 'VAELoader', inputs: { vae_name: 'vae.safetensors' } },
  i2v: { class_type: 'AnyImageToVideo', inputs: { positive: ['pos', 0], negative: ['neg', 0], start_image: ['img', 0], vae: ['vae', 0], width: 448, height: 576, length: 81 } },
  ...pass('1', 'high.safetensors', 0.8, 0, 2, ['i2v', 2]),
  ...pass('2', 'low.safetensors', 0.5, 2, 4, ['k1', 0]),
  dec: { class_type: 'VAEDecode', inputs: { samples: ['k2', 0], vae: ['vae', 0] } },
  vid: { class_type: 'CreateVideo', inputs: { images: ['dec', 0], fps: 16 } },
  save: { class_type: 'SaveVideo', inputs: { video: ['vid', 0], filename_prefix: 'video/x', format: 'mp4' } }
}
const r2 = readGraph(two)
check('two passes: each side of the conditioning through the node that carries both', r2.prompt === 'the beam sweeps' && r2.negative === 'static', r2)
check('two passes: in the order they sample, each with its own model and LoRA strength', r2.passes.length === 2 && r2.passes[0].models[0]?.name === 'high.safetensors' && r2.passes[0].loras[0]?.strength === 0.8 && r2.passes[1].models[0]?.name === 'low.safetensors' && r2.passes[1].loras[0]?.strength === 0.5, r2.passes)
check('two passes: a value of a node on the way to the sampler belongs to the pass, with its node', same(r2.passes[0].values.find((v) => v.name === 'shift'), { name: 'shift', value: 5, on: 'ModelSamplingSD3' }), r2.passes[0].values)
check('two passes: the picture the app handed over, by the hash in its name', same(r2.uploads, [{ kind: 'picture', hash: '0123456789abcdef0123' }]), r2.uploads)
check('two passes: every pass at CFG 1 is said, since the negative prompt then has no part', r2.notes.some((n) => /CFG 1/.test(n)), r2.notes)

// ---- a sampler built of parts, a phrase joined to the prompt, and the one conditioning on both sides
const staged: RanGraph = {
  ckpt: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'video-model.safetensors' } },
  enc: { class_type: 'SomeTextEncoderLoader', inputs: { text_encoder: 'encoder.safetensors', ckpt_name: 'video-model.safetensors' } },
  join: { class_type: 'StringConcatenate', inputs: { string_a: 'slow push in.', string_b: ['words', 0], delimiter: ' ' } },
  words: { class_type: 'PrimitiveString', inputs: { value: 'she looks up' } },
  pos: { class_type: 'CLIPTextEncode', inputs: { clip: ['enc', 0], text: ['join', 0] } },
  lat: { class_type: 'EmptyVideoLatent', inputs: { width: 576, height: 448, length: 25 } },
  noise: { class_type: 'RandomNoise', inputs: { noise_seed: 9 } },
  guide: { class_type: 'CFGGuider', inputs: { model: ['ckpt', 0], positive: ['pos', 0], negative: ['pos', 0], cfg: 1 } },
  pick: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
  sig: { class_type: 'ManualSigmas', inputs: { sigmas: '1.0, 0.5, 0.0' } },
  run: { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['noise', 0], guider: ['guide', 0], sampler: ['pick', 0], sigmas: ['sig', 0], latent_image: ['lat', 0] } },
  dec: { class_type: 'VAEDecode', inputs: { samples: ['run', 0], vae: ['ckpt', 2] } },
  save: { class_type: 'SaveVideo', inputs: { video: ['dec', 0] } },
  mark: { class_type: 'PrimitiveString', inputs: { value: 'a value nothing reads' } }
}
const r3 = readGraph(staged)
check('a sampler of parts: the prompt as the graph joined it', r3.prompt === 'slow push in. she looks up', r3.prompt)
check('a sampler of parts: one conditioning on both sides is no negative prompt, and that is said', r3.negative === '' && r3.notes.some((n) => /same conditioning/.test(n)), r3)
check('a sampler of parts: its numbers come from the nodes it is built of', same(r3.passes[0]?.values, [{ name: 'noise_seed', value: 9, on: 'RandomNoise' }, { name: 'cfg', value: 1, on: 'CFGGuider' }, { name: 'sampler_name', value: 'euler', on: 'KSamplerSelect' }, { name: 'sigmas', value: '1.0, 0.5, 0.0', on: 'ManualSigmas' }]), r3.passes[0]?.values)
check('a sampler of parts: a file loaded twice is listed once, as what it is first of all', same(r3.models, [{ role: 'Checkpoint', name: 'video-model.safetensors' }, { role: 'Text encoder', name: 'encoder.safetensors' }]), r3.models)

// ---- the block of text
const recipe: Recipe = { id: 'picture', title: 'Picture', kind: 'picture', from: 'file', given: [], prompt: r1.prompt!, negative: r1.negative, models: r1.models, loras: r1.loras, facts: [{ name: 'Size', value: '896 × 1152' }], passes: r1.passes, notes: [] }
check(
  'as text: the prompt, the negative prompt, then one line of settings',
  recipeText(recipe) === 'a lighthouse at dusk\nNegative prompt: blurry\nSeed: 42, Steps: 25, CFG scale: 2.5, Sampler: euler, Schedule type: simple, Size: 896x1152, Diffusion model: picture-model, Text encoder: encoder, VAE: vae, Lora: ink (0.7)',
  recipeText(recipe)
)
const text2 = recipeText({ ...recipe, prompt: r2.prompt!, negative: r2.negative, models: r2.models, loras: r2.loras, passes: r2.passes })
check('as text: a line per pass, each with its own files, and the shared ones once', /^Pass 1 of 2 \(KSamplerAdvanced\): .*Diffusion model: high, Lora: motion \(0\.8\)$/m.test(text2) && /^Size: 896x1152, Text encoder: encoder, VAE: vae$/m.test(text2), text2)

// ---- the graph inside a file
async function files(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'recipetest-'))
  try {
  const chunk = (type: string, body: Buffer): Buffer => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(body.length, 0)
    head.write(type, 4, 'latin1')
    const tail = Buffer.alloc(4)
    tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0)
    return Buffer.concat([head, body, tail])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(1, 0)
  ihdr.writeUInt32BE(1, 4)
  ihdr.set([8, 2, 0, 0, 0], 8)
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('tEXt', Buffer.concat([Buffer.from('prompt\0', 'latin1'), Buffer.from(JSON.stringify(one), 'latin1')])),
    chunk('IDAT', deflateSync(Buffer.from([0, 0, 0, 0]))),
    chunk('IEND', Buffer.alloc(0))
  ])
  writeFileSync(join(dir, 'a.png'), png)
  check('a PNG: the graph in its "prompt" text', same(await graphInFile(join(dir, 'a.png')), one))

  // an MP4 as a muxer writes its named tags: moov > udta > meta > (hdlr, keys, ilst)
  const box = (type: string, ...body: Buffer[]): Buffer => {
    const all = Buffer.concat(body)
    const head = Buffer.alloc(8)
    head.writeUInt32BE(all.length + 8, 0)
    head.write(type, 4, 'latin1')
    return Buffer.concat([head, all])
  }
  const u32 = (n: number): Buffer => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(n, 0)
    return b
  }
  const key = (name: string): Buffer => Buffer.concat([u32(8 + name.length), Buffer.from('mdta', 'latin1'), Buffer.from(name, 'utf8')])
  const item = (index: number, value: string): Buffer => Buffer.concat([u32(8 + 16 + Buffer.byteLength(value)), u32(index), box('data', u32(1), u32(0), Buffer.from(value, 'utf8'))])
  const meta = box('meta', u32(0), box('hdlr', u32(0), u32(0), Buffer.from('mdta', 'latin1'), Buffer.alloc(13)), box('keys', u32(0), u32(2), key('encoder'), key('prompt')), box('ilst', item(1, 'x'), item(2, JSON.stringify(two).replace('"fps":16', '"fps":NaN'))))
  const moov = Buffer.concat([box('mvhd', Buffer.alloc(100)), box('udta', meta)])
  check('an MP4: its tags by name', mp4Tags(moov).encoder === 'x' && mp4Tags(moov).prompt?.startsWith('{'), Object.keys(mp4Tags(moov)))
  writeFileSync(join(dir, 'a.mp4'), Buffer.concat([box('ftyp', Buffer.from('isom', 'latin1'), u32(512)), box('moov', moov), box('mdat', Buffer.alloc(64))]))
  const read = await graphInFile(join(dir, 'a.mp4'))
  check('an MP4: the graph in its "prompt" tag, with a NaN that Python wrote read as nothing', !!read && read.k1.class_type === 'KSamplerAdvanced' && read.vid.inputs.fps === null, read?.vid)
  writeFileSync(join(dir, 'b.png'), Buffer.concat([png.subarray(0, 33), chunk('IEND', Buffer.alloc(0))]))
  check('a file without a graph has none, and nothing is thrown', (await graphInFile(join(dir, 'b.png'))) === undefined && (await graphInFile(join(dir, 'missing.mp4'))) === undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

void files().then(() => {
  console.log(failed ? `\n${failed} FAILED` : '\nall passed')
  process.exitCode = failed ? 1 : 0
})
