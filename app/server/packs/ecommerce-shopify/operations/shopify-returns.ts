// `shopify.return.approve`, `shopify.return.decline` and `shopify.return.process`: a customer's return request answered,
// and a return's items received and put back in stock, in the brand's connected Shopify store. Each reaches a customer
// (their return changes, and Shopify can email them), and a decline or a processed return can't be taken back, so each
// is an exact approval every time, never under a grant and never set to Always allow. A member may approve one.
//
// Processing never refunds: the card says so, and the hub builds no refund field at all
// (hub/packs/ecommerce-shopify/write/ops/returns.ts). Money leaves through `shopify.refund.create` alone. Shopify's own
// emails are off unless the arguments ask for one, and the card says which.
//
// The agent's reads name a return by its order and its own name, so the arguments do too; the hub finds the return
// right before it sends and refuses one that already is what the change would make it.
import { z } from 'zod'
import type { OperationEntry } from '../../../outbox/operations/types.ts'
import type { ResolveFacts } from '../../../permissions/types.ts'
import { orderNumber, shopScope } from './shopify-order-tags.ts'
import { orderRow, stockRows } from '../../../outbox/detail.ts'
import type { CardFactsView } from '../../../outbox/detail.ts'

const ORDER_ID = /^gid:\/\/shopify\/Order\/[1-9][0-9]{0,19}$/
const LOCATION_ID = /^gid:\/\/shopify\/Location\/[1-9][0-9]{0,19}$/
/** A return's name as the reads give it ("#1001-R1"): one short line of plain characters. */
const RETURN_NAME = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,40}$/u
/** What the customer is sent with a decline: up to 500 characters, line breaks allowed, no other control or format character. */
const NoteSchema = z.string().min(1).max(500).regex(/^[^\p{Cc}\p{Cf}]*(?:\n[^\p{Cc}\p{Cf}]*)*$/u)
/** The most units one return's processing restocks (the hub's bound). */
export const RETURN_UNITS_MAX = 10_000

/** `notifyCustomer` is optional to the agent and always sent: absent, it's false (in the hashed arguments). */
const named = { orderId: z.string().regex(ORDER_ID), returnName: z.string().regex(RETURN_NAME), notifyCustomer: z.boolean().default(false) }
export const ReturnApproveArgsSchema = z.strictObject(named)
export type ReturnApproveArgs = z.infer<typeof ReturnApproveArgsSchema>
export const DECLINE_REASONS = ['return_period_ended', 'final_sale', 'other'] as const
export const ReturnDeclineArgsSchema = z.strictObject({ ...named, reason: z.enum(DECLINE_REASONS), note: NoteSchema.optional() })
export type ReturnDeclineArgs = z.infer<typeof ReturnDeclineArgsSchema>
export const ReturnProcessArgsSchema = z.strictObject({ ...named, locationId: z.string().regex(LOCATION_ID), units: z.int().min(1).max(RETURN_UNITS_MAX) })
export type ReturnProcessArgs = z.infer<typeof ReturnProcessArgsSchema>
type Named = ReturnApproveArgs

