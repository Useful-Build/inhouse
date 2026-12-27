// Sanitising response normaliser for OAuth endpoints (connect plan section 6.3).
//
// Every answer from a login server (token, metadata, registration) is read, validated and normalised here before any
// `@modelcontextprotocol/client` helper parses it:
// - E1: missing, null or blank `token_type` is filled as `"Bearer"`.
// - E2: non-standard `token_type` (such as `"bot"`) is preserved; DPoP is left for flow.ts to refuse (and revoke).
// - E3: `scope: null` is omitted so the SDK's `z.string().optional()` accepts it and flow.ts keeps asked/held scopes.
// - E4: comma-separated `scope` is normalised to space-separated tokens.
// - E5: an error sent with a 2xx status (`{ error: "..." }` or `{ ok: false }`) is turned into a clean 400 error.
// - Raw body isolation: non-JSON bodies, `error_description`, `error_uri`, and unknown fields never reach
//   the SDK's `parseErrorResponse` (which formats `Raw body: ...` into `OAuthError.message`).
//
// Credit: the E1-E5 normalisation rules follow Executor's `packages/sdk/src/implementation/oauth-protocol.ts` and
// `oauth.ts` (commit d30f09c, re-scanned at c71e513f on 2026-11-29; MIT License, Copyright (c) 2026 Rhys Sullivan;
// full notice in `exceptions.ts`).
import { jsonObject, retryAfterMs } from './http'
import { parseGrantedScopes } from './exceptions'

export type NormalisedTokenBody = {
  access_token: string
  token_type: string
  refresh_token?: string
  expires_in?: number
  scope?: string
}

export type TokenErrorEvidence = {
  status: number
  error: string | null
  retryAfterMs?: number
}

export type NormalisedTokenResult =
  | { ok: true; body: NormalisedTokenBody }
  | ({ ok: false } & TokenErrorEvidence)

/**
 * Mutable slot passed into a token or metadata fetch so flow.ts reads status/error/Retry-After, OIDC revocation_endpoint
 * and, on a token answer that succeeded, the workspace it names (Slack's `team.id`, manifests/types.ts `pinTeam`).
 */
export type TokenErrorTracker = { last: TokenErrorEvidence | null; revocationEndpoint?: string; team?: string | null }

/** A Slack workspace (team) id. */
const TEAM_ID = /^T[A-Z0-9]{2,30}$/

/** The workspace a token answer names (Slack's top-level `team.id`), or null when it names none we can read. */
export function teamOf(text: string): string | null {
  const team = jsonObject(text)?.team
  if (typeof team !== 'object' || team === null) return null
  const id = (team as Record<string, unknown>).id
  return typeof id === 'string' && TEAM_ID.test(id) ? id : null
}

const SAFE_ERROR_TOKEN = /^[A-Za-z0-9_.:-]{1,64}$/

/** A safe OAuth error token for synthetic responses passed to the SDK; never echoes arbitrary server text. */
function safeErrorCode(error: string | null): string {
  if (error !== null && SAFE_ERROR_TOKEN.test(error)) return error
  // Dropbox sends `invalid_client: <description>`: keep only the fixed token before the colon for the SDK.
  if (error !== null && error.startsWith('invalid_client:')) return 'invalid_client'
  return 'server_error'
}

/** Seconds as a number or a numeric string; null when it is neither. */
function parseExpiresIn(raw: unknown): number | null {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+(?:\.\d+)?$/.test(raw.trim()) ? Number(raw.trim()) : NaN
  return Number.isFinite(n) ? n : null
}

/**
 * Normalises a raw HTTP answer from an OAuth token endpoint (code exchange or refresh) into either a minimal clean
 * token object or structured error evidence. Pure function over status, body text and optional Retry-After.
 */
export function normaliseTokenBody(status: number, text: string, retryMs?: number): NormalisedTokenResult {
  const retry = retryMs !== undefined ? { retryAfterMs: retryMs } : {}
  const json = jsonObject(text)
  if (!json) return { ok: false, status, error: null, ...retry }

  // E5: read an error body regardless of HTTP status (e.g. GitHub / Slack returning HTTP 200 `{ error: "..." }`).
  const rawError = typeof json.error === 'string' && json.error.trim().length > 0 ? json.error.trim() : null
  if (rawError !== null || json.ok === false || status < 200 || status >= 300) {
    return { ok: false, status, error: rawError, ...retry }
  }

  if (typeof json.access_token !== 'string' || json.access_token.length === 0) {
    return { ok: false, status, error: null, ...retry }
  }

  // E1 & E2: missing, null or blank token_type becomes "Bearer"; any other string (e.g. "bot", "DPoP") is preserved.
  let tokenType: string
  if (json.token_type === undefined || json.token_type === null) {
    tokenType = 'Bearer'
  } else if (typeof json.token_type === 'string') {
    const trimmed = json.token_type.trim()
    tokenType = trimmed.length > 0 ? trimmed : 'Bearer'
  } else {
    return { ok: false, status, error: null, ...retry }
  }

  // E3 & E4: omit null/absent scope; normalise comma-separated scopes to space-separated tokens.
  let scope: string | undefined
  if (json.scope !== undefined && json.scope !== null) {
    if (typeof json.scope !== 'string') return { ok: false, status, error: null, ...retry }
    scope = parseGrantedScopes(json.scope).join(' ')
  }

  // Absent or null says nothing. A value we can't read is refused: dropped, the token would read as never expiring, or
  // the old refresh token would be kept after the server replaced it.
  const rawRefresh = json.refresh_token ?? undefined
  if (rawRefresh !== undefined && typeof rawRefresh !== 'string') return { ok: false, status, error: null, ...retry }
  const refreshToken = rawRefresh !== undefined && rawRefresh.length > 0 ? rawRefresh : undefined
  const rawExpires = json.expires_in ?? undefined
  const seconds = rawExpires === undefined ? undefined : parseExpiresIn(rawExpires)
  if (seconds === null) return { ok: false, status, error: null, ...retry }
  const expiresIn = seconds !== undefined && seconds > 0 ? seconds : undefined

  return {
    ok: true,
    body: {
      access_token: json.access_token,
      token_type: tokenType,
      ...(refreshToken !== undefined ? { refresh_token: refreshToken } : {}),
      ...(expiresIn !== undefined ? { expires_in: expiresIn } : {}),
      ...(scope !== undefined ? { scope } : {}),
    },
  }
}

