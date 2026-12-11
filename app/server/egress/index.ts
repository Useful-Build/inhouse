// The egress (`egress.internal`, p3-design 8.1): the container's one way out, per call. Every call: the host, the route
// (`model|mcp|store|files|events|audit`, plus P4 H1's `hub` checked on the `mcp` grant, else 404), the run token hashed
// and checked by the BrandAgent (refused: 401, or 410 for a closed `events` route), the token header never forwarded,
// ids only from the grant, request and response headers by allowlist, no redirects followed, pinned upstreams, logs
// without tokens, hashes, keys or bodies.
import { WorkerEntrypoint } from 'cloudflare:workers'
import { brandAgent } from '../do/brand-agent/client.ts'
import { EGRESS_ROUTES, hashRunToken } from '../do/brand-agent/tokens.ts'
import type { EgressRoute } from '../do/brand-agent/tokens.ts'
import { newFileId } from '../files-io/bytes.ts'
import { fileStore } from '../files-io/store.ts'
import type { SettingsView } from '../model/catalog.ts'
import { auditRoute } from './audit.ts'
import type { EgressDeps, EgressRpc } from './deps.ts'
import { eventsRoute, liveRoute } from './events.ts'
import { filesRoute } from './files.ts'
import { gatewayUpstream, scriptedUpstream } from './gateway.ts'
import { handleHub, HUB_MAX_BODY_BYTES, hubCaptureSource, hubRouteDeps, type ReadGatewayLike } from './hub.ts'
import { actionsCaptureSource, approvalsWiring, handleActions, runOf } from './actions.ts'
import { actingMemberFor } from '../routines/acting.ts'
import type { ActionsRouteDeps } from './actions.ts'
import { withTestShop } from '@test-shop'
import { jsonAnswer, messagesError, readCapped, RUN_TOKEN_HEADER } from './http.ts'
import { LIVE_PATH } from '../../shared/protocol/index.ts'
import { homeObject } from '../../shared/home-region.ts'
import { mcpHandler } from '../mcp/server/index.ts'
import { notifyDeps, notifyWiring } from '../mcp/tools/notifications/deps.ts'
import { modelRoute } from './model.ts'
import { modelRouteOneCall } from './model.ts'
import { storeRoute } from './store.ts'
import { TaintOverflowError, taintStore, type CaptureTaint, type TaintSource } from './taint.ts'
import { safeError } from '../safe-error.ts'
import { spanSink } from '../trace/export.ts'
import { SPEED_SWITCHES } from '../speed-switches.ts'

/** The test issuer's compile-time switch (vite.config.ts); true in the test and eval builds only. */
declare const __INHOUSE_TEST_BUILD__: boolean
/** The eval build's compile-time switch (vite.config.ts); true there only. */
declare const __INHOUSE_EVAL_BUILD__: boolean

export const EGRESS_HOST = 'egress.internal'

/** The Runner's intercept props (p3-design 7): never a token, chat or member. */
export interface EgressProps {
  runner: string
  containerGen: number
}

const refusal = (route: EgressRoute, status: number) =>
  route === 'model' ? messagesError(status, status === 410 ? 'permission_error' : 'authentication_error', 'The run token was refused.') : jsonAnswer({ error: 'refused' }, status)

/** The request without the run token header (what a handler further in, the MCP server, sees). */
function withoutToken(request: Request): Request {
  const headers = new Headers(request.headers)
  headers.delete(RUN_TOKEN_HEADER)
  return new Request(request, { headers })
}

export interface EgressOptions {
  /** Runs on `/hub/`, `/mcp/` and text-like `/files/` responses before returning; required, so no route skips it. */
  captureTaint: CaptureTaint
}

/** What the agent reads when a result holds more tokens than the leak check tracks in one read (fail closed). */
export const TAINT_OVERFLOW_TEXT =
  'Not read: the result holds more ids, emails or order numbers than one read may carry. Ask for fewer items (a smaller page or a narrower search).'

/**
 * The hub tool a `/hub/` call names (`tools/call`'s `params.name`), read from a copy of the request within the hub's
 * own body cap; null for anything else, so nothing in its answer counts as catalogue data (decision L2).
 */
async function hubToolName(copy: Request): Promise<string | null> {
  const bytes = await readCapped(copy, HUB_MAX_BODY_BYTES)
  if (bytes === null) return null
  try {
    const message: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (typeof message !== 'object' || message === null || (message as { method?: unknown }).method !== 'tools/call') return null
    const name = (message as { params?: { name?: unknown } }).params?.name
    return typeof name === 'string' ? name : null
  } catch {
    return null
  }
}

