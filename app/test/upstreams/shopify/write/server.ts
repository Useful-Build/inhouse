// The fake Shopify write upstream: a separate invented store (`example-write.myshopify.com`) for
// the write-scoped Shopify app, so the recorded read fixture (`example-fixture.myshopify.com`) is never written to.
//
// Bundled into the hub's TEST build through app/hub/testing/index.ts ONLY, so:
// - NO npm packages (relative imports and runtime globals only).
// - Deterministic: no clock, no randomness.
// - Per-operation fault switch (one key per operation): 'succeed' | 'refuse' | 'timeout' (hangs until the caller's
//   deadline aborts) | 'broken_body' | 'throttle' (Shopify's THROTTLED with its cost extension; nothing runs).
// - Split as the hub is: this file holds the store, the sign-in and the routing; each operation's mutation is its
//   own file under ops/ (one line per operation in ops/index.ts).
// - Strict about the document: an operation is picked by its kind and name, then answered only when the
//   request's text is exactly that operation's document and its variables exactly the declared ones (./gql.ts).
//   Anything else is a GraphQL error (`GRAPHQL_PARSE_FAILED`, `GRAPHQL_VALIDATION_FAILED`) and is kept in
//   `documentErrors`, so a test can say no request was malformed.
// - Idempotent mutations (stock and refunds): the same `idempotencyKey` with the same variables answers the first
//   answer again and changes nothing. As Shopify does, every other request under a key it has seen changes nothing and
//   is answered in the mutation's own user errors (`field: null`): other variables are IDEMPOTENCY_KEY_PARAMETER_MISMATCH;
//   the same ones while the first request is still out (a `timeout` fault: it never finishes, as a stalled request
//   stays in progress) are IDEMPOTENCY_CONCURRENT_REQUEST. Shopify forgets a key after 24 hours; the fake never does.
// - scripts/check-hub-build.mjs proves SHOPIFY_WRITE_UPSTREAM_CANARY and this module are absent from the deployable bundle.
// - Restartable: `snapshot()` holds what requests change (the issued tokens included) as plain data,
//   stamped with a version; `restore()` puts a snapshot of the same version and the logs back (the code-owned values
//   always come from the code), and `onChange` runs after each request. The hub's test build keeps
//   them in the singleton test-fakes Durable Object's storage (app/hub/testing/write-store.ts), so a restart of that
//   DO's isolate doesn't forget a token the fake issued.

import { gqlError, json } from '../server.js'
import { GqlError, mismatch, parseDocument } from './gql.js'
import { startDiscounts, type FakeDiscount } from './ops/discount.js'
import { FAKE_WRITE_OPS, type FakeWriteOperationKey } from './ops/index.js'
import { levelKey } from './ops/inventory.js'

/** Found in the hub's test bundle only (scripts/check-hub-build.mjs reads this exact value). */
export const SHOPIFY_WRITE_UPSTREAM_CANARY = 'INHOUSE_SHOPIFY_WRITE_UPSTREAM_CANARY_9f4e'

export const SHOPIFY_WRITE_SHOP = 'example-write'
export const SHOPIFY_WRITE_HOST = `${SHOPIFY_WRITE_SHOP}.myshopify.com`
export const SHOPIFY_WRITE_TEST_CLIENT_ID = 'test-write-client'
export const SHOPIFY_WRITE_TEST_CLIENT_SECRET = 'test-only-write-client-secret-8d4a2f1c9b0e'
export const SHOPIFY_WRITE_API_VERSION = '2026-10'
export const SHOPIFY_WRITE_SCOPES = ['write_orders', 'write_draft_orders', 'write_inventory'] as const
/** The read scopes the write app may also hold for an approval card's facts; granted by default. */
export const SHOPIFY_WRITE_CARD_SCOPES = ['read_customers', 'read_products'] as const
/** The optional permissions this store has granted. A store without it: set `scope`. */
export const SHOPIFY_WRITE_GRANTED_OPTIONAL = ['write_products', 'write_merchant_managed_fulfillment_orders', 'write_third_party_fulfillment_orders', 'read_all_orders', 'write_discounts', 'write_returns'] as const
type OptionalScope = (typeof SHOPIFY_WRITE_GRANTED_OPTIONAL)[number]
/** What a grant lists while the store gives every permission but these. */
const scopesWithout = (withheld: readonly OptionalScope[]): string[] =>
  [...SHOPIFY_WRITE_SCOPES, ...SHOPIFY_WRITE_CARD_SCOPES, ...SHOPIFY_WRITE_GRANTED_OPTIONAL.filter(s => !withheld.includes(s))]
export const SHOPIFY_WRITE_TOKEN_LIFETIME_S = 86399

export type WriteFault = 'succeed' | 'refuse' | 'timeout' | 'broken_body' | 'throttle'

export type FakeWriteOrder = {
  id: string
  name: string
  tags: string[]
}

/**
 * What an approval card reads about an order beyond the write fields, kept apart from
 * `orders` (whose copy the test hook's `state` answers): the customer's display name (null: a guest order) and the
 * current total, in cents. An order with no entry reads as a guest order with a zero total.
 */
