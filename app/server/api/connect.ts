// Routes A and B (P5 W1, p5-w1.md section 9): the Inhouse team connects an OAuth tool (Slack) through the hub's
// ConnectGateway (binding `HUB_CONNECT`, product server code only). Both rows are `technical`; route A allows `inhouse`
// and route B `admin` and `inhouse` (M4-X, below), so a Member (and an Admin on route A) gets 403 from the matrix before
// any hub call; each handler checks the principal again.
// - No token, code or verifier is logged by our code, stored in D1 or returned. Route B reads only `code`, `state` and
//   `error` from its query and forwards nothing else; the AS's `error` value is never echoed.
// - Route B is a GET (the AS redirects the browser), so P2's Origin check doesn't apply: the state's member binding at
//   the hub is the CSRF guard. Stated residual: the platform's request logs may record B's URL with `code` and `state`;
//   both are one-use, PKCE-bound and expire in 10 minutes.
// - Stage 1 M4-X (W1, section 6): route B also takes an Admin, on the brand's host, back from a connection's sign-in they
//   started (route 165). The actor kind forwarded is the caller's own (`admin`), and the hub's pending item binds the
//   member and the kind, so only the Admin who started may finish, and only while the connection still allows it (the hub
//   checks the right again before the code leaves). An Admin's return is only ever a connection's (`mcp:`): any other
//   state is `state_invalid` here, before the hub. An Admin's saved login also rings the admins' bell
//   (`connection_login_given`). Route A stays the Inhouse team's.
import type { CallerScope, ConnectGateway, ConnectReturn } from '../../hub/index/contract.ts'
import { ConnectOutcomeSchema, ConnectorAccountIdSchema } from '../../shared/contract/audit.ts'
import { ConnectionIdSchema } from '../../shared/contract/connections.ts'
import type { ConnectOutcome } from '../../shared/contract/audit.ts'
import type { AgentErrorCode } from '../../shared/contract/index.ts'
import { respond } from '../../shared/security-headers.ts'
import { apiError, apiJson, SECURITY_HEADERS } from '../http.ts'
import { storesOf, writer } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import type { ConnectorLastState } from '../db/connector-accounts.ts'
import type { HandlerEnv } from '../routes.ts'

/**
 * The ConnectGateway methods these routes call. Stage 1 M4 (#674): the return's `actorKind` and `iss` are required here,
 * so the callback can't forget to forward them (`iss: null` when the return carried none).
 */
export type ConnectBinding = Pick<ConnectGateway, 'startConnect' | 'listAccounts'> & {
  completeConnect(scope: CallerScope, req: Parameters<ConnectGateway['completeConnect']>[1] & ConnectReturn): ReturnType<ConnectGateway['completeConnect']>
  failConnect(scope: CallerScope, req: Parameters<ConnectGateway['failConnect']>[1] & ConnectReturn): ReturnType<ConnectGateway['failConnect']>
}
/** The generated binding (`HUB_CONNECT: Service`, entrypoint ConnectGateway of inhouse-hub). */
export type ConnectCtx = ApiCtx & { env: Pick<HandlerEnv, 'HUB_CONNECT'> }

/**
 * The binding as the hub's contract. `wrangler types` types a service binding to a named entrypoint of another Worker
 * as a bare `Service` (it can't see the hub's code), so the RPC methods are typed from the hub's plain contract file;
 * every answer is a HubResult the handlers check.
 */
const gateway = (c: ConnectCtx): ConnectBinding => c.env.HUB_CONNECT as unknown as ConnectBinding

const scope = (c: ApiCtx) => ({ kind: 'server' as const, job: 'connect', requestId: c.requestId })

/** The Inhouse member calling, now (P2's principal); null for anyone else. */
const inhouseMember = (c: ApiCtx): string | null => (c.principal.kind === 'inhouse' ? c.principal.memberId : null)

/** Who finishes a sign-in at route B: the Inhouse team, or (M4-X) an Admin. Null for anyone else. */
function finisherOf(c: ApiCtx): { memberId: string; actorKind: ConnectReturn['actorKind'] } | null {
  const p = c.principal
  if (p.kind === 'inhouse') return { memberId: p.memberId, actorKind: 'inhouse' }
  if (p.kind === 'person' && p.role === 'admin') return { memberId: p.memberId, actorKind: 'admin' }
  return null
}

