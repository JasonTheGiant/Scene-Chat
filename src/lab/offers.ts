import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { listOffers } from '../server/openrouter'
import type { LabConfig, LabStepSpent } from '../shared/lab'
import {
  floorFor,
  makerOffer,
  measuredAgainst,
  rankOffers,
  ROUTING_IDLE_MINUTES,
  switchPrice,
  TYPICAL_STEP,
  type LabOffer,
  type LabOfferSeen,
  type LabOffersView,
  type LabPin,
  type RankedOffer,
  type StepShape
} from '../shared/offers'
import { isComfyModel, isLocalModel } from '../shared/types'
import { labDir } from './config'

/**
 * Which provider a lab chat's steps go to. An OpenRouter model is served by many providers at
 * different prices, and a provider charges far less for text it has just read, so two things cost
 * money: a dear provider, and a change of provider in the middle of a conversation (the new one
 * reads everything at its full price). Left alone, OpenRouter spreads requests over providers by
 * its own weighing. Here the app picks instead: the cheapest offer that the owner's limits allow
 * and that is not failing or slow right now, chosen when a change costs nothing (the chat's first
 * step, or a turn that starts after the service has forgotten the conversation), and then kept.
 * An offer that was asked and did not answer is passed over for a while, whatever the list says of it.
 *
 * What each offer did in the owner's own chats is kept in one small file (seen), because the list
 * says what an offer charges, not how much of a conversation it really charges at its lower price,
 * nor whether tool calls come through it whole.
 */

/** The app picks for this model: the owner has not turned it off, and the model runs at OpenRouter. */
export const picks = (config: LabConfig, model: string): boolean => config.routing?.pick !== false && !!model && !isLocalModel(model) && !isComfyModel(model)

// ---------- what was seen of each offer ----------

const seenFile = (): string => join(labDir(), 'offers.json')
let seen: Record<string, Record<string, LabOfferSeen>> | undefined
let writing: Promise<void> = Promise.resolve()

async function loadSeen(): Promise<Record<string, Record<string, LabOfferSeen>>> {
  if (seen) return seen
  try {
    seen = JSON.parse(await readFile(seenFile(), 'utf8')) as Record<string, Record<string, LabOfferSeen>>
  } catch {
    seen = {}
  }
  return seen
}
function saveSeen(): void {
  // one write after another: two steps that end together must not write over each other's half
  writing = writing
    .then(async () => {
      await mkdir(labDir(), { recursive: true })
      const tmp = `${seenFile()}.${process.pid}.tmp`
      await writeFile(tmp, JSON.stringify(seen ?? {}, null, 1), 'utf8')
      await rename(tmp, seenFile())
    })
    .catch(() => undefined)
}
const blank = (): LabOfferSeen => ({ steps: 0, read: 0, cached: 0, broken: 0, timed: 0, firstMs: 0, speed: 0, last: 0 })

/** What has been seen of a model's offers, by offer. */
export async function seenOf(model: string): Promise<Record<string, LabOfferSeen>> {
  return (await loadSeen())[model] ?? {}
}

/** Tokens written per second once the first word was there; undefined when the step was too short to say. */
export function speedOf(step: Pick<LabStepSpent, 'completionTokens' | 'firstMs' | 'ms'>): number | undefined {
  if (step.completionTokens === undefined || step.firstMs === undefined || step.ms === undefined) return undefined
  const writing = step.ms - step.firstMs
  // a few tokens in a moment say nothing about speed
  return step.completionTokens >= 50 && writing >= 500 ? step.completionTokens / (writing / 1000) : undefined
}

/** A step has answered through an offer: added to what is known of it. */
export async function noteStep(model: string, tag: string, step: LabStepSpent): Promise<void> {
  const all = await loadSeen()
  const s = ((all[model] ??= {})[tag] ??= blank())
  s.steps++
  s.read += step.promptTokens ?? 0
  s.cached += Math.min(step.promptTokens ?? 0, step.cachedTokens ?? 0)
  const speed = speedOf(step)
  if (step.firstMs !== undefined && speed !== undefined) {
    s.timed++
    s.firstMs += step.firstMs
    s.speed += speed
  }
  s.last = step.at
  // it answers again: what it missed before no longer counts against it
  if (s.missed) delete s.missed
  saveSeen()
}

