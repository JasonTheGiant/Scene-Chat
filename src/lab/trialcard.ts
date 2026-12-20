import { basename } from 'node:path'
import type { LabTrialCard, LabTrialMedia, LabTrialRendering, LabTrialTile, LabTrialTileState, LabTrialWriting, TurnStage } from '../shared/lab'
import type { ImageRecord } from './tools'
import type { KeptTrial, TrialLayout, TrialLive } from './trial'
import * as st from './trialstages'

/**
 * The owner's card of a kept trial (docs/trial-tool.md, slice 4): what the lab page is sent of it.
 * Made from the trial as kept (its layout, its results, its blind shuffle), the session's media (their
 * tags, reviews and files) and what is being made now.
 *
 * A blind trial whose labels are not back is sent so that nothing tells its tiles apart: while it runs,
 * only how many tiles are done, being made and waiting (no tile of its own, no preview); once it is
 * over, its tiles in the shuffle kept with the trial, each with a random name and its media served by
 * that name, without the variant, the run, the seed, the times, the media's id, why one failed, the
 * plan or what it is made from. session.ts keeps the trial's media, its tool row's arguments and answer
 * and its sheet off the page as well, until the labels are back.
 */

type Tile = TrialLayout['tiles'][number]

export interface CardContext {
  sessionId: string
  /** The tool call's row the card stands in. */
  itemId?: string
  /** The session's media, by id. */
  images: Map<string, ImageRecord>
  /** What the trial is making now, while it is being made. */
  live?: TrialLive
}

const STAGE_WORDS: Record<TurnStage, string> = {
  reply: 'the reply',
  direction: 'the direction',
  caption: 'the caption',
  picture: 'the picture',
  motion_prompt: 'the motion prompt',
  video: 'the video',
  sound: 'the sound',
  voice: 'the voice'
}

