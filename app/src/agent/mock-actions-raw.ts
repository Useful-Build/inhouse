// The shapes of the batches and operations in sample-data/actions.json, as mock-actions.ts reads them.
export type RawBatch = { id: string; chatId: string; title: string; unitsLabel: string; guardrail: 'bulk' | 'count'; askedAt: string } & (
  | { kind: 'tags'; count: number; firstOrder: number; tag: string; customers: [string, string][] }
  | { kind: 'restock'; firstItem: number; location: number; reason: string; quantities: number[] }
) & {
  /** A batch that has already gone out, in part: the positions of the items that didn't ("447 of 450 went out"). */
  settled?: { failed: number[]; approvedAt: string }
}
export type ToolKey = 'shopify' | 'slack'
/** An operation as the demo knows it: its permission's words and default limits (server/outbox/operations). */
export interface RawOperation {
  title: string; tool: ToolKey; scope: string; unitsLabel: string
  /** The default grant's limits; null for an operation no grant covers (it is always an exact approval). */
  perDay: number | null; unitsMax: number | null
  ceilingPerDay: number; ceilingUnitsMax: number; reversible?: boolean; customerNotTold?: true
}
