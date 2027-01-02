// The recorded upstream's answers to the hub's own protected reads (hub/packs/ecommerce-shopify/protected-documents.ts):
// a customer by email or by order, the payment disputes, and a ShopifyQL table. Each document is matched by its exact
// text, as the stock card's is, and refused without its scope, as Shopify refuses it. Every person, order and figure
// here is invented. Like server.ts: no npm package, no clock, no randomness.
import {
  ANALYTICS_QUERY,
  CUSTOMER_BY_EMAIL,
  CUSTOMER_BY_ORDER,
  CUSTOMERS_SCOPE,
  DISPUTES_SCOPE,
  DISPUTES_SEARCH,
  PROTECTED_LIMITS,
  REPORTS_SCOPE,
} from '../../../hub/packs/ecommerce-shopify/protected-documents.ts'

const usd = (amount: string) => ({ amount, currencyCode: 'USD' })
const order = (name: string, processedAt: string, total: string, paid = 'PAID', shipped = 'FULFILLED', test = false) => ({
  name,
  processedAt,
  cancelledAt: null,
  test,
  displayFinancialStatus: paid,
  displayFulfillmentStatus: shipped,
  currentTotalPriceSet: { shopMoney: usd(total) },
})

type SampleCustomer = {
  id: string
  displayName: string
  defaultEmailAddress: { emailAddress: string } | null
  numberOfOrders: string
  amountSpent: { amount: string; currencyCode: string }
  createdAt: string
  orders: ReturnType<typeof order>[]
}

/** Invented customers. The first is a repeat buyer with more orders than one answer holds; the second bought once; the third's latest order is a test. */
export const SAMPLE_CUSTOMERS: readonly SampleCustomer[] = [
  {
    id: 'gid://shopify/Customer/7001',
    displayName: 'Ada Example',
    defaultEmailAddress: { emailAddress: 'ada.example@example.com' },
    numberOfOrders: '7',
    amountSpent: usd('612.40'),
    createdAt: '2025-03-04T10:00:00Z',
    orders: [
      order('#9007', '2026-10-18T09:30:00Z', '84.00', 'PAID', 'UNFULFILLED'),
      order('#9006', '2026-09-02T14:05:00Z', '120.50'),
      order('#9005', '2026-07-21T08:15:00Z', '64.90'),
      order('#9004', '2026-05-30T17:45:00Z', '98.00', 'PARTIALLY_REFUNDED'),
      order('#9003', '2026-03-11T11:20:00Z', '75.00'),
      order('#9002', '2025-11-28T19:00:00Z', '110.00'),
      order('#9001', '2025-03-04T10:02:00Z', '60.00'),
    ],
  },
  {
    id: 'gid://shopify/Customer/7002',
    displayName: 'Ben Sample',
    defaultEmailAddress: { emailAddress: 'ben.sample@example.com' },
    numberOfOrders: '1',
    amountSpent: usd('42.00'),
    createdAt: '2026-10-01T12:00:00Z',
    orders: [order('#9010', '2026-10-01T12:01:00Z', '42.00')],
  },
  {
    id: 'gid://shopify/Customer/7003',
    displayName: 'Cleo Placeholder',
    defaultEmailAddress: { emailAddress: 'cleo.placeholder@example.com' },
    numberOfOrders: '2',
    amountSpent: usd('31.00'),
    createdAt: '2026-08-12T09:00:00Z',
    orders: [order('#9012', '2026-09-20T10:00:00Z', '1.00', 'PAID', 'UNFULFILLED', true), order('#9011', '2026-08-12T09:01:00Z', '30.00')],
  },
]

/** An order with no customer on it (a point-of-sale sale, say). */
export const SAMPLE_GUEST_ORDER = '#9020'

const customerNode = (c: SampleCustomer) => ({
  id: c.id,
  displayName: c.displayName,
  defaultEmailAddress: c.defaultEmailAddress,
  numberOfOrders: c.numberOfOrders,
  amountSpent: c.amountSpent,
  createdAt: c.createdAt,
  orders: { nodes: c.orders.slice(0, PROTECTED_LIMITS.customer.orders), pageInfo: { hasNextPage: c.orders.length > PROTECTED_LIMITS.customer.orders } },
})

