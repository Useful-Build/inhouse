// The ShopifyQL the hub builds. Ways it can fail: a column about a person, an order, a visit or a place smaller than a
// country gets into a list; a query holds a word that isn't one of the lists'; a clause nobody listed (WHERE, COMPARE
// TO, a second FROM) appears; a row cap is missing from a grouped query; a rolling range holds a day more than its name
// says; a table by time is a grouping, which leaves out a day with no data, where a series has a row for it; a cut
// table can't be told from a whole one.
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
const isTime = (by: string | undefined): boolean => (TIME_UNITS as readonly (string | undefined)[]).includes(by)
/** The most rows a table grouped that way may be asked for. */
const rowsCap = (by: string | undefined): number => (isTime(by) ? PROTECTED_LIMITS.analytics.timeRows : PROTECTED_LIMITS.analytics.maxRows)
const spec = fc.constantFrom(...ANALYTICS_DATASETS).chain(dataset =>
  fc.option(fc.constantFrom(...TIME_UNITS, ...ANALYTICS[dataset].dimensions), { nil: undefined }).chain(by =>
    fc.record({
      dataset: fc.constant(dataset),
      metrics: fc.uniqueArray(fc.constantFrom(...ANALYTICS[dataset].metrics), { minLength: 1, maxLength: PROTECTED_LIMITS.analytics.metrics }),
      by: fc.constant(by),
      range: fc.constantFrom(...ANALYTICS_RANGE_KEYS),
      limit: fc.option(fc.integer({ min: 1, max: rowsCap(by) }), { nil: undefined }),
    }),
  ),
)
const clean = (s: Record<string, unknown>): AnalyticsSpec => AnalyticsSpecSchema.parse(Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)))

describe('the lists', () => {
  it.each(ANALYTICS_DATASETS)('%s lists no column about a person, an order, a visit or a place smaller than a country', dataset => {
    expect(everyColumn(dataset).filter(c => PERSONAL_COLUMNS.includes(c))).toEqual([])
    expect(everyColumn(dataset).filter(c => PERSONAL_PART.test(c))).toEqual([])
  })

  it('every listed word is lower case letters and underscores, so none can carry a clause', () => {
    for (const d of ANALYTICS_DATASETS) for (const c of [d, ...everyColumn(d), ...TIME_UNITS]) expect(c).toMatch(/^[a-z][a-z_]{1,40}$/)
    for (const clause of Object.values(ANALYTICS_RANGES)) expect(clause).toMatch(/^(DURING [a-z_]+|SINCE startOfDay\(-\d{1,3}d\) UNTIL endOfDay\(-1d\)|SINCE startOf(Week\(0w\)|Month\(0m\)|Quarter\(0q\)|Year\(0y\)) UNTIL today)$/)
  })

  it('a period still running ends today: none is the whole calendar period, which has days still to come', () => {
    const { this_week, this_month, this_quarter, this_year } = ANALYTICS_RANGES
    expect({ this_week, this_month, this_quarter, this_year }).toEqual({
      this_week: 'SINCE startOfWeek(0w) UNTIL today',
      this_month: 'SINCE startOfMonth(0m) UNTIL today',
      this_quarter: 'SINCE startOfQuarter(0q) UNTIL today',
      this_year: 'SINCE startOfYear(0y) UNTIL today',
    })
    for (const clause of Object.values(ANALYTICS_RANGES)) expect(clause).not.toMatch(/^DURING this_/)
  })

  it('a rolling range holds exactly the whole days its name says, the last of them yesterday', () => {
    const rolling = ANALYTICS_RANGE_KEYS.filter(k => /^last_\d+_days$/.test(k))
    expect(rolling).toEqual(['last_7_days', 'last_30_days', 'last_90_days'])
    for (const key of rolling) {
      const named = Number(/^last_(\d+)_days$/.exec(key)![1])
      const [, from, to] = /^SINCE startOfDay\(-(\d+)d\) UNTIL endOfDay\(-(\d+)d\)$/.exec(ANALYTICS_RANGES[key])!
      // Both ends are inclusive in ShopifyQL: the days from `from` back to `to` back, each counted once.
      expect(Number(from) - Number(to) + 1, key).toBe(named)
      expect(Number(to), key).toBe(1)
    }
  })
})

