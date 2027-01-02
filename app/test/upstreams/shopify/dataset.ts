// The recorded Shopify dataset: its type and a hand-written checker (no npm packages here: this folder is bundled into
// the hub's test build). Nodes are in the recorder documents' shape, the union of the tools' fields, so one node serves
// every operation. A dataset is a plain value: tests build variants by editing a copy, never by changing the fake.

export type MoneyBag = { shopMoney: { amount: string; currencyCode: string } }
/** `id`, `quantity`, `variant` and the discounted price are optional: without them a line has a number of its own, its current units, the variant its SKU names and no discount (server.ts). */
export type LineNode = { id?: string; sku: string | null; title: string; quantity?: number; variant?: { id: string } | null; currentQuantity: number; unfulfilledQuantity: number; originalUnitPriceSet: MoneyBag; discountedUnitPriceAfterAllDiscountsSet?: MoneyBag }
export type RefundNode = {
  createdAt: string | null
  note: string | null
  totalRefundedSet: MoneyBag
  refundLineItems: { nodes: { quantity: number; restockType: string; lineItem: { sku: string | null } }[] }
}
export type ReturnLineNode = {
  quantity: number
  unprocessedQuantity: number
  returnReasonDefinition: { name: string } | null
  fulfillmentLineItem: { lineItem: { sku: string | null } }
}
export type ReturnNode = { name: string; status: string; createdAt: string; returnLineItems: { nodes: ReturnLineNode[] } }
/** What tracks it is optional: without it the shipment was only marked shipped (server.ts). */
export type ShipmentNode = {
  createdAt: string
  status: string
  displayStatus?: string | null
  estimatedDeliveryAt?: string | null
  trackingInfo?: { company: string | null; number: string | null }[]
}
export type OrderNode = {
  id: string
  name: string
  processedAt: string
  updatedAt: string
  cancelledAt: string | null
  /** When the order was archived (closed). Optional: the live recording predates it, and a missing one reads as open. */
  closedAt?: string | null
  displayFinancialStatus: string | null
  displayFulfillmentStatus: string
  returnStatus: string
  currentTotalPriceSet: MoneyBag
  /** What the customer still owes. Optional: a missing one follows from the payment status (server.ts), except on a part-paid order. */
  totalOutstandingSet?: MoneyBag
  totalRefundedSet: MoneyBag
  /**
   * The figure reads' fields (Today build 2). Optional: the live recording predates them, so a dataset without them
   * answers the figure documents with RE_RECORD_NEEDED (server.ts) and every other operation as before.
   */
  totalPriceSet?: MoneyBag
  test?: boolean
  /** Optional as above: a missing one is an order with no tags (server.ts). */
  tags?: string[]
  currentSubtotalLineItemsQuantity: number
  lineItems: { nodes: LineNode[] }
  refunds: RefundNode[]
  returns: { nodes: ReturnNode[] }
  /** Optional as above: without it nothing has a shipment recorded. */
  fulfillments?: ShipmentNode[]
}
export type LevelNode = { location: { id?: string; name: string }; quantities: { name: string; quantity: number }[] }
export type VariantNode = {
  id: string
  sku: string | null
  title: string
  price: string
  /** Optional: a missing one is no compare-at price (server.ts). */
  compareAtPrice?: string | null
  /** Optional with the item and location ids, the policy and a level's location id: the live recording predates them (server.ts fills them). */
  inventoryQuantity?: number
  inventoryPolicy?: string
  createdAt?: string
  inventoryItem: { id?: string; tracked: boolean; unitCost?: { amount: string; currencyCode: string } | null; inventoryLevels: { nodes: LevelNode[] } }
}
export type ProductNode = {
  id: string
  title: string
  status: string
  totalInventory: number
  tracksInventory: boolean
  /** Optional: a missing one is the shop itself (server.ts). */
  vendor?: string
  /** Optional: a missing one is a product with nothing written about it (server.ts). */
  descriptionHtml?: string
  tags?: string[]
  seo?: { title: string | null; description: string | null }
  media?: { nodes: { alt: string | null; preview: { image: { url: string } | null } | null }[] }
  variants: { nodes: VariantNode[] }
}
type Ids = { id: string }[]
/** A collection: how it's filled, and its products by id. */
export type CollectionSourceNode = {
  id: string; shareable: boolean; targetType: string; inclusion: { conditions: Ids }
  exclusion: { conditions: Ids; selections: { nodes: { product: { id: string } }[] } } | null
}
export type CollectionNode = { id: string; title: string; handle: string; sources: CollectionSourceNode[]; productIds: string[] }
/**
 * A discount with a code, as `discountNodes` answers it: `status` is stored (no clock here), and a discount of one type has
 * only that type's fields.
 */
