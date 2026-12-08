// A saved deck's PDF preview: the session converts its `.pptx` output with LibreOffice (TDF's own build, pinned in the
// Dockerfile; Impress only, no Writer, no Java) so the chat can show the slides in its side panel.
//
// The deck is the agent's, so it's untrusted input to a big C++ parser. What stands between them:
// - a pre-flight of the zip (`preflight`) that fails closed, read from the central directory and each part's own bytes:
//   - the zip: no zip64, split, encryption or compression but stored and deflate; at most ZIP_ENTRIES_MAX entries and
//     UNZIPPED_MAX_BYTES unzipped; plain part names; every part's data inside the file, before the central directory; a
//     stored part's two sizes equal; a folder's own entry (a plain name ending in `/`, no data) is skipped;
//   - by folder or name: nothing in ppt/embeddings/ or ppt/activeX/, no vbaProject.bin;
//   - every relationships part (.rels), up to 1 MiB: strict UTF-8 in the one shape python-pptx writes, no refused type
//     (`REFUSED_TYPES`: OLE object, package, control, ActiveX, macros, attached template, frame, subdocument, external
//     link path), no target out of the package but a web or mail hyperlink;
//   - every other .xml or .vml part, up to 16 MiB: its stated size, strict UTF-8 with no NUL, no DOCTYPE or entity, no
//     `oleObj`, `control` or `OLEObject` element (by its local name: a tag's name runs to XML's white space, `/`, `>` or
//     `<`, or to a form feed, vertical tab, `=` or quote, and its prefix is anything before its last `:`;
//     `objectRefusal`, one pass);
//   - a part of any other name, by its first bytes (`headKind`), as libxml2 and LibreOffice's own encoding converter
//     would read it (a slide can be named anything): UTF-16, UCS-4 or EBCDIC is refused; one that opens like 8-bit XML
//     (`<`, white space or a UTF-8 byte-order mark) is read whole, up to 16 MiB, as bytes (so an SVG's Latin-1 or a
//     font's scrambled bytes pass): no `oleObj`, `control` or `OLEObject` element, a DOCTYPE only with plain internal
//     entities (no parameter or external entity, no `<`, `&` or `%` in a value); any other is binary to both;
//   - every .rels, .xml or .vml part, and every 8-bit one, past any byte-order marks and white space: if it then opens
//     with `<?xm`, the first ` encoding` on its first line (where the converter takes it, wherever it sits) is a
//     declaration's own `encoding="…"`, and so is every `encoding` in an XML declaration that opens it (as libxml2 reads
//     it, past that line); each names UTF-8 (in an 8-bit part also US-ASCII, ISO-8859-1 or Windows-1252)
//     (`encodingRefusal`);
//   - every part: not an OLE compound file by its first 8 bytes. A part whose first bytes can't be read, or whose data
//     runs past a stated size under 8 bytes, is refused.
//   It reads no further into the slides: what else the XML names (pictures, fonts, charts) is left to the sandbox;
// - a private copy in the session's HOME (`main.ts`), which the agent's Bash can only read, so nothing can swap the deck
//   between the hash check and the conversion; it's checked against the saved hash;
// - bubblewrap (`convertArgs`): no network, its own pid and IPC namespaces, every capability dropped, and a root that
//   holds only the system's programs and libraries, LibreOffice, the font config and the deck's folder (read only). None
//   of what Bash's sandbox hides is there (the work tree, the users root, /home, /root, /opt/runner), nor the deck's own
//   session folder. soffice writes only to a sized tmpfs, under an address-space cap, a file-size cap and a time limit,
//   and the PDF comes back over a pipe, read no further than the cap;
// - macros off and locked in LibreOffice's own config (runner/libreoffice/inhouse.xcd).
// A deck that fails any of it has no preview ("Download it to open in PowerPoint"); it's still saved as it is.
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { constants as zlibConstants, inflateRawSync } from 'node:zlib'
import type { FileHandle } from 'node:fs/promises'
import { PREVIEW_PAGES_MAX } from '../../../shared/protocol/index.ts'
import { chunksOf } from './safe-dir.ts'

