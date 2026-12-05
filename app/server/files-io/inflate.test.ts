// The image walk's zlib inflater (inflate.ts), in the Workers runtime against its own `CompressionStream` and
// `DecompressionStream`. Ways it can fail, written first:
//  1. it gives back other bytes than were compressed (a stored, fixed or dynamic block decoded wrong, a back-reference
//     copied wrong across its own output);
//  2. a bomb grows its output past `max`, or past it by any byte at all;
//  3. a stream that isn't a whole, valid zlib stream is read as one.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { InflateBad, InflateCap, inflateZlib } from './inflate.ts'
import { bytes, concat, noise, zlib } from './testing/images.ts'

const hex = (s: string) => Uint8Array.from(s.match(/../g)!, h => parseInt(h, 16))
const outcome = (f: () => unknown) => {
  try {
    f()
    return 'ok'
  } catch (e) {
    if (e instanceof InflateCap) return 'cap'
    if (e instanceof InflateBad) return 'bad'
    throw e
  }
}
/** A stored-block zlib stream of `data`, written by hand, so the block count and an empty block are chosen here. */
function stored(data: Uint8Array, atLeast = 1): Uint8Array {
  const blocks = Math.max(atLeast, Math.ceil(data.length / 65_535))
  const parts: (Uint8Array | number[])[] = [[0x78, 0x01]]
  const per = Math.ceil(data.length / blocks) || 0
  for (let b = 0; b < blocks; b++) {
    const piece = data.subarray(b * per, (b + 1) * per)
    parts.push([b === blocks - 1 ? 1 : 0, piece.length & 255, piece.length >> 8, ~piece.length & 255, (~piece.length >> 8) & 255], piece)
  }
  let a = 1
  let s = 0
  for (const x of data) {
    a = (a + x) % 65521
    s = (s + a) % 65521
  }
  parts.push([(s >> 8) & 255, s & 255, (a >> 8) & 255, a & 255])
  return concat(...parts)
}

