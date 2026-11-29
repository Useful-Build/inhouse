// OAuth sign-in exceptions and renewal classification (Stage 1 M4-O2, N41; connect plan sections 6.3, 6.4, 7).
//
// Twelve ways real OAuth services differ from RFC 6749 / RFC 8414 / OAuth 2.1, plus the renewal rule: only a
// "this grant is over" refusal ends a login (`sign_in_again`). A client fault keeps the login connected and reports
// `client_fault`; an outage, timeout, 5xx or 429 retries later with the old credential intact.
//
// Credit: the exceptions table (E1 to E12), the provider-specific client-rejection and ended-grant error code lists
// (E6, E7), and the renewal classification rules are carried over from Executor's
// `packages/sdk/src/implementation/oauth-protocol.ts` and `packages/sdk/src/implementation/oauth.ts`
// (commit d30f09c, release 2.0.0-beta.79; re-scanned at commit c71e513f on 2026-11-29 with no new exceptions;
// https://github.com/UsefulSoftwareCo/executor). Executor's licence notice, kept as the MIT licence asks:
//
//   MIT License
//
//   Copyright (c) 2026 Rhys Sullivan
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
//   documentation files (the "Software"), to deal in the Software without restriction, including without limitation
//   the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
//   permit persons to whom the Software is furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all copies or substantial portions of
//   the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
//   THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
//   CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
//   IN THE SOFTWARE.
import type { ConnectReason } from '../connections/reasons'
import type { HubErrorCode } from '../index/contract'
import { MICROSOFT_ENTRA_TEMPLATE_ISSUER, MICROSOFT_V2_NO_RESOURCE } from './providers/microsoft'

export type ExceptionId = 'E1' | 'E2' | 'E3' | 'E4' | 'E5' | 'E6' | 'E7' | 'E8' | 'E9' | 'E10' | 'E11' | 'E12'

export type ExceptionHandler = 'normaliser' | 'helper' | 'flow' | 'profile'

export type OAuthExceptionRow = {
  readonly id: ExceptionId
  readonly summary: string
  readonly providers: readonly string[]
  readonly reaction: string
  readonly handler: ExceptionHandler
  /** The named provider profile that handles it (oauth/providers/), only for a `profile` row. */
  readonly profile?: string
  /** A security exception (M4-O3): E8 and E9 exist only as named profiles; E11 has none and is never ignored. */
  readonly security?: true
  readonly note: string
}

/**
 * The connect plan's twelve exception rows (section 6.3).
 * M4-O2 tests and handles E1 to E7, E10 and E12 (exceptions.test.ts). E8, E9 and E11 are the three security exceptions,
 * M4-O3's (providers/rows.test.ts): E8 and E9 are the two named provider profiles (`handler: 'profile'`); E11 has no
 * profile, because v1 always compares a present `iss` (plan section 0).
 */
