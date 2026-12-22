// Stripe's hosted MCP server, a catalog entry: its sign-in facts, source and proof are its entry in shared/catalog.ts.
// Classes reviewed 2026-12-14 from https://docs.stripe.com/mcp (its Tools table). A read only for a tool that reads.
// `stripe_api_read` takes any GET and is a read, as Wasim decided: Stripe reads run freely like any other tool's. The
// one secret a GET can return, an Issuing card's full number and CVC, comes back only when a call expands `number` or
// `cvc` by name ("Retrieve a card", https://docs.stripe.com/api/issuing/cards/object), so the hub refuses any call that
// expands either (`refusedExpands`). So are the other fields Stripe returns only when expanded that hold a secret or a
// person's ID: a Secret Store secret's `payload` and an Identity session's `verified_outputs` (with its `id_number`),
// though neither endpoint is among the GETs Stripe's MCP lists today. `list_available_accounts_or_orgs` (no `stripe_` prefix on the server) isn't in the table; the server lists it
// (seen on house, 2026-12-14), and by its name and answer it only lists the accounts the sign-in reaches.
// `stripe_api_write` takes every POST, PATCH, PUT and DELETE (refunds, voids, cancels and deletes among them).
// `stripe_analytics` is a write: it runs the Queries API, which Stripe prices by use from 2027-02-01
// (https://docs.stripe.com/data/analyze-with-ai). Money sent out is `send`, as is feedback to Stripe. A tool the
// table doesn't name asks (connections/defaults.ts).
//
// Which tools move real money (the same table, read again 2026-12-22): `send_money` pays a recipient, `transfer_money`
// moves money between the account's own balances and `convert_currency` changes it to another currency, so each always
// asks. So does `stripe_api_write`, which can make a refund, a payout or a charge: we can't tell which from its name. `setup_recipient` only saves who can be paid. `atlas_company_formation` only drafts: the person reviews, pays,
// signs and submits in the Dashboard (https://docs.stripe.com/atlas/agents).
import { classes, money, type McpManifest } from './types'

export const STRIPE_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.stripe.com/',
  settings: {},
  // Link hosts (https://docs.stripe.com/dashboard/basics, read 2026-12-17): the Dashboard; `buy.stripe.com` and the hosted invoice pages are payment links, so not listed.
  linkHosts: ['dashboard.stripe.com'],
  tools: classes({
    read: [
      'stripe_api_search', 'stripe_api_details', 'stripe_api_read', 'get_stripe_account_info', 'search_stripe_documentation',
      'stripe_implementation_planner', 'stripe_directory_search', 'get_balance_summary', 'list_available_accounts_or_orgs',
    ],
    write: ['stripe_analytics', 'atlas_company_formation', 'setup_recipient', 'convert_currency', 'transfer_money'],
    send: ['send_money', 'send_stripe_feedback'],
    destructive: ['stripe_api_write'],
  }),
  spends: money('send_money', 'transfer_money', 'convert_currency', 'stripe_api_write'),
  refusedExpands: { stripe_api_read: ['number', 'cvc', 'payload', 'verified_outputs', 'id_number'] },
}
