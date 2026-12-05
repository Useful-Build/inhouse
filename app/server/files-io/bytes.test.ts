// A file's body streamed into R2 (p3-design 8.5, "a streamed size"), in the Workers runtime with the real R2 binding.
// Expected hashes are literals (`shasum -a 256` over the same bytes, outside this code). Ways it can fail, written first:
//  1. a large body is held whole in memory before (or while) it's written: peak memory about the file's size;
//  2. a body shorter or longer than declared is kept, or leaves an object in R2 (also when the extra bytes come in a
//     chunk of their own after exactly the declared length);
//  3. the type check sees less than it did: HTML at the start is kept, a long text body with a NUL or broken UTF-8 after
//     the sniffed prefix is kept, or a multi-byte character cut by the prefix's end refuses a good text file;
//  4. the hash or size recorded isn't the body's; a wrong claimed hash leaves an object;
//  5. a failed R2 write is answered as kept;
//  6. an HTML or SVG file is kept as sent, not as made safe (S-20): the CSP stamp or the SVG clean-up is skipped, the hash
//     or size answered is the sent bytes', the runner's `exact` save changes the bytes under its hash, or a file over the
//     markup cap is read whole.
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { HTML_STAMP, MARKUP_MAX_BYTES } from '../../shared/files/safe-markup.ts'
import { SNIFF_PREFIX_BYTES, streamFile } from './bytes.ts'
import type { FilePut } from './bytes.ts'
import { FILE_CAPS } from './caps.ts'

const MAX = 20_971_520
const MiB = 1_048_576
const CHUNK = 65_536
const enc = new TextEncoder()
/** Letters by position (`0x61 + (i * 7 % 26)`), so a reordered or repeated chunk changes the hash. */
const letters = (i: number) => 0x61 + ((i * 7) % 26)
const SHA_20MIB_LETTERS = '9be77affb0891938fa8364033438bd7f0afe6f632cd4eae0ea974de5f1eea384'
const SHA_2MIB_D = '74f67726cae446e21e6c25e6b545cc1d39de1c6fd01bcdb7fe37b1062d6105f0'
let n = 0
const key = () => `files/stream-test/${++n}-${Math.random().toString(36).slice(2, 8)}`

/** A pull-only body of `total` bytes in `chunk`-sized pieces (`byte(i)` at offset i); counts what's been pulled. */
function source(total: number, byte: (i: number) => number, chunk = CHUNK, extra: Uint8Array | null = null) {
  const s = { pulled: 0, stream: null as unknown as ReadableStream<Uint8Array> }
  let at = 0
  let extraSent = false
  s.stream = new ReadableStream<Uint8Array>({
    pull(c) {
      if (at >= total) {
        if (extra && !extraSent) {
          extraSent = true
          s.pulled += extra.byteLength
          c.enqueue(extra)
          return
        }
        c.close()
        return
      }
      const len = Math.min(chunk, total - at)
      const b = new Uint8Array(len)
      for (let i = 0; i < len; i++) b[i] = byte(at + i)
      at += len
      s.pulled += len
      c.enqueue(b)
    },
  }, { highWaterMark: 0 })
  return s
}

const request = (body: BodyInit | null, length: number | null) =>
  new Request('https://egress.test/files/x', { method: 'PUT', body, headers: length === null ? {} : { 'content-length': String(length) } })

/** A put that reads the stream piece by piece and records how far the body's pulls ran ahead of what it consumed. */
function countingPut(src: { pulled: number }) {
  const c = { consumed: 0, maxAhead: 0, calls: 0 }
  const put: FilePut = async body => {
    c.calls++
    const r = body.getReader()
    for (;;) {
      const { done, value } = await r.read()
      if (done) break
      c.consumed += value.byteLength
      c.maxAhead = Math.max(c.maxAhead, src.pulled - c.consumed)
    }
  }
  return { c, put }
}
const r2Put = (k: string): FilePut => (body, contentType) => env.FILES.put(k, body, { httpMetadata: { contentType } })

