// The connection check: before a credential is saved, and on route 167. One list of the first page of tools, with the
// credential (an `open` connection, `path: 'none'`, has none). No tool is called, ever (the fixture's call log asserts
// it). A refusal is `connect_refused` with one listed reason (reasons.ts); nothing a server said is carried.
//
// There is no second list without the credential. It once refused a server that also answers with none, or whose
// answer with none wasn't exactly a 401 or 403; that proved nothing about the credential's safety (it still goes only
// to the one `mcp` address, destinations.ts), the MCP spec allows servers that open some tools without a sign-in, and
// it turned away servers that work (a 400 or a timeout with no credential).
//
// Who calls what. `runCheck` is the rule over one list: the key save and the sign-in's staged tokens call it from inside
// the connection's object with their own candidate-credential list, so a credential is checked before it is saved.
// `checkConnection` is route 167's hub half: the credential the record holds (a list through `connectionCall`, inside
// the object, op `checkList`), or for an open connection a list through the sender with no binding (send.ts). A known
// server's settings (settings.ts) ride on either list's query.
import type { ConnectionChecked, ConnectionState, HubResult } from '../index/contract'
import { err, ok } from '../index/errors'
import { settledAnswer } from '../../shared/rpc-answer'
import { EraCache, sdkListTools, type McpFail, type McpListOk } from '../connectors/mcp/sdk'
import { McpFetchRefused, type Upstream } from '../oauth/http'
import type { MethodHookContext, ObjectOpContext } from './hooks'
import { failureOf, listingOfHubError, type Listing } from './listing'
import { refuse } from './refusal'
import type { GuardedSend } from './send'
import { endpointWithSettings } from './settings'
import { hiddenTools, loadManifests, manifestFor } from '../connectors/mcp/manifests/index'
import type { McpManifest } from '../connectors/mcp/manifests/types'
import { manifestOf, shownNow } from './defaults'
import type { ConnectionRecord } from './record'
import { listChanges, readList, withList, type ListedTool, type ListRead } from './snapshot'

/** The SDK's answer to a list, as a listing. Nothing from the answer but its count. */
export function listingOfSdk(out: McpListOk | McpFail): Listing {
  if (out.kind === 'ok') return { ok: true, listed: out.tools.length }
  switch (out.reason) {
    case 'unauthorized':
    case 'forbidden':
    case 'insufficient_scope':
      return { ok: false, reason: 'credential_rejected' }
    // Any other rejection (a 4xx or a JSON-RPC error) says nothing of the credential: a server may refuse a list for its own reasons.
    case 'rejected':
      return { ok: false, reason: 'server_refused' }
    case 'rate_limited':
      return { ok: false, reason: 'rate_limited' }
    case 'unavailable':
      return { ok: false, reason: 'unreachable' }
    case 'lost':
    case 'over_budget':
      return { ok: false, reason: 'timed_out' }
    case 'too_large':
      return { ok: false, reason: 'answer_too_large' }
    case 'version':
      return { ok: false, reason: 'version_unsupported' }
    case 'blocked':
      return { ok: false, reason: 'destination_refused' }
    case 'malformed':
    case 'header_mismatch':
    case 'tool_error':
    case 'needs_input':
      return { ok: false, reason: 'list_unreadable' }
  }
}

/**
 * The list a credential's check read with the credential it then saves (oauth/flow.ts `completeSignIn`, key.ts
 * `setKey`), hashed and judged for that save. A new credential keeps every confirm, so the connection is `live` at once:
 * the list it is live on must be this credential's own, never the snapshot the old one left (a tool the new login's
 * scopes add would be listed to no one until some call read the list again, and one it lost would still be listed).
 * As every list, less the tools the manifest hides under the policies on now (call.ts). `atMs`: when the list answered.
 */
export type CheckedList = { listed: ListedTool[]; era: ListRead['era']; ttlMs: number | null; atMs: number; manifest: McpManifest | null }

export async function checkedList(r: Pick<ConnectionRecord, 'binding'>, list: ListRead, policies: readonly string[], atMs: number): Promise<CheckedList> {
  const manifest = manifestOf(r, await loadManifests())
  const hidden = hiddenTools(manifest, policies)
  const shown = (tools: ListRead['tools']) => tools.filter(t => !hidden.has(t.name))
  return { listed: await readList({ ...list, tools: shown(list.tools), excluded: shown(list.excluded) }), era: list.era, ttlMs: list.ttlMs, atMs, manifest }
}

/** The record a new credential made (its list dropped), with the list that credential's check read stored (snapshot.ts `withList`); with none, as it is. */
export const withCheckedList = (r: ConnectionRecord, c: CheckedList | null): ConnectionRecord => (c === null ? r : withList(r, c.listed, c, c.atMs, c.manifest))

/** The rule: one list, with the credential when the connection has one. It never calls a tool. */
export async function runCheck(list: () => Promise<Listing>): Promise<HubResult<ConnectionChecked>> {
  const l = await list()
  return l.ok ? ok({ listed: l.listed, ...(l.changes !== undefined ? { changes: l.changes } : {}) }) : failureOf(l)
}

