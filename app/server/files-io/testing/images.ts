// Real, decodable images for the file tests, built here byte by byte (each was opened once with macOS `sips`, which
// decodes it, when it was written), and the metadata blocks a test plants in them.

const enc = new TextEncoder()
export const bytes = (s: string) => enc.encode(s)

export function concat(...parts: (Uint8Array | number[])[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** A zlib stream (`CompressionStream('deflate')` is zlib, as PNG wants). */
export async function zlib(data: Uint8Array): Promise<Uint8Array> {
  const out = new Response(new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('deflate')))
  return new Uint8Array(await out.arrayBuffer())
}

const u32be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const u32le = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]
const u16le = (n: number) => [n & 255, (n >>> 8) & 255]

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc32(b: Uint8Array): number {
  let c = 0xffffffff
  for (const x of b) c = CRC_TABLE[(c ^ x) & 255]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** One PNG chunk, its CRC right. */
export function pngChunk(type: string, data: Uint8Array | number[]): Uint8Array {
  const body = concat(bytes(type), data)
  return concat(u32be(data.length), body, u32be(crc32(body)))
}

/** A 1x1 grey PNG with `chunks` between its header and its pixels, and `after` past its IEND. */
export async function png(chunks: Uint8Array[] = [], after: number[] = []): Promise<Uint8Array<ArrayBuffer>> {
  const ihdr = pngChunk('IHDR', [...u32be(1), ...u32be(1), 8, 0, 0, 0, 0])
  const idat = pngChunk('IDAT', await zlib(new Uint8Array([0, 0x80])))
  return concat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], ihdr, ...chunks, idat, pngChunk('IEND', []), after)
}
export const tEXt = (key: string, text: string) => pngChunk('tEXt', concat(bytes(key), [0], bytes(text)))
export const zTXt = async (key: string, text: Uint8Array) => pngChunk('zTXt', concat(bytes(key), [0, 0], await zlib(text)))
export const iTXt = async (key: string, text: string) => pngChunk('iTXt', concat(bytes(key), [0, 1, 0], bytes('en'), [0], [0], await zlib(bytes(text))))

/** A sub-block run of `data` (255 at most each), with its zero end. */
function subBlocks(data: Uint8Array): Uint8Array {
  const out: (Uint8Array | number[])[] = []
  for (let at = 0; at < data.length; at += 255) {
    const piece = data.subarray(at, at + 255)
    out.push([piece.length], piece)
  }
  return concat(...out, [0])
}

/** A GIF89a extension block. */
export const gifExtension = (label: number, data: Uint8Array) => concat([0x21, label], subBlocks(data))
/** A comment extension. */
export const gifComment = (text: string) => gifExtension(0xfe, bytes(text))
/**
 * XMP in a GIF as Adobe writes it: the packet's own bytes run straight on (each one read as the next sub-block's size),
 * then the 258-byte "magic trailer" (0x01, 0xff down to 0x00, 0x00) that walks any reader back to the block's end.
 */
export function gifXmp(packet: string): Uint8Array {
  const trailer = [1, ...Array.from({ length: 256 }, (_, i) => 255 - i), 0]
  return concat([0x21, 0xff, 11], bytes('XMP DataXMP'), bytes(packet), trailer)
}

/** A 1x1 GIF (one black pixel: clear, 0, end in 3-bit codes) with `blocks` before its image and `after` past its trailer. */
export function gif(blocks: Uint8Array[] = [], after: number[] = []): Uint8Array<ArrayBuffer> {
  const head = [...bytes('GIF89a'), 1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255]
  const image = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 0x01, 0]
  return concat(head, ...blocks, image, [0x3b], after)
}

/**
 * A real animation of two 1024x600 frames, over 1 MiB, decodable: a 128-colour table, each pixel a literal 8-bit LZW
 * code (a clear code every 100 pixels keeps the code width at 8). Only the first 32 colours are drawn, so no pixel byte is
 * printable ASCII and the picture holds no text run for the leak check. Its last frame's data is left open: `tail` ends it
 * (`[0, 0x3b]` is the data's zero size, then the trailer).
 */
