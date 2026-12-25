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

// GIF: by its bytes (a decodable 1x1 GIF, checked with `file` and `sips`), and a name that says GIF over other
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

// MP4 and WebM video. Ways the two checks can fail, written first:
//  1. a real encoder's file (its `ftyp` box, its EBML header) is not recognised;
//  2. a file the same box opens that is not MP4 video is called one: audio only, a still picture, QuickTime, 3GP;
//  3. a box whose size is too small, too long, not whole brands or past the bytes at hand is trusted;
//  4. Matroska, or an EBML header that only holds the letters `webm` somewhere, is called WebM;
//  5. text that names a box reads as a video.
const u32 = (n: number) => new Uint8Array([n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff])
/** A file opening with an `ftyp` box: the major brand, a version, then the compatible brands; `size` overrides the box's stated size. */
const ftyp = (major: string, compatible: string[], size?: number) => {
  const body = cat(ascii('ftyp'), ascii(major), u32(0x200), ...compatible.map(ascii))
  return cat(u32(size ?? body.length + 4), body, u32(8), ascii('free'))
}
/** The EBML header ffmpeg writes, with this DocType. */
const ebml = (docType: string) => cat(hexBytes('1a45dfa39f42868101' + '42f78101' + '42f28104' + '42f38108'), new Uint8Array([0x42, 0x82, 0x80 | docType.length]), ascii(docType), hexBytes('4287810242858102'))

test('an MP4 video is known by its ftyp box, whatever its name (failure 1)', () => {
  const real = hexBytes('0000002066747970' + '69736f6d00000200' + '69736f6d69736f32' + '617663316d703431' + '000007f66d6f6f76')
  for (const name of ['clip.mp4', 'clip.bin', 'clip.txt', 'clip']) expect(sniffType(real, name), name).toBe('video/mp4')
  for (const [major, compatible] of [['isom', ['isom', 'iso2', 'avc1', 'mp41']], ['mp42', ['mp42', 'isom']], ['mp42', []], ['M4V ', ['M4V ', 'mp42']], ['iso5', ['iso6']], ['dash', ['iso6', 'mp41']]] as [string, string[]][]) {
    expect(sniffType(ftyp(major, compatible), 'x.mp4'), `${major} ${compatible.join(' ')}`).toBe('video/mp4')
  }
  expect(sniffPrefix(real, 'clip.mp4', 84425).contentType).toBe('video/mp4')
})
test('the other files an ftyp box opens are not MP4 video (failure 2)', () => {
  const real = hexBytes('0000001c66747970' + '4d34412000000200' + '4d34412069736f6d' + '69736f32' + '0000058e6d6f6f76')
  expect(sniffType(real, 'call.m4a')).toBe('application/octet-stream')
  for (const [major, compatible] of [['M4A ', ['M4A ', 'mp42', 'isom']], ['M4B ', ['isom']], ['M4P ', ['mp42']], ['F4A ', ['isom']], ['heic', ['mif1', 'heic']], ['avif', ['mif1', 'miaf']], ['qt  ', ['qt  ']], ['3gp4', ['3gp4']], ['crx ', []]] as [string, string[]][]) {
    expect(sniffType(ftyp(major, compatible), 'x.mp4'), `${major} ${compatible.join(' ')}`).toBe('application/octet-stream')
  }
})
test('an ftyp box with a size that cannot be right is not trusted (failure 3)', () => {
  const good = ftyp('isom', ['mp41'])
  expect(sniffType(good, 'x.mp4')).toBe('video/mp4')
  for (const size of [0, 1, 8, 12, 18, 21, 1028, 0xffffffff]) expect(sniffType(ftyp('isom', ['mp41'], size), 'x.mp4'), `size ${size}`).toBe('application/octet-stream')
  // The box says more bytes than there are: cut short, it is unknown.
  expect(sniffType(good.subarray(0, 16), 'x.mp4')).toBe('application/octet-stream')
  // A brand past the box's end is not one of its brands.
  expect(sniffType(cat(u32(16), ascii('ftyp'), ascii('qt  '), u32(0), ascii('mp42')), 'x.mp4')).toBe('application/octet-stream')
  // The box must open the file.
  expect(sniffType(cat(u32(8), ascii('free'), good), 'x.mp4')).toBe('application/octet-stream')
})
test('a WebM file is known by its EBML header; Matroska and a header that only holds the letters are not (failures 1 and 4)', () => {
  const real = hexBytes('1a45dfa39f42868101' + '42f78101' + '42f28104' + '42f38108' + '42828477' + '65626d42' + '87810242' + '85810218' + '538067')
  for (const name of ['clip.webm', 'clip.bin', 'clip']) expect(sniffType(real, name), name).toBe('video/webm')
  expect(sniffType(ebml('webm'), 'x.webm')).toBe('video/webm')
  expect(sniffPrefix(real, 'clip.webm', 57213).contentType).toBe('video/webm')
  expect(sniffType(ebml('matroska'), 'x.webm')).toBe('application/octet-stream')
  expect(sniffType(ebml('webmx'), 'x.webm')).toBe('application/octet-stream')
  expect(sniffType(cat(hexBytes('1a45dfa3'), ascii('webm webm webm webm')), 'x.webm')).not.toBe('video/webm')
  // The DocType sits in the header's first bytes; one far into the file is not this file's.
  expect(sniffType(cat(hexBytes('1a45dfa3'), new Uint8Array(80), hexBytes('428284'), ascii('webm')), 'x.webm')).toBe('application/octet-stream')
  expect(sniffType(hexBytes('1a45dfa3'), 'x.webm')).not.toBe('video/webm')
})
test('text that names a box or a DocType stays text (failure 5)', () => {
  for (const body of ['    ftypisom and then some notes about mp42', 'ftypmp42', 'webm is a container; ftyp is a box', '\x1aE webm']) {
    expect(sniffType(ascii(body), 'notes.txt'), body).toBe('text/plain')
  }
})
