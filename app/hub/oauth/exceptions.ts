// OAuth sign-in exceptions and renewal classification (connect plan sections 6.3, 6.4, 7).
//
// Twelve ways real OAuth services differ from RFC 6749 / RFC 8414 / OAuth 2.1, and what we do (E8, E9 and E11 are
// security exceptions; tested in exceptions.test.ts and providers/rows.test.ts):
//   E1  leaves token_type out (Shopify, ClickUp, Mailchimp): treated as Bearer.
//   E2  uses its own token type (Slack's `bot`): any type is accepted but DPoP, which is refused (and, on
//       sign-in only, revoked).
//   E3  sends scope as null or not at all (Mailchimp): what was asked; on renewal, what it held.
//   E4  separates scopes by commas (GitHub): split.
//   E5  reports an error with a success status (GitHub, Slack): the answer's error is read whatever the status.
//   E6  rejects our client with its own code (GitHub, Salesforce, Dropbox): `client_fault`, as E7 for a renewal.
//   E7  refuses a renewal (Supabase Auth, GitHub, Slack, AWS Sign-In, Tesla): the renewal rule below.
//   E8  publishes its issuer as a template (Microsoft): only a named profile, with the connection's tenant, exactly.
//   E9  refuses `resource` (Microsoft v2.0): left out for a named profile, and when the server has no
//       resource metadata to name one; never retried without it otherwise.
//   E10 doesn't answer 200 at a metadata address (Apple, Atlassian): the next address in order; no redirect followed.
//   E11 sends `iss` when its issuer was derived (Google): no profile; a present `iss` is always compared exactly.
//   E12 reads the client secret only from the body (HubSpot): registration asks for client_secret_post wherever it is
//       listed; an Admin's app uses it when the server lists it without Basic.
//
// The renewal rule: a "this grant is over" refusal ends the login (`sign_in_again`), and so does a refusal by name of a
// client we registered (flow.ts drops its registration). A fault with our ID page or an Admin's app keeps the login and
// reports `client_fault`; an outage, timeout, 5xx or 429 retries later with the old credential intact. Only a long run of
// 2xx answers that can't be read ends the login (`UNREADABLE_RENEWAL_CAP`).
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
 * explicit ended-grant error code (`isEndedGrantError`). Every 5xx, 429, network error (status 0), 401 without an
 * ended-grant code, malformed body, or other 4xx keeps the login and its credentials intact. So does a `client_fault`
 * on our ID page or an Admin's app; flow.ts ends the login when it names a client we registered.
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

/** A login's renewal entry (single flight, backoff): one per account and sign-in, so a new sign-in starts with no backoff. */
export const renewalKey = (r: { accountId: string; generation: number }): string => `${r.accountId}#${r.generation}`

/**
 * Unreadable answers in a row before the login ends: the server took the request and may have rotated the refresh token,
 * so sending the old one for ever helps no one. High on purpose: under the backoff above it is at least 55 minutes of
 * nothing else, longer than a provider's page served with a 200 should last.
 */
export const UNREADABLE_RENEWAL_CAP = 15

/**
 * A 2xx with neither a token we can read nor an error. A 429, a 5xx, a timeout, a lost connection and a refusal by name
 * or status are not this: none of them may ever sign a person out through the cap.
 */
export const isUnreadableRenewal = ({ status, error }: { status: number; error: string | null }): boolean => status >= 200 && status < 300 && error === null

export function renewalBackoffMs(failures: number, retryAfterMs?: number): number {
  const base = RENEWAL_BACKOFF_MS[Math.min(Math.max(failures, 1), RENEWAL_BACKOFF_MS.length) - 1]!
  return retryAfterMs !== undefined ? Math.max(base, retryAfterMs) : base
}
