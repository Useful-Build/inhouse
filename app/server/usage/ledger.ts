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
//
// Stage 1 M5-L (N58), the proactive pool: a background turn (`ReserveInput.pool`) and a triage call (`reserveCall`) book to
// a second month row, `<YYYY-MM>:proactive` (pool.ts), whose cap is read from `proactive_gate` in the same batch and is 0
// while the switch or the build is off (settings-sql.ts `poolCapMicroSql`). Chat's row is another row, so nothing the pool
// does moves chat's answers. The pool's pace is a day row (`usage_pool_days`, the brand-local day fixed at reserve and kept
// on the turn or call), checked in the same guarded UPDATE as the month. A pool refusal is never chat's `cap_reached`:
// `budget_month` when the month can't take the hold (also while the cap is 0: the switch's own `proactive_off` is the
// gate's answer before the ledger is asked), `budget_day` past 3 times the day's share, `pace` past 80% of it for work
// that isn't urgent, `budget_busy` when only other holds stand in the way. A background turn's own ceiling
// (`usage_turns.ceiling_micro`, a run's $1 by default) caps its extends below the model's. Triage calls are their own
// journal (`usage_calls`): held at their bounded worst case, then settled from usage, charged at the bound when the
// outcome is unclear, released only when proven unsent; a call held past 10 minutes is charged at its bound by
// `settleStaleCalls` (the proactive tick runs it). The month's budget reached gives one Admins notice a month
// (`proactive_paused`, `pp_<month>`), written in the batch that found it: a refused reserve, or a settle, release, call end
// or stale-call charge whose spend left this month's pool unable to take a start hold.
import { PROACTIVE_QUOTAS } from '../../shared/contract/proactive.ts'
import { StoreUnavailableError } from '../db/sql.ts'
import type { PoolRefusal, ReserveInput, UsageLedgerPort } from '../do/brand-agent/ports.ts'
import { TURN_CEILING_MICRO } from '../model/catalog.ts'
import { checkNotice } from '../notices/store.ts'
import { NOTICE_TEMPLATES } from '../notices/templates.ts'
import { dateOf, daysIn, monthOf, zoneOf } from './month.ts'
import { DAY_STOP_TIMES, HELD_CALL_STALE_MS, PACE_PCT, dayRefusal, daysInSql, isCalendarMonthSql, poolKeyOf } from './pool.ts'
import { ALERT_PCT_SQL, CAP_MICRO_SQL, JOB_BUDGET_MICRO_SQL, poolCapMicroSql } from './settings-sql.ts'

/** The start hold every turn reserves (the cap gate): $0.25. */
export const START_HOLD_MICRO = 250_000
/** An extend's need is rounded up to this: $0.05. */
export const EXTEND_UNIT_MICRO = 50_000

export type ExtendAnswer = Awaited<ReturnType<UsageLedgerPort['extend']>>

/** A triage call's reserve (N58, N61): its bounded worst case, held against the pool's month and day. */
export interface PoolCallInput {
  callId: string
  nowMs: number
  /** The call's bounded worst case in micro-USD (N61). */
  holdMicro: number
  /** The check is urgent: past 80% of the day's share still admits it. */
  urgent: boolean
}
export type PoolCallAnswer = { reservedMicro: number } | { refused: 'budget_busy' | PoolRefusal }

/** The triage calls' journal (`usage_calls`, N58). Every method is idempotent by call id; each write is one batch. */
export interface PoolCallsLedger {
  /** Hold the call's bound on the pool, idempotent by call id (a retry is answered from the call row). */
  reserveCall(c: PoolCallInput): Promise<PoolCallAnswer>
  /** Book the call's cost from its usage; a no-op once the call is settled or released. */
  settleCall(callId: string, micro: number, nowMs: number): Promise<void>
  /** The outcome is unclear after the request left: book the call at its held bound. A no-op once settled or released. */
  settleCallAtBound(callId: string, nowMs: number): Promise<void>
  /** Only for a call proven unsent: book $0 and give its hold back. A no-op once settled or released, or for no row. */
  releaseCall(callId: string, nowMs: number): Promise<void>
  /** Every call still held after 10 minutes is booked at its bound, in one batch. Answers how many. */
  settleStaleCalls(nowMs: number): Promise<{ settled: number }>
}