export type DiscountNode = {
  id: string
  createdAt: string
  discount: {
    __typename: 'DiscountCodeBasic' | 'DiscountCodeBxgy' | 'DiscountCodeFreeShipping' | 'DiscountCodeApp'
    status: 'ACTIVE' | 'SCHEDULED' | 'EXPIRED'
    startsAt: string
    endsAt: string | null
    usageLimit: number | null
    appliesOncePerCustomer: boolean
    asyncUsageCount: number
    codesCount: { count: number } | null
    codes: { nodes: { code: string }[] }
    customerGets?: { value: { __typename: 'DiscountPercentage'; percentage: number } | { __typename: 'DiscountAmount'; amount: { amount: string; currencyCode: string } } }
  }
}
export type Dataset = {
  v: 1
  apiVersion: string
  recordedOn: string
  documentHashes: Record<string, string>
  currency: string
  orders: OrderNode[]
  products: ProductNode[]
  /** Optional: the live recording predates them, and a missing list is a shop with none. */
  collections?: CollectionNode[]
  /** Optional: the live recording predates it, and a store without it has no discount codes. */
  discounts?: DiscountNode[]
}

// The checker. Each function throws with the path of the first bad value.
type Check = (v: unknown, path: string) => void

const bad = (path: string, what: string): never => {
  throw new Error(`shopify dataset: ${path} ${what}`)
}
const str: Check = (v, p) => {
  if (typeof v !== 'string') bad(p, 'must be a string')
}
const int: Check = (v, p) => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) bad(p, 'must be an integer')
}
const num: Check = (v, p) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) bad(p, 'must be a number')
}
const bool: Check = (v, p) => {
  if (typeof v !== 'boolean') bad(p, 'must be a boolean')
}
const gid: Check = (v, p) => {
  if (typeof v !== 'string' || !/^gid:\/\/shopify\/[A-Za-z]+\/[0-9]+$/.test(v)) bad(p, 'must be a gid')
}
const instant: Check = (v, p) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(v) || !Number.isFinite(Date.parse(v))) bad(p, 'must be a UTC instant')
}
const nullable =
  (c: Check): Check =>
  (v, p) => {
    if (v !== null) c(v, p)
  }
const list =
  (c: Check): Check =>
  (v, p) => {
    if (!Array.isArray(v)) bad(p, 'must be an array')
    ;(v as unknown[]).forEach((x, i) => c(x, `${p}[${i}]`))
  }
const obj =
  (shape: Record<string, Check>, optional: readonly string[] = []): Check =>
  (v, p) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) bad(p, 'must be an object')
    const o = v as Record<string, unknown>
    for (const k of Object.keys(o)) if (!(k in shape)) bad(`${p}.${k}`, 'is not a known field')
    for (const [k, c] of Object.entries(shape)) {
      if (!(k in o)) {
        if (optional.includes(k)) continue
        bad(`${p}.${k}`, 'is missing')
      }
      c(o[k], `${p}.${k}`)
    }
  }
const nodes = (c: Check) => obj({ nodes: list(c) })

