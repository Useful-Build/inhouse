// Triple Whale's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// Classes reviewed 2026-12-15 from the public tool list of its Claude directory listing (updated 2026-12-08, 10 tools);
// Triple Whale's own help page (https://kb.triplewhale.com/en/articles/15656798-triple-whale-mcp) says the server reads
// only and its sign-in is "read-only analytics access (moby:read)". Each tool reads but `run-sql`, which runs whatever
// SQL a call sends against the shop's data: it asks, as a `write`, until a live sign-in shows its SQL can't change
// anything there. A tool the list doesn't name asks (connections/defaults.ts).
// Its resource metadata names its older SSE address (`/sse`), not this endpoint, so the review pins that resource; and
// its server offers `amb:write` beside `moby:read`, so the sign-in asks only `moby:read` (and `offline_access`, to renew).
import { classes, type McpManifest } from './types'

export const TRIPLEWHALE_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.triplewhale.com/v1/mcp',
  settings: {},
  tools: classes({
    read: [
      'get-shop-info', 'get-date-range', 'get-summary-kpis', 'get-available-tables', 'get-table-schemas', 'find-sql-examples',
      'explain-metric-change', 'pixel-attribution', 'search-knowledge-base',
    ],
    write: ['run-sql'],
  }),
  resource: 'https://mcp.triplewhale.com/sse',
  scopes: ['moby:read', 'offline_access'],
}
