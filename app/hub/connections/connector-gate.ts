// A built connector's rules: plain logic, so the Node project tests it. connector.ts runs the code
// in a Dynamic Worker and holds the capability; everything that decides what may leave is here.
//
// The shape: the connector's code runs in a Dynamic Worker the hub loads
// with `globalOutbound: null` and `env: {}`, so its own `fetch()`, `connect()` and `WebSocket` throw. Its one way out is
// a capability (connector.ts `Outbound`) the hub creates per call, for one connector, one connection's key and one mode.
// The caller is known by that capability, never by an id it passes.
//
// What a request through the capability must be (`requestPlan`), each a refusal, nothing stripped silently:
// - only `method`, `headers` and `body` in its options (a `connection` or any other key is refused: it names nothing);
// - https, no user part, no fragment, the default port, a host the connector's own reviewed config lists (exact, lower
//   case), and an address that passes the static address check (destinations.ts); the DNS half runs in connector.ts;
// - during a `read` (and a connection check) only `GET` and `HEAD`; a `write` adds `POST`, `PUT`, `PATCH`, `DELETE`;
// - only the headers its own config allows: `accept` and `content-type`, plus the plain names the entry declares in
//   `headers` (an allowlist per connector, never a denylist: a header nobody thought of, `X-Original-Method` say, is
//   refused). A declared name can't be a credential, cookie, proxy, forwarding, host or transport header, a method or
//   route override (`X-HTTP-Method-Override` and kin, `X-Original-URL`, `X-Rewrite-URL`: a `read`'s GET can't be turned
//   into a write by a server that honours one), or `Range` or `If-Range` (an echoed key can't be fetched in slices the
//   echo check can't see), and never the key's own header: the hub attaches the key itself, after these checks. KNOWN
//   LIMIT: a server that reads the method from the URL (`?_method=POST`) can't be stopped here; the read-only rule holds
//   only against servers that don't;
// - header values are printable ASCII (and tab) only;
// - a body only on a method that takes one, at most MAX_REQUEST_BODY_BYTES.
// What comes back to the connector: the status, three plain headers and the body as text, refused whole when the key
// shows in any of it (a server that echoes the request). A redirect is never followed (its Location isn't passed).
//
// Docs read 2026-11-29: https://developers.cloudflare.com/dynamic-workers/usage/egress-control/ (2026-10-12: "Any
// `fetch()` or `connect()` call from the dynamic Worker throws an exception") and
// https://developers.cloudflare.com/dynamic-workers/api-reference/ (2026-10-12: the same content for the same id).
import { z } from 'zod'
import type { McpToolResult } from '../registry/registry'
import { CONNECTION_CAPS } from '../index/contract'
import { ConnectionKeyPlaceSchema, NEVER_SENT_HEADERS, ServerToolNameSchema, TOOL_TEXT_MAX, TRANSPORT_HEADERS, neverSentHeader } from '../index/schemas'
import { addressVerdict } from '../../server/egress/ip'
import { hostOf, staticRefusal } from './destinations'
import { sha256Hex } from './hash'

/** Bumped whenever WRAPPER or the loader id's make-up changes, so a loader id never names two different codes. */
export const CONNECTOR_WRAPPER_VERSION = 2
/** The hub's own compatibility date (wrangler.hub.jsonc), as code mode's (codemode/caps.ts). */
export const CONNECTOR_COMPATIBILITY_DATE = '2026-11-11'

/** One call: its wall clock, the capability's requests, each request's bounds, what may cross back. Built connectors keep their own 20 s fetch and 30 s call deadline, not the 60 s a connection's read gets. */
export const CONNECTOR_LIMITS = {
  deadlineMs: 30_000,
  fetchTimeoutMs: 20_000,
  maxFetches: 20,
  maxRequestBodyBytes: 256 * 1024,
  maxResponseBytes: 1024 * 1024,
  maxReadBytes: 4 * 1024 * 1024,
  maxReturnBytes: 1024 * 1024,
  maxHeaders: 20,
} as const
/** The Dynamic Worker's own limits (as code mode's). */
export const CONNECTOR_WORKER_LIMITS = { cpuMs: 1_000, subRequests: 25 } as const

