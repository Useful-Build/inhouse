// Route B: a connection's sign-in comes back (the start is route 165, api/tool-connections/signin.ts) through the hub's
// ConnectGateway (binding `HUB_CONNECT`, product server code only). Its row is `baseline` and allows `admin` only,
// so a Member gets 403 from the matrix before any hub call; the handler checks the principal again. Route A, the
// static Slack account's connect, is gone since open-tools T3b: Slack signs in as a connection by address.
// - No token, code or verifier is logged by our code, stored in D1 or returned. Route B forwards only `code`, `state`,
//   `iss` and `error` to the hub. The AS's `error` and `error_description` come back to the page only bounded
//   (shared/vendor-error.ts), only once the hub accepted the state, and only for Copy details; never logged or audited.
// - Route B is a GET (the AS redirects the browser), so the Origin check doesn't apply: the state's member binding at
//   the hub is the CSRF guard. Stated residual: the platform's request logs may record B's URL with `code` and `state`;
//   both are one-use, PKCE-bound and expire in 10 minutes.
// - Only an Admin acts: the hub sends the sign-in back to the brand's one host (its own config, never a
//   caller's address), and a connection's pending item (route 165) binds the member, so
//   only the one who started may finish.
import type { CallerScope, ConnectGateway, ConnectReturn } from '../../hub/index/contract.ts'
import { ConnectOutcomeSchema, ConnectorAccountIdSchema } from '../../shared/contract/audit.ts'
import type { ConnectOutcome } from '../../shared/contract/audit.ts'
import { respond } from '../../shared/security-headers.ts'
import { apiError, changedNothing, SECURITY_HEADERS } from '../http.ts'
import { storesOf, writer } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import type { ConnectorLastState } from '../db/connector-accounts.ts'
import type { HandlerEnv } from '../routes.ts'
import { actorOf, refreshCopy } from './tool-connections/kit.ts'
import { safeError } from '../safe-error.ts'
import { markOutcome, setAttrs, withSpan } from '../trace/span.ts'
import { reasonOf } from './tool-connections/detect.ts'
import { CONNECT_VENDOR_DETAIL_PARAM, CONNECT_VENDOR_ERROR_PARAM } from '../../shared/contract/error-codes.ts'
import { vendorError, type VendorError } from '../../shared/vendor-error.ts'

/**
 * The ConnectGateway methods this route calls. The return's `iss` is required here,
 * so the callback can't forget to forward them (`iss: null` when the return carried none).
 */
