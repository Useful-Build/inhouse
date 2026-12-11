import { z } from 'zod'
import type { ToolDef } from '../../../registry/registry'
import { FIGURES_WAITING_PAGE, LIMITS, type Clause } from '../documents'
import { buildQuery } from '../search'
import type { Instant } from '../../../index/contract'
import { instant, nextCursor, runQuery, within, zCursor, zPage } from '../shape'

const L = LIMITS.figures

const input = z.strictObject({
  first: z.number().int().min(1).max(L.waitingFirst).optional().describe(`Orders per page, 1 to ${L.waitingFirst} (default ${L.waitingFirst}).`),
  after: zCursor.optional().describe('nextCursor from the previous page.'),
})
type Input = z.infer<typeof input>

export const figuresWaitingPageParser = z.object({
  orders: z.object({
    nodes: z.array(z.object({ processedAt: z.string(), cancelledAt: z.string().nullable(), test: z.boolean() })),
    pageInfo: zPage,
  }),
})
type Data = z.infer<typeof figuresWaitingPageParser>

/** Open (not archived), paid or partially refunded, and not yet shipped in full: unfulfilled, partially fulfilled or on hold. */
export function clausesFor(_i: Input): Clause[] {
  return [
    { kind: 'eq', field: 'status', value: 'open' },
    {
      kind: 'any',
      of: [
        { kind: 'eq', field: 'financial_status', value: 'paid' },
        { kind: 'eq', field: 'financial_status', value: 'partially_refunded' },
      ],
    },
    {
      kind: 'any',
      of: [
        { kind: 'eq', field: 'fulfillment_status', value: 'unfulfilled' },
        { kind: 'eq', field: 'fulfillment_status', value: 'partial' },
        { kind: 'eq', field: 'fulfillment_status', value: 'on_hold' },
      ],
    },
  ]
}

export function variablesFor(i: Input): Record<string, unknown> {
  const v: Record<string, unknown> = { first: i.first ?? L.waitingFirst, query: buildQuery(clausesFor(i)) }
  if (i.after !== undefined) v.after = i.after
  return v
}

/** The page's waiting orders (not cancelled, not test) and the oldest one's processed time. */
export function mapWaiting(d: Data, first: number) {
  let count = 0
  let oldest: Instant | null = null
  for (const o of within(d.orders.nodes, first)) {
    const at = instant(o.processedAt)
    if (o.cancelledAt !== null) instant(o.cancelledAt) // malformed is upstream_unavailable
    if (o.test || o.cancelledAt !== null) continue
    count++
    if (oldest === null || at.ms < oldest.ms) oldest = at
  }
  return { count, oldest, nextCursor: nextCursor(d.orders.pageInfo) }
}

export const figuresWaitingPage: ToolDef<Input> = {
  name: 'figures_waiting_page',
  description:
    'Server only. One page of the orders waiting to ship now: open (not archived), paid or partially refunded, not cancelled, not test, and unfulfilled, partially ' +
    `fulfilled or on hold, oldest first, ${L.waitingFirst} orders a page. Returns sums only: count on this page, oldest (the earliest processed time on ` +
    'this page, null when it holds none) and nextCursor (pass it as `after` for the next page). Never returns an order or a customer.',
  mode: 'read',
  audience: 'server',
  input,
  run: (ctx, i) => {
    const variables = variablesFor(i)
    return runQuery(ctx, FIGURES_WAITING_PAGE, variables, figuresWaitingPageParser, d => mapWaiting(d, variables.first as number))
  },
}
