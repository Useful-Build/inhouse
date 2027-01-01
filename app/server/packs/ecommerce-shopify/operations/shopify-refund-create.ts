// `shopify.refund.create` (Stage 1 M3-S2, N21, section 0 Q1 and Q2): refunds line items (and shipping) on one order in
// the brand's connected Shopify store, for an exact amount in the shop's currency. Money and the customer: an exact
// approval every time, never covered by a grant, never collected (the 6th waiting card in a chat is refused
// `too_many_waiting`), and admins only: a member's refund is an admins card any active admin answers (M3-X, N25).
// `units` = the amount in minor units, so the ceiling's largest call (N24: $500 as 50,000 cents) bounds one refund.
// `resolve` refuses a currency other than the shop's (`ConnectedAccountFacts.currency`, copied from the hub), and every
// refund while the shop's currency isn't known. At the send the hub asks Shopify's suggested refund for these lines and
// sends only when it equals the amount ("the refund amount changed" otherwise), the amount explicit in its transactions
// (hub/packs/ecommerce-shopify/write/ops/refund-create.ts). The same check runs before the card (`problem`), so nobody
// approves an amount that leaves out tax or a discount. `notifyCustomer` sends only Shopify's own refund email; the card
// says whether it's asked to.
import { z } from 'zod'
import { currencyDigits } from '../../../../shared/currency-digits.ts'
import { detailOf, orderRow, refundLineRow, refundPaymentRows, stockRows, type CardFactsView } from '../../../outbox/detail.ts'
import { shopScope } from './shopify-order-tags.ts'
import type { MoneyAmount, OperationEntry } from '../../../outbox/operations/types.ts'

const ORDER_ID = /^gid:\/\/shopify\/Order\/[1-9][0-9]{0,19}$/
const LOCATION_ID = /^gid:\/\/shopify\/Location\/[1-9][0-9]{0,19}$/
const LINE_ITEM_ID = /^gid:\/\/shopify\/LineItem\/[1-9][0-9]{0,19}$/
/** The most minor units in one refund (shared/contract/ceiling.ts `LIMIT_MAX`; the hub's bound too). */
export const REFUND_MINOR_MAX = 1_000_000_000

export const RefundArgsSchema = z.strictObject({
  orderId: z.string().regex(ORDER_ID),
  lines: z.array(z.strictObject({
    lineItemId: z.string().regex(LINE_ITEM_ID), quantity: z.int().min(1).max(1000),
    /** With a restock: `cancel` for units that haven't shipped, `return` for ones that have. The hub refuses the send if that changed. */
    restockAs: z.enum(['cancel', 'return']).optional(),
  })).max(50)
    .refine(ls => new Set(ls.map(l => l.lineItemId)).size === ls.length, 'Each line once'),
  /** Shipping to refund, in the shop's minor units; absent, none. */
  shippingMinor: z.int().min(0).max(REFUND_MINOR_MAX).optional(),
  /** The whole refund, in the shop's minor units and currency: what the person approves and Shopify must suggest. */
  amount: z.strictObject({ minor: z.int().min(1).max(REFUND_MINOR_MAX), currency: z.string().regex(/^[A-Z]{3}$/).refine(c => currencyDigits(c) !== undefined, 'Not a currency') }),
  /** Put the refunded units back in stock. */
  restock: z.boolean(),
  /** Where they go back in stock. Shopify wants one for every restock. */
  restockLocationId: z.string().regex(LOCATION_ID).optional(),
  /** Let Shopify send the customer its own refund email (never words the agent writes). */
  notifyCustomer: z.boolean(),
})
  .refine(a => a.lines.length > 0 || (a.shippingMinor ?? 0) > 0, { path: ['lines'], message: 'Refund at least one line or the shipping' })
  .refine(a => !a.restock || a.lines.length > 0, { path: ['restock'], message: 'Nothing to restock' })
  .refine(a => a.restock === (a.restockLocationId !== undefined), { path: ['restockLocationId'], message: 'A location goes with a restock, and only then' })
  .refine(a => a.lines.every(l => a.restock === (l.restockAs !== undefined)), { path: ['lines'], message: 'Each line says restockAs with a restock, and only then' })
