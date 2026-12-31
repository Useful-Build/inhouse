// The ShopifyQL the analytics read sends, built here from closed lists: a dataset, its metrics, one dimension and a date
// range, each a fixed word of ours. Nobody's text is ever in the query (not the agent's, not a script's), so no clause can
// be added and no column asked that isn't listed below. The lists hold sums and groupings only: no column that names a
// person, an order, a session or a place smaller than a country (Shopify's schema has `customer_email`, `customer_name`,
// `order_name`, `shipping_city`, `session_id` and more, shopifyql.test.ts keeps them out by name).
// Docs read 2026-12-31:
// - https://shopify.dev/docs/api/shopifyql/latest/syntax (FROM, SHOW, GROUP BY, SINCE/UNTIL, DURING, ORDER BY, LIMIT)
// - https://shopify.dev/docs/api/shopifyql/latest/syntax/since-until-during (`DURING` takes a named range only; `SINCE`
//   and `UNTIL` are both inclusive, and `SINCE startOfDay(-30d) UNTIL endOfDay(-1d)` is the docs' own form for "from 30
//   days ago through yesterday")
// - https://shopify.dev/docs/api/shopifyql/latest/syntax/group-by (the year to date is `SINCE startOfYear(0y) UNTIL today`)
// - https://help.shopify.com/en/manual/reports-and-analytics/shopify-reports/report-types/shopifyql-editor/shopifyql-syntax
//   (`SINCE startOfMonth(0m)` is "the first day of the current month"; `UNTIL today` ends at the end of the current day;
//   a named range such as `this_month` is "the current calendar month", and `DURING` "defines the full reporting period")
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

/**
 * The date ranges, each as the ShopifyQL clause it becomes. `DURING` names Shopify's own range. A rolling one is exactly
 * its count of whole days, the last of them yesterday: both ends are inclusive, so a range that ran to today would hold
 * a day more than its name says, and a part of a day beside whole ones.
 * A "this" range runs from its first day through today, and is never `DURING this_month`: that is the whole calendar
 * month, so a series over it would hold a row for each day still to come, and those read as days nothing sold on.
 */
export const ANALYTICS_RANGES = {
  today: 'DURING today',
  yesterday: 'DURING yesterday',
  last_7_days: 'SINCE startOfDay(-7d) UNTIL endOfDay(-1d)',
  last_30_days: 'SINCE startOfDay(-30d) UNTIL endOfDay(-1d)',
  last_90_days: 'SINCE startOfDay(-90d) UNTIL endOfDay(-1d)',
  this_week: 'SINCE startOfWeek(0w) UNTIL today',
  this_month: 'SINCE startOfMonth(0m) UNTIL today',
  last_month: 'DURING last_month',
  this_quarter: 'SINCE startOfQuarter(0q) UNTIL today',
  last_quarter: 'DURING last_quarter',
  this_year: 'SINCE startOfYear(0y) UNTIL today',
  last_year: 'DURING last_year',
} as const
export type AnalyticsRange = keyof typeof ANALYTICS_RANGES
export const ANALYTICS_RANGE_KEYS = Object.keys(ANALYTICS_RANGES) as [AnalyticsRange, ...AnalyticsRange[]]

/** Every metric and every grouping of any dataset, for the input's JSON Schema (the dataset's own lists are checked on top). */
const ALL_METRICS = [...new Set(Object.values(ANALYTICS).flatMap(d => [...d.metrics]))] as [string, ...string[]]
const ALL_GROUPINGS = [...new Set([...TIME_UNITS, ...Object.values(ANALYTICS).flatMap(d => [...d.dimensions])])] as [string, ...string[]]

/** Whether a table is grouped by time: its rows are then a series, kept from the newest back. */
export const byTime = (spec: { by?: string | undefined }): boolean => spec.by !== undefined && (TIME_UNITS as readonly string[]).includes(spec.by)

