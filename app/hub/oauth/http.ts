// Upstream requests for the OAuth and MCP paths (brief sections 4 and 5). H0's patterns: `redirect: 'manual'`,
// a deadline whose timer is cleared when the call settles (never AbortSignal.timeout), a byte cap on every body, and
// every URL's host checked against the connector's allowed hosts (exact, https only) before the request leaves.
// Nothing here throws on an upstream answer; nothing from a body or header reaches a result except what callers parse.
import type { Upstream } from '../signin/provider.js'
import { forbiddenKeyHeader } from '../index/schemas.js'

export type { Upstream }

/** The most scopes a sign-in asks or a record remembers. */
export const MAX_SCOPES = 40
export const SCOPE_TOKEN = /^[\x21\x23-\x5b\x5d-\x7e]{1,200}$/
/** Scope tokens (RFC 6749 section 3.3) only, deduplicated, the first 40: anything else a server sent is dropped. */
export const scopeTokens = (from: readonly string[]): string[] => [...new Set(from.filter(s => SCOPE_TOKEN.test(s)))].slice(0, MAX_SCOPES)
/** Scope tokens (RFC 6749 section 3.3), deduplicated, at most 40: the challenge's when it names any, else the resource metadata's. */
export function scopesFrom(challenge: string | undefined, supported: readonly string[] | undefined): string[] {
  return scopeTokens(challenge !== undefined && challenge.trim().length > 0 ? challenge.split(' ') : (supported ?? []))
}
/**
 * `offline_access` added to the scopes asked when the login server's metadata lists it and some scope is asked (the
 * client SDK's `determineScope` rule): asked alone it could narrow a grant to just it. Never past 40.
 */
export function withOfflineAccess(scopes: readonly string[], serverScopes: unknown): string[] {
  const listed = Array.isArray(serverScopes) && serverScopes.includes(OFFLINE_ACCESS)
  return listed && scopes.length > 0 && scopes.length < MAX_SCOPES && !scopes.includes(OFFLINE_ACCESS) ? [...scopes, OFFLINE_ACCESS] : [...scopes]
}
const OFFLINE_ACCESS = 'offline_access'
/**
 * The `scope` a `WWW-Authenticate` challenge names (RFC 6750 section 3), quoted or bare, split on spaces. Parsed here, not
 * with the MCP SDK: this module loads in the server's tests too (through `connections/record.ts`), where the SDK isn't.
 */
export function challengeScope(header: string): string[] {
  const m = /(?:^|[\s,])scope=(?:"([^"]*)"|([^\s,"]+))/i.exec(header)
  return (m?.[1] ?? m?.[2] ?? '').split(' ')
}

/**
 * Token endpoint: 10 s, 64 KiB. MCP requests: 20 s, 4 MiB; a tool's `tools/call` request (sdk.ts), a read's or a
 * write's, 60 s (a slow report, a warehouse query, a page or a campaign being built). Discovery and registration share
 * the token bounds; the handshake and lists keep 20 s.
 */
export const TOKEN_TIMEOUT_MS = 10_000
export const TOKEN_MAX_BYTES = 64 * 1024
export const MCP_TIMEOUT_MS = 20_000
export const MCP_CALL_TIMEOUT_MS = 60_000
export const MCP_MAX_BYTES = 4 * 1024 * 1024
/**
 * One `tools/list` answer (a page) may be this big. Vendors that list their whole API in one page outgrow the 4 MiB a
 * call's answer gets: Klaviyo's remote server lists about 350 tools, each with input and output schemas written out in
 * full (no `$ref`), about 5 to 6 MB in one page (the test catalog shaped like it is 5.5 MiB). Sized to that with about
 * 45% room, not more: one page is held as its read text, then parsed by the SDK (several times the text as objects),
 * all inside a Worker's 128 MB that other requests share. So a page past MCP_MAX_BYTES isn't also parsed here
 * (`mcpFetch` reads only small answers itself), and the read chunks are let go before the text is decoded. The
 * snapshot keeps at most CONNECTION_CAPS.snapshotBytes of it (no output schema is stored).
 */
