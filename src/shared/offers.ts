/**
 * Offers: who serves an OpenRouter model, at what price, how exactly and how fast. One model is served
 * by many providers, and one provider may serve it several ways (a cheaper spot offer, a faster one):
 * each of those is an offer, and a request can name the offer it wants.
 *
 * Nothing here names a model or a provider. What is here is shared by the lab's server side, which
 * picks an offer, and its pages, which show the choice: the rules that say which offers may be used,
 * and the arithmetic that says what a step would cost at each.
 */

/** One way one provider serves the model, as OpenRouter lists it now. Prices in dollars per million tokens, as charged. */
export interface LabOffer {
  /** OpenRouter's name for the offer, and how a request asks for it: "provider", "provider/variant", "provider/variant/region". */
  tag: string
  /** The provider's name as OpenRouter writes it in an answer (LabConfig.skipProviders uses the same). */
  provider: string
  /** How exactly the provider keeps the model's numbers (its quantization), as it states it: fp8, mxfp4, bf16. Absent: not stated. */
  precision?: string
  /** A service tier that is not the ordinary one: priority, flex. */
  tier?: string
  read: number
  /** For text the service has just read. Absent: it has no lower price for that. */
  cached?: number
  written: number
  /** The longest conversation it takes, in tokens. */
  context: number
  /** It takes tool calls. */
  tools: boolean
  /** Share of the last 30 minutes in which it answered, 0 to 100. Absent: not enough traffic to say. */
  uptime?: number
  /** OpenRouter's own mark: 0 is in order, below 0 is trouble. */
  status?: number
  /** Over the last 30 minutes, the middle value: the wait for the first word in ms, and tokens written per second. Absent: not said. */
  firstMs?: number
  speed?: number
}

/** The offer a lab chat's steps ask for, and who chose it: the app, or the owner by hand for this chat. */
export interface LabPin {
  tag: string
  provider: string
  precision?: string
  by: 'app' | 'owner'
  at: number
}

/** The owner's limits for one model's offers. */
export interface LabOfferRules {
  /**
   * The lowest precision allowed, in bits (4, 6, 8, 16, 32); 0 = any. Absent: the precision at which
   * the model's own maker serves it, when the maker has an offer that states one, else any.
   */
  floor?: number
  /** Offers that do not state their precision are not used. They are by default: for most models that is most of the offers. */
  statedOnly?: boolean
  /** No offer that charges more than this to read a million tokens. */
  maxRead?: number
}

/** How the lab chooses among a model's offers (LabConfig.routing). */
export interface LabRouting {
  /** The app picks the offer itself. Off: OpenRouter decides with every request. On by default. */
  pick?: boolean
  /** After this many minutes without a step the service is taken to have forgotten the conversation, so that changing offer costs nothing. */
  idleMinutes?: number
  /** Limits, by model id: a precision means something else for every model, so a limit set for one is not carried to another. */
  models?: Record<string, LabOfferRules>
}
export const ROUTING_IDLE_MINUTES = 5

/** Routing settings as they came from a page, with everything that is not one of them left out. */
export function cleanRouting(raw: unknown): LabRouting {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const out: LabRouting = {}
  if (typeof r.pick === 'boolean') out.pick = r.pick
  if (typeof r.idleMinutes === 'number' && r.idleMinutes >= 0 && r.idleMinutes <= 24 * 60) out.idleMinutes = r.idleMinutes
  const models: Record<string, LabOfferRules> = {}
  for (const [model, v] of Object.entries(r.models && typeof r.models === 'object' ? (r.models as Record<string, unknown>) : {})) {
    const m = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
    const rules: LabOfferRules = {}
    if (typeof m.floor === 'number' && (m.floor === 0 || (PRECISION_FLOORS as readonly number[]).includes(m.floor))) rules.floor = m.floor
    if (m.statedOnly === true) rules.statedOnly = true
    if (typeof m.maxRead === 'number' && m.maxRead > 0) rules.maxRead = m.maxRead
    if (model && Object.keys(rules).length) models[model] = rules
  }
  if (Object.keys(models).length) out.models = models
  return out
}

