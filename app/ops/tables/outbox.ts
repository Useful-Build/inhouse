// Stage 1 M2-B's stores. The gate is one row of configuration (no person). The actions are every write the
// agent proposed, through its whole life: who asked, who approves, who approved and who resolved a check (member ids;
// `approved_by` may instead name a permission), the parsed arguments the send needs, and the card's words. They go by
// retention once final (`final_at_ms`), never while open. Stage 1 M3-B: a batch's items, each one hub call: the
// arguments and line of one write, no member id; they go with their batch (0770's triggers: aged by its `final_at_ms`,
// deleted with its row). Stage 1 M3 (card details, 0791): both tables' `detail_json` holds what a card shows beside the
// ids, read from the brand's store: order names, customers' names and amounts, product titles. Customers are no members
// (no person key); the rows keep their tables' retention and export.
import type { TableEntry } from './types.ts'

export const outboxTables: readonly TableEntry[] = [
  { kind: 'd1', name: 'outbox_gate', retention: 'config', personKeys: [], export: false },
  // `result_json` holds the safe ref and, for a connected tool's write that ran on its switch, the tool's own answer text
  // (at most 16 KiB, outbox/dispatch.ts), a failed write's missing store permission by its Shopify name, the ids of the holds placed on part of an order, or the morning summary's Slack message id with the Today item of each line: it ages and goes with its row (the steps period; a person's deletion deletes the
  // rows they asked). `approved_by` is a member id, a grant's (`grant:<id>`) or `switch`, never a person for the last two.
  // `group_id` and `group_step` tie the steps of one card (0922): ids of this table, no one's data. They share their asker,
  // so a person's deletion takes them all, and retention takes them together (ops/retention/rules.ts).
  // `change_note` is what the approver asked to change, in their own words; it goes when either person is deleted.
  { kind: 'd1', name: 'outbox_actions', retention: 'retention_period', personKeys: ['asked_by', 'approver', 'approved_by', 'resolved_by', 'change_note_by'], export: true },
  { kind: 'd1', name: 'outbox_items', retention: 'retention_period', personKeys: ['resolved_by'], export: true },
]