export const SOFFICE = '/opt/libreoffice26.8/program/soffice'
export const BWRAP = '/usr/bin/bwrap'
export const PRLIMIT = '/usr/bin/prlimit'
/** A conversion past this is killed (the 60-slide spike deck took about 7 s). */
export const CONVERT_TIMEOUT_MS = 60_000
/** soffice's address space (the 60-slide spike deck peaked near 440 MB of RSS; 512 MiB of address space crashes it). */
export const CONVERT_MEMORY_BYTES = 1024 * 1024 * 1024
/** Decks previewed per run: past it a deck is saved with no preview, so a run's end isn't held up by many conversions. */
export const PREVIEWS_PER_RUN = 5
/** The most a deck may unzip to (its central directory's word, checked before LibreOffice reads a byte of it). */
export const UNZIPPED_MAX_BYTES = 256 * 1024 * 1024
/** Entries in a deck's zip. */
export const ZIP_ENTRIES_MAX = 10_000
/** One relationships part, unzipped: python-pptx writes a few KB. */
const RELS_MAX_BYTES = 1024 * 1024
/** The sandbox's `/tmp` beyond the PDF itself: LibreOffice's fresh profile (a few MB) and its scratch files. */
export const CONVERT_SCRATCH_BYTES = 64 * 1024 * 1024

/** LibreOffice's PDF export: pictures at 150 dpi and JPEG quality 80, no hidden slides, no notes pages. */
const PDF_FILTER = 'pdf:impress_pdf_Export:' + JSON.stringify({
  ReduceImageResolution: { type: 'boolean', value: 'true' },
  MaxImageResolution: { type: 'long', value: '150' },
  Quality: { type: 'long', value: '80' },
  ExportHiddenSlides: { type: 'boolean', value: 'false' },
  ExportNotesPages: { type: 'boolean', value: 'false' },
})

export type PreviewResult = { kind: 'pdf'; pdf: Uint8Array; pages: number } | { kind: 'none'; reason: string }
/** Makes the preview of the deck open at `fh` (`bytes` long, hashing to `sha256`); a PDF over `maxBytes` is none. */
export type Preview = (fh: FileHandle, bytes: number, sha256: string, maxBytes: number, signal?: AbortSignal) => Promise<PreviewResult>

/**
 * Why a deck isn't converted, or null when it passes: read from its central directory and its parts' own bytes, never
 * trusting a local header's sizes. `read(offset, length)` reads the file.
 */
