// The production wiring of the guards seam: R2's implementations (src/guards/). `requireProduction` refuses any
// implementation not marked production, so the test implementation (test/run/support/) can never be wired in here.
import { readFileSync, statfsSync } from 'node:fs'
import { createSessionHost, parkAllFolders, WORK_FREE_FLOOR_BYTES, type HostDeps } from '../guards/host.ts'
import { createQueryGuards } from '../guards/options.ts'
import { WORK_ROOT } from '../guards/paths.ts'
import { createSessionPool, readPool, type PoolUser } from '../guards/users.ts'
import { hostAddresses } from '../proxy/proc-net.ts'
import type { QueryGuards, SessionUsers } from '../session/seam.ts'

export class GuardsMissingError extends Error {}

export function requireProduction<T extends { kind: string }>(impl: T | undefined, name: string): T {
  if (impl === undefined) throw new GuardsMissingError(`${name}: no implementation installed; refusing to start without the guards`)
  if (impl.kind !== 'production') throw new GuardsMissingError(`${name}: "${impl.kind}" implementation refused; production needs the real guards`)
  return impl
}

/** The production host's deps: the pool's uids and nothing else, so every OS step is the real one. */
export function productionHostDeps(pool: readonly PoolUser[]): HostDeps {
  return { poolUids: new Set(pool.map((u) => u.uid)) }
}

/**
 * The root's seam: one OS user per session, from the image's pool. Every folder a run before a restart left is parked
 * first. Throws (the root doesn't start) on a broken pool or a work root someone else wrote in.
 */
export function productionSessionUsers(): SessionUsers {
  const pool = readPool(readFileSync('/etc/passwd', 'utf8'))
  parkAllFolders()
  const host = createSessionHost(productionHostDeps(pool))
  return requireProduction<SessionUsers>(createSessionPool(pool, host), 'SessionUsers')
}

/** Whether the work disk is under the floor the guards make room at. */
export function productionDiskLow(): boolean {
  const s = statfsSync(WORK_ROOT)
  return s.bavail * s.bsize < WORK_FREE_FLOOR_BYTES
}

/**
 * The session process's seam: the guards around `query()`. The audit hook records each tool call through the run's own
 * transport (`RunContext.audit`, R1's channel to the root), and the call is blocked unless the root acked it.
 */
export function productionQueryGuards(): QueryGuards {
  return requireProduction<QueryGuards>(createQueryGuards({ hostAddresses }), 'QueryGuards')
}