export type FakeOrderFacts = { customer: string | null; totalMinor: number }
export const WRITE_ORDER_FACTS: ReadonlyMap<string, FakeOrderFacts> = new Map([
  ['gid://shopify/Order/9001', { customer: 'Alex Moore', totalMinor: 64210 }],
  ['gid://shopify/Order/9002', { customer: null, totalMinor: 1000 }],
  ['gid://shopify/Order/9003', { customer: 'Priya Shah', totalMinor: 120800 }],
])

/** A draft order the fake made: its lines and optional note and tags, exactly as received. */
export type FakeDraftOrder = { id: string; lines: { variantId: string; quantity: number }[]; note?: string; tags?: string[] }

/** The product variants a draft order may name (invented). */
export const WRITE_VARIANTS: readonly string[] = ['gid://shopify/ProductVariant/7001', 'gid://shopify/ProductVariant/7002', 'gid://shopify/ProductVariant/7003']

/** Each variant's product title, own title and SKU (invented). A deleted variant leaves `variants`. */
export type FakeProduct = { product: string; variant: string; sku: string | null }
export const WRITE_PRODUCTS: ReadonlyMap<string, FakeProduct> = new Map([
  ['gid://shopify/ProductVariant/7001', { product: 'Linen shirt', variant: 'M', sku: 'LIN-M' }],
  ['gid://shopify/ProductVariant/7002', { product: 'Linen shirt', variant: 'L', sku: null }],
  ['gid://shopify/ProductVariant/7003', { product: 'Canvas tote', variant: 'Default Title', sku: 'TOTE-1' }],
])

/**
 * What sells and how: each product's words and status, each variant's product, prices and whether it sells past zero stock,
 * and the collections. Product 5001 (variants 7001 and 7002) is active, 5002 (variant 7003) is unlisted, 5003 is a draft
 * with no variant here. Collection 301 is filled by hand, 302 by its own rule. `jobs`: the changes to a collection taken
 * in and not applied yet; `jobsStall` keeps them that way.
 */
export type FakeSellingProduct = { title: string; status: 'ACTIVE' | 'DRAFT' | 'UNLISTED'; descriptionHtml: string; tags: string[]; seo: { title: string | null; description: string | null } }
export type FakeSellingVariant = { productId: string; policy: 'DENY' | 'CONTINUE'; price: string; compareAtPrice: string | null }
/** What fills a collection: conditions and picks of its own or an app's (`shareable`), or, with `collections`, other collections. */
export type FakeCollectionSource = { id: string; shareable: boolean; targetType: 'PRODUCTS' | 'VARIANTS'; conditions: string[]; leavesOut: string[] } | { id: string; collections: string[] }
export type FakeCollection = { title: string; sources: FakeCollectionSource[]; productIds: string[] }
export type FakeCollectionJob = { id: string; collectionId: string; productIds: string[]; adds: boolean }
export type FakeSelling = {
  products: Map<string, FakeSellingProduct>
  variants: Map<string, FakeSellingVariant>
  collections: Map<string, FakeCollection>
  jobs: FakeCollectionJob[]
  jobsTaken: number
  jobsStall: boolean
  /** Shopify may also change a collection within its answer, with no job. */
  answersAtOnce: boolean
}
/** A source that holds only products a person picked. */
export const handPicked = (n: number) => ({ id: `gid://shopify/CollectionConditionsSource/${n}`, shareable: false, targetType: 'PRODUCTS' as const, conditions: [] as string[], leavesOut: [] as string[] })
const startSelling = (): FakeSelling => ({
  products: new Map([
    ['gid://shopify/Product/5001', { title: 'Linen shirt', status: 'ACTIVE', descriptionHtml: '<p>A light shirt.</p>', tags: ['linen', 'summer'], seo: { title: null, description: null } }],
    ['gid://shopify/Product/5002', { title: 'Canvas tote', status: 'UNLISTED', descriptionHtml: '', tags: [], seo: { title: 'Canvas tote bag', description: 'A tote that holds a week of shopping.' } }],
    ['gid://shopify/Product/5003', { title: 'Wool scarf', status: 'DRAFT', descriptionHtml: '<p>Warm.</p>', tags: ['wool'], seo: { title: null, description: null } }],
  ]),
  variants: new Map([
    ['gid://shopify/ProductVariant/7001', { productId: 'gid://shopify/Product/5001', policy: 'CONTINUE', price: '40.00', compareAtPrice: null }],
    ['gid://shopify/ProductVariant/7002', { productId: 'gid://shopify/Product/5001', policy: 'DENY', price: '40.00', compareAtPrice: '50.00' }],
    ['gid://shopify/ProductVariant/7003', { productId: 'gid://shopify/Product/5002', policy: 'CONTINUE', price: '15.00', compareAtPrice: null }],
  ]),
  collections: new Map([
    ['gid://shopify/Collection/301', { title: 'Summer picks', sources: [handPicked(1)], productIds: ['gid://shopify/Product/5001'] }],
    ['gid://shopify/Collection/302', { title: 'New in', sources: [{ ...handPicked(2), conditions: ['gid://shopify/CollectionSourceInclusionConditionProductTag/1'] }], productIds: ['gid://shopify/Product/5002'] }],
  ]),
  jobs: [],
  jobsTaken: 0,
  jobsStall: false,
  answersAtOnce: false,
})