/** Invented disputes, newest first: two still wait on the store, one is with the bank, one is closed. */
export const SAMPLE_DISPUTES = [
  {
    id: 'gid://shopify/ShopifyPaymentsDispute/5004',
    status: 'NEEDS_RESPONSE',
    type: 'CHARGEBACK',
    initiatedAt: '2026-10-20T08:00:00Z',
    evidenceDueBy: '2026-11-03T23:59:59Z',
    evidenceSentOn: null,
    finalizedOn: null,
    amount: usd('84.00'),
    reasonDetails: { reason: 'PRODUCT_NOT_RECEIVED', networkReasonCode: '13.1' },
    order: { name: '#9007' },
  },
  {
    id: 'gid://shopify/ShopifyPaymentsDispute/5003',
    status: 'NEEDS_RESPONSE',
    type: 'INQUIRY',
    initiatedAt: '2026-10-15T16:30:00Z',
    evidenceDueBy: '2026-10-29T23:59:59Z',
    evidenceSentOn: null,
    finalizedOn: null,
    amount: usd('120.50'),
    reasonDetails: { reason: 'FRAUDULENT', networkReasonCode: null },
    order: null,
  },
  {
    id: 'gid://shopify/ShopifyPaymentsDispute/5002',
    status: 'UNDER_REVIEW',
    type: 'CHARGEBACK',
    initiatedAt: '2026-09-28T10:10:00Z',
    evidenceDueBy: '2026-10-12T23:59:59Z',
    evidenceSentOn: '2026-10-05T09:00:00Z',
    finalizedOn: null,
    amount: usd('64.90'),
    reasonDetails: { reason: 'PRODUCT_UNACCEPTABLE', networkReasonCode: '13.3' },
    order: { name: '#9005' },
  },
  {
    id: 'gid://shopify/ShopifyPaymentsDispute/5001',
    status: 'WON',
    type: 'CHARGEBACK',
    initiatedAt: '2026-06-02T12:00:00Z',
    evidenceDueBy: '2026-06-16T23:59:59Z',
    evidenceSentOn: '2026-06-08T15:00:00Z',
    finalizedOn: '2026-07-01T00:00:00Z',
    amount: usd('98.00'),
    reasonDetails: { reason: 'CREDIT_NOT_PROCESSED', networkReasonCode: '13.6' },
    order: { name: '#9004' },
  },
] as const

