// The Shopify connector's GraphQL documents and their nested limits. The tools, the recorded upstream
// (app/test/upstreams/shopify/) and the recorder read these same constants, so this file imports nothing at runtime:
// the recorded upstream is bundled into the hub's test build and may not pull in an npm package.
// Docs read 2026-11-20 and, for the figure reads, 2026-12-05 (Admin GraphQL 2026-10): queries orders, products, productVariants, currentAppInstallation;
// objects Order, LineItem, Refund, RefundLineItem, Return, ReturnLineItem, ReturnReasonDefinition, FulfillmentLineItem,
// Product, ProductVariant, InventoryItem, InventoryLevel; enums OrderSortKeys, ProductSortKeys.

export const SHOPIFY_API_VERSION = '2026-10'

/** The connector's required read scopes (route.ts), the recorder's scope check and the recorded upstream's grant. */
export const SHOPIFY_READ_SCOPES = ['read_orders', 'read_products', 'read_inventory', 'read_locations', 'read_returns'] as const

/** Optional: with it, `read_orders` reaches every order; without it, those of the last 60 days. A grant passes either way. */
export const ORDER_HISTORY_SCOPE = 'read_all_orders'

/** Optional: discount codes are read only with it. */
export const DISCOUNTS_SCOPE = 'read_discounts'

/**
 * Read scopes the grant may hold, never must. One a brand adds in Shopify that isn't on a list here fails the grant and
 * ends the connection, so a scope goes here in a release before any store is given it. Holding one opens nothing on its
 * own: a read still asks only for the fields on the allowlist (fields.ts).
 */
export const SHOPIFY_READ_OPTIONAL_SCOPES = [ORDER_HISTORY_SCOPE, 'read_customers', DISCOUNTS_SCOPE, 'read_reports', 'read_shopify_payments_disputes'] as const

/**
 * Said by every tool that reads orders, unless the connection holds ORDER_HISTORY_SCOPE. Without it Shopify leaves out orders older than 60 days with no
 * sign of it, so a longer period would otherwise read as complete.
 */
export const ORDER_WINDOW_NOTE = 'Only orders from the last 60 days can be read: anything older is unread, not zero, so say so.'

/** A product variant's id as Shopify answers it and the read tools take it. */
export const VARIANT_GID = /^gid:\/\/shopify\/ProductVariant\/[0-9]{1,20}$/

/**
 * Nested limits per tool. Every result list is capped by one of these, so each tool's worst-case JSON stays under
 * 24 KiB (shape.test.ts computes it). A list without pageInfo (Order.refunds) is requested longer than its cap, so the
 * mapper can tell "more" from "exactly full".
 */
export const LIMITS = {
  ordersSearch: { maxFirst: 20, defaultFirst: 10, lines: 5 },
  orderGet: { first: 2, tags: 40, lines: 20, refunds: 5, refundLines: 5, returns: 5, returnLines: 5 },
  // scan: refunds read per order, before the window filter (one more is asked for, to tell "more" from "exactly
  // full"); refunds: the most returned per order.
  refundsSearch: { maxFirst: 10, defaultFirst: 10, scan: 5, refunds: 2, refundLines: 3, maxItems: 20 },
  returnsSearch: { maxFirst: 5, defaultFirst: 5, returns: 3, returnLines: 5, maxItems: 15 },
  // oneProduct: the variants a page holds when one product is asked for by id.
  productsSearch: { maxFirst: 20, defaultFirst: 10, variants: 3, oneProduct: 50 },
  inventoryLevelsGet: { first: 3, levels: 10 },
  productGet: { tags: 100, images: 4, variants: 25 },
  collectionsSearch: { maxFirst: 25, defaultFirst: 10 },
  collectionGet: { products: 50 },
  discountsSearch: { maxFirst: 20, defaultFirst: 10 },
  // One more of each list is asked for, to tell "more" from "exactly full".
  orderTracking: { first: 2, shipments: 10, tracking: 3 },
  // Shipments read per order to find the first one that went out.
  fulfillments: 10,
  // The server-only figure reads: sums only, so no string and no nested list reaches a result. `first`
  // is the page size; refunds is the most refunds read per order (one more is asked for, to tell "more" from "exactly
  // full"). Each page's calculated cost stays under Shopify's single-query limit of 1,000 (figures.test.ts).
  figures: { salesFirst: 250, refundsFirst: 25, waitingFirst: 250, refunds: 10 },
  // The server-only stock reads, under the same cost limit. lines and levels: read of each order and variant on a page;
  // orderLines and allLevels: when one is read alone (an order with more lines, a variant at more locations). fewer: a
  // page of at most `variants` reads more locations of each, so a store with many needs no read for every variant.
  stock: { ordersFirst: 40, lines: 10, orderLines: 250, variants: 30, levels: 10, fewer: [{ variants: 10, levels: 40 }, { variants: 3, levels: 140 }], allLevels: 250 },
} as const