/**
 * One part of an order as Shopify splits it by who ships it. `units` are still to ship; `holds` name who placed each
 * (`ours`: the write app). A part whose permission the grant lacks is left out of every answer, as Shopify does.
 */
export type FakePart = {
  id: string
  orderId: string
  shipper: 'merchant' | 'third_party'
  status: 'OPEN' | 'IN_PROGRESS' | 'ON_HOLD' | 'CLOSED'
  units: number
  holds: { id: string; handle: string; ours: boolean }[]
  /** Where it ships from; absent, the fake's one place (ops/fulfillment.ts). */
  location?: string
  /** A third party's part: how far its fulfillment request got. Absent: never requested. */
  request?: 'SUBMITTED' | 'ACCEPTED'
}
/** Order 9001 is one part of ours, 9002 one of ours and one a third party ships, 9003 has shipped, 9005 is on hold by us (a store order only the parts know). */
const startParts = (): FakePart[] => [
  { id: 'gid://shopify/FulfillmentOrder/1001', orderId: 'gid://shopify/Order/9001', shipper: 'merchant', status: 'OPEN', units: 3, holds: [] },
  { id: 'gid://shopify/FulfillmentOrder/1002', orderId: 'gid://shopify/Order/9002', shipper: 'merchant', status: 'OPEN', units: 1, holds: [] },
  { id: 'gid://shopify/FulfillmentOrder/1003', orderId: 'gid://shopify/Order/9002', shipper: 'third_party', status: 'OPEN', units: 2, holds: [] },
  { id: 'gid://shopify/FulfillmentOrder/1004', orderId: 'gid://shopify/Order/9003', shipper: 'merchant', status: 'CLOSED', units: 0, holds: [] },
  { id: 'gid://shopify/FulfillmentOrder/1005', orderId: 'gid://shopify/Order/9005', shipper: 'merchant', status: 'ON_HOLD', units: 1, holds: [{ id: 'gid://shopify/FulfillmentHold/500', handle: 'inhouse', ours: true }] },
]

/**
 * A shipment (a fulfillment): the parts it shipped and its tracking, one entry per package. `emailed`: Shopify was asked to
 * email the customer about it.
 */
export type FakeShipment = {
  id: string
  orderId: string
  parts: string[]
  status: 'SUCCESS' | 'CANCELLED'
  tracking: { company: string | null; number: string; url: string | null }[]
  emailed: boolean
}
/** Order 9003 has shipped, with one tracking number. */
const startShipments = (): FakeShipment[] => [
  { id: 'gid://shopify/Fulfillment/4000', orderId: 'gid://shopify/Order/9003', parts: ['gid://shopify/FulfillmentOrder/1004'], status: 'SUCCESS', tracking: [{ company: 'Parcel Co', number: 'TRK-OLD-1', url: null }], emailed: false },
]

/**
 * A return on an order. Each line: the shipped line it came from (`fulfilled`), its units, how many are processed, and the
 * reverse line that takes them back with how many it has disposed of. `restocked`: what processing put back, and where.
 * `answered`: what an approval or a decline sent with it. `processEmailed`: the last processing asked for the email.
 */
export type FakeReturn = {
  id: string
  orderId: string
  name: string
  status: 'REQUESTED' | 'OPEN' | 'CLOSED' | 'DECLINED' | 'CANCELED'
  /** `item`: the order line a return line's units came from. Absent: one no refund names. `disposedAs`: what became of the `disposed` units; absent, they were restocked. */
  lines: { id: string; fulfilled: string; item?: string; quantity: number; processed: number; reverseId: string; disposed: number; disposedAs?: 'RESTOCKED' | 'NOT_RESTOCKED' | 'PROCESSING_REQUIRED' | 'MISSING' }[]
  restocked: { line: string; location: string; units: number }[]
  answered?: { emailed: boolean; reason?: string; note?: string }
  processEmailed?: boolean
}
/** Order 9001 has an open return of two units and one more, 9002 a request waiting for its answer, 9003 one that's done. */
const startReturns = (): FakeReturn[] => [
  {
    id: 'gid://shopify/Return/3001', orderId: 'gid://shopify/Order/9001', name: '#9001-R1', status: 'OPEN', restocked: [],
    lines: [
      { id: 'gid://shopify/ReturnLineItem/3101', fulfilled: 'gid://shopify/FulfillmentLineItem/3201', item: 'gid://shopify/LineItem/90011', quantity: 2, processed: 0, reverseId: 'gid://shopify/ReverseFulfillmentOrderLineItem/3301', disposed: 0 },
      { id: 'gid://shopify/ReturnLineItem/3102', fulfilled: 'gid://shopify/FulfillmentLineItem/3202', quantity: 1, processed: 0, reverseId: 'gid://shopify/ReverseFulfillmentOrderLineItem/3302', disposed: 0 },
    ],
  },
  {
    id: 'gid://shopify/Return/3002', orderId: 'gid://shopify/Order/9002', name: '#9002-R1', status: 'REQUESTED', restocked: [],
    lines: [{ id: 'gid://shopify/ReturnLineItem/3103', fulfilled: 'gid://shopify/FulfillmentLineItem/3203', quantity: 1, processed: 0, reverseId: 'gid://shopify/ReverseFulfillmentOrderLineItem/3303', disposed: 0 }],
  },
  {
    id: 'gid://shopify/Return/3003', orderId: 'gid://shopify/Order/9003', name: '#9003-R1', status: 'CLOSED', restocked: [],
    lines: [{ id: 'gid://shopify/ReturnLineItem/3104', fulfilled: 'gid://shopify/FulfillmentLineItem/3204', quantity: 1, processed: 1, reverseId: 'gid://shopify/ReverseFulfillmentOrderLineItem/3304', disposed: 1 }],
  },
]