export async function preflight(size: number, read: (offset: number, length: number) => Promise<Uint8Array>): Promise<string | null> {
  // The end-of-central-directory record: in the last 22 bytes plus a comment of up to 64 KiB.
  const tailLength = Math.min(size, 22 + 0xffff)
  const tail = Buffer.from(await read(size - tailLength, tailLength))
  let eocd = -1
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) return 'not a zip'
  const entries = tail.readUInt16LE(eocd + 10)
  const cdSize = tail.readUInt32LE(eocd + 12)
  const cdOffset = tail.readUInt32LE(eocd + 16)
  if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return 'zip64'
  if (tail.readUInt16LE(eocd + 4) !== 0 || tail.readUInt16LE(eocd + 6) !== 0 || tail.readUInt16LE(eocd + 8) !== entries) return 'split zip'
  if (entries > ZIP_ENTRIES_MAX) return 'too many entries'
  if (cdOffset + cdSize > size - tailLength + eocd) return 'bad central directory'
  const cd = Buffer.from(await read(cdOffset, cdSize))
  let at = 0
  let unzipped = 0
  const parts: Part[] = []
  for (let n = 0; n < entries; n++) {
    if (at + 46 > cd.length || cd.readUInt32LE(at) !== 0x02014b50) return 'bad central directory'
    const flags = cd.readUInt16LE(at + 8)
    const method = cd.readUInt16LE(at + 10)
    const compressed = cd.readUInt32LE(at + 20)
    const length = cd.readUInt32LE(at + 24)
    const nameLength = cd.readUInt16LE(at + 28)
    const extraLength = cd.readUInt16LE(at + 30)
    const commentLength = cd.readUInt16LE(at + 32)
    const local = cd.readUInt32LE(at + 42)
    if (at + 46 + nameLength > cd.length) return 'bad central directory'
    const name = cd.subarray(at + 46, at + 46 + nameLength).toString('latin1')
    at += 46 + nameLength + extraLength + commentLength
    // A folder's own entry, as some zip tools write one: a name ending in `/` and no data. Its name is checked, then it's skipped.
    const folder = name.endsWith('/') && length === 0 && compressed === 0
    if (!plainName(folder ? name.slice(0, -1) : name)) return 'part name'
    if (compressed === 0xffffffff || length === 0xffffffff || local === 0xffffffff) return 'zip64'
    if (flags & 0x1) return 'encrypted'
    if (method !== 0 && method !== 8) return 'compression'
    // A stored part's data is its unzipped bytes: two sizes that differ say one of them lies.
    if (method === 0 && compressed !== length) return 'part size'
    unzipped += length
    if (unzipped > UNZIPPED_MAX_BYTES) return 'too big unzipped'
    if (folder) continue
    const lower = name.toLowerCase()
    if (lower.startsWith('ppt/embeddings/')) return 'embedded object'
    if (lower.startsWith('ppt/activex/')) return 'activex'
    if (lower.endsWith('vbaproject.bin')) return 'macros' // python-pptx's own printer settings are a .bin too: those stay
    parts.push({ name: lower, method, compressed, length, local })
  }
  for (const part of parts) {
    const header = Buffer.from(await read(part.local, 30))
    if (header.readUInt32LE(0) !== 0x04034b50) return 'bad local header'
    const start = part.local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28)
    if (start + part.compressed > cdOffset) return 'bad local header'
    let why: string | null
    if (part.name.endsWith('.rels') || part.name.endsWith('.xml') || part.name.endsWith('.vml')) {
      why = await textRefusal(part, start, read)
    } else {
      // Any other part is read as XML too when its first bytes could open an XML document (a slide can be named anything).
      const head = await readHead(part, start, read)
      const kind = typeof head === 'string' || isOle(head) ? null : headKind(head)
      why = typeof head === 'string' ? head : isOle(head) ? 'ole compound file' : kind === 'wide' ? 'part encoding' : kind === 'text' ? await textRefusal(part, start, read, true) : null
    }
    if (why !== null) return why
  }
  return null
}

interface Part { name: string; method: number; compressed: number; length: number; local: number }

/** An OLE compound file's first bytes: an embedded object or ActiveX binary, whatever its part is named or typed. */
const OLE_SIGNATURE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
/** Compressed bytes read for a binary part's first bytes: a deflate stream's block header is far smaller. */
const HEAD_READ_BYTES = 4096
/** The most deflate can expand (zlib's technical notes: 1032 to 1), so the head's inflate never hits its output cap. */
const DEFLATE_MAX_RATIO = 1032
/** One XML part, unzipped: python-pptx writes slides of a few KB. */
const XML_MAX_BYTES = 16 * 1024 * 1024
/**
 * Elements LibreOffice loads an object from, by local name in any case: an OLE object (`oleObj`, by its `r:id` whatever
 * that relationship's type says, or by its own `link`), VML's `OLEObject`, an ActiveX control (`control`).
 */
const OBJECT_NAMES = new Map([['oleobj', 'embedded object'], ['oleobject', 'embedded object'], ['control', 'activex']])
/**
 * Where a tag's name ends: XML's four white-space characters, `/`, `>` and `<`, and, failing closed on what isn't XML,
 * form feed, vertical tab, `=` and quotes (no name holds any of them).
 */
const NAME_END = new Set([0x20, 0x09, 0x0d, 0x0a, 0x2f, 0x3e, 0x3c, 0x0c, 0x0b, 0x3d, 0x22, 0x27])

const isOle = (head: Uint8Array) => head.length >= OLE_SIGNATURE.length && OLE_SIGNATURE.equals(head.subarray(0, OLE_SIGNATURE.length))

/**
 * A part's first bytes (up to 8, all of a shorter part), or why they can't be read: a stream that gives fewer than the
 * part claims, or more than a part claiming under 8 bytes holds, is refused.
 */
