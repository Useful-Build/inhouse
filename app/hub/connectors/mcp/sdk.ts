// The hub's MCP client over the official SDK: @modelcontextprotocol/client 2.4.0, pinned exactly,
// protocol only. The hub's one MCP client.
// One operation (a list or a call) is one short-lived Client and transport, closed when it settles.
//
// What it relies on in the SDK (read in the package's own source maps on 2026-11-28; src/client/client.ts,
// streamableHttp.ts, versionNegotiation.ts, probeClassifier.ts, core-internal shared/protocol.ts):
// - `versionNegotiation` defaults to `'legacy'` (no probe, 2025 `initialize` only), so it is set to `{ mode: 'auto' }`:
//   `connect()` probes with `server/discover`, adopts a modern era on a discover result or a -32022 that names a modern
//   version (one corrective re-probe), and falls back to `initialize` on anything else it doesn't recognise. On top of
//   that, our fetch (oauth/http.ts `mcpFetch`) refuses `initialize` once any answer carried a modern error, so a modern
//   error is never followed by the legacy handshake; only a discover result or a -32022 naming a modern version makes the
//   era cache say `modern`.
// - `connect({ prior })` adopts a cached verdict with no round trip (modern) or runs the plain handshake (legacy). The
//   cache (`EraCache`) is in object memory, bound to the endpoint and the credential generation, and expires with the
//   discover result's `ttlMs` (capped at an hour). A list and a call both use a verdict still in the cache and probe
//   when there is none; only a probe's own verdict is cached, so a server is probed again at least once an hour. The
//   caller can pin the era as legacy (`sdkListTools`'s `era`; the Slack probe).
// - The transport gets no auth provider (so the SDK's `auth()` never runs: no token endpoint, no `console.warn`, no saved
//   or dropped login) and `onInsufficientScope: 'throw'` (the SDK's default is `'reauthorize'`). Our fetch attaches the
//   credential; a 401 or 403 comes back to the caller as it is. Its SSE reconnection is off (`maxRetries: 0`).
// - `callTool` lists and retries on `HeaderMismatch` by itself unless it is given `toolDefinition` (client.ts, "SEP-2243
//   one-refresh-on-miss"), so every call passes the confirmed definition. Only `name` and `inputSchema` go: output-schema
//   validation stays off (the hub reads text parts only), so a definition's `outputSchema` can't fail a call after it ran.
// - `inputRequired: { autoFulfill: false }` with `allowInputRequired: true` per call hands an `input_required` result back
//   instead of answering it; the hub declares no capability (no elicitation, sampling or roots).
// - A `tools/call` answer is rebuilt before the SDK's result schema sees it (`readLeniently`, on the transport's
//   `onmessage`): the hub keeps the parts it reads as text and counts the rest, so one part the schema refuses never
//   fails the whole read.
// - Lists go through `client.request({ method: 'tools/list' }, TOOLS_PAGE)` page by page, never `listTools()`: that one
//   serves the SDK's response cache and writes `console.debug` / `console.warn` lines, and our refresh must always reach
//   the wire. The page schema is ours (`TOOLS_PAGE`): the SDK's refuses a whole list for one tool's bad field.
//
// Recovery is the hub's, never the SDK's, and each branch has a wire-count test (sdk.test.ts):
// - a read whose answer was lost is sent once more, with a new id; so is a read answered `input_required` with only
//   `requestState`; a read asked `once` (a server no reviewed manifest knows: its read-only word is its own) is sent
//   once, like a write, for both;
// - a read on a reused 2025 session the server no longer holds is sent once more, on a new session, `once` or not: the
//   server refused the request for its session (a 404 by the spec; a 400 or a 401 from servers that check the session
//   first) with no JSON-RPC answer to the request's own id, so the call never ran. The new session's handshake carries
//   no session id, so a credential the server really refuses is refused there;
// - a read's handshake (and a list made for a call: a stale list's refresh) that hung or got a 5xx before any
//   `tools/call` left is started once more, on a new connection (`retryingHungHandshake`). The first attempt's handshake
//   gets `FIRST_HANDSHAKE_SHARE` of its deadline and the second the rest, so both together never wait longer than one
//   attempt did; nothing that could act is ever sent twice. A server that sometimes takes a first request and never
//   answers it otherwise cost a full handshake deadline and a failed read;
// - a write is exactly one `tools/call` POST, whatever comes back (our fetch also caps it at one), and its handshake
//   is one attempt. A write on a 2025 server starts its own session. `sent: 'no'` only when no `tools/call` POST left
//   the hub.
// No console output, and nothing from an upstream body, header or error message reaches a result.
//
// Bounds: each request has `mcpFetch`'s deadline and byte cap (a list's page MCP_LIST_MAX_BYTES and
// MCP_LIST_MAX_VALUES JSON values, any other answer MCP_MAX_BYTES); a whole list also has a total budget (`LIST_BUDGET`:
// every page's bytes and the time since its first request), so 50 pages can't hold 50 times either. Output-schema
// validation can't run: the Client gets a validator that throws (`refusingValidator`), so the workerd shim's default
// (`@cfworker/json-schema`) is never used, and the definition we pass carries no `outputSchema` anyway.
//
// NOT here: a public-address check. `mcpFetch` sends to the exact endpoint it is given and checks scheme, credentials
// in the URL and the path, but not whether the host resolves to a private address; `connections/destinations.ts`
// owns that (the address check, with its DNS-to-connect limit) before an endpoint ever reaches this module.

import { declaredIcons, inlineIcon } from './server-icons'
import { Client, isInputRequiredResult, type ClientOptions, type jsonSchemaValidator, type DiscoverResult, type PriorDiscovery, type StreamableHTTPClientTransportOptions, StreamableHTTPClientTransport, type Tool } from '@modelcontextprotocol/client'
import { z } from 'zod'
import type { McpToolResult } from '../../registry/registry'
import { inlinePictures } from './inline-pictures'
import { resultUrls, type ResultUrl } from './result-urls'
import { AUTH_PROBE_STATUSES, SESSION_GONE_STATUSES, MCP_CALL_TIMEOUT_MS, MCP_LIST_MAX_BYTES, MCP_MAX_BYTES, MCP_TIMEOUT_MS, mcpFetch, type McpCredential, type McpFetch, type Upstream, type WireEvent } from '../../oauth/http'