/** The places stock is kept (the ones `INITIAL_STOCK` names). */
export const WRITE_LOCATIONS: readonly string[] = ['gid://shopify/Location/601', 'gid://shopify/Location/602']

/**
 * A cancel the fake took: what it asked, whether its refund method asked for money back, and how many reads of the order
 * still show it open (Shopify cancels in a job).
 */
export type FakeCancel = { orderId: string; reason: string; restock: boolean; notifyCustomer: boolean; refunded: boolean; readsLeft: number }

export const INITIAL_WRITE_ORDERS: readonly FakeWriteOrder[] = [
  { id: 'gid://shopify/Order/9001', name: '#9001', tags: ['existing'] },
  { id: 'gid://shopify/Order/9002', name: '#9002', tags: [] },
  { id: 'gid://shopify/Order/9003', name: '#9003', tags: ['vip'] },
  // The loop specs' orders (e2e/api/batches.spec.ts, e2e/real/m3-flow.spec.ts), 9201 to 9700: a loop of 500 calls on one
  // tag set (a permission covers one exact set) needs an order of its own per collected call, as a batch keeps
  // one item for calls with the same payload.
  ...Array.from({ length: 500 }, (_, i): FakeWriteOrder => ({ id: `gid://shopify/Order/${9201 + i}`, name: `#${9201 + i}`, tags: [] })),
]

/** The stock levels the fake starts with (`available` per item and location; invented). */
export const INITIAL_STOCK: readonly { item: string; location: string; available: number }[] = [
  { item: 'gid://shopify/InventoryItem/8001', location: 'gid://shopify/Location/601', available: 10 },
  { item: 'gid://shopify/InventoryItem/8002', location: 'gid://shopify/Location/601', available: 0 },
  { item: 'gid://shopify/InventoryItem/8001', location: 'gid://shopify/Location/602', available: 5 },
]

/**
 * An order the fake can refund, its money in cents. `unfulfilled` units are restocked as a cancel, fulfilled
 * ones as a return. `presentmentCurrency` other than the shop's is a multi-currency order.
 */
export type FakeRefundOrder = {
  id: string
  presentmentCurrency: string
  /** `discountMinor` and `taxMinor`: a unit's share of each, both in what Shopify suggests refunding. */
  lines: { id: string; title: string; variantTitle: string | null; sku: string | null; priceMinor: number; discountMinor?: number; taxMinor?: number; quantity: number; refunded: number; unfulfilled: number }[]
  shippingMinor: number
  shippingRefunded: number
  /**
   * The order's payments. `manual`: paid by a manual method (cash on delivery, a bank transfer, "Mark as paid"), so a refund
   * to it is only recorded. `formattedGateway`: the name Shopify shows for it, the gateway's own when absent.
   */
  transactions: { id: string; gateway: string; formattedGateway?: string; manual?: boolean; amountMinor: number; refundedMinor?: number }[]
}
/** `restocked`: the shipped units it put back in stock, by order line. `returnId`: the return it was made for, when it wasn't made by itself. */
export type FakeRefund = { id: string; orderId: string; amountMinor: number; notify: boolean; restocked?: { lineItemId: string; quantity: number }[]; returnId?: string }

/** The shop's currency (`shop.currencyCode`). */
export const FAKE_SHOP_CURRENCY = 'USD'

/**
 * Order 9001: two fulfilled at $12.45 and three unfulfilled at $5.00, $5.00 shipping, one $44.90 sale. Order 9003: placed
 * in CAD (a multi-currency order the hub refuses to refund). Order 9004: one line of five at $10.00, two
 * shipped and three not, one $50.00 sale.
 */
export const INITIAL_REFUND_ORDERS: readonly FakeRefundOrder[] = [
  {
    id: 'gid://shopify/Order/9001',
    presentmentCurrency: 'USD',
    lines: [
      { id: 'gid://shopify/LineItem/90011', title: 'Linen shirt', variantTitle: 'M', sku: 'LIN-M', priceMinor: 1245, quantity: 2, refunded: 0, unfulfilled: 0 },
      { id: 'gid://shopify/LineItem/90012', title: 'Canvas tote', variantTitle: null, sku: null, priceMinor: 500, quantity: 3, refunded: 0, unfulfilled: 3 },
    ],
    shippingMinor: 500,
    shippingRefunded: 0,
    transactions: [{ id: 'gid://shopify/OrderTransaction/70001', gateway: 'bogus', amountMinor: 4490 }],
  },
  {
    id: 'gid://shopify/Order/9003',
    presentmentCurrency: 'CAD',
    lines: [{ id: 'gid://shopify/LineItem/90031', title: 'Linen shirt', variantTitle: 'L', sku: 'LIN-L', priceMinor: 1000, quantity: 1, refunded: 0, unfulfilled: 0 }],
    shippingMinor: 0,
    shippingRefunded: 0,
    transactions: [{ id: 'gid://shopify/OrderTransaction/70003', gateway: 'bogus', amountMinor: 1000 }],
  },
  {
    id: 'gid://shopify/Order/9004',
    presentmentCurrency: 'USD',
    lines: [{ id: 'gid://shopify/LineItem/90041', title: 'Canvas tote', variantTitle: null, sku: 'TOTE', priceMinor: 1000, quantity: 5, refunded: 0, unfulfilled: 3 }],
    shippingMinor: 0,
    shippingRefunded: 0,
    transactions: [{ id: 'gid://shopify/OrderTransaction/70004', gateway: 'bogus', amountMinor: 5000 }],
  },
]