async function readHead(part: Part, start: number, read: (offset: number, length: number) => Promise<Uint8Array>): Promise<Uint8Array | string> {
  const want = Math.min(part.length, OLE_SIGNATURE.length)
  if (part.method === 0) return read(start, want) // stored: `compressed === length` was checked
  const raw = await read(start, Math.min(part.compressed, HEAD_READ_BYTES))
  let head: Buffer
  try {
    // A stream cut short is read as far as it goes (SYNC_FLUSH); the output cap is past anything these bytes can inflate to.
    head = inflateRawSync(raw, { finishFlush: zlibConstants.Z_SYNC_FLUSH, maxOutputLength: DEFLATE_MAX_RATIO * raw.length + 1024 })
  } catch {
    return 'part unreadable'
  }
  if (head.length < want) return 'part unreadable'
  if (part.length < OLE_SIGNATURE.length && head.length > part.length) return 'part size'
  return head.subarray(0, want)
}

/**
 * How libxml2 and LibreOffice's encoding converter would read a part from its first bytes: `wide` for a byte-order mark
 * of UTF-16, `<` in UTF-16 or UCS-4 with no mark (a `<` then NUL included), or EBCDIC's `<?xm`; `text` for 8-bit XML
 * (`<`, white space or the UTF-8 mark first); null for anything else, which is no XML to either, whatever follows.
 */
function headKind(h: Uint8Array): 'wide' | 'text' | null {
  const at = (i: number) => h[i] ?? -1
  if ((at(0) === 0xfe && at(1) === 0xff) || (at(0) === 0xff && at(1) === 0xfe)) return 'wide'
  if (at(0) === 0x00 && (at(1) === 0x3c || at(2) === 0x3c || at(3) === 0x3c || (at(1) === 0x00 && at(2) === 0xfe))) return 'wide'
  if ((at(0) === 0x3c && at(1) === 0x00) || (at(0) === 0x4c && at(1) === 0x6f && at(2) === 0xa7 && at(3) === 0x94)) return 'wide'
  if ([0x3c, 0x20, 0x09, 0x0a, 0x0d].includes(at(0)) || (at(0) === 0xef && at(1) === 0xbb && at(2) === 0xbf)) return 'text'
  return null
}