export type RefundArgs = z.infer<typeof RefundArgsSchema>

const num = (id: string) => id.slice(id.lastIndexOf('/') + 1)

/**
 * "$24.90", "¥2,490", "CA$24.90", "HUF 4,990.50": minor units in ISO 4217's digits (`shared/currency-digits.ts`, the
 * hub's too), shown with all of them (shown only; never computed with). Throws on a code the table doesn't have (the
 * arguments refuse one).
 */
export function moneyWords(m: MoneyAmount): string {
  const digits = currencyDigits(m.currency)
  if (digits === undefined) throw new Error('moneyWords: not a known currency')
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: m.currency, minimumFractionDigits: digits, maximumFractionDigits: digits })
    .format(m.minor / 10 ** digits)
}

const itemCount = (a: RefundArgs) => a.lines.reduce((n, l) => n + l.quantity, 0)
const itemsWords = (a: RefundArgs) => (itemCount(a) === 1 ? '1 item' : `${itemCount(a)} items`)
const shippingWords = (a: RefundArgs) => moneyWords({ minor: a.shippingMinor ?? 0, currency: a.amount.currency })
const restockWords = (a: RefundArgs) => (a.restockLocationId === undefined ? 'no' : `yes, at location ${num(a.restockLocationId)}`)
const lineWords = (l: RefundArgs['lines'][number]) => `${l.quantity} × line ${num(l.lineItemId)}`
/** What the restock does with the items, by whether they have shipped. A card made before lines said so has none. */
const restockAsWords = (a: RefundArgs): string[] => (['cancel', 'return'] as const).flatMap(as => {
  const own = a.lines.filter(l => l.restockAs === as)
  // Both kinds on one refund: which item is which. The card shows the store's names for the lines (item-detail.ts `plainLines`).
  if (own.length > 0 && own.length < a.lines.length) return [`${as === 'cancel' ? 'Not shipped, so cancelled' : 'Shipped, so counted as returned'}: ${own.map(lineWords).join('; ')}.`]
  const n = own.reduce((sum, l) => sum + l.quantity, 0)
  if (n === 0) return []
  if (as === 'cancel') return [n === 1 ? '1 item hasn’t shipped, so it’s cancelled.' : `${n} items haven’t shipped, so they’re cancelled.`]
  return [n === 1 ? '1 item has shipped, so it’s counted as returned.' : `${n} items have shipped, so they’re counted as returned.`]
})
/** Said as what is asked: whether the order has an address to email isn't read. */
const emailWords = (a: RefundArgs) => `Shopify is asked to email the customer about the refund: ${a.notifyCustomer ? 'yes' : 'no'}.`

const UNCHECKED_NOTE = 'Shopify couldn’t be asked for the items’ names or to check the amount.'

/** Said before the yes when all or part of the money was paid outside Shopify: no refund there moves it. */
function byHandNote(a: RefundArgs, f: CardFactsView): string | null {
  const minor = (f.refund?.payments ?? []).reduce((sum, p) => sum + (p.manual ? p.minor : 0), 0)
  if (minor === 0) return null
  const amount = moneyWords({ minor, currency: a.amount.currency })
  return minor === a.amount.minor ? `Shopify only records this refund. Someone has to pay the customer ${amount} by hand.`
    : `Shopify only records ${amount} of this refund. Someone has to pay the customer that part by hand.`
}

