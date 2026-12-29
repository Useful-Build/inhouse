// A property held to a time box with a floor, for the heavy ones that run the real turn engine. A CI runner
// can be several times slower than a laptop under load (the unit step took 583 s to 1,132 s for the same suite on one
// day), and a property near the 25 s test timeout then fails with no counterexample. fast-check's own time limit stops
// it early and passes with the runs it finished; under `floor` runs it fails, so a run that slows to a crawl still
// fails loud, and the test timeout stays where it is. A counterexample fails at once, as `fc.assert` would.
//
// fast-check's limit races the case running when the box ends and drops it, unawaited. That case would go on driving
// its harness (and any module state, such as a test's current member) into the tests after this one, so the case is
// awaited here before this returns, and a failure it ends with fails this test.
import { fc } from '@fast-check/vitest'

export interface TimeBox<Ts = unknown> {
  /** The runs asked for, as `numRuns` before. */
  numRuns: number
  /** The fewest runs that count as a pass when the box runs out. */
  floor: number
  /** fast-check's time limit for the whole run, well inside the test timeout. */
  budgetMs: number
  /** Cases run first, before any drawn one, and counted among the runs. */
  examples?: Ts[]
  /** A seed to replay (fast-check prints it with a counterexample, and this logs it with the runs done). */
  seed?: number
  /** Called once the box has ended, before the case still running is awaited (time-boxed.test.ts watches it). */
  onBoxEnd?: () => void
}

type RunResult = Awaited<ReturnType<fc.IAsyncPropertyWithHooks<unknown>['run']>>

/** Runs `property` up to `box.numRuns` times inside `box.budgetMs`; fails on a counterexample or under `box.floor` runs. */
export async function checkTimeBoxed<Ts>(name: string, property: fc.IAsyncPropertyWithHooks<Ts>, box: TimeBox<Ts>): Promise<number> {
  let running: Promise<RunResult> | null = null
  const tracked = new Proxy(property, {
    get(target, key) {
      if (key === 'run') return (v: Parameters<typeof target.run>[0]) => (running = target.run(v))
      const value = Reflect.get(target, key, target) as unknown
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const details = await fc.check(tracked, { numRuns: box.numRuns, interruptAfterTimeLimit: box.budgetMs, markInterruptAsFailure: false, ...(box.examples === undefined ? {} : { examples: box.examples }), ...(box.seed === undefined ? {} : { seed: box.seed }) })
  box.onBoxEnd?.()
  // Every finished case has settled already; only the one the box cut short can still be running.
  const last = await (running as Promise<RunResult> | null)
  // A counterexample already found comes first: its report carries the seed and the path to replay.
  if (details.failed) throw new Error(fc.defaultReportMessage(details) ?? `${name}: failed`, { cause: details.errorInstance })
  if (details.interrupted && last && !(last instanceof fc.PreconditionFailure) && 'error' in last) {
    throw new Error(`${name}: the case running when the box ended failed (seed ${details.seed}): ${last.error instanceof Error ? last.error.message : String(last.error)}`)
  }
  console.log({ event: 'property_runs', name, runs: details.numRuns, of: box.numRuns, interrupted: details.interrupted, seed: details.seed })
  if (details.numRuns < box.floor) {
    throw new Error(`${name}: ${details.numRuns} of ${box.numRuns} runs inside ${box.budgetMs} ms, under the floor of ${box.floor} (seed ${details.seed})`)
  }
  return details.numRuns
}