export function bigGif(tail: number[]): Uint8Array<ArrayBuffer> {
  const [w, h] = [1024, 600]
  const palette = Array.from({ length: 128 }, (_, i) => [i * 2, 255 - i * 2, (i * 37) & 255]).flat()
  const head = [...bytes('GIF89a'), ...u16le(w), ...u16le(h), 0xf6, 0, 0, ...palette]
  const loop = [0x21, 0xff, 11, ...bytes('NETSCAPE2.0'), 3, 1, 0, 0, 0]
  const frame = (f: number, open: boolean) => {
    const codes: number[] = []
    for (let i = 0; i < w * h; i++) {
      if (i % 100 === 0) codes.push(128)
      codes.push(((i % w) + (Math.floor(i / w) >> 3) + f * 16) & 31)
    }
    codes.push(129)
    const data = subBlocks(new Uint8Array(codes))
    return concat([0x21, 0xf9, 4, 0, 10, 0, 0, 0], [0x2c, 0, 0, 0, 0, ...u16le(w), ...u16le(h), 0, 7], open ? data.subarray(0, -1) : data)
  }
  return concat(head, loop, frame(0, false), frame(1, true), tail)
}

/** A 1x1 lossless WebP (`cwebp -lossless` of one pixel) with `chunks` after its VP8L chunk and `after` past its RIFF size. */
export function webp(chunks: Uint8Array[] = [], after: number[] = []): Uint8Array<ArrayBuffer> {
  const vp8l = [0x2f, 0, 0, 0, 0x10, 0x07, 0x10, 0x11, 0x11, 0x88, 0x88, 0xfe, 0x07, 0]
  const vp8x = chunks.length > 0 ? [webpChunk('VP8X', [0x08, 0, 0, 0, 0, 0, 0, 0, 0, 0])] : []
  const body = concat(bytes('WEBP'), ...vp8x, webpChunk('VP8L', vp8l), ...chunks)
  return concat(bytes('RIFF'), u32le(body.length), body, after)
}
export function webpChunk(type: string, data: Uint8Array | number[]): Uint8Array {
  return concat(bytes(type), u32le(data.length), data, data.length & 1 ? [0] : [])
}

/**
 * A real 8x8 baseline JPEG (`sips -s format jpeg` of a grey PNG): SOI, JFIF, EXIF (colour space and size), Photoshop,
 * frame, tables, restart interval, one scan, EOI.
 */
export const JPEG = Uint8Array.from(atob(
  '/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQA' +
  'AAABAAAACKADAAQAAAABAAAACAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmA' +
  'CZjs+EJ+/8AAEQgACAAIAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQE' +
  'AAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldY' +
  'WVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk' +
  '5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMR' +
  'BAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdo' +
  'aWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz' +
  '9PX29/j5+v/bAEMABgYGBgYGCgYGCg4KCgoOEg4ODg4SFxISEhISFxwXFxcXFxccHBwcHBwcHCIiIiIiIicnJycnLCwsLCwsLCws' +
  'LP/bAEMBBwcHCwoLEwoKEy4fGh8uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLi4uLv/dAAQA' +
  'Af/aAAwDAQACEQMRAD8AZRRRQB//2Q==',
), c => c.charCodeAt(0))
/** The JPEG with `segments` after its SOI and `after` past its EOI. */
export const jpeg = (segments: Uint8Array[] = [], after: number[] = []) => concat(JPEG.subarray(0, 2), ...segments, JPEG.subarray(2), after)
export const jpegSegment = (marker: number, data: Uint8Array | number[]) => concat([0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255], data)
/** An EXIF APP1 (little-endian TIFF, one IFD) holding an ImageDescription (ASCII) and an XPComment (UTF-16LE). */
export function exif(description: string, xpComment: string): Uint8Array {
  const ascii = concat(bytes(description), [0])
  const utf16 = new Uint8Array([...xpComment].flatMap(c => [c.charCodeAt(0), 0]).concat([0, 0]))
  const ifdAt = 8
  const valuesAt = ifdAt + 2 + 2 * 12 + 4
  const entry = (tag: number, type: number, count: number, offset: number) => [...u16le(tag), ...u16le(type), ...u32le(count), ...u32le(offset)]
  const tiff = concat(
    bytes('II'), [42, 0], u32le(ifdAt),
    u16le(2),
    entry(0x010e, 2, ascii.length, valuesAt + utf16.length),
    entry(0x9c9c, 1, utf16.length, valuesAt),
    u32le(0),
    utf16, ascii,
  )
  return jpegSegment(0xe1, concat(bytes('Exif'), [0, 0], tiff))
}

