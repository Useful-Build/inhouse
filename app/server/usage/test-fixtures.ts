// Fixtures for the usage tests (server/usage/*.test.ts, in the Workers runtime). Never imported by the Worker.
import { env } from 'cloudflare:workers'

export const db = env.DB

/** A wall clock in November 2026 (Europe/London, GMT): every fixture turn lands in month `2026-11`. */
export const NOV = Date.UTC(2026, 10, 15, 12, 0, 0)
export const MONTH = '2026-11'

/** Stores a brand setting as the settings store would (`value_json` holds the JSON of the value). */
export async function setSetting(key: string, value: unknown): Promise<void> {
  await db.prepare(`INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id)
    VALUES ('brand', ?, ?, 1, 1, 'm_system', 'req-test') ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json, rev = rev + 1`)
    .bind(key, JSON.stringify(value)).run()
}

/** No ledger rows (the pool's included), no gate row, no paused notice, no settings; the zone `Europe/London` and the cap given (`null`: none). */
export async function resetUsage(cap: string | null, tz = 'Europe/London'): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM usage_extends'),
    db.prepare('DELETE FROM usage_turns'),
    db.prepare('DELETE FROM usage_calls'),
    db.prepare('DELETE FROM usage_jobs'),
    db.prepare('DELETE FROM usage_months'),
    db.prepare('DELETE FROM usage_pool_days'),
    db.prepare('DELETE FROM proactive_gate'),
    db.prepare("DELETE FROM notices WHERE template = 'proactive_paused'"),
    db.prepare('DELETE FROM settings'),
  ])
  await setSetting('g:tz', tz)
  if (cap !== null) await setSetting('s:cap', cap)
}

export interface MonthRow { cap_micro: number; reserved_micro: number; spent_micro: number; alert_crossed_at_ms: number | null }
export const monthRow = async (month = MONTH): Promise<MonthRow | null> =>
  db.prepare('SELECT cap_micro, reserved_micro, spent_micro, alert_crossed_at_ms FROM usage_months WHERE month = ?').bind(month).first<MonthRow>()

export interface TurnRow { reserved_micro: number; settled_micro: number; final: number; runner_cost_micro: number | null; month: string }
export const turnRow = async (turnId: string): Promise<TurnRow | null> =>
  db.prepare('SELECT reserved_micro, settled_micro, final, runner_cost_micro, month FROM usage_turns WHERE turn_id = ?').bind(turnId).first<TurnRow>()

/**
 * A D1 whose next batch commits and then throws (the reply was lost), when `loseNext()` was called before it. Every
 * other call goes to the real database.
 */
export function lossyDb(real: D1Database = db): { db: D1Database; loseNext: () => void; lost: () => number } {
  let lose = false
  let lost = 0
  const wrapped = new Proxy(real, {
    get(target, prop) {
      if (prop === 'batch') {
        return async (stmts: D1PreparedStatement[]) => {
          const result = await target.batch(stmts)
          if (lose) {
            lose = false
            lost++
            throw new Error('fixture: the batch committed and its reply was lost')
          }
          return result
        }
      }
      const v = Reflect.get(target, prop, target) as unknown
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
    },
  })
  return { db: wrapped, loseNext: () => { lose = true }, lost: () => lost }
}

/** A turn's reserve input on Sonnet 5.5 (ceiling $14.68) at `NOV`. */
export const turnIn = (turnId: string, o: Partial<{ model: string; chatId: string; memberId: string; nowMs: number }> = {}) => ({
  turnId, runId: `r_${turnId}`, chatId: o.chatId ?? `c_${turnId}`, memberId: o.memberId ?? 'm_ada', model: o.model ?? 'claude-sonnet-5-5', nowMs: o.nowMs ?? NOV,
})

// ---------- Stage 1 M5-L: the proactive pool ----------

/** Writes the gate row (N54) as M5-S would: on with `budgetMicro`, or off. `budget_set_by` is an Admin's id. */
export async function setGate(o: { enabled: boolean; budgetMicro: number | null }): Promise<void> {
  await db.prepare(`INSERT INTO proactive_gate (id, enabled, epoch, budget_micro, budget_set_by, quiet_from, quiet_to, brief_at, rev, updated_by, updated_at_ms)
    VALUES (1, ?, 0, ?, ?, '20:00', '07:00', '07:30', 1, 'm_admin', 1)
    ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled, budget_micro = excluded.budget_micro, budget_set_by = excluded.budget_set_by, rev = rev + 1`)
    .bind(o.enabled ? 1 : 0, o.budgetMicro, o.budgetMicro === null ? null : 'm_admin').run()
}

export interface PoolDayRow { reserved_micro: number; spent_micro: number }
export const dayRow = async (day: string): Promise<PoolDayRow | null> =>
  db.prepare('SELECT reserved_micro, spent_micro FROM usage_pool_days WHERE day = ?').bind(day).first<PoolDayRow>()

/** A background turn's reserve input: `turnIn` plus the pool. */
export const poolTurnIn = (turnId: string, o: Partial<{ nowMs: number; urgent: boolean; ceilingMicro: number; holdMicro: number; model: string }> = {}) => ({
  ...turnIn(turnId, { nowMs: o.nowMs, model: o.model, memberId: 'm_system' }),
  pool: { urgent: o.urgent ?? false },
  ...(o.ceilingMicro === undefined ? {} : { ceilingMicro: o.ceilingMicro }),
  ...(o.holdMicro === undefined ? {} : { holdMicro: o.holdMicro }),
})

/** Every row the ledger writes, as text, for "nothing changed" comparisons. */
export async function ledgerSnapshot(): Promise<string> {
  const out: unknown[] = []
  for (const sql of [
    'SELECT month, cap_micro, reserved_micro, spent_micro, alert_crossed_at_ms FROM usage_months ORDER BY month',
    'SELECT turn_id, month, reserved_micro, settled_micro, final, ceiling_micro, pool_day FROM usage_turns ORDER BY turn_id',
    'SELECT turn_id, call_id, need_micro, actual_micro, closed FROM usage_extends ORDER BY turn_id, call_id',
    'SELECT day, reserved_micro, spent_micro FROM usage_pool_days ORDER BY day',
    'SELECT call_id, month, pool_day, reserved_micro, settled_micro, state FROM usage_calls ORDER BY call_id',
    "SELECT id, at_ms FROM notices WHERE template = 'proactive_paused' ORDER BY id",
  ]) out.push((await db.prepare(sql).all()).results)
  return JSON.stringify(out)
}

/**
 * A D1 whose next batch fails between two of its writes: a statement that breaks a CHECK is put in at `at` (1 = after the
 * first statement), so the batch rolls back whole. Every other call goes to the real database.
 */
export function failingDb(real: D1Database = db): { db: D1Database; failNextAt: (at: number) => void; size: () => number } {
  let at: number | null = null
  let size = 0
  const wrapped = new Proxy(real, {
    get(target, prop) {
      if (prop === 'batch') {
        return async (stmts: D1PreparedStatement[]) => {
          size = stmts.length
          if (at === null) return target.batch(stmts)
          const i = Math.min(at, stmts.length)
          at = null
          const breaker = target.prepare("INSERT INTO usage_pool_days (day) VALUES ('not a day')")
          return target.batch([...stmts.slice(0, i), breaker, ...stmts.slice(i)])
        }
      }
      const v = Reflect.get(target, prop, target) as unknown
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
    },
  })
  return { db: wrapped, failNextAt: n => { at = n }, size: () => size }
}
