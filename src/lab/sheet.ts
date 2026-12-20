import type { Pixels } from './png'
import { encodePng } from '../server/decisions'

/**
 * A contact sheet: many pictures in one, each in a tile with a label above it (a lab trial shows its
 * variants and runs this way, as one picture the orchestrator looks at instead of one picture each).
 * Built with what the project has: the PNG decoder of png.ts, the encoder of decisions.ts, a box
 * average to scale down, and a small bitmap font for the labels (no font file, no new dependency).
 */

/** A picture scaled to a size: each new pixel the average of the ones it covers (RGB out). */
export function scaled(p: Pixels, width: number, height: number): Pixels {
  const out = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor((y * p.height) / height)
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * p.height) / height))
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor((x * p.width) / width)
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * p.width) / width))
      let r = 0
      let g = 0
      let b = 0
      let n = 0
      for (let yy = y0; yy < y1; yy++)
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * p.width + xx) * p.channels
          r += p.data[i]
          g += p.data[i + 1]
          b += p.data[i + 2]
          n++
        }
      const o = (y * width + x) * 3
      out[o] = r / n
      out[o + 1] = g / n
      out[o + 2] = b / n
    }
  }
  return { width, height, channels: 3, data: out }
}

// 5 by 7 glyphs, a row per number, the high bit of five on the left
const GLYPHS: Record<string, number[]> = {
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 2, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 17, 25, 21, 19, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 21, 10],
  X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 17, 10, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
  '0': [14, 17, 19, 21, 25, 17, 14],
  '1': [4, 12, 4, 4, 4, 4, 14],
  '2': [14, 17, 1, 2, 4, 8, 31],
  '3': [31, 2, 4, 2, 1, 17, 14],
  '4': [2, 6, 10, 18, 31, 2, 2],
  '5': [31, 16, 30, 1, 1, 17, 14],
  '6': [6, 8, 16, 30, 17, 17, 14],
  '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 2, 12],
  '-': [0, 0, 0, 31, 0, 0, 0],
  '+': [0, 4, 4, 31, 4, 4, 0],
  '=': [0, 0, 31, 0, 31, 0, 0],
  _: [0, 0, 0, 0, 0, 0, 31],
  '.': [0, 0, 0, 0, 0, 12, 12],
  ',': [0, 0, 0, 0, 12, 4, 8],
  ':': [0, 12, 12, 0, 12, 12, 0],
  '(': [2, 4, 8, 8, 8, 4, 2],
  ')': [8, 4, 2, 2, 2, 4, 8],
  '/': [0, 1, 2, 4, 8, 16, 0],
  '@': [14, 17, 23, 21, 23, 16, 14],
  '?': [14, 17, 1, 2, 4, 0, 4],
  ' ': [0, 0, 0, 0, 0, 0, 0]
}

/** Writes a line of text into an RGB image at x, y, each dot of the font scale pixels wide; cut at maxWidth with "..". */
function write(img: Uint8Array, width: number, text: string, x: number, y: number, scale: number, maxWidth: number, colour: [number, number, number]): void {
  const step = 6 * scale
  let line = text.toUpperCase()
  const fits = Math.floor(maxWidth / step)
  if (line.length > fits) line = `${line.slice(0, Math.max(0, fits - 2))}..`
  for (const [i, ch] of [...line].entries()) {
    const g = GLYPHS[ch] ?? GLYPHS['?']
    for (let row = 0; row < 7; row++)
      for (let col = 0; col < 5; col++) {
        if (!(g[row] & (16 >> col))) continue
        for (let dy = 0; dy < scale; dy++)
          for (let dx = 0; dx < scale; dx++) {
            const px = x + i * step + col * scale + dx
            const o = ((y + row * scale + dy) * width + px) * 3
            if (px >= width || o + 2 >= img.length) continue
            img[o] = colour[0]
            img[o + 1] = colour[1]
            img[o + 2] = colour[2]
          }
      }
  }
}

export interface Tile {
  /** Two short lines above the picture: what it is (a variant), and which run and picture. */
  label: [string, string]
  /** None: the tile says why there is no picture (second line of the label). */
  picture?: Pixels
}

/**
 * The sheet: the tiles in rows of columns (a row per variant, a column per run), the whole kept within
 * maxSide on its long side. Each picture keeps its shape inside its tile. A PNG.
 */
export function contactSheet(tiles: Tile[], columns: number, o: { maxSide?: number; title?: string } = {}): Buffer {
  const maxSide = o.maxSide ?? 2048
  const cols = Math.max(1, Math.min(columns, tiles.length))
  const rows = Math.ceil(tiles.length / cols)
  // the tile's shape is the most common picture shape, upright by default
  const shapes = tiles.filter((t) => t.picture).map((t) => t.picture!.height / t.picture!.width)
  const shape = shapes.length ? shapes.sort((a, b) => a - b)[Math.floor(shapes.length / 2)] : 1.5
  const gap = 6
  let tileW = 320
  const labelOf = (w: number): { scale: number; height: number } => (w >= 200 ? { scale: 2, height: 2 * 9 * 2 + 6 } : { scale: 1, height: 2 * 9 + 6 })
  const titleH = o.title ? 26 : 0
  for (;;) {
    const lab = labelOf(tileW)
    const tileH = Math.round(tileW * shape)
    const W = cols * tileW + (cols + 1) * gap
    const H = titleH + rows * (tileH + lab.height) + (rows + 1) * gap
    if ((W <= maxSide && H <= maxSide) || tileW <= 64) break
    tileW -= 16
  }
  const lab = labelOf(tileW)
  const tileH = Math.round(tileW * shape)
  const W = cols * tileW + (cols + 1) * gap
  const H = titleH + rows * (tileH + lab.height) + (rows + 1) * gap
  const img = new Uint8Array(W * H * 3).fill(24)
  if (o.title) write(img, W, o.title, gap, 6, 2, W - 2 * gap, [230, 230, 230])
  for (const [i, t] of tiles.entries()) {
    const cx = gap + (i % cols) * (tileW + gap)
    const cy = titleH + gap + Math.floor(i / cols) * (tileH + lab.height + gap)
    write(img, W, t.label[0], cx, cy + 2, lab.scale, tileW, [240, 240, 240])
    write(img, W, t.label[1], cx, cy + 2 + 9 * lab.scale, lab.scale, tileW, [170, 200, 255])
    const top = cy + lab.height
    // the cell, a shade lighter than the sheet, with the picture fitted inside it
    for (let y = 0; y < tileH; y++) for (let x = 0; x < tileW; x++) img.fill(40, ((top + y) * W + cx + x) * 3, ((top + y) * W + cx + x) * 3 + 3)
    if (!t.picture) continue
    const k = Math.min(tileW / t.picture.width, tileH / t.picture.height)
    const w = Math.max(1, Math.round(t.picture.width * k))
    const h = Math.max(1, Math.round(t.picture.height * k))
    const small = scaled(t.picture, w, h)
    const ox = cx + Math.floor((tileW - w) / 2)
    const oy = top + Math.floor((tileH - h) / 2)
    for (let y = 0; y < h; y++) img.set(small.data.subarray(y * w * 3, (y + 1) * w * 3), ((oy + y) * W + ox) * 3)
  }
  return encodePng(W, H, img)
}
