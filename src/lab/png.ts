import { inflateSync } from 'node:zlib'

export interface Pixels {
  width: number
  height: number
  /** Bytes per pixel in data (3 = RGB, 4 = RGBA). */
  channels: number
  data: Uint8Array
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export function mimeOf(buf: Buffer): string {
  if (buf.subarray(0, 8).equals(SIGNATURE)) return 'image/png'
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg'
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  throw new Error('Not a PNG, JPEG or WebP image')
}

/** Decodes the PNGs ComfyUI writes: 8-bit RGB or RGBA, not interlaced. Enough to measure two renders against each other. */
export function decodePng(buf: Buffer): Pixels {
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('Not a PNG')
  let width = 0
  let height = 0
  let channels = 0
  const idat: Buffer[] = []
  for (let p = 8; p + 8 <= buf.length; ) {
    const len = buf.readUInt32BE(p)
    const type = buf.subarray(p + 4, p + 8).toString('latin1')
    const body = buf.subarray(p + 8, p + 8 + len)
    if (type === 'IHDR') {
      width = body.readUInt32BE(0)
      height = body.readUInt32BE(4)
      const depth = body[8]
      const colour = body[9]
      if (depth !== 8 || (colour !== 2 && colour !== 6) || body[12] !== 0) throw new Error('Unsupported PNG (needs 8-bit RGB/RGBA, not interlaced)')
      channels = colour === 2 ? 3 : 4
    } else if (type === 'IDAT') idat.push(body)
    else if (type === 'IEND') break
    p += 12 + len
  }
  if (!width || !height) throw new Error('PNG has no header')
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const data = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const src = y * (stride + 1) + 1
    const dst = y * stride
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? data[dst + x - channels] : 0
      const b = y > 0 ? data[dst + x - stride] : 0
      const c = x >= channels && y > 0 ? data[dst + x - stride - channels] : 0
      let pred = 0
      if (filter === 1) pred = a
      else if (filter === 2) pred = b
      else if (filter === 3) pred = (a + b) >> 1
      else if (filter === 4) {
        const pa = Math.abs(b - c)
        const pb = Math.abs(a - c)
        const pc = Math.abs(a + b - 2 * c)
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      data[dst + x] = (raw[src + x] + pred) & 0xff
    }
  }
  return { width, height, channels, data }
}

export interface Difference {
  /** Mean absolute difference per colour channel, 0-255. 0 = identical pixels. */
  meanAbs: number
  /** Share of pixels that changed visibly (any channel by more than 16). */
  changedShare: number
  verdict: string
}

/** How far apart two renders of the same size are. Same seed and prompt with and without a LoRA: 0 means the LoRA did nothing. */
export function difference(a: Pixels, b: Pixels): Difference {
  if (a.width !== b.width || a.height !== b.height) throw new Error(`Different sizes: ${a.width}x${a.height} and ${b.width}x${b.height}`)
  let sum = 0
  let changed = 0
  const n = a.width * a.height
  for (let i = 0; i < n; i++) {
    let big = false
    for (let ch = 0; ch < 3; ch++) {
      const d = Math.abs(a.data[i * a.channels + ch] - b.data[i * b.channels + ch])
      sum += d
      if (d > 16) big = true
    }
    if (big) changed++
  }
  const meanAbs = Number((sum / (n * 3)).toFixed(2))
  const changedShare = Number((changed / n).toFixed(3))
  const verdict =
    meanAbs === 0
      ? 'identical: whatever differs between the two jobs had no effect at all'
      : meanAbs < 1.5
        ? 'nearly identical: at most sampling noise or a negligible effect'
        : meanAbs < 12
          ? 'same picture with visible changes'
          : 'substantially different pictures'
  return { meanAbs, changedShare, verdict }
}