describe('round trips (failure 1)', () => {
  /** Data that compresses in every way: runs, repeats near and far, text, noise and their mixes. */
  const data = fc.oneof(
    fc.uint8Array({ maxLength: 4000 }),
    fc.array(fc.tuple(fc.integer({ min: 0, max: 255 }), fc.integer({ min: 1, max: 600 })), { maxLength: 40 })
      .map(runs => new Uint8Array(runs.flatMap(([b, n]) => Array(n).fill(b)))),
    fc.tuple(fc.string({ maxLength: 60 }), fc.integer({ min: 1, max: 400 })).map(([s, n]) => bytes(s.repeat(n))),
    fc.tuple(fc.nat(), fc.integer({ min: 0, max: 70_000 })).map(([seed, n]) => noise(n, seed + 1)),
  )
  test.prop([data])('inflate(compress(x)) is x, and agrees with DecompressionStream', async x => {
    const z = await zlib(x)
    expect(inflateZlib(z, x.length)).toEqual(x)
    const native = new Uint8Array(await new Response(new Blob([z as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer())
    expect(native).toEqual(x)
  })

  it('stored blocks, one and several, empty included', () => {
    for (const x of [new Uint8Array(0), bytes('hello'), noise(70_000, 2)]) {
      expect(inflateZlib(stored(x), x.length)).toEqual(x)
      expect(inflateZlib(stored(x, 3), x.length)).toEqual(x)
    }
  })

  it('a long text and 3 MiB of one byte (back-references over their own output)', async () => {
    for (const x of [bytes('The quick brown fox jumps over the lazy dog. '.repeat(5000)), new Uint8Array(3 * 1_048_576).fill(7)]) {
      expect(inflateZlib(await zlib(x), x.length)).toEqual(x)
    }
  })
})

describe('the cap (failure 2)', () => {
  it('output of exactly max is given; one byte more is refused', async () => {
    const x = noise(10_000, 3)
    const z = await zlib(x)
    expect(inflateZlib(z, 10_000)).toEqual(x)
    expect(outcome(() => inflateZlib(z, 9_999))).toBe('cap')
    expect(outcome(() => inflateZlib(stored(x), 9_999))).toBe('cap')
  })

  it('a 512 MiB bomb (about 520 KB) stops at a 4 MiB cap, its buffer never past it', async () => {
    const zeros = new Uint8Array(1_048_576)
    const z = new Uint8Array(await new Response(new ReadableStream({
      start(c) {
        for (let i = 0; i < 512; i++) c.enqueue(zeros)
        c.close()
      },
    }).pipeThrough(new CompressionStream('deflate'))).arrayBuffer())
    expect(z.length).toBeLessThan(600_000)
    expect(outcome(() => inflateZlib(z, 4 * 1_048_576))).toBe('cap')
    // The bound is the buffer: max is its largest size, and a cap of 4 MiB gives back 4 MiB of the same bomb's prefix.
    const prefix = await zlib(new Uint8Array(4 * 1_048_576))
    expect(inflateZlib(prefix, 4 * 1_048_576).length).toBe(4 * 1_048_576)
  })
})

describe('streams that are not whole and valid are refused (failure 3)', () => {
  it.each<[string, () => Promise<Uint8Array>, string?]>([
    ['not zlib at all', async () => bytes('not zlib at all')],
    ['a wrong method in the header', async () => concat([0x79, 0x01], (await zlib(bytes('hello world'))).subarray(2))],
    ['a header that fails its check', async () => concat([0x78, 0x02], (await zlib(bytes('hello world'))).subarray(2))],
    ['a preset dictionary (0x7820 passes the header check)', async () => concat([0x78, 0x20], (await zlib(bytes('hello'))).subarray(2))],
    ['a wrong Adler-32', async () => {
      const z = await zlib(bytes('hello world'))
      z[z.length - 1]! ^= 1
      return z
    }],
    ['cut short in the data', async () => (await zlib(noise(5000, 4))).subarray(0, 2000)],
    ['cut short in the Adler-32', async () => (await zlib(bytes('hello world'))).slice(0, -2)],
    ['bytes after the stream', async () => concat(await zlib(bytes('hello world')), [0])],
    ['block type 3', async () => new Uint8Array([0x78, 0x01, 0x07, 0, 0, 0, 0, 1])],
    ['a stored block whose length check fails', async () => new Uint8Array([0x78, 0x01, 0x01, 5, 0, 0, 0, 1, 2, 3, 4, 5, 0, 0, 0, 0])],
    ['a back-reference before the start', async () => new Uint8Array([0x78, 0x01, 0x03, 0x02, 0x00, 0, 0, 0, 1])],
    // Fable's streams for the dynamic-header and code branches (review of #945), each refused by zlib too.
    ['HLIT of 287', async () => hex('789cf5e081080000000020f85b3f00000001'), 'too many codes'],
    ['HDIST of 31', async () => hex('789c05fe81080000000020f85b3f00000001'), 'too many codes'],
    ['an over-subscribed code length code', async () => hex('789c05e0810400000000100000000001'), 'over-subscribed code'],
    ['a repeat (16) with no length before it', async () => hex('789c05e0850c00000000300400000001'), 'repeat with nothing before'],
    ['a repeat (18) past the last length', async () => hex('789c05e081080000000020f8fb0300000001'), 'too many lengths'],
    ['no end-of-block code', async () => hex('789c05e081080000000020ec4fdd00000001'), 'no end-of-block code'],
    ['an over-subscribed literal code', async () => hex('789c05e081080000000020bcbff40300000001'), 'over-subscribed code'],
    ['length code 286', async () => hex('789c4b1c0300000001'), 'bad length code'],
    // The fixed distance code has 30 symbols, so code 30 isn't in it: refused as a code it can't decode.
    ['distance code 30', async () => hex('789c4b043e00000001'), 'bad code'],
    ['empty stored blocks with no final one', async () => hex('789c000000ffff000000ffff000000ffff00000001'), 'cut short'],
  ])('%s', async (_label, make, why) => {
    const z = await make()
    expect(outcome(() => inflateZlib(z, 1_048_576))).toBe('bad')
    // Where a reason is named, the stream reaches that branch, not an earlier one.
    if (why) expect(() => inflateZlib(z, 1_048_576)).toThrow(`inflate: ${why}`)
  })

  test.prop([fc.nat(), fc.uint8Array({ minLength: 1, maxLength: 3000 })])('a stream cut anywhere is refused, never read short', async (where, x) => {
    const z = await zlib(x)
    expect(outcome(() => inflateZlib(z.subarray(0, where % z.length), x.length))).toBe('bad')
  })
})
