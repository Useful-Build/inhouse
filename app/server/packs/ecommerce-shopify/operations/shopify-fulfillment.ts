// `shopify.fulfillment.create` and `shopify.fulfillment.update_tracking`: one order marked shipped, and a shipment's
// tracking added or replaced, in the brand's connected Shopify store. Only for what the brand ships itself: the hub
// refuses, by name, what a fulfillment service ships (hub/packs/ecommerce-shopify/write/ops/fulfillment.ts).
//
// Both reach a customer, so each is an exact approval every time, never under a grant and never set to Always allow: the
// customer's order page says shipped and shows the tracking link they follow, and Shopify can email them. Marking
// shipped can also take the payment, in a store set to capture when an order is fulfilled, and it isn't taken back from
// here. Tracking moves no money, but a wrong link is one a customer follows. A member may approve either.
//
// Shopify's shipping emails are off unless the arguments ask for one, and the card says which.
import { z } from 'zod'
import type { OperationEntry } from '../../../outbox/operations/types.ts'
import type { ResolveFacts } from '../../../permissions/types.ts'
import { orderNumber, shopScope } from './shopify-order-tags.ts'
import { detailOf, orderRow } from '../../../outbox/detail.ts'
import type { CardFactsView } from '../../../outbox/detail.ts'

const ORDER_ID = /^gid:\/\/shopify\/Order\/[1-9][0-9]{0,19}$/
/** One line of plain characters with no space at either end. */
const line = (max: number) => z.string().min(1).max(max).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u).refine(s => s === s.trim(), 'No surrounding space')
/** A new number is letters, digits and hyphens only (the hub's rule); the link is https, since the customer follows it. */
const TrackingSchema = z.strictObject({
  number: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/),
  company: line(100).optional(),
  url: z.string().max(500).regex(/^https:\/\/[^\s\p{Cc}\p{Cf}]+$/u).refine(u => URL.canParse(u), 'Not a link').optional(),
})
type Tracking = z.infer<typeof TrackingSchema>

/** `notifyCustomer` is optional to the agent and always sent: absent, it's false (in the hashed arguments). */
export const FulfillmentCreateArgsSchema = z.strictObject({ orderId: z.string().regex(ORDER_ID), tracking: TrackingSchema.optional(), notifyCustomer: z.boolean().default(false) })
export type FulfillmentCreateArgs = z.infer<typeof FulfillmentCreateArgsSchema>
export const TrackingUpdateArgsSchema = z.strictObject({ orderId: z.string().regex(ORDER_ID), tracking: TrackingSchema, replaces: line(100).optional(), notifyCustomer: z.boolean().default(false) })
export type TrackingUpdateArgs = z.infer<typeof TrackingUpdateArgsSchema>

const at = (f: ResolveFacts) => (f.accounts.shopify?.shop ? ` (${f.accounts.shopify.shop})` : '')
const trackingWords = (t: Tracking) => `${t.number}${t.company !== undefined ? ` (${t.company})` : ''}${t.url !== undefined ? `, link ${t.url}` : ''}`
/** Said as what is asked: whether the order has an address to email isn't read. */
const emailLine = (a: { notifyCustomer: boolean }, about: string) => `Shopify is asked to email the customer ${about}: ${a.notifyCustomer ? 'yes' : 'no'}.`
const emailWords = (a: { notifyCustomer: boolean }) => `email the customer: ${a.notifyCustomer ? 'yes' : 'no'}`

const shipping = {
  connector: 'shopify',
  records: () => 1,
  units: () => 1,
  unitsLabel: 'orders',
  facts: (a: { orderId: string }) => ({ orderIds: [a.orderId], variantIds: [] }),
  detail: (a: { orderId: string }, f: CardFactsView) => detailOf([orderRow(f, a.orderId)]),
  effects: { money: false, customer: true, destructive: false, access: false, unreviewed: false },
  idempotent: false,
  coalesces: false,
  defaults: { grant: null, ceiling: { perDayMax: 50, unitsMax: 1 } },
} as const

