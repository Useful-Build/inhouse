import { z } from 'zod'
import type { ToolDef } from '../../../registry/registry'
import { PROTECTED_CAPS, REPORTS_SCOPE } from '../protected-documents'
import { ANALYTICS, AnalyticsSpecSchema, analyticsColumns, analyticsRows, byTime, type AnalyticsSpec } from '../scope/shopifyql'
import { cap, fail, runProtected, within, type Cut } from '../shape'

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
 * A grouped table was asked for one row more than it may hold (shopifyql.ts): that row is dropped and `more` says rows
 * were left out, so a cut table is never read as the whole period. By time the rows come newest first and are turned
 * round, so the table reads oldest first and a cut loses its oldest rows.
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
  const cellCap = byTime(spec) ? PROTECTED_CAPS.timeCell : PROTECTED_CAPS.cell
  // Every row sent is checked, the one past the table's size too, before any is dropped.
  const sent = within(table.rows, spec.by === undefined ? most : most + 1).map(row => {
    if (Object.keys(row).length !== asked.length) fail('row')
    return asked.map(name => {
      if (!Object.hasOwn(row, name)) fail('row')
      const cell = row[name]!
      return typeof cell === 'string' ? cap(cut, cell, cellCap) : cell
    })
  })
  const rows = sent.slice(0, most)
  return { columns, rows: byTime(spec) ? rows.reverse() : rows, more: sent.length > most, truncated: cut.truncated }
}

const list = (words: readonly string[]): string => words.join(', ')

export const analyticsQuery: ToolDef<AnalyticsSpec> = {
  name: 'analytics_query',
  description:
    'Store analytics as one table. ' +
    `sales metrics: ${list(ANALYTICS.sales.metrics)}; groupings: ${list(ANALYTICS.sales.dimensions)}. ` +
    `sessions metrics: ${list(ANALYTICS.sessions.metrics)}; groupings: ${list(ANALYTICS.sessions.dimensions)}. ` +
    'Returns columns and rows (cells in column order): by time oldest first, else largest first by the first metric. ' +
    'more: true: rows were left out (by time the oldest, else the smallest). Never treat that table as the whole period: raise limit or group by week or month. ' +
    "Money is a decimal in the store's currency. No table names a customer, an order or a visitor.",
  needsScope: REPORTS_SCOPE,
  mode: 'read',
  input,
  run: (ctx, spec) => runProtected(ctx, 'AnalyticsQuery', spec, parser, d => map(d, spec)),
}

export const analyticsQueryParser = parser
