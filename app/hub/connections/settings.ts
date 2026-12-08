// What a known server's settings do on the wire. Today one setting reaches a
// request: `plain_tools`, for a server with its own code mode (PostHog is asked for `mode=tools`, Cloudflare's for
// `codemode=false`). Its value is the one query parameter that server wants, as `name=value`, added to the MCP endpoint of
// every request the hub sends there: detect's probes, the check's request with no credential and connectionCall's.
//
// The destination rule (destinations.ts) is exact (the query included), so each caller that sends this one binds its sender to
// the endpoint with the setting's parameter added: connectionCall makes it the one `mcp` address a call may reach, and a key's check
// (key.ts) goes through a bound sender whose `mcp` address is that same URL (core.ts `endpointSend`). The check's request
// with no credential (`deps.send`) and detect's probes go through the sender with no binding, which sends only a request with
// no credential to a public address.

/** The one setting a request carries today. */
export const PLAIN_TOOLS = 'plain_tools'

const QUERY = /^([a-z][a-z0-9_]{0,31})=([A-Za-z0-9_.-]{1,32})$/

/**
 * The endpoint as a request with no credential asks for it: with the setting's parameter added after any query the
 * endpoint has of its own when `plain_tools` is set, else as it is. Null when the setting's value isn't a single
 * `name=value` pair, or the endpoint's own query already names that parameter (the caller refuses it as `settings_invalid`).
 * The endpoint's own query is kept exactly as it was spelled.
 */
export function endpointWithSettings(endpoint: string, settings: Readonly<Record<string, string>> | undefined): string | null {
  const value = settings === undefined || !Object.hasOwn(settings, PLAIN_TOOLS) ? undefined : settings[PLAIN_TOOLS]
  if (value === undefined) return endpoint
  const m = QUERY.exec(value)
  if (!m) return null
  const url = new URL(endpoint)
  if (url.searchParams.has(m[1]!)) return null
  url.search = `${url.search === '' ? '?' : `${url.search}&`}${m[1]!}=${m[2]!}`
  return url.href
}
