// What the connection routes share (Stage 1 M4, routes 160 to 171; section 6 of the M4 plan): the hub's ConnectGateway
// as the binding `HUB_CONNECT`, the caller as the hub's actor, a hub refusal as this API's error, and the answer of
// every route M4-R2 landed before the package that fills it. One file per route group in this folder; each owner fills
// its own (registry.ts is M4-R2's: 161 to 163 and 171).
import type { CallerScope, ConnectGateway, ConnectionActor, ConnectionView, HubError } from '../../../hub/index/contract.ts'
import { ConnectionDetailSchema } from '../../../shared/contract/connections.ts'
import type { ConnectionDetail } from '../../../shared/contract/connections.ts'
import { apiError } from '../../http.ts'
import type { ApiCtx } from '../../db/handler-kit.ts'
import type { ConnectionText } from '../../db/tool-connections.ts'
import type { Handler, HandlerEnv } from '../../routes.ts'

/** The ConnectGateway methods M4-R2's routes call. */
export type ConnectionsGateway = Pick<ConnectGateway, 'prepareConnection' | 'getConnection' | 'updateConnection' | 'removeConnection' | 'listConnections'>

export type ConnectionsCtx = ApiCtx & { env: Pick<HandlerEnv, 'HUB_CONNECT'> }

/**
 * The binding as the hub's contract (`wrangler types` types it a bare `Service`, as api/connect.ts says); every answer
 * is a HubResult the handlers check.
 */
export const gatewayOf = (c: ConnectionsCtx): ConnectionsGateway => c.env.HUB_CONNECT as unknown as ConnectionsGateway

export const scopeOf = (c: Pick<ApiCtx, 'requestId'>, job: string): CallerScope => ({ kind: 'server', job, requestId: c.requestId })

/** Who acts, as the hub's actor: the Inhouse team, or an Admin. Null for anyone else (a Member, a service). */
export function actorOf(c: Pick<ApiCtx, 'principal'>): ConnectionActor | null {
  const p = c.principal
  if (p.kind === 'inhouse') return { kind: 'inhouse', memberId: p.memberId }
  if (p.kind === 'person' && p.role === 'admin') return { kind: 'admin', memberId: p.memberId }
  return null
}

/** The Inhouse team's actor; null for anyone else. */
export function inhouseActor(c: Pick<ApiCtx, 'principal'>): ConnectionActor | null {
  const a = actorOf(c)
  return a?.kind === 'inhouse' ? a : null
}

/**
 * A route M4 landed before its package (section 1): 503 `unavailable`, reason `not_built`. Nothing is read or written.
 * The matrix's rule still runs first (a refused caller gets 403, as for any route).
 */
export const notBuilt: Handler = async () => apiError('unavailable', { reason: 'not_built' })

/**
 * A hub refusal as this API's answer, by its code alone (the hub's message is never read or echoed). `invalid_args`
 * covers every refusal of the request itself: a destination the hub won't take, a slug another connection holds or
 * one that was removed (never prepared again), the brand's 20 connections.
 */
export function connectionFailure(error: HubError): Response {
  switch (error.code) {
    case 'invalid_args': return apiError('invalid')
    case 'unknown_tool': return apiError('not_found')
    case 'connect_stale': return apiError('conflict')
    case 'not_built': return apiError('unavailable', { reason: 'not_built' })
    case 'rate_limited': return apiError('rate_limited', error.retryAfterMs === undefined ? {} : { headers: { 'Retry-After': String(Math.max(1, Math.ceil(error.retryAfterMs / 1000))) } })
    case 'upstream_unavailable': return apiError('unavailable')
    default: return apiError('unknown')
  }
}

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })

/** The hub's view and the copy's text, as routes 161 to 163 answer it. Checked: a malformed hub answer throws (500). */
export function detailOf(v: ConnectionView, text: ConnectionText): ConnectionDetail {
  return ConnectionDetailSchema.parse({
    id: v.accountId, slug: v.slug, name: text.name, about: text.about, generation: v.generation, rev: v.policyRev,
    transport: v.transport, path: v.path, connector: v.connector, destinations: v.destinations, era: v.era, settings: v.settings,
    trusted: v.trusted, adminMaySignIn: v.adminMaySignIn, paused: v.paused, state: v.state,
    list: v.list === null ? null : { fetchedAt: instant(v.list.fetchedAtMs), ttlMs: v.list.ttlMs, complete: v.list.complete },
  } satisfies ConnectionDetail)
}