describe('a large body is never held whole (failure 1)', () => {
  it('20 MiB of text: the pulls never run more than the prefix and a few chunks ahead of the put; literal hash and size', async () => {
    const src = source(MAX, letters)
    const { c, put } = countingPut(src)
    const r = await streamFile(request(src.stream, MAX), 'big.txt', { max: MAX, textMax: MAX, put })
    expect(r).toEqual({ contentType: 'text/plain', sha256: SHA_20MIB_LETTERS, bytes: MAX })
    expect(c.consumed).toBe(MAX)
    // Prefix (1 MiB) plus at most four chunks in flight: far below the 20 MiB a whole-body buffer holds.
    expect(c.maxAhead).toBeLessThanOrEqual(SNIFF_PREFIX_BYTES + 4 * CHUNK)
  })

  it('20 MiB into the real R2: kept whole, the bytes read back hash to the literal', async () => {
    const k = key()
    const src = source(MAX, letters)
    const r = await streamFile(request(src.stream, MAX), 'big.txt', { max: MAX, textMax: MAX, put: r2Put(k) })
    expect(r).toEqual({ contentType: 'text/plain', sha256: SHA_20MIB_LETTERS, bytes: MAX })
    const back = await env.FILES.get(k)
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await back!.arrayBuffer()))].map(x => x.toString(16).padStart(2, '0')).join('')
    expect(hash).toBe(SHA_20MIB_LETTERS)
  })

  it('a file at the 50 MiB cap streams through: the pulls stay near the prefix, and 50 MiB + 1 is refused unread', async () => {
    const CAP = FILE_CAPS.maxFileBytes
    expect(CAP).toBe(52_428_800)
    const src = source(CAP, letters)
    const { c, put } = countingPut(src)
    const r = await streamFile(request(src.stream, CAP), 'big.txt', { max: CAP, textMax: CAP, put })
    expect(r).toMatchObject({ contentType: 'text/plain', bytes: CAP })
    expect(c.consumed).toBe(CAP)
    expect(c.maxAhead).toBeLessThanOrEqual(SNIFF_PREFIX_BYTES + 4 * CHUNK)
    const over = source(CAP + 1, () => 0x61)
    const o = countingPut(over)
    expect(await streamFile(request(over.stream, CAP + 1), 'big.txt', { max: CAP, textMax: CAP, put: o.put })).toEqual({ refused: 'too_large' })
    expect([over.pulled, o.c.calls]).toEqual([0, 0])
  })

  it('one byte over the cap is refused before anything is read or written', async () => {
    const src = source(MAX + 1, () => 0x61)
    const { c, put } = countingPut(src)
    expect(await streamFile(request(src.stream, MAX + 1), 'big.txt', { max: MAX, textMax: MAX, put })).toEqual({ refused: 'too_large' })
    expect([src.pulled, c.calls]).toEqual([0, 0])
  })
})

describe('a text body over textMax (failure 6: the leak check can only read a text file up to it)', () => {
  const over = MAX + 1
  const pdf = (i: number) => (i < 5 ? '%PDF-'.charCodeAt(i) : letters(i))
  it.each(['big.csv', 'big.txt', 'big.md', 'big.json'])('%s of 20 MiB + 1 is refused with only its prefix read, nothing written', async name => {
    const src = source(over, letters)
    const { c, put } = countingPut(src)
    expect(await streamFile(request(src.stream, over), name, { max: FILE_CAPS.maxFileBytes, textMax: MAX, put })).toEqual({ refused: 'too_large' })
    expect(c.calls).toBe(0)
    expect(src.pulled).toBeLessThanOrEqual(SNIFF_PREFIX_BYTES + CHUNK)
  })

  it('a text file of exactly 20 MiB is kept', async () => {
    const src = source(MAX, letters)
    const { put } = countingPut(src)
    expect(await streamFile(request(src.stream, MAX), 'big.csv', { max: FILE_CAPS.maxFileBytes, textMax: MAX, put })).toMatchObject({ contentType: 'text/csv', bytes: MAX })
  })

  it('a PDF of 20 MiB + 1 is kept: the limit is for text only', async () => {
    const src = source(over, pdf)
    const { c, put } = countingPut(src)
    expect(await streamFile(request(src.stream, over), 'big.pdf', { max: FILE_CAPS.maxFileBytes, textMax: MAX, put })).toMatchObject({ contentType: 'application/pdf', bytes: over })
    expect(c.consumed).toBe(over)
  })

  it('text named .pdf is still text: refused over textMax', async () => {
    const src = source(over, letters)
    const { c, put } = countingPut(src)
    expect(await streamFile(request(src.stream, over), 'looks.pdf', { max: FILE_CAPS.maxFileBytes, textMax: MAX, put })).toEqual({ refused: 'too_large' })
    expect(c.calls).toBe(0)
  })
})

