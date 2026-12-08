// SignInCore's types, constants and helpers, shared by its layers. core.ts is the entry and re-exports what it exported before.
import type { AccountStatus, HubErrorCode, Instant, SignInState } from '../index/contract'
import type { McpClientConfig, McpConnectorModule } from '../registry/registry'
import { MCP_SCOPE, sameScopeSet } from '../registry/registry'
import type { Endpoints, Random } from '../oauth/protocol'
import type { Envelope } from '../crypto/envelope'
import type { KeyRingResult } from '../crypto/keyring'
import type { ClientCredentialsConfig, ReadProvider, Upstream } from './provider'
// Stage 1 M4-R1 (N35)
import { CONNECTION_ACCOUNT_ID } from '../index/schemas'
import type { ConnectorTransport } from '../connections/call'
import type { ConnectionHooks, ObjectOps } from '../connections/hooks'
import type { ResolvePublic } from '../connections/destinations'
import type { ReturnConfig } from '../oauth/flow'
import type { ProviderProfile } from '../oauth/providers'

export type SignInRecord = {
  /** 1: H0's shape (client credentials). 2: P5's OAuth records, every field below written. 3 is a connection's (connections/record.ts). */
  v: 1 | 2
  accountId: string
  state: SignInState
  generation: number
  token: Envelope | null
  refresh: Envelope | null // P5's rotating providers; null for client credentials
  obtainedAtMs: number | null
  expiresAtMs: number | null
  scopes: string[]
  failures: number
  lastError: { code: HubErrorCode; atMs: number } | null
  // ---- P5 (p5-w1). Optional: a v1 record reads with the defaults in `normalize`. ----
  kind?: 'client_credentials' | 'oauth_mcp'
  paused?: boolean
  /** Bumped only by disconnect and by a successful completeConnect. */
  connectEpoch?: number
  connectedBy?: string | null
  connectedAtMs?: number | null
  /** Slack's team id at connect. */
  workspace?: string | null
  /** A dynamic client's registration (ClientCreds as JSON), sealed under field `client`. */
  client?: Envelope | null
  /** A dynamic connector's discovered endpoints, validated against its allowed hosts. */
  endpoints?: Endpoints | null
  revokeFailedAtMs?: number | null
  /** A refresh answer was lost: the next try is the last one with this refresh token. */
  refreshUnclear?: boolean
  /** A refresh answered Retry-After: no refresh before this time (with H0's backoff, whichever is later). */
  retryAtMs?: number | null
}

/** A v1 or v2 record with every v2 field present (the v1 defaults filled in). */
export type SignInRecordV2 = Required<SignInRecord>

export function normalize(r: SignInRecord): SignInRecordV2 {
  return {
    kind: 'client_credentials',
    paused: false,
    connectEpoch: 0,
    connectedBy: null,
    connectedAtMs: null,
    workspace: null,
    client: null,
    endpoints: null,
    revokeFailedAtMs: null,
    refreshUnclear: false,
    retryAtMs: null,
    ...r,
  }
}

/** The synchronous subset of ctx.storage the core uses. */
export type SyncStore = {
  get<T>(key: string): T | undefined
  put<T>(key: string, value: T): void
  delete(key: string): boolean
  list<T>(prefix: string): Iterable<[string, T]>
  transactionSync<T>(fn: () => T): T
}

/** ctx.storage.setAlarm / deleteAlarm. The core awaits both, so a failure is seen, logged and recorded. */
export type AlarmControl = {
  set(atMs: number): Promise<void>
  delete(): Promise<void>
  /** ctx.storage.getAlarm (P5 W1's `#ensureAlarmBy`). Without it, `#ensureAlarmBy` sets the alarm unconditionally. */
  get?(): Promise<number | null>
}

/** An OAuth account's provider: its connector module and this deployment's client settings. */
export type McpProvider = { kind: 'oauth_mcp'; connector: McpConnectorModule; clientConfig: McpClientConfig }

export type ConnectorScopes = { read: readonly string[]; required: readonly string[] }

export type SignInDeps = {
  store: SyncStore
  now: () => number
  alarm: AlarmControl
  upstream: () => Promise<Upstream>
  keyring: () => Promise<KeyRingResult>
  shopify: () => ClientCredentialsConfig | null
  /** The read provider the client credentials paths grant and read through (signin/provider.ts). */
  readProvider: ReadProvider
  /** The connector's scope lists for an account, from the registry. Null: no connector names this account. */
  scopesFor: (accountId: string) => Promise<ConnectorScopes | null>
  // ---- P5 (p5-w1), optional so H0's test kits compile unchanged ----
  /** The OAuth provider for an account; null when the account isn't oauth_mcp or isn't configured. */
  provider?: (accountId: string) => Promise<McpProvider | null>
  /** The connector kind behind an account, from the registry. Absent: every account is client credentials (H0). */
  kindFor?: (accountId: string) => Promise<'client_credentials' | 'oauth_mcp' | null>
  random?: Random
  // ---- P5 (p5-w4) ----
  /** The hub var `APP_ORIGIN` (the brand's product origin, from the ops repo); never from a request. */
  appOrigin?: () => unknown
  // ---- Stage 1 M4-R1: connections ----
  /** The call's hooks (connections/hooks.ts); tests pass their own. */
  connectionHooks?: ConnectionHooks
  /** Operations inside a connection's object (connections/hooks.ts `objectOps`). */
  objectOps?: ObjectOps
  /** The DNS half of the address check (connections/destinations.ts). Absent: every name is refused (fail closed). */
  resolvePublic?: ResolvePublic
  /** A connection call's per-request deadline (the SDK's default when absent). */
  callTimeoutMs?: number
  // ---- Stage 1 M4-O1a ----
  /** The hub var `CONNECT_REDIRECT_URI`, raw (oauth/flow.ts validates). Absent: none. */
  connectReturn?: () => ReturnConfig
  // ---- Stage 1 M4-O3 ----
  /** The named provider profiles (oauth/providers/). Absent: the shipped list; only tests pass their own. */
  providerProfiles?: readonly ProviderProfile[]
  // ---- Stage 1 M4-B ----
  /** The built connectors this deployment carries and how to run one over the hub's loader (signin/signin.ts). Absent: none. */
  connectors?: ConnectorTransport
  /** The policies this deployment turns on for connections (manifests/index.ts `enabledPolicies`). Absent: none. */
  policies?: () => Promise<readonly string[]>
}

