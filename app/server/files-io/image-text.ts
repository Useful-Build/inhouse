// The text an image carries outside its pixels (#913 round 3), for the fetch leak check (egress/taint.ts): an image is
// kept by its signature (a GIF by its block structure), never decoded, so without this a text file could ride inside a
// valid image's metadata past the check. A session's read of a PNG, JPEG, GIF or WebP through `/files/` (egress/files.ts)
// is walked here first and what's found is captured like a text file's body.
//
// What's read, by container (every other byte is skipped by its length, never held):
//  - PNG: every chunk but IHDR, PLTE, IDAT, fdAT and IEND (so `tEXt`, `zTXt`, `iTXt`, `iCCP`, `eXIf` and any private
//    chunk), with `zTXt`, `iCCP` and a compressed `iTXt` also inflated;
//  - JPEG: every APPn segment (EXIF, XMP, ICC, Photoshop) and COM, in every image of the file (a phone's MPF pictures
//    follow the first one's EOI);
//  - GIF: every extension block but the graphic control one (comment, application such as XMP, plain text), as its data
//    and as it's framed (XMP in a GIF spells its text across the sub-block size bytes);
//  - WebP: every RIFF chunk but VP8, VP8L, ALPH, ANMF, VP8X and ANIM (so EXIF, XMP and ICCP);
//  - all of them: any bytes after the image's end (IEND, the last EOI, the trailer, the RIFF size).
// Each block is decoded as UTF-8 (bad bytes become U+FFFD, as the text check reads a file) and, when it holds NUL bytes,
// as UTF-16 too (EXIF's UserComment and XP tags), in both byte orders.
//
// Bounded: at most `IMAGE_TEXT_MAX_BYTES` read and inflated in all, and `IMAGE_TEXT_MAX_BLOCKS` blocks. Fail closed: a
// file past a bound, or one that isn't well formed (a chunk cut short, a stream that won't inflate, no end), throws
// `ImageUnreadable`, and the read is refused as a text file too big to check is.
//
// Known gaps: the pixels themselves (text drawn in the picture, or bytes hidden in IDAT, entropy-coded or GIF image data
// and WebP frames) aren't read.

/** The image types walked here: the kept types (files-io/caps.ts) that are told by signature, not read as text. */
export const IMAGE_TEXT_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const

/** Bytes read out of an image's metadata in all, inflated ones included (a photo's EXIF, XMP and ICC fit many times). */
export const IMAGE_TEXT_MAX_BYTES = 4 * 1_048_576
/** Metadata blocks read out of one image (the graphic control blocks of an animated GIF aren't counted). */
export const IMAGE_TEXT_MAX_BLOCKS = 4096

/** The image can't be read whole within the bounds (`cap`) or isn't well formed (`malformed`): treat it as unchecked. */
export class ImageUnreadable extends Error {
  readonly reason: 'cap' | 'malformed'
  constructor(reason: 'cap' | 'malformed') {
    super(`image metadata: ${reason}`)
    this.name = 'ImageUnreadable'
    this.reason = reason
  }
}

const malformed = () => new ImageUnreadable('malformed')
const utf8 = new TextDecoder('utf-8', { fatal: false })
const utf16 = new TextDecoder('utf-16le', { fatal: false })
const ascii = (b: Uint8Array) => String.fromCharCode(...b)

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** A body read in order: exact reads, skips (nothing held) and, for JPEG, a scan to the next marker. */
class Bytes {
  private chunk: Uint8Array = new Uint8Array(0)
  private at = 0
  private ended = false
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>

  constructor(reader: ReadableStreamDefaultReader<Uint8Array>) {
    this.reader = reader
  }

  /** Some unread bytes are in `chunk`; false at the body's end. */
  private async fill(): Promise<boolean> {
    while (this.at >= this.chunk.length) {
      if (this.ended) return false
      const r = await this.reader.read()
      if (r.done) {
        this.ended = true
        return false
      }
      this.chunk = r.value
      this.at = 0
    }
    return true
  }

