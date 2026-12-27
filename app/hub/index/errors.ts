// HubError construction: a fixed text per code, plus safe names only (a tool name, scope handles). Never an upstream
// body, header, token, secret, document or argument value.
import type { HubError, HubErrorCode, HubResult } from './contract.js'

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

/** The same failure, its detail naming the lookup before a write as the step that failed: `lookup`, then the detail it had. */
export function inLookup(error: HubError): HubError {
  const detail = error.message.slice(TEXT[error.code].length + 2)
  return hubError(error.code, detail ? `lookup ${detail}` : 'lookup', error.retryAfterMs)
}

const LOOKUP_STEP = /^lookup(?: [A-Za-z_]{1,64}(?:,[A-Za-z_]{1,64}){0,10})?$/
/** The step a failed lookup names, for the log; undefined for any other failure, whose detail stays out of it. */
export function lookupStep(error: HubError): string | undefined {
  const detail = error.message.slice(TEXT[error.code].length + 2)
  return LOOKUP_STEP.test(detail) ? detail : undefined
}

export const err = <T = never>(code: HubErrorCode, detail?: string, retryAfterMs?: number): HubResult<T> => ({
  ok: false,
  error: hubError(code, detail, retryAfterMs),
})

export const ok = <T>(value: T): HubResult<T> => ({ ok: true, value })
