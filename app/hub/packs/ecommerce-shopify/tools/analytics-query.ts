import { z } from 'zod'
import { scopeMissing } from '../../../index/errors'
import type { ToolDef } from '../../../registry/registry'
import { permissionMissing, PROTECTED_CAPS, PROTECTED_LIMITS, REPORTS_SCOPE } from '../protected-documents'
import { ANALYTICS, AnalyticsSpecSchema, analyticsColumns, analyticsRows, byTime, type AnalyticsSpec } from '../scope/shopifyql'
import { cap, fail, runProtected, within, type Cut } from '../shape'

// The spec itself is the input: the same closed lists the SignIn checks again before it builds the query.
const input = AnalyticsSpecSchema

const zCell = z.union([z.string(), z.number(), z.null()])
const parser = z.object({
  shop: z.object({ currencyCode: z.string().regex(/^[A-Z]{3}$/), ianaTimezone: z.string().regex(/^[A-Za-z0-9_+/-]{1,64}$/) }),
  shopifyqlQuery: z.object({
    tableData: z.object({ columns: z.array(z.object({ name: z.string(), dataType: z.string() })), rows: z.array(z.record(z.string(), zCell)) }).nullable(),
    parseErrors: z.array(z.string()),
  }),
})
type Data = z.infer<typeof parser>

/**
 * The table, only when it is exactly the one asked for: its columns are the spec's, no more and no fewer, and each row
 * holds those cells alone. An answer with any other column is refused whole, never trimmed: the lists hold no column
 * about a person, and an answer that has one isn't the query the hub sent.
 * A table that holds more rows than asked is cut, and `more` says rows were left out, so it is never read as the whole
 * period. By time Shopify answers the whole series, oldest first, a row for every period of the range: the newest are
 * kept, so a cut loses its oldest rows. By anything else the table was asked for one row more than it may hold
 * (shopifyql.ts), and that row is dropped.
 */
function map(d: Data, spec: AnalyticsSpec) {
  const table = d.shopifyqlQuery.tableData
  if (d.shopifyqlQuery.parseErrors.length > 0 || table === null) fail('query refused')
  const asked = analyticsColumns(spec)
  const got = table.columns.map(c => c.name)
  if (got.length !== asked.length || new Set(got).size !== got.length || !got.every(n => asked.includes(n))) fail('columns')
  const cut: Cut = { truncated: false }
  const columns = asked.map(name => ({ name, type: cap(cut, table.columns.find(c => c.name === name)!.dataType, PROTECTED_CAPS.columnType) }))
  const most = analyticsRows(spec)
  const series = byTime(spec)
  const cellCap = series ? PROTECTED_CAPS.timeCell : PROTECTED_CAPS.cell
  // Every row sent is checked, the ones past the table's size too, before any is dropped.
  const sent = within(table.rows, series ? PROTECTED_LIMITS.analytics.seriesRows : spec.by === undefined ? most : most + 1).map(row => {
    if (Object.keys(row).length !== asked.length) fail('row')
    return asked.map(name => {
      if (!Object.hasOwn(row, name)) fail('row')
      const cell = row[name]!
      return typeof cell === 'string' ? cap(cut, cell, cellCap) : cell
    })
  })
  return { currency: d.shop.currencyCode, timeZone: d.shop.ianaTimezone, columns, rows: series ? sent.slice(-most) : sent.slice(0, most), more: sent.length > most, truncated: cut.truncated }
}

const list = (words: readonly string[]): string => words.join(', ')

export const analyticsQuery: ToolDef<AnalyticsSpec> = {
  name: 'analytics_query',
  description:
    'Store analytics as one table. ' +
    `sales metrics: ${list(ANALYTICS.sales.metrics)}; groupings: ${list(ANALYTICS.sales.dimensions)}. ` +
    `sessions metrics: ${list(ANALYTICS.sessions.metrics)}; groupings: ${list(ANALYTICS.sessions.dimensions)}. ` +
    'Columns and rows: by time every period, oldest first (empty: 0 or null); else largest first by first metric. ' +
    'more: true: rows left out (by time the oldest, else the smallest): raise limit if it can go higher, or group by week or month. truncated: true: a long text was cut. ' +
    "Ranges are in timeZone, the store's own (order and sales reads: the brand's). " +
    'Money: decimals in currency.',
  needsScope: {
    scope: REPORTS_SCOPE,
    description: `Store analytics as one table: sales, orders, visits and conversion over a period, in total or grouped by day, week, month, product, channel and more. Shopify asks for two things on Inhouse's Shopify app before it answers: ${REPORTS_SCOPE} and level 2 protected customer data access (name, email, address and phone). ${permissionMissing(REPORTS_SCOPE)}`,
  },
  mode: 'read',
  input,
  run: async (ctx, spec) => {
    const r = await runProtected(ctx, 'AnalyticsQuery', spec, parser, d => map(d, spec))
    // Shopify refuses this query without level 2 protected customer data too, which no scope list shows. The product's
    // words for this scope name both (server/egress/hub-error-words.ts); the plain rejection names neither.
    return !r.ok && r.error.code === 'upstream_rejected' && r.error.message.includes('ACCESS_DENIED') ? scopeMissing(REPORTS_SCOPE) : r
  },
}
