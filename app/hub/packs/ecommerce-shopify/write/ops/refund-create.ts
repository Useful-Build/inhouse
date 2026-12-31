// `shopify.refund.create` (Stage 1 M3-S2, N21, section 0 Q1): refunds line items (and shipping) on one order, in the
// shop's currency, for exactly the amount a person approved (`refundCreate`, write_orders; `suggestedRefund` reads under
// the same grant). Two upstream requests per hub call, never more:
// 1. Lookup (a query, so nothing changes): the order's currencies, Shopify's suggested refund for these lines and this
//    shipping, and each line's refundable and unfulfilled quantities. The call is refused, `sent: 'no'`, when
//    - the order isn't found (`order`, or `order_out_of_reach` when the grant can't reach old orders), or it was placed
//      in another currency than the approved one, or in a presentment currency other than the shop's
//      (`currency`: Stage 1 refunds only single-currency orders);
//    - a line has fewer units left than are asked (`quantity`);
//    - the suggested amount isn't the approved amount (`amount_changed`: "the refund amount changed");
//    - the suggestion names no transaction to refund, or its transactions don't add up to the amount (`transactions`);
//    - a line to restock still has both shipped and unshipped units to refund (`restock_part_fulfilled`). A restock is a
//      return (shipped units come back) or a cancel (unshipped units are cancelled), one per refund line, and the
//      arguments don't say which units the person meant: a cancel there could cancel unshipped units nobody approved
//      (#512 review H1). So a restock goes out only when every refundable unit of the line is shipped (`RETURN`) or every
//      one is unshipped (`CANCEL`). Shopify's suggested refund only echoes the restock type it's given (RefundLineItem,
//      read 2026-11-27), so it can't choose for us. The rule relies on a cancel lowering `unfulfilledQuantity`, as
//      `refundableQuantity` leaves out refunded units: were cancelled units still counted there, a line whose shipped
//      units are all that's left could read as all unshipped. Shopify's docs say it only for REST's `cancel`.
//    - a line to restock isn't as the person approved it (`shipping_changed`): the card said a cancel or a return
//      (`restockAs`), and which one Shopify is told follows what has shipped by the time of the send. A cancel that went
//      out as a return would refund a parcel on its way and count units back that have left.
//    The same check answers for the card before anyone is asked (`refundFacts`), with each line's name and each payment.
//    Each payment says whether it was manual (cash on delivery, a bank transfer, "Mark as paid"): Shopify only records a
//    refund to one and moves no money, so the card and the answer's `ref` say someone has to pay it by hand. It's Shopify's
//    own mark (`OrderTransaction.manualPaymentGateway`, a Boolean!, Admin API 2026-10, read 2026-12-24), never the gateway's
//    name; an answer without it doesn't read.
// 2. The mutation, carrying each restocked line's location (REST's Refund requires one for a return or a cancel, and
//    GraphQL doesn't say what happens without it), the amount explicitly in its transactions (each suggested transaction's parent and gateway),
//    the currency, whether Shopify sends its own refund email (`notify`) and the idempotency key, so a later "try again"
//    can't refund twice.
// The answer is `ok` only when the refund came back with exactly the approved amount; a refund that came back with
// another is unclear (`sent: 'unknown'`), never `ok` and never `'no'`. So is a user error not tied to an input field
// (`field: null`), the shape of Shopify's idempotency errors: a refund under the same key may be running or done.
import { z } from 'zod'
import { CARD_FACTS_CAPS } from '../../../../index/contract'
import type { CardLineFacts, CardPaymentFacts, CardRefundFacts, RefundAsk, RefundProblem } from '../../../../index/contract'
import { hubError, lookupError } from '../../../../index/errors'
import { cap } from '../../shape'
import { writeErr } from '../provider'
import { CURRENCY_CODE, fromMinor, isKnownCurrency, toMinor } from './money'
import type { MutationDoc } from '../provider'
import { orderUnseen, rootOutcome, type LookupVerdict, type ShopifyWriteOp } from './types'

