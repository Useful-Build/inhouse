// How detect and the check refuse (Stage 1 M4-D, N38): `connect_refused` with one reason from reasons.ts, and the reason
// a hop's refusal stands for. `refuse` takes only a listed code, so no request or response string can be passed to it.
import type { HubResult } from '../index/contract'
import { err } from '../index/errors'
import type { ConnectReason } from './reasons'
import type { HopRefusal } from './send'

/** The hub's refusal: `connect_refused` with one listed reason after the message's `: `. */
export const refuse = <T = never>(reason: ConnectReason): HubResult<T> => err<T>('connect_refused', reason)

/**
 * The reason a hop's refusal stands for. `own`: the address the person pasted (or the connection's own endpoint); a
 * hop to an address a server named is one reason whatever the cause. Null for a refusal that can't happen to a request
 * with no credential and no never-sent header (a bug, not a reason).
 */
export function reasonOfHop(refusal: HopRefusal, own: boolean): ConnectReason | null {
  switch (refusal) {
    case 'not_https': return own ? 'address_not_https' : 'metadata_address_refused'
    case 'address': return own ? 'address_not_public' : 'metadata_address_refused'
    case 'dns': return own ? 'address_unresolved' : 'metadata_address_refused'
    case 'aborted': return 'timed_out'
    case 'class':
    case 'not_listed':
    case 'never_sent':
    case 'stopped':
      return null
  }
}
