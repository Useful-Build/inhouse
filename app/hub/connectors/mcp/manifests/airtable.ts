// Airtable's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// No tool is classed yet, so every tool is a `write` (Off on connect) until the review classes the list a live sign-in reads.
import type { McpManifest } from './types'

export const AIRTABLE_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.airtable.com/mcp',
  settings: {},
  tools: {},
  // Its resource metadata names https://mcp.airtable.com, without the endpoint's path (read 2026-12-08); the sign-in sends it exactly so.
  resource: 'https://mcp.airtable.com',
}
