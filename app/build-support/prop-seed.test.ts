// build-support/prop-seed.ts: each property draws from its own seed, derived from the run's one seed,
// so two properties in one test draw different inputs and the run's seed replays both.
import { it as fcIt } from '@fast-check/vitest'
import fc from 'fast-check'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { TestRunner, describe, expect, inject, it, test } from 'vitest'
import { budgetEnv, deriveSeed } from './derive-seed.ts'

/** The first `n` integers one property draws, read through fc.assert as a test runs it. */
function drawnBy(n: number): number[] {
  const seen: number[] = []
  fc.assert(fc.property(fc.integer(), v => { seen.push(v); return true }), { numRuns: n })
  return seen
}

// A fixed test from @fast-check/vitest runs its body `numRuns ?? 1` times (its global count), with beforeEach once: it
// must run once in every tier, the deep tier's shares included (deep.yml's first run ran each 100 times).
const FIXED = 'a fixed test from @fast-check/vitest (build-support/prop-seed.ts sets no global count)'
let fixedBodies = 0
describe(FIXED, () => {
  fcIt('a fixed test, no .prop', () => { fixedBodies++ })
  it('ran its body once, and fast-check has no global count', () => {
    expect(fixedBodies).toBe(1)
    expect(fc.readConfigureGlobal().numRuns).toBeUndefined()
  })
})

// @fast-check/vitest runs the beforeEach hooks again before every run of a property after the first, so the replay
// hook must register once per test, not once per run: a handler holds a stack, and a failing property that shrinks
// for long collected one per run until the worker ran out of heap. The run count is the point here, not a budget.
// Vitest clears a test's handler list when an attempt ends, so the count is read mid-test, on the last run.
function handlerCount(): number {
  const running = TestRunner.getCurrentTest()
  return (running as unknown as { onFailed?: unknown[] }).onFailed?.length ?? 0
}
const MANY_RUNS = 3_000
let manyCalls = 0
let manyHandlers = 0
const MANY = 'a passing property with a few thousand runs ends with one replay handler'
fcIt.prop([fc.integer()], { numRuns: MANY_RUNS })(MANY, () => {
  manyCalls++
  manyHandlers = handlerCount()
  return true
})
it(`${MANY}: the count at its last run`, () => {
  expect(manyCalls).toBe(MANY_RUNS)
  expect(manyHandlers).toBe(1)
})

const EACH_RUNS = 40
const eachHandlers = new Map<number, number>()
describe.each([1, 2])('a property inside describe.each, case %s', n => {
  fcIt.prop([fc.integer()], { numRuns: EACH_RUNS })(`case ${n} ends with one replay handler`, () => {
    eachHandlers.set(n, handlerCount())
    return true
  })
})
it('each case of a property inside describe.each ends with one replay handler', () => {
  expect([...eachHandlers.entries()].sort((a, b) => a[0] - b[0])).toEqual([[1, 1], [2, 1]])
})

// The same check in a deep share, from every run (a PR's and the queue's too): a nested run of the tests above at
// PROP_TIER=deep PROP_SHARE=3/10, so a global count put back only for the deep tier fails here, not only in the nightly.
// prop-seed.ts's own throw on a global numRuns is a backstop; this run catches the same regression through the body
// count. Pattern: build-support/unhandled-errors.test.ts.
const APP = fileURLToPath(new URL('..', import.meta.url))
const VITEST = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url))
const NESTED_MS = 120_000
it.skipIf(process.env.PROP_SEED_NESTED === '1')('in a deep share too (a nested run at PROP_TIER=deep PROP_SHARE=3/10)', () => {
  const env: Record<string, string | undefined> = { ...process.env, PROP_TIER: 'deep', PROP_SHARE: '3/10', PROP_SEED_NESTED: '1', NO_COLOR: '1', FORCE_COLOR: '0' }
  // The nested run's own budget, printed (vitest.config.ts prints it once a process tree), and nothing of this run's
  // outputs: no second budget, inventory or planted fault.
  for (const k of ['VITE_PROP_RUNS', 'TEST_INVENTORY_OUT', 'PLANTED_FAULT', 'PROP_BUDGET_PRINTED']) delete env[k]
  const r = spawnSync(process.execPath, [VITEST, 'run', '--project', 'node', 'build-support/prop-seed.test.ts', '-t', FIXED.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')], {
    cwd: APP, encoding: 'utf8', timeout: NESTED_MS, killSignal: 'SIGKILL', env,
  })
  const out = `${r.stdout}\n${r.stderr}`
  if (r.error || r.signal) throw new Error(`the nested run didn't finish inside ${NESTED_MS} ms (${r.signal ?? r.error?.message}):\n${out}`)
  expect(out).toContain('Property budget: deep tier, share 3 of 10.')
  expect(out).toMatch(/Tests {2}2 passed/)
  expect(r.status, out).toBe(0)
}, NESTED_MS + 30_000)

// A planted counterexample, run only inside the nested run below: its failure must end with the run's replay.
const PLANTED = 'a planted counterexample, run only by the nested run that checks its replay line'
it.runIf(process.env.PROP_SEED_PLANT === '1')(PLANTED, () => {
  fc.assert(fc.property(fc.integer(), v => v < 1_000), { numRuns: 1_000 })
})

it.skipIf(process.env.PROP_SEED_NESTED === '1')('a property\'s failure ends with the command that replays it', () => {
  const env: Record<string, string | undefined> = { ...process.env, PROP_SEED: '-1488903755', PROP_SEED_PLANT: '1', PROP_SEED_NESTED: '1', NO_COLOR: '1', FORCE_COLOR: '0' }
  for (const k of ['VITE_PROP_RUNS', 'PROP_TIER', 'PROP_SHARE', 'TEST_INVENTORY_OUT', 'PLANTED_FAULT', 'PROP_BUDGET_PRINTED']) delete env[k]
  // One reporter: on GitHub, Vitest adds a second that prints each error again, and the replay is counted below.
  const r = spawnSync(process.execPath, [VITEST, 'run', '--reporter=default', '--project', 'node', 'build-support/prop-seed.test.ts', '-t', PLANTED], {
    cwd: APP, encoding: 'utf8', timeout: NESTED_MS, killSignal: 'SIGKILL', env,
  })
  const out = `${r.stdout}\n${r.stderr}`
  if (r.error || r.signal) throw new Error(`the nested run didn't finish inside ${NESTED_MS} ms (${r.signal ?? r.error?.message}):\n${out}`)
  expect(r.status, out).toBe(1)
  expect(out).toContain('Property failed after')
  expect(out).toContain('Replay: PROP_SEED=-1488903755 npx vitest run --project node build-support/prop-seed.test.ts')
  expect(out.split('Replay: ').length - 1).toBe(1)
}, NESTED_MS + 30_000)

test('the replay names the budget a run had', () => {
  expect(budgetEnv({ tier: 'pr', share: { k: 1, n: 1 }, envRuns: null })).toBe('')
  expect(budgetEnv({ tier: 'deep', share: { k: 3, n: 10 }, envRuns: null })).toBe('PROP_TIER=deep PROP_SHARE=3/10 ')
  expect(budgetEnv({ tier: 'pr', share: { k: 1, n: 1 }, envRuns: 1000 })).toBe('VITE_PROP_RUNS=1000 ')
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
