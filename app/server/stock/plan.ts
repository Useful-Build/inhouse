// The reorder plan from what is stored: the units each variant sold (`stock_sales_days`), its stock (`stock_levels`), the
// days it was seen sold out (`stock_out_days`) and what a person said about buying it (`product_supply`, whose word beats Shopify's). Nothing here calls the store, and a
// day or a level nobody read makes the whole read null: never a plan from part of it.
import type { Money } from '../../shared/contract/common.ts'
import { SOLD_DAYS, paceMayBeLow, plusDays } from '../../shared/reorder.ts'
import { intlZone } from '../routines/slots.ts'
import type { StockedItem, SupplyFact } from '../../shared/reorder.ts'
import { onOrder, openOrders } from './on-order.ts'
import type { OpenOrder } from './on-order.ts'

/** The date a check's stock is counted from, for its reads and its end alike: the brand's day when it was claimed. */
export const checkDay = (tz: string, claimedAtMs: number): string => intlZone(tz)(claimedAtMs).date

interface SoldDay { local_date: string; units_json: string; read_at_ms: number }
/** The closed days of `today`'s window read in this zone, oldest first. */
export const soldDays = async (db: D1Database, tz: string, today: string): Promise<SoldDay[]> =>
  (await db.prepare('SELECT local_date, units_json, read_at_ms FROM stock_sales_days WHERE tz = ? AND local_date >= ? AND local_date < ? ORDER BY local_date').bind(tz, plusDays(today, -SOLD_DAYS), today).all<SoldDay>()).results

type Units = Record<string, number>
const unitsOf = (days: readonly SoldDay[]) => days.map(d => JSON.parse(d.units_json) as Units)
/** Units by variant over the days; a variant that sold none isn't in it. */
export function soldUnits(days: readonly SoldDay[]): Map<string, number> {
  const sold = new Map<string, number>()
  for (const units of unitsOf(days)) for (const [v, n] of Object.entries(units)) sold.set(v, (sold.get(v) ?? 0) + n)
  return sold
}

/** What a person saved about a variant, by fact, with who and when. */
export interface SavedFact { value: unknown; by: string; atMs: number }

/** A known variant, with its stock and its supply facts, each from the person who gave it or else from Shopify. */
export interface StockedVariant extends StockedItem {
  /** Shopify counts its stock; one it doesn't count never runs out. */
  tracked: boolean
  saved: Partial<Record<SupplyFact, SavedFact>>
}
type Extra = 'all' | readonly string[]
interface FactRow { variant_id: string; fact: SupplyFact; value_json: string; set_by: string; set_at_ms: number }

/** Only explicit lookups include quiet products. The check always plans from recent sales alone. */
export interface StockRead { today: string; variants: StockedVariant[]; orders: OpenOrder[] }

interface LevelRow { variant_id: string; gone: number; sku: string | null; title: string; tracked: number; available: number; incoming: number; vendor: string | null; unit_cost_minor: number | null; currency: string; read_at_ms: number; created_ms: number | null }

/**
 * The stock as read for `today`, or null when a closed day of its window or the stock of a variant it sold wasn't read.
 * `sinceMs`: stock read before it doesn't count (a check's own reads began when it was claimed).
 */
