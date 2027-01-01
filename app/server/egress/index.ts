// The egress (`egress.internal`, p3-design 8.1): the container's one way out, per call. Every call: the host, the route
// (`model|mcp|store|files|events|audit`, plus P4 H1's `hub` checked on the `mcp` grant, else 404), the run token hashed
// and checked by the BrandAgent (refused: 401, or 410 for a closed `events` route), the token header never forwarded,
// ids only from the grant, request and response headers by allowlist, no redirects followed, pinned upstreams, logs
// without tokens, hashes, keys or bodies.
import { WorkerEntrypoint } from 'cloudflare:workers'
import { brandAgent } from '../do/brand-agent/client.ts'
import { EGRESS_ROUTES, hashRunToken } from '../do/brand-agent/tokens.ts'
import type { EgressRoute, RunGrant } from '../do/brand-agent/tokens.ts'
import { newFileId } from '../files-io/bytes.ts'
import { fileStore } from '../files-io/store.ts'
import { libraryStore } from '../files/store.ts'
import { makeImages, removeBackgrounds, type ImageDeps } from '../images/make.ts'
import { chooseImages } from '../images/choose.ts'
import { noteImageRefusal } from '../images/refusal.ts'
import { imagesOn } from '../../shared/contract/settings-table.ts'
import { imageChoices, type ImageChoices } from '../../shared/image-models.ts'
import { quoteKeeper } from './spend-quote.ts'
import { saveToolMedia, type MediaDeps } from './media.ts'
import { ownHosts, recordFetch } from './webfetch.ts'
import type { SettingsView } from '../model/catalog.ts'
import { auditRoute } from './audit.ts'
import type { EgressDeps, EgressRpc } from './deps.ts'
import { eventsRoute, liveRoute } from './events.ts'
import { filesRoute } from './files.ts'
import { gatewayUpstream, hasDirectRoute, imageUpstream, scriptedImageUpstream, scriptedUpstream } from './gateway.ts'
import { handleHub, HUB_MAX_BODY_BYTES, HUB_PATH, hubCaptureSource, hubListCapture, hubRouteDeps, hubUnlisted, isolateTurnCache, type HubListCapture, type HubRouteDeps, type ReadGatewayLike } from './hub.ts'
import { ACTIONS_MAX_BODY_BYTES, actionsCaptureSource, actionsUnknownTool, approvalsWiring, handleActions, runOf } from './actions.ts'
import { captureListParts, ListCaptureMemo } from './list-capture.ts'
import { readActingAhead } from './acting-ahead.ts'
import { memberStore } from '../db/members.ts'
import { settingStore } from '../db/settings.ts'
import { recordToolsLeftOut } from '../db/tool-connections.ts'
import { actingFor } from '../routines/acting.ts'
import { memoryStore } from '../mcp/tools/memory/store.ts'
import { othersRead } from '../slack/shared.ts'
import { storeCheckBudget } from './read-budget.ts'
import { customerDetailsGate } from './customer-details.ts'
import type { ActionsRouteDeps } from './actions.ts'
import { withTestShop } from '@test-shop'
import { jsonAnswer, messagesError, parseJson, readCapped, RUN_TOKEN_HEADER } from './http.ts'
import { LIVE_PATH } from '../../shared/protocol/index.ts'
import { homeObject } from '../../shared/home-region.ts'
import { mcpCaptureParts, mcpCaptureSource, mcpHandler } from '../mcp/server/index.ts'
import { notifyDeps, notifyWiring } from '../mcp/tools/notifications/deps.ts'
import { checkOffDoor } from '../mcp/tools/routines/check-off.ts'
import { modelRoute } from './model.ts'
import { modelRouteOneCall } from './model.ts'
import { storeRoute } from './store.ts'
import { TaintOverflowError, taintStore, type CaptureTaint, type TaintSource } from './taint.ts'
import { recordLinks } from './record-links.ts'
import { toolLinkStore } from './tool-links.ts'
import { safeError } from '../safe-error.ts'
import { spanSink } from '../trace/export.ts'
import { setAttrs, withSpan } from '../trace/span.ts'
import { SPEED_SWITCHES } from '../speed-switches.ts'
import { PARTIAL_LIST_META } from '../../shared/list-cut.ts'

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
  /** Which `/hub/` list parts were captured lately (list-capture.ts). Absent: every list is captured whole each time. */
  listMemo?: ListCaptureMemo
}