describe('buildShopifyQl', () => {
  it('writes the docs\' own forms', () => {
    expect(buildShopifyQl(clean({ dataset: 'sales', metrics: ['total_sales'], by: 'month', range: 'last_quarter' }))).toBe('FROM sales SHOW total_sales TIMESERIES month DURING last_quarter ORDER BY month ASC')
    expect(buildShopifyQl(clean({ dataset: 'sessions', metrics: ['sessions', 'conversion_rate'], by: 'day', range: 'last_7_days', limit: 3 }))).toBe('FROM sessions SHOW sessions, conversion_rate TIMESERIES day SINCE startOfDay(-7d) UNTIL endOfDay(-1d) ORDER BY day ASC')
    expect(buildShopifyQl(clean({ dataset: 'sales', metrics: ['net_sales', 'orders'], by: 'product_title', range: 'last_30_days', limit: 5 }))).toBe('FROM sales SHOW net_sales, orders GROUP BY product_title SINCE startOfDay(-30d) UNTIL endOfDay(-1d) ORDER BY net_sales DESC LIMIT 6')
    expect(buildShopifyQl(clean({ dataset: 'sessions', metrics: ['sessions', 'conversion_rate'], range: 'yesterday' }))).toBe('FROM sessions SHOW sessions, conversion_rate DURING yesterday')
    expect(buildShopifyQl(clean({ dataset: 'sales', metrics: ['total_sales'], by: 'month', range: 'this_year' }))).toBe('FROM sales SHOW total_sales TIMESERIES month SINCE startOfYear(0y) UNTIL today ORDER BY month ASC')
  })

  test.prop([spec])('every query is the fixed clauses over listed words, and nothing else', raw => {
    const s = clean(raw)
    const q = buildShopifyQl(s)
    const m = /^FROM ([a-z_]+) SHOW ([a-z_]+(?:, [a-z_]+)*)(?: GROUP BY ([a-z_]+)| TIMESERIES ([a-z_]+))? (DURING [a-z_]+|SINCE startOfDay\(-\d+d\) UNTIL endOfDay\(-1d\)|SINCE startOf[A-Z][a-z]+\(0[a-z]\) UNTIL today)(?: ORDER BY ([a-z_]+) (ASC|DESC)(?: LIMIT (\d+))?)?$/.exec(q)
    expect(m, q).not.toBeNull()
    const [, dataset, shown, grouped, series, range, orderBy, direction, limit] = m!
    expect(dataset).toBe(s.dataset)
    expect(shown!.split(', ')).toEqual(s.metrics)
    expect(shown!.split(', ').every(c => (ANALYTICS[s.dataset].metrics as readonly string[]).includes(c))).toBe(true)
    expect(Object.values(ANALYTICS_RANGES)).toContain(range)
    if (isTime(s.by)) {
      // By time: a series, which has a row for a period with no data, never a grouping, which has none. Asked whole
      // and oldest first, with no cap of its own: its range bounds it, and the tool keeps the newest rows.
      expect([grouped, series, orderBy, direction, limit]).toEqual([undefined, s.by, s.by, 'ASC', undefined])
      expect(analyticsRows(s)).toBe(s.limit ?? PROTECTED_LIMITS.analytics.timeRows)
    } else if (s.by !== undefined) {
      // By anything else: largest first, and one row more than the table may hold: that row says rows were left out.
      expect([grouped, series, orderBy, direction, Number(limit)]).toEqual([s.by, undefined, s.metrics[0], 'DESC', analyticsRows(s) + 1])
      expect(analyticsRows(s)).toBe(s.limit ?? PROTECTED_LIMITS.analytics.defaultRows)
    } else {
      // A row of totals is neither grouped, ordered nor capped.
      expect([grouped, series, orderBy, limit]).toEqual([undefined, undefined, undefined, undefined])
      expect(analyticsRows(s)).toBe(1)
    }
    expect(analyticsRows(s)).toBeLessThanOrEqual(rowsCap(s.by))
    expect(q).not.toMatch(/WHERE|COMPARE|HAVING|WITH|VISUALIZE|;|'|"/)
    expect(analyticsColumns(s)).toEqual([...(s.by === undefined ? [] : [s.by]), ...s.metrics])
    expect(analyticsColumns(s).filter(c => PERSONAL_PART.test(c))).toEqual([])
  })

  it('a table may be asked for a quarter of days by time and 50 rows by anything else, never more', () => {
    const base = { dataset: 'sales', metrics: ['total_sales'], range: 'last_90_days' }
    expect(AnalyticsSpecSchema.safeParse({ ...base, by: 'day', limit: PROTECTED_LIMITS.analytics.timeRows }).success).toBe(true)
    expect(AnalyticsSpecSchema.safeParse({ ...base, by: 'day', limit: PROTECTED_LIMITS.analytics.timeRows + 1 }).success).toBe(false)
    expect(AnalyticsSpecSchema.safeParse({ ...base, by: 'product_title', limit: PROTECTED_LIMITS.analytics.maxRows }).success).toBe(true)
    expect(AnalyticsSpecSchema.safeParse({ ...base, by: 'product_title', limit: PROTECTED_LIMITS.analytics.maxRows + 1 }).success).toBe(false)
    // "Last 90 days by day" fits whole in the default.
    expect(analyticsRows(clean({ ...base, by: 'day' }))).toBeGreaterThanOrEqual(90)
  })

  test.prop([fc.anything()])('nothing but a listed spec parses', value => {
    const parsed = AnalyticsSpecSchema.safeParse(value)
    if (!parsed.success) return
    const s = parsed.data
    expect(ANALYTICS_DATASETS).toContain(s.dataset)
    expect(s.metrics.every(m => (ANALYTICS[s.dataset].metrics as readonly string[]).includes(m))).toBe(true)
  })
})
