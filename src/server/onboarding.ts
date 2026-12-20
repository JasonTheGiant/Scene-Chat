import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { saveConfig } from '../lab/config'
import { CHAT_EXPERIENCE, DEFAULT_EXPERIENCE, firstTimeDef, MODELS_EXPERIENCE, type ChatExperience, type ModelsExperience, type OnboardingState } from '../shared/onboarding'
import { broadcast } from './events'
import { libraryDir } from './store'

/**
 * The owner's first times (shared/onboarding.ts): what has been seen, and the questions asked the
 * first time something happens. One small file in the library, read once and kept in memory; every
 * change is sent to the open pages ('onboarding:update').
 */

const file = (): string => join(libraryDir(), 'onboarding.json')
let cache: OnboardingState | undefined
/** One load at a time: two callers at the first start would otherwise each begin a record. */
let loading: Promise<OnboardingState> | undefined

async function load(): Promise<OnboardingState> {
  if (cache) return cache
  loading ??= (async () => {
    let saved: Partial<OnboardingState> | undefined
    try {
      saved = JSON.parse(await readFile(file(), 'utf8')) as Partial<OnboardingState>
    } catch {
      /* no record yet */
    }
    if (saved && typeof saved.startedAt === 'number') {
      cache = { startedAt: saved.startedAt, existing: !!saved.existing, seen: { ...saved.seen }, firsts: { ...saved.firsts }, ...(saved.experience ? { experience: saved.experience } : {}) }
      return cache
    }
    // the record begins now: was the app in use before it?
    let characters = 0
    try {
      characters = (await readdir(join(libraryDir(), 'characters'))).length
    } catch {
      /* none */
    }
    cache = { startedAt: Date.now(), existing: characters > 0 || existsSync(join(libraryDir(), 'settings.json')), seen: {}, firsts: {} }
    await save()
    return cache
  })()
  return loading
}

async function save(): Promise<void> {
  if (!cache) return
  await mkdir(libraryDir(), { recursive: true })
  const tmp = `${file()}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(cache, null, 2), 'utf8')
  await rename(tmp, file())
  broadcast('onboarding:update', cache)
}

export const state = (): Promise<OnboardingState> => load()

const NAME = /^[A-Za-z0-9._-]{1,80}$/

/** Something was seen for the first time (a tour, a hint): noted once, with the time. */
export async function seen(id: unknown): Promise<OnboardingState> {
  const s = await load()
  if (typeof id !== 'string' || !NAME.test(id)) throw new Error('Not a name for something seen.')
  if (!s.seen[id]) {
    s.seen[id] = Date.now()
    await save()
  }
  return s
}

/**
 * What an answer does, by question and choice. A question whose answer changes nothing by itself
 * (it only wanted to be read) needs no entry.
 */
const EFFECTS: Record<string, (choice: string) => Promise<unknown>> = {
  'lab.goOn': (choice) => saveConfig({ goOn: choice !== 'off' })
}

/**
 * The thing a first-time question is about has happened. The first time, the question is put to the
 * owner; after that this does nothing. True when this was the first time.
 */
export async function fire(id: string, detail?: string): Promise<boolean> {
  if (!firstTimeDef(id)) throw new Error(`No first-time question is called ${id}.`)
  const s = await load()
  if (s.firsts[id]) return false
  s.firsts[id] = { firedAt: Date.now(), ...(detail?.trim() ? { detail: detail.trim().slice(0, 400) } : {}) }
  await save()
  return true
}

/** The owner's answer to a first-time question: applied, and noted so that it is not asked again. */
export async function answer(id: unknown, choice: unknown): Promise<OnboardingState> {
  const def = typeof id === 'string' ? firstTimeDef(id) : undefined
  if (!def) throw new Error('That question is not known.')
  if (typeof choice !== 'string' || !def.choices.some((c) => c.id === choice)) throw new Error('That is not one of its answers.')
  const s = await load()
  await EFFECTS[def.id]?.(choice)
  s.firsts[def.id] = { ...(s.firsts[def.id] ?? { firedAt: Date.now() }), answer: choice, answeredAt: Date.now() }
  await save()
  return s
}

/**
 * Forgets one record (a thing seen, or a first-time question), or all of them: the tour is shown
 * again, the question is asked again the next time its thing happens. What an answer changed stays
 * as it is.
 */
export async function reset(id?: unknown): Promise<OnboardingState> {
  const s = await load()
  if (typeof id === 'string' && id) {
    delete s.seen[id]
    delete s.firsts[id]
  } else {
    s.seen = {}
    s.firsts = {}
  }
  await save()
  return s
}

/**
 * The owner's answers to the questions of the first start (or later, from Settings → You): how well
 * they know character chat and models. Nothing given (skipped): the defaults, marked as skipped.
 */
export async function experience(answer: unknown): Promise<OnboardingState> {
  const s = await load()
  const a = (answer ?? {}) as { chat?: unknown; models?: unknown }
  const skipped = a.chat === undefined && a.models === undefined
  const chat = a.chat ?? DEFAULT_EXPERIENCE.chat
  const models = a.models ?? DEFAULT_EXPERIENCE.models
  if (!CHAT_EXPERIENCE.includes(chat as ChatExperience)) throw new Error('Not an answer about character chat.')
  if (!MODELS_EXPERIENCE.includes(models as ModelsExperience)) throw new Error('Not an answer about models.')
  s.experience = { chat: chat as ChatExperience, models: models as ModelsExperience, at: Date.now(), ...(skipped ? { skipped: true } : {}) }
  await save()
  return s
}

/**
 * "Reset hints": every hint card shows again, and so does the setup checklist (when something on it
 * is still to do). The first-time questions and the answers of the first start stay.
 */
export async function resetHints(): Promise<OnboardingState> {
  const s = await load()
  s.seen = Object.fromEntries(Object.entries(s.seen).filter(([id]) => !id.startsWith('hint.') && id !== 'setup.hidden'))
  await save()
  return s
}
