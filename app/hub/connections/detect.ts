// Detect: asks an address with no credential and says
// which of six things it is, with the addresses it found, by purpose, for an Admin to confirm at prepare.
//
//   open              server/discover (or initialize) answers and tools/list answers with no credential, and the
//                     server publishes no resource metadata naming a login server (one that does is a sign-in)
//   signin            a 401 with a Bearer challenge; the resource and login-server metadata read cleanly; the login
//                     server takes our ID page or offers registration
//   signin_needs_app  the same, but neither is offered
//   key               anonymous use is refused and there's no usable sign-in metadata
//   blocked           a web page, a challenge page or a redirect detect doesn't follow answered, not the tool
//   not_mcp           no MCP answer at the address
//
// Hard limits, each with a test: at most 4 POSTs to the pasted address (modern: discover, list; 2025: discover, initialize,
// list; one more when the first answer moves it) and 6 metadata GETs; each request has a deadline and a byte cap (an
// answer as big as a call's), and the whole run has a deadline. Every hop goes through `deps.send`, the sender with no
// binding (send.ts): no credential, a public https address (a name is resolved over DNS first), `redirect: 'manual'`.
// One 307 or 308 on the first POST to an address on the same origin is followed, once, and that address is the one
// detect answers for the Admin to confirm (calls never follow one: the confirmed address is exact). Any other 3xx is an
// answer and is never followed. Metadata addresses a server names are hops like any other, so one that names a private
// address is refused and never sent.
//
// A 401 is asked further whatever its challenge says, unless the challenge names another scheme (an `ApiKey` header):
// the two well-known resource-metadata addresses, and with none there (a 2025-03-26 server), the login server's metadata
// at the endpoint's origin (the MCP SDK's fallback). The resource metadata's `resource` names the endpoint or a
// same-origin path prefix of it (destinations.ts `resourceCovers`, the SDK's rule).
//
// A catalog server closed to Inhouse (shared/catalog.ts `closed`, at any spelling or other address of it) is refused `not_approved` before any request.
//
// Never: a credential, a registration, a tool call, a DELETE, a request to an address the checks refuse. The answer is an
// outcome, one reason and addresses; nothing a server said (a body, a header, an error text) is carried in it, and a
// refusal is `connect_refused` with one listed reason (reasons.ts).
//
// Docs read on the day (2026-11-29): MCP 2026-07-28 basic/versioning and streamable-http ("server/discover", the headers
// `MCP-Protocol-Version` and `Mcp-Method`, the per-request `_meta`), 2025-11-25 lifecycle (`initialize`), authorization
// (the 401 challenge's `resource_metadata`, RFC 9728 resource metadata, RFC 8414 and OpenID discovery order, the metadata's
// `issuer` equal to the issuer asked for), RFC 9110 on `WWW-Authenticate`.
import type { ConnectionDestinations, ConnectionEra, DetectOutcome, DetectResult, HubResult } from '../index/contract'
import { err, ok } from '../index/errors'
import { log } from '../index/log'
import { HTTPS_ADDRESS, MCP_ADDRESS, METADATA_ADDRESS } from '../index/schemas'
import { closedEntryFor } from '../../shared/catalog'
import { mixedLoginServer } from '../../shared/login-server'
import { challengeScope, jsonValuesOver, MCP_LIST_MAX_BYTES, MCP_LIST_MAX_VALUES, MCP_MAX_BYTES, scopesFrom, scopeTokens, eventSplitter, withOfflineAccess } from '../oauth/http'
import { SDK_CLIENT_INFO } from '../connectors/mcp/sdk'
import { loadManifests, manifestFor, scopesOf } from '../connectors/mcp/manifests/index'
import type { McpManifest } from '../connectors/mcp/manifests/types'
import { hostOf, hrefOf, resourceCovers, secretQuery, staticRefusal } from './destinations'
import type { MethodHookContext } from './hooks'
import type { ConnectReason } from './reasons'
import { reasonOfHop, refuse } from './refusal'
import type { GuardedSend, HopResult } from './send'
import { endpointWithSettings } from './settings'

