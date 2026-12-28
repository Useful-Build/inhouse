// What a catalog tool can do, in a shop owner's words, shown in the connect dialog before anyone signs in: what the agent
// reads on its own and what it can change, which always asks first. Written by hand and held to the reviewed manifests
// (hub/connectors/mcp/manifests): can-do.test.ts names the tools behind each line. Kept out of shared/catalog.ts, which
// the first page and the hub load too, so only the dialog carries these words.
import type { CatalogKey } from '../../../../shared/catalog'

type CanDo = { reads: readonly string[]; changes: readonly string[] }

/** One entry per listed catalog key. Null: its manifest names no tool, so there is nothing reviewed to say yet. */
export const CAN_DO: Readonly<Partial<Record<CatalogKey, CanDo | null>>> = {
  klaviyo: {
    reads: ['Campaigns, flows and their results', 'Customer profiles, lists and segments'],
    changes: ['Create and edit campaigns, flows and emails', 'Send or schedule campaigns', 'Update profiles and lists'],
  },
  notion: {
    reads: ['Pages, databases and files', 'Comments and meeting notes', 'Calendar events'],
    changes: ['Create, edit and delete pages', 'Add comments and calendar events'],
  },
  linear: null,
  airtable: {
    reads: ['Bases, tables and records', 'Forms and automations'],
    changes: ['Add, edit and delete records', 'Create and edit tables and fields', 'Create and edit automations'],
  },
  mailchimp: {
    reads: ['Audiences, segments and contacts', 'Campaigns and their results'],
    changes: ['Create and edit campaigns and segments', 'Schedule campaigns and send tests', 'Other Mailchimp actions, deletes included'],
  },
  gorgias: {
    reads: ['Tickets and customers', 'Macros, rules and tags', 'Support reports'],
    changes: ['Reply to customers and close tickets', 'Edit tickets, macros and rules'],
  },
  stripe: {
    reads: ['Your balance', 'Payments, customers and invoices'],
    changes: ['Make refunds, payouts and charges', 'Cancel, void or delete records', 'Send money and move it between balances'],
  },
  paypal: {
    reads: ['Orders, invoices and transactions', 'Disputes, refunds and subscriptions'],
    changes: ['Create and send invoices', 'Give refunds and accept disputes', 'Collect order payments and pay for carts'],
  },
  customerio: {
    reads: ["What's in your Customer.io account"],
    changes: ["Add and edit what's in your account", 'Send messages and start broadcasts', 'Delete from your account'],
  },
  shipbob: {
    reads: ['Orders, shipments and tracking', 'Products, stock and returns', 'ShipBob invoices and fees'],
    changes: ['Create and cancel orders', 'Edit products, returns and shipping addresses'],
  },
  loopreturns: {
    reads: ['Returns and their history', 'Return policies and workflows'],
    changes: ['Process returns, refunds included', 'Reject, cancel or flag returns', 'Edit the allow and block lists'],
  },
  triplewhale: {
    reads: ["Your shop's key numbers", 'Why a number went up or down', 'Which ads led to sales'],
    // Its catalog line says it only reads, and its one tool that asks (a query) isn't known to change anything.
    changes: [],
  },
  higgsfield: {
    reads: ['The images and videos it made'],
    changes: ['Make images, videos and audio', 'Edit and upscale images', 'Change live Meta ads', 'Buy Higgsfield credits'],
  },
}
