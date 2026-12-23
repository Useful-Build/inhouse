// What a reorder plan is worked out from: one variant's units and what is known about buying it. Pure and without a
// schema, so the server, the demo and the tests share it.
import type { Money } from './contract/common.ts'

/** The closed days the pace is read from. */
export const SOLD_DAYS = 14

/** What a person, or for the first and last Shopify, knows about buying a variant. */
export type SupplyFact = 'supplier' | 'delivery_days' | 'min_order' | 'pack_size' | 'unit_cost'
export interface Supply { supplier: string | null; deliveryDays: number | null; minOrder: number | null; packSize: number | null; unitCost: Money | null }

/** One variant's units: sold in the last `SOLD_DAYS` closed days, available, Shopify's incoming, and on our own open purchase orders. */
export interface StockFacts { sold: number; available: number; incoming: number; ordered: number }

/** A variant that sold, as the plan reads it: its stock (read at `readAtMs`) and its supply facts. */
export interface StockedItem { variantId: string; sku: string | null; title: string; stock: StockFacts; supply: Supply; readAtMs: number }

/** `date` (YYYY-MM-DD) plus calendar days: no clock change or year's end moves it. */
export const plusDays = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
