// The open purchase orders and, where it can be told, how much of each has come in: what is in stock now, plus what sold
// since the order, less what was there then. The day of that first read isn't counted as sold: only part of it came after
// the read, and which part isn't known. So an order can read low by that day's sales.
// Units look alike, so which of two orders a delivery belongs to can't be read from the stock. An order is counted only
// while no other order of the product overlaps it. One that overlaps is on its way until its day, never closes by itself,
// and a person says what became of it. The same goes for an order made on a later day than the stock read it starts from: what
// landed between the two would count as its own. One case is left: an order the count closed at nine tenths, whose last units land after
// the day it was expected, can have them counted as a small new order's.
import { recordActivity } from '../activity/store.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { intlZone } from '../routines/slots.ts'
import { orderName } from '../../shared/reorder.ts'
import type { StockedItem } from '../../shared/reorder.ts'

/** Whether an order can be made: the store's stock was read. A condition in SQL, beside the operations an Admin turned on. */
export const ORDERS_ON = 'EXISTS (SELECT 1 FROM stock_levels)'

/** `cameIn` is null when there's no count: another order of the product overlaps this one, its first stock read is of a day before it was made, or its stock wasn't read since. */
export interface OrderLine { variantId: string; quantity: number; cameIn: number | null; arrived: boolean }
export interface OpenOrder { number: number; supplier: string; expectedOn: string; lines: OrderLine[]; arrived: boolean }

interface Row {
  number: number; supplier: string; expected_on: string; created_at_ms: number; closed_by: string | null; closed_at_ms: number | null
  variant_id: string; quantity: number; stock_before: number; stock_on: string; available: number | null; sold: number
}

/** Come in, as far as the count can tell: a few units short is a short delivery, a return or today's sales, not an order still out. */
const allIn = (quantity: number, cameIn: number): boolean => cameIn * 10 >= quantity * 9

/** `today`: the local date the newest stock was read on; the days before it are closed and their sales stored. `sinceMs`: a level read before it is of an earlier read, so it counts nothing. */
export async function openOrders(db: D1Database, tz: string, today: string, sinceMs: number): Promise<OpenOrder[]> {
  // Closed orders of the same products too, for what overlaps; one that was never sent brings nothing.
  const { results } = await db.prepare(
    `SELECT o.number, o.supplier, o.expected_on, o.created_at_ms, o.closed_by, o.closed_at_ms, l.variant_id, l.quantity, l.stock_before, l.stock_on, v.available,
        (SELECT COALESCE(SUM(json_extract(d.units_json, '$."' || l.variant_id || '"')), 0) FROM stock_sales_days d
          WHERE d.tz = ? AND d.local_date > l.stock_on AND d.local_date < ?) AS sold
      FROM purchase_orders o JOIN purchase_order_lines l ON l.order_number = o.number LEFT JOIN stock_levels v ON v.variant_id = l.variant_id AND v.read_at_ms >= ?
      WHERE COALESCE(o.closed_why, '') <> 'not_sent'
        AND l.variant_id IN (SELECT x.variant_id FROM purchase_order_lines x JOIN purchase_orders p ON p.number = x.order_number WHERE p.closed_at_ms IS NULL)
      ORDER BY o.number, l.variant_id`,
  ).bind(tz, today, sinceMs).all<Row>()
  /**
   * The last day some of a closed order's stock may land after that day's read: the day a person closed it, or for one
   * closed by the count at nine tenths, the day it was expected.
   */
  const lands = (r: Row) => (r.closed_by === SYSTEM_MEMBER_ID ? r.expected_on : intlZone(tz)(r.closed_at_ms!).date)
  const overlaps = (r: Row) => results.some(x => x.variant_id === r.variant_id && x.number !== r.number && (x.number > r.number || x.closed_at_ms === null || lands(x) >= r.stock_on))
  const orders = new Map<number, OpenOrder>()
  for (const r of results) {
    if (r.closed_at_ms !== null) continue
    const readBefore = intlZone(tz)(r.created_at_ms).date > r.stock_on
    const cameIn = overlaps(r) || readBefore || r.available === null ? null : Math.min(r.quantity, Math.max(0, r.available + r.sold - r.stock_before))
    const o = orders.get(r.number) ?? { number: r.number, supplier: r.supplier, expectedOn: r.expected_on, lines: [], arrived: true }
    const line = { variantId: r.variant_id, quantity: r.quantity, cameIn, arrived: cameIn !== null && allIn(r.quantity, cameIn) }
    orders.set(r.number, { ...o, lines: [...o.lines, line], arrived: o.arrived && line.arrived })
  }
  return [...orders.values()]
}

/** A variant's units still on their way, and the oldest order of it still open past its day. An order due today still counts. */
export function onOrder(orders: readonly OpenOrder[], variantId: string, today: string): { ordered: number; overdue: NonNullable<StockedItem['overdue']> | null } {
  let ordered = 0
  let overdue: StockedItem['overdue'] | null = null
  for (const o of orders) {
    const line = o.lines.find(l => l.variantId === variantId)
    if (line === undefined || line.arrived) continue
    if (o.expectedOn >= today) ordered += line.quantity - (line.cameIn ?? 0)
    else overdue ??= { order: o.number, expectedOn: o.expectedOn }
  }
  return { ordered, overdue: overdue ?? null }
}

export type CloseWhy = 'arrived' | 'not_sent' | 'cancelled'

/** Closes an open order, so its units stop counting as on their way; false when it isn't open. A person's close commits with its Activity line; the count's own has none. */
export async function closeOrder(db: D1Database, number: number, why: CloseWhy, by: { memberId: string; nowMs: number }): Promise<boolean> {
  const batch = [db.prepare('UPDATE purchase_orders SET closed_why = ?, closed_by = ?, closed_at_ms = ? WHERE number = ? AND closed_at_ms IS NULL').bind(why, by.memberId, by.nowMs, number)]
  if (by.memberId !== SYSTEM_MEMBER_ID) {
    batch.push(recordActivity(
      db, { template: 'purchase_order_closed', kind: 'change', fields: { number }, actorId: by.memberId, atMs: by.nowMs }, { source: 'supply', key: orderName(number) },
      { sql: 'EXISTS (SELECT 1 FROM purchase_orders WHERE number = ? AND closed_by = ? AND closed_at_ms = ?)', params: [number, by.memberId, by.nowMs] },
    ))
  }
  const [closed] = await db.batch(batch)
  return closed!.meta.changes === 1
}

/** Closes the orders whose stock has all come in, as the newest read shows it. */
export async function closeArrived(db: D1Database, orders: readonly OpenOrder[], nowMs: number): Promise<void> {
  for (const o of orders) if (o.arrived) await closeOrder(db, o.number, 'arrived', { memberId: SYSTEM_MEMBER_ID, nowMs })
}
