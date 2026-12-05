// The text an image carries (#913 round 3), for the fetch leak check (egress/taint.ts): an image is kept by its signature
// (a GIF by its block structure), never decoded, so without this a text file could ride inside a valid image past the
// check. A session's read of a PNG, JPEG, GIF or WebP through `/files/` (egress/files.ts) is walked here first and what's
// found is captured like a text file's body.
//
// Every byte is read one of two ways:
//  - Parsed as metadata, decoded whole:
//    - PNG: every chunk but IHDR, PLTE, IDAT, fdAT, fcTL, acTL and IEND (so `tEXt`, `zTXt`, `iTXt`, `iCCP`, `eXIf` and
//      any private chunk), with `zTXt`, `iCCP` and a compressed `iTXt` also inflated;
//    - JPEG: every APPn segment (EXIF, XMP, ICC, Photoshop) and COM, in every picture of the file (a phone's MPF pictures
//      follow the first one's EOI);
//    - GIF: every extension block but the graphic control one (comment, application such as XMP, plain text), as its
//      data and as it's framed (XMP in a GIF spells its text across the sub-block size bytes);
//    - WebP: every RIFF chunk but VP8, VP8L, ALPH, ANMF, VP8X and ANIM (so EXIF, XMP and ICCP).
//    Each block is decoded as UTF-8 (bad bytes become U+FFFD, as the text check reads a file) and, when it holds NUL
//    bytes, as UTF-16 too (EXIF's UserComment and XP tags), in both byte orders.
//  - Scanned for text runs (`Runs`), as it streams: every other byte that isn't the containers' own framing (chunk
//    lengths and types, CRCs, sub-block sizes, segment markers and lengths). So pixel and entropy-coded data, the blocks
//    above skipped by their length (an IEND or IHDR with a body, a PLTE, JPEG tables and frame headers, graphic control
//    blocks, colour tables, VP8X, ANIM and frames), and anything after the image's end (a motion photo's MP4). A run is
//    `MIN_RUN` or more printable ASCII bytes, or as many UTF-16 characters (either byte order, either alignment).
//    `MIN_RUN` is 8: every token the leak check keeps but a short order name (`#1042`) is at least 8 characters (8+ digit
//    runs, 12+ character ids, emails in practice), and random bytes give a run of 8 about once in 4 KB (about 100 KB
//    of text from a 50 MB file), where 6 would give about ten times that.
//
// Bounded: at most `IMAGE_TEXT_MAX_BYTES` of text kept in all (parsed blocks, their inflated text and the runs; the
// bytes that are only scanned don't count), `IMAGE_TEXT_MAX_BLOCKS` parsed blocks, and memory independent of the file's
// size (a parsed block is charged before it's read; a run is charged as it grows; an inflate is fed in slices). Fail
// closed: a file past a bound, or one that isn't well formed (a chunk cut short, a stream that won't inflate, no end),
// throws `ImageUnreadable`, and the read is refused as a file the leak check can't read is.
//
// Known gaps: text drawn in the picture; text in a run shorter than `MIN_RUN`, or in an encoding the walker doesn't undo
// (a zlib stream inside a chunk that isn't compressed by its type, such as `tEXt`, `eXIf`, an uncompressed `iTXt` or a
// private chunk; compressed pixel data; UTF-32).

/** The image types walked here: the kept types (files-io/caps.ts) that are told by signature, not read as text. */
export const IMAGE_TEXT_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const

/** Text kept from one image in all: parsed blocks (raw and inflated) and runs (a photo's EXIF, XMP and ICC fit many times). */
export const IMAGE_TEXT_MAX_BYTES = 4 * 1_048_576
/** Parsed metadata blocks read out of one image (graphic control blocks and APNG frame controls aren't metadata). */
export const IMAGE_TEXT_MAX_BLOCKS = 4096
/** The shortest run of text kept from bytes that are only scanned (see above for why 8). */
export const MIN_RUN = 8
/** Compressed bytes fed to an inflate at a time: deflate grows at most about 1,032 times, so about 4 MiB per slice. */
export const INFLATE_SLICE = 4096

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
const printable = (b: number) => b >= 0x20 && b < 0x7f

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** What's been read out, within the bounds. */
class Found {
  readonly parts: string[] = []
  private bytes = 0
  private blocks = 0

  /** `n` more bytes of text are about to be kept: past the cap, the image is unreadable. */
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

  /** A parsed block of `n` bytes, read whole (charged first, so nothing past the cap is ever held). */
  async read(r: Bytes, n: number): Promise<Uint8Array> {
    this.block()
    this.charge(n)
    const b = await r.need(n)
    this.text(b)
    return b
  }
}

/**
 * The text runs in bytes that are only scanned, fed in order: printable ASCII, and UTF-16 (a printable byte beside a NUL)
 * in both byte orders at both alignments. A run is charged as it grows past `MIN_RUN`, so what's held stays under the cap.
 * `end()` closes the region: nothing glues across it.
 */
class Runs {
  private readonly ascii: number[] = []
  /** By the alignment of a character's first byte (the stream offset's parity): little- and big-endian runs. */
  private readonly le: [number[], number[]] = [[], []]
  private readonly be: [number[], number[]] = [[], []]
  private prev = -1
  private pos = 0
  private readonly found: Found

