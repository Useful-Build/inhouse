// Reading a workbook around the worker. Ways it can fail, written first: a small zip that inflates to gigabytes reaches
// the parser; a zip that hides its sizes (zip64) gets past the check; a worker that never answers keeps the panel
// loading forever, or isn't ended; a file that isn't a zip at all is called too large instead of not loading.
import { fc, test } from '@fast-check/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { utils, write } from 'xlsx'
import { WORKBOOK_BYTES_READ, WORKBOOK_DEADLINE_MS, WORKBOOK_UNZIPPED_READ, readWorkbookBlob, unzippedBytes } from './xlsx-run'
import type { WorkerLike } from './xlsx-run'
import type { XlsxRequest } from './xlsx.worker'

/** A zip's central directory and end record only, its entries claiming these unzipped sizes (enough for the size read). */
function zipClaiming(sizes: number[]): Uint8Array<ArrayBuffer> {
  const name = new TextEncoder().encode('xl/a.xml')
  const entries = sizes.map(size => {
    const e = new Uint8Array(46 + name.length)
    const v = new DataView(e.buffer)
    v.setUint32(0, 0x02014b50, true)
    v.setUint32(24, size, true)
    v.setUint16(28, name.length, true)
    e.set(name, 46)
    return e
  })
  const dir = entries.reduce((n, e) => n + e.length, 0)
  const out = new Uint8Array(dir + 22)
  let at = 0
  for (const e of entries) { out.set(e, at); at += e.length }
  const end = new DataView(out.buffer, dir)
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, sizes.length, true)
  end.setUint16(10, sizes.length, true)
  end.setUint32(12, dir, true)
  end.setUint32(16, 0, true)
  return out
}

const realBook = (): Uint8Array<ArrayBuffer> => {
  const wb = utils.book_new()
  utils.book_append_sheet(wb, utils.aoa_to_sheet([['Item', 'Units'], ['Pens', 3]]), 'Data')
  return new Uint8Array(write(wb, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer)
}

/** A worker that answers only when told to, and says whether it was ended. */
function fakeWorker(answer?: (w: WorkerLike) => void): WorkerLike & { ended: boolean; asked: boolean } {
  const w = {
    ended: false,
    asked: false,
    onmessage: null as WorkerLike['onmessage'],
    onerror: null as WorkerLike['onerror'],
    postMessage() { w.asked = true; answer?.(w) },
    terminate() { w.ended = true },
  }
  return w
}

afterEach(() => { vi.useRealTimers() })

describe('unzippedBytes', () => {
  it('adds up what each entry says it unzips to', () => {
    expect(unzippedBytes(zipClaiming([10, 20, 30]))).toBe(60)
    expect(unzippedBytes(zipClaiming([0x7fffffff, 0x7fffffff]))).toBe(0xfffffffe)
  })

  it('reads a real workbook as larger than its zipped bytes', () => {
    const data = realBook()
    expect(unzippedBytes(data)).toBeGreaterThan(data.byteLength)
  })

  it('reads a zip64 entry or end record as too large to count', () => {
    expect(unzippedBytes(zipClaiming([0xffffffff]))).toBe(Number.POSITIVE_INFINITY)
    const many = zipClaiming([1])
    new DataView(many.buffer).setUint16(many.length - 22 + 10, 0xffff, true)
    expect(unzippedBytes(many)).toBe(Number.POSITIVE_INFINITY)
  })

  it('finds no zip in text or a cut-off directory', () => {
    expect(unzippedBytes(new TextEncoder().encode('PK\u0003\u0004 not really a zip'))).toBeNull()
    expect(unzippedBytes(zipClaiming([5, 5]).subarray(10))).toBeNull()
  })

  test.prop([fc.uint8Array({ maxLength: 400 })])('never throws on any bytes', bytes => {
    const n = unzippedBytes(bytes)
    expect(n === null || n >= 0).toBe(true)
  })
})

describe('readWorkbookBlob', () => {
  it('sends a workbook past the zipped cap to Download without reading it', async () => {
    const start = vi.fn(() => fakeWorker())
    const big = new Blob([new Uint8Array(WORKBOOK_BYTES_READ + 1)])
    await expect(readWorkbookBlob(big, start, new AbortController().signal)).resolves.toBe('too-large')
    expect(start).not.toHaveBeenCalled()
  })

  it('sends a small zip that would inflate past the unzipped cap to Download without starting the reader', async () => {
    const start = vi.fn(() => fakeWorker())
    const bomb = new Blob([zipClaiming([WORKBOOK_UNZIPPED_READ, 1])])
    await expect(readWorkbookBlob(bomb, start, new AbortController().signal)).resolves.toBe('too-large')
    const zip64 = new Blob([zipClaiming([0xffffffff])])
    await expect(readWorkbookBlob(zip64, start, new AbortController().signal)).resolves.toBe('too-large')
    expect(start).not.toHaveBeenCalled()
  })

  it('fails to load a file that is not a zip, without starting the reader', async () => {
    const start = vi.fn(() => fakeWorker())
    await expect(readWorkbookBlob(new Blob(['name,units\n']), start, new AbortController().signal)).rejects.toThrow(/not a zipped workbook/)
    expect(start).not.toHaveBeenCalled()
  })

  it("passes a workbook under the caps to the reader with the panel's rows and columns, and ends the reader after", async () => {
    let sent: unknown
    const w = fakeWorker(self => {
      queueMicrotask(() => self.onmessage?.({ data: { ok: true, sheets: [] } } as unknown as MessageEvent))
    })
    const post = w.postMessage
    w.postMessage = (msg: XlsxRequest, transfer: Transferable[]) => { sent = msg; post.call(w, msg, transfer) }
    await expect(readWorkbookBlob(new Blob([realBook()]), () => w, new AbortController().signal)).resolves.toEqual([])
    expect(sent).toMatchObject({ keep: 501, columns: 50 })
    expect(w.ended).toBe(true)
  })

  it('gives up on a reader that never answers at the deadline, and ends it', async () => {
    vi.useFakeTimers()
    const w = fakeWorker()
    const read = readWorkbookBlob(new Blob([realBook()]), () => w, new AbortController().signal)
    const failed = expect(read).rejects.toThrow(/ran past/)
    await vi.advanceTimersByTimeAsync(WORKBOOK_DEADLINE_MS - 1)
    expect(w.asked).toBe(true)
    expect(w.ended).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await failed
    expect(w.ended).toBe(true)
  })
})
