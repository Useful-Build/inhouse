import { z } from 'zod'
import type { ToolDef } from '../../../registry/registry'
import { CAPS, LIMITS, ORDER_HISTORY_SCOPE, ORDER_WINDOW_NOTE, ORDERS_SEARCH, type Clause } from '../documents'
import { pageVariables, rangeClauses } from '../search'
import {
  cap,
  capNullable,
  enumValue,
  instant,
  money,
  nextCursor,
  nullableEnum,
  runQuery,
  shippedAt,
  within,
  zCount,
  zCursor,
  zFulfillments,
  zHasNext,
  zId,
  zInstantInput,
  zInt,
  zMoneyBag,
  zPage,
  zSku,
  type Cut,
} from '../shape'

const L = LIMITS.ordersSearch

export const FINANCIAL_STATUSES = ['paid', 'pending', 'authorized', 'partially_paid', 'partially_refunded', 'refunded', 'voided', 'expired'] as const
export const FULFILLMENT_STATUSES = ['unshipped', 'shipped', 'fulfilled', 'partial', 'scheduled', 'on_hold', 'unfulfilled', 'request_declined'] as const
export const RETURN_STATUSES = ['return_requested', 'in_progress', 'inspection_complete', 'returned', 'return_failed', 'no_return'] as const

const input = z.strictObject({
  processedFrom: zInstantInput.optional().describe('Only orders processed at or after this ISO 8601 instant (with offset).'),
  processedTo: zInstantInput.optional().describe('Only orders processed before this ISO 8601 instant (with offset).'),
  financialStatus: z.enum(FINANCIAL_STATUSES).optional().describe('Only orders with this financial status.'),
  fulfillmentStatus: z.enum(FULFILLMENT_STATUSES).optional().describe('Only orders with this fulfillment status.'),
  returnStatus: z.enum(RETURN_STATUSES).optional().describe('Only orders with this return status.'),
  sku: zSku.optional().describe('Only orders with a line of this exact SKU.'),
  first: z.number().int().min(1).max(L.maxFirst).optional().describe(`Orders per page, 1 to ${L.maxFirst} (default ${L.defaultFirst}).`),
  after: zCursor.optional().describe('nextCursor from the previous page, with the same filters.'),
})
type Input = z.infer<typeof input>

export const orderCore = {
  id: zId,
  name: z.string(),
  processedAt: z.string(),
  cancelledAt: z.string().nullable(),
  test: z.boolean(),
  displayFinancialStatus: z.string().nullable(),
  displayFulfillmentStatus: z.string(),
  returnStatus: z.string(),
  currentTotalPriceSet: zMoneyBag,
  totalOutstandingSet: zMoneyBag,
  totalRefundedSet: zMoneyBag,
  fulfillments: zFulfillments,
}

const parser = z.object({
  orders: z.object({
    nodes: z.array(
      z.object({
        ...orderCore,
        currentSubtotalLineItemsQuantity: zCount,
        lineItems: z.object({ nodes: z.array(z.object({ sku: z.string().nullable(), currentQuantity: zInt })), pageInfo: zHasNext }),
      }),
    ),
    pageInfo: zPage,
  }),
})
type Data = z.infer<typeof parser>
type OrderCore = { [K in keyof typeof orderCore]: z.infer<(typeof orderCore)[K]> }

/** The fields orders_search and order_get share. */
export function mapOrderCore(o: OrderCore, cut: Cut) {
  return {
    id: o.id,
    name: cap(cut, o.name, CAPS.orderName),
    processedAt: instant(o.processedAt),
    cancelled: o.cancelledAt !== null && instant(o.cancelledAt) !== null,
    test: o.test,
    financialStatus: nullableEnum(o.displayFinancialStatus),
    fulfillmentStatus: enumValue(o.displayFulfillmentStatus),
    returnStatus: enumValue(o.returnStatus),
    shippedAt: shippedAt(within(o.fulfillments, LIMITS.fulfillments)),
    total: money(o.currentTotalPriceSet.shopMoney.amount, o.currentTotalPriceSet.shopMoney.currencyCode),
    // Shopify: positive when the customer still owes, negative when the store owes the customer (Order, Admin API 2026-10).
    owed: money(o.totalOutstandingSet.shopMoney.amount, o.totalOutstandingSet.shopMoney.currencyCode),
    refunded: money(o.totalRefundedSet.shopMoney.amount, o.totalRefundedSet.shopMoney.currencyCode),
  }
}