/** String caps, in bytes of the string's JSON encoding (escapes and multibyte characters counted), cut at a code point. */
export const CAPS = {
  orderName: 40,
  returnName: 40,
  title: 120,
  variantTitle: 40,
  // A product's own words as an edit needs them: whole, so what is read can be sent back as the old value.
  fullTitle: 800,
  seoDescription: 1600,
  description: 7000,
  tag: 400,
  tags: 2400,
  // An order's tags are short labels: room for 40 four-byte characters each.
  orderTag: 160,
  orderTags: 2000,
  imageUrl: 300,
  imageAlt: 120,
  handle: 120,
  refundNoteSearch: 120,
  refundNoteGet: 200,
  reason: 60,
  location: 60,
  sku: 64,
  vendor: 60,
  discountCode: 120,
  carrier: 60,
  trackingNumber: 64,
} as const

/** The recorder's nested limits and page sizes (smaller than the tools' where the fixture is small; see record docs). */
export const RECORDER = {
  pages: { orders: 20, refunds: 18, returns: 10, products: 17 },
  lines: 5,
  refunds: 3,
  refundLines: 5,
  returns: 3,
  returnLines: 5,
  fulfillments: 3,
  tracking: 3,
  variants: 3,
  levels: 2,
  maxCost: 900,
} as const

export const QUANTITY_NAMES = ['available', 'on_hand', 'committed', 'incoming'] as const

/** The one quantity the stock read asks each level for (`available` is the variant's own sellable quantity). */
export const STOCK_INCOMING = ['incoming'] as const

const MONEY = '{ shopMoney { amount currencyCode } }'
const L = LIMITS
const R = RECORDER
const fulfillments = (first: number) => `fulfillments(first: ${first}) { createdAt status }`
const QUANTITIES = `quantities(names: [${QUANTITY_NAMES.map(n => `"${n}"`).join(', ')}]) { name quantity }`
const RETURN_LINE = '... on ReturnLineItem { quantity unprocessedQuantity returnReasonDefinition { name } fulfillmentLineItem { lineItem { sku } } }'

export const ORDERS_SEARCH = `query OrdersSearch($first: Int!, $after: String, $query: String) {
  orders(first: $first, after: $after, query: $query, sortKey: PROCESSED_AT, reverse: true) {
    nodes {
      id name processedAt cancelledAt test
      displayFinancialStatus displayFulfillmentStatus returnStatus
      currentTotalPriceSet ${MONEY}
      totalOutstandingSet ${MONEY}
      totalRefundedSet ${MONEY}
      currentSubtotalLineItemsQuantity
      lineItems(first: ${L.ordersSearch.lines}) { nodes { sku currentQuantity } pageInfo { hasNextPage } }
      ${fulfillments(L.fulfillments)}
    }
    pageInfo { hasNextPage endCursor }
  }
}`

