// The fake's refunds: the `RefundSuggestion` query (an order's currencies, Shopify's suggested refund for
// some lines and shipping, each line's unfulfilled quantity) and the `RefundCreate` mutation. Amounts are whole cents in
// the fake (its orders are in dollars), shown as Shopify's decimal strings. Strict where Shopify is and stricter where a
// wrong refund could pass unnoticed: the transactions must add up to the refund of exactly those lines and that shipping,
// each line's restock type must fit its fulfillment, and nothing outside the input fields the hub sends is accepted.
// With a restock the suggestion also carries the order's returns, which need `read_returns`: without it that part alone is null.
// The idempotency key is the server's (../server.ts): the same key twice refunds once.
import type { FakeRefundOrder, FakeReturn, FakeShopifyWriteUpstream } from '../server.js'
import { orderLineOf } from './returns.js'
import { IDEMPOTENCY_ERRORS, obj, userError, type FakeWriteOp } from './types.js'

export const cents = (minor: number) => `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`
const parseCents = (v: unknown): number | null => {
  const m = typeof v === 'string' ? /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(v) : null
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null
}
const money = (minor: number, currency: string) => ({ amount: cents(minor), currencyCode: currency })

/** One page of a connection, cut at `first` as Shopify cuts it. */
const page = <T>(all: readonly T[], first: unknown, node: (one: T) => unknown) => ({ nodes: all.slice(0, Number(first)).map(node), pageInfo: { hasNextPage: all.length > Number(first) } })
/** The order's one word for all its returns (`OrderReturnStatus`). */
const returnStatusOf = (returns: readonly FakeReturn[]) =>
  returns.length === 0 ? 'NO_RETURN' : returns.some(r => r.status === 'REQUESTED') ? 'RETURN_REQUESTED' : returns.some(r => r.status === 'OPEN') ? 'IN_PROGRESS' : returns.some(r => r.status === 'CLOSED') ? 'RETURNED' : 'RETURN_FAILED'

type Ask = { lines: { lineItemId: string; quantity: number }[]; shippingMinor: number }

/** What refunding these lines and this shipping comes to; null when a line isn't the order's or is past what's left. */
function refundOf(order: FakeRefundOrder, ask: Ask): number | null {
  let total = 0
  for (const l of ask.lines) {
    const line = order.lines.find(x => x.id === l.lineItemId)
    if (!line || !Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > line.quantity - line.refunded) return null
    total += (line.priceMinor - (line.discountMinor ?? 0) + (line.taxMinor ?? 0)) * l.quantity
  }
  if (ask.shippingMinor < 0 || ask.shippingMinor > order.shippingMinor - order.shippingRefunded) return null
  return total + ask.shippingMinor
}

/** The amount over the order's payments, each up to what it has left, in order; the last one takes any rest. */
function splitOf(order: FakeRefundOrder, amount: number) {
  let rest = amount
  return order.transactions.flatMap((tx, i) => {
    const minor = i === order.transactions.length - 1 ? rest : Math.min(rest, tx.amountMinor - (tx.refundedMinor ?? 0))
    rest -= minor
    return minor > 0 ? [{ tx, minor }] : []
  })
}

const asLines = (v: unknown): Ask['lines'] => (Array.isArray(v) ? v.map(obj).map(l => ({ lineItemId: String(l.lineItemId), quantity: Number(l.quantity) })) : [])