  /** Exactly `n` bytes; null when the body ended before the first of them. A body that ends among them is malformed. */
  async read(n: number): Promise<Uint8Array | null> {
    if (n > 0 && !(await this.fill())) return null
    const out = new Uint8Array(n)
    let got = 0
    while (got < n) {
      if (!(await this.fill())) throw malformed()
      const take = Math.min(n - got, this.chunk.length - this.at)
      out.set(this.chunk.subarray(this.at, this.at + take), got)
      got += take
      this.at += take
    }
    return out
  }

  async need(n: number): Promise<Uint8Array> {
    const b = await this.read(n)
    if (b === null) throw malformed()
    return b
  }

  async byte(): Promise<number> {
    return (await this.need(1))[0]!
  }

  async skip(n: number): Promise<void> {
    while (n > 0) {
      if (!(await this.fill())) throw malformed()
      const take = Math.min(n, this.chunk.length - this.at)
      this.at += take
      n -= take
    }
  }

  /** Past a JPEG scan's entropy-coded data: the next marker's byte (a stuffed zero, a restart marker or fill isn't one). */
  async marker(): Promise<number> {
    let ff = false
    for (;;) {
      if (!(await this.fill())) throw malformed()
      if (!ff) {
        const i = this.chunk.indexOf(0xff, this.at)
        this.at = i < 0 ? this.chunk.length : i + 1
        ff = i >= 0
        continue
      }
      const b = this.chunk[this.at++]!
      if (b === 0xff) continue
      if (b === 0x00 || (b >= 0xd0 && b <= 0xd7)) {
        ff = false
        continue
      }
      return b
    }
  }

  /** Every byte left, each piece charged before it's copied. */
  async rest(found: Found): Promise<Uint8Array[]> {
    const parts: Uint8Array[] = []
    while (await this.fill()) {
      const piece = this.chunk.subarray(this.at)
      found.charge(piece.length)
      parts.push(piece.slice())
      this.at = this.chunk.length
    }
    return parts
  }
}

/** What's been read out, within the bounds. */
class Found {
  readonly parts: string[] = []
  private bytes = 0
  private blocks = 0

  /** `n` more bytes are about to be read (or were inflated): past the cap, the image is unreadable. */
  charge(n: number): void {
    this.bytes += n
    if (this.bytes > IMAGE_TEXT_MAX_BYTES) throw new ImageUnreadable('cap')
  }

  block(): void {
    if (++this.blocks > IMAGE_TEXT_MAX_BLOCKS) throw new ImageUnreadable('cap')
  }

  text(b: Uint8Array): void {
    this.parts.push(utf8.decode(b))
    // UTF-16 in either byte order and at either alignment: little-endian from the first byte and from the second.
    if (b.includes(0)) this.parts.push(utf16.decode(b), utf16.decode(b.subarray(1)))
  }

  /** A block of `n` bytes, read whole (charged first, so nothing past the cap is ever held). */
  async read(r: Bytes, n: number): Promise<Uint8Array> {
    this.block()
    this.charge(n)
    const b = await r.need(n)
    this.text(b)
    return b
  }
}

/** A zlib stream inflated, its output charged as it comes (a small bomb stops at the cap). Bad data is malformed. */
async function inflate(data: Uint8Array, found: Found): Promise<void> {
  const ds = new DecompressionStream('deflate')
  const writer = ds.writable.getWriter()
  const writing = writer.write(new Uint8Array(data)).then(() => writer.close())
  // Read below: a cap or bad data errors the write too, and the read's error is the one that's answered.
  writing.catch(() => undefined)
  const reader = ds.readable.getReader()
  const parts: Uint8Array[] = []
  try {
    for (;;) {
      const r = await reader.read()
      if (r.done) break
      found.charge(r.value.length)
      parts.push(r.value)
    }
    await writing
  } catch (e) {
    await reader.cancel().catch(() => undefined)
    if (e instanceof ImageUnreadable) throw e
    throw malformed()
  }
  found.text(concat(parts))
}

