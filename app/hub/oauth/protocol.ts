// A sign-in's state (connect plan section 5): its randomness and the account its prefix routes to. The rest of a
// connection's sign-in is oauth/flow.ts's (over the MCP SDK's OAuth helpers). Nothing here logs.
import { fromBase64Url, toBase64Url } from '../crypto/envelope'
import { ACCOUNT_ID } from '../index/schemas'

export type Random = (n: number) => Uint8Array
export const defaultRandom: Random = n => crypto.getRandomValues(new Uint8Array(n))

/** A connect is one person at one screen. */
export const STATE_TTL_MS = 10 * 60_000

// ---------- the state ----------

/** base64url(accountId) + '.' + base64url(32 random bytes). The prefix only routes; the binding is the stored item. */
export const newState = (accountId: string, random: Random): string => `${toBase64Url(new TextEncoder().encode(accountId))}.${toBase64Url(random(32))}`

/** The account a state routes to, or null when the prefix isn't a base64url account id. */
export function stateAccount(state: string): string | null {
  const dot = state.indexOf('.')
  if (dot <= 0 || dot !== state.lastIndexOf('.')) return null
  const random = fromBase64Url(state.slice(dot + 1))
  if (!random || random.length !== 32) return null
  const bytes = fromBase64Url(state.slice(0, dot))
  if (!bytes) return null
  let id: string
  try {
    id = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch {
    return null
  }
  return ACCOUNT_ID.test(id) ? id : null
}
