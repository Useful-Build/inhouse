// Reading a workbook around the worker. Ways it can fail, written first: a small zip that inflates to gigabytes reaches
// the parser; a zip that hides its sizes (zip64), or whose local headers say something other than its central directory
// (the parser sizes its buffers from the local header), gets past the check; a worker that never answers keeps the panel
// loading forever, or isn't ended; a file that isn't a zip at all is called too large instead of not loading.
import { fc, test } from '@fast-check/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { read, utils, write } from 'xlsx'
import { WORKBOOK_BYTES_READ, WORKBOOK_DEADLINE_MS, WORKBOOK_UNZIPPED_READ, readWorkbookBlob, settleDescriptorSizes, unzippedBytes } from './xlsx-run'
import type { WorkerLike } from './xlsx-run'
import type { XlsxRequest } from './xlsx.worker'

/** One entry of a zip built by zipOf: what it unzips to, and any header field set to say something else. */
interface Part {
  name?: string
  data?: Uint8Array
  /** The deflate stream written for the entry (default: an empty one for no data, else one of "a"). */
  stream?: Uint8Array
  /** Header fields that differ from the entry's real ones. */
  central?: { usz?: number; csz?: number; extra?: Uint8Array }
  local?: { usz?: number; csz?: number; extra?: Uint8Array }
  /** Written the way LibreOffice does: flag bit 3, zero sizes in the local header, the sizes in a data descriptor after. */
  descriptor?: boolean
}

const text = (t: string) => new TextEncoder().encode(t)
/** Deflate streams: of nothing, and of "a" (the sizes a header claims needn't match what a stream holds). */
const EMPTY_STREAM = Uint8Array.from([0x03, 0x00])
const A_STREAM = Uint8Array.from([0x4b, 0x04, 0x00])
const ZIP64_EXTRA = Uint8Array.from([1, 0, 16, 0, ...new Array<number>(16).fill(1)])

/** A zip64 extra field with these sizes, omitting the compressed one when it is not passed. */
function zip64Extra(usz: number, csz?: number): Uint8Array {
  const bytes = new Uint8Array(4 + (csz === undefined ? 8 : 16))
  const v = new DataView(bytes.buffer)
  v.setUint16(0, 1, true)
  v.setUint16(2, bytes.length - 4, true)
  v.setUint32(4, usz, true)
  v.setUint32(8, Math.floor(usz / 2 ** 32), true)
  if (csz !== undefined) {
    v.setUint32(12, csz, true)
    v.setUint32(16, Math.floor(csz / 2 ** 32), true)
  }
  return bytes
}

/** A zip of deflated entries, with the headers each Part asks for. */
function zipOf(parts: Part[]): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = []
  const dir: Uint8Array[] = []
  let at = 0
  const push = (c: Uint8Array) => { chunks.push(c); at += c.length }
  for (const p of parts) {
    const name = text(p.name ?? 'xl/a.xml')
    const data = p.data ?? text('<a/>')
    const stream = p.stream ?? (data.length === 0 ? EMPTY_STREAM : A_STREAM)
    const flags = p.descriptor ? 0x808 : 0x800
    const lusz = p.local?.usz ?? (p.descriptor ? 0 : data.length)
    const lcsz = p.local?.csz ?? (p.descriptor ? 0 : stream.length)
    const lextra = p.local?.extra ?? new Uint8Array()
    const offset = at
    const local = new Uint8Array(30 + name.length + lextra.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(6, flags, true)
    lv.setUint16(8, 8, true)
    lv.setUint32(18, lcsz, true)
    lv.setUint32(22, lusz, true)
    lv.setUint16(26, name.length, true)
    lv.setUint16(28, lextra.length, true)
    local.set(name, 30)
    local.set(lextra, 30 + name.length)
    push(local)
    push(stream)
    if (p.descriptor) {
      const d = new Uint8Array(16)
      const dv = new DataView(d.buffer)
      dv.setUint32(0, 0x08074b50, true)
      dv.setUint32(8, stream.length, true)
      dv.setUint32(12, data.length, true)
      push(d)
    }
    const cextra = p.central?.extra ?? new Uint8Array()
    const c = new Uint8Array(46 + name.length + cextra.length)
    const cv = new DataView(c.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(8, flags, true)
    cv.setUint16(10, 8, true)
    cv.setUint32(20, p.central?.csz ?? stream.length, true)
    cv.setUint32(24, p.central?.usz ?? data.length, true)
    cv.setUint16(28, name.length, true)
    cv.setUint16(30, cextra.length, true)
    cv.setUint32(42, offset, true)
    c.set(name, 46)
    c.set(cextra, 46 + name.length)
    dir.push(c)
  }
  const dirAt = at
  for (const c of dir) push(c)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, parts.length, true)
  ev.setUint16(10, parts.length, true)
  ev.setUint32(12, at - dirAt, true)
  ev.setUint32(16, dirAt, true)
  push(end)
  const out = new Uint8Array(at)
  let o = 0
  for (const c of chunks) { out.set(c, o); o += c.length }
  return out
}

