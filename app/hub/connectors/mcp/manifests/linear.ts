// Linear's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// No tool is classed: Linear's docs (https://linear.app/docs/mcp, read 2026-12-14) name none, and its changelog names only
// a few, so there is no whole list to review. Unclassed, each tool's own `readOnlyHint` holds (connections/defaults.ts):
// a partial list would turn every tool it misses into a write. Classed once a live sign-in's `tools/list` is reviewed.
import type { McpManifest } from './types'

export const LINEAR_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.linear.app/mcp',
  settings: {},
  // Link hosts (https://linear.app/developers/graphql, read 2026-12-17): an issue's address is `https://linear.app/<workspace>/issue/...`.
  linkHosts: ['linear.app'],
  tools: {},
}
