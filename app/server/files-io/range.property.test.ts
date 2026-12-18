// A file download's byte ranges (range.ts). Ways it can fail, written first:
//  1. a range is off by one at either end, so a video's stitched pieces repeat or drop a byte and it won't play;
//  2. a part reaches past the file's end or starts before it, and R2 is asked for bytes it doesn't have;
//  3. a header that isn't one byte range (several ranges, another unit, junk) is answered as a part of something;
//  4. a range the file doesn't have is answered 200 or 206 instead of 416, or 416 still reads the object;
//  5. `If-Range` for another version of the file gets a part of this one, and the browser stitches two files together;
//  6. the headers lie: Content-Length isn't the body's length, or Content-Range isn't the bytes sent.
// Oracle: a real slice of the body. `Uint8Array.subarray` shares no code with the parser.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { runs } from '../../shared/testing/prop-runs.ts'
import { fileETag, fileResponse, parseRange } from './range.ts'

const numRuns = runs('default')
const SHA = 'a'.repeat(64)
const body = (size: number) => Uint8Array.from({ length: size }, (_, i) => (i * 31 + 7) % 251)
const size = fc.integer({ min: 1, max: 400 })
/** A byte position: inside most files, at their end, or far past it. */
const pos = fc.oneof(fc.integer({ min: 0, max: 450 }), fc.constantFrom(0, 1, 399, 400, 2 ** 31, Number.MAX_SAFE_INTEGER))

/** The bytes `ask` names, as a slice: null for the whole file. */
const sliceOf = (bytes: Uint8Array, ask: ReturnType<typeof parseRange>) => (ask.kind === 'part' ? bytes.subarray(ask.start, ask.end + 1) : null)

describe('parseRange', () => {
  test.prop([size, pos, pos], { numRuns })('first-last is the slice from first to last, both included', (n, a, b) => {
    const [first, last] = a <= b ? [a, b] : [b, a]
    const ask = parseRange(`bytes=${first}-${last}`, n)
    if (first >= n) return void expect(ask).toEqual({ kind: 'unsatisfiable' })
    expect(sliceOf(body(n), ask)).toEqual(body(n).subarray(first, last + 1))
    expect(ask).toMatchObject({ kind: 'part', start: first })
  })

  test.prop([size, pos], { numRuns })('first- is the slice from first to the end', (n, first) => {
    const ask = parseRange(`bytes=${first}-`, n)
    if (first >= n) return void expect(ask).toEqual({ kind: 'unsatisfiable' })
    expect(sliceOf(body(n), ask)).toEqual(body(n).subarray(first))
  })

  test.prop([size, pos.filter(x => x > 0)], { numRuns })('-suffix is the last bytes, all of them when the file is shorter', (n, suffix) => {
    expect(sliceOf(body(n), parseRange(`bytes=-${suffix}`, n))).toEqual(body(n).subarray(-suffix))
  })

  const junk = fc.oneof(
    fc.string(),
    fc.tuple(pos, pos, pos, pos).map(([a, b, c, d]) => `bytes=${a}-${b},${c}-${d}`),
    fc.tuple(pos, pos).map(([a, b]) => `bytes=${a}-${b}, -5`),
    fc.tuple(fc.constantFrom('items', 'seconds', 'byte', 'bytess', ''), pos).map(([unit, a]) => `${unit}=${a}-`),
    fc.tuple(pos, pos).map(([a, b]) => `bytes=${Math.max(a, b) + 1}-${Math.min(a, b)}`),
    fc.constantFrom('bytes=-', 'bytes=', 'bytes', 'bytes=a-b', 'bytes=1.5-3', 'bytes=-1-2', 'bytes=0x1-0x2', 'bytes=1 - 2', 'bytes 0-1', 'bytes=0-1;', 'bytes=+1-2', 'bytes=١-٢'),
  )
  test.prop([size, junk], { numRuns })('any header names bytes the file has, or none', (n, header) => {
    const ask = parseRange(header, n)
    if (ask.kind !== 'part') return
    expect(Number.isInteger(ask.start) && Number.isInteger(ask.end)).toBe(true)
    expect(ask.start).toBeGreaterThanOrEqual(0)
    expect(ask.end).toBeGreaterThanOrEqual(ask.start)
    expect(ask.end).toBeLessThan(n)
  })

  it.each([
    ['no header', null], ['several ranges', 'bytes=0-1,4-5'], ['several ranges, spaced', 'bytes=0-1, 4-5'], ['another unit', 'items=0-1'],
    ['a last byte before the first', 'bytes=5-2'], ['no numbers', 'bytes=-'], ['a sign', 'bytes=+1-2'], ['a space inside', 'bytes=1 - 2'], ['not a range', 'soon'],
  ])('%s is ignored: the whole file', (_what, header) => expect(parseRange(header, 10)).toEqual({ kind: 'whole' }))

  it.each([
    ['bytes=0-0', 0, 0], ['bytes=9-9', 9, 9], ['bytes=0-9', 0, 9], ['bytes=0-10', 0, 9], ['bytes=4-', 4, 9], ['bytes=-1', 9, 9], ['bytes=-10', 0, 9], ['bytes=-11', 0, 9],
    ['BYTES=2-3', 2, 3], [' bytes=2-3 ', 2, 3], [`bytes=2-${'9'.repeat(40)}`, 2, 9],
  ])('%s of 10 bytes', (header, start, end) => expect(parseRange(header, 10)).toEqual({ kind: 'part', start, end }))

  it.each([['bytes=10-', 10], ['bytes=10-12', 10], ['bytes=-0', 10], [`bytes=${'9'.repeat(40)}-`, 10], ['bytes=0-', 0], ['bytes=0-0', 0], ['bytes=-1', 0]])(
    '%s of %i bytes can\'t be met', (header, n) => expect(parseRange(header, n)).toEqual({ kind: 'unsatisfiable' }))
})