/**
 * A connector compiled into the hub: its code and the config reviewed in its PR. `hosts`: the
 * only hosts its capability reaches (and so the only ones that get the key). `key`: where the key goes. `headers`: the
 * request headers it may set besides `accept` and `content-type` (lower case, none by default). `source`: one ES module
 * exporting `listTools()`, `callTool(name, args, out)` and `check(out)`; every outbound goes through `out.fetch`.
 */
export type BuiltConnector = { id: string; hosts: readonly string[]; key: { header: string; prefix: string }; headers?: readonly string[]; source: string }

const HOST = z.string().min(1).max(253).refine(h => h === h.toLowerCase() && addressVerdict(h) === null && staticRefusal(`https://${h}/`) === null && hostOf(new URL(`https://${h}/`)) === h, 'a public DNS name (not an address), lower case')
const DECLARED_HEADER = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).refine(h => declaredHeaderRefused(h) === null, 'a plain header: no credential, forwarding, transport or override name')
export const BuiltConnectorSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  hosts: z.array(HOST).min(1).max(10).refine(h => new Set(h).size === h.length, 'each host once'),
  key: ConnectionKeyPlaceSchema,
  headers: z.array(DECLARED_HEADER).max(8).refine(h => new Set(h).size === h.length, 'each header once').optional(),
  source: z.string().min(1).max(512 * 1024),
}).refine(c => !(c.headers ?? []).includes(c.key.header.toLowerCase()), 'the key\'s header is the hub\'s alone')

/** What one call's capability may do: `read` for a read and a connection check, `write` for a write. */
export type ConnectorGrant = { mode: 'read' | 'write' }

export type EgressRefusal =
  | 'closed' | 'too_many' | 'bad_init' | 'not_https' | 'host_not_listed' | 'address' | 'method' | 'header' | 'body_too_large'
  | 'dns' | 'stopped' | 'aborted' | 'upstream_failed' | 'too_large' | 'key_echoed'

const READ_METHODS = ['GET', 'HEAD']
const WRITE_METHODS = [...READ_METHODS, 'POST', 'PUT', 'PATCH', 'DELETE']
export const methodAllowed = (mode: ConnectorGrant['mode'], method: string): boolean => (mode === 'read' ? READ_METHODS : WRITE_METHODS).includes(method)

/** The connector may always set these two; every other header it sets is one its own entry declares. */
const CONNECTOR_ALWAYS_OK = ['accept', 'content-type']
const CREDENTIAL_HEADERS = ['authorization', 'proxy-authorization', 'cookie', 'set-cookie']
/** Headers that change what a request does (its method or route) or slice its answer: never declarable, in any mode. */
export const OVERRIDE_HEADERS: readonly string[] = [
  'x-http-method-override', 'x-http-method', 'x-method-override', 'x-original-method', 'x-original-url', 'x-original-host', 'x-rewrite-url', 'range', 'if-range',
  // Who or what a request claims to come through or from (a proxy hop, a client address a server may trust): never the connector's to say.
  'via', 'true-client-ip', 'x-client-ip',
]