/** A connection's account id (`mcp:<slug>`, exactly the route schema's), the only kind an Admin signs in to (M4-X). */
const isConnection = (accountId: string | null): boolean => accountId !== null && ConnectionIdSchema.safeParse(accountId).success

/** `slack:workspace` → `slack`. */
const connectorOf = (accountId: string) => accountId.split(':')[0]!

/** A hub error code as this API's error (route A). */
const API_ERROR: Partial<Record<ConnectOutcome, AgentErrorCode>> = {
  invalid_args: 'invalid',
  unknown_tool: 'not_found',
  rate_limited: 'rate_limited',
  upstream_unavailable: 'unavailable',
  upstream_rejected: 'unavailable',
  key_unavailable: 'unavailable',
}

/**
 * Route A, `POST /api/connect/:accountId/start`: `{ authorizeUrl, expiresAt }`; the client navigates there. Writes the
 * row's `last_state = 'connecting'` (rev + 1) and a `tools.connect_start` line.
 */
export async function startConnect(c: ConnectCtx): Promise<Response> {
  const memberId = inhouseMember(c)
  if (!memberId) return apiError('forbidden')
  const id = ConnectorAccountIdSchema.safeParse(c.params.accountId)
  if (!id.success) return apiError('not_found')
  const r = await gateway(c).startConnect(scope(c), { accountId: id.data, memberId })
  if (!r.ok) {
    const code = r.error.code
    return apiError(API_ERROR[code] ?? (code === 'internal' ? 'unknown' : 'conflict'), API_ERROR[code] || code === 'internal' ? {} : { reason: code })
  }
  await storesOf(c).connectors.connectStarted(id.data, connectorOf(id.data), writer(c))
  return apiJson({ authorizeUrl: r.value.authorizeUrl, expiresAt: r.value.expiresAt })
}

/**
 * The account a state routes to: base64url(accountId) before the dot. A copy of `stateAccount` in
 * app/hub/oauth/protocol.ts (the product can only `import type` from the hub). A routing hint for the redirect only,
 * never a trust decision: the hub decides the outcome, and D1 is written only for a state the hub accepted.
 */
export function stateAccountHint(state: string | null): string | null {
  if (!state) return null
  const dot = state.indexOf('.')
  if (dot <= 0 || dot !== state.lastIndexOf('.') || dot > 120) return null
  try {
    const b64 = state.slice(0, dot).replaceAll('-', '+').replaceAll('_', '/')
    const id = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), ch => ch.charCodeAt(0)))
    return ConnectorAccountIdSchema.safeParse(id).success ? id : null
  } catch {
    return null
  }
}

/**
 * Hub answers that prove it took the state's pending item (the hub answers each only after that check passed: the
 * code exchange, its checks and the connect's own epoch), so the state's prefix names the account and may become a D1
 * key. An allow-list (#676): any other answer, `state_invalid`, `invalid_args`, `internal` and every code added since
 * (M4's `not_built`, `connections_off` and the rest) included, proves nothing, since a refusal that comes before the
 * state check, or a forged state, could produce it. `credentials_rejected` is not on it (#686): a code exchange never
 * answers it (only a refresh does), so it proves nothing. The hub pins its side: every refusal before the take is
 * `invalid_args`, `state_invalid` or `internal` (hub/oauth/flow.test.ts, "a forged state").
 */
export const PROVEN: ReadonlySet<ConnectOutcome> = new Set<ConnectOutcome>([
  'not_configured', 'key_unavailable', 'upstream_rejected', 'upstream_unavailable', 'rate_limited',
  'connect_refused', 'client_fault', 'workspace_mismatch', 'scope_mismatch', 'connect_stale',
])

/**
 * The hub's state for an account as the row's `last_state` (`listAccounts`); `failed` when the hub can't say, a thrown
 * call included, so the row and its line still land and the browser still gets its redirect.
 */
