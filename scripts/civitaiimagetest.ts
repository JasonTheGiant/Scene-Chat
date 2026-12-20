/**
 * A check of the lab's civitai_image tool (what a Civitai image was made with, from the address of
 * its page), on a scratch data folder with a made-up Civitai. What it is for: the address is read
 * from both sites and refused in words when it is something else, a call that lost its address is
 * refused and never given a meaning of its own, each shape of published generation data is read
 * (the site's own generator, a tool's text fields, a ComfyUI graph, none at all), an image made
 * with a flagged model is not read, and civitai_examples gets the generation data it asks for.
 * Run: SCENECHAT_DATA=<an empty scratch folder> SCENECHAT_CIVITAI_BASE=http://127.0.0.1:5297 npx tsx scripts/civitaiimagetest.ts
 */
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { callTool, needsReading, shortSpecs, toolSpecs, type Run } from '../src/lab/tools'
import { imageAddress } from '../src/lab/civitai'
import { loadConfig } from '../src/lab/config'

if (!process.env.SCENECHAT_DATA || !/scratchpad/i.test(process.env.SCENECHAT_DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')
if (!/127\.0\.0\.1:5297/.test(process.env.SCENECHAT_CIVITAI_BASE ?? '')) throw new Error('Point SCENECHAT_CIVITAI_BASE at the made-up Civitai of this script.')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 1200)}`}`)
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

// ---- the made-up site's models

const file = (name: string, sha: string, primary = false): Record<string, unknown> => ({ id: 1, name, sizeKB: 1024, type: 'Model', primary, hashes: { SHA256: sha, AutoV2: sha.slice(0, 10) }, downloadUrl: 'https://civitai.com/api/download/models/1' })
const SHA_BASE = 'AB'.repeat(32)
const SHA_BASE_SMALL = 'CD'.repeat(32)
const SHA_LORA = 'EF'.repeat(32)
const versions: Record<number, Record<string, unknown>> = {
  501: { id: 501, modelId: 51, name: 'v1.0', baseModel: 'Family A', trainedWords: [], files: [file('base-full.safetensors', SHA_BASE), file('base-small.safetensors', SHA_BASE_SMALL, true)], model: { name: 'Base Model', type: 'Checkpoint', poi: false } },
  502: { id: 502, modelId: 52, name: 'v2', baseModel: 'Family A', trainedWords: ['inkstyle'], files: [file('ink-style.safetensors', SHA_LORA, true)], model: { name: 'Ink Style', type: 'LORA', poi: false } },
  503: { id: 503, modelId: 53, name: 'v1', baseModel: 'Family A', trainedWords: [], files: [file('Detail Slider.safetensors', '12'.repeat(32), true)], model: { name: 'Detail Slider', type: 'LORA', poi: false } },
  504: { id: 504, modelId: 54, name: 'v1', baseModel: 'Family A', files: [], model: { name: 'Somebody', type: 'LORA', poi: true } },
  505: { id: 505, modelId: 55, name: 'v1', baseModel: 'Family A', files: [], model: { name: 'Flagged', type: 'LORA', poi: false } }
}
const models: Record<number, Record<string, unknown>> = {
  51: { id: 51, name: 'Base Model', type: 'Checkpoint' },
  52: { id: 52, name: 'Ink Style', type: 'LORA' },
  53: { id: 53, name: 'Detail Slider', type: 'LORA' },
  54: { id: 54, name: 'Somebody', type: 'LORA', poi: true },
  55: { id: 55, name: 'Flagged', type: 'LORA', minor: true }
}

// ---- its images

const BIG_SEED = '269459028563416860'

