// A connection's sign-in, hub half: the official client's exported helpers composed on the two
// interactive legs (`discoverOAuthServerInfo`, `registerClient`, `startAuthorization`, `exchangeAuthorization`), the
// renewal behind the `credentialFor` hook (`refreshAuthorization`), and the revocation behind the `revoke` hook. The hub
// never calls the SDK's `auth()` and gives it no provider class: every value it keeps is ours, sealed in the record.
//
// Rules (each with a test in flow.test.ts, planted failures included):
// - Every request goes through the connection's guarded sender (connections/send.ts): one exact address of the binding
//   for its purpose and a credential class that purpose takes (metadata, issuer, authorize, registration: none; the code,
//   a client secret and a refresh token: `token` only; an access token: `mcp` only), the address check, no redirect
//   followed. The SDK's fetch here drops a 3xx's Location (its same-origin follow never happens), answers a metadata
//   address the binding doesn't list with a local 404 (never sent), and reads every answer under a deadline and a cap.
// - Start re-reads the metadata with no credential and holds it to what was confirmed at prepare: the same
//   issuer (plain compare), the same authorize, token, registration and revocation addresses, and a resource metadata
//   naming our endpoint. Anything else is `signin_changed`: only a new prepare and confirm widen a binding. The confirmed
//   resource metadata is asked beside the challenge, since both are the endpoint's own; the login server only after both.
// - A known vendor's sign-in page starts only with that vendor's own token address and issuer (shared/login-server.ts).
// - The authorize address is https and the binding's own, checked at every start; `host` names it before anyone leaves.
// - The return address is the hub's own config (`CONNECT_REDIRECT_URI`, the brand's), never a caller's or a `Host`
//   header's, and the same on both legs.
// - The client, in order: a registration saved for this issuer; registration (`application_type: "web"`, the return
//   address; a refusal falls through); our ID page when the server says `client_id_metadata_document_supported`; the
//   app registered by hand. None: `no_client`. A registration the token endpoint refuses as a client (`invalid_client`)
//   at the code exchange is dropped, so the next start registers again.
// - Registration comes before the ID page, against the MCP spec's suggested order, because servers that advertise the
//   page take only the ones they approved: Airtable turns ours away after the person logs in (nothing can tell before
//   they leave), Xero at once; registration works at both kinds (live test 2026-12-08). With no registration, the
//   authorize address built for the page is asked once, with no credential and no cookie, before anyone leaves: an
//   OAuth error answer there (a 400 or 401 naming `invalid_client`, `unauthorized_client` or `invalid_request`) refuses
//   our client, so the start takes the app registered by hand or is refused `client_not_accepted`, never sending the
//   person to a page that only shows a raw error. Nothing else that answer says is used; any other answer goes on.
// - PKCE is S256 only: a login server that doesn't list it (plain alone) is refused, and plain is never sent.
// - `resource` is the protected-resource metadata's own string, sent as it spells it on both requests (Stripe's and
//   Airtable's have no path and no trailing slash); only the comparison with the endpoint normalises.
// - Scopes: the 401 challenge's, else the resource metadata's `scopes_supported`, else none, plus any a call was refused
//   for (record.ts `stepUp`); at most 40 (the first 40).
//   `offline_access` is added when the login server lists it and some scope is asked (the client SDK's rule, SEP-2207),
//   so a server that gives a refresh token only for it does; a manifest that pins its scopes asks exactly those.
// - The pending item (one use, 10 minutes) binds the issuer, whether it said it sends `iss`, the client, the resource,
//   the scopes, the return address, the validated endpoints, the person, the generation and the PKCE
//   verifier (sealed). The state's prefix only routes.
// - `iss` (MCP authorization "Authorization Response Validation", RFC 9207): on success and on error, before anything
//   from the reply is used. Advertised and absent: refused. Present: exactly one value, equal to the bound issuer by a
//   plain string compare (no normalising), advertised or not (section 0: E11 is never ignored).
// - Named provider profiles (providers/): E8, a template issuer on a pinned origin, binds the template with the
//   connection's tenant; E9 leaves `resource` out of the authorize, code and renewal requests for a listed issuer only.
//   Both are matched from the connection's confirmed issuer, never from an answer.
// - Staged, then saved: the tokens are a candidate until the connection check lists with them while the record still
//   holds the generation the sign-in started under; only then are they written, in one synchronous step (a new
//   generation, `live` again at once when a confirm holds, else `needs_review`). A check that shows the token doesn't work (a 401 or 403), a refused hop or a protocol
//   we can't speak drops and revokes them where the server can. A check that says nothing of the token (a timeout, a
//   5xx, a 429, a list we can't read) keeps the sign-in: the review lists again (route 168) and says what it finds,
//   rather than send the person through consent again for a server's bad moment.
// - Renewal keeps the generation: the same login, so the tools' confirms still hold; a new refresh token is saved
//   at once. `invalid_grant` ends the login (`sign_in_again`), and so does a client fault on a client we registered,
//   which also drops that registration so the next sign-in registers again; anything else keeps it, except a long run of
//   2xx answers that can't be read (exceptions.ts `UNREADABLE_RENEWAL_CAP`). Single flight per object.
// - A wider scope is always a fresh sign-in by a person: a 403 `insufficient_scope` is answered `scope_mismatch` and
//   never refreshes, re-signs or re-sends (call.ts and the SDK's `onInsufficientScope: 'throw'`). The scopes it named
//   are remembered on the record (`stepUp`), and the next sign-in asks for them beside the rest (MCP "step-up").
// - The grant: a server whose manifest pins the scopes must grant exactly them; any other may grant less than was asked
//   (the person left optional ones out on its consent page), and the login holds what it granted.
//
// Docs read on the day (2026-11-29): MCP 2026-07-28 basic/authorization (the flow, `resource` on both requests, the
// `iss` table, scope selection from the challenge, step-up) and authorization/client-registration (the source order, the
// ID page, `application_type`, credentials bound to their issuer); RFC 9207, RFC 7591, RFC 7009, RFC 8707; the client
// 2.4.0's `public-*.mjs` read for each helper used (none logs; `fetchWithinOrigin` follows a same-origin 3xx, hence the
// Location drop above; `exchangeAuthorization` checks a passed `iss` against `metadata.issuer` again).
import {
  discoverOAuthServerInfo, exchangeAuthorization, extractWWWAuthenticateParams, LATEST_PROTOCOL_VERSION, OAuthError, refreshAuthorization, registerClient, RegistrationRejectedError,
  startAuthorization, type AuthorizationServerMetadata, type FetchLike, type OAuthClientInformationMixed, type OAuthTokens,
} from '@modelcontextprotocol/client'
import { z } from 'zod'
import { CLIENT_SOURCES, type ClientSource, type ConnectionActor, type ConnectionDestinations, type HubErrorCode, type HubResult } from '../index/contract'
import { err, ok } from '../index/errors'
import { log } from '../index/log'
import { ConnectionActorSchema } from '../index/schemas'
import { open, seal, sameEnvelope, type Envelope } from '../crypto/envelope'
import type { KeyRing, KeyRingResult } from '../crypto/keyring'
import { EraCache, SDK_CLIENT_INFO, sdkListTools } from '../connectors/mcp/sdk'
import { jsonObject, MAX_SCOPES, McpFetchRefused, scopesFrom, scopeTokens, TOKEN_MAX_BYTES, TOKEN_TIMEOUT_MS, withOfflineAccess, type McpCredential, type Upstream } from './http'
import { newState, STATE_TTL_MS } from './protocol'
import { classifyCodeExchange, classifyRenewal, isClientFaultError, isDpopTokenType, isUnreadableRenewal, parseGrantedScopes, renewalBackoffMs, renewalKey, UNREADABLE_RENEWAL_CAP } from './exceptions'
import { loadManifests, manifestFor, scopesOf } from '../connectors/mcp/manifests/index'
import { sanitiseResponse, type SanitiseKind, type TokenErrorTracker } from './normalise'
import { omitsResource, PROVIDER_PROFILES, templateIssuerFor, templateIssuerOf } from './providers'
import { checkedList, listingOfSdk, withCheckedList } from '../connections/check'
import { failureOf, type Listing } from '../connections/listing'
import { destinationRefusal, hrefOf, resourceCovers, type CredentialClass, type DestinationPurpose } from '../connections/destinations'
import { boundResourceMetadata } from '../connections/detect'
import type { AfterCallContext, CredentialForContext, ObjectOpContext, RevokeContext } from '../connections/hooks'
import { connectTimeOf, ENVELOPE_CT_MAX, type ConnectionRecord } from '../connections/record'
import { stateAfter, type ListRead } from '../connections/snapshot'
import { refuse } from '../connections/refusal'
import type { ConnectReason } from '../connections/reasons'
import type { GuardedSend } from '../connections/send'
import { endpointWithSettings } from '../connections/settings'
import { closedEntryFor } from '../../shared/catalog'
import { mixedLoginServer } from '../../shared/login-server'