/** Deterministic bytes that look like compressed data (xorshift32), for pixel data, thumbnails, profiles and video. */
export function noise(length: number, seed = 1): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length)
  let x = seed >>> 0 || 1
  for (let i = 0; i < length; i++) {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    out[i] = x & 255
  }
  return out
}

/** Entropy-coded JPEG data from `bytes`: every 0xFF stuffed with a zero, as an encoder writes it. */
export function stuffed(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const out: number[] = []
  for (const b of data) out.push(...(b === 0xff ? [0xff, 0] : [b]))
  return new Uint8Array(out)
}

/** An ICC profile split over APP2 segments as JPEG carries it (`ICC_PROFILE\0`, sequence number, count, data). */
export function iccSegments(profile: Uint8Array): Uint8Array[] {
  const per = 65_519 - 14
  const count = Math.ceil(profile.length / per)
  return Array.from({ length: count }, (_, i) => jpegSegment(0xe2, concat(bytes('ICC_PROFILE'), [0, i + 1, count], profile.subarray(i * per, (i + 1) * per))))
}

/** A PNG `iCCP` chunk (profile name, NUL, method 0, zlib). */
export const iCCP = async (profile: Uint8Array) => pngChunk('iCCP', concat(bytes('ICC Profile'), [0, 0], await zlib(profile)))

/** A 1x1 APNG of `frames` frames (acTL, then an fcTL and IDAT or fdAT for each), every frame a real grey pixel. */
export async function apng(frames: number): Promise<Uint8Array<ArrayBuffer>> {
  const pixel = await zlib(new Uint8Array([0, 0x80]))
  let seq = 0
  const fcTL = () => pngChunk('fcTL', [...u32be(seq++), ...u32be(1), ...u32be(1), ...u32be(0), ...u32be(0), 0, 1, 0, 10, 0, 0])
  const parts: Uint8Array[] = [pngChunk('acTL', [...u32be(frames), ...u32be(0)]), fcTL(), pngChunk('IDAT', pixel)]
  for (let f = 1; f < frames; f++) {
    parts.push(fcTL())
    parts.push(pngChunk('fdAT', concat(u32be(seq++), pixel)))
  }
  const ihdr = pngChunk('IHDR', [...u32be(1), ...u32be(1), 8, 0, 0, 0, 0])
  return concat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], ihdr, ...parts, pngChunk('IEND', []))
}

/**
 * A phone-sized photo: a 64 KB EXIF APP1 (its tags and a JPEG thumbnail, padded with thumbnail-like bytes), a 500 KB
 * ICC profile over APP2 segments, the JPEG's own tables, then `scan` bytes of entropy-coded data and EOI.
 */
export function phoneJpeg(scan: number): Uint8Array<ArrayBuffer> {
  const thumb = concat(JPEG, noise(65_533 - 6 - JPEG.length - 64, 7))
  const app1 = jpegSegment(0xe1, concat(bytes('Exif'), [0, 0], bytes('II'), [42, 0, 8, 0, 0, 0], new Uint8Array(56), thumb))
  let sos = 2
  while (JPEG[sos + 1] !== 0xda) sos += 2 + ((JPEG[sos + 2]! << 8) | JPEG[sos + 3]!)
  return concat(JPEG.subarray(0, 2), app1, ...iccSegments(noise(500_000, 9)), JPEG.subarray(2, sos), jpegSegment(0xda, [1, 1, 0, 0, 63, 0]), stuffed(noise(scan, 11)), [0xff, 0xd9])
}