// A quoted search value as hub/packs/ecommerce-shopify/search.ts writes it.
const quoted = (field: string, query: unknown): string | null => {
  if (typeof query !== 'string' || !query.startsWith(`${field}:"`) || !query.endsWith('"')) return null
  return query.slice(field.length + 2, -1).replace(/\\(["\\])/g, '$1')
}

const bare = (name: string) => (name.startsWith('#') ? name.slice(1) : name)

function customerByEmail(variables: Record<string, unknown>) {
  const email = quoted('email', variables.query)
  if (email === null) return null
  return { customers: { nodes: SAMPLE_CUSTOMERS.filter(c => c.defaultEmailAddress?.emailAddress.toLowerCase() === email.toLowerCase()).map(customerNode) } }
}

function customerByOrder(variables: Record<string, unknown>) {
  const name = quoted('name', variables.query)
  if (name === null) return null
  if (bare(name) === bare(SAMPLE_GUEST_ORDER)) return { orders: { nodes: [{ name: SAMPLE_GUEST_ORDER, customer: null }] } }
  const owner = SAMPLE_CUSTOMERS.find(c => c.orders.some(o => bare(o.name) === bare(name)))
  return { orders: { nodes: owner ? [{ name: owner.orders.find(o => bare(o.name) === bare(name))!.name, customer: customerNode(owner) }] : [] } }
}

function disputes(variables: Record<string, unknown>) {
  const first = variables.first
  if (typeof first !== 'number' || !Number.isInteger(first) || first < 1) return null
  const status = typeof variables.query === 'string' ? /^status:([a-z_]+)$/.exec(variables.query)?.[1] : undefined
  if (variables.query !== undefined && status === undefined) return null
  const all = SAMPLE_DISPUTES.filter(d => status === undefined || d.status.toLowerCase() === status)
  // A cursor is the position after the last case of the page before.
  const from = variables.after === undefined || variables.after === null ? 0 : Number(/^d(\d+)$/.exec(String(variables.after))?.[1] ?? NaN)
  if (!Number.isInteger(from)) return null
  const page = all.slice(from, from + first)
  const more = from + first < all.length
  return { disputes: { nodes: page, pageInfo: { hasNextPage: more, endCursor: page.length === 0 ? null : `d${from + page.length}` } } }
}

// The forms the hub builds (scope/shopifyql.ts): totals, a series by time asked oldest first, and a grouping asked
// largest first with a row cap. A grouping by time is read too, as Shopify reads one: the two differ on a day with no
// data, which only the series has a row for (shopify.dev/docs/api/shopifyql/latest/syntax/timeseries). A range is a
// named one, a rolling count of days, or a "this" period up to today; `DURING this_month` is read as well, as the
// whole calendar month it names.
const SHOPIFYQL =
  /^FROM (sales|sessions) SHOW ([a-z_]+(?:, [a-z_]+)*)(?: GROUP BY ([a-z_]+)| TIMESERIES (day|week|month))? (?:DURING ([a-z_]+)|SINCE startOfDay\(-(\d+)d\) UNTIL endOfDay\(-1d\)|SINCE startOf(?:Week\(0w\)|Month\(0m\)|Quarter\(0q\)|Year\(0y\)) UNTIL today)(?: ORDER BY [a-z_]+ (ASC|DESC)(?: LIMIT (\d+))?)?$/

const TIME: Record<string, string> = { day: 'DAY_TIMESTAMP', week: 'WEEK_TIMESTAMP', month: 'MONTH_TIMESTAMP' }
const GROUP_VALUES: Record<string, readonly string[]> = {
  day: ['2026-10-01', '2026-10-02', '2026-10-03'],
  week: ['2026-09-28', '2026-10-05', '2026-10-12'],
  month: ['2026-08-01', '2026-09-01', '2026-10-01'],
}
const NAMED = ['Sample A', 'Sample B', 'Sample C']
const RATE = /rate$/
const MONEY = /sales|discounts|taxes|shipping_charges|order_value/
/** The recorded store's own settings: another time zone than the brand's, so an answer that left it out would show. */
const SHOP = { currencyCode: 'USD', ianaTimezone: 'America/New_York' } as const
/** The recorded store's yesterday: a rolling range's days count back from it. */
const LAST_DAY = Date.UTC(2026, 9, 3)
const DAY_MS = 86_400_000
/** A day the recorded store sold nothing and nobody visited: no data, so only a series has a row for it. */
const QUIET_DAY = '2026-09-30'
/** The period after the recorded store's today. A series over a whole calendar period has its row too, as empty as a quiet day's. */
const TO_COME: Record<string, string> = { day: '2026-10-05', week: '2026-10-19', month: '2026-11-01' }
const WHOLE_PERIOD = /^this_(week|month|quarter|year)$/

/** The days of a rolling range, oldest first: one a day, the last of them the store's yesterday. */
const rollingDays = (count: number): string[] => Array.from({ length: count }, (_, i) => new Date(LAST_DAY - (count - 1 - i) * DAY_MS).toISOString().slice(0, 10))

/**
 * A table for any query of the forms above; the cells are a fixed function of the column and the row. By day over a
 * rolling range it has the range's days, otherwise three rows, oldest and smallest first until the query asks the other
 * way round, then cut at its limit. The quiet day has a row in a series alone: nothing sold is zero, and a rate of
 * nothing has no value. A series over a whole calendar period ends with the period still to come, empty the same way.
 */
function analytics(variables: Record<string, unknown>) {
  const m = typeof variables.query === 'string' ? SHOPIFYQL.exec(variables.query) : null
  if (!m) return { shop: SHOP, shopifyqlQuery: { tableData: null, parseErrors: ['the query is not one the recorded store reads'] } }
  const metrics = m[2]!.split(', ')
  const series = m[4] !== undefined
  const by = m[3] ?? m[4]
  const toCome = series && m[5] !== undefined && WHOLE_PERIOD.test(m[5]) ? [TO_COME[by!]!] : []
  const groups = by === undefined ? [null] : by === 'day' && m[6] !== undefined ? rollingDays(Math.min(Number(m[6]), 366)) : [...(GROUP_VALUES[by] ?? NAMED), ...toCome]
  const columns = [
    ...(by === undefined ? [] : [{ name: by, dataType: TIME[by] ?? 'STRING' }]),
    ...metrics.map(name => ({ name, dataType: RATE.test(name) ? 'PERCENT' : MONEY.test(name) ? 'MONEY' : 'INTEGER' })),
  ]
  const all = groups.flatMap((group, r) => {
    const quiet = group === QUIET_DAY || toCome.includes(group!)
    if (quiet && !series) return []
    const cell = (name: string, c: number) =>
      RATE.test(name) ? (quiet ? null : `0.${String(r + c + 1).padStart(3, '0')}`) : MONEY.test(name) ? (quiet ? '0.00' : `${(r + 1) * 1000 + c * 10}.50`) : quiet ? '0' : String((r + 1) * 100 + c)
    return [{ ...(by === undefined ? {} : { [by]: group! }), ...Object.fromEntries(metrics.map((name, c) => [name, cell(name, c)])) }]
  })
  const ordered = m[7] === 'DESC' ? all.reverse() : all
  return { shop: SHOP, shopifyqlQuery: { tableData: { columns, rows: m[8] === undefined ? ordered : ordered.slice(0, Number(m[8])) }, parseErrors: [] } }
}

const READS: readonly { document: string; scope: string; answer(variables: Record<string, unknown>): unknown }[] = [
  { document: CUSTOMER_BY_EMAIL, scope: CUSTOMERS_SCOPE, answer: customerByEmail },
  { document: CUSTOMER_BY_ORDER, scope: CUSTOMERS_SCOPE, answer: customerByOrder },
  { document: DISPUTES_SEARCH, scope: DISPUTES_SCOPE, answer: disputes },
  { document: ANALYTICS_QUERY, scope: REPORTS_SCOPE, answer: analytics },
]

export type ProtectedAnswer = { ok: true; data: unknown } | { ok: false; message: string }

/** The answer to one of the protected documents, or null when `text` is none of them. */
export function answerProtected(text: string, variables: Record<string, unknown>, granted: readonly string[]): ProtectedAnswer | null {
  const read = READS.find(r => r.document === text)
  if (!read) return null
  if (!granted.includes(read.scope)) return { ok: false, message: `Access denied. Required access: \`${read.scope}\` access scope.` }
  const data = read.answer(variables)
  return data === null ? { ok: false, message: 'the variables are not ones the recorded store reads' } : { ok: true, data }
}
