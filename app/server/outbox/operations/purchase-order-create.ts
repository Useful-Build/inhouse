// `purchase_order.create`: one purchase order to one supplier, kept in Inhouse as a record and a spreadsheet for a person to
// send. It contacts nobody. The agent names the products and how many (`PurchaseOrderInputSchema`); the server fills in
// the rest from what it knows (stock/orders.ts `orderArgs`), so what a person approves is the whole order as it's made.
import { z } from 'zod'
import { count, units } from '../../../shared/reorder.ts'
import { WORDS } from '../../stock/words.ts'
import type { OperationEntry } from './types.ts'

const VariantIdSchema = z.string().regex(/^gid:\/\/shopify\/ProductVariant\/[0-9]{1,20}$/)
const QuantitySchema = z.int().min(1).max(1_000_000)
const LINES_MAX = 100
const once = (ls: readonly { variant_id: string }[]) => new Set(ls.map(l => l.variant_id)).size === ls.length

/** What the agent gives. */
export const PurchaseOrderInputSchema = z.strictObject({
  lines: z.array(z.strictObject({ variant_id: VariantIdSchema.describe('As supply_get gives it.'), quantity: QuantitySchema.describe('Units to order.') })).min(1).max(LINES_MAX)
    .refine(once, 'Each product once').describe('The products, all from one supplier.'),
  expected_on: z.iso.date().describe('The day the stock should arrive, YYYY-MM-DD, only when the person named one. Left out, it is worked out from the delivery days.').optional(),
})

/** The order as it's approved, stored and made. `unitCost` in the currency's minor units. */
export const PurchaseOrderArgsSchema = z.strictObject({
  supplier: z.string().min(1).max(255),
  currency: z.string().regex(/^[A-Z]{3}$/),
  expectedOn: z.iso.date(),
  lines: z.array(z.strictObject({ variantId: VariantIdSchema, sku: z.string().max(255).nullable(), title: z.string().min(1).max(600), quantity: QuantitySchema, unitCost: z.int().min(1) })).min(1).max(LINES_MAX),
}).refine(a => Number.isSafeInteger(orderTotal(a)), 'The total is too large')
export type PurchaseOrderArgs = z.infer<typeof PurchaseOrderArgsSchema>

export const orderTotal = (a: { lines: readonly { quantity: number; unitCost: number }[] }): number => a.lines.reduce((sum, l) => sum + l.quantity * l.unitCost, 0)
const orderUnits = (a: PurchaseOrderArgs): number => a.lines.reduce((sum, l) => sum + l.quantity, 0)

function linesOf(a: PurchaseOrderArgs): string[] {
  const money = (minor: number) => WORDS.money({ minor, currency: a.currency })
  return [
    ...a.lines.map(l => `${count(l.quantity)} × ${l.title}${l.sku === null ? '' : ` (${l.sku})`}, ${money(l.unitCost)} each, ${money(l.quantity * l.unitCost)}`),
    `Total: ${money(orderTotal(a))}`, `Expected: ${WORDS.day(a.expectedOn)}`, 'Nothing is sent to the supplier. You get the file and a message to send.',
  ]
}

export const purchaseOrderCreate: OperationEntry<PurchaseOrderArgs> & { key: 'purchase_order.create' } = {
  key: 'purchase_order.create',
  tool: 'purchase_order_create',
  description: "Make a purchase order for one supplier: a numbered order and its spreadsheet, kept in this task and the Library. It sends nothing and never contacts the supplier. Name each product by its variant_id from supply_get and how many to order, use supply_get's order_quantity unless the person asked for another, and make one order for each supplier. Suppliers, prices and delivery days come from the saved supply facts: save what the person tells you with supply_save first. A person approves each order, every time. Its units then count as on their way until the day they're expected.",
  promptWords: 'make a purchase order for the person to send to a supplier',
  args: PurchaseOrderArgsSchema,
  connector: 'inhouse',
  scope: () => ({}),
  records: () => 1,
  units: orderTotal,
  unitsLabel: 'minor currency units',
  itemLine: a => `Purchase order to ${a.supplier}: ${linesOf(a).join('; ')}`,
  effects: { money: true, customer: false, destructive: false, access: false, unreviewed: false },
  amount: a => ({ minor: orderTotal(a), currency: a.currency }),
  memberMay: true,
  reversible: true,
  idempotent: false,
  coalesces: false,
  defaults: { grant: null },
  card: a => ({ title: `Order ${units(orderUnits(a))} from ${a.supplier}`, lines: linesOf(a) }),
}