/**
 * Turns a raw token-endpoint answer into a clean Response the SDK can parse without ever seeing raw server text,
 * `error_description`, non-JSON payloads, or unnormalised E1/E3/E4/E5 quirks.
 */
export function sanitiseTokenResponse(status: number, text: string, headers: Headers, tracker?: TokenErrorTracker): Response {
  const retryMs = headers.get('retry-after') !== null ? retryAfterMs(headers) : undefined
  const out = normaliseTokenBody(status, text, retryMs)
  if (!out.ok) {
    if (tracker) tracker.last = { status: out.status, error: out.error, ...(out.retryAfterMs !== undefined ? { retryAfterMs: out.retryAfterMs } : {}) }
    const outStatus = status >= 400 ? status : out.error !== null ? 400 : 502
    const kept = new Headers({ 'content-type': 'application/json' })
    const ra = headers.get('retry-after')
    if (ra !== null) kept.set('retry-after', ra)
    return new Response(JSON.stringify({ error: safeErrorCode(out.error) }), { status: outStatus, headers: kept })
  }
  if (tracker) {
    tracker.last = null
    tracker.team = teamOf(text)
  }
  return new Response(JSON.stringify(out.body), { status: 200, headers: { 'content-type': 'application/json' } })
}

/**
 * Sanitises a metadata discovery answer (RFC 9728 / RFC 8414 / OIDC):
 * - 3xx: empty body, no Location (E10, never followed).
 * - non-2xx: empty body (E10 401/404 fall through in the SDK; no raw body reaches the SDK).
 * - 2xx non-JSON: clean 502 empty body (no raw HTML/text reaches the SDK).
 */
export function sanitiseMetadataResponse(status: number, text: string, tracker?: TokenErrorTracker): Response {
  if (status < 200 || status >= 300) return new Response(null, { status })
  const json = jsonObject(text)
  if (!json) return new Response(null, { status: 502 })
  // The SDK's OpenIdProviderDiscoveryMetadataSchema uses z.object (not looseObject) and strips RFC 8414's
  // `revocation_endpoint`; capture it from the 2xx AS metadata document so flow.ts's binding check still sees it.
  if (tracker && typeof json.authorization_endpoint === 'string') {
    tracker.revocationEndpoint = typeof json.revocation_endpoint === 'string' ? json.revocation_endpoint : undefined
  }
  return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } })
}

/**
 * Sanitises a dynamic client registration answer (RFC 7591):
 * - non-2xx: clean `{ error }` JSON with no raw `error_description` or HTML body.
 * - 2xx non-JSON: clean 502 `{ error: "server_error" }`.
 */
export function sanitiseRegistrationResponse(status: number, text: string): Response {
  if (status >= 300 && status < 400) return new Response(null, { status })
  const json = jsonObject(text)
  if (status < 200 || status >= 300) {
    const rawError = json && typeof json.error === 'string' && json.error.trim().length > 0 ? json.error.trim() : null
    return new Response(JSON.stringify({ error: safeErrorCode(rawError ?? 'invalid_client_metadata') }), { status, headers: { 'content-type': 'application/json' } })
  }
  if (!json) return new Response(JSON.stringify({ error: 'server_error' }), { status: 502, headers: { 'content-type': 'application/json' } })
  return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } })
}

export type SanitiseKind = 'token' | 'metadata' | 'registration' | 'probe'

/** Sanitises any response read by `fetchOver` before it returns to an SDK helper or `flow.ts`. */
export function sanitiseResponse(kind: SanitiseKind, status: number, text: string, headers: Headers, tracker?: TokenErrorTracker): Response {
  switch (kind) {
    case 'token':
      return sanitiseTokenResponse(status, text, headers, tracker)
    case 'metadata':
      return sanitiseMetadataResponse(status, text, tracker)
    case 'registration':
      return sanitiseRegistrationResponse(status, text)
    case 'probe': {
      // Only `WWW-Authenticate` is read from an unauthenticated MCP challenge probe; the body is never needed.
      const kept = new Headers()
      const www = headers.get('www-authenticate')
      if (www !== null) kept.set('www-authenticate', www)
      return new Response(null, { status, headers: kept })
    }
  }
}