const copyRefundOrders = () => new Map(INITIAL_REFUND_ORDERS.map(o => [o.id, {
  ...o, lines: o.lines.map(l => ({ ...l })), transactions: o.transactions.map(t => ({ ...t })),
}]))
const copyStock = () => new Map(INITIAL_STOCK.map(l => [levelKey(l.item, l.location), l.available]))

/**
 * Fields that need a scope of their own beside their object's, from each field's "Requires" line
 * (https://shopify.dev/docs/api/admin-graphql/2026-10/objects/Location, read 2026-12-27). A new lookup's go here too.
 */
const FIELD_SCOPES: Readonly<Record<string, string>> = { isFulfillmentService: 'read_locations', returns: 'read_returns' }

/**
 * An answer as Shopify gives it to a grant that may not read one of `FIELD_SCOPES`: the field is non-null, so the object
 * that holds it becomes null, and an ACCESS_DENIED error names its path beside the rest of the data.
 */
export function withFieldScopes(data: Record<string, unknown>, scope: readonly string[]): { data: Record<string, unknown>; errors?: unknown[] } {
  const errors: unknown[] = []
  const walk = (v: unknown, path: (string | number)[]): unknown => {
    if (Array.isArray(v)) return v.map((x, i) => walk(x, [...path, i]))
    if (typeof v !== 'object' || v === null) return v
    const refused = Object.keys(v).find(k => FIELD_SCOPES[k] !== undefined && !scope.includes(FIELD_SCOPES[k]) && !scope.includes(FIELD_SCOPES[k].replace(/^read_/, 'write_')))
    if (refused === undefined) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, [...path, k])]))
    errors.push({ message: `Access denied for ${refused} field. Required access: \`${FIELD_SCOPES[refused]}\` access scope.`, path: [...path, refused], extensions: { code: 'ACCESS_DENIED' } })
    return null
  }
  const read = walk(data, []) as Record<string, unknown>
  return errors.length > 0 ? { data: read, errors } : { data: read }
}

export type ShopifyWriteRequestLog = { path: string; method: string; operation?: string }
/** A mutation the fake received. `replayed`: an idempotency key it had seen (its first answer or an idempotency error; nothing ran). */
export type ShopifyWriteCallLog = { operation: FakeWriteOperationKey; variables: Record<string, unknown>; outcome: WriteFault; replayed?: true }

/** The operations' faults, keyed by operation key; a key not set here is 'succeed'. */
export type WriteFaults = Partial<Record<FakeWriteOperationKey, WriteFault>>

/** Shopify's throttle bucket as the fake reports it when its `throttle` fault is set: empty, refilling at 100 a second. */
export const FAKE_THROTTLE = { maximumAvailable: 2000, currentlyAvailable: 0, restoreRate: 100 } as const

/** The fake's append-only logs, kept apart from the rest of its state so a store can keep them entry by entry. */
export const WRITE_LOG_NAMES = ['requests', 'writes', 'reads', 'documentErrors'] as const
export type WriteLogName = (typeof WRITE_LOG_NAMES)[number]

/**
 * What requests and the test hook change, as plain data (no Map or Set), so a store can hold it as it is: the stores,
 * the faults, the idempotency keys, the tokens and the permissions withheld. Everything else (the API version, the
 * credentials, the rest of the scope, the currency, the products and order facts) is the code's: never kept, never restored. `version` names the code
 * that wrote it (`WRITE_STATE_VERSION`): a kept copy from other code is dropped, not restored.
 */
export type FakeShopifyWriteCore = {
  version: string
  orders: FakeWriteOrder[]
  drafts: FakeDraftOrder[]
  stock: [string, number][]
  adjustments: number
  selling: Omit<FakeSelling, 'products' | 'variants' | 'collections'> & { products: [string, FakeSellingProduct][]; variants: [string, FakeSellingVariant][]; collections: [string, FakeCollection][] }
  parts: FakePart[]
  holdsPlaced: number
  cancels: FakeCancel[]
  cancelJobReads: number
  discounts: FakeDiscount[]
  shipments: FakeShipment[]
  shipmentsMade: number
  returns: FakeReturn[]
  refundOrders: FakeRefundOrder[]
  refunds: FakeRefund[]
  faults: WriteFaults
  idempotent: [string, IdempotentEntry][]
  issuedTokens: string[]
  tokens: string[]
  /** The optional permissions the store doesn't give; the rest of the scope is the code's. */
  withheld: OptionalScope[]
  issued: number
}

/** An idempotency key the fake has seen: the variables sent with it and its first answer (null: still in progress). */
type IdempotentEntry = { variables: string; data: Record<string, unknown> | null }

