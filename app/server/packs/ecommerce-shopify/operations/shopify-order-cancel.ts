// `shopify.order.cancel`: cancels one order in the brand's connected Shopify store. It can't be undone and the customer's
// order is gone, so it is an exact approval every time, never under a grant ("Always allow") and never collected, and
// admins only: a member's cancel is a card any active admin answers. One order a call, and one cancel a card: a fix's
// card of several steps takes a single cancel (`oncePerCard`).
//
// It never refunds: the arguments have no refund field (the schema is strict, so one is refused), and the hub sends
// Shopify's "no refund" with every cancel (hub/packs/ecommerce-shopify/write/ops/order-cancel.ts). Money goes back only
// through `shopify.refund.create`, and the card says so. The restock is the person's choice, shown on the card. The
// customer is emailed only when `notifyCustomer` is true (absent: false), and the card says which.
import { z } from 'zod'
import { detailOf, orderRow, type CardFactsView } from '../../../outbox/detail.ts'
import type { OperationEntry } from '../../../outbox/operations/types.ts'
import { orderNumber, shopScope } from './shopify-order-tags.ts'

export const OrderCancelArgsSchema = z.strictObject({
  orderId: z.string().regex(/^gid:\/\/shopify\/Order\/[1-9][0-9]{0,19}$/),
  /** Why, from Shopify's own list. */
  reason: z.enum(['customer', 'inventory', 'fraud', 'declined', 'staff', 'other']),
  /** Put the order's items back in stock. */
  restock: z.boolean(),
  /** Let Shopify send the customer its own cancellation email (never words the agent writes). Absent: no email. */
  notifyCustomer: z.boolean().default(false),
})
export type OrderCancelArgs = z.infer<typeof OrderCancelArgsSchema>

const REASON_WORDS: Readonly<Record<OrderCancelArgs['reason'], string>> = {
  customer: 'the customer asked', inventory: 'not enough stock', fraud: 'fraud', declined: 'payment declined', staff: 'staff error', other: 'other',
}
const yesNo = (v: boolean) => (v ? 'yes' : 'no')

export const shopifyOrderCancel: OperationEntry<OrderCancelArgs> & { key: 'shopify.order.cancel' } = {
  key: 'shopify.order.cancel',
  tool: 'shopify_order_cancel',
  description: 'Cancel one order in the connected Shopify store. It can\'t be undone. No refund is issued: money goes back only through shopify_refund_create, proposed on its own, and Shopify releases a payment that was only authorized and never charged. Say why (reason) and whether to put the items back in stock (restock). notifyCustomer asks Shopify to email the customer its cancellation notice: leave it out unless the person asked for the customer to be told. Refused when the order is already cancelled. An admin approves every one exactly.',
  promptWords: 'cancel an order in the Shopify store, for good and with no refund',
  pageLine: "Cancel an order in Shopify, with no refund. Can't be undone.",
  args: OrderCancelArgsSchema,
  connector: 'shopify',
  scope: (_a, f) => shopScope('shopify.order.cancel', f),
  records: () => 1,
  units: () => 1,
  unitsLabel: 'orders',
  // The restock, the email and the reason: nothing a person approves is cut.
  itemLine: (a, f) => {
    const shop = f.accounts.shopify?.shop
    return `Order ${orderNumber(a.orderId)}${shop ? ` (${shop})` : ''}: cancel, no refund; restock: ${yesNo(a.restock)}; customer email: ${yesNo(a.notifyCustomer)}; reason: ${REASON_WORDS[a.reason]}`
  },
  facts: a => ({ orderIds: [a.orderId], variantIds: [] }),
  detail: (a, f: CardFactsView) => detailOf([orderRow(f, a.orderId)]),
  // One yes cancels one order: a card of several steps holds one cancel at most, whichever order each names.
  oncePerCard: () => ['an order cancel'],
  oncePerCardRefusal: 'A card cancels one order at most, and an earlier step already cancels one, so nothing was asked or sent. Ask for each other cancel on its own.',
  effects: { money: false, customer: true, destructive: true, access: false, unreviewed: false },
  memberMay: false,
  reversible: false,
  idempotent: false,
  coalesces: false,
  // No grant covers it, so no daily figure applies; one order a call.
  defaults: { grant: null, ceiling: { perDayMax: 50, unitsMax: 1 } },
  card: a => ({
    title: `Cancel order ${orderNumber(a.orderId)}`,
    lines: [
      'This can’t be undone.',
      'No refund is issued. Use Refund for that. Shopify releases a payment that was only authorized, not charged.',
      `Restock the items: ${yesNo(a.restock)}.`,
      a.notifyCustomer ? 'Shopify emails the customer that the order is cancelled.' : 'The customer isn’t emailed.',
      `Reason: ${REASON_WORDS[a.reason]}`,
    ],
  }),
}