/** The op a start runs as, inside the connection's own object (hooks.ts `objectOps`). */
export const SIGNIN_START = 'signinStart'
/** The ID page's path on the brand's host (server/api/tool-connections/client-id-doc.ts `CLIENT_ID_PATH`). */
export const CLIENT_ID_PATH = '/oauth/client.json'
/** A token this close to its expiry is renewed before it's used. */
export const RENEW_MARGIN_MS = 60_000

const CLIENT_SOURCE = z.enum(CLIENT_SOURCES)
const AUTH_METHOD = z.enum(['client_secret_basic', 'client_secret_post', 'none'])
type AuthMethod = z.infer<typeof AUTH_METHOD>

/** `redirectUri`: the return address it was registered with (absent on registrations saved before it was kept). */
const RegisteredSchema = z.strictObject({ issuer: z.string(), clientId: z.string().min(1), clientSecret: z.string().nullable(), authMethod: AUTH_METHOD, expiresAtMs: z.number().nullable(), redirectUri: z.string().optional() })
const AppSchema = z.strictObject({ clientId: z.string().min(1), clientSecret: z.string().nullable() })
/**
 * The `client` envelope's plaintext: a registration saved for one issuer, and the app an Admin registered by hand (written
 * through route 166's write-only field, which keeps `registered`). Neither is ever used at another issuer.
 */
export const StoredClientsSchema = z.strictObject({ v: z.literal(1), registered: RegisteredSchema.nullable(), app: AppSchema.nullable() })
export type StoredClients = z.infer<typeof StoredClientsSchema>
export const NO_CLIENTS: StoredClients = { v: 1, registered: null, app: null }

/** The `token` envelope's plaintext: the access token and what its renewal needs. Never logged or answered. */
const LoginSchema = z.strictObject({
  v: z.literal(1),
  accessToken: z.string().min(1),
  expiresAtMs: z.number().nullable(),
  scopes: z.array(z.string()),
  issuer: z.string(),
  resource: z.string(),
  /** E9 (a named profile): renewals leave `resource` out. */
  omitResource: z.literal(true).optional(),
  clientId: z.string().min(1),
  clientSource: CLIENT_SOURCE,
  authMethods: z.array(z.string()),
})
export type SealedLogin = z.infer<typeof LoginSchema>

/** A connection's pending sign-in (the state's item). Everything the return leg trusts comes from here. */
const ItemSchema = z.strictObject({
  v: z.literal(4),
  accountId: z.string(),
  memberId: z.string(),
  generation: z.int().min(1),
  issuer: z.string(),
  issSupported: z.boolean(),
  clientId: z.string(),
  clientSource: CLIENT_SOURCE,
  authMethods: z.array(z.string()),
  resource: z.string(),
  /** E9 (a named profile): `resource` is left out of the code exchange and every renewal. Absent: it's sent. */
  omitResource: z.literal(true).optional(),
  scopes: z.array(z.string()),
  redirectUri: z.string(),
  authorize: z.string(),
  token: z.string(),
  /** The PKCE verifier, sealed under field `pkce`. */
  pkce: z.strictObject({ kid: z.string(), iv: z.string(), ct: z.string() }),
  startedAtMs: z.number(),
})
export type ConnectionSignInItem = z.infer<typeof ItemSchema>

/** A stored pending item read back as a connection's, or null (another flow's item, or not an item). */
export function signInItemOf(raw: unknown): ConnectionSignInItem | null {
  const parsed = ItemSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

type Reason = Parameters<typeof refuse>[0]
/** What a stop answers: a hub code, or `refused:<reason>` (connect_refused with one listed reason). */
type StopCode = HubErrorCode | `refused:${Reason}`

/**
 * A refusal raised inside our fetch, so the SDK's own handling never turns it into something else. Its one field is
 * `code`, so a catch reads nothing from it but that (build-support/no-raw-error-text.test.ts).
 */
class FlowStop extends Error {
  readonly code: StopCode
  constructor(code: StopCode) {
    super('flow stop')
    this.code = code
  }
}

/** The first stop a run of fetches raised, kept because a helper may swallow the throw. */
export type StopTracker = { code: StopCode | null }

/** A stop's code as the hub's answer. */
function stopAnswer(code: StopCode): HubResult<never> {
  return code.startsWith('refused:') ? refuse(code.slice('refused:'.length) as Reason) : err(code as HubErrorCode)
}

/**
 * Anything a helper threw that isn't our own stop: a login server's OAuth error is `signin_refused`; a schema the answer
 * didn't fit or an issuer that didn't echo (the SDK's own checks) is unreadable, never trusted. Nothing from its text.
 */
const thrownAnswer = (oauth: boolean): HubResult<never> => refuse(oauth ? 'signin_refused' : 'metadata_unreadable')

// ---------- the SDK's fetch, over one guarded purpose ----------

async function cappedText(res: Response, max: number, stop: (code: StopCode) => never): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) {
      await reader.cancel().catch(() => {})
      stop('refused:answer_too_large')
    }
    chunks.push(value)
  }
  const all = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.byteLength
  }
  return new TextDecoder().decode(all)
}

function bodyText(body: unknown): string | undefined {
  if (body === undefined || body === null) return undefined
  if (typeof body === 'string') return body
  if (body instanceof URLSearchParams) return body.toString()
  throw new FlowStop('internal')
}

function sanitiseKindOf(purpose: DestinationPurpose): SanitiseKind {
  if (purpose === 'token') return 'token'
  if (purpose === 'metadata') return 'metadata'
  if (purpose === 'registration') return 'registration'
  return 'probe'
}

/**
 * The SDK's fetch for one purpose and credential class: each request one guarded hop, under our deadline and byte cap.
 * `lastCheck` runs right before each send (the sign-in's fence). A 3xx comes back with no Location (never followed); a
 * metadata address the binding doesn't list is answered 404 here and never sent (discovery then tries the next one).
 * Every response passes through `sanitiseResponse` (normalise.ts) before returning to an SDK helper.
 */
export function fetchOver(
  send: GuardedSend,
  purpose: DestinationPurpose,
  cls: CredentialClass,
  lastCheck: () => boolean,
  stops?: StopTracker,
  tokenErrors?: TokenErrorTracker,
): FetchLike {
  const stop = (code: StopCode): never => {
    if (stops) stops.code ??= code
    throw new FlowStop(code)
  }
  const kind = sanitiseKindOf(purpose)
  return async (input, init) => {
    // A helper that swallowed an earlier stop (the SDK's resource-metadata step catches anything but a TypeError) asks
    // nothing more: the same stop again, before anything leaves.
    if (stops?.code) throw new FlowStop(stops.code)
    const url = typeof input === 'string' ? input : input.href
    const method = (init?.method ?? 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'POST') return stop('internal')
    const headers: Record<string, string> = {}
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v
    })
    const body = bodyText(init?.body)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new DOMException('deadline', 'TimeoutError')), TOKEN_TIMEOUT_MS)
    try {
      const hop = await send({ purpose, url, cls, method, headers, ...(body !== undefined ? { body } : {}), signal: controller.signal, lastCheck })
      if (!hop.ok) {
        if (purpose === 'metadata' && hop.refusal === 'not_listed') return new Response(null, { status: 404 })
        if (hop.refusal === 'stopped') return stop('connect_stale')
        if (hop.refusal === 'aborted') return stop('refused:timed_out')
        return stop('refused:destination_refused')
      }
      const res = hop.response
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {})
        return new Response(null, { status: res.status })
      }
      const text = await cappedText(res, TOKEN_MAX_BYTES, stop)
      return sanitiseResponse(kind, res.status, text, res.headers, tokenErrors)
    } catch (e) {
      if (e instanceof FlowStop) throw e
      return stop(controller.signal.aborted ? 'refused:timed_out' : 'refused:unreachable')
    } finally {
      clearTimeout(timer)
    }
  }
}

/** A fetch that remembers the last answer's status (a registration's refusal is told from an outage by it). */
function seenStatus(f: FetchLike, seen: { status: number }): FetchLike {
  return async (input, init) => {
    const res = await f(input, init)
    seen.status = res.status
    return res
  }
}

/** The SDK client's upstream over a guarded purpose `mcp` with a class (a staged token's list: `access_token`). */
export function mcpUpstream(send: GuardedSend, cls: CredentialClass, lastCheck: () => boolean): Upstream {
  return async request => {
    if (request.method !== 'POST') throw new McpFetchRefused('method')
    const body = request.body === null ? undefined : await request.text()
    const headers: Record<string, string> = {}
    request.headers.forEach((value, name) => {
      headers[name] = value
    })
    const hop = await send({ purpose: 'mcp', url: request.url, cls, method: 'POST', headers, ...(body !== undefined ? { body } : {}), signal: request.signal, lastCheck })
    if (!hop.ok) throw new McpFetchRefused(hop.refusal)
    return hop.response
  }
}

// ---------- config ----------

/** The product's callback path: the only path a return address may have. */
const CALLBACK_PATH = '/api/connect/callback'

