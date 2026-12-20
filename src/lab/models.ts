import * as local from '../server/local'
import { isComfyModel } from '../shared/types'

/** What is known about a model: from OpenRouter's public listing (no key needed), or from the local server for a model of it. */
export interface ModelFacts {
  tools: boolean
  images: boolean
  moderated: boolean
  /** Runs on the owner's own server: nothing sent to it leaves the PC (or their network). */
  local?: boolean
  /** A local model, on a server that does not say what its models can do: tools and images are assumed, not known. */
  assumed?: boolean
}

interface Listed {
  id: string
  supported_parameters?: string[]
  architecture?: { input_modalities?: string[] }
  top_provider?: { is_moderated?: boolean }
}

let cache: { at: number; data: Listed[] } | undefined

/** undefined when the model is not in the listing, or the listing could not be fetched. */
export async function modelFacts(id: string): Promise<ModelFacts | undefined> {
  // a text encoder in ComfyUI: it takes pictures, and it cannot call tools (so it cannot be the orchestrator)
  if (isComfyModel(id)) return { tools: false, images: true, moderated: false, local: true }
  if (local.isLocal(id)) {
    const m = (await local.listModels()).find((x) => x.id === id)
    // a server that says nothing about its models: taken to be able, and the first call shows whether it is
    return m && { tools: m.tools ?? true, images: m.vision ?? true, moderated: false, local: true, assumed: m.tools === undefined || m.vision === undefined }
  }
  if (!cache || Date.now() - cache.at > 10 * 60_000) {
    // the same stand-in address as the calls themselves (server/openrouter.ts)
    const res = await fetch(`${process.env.SCENECHAT_OPENROUTER_BASE || 'https://openrouter.ai/api/v1'}/models`, { signal: AbortSignal.timeout(20_000) })
    cache = { at: Date.now(), data: ((await res.json()) as { data: Listed[] }).data }
  }
  const m = cache.data.find((x) => x.id === id)
  return m && { tools: !!m.supported_parameters?.includes('tools'), images: !!m.architecture?.input_modalities?.includes('image'), moderated: !!m.top_provider?.is_moderated }
}