describe('a GIF longer than the sniffed prefix is walked to its end (failure 7)', () => {
  /** A GIF whose one image holds `blocks` data sub-blocks of 255 bytes (about 1.5 MiB for 6000), then `tail`. */
  const gif = (blocks: number, tail: number[]): Uint8Array<ArrayBuffer> => {
    const head = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2]
    const out = new Uint8Array(head.length + blocks * 256 + tail.length)
    out.set(head)
    for (let b = 0; b < blocks; b++) out[head.length + b * 256] = 255
    out.set(tail, head.length + blocks * 256)
    return out
  }
  const put = async (body: Uint8Array<ArrayBuffer>, name: string, k: string) =>
    streamFile(request(body, body.length), name, { max: FILE_CAPS.maxFileBytes, textMax: MAX, put: r2Put(k) })
  const BLOCKS = 6000

  it('a valid GIF across the 1 MiB boundary is kept, every byte', async () => {
    const body = gif(BLOCKS, [0, 0x3b])
    expect(body.length).toBeGreaterThan(SNIFF_PREFIX_BYTES)
    const k = key()
    expect(await put(body, 'big.gif', k)).toMatchObject({ contentType: 'image/gif', bytes: body.length })
    expect((await env.FILES.head(k))?.size).toBe(body.length)
  })

  it.each([
    ['no trailer: the body ends inside the data', [0]],
    ['bytes that are not a block after the boundary', [0, 0x99, 0x3b]],
    ['text after the trailer', [0, 0x3b, 0x61]],
    ['a sub-block cut short by the end', [255, 1, 2, 3]],
  ])('%s is refused and leaves no object', async (_label, tail) => {
    const body = gif(BLOCKS, tail)
    const k = key()
    expect(await put(body, 'big.gif', k)).toEqual({ refused: 'type_not_allowed' })
    expect(await env.FILES.head(k)).toBeNull()
  })
})

describe('short and long bodies (failure 2)', () => {
  const cases: [string, number, () => { stream: ReadableStream<Uint8Array> }][] = [
    ['short, under the prefix', 100, () => source(99, () => 0x64)],
    ['long, under the prefix', 100, () => source(101, () => 0x64)],
    ['short, past the prefix', 2 * MiB, () => source(2 * MiB - 1, () => 0x64)],
    ['long, past the prefix', 2 * MiB, () => source(2 * MiB + 1, () => 0x64)],
    ['long by a chunk after exactly the declared length', 2 * MiB, () => source(2 * MiB, () => 0x64, CHUNK, new Uint8Array([0x64]))],
    ['long by a chunk after exactly the prefix-size length', MiB, () => source(MiB, () => 0x64, CHUNK, new Uint8Array([0x64]))],
  ]
  for (const [name, declared, make] of cases) {
    it(`${name}: refused, nothing in R2`, async () => {
      const k = key()
      expect(await streamFile(request(make().stream, declared), 'd.txt', { max: MAX, textMax: MAX, put: r2Put(k) })).toEqual({ refused: 'length_mismatch' })
      expect(await env.FILES.head(k)).toBeNull()
    })
  }
  it('exactly the declared length past the prefix is kept, literal hash', async () => {
    const k = key()
    const r = await streamFile(request(source(2 * MiB, () => 0x64).stream, 2 * MiB), 'd.txt', { max: MAX, textMax: MAX, put: r2Put(k) })
    expect(r).toEqual({ contentType: 'text/plain', sha256: SHA_2MIB_D, bytes: 2 * MiB })
    expect((await env.FILES.head(k))?.size).toBe(2 * MiB)
  })
  it('no declared length: refused before reading', async () => {
    const k = key()
    const src = source(10, () => 0x64)
    // A stream body has no length of its own, so the request carries none unless one is set.
    expect(await streamFile(request(src.stream, null), 'd.txt', { max: MAX, textMax: MAX, put: r2Put(k) })).toEqual({ refused: 'length_required' })
    expect(src.pulled).toBe(0)
  })
})

