// The ShopifyQL the hub builds. Ways it can fail: a column about a person, an order, a visit or a place smaller than a
// country gets into a list; a query holds a word that isn't one of the lists'; a clause nobody listed (WHERE, COMPARE
// TO, a second FROM) appears; a row cap is missing from a grouped query.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { PROTECTED_LIMITS } from '../protected-documents'
import { ANALYTICS, ANALYTICS_DATASETS, ANALYTICS_RANGE_KEYS, ANALYTICS_RANGES, AnalyticsSpecSchema, TIME_UNITS, analyticsColumns, analyticsRows, buildShopifyQl, type AnalyticsDataset, type AnalyticsSpec } from './shopifyql'

/**
 * Columns of Shopify's `sales` and `sessions` schemas that name a person, an order, a visit, a staff member or a place
 * smaller than a country (docs read 2026-12-31: shopify.dev/docs/api/shopifyql/latest/schemas). None may be listed.
 */
const PERSONAL_COLUMNS = [
  'customer_id', 'customer_email', 'customer_name', 'customer_first_name', 'customer_last_name', 'customer_phone', 'order_id', 'order_name',
  'billing_city', 'billing_postal_code', 'billing_region', 'shipping_city', 'shipping_postal_code', 'shipping_region', 'staff_id', 'staff_member_name',
  'session_id', 'session_city', 'session_region', 'session_latitude', 'session_longitude', 'visitor_id', 'user_id', 'ip_address',
]
/** A column name with any of these parts is about one person, order or place, whatever Shopify calls it next. */
const PERSONAL_PART = /(^|_)(id|ids|email|name|first|last|phone|city|region|postal|zip|address|street|latitude|longitude|ip|visitor|staff|user)(_|$)/

const everyColumn = (d: AnalyticsDataset): string[] => [...ANALYTICS[d].metrics, ...ANALYTICS[d].dimensions]
const spec = fc.constantFrom(...ANALYTICS_DATASETS).chain(dataset =>
  fc.record({
    dataset: fc.constant(dataset),
    metrics: fc.uniqueArray(fc.constantFrom(...ANALYTICS[dataset].metrics), { minLength: 1, maxLength: PROTECTED_LIMITS.analytics.metrics }),
    by: fc.option(fc.constantFrom(...TIME_UNITS, ...ANALYTICS[dataset].dimensions), { nil: undefined }),
    range: fc.constantFrom(...ANALYTICS_RANGE_KEYS),
    limit: fc.option(fc.integer({ min: 1, max: PROTECTED_LIMITS.analytics.maxRows }), { nil: undefined }),
  }),
)
const clean = (s: Record<string, unknown>): AnalyticsSpec => AnalyticsSpecSchema.parse(Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)))

describe('the lists', () => {
  it.each(ANALYTICS_DATASETS)('%s lists no column about a person, an order, a visit or a place smaller than a country', dataset => {
    expect(everyColumn(dataset).filter(c => PERSONAL_COLUMNS.includes(c))).toEqual([])
    expect(everyColumn(dataset).filter(c => PERSONAL_PART.test(c))).toEqual([])
  })

  it('every listed word is lower case letters and underscores, so none can carry a clause', () => {
    for (const d of ANALYTICS_DATASETS) for (const c of [d, ...everyColumn(d), ...TIME_UNITS]) expect(c).toMatch(/^[a-z][a-z_]{1,40}$/)
    for (const clause of Object.values(ANALYTICS_RANGES)) expect(clause).toMatch(/^(DURING [a-z_]+|SINCE startOfDay\(-\d{1,3}d\) UNTIL today)$/)
  })
})

describe('buildShopifyQl', () => {
  it('writes the docs\' own forms', () => {
    expect(buildShopifyQl(clean({ dataset: 'sales', metrics: ['total_sales'], by: 'month', range: 'last_quarter' }))).toBe('FROM sales SHOW total_sales GROUP BY month DURING last_quarter ORDER BY month LIMIT 30')
    expect(buildShopifyQl(clean({ dataset: 'sales', metrics: ['net_sales', 'orders'], by: 'product_title', range: 'last_30_days', limit: 5 }))).toBe('FROM sales SHOW net_sales, orders GROUP BY product_title SINCE startOfDay(-30d) UNTIL today ORDER BY net_sales DESC LIMIT 5')
    expect(buildShopifyQl(clean({ dataset: 'sessions', metrics: ['sessions', 'conversion_rate'], range: 'yesterday' }))).toBe('FROM sessions SHOW sessions, conversion_rate DURING yesterday')
  })

  test.prop([spec])('every query is the fixed clauses over listed words, and nothing else', raw => {
    const s = clean(raw)
    const q = buildShopifyQl(s)
    const m = /^FROM ([a-z_]+) SHOW ([a-z_]+(?:, [a-z_]+)*)(?: GROUP BY ([a-z_]+))? (DURING [a-z_]+|SINCE startOfDay\(-\d+d\) UNTIL today)(?: ORDER BY ([a-z_]+)( DESC)? LIMIT (\d+))?$/.exec(q)
    expect(m, q).not.toBeNull()
    const [, dataset, shown, by, range, orderBy, , limit] = m!
    expect(dataset).toBe(s.dataset)
    expect(shown!.split(', ')).toEqual(s.metrics)
    expect(shown!.split(', ').every(c => (ANALYTICS[s.dataset].metrics as readonly string[]).includes(c))).toBe(true)
    expect(by).toBe(s.by)
    expect(Object.values(ANALYTICS_RANGES)).toContain(range)
    // A grouped table is always ordered and capped; a row of totals is neither.
    expect(orderBy !== undefined).toBe(s.by !== undefined)
    if (s.by !== undefined) {
      expect([s.by, s.metrics[0]]).toContain(orderBy)
      expect(Number(limit)).toBe(analyticsRows(s))
      expect(Number(limit)).toBeLessThanOrEqual(PROTECTED_LIMITS.analytics.maxRows)
    } else expect(analyticsRows(s)).toBe(1)
    expect(q).not.toMatch(/WHERE|COMPARE|HAVING|WITH|VISUALIZE|TIMESERIES|;|'|"/)
    expect(analyticsColumns(s)).toEqual([...(s.by === undefined ? [] : [s.by]), ...s.metrics])
    expect(analyticsColumns(s).filter(c => PERSONAL_PART.test(c))).toEqual([])
  })

  test.prop([fc.anything()])('nothing but a listed spec parses', value => {
    const parsed = AnalyticsSpecSchema.safeParse(value)
    if (!parsed.success) return
    const s = parsed.data
    expect(ANALYTICS_DATASETS).toContain(s.dataset)
    expect(s.metrics.every(m => (ANALYTICS[s.dataset].metrics as readonly string[]).includes(m))).toBe(true)
  })
})
