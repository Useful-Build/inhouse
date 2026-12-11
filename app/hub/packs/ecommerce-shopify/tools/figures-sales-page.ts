import { z } from 'zod'
import type { ToolDef } from '../../../registry/registry'
import { FIGURES_SALES_PAGE, LIMITS, type Clause } from '../documents'
import { DayTotals, localDate, rangeInstants, rangeVariables, zLocalDate, zZone } from '../figures'
import { buildQuery, minuteBound, rangeClauses } from '../search'
import { fail, instant, money, nextCursor, runQuery, within, zCursor, zMoneyBag, zPage } from '../shape'

const L = LIMITS.figures

const input = z.strictObject({
  tz: zZone.describe('The brand\'s IANA time zone, such as Europe/Berlin.'),
  from: zLocalDate.describe('First local date to count, YYYY-MM-DD.'),
  to: zLocalDate.describe('Local date to stop before, YYYY-MM-DD (at most 31 days after `from`).'),
  first: z.number().int().min(1).max(L.salesFirst).optional().describe(`Orders per page, 1 to ${L.salesFirst} (default ${L.salesFirst}).`),
  after: zCursor.optional().describe('nextCursor from the previous page, with the same tz, from and to.'),
})
type Input = z.infer<typeof input>

export const figuresSalesPageParser = z.object({
  orders: z.object({
    nodes: z.array(z.object({ processedAt: z.string(), cancelledAt: z.string().nullable(), test: z.boolean(), totalPriceSet: zMoneyBag })),
    pageInfo: zPage,
  }),
})
type Data = z.infer<typeof figuresSalesPageParser>

export function clausesFor(i: Input): Clause[] {
  const { startMs, endMs } = rangeInstants(i)
  // Whole-minute bounds, never narrower than asked (search.ts rangeClause); mapSales keeps the exact range.
  return rangeClauses('processed_at', new Date(startMs).toISOString(), new Date(endMs).toISOString())
}

export function variablesFor(i: Input): Record<string, unknown> {
  const v: Record<string, unknown> = { first: i.first ?? L.salesFirst, query: buildQuery(clausesFor(i)) }
  if (i.after !== undefined) v.after = i.after
  return v
}

/**
 * Each order not cancelled and not a test order adds its total price before returns to the local day it was processed.
 * Shopify was sent the range widened to whole minutes (clausesFor): an order outside that is a wrong answer and fails;
 * one inside it but outside the exact range is skipped.
 */
export function mapSales(d: Data, i: Input, first: number) {
  const { startMs, endMs } = rangeInstants(i)
  const totals = new DayTotals()
  for (const o of within(d.orders.nodes, first)) {
    const at = instant(o.processedAt)
    if (at.ms < minuteBound('>=', startMs) || at.ms >= minuteBound('<', endMs)) fail('order outside the range')
    if (o.cancelledAt !== null) instant(o.cancelledAt) // malformed is upstream_unavailable
    if (at.ms < startMs || at.ms >= endMs) continue
    if (o.test || o.cancelledAt !== null) continue
    totals.add(localDate(at.ms, i.tz), money(o.totalPriceSet.shopMoney.amount, o.totalPriceSet.shopMoney.currencyCode))
  }
  return {
    days: totals.days().map(d => ({ date: d.date, minor: d.minor, orders: d.count })),
    currency: totals.currency,
    mixedCurrency: totals.mixedCurrency,
    nextCursor: nextCursor(d.orders.pageInfo),
  }
}

export const figuresSalesPage: ToolDef<Input> = {
  name: 'figures_sales_page',
  description:
    'Server only. One page of the store\'s sales by local day: for orders processed from local date `from` up to (not including) `to` ' +
    `in time zone \`tz\` (at most 31 days), oldest first, ${L.salesFirst} orders a page. Skips cancelled and test orders. Returns sums only: per day the ` +
    'total price before returns in minor units (shop currency) and the order count, the currency, mixedCurrency, and nextCursor (pass it ' +
    'as `after` with the same filters). Days with no order are absent. Never returns an order or a customer.',
  mode: 'read',
  audience: 'server',
  input,
  run: (ctx, i) => {
    const built = rangeVariables(() => variablesFor(i))
    if (!built.ok) return Promise.resolve(built)
    const variables = built.value
    return runQuery(ctx, FIGURES_SALES_PAGE, variables, figuresSalesPageParser, d => mapSales(d, i, variables.first as number))
  },
}