export const SDK_CLIENT_INFO = { name: 'Inhouse', version: '1.0.0' } as const
/** A cached era is used for at most this long, whatever the server's `ttlMs` says. */
export const ERA_TTL_MS = 3_600_000
/** The SDK's own request timeout sits past our fetch's deadline, so ours always fires first. */
const SDK_GRACE_MS = 1_000
/** A list longer than this many pages is refused (a cursor that never ends). */
export const MAX_LIST_PAGES = 50
/**
 * A whole list (probe, handshake and every page): at most this many answer bytes, and this long from its first request.
 * Each page alone is held to MCP_LIST_MAX_BYTES (8 MiB); the whole list gets a little more (12 MiB), so a list that pages
 * is no worse off. Pages are read one at a time, so only one is held as text at once.
 */
export const LIST_BUDGET = { bytes: 12 * 1024 * 1024, ms: 60_000 } as const

const LIST_METHODS: ReadonlySet<string> = new Set(['server/discover', 'initialize', 'notifications/initialized', 'tools/list'])

/**
 * A `tools/list` page as the hub reads it: a list of named tools and an optional cursor, every other field kept as the
 * server sent it. The SDK's own result schema refuses the whole page when one tool breaks it anywhere (an `outputSchema`
 * that isn't an object, an icon without a `src`); the snapshot judges each tool on its own instead and keeps one it
 * can't use as `rejected`, with why (connections/snapshot.ts `toolRefusal`), so one tool never hides the rest.
 */
export const TOOLS_PAGE = z.looseObject({ tools: z.array(z.looseObject({ name: z.string() })), nextCursor: z.string().optional() })
const CALL_METHODS: ReadonlySet<string> = new Set(['server/discover', 'initialize', 'notifications/initialized', 'tools/call'])
/** The requests before a list's or a call's own: the probe and the 2025 handshake. */
const HANDSHAKE_METHODS: ReadonlySet<string> = new Set(['server/discover', 'initialize', 'notifications/initialized'])
/**
 * The share of the handshake deadline (MCP_TIMEOUT_MS, or the deps' `timeoutMs`) a retried operation's first attempt
 * gets per handshake request: 8 s of 20 s. Real handshakes answer in well under 2 s; one that hangs is started again
 * with the other 12 s (`retryingHungHandshake`).
 */
export const FIRST_HANDSHAKE_SHARE = 0.4

export type Era = 'modern' | 'legacy'

/** A kept 2025 session is offered to a read only this long after its last use: an idle one may be gone upstream. */
export const SESSION_IDLE_MS = 5 * 60_000

/**
 * What this object has seen of an endpoint, by credential generation: its era verdict, and the 2025 session its last
 * read left (one at a time). Never stored.
 */