/** Bytes after the image's end: read as one block. */
async function tail(r: Bytes, found: Found, first: Uint8Array | null = null): Promise<void> {
  if (first) found.charge(first.length)
  const parts = [...(first ? [first] : []), ...(await r.rest(found))]
  if (parts.length === 0) return
  found.block()
  found.text(concat(parts))
}

const u16be = (b: Uint8Array, at: number) => (b[at]! << 8) | b[at + 1]!
const u32be = (b: Uint8Array, at: number) => ((b[at]! << 24) >>> 0) + (b[at + 1]! << 16) + (b[at + 2]! << 8) + b[at + 3]!
const u32le = (b: Uint8Array, at: number) => b[at]! + (b[at + 1]! << 8) + (b[at + 2]! << 16) + ((b[at + 3]! << 24) >>> 0)
const starts = (b: Uint8Array, sig: number[]) => sig.every((x, i) => b[i] === x)

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
/** The image's own chunks: the header, palette, pixels (APNG's too) and end. */
const PNG_IMAGE_CHUNKS = new Set(['IHDR', 'PLTE', 'IDAT', 'fdAT', 'IEND'])

async function png(r: Bytes, found: Found): Promise<void> {
  if (!starts(await r.need(8), PNG_SIGNATURE)) throw malformed()
  for (;;) {
    const head = await r.need(8)
    const length = u32be(head, 0)
    const type = ascii(head.subarray(4, 8))
    if (length > 0x7fffffff) throw malformed()
    if (PNG_IMAGE_CHUNKS.has(type)) await r.skip(length)
    else await pngCompressed(type, await found.read(r, length), found)
    await r.skip(4)
    if (type === 'IEND') return tail(r, found)
  }
}

/** `zTXt` and `iCCP` (keyword, NUL, method 0, zlib) and a compressed `iTXt` (keyword, NUL, flag 1, method 0, language, NUL, translated keyword, NUL, zlib). */
async function pngCompressed(type: string, data: Uint8Array, found: Found): Promise<void> {
  const keyEnd = data.indexOf(0)
  if (type === 'zTXt' || type === 'iCCP') {
    if (keyEnd < 0 || data[keyEnd + 1] !== 0) throw malformed()
    return inflate(data.subarray(keyEnd + 2), found)
  }
  if (type !== 'iTXt') return
  if (keyEnd < 0 || keyEnd + 2 >= data.length) throw malformed()
  const [flag, method] = [data[keyEnd + 1], data[keyEnd + 2]]
  if (flag === 0) return
  if (flag !== 1 || method !== 0) throw malformed()
  const langEnd = data.indexOf(0, keyEnd + 3)
  const wordEnd = langEnd < 0 ? -1 : data.indexOf(0, langEnd + 1)
  if (wordEnd < 0) throw malformed()
  return inflate(data.subarray(wordEnd + 1), found)
}

async function jpeg(r: Bytes, found: Found): Promise<void> {
  let start = await r.need(2)
  for (;;) {
    if (start[0] !== 0xff || start[1] !== 0xd8) throw malformed()
    await jpegImage(r, found)
    const next = await r.read(2)
    if (next === null) return
    // Another picture (MPF) follows; anything else is trailing bytes.
    if (next[0] !== 0xff || next[1] !== 0xd8) return tail(r, found, next)
    start = next
  }
}

/** One JPEG picture after its SOI, to its EOI. */
async function jpegImage(r: Bytes, found: Found): Promise<void> {
  let scan = false
  for (;;) {
    let m: number
    if (scan) m = await r.marker()
    else {
      if ((await r.byte()) !== 0xff) throw malformed()
      do m = await r.byte()
      while (m === 0xff)
    }
    scan = false
    if (m === 0xd9) return
    // Restart and TEM markers stand alone; SOI or a stuffed zero can't come here.
    if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) continue
    if (m === 0xd8 || m === 0x00) throw malformed()
    const length = u16be(await r.need(2), 0)
    if (length < 2) throw malformed()
    if ((m >= 0xe0 && m <= 0xef) || m === 0xfe) await found.read(r, length - 2)
    else await r.skip(length - 2)
    if (m === 0xda) scan = true
  }
}

