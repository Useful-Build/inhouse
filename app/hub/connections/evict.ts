// Room at the connection cap (gateway.ts `prepareConnection`): a connection that never connected, at a server the catalog
// has closed since, can't be finished by anyone (its sign-in and first key are refused), and the product's list leaves it
// out (server/db/connection-marks.ts), so nobody could free the slot it holds. A brand at the cap removes these first.
//
// Ways it could go wrong: a connection that worked once is taken; one that connected, or was removed and prepared again,
// between the gateway's read and the removal is taken. So the object decides on its record as it is now, at the generation
// the gateway read, and tombstones it in the same synchronous step.
import { z } from 'zod'
import { closedEntryFor } from '../../shared/catalog'
import type { ConnectionSummary, HubResult } from '../index/contract'
import { err, ok } from '../index/errors'
import type { ObjectOpContext } from './hooks'
import { summaryOf, tombstoneOf, type ConnectionRecord } from './record'

/** The object operation that removes the connection if it still never connected, at the generation read. */
export const EVICT_CLOSED = 'evictClosed'

/**
 * Whether it waits for a first sign-in or key it can never get. A key connection keeps no connect time, but a key is saved
 * with the tools its check listed and a disconnect keeps them, so any tool means it connected once.
 */
export function neverConnectedAtClosed(c: Pick<ConnectionSummary, 'state' | 'destinations' | 'signedInAtMs' | 'lastReadAtMs' | 'tools'>): boolean {
  const waiting = c.state === 'waiting_signin' || c.state === 'waiting_key'
  return waiting && c.signedInAtMs === null && c.lastReadAtMs === null && c.tools.length === 0 && c.destinations !== null && closedEntryFor(c.destinations.mcp) !== null
}

const EvictRequestSchema = z.strictObject({ generation: z.int().min(1) })
/** The tombstone's generation, or null when the connection stays. */
export const EvictAnswerSchema = z.strictObject({ removedAt: z.int().min(1).nullable() })

export async function evictClosedOp(ctx: ObjectOpContext, rawReq: unknown): Promise<HubResult<z.infer<typeof EvictAnswerSchema>>> {
  const req = EvictRequestSchema.safeParse(rawReq)
  if (!req.success) return err('invalid_args', 'req')
  const r = ctx.read()
  if (r === null || r.generation !== req.data.generation || !neverConnectedAtClosed(summaryOf(r, ctx.now()))) return ok({ removedAt: null })
  // A login or key would have to be revoked, which is a remove's work; an app registered for the sign-in has nothing to revoke.
  if (r.key !== null || r.token !== null || r.refresh !== null) return ok({ removedAt: null })
  const tombstone = tombstoneOf(r, 'removed', ctx.now(), true)
  // `commit` is typed for a live record, but its write takes and checks a tombstone too (record.ts `checkRecord`,
  // `checkTransition`), and it is the only write an operation has.
  const written = ctx.commit({ generation: r.generation, policyRev: r.policyRev, state: r.state }, () => tombstone as unknown as ConnectionRecord)
  return ok({ removedAt: written === null ? null : tombstone.generation })
}
