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
import type { HubError, HubErrorCode, HubResult } from '../index/contract'
import { err, ok } from '../index/errors'
import { settledAnswer } from '../../shared/rpc-answer'
import { EraCache, sdkListTools, type McpFail, type McpListOk } from '../connectors/mcp/sdk'
import { McpFetchRefused, type Upstream } from '../oauth/http'
import type { MethodHookContext, ObjectOpContext } from './hooks'
import type { ConnectReason } from './reasons'
import { refuse } from './refusal'
import type { GuardedSend } from './send'
import { endpointWithSettings } from './settings'
import { loadManifests, manifestFor } from '../connectors/mcp/manifests/index'

/**
 * One list's result, as the check reads it. `refused`: the server turned the credential away (a 401 or a 403): it
 * doesn't work. Any other failure says nothing about the credential (a timeout, a 5xx, a 429, an answer we can't read).
 * `passthrough`: a hub refusal that isn't one of the reasons (a connection that isn't built, paused or gone) and is
 * answered as it is.
 */
export type Listing =
  | { ok: true; listed: number }
  | { ok: false; reason: ConnectReason; refused: boolean }
  | { ok: false; passthrough: HubError }

/** The SDK's answer to a list, as a listing. Nothing from the answer but its count. */
export function listingOfSdk(out: McpListOk | McpFail): Listing {
  if (out.kind === 'ok') return { ok: true, listed: out.tools.length }
  switch (out.reason) {
    case 'unauthorized':
    case 'forbidden':
    case 'insufficient_scope':
      return { ok: false, reason: 'credential_rejected', refused: true }
    // Any other rejection (a 4xx or a JSON-RPC error) says nothing of the credential: a server may refuse a list for its own reasons.
    case 'rejected':
      return { ok: false, reason: 'server_refused', refused: false }
    case 'rate_limited':
      return { ok: false, reason: 'rate_limited', refused: false }
    case 'unavailable':
      return { ok: false, reason: 'unreachable', refused: false }
    case 'lost':
    case 'over_budget':
      return { ok: false, reason: 'timed_out', refused: false }
    case 'too_large':
      return { ok: false, reason: 'answer_too_large', refused: false }
    case 'version':
      return { ok: false, reason: 'version_unsupported', refused: false }
    case 'blocked':
      return { ok: false, reason: 'destination_refused', refused: false }
    case 'malformed':
    case 'header_mismatch':
    case 'tool_error':
    case 'needs_input':
      return { ok: false, reason: 'list_unreadable', refused: false }
  }
}

/** A hub error from the credentialed list (`connectionCall`), as a listing. */
export function listingOfHubError(fault: HubError): Listing {
  const code: HubErrorCode = fault.code
  switch (code) {
    case 'needs_key':
    case 'credentials_rejected':
    case 'scope_mismatch':
      return { ok: false, reason: 'credential_rejected', refused: true }
    case 'upstream_unavailable':
      return { ok: false, reason: 'unreachable', refused: false }
    case 'upstream_rejected':
      return { ok: false, reason: 'server_refused', refused: false }
    case 'upstream_version_mismatch':
      return { ok: false, reason: 'version_unsupported', refused: false }
    case 'upstream_malformed':
      return { ok: false, reason: 'list_unreadable', refused: false }
    case 'rate_limited':
      return { ok: false, reason: 'rate_limited', refused: false }
    case 'result_too_large':
      return { ok: false, reason: 'answer_too_large', refused: false }
    case 'invalid_args':
      return { ok: false, reason: 'destination_refused', refused: false }
    default:
      return { ok: false, passthrough: fault }
  }
}

/** The rule: one list, with the credential when the connection has one. It never calls a tool. */
export async function runCheck(list: () => Promise<Listing>): Promise<HubResult<{ listed: number }>> {
  return answerOf(await list())
}

/** A listing as the check's answer: the count, or its failure. */
export function answerOf(l: Listing): HubResult<{ listed: number }> {
  return l.ok ? ok({ listed: l.listed }) : failureOf(l)
}

/** A failed listing as a refusal: its listed reason, or the hub's own refusal as it is. */
export function failureOf(l: Exclude<Listing, { ok: true }>): HubResult<never> {
  return 'passthrough' in l ? { ok: false, error: l.passthrough } : refuse(l.reason)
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

/** `timeoutMs`: the SDK's per-request deadline (tests shorten it; the default is the hub's). */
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

/** `era`: a server the review pins to the 2025 protocol (manifests/types.ts `era`), never probed with `server/discover`. */
export type CheckOptions = { now?: () => number; timeoutMs?: number; era?: 'legacy' }

/** A list with no credential (an open connection's), from a fresh client with no session and no era cache, through the sender with no binding. */
export async function anonymousListing(send: GuardedSend, endpoint: string, opts: CheckOptions = {}): Promise<Listing> {
  const deps = { upstream: upstreamOver(send), now: opts.now ?? Date.now, eras: new EraCache(), ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}) }
  const out = await sdkListTools(deps, { endpoint, generation: 0, credential: null }, opts.era !== undefined ? { era: opts.era } : {})
  return listingOfSdk(out)
}

/**
 * The op inside the connection's object (hooks.ts `objectOps.checkList`): one list with the credential the record holds,
 * through `connectionCall` (the fence, the credential hook, the destination rule on every hop). Answers the count only.
 */
export async function checkListOp(ctx: ObjectOpContext): Promise<HubResult<{ listed: number }>> {
  const r = await ctx.call({ kind: 'list' })
  if (!r.ok) return { ok: false, error: r.error }
  if (r.value.kind !== 'list') return err('internal')
  return ok({ listed: r.value.tools.length })
}

/** Route 167's hub half: the connection check with the credential the record holds. */
export async function checkConnection(ctx: MethodHookContext, req: { accountId: string; actor: { memberId: string } }, opts: CheckOptions = {}): Promise<HubResult<{ listed: number }>> {
  const object = ctx.deps.object(req.accountId)
  // As its Admin: a personal connection's object answers its owner only, so nothing below runs for anyone else.
  const as = req.actor.memberId
  const viewed = await settledAnswer(object.getConnection(req.accountId, as))
  if (!viewed.ok) return viewed
  const view = viewed.value
  // A built connector's check is its own module's `check()` with the key held, inside the object (connector-check.ts).
  if (view.transport === 'connector') return settledAnswer(object.connectionOp(req.accountId, 'checkConnector', {}, as)) as Promise<HubResult<{ listed: number }>>
  if (view.transport !== 'https' || view.destinations === null) return err('not_built', 'connector')
  const endpoint = endpointWithSettings(view.destinations.mcp, view.settings)
  if (endpoint === null) return refuse('settings_invalid')
  // A connection with no credential has no call to refuse a paused or unlisted one: ask its object first, so nothing leaves.
  if (view.path === 'none') {
    const gate = await settledAnswer(object.connectionOp(req.accountId, 'checkGate', {}, as))
    if (!gate.ok) return gate
  }
  const era = manifestFor(view.destinations.mcp, await loadManifests())?.era
  const anonymous = () => anonymousListing(ctx.deps.send, endpoint, { ...opts, ...(era !== undefined ? { era } : {}) })
  const credentialed = async (): Promise<Listing> => {
    const op = await settledAnswer(object.connectionOp(req.accountId, 'checkList', {}, as))
    if (op.ok) return { ok: true, listed: (op.value as { listed: number }).listed }
    return listingOfHubError(op.error)
  }
  return runCheck(view.path === 'none' ? anonymous : credentialed)
}