export class EraCache {
  #entries = new Map<string, { prior: PriorDiscovery; expiresAtMs: number }>()
  #kept: { session: LegacySession; mark: string; usedAtMs: number; madeAtMs: number } | null = null
  /**
   * The session a read may reuse: the same endpoint and generation, the same credential (`mark`: the caller's word for
   * which one it is sending, so a renewed token starts its own session), used within `SESSION_IDLE_MS`, and no older
   * than an era verdict may be (`ERA_TTL_MS`), however busy.
   */
  session(endpoint: string, generation: number, mark: string, nowMs: number): LegacySession | null {
    const k = this.#kept
    return k && k.session.endpoint === endpoint && k.session.generation === generation && k.mark === mark && nowMs < k.usedAtMs + SESSION_IDLE_MS && nowMs < k.madeAtMs + ERA_TTL_MS ? k.session : null
  }
  keep(session: LegacySession, mark: string, nowMs: number): void {
    const same = this.#kept !== null && this.#kept.session.id === session.id && this.#kept.session.endpoint === session.endpoint
    this.#kept = { session, mark, usedAtMs: nowMs, madeAtMs: same ? this.#kept!.madeAtMs : nowMs }
  }
  /** Drops the kept session when it is this one (a failed read's: the next read starts its own). */
  forget(session: LegacySession): void {
    if (this.#kept?.session.id === session.id) this.#kept = null
  }
  static key = (endpoint: string, generation: number) => `${generation}|${endpoint}`
  get(endpoint: string, generation: number, nowMs: number): PriorDiscovery | null {
    const e = this.#entries.get(EraCache.key(endpoint, generation))
    return e && nowMs < e.expiresAtMs ? e.prior : null
  }
  set(endpoint: string, generation: number, prior: PriorDiscovery, expiresAtMs: number): void {
    this.#entries.set(EraCache.key(endpoint, generation), { prior, expiresAtMs })
  }
  drop(endpoint: string, generation: number): void {
    this.#entries.delete(EraCache.key(endpoint, generation))
  }
}

/** Where an operation goes, and with what. `credential` goes only to `endpoint`'s exact URL. */
export type McpTarget = { endpoint: string; generation: number; credential: McpCredential | null }

export type SdkDeps = {
  upstream: Upstream
  now: () => number
  eras: EraCache
  timeoutMs?: number
  /** Each answer's cap: a call's (default MCP_MAX_BYTES) and a list's (default MCP_LIST_MAX_BYTES) alike. */
  maxBytes?: number
  /** A list's total budget (default `LIST_BUDGET`). */
  listBudget?: { bytes: number; ms: number }
}

/** A 2025-era session kept in object memory for reads (writes never reuse one). */
export type LegacySession = { endpoint: string; generation: number; id: string; protocolVersion: string }

export type McpFailure =
  /** Our fetch refused it: not the endpoint, or a request this operation may not send. */
  | 'blocked'
  | 'unauthorized'
  | 'forbidden'
  | 'insufficient_scope'
  | 'rate_limited'
  /** A 5xx, a redirect, a network failure, or an answer that wasn't MCP. */
  | 'unavailable'
  /** The request left and its answer didn't arrive whole (the deadline, a broken body or stream). */
  | 'lost'
  | 'too_large'
  | 'malformed'
  | 'header_mismatch'
  /** -32022: the server doesn't speak the version we used (the era cache is dropped). */
  | 'version'
  /** Any other JSON-RPC error, or a 4xx. */
  | 'rejected'
  /** The tool answered `isError: true` with no text to hand on (one with text is an answer: `McpCallOk.isError`). */
  | 'tool_error'
  /** The server asked for input the hub doesn't give, or (a write) answered `input_required` at all. */
  | 'needs_input'
  /** A list ran past its total byte or time budget. */
  | 'over_budget'

export type McpFail = {
  kind: 'error'
  reason: McpFailure
  /** `no` only when no `tools/call` POST left the hub (always `no` for a list). */
  sent: 'no' | 'unknown'
  retryAfterMs?: number
  wire: WireEvent[]
  /** Answer bytes read over the whole operation, retries included (`wireBytes`); set by every failure this module makes. */
  bytes?: number
  /** An `insufficient_scope` refusal's challenged scopes (http.ts `challengedScopes`), when it named any. */
  scopes?: string[]
}

/**
 * `excluded`: the tools left out for an invalid `x-mcp-header` declaration, whole (the snapshot marks each one
 * `hidden: 'rejected'` by name, so a confirmed tool that gains a bad declaration isn't read as `gone`). Only on a modern
 * connection, as the SDK does: on 2025-11-25 the key means nothing and the tool is listed. `ttlMs`: how long the list is
 * fresh, the shortest any page said (a page without one says 0); null on a 2025 server, whose lists carry none. `icons`:
 * up to three `https:` icon addresses the server declared in its handshake (server-icons.ts), never fetched here;
 * `inlineIcon`: one it handed over whole there (a `data:` image's base64 text). A reused session has no handshake, so neither.
 */
export type McpListOk = { kind: 'ok'; tools: Tool[]; excluded: Tool[]; ttlMs: number | null; era: Era; wire: WireEvent[]; bytes?: number; icons?: string[]; inlineIcon?: string }
/**
 * `bytes`: answer bytes read over the whole call, retries included, before any shaping (a script is charged these).
 * `isError`: the tool ran and answered `isError: true` with text (a tool execution error, MCP server/tools "Error
 * Handling"): the text is its answer, for the model to read and correct from. Never a protocol error.
 * `urls`: the addresses the answer gave as values of their own (result-urls.ts), read before its parts became text;
 * none for an error answer.
 */
export type McpCallOk = { kind: 'ok'; result: McpToolResult; dropped: number; pictures?: string[]; structured?: Record<string, unknown>; isError?: true; urls: ResultUrl[]; era: Era; session: LegacySession | null; wire: WireEvent[]; bytes: number }

/** Answer bytes an operation read, every request together (retries included), as our fetch counted them off the wire. */
export const wireBytes = (record: readonly WireEvent[]): number => record.reduce((n, e) => n + (e.bytes ?? 0), 0)

/** Output-schema validation is off in the hub: anything that asks for a validator gets a throw, never a check. */
export const refusingValidator: jsonSchemaValidator = {
  getValidator() {
    throw new Error('output-schema validation is off in the hub')
  },
}

/** The Client's options (exported so a test pins each one). */
export function clientOptions(timeoutMs: number): ClientOptions {
  return {
    capabilities: {},
    jsonSchemaValidator: refusingValidator,
    versionNegotiation: { mode: 'auto', probe: { timeoutMs: timeoutMs + SDK_GRACE_MS, maxRetries: 0 } },
    inputRequired: { autoFulfill: false },
  }
}

/** The transport's options (exported so a test pins each one). No `authProvider`, ever. */
export function transportOptions(fetch: McpFetch, session: LegacySession | null): StreamableHTTPClientTransportOptions {
  return {
    fetch,
    onInsufficientScope: 'throw',
    reconnectionOptions: { initialReconnectionDelay: 1_000, maxReconnectionDelay: 30_000, reconnectionDelayGrowFactor: 1.5, maxRetries: 0 },
    ...(session ? { sessionId: session.id, protocolVersion: session.protocolVersion } : {}),
  }
}

type Op = {
  /** A call (not a list): a byte budget that runs out is `too_large` for it. */
  call: boolean
  fetch: McpFetch
  record: WireEvent[]
  abort: AbortController
  timeoutMs: number
  /** A handshake (`server/discover` or `initialize`) deadline (`handshakeMs` on a retried operation; otherwise `timeoutMs`). */
  handshakeTimeoutMs: number
  /** A `tools/call` request's deadline (MCP_CALL_TIMEOUT_MS for a tool's call; otherwise `timeoutMs`). */
  callTimeoutMs: number
  /** What a lost answer does now: cancels the waiting request; while connecting, closes the transport too. */
  lost: () => void
}

/**
 * `toolCall`: a tool's call (a read or a write), whose `tools/call` requests get MCP_CALL_TIMEOUT_MS; its handshake
 * and lists keep MCP_TIMEOUT_MS (so a whole call stays inside the list grace, snapshot.ts). `handshakeMs`: one attempt
 * of a retried operation (`retryingHungHandshake`): only handshake requests (`server/discover`, `initialize`) get that
 * instead, while `tools/list` keeps `timeoutMs`.
 */
function operation(deps: SdkDeps, target: McpTarget, allow: ReadonlySet<string>, maxCalls: number, budget?: { bytes: number; ms: number }, toolCall = false, handshakeMs?: number): Op {
  const record: WireEvent[] = []
  const timeoutMs = deps.timeoutMs ?? MCP_TIMEOUT_MS
  const handshakeTimeoutMs = handshakeMs ?? timeoutMs
  const callTimeoutMs = deps.timeoutMs ?? (toolCall ? MCP_CALL_TIMEOUT_MS : MCP_TIMEOUT_MS)
  const call = allow.has('tools/call')
  const op: Op = { call, fetch: null as unknown as McpFetch, record, abort: new AbortController(), timeoutMs, handshakeTimeoutMs, callTimeoutMs, lost: () => {} }
  op.lost = () => op.abort.abort(new DOMException('answer lost', 'AbortError'))
  op.fetch = mcpFetch(deps.upstream, {
    endpoint: target.endpoint,
    credential: target.credential,
    allow,
    maxCalls,
    timeoutMs,
    handshakeTimeoutMs,
    callTimeoutMs,
    // A list's pages may be bigger than a call's answer (a vendor's whole catalog in one page).
    maxBytes: deps.maxBytes ?? (call ? MCP_MAX_BYTES : MCP_LIST_MAX_BYTES),
    record,
    ...(budget ? { budget } : {}),
    // A stream that ended or broke without its answer: the SDK's request is cancelled now, not at its own timeout.
    onLost: () => op.lost(),
  })
  return op
}

type Conn = { client: Client; transport: StreamableHTTPClientTransport }

function connection(op: Op, target: McpTarget, session: LegacySession | null): Conn {
  return {
    client: new Client({ ...SDK_CLIENT_INFO }, clientOptions(op.handshakeTimeoutMs)),
    transport: new StreamableHTTPClientTransport(new URL(target.endpoint), transportOptions(op.fetch, session)),
  }
}

const requestOptions = (op: Op) => ({ timeout: op.timeoutMs + SDK_GRACE_MS, signal: op.abort.signal })

/**
 * `client.connect`, failing fast when an answer is lost on the way. The SDK's probe (versionNegotiation.ts ProbeWindow)
 * waits on its own timer and never reads the connect signal, but it settles at once when the transport closes; so while
 * connecting, a lost answer closes the transport.
 */
async function connect(op: Op, conn: Conn, prior: PriorDiscovery | null): Promise<void> {
  const cancel = op.lost
  op.lost = () => {
    cancel()
    void conn.transport.close()
  }
  try {
    await conn.client.connect(conn.transport, { ...requestOptions(op), ...(prior ? { prior } : {}) })
  } finally {
    op.lost = cancel
  }
}

/** The 2026-07-28 rule for `x-mcp-header` (streamable-http "Custom Headers from Tool Parameters"), as the SDK reads it. */
const HEADER_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const HEADER_TYPES = new Set(['string', 'integer', 'boolean'])
const UNREACHABLE_KEYWORDS = ['items', 'prefixItems', 'contains', 'additionalProperties', 'unevaluatedProperties', 'unevaluatedItems', 'propertyNames', 'patternProperties', 'dependentSchemas', 'oneOf', 'anyOf', 'allOf', 'not', 'if', 'then', 'else', '$defs', 'definitions']
const MAP_KEYWORDS = new Set(['patternProperties', 'dependentSchemas', '$defs', 'definitions'])

/**
 * Whether a tool's `x-mcp-header` declarations are valid: each on a property reached only through `properties`, a
 * non-empty RFC 9110 token, on a string, integer or boolean, unique without regard to case. A client MUST leave out a
 * tool that breaks it. The same walk as the SDK's own `scanXMcpHeaderDeclarations` (core-internal
 * shared/mcpParamHeaders.ts, 2.4.0), which its package doesn't export, so `listTools()` was its only caller.
 */
export function validMcpHeaders(inputSchema: unknown): boolean {
  const seen = new Set<string>()
  const visit = (node: unknown, depth: number, reachable: boolean): boolean => {
    if (node === null || typeof node !== 'object') return true
    if (depth > 64) return false
    const schema = node as Record<string, unknown>
    if ('x-mcp-header' in schema) {
      const name = schema['x-mcp-header']
      if (!reachable || depth === 0 || typeof name !== 'string' || !HEADER_TOKEN.test(name)) return false
      if (typeof schema.type !== 'string' || !HEADER_TYPES.has(schema.type)) return false
      if (seen.has(name.toLowerCase())) return false
      seen.add(name.toLowerCase())
    }
    if (schema.properties !== null && typeof schema.properties === 'object') {
      for (const child of Object.values(schema.properties as Record<string, unknown>)) if (!visit(child, depth + 1, reachable)) return false
    }
    for (const k of UNREACHABLE_KEYWORDS) {
      const sub = schema[k]
      if (sub === undefined) continue
      const branches = Array.isArray(sub) ? sub : sub !== null && typeof sub === 'object' && MAP_KEYWORDS.has(k) ? Object.values(sub as Record<string, unknown>) : [sub]
      for (const b of branches) if (!visit(b, depth + 1, false)) return false
    }
    return true
  }
  return visit(inputSchema, 0, true)
}

/** The era the client settled on, cached for the next operation (a probe's verdict only). */
function remember(deps: SdkDeps, target: McpTarget, client: Client): Era | null {
  const era = client.getProtocolEra()
  if (era === 'modern') {
    const discover = client.getDiscoverResult() as (DiscoverResult & { ttlMs?: unknown }) | undefined
    if (!discover) return null
    const ttl = typeof discover.ttlMs === 'number' && Number.isFinite(discover.ttlMs) ? Math.min(discover.ttlMs, ERA_TTL_MS) : 0
    if (ttl > 0) deps.eras.set(target.endpoint, target.generation, { kind: 'modern', discover }, deps.now() + ttl)
    else deps.eras.drop(target.endpoint, target.generation)
    return 'modern'
  }
  if (era === 'legacy') {
    deps.eras.set(target.endpoint, target.generation, { kind: 'legacy' }, deps.now() + ERA_TTL_MS)
    return 'legacy'
  }
  return null
}

const toolCallSent = (record: WireEvent[]) => record.some(e => e.rpc === 'tools/call' && e.fate === 'sent')

/** Why the last request that left failed, read from the wire record (never from an SDK error's text). */
export function failureOf(event: WireEvent | undefined): { reason: McpFailure; retryAfterMs?: number; scopes?: string[] } {
  if (!event || event.fate !== 'sent') return { reason: 'blocked' }
  switch (event.answer) {
    case 'network':
      return { reason: 'unavailable' }
    case 'lost':
    case 'open':
      return { reason: 'lost' }
    case 'too_large':
      return { reason: 'too_large' }
    case 'malformed':
      return { reason: 'malformed' }
    case undefined:
      return { reason: 'lost' }
    case 'response':
      break
  }
  const status = event.status ?? 0
  if (status === 401) return { reason: 'unauthorized' }
  if (status === 403) return event.insufficientScope ? { reason: 'insufficient_scope', ...(event.challengedScopes ? { scopes: event.challengedScopes } : {}) } : { reason: 'forbidden' }
  if (status === 429) return event.retryAfterMs === undefined ? { reason: 'rate_limited' } : { reason: 'rate_limited', retryAfterMs: event.retryAfterMs }
  if (status >= 500 || (status >= 300 && status < 400) || status < 200) return { reason: 'unavailable' }
  if (event.rpcCode === -32020) return { reason: 'header_mismatch' }
  if (event.rpcCode === -32022) return { reason: 'version' }
  if (event.rpcCode !== undefined || status >= 400) return { reason: 'rejected' }
  // A 2xx the SDK couldn't use (not JSON-RPC, a result that failed its schema).
  return { reason: 'malformed' }
}

/** JSON-RPC's "Method not found". */
const METHOD_NOT_FOUND = -32601

const lastSent = (record: WireEvent[], rpc?: string) => [...record].reverse().find(e => e.fate === 'sent' && (rpc === undefined || e.rpc === rpc))

function fail(op: Op, reason: McpFailure, retryAfterMs?: number, scopes?: string[]): McpFail {
  return { kind: 'error', reason, sent: toolCallSent(op.record) ? 'unknown' : 'no', ...(retryAfterMs !== undefined ? { retryAfterMs } : {}), ...(scopes ? { scopes } : {}), wire: op.record, bytes: wireBytes(op.record) }
}

/** What a budget that ran out on this operation's last request makes of the failure, or null. */
function budgetFailure(op: Op): McpFail | null {
  const last = op.record[op.record.length - 1]
  if (!last?.overBudget) return null
  // A script's read past the bytes it had left is too large for it; a list keeps its own reason.
  return fail(op, last.overBudget === 'bytes' && op.call ? 'too_large' : 'over_budget')
}

function failFrom(op: Op, deps: SdkDeps, target: McpTarget, rpc?: string): McpFail {
  const spent = budgetFailure(op)
  if (spent) return spent
  if (op.record.some(e => e.overBudget)) return fail(op, 'over_budget')
  const f = failureOf(rpc ? (lastSent(op.record, rpc) ?? lastSent(op.record)) : lastSent(op.record))
  if (f.reason === 'version') deps.eras.drop(target.endpoint, target.generation)
  return fail(op, f.reason, f.retryAfterMs, f.scopes)
}

/**
 * Whether a failed attempt hung or broke in its handshake, so it may be started again with nothing sent twice that
 * could act: no `tools/call` left, no budget ran out, and the last request that left was the probe or the 2025
 * handshake and got no answer (its deadline passed, its stream broke, the network failed) or a 5xx. A refusal (4xx), a
 * redirect or an answer that wasn't MCP says something about the server, so it stands.
 */
export function handshakeHung(f: McpFail): boolean {
  if (f.sent !== 'no' || f.wire.some(e => e.overBudget)) return false
  const last = lastSent(f.wire)
  if (last === undefined || last.rpc === null || !HANDSHAKE_METHODS.has(last.rpc)) return false
  if (last.answer === 'response') return (last.status ?? 0) >= 500
  return last.answer === undefined || last.answer === 'lost' || last.answer === 'open' || last.answer === 'network'
}

type Budget = { bytes: number; ms: number }

/**
 * One operation that may be tried twice (the module header): the first attempt's handshake requests get
 * `FIRST_HANDSHAKE_SHARE` of the handshake deadline; when it failed in its handshake (`handshakeHung`), a second attempt,
 * on a new connection, gets the rest, and only what the first left of `budget`. The answer carries both attempts' record
 * and bytes, so the call's log line names every request.
 */
async function retryingHungHandshake<T extends { kind: 'ok'; wire: WireEvent[]; bytes?: number }>(
  deps: SdkDeps,
  budget: Budget | undefined,
  attempt: (handshakeMs: number, budget: Budget | undefined) => Promise<T | McpFail>,
): Promise<T | McpFail> {
  const whole = deps.timeoutMs ?? MCP_TIMEOUT_MS
  const firstMs = Math.round(whole * FIRST_HANDSHAKE_SHARE)
  const startedAt = Date.now()
  const first = await attempt(firstMs, budget)
  if (first.kind === 'ok' || !handshakeHung(first)) return first
  const left = budget ? { bytes: budget.bytes - wireBytes(first.wire), ms: budget.ms - (Date.now() - startedAt) } : undefined
  if (left && (left.bytes <= 0 || left.ms <= 0)) return first
  const second = await attempt(whole - firstMs, left)
  const wire = [...first.wire, ...second.wire]
  return { ...second, wire, bytes: wireBytes(wire) }
}

/**
 * `connect`, and when the probe was refused 401 or 403, the 2025 handshake once, on a new connection in the same
 * operation (its record and budget). A 2025 server may refuse `server/discover`, a method it doesn't know, that way with a
 * good credential (a 4xx with no modern error is a 2025 server: 2026-07-28 basic/versioning, "Backward Compatibility"),
 * and the SDK reads it as an auth error, never an era (so a dead credential costs two requests an attempt). Answered:
 * the server is 2025 (`remember` caches it). Refused 401 or
 * 403: the credential is. Refused any other 4xx (a server that takes no `initialize`, so not a 2025 one): the probe's own
 * refusal stands (`blame`), as it does when it named the scopes it wants and `initialize` is refused a plain 403. Our
 * fetch never sends `initialize` after a modern error, so then the probe's refusal stands too.
 * `conn` is replaced in place.
 */
async function negotiate(op: Op, conn: Conn, target: McpTarget, prior: PriorDiscovery | null): Promise<{ ok: true } | { ok: false; blame?: string }> {
  /** The probe's refusal named the scopes it wants (403 `insufficient_scope`). */
  let challenged = false
  try {
    await connect(op, conn, prior)
    return { ok: true }
  } catch {
    const probe = lastSent(op.record)
    if (prior !== null || probe?.rpc !== 'server/discover' || probe.answer !== 'response' || !AUTH_PROBE_STATUSES.has(probe.status ?? 0) || budgetFailure(op)) return { ok: false }
    challenged = probe.insufficientScope === true
  }
  await conn.client.close()
  Object.assign(conn, connection(op, target, null))
  try {
    await connect(op, conn, { kind: 'legacy' })
    return { ok: true }
  } catch {
    const init = lastSent(op.record)
    const status = init?.rpc === 'initialize' && init.answer === 'response' ? (init.status ?? 0) : 0
    // A plain 403 after a probe that named the missing scopes: the probe's refusal says more, so it stands.
    if (challenged && status === 403 && init?.insufficientScope !== true) return { ok: false, blame: 'server/discover' }
    return status >= 400 && status < 500 && status !== 429 && !AUTH_PROBE_STATUSES.has(status) ? { ok: false, blame: 'server/discover' } : { ok: false }
  }
}

/** What the server's handshake says of its icon (server-icons.ts): `icons`, the addresses it declared, and `inlineIcon`, one it handed over whole; each absent when none. */
function iconsOf(client: Client): { icons?: string[]; inlineIcon?: string } {
  const info = client.getServerVersion()
  const icons = declaredIcons(info)
  const inline = inlineIcon(info)
  return { ...(icons.length > 0 ? { icons } : {}), ...(inline !== null ? { inlineIcon: inline } : {}) }
}

/**
 * Every tool an endpoint lists, page by page, from the wire. Uses the era verdict in the cache, as a call does; with
 * none it probes and caches what it found. A cached verdict is never renewed from itself, so it runs out and the next
 * operation probes. `era: 'legacy'` pins the plain 2025 handshake, so no `server/discover` is sent.
 */
export async function sdkListTools(deps: SdkDeps, target: McpTarget, opts: { era?: 'legacy'; budget?: { bytes: number; ms: number }; forCall?: true } = {}): Promise<McpListOk | McpFail> {
  // a list a script's read makes first (a stale list's refresh) is held to what the script has left too.
  const whole = deps.listBudget ?? LIST_BUDGET
  const budget = opts.budget ? { bytes: Math.min(whole.bytes, opts.budget.bytes), ms: Math.min(whole.ms, opts.budget.ms) } : whole
  // A list made for a call (`forCall`: a stale list's refresh) may start its hung handshake again; any other list is
  // one attempt.
  if (opts.forCall) return retryingHungHandshake(deps, budget, (handshakeMs, b) => listAttempt(deps, target, opts.era, b!, handshakeMs))
  return listAttempt(deps, target, opts.era, budget)
}

async function listAttempt(deps: SdkDeps, target: McpTarget, pinned: 'legacy' | undefined, budget: Budget, handshakeMs?: number): Promise<McpListOk | McpFail> {
  const op = operation(deps, target, LIST_METHODS, 0, budget, false, handshakeMs)
  const conn = connection(op, target, null)
  try {
    const prior: PriorDiscovery | null = pinned === 'legacy' ? { kind: 'legacy' } : deps.eras.get(target.endpoint, target.generation, deps.now())
    const negotiated = await negotiate(op, conn, target, prior)
    if (!negotiated.ok) {
      // A budget that ran out says nothing about the server's era: the cache stays.
      if (!budgetFailure(op)) deps.eras.drop(target.endpoint, target.generation)
      return failFrom(op, deps, target, negotiated.blame)
    }
    const { client } = conn
    const era = pinned === 'legacy' || prior === null ? remember(deps, target, client) : prior.kind
    if (!era) return fail(op, 'malformed')
    // The capability is a server's own word about itself, and real servers list tools without declaring it: the list
    // is asked for either way. Only a server that declared none and doesn't know the method has no tools.
    const declared = Boolean(client.getServerCapabilities()?.tools)
    const tools: Tool[] = []
    const excluded: Tool[] = []
    let ttlMs: number | null = null
    const seen = new Set<string>()
    let cursor: string | undefined
    for (let page = 0; ; page++) {
      if (page >= MAX_LIST_PAGES) return fail(op, 'malformed')
      let res: { tools: Tool[]; nextCursor?: string }
      try {
        res = (await client.request({ method: 'tools/list', params: cursor === undefined ? {} : { cursor } }, TOOLS_PAGE, requestOptions(op))) as { tools: Tool[]; nextCursor?: string }
      } catch {
        if (!declared && page === 0 && lastSent(op.record, 'tools/list')?.rpcCode === METHOD_NOT_FOUND) {
          return { kind: 'ok', tools: [], excluded: [], ttlMs: era === 'modern' ? 0 : null, era, wire: op.record, bytes: wireBytes(op.record), ...iconsOf(client) }
        }
        const failed = failFrom(op, deps, target, 'tools/list')
        // An answer that may mean the cached era is wrong: the next operation probes again (as after a call).
        if (failed.reason === 'rejected' || failed.reason === 'malformed') deps.eras.drop(target.endpoint, target.generation)
        return failed
      }
      // A tool whose x-mcp-header declarations break the rule is left out, and named. The rule is the
      // 2026-07-28 transport's, so on a 2025 server, as in the SDK (`_excludeInvalidXMcpHeaderTools`), it doesn't apply.
      for (const t of res.tools) {
        if (era !== 'modern' || validMcpHeaders(t.inputSchema)) tools.push(t)
        else excluded.push(t)
      }
      if (era === 'modern') {
        // A page's `ttlMs` (2026-07-28 server/tools, CacheableResult): the list is as fresh as its stalest page.
        const pageTtl = (res as { ttlMs?: unknown }).ttlMs
        const t = typeof pageTtl === 'number' && Number.isSafeInteger(pageTtl) && pageTtl >= 0 ? pageTtl : 0
        ttlMs = ttlMs === null ? t : Math.min(ttlMs, t)
      }
      if (res.nextCursor === undefined) break
      if (seen.has(res.nextCursor)) return fail(op, 'malformed')
      seen.add(res.nextCursor)
      cursor = res.nextCursor
    }
    return { kind: 'ok', tools, excluded, ttlMs, era, wire: op.record, bytes: wireBytes(op.record), ...iconsOf(client) }
  } finally {
    await conn.client.close()
  }
}

export type McpToolCall = {
  /** The confirmed definition (only its `name` and `inputSchema` are used: `Mcp-Name` and `Mcp-Param-*` mirroring). */
  tool: Pick<Tool, 'name' | 'inputSchema'>
  args: Record<string, unknown>
  /** `read` only for a tool an Admin confirmed as a read. */
  mode: 'read' | 'write'
  /** A read that is never sent again, whatever comes back (one `tools/call` POST, as a write). */
  once?: true
  /** Keep the answer's inline pictures (inline-pictures.ts): a reviewed tool's only. */
  pictures?: true
  /** A 2025-era session from an earlier read on this endpoint and generation; ignored for a write. */
  session?: LegacySession | null
  /**
   * a script's read, held to what the script has left over the whole call, retries included: answer
   * bytes and time (our fetch's operation budget). A request that would start past it isn't sent; one in flight
   * gets only what is left. Absent: each request has only the per-request deadline and byte cap.
   */
  budget?: { bytes: number; ms: number }
}

/**
 * The parts an answer keeps, as text (MCP 2025-11-25 server/tools "Tool Result"): a text part as it is; an embedded
 * resource that carries text, as that text; a resource link, as one line with its name and URI (never fetched). An
 * image, audio, a binary resource and anything else is dropped and counted. Null when `content` isn't a list.
 * `structured`: the result's `structuredContent` when it is a JSON object (kept as JSON for a connection's read, apart
 * from `result`, so a compiled connector's answer is unchanged); anything else there isn't kept.
 */
function textOf(result: Record<string, unknown>): { result: McpToolResult; dropped: number; structured?: Record<string, unknown> } | null {
  if (!Array.isArray(result.content)) return null
  const content: McpToolResult['content'] = []
  let dropped = 0
  for (const part of result.content as unknown[]) {
    const text = partText(part)
    if (text !== null) content.push({ type: 'text', text })
    else dropped++
  }
  const sc = result.structuredContent
  if (typeof sc === 'object' && sc !== null && !Array.isArray(sc)) return { result: { content }, dropped, structured: sc as Record<string, unknown> }
  return { result: { content }, dropped }
}

/** One content part as text, or null when it has none to keep. */
function partText(part: unknown): string | null {
  if (typeof part !== 'object' || part === null) return null
  const p = part as { type?: unknown; text?: unknown; resource?: unknown; uri?: unknown; name?: unknown }
  if (p.type === 'text') return typeof p.text === 'string' ? p.text : null
  if (p.type === 'resource') {
    const r = p.resource as { text?: unknown } | null | undefined
    return typeof r === 'object' && r !== null && typeof r.text === 'string' ? r.text : null
  }
  if (p.type === 'resource_link' && typeof p.uri === 'string' && p.uri !== '') {
    return typeof p.name === 'string' && p.name !== '' ? `Link: ${p.name} (${p.uri})` : `Link: ${p.uri}`
  }
  return null
}

/**
 * A `tools/call` result as the hub reads it, rebuilt before the SDK's own schema sees it: that schema refuses the whole
 * result for one part it doesn't know or that breaks it (a newer part type, an image with no `mimeType`, a link with no
 * `name`, a `null`), where the hub keeps the parts it reads as text and counts the rest (`textOf`). So the SDK gets only
 * those text parts, `structuredContent` when it is an object and `isError` when it is `true`; `dropped` counts the rest.
 * Null (left as it is, for the SDK to judge) for anything but a complete result whose `content` is a list.
 */
export function lenientResult(raw: unknown): { result: Record<string, unknown>; dropped: number } | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (r.resultType !== undefined && r.resultType !== 'complete') return null
  const text = textOf(r)
  if (!text) return null
  const result = { ...(r.resultType !== undefined ? { resultType: r.resultType } : {}), content: text.result.content, ...(text.structured !== undefined ? { structuredContent: text.structured } : {}), ...(r.isError === true ? { isError: true } : {}) }
  return { result, dropped: text.dropped }
}

