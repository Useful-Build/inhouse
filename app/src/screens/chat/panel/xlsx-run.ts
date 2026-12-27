// Reading an Excel workbook for the side panel, around the worker that parses it (xlsx.worker.ts): the size checks that
// send a big file to Download before anything is inflated, and the deadline that ends a reader that runs too long. It
// holds no SheetJS, so the size checks cost nothing to load.
import type { WorkbookSheet } from './xlsx-read'
import type { XlsxReply, XlsxRequest } from './xlsx.worker'
import { SHEET_COLUMNS_SHOWN, SHEET_ROWS_SHOWN } from './limits'

/** The largest workbook the panel reads (8 MiB, zipped): past it, the panel points to Download. */
export const WORKBOOK_BYTES_READ = 8 * 1024 * 1024
/** The most a workbook's parts may add up to once unzipped (64 MiB): past it, the panel points to Download. */
export const WORKBOOK_UNZIPPED_READ = 64 * 1024 * 1024
/** How long the reader may take before the panel gives up on it (10 s). */
export const WORKBOOK_DEADLINE_MS = 10_000

/** The part of a Worker the reader uses. */
export interface WorkerLike {
  onmessage: ((e: MessageEvent<XlsxReply>) => void) | null
  onerror: ((e: ErrorEvent) => void) | null
  postMessage(message: XlsxRequest, transfer: Transferable[]): void
  terminate(): void
}

const END = 0x06054b50
const ENTRY = 0x02014b50
const LOCAL = 0x04034b50
const END_BYTES = 22
const ENTRY_BYTES = 46
const LOCAL_BYTES = 30
const DESCRIPTOR_FLAG = 0x8
const DEFLATED = 8
const ZIP64_FIELD = 0x0001

/** What the parser takes from one entry: the headers' sizes and where they sit. */
interface ZipEntry {
  /** Where its local header starts. */
  local: number
  /** The sizes in its central directory record, from its zip64 extra field when one holds them. */
  compressed: number
  unzipped: number
  /** Written with a data descriptor (flag bit 3): its local header holds no sizes. */
  descriptor: boolean
  /** The parser could size a buffer from this entry other than by the directory's size: see `readEntries`. */
  unsafe: boolean
}

/**
 * The sizes a zip64 extra field holds, as the parser reads them: 8 bytes each, the uncompressed size first, the last
 * zip64 field in the block winning. Null when the block holds no zip64 field; bytes past the block count as zero.
 */
function zip64Sizes(v: DataView, from: number, length: number): { usz: number; csz: number } | null {
  let sizes: { usz: number; csz: number } | null = null
  for (let at = 0; at + 4 <= length; at += 4 + v.getUint16(from + at + 2, true)) {
    if (v.getUint16(from + at, true) !== ZIP64_FIELD) continue
    const word = (offset: number): number => {
      let n = 0
      for (let i = 0; i < 4; i++) {
        const byte = offset + i < length ? v.getUint8(from + offset + i) : 0
        n = (n | (byte << (8 * i))) >>> 0
      }
      return n
    }
    sizes = { usz: word(at + 8) * 2 ** 32 + word(at + 4), csz: word(at + 16) * 2 ** 32 + word(at + 12) }
  }
  return sizes
}

/**
 * A zip's entries as its central directory lists them, each checked against its local header, null when no whole
 * directory (or a local header it points at) is found (not a zip), or 'zip64' when the end record or an entry's offset
 * needs zip64 to read. A zip64 extra field's sizes are read as the parser reads them: they must equal the directory's,
 * or hold them where a 32-bit size is the sentinel. The parser (SheetJS) sizes each entry's buffer from the local
 * header, so an entry is `unsafe` when that could differ from the directory's size, or the parser could grow its buffer
 * past it: zip64 sizes that disagree with the directory, local sizes that disagree (unless the entry has a data
 * descriptor, which `settleDescriptorSizes` answers), or a deflated entry that claims no bytes but holds more than an
 * empty stream (the parser then grows its buffer until the stream ends).
 */
