// What a picture's header says: how many pixels it is (a mask must match the picture it's for, and a masked edit is paid for
// by the size of the picture it changes), and whether they're to be turned before they're shown.

export interface PixelSize { width: number; height: number }

const be16 = (b: Uint8Array, at: number) => (b[at]! << 8) | b[at + 1]!
const le16 = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8)
const le24 = (b: Uint8Array, at: number) => le16(b, at) | (b[at + 2]! << 16)
const word = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at, at + 4))

/** The frame headers a JPEG's size is in: every `SOFn`, which `C4`, `C8` and `CC` among them are not. */
const isFrame = (marker: number) => marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)

function jpegSize(b: Uint8Array): PixelSize | null {
  for (let at = 2; at + 9 <= b.length;) {
    if (b[at] !== 0xff) return null
    const marker = b[at + 1]!
    // A run of fill bytes before a marker.
    if (marker === 0xff) at++
    else if (isFrame(marker)) return { width: be16(b, at + 7), height: be16(b, at + 5) }
    else at += 2 + be16(b, at + 2)
  }
  return null
}

function webpSize(b: Uint8Array): PixelSize | null {
  switch (word(b, 12)) {
    case 'VP8X': return { width: le24(b, 24) + 1, height: le24(b, 27) + 1 }
    case 'VP8 ': return { width: le16(b, 26) & 0x3fff, height: le16(b, 28) & 0x3fff }
    case 'VP8L': {
      const bits = le16(b, 21) | (le16(b, 23) << 16)
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
    }
    default: return null
  }
}

/** A PNG, JPEG or WebP's size; null for any other bytes, or a header that says none. */
export function pixelSize(b: Uint8Array): PixelSize | null {
  if (b.length < 30) return null
  const size = word(b, 1) === 'PNG\r' && word(b, 12) === 'IHDR' ? { width: be16(b, 16) * 65536 + be16(b, 18), height: be16(b, 20) * 65536 + be16(b, 22) }
    : b[0] === 0xff && b[1] === 0xd8 ? jpegSize(b)
    : word(b, 0) === 'RIFF' && word(b, 8) === 'WEBP' ? webpSize(b)
    : null
  return size !== null && size.width > 0 && size.height > 0 ? size : null
}

/**
 * The shape an SVG is drawn in, from the root tag `cleanSvg` wrote (each value in double quotes): its `viewBox`'s, else its
 * `width` and `height`; null when it has neither.
 */
export function svgShape(svg: string): PixelSize | null {
  const tag = /^<svg[^>]*>/.exec(svg)?.[0] ?? ''
  const value = (name: string) => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1]
  const [width, height] = (value('viewBox')?.trim().split(/[\s,]+/).slice(2) ?? [value('width'), value('height')]).map(v => Math.round(parseFloat(v ?? '')))
  return width !== undefined && height !== undefined && width > 0 && height > 0 ? { width, height } : null
}

/** Where a picture's EXIF block (a TIFF) starts, or -1. */
function tiffAt(b: Uint8Array): number {
  const EXIF = 'Exif'
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let at = 2; at + 10 <= b.length && b[at] === 0xff && !isFrame(b[at + 1]!); at += b[at + 1] === 0xff ? 1 : 2 + be16(b, at + 2)) {
      if (b[at + 1] === 0xe1 && word(b, at + 4) === EXIF) return at + 10
    }
    return -1
  }
  const png = word(b, 1) === 'PNG\r'
  if (!png && !(word(b, 0) === 'RIFF' && word(b, 8) === 'WEBP')) return -1
  for (let at = png ? 8 : 12; at + 8 <= b.length;) {
    // A PNG chunk is its length, its name, its data and a check; a WebP one its name, its length and its data, evened up.
    const length = png ? be16(b, at) * 65536 + be16(b, at + 2) : le16(b, at + 4) + le16(b, at + 6) * 65536
    if (word(b, png ? at + 4 : at) === (png ? 'eXIf' : 'EXIF')) return !png && word(b, at + 8) === EXIF ? at + 14 : at + 8
    at += png ? 12 + length : 8 + length + (length % 2)
  }
  return -1
}

/** Whether its pixels are stored on their side, upside down or mirrored, with a note (EXIF orientation) to turn them, as a phone's photo often is. */
export function isTurned(b: Uint8Array): boolean {
  const t = tiffAt(b)
  if (t < 0 || t + 10 > b.length) return false
  const little = b[t] === 0x49
  const u16 = (at: number) => (at + 2 > b.length ? 0 : little ? le16(b, at) : be16(b, at))
  const dir = t + (little ? u16(t + 4) + u16(t + 6) * 65536 : u16(t + 4) * 65536 + u16(t + 6))
  for (let i = 0; i < u16(dir); i++) {
    const at = dir + 2 + i * 12
    if (at + 12 > b.length) return false
    if (u16(at) === 0x0112) return u16(at + 8) > 1 && u16(at + 8) <= 8
  }
  return false
}