/** The sender with no binding as the SDK's upstream: each request is one hop (no credential, public, never redirected). */
export function upstreamOver(send: GuardedSend): Upstream {
  return async request => {
    // The SDK's other methods never reach here (our fetch answers a GET locally and refuses a DELETE); one that did is refused, not changed.
    if (request.method !== 'POST') throw new McpFetchRefused('method')
    const body = request.body === null ? undefined : await request.text()
    const headers: Record<string, string> = {}
    request.headers.forEach((value, name) => {
      headers[name] = value
    })
    const hop = await send({ purpose: 'mcp', url: request.url, cls: 'none', method: 'POST', headers, ...(body !== undefined ? { body } : {}), signal: request.signal })
    if (!hop.ok) throw new McpFetchRefused(hop.refusal)
    return hop.response
  }
}

/**
 * The op inside the object for a connection with no credential (hooks.ts `objectOps.checkGate`): the record must exist, be
 * listed (connectionOp refuses an unlisted one `not_configured` before this runs) and not be paused, before the check's
 * requests leave. Credentialed checks get the same from `connectionCall`.
 */
export async function checkGateOp(ctx: ObjectOpContext): Promise<HubResult<{ ready: true }>> {
  const r = ctx.read()
  if (!r) return err('not_configured')
  return r.paused ? err('paused') : ok({ ready: true })
}

/**
 * `timeoutMs`: the SDK's per-request deadline (tests shorten it; the default is the hub's). `era`: a server the review pins
 * to the 2025 protocol (manifests/types.ts `era`), never probed with `server/discover`.
 */
export type CheckOptions = { timeoutMs?: number; era?: 'legacy' }

/** A list with no credential (an open connection's), from a fresh client with no session and no era cache, through the sender with no binding. */
export async function anonymousListing(send: GuardedSend, endpoint: string, opts: CheckOptions = {}): Promise<Listing> {
  const deps = { upstream: upstreamOver(send), now: Date.now, eras: new EraCache(), ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}) }
  const out = await sdkListTools(deps, { endpoint, generation: 0, credential: null }, opts.era !== undefined ? { era: opts.era } : {})
  return listingOfSdk(out)
}

/** Live, or `unavailable`: a live connection whose list couldn't be read again (snapshot.ts `listFailed`), and only that. */
const hasWorked = (state: ConnectionState): boolean => state === 'live' || state === 'unavailable'

/**
 * The op inside the connection's object (hooks.ts `objectOps.checkList`): one list with the credential the record holds,
 * through `connectionCall` (the fence, the credential hook, the destination rule on every hop). Answers counts only: how
 * many tools it listed and, on a connection that worked, what the stored list changed (snapshot.ts `listChanges`). One
 * still being set up has no list anyone confirmed to compare with.
 */
export async function checkListOp(ctx: ObjectOpContext): Promise<HubResult<ConnectionChecked>> {
  const before = await shownNow(ctx)
  const r = await ctx.call({ kind: 'list' })
  if (!r.ok) return { ok: false, error: r.error }
  if (r.value.kind !== 'list') return err('internal')
  const after = await shownNow(ctx)
  const changes = before && hasWorked(before.state) && after?.state === 'live' && after.generation === before.generation ? listChanges(before.tools, after.tools) : null
  return ok({ listed: r.value.tools.length, ...(changes !== null ? { changes } : {}) })
}

/** Route 167's hub half: the connection check with the credential the record holds. */
export async function checkConnection(ctx: MethodHookContext, req: { accountId: string; actor: { memberId: string } }, opts: CheckOptions = {}): Promise<HubResult<ConnectionChecked>> {
  const object = ctx.deps.object(req.accountId)
  // As its Admin: a personal connection's object answers its owner only, so nothing below runs for anyone else.
  const as = req.actor.memberId
  const viewed = await settledAnswer(object.getConnection(req.accountId, as))
  if (!viewed.ok) return viewed
  const view = viewed.value
  // A built connector's check is its own module's `check()` with the key held, inside the object (connector-check.ts).
  if (view.transport === 'connector') return settledAnswer(object.connectionOp(req.accountId, 'checkConnector', {}, as)) as Promise<HubResult<ConnectionChecked>>
  if (view.transport !== 'https' || view.destinations === null) return err('not_built', 'connector')
  const endpoint = endpointWithSettings(view.destinations.mcp, view.settings)
  if (endpoint === null) return refuse('settings_invalid')
  // An open connection that has worked stores its refreshed list through checkListOp (same as credentialed connections), so Check now
  // updates the stored tools and fetchedAt timestamp unconditionally. One still being set up keeps the read-only
  // anonymous listing so a failed probe leaves nothing in its record.
  const anonymousOnly = view.path === 'none' && !hasWorked(view.state)
  if (anonymousOnly) {
    const gate = await settledAnswer(object.connectionOp(req.accountId, 'checkGate', {}, as))
    if (!gate.ok) return gate
  }
  const era = manifestFor(view.destinations.mcp, await loadManifests())?.era
  const anonymous = () => anonymousListing(ctx.deps.send, endpoint, { ...opts, ...(era !== undefined ? { era } : {}) })
  const credentialed = async (): Promise<Listing> => {
    const op = await settledAnswer(object.connectionOp(req.accountId, 'checkList', {}, as))
    if (op.ok) return { ok: true, ...(op.value as ConnectionChecked) }
    return listingOfHubError(op.error)
  }
  return runCheck(anonymousOnly ? anonymous : credentialed)
}