describe('the type check past the prefix (failure 3)', () => {
  const text2MiB = (at: number, bytes: number[]) => (i: number) => (i >= at && i < at + bytes.length ? bytes[i - at]! : 0x64)
  const refusedCases: [string, (i: number) => number, string][] = [
    ['a NUL after the prefix', text2MiB(2 * MiB - 10, [0x00]), 'd.txt'],
    ['invalid UTF-8 after the prefix', text2MiB(MiB + 5, [0xff]), 'd.csv'],
    ['a UTF-8 sequence cut by the body end', text2MiB(2 * MiB - 1, [0xe2]), 'd.md'],
    ['a NUL after the prefix of a long HTML body', (i: number) => (i < 6 ? '<html>'.charCodeAt(i) : i === MiB + 7 ? 0x00 : 0x64), 'p.html'],
    ['a NUL after the prefix of a .json body', text2MiB(MiB + 100, [0x00]), 'data.json'],
  ]
  for (const [name, byte, file] of refusedCases) {
    it(`${name}: type_not_allowed, nothing in R2`, async () => {
      const k = key()
      expect(await streamFile(request(source(2 * MiB, byte).stream, 2 * MiB), file, { max: MAX, textMax: MAX, put: r2Put(k) })).toEqual({ refused: 'type_not_allowed' })
      expect(await env.FILES.head(k)).toBeNull()
    })
  }
  it('a type refused from the prefix never starts the put', async () => {
    // Binary (a NUL in the prefix): unknown, so refused before the put.
    const src = source(2 * MiB, text2MiB(10, [0x00]))
    const { c, put } = countingPut(src)
    expect(await streamFile(request(src.stream, 2 * MiB), 'p.txt', { max: MAX, textMax: MAX, put })).toEqual({ refused: 'type_not_allowed' })
    expect(c.calls).toBe(0)
  })
  const keptCases: [string, (i: number) => number, string, string][] = [
    // "é" is C3 A9: the prefix's last byte is C3, its pair the first byte after it.
    ['a two-byte character cut by the prefix end', text2MiB(MiB - 1, [0xc3, 0xa9]), 'd.txt', 'text/plain'],
    ['a four-byte character cut by the prefix end', text2MiB(MiB - 2, [0xf0, 0x9f, 0x98, 0x80]), 'd.csv', 'text/csv'],
    ['a long PNG (magic bytes only, the rest binary)', text2MiB(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), 'a.bin', 'image/png'],
    ['a long PDF with a NUL inside', text2MiB(0, [...new TextEncoder().encode('%PDF-1.7\n'), 0x00]), 'a.pdf', 'application/pdf'],
    // A long body named .json passing the text check keeps the JSON label (no `.json.txt` download name), whether or not
    // its prefix alone parses; one not named .json whose prefix parses is plain text.
    ['a long .json body whose prefix parses', () => 0x31, 'n.json', 'application/json'],
    ['a long .json body whose prefix does not parse', text2MiB(0, [...new TextEncoder().encode('{"a":"')]), 'data.JSON', 'application/json'],
    ['a long all-digits body named .txt', () => 0x31, 'n.txt', 'text/plain'],
    // S-20: a CSV whose first cell opens with a tag stays a CSV (as sent: no stamp, no clean-up).
    ['HTML at the start of a long .csv body', text2MiB(0, [...new TextEncoder().encode('<html><script>x</script>')]), 'd.csv', 'text/csv'],
  ]
  for (const [name, byte, file, type] of keptCases) {
    it(`${name}: kept as ${type}`, async () => {
      const k = key()
      const r = await streamFile(request(source(2 * MiB, byte).stream, 2 * MiB), file, { max: MAX, textMax: MAX, put: r2Put(k) })
      expect(r).toMatchObject({ contentType: type, bytes: 2 * MiB })
      expect((await env.FILES.head(k))?.httpMetadata?.contentType).toBe(type)
    })
  }
})

