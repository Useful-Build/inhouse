// Where the sign-in at a tool sends the browser back to: `/tools/<connector>?connected=1`,
// `/tools/<connector>?connect_error=<code>`, or `/tools?connect_error=<code>` when the account isn't known. The page
// says what happened from a closed list of lines (connect/return-words.ts for a failure), never from the address's text,
// and then drops the query.
import { CONNECT_ERROR_PARAM, CONNECT_REASON_PARAM, CONNECT_VENDOR_DETAIL_PARAM, CONNECT_VENDOR_ERROR_PARAM, SLACK_LINK_PARAM } from '../../../shared/contract/error-codes'
import { vendorError, type VendorError } from '../../../shared/vendor-error'

const CONNECTED = 'The tool is connected.'
// A tool connected by address is signed in at this point, not yet connected: its page says what happens next, by who is
// looking (an Admin reviews its tools; a Member waits for that), so this line says only what happened.
const SIGNED_IN = 'Signed in.'

export interface ConnectReturn {
  /** The tool the return names, for the hash route (`#/tools/<key>`); null for `/tools`. */
  key: string | null
  /**
   * The line to show for a connect that worked; null for a failure, whose line (connect/return-words.ts `returnLine`) loads
   * on demand so its list stays out of the first load.
   */
  text: string | null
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
  const reason = q.get(CONNECT_REASON_PARAM)
  const vendor = vendorError(q.get(CONNECT_VENDOR_ERROR_PARAM), q.get(CONNECT_VENDOR_DETAIL_PARAM))
  return {
    key, text: null, ok: false,
    error: { code: CODE.test(code) ? code : 'unknown', reason: reason !== null && CODE.test(reason) ? reason : null, ...(vendor !== null ? { vendor } : {}) },
  }
}

/**
 * An arrival at `/tools/slack` that isn't a tool's sign-in: the private link in Slack (no outcome), or Slack's own sign-in
 * coming back with how linking ended (its line is slack/words.ts, loaded on demand). Null for any other path.
 */
export function parseSlackArrival(pathname: string, search: string): { outcome: string | null } | null {
  return /^\/tools\/slack\/?$/.test(pathname) ? { outcome: new URLSearchParams(search).get(SLACK_LINK_PARAM) } : null
}