/** The most rows a grouped table may be asked for: more by time (a quarter of days) than by anything else. */
const rowsMax = (spec: { by?: string | undefined }): number => (byTime(spec) ? L.timeRows : L.maxRows)

/**
 * What one analytics read asks. Strict, and checked against the dataset's own lists: a metric or a grouping of the
 * other dataset is refused, as is a repeated metric.
 */
export const AnalyticsSpecSchema = z
  .strictObject({
    dataset: z.enum(ANALYTICS_DATASETS).describe('sales: money and orders (report numbers can differ a little from sums over orders). sessions: visits and conversion.'),
    metrics: z.array(z.enum(ALL_METRICS)).min(1).max(L.metrics).describe(`1 to ${L.metrics} metrics of that dataset, each once.`),
    by: z.enum(ALL_GROUPINGS).optional().describe('What to group the rows by: day, week, month, or one grouping of that dataset. Left out: one row of totals.'),
    range: z.enum(ANALYTICS_RANGE_KEYS).describe("The period, in the store's own time zone. last_7_days, last_30_days and last_90_days are that many whole days ending yesterday: today is not in them. this_week, this_month, this_quarter and this_year run from their first day through today."),
    limit: z.number().int().min(1).max(L.timeRows).optional().describe(`Most rows when grouped. By day, week or month: 1 to ${L.timeRows} (default ${L.timeRows}). By anything else: 1 to ${L.maxRows} (default ${L.defaultRows}).`),
  })
  .refine(s => new Set(s.metrics).size === s.metrics.length && s.metrics.every(m => (ANALYTICS[s.dataset].metrics as readonly string[]).includes(m)), { path: ['metrics'] })
  .refine(s => s.by === undefined || byTime(s) || (ANALYTICS[s.dataset].dimensions as readonly string[]).includes(s.by), { path: ['by'] })
  .refine(s => s.limit === undefined || s.limit <= rowsMax(s), { path: ['limit'] })
export type AnalyticsSpec = z.infer<typeof AnalyticsSpecSchema>

/** The columns a spec's table has, in order: its grouping (when it has one), then its metrics. An answer with any other column is refused. */
export const analyticsColumns = (spec: AnalyticsSpec): string[] => [...(spec.by === undefined ? [] : [spec.by]), ...spec.metrics]

/** The most rows a spec's table may hold: one of totals, or the limit asked (by time the whole cap unless asked, so a series comes whole when it fits). */
export const analyticsRows = (spec: AnalyticsSpec): number => (spec.by === undefined ? 1 : spec.limit ?? (byTime(spec) ? L.timeRows : L.defaultRows))

/**
 * The ShopifyQL for a checked spec.
 * By time it is a `TIMESERIES`, never a `GROUP BY`: a series has a row for every period of the range, where a grouping
 * leaves out a day nothing sold on and so reads as a higher daily average than the store had
 * (https://shopify.dev/docs/api/shopifyql/latest/syntax/timeseries, read 2026-12-31). It is asked whole and oldest
 * first, the docs' own form: the range bounds its rows (`seriesRows`), and analytics-query.ts keeps the newest.
 * By anything else it is asked largest first by the first metric, for one row more than the table may hold, so the
 * answer can say rows were left out (analytics-query.ts `more`).
 */
export function buildShopifyQl(spec: AnalyticsSpec): string {
  const show = [`FROM ${spec.dataset}`, `SHOW ${spec.metrics.join(', ')}`]
  const range = ANALYTICS_RANGES[spec.range]
  if (spec.by === undefined) return [...show, range].join(' ')
  if (byTime(spec)) return [...show, `TIMESERIES ${spec.by}`, range, `ORDER BY ${spec.by} ASC`].join(' ')
  return [...show, `GROUP BY ${spec.by}`, range, `ORDER BY ${spec.metrics[0]} DESC`, `LIMIT ${analyticsRows(spec) + 1}`].join(' ')
}
