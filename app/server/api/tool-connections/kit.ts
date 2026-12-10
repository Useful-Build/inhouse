// What the connection routes share (routes 160 to 171): the hub's ConnectGateway
// as the binding `HUB_CONNECT`, the caller as the hub's actor and a hub refusal as this API's error. One file per route
// group in this folder; each owner fills its own (registry.ts's are 161 to 163 and 171). Every route is built.
import type { CallerScope, ConnectGateway, ConnectionActor, ConnectionView, HubError } from '../../../hub/index/contract.ts'
import { ConnectionDetailSchema } from '../../../shared/contract/connections.ts'
import type { ConnectReasonCode } from '../../../shared/connect-reasons.ts'
import type { ConnectionDetail } from '../../../shared/contract/connections.ts'
import { apiError } from '../../http.ts'
import { storesOf } from '../../db/handler-kit.ts'
import type { ApiCtx } from '../../db/handler-kit.ts'
import { safeError } from '../../safe-error.ts'
import type { ConnectionText } from '../../db/tool-connections.ts'
import type { HandlerEnv } from '../../routes.ts'

/** The ConnectGateway methods the registry routes call. */
export type ConnectionsGateway = Pick<ConnectGateway, 'prepareConnection' | 'getConnection' | 'updateConnection' | 'removeConnection' | 'listConnections'>

export type ConnectionsCtx = ApiCtx & { env: Pick<HandlerEnv, 'HUB_CONNECT'> }

/**
 * The binding as the hub's contract (`wrangler types` types it a bare `Service`, as api/connect.ts says); every answer
 * is a HubResult the handlers check.
 */
export const gatewayOf = (c: ConnectionsCtx): ConnectionsGateway => c.env.HUB_CONNECT as unknown as ConnectionsGateway

export const scopeOf = (c: Pick<ApiCtx, 'requestId'>, job: string): CallerScope => ({ kind: 'server', job, requestId: c.requestId })

/** Who acts, as the hub's actor: an Admin. Null for anyone else (a Member, a service). */
export function actorOf(c: Pick<ApiCtx, 'principal'>): ConnectionActor | null {
  const p = c.principal
  return p.kind === 'person' && p.role === 'admin' ? { memberId: p.memberId } : null
}

/** The hub's text for refusing a request's arguments (hub/index/errors.ts `invalid_args`), before its fixed detail. */
const INVALID_ARGS = 'invalid arguments: '
/** The prepare refusals a person can act on (hub/connections/gateway.ts and its object's prepare), by the hub's fixed detail. */
const PREPARE_REASONS: Readonly<Record<string, ConnectReasonCode>> = {
  connections_cap: 'connections_cap',
  exists: 'slug_taken',
  slug: 'slug_reserved',
  key: 'key_place_missing',
  destination_secret_query: 'address_secret_query',
}

/**
 * The listed reason for an `invalid_args` refusal, from the hub's fixed detail only (the message is matched against our
 * own fixed strings, never echoed): a destination the hub won't take reads as `metadata_address_refused`. Undefined for
 * a detail no person can act on (a malformed request), which stays a bare `invalid`.
 */
export function invalidReason(message: string): ConnectReasonCode | undefined {
  if (!message.startsWith(INVALID_ARGS)) return undefined
  const detail = message.slice(INVALID_ARGS.length)
  if (Object.hasOwn(PREPARE_REASONS, detail)) return PREPARE_REASONS[detail]
  return detail.startsWith('destination_') ? 'metadata_address_refused' : undefined
}

/**
 * Who reads a connection's tools (route 168): any person, a Member too, as the hub's actor. Only the read: a personal
 * connection still answers its owner alone (the hub's own check), and every change stays an Admin's (`actorOf`).
 */
export function readerOf(c: Pick<ApiCtx, 'principal'>): ConnectionActor | null {
  const p = c.principal
  return p.kind === 'person' ? { memberId: p.memberId } : null
}

/**
 * A hub refusal as this API's answer, by its code (the hub's message is never echoed). `invalid_args` covers every
 * refusal of the request itself: a destination the hub won't take, a slug another connection holds or Inhouse keeps,
 * a key path with no place for the key, the brand's 20 connections. Each of those carries one listed reason, so the
 * screen's notice and Copy details say why.
 */
export function connectionFailure(error: HubError): Response {
  switch (error.code) {
    case 'invalid_args': {
      const reason = invalidReason(error.message)
      return reason === undefined ? apiError('invalid') : apiError('invalid', { reason })
    }
    case 'unknown_tool': return apiError('not_found')
    case 'connect_stale': return apiError('conflict')
    case 'not_built': return apiError('unavailable', { reason: 'not_built' })
    case 'rate_limited': return apiError('rate_limited', error.retryAfterMs === undefined ? {} : { headers: { 'Retry-After': String(Math.max(1, Math.ceil(error.retryAfterMs / 1000))) } })
    case 'upstream_unavailable': return apiError('unavailable')
    case 'upstream_malformed': return apiError('bad_answer')
    default: return apiError('unknown')
  }
}

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })

/** The hub's view and the copy's text, as routes 161 to 163 answer it. Checked: a malformed hub answer throws (500). */
export function detailOf(v: ConnectionView, text: ConnectionText): ConnectionDetail {
  return ConnectionDetailSchema.parse({
    id: v.accountId, slug: v.slug, name: text.name, about: text.about, generation: v.generation, rev: v.policyRev,
    transport: v.transport, path: v.path, connector: v.connector, destinations: v.destinations, era: v.era, settings: v.settings,
    trusted: v.trusted, paused: v.paused, state: v.state,
    list: v.list === null ? null : { fetchedAt: instant(v.list.fetchedAtMs), ttlMs: v.list.ttlMs, complete: v.list.complete },
    // The hub answers a personal connection only to its owner, so a view that names an owner is the reader's own.
    ...(v.owner !== null ? { personal: true as const } : {}),
  } satisfies ConnectionDetail)
}

/**
 * After the hub took a change to one connection's tools, trust or credential (routes 169, 164, 166 and 69's sign-in,
 * which can make it live with the confirms it kept): copy that connection from the hub
 * into D1 now, so the prompt (which reads the copy, `promptConnections`) is current when the route answers and the next
 * turn builds on it. The full sync's rules apply (`only` narrows it to this connection). The hub's change is already made,
 * so a failure here can't fail the route (the caller would see an error for a change that happened, and retry into a
 * stale-revision refusal): it is logged by its code, and the turn-start, sweep or Tools-page sync catches the copy up.
 */
export async function refreshCopy(c: ConnectionsCtx, accountId: string, job: string): Promise<void> {
  try {
    const r = await storesOf(c).toolConnections.sync({
      hub: gatewayOf(c), requestId: c.requestId, only: accountId,
      // As registry.ts's `answered`: the clock once the hub has answered, never before the request's own.
      now: () => Math.max(c.nowMs, Date.now()),
      log: e => console.error({ ...e, requestId: c.requestId }),
    })
    if (!r.ok) console.error({ event: 'tool_connection_refresh_failed', job, accountId, requestId: c.requestId, code: r.code })
  } catch (err) {
    console.error({ event: 'tool_connection_refresh_failed', job, accountId, requestId: c.requestId, error: safeError(err) })
  }
}
