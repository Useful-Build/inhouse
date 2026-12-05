// Every project's first setup file (vitest.config.ts): PROP_SEED=<integer> replays the property tests with that seed,
// through fast-check's global seed, which @fast-check/vitest's test.prop and every fc.assert read when a test sets none
// (the replay @fast-check/vitest's README gives). targeted.yml's unit mode (prop_seed) sets it. Unset, it does nothing:
// each property draws its own random seed, as always. The number of runs stays each test's own (VITE_PROP_RUNS where a
// test reads it).
// The seed arrives through vitest.config.ts's `provide`, not import.meta.env: Vitest's file-system module cache keeps a
// transformed module, and an import.meta.env value read in it, from one run to the next (a seed set once stayed set).
import fc from 'fast-check'
import { inject } from 'vitest'

// PROP_SEED, or '' (vitest.config.ts reads it from the environment). Read by name, not through a ProvidedContext
// declaration: this file is in tsconfig.node.json beside vitest.config.ts, where such a declaration would hide the
// contract suite's own (contractRealOrigin, declared in src/agent/contract/targets.ts).
const raw = (inject as (key: string) => unknown)('propSeed')
if (typeof raw !== 'string') throw new Error(`vitest.config.ts must provide propSeed as a string to every project; got ${JSON.stringify(raw)}`)
if (raw !== '') {
  const seed = Number(raw)
  if (!/^-?\d{1,10}$/.test(raw) || seed < -(2 ** 31) || seed >= 2 ** 31) {
    throw new Error(`PROP_SEED must be a 32-bit integer, -2147483648 to 2147483647, as fast-check prints a seed; got ${JSON.stringify(raw)}`)
  }
  fc.configureGlobal({ ...fc.readConfigureGlobal(), seed })
}
