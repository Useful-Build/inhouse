// Customer.io's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// Classes reviewed 2026-12-14 from https://docs.customer.io/ai/mcp/get-started/ (last updated 2026-12-04; nine tools).
// `cio_read_api` makes GET requests only. `cio_write_api` makes every POST, PUT and PATCH, which can send a message or
// start a broadcast, so it's a `send`, as is feedback to Customer.io; `cio_delete_api` is `destructive`. A tool the page
// doesn't name asks (connections/defaults.ts).
import { classes, type McpManifest } from './types'

export const CUSTOMERIO_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.customer.io/mcp',
  settings: {},
  tools: classes({
    read: ['cio_prime', 'cio_schema', 'cio_read_api', 'cio_skills_list', 'cio_skills_read', 'cio_auth_status'],
    send: ['cio_write_api', 'cio_feedback'],
    destructive: ['cio_delete_api'],
  }),
}
