// Intercom's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// No tool is classed yet, so every tool is a `write` (Off on connect) until the review classes the list a live sign-in reads.
import type { McpManifest } from './types'

export const INTERCOM_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.intercom.com/mcp',
  settings: {},
  tools: {},
}
