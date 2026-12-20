import * as labConfig from '../lab/config'
import * as onboarding from './onboarding'
import { OPENROUTER_BASE } from './openrouter'
import { savedSettings, saveSettings } from './store'

/**
 * The writer and the director at the first start. The app names no text model of its own: when both
 * are empty, it takes the first model of OpenRouter's roleplay category (GET /models?category=roleplay),
 * as OpenRouter lists it, for both, and asks the owner once whether to keep it (the first-time question
 * "models.picked", with its price). The order of that list is OpenRouter's and not documented as a
 * ranking: this is a starting point, not a recommendation. Offline, or with no answer, both stay empty,
 * Settings says there is nothing to write with, and the next start tries again.
 *
 * The lab's orchestrator the same way (labAtStart): when it is empty, the first model of OpenRouter's
 * programming category that calls tools (the lab works through tools), one that also reads pictures
 * first (so it can judge its own test renders), and the owner is asked once ("lab.picked").
 */

export interface Picked {
  id: string
  name: string
  /** Dollars per million tokens. */
  promptPrice: number
  completionPrice: number
}

/** The first model of OpenRouter's roleplay category that writes text; undefined when the list cannot be read. */
export async function topRoleplay(): Promise<Picked | undefined> {
  try {
    const res = await fetch(`${OPENROUTER_BASE}/models?category=roleplay`, { signal: AbortSignal.timeout(15_000) })
    if (!res.ok) return undefined
    const data = (await res.json()) as { data?: { id?: string; name?: string; pricing?: { prompt?: string; completion?: string }; architecture?: { output_modalities?: string[] } }[] }
    const m = (data.data ?? []).find((x) => typeof x.id === 'string' && x.id && (!x.architecture?.output_modalities || x.architecture.output_modalities.includes('text')))
    if (!m?.id) return undefined
    return { id: m.id, name: m.name || m.id, promptPrice: Number(m.pricing?.prompt ?? 0) * 1e6, completionPrice: Number(m.pricing?.completion ?? 0) * 1e6 }
  } catch {
    return undefined
  }
}

interface Listed {
  id?: string
  name?: string
  pricing?: { prompt?: string; completion?: string }
  architecture?: { input_modalities?: string[]; output_modalities?: string[] }
  supported_parameters?: string[]
}

const picked = (m: Listed & { id: string }): Picked => ({ id: m.id, name: m.name || m.id, promptPrice: Number(m.pricing?.prompt ?? 0) * 1e6, completionPrice: Number(m.pricing?.completion ?? 0) * 1e6 })

/** The model for the lab: the first of OpenRouter's programming category that calls tools, one that also reads pictures before one that does not; undefined when the list cannot be read or has none. */
export async function topProgramming(): Promise<Picked | undefined> {
  try {
    const res = await fetch(`${OPENROUTER_BASE}/models?category=programming`, { signal: AbortSignal.timeout(15_000) })
    if (!res.ok) return undefined
    const data = (await res.json()) as { data?: Listed[] }
    const tools = (data.data ?? []).filter(
      (x): x is Listed & { id: string } =>
        typeof x.id === 'string' && !!x.id && !!x.supported_parameters?.includes('tools') && (!x.architecture?.output_modalities || x.architecture.output_modalities.includes('text'))
    )
    const m = tools.find((x) => x.architecture?.input_modalities?.includes('image')) ?? tools[0]
    return m ? picked(m) : undefined
  } catch {
    return undefined
  }
}

const dollars = (n: number): string => (n >= 1 ? n.toFixed(2) : n.toPrecision(2))

/** At the start: picks the writer and director when neither is set. Says what it did, in a line for the log; undefined when nothing was to do. */
export async function atStart(): Promise<string | undefined> {
  const o = (await savedSettings()).openrouter
  if (o.writerModel.trim() || o.directorModel.trim()) return undefined
  const m = await topRoleplay()
  if (!m) return 'No writer or director is set, and OpenRouter\'s list of roleplay models could not be read: pick them in Settings → Story models (tried again at the next start).'
  // read again: the owner may have picked one while the list was on its way
  const now = (await savedSettings()).openrouter
  if (now.writerModel.trim() || now.directorModel.trim()) return undefined
  await saveSettings({ openrouter: { ...now, writerModel: m.id, directorModel: m.id } })
  await onboarding.fire('models.picked', `${m.name} (${m.id}): $${dollars(m.promptPrice)} per million tokens read, $${dollars(m.completionPrice)} per million written.`)
  return `Writer and director: ${m.id}, the first of OpenRouter's roleplay models (the owner is asked whether to keep it).`
}

/** At the start: picks the lab's orchestrator when none is set. Says what it did, in a line for the log; undefined when nothing was to do. */
export async function labAtStart(): Promise<string | undefined> {
  if ((await labConfig.savedConfig()).orchestratorModel?.trim()) return undefined
  const m = await topProgramming()
  if (!m) return "No model runs the lab, and OpenRouter's list of programming models could not be read: pick one in Settings → Lab (tried again at the next start)."
  // read again: the owner may have picked one while the list was on its way
  if ((await labConfig.savedConfig()).orchestratorModel?.trim()) return undefined
  await labConfig.saveConfig({ orchestratorModel: m.id })
  await onboarding.fire('lab.picked', `${m.name} (${m.id}): $${dollars(m.promptPrice)} per million tokens read, $${dollars(m.completionPrice)} per million written.`)
  return `Lab: ${m.id}, the first of OpenRouter's programming models that calls tools (the owner is asked whether to keep it).`
}
