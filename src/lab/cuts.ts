import { difference, type Pixels } from './png'

/**
 * Where a video cuts, measured: every frame against the next (png.ts difference, on frames scaled
 * down), and a cut is one step that stands far above the step before it and the step after it.
 * Looking for cuts by eye on contact sheets misses them and misplaces them (seen 2026-12-07: a hard
 * cut never found in one video, another placed 16 frames from where it was), and a video model's
 * failure at a far end picture is exactly this: it does not move to the end state, it jumps to it.
 *
 * The rule is set on thirteen videos of one session, 137 or 141 frames each, measured at a width of
 * 192, whose cuts the owner had named by watching or that are plain in the numbers. Every cut was at
 * least 2.6 times the larger of its two adjacent steps. No other step of 5 or more was above 1.8
 * times its neighbours: not where the motion was fastest (motion rises and falls over several
 * frames), and not where a model pulses every second or fourth frame. So a step counts as a cut at
 * CUT_TIMES times the larger step next to it, if it is also a real change of the picture
 * (CUT_FLOOR).
 *
 * Measured against the two steps next to it and not against a wider stretch, because cuts come in
 * pairs: a model that jumps to another state and back a few frames later (two cuts 8 frames apart in
 * the same session) would have each cut hide the other.
 *
 * What it does not see: a cross-dissolve and a room that changes gradually are several steps of
 * about the same size, none of which stands above its neighbours. Those are for the eyes.
 */
export const CUT_WIDTH = 192
const CUT_TIMES = 2.2
const CUT_FLOOR = 5

export interface FrameStep {
  /** The frame before the step and the one after it, counted from 1 as video_frames counts them. */
  fromFrame: number
  toFrame: number
  /** Mean absolute difference per colour channel between the two, 0-255. */
  meanAbs: number
  /** Share of the picture that changed visibly. */
  changedShare: number
  /** How many times the larger of the two steps next to it this step is. */
  timesNeighbours: number
}

export interface CutReport {
  totalFrames: number
  /** The middle value of all steps: what ordinary motion in this video measures. */
  typicalStep: number
  cuts: FrameStep[]
  /** The three largest steps, cuts or not: what the most abrupt moments of the video are. */
  largestSteps: FrameStep[]
}

export function findCuts(frames: Pixels[]): CutReport {
  const steps = frames.slice(1).map((f, i) => difference(frames[i], f))
  const all: FrameStep[] = steps.map((s, i) => {
    const beside = Math.max(steps[i - 1]?.meanAbs ?? 0, steps[i + 1]?.meanAbs ?? 0, 0.5)
    return { fromFrame: i + 1, toFrame: i + 2, meanAbs: s.meanAbs, changedShare: s.changedShare, timesNeighbours: Number((s.meanAbs / beside).toFixed(1)) }
  })
  const sorted = all.map((s) => s.meanAbs).sort((a, b) => a - b)
  const bySize = [...all].sort((a, b) => b.meanAbs - a.meanAbs)
  return {
    totalFrames: frames.length,
    typicalStep: sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0,
    cuts: all.filter((s) => s.meanAbs >= CUT_FLOOR && s.timesNeighbours >= CUT_TIMES),
    largestSteps: bySize.slice(0, 3)
  }
}

/** Two videos frame for frame, as video_compare answers (the trial's rows too). */
export interface VideoComparison {
  framesCompared: number
  /** The frame counts, when they differ. */
  frames?: { a: number; b: number }
  firstFrame: number
  middleFrame: number
  lastFrame: number
  furthestApart: { frame: number; meanAbs: number }
  average: number
  /** How far each video travels from its own first frame to its own last: the scale the difference is read against. */
  ownTravel: { a: number; b: number }
  verdict: string
}

/**
 * How far apart two videos are, frame for frame: frame 1 of one against frame 1 of the other, and so
 * on to the end of the shorter one (frames as videoSmallFrames gives them, at one width). Undefined
 * when either has no frame or the two differ in size.
 */
export function compareVideos(x: Pixels[], y: Pixels[]): VideoComparison | undefined {
  const n = Math.min(x.length, y.length)
  if (!n || x[0].width !== y[0].width || x[0].height !== y[0].height) return undefined
  const apart = Array.from({ length: n }, (_, i) => difference(x[i], y[i]).meanAbs)
  const furthest = apart.indexOf(Math.max(...apart))
  const travel = { a: difference(x[0], x[x.length - 1]).meanAbs, b: difference(y[0], y[y.length - 1]).meanAbs }
  const last = apart[n - 1]
  const scale = Math.max(travel.a, travel.b, 1)
  const average = Number((apart.reduce((s, v) => s + v, 0) / n).toFixed(2))
  return {
    framesCompared: n,
    frames: x.length === y.length ? undefined : { a: x.length, b: y.length },
    firstFrame: apart[0],
    middleFrame: apart[Math.floor(n / 2)],
    lastFrame: last,
    furthestApart: { frame: furthest + 1, meanAbs: apart[furthest] },
    average,
    ownTravel: travel,
    verdict:
      average < 1.5
        ? 'The same video to the eye: what differs between the two jobs had next to no effect.'
        : `They are ${average} apart on average and ${last} at the last frame, which is ${Math.round((last / scale) * 100)}% of how far a video here travels from its first frame to its last (${scale}). ${
            last < scale * 0.2 ? 'They end on nearly the same picture: whatever differs between the two jobs did not decide the ending.' : 'They end on different pictures.'
          }`
  }
}
