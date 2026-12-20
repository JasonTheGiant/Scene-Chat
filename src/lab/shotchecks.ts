/**
 * The checks of the shot library's regression set (docs/shot-library.md, scripts/shotscenes.json):
 * what a rule can say of one scene's turn, and the two frame measures of its video. One module for
 * both runners: scripts/shotset.mjs (through the audit API, frames read with ffmpeg) and the lab's
 * saved trial of the set (src/lab/shotrun.ts, frames read by ComfyUI as every lab measure reads
 * them). Both hand it the same things, so a scene passes or fails by the same rule either way.
 *
 * It imports nothing and uses only syntax that Node can run with its types stripped: shotset.mjs is
 * a plain script that loads it as it is.
 *
 * A text the screen withholds (anything that is not a string) cannot be checked and counts as "not
 * checked", never as a pass.
 */

/** A scene of the set, as scripts/shotscenes.json has it. */
export interface ShotScene {
  id: string
  /** The card of the shot library the director is expected to choose. */
  card: string
  /** What the owner says: the message the scene's turn answers. */
  text: string
  camera: 'still' | 'moves'
  /** A pattern the staging of the first picture has to match (the figures' place and doing). */
  picture?: string
  /** Patterns the account (what the video has happen) has to match, and must not. */
  account?: { must?: string; not?: string }
  /** Patterns the camera's move has to match, and must not, when it moves. */
  move?: { must?: string; not?: string }
  video?: { background?: 'holds' | 'moves'; pace?: 'walk'; speech?: 'none' }
  /** The owner's direction sent with the message. */
  guide?: { shot?: string; reply?: string }
  /** What to look at, for the eye. */
  eye?: string
}

/** A pass, a fail, or a text that was withheld or a measure that was not taken. */
export type CheckOutcome = 'pass' | 'FAIL' | 'not checked'

/** What was seen of one scene's turn. Texts as they were handed over: a string, or anything else when withheld. */
export interface SceneSeen {
  /** The card the director chose (image.shot): undefined when the direction was made without the shot library. */
  shot?: unknown
  /** The director's camera: "still", or the sentence of the move. */
  camera?: unknown
  /** The staging of the first picture: each figure's place and doing (stagingOf). */
  staging?: string
  /** The account: what the video has happen (image.motion). */
  account?: unknown
  /** The video, when it was there to measure. */
  video?: {
    /** The words said in the video, as handed over. */
    speech?: unknown
    /** The background measure (backgroundOf), when taken. */
    background?: number
    /** The step measure (gaitOf), when taken. */
    gait?: Gait
  }
  /** The video was made (finished). */
  videoMade: boolean
}

/** The place behind the figure moves at this measure or more (calibrated on renders of 2026-12-12). */
export const BACKGROUND_MOVES = 20
/** A walk whose faster half takes more steps a second than this is a jog (the owner's verdicts of 2026-12-12). */
export const PACE_JOGS = 2.2
/** The background measure reads frames this many pixels a side, grey. */
export const BACKGROUND_SIDE = 48
/** The step measure reads each frame's middle strip at this size, grey. */
export const GAIT_WIDTH = 24
export const GAIT_HEIGHT = 240
/** The strip of the step measure, as shares of the frame: from 0.35 of the width, 0.3 wide, the upper 0.7. */
export const GAIT_STRIP = { left: 0.35, width: 0.3, height: 0.7 }

/** A text as it was handed over, or nothing when it was withheld. */
export const textOf = (x: unknown): string | undefined => (typeof x === 'string' ? x : undefined)

/** The staging of a direction's first picture as the checks read it: each figure's place and doing, figures apart by " | ". */
export function stagingOf(figures: unknown): string {
  if (!Array.isArray(figures)) return ''
  return figures
    .map((f) => {
      const o = (f ?? {}) as { place?: unknown; doing?: unknown }
      return [textOf(o.place), textOf(o.doing)].filter(Boolean).join(', ')
    })
    .join(' | ')
}

/**
 * Does the place behind the figure hold, or move? The first and the last of six frames spread over the
 * video, BACKGROUND_SIDE a side, grey (one byte a pixel). The figure is in the middle, so the measure is
 * taken on a ring of ten blocks along the top and the two sides: per block the mean difference between
 * the first frame and the last, and of the ten the median, so that an arm or a head crossing one block
 * does not count as a camera move.
 */
export function backgroundOf(first: Uint8Array, last: Uint8Array): number {
  const S = BACKGROUND_SIDE
  const block = (x0: number, y0: number, w: number, h: number): number => {
    let sum = 0
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) sum += Math.abs(first[y * S + x] - last[y * S + x])
    return sum / (w * h)
  }
  const blocks: number[] = []
  for (let i = 0; i < 4; i++) blocks.push(block(i * 12, 0, 12, 12))
  for (let i = 0; i < 3; i++) blocks.push(block(0, 12 + i * 12, 8, 12), block(S - 8, 12 + i * 12, 8, 12))
  blocks.sort((a, b) => a - b)
  return +((blocks[4] + blocks[5]) / 2).toFixed(1)
}

export interface Gait {
  /** Steps a second over the clip, and in its faster half. */
  steps: number
  fastest: number
  /** The bounce, in percent of the frame's height. */
  bounce: number
}