/** The real ledger: the port, plus the runner's cost on `settle` (stored for comparison only), plus the pool's calls. */
export interface UsageLedger extends UsageLedgerPort, PoolCallsLedger {
  /** `runnerCostMicro`: the runner's `costUsd` in micro-USD, kept in `runner_cost_micro`, never added to spend. */
  settle(turnId: string, micro: number, nowMs: number, runnerCostMicro?: number | null): Promise<void>
}

export interface LedgerDeps {
  db: D1Database
  /**
   * The build half of Proactive's switch (`proactiveBuildOn`, server/proactive/switch.ts). Absent or false: the pool's cap
   * is 0, so no background turn or triage call can be reserved or extended, whatever `proactive_gate` says.
   */
  proactiveBuild?: boolean
  /** Stamps `usage_extends.at_ms` (extend and close take no time). */
  now?: () => number
  /** A fresh batch stamp; random by default. */
  stamp?: () => string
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
/** The turn's ceiling: the lower of its own (`ceiling_micro`, a background run's $1) and the model's; NULL with no model ceiling. */
const TURN_CEILING_SQL = `(CASE WHEN ceiling_micro IS NULL THEN ${CEILING_SQL} ELSE MIN(ceiling_micro, ${CEILING_SQL}) END)`

const turnPoolDay = '(SELECT pool_day FROM usage_turns WHERE turn_id = ?)'
// The same delta on the turn's pool day as on its month, before its turn row changes (a chat turn has no day: no row).
const dayDelta = (turnId: string, s: string, setSql: string, ...params: Val[]): Q =>
  q(`UPDATE usage_pool_days SET ${setSql}, stamp = ? WHERE day = ${turnPoolDay}
     AND EXISTS (SELECT 1 FROM usage_months WHERE stamp = ?)`, ...params, s, turnId, s)

/**
 * The day rule as SQL inside an UPDATE of `usage_months` (whose refreshed `cap_micro` it reads): the pool day named by the
 * first parameter admits `hold` more (N58). Parameters: day, hold, days, urgent (1 or 0), hold, days.
 */
const DAY_ADMITS_SQL = `EXISTS (SELECT 1 FROM usage_pool_days d WHERE d.day = ?
    AND (d.reserved_micro + d.spent_micro + ?) * ? <= usage_months.cap_micro * ${DAY_STOP_TIMES}
    AND (? = 1 OR (d.reserved_micro + d.spent_micro + ?) * ? * 100 <= usage_months.cap_micro * ${PACE_PCT}))`
const dayAdmitsParams = (day: string, hold: number, days: number, urgent: boolean): Val[] => [day, hold, days, urgent ? 1 : 0, hold, days]

/** The month's-budget notice (N58): fixed words, to the Admins, once a month by its id. Checked against its template once. */
const PAUSED_NOTICE = (() => {
  const n = { id: 'pp_0000-00', audience: 'admins' as const, template: 'proactive_paused', fields: {}, icon: 'monitoring',
    link: { to: 'page' as const, page: 'today' as const }, atMs: 0 }
  const { t, link } = checkNotice(NOTICE_TEMPLATES, n)
  return { icon: n.icon, link: JSON.stringify(link), source: t.source }
})()
/** The paused notice for the brand-local `month` (`YYYY-MM`), written only `WHERE whereSql` holds; once a month by its id. */
const pausedNoticeWhere = (month: string, nowMs: number, whereSql: string, ...whereParams: Val[]): Q =>
  q(`INSERT INTO notices (id, audience, audience_member_id, template, fields_json, body, icon, person_id, at_ms, waiting, link_json, source)
     SELECT ?, 'admins', NULL, 'proactive_paused', '{}', NULL, ?, NULL, ?, 0, ?, ?
     WHERE ${whereSql}
     ON CONFLICT (id) DO NOTHING`,
  `pp_${month}`, PAUSED_NOTICE.icon, nowMs, PAUSED_NOTICE.link, PAUSED_NOTICE.source, ...whereParams)
/**
 * At a reserve: the notice when the request named by `existsSql` left no row (it was refused) because the pool's month
 * can't take its hold and can't take a start hold either, while the pool's cap (refreshed in this batch) is above 0.
 */
const pausedNotice = (month: string, poolKey: string, hold: number, nowMs: number, existsSql: string, rowId: string): Q =>
  pausedNoticeWhere(month, nowMs, `NOT EXISTS (${existsSql})
       AND EXISTS (SELECT 1 FROM usage_months WHERE month = ? AND cap_micro > 0 AND cap_micro - spent_micro < ? AND cap_micro - spent_micro < ?)`,
  rowId, poolKey, hold, START_HOLD_MICRO)

const amount = (what: string, v: number) => {
  if (!Number.isSafeInteger(v) || v < 0) throw new Error(`usage: ${what} must be a non-negative integer of micro-USD, got ${v}`)
  return v
}
const positive = (what: string, v: number) => {
  if (amount(what, v) === 0) throw new Error(`usage: ${what} must be positive`)
  return v
}
const id = (what: string, v: string) => {
  if (typeof v !== 'string' || v.length === 0 || v.length > 200) throw new Error(`usage: bad ${what}`)
  return v
}

type DayRow = { reserved_micro: number; spent_micro: number }

/** Why the pool refused a hold, in N57's order: the month, then the day's stop and pace; else only other holds (`budget_busy`). */
function poolRefusal(m: { cap_micro: number; spent_micro: number }, d: DayRow | null, hold: number, days: number, urgent: boolean): 'budget_busy' | PoolRefusal {
  if (m.cap_micro - m.spent_micro < hold) return 'budget_month'
  if (!d) throw new Error('usage: the pool day row is missing after its upsert')
  return dayRefusal({ dayMicro: d.reserved_micro + d.spent_micro, holdMicro: hold, capMicro: m.cap_micro, days, urgent }) ?? 'budget_busy'
}

export function createUsageLedger(deps: LedgerDeps): UsageLedger {
  const { db } = deps
  const poolCap = poolCapMicroSql(deps.proactiveBuild === true)
  const now = deps.now ?? (() => Date.now())
  const stamp = deps.stamp ?? (() => crypto.randomUUID())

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

  /**
   * After spend is booked on a pool row (N58, Neon #837): the notice when this batch's write (stamp `s`) left the pool row
   * of the brand-local month at `nowMs` unable to take a start hold, while the live cap (the gate now) is above 0. A late
   * settle of an earlier month's row, an off switch and a build without Proactive never write one.
   */
  const spentNotice = async (nowMs: number, s: string): Promise<Q> => {
    const month = monthOf(nowMs, await tzNow())
    return pausedNoticeWhere(month, nowMs,
      `EXISTS (SELECT 1 FROM usage_months WHERE month = ? AND stamp = ? AND ${poolCap} > 0 AND ${poolCap} - spent_micro < ?)`,
      poolKeyOf(month), s, START_HOLD_MICRO)
  }

  /**
   * Settle's batch: books `microSql` (bound with `microParams`) once, at `final = 0`, and records the first alert crossing.
   * `poolDay`: the turn's pool day (null for chat's turns, which take no extra read): a background turn's batch also writes
   * the paused notice when its spend used the month up.
   */
  const finalize = async (turnId: string, microSql: string, microParams: Val[], nowMs: number, runnerCost: number | null, poolDay: string | null) => {
    const s = stamp()
    const notice = poolDay === null ? [] : [await spentNotice(nowMs, s)]
    await batch([
      q(`UPDATE usage_months SET spent_micro = spent_micro + ${microSql},
           reserved_micro = reserved_micro - (SELECT reserved_micro FROM usage_turns WHERE turn_id = ?), stamp = ?
         WHERE month = (SELECT month FROM usage_turns WHERE turn_id = ? AND final = 0)`, ...microParams, turnId, s, turnId),
      jobDelta(turnId, s, `spent_micro = spent_micro + ${microSql},
        reserved_micro = reserved_micro - (SELECT reserved_micro FROM usage_turns WHERE turn_id = ?)`, ...microParams, turnId),
      dayDelta(turnId, s, `spent_micro = spent_micro + ${microSql},
        reserved_micro = reserved_micro - (SELECT reserved_micro FROM usage_turns WHERE turn_id = ?)`, ...microParams, turnId),
      q(`UPDATE usage_turns SET settled_micro = ${microSql}, final = 1, source = 'tally', settled_at_ms = ?, runner_cost_micro = ?, stamp = ?
         WHERE turn_id = ? AND final = 0 AND EXISTS (SELECT 1 FROM usage_months WHERE stamp = ?)`, ...microParams, nowMs, runnerCost, s, turnId, s),
      // Chat's alert level is chat's: a pool row never records a crossing.
      q(`UPDATE usage_months SET alert_crossed_at_ms = ?
         WHERE stamp = ? AND ${isCalendarMonthSql('month')} AND alert_crossed_at_ms IS NULL AND cap_micro > 0
           AND spent_micro * 100 >= cap_micro * ${ALERT_PCT_SQL}`, nowMs, s),
      ...notice,
    ])
  }

  /**
   * A held call's end, in one batch: the month and the day take `microSql` (bound with `microParams`) as spent and give
   * the hold back, then the call leaves `held`. A no-op once it has. `mustExist`: a call with no row is a caller's bug
   * (a cost, or a bound, for a call that holds nothing would be lost).
   */
  const endCall = async (callId: string, state: 'settled' | 'released', microSql: string, microParams: Val[], nowMs: number, mustExist: boolean) => {
    if (!Number.isSafeInteger(nowMs)) throw new Error('usage: a call needs an integer time')
    const s = stamp()
    const notice = await spentNotice(nowMs, s)
    const held = (col: string) => `(SELECT ${col} FROM usage_calls WHERE call_id = ? AND state = 'held')`
    const r = await batch([
      q(`UPDATE usage_months SET spent_micro = spent_micro + ${microSql}, reserved_micro = reserved_micro - ${held('reserved_micro')}, stamp = ?
         WHERE month = ${held('month')}`, ...microParams, callId, s, callId),
      q(`UPDATE usage_pool_days SET spent_micro = spent_micro + ${microSql}, reserved_micro = reserved_micro - ${held('reserved_micro')}, stamp = ?
         WHERE day = ${held('pool_day')} AND EXISTS (SELECT 1 FROM usage_months WHERE stamp = ?)`, ...microParams, callId, s, callId, s),
      q(`UPDATE usage_calls SET state = ?, settled_micro = ${microSql}, settled_at_ms = ?, stamp = ?
         WHERE call_id = ? AND state = 'held' AND EXISTS (SELECT 1 FROM usage_months WHERE stamp = ?)`, state, ...microParams, nowMs, s, callId, s),
      notice,
      q('SELECT 1 AS one FROM usage_calls WHERE call_id = ?', callId),
    ])
    if (mustExist && !row(r[4])) throw new Error('usage: a call cost or bound for a call that holds nothing')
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
           FROM usage_turns WHERE turn_id = ? AND job_id IS NULL AND pool_day IS NULL ON CONFLICT (job_id) DO NOTHING`,
          jobId, input.nowMs, s, rootTurnId),
        q(`UPDATE usage_turns SET job_id = ?, stamp = ? WHERE turn_id = ?
           AND EXISTS (SELECT 1 FROM usage_jobs WHERE job_id = ? AND stamp = ?)`, jobId, s, rootTurnId, jobId, s),
        q('SELECT 1 FROM usage_turns WHERE turn_id = ? AND job_id = ?', rootTurnId, jobId),
      ])
      // A background turn is never a job's root (its money is the pool's).
      if (!row(job)) throw new Error('usage: job root is missing, linked to another job or a background turn')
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
      const pool = t.pool ?? null
      if (pool !== null && jobId !== null) throw new Error('usage: a background turn is never part of a job')
      const hold = t.holdMicro === undefined ? START_HOLD_MICRO : positive('start hold', t.holdMicro)
      // A background turn's own ceiling: the run's $1 unless the caller names another (N58).
      const ceiling = t.ceilingMicro !== undefined ? positive('turn ceiling', t.ceilingMicro) : pool !== null ? PROACTIVE_QUOTAS.runCeilingMicro : null
      const tz = await tzNow()
      const calendar = monthOf(t.nowMs, tz)
      const month = pool === null ? calendar : poolKeyOf(calendar)
      // The pool's day: the brand-local date at reserve, kept on the turn, so a later zone edit never re-buckets it.
      const day = pool === null ? null : dateOf(t.nowMs, tz)
      const s = stamp()
      const stmts: Q[] = [
        // (1) The month row, its cap refreshed (from settings, or for the pool from its gate) in this transaction.
        q(`INSERT INTO usage_months (month, cap_micro) VALUES (?, ${pool === null ? CAP_MICRO_SQL : poolCap})
           ON CONFLICT (month) DO UPDATE SET cap_micro = excluded.cap_micro`, month),
      ]
      if (day !== null) stmts.push(q('INSERT INTO usage_pool_days (day) VALUES (?) ON CONFLICT (day) DO NOTHING', day))
      stmts.push(
        // (2) The hold, only if it fits both pools (and, for the pool, its day) and the turn holds nothing yet.
        q(`UPDATE usage_months SET last_reserve_micro = ?, reserved_micro = reserved_micro + ?, stamp = ?
           WHERE month = ? AND cap_micro - spent_micro - reserved_micro >= ?
             AND NOT EXISTS (SELECT 1 FROM usage_turns WHERE turn_id = ?)
             AND (? IS NULL OR EXISTS (SELECT 1 FROM usage_jobs WHERE job_id = ? AND ${jobHasRoom}))${day === null ? '' : `
             AND ${DAY_ADMITS_SQL}`}`,
          hold, hold, s, month, hold, turnId, jobId, jobId, hold, ...(day === null ? [] : dayAdmitsParams(day, hold, daysIn(calendar), pool!.urgent))),
        // (3) The job hold, the day's hold and the turn row, only under this batch's stamp.
        q(`UPDATE usage_jobs SET reserved_micro = reserved_micro + ?, stamp = ? WHERE job_id = ?
           AND EXISTS (SELECT 1 FROM usage_months WHERE month = ? AND stamp = ?)`, hold, s, jobId, month, s),
      )
      if (day !== null) {
        stmts.push(q(`UPDATE usage_pool_days SET reserved_micro = reserved_micro + ?, stamp = ? WHERE day = ?
           AND EXISTS (SELECT 1 FROM usage_months WHERE month = ? AND stamp = ?)`, hold, s, day, month, s))
      }
      stmts.push(q(`INSERT INTO usage_turns (turn_id, run_id, chat_id, member_id, model, month, reserved_micro, created_at_ms, stamp, job_id, ceiling_micro, pool_day)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM usage_months WHERE month = ? AND stamp = ?)`,
        turnId, id('run id', t.runId), id('chat id', t.chatId), id('member id', t.memberId), t.model, month, hold, t.nowMs, s, jobId, ceiling, day, month, s))
      // (4) The pool's month spent: one Admins notice a month, written by the refused reserve itself.
      if (day !== null) stmts.push(pausedNotice(calendar, month, hold, t.nowMs, 'SELECT 1 FROM usage_turns WHERE turn_id = ?', turnId))
      const reads = stmts.length
      stmts.push(
        q('SELECT reserved_micro, job_id, pool_day FROM usage_turns WHERE turn_id = ?', turnId),
        q('SELECT cap_micro, spent_micro FROM usage_months WHERE month = ?', month),
        q('SELECT budget_micro, spent_micro, state FROM usage_jobs WHERE job_id = ?', jobId),
        q('SELECT reserved_micro, spent_micro FROM usage_pool_days WHERE day = ?', day),
      )
      const r = await batch(stmts)
      const turn = row<{ reserved_micro: number; job_id: string | null; pool_day: string | null }>(r[reads])
      if (turn) {
        if (jobId !== null && turn.job_id !== jobId) throw new Error('usage: turn reserved for a different job')
        if ((turn.pool_day === null) !== (day === null)) throw new Error('usage: turn reserved on the other pool')
        return { reservedMicro: turn.reserved_micro }
      }
      if (jobId !== null && jobSpentOut(jobId, row<JobBudget>(r[reads + 2]), hold)) return { refused: 'job_budget' }
      const m = row<{ cap_micro: number; spent_micro: number }>(r[reads + 1])
      if (!m) throw new Error('usage: the month row is missing after its upsert')
      if (day === null) {
        // Refused: `cap_reached` when the start hold can't fit even with no other hold; else others' holds (`budget_busy`).
        return { refused: m.cap_micro - m.spent_micro < hold ? 'cap_reached' as const : 'budget_busy' as const }
      }
      return { refused: poolRefusal(m, row<DayRow>(r[reads + 3]), hold, daysIn(calendar), pool!.urgent) }
    },

    async extend(turnIdIn, callIdIn, needIn): Promise<ExtendAnswer> {
      const turnId = id('turn id', turnIdIn)
      const callId = id('call id', callIdIn)
      if (amount('need', needIn) === 0) throw new Error('usage: an extend needs a positive amount')
      const need = Math.ceil(needIn / EXTEND_UNIT_MICRO) * EXTEND_UNIT_MICRO
      const s = stamp()
      const [, , , , , , turnResult] = await batch([
        // The turn's month row's cap, refreshed: chat's from settings, the pool's from its gate (0 while off).
        q(`UPDATE usage_months SET cap_micro = CASE WHEN ${isCalendarMonthSql('month')} THEN ${CAP_MICRO_SQL} ELSE ${poolCap} END
           WHERE month = (SELECT month FROM usage_turns WHERE turn_id = ?)`, turnId),
        // A background turn's day must also take the need under its stop (never the pace: the work is already admitted).
        q(`UPDATE usage_months SET reserved_micro = reserved_micro + ?, stamp = ?
           WHERE month = (SELECT month FROM usage_turns WHERE turn_id = ? AND final = 0)
             AND cap_micro - spent_micro - reserved_micro >= ?
             AND (SELECT reserved_micro + ? <= ${TURN_CEILING_SQL} FROM usage_turns WHERE turn_id = ?)
             AND NOT EXISTS (SELECT 1 FROM usage_extends WHERE turn_id = ? AND call_id = ?)
             AND (${turnJob} IS NULL OR EXISTS (SELECT 1 FROM usage_jobs WHERE job_id = ${turnJob} AND ${jobHasRoom}))
             AND (${turnPoolDay} IS NULL OR EXISTS (SELECT 1 FROM usage_pool_days d WHERE d.day = ${turnPoolDay}
               AND (d.reserved_micro + d.spent_micro + ?) * ${daysInSql('usage_months.month')} <= usage_months.cap_micro * ${DAY_STOP_TIMES}))`,
          need, s, turnId, need, need, turnId, turnId, callId, turnId, turnId, need, turnId, turnId, need),
        jobDelta(turnId, s, 'reserved_micro = reserved_micro + ?', need),
        dayDelta(turnId, s, 'reserved_micro = reserved_micro + ?', need),
        q(`UPDATE usage_turns SET reserved_micro = reserved_micro + ?, stamp = ?
           WHERE turn_id = ? AND EXISTS (SELECT 1 FROM usage_months WHERE stamp = ?)`, need, s, turnId, s),
        q(`INSERT INTO usage_extends (turn_id, call_id, need_micro, at_ms)
           SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM usage_months WHERE stamp = ?)`, turnId, callId, need, now(), s),
        q(`SELECT t.reserved_micro, t.final, ${TURN_CEILING_SQL} AS ceiling, m.cap_micro, m.spent_micro,
             EXISTS (SELECT 1 FROM usage_extends e WHERE e.turn_id = t.turn_id AND e.call_id = ?) AS granted,
             t.job_id, j.budget_micro, j.spent_micro AS job_spent_micro, j.state AS job_state,
             t.month, t.pool_day, d.reserved_micro AS day_reserved, d.spent_micro AS day_spent
           FROM usage_turns t JOIN usage_months m ON m.month = t.month LEFT JOIN usage_jobs j ON j.job_id = t.job_id
             LEFT JOIN usage_pool_days d ON d.day = t.pool_day
           WHERE t.turn_id = ?`, callId, turnId),
      ])
      const t = row<{ reserved_micro: number; final: number; ceiling: number | null; cap_micro: number; spent_micro: number; granted: number;
        job_id: string | null; budget_micro: number; job_spent_micro: number; job_state: JobBudget['state'] | null
        month: string; pool_day: string | null; day_reserved: number | null; day_spent: number | null }>(turnResult)
      if (!t) throw new Error('usage: extend for a turn that holds nothing')
      const ledgerHold = t.final ? 0 : t.reserved_micro
      if (t.granted) return { ok: true, ledgerHold }
      // A final turn takes no more money: answered as its budget being spent.
      if (t.final) return { refused: 'turn_budget', ledgerHold }
      const job = t.job_state === null ? null : { state: t.job_state, budget_micro: t.budget_micro, spent_micro: t.job_spent_micro }
      if (t.job_id !== null && jobSpentOut(t.job_id, job, need, ledgerHold)) return { refused: 'job_budget', ledgerHold }
      const pool = t.pool_day !== null
      // `cap_reached` (the pool's `budget_month`) when the need can't fit even after every other turn's hold ends (only this
      // turn's own hold and the spend stand in its way); `held` when others' holds are what block it (they may finish).
      // Orchestrator's call, #154 r1.
      if (t.cap_micro - t.spent_micro - t.reserved_micro < need) return { refused: pool ? 'budget_month' : 'cap_reached', ledgerHold }
      if (pool) {
        if (t.day_reserved === null || t.day_spent === null) throw new Error('usage: a background turn without its pool day row')
        const day = dayRefusal({ dayMicro: t.day_reserved + t.day_spent, holdMicro: need, capMicro: t.cap_micro, days: daysIn(t.month.slice(0, 7)), urgent: true })
        if (day !== null) return { refused: day, ledgerHold }
      }
      if (t.ceiling === null || t.reserved_micro + need > t.ceiling) return { refused: 'turn_budget', ledgerHold }
      return { refused: 'held', ledgerHold }
    },

    async close(turnIdIn, callIdIn, actualIn, holdIn) {
      const turnId = id('turn id', turnIdIn)
      const callId = id('call id', callIdIn)
      const actual = amount('actual', actualIn)
      const hold = amount('hold', holdIn)
      const s = stamp()
      // The hold only ever shrinks here: a close never raises a turn's money past what a cap-checked extend granted.
      const delta = '(SELECT MIN(?, reserved_micro) - reserved_micro FROM usage_turns WHERE turn_id = ?)'
      const [beforeResult, monthWrite, , , , , turnResult] = await batch([
        q('SELECT reserved_micro FROM usage_turns WHERE turn_id = ?', turnId),
        q(`UPDATE usage_months SET reserved_micro = reserved_micro + ${delta}, stamp = ?
           WHERE month = (SELECT month FROM usage_turns WHERE turn_id = ? AND final = 0)
             AND NOT EXISTS (SELECT 1 FROM usage_extends WHERE turn_id = ? AND call_id = ? AND closed = 1)`,
          hold, turnId, s, turnId, turnId, callId),
        jobDelta(turnId, s, `reserved_micro = reserved_micro + ${delta}`, hold, turnId),
        dayDelta(turnId, s, `reserved_micro = reserved_micro + ${delta}`, hold, turnId),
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

    async settle(turnIdIn, micro, nowMs, runnerCostMicro = null) {
      const turnId = id('turn id', turnIdIn)
      amount('settled cost', micro)
      if (runnerCostMicro !== null) amount('runner cost', runnerCostMicro)
      const known = await db.prepare('SELECT pool_day FROM usage_turns WHERE turn_id = ?').bind(turnId).first<{ pool_day: string | null }>().catch((err: unknown) => {
        throw new StoreUnavailableError('usage ledger', err)
      })
      if (!known) {
        // A turn whose reserve was refused (or never made) holds nothing; booking a cost for it would lose that cost.
        if (micro > 0) throw new Error('usage: settle with a cost for a turn that holds nothing')
        return
      }
      await finalize(turnId, '?', [micro], nowMs, runnerCostMicro, known.pool_day)
    },

    async release(turnIdIn, nowMs) {
      const turnId = id('turn id', turnIdIn)
      // A call extended and not closed would be booked at $0 and its cost lost: refuse. (A call admitted without an extend
      // is invisible here: the port's doc says release is only for a turn with no call open.)
      // A final turn's release is a no-op whatever its rows say.
      const open = await db.prepare(`SELECT (SELECT COUNT(*) FROM usage_extends WHERE turn_id = ? AND closed = 0
          AND EXISTS (SELECT 1 FROM usage_turns WHERE turn_id = ? AND final = 0)) AS n,
          (SELECT pool_day FROM usage_turns WHERE turn_id = ?) AS pool_day`).bind(turnId, turnId, turnId).first<{ n: number; pool_day: string | null }>()
        .catch((err: unknown) => { throw new StoreUnavailableError('usage ledger', err) })
      if ((open?.n ?? 0) > 0) throw new Error('usage: release with a call still open (close it first)')
      // Settle with what the tally holds: the closed calls' actual costs (none for a turn cancelled before any call).
      await finalize(turnId, '(SELECT COALESCE(SUM(actual_micro), 0) FROM usage_extends WHERE turn_id = ? AND closed = 1)', [turnId], nowMs, null, open?.pool_day ?? null)
    },

    // ---------- the pool's triage calls (N58, N61) ----------

    async reserveCall(c) {
      const callId = id('call id', c.callId)
      const hold = positive('call hold', c.holdMicro)
      if (!Number.isSafeInteger(c.nowMs)) throw new Error('usage: a call needs an integer time')
      const tz = await tzNow()
      const calendar = monthOf(c.nowMs, tz)
      const month = poolKeyOf(calendar)
      const day = dateOf(c.nowMs, tz)
      const s = stamp()
      const r = await batch([
        q(`INSERT INTO usage_months (month, cap_micro) VALUES (?, ${poolCap}) ON CONFLICT (month) DO UPDATE SET cap_micro = excluded.cap_micro`, month),
        q('INSERT INTO usage_pool_days (day) VALUES (?) ON CONFLICT (day) DO NOTHING', day),
        q(`UPDATE usage_months SET reserved_micro = reserved_micro + ?, stamp = ?
           WHERE month = ? AND cap_micro - spent_micro - reserved_micro >= ?
             AND NOT EXISTS (SELECT 1 FROM usage_calls WHERE call_id = ?)
             AND ${DAY_ADMITS_SQL}`, hold, s, month, hold, callId, ...dayAdmitsParams(day, hold, daysIn(calendar), c.urgent)),
        q(`UPDATE usage_pool_days SET reserved_micro = reserved_micro + ?, stamp = ? WHERE day = ?
           AND EXISTS (SELECT 1 FROM usage_months WHERE month = ? AND stamp = ?)`, hold, s, day, month, s),
        q(`INSERT INTO usage_calls (call_id, month, pool_day, reserved_micro, state, created_at_ms, stamp)
           SELECT ?, ?, ?, ?, 'held', ?, ? WHERE EXISTS (SELECT 1 FROM usage_months WHERE month = ? AND stamp = ?)`,
          callId, month, day, hold, c.nowMs, s, month, s),
        pausedNotice(calendar, month, hold, c.nowMs, 'SELECT 1 FROM usage_calls WHERE call_id = ?', callId),
        q('SELECT reserved_micro FROM usage_calls WHERE call_id = ?', callId),
        q('SELECT cap_micro, spent_micro FROM usage_months WHERE month = ?', month),
        q('SELECT reserved_micro, spent_micro FROM usage_pool_days WHERE day = ?', day),
      ])
      const call = row<{ reserved_micro: number }>(r[6])
      if (call) return { reservedMicro: call.reserved_micro }
      const m = row<{ cap_micro: number; spent_micro: number }>(r[7])
      if (!m) throw new Error('usage: the pool month row is missing after its upsert')
      return { refused: poolRefusal(m, row<DayRow>(r[8]), hold, daysIn(calendar), c.urgent) }
    },

    async settleCall(callIdIn, micro, nowMs) {
      await endCall(id('call id', callIdIn), 'settled', '?', [amount('call cost', micro)], nowMs, micro > 0)
    },

    async settleCallAtBound(callIdIn, nowMs) {
      const callId = id('call id', callIdIn)
      await endCall(callId, 'settled', '(SELECT reserved_micro FROM usage_calls WHERE call_id = ?)', [callId], nowMs, true)
    },

    async releaseCall(callIdIn, nowMs) {
      await endCall(id('call id', callIdIn), 'released', '0', [], nowMs, false)
    },

    async settleStaleCalls(nowMs) {
      if (!Number.isSafeInteger(nowMs)) throw new Error('usage: the sweep needs an integer time')
      const before = nowMs - HELD_CALL_STALE_MS
      const s = stamp()
      const notice = await spentNotice(nowMs, s)
      const stale = (key: string) => `(SELECT SUM(reserved_micro) FROM usage_calls WHERE state = 'held' AND created_at_ms < ? AND ${key})`
      // One batch: each month and day row takes its stale calls' bounds as spent, then the calls are marked settled.
      const [, , calls] = await batch([
        q(`UPDATE usage_months SET spent_micro = spent_micro + ${stale('month = usage_months.month')},
             reserved_micro = reserved_micro - ${stale('month = usage_months.month')}, stamp = ?
           WHERE month IN (SELECT month FROM usage_calls WHERE state = 'held' AND created_at_ms < ?)`, before, before, s, before),
        q(`UPDATE usage_pool_days SET spent_micro = spent_micro + ${stale('pool_day = usage_pool_days.day')},
             reserved_micro = reserved_micro - ${stale('pool_day = usage_pool_days.day')}, stamp = ?
           WHERE day IN (SELECT pool_day FROM usage_calls WHERE state = 'held' AND created_at_ms < ?)`, before, before, s, before),
        q(`UPDATE usage_calls SET state = 'settled', settled_micro = reserved_micro, settled_at_ms = ?, stamp = ?
           WHERE state = 'held' AND created_at_ms < ?`, nowMs, s, before),
        notice,
      ])
      return { settled: calls?.meta.changes ?? 0 }
    },
  }
}