function readEntries(bytes: Uint8Array): ZipEntry[] | null | 'zip64' {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = -1
  // The end record is the last 22 bytes plus a comment of up to 65,535. The parser takes the last signature in the file,
  // even one in the comment's last 21 bytes where no whole record fits, so this finds the same one and calls a cut-off
  // record no zip.
  for (let at = bytes.length - 4; at >= Math.max(0, bytes.length - END_BYTES - 0xffff); at--) {
    if (v.getUint32(at, true) === END) { end = at; break }
  }
  if (end < 0 || end + END_BYTES > bytes.length) return null
  const count = v.getUint16(end + 10, true)
  const size = v.getUint32(end + 12, true)
  const start = v.getUint32(end + 16, true)
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) return 'zip64'
  // The parser walks as many entries as the count on this disk; a total that says otherwise hides some from this check.
  if (v.getUint16(end + 8, true) !== count) return null
  if (start + size > end) return null
  const entries: ZipEntry[] = []
  let at = start
  for (let i = 0; i < count; i++) {
    if (at + ENTRY_BYTES > start + size || v.getUint32(at, true) !== ENTRY) return null
    const compressedAt = v.getUint32(at + 20, true)
    const unzippedAt = v.getUint32(at + 24, true)
    const nameLength = v.getUint16(at + 28, true)
    const extraLength = v.getUint16(at + 30, true)
    const next = at + ENTRY_BYTES + nameLength + extraLength + v.getUint16(at + 32, true)
    if (next > start + size) return null
    const local = v.getUint32(at + 42, true)
    if (local === 0xffffffff) return 'zip64'
    if (local + LOCAL_BYTES > start || v.getUint32(local, true) !== LOCAL) return null
    const localExtra = local + LOCAL_BYTES + v.getUint16(local + 26, true)
    const localExtraLength = v.getUint16(local + 28, true)
    const data = localExtra + localExtraLength
    if (data > start) return null
    const descriptor = (v.getUint16(local + 6, true) & DESCRIPTOR_FLAG) !== 0
    const deflated = v.getUint16(local + 8, true) === DEFLATED
    const centralZip = zip64Sizes(v, at + ENTRY_BYTES + nameLength, extraLength)
    // A zip64 value must equal the directory's, unless that field is the sentinel that points at it.
    const resolved = (field: number, zip: number | undefined): number | null =>
      field === 0xffffffff ? (zip || null) : (zip && zip !== field ? null : field)
    const unzipped = resolved(unzippedAt, centralZip?.usz)
    const compressed = resolved(compressedAt, centralZip?.csz)
    let unsafe = unzipped === null || compressed === null ||
      (unzipped !== null && unzipped > 0xffffffff) || (compressed !== null && compressed > 0xffffffff)
    if (!unsafe) {
      // The parser reads the local header's sizes, then a zip64 field in the local header, then one in the central
      // directory, each overriding only when non-zero; a data descriptor's local sizes are written from the directory.
      let actualUsz = descriptor ? unzipped! : v.getUint32(local + 22, true)
      let actualCsz = descriptor ? compressed! : v.getUint32(local + 18, true)
      if (localExtraLength > 0) {
        const localZip = zip64Sizes(v, localExtra, localExtraLength)
        if (localZip?.usz) actualUsz = localZip.usz
        if (localZip?.csz) actualCsz = localZip.csz
        if (centralZip?.usz) actualUsz = centralZip.usz
        if (centralZip?.csz) actualCsz = centralZip.csz
      }
      if (actualUsz !== unzipped || actualCsz !== compressed) unsafe = true
    }
    const emptyStream =
      (data + 2 <= start && bytes[data] === 3 && bytes[data + 1] === 0) ||
      (data + 5 <= start && bytes[data] === 1 && bytes[data + 1] === 0 && bytes[data + 2] === 0 && bytes[data + 3] === 0xff && bytes[data + 4] === 0xff)
    if (!unsafe && deflated && unzipped === 0 && !emptyStream) unsafe = true
    entries.push({ local, compressed: compressed ?? 0, unzipped: unzipped ?? 0, descriptor, unsafe })
    at = next
  }
  return entries
}

