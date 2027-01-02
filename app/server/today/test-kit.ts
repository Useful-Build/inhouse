import { env } from 'cloudflare:workers'
import type { TurnEndPayload } from '../do/brand-agent/ports.ts'
import type { DueTask } from '../do/brand-agent/scheduler.ts'
import { routineEnd } from '../routines/end.ts'
import { endTaskId } from '../routines/keys.ts'
import { FakeScheduler } from '../routines/test-kit.ts'
import { quietStock } from '../stock/testing/support.ts'
import type { ToolInfo } from '../../hub/index/contract.ts'

const db = env.DB
export const ROUTINE = 'routine-morning-check'
export const DAY = '2026-06-01'

export const hubTool = (name: string, connector: string): ToolInfo => ({ name, connector, description: 'x', inputSchema: {} })
export const tool = (connector: string): ToolInfo => hubTool('orders_list', connector)
export const hubWith = (tools: ToolInfo[]) => ({ listTools: async () => ({ ok: true as const, value: tools }) })
/** The store's reads a complete check makes: one for each of its areas (products_search reads the stock too). */
export const STORE_READS = ['orders_search', 'products_search', 'refunds_search', 'returns_search'] as const
export const STORE_TOOLS: ToolInfo[] = STORE_READS.map(name => ({ ...tool('shopify'), name }))
export const SHOPIFY = hubWith(STORE_TOOLS)
/** Records a turn's allowed store reads, from call `from` on. */
export const storeCalls = (turnId: string, chatId: string, reads: readonly string[] = STORE_READS, from = 0) => storeCallRows(turnId, chatId, reads, from).run()
const storeCallRows = (turnId: string, chatId: string, reads: readonly string[], from: number) => db.prepare(
  `INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms)
   SELECT ?, ? + key, ?, 'm_system', 'pre', 'mcp__apps__' || value, 'allow', 1, 'x', 1 FROM json_each(?)`).bind(turnId, from, chatId, JSON.stringify(reads))

export let n = 0
/** A slot of the morning check: its own turn (with every store area read, so a `complete` result stands, or the hub calls `calls` names, in order), made with `toolsOff` left out. A scheduled slot's key is per local date and time, so a second one in a test names its own `time`. */
export async function addSlot(over: SlotOver) {
  const { rows, ...slot } = slotRows(over)
  await db.batch(rows)
  // The check's own stock reads ended, with nothing sold: a test of low stock reads its own (server/stock/testing).
  await quietStock(over.claimed)
  return slot
}

type SlotOver = { state?: string; failure?: string | null; claimed: number; kind?: 'scheduled' | 'manual'; time?: string | null; reason?: string | null; text?: string | null; ended?: number | null; localDate?: string; calls?: readonly string[]; toolsOff?: readonly string[] }
/** `addSlot`'s slot and its store reads as statements, for a test that writes many in one batch. It leaves the stock reads out. */
export function slotRows(over: SlotOver) {
  const id = ++n
  const kind = over.kind ?? 'scheduled'
  const time = over.time === undefined ? (kind === 'scheduled' ? '06:00' : null) : over.time
  const localDate = over.localDate ?? DAY
  const key = kind === 'scheduled' ? `${ROUTINE}|${localDate}|${time}` : `now|${ROUTINE}|key${String(id).padStart(8, '0')}`
  const turnId = `t_today_${id}`
  const chatId = `rc_today${id}`
  const slot = db.prepare(
    `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, reason, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms, failure, result_text, ended_at_ms, turn_id)
     VALUES (?, ?, ?, ?, ?, 'America/New_York', ?, ?, ?, ?, ?, ?, 'p', ?, 1, 'm_system', ?, ?, ?, ?, ?)`,
  ).bind(key, ROUTINE, kind, localDate, time, over.claimed, over.claimed + 600_000, over.state ?? 'started', over.reason ?? null, chatId, `rs_today${id}`, JSON.stringify(over.toolsOff?.length ? { toolsOff: over.toolsOff } : {}), over.claimed, over.failure ?? null, over.text ?? null, over.ended ?? null, turnId)
  const reads = over.calls === undefined
    ? [storeCallRows(turnId, chatId, STORE_READS, 0)]
    : over.calls.map((name, i) => db.prepare("INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES (?, ?, ?, 'm_system', 'PreToolUse', ?, 'allow', 1, 'x', ?)")
      .bind(turnId, i, chatId, `mcp__apps__${name}`, over.claimed + i))
  return { key, turnId, runId: `r_today_${id}`, chatId, claimed: over.claimed, rows: [slot, ...reads] }
}

/** The end of a slot's turn, through the real `routineEnd`. */
export const deliverEnd = (
  s: { key: string; turnId: string; runId: string }, structured: unknown, nowMs: number,
  over: { hub: { listTools: () => Promise<unknown> }; connections: { listConnections: () => Promise<unknown> }; end?: Partial<TurnEndPayload>; d1?: D1Database; scheduler?: FakeScheduler; delivery?: object },
) => {
  const payload: TurnEndPayload = { turnId: s.turnId, runId: s.runId, chatId: 'c', outcome: 'done', failure: null, structuredOutput: structured, ...over.end }
  const task: DueTask = { id: endTaskId(s.key), kind: 'routine-end', gen: 1, dueAtMs: nowMs, payload, attempts: 0 }
  return routineEnd(task, { nowMs, env: { DB: over.d1 ?? db, HUB: over.hub, HUB_CONNECT: over.connections, HUB_DELIVERY: over.delivery } as unknown as Env, scheduler: over.scheduler ?? new FakeScheduler(), agent: { changed: () => {}, flushTurn: async () => true } })
}