describe('an Office file naming [Content_Types].xml last (openpyxl)', () => {
  /** A stored zip: local file headers (sizes known, flag bit 3 off) and data, in this order. */
  function zipOf(entries: [string, Uint8Array][]): Uint8Array {
    const enc = new TextEncoder()
    const parts = entries.flatMap(([name, data]) => {
      const n = enc.encode(name)
      const h = new DataView(new ArrayBuffer(30))
      h.setUint32(0, 0x04034b50, true)
      h.setUint16(4, 20, true)
      h.setUint32(18, data.length, true)
      h.setUint32(22, data.length, true)
      h.setUint16(26, n.length, true)
      return [new Uint8Array(h.buffer), n, data]
    })
    const out = new Uint8Array(parts.reduce((t, p) => t + p.length, 0))
    let at = 0
    for (const p of parts) {
      out.set(p, at)
      at += p.length
    }
    return out
  }
  const xml = (s: string) => new TextEncoder().encode(s)
  // openpyxl's order: the big sheet before the workbook, the content types last (past the 1 MiB prefix).
  const openpyxl = (withContentTypes: boolean) => zipOf([
    ['docProps/app.xml', xml('<Properties/>')],
    ['docProps/core.xml', xml('<cp:coreProperties/>')],
    ['xl/theme/theme1.xml', xml('<a:theme/>')],
    ['xl/worksheets/sheet1.xml', new Uint8Array(1_600_000).fill(0x78)],
    ['xl/styles.xml', xml('<styleSheet/>')],
    ['xl/workbook.xml', xml('<workbook/>')],
    ['_rels/.rels', xml('<Relationships/>')],
    ...(withContentTypes ? [['[Content_Types].xml', xml('<Types/>')] as [string, Uint8Array]] : []),
  ])
  /** The bytes in pieces of an odd size, so headers straddle pieces. */
  const pieces = (b: Uint8Array, size = 4099) => {
    let at = 0
    return new ReadableStream<Uint8Array>({
      pull(c) {
        if (at >= b.length) return c.close()
        c.enqueue(b.slice(at, at + size))
        at += size
      },
    }, { highWaterMark: 0 })
  }
  const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  it('past 1 MiB with the content types last: kept as xlsx', async () => {
    const b = openpyxl(true)
    expect(b.length).toBeGreaterThan(SNIFF_PREFIX_BYTES)
    const k = key()
    expect(await streamFile(request(pieces(b), b.length), 'report.xlsx', { max: MAX, textMax: MAX, put: r2Put(k) })).toMatchObject({ contentType: XLSX, bytes: b.length })
    expect((await env.FILES.head(k))?.httpMetadata?.contentType).toBe(XLSX)
  })
  it('the same without [Content_Types].xml: refused, nothing in R2', async () => {
    const b = openpyxl(false)
    const k = key()
    expect(await streamFile(request(pieces(b), b.length), 'report.xlsx', { max: MAX, textMax: MAX, put: r2Put(k) })).toEqual({ refused: 'type_not_allowed' })
    expect(await env.FILES.head(k)).toBeNull()
  })
})

describe('a body whose read fails (a client that went away)', () => {
  it('the error is rethrown and the put is not left open', async () => {
    let at = 0
    const broken = new ReadableStream<Uint8Array>({
      pull(c) {
        if (at >= 2 * MiB) return c.error(new Error('client gone'))
        at += CHUNK
        c.enqueue(new Uint8Array(CHUNK).fill(0x64))
      },
    }, { highWaterMark: 0 })
    let settled = false
    const put: FilePut = async body => {
      try {
        await new Response(body).arrayBuffer()
      } finally {
        settled = true
      }
    }
    await expect(streamFile(request(broken, 3 * MiB), 'd.txt', { max: MAX, textMax: MAX, put })).rejects.toThrow()
    expect(settled).toBe(true)
  })
})