const ORDER_GID = /^gid:\/\/shopify\/Order\/([1-9]\d{0,19})$/
const LINE_ITEM_GID = /^gid:\/\/shopify\/LineItem\/[1-9]\d{0,19}$/
const LOCATION_GID = /^gid:\/\/shopify\/Location\/[1-9]\d{0,19}$/
const TRANSACTION_GID = /^gid:\/\/shopify\/OrderTransaction\/[1-9]\d{0,19}$/
const REFUND_GID = /^gid:\/\/shopify\/Refund\/([1-9]\d{0,19})$/
/** A gateway name as Shopify reports it ("shopify_payments", "manual"): printable ASCII only, so it's safe to send back. */
const GATEWAY = /^[\x20-\x7e]{1,100}$/
/** The most minor units in one refund or one call's units (shared/contract/ceiling.ts `LIMIT_MAX`). */
export const REFUND_MINOR_MAX = 1_000_000_000

export const RefundCreateArgsSchema = z.strictObject({
  orderId: z.string().regex(ORDER_GID),
  lines: z.array(z.strictObject({ lineItemId: z.string().regex(LINE_ITEM_GID), quantity: z.int().min(1).max(1000), restockAs: z.enum(['cancel', 'return']).optional() })).max(50)
    .refine(ls => new Set(ls.map(l => l.lineItemId)).size === ls.length, 'Each line once'),
  shippingMinor: z.int().min(0).max(REFUND_MINOR_MAX).optional(),
  amount: z.strictObject({ minor: z.int().min(1).max(REFUND_MINOR_MAX), currency: z.string().regex(CURRENCY_CODE).refine(isKnownCurrency) }),
  restock: z.boolean(),
  restockLocationId: z.string().regex(LOCATION_GID).optional(),
  notifyCustomer: z.boolean(),
})
  .refine(a => a.lines.length > 0 || (a.shippingMinor ?? 0) > 0, { path: ['lines'], message: 'Refund at least one line or the shipping' })
  .refine(a => !a.restock || a.lines.length > 0, { path: ['restock'], message: 'Nothing to restock' })
  .refine(a => a.restock || a.lines.every(l => l.restockAs === undefined), { path: ['lines'], message: 'restockAs goes only with a restock' })
  // A new restock always names its location and each line's restockAs (the server's schema); one asked for before that may
  // still be waiting, and goes out as it was approved, for Shopify to take or refuse.
  .refine(a => a.restock || a.restockLocationId === undefined, { path: ['restockLocationId'], message: 'A location goes only with a restock' })
export type RefundCreateArgs = z.infer<typeof RefundCreateArgsSchema>

type RestockType = 'NO_RESTOCK' | 'RETURN' | 'CANCEL'
type Looked = { transactions: { parentId: string; gateway: string; amount: string }[]; payments: CardPaymentFacts[]; restockTypes: RestockType[] }

export const REFUND_LOOKUP_QUERY = `query RefundSuggestion($orderId: ID!, $refundLineItems: [RefundLineItemInput!]!, $shippingAmount: Money, $lineItemIds: [ID!]!) {
  order(id: $orderId) {
    id
    currencyCode
    presentmentCurrencyCode
    suggestedRefund(refundLineItems: $refundLineItems, shippingAmount: $shippingAmount) {
      amountSet {
        shopMoney {
          amount
          currencyCode
        }
        presentmentMoney {
          amount
          currencyCode
        }
      }
      suggestedTransactions {
        amountSet {
          shopMoney {
            amount
            currencyCode
          }
          presentmentMoney {
            amount
            currencyCode
          }
        }
        gateway
        formattedGateway
        kind
        parentTransaction {
          id
          manualPaymentGateway
        }
      }
    }
  }
  lineItems: nodes(ids: $lineItemIds) {
    ... on LineItem {
      id
      title
      variantTitle
      sku
      refundableQuantity
      unfulfilledQuantity
    }
  }
}`

export const REFUND_CREATE_MUTATION = `mutation RefundCreate($input: RefundInput!, $idempotencyKey: String!) {
  refundCreate(input: $input) @idempotent(key: $idempotencyKey) {
    refund {
      id
      totalRefundedSet {
        shopMoney {
          amount
          currencyCode
        }
      }
    }
    userErrors {
      field
      message
    }
  }
}`

const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : null)

/** A `MoneyV2` in this currency, in minor units; null when it's another currency or unreadable. */
function money(v: unknown, currency: string): number | null {
  const m = obj(v)
  if (!m || m.currencyCode !== currency) return null
  return toMinor(m.amount, currency)
}