export const OAUTH_EXCEPTIONS: readonly OAuthExceptionRow[] = [
  {
    id: 'E1',
    summary: 'Leaves token_type out of a login answer',
    providers: ['Shopify', 'ClickUp', 'Mailchimp'],
    reaction: 'Treat it as Bearer',
    handler: 'normaliser',
    note: 'SDK OAuthTokensSchema requires token_type; normalise.ts fills "Bearer" when absent, null or blank.',
  },
  {
    id: 'E2',
    summary: 'Uses its own name for the token type',
    providers: ['Slack (bot)'],
    reaction: 'Accept any type except DPoP',
    handler: 'flow',
    note: 'SDK accepts any string; normalise.ts preserves non-DPoP types and flow.ts refuses DPoP (revoking on sign-in).',
  },
  {
    id: 'E3',
    summary: 'Sends scope as null, or not at all',
    providers: ['Mailchimp'],
    reaction: 'Granted what was asked; on renewal, what it held',
    handler: 'normaliser',
    note: 'SDK rejects scope: null (z.string().optional()); normalise.ts strips null, flow.ts falls back to asked/held scopes.',
  },
  {
    id: 'E4',
    summary: 'Returns scopes separated by commas',
    providers: ['GitHub'],
    reaction: 'Split granted scopes on the service separator',
    handler: 'normaliser',
    note: 'SDK passes scope through as a raw string; normalise.ts splits on commas/whitespace into space-separated tokens.',
  },
  {
    id: 'E5',
    summary: 'Reports an error with a success status',
    providers: ['GitHub', 'Slack'],
    reaction: 'Read the answer error whatever the status',
    handler: 'normaliser',
    note: 'normalise.ts detects error / ok:false on 2xx before the SDK parses, records the code, and returns a clean 400 error.',
  },
  {
    id: 'E6',
    summary: 'Rejects our client with its own code',
    providers: ['GitHub', 'Salesforce', 'Dropbox'],
    reaction: 'Report client_fault and keep the login',
    handler: 'flow',
    note: 'SDK surfaces unknown codes as generic OAuthError; exceptions.ts classifies provider client-rejection codes as client_fault.',
  },
  {
    id: 'E7',
    summary: 'Refuses a renewal',
    providers: ['Supabase Auth', 'GitHub', 'Slack', 'AWS Sign-In', 'Tesla'],
    reaction: 'Only ended-grant errors end the login; client faults keep it; 5xx/429 retry later with backoff',
    handler: 'flow',
    note: 'SDK helpers do not classify renewal outcomes; exceptions.ts + flow.ts enforce the three renewal classes and backoff.',
  },
  {
    id: 'E8',
    summary: 'Publishes its issuer as a template',
    providers: ['Microsoft ({tenantid})'],
    reaction: "Pinned discovery origin; the template with the connection's tenant, compared exactly",
    handler: 'profile',
    profile: MICROSOFT_ENTRA_TEMPLATE_ISSUER.id,
    security: true,
    note: 'SDK discovery refuses the template (RFC 8414 echo); providers/ skips that check only on the profile\'s one call, binds the tenant issuer and requires iss (the only tenant check on shared endpoints; real Entra completes only if it sends iss, else Stage 2\'s tid check).',
  },
  {
    id: 'E9',
    summary: 'Refuses the resource parameter',
    providers: ['Microsoft v2.0 (invalid_target)'],
    reaction: 'Leave resource out only for the named profile; a generic invalid_target is never retried without it',
    handler: 'profile',
    profile: MICROSOFT_V2_NO_RESOURCE.id,
    security: true,
    note: 'SDK sends resource whenever given; flow.ts leaves it out of authorize, code and renewal only for a listed issuer.',
  },
  {
    id: 'E10',
    summary: 'Does not answer 200 at a metadata address',
    providers: ['Apple (302 redirect)', 'Atlassian (401)'],
    reaction: 'Try the next address in the spec order; never follow a redirect',
    handler: 'helper',
    note: 'fetchOver strips Location on 3xx and body on !ok; SDK discoverAuthorizationServerMetadata falls through to OIDC.',
  },
  {
    id: 'E11',
    summary: 'Sends iss on the callback when its issuer was derived',
    providers: ['Google'],
    reaction: 'v1 always compares a present iss exactly, published or derived issuer (plan section 0)',
    handler: 'flow',
    security: true,
    note: 'No profile: flow.ts issRefusal compares a present iss exactly, advertised or not, also for E8\'s derived issuer.',
  },
  {
    id: 'E12',
    summary: 'Reads the client secret only from the request body',
    providers: ['HubSpot'],
    reaction: 'Use client_secret_post when the server lists only that; otherwise Basic',
    handler: 'helper',
    note: 'SDK selectClientAuthMethod picks client_secret_post when Basic is not listed; flow.ts uses the same rule for registration and revoke.',
  },
] as const

/**
 * Error codes meaning this account's refresh grant can never be used again (RFC 6749 section 5.2 `invalid_grant`
 * plus provider-specific codes carried over from Executor's `isEndedGrant`).
 */
export const ENDED_GRANT_ERRORS: ReadonlySet<string> = new Set([
  'invalid_grant',
  // Supabase Auth
  'refresh_token_already_used',
  'refresh_token_not_found',
  'session_expired',
  'session_not_found',
  // GitHub
  'bad_refresh_token',
  // Slack
  'invalid_refresh_token',
  'token_revoked',
  // AWS Sign-In
  'TOKEN_EXPIRED',
  'USER_CREDENTIALS_CHANGED',
  // OpenID Connect / Tesla
  'login_required',
])

/**
 * Error codes meaning the OAuth client credentials or client registration were rejected, not the user's grant
 * (RFC 6749 `invalid_client` / `unauthorized_client` plus provider codes from Executor's `isClientRejection`).
 */
export const CLIENT_FAULT_ERRORS: ReadonlySet<string> = new Set([
  'invalid_client',
  'unauthorized_client',
  // GitHub
  'incorrect_client_credentials',
  // Salesforce
  'invalid_client_id',
])

export const RATE_LIMIT_ERRORS: ReadonlySet<string> = new Set(['slow_down', 'ratelimited'])
export const UNAVAILABLE_ERRORS: ReadonlySet<string> = new Set(['server_error', 'temporarily_unavailable'])

