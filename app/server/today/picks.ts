// The day's picks as stored (migration 0912): one row per valid run of the morning check, written in its end batch and
// read back by route 57 for the run Today shows. The sets are built once (shared/day-picks.ts), so a refresh never
// deals new ones.
import { PicksSchema } from '../../shared/contract/picks.ts'
import type { Picks } from '../../shared/contract/picks.ts'
import type { MorningCheckLead } from '../../shared/contract/today.ts'
import type { EndSlot } from '../routines/results.ts'

/** The run's picks, once: a re-delivered end inserts nothing, and a row is never changed after. */
export const picksInsert = (db: D1Database, slot: Pick<EndSlot, 'slot_key' | 'local_date'>, runId: string, leads: readonly MorningCheckLead[], picks: Picks, nowMs: number): D1PreparedStatement =>
  db.prepare('INSERT INTO today_picks (slot_key, local_date, run_id, leads_json, picks_json, created_at_ms) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (slot_key) DO NOTHING')
    .bind(slot.slot_key, slot.local_date, runId, JSON.stringify(leads), JSON.stringify(picks), nowMs)

/** The picks a run stored, or null when it stored none. A stored row that doesn't parse throws. */
export async function storedPicks(db: D1Database, slotKey: string): Promise<Picks | null> {
  const row = await db.prepare('SELECT picks_json FROM today_picks WHERE slot_key = ?').bind(slotKey).first<{ picks_json: string }>()
  return row === null ? null : PicksSchema.parse(JSON.parse(row.picks_json))
}
