// The Shopify connector's protected reads: documents the hub writes itself and sends only through the SignIn's
// `protectedRead` (scope/protected-reads.ts builds each from checked arguments). None is in documents.ts `OPERATIONS`,
// so the field allowlist a script's document must pass (scope/fields.ts) never learns their roots or fields: a script
// can't read a customer, a dispute or a ShopifyQL table, whatever a brand allows.
// Like documents.ts this file imports nothing at runtime: the recorded upstream (app/test/upstreams/shopify/) answers
// these documents by their exact text and may not pull in an npm package.
// Docs read 2026-12-31 (Admin GraphQL 2026-10):
// - https://shopify.dev/docs/api/admin-graphql/2026-10/objects/Customer (`displayName`, `defaultEmailAddress`,
//   `numberOfOrders` an UnsignedInt64 sent as a string, `amountSpent`, `orders`; `read_customers` and protected customer
//   data; `email` is deprecated for `defaultEmailAddress`), and the `customers` query's `email:"..."` filter
// - https://shopify.dev/docs/api/admin-graphql/2026-10/objects/ShopifyPaymentsDispute and .../queries/disputes
//   (`read_shopify_payments_disputes` and protected customer data; filters `status`, `initiated_at`, `id`)
// - https://shopify.dev/docs/api/admin-graphql/2026-10/queries/shopifyqlQuery (`read_reports` and level 2 protected
//   customer data; `tableData { columns rows }`, `parseErrors`)
// - https://shopify.dev/docs/apps/launch/protected-customer-data (a name and an email are level 2 fields)

/** Optional scopes: each opens its own read while the brand's app holds it (route.ts lists them; a grant passes without). */
export const CUSTOMERS_SCOPE = 'read_customers'
export const DISPUTES_SCOPE = 'read_shopify_payments_disputes'
export const REPORTS_SCOPE = 'read_reports'
export const PROTECTED_SCOPES = [CUSTOMERS_SCOPE, DISPUTES_SCOPE, REPORTS_SCOPE] as const

/**
 * What a read says, after what it is for, while the store hasn't given its permission: so the agent
 * tells the person which permission and who adds it rather than guessing why it has no answer, and tries again once they
 * say it's there (nothing else would notice).
 */
export const permissionMissing = (scope: string): string =>
  `The store hasn't given Inhouse the ${scope} permission yet, so this answers nothing until an Admin adds it to Inhouse's Shopify app: tell the person that. If the person says it has been added, call this once to check.`

/**
 * Nested limits, as documents.ts `LIMITS`. `found`: one more customer or order than the one wanted is asked for, to
 * tell "two match" from "one does".
 */
export const PROTECTED_LIMITS = {
  customer: { found: 2, orders: 5 },
  disputes: { maxFirst: 20, defaultFirst: 10 },
  // `timeRows`: a table grouped by day, week or month may hold a quarter of days, so "last 90 days by day" comes whole.
  // `seriesRows`: the most periods the longest listed range has (a leap year of days), which is the most rows Shopify
  // can answer a series with.
  analytics: { maxRows: 50, defaultRows: 30, timeRows: 92, seriesRows: 366, metrics: 4 },
} as const

/**
 * String caps, in bytes of the string's JSON encoding (shape.ts `cap`). `timeCell`: a cell of a table grouped by time (a
 * date or a number), short enough that its longer table stays within a result's budget.
 */
export const PROTECTED_CAPS = { customerName: 80, email: 254, reasonCode: 20, cell: 80, timeCell: 32, columnType: 40 } as const

const PL = PROTECTED_LIMITS
const MONEY = '{ shopMoney { amount currencyCode } }'

// The fewest fields the lookup answers with: who it is (a name and an email, both level 2), how much they bought, and
// their latest orders. No phone, no address, no note, no tags.
const CUSTOMER = `id displayName defaultEmailAddress { emailAddress } numberOfOrders amountSpent { amount currencyCode } createdAt
      orders(first: ${PL.customer.orders}, sortKey: PROCESSED_AT, reverse: true) {
        nodes { name processedAt cancelledAt test displayFinancialStatus displayFulfillmentStatus currentTotalPriceSet ${MONEY} }
        pageInfo { hasNextPage }
      }`

export const CUSTOMER_BY_EMAIL = `query CustomerByEmail($query: String!) {
  customers(first: ${PL.customer.found}, query: $query) {
    nodes {
      ${CUSTOMER}
    }
  }
}`

export const CUSTOMER_BY_ORDER = `query CustomerByOrder($query: String!) {
  orders(first: ${PL.customer.found}, query: $query) {
    nodes {
      name
      customer {
      ${CUSTOMER}
      }
    }
  }
}`