/** Entries that claim these unzipped sizes in both headers, each stored (a size read needs nothing more). */
function zipClaiming(sizes: number[]): Uint8Array<ArrayBuffer> {
  return zipOf(sizes.map(usz => ({ data: new Uint8Array(1), stream: new Uint8Array(1), central: { usz }, local: { usz, csz: 1 } })))
}

/** The entries of a zip, as (name, deflate stream, unzipped size), read from its central directory. */
function entriesOf(zip: Uint8Array): { name: string; stream: Uint8Array; usz: number }[] {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
  const end = zip.length - 22
  let at = v.getUint32(end + 16, true)
  const out = []
  for (let i = 0; i < v.getUint16(end + 10, true); i++) {
    const csz = v.getUint32(at + 20, true)
    const nl = v.getUint16(at + 28, true)
    const local = v.getUint32(at + 42, true)
    const from = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true)
    out.push({ name: new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nl)), stream: zip.slice(from, from + csz), usz: v.getUint32(at + 24, true) })
    at += 46 + nl + v.getUint16(at + 30, true) + v.getUint16(at + 32, true)
  }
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

  it('reads a zip whose local header disagrees with its directory as too large to count', () => {
    // The directory says 1,407 B; the local header, which the parser sizes its buffers from, says 0 or something else.
    const crafted = (local: Part['local']) => zipOf([{ data: new Uint8Array(5000), central: { usz: 1407 }, local }])
    expect(unzippedBytes(crafted({ usz: 0 }))).toBe(Number.POSITIVE_INFINITY)
    expect(unzippedBytes(crafted({ usz: 5000 }))).toBe(Number.POSITIVE_INFINITY)
    expect(unzippedBytes(zipOf([{ data: new Uint8Array(5000), local: { csz: 7 } }]))).toBe(Number.POSITIVE_INFINITY)
    expect(unzippedBytes(zipOf([{ data: new Uint8Array(5000) }]))).toBe(5000)
  })

  it('reads a zip64 record in a local or a central header as too large to count', () => {
    expect(unzippedBytes(zipOf([{ local: { extra: ZIP64_EXTRA } }]))).toBe(Number.POSITIVE_INFINITY)
    expect(unzippedBytes(zipOf([{ central: { extra: ZIP64_EXTRA } }]))).toBe(Number.POSITIVE_INFINITY)
    // Another extra field, ahead of the zip64 one, doesn't hide it.
    const stamp = Uint8Array.from([0x55, 0x54, 1, 0, 1])
    expect(unzippedBytes(zipOf([{ local: { extra: Uint8Array.from([...stamp, ...ZIP64_EXTRA]) } }]))).toBe(Number.POSITIVE_INFINITY)
    expect(unzippedBytes(zipOf([{ local: { extra: stamp } }]))).toBe(4)
  })

  it('counts a zip64 extra field whose sizes match the directory, in either header', () => {
    const extra = zip64Extra(100, A_STREAM.length)
    const part = (central?: Uint8Array, local?: Uint8Array) => zipOf([{ data: new Uint8Array(100), central: { extra: central }, local: { extra: local } }])
    expect(unzippedBytes(part(extra, extra))).toBe(100)
    expect(unzippedBytes(part(extra, undefined))).toBe(100)
    expect(unzippedBytes(part(undefined, extra))).toBe(100)
    // Some writers put only the uncompressed size in the central zip64 field.
    expect(unzippedBytes(part(zip64Extra(100), undefined))).toBe(100)
  })

  it('reads zip64 sizes from the extra field when a 32-bit directory size is a sentinel', () => {
    const extra = zip64Extra(100, A_STREAM.length)
    const part = (central: Part['central'], local: Part['local']) => zipOf([{ data: new Uint8Array(100), central, local }])
    expect(unzippedBytes(part({ usz: 0xffffffff, csz: 0xffffffff, extra }, { usz: 0xffffffff, csz: 0xffffffff, extra }))).toBe(100)
    expect(unzippedBytes(part({ usz: 0xffffffff, extra: zip64Extra(100) }, { usz: 0xffffffff, extra: zip64Extra(100) }))).toBe(100)
  })

  it('reads a zip64 extra field whose sizes disagree with the directory as too large to count', () => {
    const changed = zip64Extra(5000, A_STREAM.length)
    expect(unzippedBytes(zipOf([{ data: new Uint8Array(100), central: { extra: changed } }]))).toBe(Number.POSITIVE_INFINITY)
    expect(unzippedBytes(zipOf([{ data: new Uint8Array(100), local: { extra: changed } }]))).toBe(Number.POSITIVE_INFINITY)
    expect(unzippedBytes(zipOf([{ data: new Uint8Array(100), local: { extra: zip64Extra(100, 999) } }]))).toBe(Number.POSITIVE_INFINITY)
  })

  it('reads a deflated entry that claims no bytes but holds a stream as too large to count', () => {
    // Both headers say 0, so they agree, and the parser then grows its buffer until the stream ends.
    const bomb = zipOf([{ data: new Uint8Array(5000), central: { usz: 0 }, local: { usz: 0 } }])
    expect(unzippedBytes(bomb)).toBe(Number.POSITIVE_INFINITY)
    expect(unzippedBytes(zipOf([{ data: new Uint8Array(0) }]))).toBe(0)
  })

  it('counts an empty deflated entry written as a final empty stored block as empty', () => {
    expect(unzippedBytes(zipOf([{ data: new Uint8Array(0), stream: Uint8Array.from([0x01, 0x00, 0x00, 0xff, 0xff]) }]))).toBe(0)
    expect(unzippedBytes(zipOf([{ data: new Uint8Array(0), stream: Uint8Array.from([0x01, 0x00, 0x01, 0x00, 0xfe, 0xff, 0x41]) }]))).toBe(Number.POSITIVE_INFINITY)
  })

  it('counts an entry written with a data descriptor by its directory sizes', () => {
    expect(unzippedBytes(zipOf([{ descriptor: true, data: new Uint8Array(100) }]))).toBe(100)
  })

  it('counts a data-descriptor entry whose zip64 extra fields match its directory sizes', () => {
    const extra = zip64Extra(100, A_STREAM.length)
    expect(unzippedBytes(zipOf([{ descriptor: true, data: new Uint8Array(100), central: { extra }, local: { extra } }]))).toBe(100)
    expect(unzippedBytes(zipOf([{ descriptor: true, data: new Uint8Array(100), local: { extra: zip64Extra(0, 0) } }]))).toBe(100)
  })

  it('lets SheetJS read a real workbook whose entries carry matching zip64 extra fields', () => {
    const entries = entriesOf(realBook())
    const extra = (e: typeof entries[number]) => zip64Extra(e.usz, e.stream.length)
    const zip = zipOf(entries.map(e => ({
      name: e.name, stream: e.stream, data: new Uint8Array(e.usz), central: { extra: extra(e) }, local: { extra: extra(e) },
    })))
    expect(unzippedBytes(zip)).toBe(entries.reduce((a, e) => a + e.usz, 0))
    expect(read(zip, { type: 'array' }).SheetNames).toEqual(['Data'])
  })

  it('finds no zip when a local header is missing or runs past the directory', () => {
    const zip = zipOf([{}])
    zip[0] = 0
    expect(unzippedBytes(zip)).toBeNull()
    const long = zipOf([{ local: { extra: new Uint8Array(40) } }])
    new DataView(long.buffer).setUint16(28, 0xffff, true)
    expect(unzippedBytes(long)).toBeNull()
  })

  it('finds no zip when the count on this disk differs from the total, as the parser walks the first', () => {
    const zip = zipOf([{ data: new Uint8Array(4) }, { name: 'xl/b.xml', data: new Uint8Array(5000) }])
    new DataView(zip.buffer).setUint16(zip.length - 22 + 10, 1, true)
    expect(unzippedBytes(zip)).toBeNull()
  })

  it('finds no zip when an end signature sits in the last bytes of the comment, where the parser reads it', () => {
    const real = zipOf([{ data: new Uint8Array(4) }])
    const zip = new Uint8Array(real.length + 21)
    zip.set(real)
    const v = new DataView(zip.buffer)
    v.setUint16(real.length - 22 + 20, 21, true)
    v.setUint32(real.length, 0x06054b50, true)
    expect(unzippedBytes(zip)).toBeNull()
  })

  it('finds no zip when a directory entry says its fields run past the directory', () => {
    const zip = zipOf([{}])
    const v = new DataView(zip.buffer)
    v.setUint16(v.getUint32(zip.length - 22 + 16, true) + 30, 0xffff, true)
    expect(unzippedBytes(zip)).toBeNull()
  })

  it('finds no zip in text or a cut-off directory', () => {
    expect(unzippedBytes(new TextEncoder().encode('PK\u0003\u0004 not really a zip'))).toBeNull()
    expect(unzippedBytes(zipClaiming([5, 5]).subarray(10))).toBeNull()
  })

  test.prop([fc.uint8Array({ maxLength: 400 })])('never throws on any bytes', bytes => {
    const n = unzippedBytes(bytes)
    expect(n === null || n >= 0).toBe(true)
    settleDescriptorSizes(bytes)
  })

  test.prop([fc.nat({ max: 29 }), fc.integer({ min: 0, max: 255 })])('never throws on a zip with any one header byte changed', (at, value) => {
    const zip = zipOf([{ descriptor: true }, {}])
    zip[at] = value
    const n = unzippedBytes(zip)
    expect(n === null || n >= 0).toBe(true)
    settleDescriptorSizes(zip)
  })
})

