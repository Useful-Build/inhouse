// Today's registry entries. `today_items` is store data (level 1: no person keys). The person-deletion rule for
// `today_aside` is keep: `by` goes pseudonymous with the member row.
import type { TableEntry } from './types.ts'

export const todayTables: readonly TableEntry[] = [
  { kind: 'd1', name: 'today_items', retention: 'retention_period', personKeys: [], export: true },
  // asked records only how the card was handled. The private task link stays in the browser.
  { kind: 'd1', name: 'today_aside', retention: 'retention_period', personKeys: ['by'], export: true },
  // Migration 0920: who is fixing a problem and in which task. Retention ages a fix by when it closed, and never takes an open one or one whose task still exists.
  // Migration 0945 adds when it was first finished, which Results counts by.
  // Migration 0942: the team's rules for the store check, in a person's words. Retention ages one by when it was removed, and never takes an open one.
  { kind: 'd1', name: 'check_rules', retention: 'retention_period', personKeys: ['made_by', 'removed_by'], export: true },
  { kind: 'd1', name: 'today_fixes', retention: 'retention_period', personKeys: ['started_by'], export: true },
  // Today build 2, PR 3 (migration 0901): the store's figures by day and the summary Today serves. Store data, no person
  // keys; derived from Shopify reads, but backed up like any table (a restore would otherwise lose the read days).
  { kind: 'd1', name: 'today_figure_days', retention: 'retention_period', personKeys: [], export: true },
  { kind: 'd1', name: 'today_summaries', retention: 'retention_period', personKeys: [], export: true },
  // Migration 0941: what the low stock card is worked out from. Shopify's units and stock are store data; what a person said
  // about buying a variant is the brand's own, kept like its settings.
  { kind: 'd1', name: 'product_supply', retention: 'config', personKeys: ['set_by'], export: true },
  { kind: 'd1', name: 'supplier_supply', retention: 'config', personKeys: ['set_by'], export: true },
  { kind: 'd1', name: 'stock_sales_days', retention: 'retention_period', personKeys: [], export: true },
  { kind: 'd1', name: 'stock_levels', retention: 'retention_period', personKeys: [], export: true },
  // The days a variant was seen sold out, store data like the rest.
  { kind: 'd1', name: 'stock_out_days', retention: 'retention_period', personKeys: [], export: true },
  // Migration 0967: each variant's stock by day and store (its handle, or a connection key for a read-only one), for the line on the low stock card. Counts of products only.
  { kind: 'd1', name: 'stock_day_levels', retention: 'retention_period', personKeys: [], export: true },
  // Migration 0944: the purchase orders the brand approved, business records kept like its settings.
  { kind: 'd1', name: 'purchase_orders', retention: 'config', personKeys: ['created_by', 'closed_by'], export: true },
  { kind: 'd1', name: 'purchase_order_lines', retention: 'config', personKeys: [], export: true },
  // Migration 0912: the day's picked questions, one row per valid run of the check. Store data, no person keys.
  { kind: 'd1', name: 'today_picks', retention: 'retention_period', personKeys: [], export: true },
]