const count = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null)
const lineNodes = (data: Record<string, unknown>) => (Array.isArray(data.lineItems) ? data.lineItems.map(obj) : [])
/** `lookup`: the answer doesn't read, which says nothing about the refund. */
type Checked = { ok: true; value: Looked } | { ok: false; why: RefundProblem | 'lookup' }
const no = (why: RefundProblem | 'lookup'): Checked => ({ ok: false, why })

/** Reads the lookup: the facts the mutation is built from, or why it isn't sent. */
export function decideRefund(data: Record<string, unknown>, a: RefundCreateArgs): LookupVerdict<Looked> {
  const c = checkRefund(data, a)
  return c.ok ? c : { ok: false, result: { ok: false, error: c.why === 'lookup' ? lookupError('upstream_unavailable') : hubError('upstream_rejected', c.why), sent: 'no' } }
}

/** What a card says of a refund before anyone is asked: whether it would be refused as things are, and each line by name. Null when the answer doesn't read. */
export function refundFacts(data: Record<string, unknown>, a: RefundAsk): CardRefundFacts | null {
  const c = checkRefund(data, a)
  const problem = c.ok ? null : c.why
  if (problem === 'lookup') return null
  const nodes = lineNodes(data)
  const lines = a.lines.map((l): CardLineFacts => {
    const n = nodes.find(x => x?.id === l.lineItemId)
    const left = count(n?.refundableQuantity)
    if (!n || typeof n.title !== 'string' || left === null) return { id: l.lineItemId, found: false }
    const text = (v: unknown, max: number) => (typeof v === 'string' ? cap({ truncated: false }, v, max) : null)
    return { id: l.lineItemId, found: true, product: cap({ truncated: false }, n.title, CARD_FACTS_CAPS.product), variant: text(n.variantTitle, CARD_FACTS_CAPS.variant) ?? '', sku: text(n.sku, CARD_FACTS_CAPS.sku), left }
  })
  return {
    problem,
    suggestedMinor: money(obj(obj(obj(data.order)?.suggestedRefund)?.amountSet)?.shopMoney, a.amount.currency),
    lines,
    payments: c.ok ? c.value.payments : [],
  }
}

/** How much of a refund Shopify only records, for someone to pay by hand, in minor units. */
const byHand = (payments: readonly CardPaymentFacts[]) => payments.reduce((sum, p) => sum + (p.manual ? p.minor : 0), 0)

function checkRefund(data: Record<string, unknown>, a: RefundAsk): Checked {
  const currency = a.amount.currency
  const order = obj(data.order)
  if (data.order === null) return no('order')
  if (!order || order.id !== a.orderId) return no('lookup')
  if (order.currencyCode !== currency || order.presentmentCurrencyCode !== currency) return no('currency')

  // Before the amount: Shopify's suggestion for more units than are left isn't documented, and a free item changes no amount.
  const nodes = lineNodes(data)
  if (a.lines.some(l => l.quantity > (count(nodes.find(n => n?.id === l.lineItemId)?.refundableQuantity) ?? Infinity))) return no('quantity')

  const suggested = obj(order.suggestedRefund)
  const amountSet = obj(suggested?.amountSet)
  const shop = money(amountSet?.shopMoney, currency)
  const presentment = money(amountSet?.presentmentMoney, currency)
  if (shop === null || presentment === null) return no('lookup')
  if (shop !== a.amount.minor || presentment !== a.amount.minor) return no('amount_changed')

  const raw = suggested?.suggestedTransactions
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10) return no('transactions')
  const transactions: Looked['transactions'] = []
  const payments: CardPaymentFacts[] = []
  let total = 0
  for (const t of raw) {
    const tx = obj(t)
    const parent = obj(tx?.parentTransaction)
    const parentId = parent?.id
    const minor = money(obj(tx?.amountSet)?.presentmentMoney, currency)
    if (!tx || tx.kind !== 'SUGGESTED_REFUND' || typeof tx.gateway !== 'string' || !GATEWAY.test(tx.gateway)
      || typeof parentId !== 'string' || !TRANSACTION_GID.test(parentId) || minor === null || minor < 1) {
      return no('transactions')
    }
    if (typeof parent?.manualPaymentGateway !== 'boolean') return no('lookup')
    total += minor
    transactions.push({ parentId, gateway: tx.gateway, amount: fromMinor(minor, currency) })
    const name = typeof tx.formattedGateway === 'string' && tx.formattedGateway.trim() !== '' ? tx.formattedGateway : tx.gateway
    payments.push({ name: cap({ truncated: false }, name, CARD_FACTS_CAPS.payment), minor, manual: parent.manualPaymentGateway })
  }
  if (total !== a.amount.minor) return no('transactions')

  const restockTypes: RestockType[] = []
  if (!a.restock) restockTypes.push(...a.lines.map((): RestockType => 'NO_RESTOCK'))
  else {
    for (const l of a.lines) {
      const node = nodes.find(n => n?.id === l.lineItemId)
      const unfulfilled = count(node?.unfulfilledQuantity)
      const refundable = count(node?.refundableQuantity)
      if (unfulfilled === null || refundable === null) return no('lookup')
      if (unfulfilled !== 0 && unfulfilled !== refundable) return no('restock_part_fulfilled')
      const now = unfulfilled === 0 ? 'return' : 'cancel'
      if (l.restockAs !== undefined && l.restockAs !== now) return no('shipping_changed')
      restockTypes.push(now === 'return' ? 'RETURN' : 'CANCEL')
    }
  }
  return { ok: true, value: { transactions, payments, restockTypes } }
}

