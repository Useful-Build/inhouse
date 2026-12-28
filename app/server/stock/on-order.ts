// The open purchase orders and, where it can be told, how much of each has come in: what is in stock now, plus what sold
// since the order, less what was there then. The day of that first read isn't counted as sold: only part of it came after
// the read, and which part isn't known. So an order can read low by that day's sales.
// Units look alike, so which of two orders a delivery belongs to can't be read from the stock. Orders of a product that
// overlap form one group counted from the group's earliest stock read: each line keeps `cameIn: null` unless nine tenths
// of it are proven in even if every other order in the group delivered whole, and `onOrder` counts at most the group's
// remaining units so delivered stock is never counted twice. An auto-closed order stays in the overlap relation because
// its unconfirmed last tenth can still arrive after its expected day. An order made on a later day than the stock read
// it starts from has no count either: what landed between the two can't be told from its own units.
import { recordActivity } from '../activity/store.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { intlZone } from '../routines/slots.ts'
import { orderName } from '../../shared/reorder.ts'
import type { StockedItem } from '../../shared/reorder.ts'

/** Whether an order can be made: the store's stock was read. A condition in SQL, beside the operations an Admin turned on. */
export const ORDERS_ON = 'EXISTS (SELECT 1 FROM stock_levels)'

/**
 * `cameIn` is null when there's no exact count for this line alone: another order of the product overlaps this one (unless
 * nine tenths are proven in from the group's total), its first stock read is of a day before it was made, or its stock
 * wasn't read since.
 */
export interface OrderLine {
  variantId: string
  quantity: number
  cameIn: number | null
  arrived: boolean
  /** For an overlapping line in a counted group, the group id and upper bound on units still out across all orders in the group. */
  overlap?: { group: number; out: number }
}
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
  // Two orders of a variant overlap when the earlier could still deliver on or after the later's stock read:
  // still open, auto-closed at nine tenths (its last tenth may land past expected_on), or closed by a person on or after it.
  const closedDay = (r: Row) => intlZone(tz)(r.closed_at_ms!).date
  const readBefore = (r: Row) => intlZone(tz)(r.created_at_ms).date > r.stock_on
  const connects = (a: Row, b: Row): boolean => {
    const [first, second] = a.number < b.number ? [a, b] : [b, a]
    return first.closed_at_ms === null || first.closed_by === SYSTEM_MEMBER_ID || closedDay(first) >= second.stock_on
  }
  const byVariant = new Map<string, Row[]>()
  for (const r of results) {
    const list = byVariant.get(r.variant_id)
    if (list === undefined) byVariant.set(r.variant_id, [r])
    else list.push(r)
  }
  const lineInfo = new Map<string, Omit<OrderLine, 'variantId' | 'quantity'>>()
  const keyOf = (r: Row) => `${r.number} ${r.variant_id}`
  for (const rows of byVariant.values()) {
    const visited = new Set<number>()
    for (const start of rows) {
      if (visited.has(start.number)) continue
      const group: Row[] = []
      const queue: Row[] = [start]
      visited.add(start.number)
      while (queue.length > 0) {
        const cur = queue.shift()!
        group.push(cur)
        for (const other of rows) {
          if (!visited.has(other.number) && connects(cur, other)) {
            visited.add(other.number)
            queue.push(other)
          }
        }
      }
      if (group.length === 1) {
        const r = group[0]!
        const cameIn = readBefore(r) || r.available === null ? null : Math.min(r.quantity, Math.max(0, r.available + r.sold - r.stock_before))
        lineInfo.set(keyOf(r), { cameIn, arrived: cameIn !== null && allIn(r.quantity, cameIn) })
        continue
      }
      const earliest = group.reduce((a, b) => (a.stock_on.localeCompare(b.stock_on) || a.number - b.number) < 0 ? a : b)
      if (earliest.available === null || group.some(readBefore)) {
        for (const r of group) if (r.closed_at_ms === null) lineInfo.set(keyOf(r), { cameIn: null, arrived: false })
        continue
      }
      const totalQty = group.reduce((sum, r) => sum + r.quantity, 0)
      const totalIn = Math.max(0, earliest.available + earliest.sold - earliest.stock_before)
      const out = Math.max(0, totalQty - totalIn)
      const overlap = { group: earliest.number, out }
      for (const r of group) {
        if (r.closed_at_ms !== null) continue
        const minIn = Math.max(0, r.quantity - out)
        const arrived = allIn(r.quantity, minIn)
        lineInfo.set(keyOf(r), arrived ? { cameIn: minIn, arrived: true } : { cameIn: null, arrived: false, overlap })
      }
    }
  }
  const orders = new Map<number, OpenOrder>()
  for (const r of results) {
    if (r.closed_at_ms !== null) continue
    const o = orders.get(r.number) ?? { number: r.number, supplier: r.supplier, expectedOn: r.expected_on, lines: [], arrived: true }
    const line: OrderLine = { variantId: r.variant_id, quantity: r.quantity, ...lineInfo.get(keyOf(r))! }
    orders.set(r.number, { ...o, lines: [...o.lines, line], arrived: o.arrived && line.arrived })
  }
  return [...orders.values()]
}

/** A variant's units still on their way, and the oldest order of it still open past its day. An order due today still counts. */
export function onOrder(orders: readonly OpenOrder[], variantId: string, today: string): { ordered: number; overdue: NonNullable<StockedItem['overdue']> | null } {
  let ordered = 0
  let overdue: StockedItem['overdue'] | null = null
  const groups = new Map<number, { due: number; out: number }>()
  for (const o of orders) {
    const line = o.lines.find(l => l.variantId === variantId)
    if (line === undefined || line.arrived) continue
    if (o.expectedOn >= today) {
      if (line.overlap !== undefined) {
        const g = groups.get(line.overlap.group) ?? { due: 0, out: line.overlap.out }
        groups.set(line.overlap.group, { due: g.due + line.quantity, out: g.out })
      } else ordered += line.quantity - (line.cameIn ?? 0)
    } else overdue ??= { order: o.number, expectedOn: o.expectedOn }
  }
  for (const g of groups.values()) ordered += Math.min(g.due, g.out)
  return { ordered, overdue: overdue ?? null }
}

export type CloseWhy = 'arrived' | 'not_sent' | 'cancelled'

/** Closes an open order, so its units stop counting as on their way; false when it isn't open. A person's close commits with its Activity line; the count's own has none. */
export async function closeOrder(db: D1Database, number: number, why: CloseWhy, by: { memberId: string; nowMs: number }): Promise<boolean> {
  const batch = [db.prepare('UPDATE purchase_orders SET closed_why = ?, closed_by = ?, closed_at_ms = ? WHERE number = ? AND closed_at_ms IS NULL').bind(why, by.memberId, by.nowMs, number)]
  if (by.memberId !== SYSTEM_MEMBER_ID) {
    batch.push(recordActivity(
      db, { template: 'purchase_order_closed', fields: { number }, actorId: by.memberId, atMs: by.nowMs }, { source: 'supply', key: orderName(number) },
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