async function hubLastState(c: ConnectCtx, accountId: string): Promise<Exclude<ConnectorLastState, 'connecting'>> {
  let rows: Awaited<ReturnType<ConnectBinding['listAccounts']>>
  try {
    rows = await gateway(c).listAccounts(scope(c))
  } catch {
    return 'failed'
  }
  const row = rows.ok ? rows.value.find(r => r.accountId === accountId) : undefined
  if (!row) return 'failed'
  return ({ active: 'connected', failed: 'failed', disconnected: 'disconnected', empty: 'never' } as const)[row.status.state]
}

function redirect(location: string): Response {
  return respond(SECURITY_HEADERS, 303, { headers: { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } })
}

/**
 * Route B, `GET /api/connect/callback`: the AS redirects the browser here. `completeConnect` (or `failConnect` on
 * `?error=`) with the signed-in Inhouse member's (or, for a connection, the Admin's) id and actor kind, then `303` to `/tools/<connector>?connected=1`, to
 * `/tools/<connector>?connect_error=<code>` when the account is known, or `/tools?connect_error=<code>`. The code is
 * from the closed list, never upstream text. The row and its `tools.connect` line are written once, and only for a
 * state the hub accepted (a `state_invalid` writes nothing).
 */
export async function connectCallback(c: ConnectCtx): Promise<Response> {
  const finisher = finisherOf(c)
  if (!finisher) return apiError('forbidden')
  const { memberId, actorKind } = finisher
  const q = new URL(c.request.url).searchParams
  const state = q.get('state')
  const code = q.get('code')
  const error = q.get('error')
  // Stage 1 M4 (N40, #674): every `iss` the return carried, in order (null for none), and who finished it (the caller's
  // own kind, M4-X). Forwarded as they are; M4-O1a's hub checks them.
  const iss = q.getAll('iss')
  const forwarded: ConnectReturn = { actorKind, iss: iss.length > 0 ? iss : null }
  const hub = gateway(c)

  let outcome: ConnectOutcome
  let confirmed: string | null = null
  // M4-X: an Admin finishes only a connection's sign-in. Slack's (or a forged) state never reaches the hub from an Admin,
  // and the redirect doesn't name the account it pointed at.
  const notTheirs = actorKind === 'admin' && !isConnection(stateAccountHint(state))
  try {
    if (notTheirs) {
      outcome = 'state_invalid'
    } else if (error !== null) {
      const r = await hub.failConnect(scope(c), { state: state ?? '', memberId, error: error.slice(0, 512), ...forwarded })
      if (r.ok && r.value.accountId) {
        outcome = 'connect_refused'
        confirmed = r.value.accountId
      } else outcome = r.ok ? 'state_invalid' : asOutcome(r.error.code)
    } else if (!state || !code) {
      outcome = 'state_invalid'
    } else {
      const r = await hub.completeConnect(scope(c), { state, code, memberId, ...forwarded })
      outcome = r.ok ? 'ok' : asOutcome(r.error.code)
      if (r.ok) confirmed = r.value.accountId
      // Only an answer that proves the hub took the state's item (which names the prefix's account) makes the prefix
      // a write key (`PROVEN`). Anything else proves nothing: a forged state, or a refusal before the check, gives it.
      else if (PROVEN.has(outcome)) confirmed = stateAccountHint(state)
    }
  } catch {
    // A thrown RPC (the hub unreachable mid-call): the browser still gets a redirect, never a 500 page. Nothing written.
    outcome = 'internal'
    confirmed = null
  }

  if (confirmed) {
    const last = outcome === 'ok' ? 'connected' : await hubLastState(c, confirmed)
    await storesOf(c).connectors.connectEnded(confirmed, connectorOf(confirmed), outcome, last, writer(c))
    if (outcome === 'ok' && actorKind === 'admin') await storesOf(c).toolConnections.adminGaveLogin(confirmed, 'signin', writer(c))
  }
  const account = notTheirs ? null : confirmed ?? stateAccountHint(state)
  if (outcome === 'ok' && account) return redirect(`/tools/${connectorOf(account)}?connected=1`)
  return redirect(account ? `/tools/${connectorOf(account)}?connect_error=${outcome}` : `/tools?connect_error=${outcome}`)
}

/** A hub code from the closed list, else `internal` (never a string from elsewhere). */
const asOutcome = (code: unknown): ConnectOutcome => {
  const parsed = ConnectOutcomeSchema.safeParse(code)
  return parsed.success && parsed.data !== 'ok' ? parsed.data : 'internal'
}
