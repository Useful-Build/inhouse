// Finished stock reads as the `stock-reads` task leaves them, for tests of what comes after it.
import { env } from 'cloudflare:workers'
import { SOLD_DAYS, plusDays } from '../../../shared/reorder.ts'
import type { KeyedBucket } from '../../db/r2-keys.ts'
import { sendAction } from '../../outbox/dispatch.ts'
import { fresh, notices } from '../../outbox/test-support.ts'
import { brandZone } from '../../today/result.ts'
import { makeOrder } from '../orders.ts'
import { checkDay } from '../plan.ts'

const db = env.DB
export const variant = (n: number): string => `gid://shopify/ProductVariant/${n}`

export interface StockOf { id: number; sold: number; available: number; incoming?: number; title?: string; sku?: string | null; vendor?: string | null; cost?: number | null; tracked?: boolean; gone?: boolean }

/** The 14 closed days before a check claimed at `claimedAtMs`, read in the brand's zone with nothing sold; a day already read stays. */
export async function quietStock(claimedAtMs: number): Promise<void> {
  const tz = await brandZone(db)
  const today = checkDay(tz, claimedAtMs)
  await db.batch(Array.from({ length: SOLD_DAYS }, (_, i) => db.prepare(
    "INSERT INTO stock_sales_days (local_date, tz, units_json, read_at_ms) VALUES (?, ?, '{}', ?) ON CONFLICT (local_date) DO UPDATE SET tz = excluded.tz, units_json = '{}' WHERE stock_sales_days.tz <> excluded.tz",
  ).bind(plusDays(today, i - SOLD_DAYS), tz, claimedAtMs)))
}

/** The same days with `stock` sold on the first of them, and its levels read at the claim. */
export async function readStock(claimedAtMs: number, stock: readonly StockOf[] = [], currency = 'USD'): Promise<void> {
  await quietStock(claimedAtMs)
  const first = plusDays(checkDay(await brandZone(db), claimedAtMs), -SOLD_DAYS)
  await db.batch([
    db.prepare('UPDATE stock_sales_days SET units_json = ? WHERE local_date = ?').bind(JSON.stringify(Object.fromEntries(stock.map(s => [variant(s.id), s.sold]))), first),
    ...stock.map(s => db.prepare('INSERT OR REPLACE INTO stock_levels (variant_id, gone, sku, title, tracked, available, incoming, vendor, unit_cost_minor, currency, read_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(variant(s.id), s.gone ? 1 : 0, s.sku === undefined ? `SKU-${s.id}` : s.sku, s.title ?? `Item ${s.id}`, s.tracked === false ? 0 : 1, s.available, s.incoming ?? 0, s.vendor ?? null, s.cost ?? null, currency, claimedAtMs)),
  ])
}

/** An approved purchase order made as BrandAgent's send task would, with no hub to reach. */
export const sendOrder = (id: string, nowMs: number, bucket: Pick<KeyedBucket, 'put'> = env.FILES) => sendAction(id, {
  db, nowMs, hub: null, own: async row => (await makeOrder({ db, bucket, nowMs }, row)).answer, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 },
})
