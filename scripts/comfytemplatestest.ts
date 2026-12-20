/**
 * comfy_templates and the machine facts of list_models, on a made-up ComfyUI: its list of templates
 * (partner templates and apps left out, search, kinds), one template turned from the editor's format
 * into an API graph (a subgraph unfolded with plain ids, its promoted values, links through a reroute
 * and a bypassed node, a muted node left out, a seed's control value and an upload button skipped, a
 * value the template was saved without given its default), its model files with whether each is
 * installed and a download entry, its notes, and its plan (the prompt on the text that reaches the
 * sampler and not on a language model's instructions, the switch of a prompt enhancer turned around
 * it, seed and size; {{reference}} on an edit template's LoadImage, {{image}} on a video template's).
 * On a video template also {{frames}} on what takes the frame count and {{fps}} on the number every
 * frame rate is given, with where its sound comes from. File sizes come from (a made-up) Hugging Face,
 * with the total still to download. Saving it lays the plan on it, leaves out the enhancer and the
 * text preview, keeps the template's own texts and refuses a text that is not the template's; the
 * pictures guide belongs to the tool, and the guides tell the lab to say times only as measured. The
 * lab has no limit on the size of a download any more.
 * All data is made up; the template is written here, not ComfyUI's.
 * Run: SCENECHAT_DATA=<an empty scratch folder> npx tsx scripts/comfytemplatestest.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

const DATA = process.env.SCENECHAT_DATA ?? ''
if (!DATA || !/scratchpad/i.test(DATA)) throw new Error('Run this on a scratch data folder (SCENECHAT_DATA).')

let failed = 0
const check = (what: string, ok: boolean, detail?: unknown): void => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 900)}`}`)
}

// ---------- the made-up ComfyUI ----------

const COMBO = (options: string[], extra: Record<string, unknown> = {}): unknown[] => [options, extra]
const OBJECT_INFO: Record<string, unknown> = {
  UNETLoader: { input: { required: { unet_name: COMBO(['demo-unet.safetensors']), weight_dtype: COMBO(['default', 'fp8']) } }, input_order: { required: ['unet_name', 'weight_dtype'] }, output: ['MODEL'] },
  CLIPLoader: { input: { required: { clip_name: COMBO(['demo-encoder.safetensors']), type: COMBO(['demo', 'other']) } }, input_order: { required: ['clip_name', 'type'] }, output: ['CLIP'] },
  VAELoader: { input: { required: { vae_name: COMBO(['demo-vae.safetensors']) } }, output: ['VAE'] },
  CLIPTextEncode: { input: { required: { text: ['STRING', { multiline: true }], clip: ['CLIP', {}] } }, input_order: { required: ['text', 'clip'] }, output: ['CONDITIONING'] },
  KSampler: {
    input: { required: { model: ['MODEL', {}], seed: ['INT', { control_after_generate: true }], steps: ['INT', {}], cfg: ['FLOAT', {}], sampler_name: COMBO(['euler', 'er_sde']), scheduler: COMBO(['simple', 'normal']), positive: ['CONDITIONING', {}], negative: ['CONDITIONING', {}], latent_image: ['LATENT', {}], denoise: ['FLOAT', { default: 1 }] } },
    input_order: { required: ['model', 'seed', 'steps', 'cfg', 'sampler_name', 'scheduler', 'positive', 'negative', 'latent_image', 'denoise'] },
    output: ['LATENT']
  },
  EmptyLatentImage: { input: { required: { width: ['INT', {}], height: ['INT', {}], batch_size: ['INT', {}] } }, input_order: { required: ['width', 'height', 'batch_size'] }, output: ['LATENT'] },
  VAEDecode: { input: { required: { samples: ['LATENT', {}], vae: ['VAE', {}] } }, output: ['IMAGE'] },
  VAEEncode: { input: { required: { pixels: ['IMAGE', {}], vae: ['VAE', {}] } }, output: ['LATENT'] },
  SaveImage: { input: { required: { images: ['IMAGE', {}], filename_prefix: ['STRING', {}] } }, input_order: { required: ['images', 'filename_prefix'] }, output: [], output_node: true },
  LoadImage: { input: { required: { image: COMBO(['example.png'], { image_upload: true }) } }, output: ['IMAGE', 'MASK'] },
  PrimitiveStringMultiline: { input: { required: { value: ['STRING', { multiline: true }] } }, output: ['STRING'] },
  PrimitiveBoolean: { input: { required: { value: ['BOOLEAN', {}] } }, output: ['BOOLEAN'] },
  TextGenerateDemo: { input: { required: { clip: ['CLIP', {}], prompt: ['STRING', {}], max_length: ['INT', {}] }, optional: { system_prompt: ['STRING', { forceInput: true }] } }, input_order: { required: ['clip', 'prompt', 'max_length'], optional: ['system_prompt'] }, output: ['STRING'] },
  ComfySwitchNode: { input: { required: { switch: ['BOOLEAN', {}] }, optional: { on_false: ['COMFY_MATCHTYPE_V3', {}], on_true: ['COMFY_MATCHTYPE_V3', {}] } }, input_order: { required: ['switch'], optional: ['on_false', 'on_true'] }, output: ['COMFY_MATCHTYPE_V3'] },
  PreviewAny: { input: { required: { source: ['*', {}] } }, output: ['STRING'], output_node: true },
  // an input the node gained after the template was saved: its default stands
  ModelShiftDemo: { input: { required: { model: ['MODEL', {}], shift: ['FLOAT', {}], mode: COMBO(['flow', 'eps']) } }, input_order: { required: ['model', 'shift', 'mode'] }, output: ['MODEL'] },
  ModelNoopDemo: { input: { required: { model: ['MODEL', {}] } }, output: ['MODEL'] },
  ImageScaleDemo: { input: { required: { image: ['IMAGE', {}], megapixels: ['FLOAT', {}] } }, input_order: { required: ['image', 'megapixels'] }, output: ['IMAGE'] },
  PrimitiveInt: { input: { required: { value: ['INT', {}] } }, output: ['INT'] },
  DemoImageToVideo: { input: { required: { positive: ['CONDITIONING', {}], image: ['IMAGE', {}], width: ['INT', {}], height: ['INT', {}], length: ['INT', {}] } }, input_order: { required: ['positive', 'image', 'width', 'height', 'length'] }, output: ['IMAGE'] },
  DemoAudioMaker: { input: { required: { length: ['INT', {}], frame_rate: ['INT', {}] } }, input_order: { required: ['length', 'frame_rate'] }, output: ['AUDIO'] },
  CreateVideo: { input: { required: { images: ['IMAGE', {}], fps: ['FLOAT', {}] }, optional: { audio: ['AUDIO', {}] } }, input_order: { required: ['images', 'fps'], optional: ['audio'] }, output: ['VIDEO'] },
  SaveVideo: { input: { required: { video: ['VIDEO', {}], filename_prefix: ['STRING', {}] } }, input_order: { required: ['video', 'filename_prefix'] }, output: [], output_node: true }
}

const hfUrl = (repo: string, path: string): string => `https://huggingface.co/${repo}/resolve/main/${path}`
const INSTRUCTIONS = 'You are a writer of picture prompts for a made-up model. ' + 'Describe the scene in more detail. '.repeat(10)
const EXAMPLE = 'A made-up example: a red bicycle leaning on a white fence in the afternoon light, with a small dog beside it.'

/** A made-up text-to-picture template in the editor's format: a subgraph with a prompt enhancer, a reroute, a bypassed and a muted node. */
const T2I = {
  nodes: [
    { id: 9, type: 'SaveImage', mode: 0, inputs: [{ name: 'images', type: 'IMAGE', link: 1 }], widgets_values: ['demo_t2i'] },
    { id: 18, type: 'sub-t2i', mode: 0, inputs: [{ name: 'text', type: 'STRING', widget: { name: 'text' }, link: null }], outputs: [{ name: 'IMAGE', type: 'IMAGE', links: [1] }], widgets_values: [EXAMPLE, 'worst quality', 777, 12] },
    { id: 21, type: 'MarkdownNote', mode: 0, widgets_values: ['## Demo model\nThe made-up model makes 1 megapixel pictures.'] }
  ],
  links: [[1, 18, 0, 9, 0, 'IMAGE']],
  definitions: {
    subgraphs: [
      {
        id: 'sub-t2i',
        name: 'Text to Image (Demo)',
        inputs: [
          { name: 'value', type: 'STRING', linkIds: [101] },
          { name: 'text', type: 'STRING', linkIds: [102] },
          { name: 'seed', type: 'INT', linkIds: [103] },
          { name: 'steps', type: 'INT', linkIds: [104] }
        ],
        outputs: [{ name: 'IMAGE', type: 'IMAGE', linkIds: [120] }],
        nodes: [
          { id: 1, type: 'UNETLoader', mode: 0, widgets_values: ['demo-unet.safetensors', 'default'], properties: { models: [{ name: 'demo-unet.safetensors', url: hfUrl('Comfy-Org/Demo', 'split_files/diffusion_models/demo-unet.safetensors'), directory: 'diffusion_models' }] } },
          { id: 2, type: 'CLIPLoader', mode: 0, widgets_values: ['demo-encoder.safetensors', 'demo'], properties: { models: [{ name: 'demo-encoder.safetensors', url: hfUrl('Comfy-Org/Demo', 'split_files/text_encoders/demo-encoder.safetensors'), directory: 'text_encoders' }] } },
          { id: 3, type: 'VAELoader', mode: 0, widgets_values: ['demo-vae.safetensors'], properties: { models: [{ name: 'demo-vae.safetensors', url: hfUrl('Comfy-Org/Demo', 'split_files/vae/demo-vae.safetensors'), directory: 'vae' }] } },
          { id: 30, type: 'CLIPLoader', mode: 0, widgets_values: ['demo-enhancer.safetensors', 'demo'], properties: { models: [{ name: 'demo-enhancer.safetensors', url: hfUrl('Comfy-Org/Demo', 'split_files/text_encoders/demo-enhancer.safetensors'), directory: 'text_encoders' }] } },
          { id: 17, type: 'PrimitiveStringMultiline', mode: 0, inputs: [{ name: 'value', type: 'STRING', widget: { name: 'value' }, link: 101 }], outputs: [{ name: 'STRING', type: 'STRING', links: [110, 111] }], widgets_values: ['placeholder inside'] },
          { id: 14, type: 'PrimitiveStringMultiline', mode: 0, outputs: [{ name: 'STRING', type: 'STRING', links: [112] }], widgets_values: [INSTRUCTIONS] },
          { id: 27, type: 'TextGenerateDemo', mode: 0, inputs: [{ name: 'clip', type: 'CLIP', link: 113 }, { name: 'system_prompt', type: 'STRING', link: 112 }, { name: 'prompt', type: 'STRING', widget: { name: 'prompt' }, link: 111 }], outputs: [{ name: 'STRING', type: 'STRING', links: [114] }], widgets_values: ['', 512] },
          { id: 16, type: 'ComfySwitchNode', mode: 0, inputs: [{ name: 'on_false', type: 'STRING', link: 110 }, { name: 'on_true', type: 'STRING', link: 114 }, { name: 'switch', type: 'BOOLEAN', widget: { name: 'switch' }, link: null }], outputs: [{ name: 'output', type: 'STRING', links: [115, 116] }], widgets_values: [true] },
          { id: 13, type: 'PreviewAny', mode: 0, inputs: [{ name: 'source', type: '*', link: 116 }], widgets_values: ['what it showed last', null] },
          { id: 4, type: 'CLIPTextEncode', mode: 0, inputs: [{ name: 'clip', type: 'CLIP', link: 117 }, { name: 'text', type: 'STRING', widget: { name: 'text' }, link: 115 }], outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING', links: [118] }], widgets_values: [''] },
          { id: 5, type: 'CLIPTextEncode', mode: 0, inputs: [{ name: 'clip', type: 'CLIP', link: 119 }, { name: 'text', type: 'STRING', widget: { name: 'text' }, link: 102 }], outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING', links: [121] }], widgets_values: ['blurry'] },
          // bypassed: what reads it reads the model it was given
          { id: 40, type: 'ModelNoopDemo', mode: 4, inputs: [{ name: 'model', type: 'MODEL', link: 122 }], outputs: [{ name: 'MODEL', type: 'MODEL', links: [123] }] },
          { id: 11, type: 'ModelShiftDemo', mode: 0, inputs: [{ name: 'model', type: 'MODEL', link: 123 }], outputs: [{ name: 'MODEL', type: 'MODEL', links: [124] }], widgets_values: [3] },
          // muted: left out
          { id: 41, type: 'ImageScaleDemo', mode: 2, inputs: [{ name: 'image', type: 'IMAGE', link: null }], widgets_values: [1] },
          { id: 6, type: 'EmptyLatentImage', mode: 0, outputs: [{ name: 'LATENT', type: 'LATENT', links: [125] }], widgets_values: [1024, 1024, 1] },
          { id: 7, type: 'KSampler', mode: 0, inputs: [{ name: 'model', type: 'MODEL', link: 124 }, { name: 'positive', type: 'CONDITIONING', link: 118 }, { name: 'negative', type: 'CONDITIONING', link: 121 }, { name: 'latent_image', type: 'LATENT', link: 125 }, { name: 'seed', type: 'INT', widget: { name: 'seed' }, link: 103 }, { name: 'steps', type: 'INT', widget: { name: 'steps' }, link: 104 }], outputs: [{ name: 'LATENT', type: 'LATENT', links: [126] }], widgets_values: [0, 'randomize', 20, 2.5, 'er_sde', 'simple', 1] },
          { id: 50, type: 'Reroute', mode: 0, inputs: [{ name: '', type: '*', link: 127 }], outputs: [{ name: '', type: 'VAE', links: [128] }] },
          { id: 8, type: 'VAEDecode', mode: 0, inputs: [{ name: 'samples', type: 'LATENT', link: 126 }, { name: 'vae', type: 'VAE', link: 128 }], outputs: [{ name: 'IMAGE', type: 'IMAGE', links: [120] }] }
        ],
        links: [
          { id: 101, origin_id: -10, origin_slot: 0, target_id: 17, target_slot: 0, type: 'STRING' },
          { id: 102, origin_id: -10, origin_slot: 1, target_id: 5, target_slot: 1, type: 'STRING' },
          { id: 103, origin_id: -10, origin_slot: 2, target_id: 7, target_slot: 4, type: 'INT' },
          { id: 104, origin_id: -10, origin_slot: 3, target_id: 7, target_slot: 5, type: 'INT' },
          { id: 110, origin_id: 17, origin_slot: 0, target_id: 16, target_slot: 0, type: 'STRING' },
          { id: 111, origin_id: 17, origin_slot: 0, target_id: 27, target_slot: 2, type: 'STRING' },
          { id: 112, origin_id: 14, origin_slot: 0, target_id: 27, target_slot: 1, type: 'STRING' },
          { id: 113, origin_id: 30, origin_slot: 0, target_id: 27, target_slot: 0, type: 'CLIP' },
          { id: 114, origin_id: 27, origin_slot: 0, target_id: 16, target_slot: 1, type: 'STRING' },
          { id: 115, origin_id: 16, origin_slot: 0, target_id: 4, target_slot: 1, type: 'STRING' },
          { id: 116, origin_id: 16, origin_slot: 0, target_id: 13, target_slot: 0, type: 'STRING' },
          { id: 117, origin_id: 2, origin_slot: 0, target_id: 4, target_slot: 0, type: 'CLIP' },
          { id: 118, origin_id: 4, origin_slot: 0, target_id: 7, target_slot: 1, type: 'CONDITIONING' },
          { id: 119, origin_id: 2, origin_slot: 0, target_id: 5, target_slot: 0, type: 'CLIP' },
          { id: 120, origin_id: 8, origin_slot: 0, target_id: -20, target_slot: 0, type: 'IMAGE' },
          { id: 121, origin_id: 5, origin_slot: 0, target_id: 7, target_slot: 2, type: 'CONDITIONING' },
          { id: 122, origin_id: 1, origin_slot: 0, target_id: 40, target_slot: 0, type: 'MODEL' },
          { id: 123, origin_id: 40, origin_slot: 0, target_id: 11, target_slot: 0, type: 'MODEL' },
          { id: 124, origin_id: 11, origin_slot: 0, target_id: 7, target_slot: 0, type: 'MODEL' },
          { id: 125, origin_id: 6, origin_slot: 0, target_id: 7, target_slot: 3, type: 'LATENT' },
          { id: 126, origin_id: 7, origin_slot: 0, target_id: 8, target_slot: 0, type: 'LATENT' },
          { id: 127, origin_id: 3, origin_slot: 0, target_id: 50, target_slot: 0, type: 'VAE' },
          { id: 128, origin_id: 50, origin_slot: 0, target_id: 8, target_slot: 1, type: 'VAE' }
        ]
      }
    ]
  }
}

/** A made-up edit template, flat: a LoadImage with its upload button's value. */
const EDIT = {
  nodes: [
    { id: 1, type: 'UNETLoader', mode: 0, widgets_values: ['demo-unet.safetensors', 'default'] },
    { id: 2, type: 'CLIPLoader', mode: 0, widgets_values: ['demo-encoder.safetensors', 'demo'] },
    { id: 3, type: 'VAELoader', mode: 0, widgets_values: ['demo-vae.safetensors'] },
    { id: 8, type: 'LoadImage', mode: 0, outputs: [{ name: 'IMAGE', type: 'IMAGE', links: [10] }], widgets_values: ['example.png', 'image'] },
    { id: 11, type: 'VAEEncode', mode: 0, inputs: [{ name: 'pixels', type: 'IMAGE', link: 10 }, { name: 'vae', type: 'VAE', link: 11 }] },
    { id: 4, type: 'CLIPTextEncode', mode: 0, inputs: [{ name: 'clip', type: 'CLIP', link: 1 }], widgets_values: ['Make the fence blue.'] },
    { id: 5, type: 'CLIPTextEncode', mode: 0, inputs: [{ name: 'clip', type: 'CLIP', link: 2 }], widgets_values: [''] },
    { id: 6, type: 'EmptyLatentImage', mode: 0, widgets_values: [1024, 1024, 1] },
    { id: 7, type: 'KSampler', mode: 0, inputs: [{ name: 'model', type: 'MODEL', link: 3 }, { name: 'positive', type: 'CONDITIONING', link: 4 }, { name: 'negative', type: 'CONDITIONING', link: 5 }, { name: 'latent_image', type: 'LATENT', link: 12 }], widgets_values: [5, 'fixed', 20, 4, 'euler', 'normal', 1] },
    { id: 9, type: 'VAEDecode', mode: 0, inputs: [{ name: 'samples', type: 'LATENT', link: 7 }, { name: 'vae', type: 'VAE', link: 8 }] },
    { id: 10, type: 'SaveImage', mode: 0, inputs: [{ name: 'images', type: 'IMAGE', link: 9 }], widgets_values: ['demo_edit'] }
  ],
  links: [
    [1, 2, 0, 4, 0, 'CLIP'],
    [2, 2, 0, 5, 0, 'CLIP'],
    [3, 1, 0, 7, 0, 'MODEL'],
    [4, 4, 0, 7, 1, 'CONDITIONING'],
    [5, 5, 0, 7, 2, 'CONDITIONING'],
    [6, 6, 0, 7, 3, 'LATENT'],
    [7, 7, 0, 9, 0, 'LATENT'],
    [8, 3, 0, 9, 1, 'VAE'],
    [9, 9, 0, 10, 0, 'IMAGE'],
    [10, 8, 0, 11, 0, 'IMAGE'],
    [11, 3, 0, 11, 1, 'VAE'],
    [12, 11, 0, 7, 3, 'LATENT']
  ]
}

/** A made-up image-to-video template: its length in its video node and its sound maker, its frame rate from one primitive, sound made with the pictures. */
const VIDEO = {
  nodes: [
    { id: 1, type: 'CLIPLoader', mode: 0, widgets_values: ['demo-encoder.safetensors', 'demo'] },
    { id: 2, type: 'CLIPTextEncode', mode: 0, inputs: [{ name: 'clip', type: 'CLIP', link: 1 }], outputs: [{ name: 'CONDITIONING', type: 'CONDITIONING', links: [2] }], widgets_values: ['A made-up example: the dog runs along the fence.'] },
    { id: 3, type: 'LoadImage', mode: 0, outputs: [{ name: 'IMAGE', type: 'IMAGE', links: [3] }], widgets_values: ['example.png', 'image'] },
    { id: 4, type: 'PrimitiveInt', mode: 0, outputs: [{ name: 'INT', type: 'INT', links: [4, 5] }], widgets_values: [24, 'fixed'] },
    { id: 5, type: 'DemoImageToVideo', mode: 0, inputs: [{ name: 'positive', type: 'CONDITIONING', link: 2 }, { name: 'image', type: 'IMAGE', link: 3 }], outputs: [{ name: 'IMAGE', type: 'IMAGE', links: [6] }], widgets_values: [768, 512, 121] },
    { id: 6, type: 'DemoAudioMaker', mode: 0, inputs: [{ name: 'frame_rate', type: 'INT', widget: { name: 'frame_rate' }, link: 5 }], outputs: [{ name: 'AUDIO', type: 'AUDIO', links: [7] }], widgets_values: [121, 24] },
    { id: 7, type: 'CreateVideo', mode: 0, inputs: [{ name: 'images', type: 'IMAGE', link: 6 }, { name: 'audio', type: 'AUDIO', link: 7 }, { name: 'fps', type: 'FLOAT', widget: { name: 'fps' }, link: 4 }], outputs: [{ name: 'VIDEO', type: 'VIDEO', links: [8] }], widgets_values: [24] },
    { id: 8, type: 'SaveVideo', mode: 0, inputs: [{ name: 'video', type: 'VIDEO', link: 8 }], widgets_values: ['demo_video'] }
  ],
  links: [
    [1, 1, 0, 2, 0, 'CLIP'],
    [2, 2, 0, 5, 0, 'CONDITIONING'],
    [3, 3, 0, 5, 1, 'IMAGE'],
    [4, 4, 0, 7, 2, 'INT'],
    [5, 4, 0, 6, 1, 'INT'],
    [6, 5, 0, 7, 0, 'IMAGE'],
    [7, 6, 0, 7, 1, 'AUDIO'],
    [8, 7, 0, 8, 0, 'VIDEO']
  ]
}

/** What the made-up Hugging Face says each file of the templates comes to. */
const HF_SIZES: Record<string, number> = {
  'split_files/diffusion_models/demo-unet.safetensors': 9.5e9,
  'split_files/text_encoders/demo-encoder.safetensors': 4.25e9,
  'split_files/text_encoders/demo-enhancer.safetensors': 6e9,
  'split_files/vae/demo-vae.safetensors': 0.25e9
}
let hfCalls = 0

const INDEX = [
  {
    title: 'Image',
    type: 'image',
    templates: [
      { name: 'image_demo_t2i', title: 'Demo: Text to Image', description: 'A made-up model.', tags: ['Text to Image'], models: ['Demo'], size: 12.4e9, openSource: true },
      { name: 'image_demo_edit', title: 'Demo: Image Edit', description: 'A made-up edit.', tags: ['Image Edit'], models: ['Demo'], size: 9e9, openSource: true, io: { inputs: [{ nodeType: 'LoadImage', mediaType: 'image' }] } },
      { name: 'api_demo_cloud', title: 'Cloud Demo', tags: ['API', 'Text to Image'], openSource: false },
      { name: 'image_demo_app', title: 'Demo App', isApp: true }
    ]
  },
  { title: 'Video', type: 'video', templates: [{ name: 'video_demo_i2v', title: 'Demo: Image to Video', tags: ['Image to Video', 'Video'], models: ['Demo Video'], size: 20e9 }] }
]

let comfyCalls = 0
function serve(): Promise<Server> {
  const s = createServer((req, res) => {
    comfyCalls++
    const url = req.url ?? ''
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (url === '/system_stats')
      return send(200, { system: { ram_total: 64 * 1024 ** 3, ram_free: 40 * 1024 ** 3, comfyui_version: '9.9.9' }, devices: [{ name: 'cuda:0 Made-up Card 16G : cudaMallocAsync', type: 'cuda', vram_total: 16 * 1024 ** 3, vram_free: 15 * 1024 ** 3 }] })
    if (url === '/queue') return send(200, { queue_running: [], queue_pending: [] })
    if (url === '/object_info') return send(200, OBJECT_INFO)
    if (url.startsWith('/object_info/')) {
      const k = decodeURIComponent(url.slice('/object_info/'.length))
      return send(200, OBJECT_INFO[k] ? { [k]: OBJECT_INFO[k] } : {})
    }
    if (url === '/templates/index.json') return send(200, INDEX)
    if (url === '/templates/image_demo_t2i.json') return send(200, T2I)
    if (url === '/templates/image_demo_edit.json') return send(200, EDIT)
    if (url === '/templates/video_demo_i2v.json') return send(200, VIDEO)
    // the made-up Hugging Face: a folder's listing with sizes
    const tree = /^\/api\/models\/Comfy-Org\/Demo\/tree\/main\/([^?]+)/.exec(url)
    if (tree) {
      hfCalls++
      const dir = decodeURIComponent(tree[1])
      return send(200, Object.entries(HF_SIZES).filter(([p]) => p.startsWith(`${dir}/`)).map(([path, size]) => ({ type: 'file', path, size: 1000, lfs: { size, oid: 'a'.repeat(64) } })))
    }
    if (url === '/models/diffusion_models') return send(200, ['demo-unet.safetensors'])
    if (url.startsWith('/models/')) return send(200, [])
    return send(404, { error: 'not here' })
  })
  return new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(s)))
}