export async function stockRead(db: D1Database, tz: string, today: string, sinceMs: number, extra?: Extra): Promise<StockRead | null> {
  const days = await soldDays(db, tz, today)
  if (days.length < SOLD_DAYS) return null
  const sold = soldUnits(days)
  const byDay = unitsOf(days)
  const ids = JSON.stringify([...sold.keys(), ...extra === undefined || extra === 'all' ? [] : extra])
  const [levels, facts, outs, defaults] = await db.batch([
    extra === 'all' ? db.prepare('SELECT * FROM stock_levels') : db.prepare('SELECT * FROM stock_levels WHERE variant_id IN (SELECT value FROM json_each(?))').bind(ids),
    extra === 'all' ? db.prepare('SELECT * FROM product_supply') : db.prepare('SELECT * FROM product_supply WHERE variant_id IN (SELECT value FROM json_each(?))').bind(ids),
    db.prepare('SELECT variant_id, local_date FROM stock_out_days WHERE local_date >= ? AND variant_id IN (SELECT value FROM json_each(?))').bind(plusDays(today, -SOLD_DAYS), ids),
    db.prepare('SELECT supplier AS variant_id, fact, value_json, set_by, set_at_ms FROM supplier_supply'),
  ]) as [D1Result<LevelRow>, D1Result<FactRow>, D1Result<{ variant_id: string; local_date: string }>, D1Result<FactRow>]
  if (levels.results.filter(l => sold.has(l.variant_id) && l.read_at_ms >= sinceMs).length < sold.size) return null
  const group = (rows: FactRow[]) => {
    const saved = new Map<string, StockedVariant['saved']>()
    for (const f of rows) saved.set(f.variant_id, { ...saved.get(f.variant_id), [f.fact]: { value: JSON.parse(f.value_json), by: f.set_by, atMs: f.set_at_ms } })
    return saved
  }
  const products = group(facts.results)
  const suppliers = group(defaults.results)
  const soldOut = new Set(outs.results.map(o => `${o.variant_id} ${o.local_date}`))
  const orders = await openOrders(db, tz, today, sinceMs)
  return {
    today, orders,
    variants: levels.results.filter(l => l.gone === 0).map(l => {
      const product = products.get(l.variant_id)
      const supplier = (product?.supplier?.value as string | undefined) ?? l.vendor
      const own = { ...supplier === null ? undefined : suppliers.get(supplier.trim().toLowerCase()), ...product }
      const said = <T>(fact: SupplyFact, shopify: T | null): T | null => (own[fact]?.value as T | undefined) ?? shopify
      const { ordered, overdue } = onOrder(orders, l.variant_id, today)
      // The days it could sell, and whether it did: a day with a sale counts whatever else is known of it.
      const madeOn = l.created_ms === null ? null : checkDay(tz, l.created_ms)
      const soldOn = days.flatMap((d, i) => {
        const sale = l.variant_id in byDay[i]!
        return sale || ((madeOn === null || d.local_date >= madeOn) && !soldOut.has(`${l.variant_id} ${d.local_date}`)) ? [sale] : []
      })
      return {
        variantId: l.variant_id, sku: l.sku, title: l.title, tracked: l.tracked === 1, readAtMs: l.read_at_ms, saved: own,
        stock: { sold: sold.get(l.variant_id) ?? 0, available: l.available, incoming: l.incoming, ordered, ...(soldOn.length < SOLD_DAYS ? { days: soldOn.length } : {}) }, ...(overdue === null ? {} : { overdue }),
        ...(l.tracked === 1 && paceMayBeLow(soldOn, l.available) ? { paceLow: true as const } : {}),
        supply: {
          supplier: said('supplier', l.vendor), deliveryDays: said('delivery_days', null), minOrder: said('min_order', null), packSize: said('pack_size', null),
          unitCost: said<Money>('unit_cost', l.unit_cost_minor === null ? null : { minor: l.unit_cost_minor, currency: l.currency }),
        },
      }
    }),
  }
}

/**
 * The newest full read, whichever check made it; null when there's none. A check stores its sales before it reads the
 * stock, so until that's in (or when it's refused) this is the read before, as of its own day: the newest day of sales
 * stored by the time of the newest stock. Its stock was read after those sales, so no plan mixes two reads.
 */
export async function newestStockRead(db: D1Database, tz: string, extra?: Extra): Promise<StockRead | null> {
  // SQLite takes `read_at_ms` from the row MAX picked.
  const { results } = await db.prepare(
    `SELECT MAX(local_date) AS day, read_at_ms FROM stock_sales_days WHERE tz = ?1
      UNION ALL SELECT MAX(local_date), read_at_ms FROM stock_sales_days WHERE tz = ?1 AND read_at_ms <= (SELECT MAX(read_at_ms) FROM stock_levels)`,
  ).bind(tz).all<{ day: string | null; read_at_ms: number }>()
  for (const { day, read_at_ms } of results) {
    const read = day === null ? null : await stockRead(db, tz, plusDays(day, 1), read_at_ms, extra)
    if (read !== null) return read
  }
  return null
}