export const ORDER_GET = `query OrderGet($query: String!) {
  orders(first: ${L.orderGet.first}, query: $query) {
    nodes {
      id name processedAt cancelledAt test
      displayFinancialStatus displayFulfillmentStatus returnStatus
      currentTotalPriceSet ${MONEY}
      totalOutstandingSet ${MONEY}
      totalRefundedSet ${MONEY}
      tags
      lineItems(first: ${L.orderGet.lines}) {
        nodes { id sku title currentQuantity unfulfilledQuantity originalUnitPriceSet ${MONEY} discountedUnitPriceAfterAllDiscountsSet ${MONEY} }
        pageInfo { hasNextPage }
      }
      ${fulfillments(L.fulfillments)}
      refunds(first: ${L.orderGet.refunds + 1}) {
        createdAt note
        totalRefundedSet ${MONEY}
        refundLineItems(first: ${L.orderGet.refundLines}) { nodes { quantity restockType lineItem { sku } } pageInfo { hasNextPage } }
      }
      returns(first: ${L.orderGet.returns}) {
        nodes {
          name status createdAt
          returnLineItems(first: ${L.orderGet.returnLines}) { nodes { ${RETURN_LINE} } pageInfo { hasNextPage } }
        }
        pageInfo { hasNextPage }
      }
    }
  }
}`

// Its own read, not more of ORDER_GET: that answer's worst case is already near the size budget (docs read 2026-12-31:
// Fulfillment, FulfillmentTrackingInfo, both under `read_orders`). A shipment's origin address and events are never
// asked for, nor its tracking link: a carrier or tracking app can put the customer's postcode or email in it.
export const ORDER_TRACKING_GET = `query OrderTrackingGet($query: String!) {
  orders(first: ${L.orderTracking.first}, query: $query) {
    nodes {
      id name cancelledAt displayFulfillmentStatus
      fulfillments(first: ${L.orderTracking.shipments + 1}) {
        createdAt status displayStatus estimatedDeliveryAt
        trackingInfo(first: ${L.orderTracking.tracking + 1}) { company number }
      }
    }
  }
}`

export const REFUNDS_SEARCH = `query RefundsSearch($first: Int!, $after: String, $query: String!) {
  orders(first: $first, after: $after, query: $query, sortKey: UPDATED_AT, reverse: true) {
    nodes {
      id name test
      refunds(first: ${L.refundsSearch.scan + 1}) {
        createdAt note
        totalRefundedSet ${MONEY}
        refundLineItems(first: ${L.refundsSearch.refundLines}) { nodes { quantity restockType lineItem { sku } } pageInfo { hasNextPage } }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`

export const RETURNS_SEARCH = `query ReturnsSearch($first: Int!, $after: String, $query: String!) {
  orders(first: $first, after: $after, query: $query, sortKey: UPDATED_AT, reverse: true) {
    nodes {
      id name test
      returns(first: ${L.returnsSearch.returns}) {
        nodes {
          name status createdAt
          returnLineItems(first: ${L.returnsSearch.returnLines}) { nodes { ${RETURN_LINE} } pageInfo { hasNextPage } }
        }
        pageInfo { hasNextPage }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`

// Server-only figure reads. Sums only, so no id, name, sku or note is selected: a day's total needs
// each order's instants and money, never which order it was. totalPriceSet (not currentTotalPriceSet) is the order's
// price before returns, so a later refund doesn't move the day it was sold on. Every scan is in a fixed order (processed
// date oldest first; the refunds scan by id, as Shopify's pagination docs advise for a complete scan), so an order that
// changes mid-scan can't jump past the cursor and go unread.
export const FIGURES_SALES_PAGE = `query FiguresSalesPage($first: Int!, $after: String, $query: String) {
  orders(first: $first, after: $after, query: $query, sortKey: PROCESSED_AT) {
    nodes { processedAt cancelledAt test totalPriceSet ${MONEY} }
    pageInfo { hasNextPage endCursor }
  }
}`

