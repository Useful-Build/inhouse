// The usage ledger (p3-design section 9 and 12, `UsageLedgerPort`): the brand's monthly cap, every turn's hold and its
// settled cost, in micro-USD integers on D1. Every write is ONE `DB.batch` (one transaction, statements in order, all
// rolled back if one fails: https://developers.cloudflare.com/d1/worker-api/d1-database/, read 2026-11-20) whose first
// conditional UPDATE puts a fresh `stamp` on the month row; the batch's later statements act only where that stamp is
// (`EXISTS ... stamp = ?`), so a write whose guard refused changes nothing else. Each method is idempotent, so the
// BrandAgent retries one whose reply was lost (the batch committed, the answer never arrived) and gets the same result:
// - `reserve` by turn id (`NOT EXISTS` the turn row), answered from the turn row whatever call made it;
// - `extend` by `(turnId, callId)` (the `usage_extends` row a granted extend writes);
// - `close` by that row's `closed` flag, and a no-op once the turn is final;
// - `settle` and `release` by `final = 0`;
// - `openJob` by job id and `closeJob` by the job's state. Job turns change both pools under the month stamp.
// The cap is read from `settings` inside the reserve and extend batches (settings-sql.ts), so a lowered cap refuses at
// once and a raised one clears. Settle books the egress tally only: the runner's `costUsd` is an SDK estimate that
// counts a resumed session's earlier spend (Agent SDK cost tracking, read 2026-11-20:
// https://code.claude.com/docs/en/agent-sdk/cost-tracking), so it's stored beside the bill, never added.
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { StoreUnavailableError } from '../db/sql.ts'
import type { ModelMicro, ReserveInput, UsageLedgerPort } from '../do/brand-agent/ports.ts'
import { TURN_CEILING_MICRO } from '../model/catalog.ts'
import { monthOf, zoneOf } from './month.ts'
import { ALERT_PCT_SQL, CAP_MICRO_SQL, JOB_BUDGET_MICRO_SQL } from './settings-sql.ts'

/** The start hold every turn reserves (the cap gate): $0.25. */
export const START_HOLD_MICRO = 250_000
/** An extend's need is rounded up to this: $0.05. */
export const EXTEND_UNIT_MICRO = 50_000

export type ExtendAnswer = Awaited<ReturnType<UsageLedgerPort['extend']>>

/** The real ledger: the port, plus the runner's cost on `settle` (stored for comparison only). */
export interface UsageLedger extends UsageLedgerPort {
  /** `runnerCostMicro`: the runner's `costUsd` in micro-USD, kept in `runner_cost_micro`, never added to spend. */
  settle(turnId: string, micro: number, nowMs: number, runnerCostMicro?: number | null, byModel?: ModelMicro | null): Promise<void>
}

export interface LedgerDeps {
  db: D1Database
  /** Stamps `usage_extends.at_ms` (extend and close take no time). */
  now?: () => number
}

type Val = string | number | null
type Q = { sql: string; params: Val[] }
const q = (sql: string, ...params: Val[]): Q => ({ sql, params })

type JobBudget = { budget_micro: number; spent_micro: number; state: 'open' | 'closed' }
/** A closed job, or one that can't fit `need` even with none of its holds out but `ownHold`. A missing job row is a bug. */
const jobSpentOut = (jobId: string, job: JobBudget | null, need: number, ownHold = 0) => {
  if (job === null) throw new Error(`usage: no job row for ${jobId} (openJob must run first)`)
  return job.state === 'closed' || job.budget_micro - job.spent_micro - ownHold < need
}
const jobHasRoom = `state = 'open' AND budget_micro - spent_micro - reserved_micro >= ?`
const turnJob = '(SELECT job_id FROM usage_turns WHERE turn_id = ?)'
// Apply the same delta as the successful month write, before its turn row changes. Closed jobs still record actuals.
const jobDelta = (turnId: string, s: string, deltaSql: string, ...params: Val[]): Q =>
  q(`UPDATE usage_jobs SET ${deltaSql}, stamp = ? WHERE job_id = ${turnJob}
     AND EXISTS (SELECT 1 FROM usage_months WHERE stamp = ?)`, ...params, s, turnId, s)

