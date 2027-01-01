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
import { SECURITY_HEADERS, apiError, isUnchanged, keepPhotoHeaders, markedBy } from './http.ts'
import { RELEASE_HEADER } from '../shared/release-header.ts'
import { respond, withSecurityHeaders } from '../shared/security-headers.ts'
import { STORE_BINDINGS, matchRoute } from './routes.ts'
import type { HandlerEnv, Route } from './routes.ts'
import type { LiveList } from '../shared/contract/keys.ts'
import type { FilesMarked } from '../shared/contract/runs.ts'
import type { Principal } from './auth/principal.ts'
import { safeError } from './safe-error.ts'
import { markOutcome, setAttrs, withSpan } from './trace/span.ts'

// The commit the build came from (vite.config.ts `define`), `dev` outside CI and deploys.
declare const __RELEASE_SHA__: string

export interface ApiParts {
  authenticate: typeof authenticate
  checkOrigin: typeof checkOrigin
  checkAccess: typeof checkAccess
  /** The D1-backed stores sign-in and access read (W2's data layer). */
  stores: (env: Env) => AuthStores
  routes: readonly Route[]
  accessMatrix: readonly AccessRow[]
  /** The sockets' live notice (BrandAgent `listsChanged`): a write row's lists after its 2xx, the person lists to `ownerId` only, with the Library files it deleted or restored. */
  changed: (env: Env, lists: readonly LiveList[], ownerId: string | null, files?: FilesMarked) => Promise<void>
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

/** `res`, naming the build that answered, so a tab left open across a release can tell. */
export function named(res: Response): Response {
  res.headers.set(RELEASE_HEADER, __RELEASE_SHA__)
  return res
}

/**
 * One `/api` request in one span, from before sign-in to the answer the client gets: its route (the pattern, never the
 * path's ids), the matrix row's class, who asked by role, the status sent and our outcome. A refusal (sign-in, Origin,
 * the matrix, the object gate) is `refused` with its closed reason, never an error; a 5xx is an error.
 */
export function api(parts: ApiParts, request: Request, env: Env, ctx: ExecutionContext, requestId: string): Promise<Response> {
  return withSpan('api.request', { 'inhouse.request_id': requestId }, async span => {
    const note: Outcome = { outcome: undefined }
    const res = await answer(parts, request, env, ctx, requestId, span, note)
    named(res)
    span.setAttribute('http.response.status_code', res.status)
    markOutcome(span, note.outcome ?? (res.status >= 500 ? 'failed' : 'ok'), res.status >= 500)
    return res
  })
}

/** What `answer` learned about the request's outcome before its status says it (a refusal, say). */
interface Outcome { outcome: string | undefined }

/**
 * Tells the open tabs `lists` changed, after the answer. A failed notice is logged (`at`: the route, or the sign-in),
 * never the request's failure: the tab that wrote has its answer, the others catch up on focus.
 */
function tell(parts: ApiParts, env: Env, ctx: ExecutionContext, lists: readonly LiveList[], ownerId: string | null, requestId: string, at: { method: string; pattern: string } | { step: 'sign-in' }, files?: FilesMarked): void {
  ctx.waitUntil(parts.changed(env, lists, ownerId, ...(files === undefined ? [] : [files])).catch((err: unknown) => {
    console.error({ event: 'live_notice_failed', requestId, ...at, error: safeError(err) })
  }))
}

async function answer(parts: ApiParts, request: Request, env: Env, ctx: ExecutionContext, requestId: string, span: Span, note: Outcome): Promise<Response> {
  // A refusal's answer, with what refused it on the span: the step and its closed reason (what the client is told).
  const refuse = (at: string, code: Parameters<typeof apiError>[0], reason?: string): Response => {
    note.outcome = code === 'unavailable' ? 'unavailable' : 'refused'
    setAttrs(span, { 'inhouse.refused_at': at, 'inhouse.reason': reason ?? code })
    return apiError(code, reason ? { reason } : {})
  }
  const nowMs = Date.now()
  let stores: AuthStores
  try {
    stores = parts.stores(env)
  } catch (err) {
    console.error({ event: 'auth_store_failed', requestId, error: err instanceof Error ? err.name : 'unknown' })
    return apiError('unavailable')
  }
  const auth = await parts.authenticate(request, env, stores, nowMs, requestId)
  if ('refused' in auth) return refuse('auth', auth.refused, 'reason' in auth ? auth.reason : undefined)
  const { principal } = auth
  span.setAttribute('inhouse.role', roleOf(principal))
  // A person's first sign-in bound their invite: every open Members page drops their Invited tag now.
  if (auth.bound) tell(parts, env, ctx, ['members'], ownerOf(principal), requestId, { step: 'sign-in' })
  // The API serves no CORS: a preflight gets 405, never a route.
  if (request.method === 'OPTIONS') return respond(SECURITY_HEADERS, 405, { headers: { Allow: 'GET, HEAD, POST, PUT, DELETE' } })
  const upgrade = request.headers.get('Upgrade')?.toLowerCase() === 'websocket'
  if (upgrade || (request.method !== 'GET' && request.method !== 'HEAD')) {
    const reason = parts.checkOrigin(request, env)
    if (reason) return refuse('origin', 'forbidden', reason)
  }
  const { pathname } = new URL(request.url)
  const found = matchRoute(parts.routes, request.method, pathname)
  if (!found) return refuse('route', 'not_found')
  span.setAttribute('inhouse.route', `${found.route.method} ${found.route.pattern}`)
  const row = parts.accessMatrix.find(r => r.method === found.route.method && r.pattern === found.route.pattern)
  if (!row) {
    console.error({ event: 'route_without_matrix_row', requestId, method: found.route.method, pattern: found.route.pattern })
    return apiError('unknown')
  }
  span.setAttribute('inhouse.matrix_class', row.class)
  const decision = parts.checkAccess(principal, row, undefined, nowMs)
  if ('refused' in decision) return refuse('matrix', 'forbidden', decision.reason)
  const gate = objectGate(principal, row, nowMs)
  // A `report` row's handler gets no stores; every other handler's stores close at the first refusal.
  const handlerStores = row.class === 'report' ? undefined : closedAfterRefusal(stores, () => gate.refusal !== null)
  let response: Response
  try {
    response = await found.route.handler({
      request, env: handlerEnv(env), ctx, principal, params: found.params, requestId, nowMs, stores: handlerStores, access: { requireObject: gate.requireObject },
    })
  } catch (err) {
    // A refusal answers 403 whatever the handler threw after it (a closed store's StoresClosed included).
    if (gate.refusal) return refuse('object', 'forbidden', gate.refusal.reason)
    if (err instanceof AccessRefusedError) return refuse('object', 'forbidden', err.reason)
    // D1 or R2 failed (the stores' storage boundary, server/db/sql.ts): 503, logged by name. Anything else is a bug: 500.
    if (err instanceof StoreUnavailableError) {
      console.error({ event: 'store_unavailable', requestId, error: err.name })
      note.outcome = 'unavailable'
      return apiError('unavailable')
    }
    throw err
  }
  // Fails closed on the outcome, not the call: any refusal is 403 whatever the handler answered (it may have caught it),
  // and a row whose rule needs the object never answers 1xx or 2xx (a 101 upgrade included) without a passing check.
  if (gate.refusal) return refuse('object', 'forbidden', gate.refusal.reason)
  if (decision.objectCheck === 'required' && response.status < 300 && !gate.passed) {
    console.error({ event: 'object_check_skipped', requestId, method: row.method, pattern: row.pattern })
    return apiError('unknown')
  }
  const { route } = found
  const changes = route.changes ?? []
  // A write's 2xx, or the redirect a read that writes answers with (the sign-in's return), unless the handler said its
  // answer changed nothing (`changedNothing`).
  const told = (response.status >= 200 && response.status < 300 || (route.method === 'GET' && response.status === 303)) && !isUnchanged(response)
  if (changes.length > 0 && told) tell(parts, env, ctx, changes, ownerOf(principal), requestId, { method: route.method, pattern: route.pattern }, markedBy(response))
  // The photo route's stricter CSP and caching survive the wrap (only those exact values: http.ts).
  return keepPhotoHeaders(response, withSecurityHeaders(SECURITY_HEADERS, response))
}