/** Why a name can never be declared in a connector's `headers` (null: it may be). Lower case in. */
export function declaredHeaderRefused(n: string): string | null {
  if (!/^[!#$%&'*+.^_`|~0-9a-z-]{1,64}$/.test(n)) return 'shape'
  if (CREDENTIAL_HEADERS.includes(n) || OVERRIDE_HEADERS.includes(n) || neverSentHeader(n) || NEVER_SENT_HEADERS.includes(n) || TRANSPORT_HEADERS.includes(n)) return 'reserved'
  if (n.startsWith('cf-') || n.startsWith('mcp-') || n.startsWith('sec-')) return 'reserved'
  return null
}

/** A header the connector may not set: anything but `accept`, `content-type` and what its entry declares; never the key's own. */
export function connectorHeaderRefused(name: string, c: Pick<BuiltConnector, 'key' | 'headers'>): boolean {
  const n = name.toLowerCase()
  if (n === c.key.header.toLowerCase()) return true
  if (CONNECTOR_ALWAYS_OK.includes(n)) return false
  return !(c.headers ?? []).includes(n) || declaredHeaderRefused(n) !== null
}

export type RequestPlan = { url: string; host: string; method: string; headers: [string, string][]; body: string | null }

const plainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype

/** The static half of one capability request: a plan to send, or the refusal. The DNS half and the send are connector.ts's. */
export function requestPlan(connector: Pick<BuiltConnector, 'hosts' | 'key' | 'headers'>, grant: ConnectorGrant, rawUrl: unknown, rawInit: unknown): { ok: true; plan: RequestPlan } | { ok: false; refusal: EgressRefusal } {
  if (typeof rawUrl !== 'string' || rawUrl.length > 4096) return { ok: false, refusal: 'bad_init' }
  if (rawInit !== undefined && !plainObject(rawInit)) return { ok: false, refusal: 'bad_init' }
  const init = rawInit ?? {}
  if (Object.keys(init).some(k => k !== 'method' && k !== 'headers' && k !== 'body')) return { ok: false, refusal: 'bad_init' }
  const method = init.method === undefined ? 'GET' : typeof init.method === 'string' ? init.method.toUpperCase() : null
  if (method === null) return { ok: false, refusal: 'bad_init' }
  if (init.headers !== undefined && !plainObject(init.headers)) return { ok: false, refusal: 'bad_init' }
  if (init.body !== undefined && typeof init.body !== 'string') return { ok: false, refusal: 'bad_init' }

  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return { ok: false, refusal: 'not_https' }
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.hash !== '' || url.port !== '') return { ok: false, refusal: 'not_https' }
  const host = hostOf(url)
  if (!connector.hosts.includes(host)) return { ok: false, refusal: 'host_not_listed' }
  if (staticRefusal(url.href) !== null) return { ok: false, refusal: 'address' }
  if (!methodAllowed(grant.mode, method)) return { ok: false, refusal: 'method' }

  const entries = Object.entries(init.headers ?? {})
  if (entries.length > CONNECTOR_LIMITS.maxHeaders) return { ok: false, refusal: 'header' }
  const headers: [string, string][] = []
  for (const [name, value] of entries) {
    if (typeof value !== 'string' || !/^[\t\x20-\x7e]*$/.test(value) || value.length > 8192 || connectorHeaderRefused(name, connector)) return { ok: false, refusal: 'header' }
    headers.push([name.toLowerCase(), value])
  }
  const body = init.body ?? null
  if (body !== null && (method === 'GET' || method === 'HEAD')) return { ok: false, refusal: 'bad_init' }
  if (body !== null && new TextEncoder().encode(body).byteLength > CONNECTOR_LIMITS.maxRequestBodyBytes) return { ok: false, refusal: 'body_too_large' }
  // The host as it was checked: a trailing dot dropped (`hostOf`), so the request goes to exactly the listed name.
  url.hostname = host
  return { ok: true, plan: { url: url.href, host, method, headers, body } }
}

/** A key a capability may attach: printable ASCII with no space, 1 to 4096 characters. */
export const validKey = (key: unknown): key is string => typeof key === 'string' && /^[\x21-\x7e]{1,4096}$/.test(key)

/** One form a key could take in an echo; `ci`: compared without case (percent-encoding's hex digits). */
export type KeyForm = { text: string; ci: boolean }
/** Shorter base64 slices than this aren't checked (too likely to match by chance; the raw form still is). */
export const MIN_SLICE = 8

function base64Of(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/=+$/, '')
}