const enc = encodeURIComponent
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`
const round = (n: number, d = 1): number => Math.round(n * 10 ** d) / 10 ** d

/** Whether the owner's page may see which tile is which: a blind trial's labels are back, or it is not blind. */
export const labelled = (t: KeptTrial): boolean => !t.call.blind || !!t.blind?.revealed

/** A tile's name for the card's calls: a blind trial's random one, else its variant and run. */
const tileId = (t: KeptTrial, tile: Tile): string => (t.call.blind && t.blind?.tokens[tile.key]) || tile.key

const labelOf = (tile: Tile): string => `${tile.base ? `${tile.base}: ` : ''}${tile.variant} run ${tile.run}`

/** The media a tile shows: its last stage's render. */
function mediaIdOf(t: KeptTrial, tile: Tile): string | undefined {
  const r = t.results[tile.line.at(-1)!.print]
  return r && !r.failed ? r.render?.image : undefined
}

/** The tile a name of the card's calls names (a blind trial's random name, or variant|run), and the media it shows. */
export function tileOf(t: KeptTrial, id: string): { tile: Tile; image?: string } | undefined {
  const tile = t.layout?.tiles.find((x) => tileId(t, x) === id || (labelled(t) && x.key === id))
  return tile ? { tile, image: mediaIdOf(t, tile) } : undefined
}

/** Every session media id a trial's tiles show. */
export const tileImages = (t: KeptTrial): string[] => (t.layout?.tiles ?? []).map((x) => mediaIdOf(t, x)).filter((x): x is string => !!x)

/**
 * The owner's review of a tile's media as the trial counts it. A blind trial can show media the session
 * had made before it (the very job made already, sameAs): a review given before the trial began is of
 * that earlier showing, and neither stands on the tile nor counts toward the labels coming back, or it
 * would be judged before the owner saw it here (and tell them which tile it is).
 */
export function countedReview(t: KeptTrial, rec: ImageRecord | undefined): ImageRecord['review'] {
  const r = rec?.review
  if (!r || !t.call.blind) return r
  return r.at >= Date.parse(t.at) ? r : undefined
}

/** How many of a trial's tiles that show something have the owner's verdict, of how many. */
export function verdictsOf(t: KeptTrial, images: Map<string, ImageRecord>): { verdicts: number; of: number } {
  const shown = [...new Set(tileImages(t))].filter((id) => images.has(id))
  return { verdicts: shown.filter((id) => countedReview(t, images.get(id))?.verdict).length, of: shown.length }
}

function stateOf(t: KeptTrial, tile: Tile, live: TrialLive | undefined): { state: LabTrialTileState; why?: string } {
  const r = t.results[tile.line.at(-1)!.print]
  if (r && !r.failed) return { state: 'done' }
  if (r?.failed) return { state: 'failed', why: r.failed }
  if (t.making) {
    const on = (print: string): boolean => tile.line.some((s) => s.print === print)
    if ((live?.rendering && on(live.rendering)) || live?.keeping?.some(on)) return { state: 'generating' }
    if (live?.writing.some(on)) return { state: 'writing' }
    return { state: 'waiting' }
  }
  return { state: 'stopped', why: t.stopped ? 'Not made: the trial was stopped before it was.' : 'Not made.' }
}

function mediaOf(o: CardContext, t: KeptTrial, tile: Tile, id: string, veiled: boolean): LabTrialMedia | undefined {
  const rec = o.images.get(id)
  if (!rec) return undefined
  const info = rec.info as { width?: number; height?: number }
  const url = veiled ? `/media/trial/${enc(o.sessionId)}/${enc(t.id)}/${enc(t.blind?.tokens[tile.key] ?? '')}` : `/media/lab/${enc(o.sessionId)}/${enc(basename(rec.file))}`
  return {
    url,
    kind: rec.video ? 'video' : rec.audio ? 'sound' : 'picture',
    width: info.width,
    height: info.height,
    rating: rec.audio ? undefined : rec.rating,
    hidden: rec.hidden || undefined,
    review: countedReview(t, rec),
    state: rec.state
  }
}

/** The details pane of a tile: every stage its line went through that was made (not the record's), the shared ones marked. */
function detailsOf(t: KeptTrial, tile: Tile, firstOf: Map<string, Tile>): { writings: LabTrialWriting[]; renders: LabTrialRendering[] } {
  const writings: LabTrialWriting[] = []
  const renders: LabTrialRendering[] = []
  const seen = new Set<string>()
  for (const step of tile.line) {
    if (step.how === 'record' || seen.has(step.print)) continue
    seen.add(step.print)
    const r = t.results[step.print]
    if (!r) continue
    const first = firstOf.get(step.print)
    const sharedWith = first && first.key !== tile.key ? labelOf(first) : undefined
    const job = step.script ? `the turn to message ${step.script} of the script` : STAGE_WORDS[step.stage]
    const texts = {
      ...(r.models?.length ? { models: r.models } : {}),
      ...(r.calls ? { tokensRead: r.tokensRead, tokensWritten: r.tokensWritten } : {}),
      ...(typeof r.charged === 'number' ? { charged: r.charged } : {}),
      ...(r.calls && r.seconds ? { perSecond: round((r.tokensWritten ?? 0) / r.seconds) } : {})
    }
    if (r.render || !st.isWritten(step.stage)) {
      const x = r.render
      const files = x?.files ?? []
      const known = files.filter((f) => typeof f.GB === 'number')
      renders.push({
        job,
        ...(x ? { media: x.image } : {}),
        ...(x?.sameAs ? { sameAs: true } : {}),
        ...(sharedWith ? { sharedWith } : {}),
        ...(x
          ? {
              seconds: x.seconds,
              loadSeconds: x.loadSeconds,
              runSeconds: x.runSeconds,
              releaseSeconds: x.releaseSeconds,
              peakRamGB: x.peakRamGB,
              peakVramGB: x.peakVramGB,
              ...(files.length ? { files, filesGB: known.length ? round(known.reduce((s, f) => s + (f.GB ?? 0), 0), 2) : undefined } : {}),
              seed: x.seed,
              model: x.unet,
              workflow: x.workflow,
              size: x.width && x.height ? `${x.width}×${x.height}` : undefined,
              steps: x.steps,
              jobs: x.jobs,
              note: x.note
            }
          : {}),
        ...(r.failed ? { failed: r.failed } : {})
      })
      // a sound's prompt is written on the way to it: a text job of its own
      if (r.calls) writings.push({ job: `${job}'s prompt`, how: 'written', ...texts, seconds: undefined, perSecond: undefined, ...(sharedWith ? { sharedWith } : {}) })
      continue
    }
    const how: LabTrialWriting['how'] =
      step.how === 'kept'
        ? 'kept'
        : r.how === 'edited'
          ? 'edited'
          : r.how === 'passed'
            ? 'passed'
            : r.how === 'record'
              ? 'record'
              : 'written'
    writings.push({
      job,
      how,
      ...(how === 'written' ? { ...texts, seconds: r.seconds } : {}),
      ...(sharedWith ? { sharedWith } : {}),
      ...(r.failed ? { failed: r.failed } : {}),
      ...(r.id ? { id: r.id } : {})
    })
  }
  return { writings, renders }
}