/** The kept state's layout. Bump it when `FakeShopifyWriteCore` or a log entry's shape changes meaning. */
const WRITE_STATE_SCHEMA = 7

/** FNV-1a, 32 bits, as hex: a short stable name for a text (not a security hash). */
function fnv1a(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(16).padStart(8, '0')
}

export class FakeShopifyWriteUpstream {
  orders = new Map<string, FakeWriteOrder>(INITIAL_WRITE_ORDERS.map(o => [o.id, { ...o, tags: [...o.tags] }]))
  drafts: FakeDraftOrder[] = []
  variants = new Set<string>(WRITE_VARIANTS)
  products = new Map<string, FakeProduct>(WRITE_PRODUCTS)
  orderFacts = new Map<string, FakeOrderFacts>(WRITE_ORDER_FACTS)
  stock = copyStock()
  adjustments = 0
  selling = startSelling()
  parts = startParts()
  /** Holds placed so far, for the next one's id. */
  holdsPlaced = 0
  cancels: FakeCancel[] = []
  /** How many reads of an order after its cancel still show it open: 0, the job has run by the first read. */
  cancelJobReads = 0
  discounts = startDiscounts()
  shipments = startShipments()
  /** Shipments made so far, for the next one's id. */
  shipmentsMade = 0
  returns = startReturns()
  locations = WRITE_LOCATIONS
  refundOrders = copyRefundOrders()
  refunds: FakeRefund[] = []
  currency = FAKE_SHOP_CURRENCY
  faults: WriteFaults = { 'shopify.order.tag_add': 'succeed' }
  requests: ShopifyWriteRequestLog[] = []
  writes: ShopifyWriteCallLog[] = []
  /** Queries answered (a refund's lookup, the shop's currency): they change nothing. */
  reads: { operation: FakeWriteOperationKey; variables: Record<string, unknown> }[] = []
  /** Documents refused for not being exactly an operation's document. */
  documentErrors: string[] = []
  /** Idempotency keys seen: the variables sent with each and the first answer (null while the first is in progress). */
  #idempotent = new Map<string, IdempotentEntry>()
  issuedTokens: string[] = []
  scope = scopesWithout([])
  credentials = { clientId: SHOPIFY_WRITE_TEST_CLIENT_ID, clientSecret: SHOPIFY_WRITE_TEST_CLIENT_SECRET }
  apiVersion = SHOPIFY_WRITE_API_VERSION
  #tokens = new Set<string>()
  #withheld: OptionalScope[] = []
  #issued = 0
  /** Runs after each request is answered (and before a `timeout` fault starts to hang), so a store can keep the state. */
  onChange: (() => void) | null = null
  /**
   * Set by the store keeping this fake (app/hub/testing/write-store.ts) when a write to its storage failed: every
   * later request answers 500 with it until a fresh isolate builds a fresh fake, so state storage does not hold is
   * never served as though it were kept.
   */
  storageFailure: string | null = null