/** What the app has seen of an offer in the owner's own lab chats. */
export interface LabOfferSeen {
  steps: number
  /** Tokens read, and the part of them charged at the lower price. */
  read: number
  cached: number
  /** Tool calls whose arguments arrived unreadable or without their main part. */
  broken: number
  /** The latest such calls kept with what was wrong (a trial refused for not arriving whole: session.ts trialFallback). */
  calls?: { at: number; tool: string; why: string; args?: string }[]
  /** Steps that were timed, and their sums: the wait for the first word, and tokens written per second. */
  timed: number
  firstMs: number
  speed: number
  last: number
  /** When it was asked and did not answer, so that another offer had to: the latest few times. Emptied when it answers again. */
  missed?: number[]
}

const BITS: Record<string, number> = { int4: 4, fp4: 4, mxfp4: 4, nvfp4: 4, fp6: 6, int8: 8, fp8: 8, mxfp8: 8, fp16: 16, bf16: 16, fp32: 32 }
/** A stated precision in bits; undefined when it is not stated or not a name known here. */
export const precisionBits = (precision: string | undefined): number | undefined => (precision ? BITS[precision.toLowerCase()] : undefined)
/** "8-bit (fp8)", "not stated". */
export function precisionText(precision: string | undefined): string {
  const bits = precisionBits(precision)
  return bits ? `${bits}-bit (${precision})` : precision && precision !== 'unknown' ? precision : 'not stated'
}
/** The floors an owner can choose. */
export const PRECISION_FLOORS = [4, 6, 8, 16, 32] as const

const plain = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '')
/**
 * The offer of the model's own maker, when it has one: the provider whose name is the first part of
 * the model's id, spelling aside ("moonshotai/…" and "Moonshot AI", "z-ai/…" and "Z.AI"). Its ordinary
 * offer rather than a faster tier.
 */
export function makerOffer(model: string, offers: LabOffer[]): LabOffer | undefined {
  const author = plain(model.replace(/^~/, '').split('/')[0] ?? '')
  if (!author) return undefined
  const theirs = offers.filter((o) => plain(o.provider) === author || plain(o.tag.split('/')[0]) === author)
  return theirs.find((o) => !o.tier) ?? theirs[0]
}

/** The floor that applies: the owner's, else the maker's own precision, else none. */
export function floorFor(model: string, offers: LabOffer[], rules: LabOfferRules | undefined): number {
  if (rules?.floor !== undefined) return rules.floor
  return precisionBits(makerOffer(model, offers)?.precision) ?? 0
}

const median = (ns: number[]): number | undefined => {
  if (!ns.length) return undefined
  const s = [...ns].sort((a, b) => a - b)
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}

/** What a step looks like, for pricing it: tokens read, the share of them a service would have just read, tokens written. */
export interface StepShape {
  read: number
  written: number
}
export const TYPICAL_STEP: StepShape = { read: 60_000, written: 700 }
/** The share of a step's reading that is charged at the lower price when the service remembers the conversation, where nothing has been seen of the offer yet. */
export const ASSUMED_CACHED = 0.85
/** Steps seen of an offer before its own share counts in place of the assumed one. */
const SEEN_ENOUGH = 8

/** The share of an offer's reading that is charged at its lower price: as seen in the owner's chats, else assumed. */
export function cachedShare(offer: LabOffer, seen?: LabOfferSeen): number {
  if (offer.cached === undefined) return 0
  if (seen && seen.steps >= SEEN_ENOUGH && seen.read > 0) return Math.min(1, seen.cached / seen.read)
  return ASSUMED_CACHED
}

/** Dollars for one step at an offer, with that share of its reading at the lower price. */
export function stepPrice(offer: LabOffer, shape: StepShape, share: number): number {
  const low = offer.cached ?? offer.read
  return (shape.read * (1 - share) * offer.read + shape.read * share * low + shape.written * offer.written) / 1e6
}

/**
 * What changing to an offer costs, once: the next step reads the whole conversation at the full
 * price, where staying would have read most of it at the lower one. Nothing when the service has
 * forgotten the conversation anyway.
 */
export function switchPrice(offer: LabOffer, shape: StepShape, warm: boolean): number {
  if (!warm || offer.cached === undefined) return 0
  return (shape.read * ASSUMED_CACHED * (offer.read - offer.cached)) / 1e6
}

