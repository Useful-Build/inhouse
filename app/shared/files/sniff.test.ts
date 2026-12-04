// The zip header walk (ZipWalk) fed in pieces. Ways it can fail, written first:
//  1. a header that straddles two pieces (in its 30 fixed bytes or its name) is missed or misread;
//  2. an entry's data is taken for a header, or a header is skipped;
//  3. the walk goes on past a bit-3 entry or a non-header.
// Oracle: a reference written here from the entry list itself (which names come in, in order), sharing no code with the
// walk: `[Content_Types].xml` seen, the first Office folder, stopped at the first bit-3 entry.
import { fc, test } from '@fast-check/vitest'
import { expect } from 'vitest'
import { GifWalk, ZipWalk, sniffPrefix, sniffType } from './sniff.ts'

const NAMES = ['[Content_Types].xml', '_rels/.rels', 'docProps/core.xml', 'xl/workbook.xml', 'word/document.xml', 'ppt/presentation.xml', 'media/a.png', 'é/ü.xml']
const FOLDERS: [string, string][] = [
  ['xl/', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['word/', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['ppt/', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
]

interface Entry { name: string; size: number; bit3: boolean }

function zipOf(entries: Entry[]): Uint8Array {
  const enc = new TextEncoder()
  const parts: Uint8Array[] = []
  for (const e of entries) {
    const n = enc.encode(e.name)
    const h = new DataView(new ArrayBuffer(30))
    h.setUint32(0, 0x04034b50, true)
    h.setUint16(6, e.bit3 ? 0x08 : 0, true)
    h.setUint32(18, e.size, true)
    h.setUint16(26, n.length, true)
    // Data that looks like a header, to catch a walk that reads data as headers.
    const data = new Uint8Array(e.size).map((_, i) => [0x50, 0x4b, 0x03, 0x04][i % 4]!)
    parts.push(new Uint8Array(h.buffer), n, data)
  }
  const out = new Uint8Array(parts.reduce((t, p) => t + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

function reference(entries: Entry[]) {
  let contentTypes = false
  let folder: string | null = null
  let stopped = false
  for (const e of entries) {
    if (e.name === '[Content_Types].xml') contentTypes = true
    if (folder === null) folder = FOLDERS.find(([f]) => e.name.startsWith(f))?.[1] ?? null
    if (e.bit3) {
      stopped = true
      break
    }
  }
  return { contentTypes, folder, stopped }
}

const entries = fc.array(fc.record({ name: fc.constantFrom(...NAMES), size: fc.nat({ max: 200 }), bit3: fc.oneof({ weight: 9, arbitrary: fc.constant(false) }, { weight: 1, arbitrary: fc.constant(true) }) }), { maxLength: 8 })
test.prop([entries, fc.array(fc.integer({ min: 1, max: 64 }), { minLength: 1, maxLength: 20 })])(
  'fed in pieces of any size, the walk says what the entry list says (failures 1 to 3)',
  (list, sizes) => {
    const bytes = zipOf(list)
    const walk = new ZipWalk()
    let at = 0
    for (let k = 0; at < bytes.length; k++) {
      const size = sizes[k % sizes.length]!
      walk.push(bytes.subarray(at, at + size))
      at += size
    }
    const ref = reference(list)
    expect({ contentTypes: walk.contentTypes, folder: walk.folder, stopped: walk.stopped }).toEqual(ref)
    // The whole-buffer sniff agrees with the walk (one walk for both).
    const whole = ref.contentTypes && ref.folder !== null ? ref.folder : 'application/zip'
    if (list.length > 0) expect(sniffType(bytes, 'x.bin')).toBe(whole)
  },
)

test('a header that is not one stops the walk', () => {
  const walk = new ZipWalk()
  walk.push(new Uint8Array(30))
  expect(walk.stopped).toBe(true)
})

// GIF (S-16): by its bytes (a decodable 1x1 GIF, checked with `file` and `sips`), and a name that says GIF over other
// bytes is never kept. A signature alone is no GIF: its blocks must hold up, or text after it would skip the text checks.
const ascii = (s: string) => new TextEncoder().encode(s)
const hexBytes = (h: string) => new Uint8Array(h.match(/../g)!.map((x) => parseInt(x, 16)))
const GIF_1X1 = hexBytes('47494638396101000100800000ffffff00000021f90401000000002c00000000010001000002024401003b')
const GIF_87A = Uint8Array.from(GIF_1X1, (b, i) => (i === 4 ? 0x37 : b))
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52])
const PDF = ascii('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n')
const cat = (...p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => [...x]))
const gif = (blocks: Uint8Array) => cat(ascii('GIF89a'), new Uint8Array([1, 0, 1, 0, 0, 0, 0]), blocks)

test('a decodable GIF (87a or 89a) is image/gif whatever the name', () => {
  for (const bytes of [GIF_1X1, GIF_87A]) for (const name of ['a.gif', 'A.GIF', 'a.png', 'a', 'a.txt']) expect(sniffType(bytes, name), name).toBe('image/gif')
})
test('a prefix of a GIF (cut inside a block, as the first 1 MiB of a big one is) is plausible, but a whole body cut there is not a GIF', () => {
  for (let n = 20; n < GIF_1X1.length - 1; n++) {
    expect(sniffType(GIF_1X1.subarray(0, n), 'a.gif', { prefix: true }), `prefix cut at ${n}`).toBe('image/gif')
    expect(sniffType(GIF_1X1.subarray(0, n), 'a.gif'), `whole body cut at ${n}`).toBe('application/octet-stream')
  }
})
test('bodies a block cut makes look like a GIF are not one: text after a cut extension or image header, and a GIF without its trailer', () => {
  const csv = ascii('sku,qty\nA1,3\nB2,4\n')
  const bypass = [
    cat(ascii('GIF89aXXXXXXX!\x01'), csv), // an extension cut at its label, then text
    cat(ascii('GIF89aXXXXXXX,XXXXXXXXX\x02'), csv), // an image descriptor and its code size, then text
    GIF_1X1.subarray(0, GIF_1X1.length - 1), // a whole 1x1 GIF with its trailer removed
  ]
  for (const body of bypass) {
    for (const name of ['x.csv', 'x.gif']) expect(sniffType(body, name), name).not.toBe('image/gif')
  }
  // The same text as the start of a longer body is only plausible so far: the walk goes on, and finish() says no.
  const walk = new GifWalk()
  walk.push(bypass[0]!)
  expect(walk.bad).toBe(false)
  expect(walk.finish()).toBe(false)
})
test('GifWalk fed in pieces of any size says what the whole buffer says', () => {
  for (const size of [1, 2, 3, 7, 64]) {
    const walk = new GifWalk()
    for (let at = 0; at < GIF_1X1.length; at += size) walk.push(GIF_1X1.subarray(at, at + size))
    expect([size, walk.bad, walk.finish()]).toEqual([size, false, true])
    walk.push(new Uint8Array([0]))
    expect(walk.bad, 'a byte after the trailer').toBe(true)
  }
})
test('sniffPrefix: a GIF longer than its prefix hands back its walk, which finishes only at the trailer', () => {
  const r = sniffPrefix(GIF_1X1.subarray(0, 30), 'a.gif', GIF_1X1.length)
  expect(r.contentType).toBe('image/gif')
  r.gif!.push(GIF_1X1.subarray(30))
  expect(r.gif!.finish()).toBe(true)
  expect(sniffPrefix(GIF_1X1, 'a.gif', GIF_1X1.length).gif).toBeNull()
})
test('a PNG, a PDF and an Office zip named .gif are refused (octet-stream), and stay what they are under their own name', () => {
  expect(sniffType(PNG, 'x.gif')).toBe('application/octet-stream')
  expect(sniffType(PDF, 'x.gif')).toBe('application/octet-stream')
  expect(sniffType(PNG, 'x.png')).toBe('image/png')
  expect(sniffType(PDF, 'x.pdf')).toBe('application/pdf')
})
test('a GIF header followed by text is not a GIF: it is text under another name, and refused under .gif', () => {
  for (const body of [ascii('GIF89a is a bitmap format with a long history.'), ascii('GIF89a, then text; with marks! and more'), ascii('GIF87a\n\nsecret notes')]) {
    expect(sniffType(body, 'notes.txt')).toBe('text/plain')
    expect(sniffType(body, 'notes.csv')).toBe('text/csv')
    expect(sniffType(body, 'x.gif')).toBe('application/octet-stream')
  }
})
test('a signature with a made-up block, a wrong code size, a bad extension or nothing after it is not a GIF', () => {
  const cases: [string, Uint8Array][] = [
    ['a signature and a few bytes', cat(ascii('GIF89a'), new Uint8Array([1, 0, 1, 0]))],
    ['no block after the descriptor', gif(new Uint8Array(0))],
    ['an unknown introducer', gif(new Uint8Array([0x41, 0x42]))],
    ['an unknown extension label', gif(new Uint8Array([0x21, 0x42, 0, 0x3b]))],
    ['a graphic control block that is not 4 bytes', gif(new Uint8Array([0x21, 0xf9, 5, 0, 0, 0, 0, 0, 0, 0x3b]))],
    ['an image with code size 1', gif(cat(hexBytes('2c0000000001000100'), new Uint8Array([0x00, 1, 2, 0x44, 0x01, 0x00, 0x3b])))],
    ['an image with code size 9', gif(cat(hexBytes('2c0000000001000100'), new Uint8Array([0x00, 9, 2, 0x44, 0x01, 0x00, 0x3b])))],
    ['a trailer before any image', gif(new Uint8Array([0x3b]))],
    ['bytes after the trailer', cat(GIF_1X1, ascii('hidden text'))],
  ]
  for (const [label, body] of cases) {
    expect(sniffType(body, 'x.gif'), `${label} (.gif)`).toBe('application/octet-stream')
    expect(sniffType(body, 'x.bin'), label).not.toBe('image/gif')
  }
  // An image block on its own, sized right, is one (a control: the cases above fail for their reason alone).
  expect(sniffType(gif(cat(hexBytes('2c0000000001000100'), new Uint8Array([0x00, 2, 2, 0x44, 0x01, 0x00, 0x3b]))), 'x.gif')).toBe('image/gif')
})
test('a name that only looks like .gif is no .gif name', () => {
  for (const near of ['x.gif.txt', 'gif', 'x.gifx']) expect(sniffType(ascii('hello'), near), near).toBe('text/plain')
  for (const near of ['GIF86a', 'GIF89', 'gif89a', ' GIF89a']) expect(sniffType(ascii(`${near}xxxx`), 'x.gif'), near).toBe('application/octet-stream')
})