export const FIGURES_REFUNDS_PAGE = `query FiguresRefundsPage($first: Int!, $after: String, $query: String!) {
  orders(first: $first, after: $after, query: $query, sortKey: ID) {
    nodes {
      processedAt cancelledAt test
      refunds(first: ${L.figures.refunds + 1}) { createdAt totalRefundedSet ${MONEY} }
    }
    pageInfo { hasNextPage endCursor }
  }
}`

export const FIGURES_WAITING_PAGE = `query FiguresWaitingPage($first: Int!, $after: String, $query: String!) {
  orders(first: $first, after: $after, query: $query, sortKey: PROCESSED_AT) {
    nodes { processedAt cancelledAt test }
    pageInfo { hasNextPage endCursor }
  }
}`

// Server-only stock reads (docs read 2026-12-23: LineItem, ProductVariant, InventoryItem, `nodes`, rate limits). Units ordered per variant,
// orders oldest first as the sales figures; and stock by variant id. A line's `quantity` counts what was ordered,
// returned units too, so only a cancellation changes a closed day.
export const STOCK_SALES_PAGE = `query StockSalesPage($first: Int!, $after: String, $query: String!, $lines: Int!, $linesAfter: String) {
  orders(first: $first, after: $after, query: $query, sortKey: PROCESSED_AT) {
    nodes {
      id processedAt cancelledAt test
      lineItems(first: $lines, after: $linesAfter) { nodes { quantity variant { id } } pageInfo { hasNextPage endCursor } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`

export const STOCK_LEVELS_PAGE = `query StockLevelsPage($ids: [ID!]!, $levels: Int!) {
  shop { name currencyCode }
  nodes(ids: $ids) {
    ... on ProductVariant {
      id sku title createdAt inventoryQuantity inventoryPolicy
      product { title vendor status }
      inventoryItem {
        tracked unitCost { amount currencyCode }
        inventoryLevels(first: $levels) { nodes { quantities(names: ["incoming"]) { name quantity } } pageInfo { hasNextPage } }
      }
    }
  }
}`

export const PRODUCTS_SEARCH = `query ProductsSearch($first: Int!, $after: String, $query: String, $sortKey: ProductSortKeys!, $variants: Int!, $variantsAfter: String) {
  shop { currencyCode }
  products(first: $first, after: $after, query: $query, sortKey: $sortKey) {
    nodes {
      id title status totalInventory tracksInventory
      variants(first: $variants, after: $variantsAfter) {
        nodes { id sku title price inventoryQuantity inventoryPolicy inventoryItem { tracked } }
        pageInfo { hasNextPage endCursor }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`

// One product's text, pictures and prices (docs read 2026-12-31: Product, SEO, Media, ProductVariant `compareAtPrice`).
export const PRODUCT_GET = `query ProductGet($query: String!, $variantsAfter: String) {
  shop { currencyCode }
  products(first: 1, query: $query) {
    nodes {
      id title status descriptionHtml tags
      seo { title description }
      media(first: ${L.productGet.images}) { nodes { alt preview { image { url } } } pageInfo { hasNextPage } }
      variants(first: ${L.productGet.variants}, after: $variantsAfter) {
        nodes { id sku title price compareAtPrice }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`

// What fills a collection, as collection-sources.ts reads it.
export const sourcesAsking = (first: string) => `sources {
        id
        ... on CollectionConditionsSource {
          shareable targetType
          inclusion { conditions { id } }
          exclusion { conditions { id } selections(first: ${first}) { nodes { product { id } } } }
        }
      }`

// Docs read 2026-12-31: queries collections (free text, `id`), Collection.
export const COLLECTIONS_SEARCH = `query CollectionsSearch($first: Int!, $after: String, $query: String) {
  collections(first: $first, after: $after, query: $query, sortKey: TITLE) {
    nodes { id title handle productsCount { count } ${sourcesAsking('1')} }
    pageInfo { hasNextPage endCursor }
  }
}`