/** The model's ceiling as SQL over `usage_turns.model` (NULL for a model with none, so its extends never pass). */
const CEILING_SQL = `(CASE model ${Object.entries(TURN_CEILING_MICRO).map(([m, c]) => `WHEN '${m.replaceAll("'", "''")}' THEN ${c}`).join(' ')} END)`

/** What `headroom` reads: the month, the turn and its job (the job's columns null for a turn with none). */
type RoomRow = {
  cap_micro: number; spent_micro: number; month_reserved: number; reserved_micro: number; final: number; ceiling: number | null
  job_id: string | null; budget_micro: number | null; job_spent_micro: number | null; job_reserved_micro: number | null; job_state: JobBudget['state'] | null
}
/** `RoomRow` for one turn (bound: its id), with the cap read from settings as it is now (extend refreshes it the same way). */
const ROOM_SQL = `SELECT ${CAP_MICRO_SQL} AS cap_micro, m.spent_micro, m.reserved_micro AS month_reserved, t.reserved_micro, t.final,
    ${CEILING_SQL} AS ceiling, t.job_id, j.budget_micro, j.spent_micro AS job_spent_micro, j.reserved_micro AS job_reserved_micro, j.state AS job_state
  FROM usage_turns t JOIN usage_months m ON m.month = t.month LEFT JOIN usage_jobs j ON j.job_id = t.job_id
  WHERE t.turn_id = ?`
/** The largest need `extend` would grant now (`headroom`): under the cap after every hold, the ceiling and the job, in whole units. */
const roomOf = (t: RoomRow): number => {
  if (t.final || t.ceiling === null) return 0
  let room = Math.min(t.cap_micro - t.spent_micro - t.month_reserved, t.ceiling - t.reserved_micro)
  if (t.job_id !== null) {
    if (t.job_state === null || t.budget_micro === null || t.job_spent_micro === null || t.job_reserved_micro === null) throw new Error(`usage: no job row for ${t.job_id}`)
    room = t.job_state === 'closed' ? 0 : Math.min(room, t.budget_micro - t.job_spent_micro - t.job_reserved_micro)
  }
  return Math.floor(room / EXTEND_UNIT_MICRO) * EXTEND_UNIT_MICRO
}

const isAmount = (v: number) => Number.isSafeInteger(v) && v >= 0
const amount = (what: string, v: number) => {
  if (!isAmount(v)) throw new Error(`usage: ${what} must be a non-negative integer of micro-USD, got ${v}`)
  return v
}
const id = (what: string, v: string) => {
  if (typeof v !== 'string' || v.length === 0 || v.length > 200) throw new Error(`usage: bad ${what}`)
  return v
}

/**
 * A split as stored: null for none. One that isn't exactly the settled cost is a bug upstream, but never a reason to
 * refuse the settle (the gate drops a refused one for good, and with it the bill): logged, and the cost is booked whole
 * under the turn's own model.
 */
const splitJson = (turnId: string, micro: number, byModel: ModelMicro | null): string | null => {
  if (byModel === null) return null
  const parts = Object.values(byModel)
  if (!parts.every(isAmount) || parts.reduce((n, v) => n + v, 0) !== micro) {
    console.error({ event: 'usage_split_dropped', turnId, micro, byModel })
    return null
  }
  return parts.length === 0 ? null : JSON.stringify(byModel)
}

/** The runner's own estimate, stored for comparison only: an unusable one is logged and left out, never a refused settle. */
const runnerCostOf = (turnId: string, runnerCostMicro: number | null): number | null => {
  if (runnerCostMicro === null || isAmount(runnerCostMicro)) return runnerCostMicro
  console.error({ event: 'usage_runner_cost_dropped', turnId, runnerCostMicro })
  return null
}

