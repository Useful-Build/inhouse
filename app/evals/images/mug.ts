// The product photo I05 and I06 start from: a plain moss green mug on a pale backdrop, drawn here so the set carries no
// binary file. It has to be a real picture with a mug in it: the image tools refuse any other type, and the agent looks at it.
import { crc32, deflateSync } from 'node:zlib'
import type { LibraryPicture } from '../types.ts'

const SIZE = 640
type Rgb = readonly [number, number, number]
const BACKDROP: Rgb = [236, 231, 222]
const SHADOW: Rgb = [205, 198, 186]
const INSIDE: Rgb = [58, 72, 46]

const inEllipse = (x: number, y: number, cx: number, cy: number, rx: number, ry: number): boolean => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1
/** The glaze, lighter to the left, where the light comes from. */
const glaze = (x: number): Rgb => {
  const light = 1.2 - (x - 180) / 500
  return [Math.round(96 * light), Math.round(118 * light), Math.round(74 * light)]
}

function pixel(x: number, y: number): Rgb {
  if (inEllipse(x, y, 290, 190, 98, 22)) return INSIDE
  const body = x >= 180 && x <= 400 && y >= 190 && y <= 470
  if (body || inEllipse(x, y, 290, 190, 110, 30) || inEllipse(x, y, 290, 470, 110, 30)) return glaze(x)
  if (x > 400 && inEllipse(x, y, 405, 325, 95, 95) && !inEllipse(x, y, 405, 325, 62, 62)) return glaze(x)
  return inEllipse(x, y, 320, 490, 190, 34) ? SHADOW : BACKDROP
}

function chunk(type: string, data: Uint8Array): Buffer {
  const named = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const out = Buffer.alloc(named.length + 8)
  out.writeUInt32BE(data.length, 0)
  named.copy(out, 4)
  out.writeUInt32BE(crc32(named), named.length + 4)
  return out
}

function png(): Uint8Array<ArrayBuffer> {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(SIZE, 0)
  header.writeUInt32BE(SIZE, 4)
  // 8 bits a channel, RGB.
  header.set([8, 2, 0, 0, 0], 8)
  // Each row starts with its filter byte, 0 for none.
  const rows = Buffer.alloc(SIZE * (SIZE * 3 + 1))
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) rows.set(pixel(x, y), y * (SIZE * 3 + 1) + 1 + x * 3)
  return new Uint8Array(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', new Uint8Array()),
  ]))
}

export const MUG_PHOTO: LibraryPicture = { bytes: png(), contentType: 'image/png' }
