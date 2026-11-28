// A built connector's rules (Stage 1 M4-P1, N50): plain logic, so the Node project tests it. connector.ts runs the code
// in a Dynamic Worker and holds the capability; everything that decides what may leave is here.
//
// The shape M4-P0 chose (verify note of 2026-11-28, shape 1): the connector's code runs in a Dynamic Worker the hub loads
// with `globalOutbound: null` and `env: {}`, so its own `fetch()`, `connect()` and `WebSocket` throw. Its one way out is
// a capability (connector.ts `Outbound`) the hub creates per call, bound to one connector, one connection and
// generation, one tool and one mode. The caller is known by that capability, never by an id it passes.
//
// What a request through the capability must be (`requestPlan`), each a refusal, nothing stripped silently:
// - only `method`, `headers` and `body` in its options (a `connection` or any other key is refused: it names nothing);
// - https, no user part, no fragment, the default port, a host the connector's own reviewed config lists (exact, lower
//   case), and an address that passes the static address check (destinations.ts); the DNS half runs in connector.ts;
// - during a `read` (and a connection check) only `GET` and `HEAD`; a `write` adds `POST`, `PUT`, `PATCH`, `DELETE`;
// - no credential, cookie, proxy, forwarding, host or transport header from the connector, and not the key's header:
//   the hub attaches the key itself, after these checks;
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
import { ConnectionKeyPlaceSchema, NEVER_SENT_HEADERS, ServerToolNameSchema, TRANSPORT_HEADERS } from '../index/schemas'
import { neverSentHeader } from './headers'
import { hostOf, staticRefusal } from './destinations'

/** Bumped whenever WRAPPER changes, so a loader id never names two different codes. */
export const CONNECTOR_WRAPPER_VERSION = 1
/** The hub's own compatibility date (wrangler.hub.jsonc), as code mode's (codemode/caps.ts). */
export const CONNECTOR_COMPATIBILITY_DATE = '2026-11-11'

/** One call: its wall clock, the capability's requests, each request's bounds, what may cross back. */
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
 * A connector compiled into the hub (N50): its code and the config the Inhouse team reviewed in its PR. `hosts`: the
 * only hosts its capability reaches (and so the only ones that get the key). `key`: where the key goes. `source`: one ES
 * module exporting `listTools()`, `callTool(name, args, out)` and `check(out)`; every outbound goes through `out.fetch`.
 */
export type BuiltConnector = { id: string; hosts: readonly string[]; key: { header: string; prefix: string }; source: string }

const HOST = z.string().min(1).max(253).refine(h => h === h.toLowerCase() && staticRefusal(`https://${h}/`) === null && hostOf(new URL(`https://${h}/`)) === h, 'a public DNS name, lower case')
export const BuiltConnectorSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  hosts: z.array(HOST).min(1).max(10).refine(h => new Set(h).size === h.length, 'each host once'),
  key: ConnectionKeyPlaceSchema,
  source: z.string().min(1).max(512 * 1024),
})

/** What one call's capability is bound to. `mode`: `read` for a read and a connection check, `write` for a write. */
export type ConnectorGrant = { accountId: string; generation: number; tool: string | null; mode: 'read' | 'write' }

export type EgressRefusal =
  | 'closed' | 'too_many' | 'bad_init' | 'not_https' | 'host_not_listed' | 'address' | 'method' | 'header' | 'body_too_large'
  | 'dns' | 'stopped' | 'aborted' | 'upstream_failed' | 'too_large' | 'key_echoed'

const READ_METHODS = ['GET', 'HEAD']
const WRITE_METHODS = [...READ_METHODS, 'POST', 'PUT', 'PATCH', 'DELETE']
export const methodAllowed = (mode: ConnectorGrant['mode'], method: string): boolean => (mode === 'read' ? READ_METHODS : WRITE_METHODS).includes(method)

/** The connector may set these two transport headers; every other one, and every credential header, is the hub's. */
const CONNECTOR_TRANSPORT_OK = ['accept', 'content-type']
const CREDENTIAL_HEADERS = ['authorization', 'proxy-authorization', 'cookie', 'set-cookie']