async function main(): Promise<void> {
  const comfy = await serve()
  const url = `http://127.0.0.1:${(comfy.address() as AddressInfo).port}`
  mkdirSync(join(DATA, 'library'), { recursive: true })
  writeFileSync(join(DATA, 'library', 'settings.json'), JSON.stringify({ comfy: { url, autoStart: false } }))
  // Hugging Face is the made-up one too (read when the module loads)
  process.env.HF_ENDPOINT = url
  const store = await import('../src/server/store')
  const read = await store.getSettings()
  if (read.comfy.url !== url) throw new Error(`The scratch settings were not read back (ComfyUI at ${read.comfy.url}): stopping before anything reaches a real ComfyUI.`)

  const { runBare } = await import('../src/lab/tools')
  type Run = import('../src/lab/tools').Run
  const { loadConfig } = await import('../src/lab/config')
  const graphs = await import('../src/lab/graph')
  const { GUIDES, guideOf } = await import('../src/lab/guides')
  const dir = join(DATA, 'lab-run')
  mkdirSync(dir, { recursive: true })
  const run = { id: 'test-run', dir, config: { ...(await loadConfig()), maxRenders: 50 }, model: 'test', signal: new AbortController().signal, images: new Map(), renders: 0 } as unknown as Run
  const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, any>> => {
    try {
      return (await runBare(name, args, run)) as Record<string, any>
    } catch (e) {
      return { threw: e instanceof Error ? e.message : String(e) }
    }
  }

  // ---- the list
  const list = await call('comfy_templates', {})
  const names = (list.templates ?? []).map((t: any) => t.name)
  check('the list: the image templates that run on this PC, the partner template and the app left out and counted', JSON.stringify(names) === JSON.stringify(['image_demo_t2i', 'image_demo_edit']) && /2 more are partner templates/.test(list.leftOut ?? ''), list)
  check('the list: what the files come to in GB, and a template that takes a picture says so', list.templates?.[0]?.downloadGB === 12.4 && list.templates?.[1]?.takesPicture === true && !list.templates?.[0]?.takesPicture, list.templates)
  const edit = await call('comfy_templates', { search: 'edit' })
  check('search narrows the list', edit.found === 1 && edit.templates?.[0]?.name === 'image_demo_edit', edit)
  const video = await call('comfy_templates', { kind: 'video' })
  check('kind video lists the video templates', video.found === 1 && video.templates?.[0]?.name === 'video_demo_i2v', video)

  // ---- one template
  const t = await call('comfy_templates', { name: 'image_demo_t2i' })
  const n = t.nodes ?? {}
  const byClass = (c: string): [string, any][] => Object.entries(n).filter(([, x]: [string, any]) => x.class_type === c) as [string, any][]
  check('no error', !t.threw, t.threw)
  check('the subgraph is unfolded, with plain ids (18007 for node 7 inside node 18)', !!n['18007'] && n['18007'].class_type === 'KSampler' && Object.keys(n).every((id) => /^\d+$/.test(id)), Object.keys(n))
  const ks = n['18007']?.inputs ?? {}
  check("the subgraph node's values reach the nodes inside (seed 777, steps 12), and the seed's control value is skipped", ks.seed === 777 && ks.steps === 12 && ks.cfg === 2.5 && ks.sampler_name === 'er_sde' && ks.scheduler === 'simple' && ks.denoise === 1, ks)
  check('the negative takes the value given on the subgraph node', n['18005']?.inputs?.text === 'worst quality', n['18005'])
  check('a link through a bypassed node reaches what it was given; through a reroute, what fed the reroute', JSON.stringify(n['18011']?.inputs?.model) === JSON.stringify(['18001', 0]) && JSON.stringify(n['18008']?.inputs?.vae) === JSON.stringify(['18003', 0]), { shift: n['18011'], decode: n['18008'] })
  check('bypassed, muted, reroute and note nodes are not in the graph', !n['18040'] && !n['18041'] && !n['18050'] && !byClass('MarkdownNote').length, Object.keys(n))
  check('a value the template was saved without takes the input default (the first choice)', n['18011']?.inputs?.shift === 3 && n['18011']?.inputs?.mode === 'flow', n['18011'])
  check('the top node reads the output of the node inside', JSON.stringify(n['9']?.inputs?.images) === JSON.stringify(['18008', 0]), n['9'])
  const models = Object.fromEntries((t.models ?? []).map((m: any) => [m.name, m]))
  check('model files: installed or not, from the folders ComfyUI lists', models['demo-unet.safetensors']?.installed === true && models['demo-vae.safetensors']?.installed === false, t.models)
  check('a file not installed has a download_start entry with the repository, the path and the folder', JSON.stringify(models['demo-vae.safetensors']?.download) === JSON.stringify({ id: 'demo-vae', repo: 'Comfy-Org/Demo', path: 'split_files/vae/demo-vae.safetensors', dest: 'vae' }), models['demo-vae.safetensors'])
  check("the enhancer's file is marked as not needed once the plan turns the enhancer off", !!models['demo-enhancer.safetensors']?.notNeeded && !models['demo-encoder.safetensors']?.notNeeded, t.models)
  check('each file has its size from Hugging Face, one listing per folder', models['demo-unet.safetensors']?.GB === 9.5 && models['demo-vae.safetensors']?.GB === 0.3 && hfCalls === 3, { models: t.models, hfCalls })
  check('toDownloadGB: what the saved workflow needs that is not installed, without the enhancer', t.toDownloadGB === 4.5, { toDownloadGB: t.toDownloadGB, models: t.models })
  check("the template's note comes along", (t.notes ?? []).some((x: string) => /Demo model/.test(x)), t.notes)
  const set = t.plan?.set ?? {}
  check('plan: {{prompt}} on the text that reaches the sampler, not on the instructions of the language model', set['18017.value'] === '{{prompt}}' && !Object.keys(set).includes('18014.value') && Object.values(set).filter((v) => v === '{{prompt}}').length === 1, set)
  check('plan: the negative, the seed and the size', set['18005.text'] === '{{negative}}' && set['18007.seed'] === '{{seed}}' && set['18006.width'] === '{{width}}' && set['18006.height'] === '{{height}}', set)
  check("plan: the prompt enhancer's switch is turned around it, and a note says so", set['18016.switch'] === false && (t.plan?.notes ?? []).some((x: string) => /prompt enhancer/.test(x)), t.plan)
  check('plan: steps, guidance and model files stay as the template has them', !Object.keys(set).some((k) => /steps|cfg|sampler|scheduler|unet|clip_name|vae_name/.test(k)), set)

  // ---- saving it
  const saved = await call('comfy_templates', { name: 'image_demo_t2i', save_as: 'demo-t2i' })
  check('saved, with the placeholders of the plan', saved.saved === 'demo-t2i' && JSON.stringify([...(saved.placeholders ?? [])].sort()) === JSON.stringify(['height', 'negative', 'prompt', 'seed', 'width']), saved)
  const wf = await graphs.loadWorkflow('demo-t2i').catch(() => undefined)
  const classes = Object.values(wf?.graph ?? {}).map((x) => x.class_type)
  check('saved without the enhancer, its instructions, its file and the text preview', !!wf && !classes.includes('TextGenerateDemo') && !classes.includes('PreviewAny') && !JSON.stringify(wf.graph).includes('You are a writer') && !JSON.stringify(wf.graph).includes('demo-enhancer') && (saved.leftOut ?? 0) >= 4, { classes, leftOut: saved.leftOut })
  check('the switch keeps the side it takes and nothing of the other', !!wf && wf.graph['18016']?.inputs?.switch === false && !('on_true' in (wf.graph['18016']?.inputs ?? {})) && JSON.stringify(wf.graph['18016']?.inputs?.on_false) === JSON.stringify(['18017', 0]), wf?.graph['18016'])
  check('the answer says what to do next and what is not installed', /run_graph with workflow "demo-t2i"/.test(saved.next ?? '') && /set_app_settings workflow/.test(saved.next ?? '') && (saved.notInstalled ?? []).some((m: any) => m.name === 'demo-vae.safetensors'), saved)
  const kept = await call('comfy_templates', { name: 'image_demo_t2i', save_as: 'demo-t2i-raw', plan: false, set: { '18017.value': '{{prompt}}' } })
  check("the template's own texts may stay in a saved workflow (plan false: its negative and its enhancer kept)", kept.saved === 'demo-t2i-raw', kept)
  const foreign = await call('comfy_templates', { name: 'image_demo_t2i', save_as: 'demo-t2i-text', set: { '18005.text': 'some words of a prompt that are not the template its own text' } })
  check('a text that is not the template\'s is refused in a saved workflow, as save_workflow refuses it', /holds text/.test(foreign.threw ?? ''), foreign)
  const noName = await call('comfy_templates', { save_as: 'x-y' })
  check('save_as without name is refused in words, nothing saved', /give name too/.test(noName.threw ?? ''), noName)
  const partner = await call('comfy_templates', { name: 'api_demo_cloud' })
  check('a partner template is refused', /partner template/.test(partner.threw ?? ''), partner)
  const unknown = await call('comfy_templates', { name: 'image_demo_nothing' })
  check('a template ComfyUI does not have is refused, with the near ones', /no template "image_demo_nothing"/.test(unknown.threw ?? '') && /image_demo_t2i/.test(unknown.threw ?? ''), unknown)

  // ---- edit and video templates
  const e = await call('comfy_templates', { name: 'image_demo_edit' })
  check("an edit template: the upload button's value is skipped, and plan puts {{reference}} on its LoadImage", e.nodes?.['8']?.inputs?.image === 'example.png' && Object.keys(e.nodes?.['8']?.inputs ?? {}).length === 1 && e.plan?.set?.['8.image'] === '{{reference}}' && (e.plan?.notes ?? []).some((x: string) => /reference workflow/.test(x)), e.plan)
  const es = await call('comfy_templates', { name: 'image_demo_edit', save_as: 'demo-edit' })
  check('saved as a reference workflow, and the answer says referenceWorkflow', (es.placeholders ?? []).includes('reference') && /referenceWorkflow/.test(es.next ?? ''), es)
  check('a placeholder of the plan on a node the saved workflow leaves out (the empty latent no one reads) is named', JSON.stringify(es.planLeftOut) === JSON.stringify(['6.width', '6.height']), es)
  const v = await call('comfy_templates', { name: 'video_demo_i2v' })
  const vs = v.plan?.set ?? {}
  check('a video template: {{image}} on its LoadImage, {{prompt}}, the size', vs['3.image'] === '{{image}}' && vs['2.text'] === '{{prompt}}' && vs['5.width'] === '{{width}}' && vs['5.height'] === '{{height}}', vs)
  check('a video template: {{frames}} on each input of the frame count, {{fps}} on the number every frame rate is given', vs['5.length'] === '{{frames}}' && vs['6.length'] === '{{frames}}' && vs['4.value'] === '{{fps}}' && Object.values(vs).filter((x) => x === '{{fps}}').length === 1, vs)
  check("a video template: the note gives the template's frame rate for the profile", (v.plan?.notes ?? []).some((x: string) => /frame rate the template has \(24\)/.test(x)), v.plan?.notes)
  check('a video template says where its sound comes from (its own here), with its tags', /^its own/.test(v.sound ?? '') && Array.isArray(v.tags), { sound: v.sound, tags: v.tags })
  const vsaved = await call('comfy_templates', { name: 'video_demo_i2v', save_as: 'demo-video' })
  check('saved with the placeholders the video stage fills in, and the answer says set_video', JSON.stringify([...(vsaved.placeholders ?? [])].sort()) === JSON.stringify(['fps', 'frames', 'height', 'image', 'prompt', 'width']) && /set_video with workflow "demo-video"/.test(vsaved.next ?? ''), vsaved)

  // ---- the machine, and the guide
  const lm = await call('list_models', {})
  check('list_models says what the PC is: the card by name, its memory and the RAM, in GB', lm.machine?.gpu === 'Made-up Card 16G' && lm.machine?.vramGB === 16 && lm.machine?.vramFreeGB === 15 && lm.machine?.ramGB === 64 && lm.machine?.ramFreeGB === 40 && lm.machine?.comfyui === '9.9.9', lm.machine)
  check('comfy_templates belongs to the pictures guide, which names it and the steps', guideOf('comfy_templates') === 'pictures' && /comfy_templates/.test(GUIDES.pictures?.text ?? '') && /set_app_settings with workflow/.test(GUIDES.pictures?.text ?? ''))
  check('both guides tell the lab to say times only as measured', /never say how long something takes from what you remember/.test(GUIDES.pictures?.text ?? '') && /never say how long something takes from what you remember/.test(GUIDES.video?.text ?? ''))
  check('the video guide asks the owner about sound and lip sync, and names no card size of its own', /lip sync/.test(GUIDES.video?.text ?? '') && !/16 GB card/.test(GUIDES.video?.text ?? '') && !/ref-wan22|ref-humo/.test(GUIDES.video?.text ?? ''))
  const ds = await call('disk_space', {})
  check('no limit on the size of a download: disk_space says so, and the lab settings have none', /no limit on the size of a file/.test(ds.downloadRules ?? '') && !('maxDownloadGB' in (await loadConfig())), ds.downloadRules)
  check('the made-up ComfyUI was asked', comfyCalls > 0)

  comfy.close()
  console.log(failed ? `\n${failed} FAILED` : '\nall passed')
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