export function clausesFor(i: Input): Clause[] {
  // Whole-minute bounds, never narrower than asked (search.ts rangeClause); `map` keeps the exact window.
  const c: Clause[] = rangeClauses('processed_at', i.processedFrom, i.processedTo)
  if (i.financialStatus !== undefined) c.push({ kind: 'eq', field: 'financial_status', value: i.financialStatus })
  if (i.fulfillmentStatus !== undefined) c.push({ kind: 'eq', field: 'fulfillment_status', value: i.fulfillmentStatus })
  if (i.returnStatus !== undefined) c.push({ kind: 'eq', field: 'return_status', value: i.returnStatus })
  if (i.sku !== undefined) c.push({ kind: 'eq', field: 'sku', value: i.sku })
  return c
}

export const variablesFor = (i: Input): Record<string, unknown> => pageVariables(i, L.defaultFirst, clausesFor(i))

/**
 * Shopify gets whole-minute bounds (clausesFor), so a page can hold orders up to a minute outside the asked window: at
 * the top of the first page (processed from processedTo up to the next whole minute) and at the bottom of the last ones
 * (from the minute processedFrom is in up to processedFrom). They're dropped here, by the exact instants. Such a page
 * holds fewer than `first` orders (none, when every order Shopify read was outside), and nextCursor still continues
 * after the last order Shopify read: no order inside the window is skipped, and the description's "at most `first`"
 * holds. Fetching on to fill the page would need a cursor inside a page, which this document doesn't read.
 */
function map(d: Data, i: Input, first: number) {
  const from = i.processedFrom === undefined ? -Infinity : Date.parse(i.processedFrom)
  const to = i.processedTo === undefined ? Infinity : Date.parse(i.processedTo)
  const inWindow = within(d.orders.nodes, first).filter(o => {
    const at = instant(o.processedAt).ms
    return at >= from && at < to
  })
  return {
    items: inWindow.map(o => {
      const cut: Cut = { truncated: false }
      const lines = within(o.lineItems.nodes, L.lines)
      return {
        ...mapOrderCore(o, cut),
        itemCount: o.currentSubtotalLineItemsQuantity,
        lines: lines.map(l => ({ sku: capNullable(cut, l.sku, CAPS.sku), quantity: l.currentQuantity })),
        moreLines: o.lineItems.pageInfo.hasNextPage,
        truncated: cut.truncated,
      }
    }),
    nextCursor: nextCursor(d.orders.pageInfo),
  }
}

/** `window`: what the read can't reach, said before the rest; empty when it reaches every order. */
const describe = (window: string): string =>
  `Search the store's orders, newest first by processed date. ${window}` +
  'Filters (all optional): processedFrom and processedTo ' +
  '(ISO 8601 instants), financialStatus, fulfillmentStatus, returnStatus, sku (exact). Returns at most `first` orders ' +
  `(1 to ${L.maxFirst}, default ${L.defaultFirst}) and nextCursor; pass it as \`after\` with the same filters for the next page. A page can ` +
  'hold fewer than `first` orders, even none; keep paging while nextCursor is set. Each order: ' +
  'id, name (like #1001), processedAt, shippedAt (the first shipment; null when nothing has shipped), cancelled, test (true: a test order, not a real sale, so leave it out of totals), statuses, in minor units the current total, owed (still unpaid of that total; below 0 the store owes the customer) and refunded, item ' +
  `count and up to ${L.lines} lines (sku, quantity). Use order_get for one order's lines, refunds and returns. ` +
  'Customer names and emails: customer_lookup only. Phones and addresses: never available.'

export const ordersSearch: ToolDef<Input> = {
  name: 'orders_search',
  description: describe(`${ORDER_WINDOW_NOTE} `),
  withScope: { scope: ORDER_HISTORY_SCOPE, description: describe('') },
  mode: 'read',
  input,
  run: (ctx, i) => {
    const variables = variablesFor(i)
    return runQuery(ctx, ORDERS_SEARCH, variables, parser, d => map(d, i, variables.first as number))
  },
}

export const ordersSearchParser = parser