/** `CONNECT_REDIRECT_URI` as the hub's env holds it, raw (`returnAddress` validates it). */
export type ReturnConfig = unknown

/**
 * The hub's one configured return address (the brand's), never a caller's: an https address at the product's callback
 * path, with no user part, query or fragment, or null. A mistyped value (a bare origin, another path) is no address, so
 * a start fails closed as `not_configured` rather than sending the person back somewhere the product doesn't take the code.
 */
export function returnAddress(v: ReturnConfig): string | null {
  if (typeof v !== 'string' || v.length === 0 || v.length > 2048) return null
  try {
    const u = new URL(v)
    return u.protocol === 'https:' && u.username === '' && u.password === '' && u.pathname === CALLBACK_PATH && u.search === '' && u.hash === '' ? u.href : null
  } catch {
    return null
  }
}

/** Our ID page (route 170) on the brand's host, from the configured return address. */
export function clientIdPage(c: ReturnConfig): string | null {
  const back = returnAddress(c)
  return back === null ? null : `${new URL(back).origin}${CLIENT_ID_PATH}`
}

// ---------- small rules ----------


/**
 * The scopes a sign-in asks: the server's (`scopesFrom`) and the ones a call was refused for (record.ts `stepUp`), at
 * most 40. The refused ones are always kept: the server's give way at the end when together they'd pass 40.
 */
export function withStepUpScopes(server: readonly string[], stepUp: readonly string[]): string[] {
  const step = scopeTokens(stepUp).filter(s => !server.includes(s))
  return scopeTokens([...server.slice(0, MAX_SCOPES - step.length), ...step])
}


/** The `iss` rule on a return (success or error): null when it may go on. */
export function issRefusal(item: Pick<ConnectionSignInItem, 'issuer' | 'issSupported'>, iss: readonly string[] | null): HubResult<never> | null {
  if (iss === null) return item.issSupported ? refuse('issuer_mismatch') : null
  if (iss.length !== 1) return refuse('issuer_mismatch')
  return iss[0] === item.issuer ? null : refuse('issuer_mismatch')
}

const sameAddress = (a: string | null | undefined, b: string | null) => (a ?? null) === null ? b === null : b !== null && hrefOf(a!) === hrefOf(b)