export const COLLECTION_GET = `query CollectionGet($query: String!, $after: String) {
  collections(first: 1, query: $query) {
    nodes {
      id title handle productsCount { count } ${sourcesAsking('1')}
      products(first: ${L.collectionGet.products}, after: $after) { nodes { id title status } pageInfo { hasNextPage endCursor } }
    }
  }
}`

// Discount codes only (`method:code`), newest first. A discount is one of four types and each answers these fields under
// its own name. Who may use it (`context`) and its name (`title`) are never selected: either can name a customer. Docs read 2026-12-31:
// discountNodes, DiscountCodeBasic, DiscountCodeBxgy, DiscountCodeFreeShipping, DiscountCodeApp.
const DISCOUNT = 'status startsAt endsAt usageLimit appliesOncePerCustomer asyncUsageCount codesCount { count } codes(first: 1) { nodes { code } }'
const ANY_DISCOUNT = `__typename
        ... on DiscountCodeBasic { ${DISCOUNT} customerGets { value { ... on DiscountPercentage { percentage } ... on DiscountAmount { amount { amount currencyCode } } } } }
        ... on DiscountCodeBxgy { ${DISCOUNT} }
        ... on DiscountCodeFreeShipping { ${DISCOUNT} }
        ... on DiscountCodeApp { ${DISCOUNT} }`
export const DISCOUNTS_SEARCH = `query DiscountsSearch($first: Int!, $after: String, $query: String!) {
  discountNodes(first: $first, after: $after, query: $query, sortKey: CREATED_AT, reverse: true) {
    nodes {
      discount {
        ${ANY_DISCOUNT}
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`
// One code by its own lookup: the list's `code:` filter leaves out a discount with many codes. Any case; null when there is none.
// https://shopify.dev/docs/api/admin-graphql/latest/queries/codeDiscountNodeByCode (read 2026-12-31).
export const DISCOUNT_BY_CODE = `query DiscountByCode($code: String!) {
  codeDiscountNodeByCode(code: $code) {
    codeDiscount {
        ${ANY_DISCOUNT}
    }
  }
}`

export const INVENTORY_LEVELS_GET = `query InventoryLevelsGet($query: String!) {
  productVariants(first: ${L.inventoryLevelsGet.first}, query: $query) {
    nodes {
      id sku title inventoryPolicy product { id title status }
      inventoryItem {
        id tracked
        inventoryLevels(first: ${L.inventoryLevelsGet.levels}) { nodes { location { id name } ${QUANTITIES} } pageInfo { hasNextPage } }
      }
    }
    pageInfo { hasNextPage }
  }
}`

// The recorder's documents: the union of the tools' fields (plus updatedAt, which refunds_search filters on), so one
// recorded node serves every tool operation. Sorted by ID for a stable scan.
export const RECORD_SCOPES = `query RecordScopes {
  currentAppInstallation { accessScopes { handle } }
  shop { currencyCode }
}`

export const RECORD_ORDERS = `query RecordOrders($first: Int!, $after: String) {
  orders(first: $first, after: $after, sortKey: ID) {
    nodes {
      id name processedAt updatedAt cancelledAt
      displayFinancialStatus displayFulfillmentStatus returnStatus
      currentTotalPriceSet ${MONEY}
      totalRefundedSet ${MONEY}
      currentSubtotalLineItemsQuantity
      lineItems(first: ${R.lines}) {
        nodes { id sku title currentQuantity unfulfilledQuantity originalUnitPriceSet ${MONEY} }
        pageInfo { hasNextPage }
      }
      fulfillments(first: ${R.fulfillments}) { createdAt status displayStatus estimatedDeliveryAt trackingInfo(first: ${R.tracking}) { company number } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`

export const RECORD_REFUNDS = `query RecordRefunds($first: Int!, $after: String, $query: String!) {
  orders(first: $first, after: $after, query: $query, sortKey: ID) {
    nodes {
      id
      refunds(first: ${R.refunds}) {
        createdAt note
        totalRefundedSet ${MONEY}
        refundLineItems(first: ${R.refundLines}) { nodes { quantity restockType lineItem { sku } } pageInfo { hasNextPage } }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`