const REASON_WORDS: Readonly<Record<ReturnDeclineArgs['reason'], string>> = { return_period_ended: 'the return period ended', final_sale: 'final sale', other: 'other' }
const at = (f: ResolveFacts) => (f.accounts.shopify?.shop ? ` (${f.accounts.shopify.shop})` : '')
const num = (id: string) => id.slice(id.lastIndexOf('/') + 1)
const unitsWords = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'unit' : 'units'}`
/** Said as what is asked: whether the order has an address to email isn't read. */
const emailLine = (a: Named, about: string) => `Shopify is asked to email the customer ${about}: ${a.notifyCustomer ? 'yes' : 'no'}.`
const emailWords = (a: Named) => `email the customer: ${a.notifyCustomer ? 'yes' : 'no'}`
const ref = (a: Named) => `Return ${a.returnName} on order ${orderNumber(a.orderId)}`
/** Processing moves no money, and Shopify then refuses Inhouse's refund of the same items, so the card names the way that works. */
export const NO_REFUND_LINE = 'No refund is issued. To pay the customer back, refund the order in Shopify.'

const common = {
  connector: 'shopify',
  records: () => 1,
  facts: (a: Named) => ({ orderIds: [a.orderId], variantIds: [] }),
  detail: (a: Named, f: CardFactsView) => {
    const order = orderRow(f, a.orderId)
    const rows = [...(order === undefined ? [] : [order]), ...stockRows(f)]
    return rows.length === 0 ? null : { rows }
  },
  memberMay: true,
  reversible: false,
  idempotent: false,
  coalesces: false,
} as const

const request = {
  ...common,
  units: () => 1,
  unitsLabel: 'returns',
  effects: { money: false, customer: true, destructive: false, access: false, unreviewed: false },
  defaults: { grant: null, ceiling: { perDayMax: 50, unitsMax: 1 } },
} as const

export const shopifyReturnApprove: OperationEntry<ReturnApproveArgs> & { key: 'shopify.return.approve' } = {
  ...request,
  key: 'shopify.return.approve',
  tool: 'shopify_return_approve',
  description: 'Approve one return request in the connected Shopify store, so the customer can send the items back. Name the return by its order (`orderId`) and its name as returns_search or order_get gives it (`returnName`). Only for a return that is still requested. It refunds nothing and restocks nothing. Shopify emails the customer only when `notifyCustomer` is true, and only say so when the person asked for the email. Refused when the return was already approved or isn\'t waiting for an answer. A person approves every one exactly.',
  promptWords: 'approve a customer\'s return request in the Shopify store',
  pageLine: 'Approve a customer\'s return request in Shopify. Shopify emails the customer only when the card says so.',
  args: ReturnApproveArgsSchema,
  scope: (_a, f) => shopScope('shopify.return.approve', f),
  itemLine: (a, f) => `${ref(a)}${at(f)}: approve the request, ${emailWords(a)}`,
  card: a => ({
    title: `Approve return ${a.returnName}`,
    lines: [`Order ${orderNumber(a.orderId)}. The customer can send the items back.`, 'Nothing is refunded or restocked yet.', emailLine(a, 'that the return was approved')],
  }),
}

export const shopifyReturnDecline: OperationEntry<ReturnDeclineArgs> & { key: 'shopify.return.decline' } = {
  ...request,
  key: 'shopify.return.decline',
  tool: 'shopify_return_decline',
  description: 'Decline one return request in the connected Shopify store, with a reason: return_period_ended, final_sale or other. Name the return by its order (`orderId`) and its name as returns_search or order_get gives it (`returnName`). Only for a return that is still requested, and only when the person said to decline it. A declined return can\'t be reopened. `note` is recorded on the return, and it is what the customer reads when `notifyCustomer` is true: Shopify emails them only then. Refused when the return was already declined or isn\'t waiting for an answer. A person approves every one exactly.',
  promptWords: 'decline a customer\'s return request in the Shopify store, only when the person said to',
  pageLine: 'Decline a customer\'s return request in Shopify, with a reason. Can\'t be undone. Shopify emails the customer only when the card says so.',
  args: ReturnDeclineArgsSchema,
  scope: (_a, f) => shopScope('shopify.return.decline', f),
  // Every word of the note: it can reach the customer, so nothing a person approves is cut.
  itemLine: (a, f) => `${ref(a)}${at(f)}: decline the request, ${REASON_WORDS[a.reason]}${a.note !== undefined ? `, note: ${a.note}` : ''}, ${emailWords(a)}`,
  card: a => ({
    title: `Decline return ${a.returnName}`,
    lines: [
      `Order ${orderNumber(a.orderId)}. A declined return can’t be reopened.`,
      `Reason: ${REASON_WORDS[a.reason]}`,
      ...(a.note !== undefined ? [`Note${a.notifyCustomer ? ' the customer reads' : ' on the return'}: ${a.note}`] : []),
      emailLine(a, 'that the return was declined'),
    ],
  }),
}

export const shopifyReturnProcess: OperationEntry<ReturnProcessArgs> & { key: 'shopify.return.process' } = {
  ...common,
  key: 'shopify.return.process',
  tool: 'shopify_return_process',
  description: `Process one return in the connected Shopify store: mark its items received and put every one of them back in stock at one location, which closes the return in Shopify. Name the return by its order (\`orderId\`) and its name as returns_search or order_get gives it (\`returnName\`). \`units\` is every unit of it not processed yet (its lines' unprocessed quantities added up) and \`locationId\` is where they go back in stock. It never refunds: no money moves, so use shopify_refund_create for the refund, as its own card and with \`restock: false\`, since this already puts the units back. Never also add the same units with shopify_inventory_restock, and never process a return whose units a refund or a stock add already put back: tell the person to process that one in Shopify without restocking. Only when the items came back fit to sell: for damaged or missing items, tell the person to process the return in Shopify. Shopify emails the customer only when \`notifyCustomer\` is true. Refused when the return was already processed, isn't approved yet, its unprocessed units aren't \`units\` any more, or a refund already restocked an item in it. A closed return may need reopening in Shopify first. Can't be undone. A person approves every one exactly.`,
  promptWords: 'process a return in the Shopify store, which restocks its items and never refunds',
  pageLine: 'Mark a return\'s items received and put them back in stock in Shopify. No refund is issued. Can\'t be undone.',
  args: ReturnProcessArgsSchema,
  scope: (_a, f) => shopScope('shopify.return.process', f),
  facts: a => ({ ...common.facts(a), stock: { locationId: a.locationId } }),
  units: a => a.units,
  unitsLabel: 'stock units',
  itemLine: (a, f) => `${ref(a)}${at(f)}: process it and restock ${unitsWords(a.units)} at location ${num(a.locationId)}, no refund, ${emailWords(a)}`,
  // Each step reads the store as it is now, so a second one for the same return would restock it at another place too.
  oncePerCard: a => [`return ${a.returnName} of ${a.orderId}`],
  oncePerCardRefusal: 'An earlier step already processes this return, so nothing was asked or sent. A return is processed once, at one location.',
  // The stock goes up and the return closes: neither is taken back from here.
  effects: { money: false, customer: true, destructive: true, access: false, unreviewed: false },
  defaults: { grant: null, ceiling: { perDayMax: 1000, unitsMax: 500 } },
  card: a => ({
    title: `Process return ${a.returnName} and restock ${unitsWords(a.units)}`,
    lines: [
      `Order ${orderNumber(a.orderId)}. Its items are marked received and go back in stock at location ${num(a.locationId)}.`,
      'This is the restock: don’t also restock these units with a refund or a stock add.',
      NO_REFUND_LINE,
      'The return closes in Shopify. This can’t be undone.',
      emailLine(a, 'about the return'),
    ],
  }),
}