/** The totals at the foot of the card: every stage the trial made counted once, however many tiles share it. */
function totalsOf(t: KeptTrial): LabTrialCard['totals'] {
  const out = { renders: 0, writings: 0, seconds: 0, renderSeconds: 0, charged: 0, priced: false }
  for (const r of Object.values(t.results)) {
    if (r.how !== 'made' || !r.madeFor) continue
    if (r.render) {
      if (!r.render.sameAs) {
        out.renders++
        out.renderSeconds += r.render.seconds ?? 0
      }
    } else out.seconds += r.seconds ?? 0
    out.writings += r.calls ?? 0
    if (typeof r.charged === 'number') {
      out.charged += r.charged
      out.priced = true
    }
  }
  const wall = (t.answer?.total as { wallSeconds?: unknown } | undefined)?.wallSeconds
  return {
    renders: out.renders,
    writings: out.writings,
    seconds: round(out.seconds),
    renderSeconds: round(out.renderSeconds),
    ...(out.priced ? { charged: round(out.charged, 6) } : {}),
    ...(typeof wall === 'number' ? { wallSeconds: wall } : {})
  }
}

/** The owner's card of a kept trial; nothing for one kept before cards (it has no layout), whose row stays a plain one. */
export function cardOf(t: KeptTrial, o: CardContext): LabTrialCard | undefined {
  const layout = t.layout
  if (!layout) return undefined
  const veiled = !labelled(t)
  // of one variant on several bases, the bases are what tells the tiles apart: while veiled they are shuffled
  // together, and the bases' names (the orchestrator's) are not shown
  const acrossBases = veiled && !!layout.bases && layout.variants.length === 1
  const live = t.making ? o.live : undefined
  const states = new Map(layout.tiles.map((tile) => [tile.key, stateOf(t, tile, live)]))
  const over = (s: LabTrialTileState): boolean => s === 'done' || s === 'failed' || s === 'stopped'
  const done = [...states.values()].filter((s) => s.state === 'done' || s.state === 'failed').length
  const state: LabTrialCard['state'] = t.making ? 'running' : t.stopped ? 'stopped' : 'done'
  const verdicts = verdictsOf(t, o.images)
  const head = {
    sessionId: o.sessionId,
    id: t.id,
    ...(o.itemId ? { itemId: o.itemId } : {}),
    ...(t.call.label ? { label: t.call.label } : {}),
    make: layout.make,
    shows: layout.shows,
    ...(layout.shows === 'text' && t.call.showTexts ? { textsOpen: true } : {}),
    tested: `${STAGE_WORDS[layout.make]}: ${plural(layout.variants.length, 'variant')}${layout.bases ? ` on ${plural(layout.bases.length, 'base')}` : ''}, ${plural(layout.repeats, 'run')} each`,
    state,
    repeats: layout.repeats,
    ...(t.call.blind ? { blind: { ...(t.blind?.revealed ? { revealed: t.blind.revealed } : {}), ...verdicts } } : {}),
    estimate: { renders: layout.estimate.renders, writings: layout.estimate.writings, minutes: round(layout.estimate.gpuSeconds / 60) },
    progress: { done, of: layout.tiles.length, startedAt: Date.parse(t.at), ...(t.ended ? { endedAt: Date.parse(t.ended) } : {}) },
    totals: totalsOf(t),
    ...(layout.bases && !acrossBases ? { bases: layout.bases.map((b) => (veiled ? { name: b.name } : { name: b.name, base: b.base })) } : {})
  }
  // of several bases, the tiles of each base apart, in the order of bases
  const bases: (string | undefined)[] = layout.bases?.map((b) => b.name) ?? [undefined]

  if (veiled) {
    // while it runs: how many tiles are done, being made and waiting, and nothing of which is which
    if (t.making) {
      const counts = { done: 0, making: 0 }
      for (const s of states.values()) {
        if (over(s.state)) counts.done++
        else if (s.state === 'generating' || s.state === 'writing') counts.making++
      }
      const slots: LabTrialTile[] = layout.tiles.map((_, i) => ({ id: `slot-${i + 1}`, state: i < counts.done ? 'done' : i < counts.done + counts.making ? 'generating' : 'waiting' }))
      return { ...head, variants: [{ name: '', changes: [], tiles: slots }] }
    }
    // over: the tiles together, in the shuffle kept with the trial
    const byKey = new Map(layout.tiles.map((x) => [x.key, x]))
    // across bases: by each tile's random name, a shuffle of every tile (the kept one is within each base)
    const order = acrossBases
      ? layout.tiles.map((x) => x.key).sort((a, b) => ((t.blind?.tokens[a] ?? a) < (t.blind?.tokens[b] ?? b) ? -1 : 1))
      : t.blind?.order.length === layout.tiles.length
        ? t.blind.order
        : layout.tiles.map((x) => x.key)
    const tiles = order.map((key): LabTrialTile & { of?: string } => {
      const tile = byKey.get(key)!
      const s = states.get(key)!.state
      const image = mediaIdOf(t, tile)
      const r = t.results[tile.line.at(-1)!.print]
      return {
        id: tileId(t, tile),
        state: s,
        ...(image ? { media: mediaOf(o, t, tile, image, true) } : {}),
        ...(layout.shows === 'text' && r && !r.failed ? { text: r.text } : {}),
        of: tile.base
      }
    })
    if (acrossBases) return { ...head, variants: [{ name: '', changes: [], tiles: tiles.map(({ of: _of, ...x }) => x) }] }
    // a group per base (the shuffle was within each base), and its name: which scene a tile is of says nothing of its variant
    return {
      ...head,
      variants: bases.map((b) => ({
        name: '',
        ...(b !== undefined ? { base: b } : {}),
        changes: [],
        tiles: tiles.filter((x) => x.of === b).map(({ of: _of, ...x }) => x)
      }))
    }
  }

  const firstOf = new Map<string, Tile>()
  for (const tile of layout.tiles) for (const step of tile.line) if (!firstOf.has(step.print)) firstOf.set(step.print, tile)
  const variants = bases.flatMap((b) =>
    layout.variants.map((v) => ({
    name: v.name,
    ...(b !== undefined ? { base: b } : {}),
    changes: v.changes,
    tiles: layout.tiles
      .filter((tile) => tile.variant === v.name && tile.base === b)
      .map((tile): LabTrialTile => {
        const { state: s, why } = states.get(tile.key)!
        const last = tile.line.at(-1)!
        const r = t.results[last.print]
        // a picture has its number when its render starts: the tile shows it rendering
        const image = mediaIdOf(t, tile) ?? (s === 'generating' ? [...o.images].find(([, rec]) => rec.state === 'rendering' && rec.info.trial === t.id && rec.info.print === last.print)?.[0] : undefined)
        return {
          id: tileId(t, tile),
          variant: tile.variant,
          run: tile.run,
          ...(tile.base ? { base: tile.base } : {}),
          state: s,
          ...(why ? { why } : {}),
          ...(image ? { image, media: mediaOf(o, t, tile, image, false) } : {}),
          ...(layout.shows === 'text' && r && !r.failed ? { text: r.text } : {}),
          ...detailsOf(t, tile, firstOf)
        }
      })
    }))
  )
  const across = ((t.answer?.measured as { acrossBases?: { variants?: unknown } } | undefined)?.acrossBases?.variants ?? undefined) as LabTrialCard['acrossBases']
  return { ...head, base: layout.base, variants, ...(layout.bases && Array.isArray(across) ? { acrossBases: across } : {}) }
}
