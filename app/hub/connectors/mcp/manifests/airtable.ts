// Airtable's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// No tool is classed yet, so every tool is a `write` (Off on connect) until the review classes the list a live sign-in reads.
import type { McpManifest } from './types'

export const AIRTABLE_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.airtable.com/mcp',
  settings: {},
  // Its resource metadata names https://mcp.airtable.com (read 2026-12-08): a same-origin prefix of the endpoint, which
  // detect and the sign-in take as it is, so no `resource` is pinned here.
  tools: {},
}