/** A connection's account id (`mcp:<slug>`, N35): only the v3 paths below serve it. */
export const isConnectionAccount = (accountId: unknown): accountId is string => typeof accountId === 'string' && CONNECTION_ACCOUNT_ID.test(accountId)

/** A pending connect (the `state`'s item). The verifier is sealed under field `pkce`. */
export type ConnectItem = {
  v: 1
  accountId: string
  memberId: string
  pkce: Envelope
  scopes: string[]
  redirectUri: string
  resource: string
  epochAtStart: number
  startedAtMs: number
}

export type McpCallRequest = { accountId: string; upstream: string; args: Record<string, unknown> }

/** H0's status fields; the stub's `status` returns the full AccountStatus through `accountStatus`. */
export type CoreStatus = Omit<AccountStatus, 'paused' | 'kind' | 'connectedBy' | 'connectedAt' | 'revokeFailedAt' | 'needsReconnect'>

export type QueryRequest = {
  accountId: string
  document: string
  variables?: Record<string, unknown>
  apiVersion: string
}

export type GrantOutcome = { ok: true; generation: number } | { ok: false; code: HubErrorCode; detail?: string }

export const RECORD = 'record'
export const PENDING = 'pending:'
/** W2's code-mode counters; swept by the same alarm (W1 owns the alarm path). */
export const COUNTER = 'cm:'
export const EXPIRY_MARGIN_MS = 60_000
export const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000] as const
export const MAX_PENDING_TTL_MS = 2 * 60 * 60_000
/** W2's counters: the day cap lives until the next UTC midnight, at most a day. */
export const MAX_COUNTER_TTL_MS = 24 * 60 * 60_000
/**
 * After credentials_rejected, reads inside this window answer the stored error without a token call. One minute: the
 * first alarm backoff step, so a fixed secret is picked up within a minute, and a run hammering a dead account costs
 * the provider's token endpoint at most one call a minute instead of one per read.
 */
export const REJECTED_COOLDOWN_MS = 60_000

export const instant = (ms: number): Instant => ({ iso: new Date(ms).toISOString(), ms })

export const usable = (r: SignInRecord | undefined, nowMs: number): boolean =>
  !!r && r.state === 'active' && r.token !== null && r.expiresAtMs !== null && nowMs < r.expiresAtMs - EXPIRY_MARGIN_MS

/** Half the token's lifetime after it was obtained (OC 12). */
export const refreshDueAt = (r: SignInRecord): number | null =>
  r.obtainedAtMs !== null && r.expiresAtMs !== null ? r.obtainedAtMs + (r.expiresAtMs - r.obtainedAtMs) / 2 : null

export const backoffFor = (failures: number): number => BACKOFF_MS[Math.min(Math.max(failures, 1), BACKOFF_MS.length) - 1]!

export async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...digest].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** Slack keeps its exact-set rule; generic OAuth only requires that granted scopes cover what was requested (N41, F4). */
export const scopesCovered = (profile: McpConnectorModule['profile'], granted: readonly string[], requested: readonly string[]): boolean =>
  profile === 'slack' ? sameScopeSet(granted, requested) : requested.every(s => granted.includes(s))

/** For an oauth_mcp record: active, a token, scopes matching its profile's rule, and not expiring within the margin. */
export const usableMcp = (r: SignInRecord, nowMs: number, requested: readonly string[], profile: McpConnectorModule['profile'] = 'slack'): boolean =>
  r.state === 'active' &&
  r.token !== null &&
  scopesCovered(profile, r.scopes, requested) &&
  (r.expiresAtMs === null || nowMs < r.expiresAtMs - EXPIRY_MARGIN_MS)

export const UPSTREAM_TOOL = /^[a-z][a-z0-9_]{0,63}$/

export type Acquired = { ok: true; token: string; generation: number } | { ok: false; code: HubErrorCode; detail?: string }

/** Scope handles for a message: handle-shaped values only, so nothing odd from an upstream rides along. */
export function describeMcpScopes(granted: readonly string[], requested: readonly string[]): string {
  const safe = (list: string[]) => list.filter(s => s.length <= 64 && MCP_SCOPE.test(s)).slice(0, 20)
  const g = new Set(granted)
  const q = new Set(requested)
  const extra = safe([...g].filter(s => !q.has(s)))
  const missing = safe([...q].filter(s => !g.has(s)))
  const parts: string[] = []
  if (extra.length) parts.push(`extra ${extra.join(',')}`)
  if (missing.length) parts.push(`missing ${missing.join(',')}`)
  return parts.join('; ')
}
