// The day's picks as stored (migration 0912): one row per valid run of the morning check, written in its end batch and
// read back by route 57 for the run Today shows; and the connections' tools the picks may ask about. The sets are built once (shared/day-picks.ts), so a refresh never
// deals new ones.
import { PicksReadSchema } from '../../shared/contract/picks.ts'
import type { Picks } from '../../shared/contract/picks.ts'
import type { MorningCheckLead } from '../../shared/contract/today.ts'
import { STARTER_TOOLS } from '../../shared/picks.ts'
import type { CustomTool } from '../../shared/picks.ts'
import { plainAnswer } from '../../shared/rpc-answer.ts'
import type { ConnectGateway } from '../../hub/index/contract.ts'
import { HubConnectionSchema } from '../db/tool-connections.ts'
import type { EndSlot } from '../routines/results.ts'
import type { BrandConnection } from './coverage.ts'

/** The run's picks, once: a re-delivered end inserts nothing, and a row is never changed after (backups copy it once). */
export const picksInsert = (db: D1Database, slot: Pick<EndSlot, 'slot_key' | 'local_date'>, runId: string, leads: readonly MorningCheckLead[], picks: Picks, nowMs: number): D1PreparedStatement =>
  db.prepare('INSERT INTO today_picks (slot_key, local_date, run_id, leads_json, picks_json, created_at_ms) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (slot_key) DO NOTHING')
    .bind(slot.slot_key, slot.local_date, runId, JSON.stringify(leads), JSON.stringify(picks), nowMs)

/** The key of a run's picks dealt again with the sales change once the day's figures are in: a row of its own. */
const salesDealKey = (slotKey: string) => `${slotKey}#sales`

/**
 * A run's picks dealt again with the sales change (figures-task.ts `repickWithSales`), beside its own row and only while
 * that row is the run's: inserted once, never changed, so the table stays insert-only.
 */
export const salesDealInsert = (db: D1Database, slotKey: string, runId: string, leads: readonly MorningCheckLead[], picks: Picks, nowMs: number): D1PreparedStatement =>
  db.prepare(
    `INSERT INTO today_picks (slot_key, local_date, run_id, leads_json, picks_json, created_at_ms)
      SELECT ?, local_date, run_id, ?, ?, ? FROM today_picks WHERE slot_key = ? AND run_id = ? ON CONFLICT (slot_key) DO NOTHING`,
  ).bind(salesDealKey(slotKey), JSON.stringify(leads), JSON.stringify(picks), nowMs, slotKey, runId)

/**
 * The picks a run stored (dealt again with the sales change when they were), or null when it stored none (or none this
 * build can draw: `PicksReadSchema`, for a rollback). A stored row that doesn't parse throws.
 */
export async function storedPicks(db: D1Database, slotKey: string): Promise<Picks | null> {
  const row = await db.prepare('SELECT picks_json FROM today_picks WHERE slot_key IN (?1, ?2) ORDER BY slot_key = ?2 DESC LIMIT 1')
    .bind(slotKey, salesDealKey(slotKey)).first<{ picks_json: string }>()
  return row === null ? null : PicksReadSchema.parse(JSON.parse(row.picks_json))
}

/** A connection the server can read now: its hub account id and the vendor logo its exact address earns, if any. */
export interface ReadableConnection { accountId: string; logo: string | null }

/**
 * The brand's connections (everyone's: one person's never feeds the brand's check or picks), each with the logo its
 * exact address earns (the same one Tools shows) and whether the server can read it now: live, not paused and with at
 * least one read tool the agent is offered. One that can't be read says why when the hub's state names it (a paused
 * connection is paused, whatever else it waits on). An entry the hub couldn't read counts as neither. A failed list
 * throws, so the end is retried, as a failed tool list does.
 */
export async function brandConnections(hub: Pick<ConnectGateway, 'listConnections'>, requestId: string): Promise<BrandConnection[]> {
  // Copied and released at once (shared/rpc-answer.ts): this runs inside BrandAgent (routine-end).
  const answer = plainAnswer(await hub.listConnections({ kind: 'server', job: 'morning-check', requestId }))
  if (!answer.ok) throw new Error(`morning check: the hub's connection list failed (${answer.error.code})`)
  return answer.value.flatMap((entry): BrandConnection[] => {
    const parsed = HubConnectionSchema.safeParse(entry)
    if (!parsed.success || parsed.data.owner !== null) return []
    const c = parsed.data
    // A read tool the agent is offered (approved for reading, not hidden), as the hub's own read list asks.
    const reads = c.tools.some(t => t.mode === 'read' && t.hidden === null)
    const why = c.paused ? 'paused' : c.state === 'sign_in_again' || c.state === 'needs_key' ? 'login_expired' : c.state === 'unavailable' ? 'unavailable' : null
    return [{ accountId: c.accountId, logo: c.logo ?? null, readable: c.state === 'live' && !c.paused && reads, why }]
  })
}

/** The brand's connections the server can read now (`brandConnections`), by account and logo. */
export async function readableConnections(hub: Pick<ConnectGateway, 'listConnections'>, requestId: string): Promise<ReadableConnection[]> {
  return readableOf(await brandConnections(hub, requestId))
}
export const readableOf = (connections: readonly BrandConnection[]): ReadableConnection[] =>
  connections.flatMap(c => (c.readable ? [{ accountId: c.accountId, logo: c.logo }] : []))

/** The tools with starter questions among readable connections, by vendor. */
export const starterToolsOf = (connections: readonly ReadableConnection[]): string[] =>
  connections.flatMap(c => (c.logo !== null && (STARTER_TOOLS as readonly string[]).includes(c.logo) ? [c.logo] : []))

/** The tools with starter questions that the brand's connections let the server read now, by vendor. */
export async function readableConnectionTools(hub: Pick<ConnectGateway, 'listConnections'>, requestId: string): Promise<string[]> {
  return starterToolsOf(await readableConnections(hub, requestId))
}

/** D1 binds at most 100 parameters a statement: the custom tools a run's picks ask about are this many at most. */
const CUSTOM_MAX = 90

/**
 * The readable connections no starter table names, as custom tools: each with the name and about line an admin saved
 * for it (the product's copy, never the tool's own descriptions), keyed as New Task reads it (its logo, else its
 * account id). A connection the copy holds no live row for (removed, or its tools left out of the agent's list) has none.
 */
export async function customTools(db: D1Database, connections: readonly ReadableConnection[]): Promise<CustomTool[]> {
  const custom = connections.filter(c => c.logo === null || !(STARTER_TOOLS as readonly string[]).includes(c.logo)).slice(0, CUSTOM_MAX)
  if (custom.length === 0) return []
  const rows = await db.prepare(
    `SELECT account_id, name, about FROM tool_connections WHERE removed IS NULL AND tools_left_out = 0 AND account_id IN (${custom.map(() => '?').join(', ')})`,
  ).bind(...custom.map(c => c.accountId)).all<{ account_id: string; name: string; about: string }>()
  const text = new Map(rows.results.map(r => [r.account_id, r]))
  return custom.flatMap(c => { const t = text.get(c.accountId); return t === undefined ? [] : [{ tool: c.logo ?? c.accountId, name: t.name, about: t.about }] })
}

