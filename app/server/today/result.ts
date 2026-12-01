// The morning check's shared Today helpers (p4-w3.md section 3). The handler itself is the Shopify pack's
// (packs/ecommerce-shopify/routines/result.ts); the store reads the brand's currency and the item upsert from here.
import type { TodayItem } from '../../shared/contract/today.ts'
import type { EndSlot } from '../routines/results.ts'

/** The brand's currency as an ISO code: `s:currency` holds a label such as `USD ($)`; unset is the default, USD. */
export async function brandCurrency(db: D1Database): Promise<string> {
  const row = await db.prepare("SELECT value_json FROM settings WHERE owner = 'brand' AND key = 's:currency'").first<{ value_json: string }>()
  const value: unknown = row ? JSON.parse(row.value_json) : null
  return typeof value === 'string' && /^[A-Z]{3}\b/.test(value) ? value.slice(0, 3) : 'USD'
}

/** One item's idempotent upsert: an older slot never overwrites a newer one's row (both ordered by (local_date, claimed_at_ms)). */
export const itemUpsert = (db: D1Database, slot: Pick<EndSlot, 'slot_key' | 'local_date' | 'claimed_at_ms'>, runId: string, item: TodayItem, nowMs: number): D1PreparedStatement =>
  db.prepare(
    `INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET item_json = excluded.item_json, slot_key = excluded.slot_key, claimed_at_ms = excluded.claimed_at_ms,
        run_id = excluded.run_id
      WHERE excluded.local_date = today_items.local_date AND excluded.claimed_at_ms > today_items.claimed_at_ms`,
  ).bind(item.id, item.key, slot.local_date, slot.slot_key, slot.claimed_at_ms, runId, JSON.stringify(item), nowMs)
