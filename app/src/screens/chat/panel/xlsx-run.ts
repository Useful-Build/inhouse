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
  /** The sizes in its central directory record. */
  compressed: number
  unzipped: number
  /** Written with a data descriptor (flag bit 3): its local header holds no sizes. */
  descriptor: boolean
  /** The parser could size a buffer from this entry other than by the directory's size: see `readEntries`. */
  unsafe: boolean
}

/** Whether a block of extra fields holds a zip64 record, which the parser reads in place of the 32-bit sizes. */
function hasZip64Field(v: DataView, from: number, length: number): boolean {
  const stop = from + length
  for (let at = from; at + 4 <= stop; at += 4 + v.getUint16(at + 2, true)) {
    if (v.getUint16(at, true) === ZIP64_FIELD) return true
  }
  return false
}

/**
 * A zip's entries as its central directory lists them, each checked against its local header, null when no whole
 * directory (or a local header it points at) is found (not a zip), or 'zip64' when the end record or an entry's offset
 * needs zip64 to read. The parser (SheetJS) sizes each entry's buffer from the local header, so an entry is `unsafe`
 * when that could differ from the directory's size, or the parser could grow its buffer past it: zip64 (a record in either header, or a size that needs one), local sizes that disagree with the
 * directory's (unless the entry has a data descriptor, which `settleDescriptorSizes` answers), or a deflated entry that
 * claims no bytes but holds more than the empty stream (the parser then grows its buffer until the stream ends).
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
    const compressed = v.getUint32(at + 20, true)
    const unzipped = v.getUint32(at + 24, true)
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
    const emptyStream = data + 2 <= start && bytes[data] === 3 && bytes[data + 1] === 0
    const unsafe =
      compressed === 0xffffffff || unzipped === 0xffffffff ||
      hasZip64Field(v, at + ENTRY_BYTES + nameLength, extraLength) ||
      hasZip64Field(v, localExtra, localExtraLength) ||
      (!descriptor && (v.getUint32(local + 18, true) !== compressed || v.getUint32(local + 22, true) !== unzipped)) ||
      (deflated && unzipped === 0 && !emptyStream)
    entries.push({ local, compressed, unzipped, descriptor, unsafe })
    at = next
  }
  return entries
}

/**
 * What a zip's entries say they unzip to, added up from its central directory, or null when no whole directory is found
 * (not a zip). A zip the parser could size differently (zip64, local headers that disagree with the directory, a stream
 * longer than the directory says: see `readEntries`), or whose directory needs zip64 to read, counts as too large:
 * Infinity.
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
 * that size. An entry without a descriptor is left alone: `unzippedBytes` has already checked its local sizes.
 */
export function settleDescriptorSizes(bytes: Uint8Array): void {
  const entries = readEntries(bytes)
  if (entries === null || entries === 'zip64') return
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (const e of entries) {
    if (!e.descriptor) continue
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