describe('settleDescriptorSizes', () => {
  /** A real workbook rewritten the way LibreOffice writes one: every entry with a data descriptor and no sizes in its local header. */
  const libreOfficeBook = () => zipOf(entriesOf(realBook()).map(e => ({ name: e.name, stream: e.stream, data: new Uint8Array(e.usz), descriptor: true })))
  const localSizes = (zip: Uint8Array) => entriesOf(zip).map(e => e.usz)

  it("writes the directory's sizes into the local header of an entry that has a descriptor, so the parser sizes its buffer from them", () => {
    const zip = zipOf([{ descriptor: true, data: new Uint8Array(100) }])
    const v = new DataView(zip.buffer)
    expect([v.getUint32(18, true), v.getUint32(22, true)]).toEqual([0, 0])
    settleDescriptorSizes(zip)
    expect([v.getUint32(18, true), v.getUint32(22, true)]).toEqual([A_STREAM.length, 100])
  })

  it('leaves an entry without a descriptor as it is', () => {
    const zip = zipOf([{ data: new Uint8Array(100) }])
    const before = zip.slice()
    settleDescriptorSizes(zip)
    expect(zip).toEqual(before)
  })

  it('lets the parser read a workbook written with data descriptors', () => {
    const zip = libreOfficeBook()
    expect(unzippedBytes(zip)).toBe(localSizes(zip).reduce((a, b) => a + b, 0))
    settleDescriptorSizes(zip)
    const book = read(zip, { type: 'array' })
    expect(book.SheetNames).toEqual(['Data'])
    expect(utils.sheet_to_json(book.Sheets.Data, { header: 1 })).toEqual([['Item', 'Units'], ['Pens', 3]])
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

  it('sends a workbook whose local headers disagree with its directory to Download without starting the reader', async () => {
    const start = vi.fn(() => fakeWorker())
    const big = new Uint8Array(5000)
    const crafted = [
      zipOf([{ name: 'xl/worksheets/sheet1.xml', data: big, central: { usz: 1407 }, local: { usz: 0 } }]),
      zipOf([{ data: big, central: { usz: 1407 } }]),
      zipOf([{ data: big, central: { usz: 0 }, local: { usz: 0 } }]),
      zipOf([{ local: { extra: ZIP64_EXTRA } }]),
      zipOf([{ central: { extra: ZIP64_EXTRA } }]),
    ]
    for (const zip of crafted) await expect(readWorkbookBlob(new Blob([zip]), start, new AbortController().signal)).resolves.toBe('too-large')
    expect(start).not.toHaveBeenCalled()
  })

  it("hands the reader a workbook written with data descriptors with its sizes settled from the directory", async () => {
    let sent: XlsxRequest | undefined
    const w = fakeWorker()
    w.postMessage = (msg: XlsxRequest) => { sent = msg; w.onmessage?.({ data: { ok: true, sheets: [] } } as unknown as MessageEvent) }
    const book = zipOf(entriesOf(realBook()).map(e => ({ name: e.name, stream: e.stream, data: new Uint8Array(e.usz), descriptor: true })))
    await expect(readWorkbookBlob(new Blob([book]), () => w, new AbortController().signal)).resolves.toEqual([])
    expect(sent).toBeDefined()
    const handed = new Uint8Array(sent!.data)
    expect(read(handed, { type: 'array' }).SheetNames).toEqual(['Data'])
    expect(new DataView(handed.buffer).getUint32(22, true)).toBe(entriesOf(book)[0].usz)
  })

  it('opens a workbook whose entries carry matching zip64 extra fields instead of calling it too large', async () => {
    const entries = entriesOf(realBook())
    const extra = (e: typeof entries[number]) => zip64Extra(e.usz, e.stream.length)
    const book = zipOf(entries.map(e => ({
      name: e.name, stream: e.stream, data: new Uint8Array(e.usz), central: { extra: extra(e) }, local: { extra: extra(e) },
    })))
    const w = fakeWorker()
    w.postMessage = () => { w.onmessage?.({ data: { ok: true, sheets: [] } } as unknown as MessageEvent) }
    await expect(readWorkbookBlob(new Blob([book]), () => w, new AbortController().signal)).resolves.toEqual([])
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