async function openJson<T>(ring: KeyRing, accountId: string, field: 'client' | 'token', env: Envelope, schema: z.ZodType<T>): Promise<T | null> {
  const opened = await open(ring, accountId, field, env)
  if (!opened.ok) return null
  try {
    const parsed = schema.safeParse(JSON.parse(opened.plaintext))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** The record's stored clients (none when it holds no `client`); null when the envelope can't be opened or read. */
export async function storedClients(ring: KeyRing, r: Pick<ConnectionRecord, 'accountId' | 'client'>): Promise<StoredClients | null> {
  return r.client === null ? NO_CLIENTS : openJson(ring, r.accountId, 'client', r.client, StoredClientsSchema)
}

/** The registration auth method we ask for: a secret where the server takes one (RFC 8414's default is Basic). */
function registrationMethod(supported: readonly string[] | undefined): AuthMethod | null {
  const offered = supported ?? ['client_secret_basic']
  return (['client_secret_post', 'client_secret_basic', 'none'] as const).find(m => offered.includes(m)) ?? null
}

/** The client a leg authenticates as, for the SDK (`token_endpoint_auth_method` only when we know it). */
function clientInfo(clientId: string, secret: string | null, method: AuthMethod | null): OAuthClientInformationMixed {
  return { client_id: clientId, ...(secret !== null ? { client_secret: secret } : {}), ...(method !== null ? { token_endpoint_auth_method: method } : {}) } as OAuthClientInformationMixed
}

type Chosen = { clientId: string; source: ClientSource; secret: string | null; method: AuthMethod | null }

/** The client for a stored login or a pending item, from the record's clients now. Null when it's gone or changed. */
function clientOf(source: ClientSource, clientId: string, clients: StoredClients): Chosen | null {
  if (source === 'cimd') return { clientId, source, secret: null, method: 'none' }
  if (source === 'app') return clients.app?.clientId === clientId ? { clientId, source, secret: clients.app.clientSecret, method: null } : null
  const reg = clients.registered
  return reg?.clientId === clientId ? { clientId, source, secret: reg.clientSecret, method: reg.authMethod } : null
}

/** The login server's metadata as the SDK's helpers take it, from what a pending item or a login bound. */
function boundMetadata(b: { issuer: string; authorize: string; token: string; authMethods: string[]; issSupported?: boolean }): AuthorizationServerMetadata {
  return {
    issuer: b.issuer,
    authorization_endpoint: b.authorize,
    token_endpoint: b.token,
    response_types_supported: ['code'],
    token_endpoint_auth_methods_supported: b.authMethods,
    ...(b.issSupported ? { authorization_response_iss_parameter_supported: true } : {}),
  } as AuthorizationServerMetadata
}

const bearer = (token: string): McpCredential => ({ header: 'Authorization', value: `Bearer ${token}` })

// ---------- start (route 165's object half) ----------

const StartRequestSchema = z.strictObject({ actor: ConnectionActorSchema })

/**
 * A sign-in's start, inside the connection's object: the Admin's right, the metadata held to the binding, the client,
 * PKCE, the pending item. Answers the authorize address and its host; writes only the item (and a new registration).
 */
export async function startSignIn(ctx: ObjectOpContext, raw: unknown): Promise<HubResult<{ authorizeUrl: string; host: string; expiresAtMs: number }>> {
  const parsed = StartRequestSchema.safeParse(raw)
  if (!parsed.success) return err('invalid_args', 'req')
  const actor: ConnectionActor = parsed.data.actor
  const r0 = ctx.read()
  if (!r0) return err('not_configured')
  const d = r0.binding.destinations
  if (r0.binding.transport !== 'https' || r0.binding.path !== 'signin' || d === null) return err('invalid_args', 'path')
  const redirectUri = returnAddress(ctx.connectReturn())
  if (redirectUri === null) return err('not_configured', 'return_address')
  if (d.issuer === null || d.authorize === null || d.token === null || d.metadata.length === 0) return refuse('metadata_unreadable')
  const issuer = d.issuer
  const authorize = d.authorize
  const token = d.token
  // Every hop stops once the record leaves the generation (a rebind, a disconnect, a remove) this start read.
  const still = () => ctx.read()?.generation === r0.generation
  const profiles = ctx.providerProfiles ?? PROVIDER_PROFILES
  // A catalog server closed to Inhouse: refused before anything leaves, so no one waits on a sign-in it would turn away
  // (a connection prepared before the catalog said so is refused here; a new one already at detect).
  if (closedEntryFor(d.mcp) !== null) return refuse('not_approved')
  // As detect holds a new connection to it, for one set up before: refused before anything leaves.
  if (mixedLoginServer({ mcp: d.mcp, issuer, authorize, token })) return refuse('metadata_mismatch')
  const manifest = manifestFor(d.mcp, await loadManifests())
  const policies = (await ctx.policies?.()) ?? []
  // E8: a named profile, from the confirmed issuer alone. Null for every other server.
  const template = templateIssuerFor(issuer, profiles)

  // Null: a server with no resource metadata, whose login server detect found at its origin (the SDK's fallback).
  const bound = boundResourceMetadata(d)
  const stops: StopTracker = { code: null }
  const metaTracker: TokenErrorTracker = { last: null }
  const readMetadata = fetchOver(ctx.send, 'metadata', 'none', still, stops, metaTracker)

  try {
    // The confirmed resource metadata, asked now (as the SDK asks it) so the person doesn't wait for the two in turn.
    let early = bound === null ? null : { href: new URL(bound).href, answer: readMetadata(bound, { headers: { 'MCP-Protocol-Version': LATEST_PROTOCOL_VERSION } }) }
    // A failure is answered where the discovery below takes it; a start that ends before that has its own answer.
    early?.answer.catch(() => {})
    const metadataFetch: FetchLike = (input, init) => {
      if (early === null || new URL(input).href !== early.href) return readMetadata(input, init)
      const { answer } = early
      early = null
      return answer
    }

    // 1. The challenge, with no credential: its `scope`, and the resource metadata it names.
    const probe = await fetchOver(ctx.send, 'mcp', 'none', still)(d.mcp, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: SDK_CLIENT_INFO } }),
    })
    const challenge = probe.status === 401 ? extractWWWAuthenticateParams(probe) : {}
    const resourceMetadata = challenge.resourceMetadataUrl?.href ?? bound
    if (resourceMetadata !== null && (bound === null || !d.metadata.some(m => sameAddress(m, resourceMetadata)))) return refuse('signin_changed')

    // 2. The metadata, through the SDK, held to what was confirmed.
    // The SDK's issuer echo check is skipped only on this one call, only under a matched E8 profile; the checks below
    // replace it (the generic one, or the profile's exact template).
    // With no resource metadata bound, the SDK's own probes of the well-known addresses aren't the binding's (answered
    // 404 here, never sent) and it falls back to the origin's login server, whose document is.
    const info = await discoverOAuthServerInfo(d.mcp, { ...(resourceMetadata !== null ? { resourceMetadataUrl: new URL(resourceMetadata) } : {}), fetchFn: metadataFetch, ...(template !== null ? { skipIssuerMetadataValidation: true } : {}) })
    // The SDK swallows a stop in its resource-metadata step: the real one is answered, not "unreadable".
    if (stops.code) return stopAnswer(stops.code)
    const prm = info.resourceMetadata ?? null
    if (resourceMetadata !== null && prm === null) return refuse('metadata_unreadable')
    if (resourceMetadata === null && prm !== null) return refuse('signin_changed')
    // The endpoint or a same-origin path prefix of it, or exactly the resource a reviewed manifest names.
    if (prm !== null && !resourceCovers(prm.resource, d.mcp) && hrefOf(prm.resource) !== hrefOf(manifest?.resource ?? d.mcp)) return refuse('metadata_mismatch')
    const md = info.authorizationServerMetadata
    if (!md) return refuse('metadata_unreadable')
    // The binding holds each address in its one spelling (record.ts `normalised`: a pathless issuer gains its `/`), so the
    // confirmed issuer is compared in that spelling; the issuer the item binds (and `iss` is compared with) is the
    // metadata's own string, which the SDK has already held to the one the resource metadata named (RFC 8414 3.3).
    // A reviewed server whose metadata names none may name its own (Slack's `auth.revoke`, manifests/types.ts `bearerRevoke`), as detect took it.
    const revocationEndpoint = (md as { revocation_endpoint?: string }).revocation_endpoint ?? metaTracker.revocationEndpoint ?? manifest?.bearerRevoke
    // E8: under a matched profile (the SDK's echo check skipped), either the generic check holds, or discovery went to
    // one of the profile's shared addresses and the metadata there publishes exactly its template: the item then binds
    // the template with the connection's tenant, and `iss` is compared with that exactly.
    // The echo the SDK skipped under a profile is held here exactly (RFC 8414 section 3.3) before the generic check counts.
    const echoed = template === null || md.issuer === info.authorizationServerUrl
    const generic = echoed && sameAddress(info.authorizationServerUrl, issuer) && sameAddress(md.issuer, issuer)
    const boundIssuer = generic ? md.issuer : template !== null ? templateIssuerOf(template, info.authorizationServerUrl, md.issuer) : null
    if (boundIssuer === null) return refuse('signin_changed')
    // E9: a named profile leaves `resource` out; the resource metadata above still had to name our endpoint.
    // No resource metadata: no resource to name (the SDK sends none either).
    const omitResource = prm === null || omitsResource(boundIssuer, profiles)
    if (!sameAddress(md.authorization_endpoint, authorize) || !sameAddress(md.token_endpoint, token) || !sameAddress(md.registration_endpoint, d.registration) || !sameAddress(revocationEndpoint, d.revoke)) {
      return refuse('signin_changed')
    }
    if (destinationRefusal(d, 'authorize', md.authorization_endpoint, 'none') !== null) return refuse('destination_refused')
    // PKCE S256 must be listed (MCP authorization: refuse when the server doesn't say it).
    if (!Array.isArray(md.code_challenge_methods_supported) || !md.code_challenge_methods_supported.includes('S256')) return refuse('metadata_unreadable')
    // A reviewed manifest's scopes are asked exactly (no `im:*` for Slack, whatever the server offers); else the server's,
    // with any a call was refused for (record.ts `stepUp`).
    const scopes = scopesOf(manifest, policies) ?? withOfflineAccess(withStepUpScopes(scopesFrom(challenge.scope, prm?.scopes_supported), r0.stepUp ?? []), md.scopes_supported)
    // E8's template branch: the authorize and token addresses are shared by every tenant, so `iss` is the only tenant check
    // and is required whatever the shared document advertises (fail closed).
    const issSupported = !generic || (md as { authorization_response_iss_parameter_supported?: unknown }).authorization_response_iss_parameter_supported === true

    // 3. The client.
    const ringResult = await ctx.keyring()
    if (!ringResult.ok) return err('key_unavailable')
    const ring = ringResult.ring
    const chosen = await chooseClient(ctx, r0, md, boundIssuer, ring, still, false)
    if (!chosen.ok) return chosen
    let client = chosen.value

    // 4. PKCE (the SDK's helper), the state, the item. Each call makes a new state and a new challenge.
    const authorizeFor = async (c: Chosen) => {
      const state = newState(r0.accountId, ctx.random)
      const started = await startAuthorization(boundIssuer, {
        metadata: md,
        clientInformation: clientInfo(c.clientId, null, null),
        redirectUrl: redirectUri,
        ...(scopes.length > 0 ? { scope: scopes.join(' ') } : {}),
        state,
        ...(omitResource || prm === null ? {} : { resource: prm.resource }),
      })
      return { state, started }
    }
    // Our ID page refused at the authorize address itself: the app registered by hand, or `client_not_accepted`. The
    // probe takes a throwaway state and challenge, never the ones the browser is sent with.
    if (client.source === 'cimd' && (await pageTurnedAway(ctx.send, (await authorizeFor(client)).started.authorizationUrl.href, still))) {
      log('connect_start', { accountId: r0.accountId, memberId: actor.memberId, outcome: 'cimd_refused' })
      const again = await chooseClient(ctx, r0, md, boundIssuer, ring, still, true)
      if (!again.ok) return again
      client = again.value
    }
    const { state, started } = await authorizeFor(client)
    const authorizeUrl = started.authorizationUrl
    const at = new URL(authorizeUrl.href)
    at.search = ''
    if (at.protocol !== 'https:' || !sameAddress(at.href, authorize)) return refuse('destination_refused')
    const pkce = await seal(ring, r0.accountId, 'pkce', started.codeVerifier)
    const item: ConnectionSignInItem = {
      v: 4,
      accountId: r0.accountId,
      memberId: actor.memberId,
      generation: r0.generation,
      issuer: boundIssuer,
      issSupported,
      clientId: client.clientId,
      clientSource: client.source,
      authMethods: (md.token_endpoint_auth_methods_supported ?? []).filter((m): m is string => typeof m === 'string'),
      resource: prm?.resource ?? d.mcp,
      ...(omitResource ? { omitResource: true as const } : {}),
      scopes,
      redirectUri,
      authorize,
      token,
      pkce,
      startedAtMs: ctx.now(),
    }
    // The record must still be the one this start read when the item is written.
    const r1 = ctx.read()
    if (!r1 || r1.generation !== r0.generation) return err('connect_stale')
    const put = await ctx.pending.put(state, item, STATE_TTL_MS)
    if (!put.ok) return put
    log('connect_start', { accountId: r0.accountId, memberId: actor.memberId, outcome: client.source })
    return ok({ authorizeUrl: authorizeUrl.href, host: authorizeUrl.host, expiresAtMs: put.value.expiresAtMs })
  } catch (e) {
    return e instanceof FlowStop ? stopAnswer(e.code) : thrownAnswer(e instanceof OAuthError)
  }
}

/**
 * The client, in order. A new registration is saved (sealed, for the issuer the sign-in binds: E8's tenant issuer,
 * never the template every tenant shares) before the item names it.
 */
