// Customer.io's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// No tool is classed yet, so every tool is a `write` (Off on connect) until the review classes the list a live sign-in reads.
import type { McpManifest } from './types'

export const CUSTOMERIO_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.customer.io/mcp',
  settings: {},
  tools: {},
}
