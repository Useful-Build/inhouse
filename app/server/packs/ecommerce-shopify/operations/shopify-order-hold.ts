// `shopify.order.hold` and `shopify.order.release_hold`: one order kept from shipping in the brand's connected Shopify
// store, and Inhouse's own hold taken off again. A held order leaves the late list while its customer still waits, so each
// is an exact approval (`customer`), never under a grant, and the tool says it isn't for a late order. The hub reads the
// order's parts right before it sends, holds what is still open and releases only holds Inhouse placed
// (hub/packs/ecommerce-shopify/write/ops/order-hold.ts). A member may approve either.
import { z } from 'zod'
import type { OperationEntry } from '../../../outbox/operations/types.ts'
import type { ResolveFacts } from '../../../permissions/types.ts'
import { orderNumber, shopScope } from './shopify-order-tags.ts'
import { detailOf, orderRow } from '../../../outbox/detail.ts'
import type { CardFactsView } from '../../../outbox/detail.ts'

const orderId = z.string().regex(/^gid:\/\/shopify\/Order\/[1-9][0-9]{0,19}$/)
export const OrderHoldArgsSchema = z.strictObject({ orderId, reason: z.enum(['oversold', 'bad_batch', 'fraud_warning']) })
export type OrderHoldArgs = z.infer<typeof OrderHoldArgsSchema>
export const OrderReleaseHoldArgsSchema = z.strictObject({ orderId })
export type OrderReleaseHoldArgs = z.infer<typeof OrderReleaseHoldArgsSchema>

const REASON_WORDS: Readonly<Record<OrderHoldArgs['reason'], string>> = { oversold: 'oversold stock', bad_batch: 'bad batch', fraud_warning: 'fraud warning' }
const at = (f: ResolveFacts) => (f.accounts.shopify?.shop ? ` (${f.accounts.shopify.shop})` : '')

const hold = {
  connector: 'shopify',
  records: () => 1,
  units: () => 1,
  unitsLabel: 'orders',
  facts: (a: { orderId: string }) => ({ orderIds: [a.orderId], variantIds: [] }),
  detail: (a: { orderId: string }, f: CardFactsView) => detailOf([orderRow(f, a.orderId)]),
  effects: { money: false, customer: true, destructive: false, access: false, unreviewed: false },
  customerNotTold: true,
  memberMay: true,
  reversible: true,
  idempotent: false,
  coalesces: false,
  defaults: { grant: null, ceiling: { perDayMax: 50, unitsMax: 1 } },
} as const

export const shopifyOrderHold: OperationEntry<OrderHoldArgs> & { key: 'shopify.order.hold' } = {
  ...hold,
  key: 'shopify.order.hold',
  holdsOrder: 'place',
  tool: 'shopify_order_hold',
  description: 'Put one order in the connected Shopify store on hold, so what hasn\'t shipped yet stays until the hold is released. Only for oversold stock, a bad batch or a fraud warning. Never for a late order: a held order leaves the late list while its customer still waits. No one is notified, the customer included. Refused when it\'s already on hold or nothing is left to ship. Undo it with shopify_order_release_hold. A person approves every one exactly.',
  promptWords: 'hold an order in the Shopify store so it doesn\'t ship, for oversold stock, a bad batch or a fraud warning and never because it\'s late',
  pageLine: 'Keep an order in Shopify from shipping until the hold is released. The customer isn\'t told.',
  args: OrderHoldArgsSchema,
  scope: (_a, f) => shopScope('shopify.order.hold', f),
  itemLine: (a, f) => `Order ${orderNumber(a.orderId)}${at(f)}: hold, ${REASON_WORDS[a.reason]}`,
  itemRow: a => ({ ref: `Order ${orderNumber(a.orderId)}`, change: `hold, ${REASON_WORDS[a.reason]}` }),
  card: a => ({
    title: `Hold order ${orderNumber(a.orderId)}`,
    lines: ['What hasn’t shipped yet stays until the hold is released.', 'The customer isn’t told.', `Reason: ${REASON_WORDS[a.reason]}`],
  }),
}

export const shopifyOrderReleaseHold: OperationEntry<OrderReleaseHoldArgs> & { key: 'shopify.order.release_hold' } = {
  ...hold,
  key: 'shopify.order.release_hold',
  holdsOrder: 'release',
  tool: 'shopify_order_release_hold',
  description: 'Release the hold Inhouse placed on one order in the connected Shopify store: the undo of shopify_order_hold. Never releases a hold that a person or another app placed, and the order stays on hold while one is left. Only once what it was held for is settled. No one is notified, the customer included. Refused when Inhouse has no hold on it. A person approves every one exactly.',
  promptWords: 'release Inhouse\'s own hold on an order in the Shopify store',
  pageLine: 'Take Inhouse\'s own hold off an order in Shopify, so it can ship. Holds from people or other apps stay.',
  args: OrderReleaseHoldArgsSchema,
  scope: (_a, f) => shopScope('shopify.order.release_hold', f),
  itemLine: (a, f) => `Order ${orderNumber(a.orderId)}${at(f)}: release Inhouse’s hold`,
  itemRow: a => ({ ref: `Order ${orderNumber(a.orderId)}`, change: 'release Inhouse’s hold' }),
  card: a => ({
    title: `Release the hold on order ${orderNumber(a.orderId)}`,
    lines: ['It can ship again, unless someone else has a hold on it. Only Inhouse’s own hold is released.', 'The customer isn’t told.'],
  }),
}