async function chooseClient(ctx: ObjectOpContext, r0: ConnectionRecord, md: AuthorizationServerMetadata, issuer: string, ring: KeyRing, still: () => boolean, pageRefused: boolean): Promise<HubResult<Chosen>> {
  const clients = await storedClients(ring, r0)
  if (clients === null) return err('key_unavailable')
  const reg = clients.registered
  // 1. A registration saved for this issuer, unexpired, made for today's return address (the brand's host can move;
  // a login server checks the redirect against the registration, so an old one would fail at the authorize page).
  const back = returnAddress(ctx.connectReturn())
  if (reg !== null && reg.issuer === issuer && (reg.expiresAtMs === null || ctx.now() < reg.expiresAtMs - RENEW_MARGIN_MS) && (reg.redirectUri === undefined || reg.redirectUri === back)) {
    return ok({ clientId: reg.clientId, source: 'saved', secret: reg.clientSecret, method: reg.authMethod })
  }
  // 2. Registration, unless the start is past it (our ID page was chosen, so there was none or it was refused). A
  // refusal (4xx) falls through to the ID page.
  if (!pageRefused && typeof md.registration_endpoint === 'string') {
    const method = registrationMethod(md.token_endpoint_auth_methods_supported)
    if (method !== null && back !== null) {
      const seen = { status: 0 }
      try {
        const got = await registerClient(issuer, {
          metadata: md,
          clientMetadata: { client_name: 'Inhouse', redirect_uris: [back], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: method, application_type: 'web' } as Parameters<typeof registerClient>[1]['clientMetadata'],
          fetchFn: seenStatus(fetchOver(ctx.send, 'registration', 'none', still), seen),
        })
        const authMethod = AUTH_METHOD.safeParse(got.token_endpoint_auth_method ?? method)
        const secret = typeof got.client_secret === 'string' && got.client_secret.length > 0 ? got.client_secret : null
        if (!authMethod.success || (authMethod.data !== 'none' && secret === null)) return refuse('signin_refused')
        const expires = typeof got.client_secret_expires_at === 'number' && got.client_secret_expires_at > 0 ? got.client_secret_expires_at * 1000 : null
        const next: StoredClients = { ...clients, registered: { issuer, clientId: got.client_id, clientSecret: secret, authMethod: authMethod.data, expiresAtMs: expires, redirectUri: back } }
        const sealed = await seal(ring, r0.accountId, 'client', JSON.stringify(next))
        // Client metadata, not the login: no new generation. Written only while the record is the one this start read
        // and still holds the clients it opened.
        const saved = ctx.commit({ generation: r0.generation, policyRev: r0.policyRev, state: r0.state }, x => (sameEnvelope(x.client, r0.client) ? { ...x, client: sealed } : x))
        if (!saved || !sameEnvelope(saved.client, sealed)) return err('connect_stale')
        return ok({ clientId: got.client_id, source: 'registered', secret, method: authMethod.data })
      } catch (e) {
        // Refused (a 4xx answer): fall through. An outage, our own stop or an unreadable answer ends the start.
        const refused = e instanceof RegistrationRejectedError && seen.status >= 400 && seen.status < 500
        if (!refused) return e instanceof FlowStop ? stopAnswer(e.code) : thrownAnswer(e instanceof OAuthError)
      }
    }
  }
  // 3. Our ID page, unless the authorize address already turned it away.
  const page = clientIdPage(ctx.connectReturn())
  if (!pageRefused && (md as { client_id_metadata_document_supported?: unknown }).client_id_metadata_document_supported === true && page !== null) {
    return ok({ clientId: page, source: 'cimd', secret: null, method: 'none' })
  }
  // 4. The app registered by hand.
  if (clients.app !== null) return ok({ clientId: clients.app.clientId, source: 'app', secret: clients.app.clientSecret, method: null })
  // A server that turns our ID page away and takes no registration lets in only the clients it approved: the person is
  // told that, rather than asked for an app's ID and secret.
  return refuse(pageRefused ? 'client_not_accepted' : 'no_client')
}

/** The OAuth errors an authorize address answers when it refuses the client itself (RFC 6749 section 4.1.2.1). */
const CLIENT_REFUSALS: ReadonlySet<unknown> = new Set(['invalid_client', 'unauthorized_client', 'invalid_request'])
/** An error answer is a few hundred bytes; anything bigger is a page, not a refusal. */
const PREFLIGHT_MAX_BYTES = 8 * 1024

/**
 * Whether the authorize address refuses our ID page before anyone signs in: one GET with no credential and no cookie,
 * through the binding's own `authorize` destination, no redirect followed. True only for a 400 or 401 whose JSON names
 * a client refusal. A redirect to a login page, a page, a firewall's 403 or a failed hop proves nothing, and the start
 * goes on as it would have. Nothing from the answer is kept or logged.
 */
async function pageTurnedAway(send: GuardedSend, url: string, still: () => boolean): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new DOMException('deadline', 'TimeoutError')), TOKEN_TIMEOUT_MS)
  try {
    const hop = await send({ purpose: 'authorize', url, cls: 'none', method: 'GET', headers: { Accept: 'application/json' }, signal: controller.signal, lastCheck: still })
    if (!hop.ok) return false
    const res = hop.response
    if (res.status !== 400 && res.status !== 401) {
      await res.body?.cancel().catch(() => {})
      return false
    }
    const text = await cappedText(res, PREFLIGHT_MAX_BYTES, () => {
      throw new FlowStop('refused:answer_too_large')
    })
    const body: unknown = JSON.parse(text)
    return typeof body === 'object' && body !== null && CLIENT_REFUSALS.has((body as { error?: unknown }).error)
  } catch {
    // Too big, cut off or not JSON: not a client refusal, so the start goes on.
    return false
  } finally {
    clearTimeout(timer)
  }
}

// ---------- the return leg ----------

/** What the return leg runs over, inside the connection's object (signin/core.ts builds it). */
export type ReturnHost = {
  read(): ConnectionRecord | null
  /** One synchronous re-read, change and put; the change answers null to write nothing. */
  update(change: (r: ConnectionRecord) => ConnectionRecord | null): ConnectionRecord | null
  now(): number
  keyring(): Promise<KeyRingResult>
  /** The guarded sender over the record's destinations as they are at each send. */
  send: GuardedSend
  /**
   * A guarded sender over destinations captured now: staged tokens are revoked at the binding the sign-in used,
   * even after a remove (no record) or a rebind (another server's addresses) lands mid-flow.
   */
  revokeSend(destinations: ConnectionDestinations): GuardedSend
  timeoutMs?: number
  /** The policies this deployment turns on (manifests/index.ts `enabledPolicies`): the tools the sign-in's list hides. Absent: none. */
  policies?(): Promise<readonly string[]>
}

/** The record still holds the generation the sign-in started under (a disconnect, rebind or remove moves it). */
const stillPending = (r: ConnectionRecord | null, item: ConnectionSignInItem): r is ConnectionRecord =>
  r !== null && r.generation === item.generation && r.binding.path === 'signin' && r.binding.destinations !== null && sameAddress(r.binding.destinations.token, item.token)

/**
 * A sign-in saved: a new generation (a new login; every tool keeps its confirm and mode, record.ts `confirmHolds`), no
 * inherited error. `live` again at once when a confirm holds (`stateAfter`), else
 * `needs_review`. The old login's list goes; the caller stores the one this login's check read (connections/check.ts
 * `withCheckedList`), so the agent is listed this login's tools at once. With none (an unsure check), the first call
 * reads the list first (snapshot.ts `callFresh`).
 * On a record holding no login, a new connect time (`signedInAtMs`), later than the last; over a live login, the same.
 */
export function signedIn(r: ConnectionRecord, token: Envelope, refresh: Envelope | null, nowMs: number): ConnectionRecord {
  const signedInAtMs = r.token === null ? Math.max(nowMs, connectTimeOf(r) + 1) : connectTimeOf(r)
  const next: ConnectionRecord = { ...r, token, refresh, generation: r.generation + 1, list: null, state: 'needs_review', lastError: null, signedInAtMs }
  return { ...next, state: stateAfter(next) }
}

/**
 * A sign-in that ended refused, on a connection that holds no login yet: the refusal is kept as the connection's last
 * error, so the Tools list says "Didn't connect" and why instead of "Finish connecting" for ever. A live login is left
 * alone (a refused second sign-in never marks the one that works), and so is a record that moved on (`stillPending`).
 */
function noteRefusedSignIn(host: ReturnHost, item: ConnectionSignInItem, code: HubErrorCode = 'connect_refused'): void {
  host.update(r => (stillPending(r, item) && r.token === null ? { ...r, lastError: { code, atMs: host.now() } } : null))
}

/** The refusals a person's own sign-in can end in, as the record keeps them (`noteRefusedSignIn`); a stale or key fault is not one. */
const KEPT_REFUSALS: ReadonlySet<HubErrorCode> = new Set<HubErrorCode>(['connect_refused', 'client_fault'])

/**
 * The error reply (`?error=`): its `iss` is checked, and the refusal is logged and kept on a connection that holds no
 * login (`noteRefusedSignIn`). The reply's text is never used or kept. Answers the account so the product can say the
 * sign-in was refused.
 */
export function failSignIn(host: ReturnHost, item: ConnectionSignInItem, iss: readonly string[] | null): HubResult<{ accountId: string }> {
  const bad = issRefusal(item, iss)
  log('connect_complete', { accountId: item.accountId, memberId: item.memberId, code: bad ? 'issuer_mismatch' : 'connect_refused' })
  noteRefusedSignIn(host, item)
  return bad ?? ok({ accountId: item.accountId })
}

/** The success reply: `iss`, the code exchange, the check with the staged tokens, then the save. A refusal is kept on the record. */
export async function completeSignIn(host: ReturnHost, item: ConnectionSignInItem, back: { code: string; iss: readonly string[] | null }): Promise<HubResult<{ accountId: string }>> {
  const result = await finishSignIn(host, item, back)
  if (!result.ok && KEPT_REFUSALS.has(result.error.code)) noteRefusedSignIn(host, item, result.error.code)
  return result
}

