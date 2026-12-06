// The one place a unit test reads the clock (CH-24: `scripts/check-app-rules.mjs` refuses `performance.now()` and a
// `Date.now()` elapsed time in any other test file). A CI runner is 1.3 to 2 times slower than a laptop and busier, so
// a limit in milliseconds failed there on code that had not changed (the codebase health round, 2026-12-05). A PR test
// holds work as a count instead: steps taken, the parse budget spent, the parser's calls and the characters it read.
// What no count sees (a quadratic loop in hand-written code, the parser's own internals) is held here as a ratio, in
// the deep tier only: the long run, `VITE_PROP_RUNS=1000 npm run test:unit`. Each helper throws outside it, so a timed
// check can't slip back into the PR run.

/** The deep tier: the long run (`VITE_PROP_RUNS=1000`), never a PR or merge-queue run. */
export const DEEP = Number(import.meta.env.VITE_PROP_RUNS) >= 1000

const deepOnly = (what: string) => {
  if (!DEEP) throw new Error(`${what}: a wall-clock check runs in the deep tier only (VITE_PROP_RUNS=1000); hold the work as a count instead`)
}

/** How long `run` takes, in milliseconds. Deep tier only. */
export function timed(run: () => void): number {
  deepOnly('timed')
  const started = performance.now()
  run()
  return performance.now() - started
}

/** How long `run` takes, in milliseconds, awaited. Deep tier only. */
export async function timedAsync(run: () => Promise<unknown>): Promise<number> {
  deepOnly('timedAsync')
  const started = performance.now()
  await run()
  return performance.now() - started
}

/**
 * The shortest sample, in milliseconds. A task under it is timed as a batch of runs, the same count for both tasks,
 * since a sample of a fraction of a millisecond is a scavenge or a busy neighbour as much as the work: on a CI runner
 * a hostile text drawn in 0.3 ms took 3.02 times its half in all three rounds, on linear work (deep run 47615269689).
 */
export const MIN_SAMPLE_MS = 25

/** How many runs make one sample of `calibration` take `MIN_SAMPLE_MS`, from the faster of two probes (the first is cold). */
const runsPerSample = (probe: number) => Math.max(1, Math.ceil(MIN_SAMPLE_MS / Math.max(probe, 0.001)))

/**
 * The fastest of up to three rounds of each task, taken turn about, so a pause on the machine falls on both or is
 * dropped. The calibration is timed twice a round and the faster kept: a pause during it would make the ratio smaller
 * and let slow work through. The rounds stop once the ratio is under `k`: work that is fast is done in one round, and
 * work that is slow runs all three and fails. A calibration under `MIN_SAMPLE_MS` is timed as a batch of runs, the
 * guarded task as a batch of as many; both are given per run. Deep tier only.
 */
export function fastestOf3(guarded: () => void, calibration: () => void, k: number): { guarded: number; calibration: number } {
  deepOnly('fastestOf3')
  let probe = timed(calibration)
  if (probe < MIN_SAMPLE_MS) probe = Math.min(probe, timed(calibration))
  const runs = runsPerSample(probe)
  const batch = (task: () => void) => () => { for (let r = 0; r < runs; r++) task() }
  let g = Infinity
  let c = runs === 1 ? probe : Infinity
  for (let i = 0; i < 3 && !(g / c < k); i++) {
    c = Math.min(c, timed(batch(calibration)) / runs, timed(batch(calibration)) / runs)
    g = Math.min(g, timed(batch(guarded)) / runs)
  }
  return { guarded: g, calibration: c }
}

/**
 * How many times longer `run(2n)` takes than `run(n)`, the fastest of three rounds each: about 2 for linear work, 4 for
 * quadratic. Deep tier only.
 */
export function doublingRatio(run: (n: number) => void, n: number): number {
  deepOnly('doublingRatio')
  const took = fastestOf3(() => run(2 * n), () => run(n), 3)
  return took.guarded / took.calibration
}

/** `fastestOf3` for async work, batched alike: each round awaits the calibration twice and the guarded task once. Deep tier only. */
export async function fastestOf3Async(guarded: () => Promise<unknown>, calibration: () => Promise<unknown>, k: number): Promise<{ guarded: number; calibration: number }> {
  deepOnly('fastestOf3Async')
  let probe = await timedAsync(calibration)
  if (probe < MIN_SAMPLE_MS) probe = Math.min(probe, await timedAsync(calibration))
  const runs = runsPerSample(probe)
  const batch = (task: () => Promise<unknown>) => async () => { for (let r = 0; r < runs; r++) await task() }
  let g = Infinity
  let c = runs === 1 ? probe : Infinity
  for (let i = 0; i < 3 && !(g / c < k); i++) {
    c = Math.min(c, await timedAsync(batch(calibration)) / runs, await timedAsync(batch(calibration)) / runs)
    g = Math.min(g, await timedAsync(batch(guarded)) / runs)
  }
  return { guarded: g, calibration: c }
}

/** `doublingRatio` for async work. Deep tier only. */
export async function doublingRatioAsync(run: (n: number) => Promise<unknown>, n: number): Promise<number> {
  deepOnly('doublingRatioAsync')
  const took = await fastestOf3Async(() => run(2 * n), () => run(n), 3)
  return took.guarded / took.calibration
}