/**
 * Awaits taint capture on a 200 `/hub/` or `/mcp/` response before returning it. Fails closed on capture error so
 * uncaptured private data never reaches the container. A result with too many tokens answers the call as a
 * JSON-RPC tool error with a plain reason (`TAINT_OVERFLOW_TEXT`), never the result.
 */
async function captureResponse(res: Response, d: EgressDeps, source: TaintSource, captureTaint: CaptureTaint): Promise<Response> {
  if (res.status !== 200) return res
  const text = await res.text()
  const route = source.route
  try {
    await captureTaint(text, source)
  } catch (err) {
    if (err instanceof TaintOverflowError) {
      d.log({ event: 'egress_taint_capture_refused', route, reason: 'too_many_tokens', runner: d.runner })
      return jsonAnswer({ jsonrpc: '2.0', id: rpcId(text), result: { content: [{ type: 'text', text: TAINT_OVERFLOW_TEXT }], isError: true } })
    }
    d.log({ event: 'egress_taint_capture_failed', route, error: safeError(err), runner: d.runner })
    return jsonAnswer({ error: 'internal' }, 500)
  }
  return new Response(text, { status: res.status, headers: res.headers })
}

/** The JSON-RPC id of an answer, so a refusal answers the same call (null when it can't be read). */
function rpcId(text: string): string | number | null {
  try {
    const id = (JSON.parse(text) as { id?: unknown }).id
    return typeof id === 'string' || typeof id === 'number' ? id : null
  } catch {
    return null
  }
}

/** What a prestart token may send (tokens.ts `listOnly`): a tool server's connect and its list, nothing else. */
export const LIST_ONLY_METHODS: readonly string[] = ['initialize', 'notifications/initialized', 'tools/list']

/**
 * The answer refusing a call on a prestart token, or null when it is one of `LIST_ONLY_METHODS` (one message, no batch).
 * Never a 401: the CLI reads a 401 on a connect as a server asking for a sign-in and walks the OAuth discovery. A GET is
 * the 405 every tool route gives it; anything else is the JSON-RPC "Method not found" the servers give a method they lack.
 */
