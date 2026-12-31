// The ShopifyQL the analytics read sends, built here from closed lists: a dataset, its metrics, one dimension and a date
// range, each a fixed word of ours. Nobody's text is ever in the query (not the agent's, not a script's), so no clause can
// be added and no column asked that isn't listed below. The lists hold sums and groupings only: no column that names a
// person, an order, a session or a place smaller than a country (Shopify's schema has `customer_email`, `customer_name`,
// `order_name`, `shipping_city`, `session_id` and more, shopifyql.test.ts keeps them out by name).
// Docs read 2026-12-31:
// - https://shopify.dev/docs/api/shopifyql/latest/syntax (FROM, SHOW, GROUP BY, SINCE/UNTIL, DURING, ORDER BY, LIMIT)
// - https://shopify.dev/docs/api/shopifyql/latest/syntax/since-until-during (`DURING` takes a named range only;
//   `SINCE startOfDay(-30d) UNTIL today` is the docs' own form for a rolling window)
// - https://shopify.dev/docs/api/shopifyql/latest/schemas/sales_revenue/sales and .../sessions_and_behavior/sessions
import { z } from 'zod'
import { PROTECTED_LIMITS } from '../protected-documents'

const L = PROTECTED_LIMITS.analytics

/** The time units a table may be grouped by, in either dataset. */
export const TIME_UNITS = ['day', 'week', 'month'] as const

/** Each dataset's metrics and dimensions the read may ask for. A column not here is never asked and never answered. */
export const ANALYTICS = {
  sales: {
    metrics: [
      'total_sales', 'net_sales', 'gross_sales', 'orders', 'average_order_value', 'discounts', 'taxes', 'shipping_charges',
      'net_items_sold', 'customers', 'new_customers', 'returning_customers', 'returning_customer_rate',
    ],
    dimensions: ['sales_channel', 'product_title', 'product_type', 'product_vendor', 'shipping_country', 'new_or_returning_customer', 'referring_channel'],
  },
  sessions: {
    metrics: [
      'sessions', 'online_store_visitors', 'conversion_rate', 'added_to_cart_rate', 'reached_checkout_rate', 'bounce_rate',
      'pageviews', 'sessions_that_completed_checkout',
    ],
    dimensions: ['session_device_type', 'session_country', 'referrer_source', 'referring_channel', 'traffic_type'],
  },
} as const
export type AnalyticsDataset = keyof typeof ANALYTICS
export const ANALYTICS_DATASETS = Object.keys(ANALYTICS) as [AnalyticsDataset, ...AnalyticsDataset[]]

/** The date ranges, each as the ShopifyQL clause it becomes. `DURING` names Shopify's own range; the rolling ones count whole days back to today. */
export const ANALYTICS_RANGES = {
  today: 'DURING today',
  yesterday: 'DURING yesterday',
  last_7_days: 'SINCE startOfDay(-7d) UNTIL today',
  last_30_days: 'SINCE startOfDay(-30d) UNTIL today',
  last_90_days: 'SINCE startOfDay(-90d) UNTIL today',
  this_week: 'DURING this_week',
  this_month: 'DURING this_month',
  last_month: 'DURING last_month',
  this_quarter: 'DURING this_quarter',
  last_quarter: 'DURING last_quarter',
  this_year: 'DURING this_year',
  last_year: 'DURING last_year',
} as const
export type AnalyticsRange = keyof typeof ANALYTICS_RANGES
export const ANALYTICS_RANGE_KEYS = Object.keys(ANALYTICS_RANGES) as [AnalyticsRange, ...AnalyticsRange[]]

/** Every metric and every grouping of any dataset, for the input's JSON Schema (the dataset's own lists are checked on top). */
const ALL_METRICS = [...new Set(Object.values(ANALYTICS).flatMap(d => [...d.metrics]))] as [string, ...string[]]
const ALL_GROUPINGS = [...new Set([...TIME_UNITS, ...Object.values(ANALYTICS).flatMap(d => [...d.dimensions])])] as [string, ...string[]]

const isTimeUnit = (by: string): boolean => (TIME_UNITS as readonly string[]).includes(by)

/**
 * What one analytics read asks. Strict, and checked against the dataset's own lists: a metric or a grouping of the
 * other dataset is refused, as is a repeated metric.
 */
export const AnalyticsSpecSchema = z
  .strictObject({
    dataset: z.enum(ANALYTICS_DATASETS).describe('sales: money and orders. sessions: visits and conversion.'),
    metrics: z.array(z.enum(ALL_METRICS)).min(1).max(L.metrics).describe(`1 to ${L.metrics} metrics of that dataset, each once.`),
    by: z.enum(ALL_GROUPINGS).optional().describe('What to group the rows by: day, week, month, or one grouping of that dataset. Left out: one row of totals.'),
    range: z.enum(ANALYTICS_RANGE_KEYS).describe("The period, in the store's own time zone."),
    limit: z.number().int().min(1).max(L.maxRows).optional().describe(`Most rows when grouped, 1 to ${L.maxRows} (default ${L.defaultRows}).`),
  })
  .refine(s => new Set(s.metrics).size === s.metrics.length && s.metrics.every(m => (ANALYTICS[s.dataset].metrics as readonly string[]).includes(m)), { path: ['metrics'] })
  .refine(s => s.by === undefined || isTimeUnit(s.by) || (ANALYTICS[s.dataset].dimensions as readonly string[]).includes(s.by), { path: ['by'] })
export type AnalyticsSpec = z.infer<typeof AnalyticsSpecSchema>

/** The columns a spec's table has, in order: its grouping (when it has one), then its metrics. An answer with any other column is refused. */
export const analyticsColumns = (spec: AnalyticsSpec): string[] => [...(spec.by === undefined ? [] : [spec.by]), ...spec.metrics]

/** The most rows a spec's table may hold. */
export const analyticsRows = (spec: AnalyticsSpec): number => (spec.by === undefined ? 1 : spec.limit ?? L.defaultRows)

/**
 * The ShopifyQL for a checked spec. Grouped by time, rows run oldest first; grouped by anything else, largest first
 * by the first metric, so a cut table keeps the rows that matter.
 */
export function buildShopifyQl(spec: AnalyticsSpec): string {
  const parts = [`FROM ${spec.dataset}`, `SHOW ${spec.metrics.join(', ')}`]
  if (spec.by !== undefined) parts.push(`GROUP BY ${spec.by}`)
  parts.push(ANALYTICS_RANGES[spec.range])
  if (spec.by !== undefined) parts.push(isTimeUnit(spec.by) ? `ORDER BY ${spec.by}` : `ORDER BY ${spec.metrics[0]} DESC`, `LIMIT ${analyticsRows(spec)}`)
  return parts.join(' ')
}