/** How many of an offer's latest misses are kept. */
const MISSED_KEPT = 6

/** Offers that were asked for a step and did not answer it, so that one further down the line did: passed over for a while (shared/offers.ts resting). */
export async function noteMissed(model: string, tags: string[]): Promise<void> {
  const all = await loadSeen()
  for (const tag of tags) {
    const s = ((all[model] ??= {})[tag] ??= blank())
    s.missed = [...(s.missed ?? []), Date.now()].slice(-MISSED_KEPT)
  }
  saveSeen()
}

/** A tool call of a step that came through an offer arrived unreadable, or without its main part. */
/** A broken call kept with the model's record (LabOfferSeen.calls): which tool, why it was refused, the start of its arguments. */
export type BrokenCall = Omit<NonNullable<LabOfferSeen['calls']>[number], 'at'>
/** The tag a broken call is kept under when the offer that served it is not known. */
export const OFFER_NOT_KNOWN = '(offer not known)'
/** The most broken calls kept per model and offer. */
const CALLS_KEPT = 20

export async function noteBroken(model: string, tag: string, call?: BrokenCall): Promise<void> {
  const all = await loadSeen()
  const s = ((all[model] ??= {})[tag] ??= blank())
  s.broken++
  if (call) s.calls = [...(s.calls ?? []), { at: Date.now(), ...call }].slice(-CALLS_KEPT)
  saveSeen()
}

// ---------- picking ----------

export interface RouteAsk {
  model: string
  config: LabConfig
  /** The offer the chat's steps ask for so far. */
  pin?: LabPin
  /** Since the chat's last step answered; undefined when it has had none. */
  idleMs?: number
  /** The first step of a turn: the one moment the app changes offer for a lower price. */
  turnStart: boolean
  shape: StepShape
  /** The step sends tools. */
  tools: boolean
}
export interface Route {
  /** The offer wanted. Absent: OpenRouter chooses (the app does not pick for this model, or the list could not be read). */
  pin?: LabPin
  /** The offers the request may go to, the wanted one first. */
  order?: string[]
  offers: LabOffer[]
  /** The pin is another one than was asked with: why, in the owner's words. */
  changed?: string
}

const idleLimit = (config: LabConfig): number => Math.max(0, config.routing?.idleMinutes ?? ROUTING_IDLE_MINUTES) * 60_000
/** Room the answer needs in the offer's context beside what the step reads. */
const REPLY_ROOM = 16_000
/** An offer has to be this much cheaper a step before the app leaves one that works for it. */
const WORTH_CHANGING = 0.9
/** How many offers a request names at most: the wanted one and those that stand in when it fails. */
const ORDER_MAX = 12

export const pinOf = (o: LabOffer, by: LabPin['by']): LabPin => ({ tag: o.tag, provider: o.provider, precision: o.precision, by, at: Date.now() })
const named = (o: LabOffer): string => (o.tag.toLowerCase() === o.provider.toLowerCase() ? o.provider : `${o.provider} (${o.tag})`)
const perStep = (dollars: number): string => (dollars < 0.01 ? `${(dollars * 100).toFixed(1)}¢` : `$${dollars.toFixed(2)}`)

async function ranked(o: { model: string; config: LabConfig; shape: StepShape; tools: boolean }, offers: LabOffer[]): Promise<RankedOffer[]> {
  return rankOffers(offers, { model: o.model, rules: o.config.routing?.models?.[o.model], skip: o.config.skipProviders, context: o.shape.read + REPLY_ROOM, tools: o.tools }, o.shape, await seenOf(o.model))
}