async function listOnlyRefusal(copy: Request): Promise<Response | null> {
  if (copy.method !== 'POST') return jsonAnswer({ error: 'method' }, 405)
  const bytes = await readCapped(copy, HUB_MAX_BODY_BYTES)
  let message: { method?: unknown; id?: unknown } | null = null
  try {
    const parsed: unknown = bytes === null ? null : JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) message = parsed
  } catch {
    message = null
  }
  if (typeof message?.method === 'string' && LIST_ONLY_METHODS.includes(message.method)) return null
  const id = typeof message?.id === 'string' || typeof message?.id === 'number' ? message.id : null
  return jsonAnswer({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Not before the turn.' } })
}

/**
 * The egress's one entry. Its last catch answers a fixed 500 and logs the error's name only (P8a P-auth): an uncaught
 * throw would put its message in the runtime's own exception log. A failure inside a streamed body, after the answer
 * left, is the route's own to handle.
 */
export async function handleEgress(request: Request, d: EgressDeps, opts: EgressOptions): Promise<Response> {
  try {
    return await routeEgress(request, d, opts)
  } catch (e) {
    d.log({ event: 'egress_failed', error: safeError(e), runner: d.runner })
    return jsonAnswer({ error: 'internal' }, 500)
  }
}

async function routeEgress(request: Request, d: EgressDeps, opts: EgressOptions): Promise<Response> {
  const url = new URL(request.url)
  if (url.hostname !== EGRESS_HOST) return jsonAnswer({ error: 'not_found' }, 404)
  const name = /^\/([a-z]+)\//.exec(url.pathname)?.[1]
  // `/hub/` (P4 H1): the hub's read tools, the turn's second MCP server, on the grant's `mcp` route (it closes with `mcp`).
  const hub = name === 'hub' ? d.hub : undefined
  // `/actions/`: the write tools, a third MCP server, on the grant's `mcp` route too.
  const actions = name === 'actions' ? d.actions : undefined
  if (!name || !(hub !== undefined || actions !== undefined || (EGRESS_ROUTES as readonly string[]).includes(name))) return jsonAnswer({ error: 'not_found' }, 404)
  const route = (hub !== undefined || actions !== undefined ? 'mcp' : name) as EgressRoute

  const token = request.headers.get(RUN_TOKEN_HEADER)
  // One check before a model call (`ADMIT_ONE_CALL`): the model route checks the token inside it.
  if (route === 'model' && d.admitOneCall === true && token) {
    return modelRouteOneCall(request, url.pathname, await hashRunToken(token), d, why => {
      d.log({ event: 'egress_refused', route, why, runner: d.runner })
      return refusal(route, 401)
    })
  }
  const tokenSince = d.now()
  const tokenHash = token ? await hashRunToken(token) : null
  const checked = tokenHash !== null ? await d.rpc.checkRunToken(tokenHash, route) : { refused: 'unknown' as const }
  const tokenMs = Math.max(0, d.now() - tokenSince)
  if ('refused' in checked) {
    // `path: 'hub'` tells a refused `/hub/` call from a refused `/mcp/` one (both check the `mcp` route).
    d.log({ event: 'egress_refused', route, ...(hub !== undefined ? { path: 'hub' } : actions !== undefined ? { path: 'actions' } : {}), why: checked.refused, runner: d.runner })
    return refusal(route, route === 'events' && checked.refused === 'closed' ? 410 : 401)
  }
  const grant = checked
  // A prestart token: the connect and the list, nothing else.
  if (grant.listOnly === true) {
    const refused = await listOnlyRefusal(request.clone() as unknown as Request)
    if (refused !== null) {
      d.log({ event: 'egress_refused', route, ...(hub !== undefined ? { path: 'hub' } : actions !== undefined ? { path: 'actions' } : {}), why: 'list_only', runner: d.runner })
      return refused
    }
  }
  if (hub !== undefined) {
    const copy = request.clone() as unknown as Request
    const res = await handleHub(withoutToken(request), grant, hub)
    if (res.status !== 200) return res
    // A connection's answer is captured as that connection's own, by the account the hub's list named.
    const source = hubCaptureSource(res)
    return captureResponse(res, d, { route: 'hub', tool: await hubToolName(copy), ...(source?.accountId ? { accountId: source.accountId } : {}) }, opts.captureTaint)
  }
  if (actions !== undefined) {
    const res = await handleActions(withoutToken(request), grant, actions)
    // A switch write's own answer is captured as that connection's own, so writing back to it isn't a leak.
    const accountId = actionsCaptureSource(res)
    return captureResponse(res, d, { route: 'mcp', ...(accountId !== undefined ? { accountId } : {}) }, opts.captureTaint)
  }
  const path = url.pathname
  switch (route) {
    case 'model':
      return modelRoute(request, path, grant, d, tokenMs)
    case 'store':
      return storeRoute(request, path, grant, d, () => d.rpc.checkRunToken(tokenHash!, route))
    case 'events':
      return path === LIVE_PATH ? liveRoute(request, token!, grant, d) : eventsRoute(request, path, grant, d)
    case 'audit':
      return auditRoute(request, path, grant, d)
    case 'mcp': {
      if (request.method !== 'POST') return jsonAnswer({ error: 'method' }, 405)
      const res = await d.mcp(withoutToken(request), {
        memberId: grant.memberId, chatId: grant.chatId, runId: grant.runId, turnId: grant.turnId,
        ...(grant.connectionsOff !== undefined ? { connectionsOff: grant.connectionsOff } : {}),
        ...(grant.requestId !== undefined ? { requestId: grant.requestId } : {}),
        ...(grant.personAsking === true ? { personAsking: true as const } : {}),
      })
      return captureResponse(res, d, { route: 'mcp' }, opts.captureTaint)
    }
    case 'files':
      return filesRoute(request, path, grant, d, opts.captureTaint)
  }
}

/** The brand's settings the egress reads: the technical `tm:*` and the brand's `t:websearch` switch (an Admin's, M1-F) for the model gate. */
export async function brandSettings(db: D1Database): Promise<SettingsView> {
  const rows = await db.prepare("SELECT key, value_json FROM settings WHERE owner = 'brand' AND (key LIKE 'tm:%' OR key = 't:websearch')").all<{ key: string; value_json: string }>()
  const out: Record<string, string | boolean | null> = {}
  for (const r of rows.results) out[r.key] = JSON.parse(r.value_json) as string | boolean | null
  return out
}

/** The env the egress reads beyond the generated `Env`: the test build's flag, set only on the test build's config. */
type EgressEnv = Env & { INHOUSE_TEST_BUILD?: string }

/**
 * Whether the model route answers from the scripted model: the test build only (compiled in AND switched on, as the test
 * issuer is). The eval build compiles the test issuer in too but never the scripted model, so it always takes the gateway
 * (p3-eval-observability rev 2, rec 1). `compiled` is a seam for the unit tests (vitest defines both flags false).
 */
export function usesScriptedModel(env: Pick<EgressEnv, 'INHOUSE_TEST_BUILD'>, compiled = { test: __INHOUSE_TEST_BUILD__, eval: __INHOUSE_EVAL_BUILD__ }): boolean {
  return compiled.test && !compiled.eval && env.INHOUSE_TEST_BUILD === '1'
}

/** The real deps from the Worker's env (the test build's model is the scripted one, and only there). */
export function egressDeps(env: EgressEnv, ctx: ExecutionContext, props: EgressProps): EgressDeps {
  // W1's BrandAgent implements BrandAgentRpc; the stub is typed by that interface.
  const rpc = homeObject(env.BRAND_AGENT, 'brand') as unknown as EgressRpc
  // The write tools' route; the hub's word on the accounts comes from BrandAgent (`rpc.hubAccounts`).
  const actions: ActionsRouteDeps = {
    db: env.DB, rpc,
    // The leak guard's store (the same one the capture writes) for a write toward an untrusted
    // connection.
    argGuard: taintStore(env.DB, env.AUDIT_HASH_KEY, () => Date.now()),
    now: () => Date.now(), sleep: ms => new Promise(r => setTimeout(r, ms)), requestId: () => `actions-${crypto.randomUUID()}`,
    log: entry => console.log(entry),
  }
  return {
    rpc,
    runner: props.runner,
    touchRunner: async runner => {
      await (homeObject(env.RUNNER, runner) as unknown as { touch(): Promise<void> }).touch()
    },
    upstream: usesScriptedModel(env) ? scriptedUpstream() : gatewayUpstream(env),
    settings: () => brandSettings(env.DB),
    bucket: env.FILES,
    db: env.DB,
    // The answer-side link check reads the same taint store the captures write.
    answerUrlLeaks: (url, written) => taintStore(env.DB, env.AUDIT_HASH_KEY, () => Date.now()).checkUrl(url, written),
    typedLinks: turnId => brandAgent(env).chatTypedLinks(turnId),
    files: fileStore({ db: env.DB, bucket: env.FILES }),
    newFileId,
    // W6's `inhouse` MCP server (server/mcp/server/index.ts), acting as the grant's member only.
    // approval_request's wiring (the hub's accounts and N14's admission), the same as the actions route's.
    // notification_send's post to a listed channel goes through the outbox with the same wiring plus its own
    // admission and the send's task; opaque to the egress (the one allowed import from the notifications tool).
    // The files bucket, for the Library tools' search and copy into the chat's `inputs/`.
    // A tool's declared lists to the open tabs after it succeeded (BrandAgent `listsChanged`, as the run's person).
    mcp: mcpHandler({ db: env.DB, bucket: env.FILES, notify: notifyDeps(notifyWiring(approvalsWiring(actions), actions)), approvals: approvalsWiring(actions), routineCard: (scope, card) => rpc.routineNoted(scope.turnId, card), changed: (lists, scope) => rpc.listsChanged(lists, scope.memberId) }),
    // The hub's ReadGateway (P4 H1, OC 4: the only hub entrypoint the product Worker binds). In the test and eval builds
    // only, each read carries the test shop override the eval harness set (`@test-shop`; the off module returns the hub as is).
    // With the leak guard's reads over the same taint store the capture writes (taint.ts).
    // With the proposals leg's deps, the actions route's own and BrandAgent's stored sets.
    hub: { ...hubRouteDeps(withTestShop(env.HUB as unknown as ReadGatewayLike, env.DB, env), entry => console.log(entry), taintStore(env.DB, env.AUDIT_HASH_KEY, () => Date.now()), g => actingMemberFor(env.DB, runOf(g))), scripts: { ...actions, rpc } },
    actions,
    waitUntil: p => ctx.waitUntil(p),
    traceSink: spanSink(env, p => ctx.waitUntil(p)),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: t => clearInterval(t),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: t => clearTimeout(t),
    newCallId: () => `c_${crypto.randomUUID()}`,
    now: () => Date.now(),
    log: entry => console.log(entry),
    admitOneCall: SPEED_SWITCHES.ADMIT_ONE_CALL,
  }
}

export class Egress extends WorkerEntrypoint<Env, EgressProps> {
  async fetch(request: Request): Promise<Response> {
    const taint = taintStore(this.env.DB, this.env.AUDIT_HASH_KEY, () => Date.now())
    return handleEgress(request, egressDeps(this.env, this.ctx, this.ctx.props), { captureTaint: (body, source) => taint.capture(body, source).then(() => undefined) })
  }
}