export const refundLookup = (a: RefundAsk): MutationDoc => ({
  query: REFUND_LOOKUP_QUERY,
  variables: {
    orderId: a.orderId,
    refundLineItems: a.lines.map(l => ({ lineItemId: l.lineItemId, quantity: l.quantity })),
    shippingAmount: a.shippingMinor === undefined ? null : fromMinor(a.shippingMinor, a.amount.currency),
    lineItemIds: a.lines.map(l => l.lineItemId),
  },
})

export const refundCreate: ShopifyWriteOp<RefundCreateArgs, Looked> = {
  key: 'shopify.refund.create',
  scope: 'write_orders',
  args: RefundCreateArgsSchema,
  idempotent: true,
  lookup: {
    document: refundLookup,
    decide: (data, a, granted) => (data.order === null ? { ok: false, result: orderUnseen(granted, 'order') } : decideRefund(data, a)),
  },
  document: (a, { idempotencyKey, looked }) => {
    if (idempotencyKey === undefined) throw new Error('refundCreate: no idempotency key')
    return {
      query: REFUND_CREATE_MUTATION,
      variables: {
        input: {
          orderId: a.orderId,
          currency: a.amount.currency,
          notify: a.notifyCustomer,
          refundLineItems: a.lines.map((l, i) => ({ lineItemId: l.lineItemId, quantity: l.quantity, restockType: looked.restockTypes[i], ...(a.restockLocationId !== undefined ? { locationId: a.restockLocationId } : {}) })),
          ...(a.shippingMinor !== undefined ? { shipping: { amount: fromMinor(a.shippingMinor, a.amount.currency) } } : {}),
          transactions: looked.transactions.map(t => ({ orderId: a.orderId, parentId: t.parentId, gateway: t.gateway, kind: 'REFUND', amount: t.amount })),
        },
        idempotencyKey,
      },
    }
  },
  read: (data, a, looked) => {
    const refund = obj(obj(data.refundCreate)?.refund)
    const num = typeof refund?.id === 'string' ? REFUND_GID.exec(refund.id)?.[1] : undefined
    const refunded = money(obj(refund?.totalRefundedSet)?.shopMoney, a.amount.currency)
    // `refundCreate`'s errors are plain `UserError`s, with no code: one with `field: null` may be an idempotency error.
    const outcome = rootOutcome(data.refundCreate, 'refund', () => num !== undefined && refunded === a.amount.minor, 'null_field')
    if (outcome === 'done') {
      const order = ORDER_GID.exec(a.orderId)?.[1] ?? 'order'
      const words = (minor: number) => `${fromMinor(minor, a.amount.currency)} ${a.amount.currency}`
      const hand = byHand(looked.payments)
      const recorded = hand === 0 ? '' : `. Shopify only recorded ${hand === a.amount.minor ? 'it' : `${words(hand)} of it`}, so someone has to pay the customer ${words(hand)} by hand`
      return { ok: true, value: { ref: `refund ${num} on order ${order}: ${words(a.amount.minor)}${recorded}` } }
    }
    if (outcome === 'refused') return writeErr('upstream_rejected', 'no')
    // A refund that came back with another amount went out: a person checks it.
    return writeErr('upstream_unavailable', 'unknown', num !== undefined && refunded !== null ? 'refund amount differs' : undefined)
  },
}