describe('the last chunk waits for every check (failures 2, 3, 4)', () => {
  // A store that commits once it has the declared bytes, without waiting for the stream's end: a refusal found at the
  // body's end must still come before the last bytes reach it.
  const eagerPut = (length: number) => {
    const c = { got: 0, committed: false }
    const put: FilePut = async body => {
      const r = body.getReader()
      while (c.got < length) {
        const { done, value } = await r.read()
        if (done) break
        c.got += value.byteLength
      }
      if (c.got === length) c.committed = true
    }
    return { c, put }
  }
  const cases: [string, () => { stream: ReadableStream<Uint8Array> }, string | undefined, string][] = [
    ['a UTF-8 sequence cut by the body end', () => source(2 * MiB, i => (i === 2 * MiB - 1 ? 0xe2 : 0x64)), undefined, 'type_not_allowed'],
    ['a wrong claimed hash', () => source(2 * MiB, () => 0x64), 'c'.repeat(64), 'hash'],
    ['an extra chunk after exactly the declared length', () => source(2 * MiB, () => 0x64, CHUNK, new Uint8Array([0x64])), undefined, 'length_mismatch'],
  ]
  for (const [name, make, sha256, refused] of cases) {
    it(`${name}: refused before the store has every byte`, async () => {
      const { c, put } = eagerPut(2 * MiB)
      expect(await streamFile(request(make().stream, 2 * MiB), 'd.txt', { max: MAX, textMax: MAX, sha256, put })).toEqual({ refused })
      expect(c.committed).toBe(false)
    })
  }
})

