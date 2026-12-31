// Ways it can fail, written first: a size is read from the wrong bytes of a format, or in the wrong order (width for height);
// a JPEG's thumbnail or a segment before its frame is taken for it; a cut or false header throws or answers a size.
import { describe, expect, it } from 'vitest'
import { png } from '../files-io/testing/images.ts'
import { isTurned, pixelSize, svgShape } from './size.ts'

const at = (length: number, parts: Record<number, number[] | string>) => {
  const b = new Uint8Array(length)
  for (const [i, p] of Object.entries(parts)) b.set(typeof p === 'string' ? new TextEncoder().encode(p) : p, Number(i))
  return b
}

it('a PNG, whatever its size', async () => {
  expect(pixelSize(await png())).toEqual({ width: 1, height: 1 })
  expect(pixelSize(at(40, { 0: [0x89], 1: 'PNG\r\n', 12: 'IHDR', 16: [0, 1, 0x11, 0x70, 0, 0, 3, 0xe8] }))).toEqual({ width: 70_000, height: 1000 })
})
it('a JPEG, from its frame and not from a segment before it', () => {
  // APP1 (its length 8), a table (DHT, C4, length 4), a fill byte, then a progressive frame of 1200 by 800.
  const b = at(60, { 0: [0xff, 0xd8, 0xff, 0xe1, 0, 8, 0xff, 0xc0, 9, 9, 9, 9, 0xff, 0xc4, 0, 4, 1, 1, 0xff, 0xff, 0xc2, 0, 17, 8, 0x03, 0x20, 0x04, 0xb0] })
  expect(pixelSize(b)).toEqual({ width: 1200, height: 800 })
})
it('the three WebP forms', () => {
  const webp = (kind: string, parts: Record<number, number[]>) => at(40, { 0: 'RIFF', 8: 'WEBP', 12: kind, ...parts })
  expect(pixelSize(webp('VP8X', { 24: [0xaf, 0x04, 0, 0x1f, 0x03, 0] }))).toEqual({ width: 1200, height: 800 })
  expect(pixelSize(webp('VP8 ', { 26: [0xb0, 0x04, 0x20, 0x03] }))).toEqual({ width: 1200, height: 800 })
  const bits = 1199 | (799 << 14)
  expect(pixelSize(webp('VP8L', { 20: [0x2f, bits & 255, (bits >>> 8) & 255, (bits >>> 16) & 255, (bits >>> 24) & 255] }))).toEqual({ width: 1200, height: 800 })
})
it('anything else, or a header with no size, has none', () => {
  for (const b of [new Uint8Array(0), at(40, { 0: 'GIF89a' }), at(40, { 0: [0xff, 0xd8, 0xff, 0xd9] }), at(40, { 0: [0xff, 0xd8, 1] }), at(40, { 0: [0x89], 1: 'PNG\r\n', 12: 'IHDR' })]) expect(pixelSize(b)).toBeNull()
})

it("an SVG's shape is its viewBox's, else its width and height, and one with neither has none", () => {
  const NS = 'xmlns="http://www.w3.org/2000/svg"'
  expect(svgShape(`<svg ${NS} viewBox="0 0 1344 768" width="100%"><path d="M0 0"/></svg>`)).toEqual({ width: 1344, height: 768 })
  expect(svgShape(`<svg ${NS} viewBox="-8,-8,64.4,32"/>`)).toEqual({ width: 64, height: 32 })
  expect(svgShape(`<svg ${NS} stroke-width="3" width="320px" height="200"/>`)).toEqual({ width: 320, height: 200 })
  for (const none of [`<svg ${NS}><rect width="9" height="9"/></svg>`, `<svg ${NS} viewBox="0 0 0 9"/>`, `<svg ${NS} viewBox="0 0 9"/>`, `<svg ${NS} width="9"/>`, 'no tag']) expect(svgShape(none), none).toBeNull()
})

describe('isTurned', () => {
  /** A TIFF of one entry, the orientation, in either byte order. */
  const tiff = (n: number, little = true) => little
    ? [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, n, 0, 0, 0]
    : [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, n, 0, 0]
  // An APP0 before the EXIF block, as a camera's file may have, then the block's own length (2 + 6 + 22).
  const jpeg = (t: number[]) => at(70, { 0: [0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xe1, 0, 30], 12: 'Exif', 18: t, 40: [0xff, 0xc0, 0, 17, 8, 0, 9, 0, 9] })
  it("a phone's photo on its side is, whichever way its numbers are written; one the right way up isn't", () => {
    for (const little of [true, false]) {
      for (const n of [3, 6, 8]) expect(isTurned(jpeg(tiff(n, little))), `${n} ${little}`).toBe(true)
      expect(isTurned(jpeg(tiff(1, little)))).toBe(false)
      expect(isTurned(jpeg(tiff(9, little)))).toBe(false)
    }
  })
  it('a PNG and a WebP say it in a chunk of their own', () => {
    expect(isTurned(at(80, { 0: [0x89], 1: 'PNG\r\n\x1a\n', 11: [13], 12: 'IHDR', 33: [0, 0, 0, 22], 37: 'eXIf', 41: tiff(6) }))).toBe(true)
    expect(isTurned(at(80, { 0: 'RIFF', 8: 'WEBP', 12: 'VP8X', 16: [10], 30: 'EXIF', 34: [22], 38: tiff(6) }))).toBe(true)
    expect(isTurned(at(80, { 0: 'RIFF', 8: 'WEBP', 12: 'VP8X', 16: [10], 30: 'EXIF', 34: [28], 38: 'Exif', 44: tiff(8) }))).toBe(true)
  })
  it('no note, a cut one, or other bytes are not', async () => {
    for (const b of [await png(), jpeg(tiff(6)).subarray(0, 24), at(40, { 0: 'GIF89a' }), new Uint8Array(0)]) expect(isTurned(b)).toBe(false)
  })
})
