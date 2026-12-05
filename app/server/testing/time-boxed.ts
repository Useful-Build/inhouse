// A property held to a time box with a floor (CH-16), for the heavy ones that run the real turn engine. A CI runner
// can be several times slower than a laptop under load (the unit step took 583 s to 1,132 s for the same suite on one
// day), and a property near the 25 s test timeout then fails with no counterexample. fast-check's own time limit stops
// it early and passes with the runs it finished; under `floor` runs it fails, so a run that slows to a crawl still
// fails loud, and the test timeout stays where it is. A counterexample fails at once, as `fc.assert` would.
import { fc } from '@fast-check/vitest'

export interface TimeBox {
  /** The runs asked for, as `numRuns` before. */
  numRuns: number
  /** The fewest runs that count as a pass when the box runs out. */
  floor: number
  /** fast-check's time limit for the whole run, well inside the test timeout. */
  budgetMs: number
  /** A seed to replay (fast-check prints it with a counterexample, and this logs it with the runs done). */
  seed?: number
}

/** Runs `property` up to `box.numRuns` times inside `box.budgetMs`; fails on a counterexample or under `box.floor` runs. */
export async function checkTimeBoxed<Ts>(name: string, property: fc.IAsyncPropertyWithHooks<Ts>, box: TimeBox): Promise<number> {
  const details = await fc.check(property, { numRuns: box.numRuns, interruptAfterTimeLimit: box.budgetMs, markInterruptAsFailure: false, ...(box.seed === undefined ? {} : { seed: box.seed }) })
  if (details.failed) throw new Error(fc.defaultReportMessage(details) ?? `${name}: failed`)
  console.log({ event: 'property_runs', name, runs: details.numRuns, of: box.numRuns, interrupted: details.interrupted, seed: details.seed })
  if (details.numRuns < box.floor) {
    throw new Error(`${name}: ${details.numRuns} of ${box.numRuns} runs inside ${box.budgetMs} ms, under the floor of ${box.floor} (seed ${details.seed})`)
  }
  return details.numRuns
}