export const fakeRefundSuggestion: FakeWriteOp<'shopify.refund.suggestion'> = {
  key: 'shopify.refund.suggestion',
  kind: 'query',
  name: 'RefundSuggestion',
  // A refund with a restock also reads the order's returns, and says so by their page sizes.
  document: v => `query RefundSuggestion($orderId: ID!, $refundLineItems: [RefundLineItemInput!]!, $shippingAmount: Money, $lineItemIds: [ID!]!${'returns' in v ? ', $returns: Int!, $reverse: Int!, $reverseLines: Int!' : ''}) {
    order(id: $orderId) {
      id ${'returns' in v ? 'returnStatus' : ''} currencyCode presentmentCurrencyCode
      suggestedRefund(refundLineItems: $refundLineItems, shippingAmount: $shippingAmount) {
        amountSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
        suggestedTransactions {
          amountSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
          gateway formattedGateway kind parentTransaction { id manualPaymentGateway }
        }
      }
    }
    lineItems: nodes(ids: $lineItemIds) { ... on LineItem { id title variantTitle sku refundableQuantity unfulfilledQuantity } }
    ${'returns' in v ? `returned: order(id: $orderId) {
      returns(first: $returns) {
        nodes {
          reverseFulfillmentOrders(first: $reverse) {
            nodes { lineItems(first: $reverseLines) { nodes { fulfillmentLineItem { lineItem { id } } dispositions { quantity type } } pageInfo { hasNextPage } } }
            pageInfo { hasNextPage }
          }
        }
        pageInfo { hasNextPage }
      }
    }` : ''}
  }`,
  root: 'order',
  cost: v => ('returns' in v ? 700 : 5),
  run(fake: FakeShopifyWriteUpstream, variables) {
    const ids = Array.isArray(variables.lineItemIds) ? variables.lineItemIds : []
    const lineItems = ids.map(id => {
      for (const o of fake.refundOrders.values()) {
        const line = o.lines.find(l => l.id === id)
        if (line) return { id: line.id, title: line.title, variantTitle: line.variantTitle, sku: line.sku, refundableQuantity: line.quantity - line.refunded, unfulfilledQuantity: line.unfulfilled }
      }
      return null
    })
    const order = typeof variables.orderId === 'string' ? fake.refundOrders.get(variables.orderId) : undefined
    const asksReturns = 'returns' in variables
    if (!order) return { order: null, lineItems, ...(asksReturns ? { returned: null } : {}) }
    const returns = fake.returns.filter(r => r.orderId === order.id)
    const shipping = variables.shippingAmount === null ? 0 : parseCents(variables.shippingAmount)
    // Shopify's suggestion of lines past what's left refunds what's left; the fake answers nothing to refund instead.
    const total = shipping === null ? null : refundOf(order, { lines: asLines(variables.refundLineItems), shippingMinor: shipping })
    const amount = total ?? 0
    const shopMoney = money(amount, fake.currency)
    const presentmentMoney = money(amount, order.presentmentCurrency)
    return {
      order: {
        id: order.id,
        ...(asksReturns ? { returnStatus: returnStatusOf(returns) } : {}),
        currencyCode: fake.currency,
        presentmentCurrencyCode: order.presentmentCurrency,
        suggestedRefund: {
          amountSet: { shopMoney, presentmentMoney },
          suggestedTransactions: splitOf(order, amount).map(({ tx, minor }) => ({
            amountSet: { shopMoney: money(minor, fake.currency), presentmentMoney: money(minor, order.presentmentCurrency) },
            gateway: tx.gateway, formattedGateway: tx.formattedGateway ?? tx.gateway, kind: 'SUGGESTED_REFUND',
            parentTransaction: { id: tx.id, manualPaymentGateway: tx.manual ?? false },
          })),
        },
      },
      lineItems,
      ...(asksReturns ? { returned: { returns: page(returns, variables.returns, r => ({
        reverseFulfillmentOrders: page([r], variables.reverse, () => ({
          lineItems: page(r.lines, variables.reverseLines, l => ({
            fulfillmentLineItem: { lineItem: { id: orderLineOf(l) } },
            dispositions: l.disposed > 0 ? [{ quantity: l.disposed, type: l.disposedAs ?? 'RESTOCKED' }] : [],
          })),
        })),
      })) } } : {}),
    }
  },
}

const INPUT_KEYS = new Set(['orderId', 'currency', 'notify', 'refundLineItems', 'shipping', 'transactions'])
const RESTOCK = new Set(['NO_RESTOCK', 'RETURN', 'CANCEL'])