/**
 * What a zip's entries say they unzip to, added up from its central directory (a zip64 size where one holds it), or
 * null when no whole directory is found (not a zip). A zip the parser could size differently (zip64 sizes that disagree
 * with the directory, local headers that disagree with it, a stream longer than the directory says: see `readEntries`),
 * or whose directory needs zip64 to read, counts as too large: Infinity.
 */
export function unzippedBytes(bytes: Uint8Array): number | null {
  const entries = readEntries(bytes)
  if (entries === null) return null
  if (entries === 'zip64') return Number.POSITIVE_INFINITY
  let total = 0
  for (const e of entries) {
    if (e.unsafe) return Number.POSITIVE_INFINITY
    total += e.unzipped
  }
  return total
}

/**
 * Writes the directory's sizes into the local header of every entry written with a data descriptor (LibreOffice writes
 * every entry so, with zeros there), in place. The parser sizes its buffer from the local header and, given 0, grows it
 * until the stream ends; given the directory's size, which `unzippedBytes` has already counted, it keeps one buffer of
 * that size. An entry without a descriptor, or one `unzippedBytes` could not size safely, is left alone.
 */
export function settleDescriptorSizes(bytes: Uint8Array): void {
  const entries = readEntries(bytes)
  if (entries === null || entries === 'zip64') return
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (const e of entries) {
    if (!e.descriptor || e.unsafe) continue
    v.setUint32(e.local + 18, e.compressed, true)
    v.setUint32(e.local + 22, e.unzipped, true)
  }
}

/**
 * A workbook's sheets, read by a worker from `start`, or 'too-large' when the file or what it unzips to is past the
 * panel's caps, or its zip headers disagree in a way that would let the parser unzip more than that. It fails when the file isn't a zip, the reader fails, or the reader runs past the deadline; the reader
 * is ended either way.
 */
export async function readWorkbookBlob(blob: Blob, start: () => WorkerLike, signal: AbortSignal,
  /** How much of each sheet to keep: the panel's rows and columns unless asked for less (a gallery card's first rows). */
  shown: { keep: number; columns: number } = { keep: SHEET_ROWS_SHOWN, columns: SHEET_COLUMNS_SHOWN }): Promise<WorkbookSheet[] | 'too-large'> {
  if (blob.size > WORKBOOK_BYTES_READ) return 'too-large'
  const data = await blob.arrayBuffer()
  const zip = new Uint8Array(data)
  const unzipped = unzippedBytes(zip)
  if (unzipped === null) throw new Error('This file is not a zipped workbook')
  if (unzipped > WORKBOOK_UNZIPPED_READ) return 'too-large'
  settleDescriptorSizes(zip)
  const worker = start()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<WorkbookSheet[]>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      timer = setTimeout(() => reject(new Error(`The workbook reader ran past ${WORKBOOK_DEADLINE_MS / 1000} s`)), WORKBOOK_DEADLINE_MS)
      worker.onerror = e => reject(new Error(`The workbook reader stopped: ${e.message}`))
      worker.onmessage = e => (e.data.ok ? resolve(e.data.sheets) : reject(new Error(e.data.error)))
      worker.postMessage({ data, keep: shown.keep, columns: shown.columns }, [data])
    })
  } finally {
    clearTimeout(timer)
    worker.terminate()
  }
}

/** A new workbook reader: SheetJS in its own worker file, loaded only when one starts. */
export const startXlsxReader = (): WorkerLike => new Worker(new URL('./xlsx.worker.ts', import.meta.url), { type: 'module', name: 'xlsx' })
