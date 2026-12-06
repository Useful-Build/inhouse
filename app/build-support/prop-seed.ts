// Every project's first setup file (vitest.config.ts): gives fast-check its seeds. Every run has one seed (CH-33):
// PROP_SEED when set (targeted.yml's prop_seed, the merge queue's pinned seed, deep.yml's per share), else one
// vitest.config.ts drew and printed. Each property draws from its own seed, derived from the run's seed, its file, its
// test and its place among that test's properties (build-support/derive-seed.ts): the global `seed` is a getter that
// fast-check reads once for each fc.assert, fc.check and fc.sample, and @fast-check/vitest once for each test.prop.
// So two properties in one test draw different inputs (#968 review H1: a grid of asserts in one test drew the same
// ones), and PROP_SEED=<the run's seed> replays every property of the run. A failure prints its property's own seed:
// replay it with the run's seed (printed first), or pass that seed to the one property. The number of runs stays each
// test's own (shared/testing/prop-runs.ts).
// The seed arrives through vitest.config.ts's `provide`, not import.meta.env: Vitest's file-system module cache keeps a
// transformed module, and an import.meta.env value read in it, from one run to the next (a seed set once stayed set).
import fc from 'fast-check'
import { expect, inject } from 'vitest'
import { deriveSeed } from './derive-seed.ts'
import { DEEP_DRAWS } from '../shared/testing/prop-budget.ts'
import type { PropMode } from '../shared/testing/prop-budget.ts'

/** fast-check's own default count, for a property that sets none. */
const DEFAULT_RUNS = 100

// This run's seed (vitest.config.ts reads PROP_SEED from the environment or draws one). Read by name, not through a ProvidedContext
// declaration: this file is in tsconfig.node.json beside vitest.config.ts, where such a declaration would hide the
// contract suite's own (contractRealOrigin, declared in src/agent/contract/targets.ts).
const raw = (inject as (key: string) => unknown)('propSeed')
if (typeof raw !== 'string' || raw === '') throw new Error(`vitest.config.ts must provide propSeed to every project; got ${JSON.stringify(raw)}`)
const seed = Number(raw)
if (!/^-?\d{1,10}$/.test(raw) || seed < -(2 ** 31) || seed >= 2 ** 31) {
  throw new Error(`PROP_SEED must be a 32-bit integer, -2147483648 to 2147483647, as fast-check prints a seed; got ${JSON.stringify(raw)}`)
}
// The planted-fault check (CH-30) counts the runs a property needed to catch a planted bug, so it stops at the first
// failure and doesn't shrink it (scripts/planted-faults.mjs reads `Property failed after N tests`). It also puts the
// property's error in the message (`Got AssertionError: ...`; fast-check otherwise keeps it in `cause`, which Vitest's
// json report drops), so the check can tell an oracle's failure from a crash.
const planted = (inject as (key: string) => unknown)('plantedFault')
if (typeof planted !== 'string') throw new Error(`vitest.config.ts must provide plantedFault to every project; got ${JSON.stringify(planted)}`)
// The deep tier (deep.yml, CH-28): a property that sets no count of its own (fast-check's default, 100) runs its share of
// DEEP_DRAWS too, so its shares draw at least DEEP_DRAWS in all. A property's own count stays its own (`runs(tier)`).
const mode = (inject as (key: string) => unknown)('propMode')
if (typeof mode !== 'string' || !mode) throw new Error(`vitest.config.ts must provide propMode to every project; got ${JSON.stringify(mode)}`)
const { tier, share } = JSON.parse(mode) as PropMode
const deepRuns = tier === 'deep' ? { numRuns: Math.max(DEFAULT_RUNS, Math.ceil(DEEP_DRAWS / share.n)) } : {}
const params: fc.Parameters<unknown> = { ...fc.readConfigureGlobal(), ...deepRuns, ...(planted ? { endOnFailure: true, includeErrorInReport: true } : {}) }
// One count a key: the file this setup file runs before (Vitest runs it again for every file) and the test running, or
// `(collecting)` while the file's tests are defined (test.prop reads its seed then). The order is the file's own, so a
// run's seed derives the same seeds every time.
const drawn = new Map<string, number>()
// The file by its path under app/, so a laptop and CI derive the same seeds from one run seed.
const root = (inject as (key: string) => unknown)('propRoot')
if (typeof root !== 'string' || !root.endsWith('/')) throw new Error(`vitest.config.ts must provide propRoot to every project; got ${JSON.stringify(root)}`)
const relative = (path: string | undefined) => {
  if (path === undefined) return '(no file)'
  if (!path.startsWith(root)) throw new Error(`prop-seed: a test file outside ${root}: ${path}`)
  return path.slice(root.length)
}
Object.defineProperty(params, 'seed', {
  enumerable: true,
  get: () => {
    const state = expect.getState()
    const key = `${relative(state.testPath)}\u0000${state.currentTestName ?? '(collecting)'}`
    const index = drawn.get(key) ?? 0
    drawn.set(key, index + 1)
    return deriveSeed(seed, key, index)
  },
})
fc.configureGlobal(params)