/**
 * The base64 characters that encode `s` whatever bytes come before and after it: `s` behind 0, 1 or 2 bytes of padding
 * (the three alignments), each cut to the characters that depend on `s` alone. So padded, unpadded and embedded base64
 * of the key all contain one of the three.
 */
function base64Slices(s: string): string[] {
  const bytes = new TextEncoder().encode(s)
  const out: string[] = []
  for (const k of [0, 1, 2]) {
    const padded = new Uint8Array(k + bytes.length)
    padded.set(bytes, k)
    const enc = base64Of(padded)
    const start = k === 0 ? 0 : k === 1 ? 2 : 3
    const slice = enc.slice(start, Math.floor(padded.length / 3) * 4)
    if (slice.length >= MIN_SLICE) out.push(slice)
  }
  return out
}

/**
 * The forms a key could take in an echo, for the key and for `prefix + key`: as is; JSON-escaped (also with `\/` for each
 * slash); percent-encoded (hex in any case); base64 and base64url at every alignment, padded or not.
 *
 * KNOWN LIMIT (an echo in a form not listed here goes through): a body of NDJSON or server-sent events is searched as a
 * whole, so a `\uXXXX` escape inside one line is not undone; JSON inside a JSON string (nested, so double-escaped); hex;
 * UTF-16; HTML entities; a key split across two answers. The hub's other guards hold regardless: the key never enters
 * the connector, its answer is checked in canonical JSON, and a key shorter than MIN_CONNECTOR_KEY isn't taken.
 */
