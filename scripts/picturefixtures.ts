/**
 * Made-up picture workflows for the test scripts. The app has no picture graph of its own: every
 * picture is made by an adopted picture workflow (settings.comfy.workflow), and a picture built on a
 * reference picture by the reference workflow (settings.comfy.referenceWorkflow). A script that makes
 * pictures adopts these first and names them in its settings (fixtureComfy).
 *
 * The picture fixture loads its files from the app's values ({{model}}, {{clip}}, {{vae}}), samples
 * with the app's numbers, and has a slot for add-ons (a LoraLoaderModelOnly with {{lora}}), so a
 * made-up ComfyUI sees what it used to see: a UNETLoader, a CLIPLoader, a VAELoader, two CLIPTextEncode,
 * a KSampler and a PreviewImage (node 9). The reference fixture is the same with two LoadImage nodes
 * ({{reference}}, and {{reference2}} on an optional input) and a made-up node that conditions on them.
 * Nothing here is a real model family: the CLIPLoader type is made up.
 */
export type FixtureGraph = Record<string, { class_type: string; inputs: Record<string, unknown> }>

/** The names the fixtures are adopted under. */
export const PICTURE_FIXTURE = 'test-pictures'
export const REFERENCE_FIXTURE = 'test-references'
/** The made-up family type of the fixtures' text encoder (CLIPLoader type). */
export const FIXTURE_ENCODER_TYPE = 'made_up_family'

/** The picture fixture: a picture from its caption alone. */
export function pictureFixtureGraph(): FixtureGraph {
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: '{{model}}', weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: '{{clip}}', type: FIXTURE_ENCODER_TYPE, device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: '{{vae}}' } },
    '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: '{{prompt}}' } },
    '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: '{{negative}}' } },
    '6': { class_type: 'EmptyLatentImage', inputs: { width: '{{width}}', height: '{{height}}', batch_size: 1 } },
    '7': {
      class_type: 'KSampler',
      inputs: { model: ['10', 0], positive: ['4', 0], negative: ['5', 0], latent_image: ['6', 0], seed: '{{seed}}', steps: '{{steps}}', cfg: '{{cfg}}', sampler_name: '{{sampler}}', scheduler: '{{scheduler}}', denoise: 1 }
    },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['3', 0] } },
    '9': { class_type: 'PreviewImage', inputs: { images: ['8', 0] } },
    '10': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: '{{lora}}', strength_model: '{{loraStrength}}' } }
  }
}

/**
 * The reference fixture: a picture built on one or two reference pictures. Its files are fixed in the
 * graph but for the diffusion model ({{model}}: the job names it), as the values of a workflow that is
 * never the one in force are never set.
 */
export function referenceFixtureGraph(o: { clip?: string; vae?: string } = {}): FixtureGraph {
  const g = pictureFixtureGraph()
  g['2'] = { class_type: 'CLIPLoader', inputs: { clip_name: o.clip ?? 'clip.safetensors', type: FIXTURE_ENCODER_TYPE, device: 'default' } }
  g['3'] = { class_type: 'VAELoader', inputs: { vae_name: o.vae ?? 'vae.safetensors' } }
  g['20'] = { class_type: 'LoadImage', inputs: { image: '{{reference}}' } }
  g['21'] = { class_type: 'LoadImage', inputs: { image: '{{reference2}}' } }
  g['22'] = { class_type: 'MadeUpReferenceConditioning', inputs: { conditioning: ['4', 0], vae: ['3', 0], image: ['20', 0], image2: ['21', 0] } }
  g['7'] = { class_type: 'KSampler', inputs: { ...g['7'].inputs, positive: ['22', 0] } }
  return g
}

/** What settings.comfy names once the fixtures are adopted (with the reference workflow when asked for). */
export const fixtureComfy = (o: { reference?: boolean } = {}): { workflow: string; referenceWorkflow?: string } => ({ workflow: PICTURE_FIXTURE, ...(o.reference ? { referenceWorkflow: REFERENCE_FIXTURE } : {}) })

/**
 * Adopts the fixtures into the scratch library (the app's own pictures module is passed in, imported
 * after SCENECHAT_DATA is set). Then name them in the settings: { ...comfy, ...fixtureComfy(), unet, clip, vae }
 * in the same save, so the files given are the picture fixture's own.
 */
export function adoptPictureFixtures(
  pictures: { adoptPictureWorkflow: (wf: { name: string; description: string; graph: unknown }) => unknown },
  o: { reference?: boolean; clip?: string; vae?: string } = {}
): void {
  pictures.adoptPictureWorkflow({ name: PICTURE_FIXTURE, description: 'A made-up picture workflow for the tests.', graph: pictureFixtureGraph() })
  if (o.reference) pictures.adoptPictureWorkflow({ name: REFERENCE_FIXTURE, description: 'A made-up reference workflow for the tests.', graph: referenceFixtureGraph(o) })
}
