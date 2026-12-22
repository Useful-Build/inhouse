// The sync's recovery (gateway.ts `listConnections`, the server's read at turn start and the sweep): a connection a rule
// before decision 0033's amendment left with confirmed tools out of use, which no call and no listing would ever read
// again, lists once more under the usual rules and comes back with no Admin. So does one holding a tool still marked
// `added` that its reviewed manifest names, so a reviewed read stops asking before the agent next needs it.
import { err, ok } from '../index/errors'
import type { ConnectionSummary, HubResult } from '../index/contract'
import type { ObjectOpContext } from './hooks'
import { loadManifests } from '../connectors/mcp/manifests/index'
import type { McpManifest } from '../connectors/mcp/manifests/types'
import { judgedAs, manifestOf, manifestStart } from './defaults'
import { confirmHolds, summaryOf, type ConnectionRecord } from './record'
import { refreshIfStale } from './snapshot'

/** The object operation the sync's read runs on a connection that may need it. */
export const RECOVER_CHANGED = 'recoverChanged'

/**
 * Whether a list would bring a confirmed tool back into use: one stored `changed` (an update, or a new sign-in, key or
 * sign-in details, hid it under that rule), or a connection left `needs_review` holding a confirmed tool in use (a new
 * sign-in or key under that rule, before any list). A list now keeps every confirm (snapshot.ts `nextTools`) and its
 * state follows (`stateAfter`). A tool confirmed Off, or never confirmed, needs nothing. Or whether a list would give an
 * `added` tool the start its manifest names (`nextTools`).
 */
export const recoverable = (r: ConnectionRecord, manifest: McpManifest | null): boolean =>
  r.tools.some(t => (confirmHolds(t) && (t.hidden === 'changed' || (r.state === 'needs_review' && t.hidden === null && t.mode !== 'off' && t.mode !== 'new')))
    || (t.added === true && t.hidden === null && manifestStart(manifest, t.name) !== null))

/**
 * One list for a recoverable connection, under the usual rules (`refreshIfStale`: not while fresh, paused or in a
 * failed list's back-off), so the sync never lists a server more often than a call would. Anything else is left as it is.
 * A list that stored answers the summary as it now stands, so the sync's read needn't cross to this object again for it.
 */
export async function recoverChangedOp(ctx: ObjectOpContext): Promise<HubResult<{ refreshed: boolean; summary?: ConnectionSummary }>> {
  const manifests = await loadManifests()
  const r = ctx.read()
  if (!r) return err('unknown_tool')
  if (!recoverable(r, manifestOf(r, manifests))) return ok({ refreshed: false })
  if (!(await refreshIfStale(ctx)).stored) return ok({ refreshed: false })
  const now = judgedAs(ctx.read(), manifests)
  return ok({ refreshed: true, ...(now ? { summary: summaryOf(now) } : {}) })
}