async function finishSignIn(host: ReturnHost, item: ConnectionSignInItem, back: { code: string; iss: readonly string[] | null }): Promise<HubResult<{ accountId: string }>> {
  const bad = issRefusal(item, back.iss)
  if (bad) return bad
  const r0 = host.read()
  if (!stillPending(r0, item)) return err('connect_stale')
  const ringResult = await host.keyring()
  if (!ringResult.ok) return err('key_unavailable')
  const ring = ringResult.ring
  const verifier = await open(ring, item.accountId, 'pkce', item.pkce)
  if (!verifier.ok) return err('key_unavailable')
  const clients = await storedClients(ring, r0)
  if (clients === null) return err('key_unavailable')
  const client = clientOf(item.clientSource, item.clientId, clients)
  if (client === null) return err('connect_stale')
  // Every hop stops once the record moves.
  const still = () => stillPending(host.read(), item)

  let tokens: OAuthTokens
  const tokenErrors: TokenErrorTracker = { last: null }
  try {
    tokens = await exchangeAuthorization(item.issuer, {
      metadata: boundMetadata(item),
      clientInformation: clientInfo(client.clientId, client.secret, client.method),
      authorizationCode: back.code,
      ...(back.iss !== null ? { iss: back.iss[0]! } : {}),
      codeVerifier: verifier.plaintext,
      redirectUri: item.redirectUri,
      ...(item.omitResource ? {} : { resource: item.resource }),
      fetchFn: fetchOver(host.send, 'token', 'code', still, undefined, tokenErrors),
    })
  } catch (e) {
    if (e instanceof FlowStop) return stopAnswer(e.code)
    if (tokenErrors.last !== null) {
      const classified = classifyCodeExchange(tokenErrors.last)
      // The token endpoint refused a client we registered: the next sign-in registers again, never reuses it.
      if (classified.code === 'client_fault' && (client.source === 'saved' || client.source === 'registered')) await forgetRegistration(host, ring, item, client.clientId)
      if (classified.code === 'connect_refused') return refuse(classified.reason)
      return err(classified.code, undefined, 'retryAfterMs' in classified ? classified.retryAfterMs : undefined)
    }
    return thrownAnswer(e instanceof OAuthError)
  }
  // The live-token rule: a server may hand back the very token the connection holds now (Slack does when a person
  // consents again while the old token is still good). A refused sign-in never revokes that one: it would cut off the
  // login the connection still runs on. A live token that can't be read now is not known, so the staged one goes.
  const liveTokens = async (): Promise<Set<string>> => {
    const r = host.read() ?? r0
    const live = new Set<string>()
    const login = r.token === null ? null : await openJson(ring, r.accountId, 'token', r.token, LoginSchema)
    if (login !== null) live.add(login.accessToken)
    const refresh = r.refresh === null ? null : await open(ring, r.accountId, 'refresh', r.refresh)
    if (refresh?.ok) live.add(refresh.plaintext)
    return live
  }
  const drop = async (result: HubResult<never>): Promise<HubResult<never>> => {
    const live = await liveTokens()
    const staged = [tokens.refresh_token ?? null, tokens.access_token].map(t => (t !== null && live.has(t) ? null : t))
    if (staged.every(t => t === null)) return result
    const revoked = await revokeTokens(host.revokeSend(r0.binding.destinations!), r0.binding.destinations!.revoke, client, item.authMethods, staged, await bearerRevokeFor(r0.binding.destinations))
    if (!revoked) log('revoke_failed', { accountId: item.accountId, generation: item.generation })
    return result
  }
  // E2: accept any token_type except DPoP (we never send DPoP proofs).
  if (isDpopTokenType(tokens.token_type)) return drop(refuse('signin_refused'))
  // E3 & E4: absent/null scope means it granted what was asked; comma-separated scopes were normalised in normalise.ts.
  const granted = tokens.scope === undefined ? item.scopes : parseGrantedScopes(tokens.scope)
  // A reviewed server whose manifest pins the scopes asked (they are `item.scopes`, manifests/index.ts `scopesOf`) is
  // held to exactly them: a grant that carries less, or more (a DM's `im:history`, a scope a policy since turned off
  // asked), is refused and dropped, never stored. Any other server asked for everything it offers, and its consent page
  // lets the person leave some out (Mailchimp's "Send Campaigns", Customer.io's "Read sensitive profile data"): what
  // they granted is the login, the server keeps its own required ones, and a tool that needs more is refused at its
  // call (a 403 `insufficient_scope` is `scope_mismatch`, connections/call.ts).
  const manifest = manifestFor(r0.binding.destinations!.mcp, await loadManifests())
  const pinned = manifest?.scopes !== undefined
  if (pinned && (!item.scopes.every(s => granted.includes(s)) || granted.some(s => !item.scopes.includes(s)))) return drop(err('scope_mismatch'))
  // A server whose manifest pins the workspace (Slack's team, manifests/types.ts `pinTeam`): the answer must name one,
  // and the same one the connection's first sign-in named, or the sign-in is refused and dropped, never stored.
  const team = tokenErrors.team ?? null
  if (manifest?.pinTeam === true && (team === null || (r0.workspace !== undefined && r0.workspace !== team))) return drop(err('workspace_mismatch'))
  const workspace = manifest?.pinTeam === true ? team : null

  // The connection check with the staged token, while the record still holds the sign-in's generation.
  if (endpointWithSettings(r0.binding.destinations!.mcp, r0.binding.settings) === null) return drop(refuse('settings_invalid'))
  // The list this check reads is the new login's first list: stored with the sign-in below (`withCheckedList`).
  const first: { list: ListRead | null; atMs: number } = { list: null, atMs: 0 }
  const staged = async (): Promise<Listing> => {
    // A server the review pins to the 2025 protocol is never probed here, with or without the token (connections/call.ts).
    const out = await sdkListTools({ upstream: mcpUpstream(host.send, 'access_token', still), now: host.now, eras: new EraCache(), ...(host.timeoutMs !== undefined ? { timeoutMs: host.timeoutMs } : {}) }, { endpoint: r0.binding.destinations!.mcp, generation: item.generation, credential: bearer(tokens.access_token) }, manifest?.era === 'legacy' ? { era: 'legacy' } : {})
    if (!still()) return { ok: false, passthrough: { code: 'connect_stale', message: 'connect stale' } }
    if (out.kind === 'ok') {
      first.list = out
      first.atMs = host.now()
    }
    return listingOfSdk(out)
  }
  const listing = await staged()
  if (!listing.ok && ('passthrough' in listing || !UNSURE.has(listing.reason))) return drop(failureOf(listing))
  if (!listing.ok) log('connect_complete', { accountId: item.accountId, memberId: item.memberId, code: 'check_unsure', outcome: listing.reason })

  const login: SealedLogin = {
    v: 1,
    accessToken: tokens.access_token,
    expiresAtMs: typeof tokens.expires_in === 'number' && tokens.expires_in > 0 ? host.now() + tokens.expires_in * 1000 : null,
    scopes: granted,
    issuer: item.issuer,
    resource: item.resource,
    ...(item.omitResource ? { omitResource: true as const } : {}),
    clientId: client.clientId,
    clientSource: client.source,
    authMethods: item.authMethods,
  }
  const sealedToken = await seal(ring, item.accountId, 'token', JSON.stringify(login))
  const sealedRefresh = tokens.refresh_token ? await seal(ring, item.accountId, 'refresh', tokens.refresh_token) : null
  // A record holds an envelope of at most ENVELOPE_CT_MAX: a bigger token is refused here, dropped, never a thrown write.
  if (sealedToken.ct.length > ENVELOPE_CT_MAX || (sealedRefresh?.ct.length ?? 0) > ENVELOPE_CT_MAX) return drop(refuse('answer_too_large'))
  // Hashed before the save (the save is synchronous): the check's list, as a list call would store it. The check lists the
  // bare endpoint (its sender is bound to it); calls list it with a known server's `plain_tools` query (call.ts), so the
  // check's list is stored only when the two are the same address. Else the first call lists.
  const mcp = r0.binding.destinations!.mcp
  const checked = first.list === null || endpointWithSettings(mcp, r0.binding.settings) !== mcp ? null : await checkedList(r0, first.list, (await host.policies?.()) ?? [], first.atMs)
  // Saved in one synchronous step, only while nothing moved.
  const saved = host.update(r => {
    if (!stillPending(r, item)) return null
    const next = { ...signedIn(r, sealedToken, sealedRefresh, host.now()), clientSource: client.source }
    if (workspace === null) return withCheckedList(next, checked)
    // Read again at the save: a pin another sign-in set meanwhile holds this one too.
    return r.workspace === undefined || r.workspace === workspace ? withCheckedList({ ...next, workspace }, checked) : null
  })
  if (!saved) return drop(err('connect_stale'))
  log('signin_grant', { accountId: item.accountId, code: 'ok', generation: saved.generation, kid: sealedToken.kid, state: saved.state })
  return ok({ accountId: item.accountId })
}

/** A first list's failures that say nothing of the staged token: the sign-in is kept, and the review lists again. */
const UNSURE: ReadonlySet<ConnectReason> = new Set<ConnectReason>(['unreachable', 'timed_out', 'rate_limited', 'server_refused', 'list_unreadable', 'answer_too_large'])

/**
 * A registration the login server no longer takes (`invalid_client` and the like at the code exchange) is dropped from
 * the record, so the next start registers again instead of failing on it forever. Only that very registration, only
 * while the record holds the clients read here; the app an Admin registered by hand is never touched.
 */
