import { z } from 'zod'
import type { ToolDef } from '../../../registry/registry'
import { PROTECTED_CAPS, PROTECTED_LIMITS, REPORTS_SCOPE } from '../protected-documents'
import { ANALYTICS, AnalyticsSpecSchema, TIME_UNITS, analyticsColumns, analyticsRows, type AnalyticsSpec } from '../scope/shopifyql'
import { cap, fail, runProtected, within, type Cut } from '../shape'

const L = PROTECTED_LIMITS.analytics

// The spec itself is the input: the same closed lists the SignIn checks again before it builds the query.
const input = AnalyticsSpecSchema

const zCell = z.union([z.string(), z.number(), z.null()])
const parser = z.object({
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
 */
function map(d: Data, spec: AnalyticsSpec) {
  const table = d.shopifyqlQuery.tableData
  if (d.shopifyqlQuery.parseErrors.length > 0 || table === null) fail('query refused')
  const asked = analyticsColumns(spec)
  const got = table.columns.map(c => c.name)
  if (got.length !== asked.length || new Set(got).size !== got.length || !got.every(n => asked.includes(n))) fail('columns')
  const cut: Cut = { truncated: false }
  const columns = asked.map(name => ({ name, type: cap(cut, table.columns.find(c => c.name === name)!.dataType, PROTECTED_CAPS.columnType) }))
  const rows = within(table.rows, analyticsRows(spec)).map(row => {
    if (Object.keys(row).length !== asked.length) fail('row')
    return asked.map(name => {
      if (!Object.hasOwn(row, name)) fail('row')
      const cell = row[name]!
      return typeof cell === 'string' ? cap(cut, cell, PROTECTED_CAPS.cell) : cell
    })
  })
  return { columns, rows, truncated: cut.truncated }
}

const list = (words: readonly string[]): string => words.join(', ')

export const analyticsQuery: ToolDef<AnalyticsSpec> = {
  name: 'analytics_query',
  description:
    `Store analytics as one small table: a dataset, 1 to ${L.metrics} of its metrics, a range and optionally one grouping. ` +
    `sales metrics: ${list(ANALYTICS.sales.metrics)}; groupings: ${list(ANALYTICS.sales.dimensions)}. ` +
    `sessions metrics: ${list(ANALYTICS.sessions.metrics)}; groupings: ${list(ANALYTICS.sessions.dimensions)}. ` +
    `Both group by ${list(TIME_UNITS)}. Returns columns (name, type) and rows in column order: by time oldest first, else largest first by the first metric. ` +
    "Money is a decimal in the store's currency. Report numbers can differ a little from sums over orders. No table names a customer, an order or a visitor.",
  needsScope: REPORTS_SCOPE,
  mode: 'read',
  input,
  run: (ctx, spec) => runProtected(ctx, 'AnalyticsQuery', spec, parser, d => map(d, spec)),
}

export const analyticsQueryParser = parser
