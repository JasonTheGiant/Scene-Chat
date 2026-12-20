import type { Aspect } from './types'

/** The sizes the app was built on, about one megapixel each. Image size 1 means exactly these. */
export const BASE_SIZES: Record<Aspect, [number, number]> = {
  portrait: [896, 1152],
  landscape: [1152, 896],
  square: [1024, 1024]
}

/** The notches of the image-size slider: total pixels relative to the base sizes, which makes them megapixels to within a few percent. */
export const MEGAPIXEL_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4] as const
export const MIN_MEGAPIXELS = 0.25
export const MAX_MEGAPIXELS = 4

export const clampMegapixels = (mp: number | undefined): number => (typeof mp === 'number' && mp > 0 ? Math.min(MAX_MEGAPIXELS, Math.max(MIN_MEGAPIXELS, mp)) : 1)

/**
 * Width and height for an aspect at an image size. The shape is kept and the pixel count scaled, so
 * each side grows with the square root; sides are multiples of 16, which the image model needs.
 */
export function sizeFor(aspect: Aspect, megapixels?: number): [number, number] {
  const [w, h] = BASE_SIZES[aspect] ?? BASE_SIZES.portrait
  const mp = clampMegapixels(megapixels)
  if (mp === 1) return [w, h]
  const k = Math.sqrt(mp)
  const side = (n: number): number => Math.max(256, Math.round((n * k) / 16) * 16)
  return [side(w), side(h)]
}

/** The actual pixel count of a size, in millions. */
export const megapixelsOf = (w: number, h: number): number => (w * h) / 1_000_000