/** `listBytes`: the `tools/list` answer, which may be as big as a connection's own list reads it (MCP_LIST_MAX_BYTES). */
export type DetectLimits = { posts: number; gets: number; probeBytes: number; listBytes: number; metadataBytes: number; requestMs: number; totalMs: number }
export const DETECT_LIMITS: DetectLimits = { posts: 4, gets: 6, probeBytes: MCP_MAX_BYTES, listBytes: MCP_LIST_MAX_BYTES, metadataBytes: 64 * 1024, requestMs: 10_000, totalMs: 40_000 }

const MODERN_VERSION = '2026-07-28'
const LEGACY_VERSION = '2025-11-25'
const META = {
  protocolVersion: 'io.modelcontextprotocol/protocolVersion',
  clientInfo: 'io.modelcontextprotocol/clientInfo',
  clientCapabilities: 'io.modelcontextprotocol/clientCapabilities',
} as const

/** Internal: a run that ends in one listed reason. Its message is the reason, never anything a server said. */
class Stop extends Error {
  readonly code: ConnectReason
  constructor(code: ConnectReason) {
    super(code)
    this.code = code
  }
}

/** Internal: a bug in this module (a budget past its limit, a hop refused as another class), never a server's doing. */
class Bug extends Error {}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** What a request to the pasted address came back as. */
type Verdict =
  | { v: 'redirected' }
  /** A 307 or 308 (method and body kept) to `location`, as the header spells it. */
  | { v: 'moved'; location: string | null }
  | { v: 'firewall' }
  | { v: 'auth'; status: 401 | 403; challenge: string | null }
  | { v: 'rpc'; message: Obj; session: string | null }
  | { v: 'other' }

/** What a metadata address came back as. Only a 200 JSON object is a document; any other answer is "not here". */
type Doc = { v: 'absent' } | { v: 'doc'; body: Obj } | { v: 'bad' }

function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Stop('timed_out'))
      return
    }
    const onAbort = () => reject(new Stop('timed_out'))
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

const cancel = (res: Response) => res.body?.cancel().catch(() => undefined) ?? Promise.resolve()

/** A body read to at most `cap` bytes; past it, or past the deadline, the run stops. */
async function readText(res: Response, cap: number, signal: AbortSignal): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let total = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await abortable(reader.read(), signal)
      if (done) break
      total += value.byteLength
      if (total > cap) throw new Stop('answer_too_large')
      text += decoder.decode(value, { stream: true })
    }
    return text + decoder.decode()
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

