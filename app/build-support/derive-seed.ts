// Each property's own seed, derived from the run's one seed (#968 review H1): the run's seed replays the whole run, and
// no two properties draw the same inputs because they ran in the same run. Pure: build-support/prop-seed.ts calls it
// for every property, keyed by its file, its test and its place among that test's properties.

/** A 32-bit fast-check seed from the run's seed and a property's key and index (FNV-1a over the three). */
export function deriveSeed(runSeed: number, key: string, index: number): number {
  let h = 0x811c9dc5
  for (const ch of `${runSeed}\u0000${key}\u0000${index}`) {
    h ^= ch.codePointAt(0)!
    h = Math.imul(h, 0x01000193)
  }
  return h | 0
}