/** Encodings named in a declaration: UTF-8 in a .rels, .xml or .vml part; also 8-bit ones ASCII maps to itself in. */
const UTF8_NAMES = new Set(['utf-8', 'utf8'])
const EIGHT_BIT_NAMES = new Set([...UTF8_NAMES, 'us-ascii', 'iso-8859-1', 'windows-1252'])
/** An encoding named in a declaration's own form (XML's white space only; no charset name is longer). */
const ENCODING_VALUE = /encoding[ \t\r\n]*=[ \t\r\n]*(["'])([^"']{0,64})\1/iy
/** An entity a DOCTYPE may declare in an 8-bit part (SVG namespace names): internal, general, its value plain text. */
const PLAIN_ENTITY = /<!ENTITY\s+[A-Za-z_][\w.:-]*\s+(?:"[^"<&%]*"|'[^'<&%]*')\s*>/y

/**
 * Whether a part names an encoding outside `allowed`, to either reader. LibreOffice's converter, when a part opens with
 * `<?xm`, takes the first ` encoding` on its first line wherever it sits (a comment, an attribute value) and the quoted
 * value after it: that one must be a declaration's own `encoding="…"` naming one of `allowed`. libxml2 reads an XML
 * declaration that opens the part, which may run past that line: every `encoding` in it must be one too. Past those,
 * the word means nothing to either (a slide's text may say it). Failing closed, any byte-order marks and white space
 * before the part's first `<` are read past (no reader was shown to ignore a declaration after them).
 */
function encodingRefusal(text: string, allowed: Set<string>): boolean {
  const body = text.replace(/^(?:\ufeff|\u00ef\u00bb\u00bf|[ \t\r\n])+/, '')
  const named = (at: number) => {
    ENCODING_VALUE.lastIndex = at
    const value = ENCODING_VALUE.exec(body)?.[2]
    return value !== undefined && allowed.has(value.toLowerCase())
  }
  if (body.startsWith('<?xm')) {
    const lf = body.indexOf('\n')
    const first = body.slice(0, lf < 0 ? body.length : lf).indexOf(' encoding')
    if (first >= 0 && !named(first + 1)) return true
  }
  if (body.startsWith('<?xml')) {
    const end = body.indexOf('?>')
    for (const m of body.slice(0, end < 0 ? body.length : end).matchAll(/encoding/gi)) if (!named(m.index)) return true
  }
  return false
}

/** Why a part holds an element LibreOffice loads an object from, under any prefix or none; read once, start to end. */
function objectRefusal(text: string): string | null {
  for (let i = text.indexOf('<'); i >= 0;) {
    let j = i + 1
    while (j < text.length && !NAME_END.has(text.charCodeAt(j))) j++
    if (j - i > 6) { // the shortest of the names is 6 characters
      const name = text.slice(i + 1, j)
      const why = OBJECT_NAMES.get(name.slice(name.lastIndexOf(':') + 1).toLowerCase())
      if (why !== undefined) return why
    }
    i = text.indexOf('<', j)
  }
  return null
}

/**
 * A text part read whole. A relationships, XML or VML part: strict UTF-8 naming no other encoding, no DOCTYPE or entity,
 * no OLE object or ActiveX element; a relationships part also in the one shape python-pptx writes (`relationshipsRefusal`).
 * An `eightBit` part (any other name, opening like 8-bit XML) is read as bytes: an 8-bit encoding, plain entities only,
 * no object element.
 */
async function textRefusal(part: Part, start: number, read: (offset: number, length: number) => Promise<Uint8Array>, eightBit = false): Promise<string | null> {
  const rels = part.name.endsWith('.rels')
  const max = rels ? RELS_MAX_BYTES : XML_MAX_BYTES
  if (part.length > max || part.compressed > max) return rels ? 'relationships too big' : 'part too big'
  const raw = await read(start, part.compressed)
  let body: Buffer
  try {
    body = part.method === 0 ? Buffer.from(raw) : inflateRawSync(raw, { maxOutputLength: max })
  } catch {
    return rels ? 'relationships unreadable' : 'part unreadable'
  }
  if (body.length !== part.length) return rels ? 'relationships size' : 'part size'
  if (isOle(body)) return 'ole compound file'
  if (eightBit) {
    // A NUL or a byte UTF-8 can't take ends the parse there; every byte past it is still checked.
    const bytes = body.toString('latin1')
    if (encodingRefusal(bytes, EIGHT_BIT_NAMES)) return 'part encoding'
    for (const m of bytes.matchAll(/<!ENTITY/gi)) {
      PLAIN_ENTITY.lastIndex = m.index
      if (!PLAIN_ENTITY.test(bytes)) return 'part shape'
    }
    return objectRefusal(bytes)
  }
  // UTF-16 with no byte-order mark is valid UTF-8 to a decoder, and libxml2 reads it as UTF-16 from its first bytes
  // (relationshipsRefusal refuses a NUL in a relationships part).
  if (!rels && body.includes(0)) return 'part encoding'
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(body)
  } catch {
    return rels ? 'relationships unreadable' : 'part encoding'
  }
  // Another encoding is refused (an element name could hide in it), and so is an entity (it could expand to one).
  if (encodingRefusal(text, UTF8_NAMES)) return rels ? 'relationships encoding' : 'part encoding'
  if (rels) return relationshipsRefusal(text)
  if (/<!(?:DOCTYPE|ENTITY)/i.test(text)) return 'part shape'
  return objectRefusal(text)
}

/**
 * A part name as python-pptx writes it: printable ASCII, no backslash or percent escape, and no empty, `.` or `..`
 * segment (so no leading `/` or `./`, and no `//`). Anything else could name the same part as a checked one another way.
 */
function plainName(name: string): boolean {
  if (!/^[\x21-\x7e]+$/.test(name) || /[\\%]/.test(name)) return false
  return name.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..')
}

const HYPERLINK = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink'
/**
 * Relationship types (the last segment of `Type`, any namespace, any case) that load a part LibreOffice would hand to
 * another parser or fetch: embedded and linked objects, ActiveX, macros, frames and templates. Refused wherever the part sits.
 */
const REFUSED_TYPES = new Set(['oleobject', 'package', 'control', 'activexcontrol', 'activexcontrolbinary', 'vbaproject', 'vbaprojectsignature', 'attachedtemplate', 'frame', 'subdocument', 'externallinkpath'])

// The relationships part's grammar, read with sticky regexes from start to end: anything they don't match is refused.
const NAME = String.raw`[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?`
/** An attribute: a quoted value holds no `<` (XML forbids it) and may hold `>`; references are decoded below. */
const ATTR = String.raw`\s+(${NAME})\s*=\s*(?:"([^"<]*)"|'([^'<]*)')`
const XML_DECL = new RegExp(String.raw`<\?xml((?:${ATTR})*)\s*\?>`, 'y')
const OPEN = new RegExp(String.raw`<(?:[A-Za-z_][\w.-]*:)?Relationships((?:${ATTR})*)\s*(/?)>`, 'y')
const REL = new RegExp(String.raw`<(?:[A-Za-z_][\w.-]*:)?Relationship((?:${ATTR})*)\s*(?:/>|>\s*</(?:[A-Za-z_][\w.-]*:)?Relationship\s*>)`, 'y')
const CLOSE = /<\/(?:[A-Za-z_][\w.-]*:)?Relationships\s*>/y
const SPACE = /\s*/y

/** The attributes of a matched tag, references decoded; null for a name given twice or a reference XML wouldn't take. */
function attributes(text: string): Map<string, string> | null {
  const out = new Map<string, string>()
  for (const a of text.matchAll(new RegExp(ATTR, 'g'))) {
    const value = decodeRefs(a[2] ?? a[3] ?? '')
    if (value === null || out.has(a[1]!)) return null
    out.set(a[1]!, value)
  }
  return out
}

/** XML's five named references and character references, decoded; null for any other `&`. */
function decodeRefs(v: string): string | null {
  let bad = false
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
  const out = v.replace(/&([^;]*);?/g, (all, ref: string) => {
    if (!all.endsWith(';')) { bad = true; return '' }
    if (ref in named) return named[ref]!
    const code = /^#x([0-9a-f]{1,6})$/i.exec(ref)?.[1] ?? null
    const n = code !== null ? Number.parseInt(code, 16) : /^#(\d{1,7})$/.exec(ref) ? Number(ref.slice(1)) : NaN
    if (!Number.isInteger(n) || n > 0x10ffff) { bad = true; return '' }
    return String.fromCodePoint(n)
  })
  return bad ? null : out
}

/**
 * Why a relationships part is refused, or null. It must be the one shape python-pptx writes: an optional UTF-8 XML
 * declaration, then `<Relationships>` holding only `<Relationship>` elements and white space (no comment, DOCTYPE,
 * processing instruction, text or other element). Each relationship: no refused type (`REFUSED_TYPES`); a target inside
 * the package (no scheme, backslash or `//`) unless it's `TargetMode="External"` on a hyperlink to http(s) or mailto.
 */
export function relationshipsRefusal(xml: string): string | null {
  // Strict UTF-8 was decoded by the caller; a NUL or another control character means some other encoding (UTF-16).
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(xml)) return 'relationships encoding'
  let at = xml.startsWith('\ufeff') ? 1 : 0
  const take = (re: RegExp): RegExpExecArray | null => {
    re.lastIndex = at
    const m = re.exec(xml)
    if (m) at = re.lastIndex
    return m
  }
  const decl = take(XML_DECL)
  if (decl) {
    const enc = attributes(decl[1] ?? '')?.get('encoding')
    if (enc !== undefined && !/^utf-?8$/i.test(enc)) return 'relationships encoding'
  }
  take(SPACE)
  const open = take(OPEN)
  if (!open || attributes(open[1] ?? '') === null) return 'relationships shape'
  if (open[open.length - 1] !== '/') {
    for (;;) {
      take(SPACE)
      const rel = take(REL)
      if (!rel) break
      const attrs = attributes(rel[1] ?? '')
      if (attrs === null) return 'relationships shape'
      const why = relationshipRefusal(attrs)
      if (why !== null) return why
    }
    if (!take(CLOSE)) return 'relationships shape'
  }
  take(SPACE)
  return at === xml.length ? null : 'relationships shape'
}

