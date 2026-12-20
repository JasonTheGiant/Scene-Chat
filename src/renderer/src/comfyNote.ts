import type { ComfyStatus } from '../../shared/types'

/**
 * A line under ComfyUI's start button that says what a start waits for, or why it did not get
 * anywhere: Comfy Desktop's own installer, a load that is taking long, a start that failed, or a
 * Comfy Desktop that has not installed ComfyUI yet. Undefined when there is nothing to say.
 */
export function comfyNote(comfy: ComfyStatus): { text: string; warn?: boolean } | undefined {
  if (comfy.online) return undefined
  if (comfy.starting) {
    if (comfy.waiting === 'installing')
      return { text: 'Comfy Desktop is setting up ComfyUI. Finish its setup in its window (it downloads a few GB); Scene Chat connects by itself once ComfyUI is ready.' }
    if (comfy.startedAt && Date.now() - comfy.startedAt > 60_000)
      return { text: 'Still waiting for ComfyUI to answer. A first start can take a few minutes; if Comfy Desktop shows a message in its window, it is waiting for you.' }
    return undefined
  }
  if (comfy.startError) return { text: comfy.startError, warn: true }
  if (comfy.needsInstall)
    return { text: 'Comfy Desktop is on this PC but has not installed ComfyUI yet. Open it and finish its setup; Scene Chat connects by itself once ComfyUI is ready.' }
  return undefined
}