/** What the raw answer held that the SDK's copy of it doesn't. `pictures` is null when the call keeps none. */
type Lenient = { dropped: number; urls: ResultUrl[]; pictures: string[] | null }

/**
 * Hands the SDK each answer to this call's latest `tools/call` (by its id, from our fetch's record) as `lenientResult`
 * rebuilt it, and keeps its `dropped` count and its whole-value addresses (read here, while a resource link is still a
 * part of its own); every other message goes on as it came.
 */
function readLeniently(op: Op, conn: Conn, lenient: Lenient): void {
  const inner = conn.transport.onmessage
  conn.transport.onmessage = message => {
    const m = message as { id?: unknown; result?: unknown }
    const call = lastSent(op.record, 'tools/call')
    const answer = call !== undefined && call.id !== null && m.id === call.id && 'result' in m
    const read = answer ? lenientResult(m.result) : null
    if (answer) {
      lenient.dropped = read ? read.dropped : 0
      lenient.urls = read ? resultUrls(m.result) : []
      if (lenient.pictures) lenient.pictures = read ? inlinePictures(m.result) : []
    }
    inner?.(read ? ({ ...message, result: read.result } as typeof message) : message)
  }
}

/**
 * One `tools/call`. The era comes from the cache or from a probe before the call, never from re-sending it. See the
 * module header for the recovery rules.
 */
