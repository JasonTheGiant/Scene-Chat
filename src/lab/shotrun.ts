import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Node, StageResult } from './trialstages'
import type { Pixels } from './png'
import { contactSheet, scaled } from './sheet'
import * as checks from './shotchecks'
import type { ShotScene } from './shotchecks'
import { saveShotTestFile } from '../server/shottests'

/**
 * The shot library's regression set as a saved trial of the lab (slice 6, docs/shot-library.md): its
 * bases are the scenes of scripts/shotscenes.json, each one message played as a script on a chat with
 * a made-up character, sent with video. When the trial has made them, each scene's turn is checked as
 * scripts/shotset.mjs checks it (the same module, shotchecks.ts): the card the director chose, the
 * camera, the staging, the account and the move against the scene's patterns, and the video by its
 * frames (the background, the pace), read through ComfyUI as every lab measure reads them, without
 * ffmpeg. The run is handed to the Rules page as shotset.mjs hands one (server/shottests.ts).
 */

/** Where the scenes are: the regression set's own file, read when the set runs, so that a scene added or moved is run as it is now. */
export const SCENES_FILE = resolve(__dirname, '../../scripts/shotscenes.json')

/** The scenes of the set, as the file has them now. */
export function shotScenes(): ShotScene[] {
  const raw = JSON.parse(readFileSync(SCENES_FILE, 'utf8')) as { scenes?: ShotScene[] }
  if (!Array.isArray(raw.scenes) || !raw.scenes.length) throw new Error(`${SCENES_FILE} has no scenes.`)
  return raw.scenes
}

/**
 * The regression set as one trial call: a base per scene, each the scene's message (with the owner's
 * direction when the scene has one) played as a script after a message of the test chat, sent with
 * video, the video made, one run, the baseline alone unless changes are given.
 */
export function regressionCall(chat: string, message: string, o: { only?: string[] } = {}): Record<string, unknown> {
  const scenes = shotScenes().filter((s) => !o.only?.length || o.only.includes(s.id))
  if (!scenes.length) throw new Error(`No scene of the set is named ${o.only?.join(', ')}. The scenes: ${shotScenes().map((s) => s.id).join(', ')}.`)
  return {
    bases: scenes.map((s) => ({ name: s.id, script: { chat, message, messages: [{ text: s.text, send: 'video', ...(s.guide ? { guide: s.guide } : {}) }] } })),
    make: 'video',
    repeats: 1
  }
}

/** One base of the trial as the checks read it: its name (the scene's id), its variants and their lines, and the small frames of its videos the trial's measures read. */
export interface ScenePart {
  name: string
  variants: string[]
  lines: Map<string, Node[][]>
  frames?: Map<string, Pixels[] | undefined>
}

export interface SceneHost {
  trial: string
  label?: string
  stopped?: boolean
  imageBytes(id: string): Promise<Buffer>
  videoFile(id: string): Promise<{ data: Buffer; ext: string }>
  /** Every frame of a video, small: read only when the trial's measures did not read them. */
  videoFrames(id: string): Promise<Pixels[]>
}

/** A frame in grey, one byte a pixel, scaled to a size. */
function grey(p: Pixels, width: number, height: number): Uint8Array {
  const s = scaled(p, width, height)
  const out = new Uint8Array(width * height)
  for (let i = 0; i < out.length; i++) out[i] = Math.round(0.299 * s.data[i * 3] + 0.587 * s.data[i * 3 + 1] + 0.114 * s.data[i * 3 + 2])
  return out
}

/** A part of a frame: from x0, y0, so wide and high (in pixels of the frame). */
function crop(p: Pixels, x0: number, y0: number, w: number, h: number): Pixels {
  const out = new Uint8Array(w * h * p.channels)
  for (let y = 0; y < h; y++) out.set(p.data.subarray(((y0 + y) * p.width + x0) * p.channels, ((y0 + y) * p.width + x0 + w) * p.channels), y * w * p.channels)
  return { width: w, height: h, channels: p.channels, data: out }
}

/** The background measure on a video's frames: the first and the last of six spread over it (as ffmpeg's fps=6/length picks them), 48 a side, grey. */
export function backgroundOfFrames(frames: Pixels[]): number | undefined {
  if (frames.length < 2) return undefined
  const at = (i: number): Pixels => frames[Math.min(frames.length - 1, Math.round((i * frames.length) / 6))]
  const S = checks.BACKGROUND_SIDE
  return checks.backgroundOf(grey(at(0), S, S), grey(at(5), S, S))
}

/** The step measure on a video's frames: each frame's middle strip, 24 by 240, grey. */
export function gaitOfFrames(frames: Pixels[], fps: number): checks.Gait | undefined {
  const strips = frames.map((f) => {
    const x0 = Math.round(f.width * checks.GAIT_STRIP.left)
    const w = Math.max(1, Math.round(f.width * checks.GAIT_STRIP.width))
    const h = Math.max(1, Math.round(f.height * checks.GAIT_STRIP.height))
    return grey(crop(f, x0, 0, w, h), checks.GAIT_WIDTH, checks.GAIT_HEIGHT)
  })
  return checks.gaitOf(strips, fps)
}

const two = (n: number): string => String(n).padStart(2, '0')
const plain = (s: string): string => s.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'lab'

/**
 * Checks every scene of a regression trial, variant by variant and run by run, and hands each to the
 * Rules page as a run of its own (YYYYMMDD-HHMM-<label>, the variant's name after it when it is not
 * the baseline, the run's number when there are several). What the answer says of it: per scene and
 * tile, its checks, and how many scenes pass what a rule can check.
 */