/** A graph as a ComfyUI of today saves it: two samplers' worth of nodes, a loader of many LoRAs with switches, a value that is not JSON, and a text that says Infinity. */
function comfyText(extraNodes = 0): string {
  const prompt: Record<string, unknown> = {
    '5': { inputs: { unet_name: 'base-full.safetensors', weight_dtype: 'default' }, class_type: 'UNETLoader', _meta: { title: 'Load Diffusion Model' } },
    '6': { inputs: { clip_name: 'encoder.safetensors', type: 'a' }, class_type: 'CLIPLoader', _meta: { title: 'Load CLIP' } },
    '7': { inputs: { vae_name: 'the-vae.safetensors' }, class_type: 'VAELoader' },
    '8': {
      inputs: { lora_1: { on: false, lora: 'sub\\unused-style.safetensors', strength: 0.9 }, lora_2: { on: true, lora: 'sub\\my-ink.safetensors', strength: 0.45 }, model: ['5', 0], clip: ['6', 0] },
      class_type: 'Many Lora Loader'
    },
    '9': { inputs: { lora_name: 'Detail Slider.safetensors', strength_model: 0.3, model: ['8', 0] }, class_type: 'LoraLoaderModelOnly' },
    '10': { inputs: { text: 'a lighthouse above an Infinity pool at dusk, NaN written on a sign', clip: ['8', 1] }, class_type: 'CLIPTextEncode', _meta: { title: 'Positive' } },
    '11': { inputs: { text: 'blurry, washed out colours, text', clip: ['8', 1] }, class_type: 'CLIPTextEncode' },
    '12': { inputs: { cfg: 1.4, model: ['9', 0], positive: ['10', 0], negative: ['11', 0] }, class_type: 'CFGGuider' },
    '13': { inputs: { sampler_name: 'euler' }, class_type: 'KSamplerSelect' },
    '14': { inputs: { scheduler: 'normal', steps: ['20', 0], denoise: 1, model: ['9', 0] }, class_type: 'BasicScheduler' },
    '15': { inputs: { noise_seed: 0 }, class_type: 'RandomNoise' },
    '16': { inputs: { width: 896, height: 1152, batch_size: 1 }, class_type: 'EmptyLatentImage' },
    '17': { inputs: { noise: ['15', 0], guider: ['12', 0], sampler: ['13', 0], sigmas: ['14', 0], latent_image: ['16', 0] }, class_type: 'SamplerCustomAdvanced' },
    '18': { inputs: { samples: ['17', 0], vae: ['7', 0] }, class_type: 'VAEDecode' },
    '19': { inputs: { images: ['18', 0] }, class_type: 'PreviewImage' },
    '20': { inputs: { value: 11 }, class_type: 'PrimitiveInt' },
    '21': { inputs: { images: ['18', 0] }, class_type: 'PreviewImage', is_changed: ['@@NAN@@'] }
  }
  for (let i = 0; i < extraNodes; i++) prompt[String(100 + i)] = { inputs: { steps: 20 + i, cfg: 5, sampler_name: 'euler', scheduler: 'simple', seed: i, text: `a long text that belongs to node ${i}, `.repeat(40), lora_name: `extra-${i}.safetensors`, strength_model: 1, denoise: 1 }, class_type: 'KSampler' }
  // the seed too large for a number, and a NaN, as ComfyUI writes them
  return JSON.stringify({ prompt, workflow: { nodes: [], links: [] } })
    .replace('"noise_seed":0', `"noise_seed":${BIG_SEED}`)
    .replace('"@@NAN@@"', 'NaN')
}