async function forgetRegistration(host: ReturnHost, ring: KeyRing, item: ConnectionSignInItem, clientId: string): Promise<void> {
  const r = host.read()
  if (r === null) return
  const clients = await storedClients(ring, r)
  if (clients === null || clients.registered?.clientId !== clientId) return
  const sealed = await seal(ring, r.accountId, 'client', JSON.stringify({ ...clients, registered: null } satisfies StoredClients))
  const saved = host.update(x => (sameEnvelope(x.client, r.client) ? { ...x, client: sealed } : null))
  log('connect_complete', { accountId: item.accountId, memberId: item.memberId, code: saved ? 'registration_dropped' : 'registration_kept' })
}

// ---------- revocation (the `revoke` hook, and dropped staged tokens) ----------

/** A bearer revocation's answer (Slack's `auth.revoke`): `{ ok: true }`, read up to a small cap. */
async function bearerRevoked(response: Response): Promise<boolean> {
  const text = await response.text().catch(() => '')
  return text.length <= 4096 && jsonObject(text)?.ok === true
}

/** Whether the binding's revocation address is the bearer one a reviewed manifest names (manifests/types.ts `bearerRevoke`). */
async function bearerRevokeFor(destinations: ConnectionDestinations | null): Promise<boolean> {
  if (destinations === null || destinations.revoke === null) return false
  const named = manifestFor(destinations.mcp, await loadManifests())?.bearerRevoke
  return named !== undefined && hrefOf(named) === hrefOf(destinations.revoke)
}

/**
 * RFC 7009, best effort: each token in turn (a refresh token first), with the client's own authentication (Basic, unless
 * the client is a body one, or an app the server takes only in the body), each under our deadline (a revocation
 * address that never answers can't hold a remove, a disconnect or a dropped sign-in).
 */
async function revokeTokens(send: GuardedSend, at: string | null, client: Chosen, authMethods: readonly string[], tokens: (string | null)[], bearer: boolean): Promise<boolean> {
  if (at === null) return false
  const basic = client.method === null ? authMethods.length === 0 || authMethods.includes('client_secret_basic') : client.method === 'client_secret_basic'
  let all = true
  for (const [i, token] of tokens.entries()) {
    const isRefresh = i === 0 && tokens.length > 1
    // A bearer revocation authenticates with the token it ends, so only an access token can be sent: ending it ends
    // the grant at Slack, its refresh token with it.
    if (token === null || (bearer && isRefresh)) continue
    const form = new URLSearchParams({ token, token_type_hint: isRefresh ? 'refresh_token' : 'access_token' })
    const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }
    if (bearer) {
      // Slack's `auth.revoke` (manifests/types.ts `bearerRevoke`): the token itself authenticates, as a bearer.
      form.delete('token')
      headers.Authorization = `Bearer ${token}`
    } else if (client.secret !== null && basic) headers.Authorization = `Basic ${btoa(`${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.secret)}`)}`
    else {
      form.set('client_id', client.clientId)
      if (client.secret !== null) form.set('client_secret', client.secret)
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new DOMException('deadline', 'TimeoutError')), TOKEN_TIMEOUT_MS)
    try {
      const hop = await send({ purpose: 'revoke', url: at, cls: 'revocation', method: 'POST', headers, body: form.toString(), signal: controller.signal })
      if (!hop.ok || hop.response.status !== 200) all = false
      // Slack answers 200 to a refusal too: only `{ ok: true }` is a revocation.
      else if (bearer && !(await bearerRevoked(hop.response))) all = false
      if (hop.ok) await hop.response.body?.cancel().catch(() => {})
    } catch {
      all = false
    } finally {
      clearTimeout(timer)
    }
  }
  return all
}

/** The `revoke` hook: what a remove or a disconnect took out of the record. True only on a clear yes for each. */
export async function revokeSignIn(ctx: RevokeContext): Promise<boolean> {
  const { token, refresh, client } = ctx.captured
  if (token === null && refresh === null) return true
  const ringResult = await ctx.keyring()
  if (!ringResult.ok || token === null) return false
  const ring = ringResult.ring
  const login = await openJson(ring, ctx.accountId, 'token', token, LoginSchema)
  const clients = await storedClients(ring, { accountId: ctx.accountId, client })
  if (login === null || clients === null) return false
  const chosen = clientOf(login.clientSource, login.clientId, clients)
  if (chosen === null) return false
  const refreshed = refresh === null ? null : await open(ring, ctx.accountId, 'refresh', refresh)
  if (refreshed !== null && !refreshed.ok) return false
  return revokeTokens(ctx.send, ctx.binding.destinations?.revoke ?? null, chosen, login.authMethods, [refreshed?.plaintext ?? null, login.accessToken], await bearerRevokeFor(ctx.binding.destinations ?? null))
}

// ---------- the credential for a call (the `credentialFor` hook, sign-in path) ----------

/** `unreadable`: how many answers in a row couldn't be read (absent: the last failure wasn't one). */
export type RenewalBackoff = { failures: number; notBeforeMs: number; code: HubErrorCode; unreadable?: number }

/** A renewed access token and the envelope it was saved in. */
type Renewed = { accessToken: string; token: Envelope }

/** Per-SignInCore single-flight and backoff state for OAuth renewals. */
export type RenewalTracker = {
  inflight: Map<string, Promise<HubResult<Renewed>>>
  backoff: Map<string, RenewalBackoff>
}

export const createRenewalTracker = (): RenewalTracker => ({ inflight: new Map(), backoff: new Map() })

/** A renewal saved: the same generation, so the tools' confirms hold. Clears `lastError` only when it was a renewal `client_fault` (never erases the list-refresh failure). */
export function renewed(r: ConnectionRecord, token: Envelope, refresh: Envelope): ConnectionRecord {
  return { ...r, token, refresh, ...(r.lastError?.code === 'client_fault' ? { lastError: null } : {}) }
}

/** The grant is over (E7 ended-grant code): both tokens dropped, `sign_in_again`. A person signs in again (a new generation then). */
export function loginEnded(r: ConnectionRecord): ConnectionRecord {
  // The card says "Sign in again": an error kept from before would sit beside it and explain nothing.
  return { ...r, token: null, refresh: null, state: 'sign_in_again', lastError: null }
}

/**
 * A login no renewal can bring back, ended where the hub finds it (`sign_in_again`, "Sign in again"): otherwise each
 * refresh only records a failed list, and the tool reads as a server that isn't answering. Only while the record holds
 * the same login; a new sign-in meanwhile is left alone.
 */
function endedHere(ctx: Pick<CredentialForContext, 'update'>, r: ConnectionRecord): HubResult<never> {
  ctx.update(x => (x.generation === r.generation && x.token !== null ? loginEnded(x) : null))
  log('signin_grant', { accountId: r.accountId, code: 'credentials_rejected', generation: r.generation, state: 'sign_in_again' })
  return err('credentials_rejected')
}

/**
 * `afterCall`, first: the server answered 401 to a login that holds no refresh token (revoked, or expired before it
 * said), so nothing renews it and the login ends, as a refused key does (key.ts `endKeyAfter`). A login with a refresh
 * token is left as it is here: the call renewed it once already and sent again, and a refusal of that renewed token
 * ended the login there (`endRenewedLogin`). One synchronous commit under the call's fence; broken fence, nothing written.
 */
export function endLoginAfter(ctx: Pick<AfterCallContext, 'record' | 'result' | 'commit'>): void {
  const r = ctx.record
  if (r.binding.transport !== 'https' || r.binding.path !== 'signin' || r.token === null || r.refresh !== null) return
  if (ctx.result.ok || ctx.result.error.code !== 'credentials_rejected') return
  if (ctx.commit(x => (x.token === null || x.refresh !== null ? x : loginEnded(x))) === null) return
  log('signin_grant', { accountId: r.accountId, code: 'credentials_rejected', generation: r.generation, state: 'sign_in_again' })
}

/**
 * The server refused the token renewed for this very call too (call.ts `renewingOn401`, sending a list or handshake
 * again): the grant renews but the server no longer takes it (it ended the session at its end), so no renewal brings
 * the login back and it ends (`sign_in_again`), rather than each list failing and the tool reading as a server that
 * isn't answering. Only while the record still holds that token: another renewal or a new sign-in meanwhile is left
 * alone. Under the call's fence, synchronously; broken fence, nothing written.
 */
export function endRenewedLogin(commit: (change: (r: ConnectionRecord) => ConnectionRecord) => ConnectionRecord | null, refused: Envelope): void {
  let ended = false
  const saved = commit(x => {
    if (x.binding.path !== 'signin' || x.token === null || !sameEnvelope(x.token, refused)) return x
    ended = true
    return loginEnded(x)
  })
  if (saved === null || !ended) return
  log('signin_grant', { accountId: saved.accountId, code: 'credentials_rejected', generation: saved.generation, state: 'sign_in_again' })
}

