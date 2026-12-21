// Route 168 inside the connection's object: the stored tool snapshot as the Tools screens read it (snapshot.ts holds
// how it is stored and refreshed).
import { z } from 'zod'
import type { ConnectionTools, HubResult } from '../index/contract'
import { err, hubError, ok } from '../index/errors'
import { ServerToolNameSchema } from '../index/schemas'
import { hiddenTools, loadManifests } from '../connectors/mcp/manifests/index'
import { manifestOf, shownOf, spendsAsk } from './defaults'
import type { ObjectOpContext } from './hooks'
import { failureOf, listingOfHubError } from './listing'
import { refreshIfStale, shouldRefreshForRead, toolsOf } from './snapshot'

const SnapshotToolsOpSchema = z.strictObject({ stored: z.literal(true).optional(), tool: ServerToolNameSchema.optional() })

/**
 * Route 168 (inside the object): refreshed first when stale, then the stored snapshot, less the tools the manifest
 * hides under the policies on now (a tool stored while a policy showed it is gone the moment the policy is off).
 * `stored`: no refresh first when a list was ever stored, and `stale` says whether a read without it would list again
 * now. A connection never listed is listed first either way: there is nothing to show yet. `tool`: that one tool only.
 */
export async function snapshotToolsOp(ctx: ObjectOpContext, raw: unknown = {}): Promise<HubResult<ConnectionTools>> {
  const parsed = SnapshotToolsOpSchema.safeParse(raw)
  if (!parsed.success) return err('invalid_args', 'req')
  const { stored, tool } = parsed.data
  const manifests = await loadManifests()
  const policies = (await ctx.policies?.()) ?? []
  const before = ctx.read()
  const asStored = stored === true && before !== null && before.list !== null
  const r = asStored ? before : (await refreshIfStale(ctx, { forRead: true })).record
  if (!r) return err('unknown_tool')
  // Never listed whole in this generation, and its last list failed: that failure is the answer. An empty snapshot
  // would read as "the server offers no tools", hiding why (a sign-in kept on an unsure first list, flow.ts `UNSURE`).
  // A refused sign-in (`connect_refused`, or `client_fault` kept on one with no login) is no list failure: no tools yet.
  if (r.list === null && r.lastError !== null && r.lastError.code !== 'connect_refused' && !(r.token === null && r.lastError.code === 'client_fault')) return failureOf(listingOfHubError(hubError(r.lastError.code)))
  const manifest = manifestOf(r, manifests)
  const all = toolsOf(spendsAsk(shownOf(r, hiddenTools(manifest, policies)), manifest), manifest)
  return ok({ ...all, ...(tool !== undefined ? { tools: all.tools.filter(t => t.name === tool) } : {}), ...(stored ? { stale: asStored && shouldRefreshForRead(r, ctx.now()) } : {}) })
}
