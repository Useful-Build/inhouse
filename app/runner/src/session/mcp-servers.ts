// The session's MCP servers: all go through the root's loopback proxy, which adds the run's token. `inhouse`
// at the proxy's `/mcp/`; `apps` (the connector hub's read tools, `mcp__apps__<tool>`) at its
// `/hub/`; and, only when the run config's `actions` is true, `actions` (the write tools,
// `mcp__actions__<tool>`) at its `/actions/`. Nothing else: the guards (src/guards/options.ts) refuse any other server,
// type or URL, and refuse `actions` on a run that didn't ask for it.
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { INHOUSE_MCP_SERVER } from '../guards/lists.ts'

/** One server for every connector the hub serves, so the runner needs no per-brand connector list. */
export const APPS_SERVER = 'apps'
/** The write tools' server. It rides the run's `mcp` token (src/proxy/server.ts), so it closes when `mcp` does. */
export const ACTIONS_SERVER = 'actions'

/**
 * How long one of our own tools may take: `make_image` waits for the image model, minutes at GPT Image's top qualities
 * (server/images/make.ts, whose limits add up to less). Over `MCP_TOOL_TIMEOUT`, which the other servers keep, and it lifts
 * the CLI's 5-minute limit on a call with no word from the server too (https://code.claude.com/docs/en/mcp).
 */
export const INHOUSE_CALL_MS = 300_000

export type McpServerName = typeof INHOUSE_MCP_SERVER | typeof APPS_SERVER | typeof ACTIONS_SERVER

/** Each server's path, under the proxy and the egress alike. */
export const MCP_SERVER_PATHS: Record<McpServerName, string> = { [INHOUSE_MCP_SERVER]: '/mcp/', [APPS_SERVER]: '/hub/', [ACTIONS_SERVER]: '/actions/' }

/** Each server's URL under the proxy (the egress routes `/mcp/`, `/hub/` and `/actions/`). */
export function mcpServerUrls(proxyUrl: string): Record<McpServerName, string> {
  const proxy = proxyUrl.replace(/\/$/, '')
  return { [INHOUSE_MCP_SERVER]: `${proxy}${MCP_SERVER_PATHS[INHOUSE_MCP_SERVER]}`, [APPS_SERVER]: `${proxy}${MCP_SERVER_PATHS[APPS_SERVER]}`, [ACTIONS_SERVER]: `${proxy}${MCP_SERVER_PATHS[ACTIONS_SERVER]}` }
}

/** The servers a run's session has, in order (as `mcpServers` gives them, with a proxy). */
export const mcpServerNames = (actions: boolean): McpServerName[] => (actions ? [INHOUSE_MCP_SERVER, APPS_SERVER, ACTIONS_SERVER] : [INHOUSE_MCP_SERVER, APPS_SERVER])

/** The servers for a session; none without a proxy (a bare test env, as before). `actions` only when asked for. */
export function mcpServers(proxyUrl: string | undefined, actions = false): Options['mcpServers'] | undefined {
  if (!proxyUrl) return undefined
  const urls = mcpServerUrls(proxyUrl)
  return {
    [INHOUSE_MCP_SERVER]: { type: 'http', url: urls[INHOUSE_MCP_SERVER], timeout: INHOUSE_CALL_MS },
    [APPS_SERVER]: { type: 'http', url: urls[APPS_SERVER] },
    ...(actions ? { [ACTIONS_SERVER]: { type: 'http' as const, url: urls[ACTIONS_SERVER] } } : {}),
  }
}
