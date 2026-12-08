// The /api/* request path (p2-design sections 2 to 4): authenticate (401 before any route lookup, so an unknown path
// without a JWT is 401, not 404), the Origin check on non-GET and on a WebSocket upgrade, the route (unknown: 404), its
// matrix row (none: 500, never the handler), checkAccess, then the handler. Every answer carries the security headers
// and no-store: the errors through server/http.ts, and a handler's own Response is wrapped here, so no handler can opt
// out. Its parts come in as `ApiParts` (server/index.ts passes the real ones), so tests can drive the path itself.
// A write row's 2xx then tells the open tabs which lists it changed (its `changes`), after the answer, never in its way.
import type { AccessRow } from './access-matrix.ts'
import { AccessRefusedError, closedAfterRefusal, objectGate } from './auth/index.ts'
import type { AuthStores, authenticate, checkAccess, checkOrigin } from './auth/index.ts'
import { StoreUnavailableError } from './db/sql.ts'
import { SECURITY_HEADERS, apiError, keepPhotoHeaders } from './http.ts'
import { respond, withSecurityHeaders } from '../shared/security-headers.ts'
import { STORE_BINDINGS, matchRoute } from './routes.ts'
import type { HandlerEnv, Route } from './routes.ts'
import type { LiveList } from '../shared/contract/keys.ts'
import type { Principal } from './auth/principal.ts'
import { safeError } from './safe-error.ts'
import { withSpan } from './trace/span.ts'

export interface ApiParts {
  authenticate: typeof authenticate
  checkOrigin: typeof checkOrigin
  checkAccess: typeof checkAccess
  /** The D1-backed stores sign-in and access read (W2's data layer). */
  stores: (env: Env) => AuthStores
  routes: readonly Route[]
  accessMatrix: readonly AccessRow[]
  /** The sockets' live notice (BrandAgent `listsChanged`): a write row's lists after its 2xx, the person lists to `ownerId` only. */
  changed: (env: Env, lists: readonly LiveList[], ownerId: string | null) => Promise<void>
}

/** The caller as a span names it: a person's role, or the service token's name. */
const roleOf = (p: Principal): string => (p.kind === 'person' ? p.role : p.name)

/** Whose person lists a write changed: the caller's own, when it has a member row. */
const ownerOf = (p: Principal): string | null => ('memberId' in p ? p.memberId : null)

/**
 * The handler's env: a new frozen object with every binding but `STORE_BINDINGS` (`DB`, `FILES`), so a handler that
 * casts its `env` still finds no D1 or R2 binding on it.
 */
export function handlerEnv(env: Env): HandlerEnv {
  const drop: readonly string[] = STORE_BINDINGS
  return Object.freeze(Object.fromEntries(Object.entries(env).filter(([k]) => !drop.includes(k)))) as HandlerEnv
}

export async function api(parts: ApiParts, request: Request, env: Env, ctx: ExecutionContext, requestId: string): Promise<Response> {
  const nowMs = Date.now()
  let stores: AuthStores
  try {
    stores = parts.stores(env)
  } catch (err) {
    console.error({ event: 'auth_store_failed', requestId, error: err instanceof Error ? err.name : 'unknown' })
    return apiError('unavailable')
  }
  const auth = await parts.authenticate(request, env, stores, nowMs, requestId)
  if ('refused' in auth) return apiError(auth.refused, 'reason' in auth ? { reason: auth.reason } : {})
  const { principal } = auth
  // The API serves no CORS: a preflight gets 405, never a route.
  if (request.method === 'OPTIONS') return respond(SECURITY_HEADERS, 405, { headers: { Allow: 'GET, HEAD, POST, PUT, DELETE' } })
  const upgrade = request.headers.get('Upgrade')?.toLowerCase() === 'websocket'
  if (upgrade || (request.method !== 'GET' && request.method !== 'HEAD')) {
    const reason = parts.checkOrigin(request, env)
    if (reason) return apiError('forbidden', { reason })
  }
  const { pathname } = new URL(request.url)
  const found = matchRoute(parts.routes, request.method, pathname)
  if (!found) return apiError('not_found')
  const row = parts.accessMatrix.find(r => r.method === found.route.method && r.pattern === found.route.pattern)
  if (!row) {
    console.error({ event: 'route_without_matrix_row', requestId, method: found.route.method, pattern: found.route.pattern })
    return apiError('unknown')
  }
  const decision = parts.checkAccess(principal, row, undefined, nowMs)
  if ('refused' in decision) return apiError('forbidden', decision.reason ? { reason: decision.reason } : {})
  const gate = objectGate(principal, row, nowMs)
  // A `report` row's handler gets no stores; every other handler's stores close at the first refusal.
  const handlerStores = row.class === 'report' ? undefined : closedAfterRefusal(stores, () => gate.refusal !== null)
  let response: Response
  try {
    // The handler's span: its route (the pattern, never the path's ids), who asked by role, and its status.
    response = await withSpan('api.request', {
      'inhouse.request_id': requestId, 'inhouse.route': `${found.route.method} ${found.route.pattern}`, 'inhouse.role': roleOf(principal),
    }, async span => {
      const res = await found.route.handler({
        request, env: handlerEnv(env), ctx, principal, params: found.params, requestId, nowMs, stores: handlerStores, access: { requireObject: gate.requireObject },
      })
      span.setAttribute('http.response.status_code', res.status)
      return res
    })
  } catch (err) {
    // A refusal answers 403 whatever the handler threw after it (a closed store's StoresClosed included).
    if (gate.refusal) return apiError('forbidden', gate.refusal.reason ? { reason: gate.refusal.reason } : {})
    if (err instanceof AccessRefusedError) return apiError('forbidden', err.reason ? { reason: err.reason } : {})
    // D1 or R2 failed (the stores' storage boundary, server/db/sql.ts): 503, logged by name. Anything else is a bug: 500.
    if (err instanceof StoreUnavailableError) {
      console.error({ event: 'store_unavailable', requestId, error: err.name })
      return apiError('unavailable')
    }
    throw err
  }
  // Fails closed on the outcome, not the call: any refusal is 403 whatever the handler answered (it may have caught it),
  // and a row whose rule needs the object never answers 1xx or 2xx (a 101 upgrade included) without a passing check.
  if (gate.refusal) return apiError('forbidden', gate.refusal.reason ? { reason: gate.refusal.reason } : {})
  if (decision.objectCheck === 'required' && response.status < 300 && !gate.passed) {
    console.error({ event: 'object_check_skipped', requestId, method: row.method, pattern: row.pattern })
    return apiError('unknown')
  }
  const { route } = found
  if (route.method !== 'GET' && route.changes.length > 0 && response.status >= 200 && response.status < 300) {
    // A failed notice is logged, never the write's failure: the tab that wrote has its answer, the others catch up on focus.
    ctx.waitUntil(parts.changed(env, route.changes, ownerOf(principal)).catch((err: unknown) => {
      console.error({ event: 'live_notice_failed', requestId, method: route.method, pattern: route.pattern, error: safeError(err) })
    }))
  }
  // The photo route's stricter CSP and caching survive the wrap (only those exact values: http.ts).
  return keepPhotoHeaders(response, withSecurityHeaders(SECURITY_HEADERS, response))
}