export type ConnectBinding = Pick<ConnectGateway, 'listAccounts'> & {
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

/** `mcp:helpdesk` → `mcp`. */
const connectorOf = (accountId: string) => accountId.split(':')[0]!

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
 * key. An allow-list any other answer, `state_invalid`, `invalid_args`, `internal` and every code added since
 * (`not_built` and the rest) included, proves nothing, since a refusal that comes before the
 * state check, or a forged state, could produce it. `credentials_rejected` is not on it: a code exchange never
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
 * `?error=`) with the signed-in Admin's member id, then `303` to `/tools/<connector>?connected=1`, to
 * `/tools/<connector>?connect_error=<code>` when the account is known, or `/tools?connect_error=<code>`. The code is
 * from the closed list, never upstream text; a `connect_refused` from the hub adds `&connect_reason=<reason>`, a listed
 * reason (shared/connect-reasons.ts), so the page can say why. The AS's own `?error=` is echoed only once the hub accepted
 * the state, and only bounded (shared/vendor-error.ts: a plain code and a cut description) for the page's Copy details;
 * never in a log or audit line. The row and its `tools.connect` line are written once, and only for a state the hub
 * accepted (a `state_invalid` writes nothing), and only then are the open tabs told Tools changed (route 69's `changes`).
 */
export function connectCallback(c: ConnectCtx): Promise<Response> {
  return withSpan('connect.callback', { 'inhouse.request_id': c.requestId }, span => callback(c, span))
}

async function callback(c: ConnectCtx, span: Span): Promise<Response> {
  const actor = actorOf(c)
  if (!actor) return apiError('forbidden')
  const { memberId } = actor
  const q = new URL(c.request.url).searchParams
  const state = q.get('state')
  const code = q.get('code')
  const error = q.get('error')
  // Every `iss` the return carried, in order (null for none), forwarded as they are; the hub checks them.
  const iss = q.getAll('iss')
  const forwarded: ConnectReturn = { iss: iss.length > 0 ? iss : null }
  const hub = gateway(c)

  let outcome: ConnectOutcome
  let confirmed: string | null = null
  // A refused sign-in's reason, from the fixed list only (`reasonOf`), so the page can say what went wrong.
  let refusal: string | null = null
  // The login server's own error on a refused return, bounded, once the hub accepted the state (never from a forged one).
  let said: VendorError | null = null
  try {
    if (error !== null) {
      const r = await hub.failConnect(scope(c), { state: state ?? '', memberId, error: error.slice(0, 512), ...forwarded })
      if (r.ok && r.value.accountId) {
        outcome = 'connect_refused'
        confirmed = r.value.accountId
        said = vendorError(error, q.get('error_description'))
      } else {
        outcome = r.ok ? 'state_invalid' : asOutcome(r.error.code)
        // The hub's own refusal of the return (an `iss` that isn't the login server's) names its listed reason too.
        if (!r.ok && outcome === 'connect_refused') refusal = reasonOf(r.error)
      }
    } else if (!state || !code) {
      outcome = 'state_invalid'
    } else {
      const r = await hub.completeConnect(scope(c), { state, code, memberId, ...forwarded })
      outcome = r.ok ? 'ok' : asOutcome(r.error.code)
      if (!r.ok && outcome === 'connect_refused') refusal = reasonOf(r.error)
      if (r.ok) confirmed = r.value.accountId
      // Only an answer that proves the hub took the state's item (which names the prefix's account) makes the prefix
      // a write key (`PROVEN`). Anything else proves nothing: a forged state, or a refusal before the check, gives it.
      else if (PROVEN.has(outcome)) confirmed = stateAccountHint(state)
    }
  } catch (err) {
    // A thrown RPC (the hub unreachable mid-call): the browser still gets a redirect, never a 500 page. Nothing written;
    // logged by name under the request id.
    console.error({ event: 'connect_callback_failed', requestId: c.requestId, error: safeError(err) })
    outcome = 'internal'
    confirmed = null
  }
  // Which step ran and our closed outcome code; never the state, the code or the vendor's error text.
  setAttrs(span, { 'inhouse.step': error !== null ? 'fail' : 'complete', 'inhouse.account_id': confirmed ?? undefined })
  markOutcome(span, outcome, outcome !== 'ok')

  if (confirmed) {
    const last = outcome === 'ok' ? 'connected' : await hubLastState(c, confirmed)
    await storesOf(c).connectors.connectEnded(confirmed, connectorOf(confirmed), outcome, last, writer(c))
  }
  // A sign-in again keeps every tool's confirm, so the hub has the connection live at once, with no review (route 169)
  // to copy it: copy it now, so the prompt names it from the next turn.
  if (outcome === 'ok' && confirmed) await refreshCopy(c, confirmed, 'connect.callback')
  const account = confirmed ?? stateAccountHint(state)
  if (outcome === 'ok' && account) return redirect(`/tools/${connectorOf(account)}?connected=1`)
  const vendor = said === null ? ''
    : `&${new URLSearchParams({ [CONNECT_VENDOR_ERROR_PARAM]: said.error, ...(said.description !== null ? { [CONNECT_VENDOR_DETAIL_PARAM]: said.description } : {}) })}`
  const query = `connect_error=${outcome}${refusal !== null ? `&connect_reason=${refusal}` : ''}${vendor}`
  const back = redirect(account ? `/tools/${connectorOf(account)}?${query}` : `/tools?${query}`)
  // A return the hub didn't tie to an account wrote nothing, so no open page reads Tools again for it.
  return confirmed ? back : changedNothing(back)
}

/** A hub code from the closed list, else `internal` (never a string from elsewhere). */
const asOutcome = (code: unknown): ConnectOutcome => {
  const parsed = ConnectOutcomeSchema.safeParse(code)
  return parsed.success && parsed.data !== 'ok' ? parsed.data : 'internal'
}
