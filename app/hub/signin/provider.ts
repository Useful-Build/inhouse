// The read provider a client credentials account signs in and reads through. The core owns this
// interface; a pack's connector module carries its `provider` (connectors/index.ts's list), and signin.ts hands it to
// SignInCore through SignInDeps. The core never imports a provider's file.
import type { CardStockFacts, CardStockIds, HubErrorCode, HubResult } from '../index/contract.js'

/** The hub's one way out to an upstream (signin.ts `upstreamFor`; tests pass their own). */
export type Upstream = (req: Request) => Promise<Response>

/** The fixed detail SignIn.query answers with (`invalid_args: field not allowed`) when a document fails the provider's field check. */
export const FIELD_NOT_ALLOWED = 'field not allowed'

/**
 * A client credentials account's settings, as the provider reads them from the hub's env. `shop` is the one pinned
 * store (the core keeps the store pin, N84: signin.ts swaps it for a test shop's in the test build).
 */
export type ClientCredentialsConfig = { shop: string; clientId: string; clientSecret: string }

export type GrantOk = { ok: true; accessToken: string; scope: string | undefined; expiresAtMs: number; startMs: number }
export type GrantFail = { ok: false; code: Extract<HubErrorCode, 'upstream_unavailable' | 'credentials_rejected'> }

export type ReadOutcome = { kind: 'unauthorized' } | { kind: 'result'; result: HubResult<{ data: unknown }> }

/**
 * A read the provider writes itself, by name, from checked arguments: never a caller's document, so it may select what
 * the field allowlist refuses any script. `blocked`: it reads customer details and the call may not.
 */
export type ProtectedRead = { ok: true; document: string; variables: Record<string, unknown> } | { ok: false; why: 'unknown' | 'args' | 'blocked' }

export type ReadProvider = {
  /** This deployment's settings from the hub's env. Null: not configured. */
  readConfig(env: Env): ClientCredentialsConfig | null
  /** The API versions a read may name; any other is `invalid_args` before anything else runs. */
  apiVersion: RegExp
  /** The field and argument allowlist every read document passes before a token is opened. */
  checkFields(document: string, variables: Record<string, unknown> | undefined): { ok: boolean }
  /**
   * The read as it is sent, after `checkFields` passed it: a provider whose search reads a bound coarser than the
   * script wrote widens it here, so the read only ever returns more than asked, never less.
   */
  prepareRead(document: string, variables: Record<string, unknown> | undefined): { document: string; variables: Record<string, unknown> | undefined }
  /** The provider's own fixed read of the names a stock card shows. Never a caller's document, so `checkFields` isn't asked. */
  cardStockRead(stock: CardStockIds): { document: string; variables: Record<string, unknown>; apiVersion: string }
  /** The names that read answered, or null when it doesn't read. */
  readCardStock(stock: CardStockIds, data: unknown): CardStockFacts | null
  /**
   * One of the provider's own fixed reads (`ProtectedRead`). `customerDetails`: whether this call may read a customer's
   * name and email; a read that selects them is `blocked` without it.
   */
  protectedRead(name: string, args: unknown, policy: { customerDetails: boolean }): ProtectedRead
  /** The client credentials grant. Never throws on an upstream answer. */
  requestGrant(upstream: Upstream, config: ClientCredentialsConfig, nowMs: () => number): Promise<GrantOk | GrantFail>
  /** One read with the access token. Never throws on an upstream answer; a 401 is `unauthorized`, re-sent once by the core. */
  sendRead(
    upstream: Upstream,
    config: ClientCredentialsConfig,
    token: string,
    apiVersion: string,
    document: string,
    variables: Record<string, unknown> | undefined,
  ): Promise<ReadOutcome>
}