export async function checkScenes(parts: ScenePart[], results: Map<string, StageResult>, host: SceneHost): Promise<Record<string, unknown>> {
  const scenes = shotScenes()
  const d = new Date()
  const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`
  const label = plain(host.label ?? host.trial)
  const out: Record<string, unknown>[] = []
  const runs = new Set<string>()
  const notHanded: string[] = []
  for (const part of parts) {
    const scene = scenes.find((s) => s.id === part.name)
    if (!scene) {
      out.push({ scene: part.name, notChecked: 'no scene of the set has this name now (scripts/shotscenes.json)' })
      continue
    }
    for (const variant of part.variants)
      for (const [i, line] of (part.lines.get(variant) ?? []).entries()) {
        const get = (stage: string): StageResult | undefined => {
          const n = line.find((x) => x.stage === stage)
          return n ? results.get(n.how === 'kept' ? n.from!.print : n.print) : undefined
        }
        const direction = get('direction')
        const video = get('video')
        const picture = get('picture')
        const image = direction?.swipe?.director?.image as { shot?: unknown; camera?: unknown; figures?: unknown; motion?: unknown } | undefined
        const made = !!video?.render?.image && !video.failed
        let measured: checks.SceneSeen['video']
        let frames: Pixels[] | undefined
        if (made) {
          frames = part.frames?.get(video!.render!.image) ?? (host.stopped ? undefined : await host.videoFrames(video!.render!.image).catch(() => undefined))
          if (frames?.length) {
            const fps = video!.render!.fps || 25
            measured = { speech: video!.render!.line ?? get('motion_prompt')?.motion?.line, background: backgroundOfFrames(frames), ...(scene.video?.pace === 'walk' ? { gait: gaitOfFrames(frames, fps) } : {}) }
          }
        }
        const result = checks.checkScene(scene, { shot: image?.shot, camera: image?.camera, staging: checks.stagingOf(image?.figures), account: image?.motion, video: measured, videoMade: made })
        const several = (part.lines.get(variant)?.length ?? 1) > 1
        const run = `${stamp}-${label}${variant === 'baseline' ? '' : `-${plain(variant)}`}${several ? `-r${i + 1}` : ''}`
        const tile: Record<string, unknown> = {
          scene: scene.id,
          ...(parts[0].variants.length > 1 ? { variant } : {}),
          ...(several ? { run: i + 1 } : {}),
          checks: result,
          ...(measured?.background !== undefined ? { background: measured.background } : {}),
          ...(measured?.gait ? { gait: measured.gait } : {}),
          ...(video?.render?.image ? { video: video.render.image } : {}),
          ...(direction?.failed ? { failed: direction.failed } : video?.failed ? { failed: video.failed } : {})
        }
        out.push(tile)
        // handed to the Rules page as shotset.mjs hands a scene
        try {
          const test = { scene: scene.id, card: scene.card, label: `${label}${variant === 'baseline' ? '' : ` ${variant}`}`, at: Date.now(), text: scene.text, eye: scene.eye, checks: result, background: measured?.background, shot: typeof image?.shot === 'string' ? image.shot : undefined, camera: typeof image?.camera === 'string' ? image.camera : undefined, from: `the lab's trial ${host.trial}` }
          saveShotTestFile(run, scene.id, 'test.json', Buffer.from(JSON.stringify(test, null, 1)))
          if (picture?.render?.image) saveShotTestFile(run, scene.id, 'picture.png', await host.imageBytes(picture.render.image))
          if (made) {
            const file = await host.videoFile(video!.render!.image).catch(() => undefined)
            if (file?.ext === 'mp4') saveShotTestFile(run, scene.id, 'video.mp4', file.data)
          }
          if (frames?.length) saveShotTestFile(run, scene.id, 'sheet.png', frameStrip(frames, video?.render?.fps))
          runs.add(run)
        } catch (e) {
          notHanded.push(`${scene.id}: ${(e as Error).message}`)
        }
      }
  }
  const checked = out.filter((x) => x.checks)
  const failed = checked.filter((x) => Object.values(x.checks as Record<string, string>).includes('FAIL'))
  return {
    how: 'Each scene checked as scripts/shotset.mjs checks it (src/lab/shotchecks.ts): the card the director chose, the camera, the staging of the first picture, the account and the move against the scene\'s patterns; of the video, the spoken line, the place behind the figure (background: held below 20, moves at 20 or more) and the pace of a walk, on the small frames the trial read. A text that was not there to check is "not checked", never a pass. Whether a video is good is for the owner: the Rules page shows each with its checks.',
    passed: `${checked.length - failed.length} of ${checked.length} pass what can be checked by rule`,
    scenes: out,
    handedTo: runs.size ? `The Rules page, "Kinds of story, moment and shot", as the run${runs.size === 1 ? '' : 's'} ${[...runs].join(', ')}.` : 'nothing was handed to the Rules page',
    ...(notHanded.length ? { notHanded } : {})
  }
}

/** A strip of twelve frames spread over the video, six to a row, as the sheet of a scene (shotset.mjs makes one with ffmpeg). */
function frameStrip(frames: Pixels[], fps?: number): Buffer {
  const tiles = Array.from({ length: 12 }, (_, i) => {
    const index = Math.min(frames.length - 1, Math.round((i * (frames.length - 1)) / 11))
    return { label: [fps ? `${(index / fps).toFixed(1)}s` : `${index + 1}`, ''] as [string, string], picture: frames[index] }
  })
  return contactSheet(tiles, 6, { maxSide: 1200 })
}