/**
 * How fast does the person in the middle walk? Every frame's middle strip (GAIT_STRIP, at GAIT_WIDTH by
 * GAIT_HEIGHT, grey, one byte a pixel) becomes one brightness value per row; the shift of that profile
 * from one frame to the next is the body's rise or fall. Summed up, with the slow drift taken out, it
 * goes up and down once a step, and the upward crossings are counted: steps a second over the clip and
 * in its faster half (a walk that quickens midway), and the bounce in percent of the frame's height. It
 * reads a figure seen from the front or the back; from the side it counts too few. Fewer than 20
 * frames: nothing.
 */
export function gaitOf(strips: Uint8Array[], fps = 25): Gait | undefined {
  const W = GAIT_WIDTH
  const H = GAIT_HEIGHT
  const n = strips.length
  if (n < 20) return undefined
  const prof: Float64Array[] = []
  for (let f = 0; f < n; f++) {
    const p = new Float64Array(H)
    for (let y = 0; y < H; y++) {
      let s = 0
      for (let x = 0; x < W; x++) s += strips[f][y * W + x]
      p[y] = s / W
    }
    prof.push(p)
  }
  const apart = (a: Float64Array, b: Float64Array, d: number): number => {
    let s = 0
    for (let y = 12; y < H - 12; y++) s += (a[y] - b[y + d]) ** 2
    return s
  }
  const pos = [0]
  for (let f = 1; f < n; f++) {
    const at: number[] = []
    for (let d = -10; d <= 10; d++) at.push(apart(prof[f - 1], prof[f], d))
    const best = at.indexOf(Math.min(...at))
    // between two whole rows: the lowest point of the curve through the best shift and its neighbours
    const den = best > 0 && best < 20 ? at[best - 1] - 2 * at[best] + at[best + 1] : 0
    pos.push(pos[f - 1] + best - 10 + (den > 0 ? (at[best - 1] - at[best + 1]) / (2 * den) : 0))
  }
  const mean = (list: number[], i: number, k: number): number => {
    let s = 0
    let c = 0
    for (let j = Math.max(0, i - k); j <= Math.min(n - 1, i + k); j++, c++) s += list[j]
    return s / c
  }
  const drift = pos.map((v, i) => v - mean(pos, i, 8))
  const wave = drift.map((_, i) => mean(drift, i, 1))
  const steps = (from: number, to: number): number => {
    let count = 0
    let low = false
    for (let i = from; i < to; i++) {
      if (wave[i] < -0.15) low = true
      else if (wave[i] > 0.15 && low) {
        count++
        low = false
      }
    }
    return +(count / ((to - from) / fps)).toFixed(1)
  }
  const half = Math.floor(n / 2)
  return { steps: steps(0, n), fastest: Math.max(steps(0, half), steps(half, n)), bounce: +((Math.sqrt(wave.reduce((s, v) => s + v * v, 0) / n) / H) * 100).toFixed(2) }
}

/**
 * The checks of one scene, by name, in the order the runner reports them: the card (only a direction
 * made with the shot library names one), the camera, the staging, the account, the move; of the video
 * when it was there to measure, the spoken line, the background and the pace; and a video that was not
 * made.
 */
export function checkScene(scene: ShotScene, seen: SceneSeen): Record<string, CheckOutcome> {
  const out: Record<string, CheckOutcome> = {}
  const check = (name: string, ok: boolean | undefined): void => {
    out[name] = ok === undefined ? 'not checked' : ok ? 'pass' : 'FAIL'
  }
  const camera = textOf(seen.camera)
  const account = textOf(seen.account)
  if (seen.shot !== undefined) check('card', seen.shot === scene.card)
  check('camera', camera === undefined ? undefined : scene.camera === 'still' ? camera === 'still' : camera !== 'still')
  if (scene.picture) check('picture', seen.staging ? new RegExp(scene.picture, 'i').test(seen.staging) : undefined)
  if (scene.account?.must) check('account says', account === undefined ? undefined : new RegExp(scene.account.must, 'i').test(account))
  if (scene.account?.not) check('account avoids', account === undefined ? undefined : !new RegExp(scene.account.not, 'i').test(account))
  // the move, as the director said it: a shot's own move, and not the sentence of another shot
  const said = camera === undefined || camera === 'still' ? undefined : camera
  if (scene.move?.must) check('move says', said === undefined ? undefined : new RegExp(scene.move.must, 'i').test(said))
  if (scene.move?.not) check('move avoids', said === undefined ? undefined : !new RegExp(scene.move.not, 'i').test(said))
  const v = seen.video
  if (v) {
    // a shot that carries no spoken line (a mouth the camera does not see): the video is made without one
    if (scene.video?.speech === 'none') check('no line', !textOf(v.speech))
    if (scene.video?.background && v.background !== undefined) check('background', scene.video.background === 'moves' ? v.background >= BACKGROUND_MOVES : v.background < BACKGROUND_MOVES)
    // a scene of people who walk: nobody jogs, in either half of the clip
    if (scene.video?.pace === 'walk' && v.gait) check('pace', v.gait.fastest <= PACE_JOGS)
  }
  if (!seen.videoMade) check('video made', false)
  return out
}