export function createUsageLedger(deps: LedgerDeps): UsageLedger {
  const { db } = deps
  const now = deps.now ?? (() => Date.now())
  const stamp = () => crypto.randomUUID()

  const batch = async (qs: Q[]): Promise<D1Result[]> => {
    try {
      return await db.batch(qs.map(s => db.prepare(s.sql).bind(...s.params)))
    } catch (err) {
      throw new StoreUnavailableError('usage ledger', err)
    }
  }
  const row = <T>(r: D1Result | undefined): T | null => ((r?.results ?? [])[0] as T | undefined) ?? null

  const tzNow = async (): Promise<string> => {
    let value: unknown = null
    try {
      const r = await db.prepare("SELECT value_json FROM settings WHERE owner = 'brand' AND key = 'g:tz'").first<{ value_json: string }>()
      value = r ? JSON.parse(r.value_json) : null
    } catch (err) {
      throw new StoreUnavailableError('usage ledger', err)
    }
    return zoneOf(value)
  }

  /** Settle's batch: books `microSql` (bound with `microParams`) once, at `final = 0`, and records the first alert crossing. */
  const finalize = async (turnId: string, microSql: string, microParams: Val[], nowMs: number, runnerCost: number | null, modelJson: string | null) => {
    const s = stamp()
    await batch([
      q(`UPDATE usage_months SET spent_micro = spent_micro + ${microSql},
           reserved_micro = reserved_micro - (SELECT reserved_micro FROM usage_turns WHERE turn_id = ?), stamp = ?
         WHERE month = (SELECT month FROM usage_turns WHERE turn_id = ? AND final = 0)`, ...microParams, turnId, s, turnId),
      jobDelta(turnId, s, `spent_micro = spent_micro + ${microSql},
        reserved_micro = reserved_micro - (SELECT reserved_micro FROM usage_turns WHERE turn_id = ?)`, ...microParams, turnId),
      q(`UPDATE usage_turns SET settled_micro = ${microSql}, final = 1, source = 'tally', settled_at_ms = ?, runner_cost_micro = ?, model_micro_json = ?, stamp = ?
         WHERE turn_id = ? AND final = 0 AND EXISTS (SELECT 1 FROM usage_months WHERE stamp = ?)`, ...microParams, nowMs, runnerCost, modelJson, s, turnId, s),
      q(`UPDATE usage_months SET alert_crossed_at_ms = ?
         WHERE stamp = ? AND alert_crossed_at_ms IS NULL AND cap_micro > 0 AND spent_micro * 100 >= cap_micro * ${ALERT_PCT_SQL}`, nowMs, s),
    ])
  }

  return {
    async openJob(input) {
      const jobId = id('job id', input.jobId)
      const rootTurnId = id('root turn id', input.rootTurnId)
      const s = stamp()
      const [, , job] = await batch([
        q(`INSERT INTO usage_jobs (job_id, budget_micro, reserved_micro, spent_micro, state, created_at_ms, stamp)
           SELECT ?, ${JOB_BUDGET_MICRO_SQL}, CASE WHEN final = 0 THEN reserved_micro ELSE 0 END,
             CASE WHEN final = 1 THEN settled_micro ELSE 0 END, 'open', ?, ?
           FROM usage_turns WHERE turn_id = ? AND job_id IS NULL ON CONFLICT (job_id) DO NOTHING`,
          jobId, input.nowMs, s, rootTurnId),
        q(`UPDATE usage_turns SET job_id = ?, stamp = ? WHERE turn_id = ?
           AND EXISTS (SELECT 1 FROM usage_jobs WHERE job_id = ? AND stamp = ?)`, jobId, s, rootTurnId, jobId, s),
        q('SELECT 1 FROM usage_turns WHERE turn_id = ? AND job_id = ?', rootTurnId, jobId),
      ])
      if (!row(job)) throw new Error('usage: job root is missing or linked to another job')
    },

    async closeJob(jobIdIn) {
      const jobId = id('job id', jobIdIn)
      await batch([q(`UPDATE usage_jobs SET state = 'closed', closed_at_ms = ?, stamp = ?
        WHERE job_id = ? AND state = 'open'`, now(), stamp(), jobId)])
    },

    async reserve(t: ReserveInput) {
      const turnId = id('turn id', t.turnId)
      const jobId = t.jobId === undefined ? null : id('job id', t.jobId)
      // route 29 only lets catalogue models through; a model with no ceiling could never extend, so refuse it loudly.
      if (TURN_CEILING_MICRO[t.model] === undefined) throw new Error(`usage: no per-turn ceiling for model ${t.model}`)
      // A zone passed in is the stored value as the start read it: the same `zoneOf` as the ledger's own read.
      const month = monthOf(t.nowMs, t.timeZone === undefined ? await tzNow() : zoneOf(t.timeZone))
      const s = stamp()
      const [, , , , turnResult, monthResult, jobResult, roomResult] = await batch([
        // (1) The month row, its cap refreshed from settings in this transaction.
        q(`INSERT INTO usage_months (month, cap_micro) VALUES (?, ${CAP_MICRO_SQL})
           ON CONFLICT (month) DO UPDATE SET cap_micro = excluded.cap_micro`, month),
        // (2) The hold, only if it fits both pools and the turn holds nothing yet.
        q(`UPDATE usage_months SET last_reserve_micro = ?, reserved_micro = reserved_micro + ?, stamp = ?
           WHERE month = ? AND cap_micro - spent_micro - reserved_micro >= ?
             AND NOT EXISTS (SELECT 1 FROM usage_turns WHERE turn_id = ?)
             AND (? IS NULL OR EXISTS (SELECT 1 FROM usage_jobs WHERE job_id = ? AND ${jobHasRoom}))`,
          START_HOLD_MICRO, START_HOLD_MICRO, s, month, START_HOLD_MICRO, turnId, jobId, jobId, START_HOLD_MICRO),
        // (3) The job hold and the turn row, only under this batch's stamp.
        q(`UPDATE usage_jobs SET reserved_micro = reserved_micro + ?, stamp = ? WHERE job_id = ?
           AND EXISTS (SELECT 1 FROM usage_months WHERE month = ? AND stamp = ?)`, START_HOLD_MICRO, s, jobId, month, s),
        q(`INSERT INTO usage_turns (turn_id, run_id, chat_id, member_id, model, month, reserved_micro, created_at_ms, stamp, job_id, routine_id)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT routine_id FROM routine_slots WHERE chat_id = ?)
           WHERE EXISTS (SELECT 1 FROM usage_months WHERE month = ? AND stamp = ?)`,
          turnId, id('run id', t.runId), id('chat id', t.chatId), id('member id', t.memberId), t.model, month, START_HOLD_MICRO, t.nowMs, s, jobId,
          // The slot owns the chat before its first turn id is known. Resumes share that chat across months.
          t.memberId === SYSTEM_MEMBER_ID ? t.chatId : null, month, s),
        q('SELECT reserved_micro, job_id FROM usage_turns WHERE turn_id = ?', turnId),
        q('SELECT cap_micro, spent_micro FROM usage_months WHERE month = ?', month),
        q('SELECT budget_micro, spent_micro, state FROM usage_jobs WHERE job_id = ?', jobId),
        // (4) The room the hold leaves, as `headroom` would answer it next.
        q(ROOM_SQL, turnId),
      ])
      const turn = row<{ reserved_micro: number; job_id: string | null }>(turnResult)
      if (turn) {
        if (jobId !== null && turn.job_id !== jobId) throw new Error('usage: turn reserved for a different job')
        const room = row<RoomRow>(roomResult)
        if (!room) throw new Error('usage: the turn row has no month after its reserve')
        return { reservedMicro: turn.reserved_micro, roomMicro: roomOf(room) }
      }
      if (jobId !== null && jobSpentOut(jobId, row<JobBudget>(jobResult), START_HOLD_MICRO)) return { refused: 'job_budget' }
      const m = row<{ cap_micro: number; spent_micro: number }>(monthResult)
      if (!m) throw new Error('usage: the month row is missing after its upsert')
      // Refused: `no_limit` when nobody has set a limit (it was never reached), `cap_reached` when the start hold can't
      // fit even with no other hold; else others' holds (`budget_busy`).
      if (m.cap_micro <= 0) return { refused: 'no_limit' as const }
      return { refused: m.cap_micro - m.spent_micro < START_HOLD_MICRO ? 'cap_reached' as const : 'budget_busy' as const }
    },

    async extend(turnIdIn, callIdIn, needIn): Promise<ExtendAnswer> {
      const turnId = id('turn id', turnIdIn)
      const callId = id('call id', callIdIn)
      if (amount('need', needIn) === 0) throw new Error('usage: an extend needs a positive amount')
      const need = Math.ceil(needIn / EXTEND_UNIT_MICRO) * EXTEND_UNIT_MICRO
      const s = stamp()
      const [, , , , , turnResult] = await batch([
        q(`UPDATE usage_months SET cap_micro = ${CAP_MICRO_SQL} WHERE month = (SELECT month FROM usage_turns WHERE turn_id = ?)`, turnId),
        q(`UPDATE usage_months SET reserved_micro = reserved_micro + ?, stamp = ?
           WHERE month = (SELECT month FROM usage_turns WHERE turn_id = ? AND final = 0)
             AND cap_micro - spent_micro - reserved_micro >= ?
             AND (SELECT reserved_micro + ? <= ${CEILING_SQL} FROM usage_turns WHERE turn_id = ?)
             AND NOT EXISTS (SELECT 1 FROM usage_extends WHERE turn_id = ? AND call_id = ?)
             AND (${turnJob} IS NULL OR EXISTS (SELECT 1 FROM usage_jobs WHERE job_id = ${turnJob} AND ${jobHasRoom}))`,
          need, s, turnId, need, need, turnId, turnId, callId, turnId, turnId, need),
        jobDelta(turnId, s, 'reserved_micro = reserved_micro + ?', need),
        q(`UPDATE usage_turns SET reserved_micro = reserved_micro + ?, stamp = ?
           WHERE turn_id = ? AND EXISTS (SELECT 1 FROM usage_months WHERE stamp = ?)`, need, s, turnId, s),
        q(`INSERT INTO usage_extends (turn_id, call_id, need_micro, at_ms)
           SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM usage_months WHERE stamp = ?)`, turnId, callId, need, now(), s),
        q(`SELECT t.reserved_micro, t.final, ${CEILING_SQL} AS ceiling, m.cap_micro, m.spent_micro,
             EXISTS (SELECT 1 FROM usage_extends e WHERE e.turn_id = t.turn_id AND e.call_id = ?) AS granted,
             t.job_id, j.budget_micro, j.spent_micro AS job_spent_micro, j.state AS job_state
           FROM usage_turns t JOIN usage_months m ON m.month = t.month LEFT JOIN usage_jobs j ON j.job_id = t.job_id
           WHERE t.turn_id = ?`, callId, turnId),
      ])
      const t = row<{ reserved_micro: number; final: number; ceiling: number | null; cap_micro: number; spent_micro: number; granted: number;
        job_id: string | null; budget_micro: number; job_spent_micro: number; job_state: JobBudget['state'] | null }>(turnResult)
      if (!t) throw new Error('usage: extend for a turn that holds nothing')
      const ledgerHold = t.final ? 0 : t.reserved_micro
      if (t.granted) return { ok: true, ledgerHold }
      // A final turn takes no more money: answered as its budget being spent.
      if (t.final) return { refused: 'turn_budget', ledgerHold }
      const job = t.job_state === null ? null : { state: t.job_state, budget_micro: t.budget_micro, spent_micro: t.job_spent_micro }
      if (t.job_id !== null && jobSpentOut(t.job_id, job, need, ledgerHold)) return { refused: 'job_budget', ledgerHold }
      // `cap_reached` when the need can't fit even after every other turn's hold ends (only this turn's own hold and the
      // spend stand in its way); `held` when others' holds are what block it (they may finish). Orchestrator's call, #154 r1.
      // A limit can be reset while a turn runs: that is no limit, not a limit reached.
      if (t.cap_micro <= 0) return { refused: 'no_limit', ledgerHold }
      if (t.cap_micro - t.spent_micro - t.reserved_micro < need) return { refused: 'cap_reached', ledgerHold }
      if (t.ceiling === null || t.reserved_micro + need > t.ceiling) return { refused: 'turn_budget', ledgerHold }
      return { refused: 'held', ledgerHold }
    },

    async headroom(turnIdIn) {
      const turnId = id('turn id', turnIdIn)
      // The same pools `extend` checks.
      const t = await db.prepare(ROOM_SQL).bind(turnId).first<RoomRow>()
        .catch((err: unknown) => { throw new StoreUnavailableError('usage ledger', err) })
      if (!t) throw new Error('usage: headroom for a turn that holds nothing')
      return roomOf(t)
    },

    async close(turnIdIn, callIdIn, actualIn, holdIn) {
      const turnId = id('turn id', turnIdIn)
      const callId = id('call id', callIdIn)
      const actual = amount('actual', actualIn)
      const hold = amount('hold', holdIn)
      const s = stamp()
      // The hold only ever shrinks here: a close never raises a turn's money past what a cap-checked extend granted.
      const delta = '(SELECT MIN(?, reserved_micro) - reserved_micro FROM usage_turns WHERE turn_id = ?)'
      const [beforeResult, monthWrite, , , , turnResult] = await batch([
        q('SELECT reserved_micro FROM usage_turns WHERE turn_id = ?', turnId),
        q(`UPDATE usage_months SET reserved_micro = reserved_micro + ${delta}, stamp = ?
           WHERE month = (SELECT month FROM usage_turns WHERE turn_id = ? AND final = 0)
             AND NOT EXISTS (SELECT 1 FROM usage_extends WHERE turn_id = ? AND call_id = ? AND closed = 1)`,
          hold, turnId, s, turnId, turnId, callId),
        jobDelta(turnId, s, `reserved_micro = reserved_micro + ${delta}`, hold, turnId),
        q(`UPDATE usage_turns SET reserved_micro = MIN(?, reserved_micro), stamp = ?
           WHERE turn_id = ? AND EXISTS (SELECT 1 FROM usage_months WHERE stamp = ?)`, hold, s, turnId, s),
        q(`INSERT INTO usage_extends (turn_id, call_id, need_micro, actual_micro, closed, at_ms)
           SELECT ?, ?, 0, ?, 1, ? WHERE EXISTS (SELECT 1 FROM usage_months WHERE stamp = ?)
           ON CONFLICT (turn_id, call_id) DO UPDATE SET actual_micro = excluded.actual_micro, closed = 1`, turnId, callId, actual, now(), s),
        q('SELECT reserved_micro, final FROM usage_turns WHERE turn_id = ?', turnId),
      ])
      const before = row<{ reserved_micro: number }>(beforeResult)
      const t = row<{ reserved_micro: number; final: number }>(turnResult)
      if (!t || !before) throw new Error('usage: close for a turn that holds nothing')
      if ((monthWrite?.meta.changes ?? 0) > 0 && hold > before.reserved_micro) {
        console.warn({ event: 'usage_close_hold_above_ledger', turnId, holdMicro: hold, ledgerHold: before.reserved_micro })
      }
      return { ledgerHold: t.final ? 0 : t.reserved_micro }
    },

    async settle(turnIdIn, micro, nowMs, runnerCostMicro = null, byModel = null) {
      const turnId = id('turn id', turnIdIn)
      amount('settled cost', micro)
      const known = await db.prepare('SELECT 1 AS one FROM usage_turns WHERE turn_id = ?').bind(turnId).first().catch((err: unknown) => {
        throw new StoreUnavailableError('usage ledger', err)
      })
      if (!known) {
        // A turn whose reserve was refused (or never made) holds nothing; booking a cost for it would lose that cost.
        if (micro > 0) throw new Error('usage: settle with a cost for a turn that holds nothing')
        return
      }
      await finalize(turnId, '?', [micro], nowMs, runnerCostOf(turnId, runnerCostMicro), splitJson(turnId, micro, byModel))
    },

    async release(turnIdIn, nowMs) {
      const turnId = id('turn id', turnIdIn)
      // A call extended and not closed would be booked at $0 and its cost lost: refuse. (A call admitted without an extend
      // is invisible here: the port's doc says release is only for a turn with no call open.)
      // A final turn's release is a no-op whatever its rows say.
      const open = await db.prepare(`SELECT COUNT(*) AS n FROM usage_extends WHERE turn_id = ? AND closed = 0
          AND EXISTS (SELECT 1 FROM usage_turns WHERE turn_id = ? AND final = 0)`).bind(turnId, turnId).first<{ n: number }>()
        .catch((err: unknown) => { throw new StoreUnavailableError('usage ledger', err) })
      if ((open?.n ?? 0) > 0) throw new Error('usage: release with a call still open (close it first)')
      // Settle with what the tally holds: the closed calls' actual costs (none for a turn cancelled before any call).
      await finalize(turnId, '(SELECT COALESCE(SUM(actual_micro), 0) FROM usage_extends WHERE turn_id = ? AND closed = 1)', [turnId], nowMs, null, null)
    },
  }
}
