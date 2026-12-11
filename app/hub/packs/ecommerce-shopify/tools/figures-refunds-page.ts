import { z } from 'zod'
import type { ToolDef } from '../../../registry/registry'
import { FIGURES_REFUNDS_PAGE, LIMITS, type Clause } from '../documents'
import { DayTotals, localDate, rangeInstants, rangeVariables, zLocalDate, zZone } from '../figures'
import { buildQuery, rangeClause } from '../search'
import { instant, money, nextCursor, runQuery, within, zCursor, zMoneyBag, zPage } from '../shape'

const L = LIMITS.figures

const input = z.strictObject({
  tz: zZone.describe('The brand\'s IANA time zone, such as Europe/Berlin.'),
  from: zLocalDate.describe('First local date to count, YYYY-MM-DD.'),
  to: zLocalDate.describe('Local date to stop before, YYYY-MM-DD (at most 31 days after `from`).'),
  first: z.number().int().min(1).max(L.refundsFirst).optional().describe(`Refunded orders per page, 1 to ${L.refundsFirst} (default ${L.refundsFirst}).`),
  after: zCursor.optional().describe('nextCursor from the previous page, with the same tz, from and to.'),
})
type Input = z.infer<typeof input>

export const figuresRefundsPageParser = z.object({
  orders: z.object({
    nodes: z.array(
      z.object({
        processedAt: z.string(),
        cancelledAt: z.string().nullable(),
        test: z.boolean(),
        refunds: z.array(z.object({ createdAt: z.string().nullable(), totalRefundedSet: zMoneyBag })).max(L.refunds + 1),
      }),
    ),
    pageInfo: zPage,
  }),
})
type Data = z.infer<typeof figuresRefundsPageParser>

/**
 * Refunded or partially refunded orders updated since `from` began: a refund updates its order, so none in the range is
 * missed. The scan is in id order (documents.ts), so an order updated mid-scan can't jump past the cursor.
 */
export function clausesFor(i: Input): Clause[] {
  const { startMs } = rangeInstants(i)
  return [
    {
      kind: 'any',
      of: [
        { kind: 'eq', field: 'financial_status', value: 'refunded' },
        { kind: 'eq', field: 'financial_status', value: 'partially_refunded' },
      ],
    },
    // Floored to the minute (search.ts rangeClause); mapRefunds keeps the refunds inside the exact range.
    rangeClause('updated_at', '>=', new Date(startMs).toISOString()),
  ]
}

export function variablesFor(i: Input): Record<string, unknown> {
  const v: Record<string, unknown> = { first: i.first ?? L.refundsFirst, query: buildQuery(clausesFor(i)) }
  if (i.after !== undefined) v.after = i.after
  return v
}

/**
 * Each refund (of an order that is neither a test order nor cancelled, as sales skip them) adds its refunded amount to the local day it was created, when that
 * day is in the range. An order with more than L.refunds refunds shows only its first L.refunds: the ones left unread
 * were created no earlier than the order was processed, so `overCapFrom` (the earliest such order's processedAt) bounds
 * the days whose total may be short. A refund with no creation time can't be put on a day: counted in undatedRefunds.
 */
export function mapRefunds(d: Data, i: Input, first: number) {
  const { startMs, endMs } = rangeInstants(i)
  const totals = new DayTotals()
  let ordersOverRefundCap = 0
  let overCapFromMs: number | null = null
  let undatedRefunds = 0
  for (const o of within(d.orders.nodes, first)) {
    if (o.cancelledAt !== null) instant(o.cancelledAt) // malformed is upstream_unavailable
    if (o.test || o.cancelledAt !== null) continue
    const read = within(o.refunds, L.refunds + 1)
    if (read.length > L.refunds) {
      ordersOverRefundCap++
      const at = instant(o.processedAt).ms
      overCapFromMs = overCapFromMs === null ? at : Math.min(overCapFromMs, at)
    }
    for (const r of read.slice(0, L.refunds)) {
      if (r.createdAt === null) {
        undatedRefunds++
        continue
      }
      const at = instant(r.createdAt).ms
      if (at < startMs || at >= endMs) continue
      totals.add(localDate(at, i.tz), money(r.totalRefundedSet.shopMoney.amount, r.totalRefundedSet.shopMoney.currencyCode))
    }
  }
  return {
    days: totals.days().map(d => ({ date: d.date, minor: d.minor, refunds: d.count })),
    currency: totals.currency,
    mixedCurrency: totals.mixedCurrency,
    ordersOverRefundCap,
    overCapFrom: overCapFromMs === null ? null : instant(new Date(overCapFromMs).toISOString()),
    undatedRefunds,
    nextCursor: nextCursor(d.orders.pageInfo),
  }
}

export const figuresRefundsPage: ToolDef<Input> = {
  name: 'figures_refunds_page',
  description:
    'Server only. One page of the store\'s refunds by local day: refunds created from local date `from` up to (not including) `to` in time ' +
    `zone \`tz\` (at most 31 days), read from refunded or partially refunded orders updated since \`from\`, in id order, ${L.refundsFirst} ` +
    `orders a page, the first ${L.refunds} refunds of each. Skips cancelled and test orders. Returns sums only: per day the refunded amount in minor units and the ` +
    'refund count, the currency, mixedCurrency, nextCursor (pass it as `after` with the same filters), ordersOverRefundCap (orders with more ' +
    'refunds than were read) with overCapFrom (days from this instant on may be short), and undatedRefunds. Never returns an order or a customer.',
  mode: 'read',
  audience: 'server',
  input,
  run: (ctx, i) => {
    const built = rangeVariables(() => variablesFor(i))
    if (!built.ok) return Promise.resolve(built)
    const variables = built.value
    return runQuery(ctx, FIGURES_REFUNDS_PAGE, variables, figuresRefundsPageParser, d => mapRefunds(d, i, variables.first as number))
  },
}
