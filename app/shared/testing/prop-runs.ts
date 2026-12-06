// A property's run count, by its named tier (CH-27): `numRuns: runs('jobs')`. The counts and the rules live in
// shared/testing/prop-budget.ts; the mode is the one vitest.config.ts read from the environment and printed, handed to
// every project with `provide` (not import.meta.env: Vitest's module cache can keep a value read there from one run to
// the next, build-support/prop-seed.ts). Test code only.
import { inject } from 'vitest'
import { floorAt as floorIn, resolveRuns } from './prop-budget.ts'
import type { PropMode, TierName } from './prop-budget.ts'

// Read by name, as build-support/prop-seed.ts reads propSeed (a ProvidedContext declaration here would be seen by every
// tsconfig that includes shared/).
const provided = (inject as (key: string) => unknown)('propMode')
if (typeof provided !== 'string' || !provided) throw new Error(`vitest.config.ts must provide propMode to every project; got ${JSON.stringify(provided)}`)

/** This run's property mode (vitest.config.ts). */
export const PROP_MODE: PropMode = JSON.parse(provided) as PropMode

/** The run count for `tier` in this run's mode. */
export const runs = (tier: TierName): number => resolveRuns(tier, PROP_MODE)

/**
 * True in the deep tier's first share (deep.yml): for a deep-only test whose draws are the same in every share (a fixed
 * seed). Use it only as `describe.runIf(DEEP_SHARE_ONE)('<title>'` (or it/test): scripts/deep-checks.mjs reads those
 * from the source and fails share 1 unless each ran and passed.
 */
export const DEEP_SHARE_ONE = PROP_MODE.tier === 'deep' && PROP_MODE.share.k === 1

/** A random floor calibrated at `calibratedRuns`, for a property that ran `ran` times: `null` when it isn't asserted here. */
export const floorAt = (floor: number, calibratedRuns: number, ran: number): number | null => floorIn(floor, calibratedRuns, ran, PROP_MODE)
