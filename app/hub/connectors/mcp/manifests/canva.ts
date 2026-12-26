// Canva's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
import type { McpManifest } from './types'

export const CANVA_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.canva.com/mcp',
  settings: {},
  // Link hosts (https://www.canva.dev/docs/connect/api-reference/designs/get-design/, read 2026-12-17): a design's `edit_url` and `view_url`; `*.my.canva.site` is a published site, so not listed.
  linkHosts: ['www.canva.com'],
  tools: {},
}
