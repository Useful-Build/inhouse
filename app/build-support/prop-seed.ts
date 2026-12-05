// Every project's first setup file (vitest.config.ts): sets fast-check's global seed to this run's seed, which
// @fast-check/vitest's test.prop and every fc.assert read when a test sets none (the replay @fast-check/vitest's README
// gives). Every run has one (CH-33): PROP_SEED when set (targeted.yml's prop_seed, the merge queue's pinned seed,
// deep.yml's per share), else one vitest.config.ts drew and printed. A failure's printed seed is this one, so
// PROP_SEED=<it> replays the run. The number of runs stays each test's own (shared/testing/prop-runs.ts).
// The seed arrives through vitest.config.ts's `provide`, not import.meta.env: Vitest's file-system module cache keeps a
// transformed module, and an import.meta.env value read in it, from one run to the next (a seed set once stayed set).
import fc from 'fast-check'
import { inject } from 'vitest'

// This run's seed (vitest.config.ts reads PROP_SEED from the environment or draws one). Read by name, not through a ProvidedContext
// declaration: this file is in tsconfig.node.json beside vitest.config.ts, where such a declaration would hide the
// contract suite's own (contractRealOrigin, declared in src/agent/contract/targets.ts).
const raw = (inject as (key: string) => unknown)('propSeed')
if (typeof raw !== 'string' || raw === '') throw new Error(`vitest.config.ts must provide propSeed to every project; got ${JSON.stringify(raw)}`)
const seed = Number(raw)
if (!/^-?\d{1,10}$/.test(raw) || seed < -(2 ** 31) || seed >= 2 ** 31) {
  throw new Error(`PROP_SEED must be a 32-bit integer, -2147483648 to 2147483647, as fast-check prints a seed; got ${JSON.stringify(raw)}`)
}
fc.configureGlobal({ ...fc.readConfigureGlobal(), seed })