/** What the agent reads when a result holds more tokens than the leak check tracks in one read (fail closed). */
export const TAINT_OVERFLOW_TEXT =
  'Not read: the result holds more ids, emails or order numbers than one read may carry. Ask for fewer items (a smaller page or a narrower search).'

/** What a JSON-RPC request asks: its method and, for `tools/call`, the tool's name (each null when it can't be read). */
type RpcAsk = { method: string | null; tool: string | null }

/**
 * The method and tool a request names, read from a copy within `cap` (the route's own body cap, so any body its handler
 * answered fits). A `/hub/` call's tool decides how its answer is read (decision L2); nothing else in it counts as
 * catalogue data.
 */
async function rpcAsk(copy: Request, cap: number): Promise<RpcAsk> {
  const bytes = await readCapped(copy, cap)
  const message = bytes === null ? undefined : parseJson(bytes)
  if (typeof message !== 'object' || message === null) return { method: null, tool: null }
  const method = (message as { method?: unknown }).method
  if (typeof method !== 'string') return { method: null, tool: null }
  const name = method === 'tools/call' ? (message as { params?: { name?: unknown } }).params?.name : undefined
  return { method, tool: typeof name === 'string' ? name : null }
}

/** The methods a capture's span may name: the request's method is the container's own text, so anything else is `other`. */
const SPAN_METHODS: ReadonlySet<string> = new Set(['initialize', 'ping', 'tools/list', 'tools/call'])

/**
 * Awaits taint capture on a 200 `/hub/` or `/mcp/` response before returning it, in a span (the tokens written, whether
 * the memo held every part, the store's time: never text). Fails closed on capture error so uncaptured private data
 * never reaches the container. Too many tokens: a call (`method` `tools/call`, or unread) answers a JSON-RPC tool error
 * with a plain reason (`TAINT_OVERFLOW_TEXT`); any other method never takes that shape (`overflowAnswer`).
 */
function captureResponse(res: Response, d: EgressDeps, source: TaintSource, opts: EgressOptions, method: string | null, records: RecordRead | null, list?: HubListCapture, links?: AnswerToolLinks, parts: ReturnType<typeof mcpCaptureParts> = []): Promise<Response> {
  if (res.status !== 200) return Promise.resolve(res)
  return withSpan('egress.capture', { 'inhouse.route': source.route, 'inhouse.method': method === null ? 'unknown' : SPAN_METHODS.has(method) ? method : 'other' }, async span => {
    if (list !== undefined) {
      let got: Awaited<ReturnType<typeof captureListParts>>
      try {
        got = await captureListParts(list.entries, opts.captureTaint, opts.listMemo, d.now)
      } catch (err) {
        d.log({ event: 'egress_taint_capture_failed', route: source.route, error: safeError(err), runner: d.runner })
        return jsonAnswer({ error: 'internal' }, 500)
      }
      setAttrs(span, { 'inhouse.capture.tokens': got.tokens, 'inhouse.capture.memo_hit': got.memoHit, 'inhouse.t.d1_ms': got.storeMs, 'inhouse.capture.left_out': got.leftOut.length })
      // One line per connection left out: its account and how many tools, never their text.
      for (const l of got.leftOut) d.log({ event: 'egress_list_capture_refused', route: 'hub', reason: 'too_many_tokens', accountId: l.accountId, tools: l.tools, runner: d.runner })
      recordLeftOut(d, got)
      if (got.leftOut.length === 0) return res
      // A list missing a connection is short: marked, so the runner keeps no stamp shortcut on it (shared/list-cut.ts).
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: list.id, result: { tools: got.kept, _meta: { [PARTIAL_LIST_META]: true } } }), { status: 200, headers: res.headers })
    }
    const text = await res.text()
    const since = d.now()
    try {
      const [n] = await Promise.all([opts.captureTaint(text, source), records?.whole ? d.recordLinks.capture(records.chatId, text, links && [...links.links, ...links.more]) : undefined])
      // On top of the whole answer, captured as nobody's: each connection's own answer in it, as that connection's.
      for (const p of parts) {
        await opts.captureTaint(p.text, { route: 'mcp', accountId: p.accountId })
        if (records !== null) await d.recordLinks.capture(records.chatId, p.text)
      }
      setAttrs(span, { 'inhouse.capture.tokens': typeof n === 'number' ? n : undefined, 'inhouse.capture.memo_hit': false, 'inhouse.t.d1_ms': Math.max(0, d.now() - since) })
    } catch (err) {
      if (err instanceof TaintOverflowError) {
        d.log({ event: 'egress_taint_capture_refused', route: source.route, reason: 'too_many_tokens', runner: d.runner })
        return overflowAnswer(text, method)
      }
      d.log({ event: 'egress_taint_capture_failed', route: source.route, error: safeError(err), runner: d.runner })
      return jsonAnswer({ error: 'internal' }, 500)
    }
    // Only an answer the capture let through to the agent: one refused above never gave the chat its links.
    if (links !== undefined) await recordToolLinks(d, links)
    return new Response(text, { status: res.status, headers: res.headers })
  })
}