describe('the claimed hash and a failed write (failures 4, 5)', () => {
  it('a wrong claimed hash past the prefix: refused, nothing in R2; the right one is kept', async () => {
    const wrong = key()
    const put = (k: string, sha256: string): FilePut => (body, contentType) => env.FILES.put(k, body, { sha256, httpMetadata: { contentType } })
    const bad = 'a'.repeat(64)
    expect(await streamFile(request(source(2 * MiB, () => 0x64).stream, 2 * MiB), 'd.txt', { max: MAX, textMax: MAX, sha256: bad, put: put(wrong, bad) })).toEqual({ refused: 'hash' })
    expect(await env.FILES.head(wrong)).toBeNull()
    const right = key()
    expect(await streamFile(request(source(2 * MiB, () => 0x64).stream, 2 * MiB), 'd.txt', { max: MAX, textMax: MAX, sha256: SHA_2MIB_D, put: put(right, SHA_2MIB_D) }))
      .toEqual({ contentType: 'text/plain', sha256: SHA_2MIB_D, bytes: 2 * MiB })
    expect((await env.FILES.head(right))?.size).toBe(2 * MiB)
  })
  it('a put that fails mid-body is answered as failed, with its error', async () => {
    const boom = new Error('r2 down')
    const put: FilePut = async body => {
      const r = body.getReader()
      await r.read()
      await r.cancel()
      throw boom
    }
    const r = await streamFile(request(source(2 * MiB, () => 0x64).stream, 2 * MiB), 'd.txt', { max: MAX, textMax: MAX, put })
    expect(r).toEqual({ failed: boom })
  })
  it('a put that fails at once, on a small body', async () => {
    const boom = new Error('r2 down')
    expect(await streamFile(request('a,1\n', 4), 'a.csv', { max: MAX, textMax: MAX, put: async () => { throw boom } })).toEqual({ failed: boom })
  })
  it('an empty body is kept (literal hash of nothing)', async () => {
    const k = key()
    expect(await streamFile(request(null, 0), 'e.txt', { max: MAX, textMax: MAX, put: r2Put(k) }))
      .toEqual({ contentType: 'text/plain', sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', bytes: 0 })
    expect((await env.FILES.head(k))?.size).toBe(0)
  })
})

describe('HTML and SVG are kept as made safe (failure 6, S-20)', () => {
  const META_P_SHA = '964dbaf6559f0d790d98c2d7e0daba3b9ebb71e2229bbab745f7b0c791925d08'
  const P_SHA = '0a4735281db700223af63abc387c351f64ea6961a1ef955631df08d96169e772'
  const CLEAN_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1"/></svg>'
  const CLEAN_SVG_SHA = 'bf51d68275a0d383d09f89545ba447ce07f1b73c845d0a29862ed25292490bc5'
  const text = async (k: string) => (await (await env.FILES.get(k))!.text())

  it('an HTML upload is stored with the no-network CSP as its first tag; the hash and size answered are the stored bytes\'', async () => {
    const k = key()
    const stored = `${HTML_STAMP}<p>hi</p>`
    expect(await streamFile(request('<p>hi</p>', 9), 'page.html', { max: MAX, textMax: MAX, sha256: P_SHA, put: r2Put(k) }))
      .toEqual({ contentType: 'text/html', sha256: META_P_SHA, bytes: stored.length })
    expect(await text(k)).toBe(stored)
    expect((await env.FILES.head(k))?.httpMetadata?.contentType).toBe('text/html')
  })

  it('an SVG upload is stored cleaned: no script, no handler', async () => {
    const k = key()
    const sent = '<svg onload="x"><script>alert(1)</script><rect width="1"/></svg>'
    expect(await streamFile(request(sent, sent.length), 'logo.svg', { max: MAX, textMax: MAX, put: r2Put(k) })).toEqual({ contentType: 'image/svg+xml', sha256: CLEAN_SVG_SHA, bytes: CLEAN_SVG.length })
    expect(await text(k)).toBe(CLEAN_SVG)
  })

  it('a long SVG (past the sniffed prefix) is read whole and cleaned to its end', async () => {
    const k = key()
    const sent = `<svg>${'<rect width="1"/>'.repeat(80_000)}<script>alert(1)</script></svg>`
    expect(sent.length).toBeGreaterThan(SNIFF_PREFIX_BYTES)
    const r = await streamFile(request(sent, sent.length), 'big.svg', { max: MAX, textMax: MAX, put: r2Put(k) })
    expect(r).toMatchObject({ contentType: 'image/svg+xml' })
    const stored = await text(k)
    expect(stored).not.toContain('script')
    expect(stored.endsWith('<rect width="1"/></svg>')).toBe(true)
  })

  it('exact (the runner\'s save): a file already safe is kept as sent under its hash; one that is not is refused, nothing in R2', async () => {
    const stored = `${HTML_STAMP}<p>hi</p>`
    const put = (k: string, sha256: string): FilePut => (body, contentType) => env.FILES.put(k, body, { sha256, httpMetadata: { contentType } })
    const ok = key()
    expect(await streamFile(request(stored, stored.length), 'page.html', { max: MAX, textMax: MAX, sha256: META_P_SHA, exact: true, put: put(ok, META_P_SHA) }))
      .toEqual({ contentType: 'text/html', sha256: META_P_SHA, bytes: stored.length })
    const bad = key()
    expect(await streamFile(request('<p>hi</p>', 9), 'page.html', { max: MAX, textMax: MAX, sha256: P_SHA, exact: true, put: put(bad, P_SHA) })).toEqual({ refused: 'type_not_allowed' })
    expect(await env.FILES.head(bad)).toBeNull()
    const svg = key()
    expect(await streamFile(request('<svg onload="x"/>', 17), 'a.svg', { max: MAX, textMax: MAX, exact: true, put: r2Put(svg) })).toEqual({ refused: 'type_not_allowed' })
    expect(await env.FILES.head(svg)).toBeNull()
  })

  // #914 merge review: `exact` compared decoded strings, and the decoder drops a UTF-8 BOM, so a BOM page passed and reached
  // `put` three bytes short of the length and hash it was sent under (R2 then refused the save with a 502).
  it('exact: a stamped HTML body with a UTF-8 BOM is refused and never reaches put', async () => {
    const body = enc.encode(`\uFEFF${HTML_STAMP}<p>hi</p>`)
    expect(body.length).toBe(enc.encode(`${HTML_STAMP}<p>hi</p>`).length + 3)
    const { c, put } = countingPut({ pulled: 0 })
    expect(await streamFile(request(body, body.length), 'page.html', { max: MAX, textMax: MAX, exact: true, put })).toEqual({ refused: 'type_not_allowed' })
    expect(c.calls).toBe(0)
  })

  it('exact, a body past the sniff prefix: stamped is kept over 1 MiB, unstamped is refused, nothing written', async () => {
    const fill = 'x'.repeat(MiB + 200_000)
    const stamped = enc.encode(`${HTML_STAMP}<p>${fill}`)
    expect(stamped.length).toBeGreaterThan(SNIFF_PREFIX_BYTES)
    const k = key()
    expect(await streamFile(request(stamped, stamped.length), 'long.html', { max: MAX, textMax: MAX, exact: true, put: r2Put(k) }))
      .toMatchObject({ contentType: 'text/html', bytes: stamped.length })
    expect((await env.FILES.head(k))?.size).toBe(stamped.length)
    const bare = enc.encode(`<p>${fill}`)
    const { c, put } = countingPut({ pulled: 0 })
    expect(await streamFile(request(bare, bare.length), 'long.html', { max: MAX, textMax: MAX, exact: true, put })).toEqual({ refused: 'type_not_allowed' })
    expect(c.calls).toBe(0)
  })

  it('the cap after making it safe is the smallest of the caps: a stamp that takes a body past textMax or max is refused', async () => {
    const body = enc.encode(`<p>${'x'.repeat(2000)}`)
    for (const caps of [{ max: MAX, textMax: body.length + 10 }, { max: body.length + 10, textMax: MAX }]) {
      const { c, put } = countingPut({ pulled: 0 })
      expect(await streamFile(request(body, body.length), 'p.html', { ...caps, put })).toEqual({ refused: 'too_large' })
      expect(c.calls).toBe(0)
    }
  })

  it('a wrong claimed hash, an SVG whose root is not svg, and a short body: refused, nothing in R2', async () => {
    for (const [body, name, length, sha256, refused] of [
      ['<p>hi</p>', 'p.html', 9, 'a'.repeat(64), 'hash'],
      ['<!DOCTYPE svg><html><script>x</script></html>', 'p.svg', 45, undefined, 'type_not_allowed'],
      ['<p>hi</p>', 'p.html', 10, undefined, 'length_mismatch'],
    ] as const) {
      const k = key()
      expect(await streamFile(request(body, length), name, { max: MAX, textMax: MAX, ...(sha256 ? { sha256 } : {}), put: r2Put(k) }), name).toEqual({ refused })
      expect(await env.FILES.head(k)).toBeNull()
    }
  })

  // Review round 1 (Neon): the cap held only for the body as sent; made safe, an SVG of `&` grew five times and an
  // HTML file at the cap went past it with its stamp, past what a Library row may record.
  it('a body under the cap that making it safe takes past it is refused as too large, nothing in R2', async () => {
    const atCap = `<p>${'x'.repeat(MARKUP_MAX_BYTES - 3)}`
    const amps = `<svg>${'&'.repeat(1_100_000)}</svg>`
    for (const [body, name] of [[atCap, 'edge.html'], [amps, 'amps.svg']] as const) {
      const k = key()
      expect(await streamFile(request(body, body.length), name, { max: MAX, textMax: MAX, put: r2Put(k) }), name).toEqual({ refused: 'too_large' })
      expect(await env.FILES.head(k)).toBeNull()
    }
  })

  it('an HTML body over the 5 MiB markup cap is refused before the put starts', async () => {
    const len = 5 * MiB + 1
    const src = source(len, text2(0, [...new TextEncoder().encode('<html>')]))
    const { c, put } = countingPut(src)
    expect(await streamFile(request(src.stream, len), 'big.html', { max: MAX, textMax: MAX, put })).toEqual({ refused: 'too_large' })
    expect(c.calls).toBe(0)
    expect(src.pulled).toBeLessThanOrEqual(SNIFF_PREFIX_BYTES + CHUNK)
  })

  it('markup stays under textMax too (S-16): an HTML body over it is refused before the put starts', async () => {
    const len = 2 * MiB
    const src = source(len, text2(0, [...new TextEncoder().encode('<html>')]))
    const { c, put } = countingPut(src)
    expect(await streamFile(request(src.stream, len), 'big.html', { max: MAX, textMax: MiB, put })).toEqual({ refused: 'too_large' })
    expect(c.calls).toBe(0)
  })
})

const text2 = (at: number, bytes: number[]) => (i: number) => (i >= at && i < at + bytes.length ? bytes[i - at]! : 0x64)