export const MCP_LIST_MAX_BYTES = 8 * 1024 * 1024
/**
 * A `tools/list` page may hold at most this many JSON values (each string key or value, number and literal, and each
 * object or array): a page of tiny objects holds several times the values a vendor catalog of the same bytes does and
 * costs far more parsed than its text. The Klaviyo-shaped catalog stays under it; a tiny-object page filling
 * MCP_LIST_MAX_BYTES goes past it. Checked by a linear scan before any parse; over it, the page is `too_large`.
 */
export const MCP_LIST_MAX_VALUES = 1_000_000

/** Whether a JSON text holds more than `limit` values, given up as soon as it does: a scan that builds nothing. */
export function jsonValuesOver(text: string, limit: number): boolean {
  let count = 0
  let i = 0
  const n = text.length
  while (i < n) {
    const c = text.charCodeAt(i)
    if (c === 34) {
      // A string: a key or a value.
      if (++count > limit) return true
      i++
      while (i < n) {
        const d = text.charCodeAt(i)
        if (d === 92) i += 2
        else if (d === 34) { i++; break }
        else i++
      }
    } else if (c === 123 || c === 91) {
      // An object or an array.
      if (++count > limit) return true
      i++
    } else if (c === 45 || (c >= 48 && c <= 57)) {
      // A number.
      if (++count > limit) return true
      i++
      while (i < n) {
        const d = text.charCodeAt(i)
        if ((d >= 48 && d <= 57) || d === 46 || d === 101 || d === 69 || d === 43 || d === 45) i++
        else break
      }
    } else if (c === 116 || c === 102 || c === 110) {
      // true, false or null.
      if (++count > limit) return true
      i++
      while (i < n) {
        const d = text.charCodeAt(i)
        if (d >= 97 && d <= 122) i++
        else break
      }
    } else {
      i++
    }
  }
  return false
}

/**
 * An event stream's text split into whole events as its pieces arrive: `push` answers the events a piece ended, in order.
 * The event still open is held as the pieces it came in and joined once, when it ends. One string that each piece is
 * appended to costs the whole string again for every piece (the engine copies an appended string into one run before a
 * search can read it), so a long event read in many small pieces cost its length times its piece count: Klaviyo's list,
 * one 5.7 MB event, held its connection's object for 15 to 22 s of CPU on every refresh. Here each piece is searched
 * once, with the 3 characters before it that a separator split across pieces can start in (`held`).
 */
export function eventSplitter(): { push(piece: string): string[]; rest(): string } {
  const separator = /\r?\n\r?\n/g
  /** The open event's text so far, less `held`. */
  let parts: string[] = []
  /** The last characters read (at most 3), not yet in `parts`: a separator the next piece completes starts in them. */
  let held = ''
  return {
    push(piece) {
      const text = held + piece
      const events: string[] = []
      let start = 0
      separator.lastIndex = 0
      for (let m = separator.exec(text); m !== null; m = separator.exec(text)) {
        parts.push(text.slice(start, m.index))
        events.push(parts.join(''))
        parts = []
        start = m.index + m[0].length
      }
      const keep = Math.max(start, text.length - 3)
      if (keep > start) parts.push(text.slice(start, keep))
      held = text.slice(keep)
      return events
    },
    rest: () => parts.join('') + held,
  }
}

/** An https URL whose host is exactly one of `allowed`, with no credentials in it. Null otherwise. */
export function allowedUrl(raw: string, allowed: readonly string[]): URL | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null
  return allowed.includes(url.host) ? url : null
}

export type Sent =
  /** The URL failed the host check: nothing was sent. */
  | { kind: 'blocked' }
  /** The request threw before any answer (DNS, connect): it most likely never reached the upstream. */
  | { kind: 'network' }
  /** Our deadline fired, or the body stream broke: the request went out and the answer was lost. */
  | { kind: 'lost' }
  | { kind: 'response'; status: number; headers: Headers; text: string | null; tooLarge: boolean }

