// A variant's stock on each day, recorded as the `stock-reads` task reads it (task.ts) and drawn on the low stock card. The
// day keeps its newest read, the one `stock_levels` and the card go by, so a day that has ended never changes. By the store
// it was read from, so one connected later never draws another's: `shop` holds the store's handle, or for a store connected
// to read only, which the hub names no handle for, the date of its connection.
import type { StockDay } from '../../shared/contract/problem.ts'
import type { Reorder } from '../../shared/contract/reorder.ts'
import { stockDaysFrom, stockDaysOf } from '../../shared/stock-days.ts'
import { ACCOUNT_IDS } from '../outbox/facts.ts'

/** What tells the connected store's rows from another's, as the check copied it from the hub before its turn was sent. No handle has a colon in it. */
const STORE = "SELECT COALESCE(shop, 'connected:' || connected_at_ms) AS store FROM connector_accounts WHERE account_id = ?"
/** Null for a store that was never connected. */
export const storeKey = (db: D1Database): Promise<string | null> => db.prepare(STORE).bind(ACCOUNT_IDS.shopify).first<string>('store')

export const recordDayLevel = (db: D1Database, l: { shop: string; variantId: string; date: string; available: number; readAtMs: number }): D1PreparedStatement => db.prepare(
  `INSERT INTO stock_day_levels (day_key, shop, variant_id, local_date, available, read_at_ms) VALUES (?1 || ' ' || ?2 || ' ' || ?3, ?1, ?2, ?3, ?4, ?5)
    ON CONFLICT (day_key) DO UPDATE SET available = excluded.available, read_at_ms = excluded.read_at_ms WHERE excluded.read_at_ms >= stock_day_levels.read_at_ms`,
).bind(l.shop, l.variantId, l.date, l.available, l.readAtMs)

/** What a card to reorder draws of its lead variant's stock; undefined with too few days recorded for the connected store. */
export async function stockDaysFor(db: D1Database, reorder: Reorder): Promise<StockDay[] | undefined> {
  const { results } = await db.prepare(
    `SELECT local_date AS date, available FROM stock_day_levels
      WHERE shop = (${STORE}) AND variant_id = ? AND local_date >= ? AND local_date < ?`,
  ).bind(ACCOUNT_IDS.shopify, reorder.lines[0]!.variantId, stockDaysFrom(reorder.today), reorder.today).all<{ date: string; available: number }>()
  return stockDaysOf(reorder, results)
}
