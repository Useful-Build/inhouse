// build-support/prop-seed.ts (#968 review H1): each property draws from its own seed, derived from the run's one seed,
// so two properties in one test draw different inputs and the run's seed replays both.
import { it as fcIt } from '@fast-check/vitest'
import fc from 'fast-check'
import { describe, expect, inject, it } from 'vitest'
import { deriveSeed } from './derive-seed.ts'

/** The first `n` integers one property draws, read through fc.assert as a test runs it. */
function drawnBy(n: number): number[] {
  const seen: number[] = []
  fc.assert(fc.property(fc.integer(), v => { seen.push(v); return true }), { numRuns: n })
  return seen
}

// A fixed test from @fast-check/vitest runs its body `numRuns ?? 1` times (its global count), with beforeEach once: it
// must run once in every tier, the deep tier's shares included (deep.yml's first run ran each 100 times).
let fixedBodies = 0
describe('a fixed test from @fast-check/vitest (build-support/prop-seed.ts sets no global count)', () => {
  fcIt('a fixed test, no .prop', () => { fixedBodies++ })
  it('ran its body once, and fast-check has no global count', () => {
    expect(fixedBodies).toBe(1)
    expect(fc.readConfigureGlobal().numRuns).toBeUndefined()
  })
})

describe('each property\'s seed (build-support/prop-seed.ts)', () => {
  it('two properties back to back in one test draw different inputs, each from a seed the run\'s seed derives', () => {
    const first = drawnBy(20)
    const second = drawnBy(20)
    expect(first).not.toEqual(second)
    // The same run seed derives the same two seeds (this file, this test, its 1st and 2nd property): the run's seed
    // replays both.
    const runSeed = Number((inject as (key: string) => unknown)('propSeed'))
    const key = `build-support/prop-seed.test.ts\u0000${expect.getState().currentTestName}`
    expect(fc.sample(fc.integer(), { seed: deriveSeed(runSeed, key, 0), numRuns: 20 })).toEqual(first)
    expect(fc.sample(fc.integer(), { seed: deriveSeed(runSeed, key, 1), numRuns: 20 })).toEqual(second)
  })

  it('a seed depends on the run\'s seed, the key and the index, and is a 32-bit integer', () => {
    const seeds = [deriveSeed(1, 'a', 0), deriveSeed(1, 'a', 1), deriveSeed(1, 'b', 0), deriveSeed(2, 'a', 0)]
    expect(new Set(seeds).size).toBe(4)
    expect(deriveSeed(1, 'a', 0)).toBe(deriveSeed(1, 'a', 0))
    for (const s of seeds) expect(s).toBe(s | 0)
  })
})
