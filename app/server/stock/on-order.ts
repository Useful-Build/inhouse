// The open purchase orders and how much of each has come in. What came in is told from the stock: what is there now, plus
// what sold since the order, less what was there then. Two open orders of one product share it, the older one first.
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import type { StockedItem } from '../../shared/reorder.ts'

/** Whether an order can be made: the store's stock was read. A condition in SQL, beside the operations an Admin turned on. */
export const ORDERS_ON = 'EXISTS (SELECT 1 FROM stock_levels)'

export interface OrderLine { variantId: string; quantity: number; cameIn: number; arrived: boolean }
export interface OpenOrder { number: number; supplier: string; expectedOn: string; lines: OrderLine[]; arrived: boolean }

interface Row { number: number; supplier: string; expected_on: string; variant_id: string; quantity: number; stock_before: number; available: number | null; sold: number }

/** Come in, as far as the count can tell: a few units short is a short delivery, a return or today's sales, not an order still out. */
const allIn = (quantity: number, cameIn: number): boolean => cameIn * 10 >= quantity * 9

/** `today`: the local date the newest stock was read on; the days before it are closed and their sales stored. */
export async function openOrders(db: D1Database, tz: string, today: string): Promise<OpenOrder[]> {
  const { results } = await db.prepare(
    `SELECT o.number, o.supplier, o.expected_on, l.variant_id, l.quantity, l.stock_before, v.available,
        (SELECT COALESCE(SUM(json_extract(d.units_json, '$."' || l.variant_id || '"')), 0) FROM stock_sales_days d
          WHERE d.tz = ? AND d.local_date >= l.stock_on AND d.local_date < ?) AS sold
      FROM purchase_orders o JOIN purchase_order_lines l ON l.order_number = o.number LEFT JOIN stock_levels v ON v.variant_id = l.variant_id
      WHERE o.closed_at_ms IS NULL ORDER BY o.number, l.variant_id`,
  ).bind(tz, today).all<Row>()
  const taken = new Map<string, number>()
  const orders = new Map<number, OpenOrder>()
  for (const r of results) {
    const before = taken.get(r.variant_id) ?? 0
    const cameIn = r.available === null ? 0 : Math.min(r.quantity, Math.max(0, r.available + r.sold - r.stock_before - before))
    taken.set(r.variant_id, before + cameIn)
    const o = orders.get(r.number) ?? { number: r.number, supplier: r.supplier, expectedOn: r.expected_on, lines: [], arrived: true }
    const line = { variantId: r.variant_id, quantity: r.quantity, cameIn, arrived: allIn(r.quantity, cameIn) }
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
 * Closes an open order, so its units stop counting as on their way; false when it isn't open. Stock that came in is this
 * order's: a later order of the same product counts what comes in from above it.
 */
export async function closeOrder(db: D1Database, number: number, why: CloseWhy, by: { memberId: string; nowMs: number }): Promise<boolean> {
  const [, closed] = await db.batch([
    db.prepare(
      `UPDATE purchase_order_lines AS later SET stock_before = later.stock_before + mine.quantity FROM purchase_order_lines AS mine
        WHERE ? = 'arrived' AND mine.order_number = ? AND later.order_number > mine.order_number AND later.variant_id = mine.variant_id
          AND EXISTS (SELECT 1 FROM purchase_orders o WHERE o.number = mine.order_number AND o.closed_at_ms IS NULL)`,
    ).bind(why, number),
    db.prepare('UPDATE purchase_orders SET closed_why = ?, closed_by = ?, closed_at_ms = ? WHERE number = ? AND closed_at_ms IS NULL').bind(why, by.memberId, by.nowMs, number),
  ])
  return closed!.meta.changes === 1
}

/** Closes the orders whose stock has all come in, as the newest read shows it. */
export async function closeArrived(db: D1Database, orders: readonly OpenOrder[], nowMs: number): Promise<void> {
  for (const o of orders) if (o.arrived) await closeOrder(db, o.number, 'arrived', { memberId: SYSTEM_MEMBER_ID, nowMs })
}