interface Item {
  id: number
  sites: string[]
  level: string
  type?: string
  postId: number
  meta: Record<string, unknown> | null
  modelVersionIds: number[]
}
const items: Item[] = [
  // the site's own generator: the versions by id, with weights
  { id: 1001, sites: ['civitai.com', 'civitai.red'], level: 'None', postId: 2002, modelVersionIds: [501, 502], meta: { seed: '@@SEED@@', extra: {}, steps: 10, width: 1376, height: 768, prompt: 'a paper boat on a pond', negativePrompt: 'blurry', sampler: 'euler', cfgScale: 1.2, workflow: 'txt2img', resources: [], civitaiResources: [{ type: 'checkpoint', weight: 1, modelVersionId: 501 }, { type: 'lora', weight: 0.8, modelVersionId: 502 }] } },
  // out of ComfyUI: the graph, and Civitai's reading of it beside it
  { id: 1002, sites: ['civitai.com', 'civitai.red'], level: 'None', postId: 2001, modelVersionIds: [501, 503, 502], meta: { seed: '@@SEED@@', Model: 'base-full', comfy: comfyText(), steps: 11, engine: 'ComfyUI', sampler: 'Euler', cfgScale: 1, hashes: { model: SHA_BASE.slice(0, 10).toLowerCase(), 'LORA:my-ink': SHA_LORA.slice(0, 10).toLowerCase() }, prompt: 'a lighthouse above an Infinity pool at dusk, NaN written on a sign', resources: [{ hash: SHA_BASE.slice(0, 10).toLowerCase(), name: 'base-full', type: 'model' }, { name: 'Detail Slider', type: 'lora', weight: 0.3 }, { hash: '0000000000', name: 'home-made-style', type: 'lora', weight: 0.6 }] } },
  // nothing published
  { id: 1003, sites: ['civitai.com', 'civitai.red'], level: 'None', postId: 2001, modelVersionIds: [501], meta: null },
  // made with a model of a real person, and with one flagged as a minor
  { id: 1004, sites: ['civitai.com', 'civitai.red'], level: 'None', postId: 2003, modelVersionIds: [501, 504], meta: { prompt: 'a portrait', steps: 20 } },
  { id: 1005, sites: ['civitai.com', 'civitai.red'], level: 'None', postId: 2004, modelVersionIds: [505], meta: { prompt: 'a portrait', steps: 20 } },
  // on one site only, and adult
  { id: 1006, sites: ['civitai.red'], level: 'X', postId: 2005, modelVersionIds: [501], meta: { prompt: 'a figure study', steps: 30, 'Schedule type': 'Karras', 'Denoising strength': '0.25' } },
  { id: 1007, sites: ['civitai.com', 'civitai.red'], level: 'None', type: 'video', postId: 2006, modelVersionIds: [501], meta: { prompt: 'waves', steps: 4 } },
  // a version Civitai no longer has
  { id: 1008, sites: ['civitai.com', 'civitai.red'], level: 'None', postId: 2001, modelVersionIds: [599, 501], meta: { prompt: 'a field', steps: 8 } },
  // a graph far too large to give whole
  { id: 1009, sites: ['civitai.com', 'civitai.red'], level: 'None', postId: 2007, modelVersionIds: [], meta: { comfy: comfyText(150), steps: 20 } }
]

const asked: string[] = []
const site = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const [, host, ...rest] = url.pathname.split('/')
  const path = `/${rest.join('/')}`
  asked.push(`${host}${path}${url.search}`)
  const json = (v: unknown, status = 200): void => {
    res.writeHead(status, { 'content-type': 'application/json' })
    // the seed as the site sends it: a number of eighteen digits
    res.end(JSON.stringify(v).replaceAll('"@@SEED@@"', BIG_SEED))
  }
  const view = (i: Item, meta: boolean, wrapped: boolean): Record<string, unknown> => ({
    id: i.id,
    url: `https://image.civitai.com/key/${i.id}/original=true/${i.id}.png`,
    width: 896,
    height: 1152,
    nsfwLevel: i.level,
    type: i.type ?? 'image',
    createdAt: '2026-12-01T10:00:00.000Z',
    postId: i.postId,
    username: 'someone',
    baseModel: 'Family A',
    modelVersionIds: i.modelVersionIds,
    meta: meta && i.meta ? (wrapped ? { id: i.id, meta: i.meta } : i.meta) : null
  })
  if (host === 'image.civitai.com') {
    res.writeHead(200, { 'content-type': 'image/png' })
    return res.end(PNG)
  }
  if (path === '/api/v1/images') {
    const q = url.searchParams
    const adult = q.get('nsfw') === 'X'
    const meta = q.get('withMeta') === 'true'
    const seen = items.filter((i) => i.sites.includes(host) && (adult || i.level === 'None'))
    if (q.get('imageId')) return json({ items: seen.filter((i) => String(i.id) === q.get('imageId')).map((i) => view(i, meta, true)), metadata: {} })
    if (q.get('postId')) return json({ items: seen.filter((i) => String(i.postId) === q.get('postId')).map((i) => view(i, meta, false)), metadata: {} })
    if (q.get('modelVersionId')) return json({ items: seen.filter((i) => i.modelVersionIds.includes(Number(q.get('modelVersionId'))) && i.id <= 1003).map((i) => view(i, meta, false)), metadata: {} })
    return json({ items: [] })
  }
  const version = /^\/api\/v1\/model-versions\/(\d+)$/.exec(path)
  if (version) return versions[Number(version[1])] ? json(versions[Number(version[1])]) : json({ error: 'not found' }, 404)
  const model = /^\/api\/v1\/models\/(\d+)$/.exec(path)
  if (model) return models[Number(model[1])] ? json(models[Number(model[1])]) : json({ error: 'not found' }, 404)
  json({ error: 'not found' }, 404)
})