function relationshipRefusal(attrs: Map<string, string>): string | null {
  const type = attrs.get('Type') ?? ''
  const target = attrs.get('Target') ?? ''
  const mode = attrs.get('TargetMode') ?? 'Internal'
  if (REFUSED_TYPES.has(type.slice(type.lastIndexOf('/') + 1).toLowerCase())) return 'embedded object'
  if (mode === 'External') return type === HYPERLINK && /^(https?:\/\/|mailto:)/i.test(target) ? null : 'external link'
  if (mode !== 'Internal') return 'external link'
  return /[:\\]|\/\//.test(target) ? 'external link' : null
}

/** The pages of a PDF LibreOffice wrote: the largest `/Count` of a `/Type /Pages` node, else its `/Type /Page` objects. */
export function pdfPages(pdf: Uint8Array): number {
  const text = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength).toString('latin1')
  let most = 0
  for (const m of text.matchAll(/<<((?:(?!<<|>>)[\s\S])*?\/Type\s*\/Pages\b(?:(?!<<|>>)[\s\S])*?)>>/g)) {
    const count = /\/Count\s+(\d+)/.exec(m[1] ?? '')
    if (count) most = Math.max(most, Number(count[1]))
  }
  if (most === 0) most = (text.match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length
  return most
}

/** Read only into the sandbox, where the image has them: the programs and libraries soffice and the shell load, and fonts. */
const SYSTEM_BINDS = ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc/fonts', '/etc/ld.so.cache', '/var/cache/fontconfig', '/opt/libreoffice26.8']
/** Where the deck's folder is in the sandbox. */
const IN = '/in'