/** Sends one request under a deadline and reads the body with a cap. `text` is null when it isn't valid UTF-8. */
export async function send(
  upstream: Upstream,
  url: string,
  init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string },
  bounds: { allowedHosts: readonly string[]; timeoutMs: number; maxBytes: number },
): Promise<Sent> {
  const checked = allowedUrl(url, bounds.allowedHosts)
  if (!checked) return { kind: 'blocked' }
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new DOMException('upstream deadline', 'TimeoutError'))
  }, bounds.timeoutMs)
  try {
    let res: Response
    try {
      res = await upstream(
        new Request(checked.toString(), { method: init.method, headers: init.headers, body: init.body, redirect: 'manual', signal: controller.signal }),
      )
    } catch {
      return timedOut ? { kind: 'lost' } : { kind: 'network' }
    }
    const read = await readCapped(res, bounds.maxBytes)
    if (read.kind === 'failed') return { kind: 'lost' }
    return { kind: 'response', status: res.status, headers: res.headers, text: read.kind === 'ok' ? read.text : null, tooLarge: read.kind === 'too_large' }
  } finally {
    clearTimeout(timer)
  }
}

/** `bytes`: what was read off the body before it ended, whatever the outcome (the operation budget charges every one). */
type Capped = { kind: 'ok'; text: string; bytes: number } | { kind: 'too_large'; bytes: number } | { kind: 'bad_utf8'; bytes: number } | { kind: 'failed'; bytes: number }

export async function readCapped(res: Response, limit: number): Promise<Capped> {
  if (!res.body) return { kind: 'ok', text: '', bytes: 0 }
  const declared = Number(res.headers.get('Content-Length'))
  if (Number.isFinite(declared) && declared > limit) {
    await res.body.cancel().catch(() => {})
    return { kind: 'too_large', bytes: 0 }
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) {
        await reader.cancel().catch(() => {})
        return { kind: 'too_large', bytes: total }
      }
      chunks.push(value)
    }
  } catch {
    return { kind: 'failed', bytes: total }
  }
  const all = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.byteLength
  }
  // Let the pieces go before the text is made, so a big answer is held twice at most, not three times.
  chunks.length = 0
  try {
    return { kind: 'ok', text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(all), bytes: total }
  } catch {
    return { kind: 'bad_utf8', bytes: total }
  }
}

