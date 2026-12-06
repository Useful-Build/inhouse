// A seeded `crypto.getRandomValues` for the outbox's property files, so a run replays from its seed. Every id the
// product makes there comes from random bytes (an action's, an item's, a grant's, a member's, a write's stamp), and
// choices break ties by id: decide.ts picks among the grants that cover a call by id, and the files' own steps aim at
// the oldest row by `created_at_ms, id` when rows share a clock tick. With real random bytes, one seed drew the same
// steps and ran them differently (a planted fault caught on one run and missed on the next).
// `seedRandom(key)` restarts the bytes from `key` (a run's own inputs), so a run is a function of its inputs: PROP_SEED
// replays a file, a property's counterexample replays alone, and shrinking reruns what it shrank.
// The last 4 bytes of a draw of 8 or more are a count across the file instead, so no two ids in a file ever match, even
// for two runs with the same inputs over rows a run doesn't clear (members). Ids still order by the run's own bytes: a
// 16-byte id's first 12 bytes are its first 16 base64url characters.
import { afterAll, beforeAll } from 'vitest'

let state: [number, number, number, number] = [0, 0, 0, 0]
let count = 0

/** cyrb128: four 32-bit words from a string. */
function hash(key: string): [number, number, number, number] {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762
  for (let i = 0; i < key.length; i++) {
    const k = key.charCodeAt(i)
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067)
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233)
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213)
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179)
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067)
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233)
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213)
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179)
  h1 ^= h2 ^ h3 ^ h4
  return [h1 >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0]
}

/** sfc32: the next 32-bit word of the stream. */
function next(): number {
  let [a, b, c, d] = state
  const t = (((a + b) | 0) + d) | 0
  d = (d + 1) | 0
  a = b ^ (b >>> 9)
  b = (c + (c << 3)) | 0
  c = (c << 21) | (c >>> 11)
  c = (c + t) | 0
  state = [a, b, c, d]
  return t >>> 0
}

/** Restarts the stream from `key`. */
export function seedRandom(key: string): void {
  state = hash(key)
  for (let i = 0; i < 15; i++) next()
}

function fill<T extends ArrayBufferView | null>(array: T): T {
  if (array === null) throw new TypeError('getRandomValues: no array')
  const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength)
  const own = bytes.length >= 8 ? bytes.length - 4 : bytes.length
  for (let i = 0; i < own; i += 4) {
    let w = next()
    for (let j = i; j < Math.min(i + 4, own); j++) {
      bytes[j] = w & 0xff
      w >>>= 8
    }
  }
  if (own < bytes.length) {
    count = (count + 1) >>> 0
    new DataView(bytes.buffer, bytes.byteOffset + own, 4).setUint32(0, count)
  }
  return array
}

/**
 * For the whole file: `crypto.getRandomValues` draws from the stream, which starts from `key` until a run reseeds it.
 * Set as the object's own property, not a spy: the files' `vi.restoreAllMocks()` would take a spy away mid-file.
 */
export function seededRandomForFile(key: string): void {
  beforeAll(() => {
    if (Object.hasOwn(crypto, 'getRandomValues')) throw new Error('seededRandomForFile: crypto.getRandomValues is already replaced')
    seedRandom(key)
    Object.defineProperty(crypto, 'getRandomValues', { value: fill, configurable: true, writable: true })
  })
  afterAll(() => {
    Reflect.deleteProperty(crypto, 'getRandomValues')
  })
}
