// HubError construction: a fixed text per code, plus safe names only (a tool name, scope handles). Never an upstream
// body, header, token, secret, document or argument value.
import { LOOKUP_STEP, MISSING_SCOPE, type HubError, type HubErrorCode, type HubResult } from './contract.ts'

const TEXT: Record<HubErrorCode, string> = {
  invalid_args: 'invalid arguments',
  unknown_tool: 'unknown tool',
  write_refused: 'writes are refused',
  not_configured: 'connector not configured',
  credentials_rejected: 'credentials rejected by the provider',
  scope_mismatch: 'granted scopes do not match the connector',
  key_unavailable: 'token key unavailable',
  upstream_unavailable: 'upstream unavailable',
  upstream_rejected: 'upstream rejected the request',
  upstream_malformed: 'upstream answered in a shape the hub does not accept',
  upstream_version_mismatch: 'upstream answered with another API version',
  rate_limited: 'rate limited by the upstream',
  result_too_large: 'result too large',
  internal: 'internal error',
  state_invalid: 'connect state invalid, used or expired',
  workspace_mismatch: 'connected to another workspace',
  connect_stale: 'connect superseded by a newer change',
  connect_refused: 'connect refused by the provider',
  paused: 'connector paused',
  needs_key: 'the connection needs a new key',
  definition_changed: "the tool's approval or its connection changed since the call began",
  needs_input: 'the tool asked for input the hub cannot give',
  leak: "another tool's data can't go to this connection",
  client_fault: 'the login server refused the client',
  not_built: 'not built yet',
}

export const isHubErrorCode = (code: unknown): code is HubErrorCode => typeof code === 'string' && Object.hasOwn(TEXT, code)

/** `detail` must be a safe name (tool name, scope handles, error codes); callers never pass upstream text. */
export function hubError(code: HubErrorCode, detail?: string, retryAfterMs?: number): HubError {
  const error: HubError = { code, message: detail ? `${TEXT[code]}: ${detail}` : TEXT[code] }
  if (retryAfterMs !== undefined) error.retryAfterMs = retryAfterMs
  return error
}

/** The lookup before a write failed: its step is the detail, and `step` for the log. Words of any other form never become a step. */
export function lookupError(code: HubErrorCode, why?: string, retryAfterMs?: number): HubError {
  const step = why ? `lookup ${why}` : 'lookup'
  const error = hubError(code, step, retryAfterMs)
  if (LOOKUP_STEP.test(step)) error.step = step
  return error
}

export const err = <T = never>(code: HubErrorCode, detail?: string, retryAfterMs?: number): HubResult<T> => ({
  ok: false,
  error: hubError(code, detail, retryAfterMs),
})

/**
 * A read refused because the account's grant lacks `scope`: the detail the message carries, and the scope in a field of
 * its own for the product to word. A name of any other form never becomes the field.
 */
export function scopeMissing<T = never>(scope: string): HubResult<T> {
  const error = hubError('scope_mismatch', `missing ${scope}`)
  if (MISSING_SCOPE.test(scope)) error.missingScope = scope
  return { ok: false, error }
}

export const ok = <T>(value: T): HubResult<T> => ({ ok: true, value })
