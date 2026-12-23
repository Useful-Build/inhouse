import { z } from 'zod'
import type { ToolDef } from '../../../registry/registry'
import { LIMITS, STOCK_SALES_PAGE, type Clause } from '../documents'
import { localDate, rangeInstants, rangeVariables, zLocalDate, zZone } from '../figures'
import { buildQuery, minuteBound, rangeClauses } from '../search'
import { fail, instant, nextCursor, runQuery, within, zCount, zCursor, zId, zPage } from '../shape'

const L = LIMITS.stock

const NUMERIC = /^[0-9]{1,20}$/
const ORDER_GID = /^gid:\/\/shopify\/Order\/[0-9]{1,20}$/
export const VARIANT_GID = /^gid:\/\/shopify\/ProductVariant\/[0-9]{1,20}$/
export const numberOf = (gid: string): string => gid.slice(gid.lastIndexOf('/') + 1)

const input = z.strictObject({
  tz: zZone.describe('The brand\'s IANA time zone, such as Europe/Berlin.'),
  from: zLocalDate.describe('First local date to count, YYYY-MM-DD.'),
  to: zLocalDate.describe('Local date to stop before, YYYY-MM-DD (at most 31 days after `from`).'),
  first: z.number().int().min(1).max(L.ordersFirst).optional().describe(`Orders per page, 1 to ${L.ordersFirst} (default ${L.ordersFirst}).`),
  order: z.string().regex(NUMERIC).optional().describe('One order from `longOrders`, read alone with all its lines, page by page.'),
  after: zCursor.optional().describe('nextCursor from the previous page, with the same tz, from, to and order.'),
}).refine(i => i.order === undefined || i.first === undefined, { message: 'order takes no first' })
type Input = z.infer<typeof input>

export const stockSalesPageParser = z.object({
  orders: z.object({
    nodes: z.array(z.object({
      id: zId.regex(ORDER_GID), processedAt: z.string(), cancelledAt: z.string().nullable(), test: z.boolean(),
      lineItems: z.object({ nodes: z.array(z.object({ quantity: zCount, variant: z.object({ id: zId.regex(VARIANT_GID) }).nullable() })), pageInfo: zPage }),
    })),
    pageInfo: zPage,
  }),
})
type Data = z.infer<typeof stockSalesPageParser>

export function clausesFor(i: Input): Clause[] {
  if (i.order !== undefined) return [{ kind: 'eq', field: 'id', value: i.order }]
  const { startMs, endMs } = rangeInstants(i)
  // Whole-minute bounds, never narrower than asked (search.ts rangeClause); mapStockSales keeps the exact range.
  return rangeClauses('processed_at', new Date(startMs).toISOString(), new Date(endMs).toISOString())
}

export function variablesFor(i: Input): Record<string, unknown> {
  rangeInstants(i) // an order's own read holds its range to the same rule
  const query = buildQuery(clausesFor(i))
  if (i.order !== undefined) return { first: 1, query, lines: L.orderLines, ...(i.after === undefined ? {} : { linesAfter: i.after }) }
  return { first: i.first ?? L.ordersFirst, query, lines: L.lines, ...(i.after === undefined ? {} : { after: i.after }) }
}

/**
 * Units ordered of each variant, on the local day its order was processed. Counts what was ordered (`quantity`), so a
 * later return never moves a closed day. Skips cancelled and test orders and lines with no variant (a custom item or a
 * deleted product). An order whose lines don't fit the page isn't counted here at all: it is named in `longOrders`, to
 * be read whole on its own, so no count is ever short.
 */
export function mapStockSales(d: Data, i: Input, first: number, lines: number) {
  const { startMs, endMs } = rangeInstants(i)
  const days = new Map<string, Map<string, number>>()
  const longOrders: string[] = []
  const orders = within(d.orders.nodes, first)
  if (i.order !== undefined && (orders.length !== 1 || numberOf(orders[0]!.id) !== i.order)) fail('order not found')
  for (const o of orders) {
    const at = instant(o.processedAt)
    if (at.ms < minuteBound('>=', startMs) || at.ms >= minuteBound('<', endMs)) fail('order outside the range')
    if (o.cancelledAt !== null) instant(o.cancelledAt) // malformed is upstream_unavailable
    if (at.ms < startMs || at.ms >= endMs) continue
    if (o.test || o.cancelledAt !== null) continue
    const nodes = within(o.lineItems.nodes, lines)
    if (i.order === undefined && o.lineItems.pageInfo.hasNextPage) {
      longOrders.push(numberOf(o.id))
      continue
    }
    const date = localDate(at.ms, i.tz)
    const units = days.get(date) ?? new Map<string, number>()
    days.set(date, units)
    for (const l of nodes) {
      if (l.variant === null || l.quantity === 0) continue
      const id = numberOf(l.variant.id)
      const sum = (units.get(id) ?? 0) + l.quantity
      if (!Number.isSafeInteger(sum)) fail('sum range')
      units.set(id, sum)
    }
  }
  return {
    days: [...days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, units]) => ({ date, units: [...units].map(([variant, n]) => ({ variant, n })) })),
    longOrders,
    nextCursor: nextCursor(i.order === undefined ? d.orders.pageInfo : orders[0]!.lineItems.pageInfo),
  }
}

export const stockSalesPage: ToolDef<Input> = {
  name: 'stock_sales_page',
  description:
    'Server only. One page of units ordered per product variant by local day: for orders processed from local date `from` up to (not ' +
    `including) \`to\` in time zone \`tz\` (at most 31 days), oldest first, ${L.ordersFirst} orders a page. Skips cancelled and test orders. ` +
    `An order with more than ${L.lines} lines isn't counted: its number is in longOrders, to read alone with \`order\`. Returns per day each ` +
    'variant\'s number and units, longOrders and nextCursor (pass it as `after` with the same filters). Never returns a customer.',
  mode: 'read',
  audience: 'server',
  input,
  run: (ctx, i) => {
    const built = rangeVariables(() => variablesFor(i))
    if (!built.ok) return Promise.resolve(built)
    const v = built.value
    return runQuery(ctx, STOCK_SALES_PAGE, v, stockSalesPageParser, d => mapStockSales(d, i, v.first as number, v.lines as number))
  },
}
