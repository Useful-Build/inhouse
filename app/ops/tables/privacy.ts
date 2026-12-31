// P8a F2's record of Shopify's privacy requests (0601, server/packs/ecommerce-shopify/privacy). No member id: a request names a
// Shopify customer (by Shopify id, never an email or phone), not a team member, so a person deletion has nothing here.
// Kept while the deployment lives as the record that each request was answered; the Shopify ids it names are cleared
// when the runbook closes it (route 94). Not exported: an operations record. A backup holds an open request's ids for
// the R2 lifecycle's 30 days.
import type { TableEntry } from './types.ts'

export const privacyTables: readonly TableEntry[] = [
  { kind: 'd1', name: 'privacy_requests', retention: 'config', personKeys: [], export: false },
  // The access log of customer details (0964, server/db/customer-reads.ts): who read a customer's name and email from the
  // store, when, in which task, and Shopify's id of the customer. Ids only. Kept while the deployment lives, as an access
  // log is; the customer's id is cleared when a redact request for them, or for the shop, is closed. Not exported.
  { kind: 'd1', name: 'customer_data_reads', retention: 'config', personKeys: ['member_id'], export: false },
]
