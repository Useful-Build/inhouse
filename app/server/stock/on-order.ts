// The open purchase orders and how much of each has come in. What came in is told from the stock: what is there now, plus
// what sold since the order, less what was there then. The day of that first read isn't counted as sold: only part of it came
// after the read, and which part isn't known. So an order can read low by that day's sales.
// Units look alike, so orders of one product fill oldest first. A newer order counts only what comes in above the whole of
// every older open one, less what that one already had in when the newer was made: a low count of the older is never taken
// for the newer's stock. When in doubt a newer order reads low: still on its way, then overdue, never closed for stock
// that isn't its own. It stays low while a short older order is open, and by what was short once a person closes that one
// as arrived; cancelling the rest of it frees all but a day's sales.
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import type { StockedItem } from '../../shared/reorder.ts'

/** Whether an order can be made: the store's stock was read. A condition in SQL, beside the operations an Admin turned on. */
export const ORDERS_ON = 'EXISTS (SELECT 1 FROM stock_levels)'

/** `atMost`: the most that can have come in, with the sales of the first read's day. */
export interface OrderLine { variantId: string; quantity: number; cameIn: number; atMost: number; arrived: boolean }
export interface OpenOrder { number: number; supplier: string; expectedOn: string; lines: OrderLine[]; arrived: boolean }

interface Row { number: number; supplier: string; expected_on: string; variant_id: string; quantity: number; stock_before: number; older_in_json: string; available: number | null; sold: number; sold_first_day: number }

/** Come in, as far as the count can tell: a few units short is a short delivery, a return or today's sales, not an order still out. */
const allIn = (quantity: number, cameIn: number): boolean => cameIn * 10 >= quantity * 9

/** `today`: the local date the newest stock was read on; the days before it are closed and their sales stored. */
export async function openOrders(db: D1Database, tz: string, today: string): Promise<OpenOrder[]> {
  const { results } = await db.prepare(
    `SELECT o.number, o.supplier, o.expected_on, l.variant_id, l.quantity, l.stock_before, l.older_in_json, v.available,
        (SELECT COALESCE(SUM(json_extract(d.units_json, '$."' || l.variant_id || '"')), 0) FROM stock_sales_days d
          WHERE d.tz = ?1 AND d.local_date > l.stock_on AND d.local_date < ?2) AS sold,
        (SELECT COALESCE(SUM(json_extract(d.units_json, '$."' || l.variant_id || '"')), 0) FROM stock_sales_days d
          WHERE d.tz = ?1 AND d.local_date = l.stock_on AND d.local_date < ?2) AS sold_first_day
      FROM purchase_orders o JOIN purchase_order_lines l ON l.order_number = o.number LEFT JOIN stock_levels v ON v.variant_id = l.variant_id
      WHERE o.closed_at_ms IS NULL ORDER BY o.number, l.variant_id`,
  ).bind(tz, today).all<Row>()
  const older = new Map<string, Row[]>()
  const orders = new Map<number, OpenOrder>()
  for (const r of results) {
    const had = JSON.parse(r.older_in_json) as Record<string, number>
    const mates = older.get(r.variant_id) ?? []
    const theirs = mates.reduce((sum, o) => sum + Math.max(0, o.quantity - (had[o.number] ?? 0)), 0)
    const above = (n: number) => (r.available === null ? 0 : Math.min(r.quantity, Math.max(0, r.available + r.sold - r.stock_before + n)))
    const cameIn = above(-theirs)
    older.set(r.variant_id, [...mates, r])
    const o = orders.get(r.number) ?? { number: r.number, supplier: r.supplier, expectedOn: r.expected_on, lines: [], arrived: true }
    const line = { variantId: r.variant_id, quantity: r.quantity, cameIn, atMost: above(r.sold_first_day), arrived: allIn(r.quantity, cameIn) }
    orders.set(r.number, { ...o, lines: [...o.lines, line], arrived: o.arrived && line.arrived })
  }
  return [...orders.values()]
}

/** A variant's units still on their way, and the oldest order of it whose day passed without them. An order due today still counts. */
export function onOrder(orders: readonly OpenOrder[], variantId: string, today: string): { ordered: number; overdue: NonNullable<StockedItem['overdue']> | null } {
  let ordered = 0
  let overdue: StockedItem['overdue'] | null = null
  for (const o of orders) {
    const line = o.lines.find(l => l.variantId === variantId)
    if (line === undefined || line.arrived) continue
    if (o.expectedOn >= today) ordered += line.quantity - line.cameIn
    else overdue ??= { order: o.number, expectedOn: o.expectedOn }
  }
  return { ordered, overdue: overdue ?? null }
}

export type CloseWhy = 'arrived' | 'not_sent' | 'cancelled'

/**
 * Closes an open order, so its units stop counting as on their way; false when it isn't open. Its own stock stays its own:
 * a later order of the same product counts only what comes in above it. One that arrived takes all it was for, one cancelled
 * the most that can have come in of it, and one never sent nothing. `open`: the orders as the newest read shows them.
 */
export async function closeOrder(db: D1Database, number: number, why: CloseWhy, open: readonly OpenOrder[], by: { memberId: string; nowMs: number }): Promise<boolean> {
  const atMost = Object.fromEntries((open.find(o => o.number === number)?.lines ?? []).map(l => [l.variantId, l.atMost]))
  const [, closed] = await db.batch([
    db.prepare(
      `UPDATE purchase_order_lines AS later SET stock_before = later.stock_before
          + MAX(0, CASE ?1 WHEN 'arrived' THEN mine.quantity WHEN 'cancelled' THEN mine.at_most ELSE 0 END
            - COALESCE(json_extract(later.older_in_json, '$."' || mine.order_number || '"'), 0))
        FROM (SELECT l.order_number, l.variant_id, l.quantity, COALESCE(json_extract(?3, '$."' || l.variant_id || '"'), 0) AS at_most
          FROM purchase_order_lines l JOIN purchase_orders o ON o.number = l.order_number WHERE l.order_number = ?2 AND o.closed_at_ms IS NULL) AS mine
        WHERE later.order_number > ?2 AND later.variant_id = mine.variant_id`,
    ).bind(why, number, JSON.stringify(atMost)),
    db.prepare('UPDATE purchase_orders SET closed_why = ?, closed_by = ?, closed_at_ms = ? WHERE number = ? AND closed_at_ms IS NULL').bind(why, by.memberId, by.nowMs, number),
  ])
  return closed!.meta.changes === 1
}

/** Closes the orders whose stock has all come in, as the newest read shows it. */
export async function closeArrived(db: D1Database, orders: readonly OpenOrder[], nowMs: number): Promise<void> {
  for (const o of orders) if (o.arrived) await closeOrder(db, o.number, 'arrived', orders, { memberId: SYSTEM_MEMBER_ID, nowMs })
}
