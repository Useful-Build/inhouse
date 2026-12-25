// A file's type from its bytes, not its name. The name only picks between text flavours
// and between the zip-based Office formats, once the bytes say text or zip. HTML and SVG are detected as such, so the
// save makes them safe (safe-markup.ts) and the app never shows them in its own origin (downloads are attachments).
// MP4 and WebM video are told apart from unknown bytes too; whether a type is one the app keeps is not this file's
// call (server/files-io/caps.ts `FILE_CAPS`).

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x)
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0))
const utf8 = new TextDecoder('utf-8', { fatal: true })

/** The OOXML formats, told apart by the folder their main part lives in (a zip's local file names). */
const OFFICE: [string, string][] = [
  ['xl/', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['word/', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['ppt/', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
]

/**
 * The type of `bytes` (a whole file, or a prefix of one). A name ending `.gif` is a GIF only when the bytes are one:
 * under that name another type (a PDF, a PNG, text) is no file this app keeps, so it comes back as unknown.
 */
export function sniffType(bytes: Uint8Array, name: string, o: { prefix?: boolean } = {}): string {
  const type = sniffBytes(bytes, name, o.prefix === true)
  return /\.gif$/i.test(name) && type !== 'image/gif' ? 'application/octet-stream' : type
}

function sniffBytes(bytes: Uint8Array, name: string, prefix: boolean): string {
  if (startsWith(bytes, ascii('%PDF-'))) return 'application/pdf'
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  // A GIF signature alone isn't a GIF: text after it would skip the text checks, so the blocks must hold up too, and a
  // whole body must end with its trailer (a prefix of a longer one only has to be plausible: the rest is walked as it
  // streams). One that doesn't falls through to the text rules below (or is unknown, when it holds binary).
  if ((startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))) && gifOk(bytes, prefix)) return 'image/gif'
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return 'image/webp'
  if (isMp4(bytes)) return 'video/mp4'
  if (isWebm(bytes)) return 'video/webm'
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return zipType(bytes)
  return textType(bytes, name)
}

/** The brands that say a file in the MP4 family holds video an MP4 player plays: MPEG-4 itself, the ISO base media brands, H.264 and Apple's M4V. */
const MP4_BRAND = /^(mp4.|isom|iso[2-9]|avc1|M4V )$/
/** An `ftyp` box is 16 bytes or more (its size, `ftyp`, a major brand and its version), then 4 per compatible brand; no real one is long. */
const FTYP_MAX = 1024

/**
 * An MP4 video, from its first box: `ftyp`, whole and well sized, naming a video brand as its major brand or among its
 * compatible ones. The other files this box opens are not MP4 video and stay unknown: an audio-only file (major brand
 * `M4A `, `M4B `, `M4P `, `F4A `, `F4B `), a still picture (HEIC, AVIF), QuickTime, 3GP. The box's size opens with zero
 * bytes, so no text reads as one.
 */
function isMp4(b: Uint8Array): boolean {
  if (b.length < 16 || !startsWith(b, ascii('ftyp'), 4)) return false
  const size = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(0)
  if (size < 16 || size > FTYP_MAX || size % 4 !== 0 || size > b.length) return false
  const brand = (at: number) => String.fromCharCode(...b.subarray(at, at + 4))
  if (/^(M4[ABP]|F4[AB]) $/.test(brand(8))) return false
  for (let at = 8; at < size; at += at === 8 ? 8 : 4) if (MP4_BRAND.test(brand(at))) return true
  return false
}

/** How far into a file its EBML header's DocType is looked for: the header's few fields come first, in any order. */
const EBML_HEAD = 64

/**
 * A WebM file: the EBML signature, then a DocType field (id 0x4282, a size, the text) that says `webm` within the
 * header's first bytes. Matroska shares the signature and says `matroska`: not a file this app plays, so unknown.
 */
function isWebm(b: Uint8Array): boolean {
  if (!startsWith(b, [0x1a, 0x45, 0xdf, 0xa3])) return false
  for (let at = 4; at + 7 <= Math.min(b.length, EBML_HEAD); at++) {
    // The size is 4 in EBML's one-byte form (its top bit marks the length of the size itself).
    if (b[at] === 0x42 && b[at + 1] === 0x82 && b[at + 2] === 0x84) return startsWith(b, ascii('webm'), at + 3)
  }
  return false
}

/** The extension labels of GIF89a: plain text, graphic control, comment, application. */
const GIF_LABELS = new Set([0x01, 0xf9, 0xfe, 0xff])

/**
 * A structural walk over a GIF, fed its bytes in order in pieces of any size (as `ZipWalk` is): the 6-byte header, the
 * 7-byte logical screen descriptor and its global colour table, then blocks. Every block must be well formed (an
 * introducer of the three, a known extension label, a graphic control block of 4 bytes, an image with a code size of 2
 * to 8, every run of data sub-blocks ended by its zero size). The trailer comes only after an image and ends the file:
 * a byte after it is bad. It decodes nothing and holds nothing (a few bytes of header), skipping data by its size bytes.
 *
 * A prefix of a longer body is `plausible` (nothing wrong so far, and past the header); a whole body is a GIF only if
 * `finish()`: it ended with the trailer. `bad` is set the moment a byte can't be a GIF's.
 */
export class GifWalk {
  /** A byte that no GIF can have there was seen. */
  bad = false
  private state: 'head' | 'intro' | 'label' | 'size' | 'desc' | 'code' | 'done' = 'head'
  private head: number[] = []
  private skip = 0
  private images = 0
  private inImage = false
  private gce = false
  private firstSub = false
  private started = false

  push(piece: Uint8Array): void {
    let i = 0
    while (i < piece.length && !this.bad) {
      if (this.skip > 0) {
        const n = Math.min(this.skip, piece.length - i)
        this.skip -= n
        i += n
        continue
      }
      this.byte(piece[i++]!)
    }
  }

  private byte(b: number): void {
    switch (this.state) {
      case 'head': {
        this.head.push(b)
        if (this.head.length < 13) return
        const sig = String.fromCharCode(...this.head.slice(0, 6))
        if (sig !== 'GIF87a' && sig !== 'GIF89a') return void (this.bad = true)
        const packed = this.head[10]!
        this.skip = packed & 0x80 ? 3 << ((packed & 7) + 1) : 0
        this.state = 'intro'
        return
      }
      case 'intro':
        this.started = true
        if (b === 0x3b) {
          if (this.images === 0) this.bad = true
          else this.state = 'done'
        } else if (b === 0x21) this.state = 'label'
        else if (b === 0x2c) {
          this.head = []
          this.state = 'desc'
        } else this.bad = true
        return
      case 'label':
        if (!GIF_LABELS.has(b)) return void (this.bad = true)
        this.gce = b === 0xf9
        this.inImage = false
        this.firstSub = true
        this.state = 'size'
        return
      case 'desc': {
        this.head.push(b)
        if (this.head.length < 9) return
        const packed = this.head[8]!
        this.skip = packed & 0x80 ? 3 << ((packed & 7) + 1) : 0
        this.state = 'code'
        return
      }
      case 'code':
        if (b < 2 || b > 8) return void (this.bad = true)
        this.inImage = true
        this.firstSub = true
        this.state = 'size'
        return
      case 'size':
        if (this.gce && this.firstSub && b !== 4) return void (this.bad = true)
        this.firstSub = false
        if (b === 0) {
          if (this.inImage) this.images++
          this.inImage = false
          this.gce = false
          this.state = 'intro'
        } else this.skip = b
        return
      case 'done':
        this.bad = true
    }
  }

  /** Nothing wrong so far and at least one block byte seen: what a prefix of a longer GIF looks like. */
  get plausible(): boolean {
    return !this.bad && this.started
  }

  /** The body ended here: a GIF only when its trailer was the last byte. */
  finish(): boolean {
    return !this.bad && this.state === 'done'
  }
}

function gifOk(bytes: Uint8Array, prefix: boolean): boolean {
  const walk = new GifWalk()
  walk.push(bytes)
  return prefix ? walk.plausible : walk.finish()
}

function zipType(bytes: Uint8Array): string {
  const walk = new ZipWalk()
  walk.push(bytes)
  return walk.type()
}

const LOCAL_HEADER = [0x50, 0x4b, 0x03, 0x04]

/**
 * A walk over a zip's local file headers (PK\x03\x04, flags at 6, size at 18, name length at 26, extra length at 28,
 * name at 30), fed its bytes in order in pieces of any size: what tells the OOXML formats apart. It holds at most one
 * header that straddles two pieces (30 bytes and its name), never the entries' data. It stops for good at a header that
 * isn't one, or at an entry whose size is known only after its data (bit 3), which can't be skipped over.
 */
export class ZipWalk {
  /** `[Content_Types].xml` has been seen. */
  contentTypes = false
  /** The Office type of the first entry under `xl/`, `word/` or `ppt/`, or null. */
  folder: string | null = null
  /** The walk ended before the bytes did (not a header, or a bit-3 entry). */
  stopped = false
  private pos = 0
  private next = 0
  private header: Uint8Array | null = null

  push(piece: Uint8Array): void {
    const start = this.pos
    this.pos += piece.length
    let i = 0
    while (!this.stopped) {
      if (this.header === null) {
        if (this.next >= this.pos) return
        i = this.next - start
        this.header = new Uint8Array(0)
      }
      const h: Uint8Array = this.header
      const need = h.length < 30 ? 30 : 30 + (h[26]! | (h[27]! << 8))
      const take = Math.min(need - h.length, piece.length - i)
      const grown = new Uint8Array(h.length + take)
      grown.set(h)
      grown.set(piece.subarray(i, i + take), h.length)
      this.header = grown
      i += take
      if (grown.length >= 30 && !startsWith(grown, LOCAL_HEADER)) {
        this.stopped = true
        return
      }
      const full = grown.length >= 30 && grown.length === 30 + (grown[26]! | (grown[27]! << 8))
      if (!full) {
        if (i >= piece.length) return
        continue
      }
      const view = new DataView(grown.buffer, grown.byteOffset, grown.byteLength)
      const nameLen = view.getUint16(26, true)
      const n = new TextDecoder().decode(grown.subarray(30, 30 + nameLen))
      if (n === '[Content_Types].xml') this.contentTypes = true
      this.folder ??= OFFICE.find(([f]) => n.startsWith(f))?.[1] ?? null
      if (view.getUint16(6, true) & 0x08) {
        this.stopped = true
        return
      }
      this.next += 30 + nameLen + view.getUint16(28, true) + view.getUint32(18, true)
      this.header = null
    }
  }

  /** The type the headers so far say: an Office type once both its folder and `[Content_Types].xml` were seen. */
  type(): string {
    return this.contentTypes && this.folder !== null ? this.folder : 'application/zip'
  }
}

function textType(bytes: Uint8Array, name: string): string {
  if (bytes.includes(0)) return 'application/octet-stream'
  let text: string
  try {
    text = utf8.decode(bytes)
  } catch {
    return 'application/octet-stream'
  }
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase()
  // A text file named as text stays text even when it opens with a tag (Markdown often does): it's served with nosniff
  // and the sandbox CSP, so a browser never runs it as HTML.
  if (ext === 'txt') return 'text/plain'
  if (ext === 'md' || ext === 'markdown') return 'text/markdown'
  // A CSV stays a CSV when its first cell opens with a tag (a product export's HTML descriptions): no sniffing it into
  // HTML.
  if (ext === 'csv') return 'text/csv'
  const markup = markupType(text)
  if (markup !== null) return markup
  if (ext === 'json') {
    try {
      JSON.parse(text)
      return 'application/json'
    } catch {
      return 'text/plain'
    }
  }
  return 'text/plain'
}

/**
 * Tags that make a browser take a text as HTML when one opens it (as in the WHATWG sniffing table), lower case, and
 * `meta`: a saved HTML file without a doctype opens with its CSP `<meta>` (safe-markup.ts), and must stay HTML.
 */
const HTML_TAGS = ['!doctype html', 'html', 'head', 'script', 'iframe', 'h1', 'div', 'font', 'table', 'a', 'style', 'title', 'b', 'body', 'br', 'p', 'meta']

/**
 * SVG or HTML, by the first tag after any whitespace, comments, processing instructions (`<?xml ...?>`) and byte order
 * mark: `<svg` or `<!DOCTYPE svg` is SVG, an HTML tag is HTML. A comment or instruction that never closes is HTML too
 * (what follows it can't be told). Looks at the first 4 KiB.
 */
function markupType(text: string): string | null {
  const head = text.slice(0, 4096).toLowerCase()
  let at = 0
  for (;;) {
    while (at < head.length && (/\s/.test(head[at]!) || head[at] === '\ufeff')) at++
    const closeAt = head.startsWith('<!--', at) ? head.indexOf('-->', at + 4) : head.startsWith('<?', at) ? head.indexOf('?>', at + 2) : null
    if (closeAt === null) break
    if (closeAt === -1) return 'text/html'
    at = closeAt + (head.startsWith('<!--', at) ? 3 : 2)
  }
  const rest = head.slice(at)
  const tagEnds = (tag: string) => rest.startsWith(`<${tag}`) && /^[\s>/]|^$/.test(rest.slice(tag.length + 1))
  if (tagEnds('svg') || tagEnds('!doctype svg')) return 'image/svg+xml'
  if (HTML_TAGS.some(tagEnds)) return 'text/html'
  return null
}

/** How much of a body the sniffer sees when the body is longer. A body this size or smaller is sniffed whole. */
export const SNIFF_PREFIX_BYTES = 1_048_576

/** The prefix without a UTF-8 sequence its end cuts in two, so a text body isn't misread as binary at the cut. */
export function utf8Whole(b: Uint8Array): Uint8Array {
  for (let i = b.length - 1; i >= 0 && i >= b.length - 4; i--) {
    const x = b[i]!
    if ((x & 0xc0) === 0x80) continue
    const need = x >= 0xf0 ? 4 : x >= 0xe0 ? 3 : x >= 0xc0 ? 2 : 1
    return b.length - i < need ? b.subarray(0, i) : b
  }
  return b
}

/**
 * The type of a body from its first `SNIFF_PREFIX_BYTES` (`prefix`; the whole body when `length` is no more), the one rule
 * the Worker and the runner share so neither holds a big file whole to name its type. A longer body sniffed as an Office
 * zip may name `[Content_Types].xml` last: `zip` is then the walk to go on feeding as the body streams. A longer body
 * sniffed as a GIF is only plausible so far: `gif` is its walk, to go on feeding, and `finish()` at the end. JSON is JSON only
 * when the whole body parses, which a longer body can't show: it keeps the JSON label by its name, else it is plain text.
 */
export function sniffPrefix(prefix: Uint8Array, name: string, length: number): { contentType: string; zip: ZipWalk | null; gif: GifWalk | null } {
  const whole = length === prefix.length
  let contentType = sniffType(whole ? prefix : utf8Whole(prefix), name, { prefix: !whole })
  let zip: ZipWalk | null = null
  let gif: GifWalk | null = null
  if (!whole && contentType === 'image/gif') {
    gif = new GifWalk()
    gif.push(prefix)
  }
  if (!whole && contentType === 'application/zip') {
    const walk = new ZipWalk()
    walk.push(prefix)
    if (walk.folder !== null && !walk.contentTypes && !walk.stopped) {
      zip = walk
      contentType = walk.folder
    }
  }
  if (!whole && (contentType === 'application/json' || contentType === 'text/plain')) contentType = /\.json$/i.test(name) ? 'application/json' : 'text/plain'
  return { contentType, zip, gif }
}
