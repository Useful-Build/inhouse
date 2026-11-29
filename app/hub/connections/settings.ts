// What a known server's settings do on the wire (Stage 1 M4-D, N39; connect plan 6.8). Today one setting reaches a
// request: `plain_tools`, for a server with its own code mode (PostHog is asked for `mode=tools`, Cloudflare's for
// `codemode=false`). Its value is the one query parameter that server wants, as `name=value`, added to the MCP endpoint of
// every request the hub sends there: detect's probes, the check's request with no credential and connectionCall's.
//
// The destination rule (destinations.ts) is exact and takes no query, so a request that carries this one can't go through
// a bound sender (send.ts `guardedSender` with a binding): it goes through the sender with no binding, which sends only a
// request with no credential to a public address (the check, `deps.send`). A credentialed list or call (connectionCall)
// asks the same URL (M4-T, #790): call.ts makes the endpoint with this query the one `mcp` address the call may reach.

/** The one setting a request carries today. */
export const PLAIN_TOOLS = 'plain_tools'

const QUERY = /^([a-z][a-z0-9_]{0,31})=([A-Za-z0-9_.-]{1,32})$/

/**
 * The endpoint as a request with no credential asks for it: with the setting's query when `plain_tools` is set, else as
 * it is. Null when the setting's value isn't a single `name=value` pair (the caller refuses it as `settings_invalid`).
 * The endpoint itself carries no query (an exact address, N35).
 */
export function endpointWithSettings(endpoint: string, settings: Readonly<Record<string, string>> | undefined): string | null {
  const value = settings === undefined || !Object.hasOwn(settings, PLAIN_TOOLS) ? undefined : settings[PLAIN_TOOLS]
  if (value === undefined) return endpoint
  const m = QUERY.exec(value)
  if (!m) return null
  const url = new URL(endpoint)
  if (url.search !== '') return null
  url.searchParams.set(m[1]!, m[2]!)
  return url.href
}