export interface OfferNeeds {
  model: string
  rules?: LabOfferRules
  /** Providers the owner has ruled out by name. */
  skip?: string[]
  /** The conversation has to fit: tokens the next step reads, with room for the answer. */
  context?: number
  /** The step sends tools. */
  tools?: boolean
}

/**
 * Why an offer is ruled out for this model and this conversation, by the owner's limits or by what
 * the offer is; undefined when it is not. These reasons last: they hold until a limit or the offer changes.
 */
export function ruledOut(offer: LabOffer, all: LabOffer[], needs: OfferNeeds): string | undefined {
  const rules = needs.rules
  if (needs.skip?.some((p) => plain(p) === plain(offer.provider))) return 'on your list of providers to skip'
  if (needs.tools && !offer.tools) return 'does not take tool calls'
  if (needs.context && offer.context && offer.context < needs.context) return `takes ${Math.round(offer.context / 1000)}k tokens at most, and this conversation is longer`
  const bits = precisionBits(offer.precision)
  const floor = floorFor(needs.model, all, rules)
  if (bits === undefined) {
    if (rules?.statedOnly) return 'does not state its precision'
  } else if (bits < floor) return `${bits}-bit, below the ${floor}-bit you allow for this model`
  if (rules?.maxRead !== undefined && offer.read > rules.maxRead) return `charges $${offer.read.toFixed(2)} to read a million tokens, over your limit of $${rules.maxRead.toFixed(2)}`
  return undefined
}

/** Why an offer is passed over for now because it is failing at the moment, going by OpenRouter's list. */
export function failing(offer: LabOffer): string | undefined {
  if (offer.status !== undefined && offer.status < 0) return 'in trouble right now, by OpenRouter’s count'
  if (offer.uptime !== undefined && offer.uptime < 90) return `answered in only ${Math.round(offer.uptime)}% of the last half hour`
  return undefined
}

/** An offer that was asked and did not answer is passed over this long for each time it did so in the last two hours, an hour at most. */
export const MISSED_REST_MINUTES = 15
const MISSED_WINDOW_MS = 2 * 60 * 60_000

/**
 * Why an offer is passed over for now because it did not answer in the owner's own chats: it was
 * asked, and another offer had to answer in its place. OpenRouter's list does not show this (seen
 * 2026-12-10: an offer listed as in order did not answer three steps of one turn, and was picked
 * again each time for its price). undefined once its rest is over, or it has answered since.
 */
export function resting(seen: LabOfferSeen | undefined, now: number): string | undefined {
  const recent = (seen?.missed ?? []).filter((at) => at <= now && now - at < MISSED_WINDOW_MS)
  if (!recent.length) return undefined
  const ago = now - Math.max(...recent)
  if (ago >= Math.min(60, recent.length * MISSED_REST_MINUTES) * 60_000) return undefined
  const minutes = Math.round(ago / 60_000)
  return `not answering: it was asked ${minutes < 1 ? 'a moment' : minutes === 1 ? 'a minute' : `${minutes} minutes`} ago and another provider had to answer${recent.length > 1 ? ` (${recent.length} times in the last two hours)` : ''}`
}

/**
 * Why an offer is passed over for now because it is slow at the moment, though it answers. The
 * speed is judged against the other offers of the same model, so no figure here belongs to one
 * model: an offer is slow when it writes at under half the others' middle speed, or keeps one
 * waiting three times as long for the first word (and over three seconds).
 */
export function slow(offer: LabOffer, all: LabOffer[]): string | undefined {
  const speeds = median(all.flatMap((o) => (o.speed ? [o.speed] : [])))
  if (offer.speed && speeds && offer.speed < speeds / 2) return `slow right now: ${Math.round(offer.speed)} tokens a second, where the others manage about ${Math.round(speeds)}`
  const waits = median(all.flatMap((o) => (o.firstMs ? [o.firstMs] : [])))
  if (offer.firstMs && waits && offer.firstMs > 3000 && offer.firstMs > waits * 3) return `slow to start right now: ${(offer.firstMs / 1000).toFixed(1)} s before the first word, where the others take about ${(waits / 1000).toFixed(1)} s`
  return undefined
}