export const fakeRefundCreate: FakeWriteOp<'shopify.refund.create'> = {
  key: 'shopify.refund.create',
  kind: 'mutation',
  name: 'RefundCreate',
  document: () => `mutation RefundCreate($input: RefundInput!, $idempotencyKey: String!) {
    refundCreate(input: $input) @idempotent(key: $idempotencyKey) {
      refund { id totalRefundedSet { shopMoney { amount currencyCode } } }
      userErrors { field message }
    }
  }`,
  root: 'refundCreate',
  cost: () => 10,
  // Its errors are plain `UserError`s (Admin API 2026-10): no code to select, so an idempotency error is its message only.
  idempotent: { refused: code => ({ refundCreate: { refund: null, userErrors: [{ field: null, message: IDEMPOTENCY_ERRORS[code] }] } }) },
  run(fake: FakeShopifyWriteUpstream, variables, refuse) {
    const refused = (field: string[], message: string) => ({ refundCreate: { refund: null, userErrors: [userError(field, message)] } })
    if (refuse) return refused(['input'], 'Refused by fake write upstream (refundCreate)')
    const input = obj(variables.input)
    const extra = Object.keys(input).find(k => !INPUT_KEYS.has(k))
    if (extra) return refused(['input', extra], 'Not accepted by the fake')
    const order = typeof input.orderId === 'string' ? fake.refundOrders.get(input.orderId) : undefined
    if (!order) return refused(['input', 'orderId'], 'Order not found')
    if (input.currency !== order.presentmentCurrency) return refused(['input', 'currency'], 'Currency must be the order presentment currency')
    if (typeof input.notify !== 'boolean') return refused(['input', 'notify'], 'Say whether to notify')
    const rawLines = Array.isArray(input.refundLineItems) ? input.refundLineItems.map(obj) : []
    for (const l of rawLines) {
      const line = order.lines.find(x => x.id === l.lineItemId)
      if (!line || typeof l.restockType !== 'string' || !RESTOCK.has(l.restockType)) return refused(['input', 'refundLineItems'], 'Line or restock type not valid')
      if (l.restockType === 'NO_RESTOCK' ? l.locationId !== undefined : ![...fake.stock.keys()].some(k => k.endsWith(`|${String(l.locationId)}`))) {
        return refused(['input', 'refundLineItems', 'locationId'], 'A restock needs a location the shop has, and only a restock takes one')
      }
      // As Shopify does: a cancel takes unshipped units (and cancels them), a return takes shipped ones, each only up to
      // what the line has of that kind. Nothing here checks that the person meant those units: that's the hub's job.
      const shipped = line.quantity - line.refunded - line.unfulfilled
      if (l.restockType === 'CANCEL' && Number(l.quantity) > line.unfulfilled) return refused(['input', 'refundLineItems', 'restockType'], 'Cancel restocks unfulfilled units only')
      if (l.restockType === 'RETURN' && Number(l.quantity) > shipped) return refused(['input', 'refundLineItems', 'restockType'], 'Return restocks fulfilled units only')
    }
    const shippingIn = input.shipping === undefined ? 0 : parseCents(obj(input.shipping).amount)
    const total = shippingIn === null ? null : refundOf(order, { lines: asLines(rawLines), shippingMinor: shippingIn })
    if (total === null) return refused(['input'], 'More than is left to refund')
    const txs = Array.isArray(input.transactions) ? input.transactions.map(obj) : []
    let sum = 0
    for (const t of txs) {
      const parent = order.transactions.find(x => x.id === t.parentId)
      const amount = parseCents(t.amount)
      if (!parent || t.orderId !== order.id || t.kind !== 'REFUND' || t.gateway !== parent.gateway || amount === null) return refused(['input', 'transactions'], 'Transaction not valid')
      sum += amount
    }
    if (sum !== total) return refused(['input', 'transactions'], 'The transactions do not add up to the refund')
    for (const l of rawLines) {
      const line = order.lines.find(x => x.id === l.lineItemId)!
      line.refunded += Number(l.quantity)
      if (l.restockType === 'CANCEL') line.unfulfilled -= Number(l.quantity)
      // Refunded with no restock: shipped units go first; an unshipped unit is refunded only past them.
      else line.unfulfilled = Math.min(line.unfulfilled, line.quantity - line.refunded)
    }
    order.shippingRefunded += shippingIn ?? 0
    for (const t of txs) {
      const parent = order.transactions.find(x => x.id === t.parentId)!
      parent.refundedMinor = (parent.refundedMinor ?? 0) + parseCents(t.amount)!
    }
    const id = `gid://shopify/Refund/${5001 + fake.refunds.length}`
    const restocked = rawLines.filter(l => l.restockType === 'RETURN').map(l => ({ lineItemId: String(l.lineItemId), quantity: Number(l.quantity) }))
    fake.refunds.push({ id, orderId: order.id, amountMinor: total, notify: input.notify, ...(restocked.length > 0 ? { restocked } : {}) })
    return { refundCreate: { refund: { id, totalRefundedSet: { shopMoney: money(total, fake.currency) } }, userErrors: [] } }
  },
}

export const fakeShopCurrency: FakeWriteOp<'shopify.shop.currency'> = {
  key: 'shopify.shop.currency',
  kind: 'query',
  name: 'ShopCurrency',
  document: () => 'query ShopCurrency { shop { currencyCode } }',
  root: 'shop',
  cost: () => 1,
  run: fake => ({ shop: { currencyCode: fake.currency } }),
}