/** A JSON object, or null for anything else (never throws). */
export function jsonObject(text: string | null): Record<string, unknown> | null {
  if (text === null) return null
  try {
    const v: unknown = JSON.parse(text)
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** `Retry-After` in seconds as milliseconds; absent or odd values give `fallbackMs`. */
export function retryAfterMs(headers: Headers, fallbackMs = 1000): number {
  const raw = headers.get('Retry-After')
  const s = raw === null ? NaN : Number(raw)
  return Number.isFinite(s) && s >= 0 && s <= 86_400 ? Math.ceil(s * 1000) : fallbackMs
}

// ---------- The MCP SDK's fetch ----------
// The official client (@modelcontextprotocol/client 2.4.0, connectors/mcp/sdk.ts) sends through this and nothing else.
// What the SDK's transport does with its `fetch` (StreamableHTTPClientTransport; the package's source map,
// src/client/streamableHttp.ts, read 2026-11-28): every request goes to the one endpoint URL it was built with; POST for
// each JSON-RPC message, GET to open a standing stream after a 2025-era `notifications/initialized`, DELETE only from
// `terminateSession()`. Its default redirect policy wraps this fetch in `fetchWithinOrigin` (core-internal
// shared/transport.ts), which follows a same-origin 3xx that carries a `Location`: so a redirect answer is handed back
// with its `Location` removed, and none is ever followed. Each rule below is ours, applied before anything leaves:
// - the URL must be exactly the endpoint (scheme, host, port, path, query), https, no credentials in it;
// - GET is answered here with 405 (no standing stream) and DELETE likewise (a session is never ended upstream): the SDK
//   treats 405 as "no stream offered" on both (`_startOrAuthSse`, `terminateSession`);
// - a POST's JSON-RPC method must be on the caller's list, and `tools/call` has a per-operation cap (a write's is 1);
//   anything else is answered here (202 for a notification) or refused, and never sent;
// - `initialize` (the 2025 handshake) leaves only as the first request of an operation (a cached legacy verdict) or
//   right after a probe the spec lets a client read as "legacy server": a 400, 404, 405, 406, 415 or 422, or an in-band
//   JSON-RPC error (over JSON or an event stream), neither one of the 2026-07-28 errors (-32020, -32021, -32022: any of
//   them, whatever its id or the answer's content type, marks the server modern, except a -32022 whose `supported` list
//   names only 2025 versions: the version both sides speak is then a 2025 one). So a modern error,
//   a redirect, an outage or a lost answer is never followed by the legacy handshake (the SDK's own classifier,
//   src/client/probeClassifier.ts, falls back on every one of those but an outage). One more case lets it leave: a 404
//   to a request that carried a session id (2025-11-25 transports, "Session Management" 4: start a new session);
// - our credential is the only one attached (the SDK has no auth provider; any `Authorization` it set is dropped);
// - `redirect: 'manual'`, a deadline per request (its timer cleared when the answer settles), the SDK's abort signal,
//   and a byte cap on every body;
// - an event stream is read event by event and closed at the answer whose id matches the request, so a server that
//   leaves the stream open doesn't run a finished call into the deadline.
// Nothing here logs. The record (`WireEvent`) holds statuses, JSON-RPC error codes and flags, never a body or a header.

/** A credential header for the MCP endpoint only: an API key's header, or `Authorization: Bearer <token>`. */
export type McpCredential = { header: string; value: string }

/**
 * A credential the adapter will attach: a token-character header name that isn't on the shared denylist
 * (index/schemas.ts, the same list prepare refuses a key place by), a value with no CR, LF or NUL.
 */
export function validCredential(c: McpCredential): boolean {
  const name = c.header.toLowerCase()
  return /^[!#$%&'*+.^_`|~0-9a-z-]{1,64}$/.test(name) && !forbiddenKeyHeader(name) && c.value.length > 0 && !/[\r\n\0]/.test(c.value)
}

/** One request the SDK asked for, and what became of it. */
export type WireEvent = {
  method: string
  /** The JSON-RPC method, for a POST whose body is one message. */
  rpc: string | null
  id: string | number | null
  /** `local`: answered here; `refused`: thrown here, nothing sent; `blocked`: not the endpoint; `sent`: it may have left. */
  fate: 'local' | 'refused' | 'blocked' | 'sent'
  /** For a sent request. `network`: threw before any answer; `lost`: the deadline or a broken body; `open`: still streaming. */
  answer?: 'response' | 'network' | 'lost' | 'too_large' | 'malformed' | 'open'
  status?: number
  /** The JSON-RPC error code of the answer to this request's id, or of a null-id error (never its message or data). */
  rpcCode?: number
  insufficientScope?: boolean
  /** A 403 `insufficient_scope`'s `scope` (RFC 6750 section 3), as scope tokens only (`scopeTokens`). */
  challengedScopes?: string[]
  retryAfterMs?: number
  /**
   * The operation's whole budget ran out here: refused before it left, or its answer cut short. Which half ran
   * out: `bytes` (a script's read is then too large for what it had left) or `time`.
   */
  overBudget?: 'bytes' | 'time'
  /** Answer bytes read for this request (a script's reads are charged these, before any shaping). */
  bytes?: number
  /** The answer carried a JSON-RPC result or error for this request's own id (the server read and answered the request). */
  answered?: true
  /** For a sent request: when it started, in ms since the operation's first request, and how long until its answer settled. */
  atMs?: number
  ms?: number
}

export type McpFetchOptions = {
  endpoint: string
  credential: McpCredential | null
  /** The JSON-RPC methods a POST may carry for this operation. */
  allow: ReadonlySet<string>
  /** At most this many `tools/call` POSTs may leave for this operation. */
  maxCalls: number
  timeoutMs?: number
  /** A handshake (`server/discover` or `initialize`) deadline when narrower than `timeoutMs` (so `tools/list` keeps `timeoutMs`). */
  handshakeTimeoutMs?: number
  /** A `tools/call` request's own deadline (a tool's call, 60 s); every other request keeps `timeoutMs`. */
  callTimeoutMs?: number
  maxBytes?: number
  /** Every request is appended here, in order. */
  record: WireEvent[]
  /** Called when an event stream ends or breaks without its answer (the SDK would otherwise wait for its own timeout). */
  onLost?: () => void
  /**
   * A cap on the whole operation, over all its requests: answer bytes read and time since its first request. A
   * request that would start past it is refused here; one in flight gets only what is left (deadline and byte cap).
   */
  budget?: { bytes: number; ms: number }
}

export type McpFetch = (url: string | URL, init?: RequestInit) => Promise<Response>

/** The 2026-07-28 error family (basic/index "Error Codes"): any of them means a modern server. */
const MODERN_ERROR_CODES = new Set([-32020, -32021, -32022])
const FIRST_MODERN_VERSION = '2026-07-28'

/** A -32022's `data.supported` that is a list of version strings, none of them 2026-07-28 or later. */
export function legacyOnly(supported: unknown): boolean {
  return Array.isArray(supported) && supported.length > 0 && supported.every(v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && v < FIRST_MODERN_VERSION)
}
/** The statuses a 2025 server answers a request it doesn't know with, which license the legacy fallback after a probe. */
const LEGACY_PROBE_STATUSES = new Set([400, 404, 405, 406, 415, 422])
/** A probe refused for its credential, or by a 2025 server that checks one before it looks at the method: not yet a verdict. */
export const AUTH_PROBE_STATUSES: ReadonlySet<number> = new Set([401, 403])
/**
 * What a server answers a request on a session it no longer holds: 404 (2025-11-25 transports, "Session Management" 4),
 * and 400 or 401 from servers that check the session before anything else. Only with no JSON-RPC answer to the request's
 * own id (`WireEvent.answered`) does one mean the request never ran.
 */
export const SESSION_GONE_STATUSES: ReadonlySet<number> = new Set([400, 401, 404])
/** Answer headers the SDK may read; everything else (Location, Set-Cookie, ...) stays here. */
const PASSED_HEADERS = ['content-type', 'mcp-session-id', 'www-authenticate', 'retry-after']

/** What the adapter throws when it sent nothing, or the answer didn't arrive whole. Carries no upstream text. */
export class McpFetchRefused extends Error {
  override name = 'McpFetchRefused'
}

/** The `fetch` the SDK's transport gets: see the section comment above. One per operation (its record and caps). */
export function mcpFetch(upstream: Upstream, o: McpFetchOptions): McpFetch {
  const timeoutMs = o.timeoutMs ?? MCP_TIMEOUT_MS
  const maxBytes = o.maxBytes ?? MCP_MAX_BYTES
  const endpoint = new URL(o.endpoint)
  if (endpoint.protocol !== 'https:' || endpoint.username !== '' || endpoint.password !== '' || endpoint.hash !== '') {
    throw new TypeError('the MCP endpoint must be an https URL with no credentials or fragment')
  }
  if (o.credential && !validCredential(o.credential)) throw new TypeError('the credential header is not allowed')
  let calls = 0
  let modernSeen = false
  let spentBytes = 0
  let startedAt: number | null = null
  /** Whether the legacy handshake may follow: true before anything was sent, then only after a probe read as legacy. */
  let handshakeOk = true

  return async (url, init) => {
    const method = (init?.method ?? 'GET').toUpperCase()
    let target: URL | null
    try {
      target = new URL(url)
    } catch {
      target = null
    }
    if (!target || target.href !== endpoint.href) {
      o.record.push({ method, rpc: null, id: null, fate: 'blocked' })
      throw new McpFetchRefused('not the endpoint')
    }
    if (method !== 'POST') {
      o.record.push({ method, rpc: null, id: null, fate: 'local', status: 405 })
      return new Response(null, { status: 405, headers: { Allow: 'POST' } })
    }
    const body = typeof init?.body === 'string' ? init.body : null
    const msg = jsonObject(body)
    const rpc = msg && typeof msg.method === 'string' ? msg.method : null
    const id = msg && (typeof msg.id === 'string' || typeof msg.id === 'number') ? msg.id : null
    const event: WireEvent = { method, rpc, id, fate: 'refused' }
    o.record.push(event)
    if (rpc === null || !o.allow.has(rpc) || (rpc === 'initialize' && (modernSeen || !handshakeOk)) || (rpc === 'tools/call' && calls >= o.maxCalls)) {
      // A notification nobody needs to hear is acknowledged here; a request is refused. Neither leaves.
      if (rpc !== null && rpc.startsWith('notifications/') && id === null) {
        event.fate = 'local'
        event.status = 202
        return new Response(null, { status: 202 })
      }
      throw new McpFetchRefused('not sent')
    }
    startedAt ??= Date.now()
    const leftMs = o.budget ? o.budget.ms - (Date.now() - startedAt) : Infinity
    const leftBytes = o.budget ? o.budget.bytes - spentBytes : Infinity
    if (leftMs <= 0 || leftBytes <= 0) {
      event.overBudget = leftBytes <= 0 ? 'bytes' : 'time'
      throw new McpFetchRefused('over the operation budget')
    }
    if (rpc === 'tools/call') calls++
    handshakeOk = false
    const requestMs = rpc === 'tools/call' ? (o.callTimeoutMs ?? timeoutMs)
      : (rpc === 'server/discover' || rpc === 'initialize' || rpc === 'notifications/initialized') ? (o.handshakeTimeoutMs ?? timeoutMs)
      : timeoutMs
    const deadlineMs = Math.min(requestMs, leftMs)
    const capBytes = Math.min(maxBytes, leftBytes)

    const headers = new Headers(init?.headers)
    headers.delete('authorization')
    if (o.credential) headers.set(o.credential.header, o.credential.value)
    const controller = new AbortController()
    let timedOut = false
    /**
     * Ends an open answer stream at the deadline, for a body that ignores the request's abort. A null while no stream
     * is open or once it settled.
     */
    let onDeadline: (() => void) | null = null
    const timer = setTimeout(() => {
      timedOut = true
      if (deadlineMs < requestMs) event.overBudget = 'time'
      controller.abort(new DOMException('upstream deadline', 'TimeoutError'))
      onDeadline?.()
    }, deadlineMs)
    const outer = init?.signal ?? null
    const onOuter = () => controller.abort(outer?.reason)
    if (outer?.aborted) onOuter()
    outer?.addEventListener('abort', onOuter, { once: true })
    const sentAt = Date.now()
    event.atMs = sentAt - startedAt
    const done = () => {
      clearTimeout(timer)
      onDeadline = null
      outer?.removeEventListener('abort', onOuter)
      event.ms ??= Date.now() - sentAt
    }

    event.fate = 'sent'
    let res: Response
    try {
      // Raced against our own abort, so the deadline holds even over an upstream that doesn't watch the signal.
      const aborted = new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(new McpFetchRefused('aborted')), { once: true }))
      res = await Promise.race([upstream(new Request(endpoint.href, { method: 'POST', headers, body, redirect: 'manual', signal: controller.signal })), aborted])
    } catch {
      done()
      event.answer = timedOut ? 'lost' : 'network'
      throw new McpFetchRefused('no answer')
    }
    event.status = res.status
    if (res.status === 403 && /error="?insufficient_scope"?/.test(res.headers.get('WWW-Authenticate') ?? '')) {
      event.insufficientScope = true
      const scopes = scopeTokens(challengeScope(res.headers.get('WWW-Authenticate') ?? ''))
      if (scopes.length > 0) event.challengedScopes = scopes
    }
    if (res.status === 429) event.retryAfterMs = retryAfterMs(res.headers)
    const passed = new Headers()
    for (const h of PASSED_HEADERS) {
      const v = res.headers.get(h)
      if (v !== null) passed.set(h, v)
    }
    const session = passed.get('mcp-session-id')
    // Visible ASCII only (2025-11-25 transports, "Session Management" 1), up to 4 KiB: a signed id (a JWT) fits.
    if (session !== null && !/^[\x21-\x7e]{1,4096}$/.test(session)) passed.delete('mcp-session-id')
    const sessionSent = headers.has('mcp-session-id')
    /**
     * Reads one JSON-RPC message of the answer: an error for this request's id, or with a null id (a server that couldn't
     * read the id still answers this request), records its code. Any -32020, -32021 or -32022 marks the server modern,
     * whatever its id, its `data` or the answer's content type. Returns whether the message answers this request.
     */
    const note = (m: Record<string, unknown>): boolean => {
      const mine = m.id === id && id !== null
      if (mine && ('result' in m || 'error' in m)) event.answered = true
      const error = typeof m.error === 'object' && m.error !== null ? (m.error as { code?: unknown; data?: unknown }) : null
      if (error && typeof error.code === 'number' && (mine || m.id === null || m.id === undefined)) {
        event.rpcCode = error.code
        const supported = typeof error.data === 'object' && error.data !== null ? (error.data as { supported?: unknown }).supported : undefined
        // A -32022 whose list names only 2025 versions says the one version we share is a 2025 one: retrying "with a
        // supported version" (2026-07-28 basic/versioning) is the 2025 handshake, as the SDK's classifier reads it.
        if (MODERN_ERROR_CODES.has(error.code) && !(error.code === -32022 && legacyOnly(supported))) modernSeen = true
        return true
      }
      return mine && ('result' in m || 'error' in m)
    }
    /** Once the answer is known (JSON read whole, or the matching stream event): may the legacy handshake follow? */
    const decide = () => {
      if (modernSeen) return
      if (SESSION_GONE_STATUSES.has(res.status) && sessionSent && event.answered !== true) handshakeOk = true
      // A probe read as "a 2025 server" (2026-07-28 streamable-http "Backward Compatibility"): one of the statuses a
      // 2025 server refuses an unknown request with, or an in-band JSON-RPC error over JSON or an event stream.
      // Never a 408 or 429 (the SDK's classifier reads both as legacy: an outage isn't a verdict). A 401 or 403 licenses
      // it too: the SDK never follows one itself (a typed auth error), but connectors/mcp/sdk.ts runs the handshake once
      // to tell a 2025 server refusing the method it doesn't know from a credential the server refuses.
      if (rpc === 'server/discover') handshakeOk = LEGACY_PROBE_STATUSES.has(res.status) || AUTH_PROBE_STATUSES.has(res.status) || (res.status === 200 && event.rpcCode !== undefined)
    }

    if (res.status >= 300 && res.status < 400) {
      // Never followed: handed back with no Location, so the SDK's same-origin follower has nowhere to go.
      await res.body?.cancel()
      done()
      event.answer = 'response'
      return new Response(null, { status: res.status, headers: passed })
    }
    const type = (res.headers.get('Content-Type') ?? '').split(';')[0]!.trim().toLowerCase()
    if (type === 'text/event-stream' && res.status === 200 && res.body && id !== null) {
      event.answer = 'open'
      const spend = (n: number) => {
        spentBytes += n
        event.bytes = (event.bytes ?? 0) + n
        // Only the byte cap is the budget's doing: a list over its value cap is too large whatever is left.
        if (n > capBytes && capBytes < maxBytes) event.overBudget = 'bytes'
      }
      return new Response(matchedStream(res.body, id, capBytes, event, done, note, decide, o.onLost, spend, rpc === 'tools/list' ? MCP_LIST_MAX_VALUES : undefined, fire => { onDeadline = fire }), { status: 200, headers: passed })
    }
    const read = await readCapped(res, capBytes)
    done()
    // Every byte read is spent and charged, whether or not the answer came whole (a lost, oversize or malformed
    // attempt still counts against the operation, so a retry can't read past its budget).
    spentBytes += read.bytes
    event.bytes = read.bytes
    if (read.kind !== 'ok') {
      event.answer = read.kind === 'failed' ? 'lost' : read.kind === 'too_large' ? 'too_large' : 'malformed'
      if (read.kind === 'too_large' && capBytes < maxBytes) event.overBudget = 'bytes'
      throw new McpFetchRefused('no whole answer')
    }
    if (rpc === 'tools/list' && jsonValuesOver(read.text, MCP_LIST_MAX_VALUES)) {
      event.answer = 'too_large'
      throw new McpFetchRefused('no whole answer')
    }
    event.answer = 'response'
    // Whatever the content type says: a JSON body, or the events of a stream that wasn't a 200. A list page bigger than
    // any other answer may be (MCP_MAX_BYTES) is the list itself, never an error to read here: it isn't parsed twice
    // (here and by the SDK), which would hold a few times its size more at once. Every smaller answer is read as before.
    const bigList = rpc === 'tools/list' && read.bytes > MCP_MAX_BYTES
    const messages = bigList ? [] : type === 'text/event-stream' ? sseMessages(read.text) : [jsonObject(read.text)]
    let answered = false
    for (const m of messages) if (m && note(m)) answered = true
    decide()
    // An in-band error the SDK can't match to its request (a null id): end its wait now, not at its own timeout.
    if (answered && res.status === 200 && event.rpcCode !== undefined && !messages.some(m => m?.id === id)) o.onLost?.()
    return new Response(read.text.length > 0 ? read.text : null, { status: res.status, headers: passed })
  }
}

/** The JSON object each `data:` of a whole event-stream text holds (null for one that isn't an object). */
function sseMessages(text: string): (Record<string, unknown> | null)[] {
  return text
    .split(/\r?\n\r?\n/)
    .map(block => block.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n'))
    .filter(data => data.length > 0)
    .map(data => jsonObject(data))
}

/**
 * An event stream passed on event by event, closed right after the event that answers `id` (the upstream stream is
 * cancelled then). The deadline (`done` clears it) and the byte cap hold over the whole read. Only whole events pass.
 */
function matchedStream(
  upstream: ReadableStream<Uint8Array>,
  id: string | number,
  maxBytes: number,
  event: WireEvent,
  done: () => void,
  note: (m: Record<string, unknown>) => boolean,
  decide: () => void,
  onLost: (() => void) | undefined,
  spend: (bytes: number) => void,
  maxValues: number | undefined,
  setDeadline: (fire: () => void) => void,
): ReadableStream<Uint8Array> {
  const reader = upstream.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })
  const encoder = new TextEncoder()
  const events = eventSplitter()
  let total = 0
  let finished = false
  const finish = async (c: ReadableStreamDefaultController<Uint8Array>, answer: NonNullable<WireEvent['answer']>, failed: boolean) => {
    if (finished) return
    finished = true
    event.answer = answer
    done()
    spend(total)
    if (failed) c.error(new McpFetchRefused('no whole answer'))
    else c.close()
    if (answer !== 'response') onLost?.()
    // The upstream stream may already be broken (a lost answer): cancelling it then has nothing left to do.
    await reader.cancel().catch(() => undefined)
  }
  return new ReadableStream<Uint8Array>({
    start(c) {
      // The deadline ends the stream itself: an upstream body that ignores abort never resolves a pending read.
      setDeadline(() => {
        if (finished) return
        void finish(c, 'lost', true)
      })
    },
    async pull(c) {
      for (;;) {
        let chunk: ReadableStreamReadResult<Uint8Array>
        try {
          chunk = await reader.read()
        } catch {
          return finish(c, 'lost', true)
        }
        // The deadline may have ended the stream while this read was settling: nothing of it is recorded or passed on.
        if (finished) return
        // Ended without the answer: the SDK sees the stream end (its reconnection is off, and a GET is answered here).
        if (chunk.done) return finish(c, 'lost', false)
        total += chunk.value.byteLength
        if (total > maxBytes) return finish(c, 'too_large', true)
        let blocks: string[]
        try {
          blocks = events.push(decoder.decode(chunk.value, { stream: true }))
        } catch {
          return finish(c, 'malformed', true)
        }
        let out = ''
        let answered = false
        let unmatched = false
        for (const block of blocks) {
          out += `${block}\n\n`
          const data = block.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n')
          if (maxValues !== undefined && data.length > 0 && jsonValuesOver(data, maxValues)) return finish(c, 'too_large', true)
          const m = data.length > 0 ? jsonObject(data) : null
          if (m && note(m)) {
            answered = true
            unmatched = m.id !== id
            break
          }
        }
        if (answered) {
          // Decided before the SDK reads the answer, so its next request (a 2025 handshake or not) meets the verdict.
          decide()
          if (out.length > 0) c.enqueue(encoder.encode(out))
          await finish(c, 'response', false)
          // A null-id error the SDK can't match: end its wait now.
          if (unmatched) onLost?.()
          return
        }
        if (out.length > 0) c.enqueue(encoder.encode(out))
        if (out.length > 0) return
      }
    },
    async cancel() {
      if (finished) return
      finished = true
      event.answer = 'lost'
      done()
      // What was read before the reader went away is spent too.
      spend(total)
      await reader.cancel()
    },
  })
}
