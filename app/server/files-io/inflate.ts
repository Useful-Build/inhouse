// A zlib stream (RFC 1950 around RFC 1951 deflate) inflated synchronously into at most `max` bytes, for the image text
// walk (image-text.ts). Written here, not `DecompressionStream`: workerd's inflates a whole write before the first read
// and has no backpressure, so its output can only be bounded by feeding it in slices and draining each before the next,
// which rests on the runtime's event order (#945: with the timer made to win, a bomb went in whole). This one writes
// each byte into a buffer that never grows past `max`, so a bomb stops at the cap exactly, whatever the runtime does.
//
// Errors: `InflateCap` past `max`, `InflateBad` for a stream that isn't a whole, valid zlib stream (a bad header, a
// preset dictionary, a bad block, a distance before the start, a cut stream, a wrong Adler-32 or bytes after it).

export class InflateCap extends Error {
  constructor() {
    super('inflate: past the cap')
    this.name = 'InflateCap'
  }
}
export class InflateBad extends Error {
  constructor(why: string) {
    super(`inflate: ${why}`)
    this.name = 'InflateBad'
  }
}

/** A canonical Huffman code as counts of codes per length (1 to 15) and the symbols in code order. */
interface Tree {
  counts: Uint16Array
  symbols: Uint16Array
}

function tree(lengths: Uint8Array): Tree {
  const counts = new Uint16Array(16)
  for (const l of lengths) counts[l]!++
  counts[0] = 0
  // An over-subscribed code can't be decoded; an incomplete one is allowed (a single distance code is common).
  let left = 1
  for (let len = 1; len < 16; len++) {
    left = left * 2 - counts[len]!
    if (left < 0) throw new InflateBad('over-subscribed code')
  }
  const offsets = new Uint16Array(16)
  for (let len = 1; len < 15; len++) offsets[len + 1] = offsets[len]! + counts[len]!
  const symbols = new Uint16Array(lengths.length)
  for (let s = 0; s < lengths.length; s++) if (lengths[s]) symbols[offsets[lengths[s]!]!++] = s
  return { counts, symbols }
}

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258]
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0]
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577]
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13]
/** The order the code length code lengths come in (RFC 1951 3.2.7). */
const CLEN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]

const FIXED_LIT = tree(Uint8Array.from({ length: 288 }, (_, s) => (s < 144 ? 8 : s < 256 ? 9 : s < 280 ? 7 : 8)))
const FIXED_DIST = tree(new Uint8Array(30).fill(5))

export function inflateZlib(data: Uint8Array, max: number): Uint8Array {
  if (data.length < 6) throw new InflateBad('too short')
  const [cmf, flg] = [data[0]!, data[1]!]
  if ((cmf & 15) !== 8 || cmf >> 4 > 7 || ((cmf << 8) | flg) % 31 !== 0) throw new InflateBad('bad header')
  if (flg & 0x20) throw new InflateBad('preset dictionary')

  let pos = 2
  let bitBuf = 0
  let bitCount = 0
  const bits = (n: number): number => {
    while (bitCount < n) {
      if (pos >= data.length) throw new InflateBad('cut short')
      bitBuf |= data[pos++]! << bitCount
      bitCount += 8
    }
    const v = bitBuf & ((1 << n) - 1)
    bitBuf >>>= n
    bitCount -= n
    return v
  }
  const decode = (t: Tree): number => {
    let code = 0
    let first = 0
    let index = 0
    for (let len = 1; len < 16; len++) {
      code |= bits(1)
      const count = t.counts[len]!
      if (code - first < count) return t.symbols[index + code - first]!
      index += count
      first = (first + count) << 1
      code <<= 1
    }
    throw new InflateBad('bad code')
  }

  let out = new Uint8Array(Math.min(max, Math.max(1024, data.length * 4)))
  let n = 0
  const room = (k: number) => {
    if (n + k > max) throw new InflateCap()
    if (n + k > out.length) {
      const grown = new Uint8Array(Math.min(max, Math.max(n + k, out.length * 2)))
      grown.set(out.subarray(0, n))
      out = grown
    }
  }

  for (let final = 0; !final; ) {
    final = bits(1)
    const type = bits(2)
    if (type === 0) {
      bitBuf = 0
      bitCount = 0
      if (pos + 4 > data.length) throw new InflateBad('cut short')
      const len = data[pos]! | (data[pos + 1]! << 8)
      const nlen = data[pos + 2]! | (data[pos + 3]! << 8)
      pos += 4
      if ((len ^ 0xffff) !== nlen) throw new InflateBad('bad stored length')
      if (pos + len > data.length) throw new InflateBad('cut short')
      room(len)
      out.set(data.subarray(pos, pos + len), n)
      n += len
      pos += len
      continue
    }
    let lit: Tree
    let dist: Tree
    if (type === 1) [lit, dist] = [FIXED_LIT, FIXED_DIST]
    else if (type === 2) {
      const hlit = bits(5) + 257
      const hdist = bits(5) + 1
      const hclen = bits(4) + 4
      if (hlit > 286 || hdist > 30) throw new InflateBad('too many codes')
      const clens = new Uint8Array(19)
      for (let i = 0; i < hclen; i++) clens[CLEN_ORDER[i]!] = bits(3)
      const clTree = tree(clens)
      const lengths = new Uint8Array(hlit + hdist)
      for (let i = 0; i < lengths.length; ) {
        const sym = decode(clTree)
        if (sym < 16) lengths[i++] = sym
        else {
          const [value, repeat] = sym === 16
            ? (i === 0 ? (() => { throw new InflateBad('repeat with nothing before') })() : [lengths[i - 1]!, 3 + bits(2)])
            : sym === 17 ? [0, 3 + bits(3)] : [0, 11 + bits(7)]
          if (i + repeat > lengths.length) throw new InflateBad('too many lengths')
          lengths.fill(value, i, i + repeat)
          i += repeat
        }
      }
      if (lengths[256] === 0) throw new InflateBad('no end-of-block code')
      lit = tree(lengths.subarray(0, hlit))
      dist = tree(lengths.subarray(hlit))
    } else throw new InflateBad('bad block type')

    for (;;) {
      const sym = decode(lit)
      if (sym < 256) {
        room(1)
        out[n++] = sym
      } else if (sym === 256) break
      else {
        const li = sym - 257
        if (li >= 29) throw new InflateBad('bad length code')
        const len = LENGTH_BASE[li]! + bits(LENGTH_EXTRA[li]!)
        const di = decode(dist)
        if (di >= 30) throw new InflateBad('bad distance code')
        const d = DIST_BASE[di]! + bits(DIST_EXTRA[di]!)
        if (d > n) throw new InflateBad('distance before the start')
        room(len)
        for (let k = 0; k < len; k++, n++) out[n] = out[n - d]!
      }
    }
  }

  // The Adler-32 of the output follows, byte-aligned, and nothing after it.
  if (pos + 4 !== data.length) throw new InflateBad(pos + 4 > data.length ? 'cut short' : 'bytes after the stream')
  let a = 1
  let b = 0
  for (let i = 0; i < n; i += 5552) {
    for (let j = i; j < Math.min(n, i + 5552); j++) {
      a += out[j]!
      b += a
    }
    a %= 65521
    b %= 65521
  }
  const want = ((data[pos]! << 24) >>> 0) + (data[pos + 1]! << 16) + (data[pos + 2]! << 8) + data[pos + 3]!
  if (((b << 16) | a) >>> 0 !== want) throw new InflateBad('wrong Adler-32')
  return out.subarray(0, n)
}