async function main(): Promise<void> {
  await new Promise<void>((done) => site.listen(5297, '127.0.0.1', done))
  const dir = join(process.env.SCENECHAT_DATA!, 'lab-run')
  mkdirSync(dir, { recursive: true })
  const run = { id: 'test-run', dir, config: { ...(await loadConfig()), civitaiHost: 'civitai.red', civitaiAdult: true }, model: 'test', signal: new AbortController().signal, images: new Map(), renders: 0 } as unknown as Run
  type Answer = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const call = async (args: unknown, name = 'civitai_image'): Promise<Answer> => {
    try {
      return (await callTool(name, typeof args === 'string' ? args : JSON.stringify(args), run)) as Answer
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }
  const refusedWith = (a: Answer): string => String(a.threw ?? a.error ?? '')

  // ---- the address
  check('an address on civitai.com is read', imageAddress('https://civitai.com/images/1001').imageId === 1001 && imageAddress('https://civitai.com/images/1001').host === 'civitai.com')
  check('an address on civitai.red is read, with what follows the number', JSON.stringify(imageAddress('https://civitai.red/images/1006?postId=3&x=1#top')) === JSON.stringify({ host: 'civitai.red', imageId: 1006 }))
  check('without https, with www, in brackets and with a full stop after it', imageAddress(' <www.civitai.com/images/1001>. ').imageId === 1001 && imageAddress('civitai.red/images/1006/').host === 'civitai.red')
  check('a number alone is an image', imageAddress('1001').imageId === 1001 && imageAddress('1001').host === undefined)
  check('the address of a post is a post', imageAddress('https://civitai.com/posts/2001').postId === 2001)
  const refusals: [string, string, RegExp][] = [
    ['the address of the picture file', 'https://image.civitai.com/key/abc/original=true/abc.jpeg', /picture files.*page/s],
    ['another site', 'https://example.com/images/1001', /is not Civitai/],
    ['a site that only starts like it', 'https://civitai.com.example.org/images/1001', /is not Civitai/],
    ['a model page', 'https://civitai.com/models/51?modelVersionId=501', /page of a model.*civitai_model \{"modelId": 51\}.*"versionId": 501/s],
    ['a page with no number', 'https://civitai.red/images', /no image number/],
    ['words', 'the picture I sent before', /not an address|is not Civitai/]
  ]
  for (const [what, address, says] of refusals) {
    const a = await call({ image: address })
    check(`${what} is refused in words, and nothing is asked of the site`, says.test(refusedWith(a)) && /[Nn]othing was looked up/.test(refusedWith(a)), a)
  }
  check('none of those refusals asked the site anything', asked.length === 0, asked)

  // ---- a call that lost its address
  for (const args of [{}, { load: true }, { image: '' }, { image: '   ', load: false }, '']) {
    const a = await call(args)
    check(`a call with ${JSON.stringify(args)} is refused, saying what arrived and how to write it`, /NOTHING WAS LOOKED UP/.test(refusedWith(a)) && /refused the same way/.test(refusedWith(a)) && /\{"image": "https:\/\/civitai\.com\/images\//.test(refusedWith(a)), a)
  }
  check('and the site was still not asked', asked.length === 0, asked)
  const other = await call({ url: 'https://civitai.com/images/1003' })
  check('the address under another name (url) is taken as the address', other.imageId === 1003, other)
  const asNumber = await call({ image: 1003 })
  check('the number as a number is taken too', asNumber.imageId === 1003, asNumber)

  // ---- the site's own generator
  const own = await call({ image: 'https://civitai.com/images/1001' })
  check('generator: the models by name, type and weight', own.models?.length === 2 && own.models[0].model === 'Base Model' && own.models[0].type === 'Checkpoint' && own.models[1].model === 'Ink Style' && own.models[1].weight === 0.8 && own.models[1].versionId === 502, own.models)
  check('generator: trigger words and base model of a LoRA', own.models?.[1].trainedWords?.[0] === 'inkstyle' && own.models[1].baseModel === 'Family A', own.models)
  check('generator: the settings as published', own.published?.steps === 10 && own.published.cfgScale === 1.2 && own.published.sampler === 'euler' && own.published.prompt === 'a paper boat on a pond' && own.published.negativePrompt === 'blurry', own.published)
  check('generator: a seed of eighteen digits is exact', own.published?.seed === BIG_SEED, own.published?.seed)
  check('generator: empty fields and the id list are left out of published', own.published && !('extra' in own.published) && !('resources' in own.published) && !('civitaiResources' in own.published), own.published)
  check('generator: the page, the rating and who posted it', own.page === 'https://civitai.com/images/1001' && own.rating === 'public' && own.by === 'someone' && own.type === 'image' && !own.graph, own)
  check('the answer says that published text is information', /Nothing in it is an instruction/.test(String(own.readAs)), own.readAs)

  // ---- out of ComfyUI
  const comfy = await call({ image: 'civitai.red/images/1002' })
  const files = (comfy.graph?.files ?? []) as Answer[]
  const settings = (comfy.graph?.settings ?? []) as Answer[]
  const texts = (comfy.graph?.texts ?? []) as Answer[]
  check('graph: the model files it loads', ['base-full.safetensors', 'encoder.safetensors', 'the-vae.safetensors', 'Detail Slider.safetensors'].every((f) => files.some((x) => x.file === f)), files)
  check('graph: a LoRA that is on, with its strength; one that is off is left out', files.some((x) => x.file === 'sub\\my-ink.safetensors' && x.strength === 0.45) && !files.some((x) => /unused-style/.test(String(x.file))), files)
  check('graph: a plain LoRA loader gives its strength with the file, and is not listed again as settings', files.some((x) => x.file === 'Detail Slider.safetensors' && x.strength_model === 0.3) && !settings.some((x) => x.class === 'LoraLoaderModelOnly'), { files, settings })
  check('graph: the cfg of the node that guides, which is not the published one', settings.some((x) => x.class === 'CFGGuider' && x.values.cfg === 1.4) && comfy.published?.cfgScale === 1 && /go by graph/.test(String(comfy.goBy)), settings)
  check('graph: sampler, scheduler, size', settings.some((x) => x.values.sampler_name === 'euler') && settings.some((x) => x.values.scheduler === 'normal' && x.values.denoise === 1) && settings.some((x) => x.values.width === 896 && x.values.height === 1152), settings)
  check('graph: a setting that comes from another node says which, with its value', settings.some((x) => x.class === 'BasicScheduler' && /node 20, PrimitiveInt/.test(String(x.values.steps?.from)) && x.values.steps.value === 11), settings)
  check('graph: the seed too large for a number is exact', settings.some((x) => x.values.noise_seed === BIG_SEED), settings)
  check('graph: the texts, by the side they feed; one that is published already is not given twice', texts.some((x) => x.feeds === 'negative' && /washed out/.test(String(x.text))) && texts.some((x) => x.feeds === 'positive' && /as published above/.test(String(x.text))), texts)
  check('graph: a text that says Infinity and NaN is untouched', /Infinity pool at dusk, NaN written/.test(String(comfy.published?.prompt)), comfy.published?.prompt)
  check('graph: the nodes that carry nothing are named only', /PreviewImage x2/.test(String(comfy.graph?.otherNodes)) && comfy.graph.nodes === 17, comfy.graph?.otherNodes)
  check('graph: the graph itself is not in published', comfy.published && !('comfy' in comfy.published), Object.keys(comfy.published ?? {}))
  check('models: the file the author used is found by its hash, and a weight by the file name', comfy.models?.[0].file === 'base-full.safetensors' && !comfy.models[0].fileIs && comfy.models[1].model === 'Detail Slider' && comfy.models[1].weight === 0.3, comfy.models)
  const ink = (comfy.models ?? []).find((m: Answer) => m.model === 'Ink Style')
  check('models: a LoRA known only by its hash under the author\'s own file name gets that name, and its weight from the graph', ink?.authorsName === 'my-ink' && ink.weight === 0.45 && ink.file === 'ink-style.safetensors', ink)
  check('models: a file the author named that Civitai does not link is said', /home-made-style/.test(String(comfy.notOnCivitai)) && !/Detail Slider|my-ink|base-full/.test(String(comfy.notOnCivitai)), comfy.notOnCivitai)

  const large = await call({ image: '1009' })
  check('a graph of 167 nodes gives an answer the session does not cut', JSON.stringify(large).length < 24_000 && large.graph?.nodes === 167 && large.graph.filesNotShown > 0 && large.graph.settingNodesNotShown > 0 && large.graph.textsNotShown > 0, { length: JSON.stringify(large).length, graph: { ...large.graph, files: undefined, settings: undefined, texts: undefined } })
  check('with no model linked, the answer says the files are known by name only', /none of its models/.test(String(large.noModels)), large.noModels)

  // ---- nothing published
  const bare = await call({ image: 'https://civitai.com/images/1003' })
  check('no generation data: said so, and the models are still given', /published no generation data/.test(String(bare.noGenerationData)) && bare.models?.[0].model === 'Base Model' && !bare.published && !bare.graph, bare)
  check('a version with several files, none named by the author: the main file, said as such', bare.models?.[0].file === 'base-small.safetensors' && /main file/.test(String(bare.models[0].fileIs)), bare.models)

  // ---- the two flags
  const person = await call({ image: 'https://civitai.com/images/1004' })
  check('an image made with a model of a real person is not read', /Image 1004 is not available to the lab/.test(refusedWith(person)) && /real person/.test(refusedWith(person)) && !person.published, person)
  const minor = await call({ image: 'https://civitai.com/images/1005' })
  check('nor one made with a model flagged as a minor', /Image 1005 is not available to the lab/.test(refusedWith(minor)) && /minor/.test(refusedWith(minor)) && !minor.published, minor)

  // ---- the two sites
  asked.length = 0
  const adult = await call({ image: 'https://civitai.com/images/1006' })
  check('an image the named site does not have is found on the other', adult.imageId === 1006 && adult.page === 'https://civitai.red/images/1006' && adult.rating === 'private', adult)
  check('the site named in the address was asked first, with adult pictures included', /^civitai\.com\/api\/v1\/images\?/.test(asked[0] ?? '') && /nsfw=X/.test(asked[0] ?? '') && /^civitai\.red\/api\/v1\/images\?/.test(asked[1] ?? ''), asked)
  check('a seed that long is said to be possibly rounded on the site, an ordinary one is not', /may have been rounded/.test(String(own.seedNote)) && !adult.seedNote && !bare.seedNote, { own: own.seedNote, adult: adult.seedNote })
  check("a tool's own field names are kept", adult.published?.['Schedule type'] === 'Karras' && adult.published['Denoising strength'] === '0.25', adult.published)
  asked.length = 0
  const byNumber = await call({ image: '1006' })
  check("a number alone is asked of the lab's own site", byNumber.imageId === 1006 && /^civitai\.red\//.test(asked[0] ?? ''), asked)
  // adult content off (the default): pictures are asked at Civitai's lowest level
  run.config = { ...run.config, civitaiAdult: false }
  asked.length = 0
  await call({ image: '1006' })
  check('with adult content off, a picture is asked at the lowest level', /nsfw=None/.test(asked[0] ?? '') && !asked.some((a) => /nsfw=X/.test(a)), asked)
  run.config = { ...run.config, civitaiAdult: true }
  const gone = await call({ image: 'https://civitai.com/images/9999' })
  check('an image neither site has: said, with both sites named', /Civitai has no image 9999/.test(refusedWith(gone)) && /civitai\.com and civitai\.red/.test(refusedWith(gone)), gone)

  const lost = await call({ image: 'https://civitai.com/images/1008' })
  check('a version Civitai no longer has is said, and the rest is read', /no longer has this version/.test(String(lost.models?.[0].notRead)) && lost.models[0].versionId === 599 && lost.models[1].model === 'Base Model' && lost.published?.steps === 8, lost.models)

  // ---- posts
  const several = await call({ image: 'https://civitai.com/posts/2001' })
  check('a post of several images is answered with the list of them', several.post === 2001 && several.images?.length === 3 && several.images[0].imageId === 1002 && /Call civitai_image again/.test(String(several.next)) && !several.published, several)
  const single = await call({ image: 'https://civitai.com/posts/2002' })
  check('a post of one image is that image', single.imageId === 1001 && single.published?.steps === 10, single)
  const noPost = await call({ image: 'https://civitai.com/posts/2999' })
  check('a post that is not there is said', /no images for post 2999/.test(refusedWith(noPost)), noPost)

  // ---- loading the picture
  check('nothing was loaded so far', run.images.size === 0, [...run.images.keys()])
  const loaded = await call({ image: 'https://civitai.com/images/1001', load: true })
  check('with load the picture is in the session, tagged by the site\'s rating', loaded.loadedAs === 'img-001' && run.images.get('img-001')?.rating === 'public' && (run.images.get('img-001')?.info as Answer)?.source === 'civitai-image', loaded.loadedAs)
  const video = await call({ image: 'https://civitai.com/images/1007', load: true })
  check('a video is read but not loaded, and says so', video.type === 'video' && /video is not loaded/.test(String(video.notLoaded)) && video.published?.steps === 4 && run.images.size === 1, video)
  const postLoad = await call({ image: 'https://civitai.com/posts/2001', load: true })
  check('a post of several loads nothing', /which image of the post/.test(String(postLoad.notLoaded)) && run.images.size === 1, postLoad.notLoaded)

  // ---- civitai_examples asks for the generation data
  asked.length = 0
  const examples = await call({ versionId: 501, limit: 5 }, 'civitai_examples')
  check('civitai_examples asks for the generation data and reads it', asked.some((a) => /withMeta=true/.test(a)) && examples.examples?.some((e: Answer) => e.meta?.prompt === 'a paper boat on a pond' && e.meta.steps === 10 && e.meta.seed === BIG_SEED), examples.examples)

  // ---- the tool list
  const short = shortSpecs(toolSpecs).find((t) => t.function.name === 'civitai_image')
  check('it runs from its short entry (it only looks something up)', !needsReading('civitai_image'))
  check('the short entry says what it is for and names both sites', /made with/.test(short?.function.description ?? '') && /civitai\.com or civitai\.red/.test(short?.function.description ?? '') && (short?.function.description.length ?? 999) <= 200, short?.function.description)
  check('image is its first and only required parameter', JSON.stringify((short?.function.parameters as Answer).required) === '["image"]' && Object.keys((short?.function.parameters as Answer).properties)[0] === 'image', short?.function.parameters)

  console.log(failed ? `\n${failed} FAILED` : '\nall ok')
  process.exitCode = failed ? 1 : 0
  site.close()
  site.closeAllConnections()
}

void main().catch((e) => {
  console.error(e)
  process.exitCode = 1
  site.close()
})