export function keyForms(key: string, prefix: string): KeyForm[] {
  const forms = new Map<string, KeyForm>()
  const add = (text: string, ci: boolean) => {
    if (text.length > 0) forms.set(`${ci ? 'i' : 's'}:${ci ? text.toLowerCase() : text}`, { text: ci ? text.toLowerCase() : text, ci })
  }
  for (const s of [key, prefix + key]) {
    add(s, false)
    const escaped = JSON.stringify(s).slice(1, -1)
    add(escaped, false)
    // `\/`: the JSON some servers write (PHP, Ruby's older encoders) for every slash, which a plain JSON.stringify never yields.
    add(escaped.replace(/\//g, '\\/'), false)
    add(encodeURIComponent(s), true)
    for (const b of base64Slices(s)) {
      add(b, false)
      add(b.replace(/\//g, '\\/'), false)
      add(b.replace(/\+/g, '-').replace(/\//g, '_'), false)
    }
  }
  return [...forms.values()]
}

/** Whether any of `views` holds a key form; the caller passes the raw text and its canonical JSON when it has both. */
export function containsKeyIn(views: readonly string[], forms: readonly KeyForm[]): boolean {
  return views.some(v => {
    const lower = v.toLowerCase()
    return forms.some(f => (f.ci ? lower.includes(f.text) : v.includes(f.text)))
  })
}

/** Whether `text` holds any form; also its canonical JSON when it parses (so `\uXXXX` escapes can't hide one). */
export function containsKey(text: string, forms: readonly KeyForm[]): boolean {
  const views = [text]
  try {
    views.push(JSON.stringify(JSON.parse(text)))
  } catch {
    // Not JSON: the text alone.
  }
  return containsKeyIn(views, forms)
}

/** The only response headers a connector sees. */
export const RESPONSE_HEADERS = ['content-type', 'retry-after', 'link'] as const

/** What `out.fetch` answers. A refusal names its reason only (nothing from the request or an upstream). */
export type OutboundAnswer = { ok: true; status: number; headers: Record<string, string>; body: string } | { ok: false; refused: EgressRefusal }

// ---------- the Dynamic Worker's code ----------

/**
 * The fixed main module. It imports the connector's module, and every method returns a JSON string of at most
 * maxReturnBytes (the hub checks again): no RPC stub, function or object graph crosses back. The tool's arguments cross
 * in as a JSON string. Workers forbid code generation from strings, so the connector is module source, never evaluated.
 */
export const CONNECTOR_WRAPPER = `import { WorkerEntrypoint } from 'cloudflare:workers'
import * as connector from './connector.js'

const back = v => {
  const s = JSON.stringify(v === undefined ? null : v)
  if (typeof s !== 'string' || s.length > ${CONNECTOR_LIMITS.maxReturnBytes}) throw new Error('connector must return a JSON value of at most ${CONNECTOR_LIMITS.maxReturnBytes} bytes')
  return s
}

export class Connector extends WorkerEntrypoint {
  async listTools() {
    return back(await connector.listTools())
  }
  async callTool(name, args, out) {
    return back(await connector.callTool(String(name), JSON.parse(String(args)), out))
  }
  async check(out) {
    return back(await connector.check(out))
  }
}

export default {
  fetch() {
    return new Response(null, { status: 404 })
  },
}
`

/**
 * The loader id: the connector's id and a hash of the wrapper version, its source, the connection and its generation.
 * One warm isolate serves one id, so a connection's calls never share an isolate (and its module
 * state) with another connection's, or with the same connection's earlier generation. Never per call: a call's own values
 * cross as arguments. The account and generation are hashed, not spelled, so no id carries a connection's name.
 */
export const connectorWorkerId = async (c: Pick<BuiltConnector, 'id' | 'source'>, accountId: string, generation: number): Promise<string> =>
  `cn2-${c.id}-${await sha256Hex(`${CONNECTOR_WRAPPER_VERSION}\n${c.id}\n${accountId}\n${generation}\n${c.source}`)}`

/** Exactly the same code for the same connector, whichever connection loads it: no network, nothing in env, no per-call value. */
export const connectorWorkerCode = (c: Pick<BuiltConnector, 'source'>): WorkerLoaderWorkerCode => ({
  compatibilityDate: CONNECTOR_COMPATIBILITY_DATE,
  mainModule: 'main.js',
  modules: { 'main.js': CONNECTOR_WRAPPER, 'connector.js': c.source },
  // fetch(), connect() and WebSocket throw (Dynamic Workers egress control). Never a gateway: see the module header.
  globalOutbound: null,
  env: {},
})

// ---------- what comes back ----------

/** A connector's tool: its name, what it says, its input schema and its mark (the floor for a confirm). */
export type ConnectorTool = { name: string; description: string; inputSchema: Record<string, unknown>; mark: 'read' | 'write' }

const ConnectorToolSchema = z.strictObject({
  name: ServerToolNameSchema,
  description: z.string().max(TOOL_TEXT_MAX.description),
  inputSchema: z.record(z.string(), z.unknown()),
  mark: z.enum(['read', 'write']),
})
const ToolListSchema = z.array(ConnectorToolSchema).max(CONNECTION_CAPS.snapshotTools).refine(t => new Set(t.map(x => x.name)).size === t.length, 'each tool once')

/** Whether `text` is at most maxReturnBytes in UTF-16 units and UTF-8 bytes: what may cross back from the sandbox. */
export function returnWithinLimit(text: string): boolean {
  return text.length <= CONNECTOR_LIMITS.maxReturnBytes && new TextEncoder().encode(text).byteLength <= CONNECTOR_LIMITS.maxReturnBytes
}

/** The sandbox's return: a string of at most maxReturnBytes (UTF-8), parsed here. */
export function readConnectorReturn(v: unknown): { ok: true; text: string; value: unknown } | { ok: false } {
  if (typeof v !== 'string' || !returnWithinLimit(v)) return { ok: false }
  try {
    return { ok: true, text: v, value: JSON.parse(v) as unknown }
  } catch {
    return { ok: false }
  }
}

export function readToolList(value: unknown): ConnectorTool[] | null {
  const parsed = ToolListSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

/** A tool's result as the hub's other tools carry it: the connector's JSON as one text part. */
export const toolResultOf = (text: string): McpToolResult => ({ content: [{ type: 'text', text }] })