/**
 * The bubblewrap command line that converts `dir/deck.pptx` and writes the PDF, at most `maxBytes`, to its stdout. The
 * root is a fresh tmpfs holding only `SYSTEM_BINDS` and the deck's folder, read only (`--ro-bind-try`: a path the image
 * doesn't have, such as a merged `/lib64`, is skipped). soffice runs under `prlimit` (address space and file size) and
 * writes to `/tmp`, a tmpfs sized for the PDF plus `CONVERT_SCRATCH_BYTES`; its own output goes nowhere, and only the
 * PDF reaches the pipe.
 */
export function convertArgs(dir: string, maxBytes: number): string[] {
  return [
    '--unshare-net', '--unshare-pid', '--unshare-ipc', '--die-with-parent', '--new-session', '--cap-drop', 'ALL',
    ...SYSTEM_BINDS.flatMap((p) => ['--ro-bind-try', p, p]),
    '--ro-bind', dir, IN, '--dev', '/dev', '--proc', '/proc',
    '--size', String(maxBytes + CONVERT_SCRATCH_BYTES), '--tmpfs', '/tmp', '--chdir', '/tmp',
    '--setenv', 'HOME', '/tmp', '--setenv', 'PATH', '/usr/bin:/bin',
    '--', '/bin/sh', '-c', '"$@" >/dev/null 2>&1 || exit 1; exec cat /tmp/out/deck.pdf', 'sh',
    PRLIMIT, `--as=${CONVERT_MEMORY_BYTES}`, `--fsize=${maxBytes}`, '--',
    SOFFICE, '--headless', '--norestore', '--nologo', '--nodefault', '--nolockcheck',
    '-env:UserInstallation=file:///tmp/profile', '--convert-to', PDF_FILTER, '--outdir', '/tmp/out', `${IN}/deck.pptx`,
  ]
}

/** What a conversion gave: its exit, and its stdout (null when it went past the cap, or never started). */
export type ConvertExit = { code: number | null; signal: NodeJS.Signals | null; out: Uint8Array | null; over?: boolean }

/**
 * The session's preview maker: at most `PREVIEWS_PER_RUN` decks per run (one call per run), each converted as the
 * module's header says. Never throws for a deck's sake; a cut (`signal`) is none, and the caller sees the signal.
 */