  /** A JSON copy of what requests and the hook change (`FakeShopifyWriteCore`), stamped with `WRITE_STATE_VERSION`. */
  snapshot(): FakeShopifyWriteCore {
    return { version: writeStateVersion(), ...this.#kept() }
  }

  #kept(): Omit<FakeShopifyWriteCore, 'version'> {
    const kept: Omit<FakeShopifyWriteCore, 'version'> = {
      orders: [...this.orders.values()],
      drafts: this.drafts,
      stock: [...this.stock],
      adjustments: this.adjustments,
      selling: { ...this.selling, products: [...this.selling.products], variants: [...this.selling.variants], collections: [...this.selling.collections] },
      parts: this.parts,
      holdsPlaced: this.holdsPlaced,
      cancels: this.cancels,
      cancelJobReads: this.cancelJobReads,
      discounts: this.discounts,
      shipments: this.shipments,
      shipmentsMade: this.shipmentsMade,
      returns: this.returns,
      refundOrders: [...this.refundOrders.values()],
      refunds: this.refunds,
      faults: this.faults,
      idempotent: [...this.#idempotent],
      issuedTokens: this.issuedTokens,
      tokens: [...this.#tokens],
      withheld: this.#withheld,
      issued: this.#issued,
    }
    return JSON.parse(JSON.stringify(kept)) as Omit<FakeShopifyWriteCore, 'version'>
  }

  /** The text `WRITE_STATE_VERSION` names: the layout, a fresh fake's kept state and the code-owned values. */
  static versionSource(): string {
    const f = new FakeShopifyWriteUpstream()
    return JSON.stringify({
      schema: WRITE_STATE_SCHEMA,
      start: f.#kept(),
      code: { apiVersion: f.apiVersion, credentials: f.credentials, scope: f.scope, currency: f.currency, variants: [...f.variants], products: [...f.products], orderFacts: [...f.orderFacts], locations: f.locations },
    })
  }

  /**
   * Puts back a `snapshot()` and the logs kept beside it (copies, so the fake never aliases the caller's values). A
   * snapshot from other code (another `version`, or none: an older or foreign shape) changes nothing and answers false.
   */
  restore(core: unknown, logs: Pick<FakeShopifyWriteUpstream, WriteLogName>): boolean {
    if (typeof core !== 'object' || core === null || (core as { version?: unknown }).version !== writeStateVersion()) return false
    const c = JSON.parse(JSON.stringify(core)) as FakeShopifyWriteCore
    const l = JSON.parse(JSON.stringify(logs)) as Pick<FakeShopifyWriteUpstream, WriteLogName>
    this.orders = new Map(c.orders.map(o => [o.id, o]))
    this.drafts = c.drafts
    this.stock = new Map(c.stock)
    this.adjustments = c.adjustments
    this.selling = { ...c.selling, products: new Map(c.selling.products), variants: new Map(c.selling.variants), collections: new Map(c.selling.collections) }
    this.parts = c.parts
    this.holdsPlaced = c.holdsPlaced
    this.cancels = c.cancels
    this.cancelJobReads = c.cancelJobReads
    this.discounts = c.discounts
    this.shipments = c.shipments
    this.shipmentsMade = c.shipmentsMade
    this.returns = c.returns
    this.refundOrders = new Map(c.refundOrders.map(o => [o.id, o]))
    this.refunds = c.refunds
    this.faults = c.faults
    this.#idempotent = new Map(c.idempotent)
    this.issuedTokens = c.issuedTokens
    this.#tokens = new Set(c.tokens)
    this.#withheld = c.withheld
    this.scope = scopesWithout(c.withheld)
    this.#issued = c.issued
    this.requests = l.requests
    this.writes = l.writes
    this.reads = l.reads
    this.documentErrors = l.documentErrors
    return true
  }

  /** Applies every collection change taken in so far, as Shopify's jobs do in their own time. */
  finishJobs(): void {
    for (const j of this.selling.jobs) {
      const c = this.selling.collections.get(j.collectionId)
      if (c) c.productIds = j.adds ? [...new Set([...c.productIds, ...j.productIds])] : c.productIds.filter(id => !j.productIds.includes(id))
    }
    this.selling.jobs = []
  }

  /**
   * The store's owner takes these optional permissions back (an empty list: gives them all). Every token ends with it, so
   * the hub's next request is refused and the one after asks for a grant, which no longer lists them.
   */
  withhold(scopes: readonly OptionalScope[]): void {
    this.#withheld = [...scopes]
    this.scope = scopesWithout(scopes)
    this.#tokens.clear()
  }

  reset(): void {
    this.orders = new Map(INITIAL_WRITE_ORDERS.map(o => [o.id, { ...o, tags: [...o.tags] }]))
    this.drafts = []
    this.variants = new Set(WRITE_VARIANTS)
    this.products = new Map(WRITE_PRODUCTS)
    this.orderFacts = new Map(WRITE_ORDER_FACTS)
    this.stock = copyStock()
    this.adjustments = 0
    this.selling = startSelling()
    this.parts = startParts()
    this.holdsPlaced = 0
    this.cancels = []
    this.cancelJobReads = 0
    this.discounts = startDiscounts()
    this.shipments = startShipments()
    this.shipmentsMade = 0
    this.returns = startReturns()
    this.refundOrders = copyRefundOrders()
    this.refunds = []
    this.currency = FAKE_SHOP_CURRENCY
    this.faults = { 'shopify.order.tag_add': 'succeed' }
    this.requests = []
    this.writes = []
    this.reads = []
    this.documentErrors = []
    this.#idempotent = new Map()
    this.#withheld = []
    this.scope = scopesWithout([])
    this.credentials = { clientId: SHOPIFY_WRITE_TEST_CLIENT_ID, clientSecret: SHOPIFY_WRITE_TEST_CLIENT_SECRET }
    this.apiVersion = SHOPIFY_WRITE_API_VERSION
  }

  fetch = async (req: Request): Promise<Response> => {
    if (this.storageFailure !== null) return json({ errors: `the fake write store lost a write: ${this.storageFailure}` }, 500)
    try {
      return await this.#serve(req)
    } finally {
      this.onChange?.()
    }
  }

  #serve = async (req: Request): Promise<Response> => {
    const url = new URL(req.url)
    if (req.method !== 'POST') {
      this.requests.push({ path: url.pathname, method: req.method })
      return new Response('method not allowed', { status: 405 })
    }

    if (url.pathname === '/admin/oauth/access_token') {
      this.requests.push({ path: url.pathname, method: req.method })
      const form = new URLSearchParams(await req.text())
      if (
        form.get('grant_type') !== 'client_credentials' ||
        form.get('client_id') !== this.credentials.clientId ||
        form.get('client_secret') !== this.credentials.clientSecret
      ) {
        return json({ error: 'invalid_client' }, 401)
      }
      const token = `shpat_write_test_${++this.#issued}`
      this.#tokens.add(token)
      this.issuedTokens.push(token)
      return json({ access_token: token, scope: this.scope.join(','), expires_in: SHOPIFY_WRITE_TOKEN_LIFETIME_S })
    }

    const m = /^\/admin\/api\/([^/]+)\/graphql\.json$/.exec(url.pathname)
    if (!m) {
      this.requests.push({ path: url.pathname, method: req.method })
      return new Response('not found', { status: 404 })
    }
    if (!this.#tokens.has(req.headers.get('X-Shopify-Access-Token') ?? '')) {
      this.requests.push({ path: url.pathname, method: req.method })
      return json({ errors: '[API] Invalid API key or access token' }, 401)
    }
    if (m[1] !== this.apiVersion) {
      this.requests.push({ path: url.pathname, method: req.method })
      return json({ data: null }, 200, { 'X-Shopify-API-Version': this.apiVersion })
    }

    let body: { query?: unknown; variables?: unknown }
    try {
      body = (await req.json()) as typeof body
    } catch {
      this.requests.push({ path: url.pathname, method: req.method })
      return gqlError('body is not JSON', 'BAD_REQUEST', this.apiVersion)
    }
    const text = typeof body.query === 'string' ? body.query : ''
    const variables = (typeof body.variables === 'object' && body.variables !== null ? body.variables : {}) as Record<string, unknown>
    let parsed: ReturnType<typeof parseDocument>
    try {
      parsed = parseDocument(text)
    } catch (e) {
      this.requests.push({ path: url.pathname, method: req.method })
      this.documentErrors.push(`parse: ${e instanceof GqlError ? e.message : 'unreadable'}`)
      return gqlError('the document does not parse', 'GRAPHQL_PARSE_FAILED', this.apiVersion)
    }
    const op = parsed.name
    this.requests.push({ path: url.pathname, method: req.method, operation: op || undefined })

    const handler = FAKE_WRITE_OPS.find(h => h.kind === parsed.kind && h.name === op)
    if (!handler) {
      return gqlError(`Access denied: write operation not supported (${SHOPIFY_WRITE_UPSTREAM_CANARY})`, 'ACCESS_DENIED', this.apiVersion)
    }
    let wrong: string | null
    try {
      wrong = mismatch(text, handler.document(variables), variables)
    } catch (e) {
      wrong = `expected document: ${e instanceof GqlError ? e.message : 'unreadable'}`
    }
    if (wrong) {
      this.documentErrors.push(`${op}: ${wrong}`)
      return gqlError(`${op}: ${wrong}`, 'GRAPHQL_VALIDATION_FAILED', this.apiVersion)
    }

    // What the grant has no scope for runs nothing, as Shopify's ACCESS_DENIED. A write scope includes its read.
    if (handler.needs !== undefined && !this.scope.includes(handler.needs) && !this.scope.includes(handler.needs.replace(/^read_/, 'write_'))) {
      return gqlError(`Access denied for ${handler.root} field. Required access: \`${handler.needs}\` access scope.`, 'ACCESS_DENIED', this.apiVersion)
    }
    const fault = this.faults[handler.key] ?? 'succeed'
    const logged = JSON.parse(JSON.stringify(variables)) as Record<string, unknown>
    const key = handler.idempotent && typeof variables.idempotencyKey === 'string' ? variables.idempotencyKey : null
    const seen = key === null ? undefined : this.#idempotent.get(key)
    if (handler.kind === 'query') this.reads.push({ operation: handler.key, variables: logged })
    else this.writes.push({ operation: handler.key, variables: logged, outcome: fault, ...(seen ? { replayed: true as const } : {}) })
    const headers = { 'X-Shopify-API-Version': this.apiVersion }
    if (seen && handler.idempotent) {
      // Shopify answers a repeated key with the first answer; any other request under it is a user error. Nothing runs.
      if (seen.variables !== JSON.stringify(variables)) return json({ data: handler.idempotent.refused('IDEMPOTENCY_KEY_PARAMETER_MISMATCH') }, 200, headers)
      if (seen.data === null) return json({ data: handler.idempotent.refused('IDEMPOTENCY_CONCURRENT_REQUEST') }, 200, headers)
      return json({ data: seen.data }, 200, headers)
    }

    if (fault === 'timeout') {
      // Hangs past the caller's deadline: answers only when the request's signal aborts, with the abort reason, as
      // fetch does. The write was received (logged above), so the caller can't know whether it ran, and its key stays in
      // progress.
      if (key !== null) this.#idempotent.set(key, { variables: JSON.stringify(variables), data: null })
      const signal = req.signal
      this.onChange?.()
      return new Promise<Response>((_, reject) => {
        if (signal.aborted) return reject(signal.reason)
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    }
    if (fault === 'broken_body') {
      return new Response(`{"data":{"${handler.root}":`, { status: 200, headers: { 'Content-Type': 'application/json', ...headers } })
    }
    if (fault === 'throttle') {
      // Shopify's THROTTLED: nothing runs; the cost extension says how far the bucket is short.
      return json({
        errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }],
        extensions: { cost: { requestedQueryCost: handler.cost(variables), actualQueryCost: null, throttleStatus: { ...FAKE_THROTTLE } } },
      }, 200, headers)
    }
    const data = handler.run(this, variables, fault === 'refuse')
    if (key !== null) this.#idempotent.set(key, { variables: JSON.stringify(variables), data: JSON.parse(JSON.stringify(data)) as Record<string, unknown> })
    return json(withFieldScopes(data, this.scope), 200, headers)
  }
}

let version: string | null = null
/** The kept state's version: changes with its layout, a fresh fake's starting state or any code-owned value. */
export function writeStateVersion(): string {
  version ??= `${WRITE_STATE_SCHEMA}-${fnv1a(FakeShopifyWriteUpstream.versionSource())}`
  return version
}

export function createShopifyWriteUpstream(): FakeShopifyWriteUpstream {
  return new FakeShopifyWriteUpstream()
}
