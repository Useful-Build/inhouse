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
const END_BYTES = 22
const ENTRY_BYTES = 46

/**
 * What a zip's entries say they unzip to, added up from its central directory, or null when no whole directory is found
 * (not a zip). A zip64 size or count can't be read here, so it counts as too large: Infinity.
 */
export function unzippedBytes(bytes: Uint8Array): number | null {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = -1
  // The end record is the last 22 bytes plus a comment of up to 65,535.
  for (let at = bytes.length - END_BYTES; at >= Math.max(0, bytes.length - END_BYTES - 0xffff); at--) {
    if (v.getUint32(at, true) === END) { end = at; break }
  }
  if (end < 0) return null
  const count = v.getUint16(end + 10, true)
  const size = v.getUint32(end + 12, true)
  const start = v.getUint32(end + 16, true)
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) return Number.POSITIVE_INFINITY
  if (start + size > end) return null
  let total = 0
  let at = start
  for (let i = 0; i < count; i++) {
    if (at + ENTRY_BYTES > start + size || v.getUint32(at, true) !== ENTRY) return null
    const unzipped = v.getUint32(at + 24, true)
    if (unzipped === 0xffffffff) return Number.POSITIVE_INFINITY
    total += unzipped
    at += ENTRY_BYTES + v.getUint16(at + 28, true) + v.getUint16(at + 30, true) + v.getUint16(at + 32, true)
  }
  return total
}

/**
 * A workbook's sheets, read by a worker from `start`, or 'too-large' when the file or what it unzips to is past the
 * panel's caps. It fails when the file isn't a zip, the reader fails, or the reader runs past the deadline; the reader
 * is ended either way.
 */
export async function readWorkbookBlob(blob: Blob, start: () => WorkerLike, signal: AbortSignal): Promise<WorkbookSheet[] | 'too-large'> {
  if (blob.size > WORKBOOK_BYTES_READ) return 'too-large'
  const data = await blob.arrayBuffer()
  const unzipped = unzippedBytes(new Uint8Array(data))
  if (unzipped === null) throw new Error('This file is not a zipped workbook')
  if (unzipped > WORKBOOK_UNZIPPED_READ) return 'too-large'
  const worker = start()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<WorkbookSheet[]>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      timer = setTimeout(() => reject(new Error(`The workbook reader ran past ${WORKBOOK_DEADLINE_MS / 1000} s`)), WORKBOOK_DEADLINE_MS)
      worker.onerror = e => reject(new Error(`The workbook reader stopped: ${e.message}`))
      worker.onmessage = e => (e.data.ok ? resolve(e.data.sheets) : reject(new Error(e.data.error)))
      worker.postMessage({ data, keep: SHEET_ROWS_SHOWN, columns: SHEET_COLUMNS_SHOWN }, [data])
    })
  } finally {
    clearTimeout(timer)
    worker.terminate()
  }
}
