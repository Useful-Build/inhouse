// Where the sign-in at a tool sends the browser back to: `/tools/<connector>?connected=1`,
// `/tools/<connector>?connect_error=<code>`, or `/tools?connect_error=<code>` when the account isn't known. The page
// says what happened from a closed list of lines, never from the address's text, and then drops the query.
import { CONNECT_ERROR_PARAM, CONNECT_REASON_PARAM, CONNECT_VENDOR_DETAIL_PARAM, CONNECT_VENDOR_ERROR_PARAM } from '../../../shared/contract/error-codes'
import { vendorError, type VendorError } from '../../../shared/vendor-error'

/** What each code the callback can send says. Any other code gets the last line. */
const MESSAGE: Record<string, string> = {
  state_invalid: 'That sign-in link has expired. Start the connection again.',
  workspace_mismatch: "That's a different Slack workspace. Sign in to the brand's workspace.",
  scope_mismatch: "The app's permissions don't match what we asked for. Check the app's scopes, then reconnect.",
  connect_refused: "The connection was declined. Start it again when you're ready.",
  // Neutral: the cause is a disconnect landing while the person signed in.
  connect_stale: 'Something changed while you signed in. Start the connection again.',
}
const FALLBACK = "We couldn't connect the tool. Try again."
const CONNECTED = 'The tool is connected.'
// A tool connected by address is signed in at this point, not yet connected: its page says what happens next, by who is
// looking (an Admin reviews its tools; a Member waits for that), so this line says only what happened.
const SIGNED_IN = 'Signed in.'
// What a connection by address says where the Slack line would say something else: a sign-in that granted less than was asked.
const MCP_MESSAGE: Record<string, string> = {
  scope_mismatch: "The sign-in didn't give the tool all that it needs. Sign in again.",
}

export interface ConnectReturn {
  /** The tool the return names, for the hash route (`#/tools/<key>`); null for `/tools`. */
  key: string | null
  /** The line to show. */
  text: string
  /** The connect worked. */
  ok: boolean
  /**
   * A failure's code and its reason's code, as they came (the connect dialog reads them against its fixed lists), and the
   * login server's own bounded error when the callback sent one (for Copy details only); null when it worked.
   */
  error: { code: string; reason: string | null; vendor?: VendorError } | null
}

/** A code's shape: lower case and underscores. Anything else is dropped before it reaches a page. */
const CODE = /^[a-z_]{1,40}$/

/** The return an address is, or null when it isn't one (any other path, or none of the two query parameters). */
export function parseConnectReturn(pathname: string, search: string): ConnectReturn | null {
  const m = /^\/tools(?:\/([a-z0-9-]{1,40}))?\/?$/.exec(pathname)
  if (!m) return null
  const q = new URLSearchParams(search)
  const key = m[1] ?? null
  if (q.get('connected') === '1') return key === null ? null : { key, text: key === 'mcp' ? SIGNED_IN : CONNECTED, ok: true, error: null }
  const code = q.get(CONNECT_ERROR_PARAM)
  if (code === null) return null
  const own = key === 'mcp' && Object.hasOwn(MCP_MESSAGE, code) ? MCP_MESSAGE[code]! : null
  const reason = q.get(CONNECT_REASON_PARAM)
  const vendor = vendorError(q.get(CONNECT_VENDOR_ERROR_PARAM), q.get(CONNECT_VENDOR_DETAIL_PARAM))
  return {
    key, text: own ?? (Object.hasOwn(MESSAGE, code) ? MESSAGE[code]! : FALLBACK), ok: false,
    error: { code: CODE.test(code) ? code : 'unknown', reason: reason !== null && CODE.test(reason) ? reason : null, ...(vendor !== null ? { vendor } : {}) },
  }
}