export const shopifyFulfillmentCreate: OperationEntry<FulfillmentCreateArgs> & { key: 'shopify.fulfillment.create' } = {
  ...shipping,
  key: 'shopify.fulfillment.create',
  tool: 'shopify_fulfillment_create',
  description: 'Mark one order in the connected Shopify store as shipped: everything of it that still ships from the brand\'s own locations, as one shipment. Only after the person said it has shipped. `tracking` is optional: the number (letters, digits and hyphens), and the carrier (`company`) and an https `url` when known. Shopify emails the customer a shipping confirmation only when `notifyCustomer` is true, and only say so when the person asked for the email. In a store that takes payment when an order ships, this takes it. Never for what a fulfillment service ships: that service marks it shipped itself, and the call is refused. Refused when nothing is left to ship, it\'s on hold, or it ships from more than one location. An order already marked shipped is refused too: to put a number on it, use shopify_fulfillment_update_tracking. It isn\'t taken back from here. One order to a card, and only an Admin approves it.',
  promptWords: 'mark an order in the Shopify store as shipped, with its tracking, only for what the brand ships itself',
  pageLine: 'Mark an order as shipped in Shopify, with tracking if there is any. Only for what you ship yourself. Shopify emails the customer only when the card says so.',
  args: FulfillmentCreateArgsSchema,
  scope: (_a, f) => shopScope('shopify.fulfillment.create', f),
  reversible: false,
  // It can take the payment in a store that captures when an order ships, so it's an Admin's to approve, as a refund is.
  memberMay: false,
  // One yes can't mark several orders shipped: each may take a payment, and none is taken back.
  oncePerCard: () => ['an order marked shipped'],
  oncePerCardRefusal: 'A card marks one order shipped at most, and an earlier step already marks one, so nothing was asked or sent. Ask for each other one on its own.',
  itemLine: (a, f) => `Order ${orderNumber(a.orderId)}${at(f)}: mark shipped, ${a.tracking !== undefined ? `tracking ${trackingWords(a.tracking)}` : 'no tracking'}, ${emailWords(a)}`,
  card: a => ({
    title: `Mark order ${orderNumber(a.orderId)} as shipped`,
    lines: [
      'Everything that still ships from your own locations is marked shipped. What a fulfillment service ships is left alone.',
      a.tracking !== undefined ? `Tracking: ${trackingWords(a.tracking)}` : 'No tracking number.',
      emailLine(a, 'a shipping confirmation'),
      'If the store takes payment when an order ships, this takes it.',
    ],
  }),
}

export const shopifyTrackingUpdate: OperationEntry<TrackingUpdateArgs> & { key: 'shopify.fulfillment.update_tracking' } = {
  ...shipping,
  key: 'shopify.fulfillment.update_tracking',
  tool: 'shopify_fulfillment_update_tracking',
  description: 'Add tracking to a shipped order in the connected Shopify store, or fix it. `tracking` is the new number (letters, digits and hyphens), and the carrier (`company`) and an https `url` when known. To fix a number, pass the one on the shipment now (order_tracking_get shows it) as `replaces`; leave `replaces` out only to add tracking to a shipment that has none. The customer sees the new tracking on their order page; Shopify emails them only when `notifyCustomer` is true, and only say so when the person asked for the email. Never for a shipment a fulfillment service made: the call is refused. Refused when the order hasn\'t shipped, the shipment already has this tracking, `replaces` is on no shipment, or it isn\'t clear which shipment is meant. A person approves every one exactly.',
  promptWords: 'add or fix the tracking of a shipped order in the Shopify store',
  pageLine: 'Add a tracking number to a shipped order in Shopify, or replace a wrong one. Shopify emails the customer only when the card says so.',
  args: TrackingUpdateArgsSchema,
  scope: (_a, f) => shopScope('shopify.fulfillment.update_tracking', f),
  // The old number goes back the same way.
  reversible: true,
  memberMay: true,
  itemLine: (a, f) => `Order ${orderNumber(a.orderId)}${at(f)}: ${a.replaces !== undefined ? `replace tracking ${a.replaces} with` : 'add tracking'} ${trackingWords(a.tracking)}, ${emailWords(a)}`,
  card: a => ({
    title: `${a.replaces !== undefined ? 'Replace the tracking on' : 'Add tracking to'} order ${orderNumber(a.orderId)}`,
    lines: [
      `New tracking: ${trackingWords(a.tracking)}`,
      ...(a.replaces !== undefined ? [`Replaces: ${a.replaces}`] : []),
      'The customer sees it on their order page.',
      emailLine(a, 'about the tracking'),
    ],
  }),
}