/** Why Shopify would refuse this refund as it is now, for the agent to put right or tell the person. */
function refundProblem(a: RefundArgs, f: CardFactsView): string | null {
  const r = f.refund
  const nothing = 'so nothing was asked or sent.'
  switch (r?.problem) {
    case undefined: case null: return null
    case 'order': {
      const order = f.order(a.orderId)
      return order?.found === false && order.outOfReach
        ? `Inhouse’s write app can’t find this order in Shopify, ${nothing} It doesn’t have the read_all_orders permission, so it can’t reach an order older than 60 days. If this one is older, tell the person that an Admin needs to add that permission to Inhouse’s write app in Shopify. If it’s newer, check the order’s id.`
        : `Shopify has no such order, ${nothing} Check the order’s id.`
    }
    case 'currency': return `This order wasn’t paid in the shop’s own currency, and Inhouse can’t refund those yet, ${nothing} It has to be refunded in Shopify.`
    case 'quantity': {
      const over = a.lines.flatMap(l => {
        const s = r.lines.find(x => x.id === l.lineItemId)
        return s?.found && l.quantity > s.left ? [`line ${num(l.lineItemId)} has ${s.left} left to refund, not ${l.quantity}`] : []
      })
      return `That is more than can be refunded (${over.join('; ')}), ${nothing}`
    }
    case 'amount_changed': return r.suggestedMinor === null || r.suggestedMinor === 0 ? `Shopify has nothing to refund for that, ${nothing} It may be refunded already.`
      : `For exactly these items and this shipping, Shopify refunds ${moneyWords({ minor: r.suggestedMinor, currency: a.amount.currency })} (${r.suggestedMinor} in minor units), with tax and discounts counted, not ${moneyWords(a.amount)}, ${nothing} If that is what the person wants, propose it with that amount, and say it’s different from any amount they named.`
    case 'transactions': return `Inhouse couldn’t match that amount to the order’s payments, ${nothing} It has to be refunded in Shopify.`
    case 'restock_part_fulfilled': return `Some units of a line have shipped and some haven’t, so it isn’t clear which would go back in stock, ${nothing} Propose the refund without a restock, and the stock change on its own.`
    case 'shipping_changed': return `A line’s restockAs doesn’t fit what has shipped, ${nothing} A line goes back as a cancel only while none of its units has shipped, and as a return only once they all have. Read the order again and tell the person if an item has shipped.`
    case 'restocked_by_return': return `A return on this order already put units of one of these items back in stock, and a restock here may add them a second time, ${nothing} Propose the refund without a restock. If other units of the item came back too, propose that stock change on its own.`
    case 'returns_uncounted': return `Inhouse can’t read all of this order’s returns, so it can’t tell whether these units are back in stock already, ${nothing} Most likely, Inhouse’s write app doesn’t have the read_returns permission, which an Admin can add in Shopify. Tell the person that. Propose the refund without a restock. If the units aren’t back in stock yet, propose that stock change on its own.`
    case 'return_processed': return `A return with one of these items was already processed, and Inhouse can’t pay back a processed return yet, ${nothing} Tell the person that, and to refund it in Shopify if the customer is still owed money. Don’t propose this refund again, with or without a restock.`
    case 'refund_refused': return `Shopify wouldn’t work out this refund, ${nothing} Tell the person to check the order in Shopify and refund it there. Don’t propose this refund again.`
  }
}