export const RECORD_RETURNS = `query RecordReturns($first: Int!, $after: String, $query: String!) {
  orders(first: $first, after: $after, query: $query, sortKey: ID) {
    nodes {
      id
      returns(first: ${R.returns}) {
        nodes {
          name status createdAt
          returnLineItems(first: ${R.returnLines}) { nodes { ${RETURN_LINE} } pageInfo { hasNextPage } }
        }
        pageInfo { hasNextPage }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`

export const RECORD_PRODUCTS = `query RecordProducts($first: Int!, $after: String) {
  products(first: $first, after: $after, sortKey: ID) {
    nodes {
      id title status totalInventory tracksInventory
      variants(first: ${R.variants}) {
        nodes {
          id sku title price inventoryQuantity inventoryPolicy
          inventoryItem {
            id tracked
            inventoryLevels(first: ${R.levels}) { nodes { location { id name } ${QUANTITIES} } pageInfo { hasNextPage } }
          }
        }
        pageInfo { hasNextPage }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`

export const TOOL_OPERATIONS = {
  OrdersSearch: ORDERS_SEARCH,
  OrderGet: ORDER_GET,
  OrderTrackingGet: ORDER_TRACKING_GET,
  RefundsSearch: REFUNDS_SEARCH,
  ReturnsSearch: RETURNS_SEARCH,
  ProductsSearch: PRODUCTS_SEARCH,
  InventoryLevelsGet: INVENTORY_LEVELS_GET,
  ProductGet: PRODUCT_GET,
  CollectionsSearch: COLLECTIONS_SEARCH,
  CollectionGet: COLLECTION_GET,
  DiscountsSearch: DISCOUNTS_SEARCH,
  DiscountByCode: DISCOUNT_BY_CODE,
  FiguresSalesPage: FIGURES_SALES_PAGE,
  FiguresRefundsPage: FIGURES_REFUNDS_PAGE,
  FiguresWaitingPage: FIGURES_WAITING_PAGE,
  StockSalesPage: STOCK_SALES_PAGE,
  StockLevelsPage: STOCK_LEVELS_PAGE,
} as const

export const RECORDER_OPERATIONS = {
  RecordScopes: RECORD_SCOPES,
  RecordOrders: RECORD_ORDERS,
  RecordRefunds: RECORD_REFUNDS,
  RecordReturns: RECORD_RETURNS,
  RecordProducts: RECORD_PRODUCTS,
} as const

/** A stock card's names (card-stock.ts). The hub's own read, never a tool's, so it's in no tool or recorder list. */
export const CARD_STOCK_QUERY = `query CardStock($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on InventoryItem { id sku variants(first: 1) { nodes { title product { title } } } }
    ... on Location { id name }
  }
}`

export const OPERATIONS: Readonly<Record<string, string>> = { ...TOOL_OPERATIONS, ...RECORDER_OPERATIONS }

/** FNV-1a 32-bit over UTF-16 code units, as 8 hex digits. Detects a changed document; not a security hash. */
export function documentHash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

export function currentDocumentHashes(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, text] of Object.entries(OPERATIONS)) out[name] = documentHash(text)
  return out
}

// The search-query clauses search.ts builds and the recorded upstream's query.ts parses back. Types only.
export type EqField = 'financial_status' | 'fulfillment_status' | 'return_status' | 'sku' | 'name' | 'status' | 'id' | 'method'
export type EqClause = { kind: 'eq'; field: EqField; value: string; negate?: true }
export type Clause =
  | EqClause
  | { kind: 'range'; field: 'processed_at' | 'updated_at'; op: '>=' | '<'; at: string }
  | { kind: 'below'; field: 'inventory_total'; value: number }
  | { kind: 'phrase'; value: string }
  | { kind: 'any'; of: EqClause[] }

/** Instants in a search query: always this shape, single-quoted. */
export const QUERY_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/