/** A header the connector may not set, given the key's own header. */
export function connectorHeaderRefused(name: string, keyHeader: string): boolean {
  const n = name.toLowerCase()
  if (!/^[!#$%&'*+.^_`|~0-9a-z-]{1,64}$/.test(n)) return true
  if (n === keyHeader.toLowerCase() || CREDENTIAL_HEADERS.includes(n) || neverSentHeader(n) || NEVER_SENT_HEADERS.includes(n)) return true
  if (n.startsWith('cf-') || n.startsWith('mcp-')) return true
  return TRANSPORT_HEADERS.includes(n) && !CONNECTOR_TRANSPORT_OK.includes(n)
}

export type RequestPlan = { url: string; host: string; method: string; headers: [string, string][]; body: string | null }

const plainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype

/** The static half of one capability request: a plan to send, or the refusal. The DNS half and the send are connector.ts's. */
export function requestPlan(connector: Pick<BuiltConnector, 'hosts' | 'key'>, grant: Pick<ConnectorGrant, 'mode'>, rawUrl: unknown, rawInit: unknown): { ok: true; plan: RequestPlan } | { ok: false; refusal: EgressRefusal } {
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
    if (typeof value !== 'string' || /[\r\n\0]/.test(value) || value.length > 8192 || connectorHeaderRefused(name, connector.key.header)) return { ok: false, refusal: 'header' }
    headers.push([name.toLowerCase(), value])
  }
  const body = init.body ?? null
  if (body !== null && (method === 'GET' || method === 'HEAD')) return { ok: false, refusal: 'bad_init' }
  if (body !== null && new TextEncoder().encode(body).byteLength > CONNECTOR_LIMITS.maxRequestBodyBytes) return { ok: false, refusal: 'body_too_large' }
  return { ok: true, plan: { url: url.href, host, method, headers, body } }
}

/** The forms a key could take in an echo: as is, URL-encoded, base64 (alone, and as `prefix + key`). */
export function keyForms(key: string, prefix: string): string[] {
  const b64 = (s: string) => {
    let bin = ''
    for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b)
    return btoa(bin)
  }
  return [...new Set([key, encodeURIComponent(key), b64(key), b64(prefix + key)])].filter(f => f.length > 0)
}

export const containsKey = (text: string, forms: readonly string[]): boolean => forms.some(f => text.includes(f))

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

async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...digest].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** The loader id: the connector's id and a hash of the wrapper version and its source. Never per call. */
export const connectorWorkerId = async (c: Pick<BuiltConnector, 'id' | 'source'>): Promise<string> =>
  `cn1-${c.id}-${await sha256Hex(`${CONNECTOR_WRAPPER_VERSION}\n${c.id}\n${c.source}`)}`

/** Exactly the same code for the same connector: no network, nothing in env, no per-call value. */
export const connectorWorkerCode = (c: Pick<BuiltConnector, 'source'>): WorkerLoaderWorkerCode => ({
  compatibilityDate: CONNECTOR_COMPATIBILITY_DATE,
  mainModule: 'main.js',
  modules: { 'main.js': CONNECTOR_WRAPPER, 'connector.js': c.source },
  // fetch(), connect() and WebSocket throw (Dynamic Workers egress control). Never a gateway: see the module header.
  globalOutbound: null,
  env: {},
})

// ---------- what comes back ----------

/** A connector's tool: its name, what it says, its input schema and its mark (N50: the floor for a confirm). */
export type ConnectorTool = { name: string; description: string; inputSchema: Record<string, unknown>; mark: 'read' | 'write' }

const ConnectorToolSchema = z.strictObject({
  name: ServerToolNameSchema,
  description: z.string().max(1024),
  inputSchema: z.record(z.string(), z.unknown()),
  mark: z.enum(['read', 'write']),
})
const ToolListSchema = z.array(ConnectorToolSchema).max(CONNECTION_CAPS.snapshotTools).refine(t => new Set(t.map(x => x.name)).size === t.length, 'each tool once')

/** The sandbox's return: a string of at most maxReturnBytes (UTF-8), parsed here. */
export function readConnectorReturn(v: unknown): { ok: true; text: string; value: unknown } | { ok: false } {
  if (typeof v !== 'string') return { ok: false }
  if (v.length > CONNECTOR_LIMITS.maxReturnBytes || new TextEncoder().encode(v).byteLength > CONNECTOR_LIMITS.maxReturnBytes) return { ok: false }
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