export const shopifyRefundCreate: OperationEntry<RefundArgs> & { key: 'shopify.refund.create' } = {
  key: 'shopify.refund.create',
  tool: 'shopify_refund_create',
  description: 'Refund line items and shipping on one order in the connected Shopify store, for an exact amount in the shop\'s currency (minor units, such as cents). An admin approves every refund exactly. The amount has to be Shopify\'s own for those lines, with tax and discounts counted: a different one is answered with the right one before anyone is asked. A restock names the location the items go back to (its id from inventory_levels_get) and, on each line, restockAs: cancel when its units haven\'t shipped, return when they have (order_get\'s unfulfilledQuantity).',
  promptWords: 'refund items or shipping on an order in the Shopify store',
  pageLine: 'Refund items and shipping on a Shopify order in your store currency. Shopify may email the customer a refund notice.',
  args: RefundArgsSchema,
  connector: 'shopify',
  scope: (a, f) => {
    const currency = f.accounts.shopify?.currency ?? null
    // The shop's currency isn't known yet (the hub hasn't read it): no refund until it is.
    if (currency === null) return { refuse: 'account_unavailable', detail: 'The shop’s currency isn’t known yet, so nothing was asked or sent. Try the refund again in a little while.' }
    if (a.amount.currency !== currency) return { refuse: 'invalid_args', detail: `A refund has to be in the shop’s own currency, ${currency}, so nothing was asked or sent. Work out the amount in ${currency} and propose it again.` }
    return shopScope('shopify.refund.create', f)
  },
  records: () => 1,
  units: a => a.amount.minor,
  unitsLabel: 'minor currency units',
  // Every line, the shipping, the amount, the restock and the email: nothing a person approves is cut.
  itemLine: (a, f) => {
    const shop = f.accounts.shopify?.shop
    return [
      `Refund ${moneyWords(a.amount)} (${a.amount.currency}) on order ${num(a.orderId)}${shop ? ` (${shop})` : ''}`,
      ...(a.lines.length > 0 ? [`${a.lines.map(l => `${lineWords(l)}${l.restockAs === undefined ? '' : ` (${l.restockAs})`}`).join(', ')}`] : []),
      `shipping ${shippingWords(a)}`,
      `restock: ${restockWords(a)}`,
      `refund email: ${a.notifyCustomer ? 'yes' : 'no'}`,
    ].join('; ')
  },
  // Stage 1 M3 (card details): the order's name and customer, with the refund's own amount (never the order's total).
  // Each line is named by the store, so the person sees what is refunded, never the agent's word for it.
  facts: a => ({
    orderIds: [a.orderId], variantIds: [],
    refund: { orderId: a.orderId, lines: a.lines, ...(a.shippingMinor !== undefined ? { shippingMinor: a.shippingMinor } : {}), amount: a.amount, restock: a.restock },
    ...(a.restockLocationId === undefined ? {} : { stock: { locationId: a.restockLocationId } }),
  }),
  detail: (a, f) => {
    const order = orderRow(f, a.orderId, { words: moneyWords(a.amount), currency: a.amount.currency })
    if (f.refund === undefined) return order === undefined ? null : { rows: [order, ...stockRows(f)], note: UNCHECKED_NOTE }
    const found = detailOf([order, ...a.lines.map(l => refundLineRow(f, l.lineItemId, l.quantity)), ...refundPaymentRows(f, minor => moneyWords({ minor, currency: a.amount.currency }))])
    const rows = found === null ? null : { rows: [...found.rows, ...stockRows(f)] }
    const note = byHandNote(a, f)
    return note === null ? rows : { rows: rows?.rows ?? [], note }
  },
  unreadNote: UNCHECKED_NOTE,
  problem: refundProblem,
  oncePerCard: a => [...a.lines.map(l => l.lineItemId), ...((a.shippingMinor ?? 0) > 0 ? [`shipping of ${a.orderId}`] : [])],
  effects: { money: true, customer: true, destructive: false, access: false, unreviewed: false },
  memberMay: false,
  reversible: false,
  idempotent: false,
  coalesces: false,
  amount: a => ({ ...a.amount }),
  // N24: no grant; $500 in the shop's minor units at most in one refund. No daily figure applies (no grant covers it).
  defaults: { grant: null, ceiling: { perDayMax: 50_000, unitsMax: 50_000 } },
  card: a => ({
    title: `Refund ${moneyWords(a.amount)} (${a.amount.currency}) on order ${num(a.orderId)}`,
    lines: [
      `${itemsWords(a)}, shipping ${shippingWords(a)}.`,
      ...a.lines.map(lineWords),
      `Restock the items: ${restockWords(a)}.`,
      ...restockAsWords(a),
      emailWords(a),
    ],
  }),
}