/** A server-sent event stream read event by event, stopped at the message that answers `id` (a stream may stay open). */
async function readStream(res: Response, id: number, cap: number, signal: AbortSignal, maxValues?: number): Promise<Obj | null> {
  if (!res.body) return null
  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let total = 0
  const events = eventSplitter()
  try {
    for (;;) {
      const { done, value } = await abortable(reader.read(), signal)
      if (done) return null
      total += value.byteLength
      if (total > cap) throw new Stop('answer_too_large')
      for (const event of events.push(decoder.decode(value, { stream: true }))) {
        const data = event.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n')
        if (maxValues !== undefined && data.length > 0 && jsonValuesOver(data, maxValues)) throw new Stop('answer_too_large')
        const message = parseJson(data)
        if (isObj(message) && message.id === id && ('result' in message || 'error' in message)) return message
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** The 2025-era session id an answer carried, when it is a plain visible token (it goes back in one header only). */
function sessionOf(res: Response): string | null {
  const id = res.headers.get('mcp-session-id')
  return id !== null && /^[\x21-\x7e]{1,256}$/.test(id) ? id : null
}

/** What a POST's answer is: a redirect, a challenge page, a refusal to sign in, a JSON-RPC message, or something else. */
async function readProbe(res: Response, id: number, cap: number, signal: AbortSignal, maxValues?: number): Promise<Verdict> {
  const status = res.status
  if (status >= 300 && status < 400) {
    await cancel(res)
    return status === 307 || status === 308 ? { v: 'moved', location: res.headers.get('location') } : { v: 'redirected' }
  }
  const type = (res.headers.get('content-type') ?? '').toLowerCase()
  if (res.headers.has('cf-mitigated') || type.includes('html')) {
    await cancel(res)
    return { v: 'firewall' }
  }
  if (status === 401 || status === 403) {
    await cancel(res)
    return { v: 'auth', status, challenge: res.headers.get('www-authenticate') }
  }
  if (status === 429) {
    await cancel(res)
    throw new Stop('rate_limited')
  }
  if (status >= 500) {
    await cancel(res)
    throw new Stop('unreachable')
  }
  if (type.includes('text/event-stream')) {
    const message = await readStream(res, id, cap, signal, maxValues)
    return message ? { v: 'rpc', message, session: sessionOf(res) } : { v: 'other' }
  }
  const text = await readText(res, cap, signal)
  if (maxValues !== undefined && jsonValuesOver(text, maxValues)) throw new Stop('answer_too_large')
  const message = parseJson(text)
  if (isObj(message) && message.jsonrpc === '2.0' && ('result' in message || 'error' in message)) return { v: 'rpc', message, session: sessionOf(res) }
  // A page with no content type that says so: still not a tool.
  return /^\s*<(?:!doctype html|html)/i.test(text) ? { v: 'firewall' } : { v: 'other' }
}

async function readDoc(res: Response, cap: number, signal: AbortSignal): Promise<Doc> {
  if (res.status !== 200) {
    await cancel(res)
    return { v: 'absent' }
  }
  const type = (res.headers.get('content-type') ?? '').toLowerCase()
  if (type.includes('html')) {
    await cancel(res)
    return { v: 'absent' }
  }
  const body = parseJson(await readText(res, cap, signal))
  return isObj(body) ? { v: 'doc', body } : { v: 'bad' }
}

/** One run: the sender, the counts and the clocks. */
class Run {
  posts = 0
  gets = 0
  readonly startedAt = Date.now()
  readonly send: GuardedSend
  readonly limits: DetectLimits
  constructor(send: GuardedSend, limits: DetectLimits) {
    this.send = send
    this.limits = limits
  }

  /** One hop and its body read, under one deadline. `own`: the address the person pasted (else one a server named). */
  async request<T>(o: { method: 'GET' | 'POST'; url: string; own: boolean; headers: Record<string, string>; body?: string }, read: (res: Response, signal: AbortSignal) => Promise<T>): Promise<T> {
    // A budget past its limit is a bug in this module, not a server's doing: it throws, and nothing is sent.
    if (o.method === 'POST' ? ++this.posts > this.limits.posts : ++this.gets > this.limits.gets) throw new Bug('detect: request budget')
    const left = this.limits.totalMs - (Date.now() - this.startedAt)
    if (left <= 0) throw new Stop('timed_out')
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, Math.min(this.limits.requestMs, left))
    try {
      const hop: HopResult = await abortable(
        this.send({ purpose: o.method === 'POST' ? 'mcp' : 'metadata', url: o.url, cls: 'none', method: o.method, headers: o.headers, ...(o.body !== undefined ? { body: o.body } : {}), signal: controller.signal }),
        controller.signal,
      )
      if (!hop.ok) {
        if (timedOut) throw new Stop('timed_out')
        const reason = reasonOfHop(hop.refusal, o.own)
        if (reason === null) throw new Bug('detect: a request with no credential was refused as another class')
        throw new Stop(reason)
      }
      return await read(hop.response, controller.signal)
    } catch (e) {
      if (e instanceof Stop) throw e
      if (e instanceof Bug) throw e
      // The network failed, or the deadline hit while reading. A failure that wasn't the deadline logs one fixed code.
      if (!timedOut) log('hub_internal', { code: 'detect_hop_failed' })
      throw new Stop(timedOut ? 'timed_out' : 'unreachable')
    } finally {
      clearTimeout(timer)
    }
  }

  /** A POST of one JSON-RPC request to the pasted address. */
  post(url: string, headers: Record<string, string>, id: number, method: string, params: Obj): Promise<Verdict> {
    const body = JSON.stringify({ jsonrpc: '2.0', id, method, params })
    const list = method === 'tools/list'
    return this.request({ method: 'POST', url, own: true, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body }, (res, signal) => readProbe(res, id, list ? this.limits.listBytes : this.limits.probeBytes, signal, list ? MCP_LIST_MAX_VALUES : undefined))
  }

  /** A GET of a metadata address (the hop is a server's to name, so a refusal of it is `metadata_address_refused`). */
  doc(url: string): Promise<Doc> {
    return this.request({ method: 'GET', url, own: false, headers: { Accept: 'application/json' } }, (res, signal) => readDoc(res, this.limits.metadataBytes, signal))
  }
}

/** The headers a 2026-07-28 request carries (streamable-http "Request Metadata"). */
const modernHeaders = (method: string): Record<string, string> => ({ 'MCP-Protocol-Version': MODERN_VERSION, 'Mcp-Method': method })
const modernParams = (): Obj => ({ _meta: { [META.protocolVersion]: MODERN_VERSION, [META.clientInfo]: SDK_CLIENT_INFO, [META.clientCapabilities]: {} } })

const rpcResult = (v: Verdict): Obj | null => (v.v === 'rpc' && isObj(v.message.result) ? v.message.result : null)
const rpcErrorCode = (v: Verdict): number | null => (v.v === 'rpc' && isObj(v.message.error) && typeof v.message.error.code === 'number' ? v.message.error.code : null)

function destinationsOf(mcp: string, over: Partial<ConnectionDestinations> = {}): ConnectionDestinations {
  return { mcp, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null, ...over }
}

const answer = (outcome: DetectOutcome, reason: ConnectReason | null, era: ConnectionEra | null, destinations: ConnectionDestinations, connector: string | null = null): HubResult<DetectResult> => ok({ outcome, reason, era, destinations, connector })

/** A Bearer challenge's `resource_metadata` address, when the header has one (RFC 9728 section 5.1). */
export function bearerChallenge(header: string | null): { bearer: boolean; resourceMetadata: string | null } {
  if (header === null || header.length > 4096) return { bearer: false, resourceMetadata: null }
  const bearer = /(?:^|,)\s*Bearer(?:\s|,|$)/i.test(header)
  if (!bearer) return { bearer: false, resourceMetadata: null }
  const m = /resource_metadata\s*=\s*(?:"([^"]*)"|([^\s,]+))/i.exec(header)
  return { bearer: true, resourceMetadata: m ? (m[1] ?? m[2] ?? null) : null }
}

/** RFC 8414 and OpenID discovery, in the spec's order, for one issuer. */
export function issuerDocumentAddresses(issuer: URL): string[] {
  const path = issuer.pathname.replace(/\/+$/, '')
  if (path === '') return [`${issuer.origin}/.well-known/oauth-authorization-server`, `${issuer.origin}/.well-known/openid-configuration`]
  return [`${issuer.origin}/.well-known/oauth-authorization-server${path}`, `${issuer.origin}/.well-known/openid-configuration${path}`, `${issuer.origin}${path}/.well-known/openid-configuration`]
}

const MAX_ADDRESS = 2048

/**
 * An address a server named, as a destination: public (static check) and exact (no fragment or user part). Only a
 * metadata address may carry a query (RFC 9728 allows one), and its query may name no secret.
 */
function namedAddress(raw: unknown, required: boolean, metadata = false): string | null {
  if (raw === undefined || raw === null) {
    if (required) throw new Stop('metadata_unreadable')
    return null
  }
  // The product's answer takes an address of 2048 characters at most (shared/contract/connections.ts): a longer one is
  // unreadable here, before it is sent or answered.
  if (typeof raw !== 'string' || raw.length > MAX_ADDRESS) throw new Stop('metadata_unreadable')
  if (staticRefusal(raw) !== null) throw new Stop('metadata_address_refused')
  if ((metadata && secretQuery(raw)) || !(metadata ? METADATA_ADDRESS : HTTPS_ADDRESS).test(raw)) throw new Stop('metadata_unreadable')
  return raw
}

/** A resource-metadata document and the address it was read at. */
type ResourceDoc = { body: Obj; address: string }

/**
 * The first resource-metadata document found: at the address a challenge names, else at the two well-known addresses.
 * A `bad` body is refused on a sign-in run, and treated as absent when an open server is asked whether it advertises one.
 */
async function resourceDoc(run: Run, target: URL, named: string | null, onBad: 'refuse' | 'absent' = 'refuse'): Promise<ResourceDoc | null> {
  const addresses = named !== null
    ? [named]
    : [`${target.origin}/.well-known/oauth-protected-resource${target.pathname === '/' ? '' : target.pathname}`, ...(target.pathname === '/' ? [] : [`${target.origin}/.well-known/oauth-protected-resource`])]
  for (const raw of addresses) {
    const address = namedAddress(raw, true, true)!
    const d = await run.doc(address)
    if (d.v === 'bad') {
      if (onBad === 'refuse') throw new Stop('metadata_unreadable')
      continue
    }
    if (d.v === 'doc') return { body: d.body, address }
  }
  return null
}

/**
 * A server that lists its tools to anyone may still guard its calls with a sign-in (Google's Workspace servers do: the
 * list answers with no credential, a call is refused). Such a server publishes resource metadata naming a login server
 * (RFC 9728), and that, not the open list, says what it is: a sign-in. It is never `open`, so it never looks connected
 * before an account signs in. A document that names no login server, or none at all, leaves the server open.
 */
async function advertisedSignIn(run: Run, target: URL, era: ConnectionEra, manifest: McpManifest | null, policies: readonly string[]): Promise<HubResult<DetectResult> | null> {
  const found = await resourceDoc(run, target, null, 'absent')
  if (found === null) return null
  const servers = found.body.authorization_servers
  if (!Array.isArray(servers) || servers.length === 0) return null
  return signInKind(run, target, { v: 'auth', status: 401, challenge: null }, era, manifest, policies, found)
}

/**
 * The anonymous request was refused: key, or a sign-in the metadata describes. At most 6 metadata GETs in all. A document
 * of another issuer, or resource metadata for another resource, is never accepted, and nothing here follows a redirect.
 * A refusal whose challenge names another scheme (an `ApiKey` header) is a key server's: asked no further.
 */
async function signInKind(run: Run, target: URL, refusal: Extract<Verdict, { v: 'auth' }>, era: ConnectionEra | null, manifest: McpManifest | null, policies: readonly string[], found: ResourceDoc | null = null): Promise<HubResult<DetectResult>> {
  const key = () => answer('key', null, era, destinationsOf(target.href))
  const { bearer, resourceMetadata } = bearerChallenge(refusal.challenge)
  // A 403 says only "not you"; a 401 is asked further unless its challenge names another scheme.
  if (!bearer && (refusal.status === 403 || (refusal.challenge !== null && refusal.challenge.trim() !== ''))) return key()

  // The resource's metadata: the address the challenge names, else the two well-known addresses (RFC 9728 section 3).
  // An open list's run has read them already (`advertisedSignIn`) and passes what it found.
  const { body: resource, address: resourceAddress } = found ?? (await resourceDoc(run, target, resourceMetadata)) ?? { body: null, address: null }

  let issuerRaw: string
  let documentAddresses: string[]
  if (resource !== null && resourceAddress !== null) {
    // The resource is the endpoint or a same-origin path prefix of it, or exactly the one a reviewed manifest names.
    const named = typeof resource.resource === 'string' ? resource.resource : null
    const covers = named !== null && (resourceCovers(named, target.href) || (manifest?.resource !== undefined && hrefOf(named) === hrefOf(manifest.resource)))
    if (!covers) throw new Stop('metadata_mismatch')
    const servers = resource.authorization_servers
    if (!Array.isArray(servers) || typeof servers[0] !== 'string') throw new Stop('metadata_unreadable')
    issuerRaw = namedAddress(servers[0], true)!
    documentAddresses = issuerDocumentAddresses(new URL(issuerRaw))
  } else if (resourceMetadata === null) {
    // No resource metadata at all (a 2025-03-26 server): the login server is the endpoint's origin, its metadata at the
    // RFC 8414 address there (the MCP SDK's fallback). Only that one address: the origin's OpenID page is any site's.
    issuerRaw = target.origin
    documentAddresses = [originLoginDocument(target.href)]
  } else {
    return key()
  }

  // The login server's metadata, in the spec's order.
  let doc: Obj | null = null
  let docAddress: string | null = null
  for (const address of documentAddresses) {
    const checked = namedAddress(address, true, true)!
    const d = await run.doc(checked)
    if (d.v === 'bad') throw new Stop('metadata_unreadable')
    if (d.v === 'doc') {
      // Another issuer's document is never taken, whatever address served it (RFC 8414 section 3.3: a plain comparison,
      // with the one allowance the MCP SDK's own echo check makes, so the sign-in it runs later takes what detect took: a
      // named issuer ending in `/` matches its document's issuer without it, as Google's Workspace servers name their
      // login server with the `/` and its document spells its issuer without. Only for an issuer with no path: the
      // sign-in's own address check gives a pathless issuer its `/` and no other, so a path is held exactly. Never the other way;
      // the origin's own issuer, which no metadata named, in its one spelling with or without the `/`).
      const same = resource !== null
        ? d.body.issuer === issuerRaw || (new URL(issuerRaw).pathname === '/' && issuerRaw.endsWith('/') && d.body.issuer === issuerRaw.slice(0, -1))
        : typeof d.body.issuer === 'string' && hrefOf(d.body.issuer) === hrefOf(issuerRaw)
      if (!same) throw new Stop('metadata_mismatch')
      if (resource === null) issuerRaw = d.body.issuer as string
      doc = d.body
      docAddress = checked
      break
    }
  }
  if (doc === null || docAddress === null) return key()
  // PKCE S256 must be listed: a login server offering plain alone is never signed in to (oauth/flow.ts refuses it too).
  if (!Array.isArray(doc.code_challenge_methods_supported) || !doc.code_challenge_methods_supported.includes('S256')) throw new Stop('metadata_unreadable')

  const authorize = namedAddress(doc.authorization_endpoint, true)!
  const token = namedAddress(doc.token_endpoint, true)!
  // The person consents at the authorize address: a known login server's page goes only with the addresses that belong with it.
  if (mixedLoginServer({ mcp: target.href, issuer: issuerRaw, authorize, token })) throw new Stop('metadata_mismatch')
  const registration = namedAddress(doc.registration_endpoint, false)
  // A reviewed server whose metadata names no revocation endpoint may name its own (Slack's `auth.revoke`, manifests/types.ts).
  const revoke = namedAddress(doc.revocation_endpoint, false) ?? namedAddress(manifest?.bearerRevoke, false)
  const takesOurPage = doc.client_id_metadata_document_supported === true
  // With no resource metadata the binding's metadata is the login server's document alone (`boundResourceMetadata`).
  const metadata = resourceAddress !== null ? [resourceAddress, docAddress] : [docAddress]
  const destinations = destinationsOf(target.href, { metadata, issuer: issuerRaw, authorize, token, registration, revoke })
  if (takesOurPage || registration !== null) return answer('signin', null, era, destinations)
  // The team registers its own app here, and sets its permissions there: the scopes the sign-in will ask, chosen as the
  // sign-in chooses them (oauth/flow.ts) before any login, so the Admin sees them first. Scope tokens only, at most 40.
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  const scopes = scopesOf(manifest, policies) ?? withOfflineAccess(scopesFrom(challengeScope(refusal.challenge ?? '').join(' '), strings(resource?.scopes_supported)), doc.scopes_supported)
  return ok({ outcome: 'signin_needs_app', reason: null, era, destinations, connector: null, scopes: scopeTokens(scopes) })
}

/**
 * The return address the sign-in sends (the hub's own config, oauth/flow.ts `returnAddress`) on an answer that needs the
 * team's own app: the app is registered with it. Any other answer, or none configured, is left as it is.
 */
export function withReturnAddress(r: HubResult<DetectResult>, redirectUri: string | null): HubResult<DetectResult> {
  return r.ok && r.value.outcome === 'signin_needs_app' && redirectUri !== null ? ok({ ...r.value, redirectUri }) : r
}

/** The RFC 8414 address of a login server at the endpoint's origin, for a server with no resource metadata. */
export const originLoginDocument = (endpoint: string): string => `${new URL(endpoint).origin}/.well-known/oauth-authorization-server`

/**
 * The binding's resource metadata address, or null for a login server detect found at the endpoint's origin with no
 * resource metadata (its one metadata address is that server's document). The sign-in reads it the same way.
 */
export function boundResourceMetadata(d: Pick<ConnectionDestinations, 'mcp' | 'metadata'>): string | null {
  if (d.metadata.length === 1 && hrefOf(d.metadata[0]!) === hrefOf(originLoginDocument(d.mcp))) return null
  return d.metadata[0] ?? null
}

/** What a refusal verdict stands for, when it's one that ends detect with no sign-in question; null otherwise. */
function blocked(v: Verdict, mcp: string, era: ConnectionEra | null): HubResult<DetectResult> | null {
  if (v.v === 'redirected' || v.v === 'moved') return answer('blocked', 'redirected', era, destinationsOf(mcp))
  if (v.v === 'firewall') return answer('blocked', 'firewall_page', era, destinationsOf(mcp))
  return null
}

export type DetectOptions = { manifests?: readonly McpManifest[]; limits?: DetectLimits; policies?: readonly string[] }

/** Route 160's hub half: the address as asked with no credential. */
export async function detectConnection(ctx: MethodHookContext, req: { url: string }, opts: DetectOptions = {}): Promise<HubResult<DetectResult>> {
  const run = new Run(ctx.deps.send, opts.limits ?? DETECT_LIMITS)
  try {
    const policies = opts.policies ?? (await ctx.deps.policies?.()) ?? []
    return await detect(run, req.url, opts.manifests ?? (await loadManifests()), ctx.deps.connectors, true, policies)
  } catch (e) {
    if (e instanceof Stop) return refuse(e.code)
    // Nothing of the error is logged or answered: one fixed code.
    log('hub_internal', { code: e instanceof Bug ? 'detect_bug' : 'detect_unexpected' })
    return err('internal')
  }
}

/**
 * Where a 307 or 308 on the first POST moves the address, when detect may follow it: an address on the same origin (its
 * own scheme, host and port), another than the one asked, that the product's MCP address takes. Null otherwise.
 */
function sameOriginMove(from: URL, location: string | null): string | null {
  if (location === null) return null
  let to: URL
  try {
    to = new URL(location, from)
  } catch {
    return null
  }
  if (to.origin !== from.origin || to.username !== '' || to.password !== '' || to.hash !== '' || to.href === from.href) return null
  return to.href.length <= MAX_ADDRESS && MCP_ADDRESS.test(to.href) ? to.href : null
}

/** `follow`: whether a move on the first POST may still be followed (once a run, never twice). */
async function detect(run: Run, url: string, manifests: readonly McpManifest[], built: { forHost(host: string): { id: string } | null } | undefined, follow: boolean, policies: readonly string[]): Promise<HubResult<DetectResult>> {
  let target: URL
  try {
    target = new URL(url)
  } catch {
    return refuse('address_not_https')
  }
  // A secret in the query would sit in every address a log or a screen keeps: the person adds it as a key instead.
  if (secretQuery(target.href)) return refuse('address_secret_query')
  // A catalog server whose vendor lets in only clients it approved, and not Inhouse yet: said here, before anything is
  // sent and before anyone signs in at the vendor (shared/catalog.ts `closed`).
  if (closedEntryFor(target.href) !== null) return refuse('not_approved')
  // Settings hold on every step: a known server with its own code mode is asked for plain tools on each probe.
  const manifest = manifestFor(target.href, manifests)
  const probe = endpointWithSettings(target.href, manifest?.settings)
  if (probe === null) return refuse('settings_invalid')
  const mcp = target.href

  // 1. The 2026-07-28 probe. A first answer that moves the address to the same origin (a `/mcp` that wants `/mcp/`) is
  // followed once: what detect answers is the new address, for the Admin to confirm. A reviewed (manifest) address is
  // never moved, with settings or none: its manifest names that exact address, so the moved one would lose its pinned
  // scopes, resource, hidden tools and rules.
  const discover = await run.post(probe, modernHeaders('server/discover'), 1, 'server/discover', modernParams())
  if (discover.v === 'moved' && follow && manifest === null) {
    const moved = sameOriginMove(target, discover.location)
    if (moved !== null) return detect(run, moved, manifests, built, false, policies)
  }
  const early = blocked(discover, mcp, null)
  if (early) return early
  if (discover.v === 'auth') return signInKind(run, target, discover, null, manifest, policies)

  let era: ConnectionEra
  let list: Verdict
  if (rpcResult(discover) !== null) {
    era = 'modern'
    list = await run.post(probe, modernHeaders('tools/list'), 2, 'tools/list', modernParams())
  } else {
    // 2. Not modern (or not MCP): the 2025 handshake, then a list on its session.
    const init = await run.post(probe, {}, 2, 'initialize', { protocolVersion: LEGACY_VERSION, capabilities: {}, clientInfo: SDK_CLIENT_INFO })
    const stopped = blocked(init, mcp, null)
    if (stopped) return stopped
    if (init.v === 'auth') return signInKind(run, target, init, null, manifest, policies)
    const started = rpcResult(init)
    if (started === null) {
      // Neither handshake got an MCP answer. A server that named a version we don't speak is that; any other is not MCP.
      if (rpcErrorCode(discover) === -32022) return refuse('version_unsupported')
      // A REST API with no MCP server: when a built connector this deployment carries lists the host (no port: its requests take none), name it.
      const connector = target.port === '' ? (built?.forHost(hostOf(target))?.id ?? null) : null
      return answer('not_mcp', 'not_mcp', null, destinationsOf(mcp), connector)
    }
    era = 'legacy'
    const session = init.v === 'rpc' ? init.session : null
    const version = typeof started.protocolVersion === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(started.protocolVersion) ? started.protocolVersion : LEGACY_VERSION
    list = await run.post(probe, { 'MCP-Protocol-Version': version, ...(session !== null ? { 'Mcp-Session-Id': session } : {}) }, 3, 'tools/list', {})
  }

  // 3. The list, with no credential.
  const stopped = blocked(list, mcp, era)
  if (stopped) return stopped
  if (list.v === 'auth') return signInKind(run, target, list, era, manifest, policies)
  const result = rpcResult(list)
  if (result !== null && Array.isArray(result.tools)) return (await advertisedSignIn(run, target, era, manifest, policies)) ?? answer('open', null, era, destinationsOf(mcp))
  return refuse('list_unreadable')
}
