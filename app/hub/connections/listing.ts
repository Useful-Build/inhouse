// A list's result as the connection check reads it (check.ts), and how a failed one is answered. Apart from check.ts
// so code that only answers a stored failure (snapshot.ts, which the server's own code loads) never loads the MCP SDK:
// the server's packages don't carry it (the hub's do), and its tests fail to import one that does.
import type { ConnectionCheckChanges, HubError, HubErrorCode, HubResult } from '../index/contract'
import type { ConnectReason } from './reasons'
import { refuse } from './refusal'

/**
 * One list's result, as the check reads it. A 401 or a 403 is `credential_rejected`: the credential doesn't work. Any
 * other failure says nothing about the credential (a timeout, a 5xx, a 429, an answer we can't read).
 * `passthrough`: a hub refusal that isn't one of the reasons (a connection that isn't built, paused or gone) and is
 * answered as it is.
 */
export type Listing =
  | { ok: true; listed: number; changes?: ConnectionCheckChanges }
  | { ok: false; reason: ConnectReason }
  | { ok: false; passthrough: HubError }

/** A hub error from the credentialed list (`connectionCall`), as a listing. */
export function listingOfHubError(fault: HubError): Exclude<Listing, { ok: true }> {
  const code: HubErrorCode = fault.code
  switch (code) {
    case 'needs_key':
    case 'credentials_rejected':
    case 'scope_mismatch':
      return { ok: false, reason: 'credential_rejected' }
    case 'upstream_unavailable':
      return { ok: false, reason: 'unreachable' }
    case 'upstream_rejected':
      return { ok: false, reason: 'server_refused' }
    case 'upstream_version_mismatch':
      return { ok: false, reason: 'version_unsupported' }
    case 'upstream_malformed':
      return { ok: false, reason: 'list_unreadable' }
    case 'rate_limited':
      return { ok: false, reason: 'rate_limited' }
    case 'result_too_large':
      return { ok: false, reason: 'answer_too_large' }
    case 'invalid_args':
      return { ok: false, reason: 'destination_refused' }
    default:
      return { ok: false, passthrough: fault }
  }
}

/** A failed listing as a refusal: its listed reason, or the hub's own refusal as it is. */
export function failureOf(l: Exclude<Listing, { ok: true }>): HubResult<never> {
  return 'passthrough' in l ? { ok: false, error: l.passthrough } : refuse(l.reason)
}
