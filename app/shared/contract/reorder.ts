// What Today's low stock card says about each variant to reorder, as stored, served and drawn: the facts the sum read,
// what it gave and what it's missing. The sum itself is shared/reorder.ts, never the model.
import { z } from 'zod'
import { InstantSchema, MoneySchema } from './common.ts'
import { REORDER_LINES_MAX, SUPPLY_FACTS } from '../reorder.ts'

/** A brand-local calendar date. */
export const LocalDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

export const ReorderLineSchema = z.strictObject({
  variantId: z.string(),
  sku: z.string().nullable(),
  /** The product, with the variant's own title when it has one ("Wool socks, Large"). */
  title: z.string(),
  supplier: z.string().nullable(),
  deliveryDays: z.number().int().nullable(),
  minOrder: z.number().int().nullable(),
  packSize: z.number().int().nullable(),
  unitCost: MoneySchema.nullable(),
  /** Units sold in the last `soldDays` closed days, available now, and on their way. */
  sold: z.number().int(),
  /** The days of those it could sell, when not all: the pace is over these. */
  days: z.number().int().min(1).optional(),
  available: z.number().int(),
  onWay: z.number().int(),
  daysLeft: z.number().int(),
  runOut: LocalDateSchema,
  /** Null without the delivery days. */
  orderBy: LocalDateSchema.nullable(),
  /** What the delivery time and the cover take beyond the stock, before the minimum order and the pack size. */
  need: z.number().int().nullable(),
  /** Null while a fact it depends on isn't known. */
  quantity: z.number().int().nullable(),
  cost: MoneySchema.nullable(),
  missing: z.array(z.enum(SUPPLY_FACTS)),
  /** An order of ours still open past its day, so it no longer counts in `onWay`. Its stock may be in: only a person can say. */
  overdue: z.strictObject({ order: z.number().int(), expectedOn: LocalDateSchema }).optional(),
  /** `sold` may be of fewer days than `soldDays` (reorder.ts `paceMayBeLow`), so it may run out sooner and need more. */
  paceLow: z.literal(true).optional(),
})
export type ReorderLine = z.infer<typeof ReorderLineSchema>

export const ReorderSchema = z.strictObject({
  /** The brand's local date the sum counts from. */
  today: LocalDateSchema,
  /** When the lead's stock was read from Shopify. */
  readAt: InstantSchema,
  soldDays: z.number().int(),
  coverDays: z.number().int(),
  /** The one to order first leads. */
  lines: z.array(ReorderLineSchema).min(1).max(REORDER_LINES_MAX),
  total: z.number().int(),
})
export type Reorder = z.infer<typeof ReorderSchema>

/** A stored card as any build reads it: a field a newer build added is dropped, and one it changed leaves the card without its sum. */
export const StoredReorderSchema = z.object({
  ...ReorderSchema.shape, lines: z.array(z.object({ ...ReorderLineSchema.shape, missing: z.array(z.string()).transform(all => SUPPLY_FACTS.filter(f => all.includes(f))) })).min(1),
}).optional().catch(undefined)