export function createPreview(deps: {
  log: (entry: Record<string, unknown>) => void
  spawnConvert?: (args: string[], maxBytes: number, signal?: AbortSignal) => Promise<ConvertExit>
  /** Where the private copy goes: the session's HOME, which the agent's Bash can't write (never the shared or Bash's temp). */
  tmp: string
}): Preview {
  const run = deps.spawnConvert ?? spawnConvert
  let made = 0
  return async (fh, bytes, sha256, maxBytes, signal) => {
    if (made >= PREVIEWS_PER_RUN) return { kind: 'none', reason: 'previews per run' }
    made++
    const started = Date.now()
    const dir = await mkdtemp(join(deps.tmp, '.deck-preview-'))
    try {
      // A private copy of the bytes that were saved: a deck that changed since doesn't match the hash and has no preview.
      const deck = join(dir, 'deck.pptx')
      const copy = await open(deck, 'wx', 0o600)
      const hash = createHash('sha256')
      try {
        let at = 0
        for await (const piece of chunksOf(fh, bytes)) {
          if (signal?.aborted) return { kind: 'none', reason: 'cut' }
          hash.update(piece)
          // A write may take less than it's given: go on from where it stopped, and never loop on one that takes nothing.
          for (let done = 0; done < piece.length;) {
            const { bytesWritten } = await copy.write(piece, done, piece.length - done, at + done)
            if (bytesWritten <= 0) throw new Error('wrote nothing')
            done += bytesWritten
          }
          at += piece.length
        }
      } finally {
        await copy.close()
      }
      if (hash.digest('hex') !== sha256) return { kind: 'none', reason: 'changed' }
      const own = await open(deck, 'r')
      let refused: string | null
      try {
        refused = await preflight(bytes, async (offset, length) => {
          const buf = Buffer.alloc(length)
          const { bytesRead } = await own.read(buf, 0, length, offset)
          if (bytesRead !== length) throw new Error('short read')
          return buf
        })
      } catch {
        refused = 'unreadable'
      } finally {
        await own.close()
      }
      if (refused !== null) {
        deps.log({ type: 'deck_preview_refused', reason: refused })
        return { kind: 'none', reason: refused }
      }
      const exit = await run(convertArgs(dir, maxBytes), maxBytes, signal)
      if (signal?.aborted) return { kind: 'none', reason: 'cut' }
      if (exit.over) return { kind: 'none', reason: 'too big' }
      if (exit.code !== 0 || exit.out === null || exit.out.length === 0) {
        deps.log({ type: 'deck_preview_failed', code: exit.code, signal: exit.signal, ms: Date.now() - started })
        return { kind: 'none', reason: 'convert' }
      }
      const pdf = exit.out
      const pages = pdfPages(pdf)
      if (pages < 1 || pages > PREVIEW_PAGES_MAX || Buffer.from(pdf.subarray(0, 5)).toString('latin1') !== '%PDF-') return { kind: 'none', reason: 'not a pdf' }
      deps.log({ type: 'deck_preview_made', ms: Date.now() - started, bytes: pdf.length, pages })
      return { kind: 'pdf', pdf, pages }
    } catch (e) {
      deps.log({ type: 'deck_preview_failed', error: e instanceof Error ? e.name : 'unknown' })
      return { kind: 'none', reason: 'error' }
    } finally {
      await rm(dir, { recursive: true, force: true }).catch((e: unknown) => deps.log({ type: 'deck_preview_cleanup_failed', error: e instanceof Error ? e.name : 'unknown' }))
    }
  }
}

/**
 * Runs bubblewrap with no stdin and no stderr, reading its stdout (the PDF) no further than `maxBytes`: past it, or past
 * the timeout or on `signal`, it's killed (soffice with it, `--die-with-parent`).
 */
function spawnConvert(args: string[], maxBytes: number, signal?: AbortSignal): Promise<ConvertExit> {
  return new Promise((resolve) => {
    let ended = false
    const end = (r: ConvertExit) => { if (!ended) { ended = true; resolve(r) } }
    const child = spawn(BWRAP, args, { stdio: ['ignore', 'pipe', 'ignore'], timeout: CONVERT_TIMEOUT_MS, killSignal: 'SIGKILL', env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, ...(signal ? { signal } : {}) })
    const chunks: Buffer[] = []
    let got = 0
    let over = false
    child.stdout.on('data', (c: Buffer) => {
      if (over) return
      got += c.length
      if (got > maxBytes) {
        over = true
        chunks.length = 0
        child.kill('SIGKILL')
        return
      }
      chunks.push(c)
    })
    child.on('error', () => end({ code: null, signal: null, out: null })) // an abort or a missing binary
    child.on('close', (code, sig) => end(over ? { code, signal: sig, out: null, over } : { code, signal: sig, out: new Uint8Array(Buffer.concat(chunks)) }))
  })
}