// A dispute's facts and its order's name. Nothing of the cardholder or the evidence.
export const DISPUTES_SEARCH = `query DisputesSearch($first: Int!, $after: String, $query: String) {
  disputes(first: $first, after: $after, query: $query) {
    nodes {
      id status type initiatedAt evidenceDueBy evidenceSentOn finalizedOn
      amount { amount currencyCode }
      reasonDetails { reason networkReasonCode }
      order { name }
    }
    pageInfo { hasNextPage endCursor }
  }
}`

// The ShopifyQL text is the hub's own (scope/shopifyql.ts builds it from closed lists): no caller's words are in it.
// The shop's currency and time zone are what its money and its periods are in (Shop: `currencyCode`, `ianaTimezone`, no
// scope of their own, docs read 2027-01-01).
export const ANALYTICS_QUERY = `query AnalyticsQuery($query: String!) {
  shop { currencyCode ianaTimezone }
  shopifyqlQuery(query: $query) {
    tableData { columns { name dataType } rows }
    parseErrors
  }
}`

/** The protected documents by operation name. Kept apart from documents.ts `OPERATIONS` on purpose (see the header). */
export const PROTECTED_OPERATIONS = {
  CustomerByEmail: CUSTOMER_BY_EMAIL,
  CustomerByOrder: CUSTOMER_BY_ORDER,
  DisputesSearch: DISPUTES_SEARCH,
  AnalyticsQuery: ANALYTICS_QUERY,
} as const
export type ProtectedOperation = keyof typeof PROTECTED_OPERATIONS

/** The operations whose answer names a customer: sent only for a call that may read customer details. */
export const CUSTOMER_OPERATIONS: readonly ProtectedOperation[] = ['CustomerByEmail', 'CustomerByOrder']

/**
 * Every leaf each protected document selects (fields.test.ts checks each document against its list, so a new field
 * fails until this changes in review). The customer operations are the only ones that name a field of fields.ts
 * `DENIED_FIELDS`, and only `displayName`.
 */
export const PROTECTED_FIELDS: Readonly<Record<ProtectedOperation, readonly string[]>> = {
  CustomerByEmail: [
    'customers.nodes.id', 'customers.nodes.displayName', 'customers.nodes.defaultEmailAddress.emailAddress',
    'customers.nodes.numberOfOrders', 'customers.nodes.amountSpent.amount', 'customers.nodes.amountSpent.currencyCode',
    'customers.nodes.createdAt', 'customers.nodes.orders.nodes.name', 'customers.nodes.orders.nodes.processedAt',
    'customers.nodes.orders.nodes.cancelledAt', 'customers.nodes.orders.nodes.test', 'customers.nodes.orders.nodes.displayFinancialStatus',
    'customers.nodes.orders.nodes.displayFulfillmentStatus',
    'customers.nodes.orders.nodes.currentTotalPriceSet.shopMoney.amount',
    'customers.nodes.orders.nodes.currentTotalPriceSet.shopMoney.currencyCode',
    'customers.nodes.orders.pageInfo.hasNextPage',
  ],
  CustomerByOrder: [
    'orders.nodes.name', 'orders.nodes.customer.id', 'orders.nodes.customer.displayName',
    'orders.nodes.customer.defaultEmailAddress.emailAddress', 'orders.nodes.customer.numberOfOrders',
    'orders.nodes.customer.amountSpent.amount', 'orders.nodes.customer.amountSpent.currencyCode',
    'orders.nodes.customer.createdAt', 'orders.nodes.customer.orders.nodes.name',
    'orders.nodes.customer.orders.nodes.processedAt', 'orders.nodes.customer.orders.nodes.cancelledAt', 'orders.nodes.customer.orders.nodes.test',
    'orders.nodes.customer.orders.nodes.displayFinancialStatus',
    'orders.nodes.customer.orders.nodes.displayFulfillmentStatus',
    'orders.nodes.customer.orders.nodes.currentTotalPriceSet.shopMoney.amount',
    'orders.nodes.customer.orders.nodes.currentTotalPriceSet.shopMoney.currencyCode',
    'orders.nodes.customer.orders.pageInfo.hasNextPage',
  ],
  DisputesSearch: [
    'disputes.nodes.id', 'disputes.nodes.status', 'disputes.nodes.type', 'disputes.nodes.initiatedAt',
    'disputes.nodes.evidenceDueBy', 'disputes.nodes.evidenceSentOn', 'disputes.nodes.finalizedOn',
    'disputes.nodes.amount.amount', 'disputes.nodes.amount.currencyCode', 'disputes.nodes.reasonDetails.reason',
    'disputes.nodes.reasonDetails.networkReasonCode', 'disputes.nodes.order.name', 'disputes.pageInfo.hasNextPage',
    'disputes.pageInfo.endCursor',
  ],
  AnalyticsQuery: [
    'shop.currencyCode', 'shop.ianaTimezone',
    'shopifyqlQuery.tableData.columns.name', 'shopifyqlQuery.tableData.columns.dataType', 'shopifyqlQuery.tableData.rows',
    'shopifyqlQuery.parseErrors',
  ],
}