/**
 * Where the next step goes. The owner's own choice for the chat stays as long as their limits allow
 * it. The app's choice stays while it works; it is changed when it can no longer be used, when it
 * is failing by OpenRouter's list, when it did not answer a step (the session stays with the offer
 * that answered in its place), and at the start of a turn when it is slow now, or when the service
 * has forgotten the conversation anyway and another offer is clearly cheaper. Slowness alone does
 * not move a chat in the middle of a turn: the move costs a full read of the conversation at the
 * new offer, and staying costs seconds.
 */
export async function route(o: RouteAsk): Promise<Route> {
  // with the app's picking off, a provider the owner chose for this chat still holds: only the picking is off
  const auto = picks(o.config, o.model)
  const held = o.pin?.by === 'owner' && !isLocalModel(o.model) && !isComfyModel(o.model)
  if (!auto && !held) return { offers: [] }
  let offers: LabOffer[]
  try {
    offers = (await listOffers(o.model)).offers
  } catch {
    // the list cannot be read right now: OpenRouter chooses for this step, and the choice so far stays for the next
    return { pin: o.pin, offers: [] }
  }
  if (!offers.length) return { offers }
  const all = await ranked(o, offers)
  const usable = all.filter((r) => !r.out)
  // behind the usable ones: those that are only slow first, since they answer
  const standby = all.filter((r) => r.out && r.passing).sort((a, b) => Number(a.trouble !== 'slow') - Number(b.trouble !== 'slow'))
  if (!auto) {
    const mine = all.find((r) => r.offer.tag === o.pin!.tag)
    if (!mine || (mine.out && !mine.passing))
      return { offers: [], changed: `${mine ? named(mine.offer) : o.pin!.provider} can no longer be used for this chat${mine?.out ? ` (${mine.out})` : ''}. OpenRouter chooses the provider again.` }
    const order = [mine.offer.tag, ...usable.map((r) => r.offer.tag), ...standby.map((r) => r.offer.tag)].filter((t, i, a) => a.indexOf(t) === i).slice(0, ORDER_MAX)
    return { pin: o.pin, order, offers }
  }
  const best = usable[0] ?? standby[0]
  if (!best) {
    const why = [...new Set(all.map((r) => r.out))].slice(0, 3).join('; ')
    throw new Error(`None of the ${offers.length} providers of ${o.model} can be used within your limits for it (${why}). Change them in the lab's settings, under Providers.`)
  }
  const cur = o.pin ? all.find((r) => r.offer.tag === o.pin!.tag) : undefined
  const warm = o.idleMs !== undefined && o.idleMs < idleLimit(o.config)
  let pin = o.pin
  let changed: string | undefined
  const to = (why: string): void => {
    pin = pinOf(best.offer, 'app')
    changed = why
  }
  if (!o.pin || !cur) {
    pin = pinOf(best.offer, 'app')
    if (o.pin) changed = `${o.pin.provider} no longer offers this model as it did. The lab runs at ${named(best.offer)} now.`
  } else if (cur.out && !cur.passing) to(`${named(cur.offer)} can no longer be used (${cur.out}). The lab runs at ${named(best.offer)} now.`)
  else if (o.pin.by === 'owner') pin = o.pin
  else if (cur.out && best !== cur && (cur.trouble === 'failing' || (cur.trouble === 'slow' && o.turnStart))) to(`${named(cur.offer)} is ${cur.out}. The lab runs at ${named(best.offer)} now.`)
  else if (o.turnStart && !warm && best !== cur && best.step < cur.step * WORTH_CHANGING)
    to(`${named(best.offer)} is cheaper now: about ${perStep(best.step)} a step, where ${named(cur.offer)} would be ${perStep(cur.step)}. The lab runs there from this turn on.`)
  const first = pin!.tag
  const order = [first, ...usable.map((r) => r.offer.tag), ...standby.map((r) => r.offer.tag)].filter((t, i, a) => a.indexOf(t) === i).slice(0, ORDER_MAX)
  return { pin, order, offers, changed }
}

/** The offer that answered, going by the provider OpenRouter named: the first of the offers asked for that is that provider's. */
export function answeredBy(r: Route, provider: string | undefined): LabOffer | undefined {
  if (!provider || !r.order) return undefined
  return r.order.map((t) => r.offers.find((o) => o.tag === t)).find((o) => o?.provider === provider)
}

