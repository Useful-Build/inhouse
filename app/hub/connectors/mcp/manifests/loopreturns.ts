// Loop Returns' hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// Classes reviewed 2026-12-15 from https://docs.loopreturns.com/mcp/overview (24 tools, by title), with the server's own
// names from the public tool list of its Claude directory listing (updated 2026-12-08, the same 24). A read only for a
// tool that reads: shop info, policies, returns and their timelines, fraud categories, the allow and block lists,
// workflows and skills. Processing a return refunds or exchanges it for the customer, rejecting one tells the customer,
// and a fraud report goes to Loop, so those are `send` (and the first gives money back, so it always asks); a cancel is `destructive`; every other action a `write`. A tool
// the page doesn't name asks (connections/defaults.ts).
import { classes, money, type McpManifest } from './types'

export const LOOPRETURNS_MANIFEST: McpManifest = {
  endpoint: 'https://api.loopreturns.com/mcp',
  settings: {},
  tools: classes({
    read: [
      'get-shop-info-tool', 'read-return-policies-tool', 'list-returns-tool', 'get-return-tool', 'get-return-timeline-tool',
      'list-fraud-categories-tool', 'list-allowlist-tool', 'list-blocklist-tool', 'list-workflows-tool', 'get-workflow-tool',
      'list-skills-tool', 'load-skill-tool',
    ],
    write: [
      'add-return-note-tool', 'flag-return-tool', 'unflag-return-tool', 'close-return-tool', 'add-to-allowlist-tool',
      'add-to-blocklist-tool', 'remove-from-allowlist-tool', 'remove-from-blocklist-tool',
    ],
    send: ['process-return-tool', 'reject-return-tool', 'report-fraud-tool'],
    destructive: ['cancel-return-tool'],
  }),
  spends: money('process-return-tool'),
}