export async function sdkCallTool(deps: SdkDeps, target: McpTarget, call: McpToolCall): Promise<McpCallOk | McpFail> {
  if (call.mode !== 'read') return callAttempt(deps, target, call)
  // Only a read that sent no `tools/call` is started again (`handshakeHung`), so never one on a reused session: that one
  // sends no handshake, and its new session after a refusal follows a `tools/call` that left.
  return retryingHungHandshake(deps, call.budget, (handshakeMs, budget) => callAttempt(deps, target, { ...call, ...(budget ? { budget } : {}) }, handshakeMs))
}

async function callAttempt(deps: SdkDeps, target: McpTarget, call: McpToolCall, handshakeMs?: number): Promise<McpCallOk | McpFail> {
  const read = call.mode === 'read'
  /** Whether the recovery rules may send it a second time: a read not asked `once`. */
  const again = read && call.once !== true
  const reuse = read && call.session && call.session.endpoint === target.endpoint && call.session.generation === target.generation ? call.session : null
  // A second `tools/call` may leave for a read that may be sent again, or for any read on a reused session (only after
  // the server refused the first for its session, below).
  const op = operation(deps, target, CALL_METHODS, again || reuse ? 2 : 1, read ? call.budget : undefined, true, handshakeMs)
  let recovered = false
  let conn = connection(op, target, reuse)
  let usedSession = reuse
  const definition = { name: call.tool.name, inputSchema: call.tool.inputSchema } as Tool
  const lenient: Lenient = { dropped: 0, urls: [], pictures: call.pictures ? [] : null }

  const open = async (session: LegacySession | null): Promise<McpFail | Era> => {
    const prior: PriorDiscovery | null = session ? { kind: 'legacy' } : deps.eras.get(target.endpoint, target.generation, deps.now())
    const negotiated = await negotiate(op, conn, target, prior)
    if (!negotiated.ok) {
      // A budget that ran out says nothing about the server's era: the cache stays.
      if (!budgetFailure(op)) deps.eras.drop(target.endpoint, target.generation)
      return failFrom(op, deps, target, negotiated.blame)
    }
    readLeniently(op, conn, lenient)
    if (session) return 'legacy'
    if (prior) return prior.kind
    return remember(deps, target, conn.client) ?? fail(op, 'malformed')
  }

  try {
    let era = await open(reuse)
    if (typeof era !== 'string') return era
    let params: Record<string, unknown> = { name: call.tool.name, arguments: call.args }
    for (;;) {
      let res: Record<string, unknown>
      try {
        res = (await conn.client.callTool(params as { name: string; arguments: Record<string, unknown> }, { ...requestOptions(op), timeout: op.callTimeoutMs + SDK_GRACE_MS, toolDefinition: definition, allowInputRequired: true })) as Record<string, unknown>
      } catch {
        // the budget ran out on the last request (a retry refused before it left, or an answer cut short): that
        // is the failure, never an earlier answer that came whole (an `input_required` 200 read as malformed).
        const spent = budgetFailure(op)
        if (spent) return spent
        const last = lastSent(op.record, 'tools/call')
        const f = failureOf(last)
        if (again && !recovered && last && f.reason === 'lost') {
          // A lost read is sent once more, on the same connection, with a new id (the SDK numbers each request).
          recovered = true
          if (op.abort.signal.aborted) op.abort = new AbortController()
          continue
        }
        if (!recovered && usedSession && last?.answer === 'response' && SESSION_GONE_STATUSES.has(last.status ?? 0) && last.answered !== true) {
          // The server no longer holds the reused 2025 session (`SESSION_GONE_STATUSES`) and gave the request no
          // answer of its own: the call never ran there. Start a new session and send it once more (a read asked
          // `once` too: `usedSession` is only ever a read's). A 401 that was the credential's is a 401 again there.
          recovered = true
          await conn.client.close()
          conn = connection(op, target, null)
          usedSession = null
          era = await open(null)
          if (typeof era !== 'string') return era
          continue
        }
        // An answer that may mean the cached era is wrong: the next operation probes again (never this call).
        if (f.reason === 'version' || f.reason === 'rejected' || f.reason === 'malformed') deps.eras.drop(target.endpoint, target.generation)
        return fail(op, f.reason, f.retryAfterMs, f.scopes)
      }
      if (isInputRequiredResult(res)) {
        const asks = typeof res.inputRequests === 'object' && res.inputRequests !== null && Object.keys(res.inputRequests).length > 0
        if (again && !recovered && !asks && typeof res.requestState === 'string') {
          // State only (2026-07-28 basic/patterns/mrtr): retried at once, echoing the state, on a new id.
          recovered = true
          params = { name: call.tool.name, arguments: call.args, requestState: res.requestState }
          continue
        }
        return fail(op, 'needs_input')
      }
      const text = textOf(res)
      // A tool execution error is the tool's answer: its text goes on, marked (clients SHOULD give it to the model).
      // One whose only payload is `structuredContent` goes on with that JSON as its text (the spec has a server send that
      // text part beside it); one with nothing to hand on stays a bare refusal.
      const isError = res.isError === true
      if (isError && text !== null && text.result.content.length === 0 && text.structured !== undefined) text.result.content.push({ type: 'text', text: JSON.stringify(text.structured) })
      if (isError && (!text || text.result.content.length === 0)) return fail(op, 'tool_error')
      if (!text) return fail(op, 'malformed')
      const sid = conn.transport.sessionId
      const version = conn.client.getNegotiatedProtocolVersion() ?? usedSession?.protocolVersion
      const session = read && era === 'legacy' && sid !== undefined && version !== undefined ? { endpoint: target.endpoint, generation: target.generation, id: sid, protocolVersion: version } : null
      const pictures = isError ? [] : (lenient.pictures ?? [])
      return { kind: 'ok', result: text.result, dropped: text.dropped + lenient.dropped - pictures.length, ...(pictures.length > 0 ? { pictures } : {}), ...(text.structured !== undefined ? { structured: text.structured } : {}), ...(isError ? { isError: true as const } : {}), urls: isError ? [] : lenient.urls, era, session, wire: op.record, bytes: wireBytes(op.record) }
    }
  } finally {
    await conn.client.close()
  }
}
