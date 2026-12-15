// The day's picks as stored (migration 0912): one row per valid run of the morning check, written in its end batch and
// read back by route 57 for the run Today shows; and the connections' tools the picks may ask about. The sets are built once (shared/day-picks.ts), so a refresh never
// deals new ones.
import { PicksReadSchema } from '../../shared/contract/picks.ts'
import type { Picks } from '../../shared/contract/picks.ts'
import type { MorningCheckLead } from '../../shared/contract/today.ts'
import { STARTER_TOOLS } from '../../shared/picks.ts'
import { plainAnswer } from '../../shared/rpc-answer.ts'
import type { ConnectGateway } from '../../hub/index/contract.ts'
import { HubConnectionSchema } from '../db/tool-connections.ts'
import type { EndSlot } from '../routines/results.ts'

/** The run's picks, once: a re-delivered end inserts nothing, and a row is never changed after. */
export const picksInsert = (db: D1Database, slot: Pick<EndSlot, 'slot_key' | 'local_date'>, runId: string, leads: readonly MorningCheckLead[], picks: Picks, nowMs: number): D1PreparedStatement =>
  db.prepare('INSERT INTO today_picks (slot_key, local_date, run_id, leads_json, picks_json, created_at_ms) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (slot_key) DO NOTHING')
    .bind(slot.slot_key, slot.local_date, runId, JSON.stringify(leads), JSON.stringify(picks), nowMs)

/**
 * The picks a run stored, or null when it stored none (or none this build can draw: `PicksReadSchema`, for a rollback).
 * A stored row that doesn't parse throws.
 */
export async function storedPicks(db: D1Database, slotKey: string): Promise<Picks | null> {
  const row = await db.prepare('SELECT picks_json FROM today_picks WHERE slot_key = ?').bind(slotKey).first<{ picks_json: string }>()
  return row === null ? null : PicksReadSchema.parse(JSON.parse(row.picks_json))
}

/**
 * The tools with starter questions that the brand's connections let the server read now, by vendor: the logo the
 * connection's exact address earns (the same one Tools shows), on a connection that is everyone's (one person's never
 * feeds the brand's picks), live, not paused and with at least one read tool the agent is offered. An entry the hub couldn't read counts as not readable. A failed list
 * throws, so the end is retried, as a failed tool list does.
 */
export async function readableConnectionTools(hub: Pick<ConnectGateway, 'listConnections'>, requestId: string): Promise<string[]> {
  // Copied and released at once (shared/rpc-answer.ts): this runs inside BrandAgent (routine-end).
  const answer = plainAnswer(await hub.listConnections({ kind: 'server', job: 'morning-check', requestId }))
  if (!answer.ok) throw new Error(`morning check: the hub's connection list failed (${answer.error.code})`)
  return answer.value.flatMap(entry => {
    const c = HubConnectionSchema.safeParse(entry)
    // A read tool the agent is offered (approved for reading, not hidden), as the hub's own read list asks.
    const reads = c.success && c.data.tools.some(t => t.mode === 'read' && t.hidden === null)
    const logo = c.success && reads && c.data.owner === null && c.data.state === 'live' && !c.data.paused ? c.data.logo : undefined
    return logo !== undefined && (STARTER_TOOLS as readonly string[]).includes(logo) ? [logo] : []
  })
}
