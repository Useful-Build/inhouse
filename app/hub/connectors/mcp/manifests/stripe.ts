// Stripe's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// Classes reviewed 2026-12-14 from https://docs.stripe.com/mcp (its Tools table). A read only for a tool that reads.
// `stripe_api_read` takes any GET, and a GET can return a secret in full (an Issuing card's number and CVC), so it asks
// like a write until the hub can refuse those fields. `stripe_api_write` takes every POST, PATCH, PUT and DELETE
// (refunds, voids, cancels and deletes among them). `stripe_analytics` is a write: it runs the Queries API, which Stripe prices by use from
// 2027-02-01 (https://docs.stripe.com/data/analyze-with-ai). Money moved or sent is `send`, as is feedback to Stripe. A
// tool the table doesn't name asks (connections/defaults.ts).
import { classes, type McpManifest } from './types'

export const STRIPE_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.stripe.com/',
  settings: {},
  tools: classes({
    read: [
      'stripe_api_search', 'stripe_api_details', 'get_stripe_account_info', 'search_stripe_documentation',
      'stripe_implementation_planner', 'stripe_directory_search', 'get_balance_summary',
    ],
    write: ['stripe_api_read', 'stripe_analytics', 'atlas_company_formation', 'setup_recipient', 'convert_currency', 'transfer_money'],
    send: ['send_money', 'send_stripe_feedback'],
    destructive: ['stripe_api_write'],
  }),
}
