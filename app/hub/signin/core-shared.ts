// SignInCore's types, constants and helpers, shared by its layers. core.ts is the entry and re-exports what it exported before.
import type { AccountStatus, HubErrorCode, Instant, SignInState } from '../index/contract'
import type { Random } from '../oauth/protocol'
import type { Envelope } from '../crypto/envelope'
import type { KeyRingResult } from '../crypto/keyring'
import type { ClientCredentialsConfig, ReadProvider, Upstream } from './provider'
import { CONNECTION_ACCOUNT_ID } from '../index/schemas'
import type { ConnectorTransport } from '../connections/call'
import type { ConnectionHooks, ObjectOps } from '../connections/hooks'
import type { ResolvePublic } from '../connections/destinations'
import type { ReturnConfig } from '../oauth/flow'
import type { ProviderProfile } from '../oauth/providers'

export type SignInRecord = {
  /**
   * 1: H0's shape (client credentials). 2: every field below written (P5 wrote it for the static OAuth accounts, gone
   * since open-tools T3b). 3 and 4 are a connection's (connections/record.ts).
   */
  v: 1 | 2
  accountId: string
  state: SignInState
  generation: number
  token: Envelope | null
  /** Always null for client credentials (a v2 record from P5 may hold one). */
  refresh: Envelope | null
  obtainedAtMs: number | null
  expiresAtMs: number | null
  scopes: string[]
  failures: number
  lastError: { code: HubErrorCode; atMs: number } | null
  // ---- P5 (p5-w1). Optional: a v1 record reads with the defaults in `normalize`. ----
  paused?: boolean
  connectedBy?: string | null
  connectedAtMs?: number | null
  revokeFailedAtMs?: number | null
}

/** A v1 or v2 record with every v2 field present (the v1 defaults filled in). */
export type SignInRecordV2 = Required<SignInRecord>

export function normalize(r: SignInRecord): SignInRecordV2 {
  return {
    paused: false,
    connectedBy: null,
    connectedAtMs: null,
    revokeFailedAtMs: null,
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
  random?: Random
  /** The hub var `APP_ORIGIN` (the brand's product origin, from the ops repo); never from a request. */
  appOrigin?: () => unknown
  /** The call's hooks (connections/hooks.ts); tests pass their own. */
  connectionHooks?: ConnectionHooks
  /** Operations inside a connection's object (connections/hooks.ts `objectOps`). */
  objectOps?: ObjectOps
  /** The DNS half of the address check (connections/destinations.ts). Absent: every name is refused (fail closed). */
  resolvePublic?: ResolvePublic
  /** A connection call's per-request deadline (the SDK's default when absent). */
  callTimeoutMs?: number
  /** The hub var `CONNECT_REDIRECT_URI`, raw (oauth/flow.ts validates). Absent: none. */
  connectReturn?: () => ReturnConfig
  /** The named provider profiles (oauth/providers/). Absent: the shipped list; only tests pass their own. */
  providerProfiles?: readonly ProviderProfile[]
  /** The built connectors this deployment carries and how to run one over the hub's loader (signin/signin.ts). Absent: none. */
  connectors?: ConnectorTransport
  /** The policies this deployment turns on for connections (manifests/index.ts `enabledPolicies`). Absent: none. */
  policies?: () => Promise<readonly string[]>
}

/** A connection's account id (`mcp:<slug>`, N35): only the connection paths serve it. */
export const isConnectionAccount = (accountId: unknown): accountId is string => typeof accountId === 'string' && CONNECTION_ACCOUNT_ID.test(accountId)

/** H0's status fields; the stub's `status` returns the full AccountStatus through `accountStatus`. */
export type CoreStatus = Omit<AccountStatus, 'paused' | 'kind' | 'connectedBy' | 'connectedAt' | 'revokeFailedAt' | 'needsReconnect'>

export type QueryRequest = {
  accountId: string
  document: string
  variables?: Record<string, unknown>
  apiVersion: string
}

/** One of the provider's own fixed reads (provider.ts `ProtectedRead`), by name. `customerDetails`: only `true` allows a read of them. */
export type ProtectedReadRequest = { accountId: string; name: string; args: unknown; apiVersion: string; customerDetails?: boolean }

export type GrantOutcome = { ok: true; generation: number } | { ok: false; code: HubErrorCode; detail?: string }

export type Acquired = { ok: true; token: string; generation: number } | { ok: false; code: HubErrorCode; detail?: string }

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
/**
 * How long a grant that lacks a scope a read needs is believed before the store is asked again: an Admin may have added
 * the permission in Shopify since, which nothing tells the hub. One minute, as above: a read refused over and over costs
 * the token endpoint at most one call a minute, whether that call gave a grant or failed, and a permission added just
 * now counts within a minute.
 */
export const SCOPE_ASK_AGAIN_MS = 60_000

export const instant = (ms: number): Instant => ({ iso: new Date(ms).toISOString(), ms })

export const usable = (r: SignInRecord | undefined, nowMs: number): boolean =>
  !!r && r.state === 'active' && r.token !== null && r.expiresAtMs !== null && nowMs < r.expiresAtMs - EXPIRY_MARGIN_MS

/** Half the token's lifetime after it was obtained (OC 12). */
export const refreshDueAt = (r: SignInRecord): number | null =>
  r.obtainedAtMs !== null && r.expiresAtMs !== null ? r.obtainedAtMs + (r.expiresAtMs - r.obtainedAtMs) / 2 : null

export const backoffFor = (failures: number): number => BACKOFF_MS[Math.min(Math.max(failures, 1), BACKOFF_MS.length) - 1]!

