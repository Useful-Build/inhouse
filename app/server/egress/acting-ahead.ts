// A turn's acting member, read ahead of the turn's first tool call. That call already waits for its run token's check,
// and the check waits on the brand's one BrandAgent object, which is at its busiest just then (the model call that asked
// for the tool is closing, and its events and audit record land in the same moment). Read here, by an earlier call of
// the same turn, the member is in the turn cache by then, so the tool call goes from its check to the hub with no read
// of ours on top of that wait. The connections of theirs that are off for them come with it (routines/acting.ts `off`).
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { turnKey, type HubRouteDeps, type HubTurnCache } from './hub.ts'

/** The reads that are out, per cache, by the key each will be kept under: a turn's first calls land together, and one read is enough. */
const reading = new WeakMap<HubTurnCache, Set<string>>()

/**
 * Reads `grant`'s acting member into the turn cache, where the hub route looks first (hub.ts `readActing`). Kept under
 * the key and for the time that route's own read is, so no other turn, run or person is served it, and no longer; the
 * grant is one the BrandAgent has just answered. A read that fails keeps nothing, and the tool call reads for itself.
 * Null: nothing to read (a prestart token has no turn and calls no tool, there is no turn cache or no reader, or the
 * member is kept or being read already).
 */
export function readActingAhead(grant: RunGrant, deps: Pick<HubRouteDeps, 'actingMember' | 'turnCache' | 'now'>): Promise<void> | null {
  const { actingMember: read, turnCache: cache } = deps
  if (read === undefined || cache === undefined || grant.listOnly === true) return null
  const key = turnKey(grant, 'acting')
  const out = reading.get(cache) ?? new Set<string>()
  if (out.has(key) || cache.get(key, deps.now()) !== undefined) return null
  reading.set(cache, out)
  out.add(key)
  return (async () => {
    try {
      cache.set(key, await read(grant), deps.now())
    } finally {
      out.delete(key)
    }
  })()
}