  constructor(found: Found) {
    this.found = found
  }

  feed(piece: Uint8Array): void {
    for (let i = 0; i < piece.length; i++) {
      const b = piece[i]!
      if (printable(b)) this.add(this.ascii, b)
      else if (this.ascii.length > 0) this.flush(this.ascii)
      if (this.prev >= 0) {
        // This byte completes the character that began at the previous one.
        const k = (this.pos - 1) & 1
        if (b === 0 && printable(this.prev)) this.add(this.le[k], this.prev)
        else if (this.le[k].length > 0) this.flush(this.le[k])
        if (this.prev === 0 && printable(b)) this.add(this.be[k], b)
        else if (this.be[k].length > 0) this.flush(this.be[k])
      }
      this.prev = b
      this.pos++
    }
  }

  end(): void {
    for (const run of [this.ascii, ...this.le, ...this.be]) this.flush(run)
    this.prev = -1
    this.pos = 0
  }

  private add(run: number[], b: number): void {
    run.push(b)
    if (run.length === MIN_RUN) this.found.charge(MIN_RUN)
    else if (run.length > MIN_RUN) this.found.charge(1)
  }

  private flush(run: number[]): void {
    if (run.length >= MIN_RUN) this.found.parts.push(utf8.decode(Uint8Array.from(run)))
    run.length = 0
  }
}

/** A body read in order: exact reads (framing and parsed blocks), and skips and marker scans that go through `Runs`. */
class Bytes {
  private chunk: Uint8Array = new Uint8Array(0)
  private at = 0
  private ended = false
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>
  readonly runs: Runs

  constructor(reader: ReadableStreamDefaultReader<Uint8Array>, found: Found) {
    this.reader = reader
    this.runs = new Runs(found)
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

  /** `n` bytes scanned for runs, never held; `end`: the region ends here (false between one block's sub-blocks). */
  async skip(n: number, end = true): Promise<void> {
    while (n > 0) {
      if (!(await this.fill())) throw malformed()
      const take = Math.min(n, this.chunk.length - this.at)
      this.runs.feed(this.chunk.subarray(this.at, this.at + take))
      this.at += take
      n -= take
    }
    if (end) this.runs.end()
  }

  /** Past a JPEG scan's entropy-coded data (scanned for runs): the next marker's byte (a stuffed zero, a restart marker or fill isn't one). */
  async marker(): Promise<number> {
    let ff = false
    for (;;) {
      if (!(await this.fill())) throw malformed()
      const start = this.at
      let m = -1
      while (m < 0 && this.at < this.chunk.length) {
        if (!ff) {
          const i = this.chunk.indexOf(0xff, this.at)
          this.at = i < 0 ? this.chunk.length : i + 1
          ff = i >= 0
          continue
        }
        const b = this.chunk[this.at++]!
        if (b === 0xff) continue
        if (b === 0x00 || (b >= 0xd0 && b <= 0xd7)) ff = false
        else m = b
      }
      this.runs.feed(this.chunk.subarray(start, this.at))
      if (m >= 0) {
        this.runs.end()
        return m
      }
    }
  }

  /** Every byte left, scanned for runs. */
  async rest(): Promise<void> {
    while (await this.fill()) {
      this.runs.feed(this.chunk.subarray(this.at))
      this.at = this.chunk.length
    }
    this.runs.end()
  }
}

const IDLE = Symbol('idle')
const idle = () => new Promise<typeof IDLE>(resolve => setTimeout(resolve, 0, IDLE))

/**
 * A zlib stream inflated, its output charged as it comes. workerd's `DecompressionStream` inflates a whole write before
 * the first read, so the stream is fed in `INFLATE_SLICE` slices and each slice's output is taken before the next goes in
 * (a read already buffered settles before a 0 ms timer): a bomb stops at the cap having inflated at most about a slice's
 * worth past it. Bad data is malformed. `fed` counts the compressed bytes written (for the bomb test).
 */
export async function inflate(data: Uint8Array, charge: (n: number) => void, fed = { bytes: 0 }): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate')
  const writer = ds.writable.getWriter()
  const reader = ds.readable.getReader()
  const parts: Uint8Array[] = []
  let next = reader.read()
  next.catch(() => undefined)
  const take = (value: Uint8Array) => {
    charge(value.length)
    parts.push(value)
    next = reader.read()
    next.catch(() => undefined)
  }
  try {
    for (let at = 0; at < data.length; at += INFLATE_SLICE) {
      const slice = data.slice(at, at + INFLATE_SLICE)
      fed.bytes += slice.length
      let settled = false
      const writing = writer.write(slice).finally(() => (settled = true))
      writing.catch(() => undefined)
      for (;;) {
        const r = await Promise.race([next, idle()])
        if (r === IDLE) {
          if (settled) {
            await writing
            break
          }
          await Promise.race([writing, next])
          continue
        }
        // The readable can only end after the writable closes, below.
        if (r.done) throw malformed()
        take(r.value)
      }
    }
    const closing = writer.close()
    closing.catch(() => undefined)
    for (let r = await next; !r.done; r = await next) take(r.value)
    await closing
  } catch (e) {
    await reader.cancel().catch(() => undefined)
    await writer.abort().catch(() => undefined)
    if (e instanceof ImageUnreadable) throw e
    throw malformed()
  }
  return concat(parts)
}