async function gif(r: Bytes, found: Found): Promise<void> {
  const head = await r.need(13)
  const sig = ascii(head.subarray(0, 6))
  if (sig !== 'GIF87a' && sig !== 'GIF89a') throw malformed()
  if (head[10]! & 0x80) await r.skip(3 << ((head[10]! & 7) + 1))
  for (;;) {
    const b = await r.read(1)
    if (b === null) throw malformed()
    if (b[0] === 0x3b) return tail(r, found)
    if (b[0] === 0x2c) {
      const desc = await r.need(9)
      if (desc[8]! & 0x80) await r.skip(3 << ((desc[8]! & 7) + 1))
      await r.byte()
      await subBlocks(r, null)
    } else if (b[0] === 0x21) {
      const label = await r.byte()
      if (label === 0xf9) await subBlocks(r, null)
      else {
        found.block()
        await subBlocks(r, found)
      }
    } else throw malformed()
  }
}

/** A run of data sub-blocks to its zero size: skipped, or read as its data and as framed (size bytes kept). */
async function subBlocks(r: Bytes, found: Found | null): Promise<void> {
  const data: Uint8Array[] = []
  const framed: Uint8Array[] = []
  for (;;) {
    const n = await r.byte()
    if (found) found.charge(1 + n)
    if (n === 0) break
    if (!found) {
      await r.skip(n)
      continue
    }
    const d = await r.need(n)
    data.push(d)
    framed.push(Uint8Array.of(n), d)
  }
  if (found) {
    found.text(concat(data))
    found.text(concat(framed))
  }
}

/** The picture's own WebP chunks: frames, alpha, the extended header and animation parameters. */
const WEBP_IMAGE_CHUNKS = new Set(['VP8 ', 'VP8L', 'ALPH', 'ANMF', 'VP8X', 'ANIM'])

async function webp(r: Bytes, found: Found): Promise<void> {
  const head = await r.need(12)
  if (ascii(head.subarray(0, 4)) !== 'RIFF' || ascii(head.subarray(8, 12)) !== 'WEBP') throw malformed()
  let left = u32le(head, 4) - 4
  if (left < 0) throw malformed()
  while (left > 0) {
    if (left < 8) throw malformed()
    const c = await r.need(8)
    const size = u32le(c, 4)
    const padded = size + (size & 1)
    if (8 + padded > left) throw malformed()
    if (WEBP_IMAGE_CHUNKS.has(ascii(c.subarray(0, 4)))) await r.skip(padded)
    else {
      await found.read(r, size)
      await r.skip(size & 1)
    }
    left -= 8 + padded
  }
  return tail(r, found)
}

const WALKS: Record<(typeof IMAGE_TEXT_TYPES)[number], (r: Bytes, found: Found) => Promise<void>> = {
  'image/png': png,
  'image/jpeg': jpeg,
  'image/gif': gif,
  'image/webp': webp,
}

export function isImageTextType(contentType: string): contentType is (typeof IMAGE_TEXT_TYPES)[number] {
  return (IMAGE_TEXT_TYPES as readonly string[]).includes(contentType)
}

/**
 * The text in an image's metadata (see above), its blocks joined by newlines; read to the body's end. Throws
 * `ImageUnreadable` past a bound or on a file that isn't well formed, and the body's own read error as it is.
 */
export async function imageText(body: ReadableStream<Uint8Array>, contentType: (typeof IMAGE_TEXT_TYPES)[number]): Promise<string> {
  const reader = body.getReader()
  const found = new Found()
  try {
    await WALKS[contentType](new Bytes(reader), found)
  } catch (e) {
    // The walk's own error is the one to answer; the cancel only lets the body go.
    await reader.cancel().catch(() => undefined)
    throw e
  }
  return found.parts.join('\n')
}