export function isEndedGrantError(error: string | null): boolean {
  return error !== null && ENDED_GRANT_ERRORS.has(error)
}

export function isClientFaultError(error: string | null): boolean {
  if (error === null) return false
  // Dropbox prefixes descriptions onto `invalid_client: ...`
  return CLIENT_FAULT_ERRORS.has(error) || error.startsWith('invalid_client:')
}

export function isDpopTokenType(tokenType: string): boolean {
  return tokenType.trim().toLowerCase() === 'dpop'
}

/** Splits granted scopes on spaces or commas (E4), deduplicating while preserving order. */
export function parseGrantedScopes(raw: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const part of raw.split(/[\s,]+/)) {
    if (part.length === 0 || seen.has(part)) continue
    seen.add(part)
    out.push(part)
  }
  return out
}

export type RenewalOutcome =
  | { kind: 'ended'; code: 'credentials_rejected' }
  | { kind: 'client_fault'; code: 'client_fault' }
  | { kind: 'retry'; code: 'rate_limited' | 'upstream_unavailable' | 'upstream_rejected'; retryAfterMs?: number }

/**
 * Classifies a failed renewal (connect plan section 6.4, E6, E7, F2).
 *
 * Invariant: `kind === 'ended'` holds ONLY when the server answered with a non-5xx, non-429 status (200..499) and an
 * explicit ended-grant error code (`isEndedGrantError`). Every 5xx, 429, network error (status 0), client fault, 401
 * without an ended-grant code, malformed body, or other 4xx keeps the login and its credentials intact.
 */
export function classifyRenewal(input: { status: number; error: string | null; retryAfterMs?: number }): RenewalOutcome {
  const { status, error, retryAfterMs } = input
  const retry = retryAfterMs !== undefined ? { retryAfterMs } : {}
  if (status === 429 || (error !== null && RATE_LIMIT_ERRORS.has(error))) {
    return { kind: 'retry', code: 'rate_limited', ...retry }
  }
  if (status === 0 || status >= 500 || (error !== null && UNAVAILABLE_ERRORS.has(error))) {
    return { kind: 'retry', code: 'upstream_unavailable', ...retry }
  }
  if (status >= 200 && status < 500 && isEndedGrantError(error)) {
    return { kind: 'ended', code: 'credentials_rejected' }
  }
  if (isClientFaultError(error) || status === 401) {
    return { kind: 'client_fault', code: 'client_fault' }
  }
  return { kind: 'retry', code: error !== null ? 'upstream_rejected' : 'upstream_unavailable', ...retry }
}

export type CodeExchangeFailure =
  | { code: 'client_fault' }
  | { code: 'rate_limited'; retryAfterMs?: number }
  | { code: 'upstream_unavailable'; retryAfterMs?: number }
  | { code: 'connect_refused'; reason: ConnectReason }

/** Classifies a failed authorization-code exchange so E6 reports `client_fault` rather than an account refusal. */
export function classifyCodeExchange(input: { status: number; error: string | null; retryAfterMs?: number }): CodeExchangeFailure {
  const { status, error, retryAfterMs } = input
  const retry = retryAfterMs !== undefined ? { retryAfterMs } : {}
  if (status === 429 || (error !== null && RATE_LIMIT_ERRORS.has(error))) {
    return { code: 'rate_limited', ...retry }
  }
  if (status === 0 || status >= 500 || (error !== null && UNAVAILABLE_ERRORS.has(error))) {
    return { code: 'upstream_unavailable', ...retry }
  }
  if (isClientFaultError(error) || (status === 401 && !isEndedGrantError(error))) {
    return { code: 'client_fault' }
  }
  return { code: 'connect_refused', reason: 'signin_refused' }
}

/** Backoff schedule for transient renewal failures (matches SignInCore's H0 schedule). */
const RENEWAL_BACKOFF_MS = [1_000, 5_000, 30_000, 300_000] as const

export function renewalBackoffMs(failures: number, retryAfterMs?: number): number {
  const base = RENEWAL_BACKOFF_MS[Math.min(Math.max(failures, 1), RENEWAL_BACKOFF_MS.length) - 1]!
  return retryAfterMs !== undefined ? Math.max(base, retryAfterMs) : base
}

/** Maps a renewal failure to the hub error code recorded on `lastError` (never a raw upstream string). */
export function renewalErrorCode(outcome: RenewalOutcome): HubErrorCode {
  return outcome.code
}