// ---------- for the page ----------

/** The shape of a chat's next step, from its latest ones: what it will read, and what its steps write. */
export function shapeOf(steps: LabStepSpent[]): StepShape {
  const counted = steps.filter((s) => s.promptTokens !== undefined)
  const last = counted[counted.length - 1]
  if (!last) return TYPICAL_STEP
  const recent = counted.slice(-10)
  const wrote = recent.reduce((n, s) => n + (s.completionTokens ?? 0), 0) / recent.length
  return { read: Math.max(1000, last.promptTokens ?? TYPICAL_STEP.read), written: Math.max(50, Math.round(wrote)) }
}

/** What the page shows of a chat's offer: the choice, every offer judged and priced, and how the current one has done here. */
export async function offersView(o: { model: string; config: LabConfig; pin?: LabPin; steps: LabStepSpent[]; tools: boolean; fresh?: boolean }): Promise<LabOffersView> {
  const shape = shapeOf(o.steps)
  const last = o.steps[o.steps.length - 1]
  const warm = !!last && Date.now() - last.at < idleLimit(o.config)
  const base: LabOffersView = { model: o.model, picking: picks(o.config, o.model), current: o.pin?.tag, by: o.pin?.by, warm, shape, floor: 0, ranked: [], at: Date.now() }
  if (!o.model || isLocalModel(o.model) || isComfyModel(o.model)) return base
  let listed: { at: number; offers: LabOffer[] }
  try {
    listed = await listOffers(o.model, o.fresh)
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : String(e) }
  }
  const all = await ranked({ model: o.model, config: o.config, shape, tools: o.tools }, listed.offers)
  const cur = all.find((r) => r.offer.tag === o.pin?.tag)
  const maker = makerOffer(o.model, listed.offers)
  // how the current offer has done in this chat: its latest steps
  const mine = cur ? o.steps.filter((s) => s.offer === cur.offer.tag).slice(-10) : []
  const avg = (ns: number[]): number | undefined => (ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : undefined)
  const firstMs = avg(mine.flatMap((s) => (s.firstMs !== undefined ? [s.firstMs] : [])))
  const speed = avg(mine.flatMap((s) => speedOf(s) ?? []))
  const read = mine.reduce((n, s) => n + (s.promptTokens ?? 0), 0)
  return {
    ...base,
    picking: base.picking && listed.offers.length > 0,
    floor: floorFor(o.model, listed.offers, o.config.routing?.models?.[o.model]),
    maker: maker ? { provider: maker.provider, precision: maker.precision } : undefined,
    // moving to an offer costs a full read where the service still remembers the conversation; staying costs nothing
    ranked: all.map((r) => ({ ...r, switch: r.offer.tag === o.pin?.tag ? 0 : switchPrice(r.offer, shape, warm) })),
    measured:
      cur && mine.length
        ? { steps: mine.length, firstMs, speed, cachedShare: read ? mine.reduce((n, s) => n + (s.cachedTokens ?? 0), 0) / read : undefined, verdict: measuredAgainst(cur.offer, firstMs, speed) }
        : undefined,
    at: listed.at
  }
}

/** The offer the owner picked by hand, checked against the list: it has to be one, and one their own limits allow. */
export async function ownerPin(o: { model: string; config: LabConfig; tag: string; steps: LabStepSpent[]; tools: boolean }): Promise<LabPin> {
  const offers = (await listOffers(o.model)).offers
  const all = await ranked({ model: o.model, config: o.config, shape: shapeOf(o.steps), tools: o.tools }, offers)
  const r = all.find((x) => x.offer.tag === o.tag)
  if (!r) throw new Error(`${o.tag} is not one of the offers of ${o.model} right now.`)
  if (r.out && !r.passing) throw new Error(`${named(r.offer)} cannot be used for this chat: ${r.out}.`)
  return pinOf(r.offer, 'owner')
}