/** A tool call's answer as the link check reads it: the chat it is for, and whether the whole of it is records or only a connection's part in it. */
type RecordRead = { chatId: string; whole: boolean }

/** The `inhouse` tools whose answers are past chats. The others answer in our words, or hand back what this chat gave them. */
const PAST_CHAT_TOOLS: ReadonlySet<string> = new Set(['history_search', 'history_read'])

/** Only a call's answer (or one whose method couldn't be read) holds records: a list or a connect holds tools' descriptions. */
const recordsIn = (chatId: string, method: string | null, whole: boolean): RecordRead | null => (method === null || method === 'tools/call' ? { chatId, whole } : null)

/** A connection's answer's tool links (hub.ts `HubCaptureSource`), and the run's chat they are recorded for. `more`: not recorded, only never taken for a record's own address. */
type AnswerToolLinks = { chatId: string; accountId: string; links: readonly string[]; more: readonly string[] }

/**
 * Records an answer's tool links for the run's chat (tool-links.ts), before the answer goes back: the agent may write
 * one in its very next text. Never the call's failure: unrecorded, the links just aren't shown as links. Counted, never
 * the addresses; a failure by its error's name only.
 */
async function recordToolLinks(d: EgressDeps, seen: AnswerToolLinks): Promise<void> {
  try {
    const got = await d.toolLinks.record(seen.chatId, seen.accountId, seen.links)
    d.log({ event: 'egress_tool_link', path: 'read', accountId: seen.accountId, recorded: got.recorded, refused: got.refused, runner: d.runner })
  } catch (err) {
    d.log({ event: 'egress_tool_link_failed', path: 'read', accountId: seen.accountId, error: safeError(err), runner: d.runner })
  }
}

/**
 * Marks in the copy which connections' tools this list left out and which fit again, so the Tools page can tell the
 * team. After the answer (`waitUntil`): the mark is for people, not the agent, so it never holds a list up. A part the
 * memo served counts as fit; the write lands only where the mark changes, so a served part costs a read.
 */
function recordLeftOut(d: EgressDeps, got: Pick<Awaited<ReturnType<typeof captureListParts>>, 'leftOut' | 'fit'>): void {
  const seen = new Map<string, boolean>(got.fit.map(id => [id, false]))
  for (const l of got.leftOut) if (l.accountId !== null) seen.set(l.accountId, true)
  if (seen.size === 0) return
  d.waitUntil(recordToolsLeftOut(d.db, seen).catch((err: unknown) => {
    d.log({ event: 'egress_list_left_out_unrecorded', error: safeError(err), runner: d.runner })
  }))
}

/**
 * The answer to a result too big to capture. A call reads `TAINT_OVERFLOW_TEXT` as a tool error. A list keeps the shape
 * of its method with nothing listed, as nothing of it was captured; any other method answers a JSON-RPC error. A request
 * whose method couldn't be read is answered as a call, as every result was before.
 */
