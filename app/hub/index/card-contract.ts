// The types of the facts an approval card shows, part of the hub's service binding contract (contract.ts re-exports every
// one, and is where they're imported from). Plain types only, as there.

/**
 * `expect` is the write account's generation and store, as a write's (`WriteRequest.expect`): a store or connection that
 * changed since is refused, so a card never shows another store's customers.
 */
export type CardFactsRequest = {
  accountId: 'shopify:store'
  expect: { connectedAtMs: number; shop: string }
  orderIds: string[]
  /** Variants, or products and collections as a whole (`gid://shopify/Product/…`, `…/Collection/…`), for their titles. */
  variantIds: string[]
  /** A refund about to be asked for: checked against the store as it is before the send, so nobody approves one it would refuse. */
  refund?: RefundAsk
  /** A discount code about to be made or ended: what the store has under it now. */
  discountCode?: string
}

/** A stock change's item and location; a refund's restock names the location alone. */
export type CardStockIds = { inventoryItemId?: string | undefined; locationId: string }

export type CardStockRequest = CardStockIds & { accountId: 'shopify:store'; shop: string }

/** The names read for `CardStockIds`: each absent when the store didn't answer for it. */
export type CardStockFacts = {
  item?: { id: string; product: string; variant: string; sku: string | null }
  location?: { id: string; name: string }
}

/**
 * How a restocked line goes back, as the person approves it: a `cancel` of units that haven't shipped, or a `return` of
 * units that have.
 */
export type RestockAs = 'cancel' | 'return'

/** What a refund's check reads of its arguments. */
export type RefundAsk = {
  orderId: string
  lines: { lineItemId: string; quantity: number; restockAs?: RestockAs | undefined }[]
  shippingMinor?: number | undefined
  amount: { minor: number; currency: string }
  restock: boolean
}

/**
 * One order as the card shows it: its name ("#3901"), its customer's display name (null for a guest order, a deleted
 * customer, or a write app without `read_customers`) and its current total in the shop's currency (Shopify's decimal
 * string). `found: false`: no order has that id (deleted, or never existed), or, with `outOfReach`, it may be older than
 * the 60 days a write app without `read_all_orders` can reach.
 */
export type CardOrderFacts =
  | { id: string; found: true; name: string; customer: string | null; total: { amount: string; currencyCode: string } | null }
  | { id: string; found: false; outOfReach?: true }

/**
 * One product variant: its product's title, its own title and its SKU; or a product or collection as a whole, its title alone (`variant`
 * is empty). `found: false`: nothing has that id.
 */
export type CardVariantFacts =
  | { id: string; found: true; product: string; variant: string; sku: string | null }
  | { id: string; found: false }

/**
 * Upstream text, capped (`CARD_FACTS_CAPS`) and otherwise as Shopify holds it: the product runs its own text rules on
 * every string before it stores one. A list is `null` when it wasn't read: none asked, or (variants) the write app lacks
 * `read_products`. Orders need only `write_orders` (it grants reads); their customers need `read_customers` as well,
 * and Shopify's protected customer data access for the name.
 */
export type CardFacts = { orders: CardOrderFacts[] | null; variants: CardVariantFacts[] | null; refund?: CardRefundFacts; discount?: CardDiscountFacts }

/**
 * What the store has under a discount code. `no_permission`: the write app lacks `write_discounts`, so it can neither make
 * nor end one. `percent`: null for any other kind of discount. `uses` can run a little behind the orders. `shared`: the
 * discount has other codes too, and they end with it.
 */
export type CardDiscountFacts =
  | { state: 'no_permission' | 'missing' }
  | { state: 'active' | 'scheduled' | 'ended'; percent: number | null; endsAtMs: number | null; uses: number; usageLimit: number | null; shared: boolean }

/** One line of an order, as it was sold, and the units `left` to refund. `found: false`: the store answered nothing for that id. */
export type CardLineFacts =
  | { id: string; found: true; product: string; variant: string; sku: string | null; left: number }
  | { id: string; found: false }

/**
 * Why the store would refuse a refund as it's asked. `order`: no such order. `currency`: it wasn't paid in the shop's
 * currency. `quantity`: more units than are left. `amount_changed`: another amount than Shopify's own for these lines.
 * `transactions`: no payment to refund it to. `restock_part_fulfilled`: a line to restock has shipped and unshipped units.
 * `shipping_changed`: a line to restock isn't as its `restockAs` says (it shipped since, or hasn't yet).
 * `restocked_by_return`: a return already put units of a line to restock back. `returns_uncounted`: the order's returns
 * can't all be read, so one may have. `return_processed`: Shopify wouldn't work the refund out, and a processed return
 * holds one of its lines. `refund_refused`: Shopify wouldn't work it out, and nothing more is known.
 */
export type RefundProblem = 'order' | 'currency' | 'quantity' | 'amount_changed' | 'transactions' | 'restock_part_fulfilled' | 'shipping_changed' | 'restocked_by_return' | 'returns_uncounted' | 'return_processed' | 'refund_refused'

/**
 * One of the order's payments a refund goes back to: its name as Shopify shows it and how much of the refund it takes.
 * `manual`: it was paid outside Shopify (cash on delivery, a bank transfer), so Shopify only records the refund.
 */
export type CardPaymentFacts = { name: string; minor: number; manual: boolean }

/**
 * `suggestedMinor`: what Shopify would refund for these lines and this shipping, tax and discounts counted, in the asked
 * currency. `payments`: where it would go; empty with a `problem`.
 */
export type CardRefundFacts = { problem: RefundProblem | null; suggestedMinor: number | null; lines: CardLineFacts[]; payments: CardPaymentFacts[] }