const money = obj({ shopMoney: obj({ amount: str, currencyCode: str }) })
const order = obj({
  id: gid,
  name: str,
  processedAt: instant,
  updatedAt: instant,
  cancelledAt: nullable(instant),
  closedAt: nullable(instant),
  displayFinancialStatus: nullable(str),
  displayFulfillmentStatus: str,
  returnStatus: str,
  currentTotalPriceSet: money,
  totalOutstandingSet: money,
  totalRefundedSet: money,
  totalPriceSet: money,
  test: bool,
  tags: list(str),
  currentSubtotalLineItemsQuantity: int,
  lineItems: nodes(obj({ id: gid, sku: nullable(str), title: str, quantity: int, variant: nullable(obj({ id: gid })), currentQuantity: int, unfulfilledQuantity: int, originalUnitPriceSet: money, discountedUnitPriceAfterAllDiscountsSet: money }, ['id', 'quantity', 'variant', 'discountedUnitPriceAfterAllDiscountsSet'])),
  refunds: list(
    obj({
      createdAt: nullable(instant),
      note: nullable(str),
      totalRefundedSet: money,
      refundLineItems: nodes(obj({ quantity: int, restockType: str, lineItem: obj({ sku: nullable(str) }) })),
    }),
  ),
  returns: nodes(
    obj({
      name: str,
      status: str,
      createdAt: instant,
      returnLineItems: nodes(
        obj({
          quantity: int,
          unprocessedQuantity: int,
          returnReasonDefinition: nullable(obj({ name: str })),
          fulfillmentLineItem: obj({ lineItem: obj({ sku: nullable(str) }) }),
        }),
      ),
    }),
  ),
  fulfillments: list(obj({
    createdAt: instant,
    status: str,
    displayStatus: nullable(str),
    estimatedDeliveryAt: nullable(instant),
    trackingInfo: list(obj({ company: nullable(str), number: nullable(str) })),
  }, ['displayStatus', 'estimatedDeliveryAt', 'trackingInfo'])),
}, ['totalOutstandingSet', 'totalPriceSet', 'test', 'tags', 'closedAt', 'fulfillments'])
const product = obj({
  id: gid,
  title: str,
  status: str,
  totalInventory: int,
  tracksInventory: bool,
  vendor: str,
  descriptionHtml: str,
  tags: list(str),
  seo: obj({ title: nullable(str), description: nullable(str) }),
  media: nodes(obj({ alt: nullable(str), preview: nullable(obj({ image: nullable(obj({ url: str })) })) })),
  variants: nodes(
    obj({
      id: gid,
      sku: nullable(str),
      title: str,
      price: str,
      compareAtPrice: nullable(str),
      inventoryQuantity: int,
      inventoryPolicy: str,
      createdAt: instant,
      inventoryItem: obj({
        id: gid,
        tracked: bool,
        unitCost: nullable(obj({ amount: str, currencyCode: str })),
        inventoryLevels: nodes(obj({ location: obj({ id: gid, name: str }, ['id']), quantities: list(obj({ name: str, quantity: int })) })),
      }, ['id', 'unitCost']),
    }, ['compareAtPrice', 'inventoryQuantity', 'inventoryPolicy', 'createdAt']),
  ),
}, ['vendor', 'descriptionHtml', 'tags', 'seo', 'media'])
const ids = list(obj({ id: gid }))
const source = obj({
  id: gid, shareable: bool, targetType: str, inclusion: obj({ conditions: ids }),
  exclusion: nullable(obj({ conditions: ids, selections: nodes(obj({ product: obj({ id: gid }) })) })),
})
const collection = obj({ id: gid, title: str, handle: str, sources: list(source), productIds: list(gid) })
const discount = obj({
  id: gid,
  createdAt: instant,
  discount: obj({
    __typename: str,
    status: str,
    startsAt: instant,
    endsAt: nullable(instant),
    usageLimit: nullable(int),
    appliesOncePerCustomer: bool,
    asyncUsageCount: int,
    codesCount: nullable(obj({ count: int })),
    codes: nodes(obj({ code: str })),
    customerGets: obj({ value: obj({ __typename: str, percentage: num, amount: obj({ amount: str, currencyCode: str }) }, ['percentage', 'amount']) }),
  }, ['customerGets']),
})
const hashes: Check = (v, p) => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) bad(p, 'must be an object')
  for (const [k, h] of Object.entries(v as object)) if (typeof h !== 'string' || !/^[0-9a-f]{8}$/.test(h)) bad(`${p}.${k}`, 'must be a hash')
}
const dataset = obj({
  v: (v, p) => {
    if (v !== 1) bad(p, 'must be 1')
  },
  apiVersion: (v, p) => {
    if (typeof v !== 'string' || !/^\d{4}-(01|04|07|10)$/.test(v)) bad(p, 'must be an API version')
  },
  recordedOn: (v, p) => {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) bad(p, 'must be YYYY-MM-DD')
  },
  documentHashes: hashes,
  currency: (v, p) => {
    if (typeof v !== 'string' || !/^[A-Z]{3}$/.test(v)) bad(p, 'must be a currency code')
  },
  orders: list(order),
  products: list(product),
  collections: list(collection),
  discounts: list(discount),
}, ['collections', 'discounts'])

/** Throws (loud) unless `value` is a well-formed dataset with unique ids. */
export function checkDataset(value: unknown): Dataset {
  dataset(value, 'dataset')
  const d = value as Dataset
  const ids = new Set<string>()
  for (const id of [...d.orders.map(o => o.id), ...d.products.map(p => p.id), ...(d.collections ?? []).map(c => c.id), ...d.products.flatMap(p => p.variants.nodes.map(v => v.id)), ...(d.discounts ?? []).map(x => x.id)]) {
    if (ids.has(id)) bad('dataset', `has a duplicate id ${id}`)
    ids.add(id)
  }
  return d
}