describe('fileResponse', () => {
  const file = (n: number, sha256 = SHA) => ({ size: n, sha256, contentType: 'video/mp4', disposition: 'attachment; filename="clip.mp4"' })
  /** A store holding `bytes`, counting its reads and refusing a range the object doesn't have (as R2 does). */
  const store = (bytes: Uint8Array) => {
    const reads: ({ offset: number; length: number } | undefined)[] = []
    const read = async (range?: { offset: number; length: number }) => {
      reads.push(range)
      if (range && (range.length < 1 || range.offset < 0 || range.offset + range.length > bytes.length)) throw new Error(`a range outside the object: ${JSON.stringify(range)}`)
      return new Response(range ? bytes.slice(range.offset, range.offset + range.length) : bytes.slice()).body
    }
    return { read, reads }
  }
  const ask = (headers: Record<string, string>) => new Request('https://brand.example.test/api/library/f/download', { headers })
  const SECURITY = { 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'private, no-store' }

  const range = fc.oneof(
    fc.tuple(pos, pos).map(([a, b]) => `bytes=${Math.min(a, b)}-${Math.max(a, b)}`), pos.map(a => `bytes=${a}-`), pos.map(a => `bytes=-${a}`),
    fc.tuple(pos, pos).map(([a, b]) => `bytes=${a}-${b},0-1`), fc.constantFrom('bytes=-', 'items=0-1', 'soon'),
  )
  test.prop([size, range], { numRuns })('the body is the slice its headers name, and a range the file lacks reads nothing', async (n, header) => {
    const bytes = body(n)
    const s = store(bytes)
    const res = (await fileResponse(ask({ Range: header }), file(n), s.read))!
    const sent = new Uint8Array(await res.arrayBuffer())
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(res.headers.get('etag')).toBe(`"${SHA}"`)
    expect(Object.fromEntries(res.headers)).toMatchObject(SECURITY)
    if (res.status === 416) {
      expect(s.reads).toEqual([])
      expect(sent.length).toBe(0)
      expect(res.headers.get('content-range')).toBe(`bytes */${n}`)
      expect(parseRange(header, n).kind).toBe('unsatisfiable')
      return
    }
    expect(s.reads.length).toBe(1)
    expect(res.headers.get('content-length')).toBe(String(sent.length))
    expect(res.headers.get('content-type')).toBe('video/mp4')
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="clip.mp4"')
    if (res.status === 200) {
      expect(sent).toEqual(bytes)
      expect(res.headers.get('content-range')).toBeNull()
      expect(parseRange(header, n).kind).toBe('whole')
      return
    }
    expect(res.status).toBe(206)
    const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('content-range') ?? '')!
    expect(Number(m[3])).toBe(n)
    expect(sent).toEqual(bytes.subarray(Number(m[1]), Number(m[2]) + 1))
  })

  it.each([
    ['this file\'s ETag', `"${SHA}"`, 206], ['another version\'s ETag', `"${'b'.repeat(64)}"`, 200], ['a weak ETag', `W/"${SHA}"`, 200],
    ['a date', 'Wed, 16 Dec 2026 07:28:00 GMT', 200], ['the hash without quotes', SHA, 200],
  ])('If-Range with %s answers %i', async (_what, ifRange, status) => {
    const res = (await fileResponse(ask({ Range: 'bytes=2-5', 'If-Range': ifRange }), file(10), store(body(10)).read))!
    expect(res.status).toBe(status)
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(status === 206 ? body(10).subarray(2, 6) : body(10))
  })

  it('a row without a hash sends no ETag, and If-Range then always gets the whole file', async () => {
    expect(fileETag('')).toBeNull()
    const res = (await fileResponse(ask({ Range: 'bytes=2-5', 'If-Range': '""' }), file(10, ''), store(body(10)).read))!
    expect(res.status).toBe(200)
    expect(res.headers.has('etag')).toBe(false)
  })

  it('an object that is gone is null, whole or in part', async () => {
    expect(await fileResponse(ask({}), file(10), async () => null)).toBeNull()
    expect(await fileResponse(ask({ Range: 'bytes=0-1' }), file(10), async () => null)).toBeNull()
  })
})