/** The access token for a call, renewed first when it is expired or about to be, or the server just refused it. Never logged or answered. */
export async function signInCredential(ctx: CredentialForContext): Promise<HubResult<{ credential: McpCredential; cls: 'access_token'; token: Envelope }>> {
  const ringResult = await ctx.keyring()
  if (!ringResult.ok) return err('key_unavailable')
  // The record as it is now, not as the call started: a renewal or a key rotation that landed meanwhile is read,
  // so a stale caller neither renews a second time nor works from an envelope that was re-sealed.
  let r = ctx.read() ?? ctx.record
  let login: SealedLogin | null = null
  for (let attempt = 0; attempt < 2; attempt++) {
    r = ctx.read() ?? ctx.record
    if (r.token === null) return err(r.state === 'sign_in_again' ? 'credentials_rejected' : 'not_configured')
    const opened = r.token
    login = await openJson(ringResult.ring, r.accountId, 'token', opened, LoginSchema)
    if (login === null) return err('key_unavailable')
    if (sameEnvelope(ctx.read()?.token ?? null, opened)) break
    login = null
  }
  if (login === null) return err('connect_stale')
  // The server refused this very token (revoked, or expired before it said): it is due whatever its expiry says. A token
  // renewed since that 401 is used as it is, so calls refused together renew once.
  const refused = ctx.rejected !== undefined && sameEnvelope(r.token, ctx.rejected)
  if (!refused && (login.expiresAtMs === null || ctx.nowMs < login.expiresAtMs - RENEW_MARGIN_MS)) return ok({ credential: bearer(login.accessToken), cls: 'access_token', token: r.token! })
  // Expired with nothing to renew it: only a person signing in again brings it back.
  if (r.refresh === null) return endedHere(ctx, r)
  const tracker = ctx.renewal
  const key = renewalKey(r)
  // Backoff after a transient renewal failure (5xx, 429, timeout): keep old credential intact and wait until due.
  const waiting = tracker.backoff.get(key)
  if (waiting && ctx.nowMs < waiting.notBeforeMs) return err(waiting.code, undefined, waiting.notBeforeMs - ctx.nowMs)
  // Single flight: every call on this object that needs a renewal awaits the same one.
  let p = tracker.inflight.get(key)
  if (!p) {
    p = renew(ctx, r, login, ringResult.ring, tracker, key).finally(() => tracker.inflight.delete(key))
    tracker.inflight.set(key, p)
  }
  const at = await p
  return at.ok ? ok({ credential: bearer(at.value.accessToken), cls: 'access_token', token: at.value.token }) : at
}

async function renew(ctx: CredentialForContext, r: ConnectionRecord, login: SealedLogin, ring: KeyRing, tracker: RenewalTracker, key: string): Promise<HubResult<Renewed>> {
  const d = r.binding.destinations
  if (d === null || d.token === null || d.authorize === null || r.refresh === null) return err('not_configured')
  // As a sign-in's start holds it, for a login made before: it ends here, with nothing sent.
  if (mixedLoginServer({ mcp: d.mcp, issuer: d.issuer ?? login.issuer, authorize: d.authorize, token: d.token })) return endedHere(ctx, r)
  const refresh = await open(ring, r.accountId, 'refresh', r.refresh)
  const clients = await storedClients(ring, r)
  if (!refresh.ok || clients === null) return err('key_unavailable')
  const client = clientOf(login.clientSource, login.clientId, clients)
  // The client this login renews with is gone (a later sign-in, abandoned, replaced the saved registration).
  if (client === null) return endedHere(ctx, r)
  // Written only while the record holds the same login (a disconnect or a new sign-in moves the generation; an ended
  // login has no tokens). Not the very envelopes: a key rotation re-seals them in place, and losing a rotated refresh
  // token to that would end the login at the next renewal.
  const same = (x: ConnectionRecord) => x.generation === r.generation && x.token !== null && x.refresh !== null
  const still = () => {
    const x = ctx.read()
    return x !== null && same(x)
  }
  let tokens: OAuthTokens
  const tokenErrors: TokenErrorTracker = { last: null }
  try {
    tokens = await refreshAuthorization(login.issuer, {
      metadata: boundMetadata({ issuer: login.issuer, authorize: d.authorize, token: d.token, authMethods: login.authMethods }),
      clientInformation: clientInfo(client.clientId, client.secret, client.method),
      refreshToken: refresh.plaintext,
      ...(login.omitResource ? {} : { resource: login.resource }),
      fetchFn: fetchOver(ctx.send, 'token', 'refresh_token', still, undefined, tokenErrors),
    })
  } catch (e) {
    if (e instanceof FlowStop && e.code === 'connect_stale') return err('connect_stale')
    const evidence =
      e instanceof FlowStop
        ? { status: 0, error: null }
        : tokenErrors.last !== null
          ? tokenErrors.last
          : { status: 0, error: e instanceof OAuthError ? e.code : null }
    const outcome = classifyRenewal(evidence)
    if (outcome.kind === 'ended') {
      tracker.backoff.delete(key)
      ctx.update(x => (same(x) ? loginEnded(x) : null))
      log('signin_grant', { accountId: r.accountId, code: 'credentials_rejected', generation: r.generation, state: 'sign_in_again' })
      return err('credentials_rejected')
    }
    if (outcome.kind === 'client_fault' && isClientFaultError(evidence.error) && (login.clientSource === 'registered' || login.clientSource === 'saved')) {
      // A client we registered that the token endpoint refuses by name (`invalid_client` and its provider aliases) is
      // gone on its side: no renewal will ever work with it. The registration is dropped (so the next sign-in registers
      // again) and the login ends: "Sign in again". A bare 401 (a proxy's page, no code) proves nothing: it backs off below.
      tracker.backoff.delete(key)
      const forgotten = clients.registered?.clientId === login.clientId
        ? await seal(ring, r.accountId, 'client', JSON.stringify({ ...clients, registered: null } satisfies StoredClients))
        : null
      let dropped = false
      ctx.update(x => {
        if (!same(x)) return null
        dropped = forgotten !== null && sameEnvelope(x.client, r.client)
        return { ...loginEnded(x), ...(dropped ? { client: forgotten! } : {}) }
      })
      log('signin_grant', { accountId: r.accountId, code: dropped ? 'registration_dropped' : 'registration_kept', generation: r.generation, state: 'sign_in_again' })
      return err('credentials_rejected')
    }
    // Kept: the old credential stays intact, and the next try backs off so repeated calls don't hammer the token endpoint.
    const prior = tracker.backoff.get(key)
    const unreadable = isUnreadableRenewal(evidence) ? (prior?.unreadable ?? 0) + 1 : 0
    if (unreadable >= UNREADABLE_RENEWAL_CAP) {
      tracker.backoff.delete(key)
      return endedHere(ctx, r)
    }
    const failures = (prior?.failures ?? 0) + 1
    const waitMs = renewalBackoffMs(failures, outcome.kind === 'retry' ? outcome.retryAfterMs : undefined)
    tracker.backoff.set(key, { failures, notBeforeMs: ctx.nowMs + waitMs, code: outcome.code, ...(unreadable > 0 ? { unreadable } : {}) })
    if (outcome.kind === 'client_fault') {
      // E6 / E7: a fault with our ID page or an Admin's own app keeps the connection live (the app's secret can be
      // fixed) and is shown on the record. A temporary failure never is: `lastError` is the tool-list refresh's.
      ctx.update(x => (same(x) && (x.lastError === null || x.lastError.code === 'client_fault') ? { ...x, lastError: { code: 'client_fault', atMs: ctx.nowMs } } : null))
    }
    log('signin_grant', { accountId: r.accountId, code: outcome.code, generation: r.generation, state: r.state })
    return err(outcome.code, undefined, waitMs)
  }
  if (isDpopTokenType(tokens.token_type)) return err('upstream_rejected')
  const next: SealedLogin = {
    ...login,
    accessToken: tokens.access_token,
    expiresAtMs: typeof tokens.expires_in === 'number' && tokens.expires_in > 0 ? ctx.nowMs + tokens.expires_in * 1000 : null,
    scopes: tokens.scope === undefined ? login.scopes : parseGrantedScopes(tokens.scope),
  }
  const sealedToken = await seal(ring, r.accountId, 'token', JSON.stringify(next))
  const sealedRefresh = await seal(ring, r.accountId, 'refresh', tokens.refresh_token ?? refresh.plaintext)
  if (sealedToken.ct.length > ENVELOPE_CT_MAX || sealedRefresh.ct.length > ENVELOPE_CT_MAX) return err('upstream_rejected')
  const saved = ctx.update(x => (same(x) ? renewed(x, sealedToken, sealedRefresh) : null))
  if (!saved) return err('connect_stale')
  tracker.backoff.delete(key)
  log('signin_grant', { accountId: r.accountId, code: 'ok', generation: saved.generation, kid: sealedToken.kid, state: saved.state })
  return ok({ accessToken: tokens.access_token, token: sealedToken })
}