const u16be = (b: Uint8Array, at: number) => (b[at]! << 8) | b[at + 1]!
const u32be = (b: Uint8Array, at: number) => ((b[at]! << 24) >>> 0) + (b[at + 1]! << 16) + (b[at + 2]! << 8) + b[at + 3]!
const u32le = (b: Uint8Array, at: number) => b[at]! + (b[at + 1]! << 8) + (b[at + 2]! << 16) + ((b[at + 3]! << 24) >>> 0)
const starts = (b: Uint8Array, sig: number[]) => sig.every((x, i) => b[i] === x)

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
/** The image's own chunks (scanned, not parsed): the header, palette, pixels, APNG's frame controls and the end. */
const PNG_IMAGE_CHUNKS = new Set(['IHDR', 'PLTE', 'IDAT', 'fdAT', 'fcTL', 'acTL', 'IEND'])

async function png(r: Bytes, found: Found): Promise<void> {
  if (!starts(await r.need(8), PNG_SIGNATURE)) throw malformed()
  for (;;) {
    const head = await r.need(8)
    const length = u32be(head, 0)
    const type = ascii(head.subarray(4, 8))
    if (length > 0x7fffffff) throw malformed()
    if (PNG_IMAGE_CHUNKS.has(type)) await r.skip(length)
    else await pngCompressed(type, await found.read(r, length), found)
    await r.need(4)
    if (type === 'IEND') return r.rest()
  }
}

/** `zTXt` and `iCCP` (keyword, NUL, method 0, zlib) and a compressed `iTXt` (keyword, NUL, flag 1, method 0, language, NUL, translated keyword, NUL, zlib). */
async function pngCompressed(type: string, data: Uint8Array, found: Found): Promise<void> {
  const keyEnd = data.indexOf(0)
  const inflated = (z: Uint8Array) => inflate(z, n => found.charge(n)).then(b => found.text(b))
  if (type === 'zTXt' || type === 'iCCP') {
    if (keyEnd < 0 || data[keyEnd + 1] !== 0) throw malformed()
    return inflated(data.subarray(keyEnd + 2))
  }
  if (type !== 'iTXt') return
  if (keyEnd < 0 || keyEnd + 2 >= data.length) throw malformed()
  const [flag, method] = [data[keyEnd + 1], data[keyEnd + 2]]
  if (flag === 0) return
  if (flag !== 1 || method !== 0) throw malformed()
  const langEnd = data.indexOf(0, keyEnd + 3)
  const wordEnd = langEnd < 0 ? -1 : data.indexOf(0, langEnd + 1)
  if (wordEnd < 0) throw malformed()
  return inflated(data.subarray(wordEnd + 1))
}

async function jpeg(r: Bytes, found: Found): Promise<void> {
  let start = await r.need(2)
  for (;;) {
    if (start[0] !== 0xff || start[1] !== 0xd8) throw malformed()
    await jpegImage(r, found)
    const next = await r.read(2)
    if (next === null) return
    // Another picture (MPF) follows; anything else is bytes after the end (a motion photo's video), scanned.
    if (next[0] !== 0xff || next[1] !== 0xd8) {
      r.runs.feed(next)
      return r.rest()
    }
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
    if (b[0] === 0x3b) return r.rest()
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

/**
 * A run of data sub-blocks to its zero size: scanned as one region (image data, a graphic control block), or parsed as
 * its data and as framed (size bytes kept).
 */
async function subBlocks(r: Bytes, found: Found | null): Promise<void> {
  const data: Uint8Array[] = []
  const framed: Uint8Array[] = []
  for (;;) {
    const n = await r.byte()
    if (found) found.charge(1 + n)
    if (n === 0) break
    if (!found) {
      await r.skip(n, false)
      continue
    }
    const d = await r.need(n)
    data.push(d)
    framed.push(Uint8Array.of(n), d)
  }
  if (found) {
    found.text(concat(data))
    found.text(concat(framed))
  } else r.runs.end()
}

/** The picture's own WebP chunks (scanned, not parsed): frames, alpha, the extended header and animation parameters. */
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
  return r.rest()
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
 * The text in an image (see above), its blocks and runs joined by newlines; read to the body's end. Throws
 * `ImageUnreadable` past a bound or on a file that isn't well formed, and the body's own read error as it is.
 */
export async function imageText(body: ReadableStream<Uint8Array>, contentType: (typeof IMAGE_TEXT_TYPES)[number]): Promise<string> {
  const reader = body.getReader()
  const found = new Found()
  try {
    await WALKS[contentType](new Bytes(reader, found), found)
  } catch (e) {
    // The walk's own error is the one to answer; the cancel only lets the body go.
    await reader.cancel().catch(() => undefined)
    throw e
  }
  return found.parts.join('\n')
}