/** Why an offer is passed over for now, going by OpenRouter's list: it is failing or slow at the moment. */
export function troubled(offer: LabOffer, all: LabOffer[]): string | undefined {
  return failing(offer) ?? slow(offer, all)
}

/** An offer with what the lab makes of it. */
export interface RankedOffer {
  offer: LabOffer
  /** Set when it is not used: why. */
  out?: string
  /** That reason is a passing one (failing, not answering or slow at the moment): the offer still stands behind the usable ones, for when they fail. */
  passing?: boolean
  /**
   * Which passing reason it is. failing: by OpenRouter's list. resting: it did not answer in the
   * owner's chats a while ago. slow: it answers, slowly. A chat that is at an offer leaves it at
   * once only when it is failing: leaving costs a full read of the conversation, so slowness waits
   * for the start of a turn, and an offer that did not answer another chat is left when it does
   * not answer this one.
   */
  trouble?: 'failing' | 'resting' | 'slow'
  /** Dollars for one step of this conversation at it. */
  step: number
  /** The share of its reading taken to be at the lower price, and whether that was seen or assumed. */
  share: number
  seen?: LabOfferSeen
}

/** Every offer judged and priced: the usable ones first, cheapest step first; then the others, the same way. */
export function rankOffers(all: LabOffer[], needs: OfferNeeds, shape: StepShape, seen: Record<string, LabOfferSeen> = {}, now = Date.now()): RankedOffer[] {
  return all
    .map((offer): RankedOffer => {
      const share = cachedShare(offer, seen[offer.tag])
      const ruled = ruledOut(offer, all, needs)
      const fails = ruled ? undefined : failing(offer)
      const rests = ruled || fails ? undefined : resting(seen[offer.tag], now)
      const lags = ruled || fails || rests ? undefined : slow(offer, all)
      const out = ruled ?? fails ?? rests ?? lags
      return { offer, out, passing: out && !ruled ? true : undefined, trouble: fails ? 'failing' : rests ? 'resting' : lags ? 'slow' : undefined, step: stepPrice(offer, shape, share), share, seen: seen[offer.tag] }
    })
    .sort((a, b) => Number(!!a.out) - Number(!!b.out) || a.step - b.step || a.offer.tag.localeCompare(b.offer.tag))
}

/**
 * How an offer has done against what OpenRouter says to expect of it, from the steps timed in the
 * owner's chats: slow when it wrote at under 60% of the listed speed, or took over twice the listed
 * wait (and over two seconds more). undefined: nothing to compare.
 */
export function measuredAgainst(offer: LabOffer, firstMs: number | undefined, speed: number | undefined): 'as expected' | 'slower than listed' | undefined {
  const slowWrite = speed !== undefined && offer.speed !== undefined && speed < offer.speed * 0.6
  const slowStart = firstMs !== undefined && offer.firstMs !== undefined && firstMs > offer.firstMs * 2 && firstMs - offer.firstMs > 2000
  if (slowWrite || slowStart) return 'slower than listed'
  return (speed !== undefined && offer.speed !== undefined) || (firstMs !== undefined && offer.firstMs !== undefined) ? 'as expected' : undefined
}

/** What the lab's pages are told about a session's offer (lab:offers). */
export interface LabOffersView {
  model: string
  /** The app picks (LabRouting.pick), and this model has offers to pick from. */
  picking: boolean
  /** The offer the session's steps ask for now. Absent: none chosen yet, or OpenRouter decides. */
  current?: string
  /** Who chose it: the app, or the owner by hand in this chat. */
  by?: 'app' | 'owner'
  /** The service is taken to remember the conversation still, so a change costs a full read. */
  warm: boolean
  shape: StepShape
  /** The floor in force and where it comes from. */
  floor: number
  maker?: { provider: string; precision?: string }
  ranked: (RankedOffer & { switch: number })[]
  /** The current offer in this chat's latest steps: the wait for the first word, tokens a second, and the share read at the lower price. */
  measured?: { steps: number; firstMs?: number; speed?: number; cachedShare?: number; verdict?: 'as expected' | 'slower than listed' }
  /** When the list was read from OpenRouter. */
  at: number
  /** The list could not be read: why. */
  error?: string
}