function overflowAnswer(text: string, method: string | null): Response {
  const id = rpcId(text)
  if (method === null || method === 'tools/call') return jsonAnswer({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: TAINT_OVERFLOW_TEXT }], isError: true } })
  if (method === 'tools/list') return jsonAnswer({ jsonrpc: '2.0', id, result: { tools: [] } })
  return jsonAnswer({ jsonrpc: '2.0', id, error: { code: -32603, message: 'internal: the answer could not be checked' } })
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

/** What a resumed spare's prestart token may do on the store route: read its chat's session, never write it. */
export const LIST_ONLY_STORE_OPS: readonly string[] = ['/store/load', '/store/list-subkeys']

/**
 * The answer refusing a call on a prestart token, or null when it is one of `LIST_ONLY_METHODS` (one message, no batch).
 * Never a 401: the CLI reads a 401 on a connect as a server asking for a sign-in and walks the OAuth discovery. A GET is
 * the 405 every tool route gives it; anything else is the JSON-RPC "Method not found" the servers give a method they lack.
 */
async function listOnlyRefusal(copy: Request): Promise<Response | null> {
  if (copy.method !== 'POST') return jsonAnswer({ error: 'method' }, 405)
  const bytes = await readCapped(copy, HUB_MAX_BODY_BYTES)
  const parsed = bytes === null ? undefined : parseJson(bytes)
  const message: { method?: unknown; id?: unknown } | null = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : null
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

/** A `/hub/` answer after the leak check's capture. `copy`: the request it answers, its body unread. */
async function capturedHub(res: Response, copy: Request, grant: RunGrant, d: EgressDeps, opts: EgressOptions): Promise<Response> {
  if (res.status !== 200) return res
  const ask = await rpcAsk(copy, HUB_MAX_BODY_BYTES)
  // The hub's `initialize` answer is all ours (hub.ts, `HUB_SERVER_INFO` and a version from our own list): no server
  // text, nothing to capture.
  if (ask.method === 'initialize') return res
  // A connection's answer is captured as that connection's own, by the account the hub's list named; a list, one
  // connection's part at a time.
  const source = hubCaptureSource(res)
  const links = source?.accountId && source.links !== undefined && source.links.length > 0 ? { chatId: grant.chatId, accountId: source.accountId, links: source.links, more: source.moreLinks ?? [] } : undefined
  return captureResponse(res, d, { route: 'hub', tool: ask.tool, ...(source?.accountId ? { accountId: source.accountId } : {}) }, opts, ask.method, recordsIn(grant.chatId, ask.method, true), hubListCapture(res), links)
}

/**
 * A call to a tool that is no write now, run as the read it became: its permission was set to Always allow after the turn
 * listed its tools, and the CLI can't call it under its new name before the next turn. It is the `/hub/` call the agent
 * would make then, whole: the hub lists it as a read now or it doesn't run, and every check of that route holds. Null
 * when it is no read either, or the hub's route won't take the message (its body cap is smaller), so the actions route's
 * own answer stands.
 */
async function movedRead(request: Request, grant: RunGrant, hub: HubRouteDeps): Promise<Response | null> {
  const res = await handleHub(withoutToken(new Request(new URL(HUB_PATH, request.url), request)), grant, hub)
  return res.status !== 200 || hubUnlisted(res) ? null : res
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
  // A prestart token: the connect and the list, nothing else (a resumed spare's on the store: its reads only).
  if (grant.listOnly === true) {
    const refused = route === 'store'
      ? LIST_ONLY_STORE_OPS.includes(url.pathname) ? null : jsonAnswer({ error: 'refused' }, 403)
      : await listOnlyRefusal(request.clone() as unknown as Request)
    if (refused !== null) {
      d.log({ event: 'egress_refused', route, ...(hub !== undefined ? { path: 'hub' } : actions !== undefined ? { path: 'actions' } : {}), why: 'list_only', runner: d.runner })
      return refused
    }
  }
  if (hub !== undefined) {
    const copy = request.clone() as unknown as Request
    return capturedHub(await handleHub(withoutToken(request), grant, hub), copy, grant, d, opts)
  }
  // Any other call of a turn reads its acting member ahead of its first tool call (acting-ahead.ts). Never this call's
  // failure: unread, the tool call reads it as before.
  const ahead = d.hub !== undefined ? readActingAhead(grant, d.hub) : null
  if (ahead !== null) d.waitUntil(ahead.catch((err: unknown) => d.log({ event: 'egress_acting_ahead_failed', error: safeError(err), runner: d.runner })))
  if (actions !== undefined) {
    const copy = request.clone() as unknown as Request
    const res = await handleActions(withoutToken(request), grant, actions)
    if (actionsUnknownTool(res) && d.hub !== undefined) {
      const read = await movedRead(copy.clone() as unknown as Request, grant, d.hub)
      if (read !== null) return capturedHub(read, copy, grant, d, opts)
    }
    // A switch write's own answer is captured as that connection's own, so writing back to it isn't a leak.
    const accountId = actionsCaptureSource(res)
    const ask = res.status === 200 ? await rpcAsk(copy, ACTIONS_MAX_BODY_BYTES) : { method: null }
    return captureResponse(res, d, { route: 'mcp', ...(accountId !== undefined ? { accountId } : {}) }, opts, ask.method, recordsIn(grant.chatId, ask.method, accountId !== undefined))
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
      const copy = request.clone() as unknown as Request
      const res = await d.mcp(withoutToken(request), {
        memberId: grant.memberId, chatId: grant.chatId, runId: grant.runId, turnId: grant.turnId,
        ...(grant.connectionsOff !== undefined ? { connectionsOff: grant.connectionsOff } : {}),
        ...(grant.requestId !== undefined ? { requestId: grant.requestId } : {}),
        ...(grant.personAsking === true ? { personAsking: true as const } : {}),
        ...(await othersRead(d.db, grant.chatId) ? { othersRead: true as const } : {}),
      })
      // The `inhouse` server takes at most 256 KiB (mcp/server/index.ts), under the actions route's cap read here.
      const ask = res.status === 200 ? await rpcAsk(copy, ACTIONS_MAX_BODY_BYTES) : { method: null, tool: null }
      // A connected tool's own answer read back late (`approval_get`) is captured as that connection's, as the actions route's is.
      const accountId = mcpCaptureSource(res)
      return captureResponse(res, d, { route: 'mcp', ...(accountId !== undefined ? { accountId } : {}) }, opts, ask.method, recordsIn(grant.chatId, ask.method, accountId !== undefined || ask.tool === null || PAST_CHAT_TOOLS.has(ask.tool)), undefined, undefined, mcpCaptureParts(res))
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

/** What the brand's Admins chose for making images, as the settings are now; null while it's switched off (`t:images`). */
export async function imageSettings(db: D1Database): Promise<ImageChoices | null> {
  const rows = await db.prepare("SELECT key, value_json FROM settings WHERE owner = 'brand' AND (key = 't:images' OR key LIKE 'im:%')").all<{ key: string; value_json: string }>()
  const saved: Record<string, unknown> = Object.fromEntries(rows.results.map(r => [r.key, JSON.parse(r.value_json)]))
  return imagesOn(saved['t:images']) ? imageChoices(saved) : null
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
    ...(SPEED_SWITCHES.HUB_TURN_CACHE ? { turnCache: isolateTurnCache } : {}),
  }
  // A connected tool's media, fetched from the hosts its reviewed manifest lists and kept as the chat's own files.
  const mediaDeps: MediaDeps = {
    files: fileStore({ db: env.DB, bucket: env.FILES }),
    fetch: (input, init) => fetch(input, init),
    ownHosts: () => ownHosts(env.INHOUSE_ACCESS),
    record: r => recordFetch(env.DB, props, r, Date.now()),
    emit: (turnId, path, sha256) => rpc.emitTurnFile(turnId, path, sha256),
    tried: isolateTurnCache, timeout: ms => AbortSignal.timeout(ms),
    newFileId, now: () => Date.now(), log: entry => console.log(entry),
  }
  // The image tools' models, the media save's own fetch rules and the chat's file store.
  const imageDeps: Omit<ImageDeps, 'choices'> = {
    ...mediaDeps, files: fileStore({ db: env.DB, bucket: env.FILES }), library: libraryStore({ db: env.DB, bucket: env.FILES }), rpc,
    upstream: usesScriptedModel(env) ? scriptedImageUpstream() : imageUpstream(env),
    directReady: usesScriptedModel(env) || hasDirectRoute(env),
    noteRefusal: refusal => noteImageRefusal(refusal, { db: env.DB, rpc, nowMs: Date.now() }),
    newCallId: () => `i_${crypto.randomUUID()}`, setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: t => clearInterval(t),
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
    toolLinks: toolLinkStore(env.DB, env.AUDIT_HASH_KEY),
    recordLinks: recordLinks(env.DB, env.AUDIT_HASH_KEY),
    approvedFacts: addresses => memoryStore({ db: env.DB }).approvedTexts(addresses),
    files: fileStore({ db: env.DB, bucket: env.FILES }),
    newFileId,
    // W6's `inhouse` MCP server (server/mcp/server/index.ts), acting as the grant's member only.
    // approval_request's wiring (the hub's accounts and N14's admission), the same as the actions route's.
    // notification_send's post to a listed channel goes through the outbox with the same wiring plus its own
    // admission and the send's task; opaque to the egress (the one allowed import from the notifications tool).
    // The files bucket, for the Library tools' search and copy into the chat's `inputs/`.
    // A tool's declared lists to the open tabs after it succeeded (BrandAgent `listsChanged`, as the run's person).
    mcp: mcpHandler({ db: env.DB, bucket: env.FILES, notify: notifyDeps(notifyWiring(approvalsWiring(actions), actions)), approvals: approvalsWiring(actions), routineCard: (scope, card) => rpc.routineNoted(scope.turnId, card), ruleCard: (scope, rule) => rpc.ruleNoted(scope.turnId, rule), checkBack: (scope, ask) => rpc.checkBack(scope.turnId, ask), answerStands: (scope, questionId) => rpc.answerStands(scope.turnId, questionId), checkOff: checkOffDoor(settingStore({ db: env.DB, hashKey: env.AUDIT_HASH_KEY, members: memberStore({ db: env.DB }) })), changed: (lists, scope, files) => rpc.listsChanged(lists, scope.memberId, files), images: {
      choices: () => imageSettings(env.DB),
      // Kept alive past a closed request, so its spend is still closed and its unfinished files dropped.
      make: (scope, ask, choices) => {
        const work = makeImages(scope, ask, { ...imageDeps, choices })
        ctx.waitUntil(work.then(() => undefined, () => undefined))
        return work
      },
      cutOut: (scope, images, choices) => {
        const work = removeBackgrounds(scope, images, { ...imageDeps, choices })
        ctx.waitUntil(work.then(() => undefined, () => undefined))
        return work
      },
      choose: (scope, images) => chooseImages(scope, images, { log: mediaDeps.log, files: fileStore({ db: env.DB, bucket: env.FILES }), rpc }),
    } }),
    // A connection read's media is saved to the run's chat as the turn's own output files (media.ts).
    // The hub's ReadGateway (P4 H1, OC 4: the only hub entrypoint the product Worker binds). In the test and eval builds
    // only, each read carries the test shop override the eval harness set (`@test-shop`; the off module returns the hub as is).
    // With the leak guard's reads over the same taint store the capture writes (taint.ts).
    // With the proposals leg's deps, the actions route's own and BrandAgent's stored sets.
    hub: { ...hubRouteDeps(withTestShop(env.HUB as unknown as ReadGatewayLike, env.DB, env), entry => console.log(entry), taintStore(env.DB, env.AUDIT_HASH_KEY, () => Date.now()), g => actingFor(env.DB, runOf(g))), scripts: { ...actions, rpc }, readBudget: storeCheckBudget(env.DB), media: (grant, connection, media) => saveToolMedia(grant, connection, media, mediaDeps), quote: quoteKeeper((turnId, quote) => rpc.keepQuote(turnId, quote)), customers: customerDetailsGate(env.DB) },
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

/** This isolate's list capture memo (list-capture.ts): an isolate serves one brand's Worker. */
const isolateListMemo = new ListCaptureMemo()

export class Egress extends WorkerEntrypoint<Env, EgressProps> {
  async fetch(request: Request): Promise<Response> {
    const taint = taintStore(this.env.DB, this.env.AUDIT_HASH_KEY, () => Date.now())
    return handleEgress(request, egressDeps(this.env, this.ctx, this.ctx.props), { captureTaint: (body, source) => taint.capture(body, source), listMemo: isolateListMemo })
  }
}
