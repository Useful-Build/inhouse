// The gate for each background start (Stage 1 M5-S, N54 and N57). Ways it can fail, written down first:
//  1. a background start reads "on" from anything but a fresh read of the row (a cached gate across an await);
//  2. a missing row, a row that doesn't parse, or a read error reads as on;
//  3. the build switch (`PROACTIVE_ON`, switch.ts) is ignored, so a deployable build starts work while a row says on;
//  4. on without an Admin-set budget, or while BrandAgent is paused;
//  5. quiet hours judged in UTC, or a wrapped window read as empty (quiet.ts);
//  6. money: the month's budget spent, past 3 times the day's share, or past 80% of it for a non-urgent check, still `go`.
//
// `gateOf` is pure and the only place these rules live: E1 asks it before each poll and triage call, E2 at each run and
// turn start, G1a at the claim of a grant-backed send, N before a Slack line, B before the brief. The ledger re-checks
// the money parts in SQL (N58, M5-L), so a stale answer here can't overspend. `proactiveOn` is N54's switch, read fresh
// from D1 at each start: the build switch, the row, `enabled`, a budget an Admin set, and BrandAgent not paused.
import { z } from 'zod'
import { LocalTimeSchema, PROACTIVE_BUDGET_MICRO, PROACTIVE_QUOTAS, ProactiveEpochSchema } from '../../shared/contract/proactive.ts'
import type { GateAnswer, GateOp, PoolState } from '../../shared/contract/proactive.ts'
import { MemberIdSchema } from '../../shared/contract/members.ts'
import { first, stmt } from '../db/sql.ts'
import { daysIn, monthOf } from '../usage/month.ts'
import { quietAt } from './quiet.ts'
import { compiledProactiveBuild, proactiveBuildOn } from './switch.ts'
import type { ProactiveBuild } from './switch.ts'

/** `proactive_gate`'s one row as stored (0840_proactive.sql). */
export interface GateDbRow {
  id: number
  enabled: number
  epoch: number
  budget_micro: number | null
  budget_set_by: string | null
  quiet_from: string
  quiet_to: string
  brief_at: string
  rev: number
  updated_by: string
  updated_at_ms: number
  stamp: string | null
}

/**
 * The row as the gate trusts it. Stricter than the table's CHECKs: a budget under $10, an epoch or rev past the
 * contract's bound, or a `budget_set_by` that isn't a member id is a corrupt row, and a corrupt row is off. A budget over
 * the maximum isn't corrupt (a later, lower maximum must not switch a brand off by surprise): writes hold the maximum,
 * and the pool's cap clamps to it (`capOf`).
 */
const GateRowSchema = z.object({
  id: z.literal(1),
  enabled: z.union([z.literal(0), z.literal(1)]),
  epoch: ProactiveEpochSchema,
  budget_micro: z.number().int().min(PROACTIVE_BUDGET_MICRO.min).nullable(),
  budget_set_by: MemberIdSchema.nullable(),
  quiet_from: LocalTimeSchema,
  quiet_to: LocalTimeSchema,
  brief_at: LocalTimeSchema,
  rev: z.number().int().min(1).max(999_999_999),
  updated_by: MemberIdSchema,
  updated_at_ms: z.number().int().min(0),
})

/** The parsed row: what every rule here reads. */
export interface Gate {
  enabled: boolean
  epoch: number
  budgetMicro: number | null
  budgetSetBy: string | null
  quietFrom: string
  quietTo: string
  briefAt: string
  rev: number
  updatedBy: string
  updatedAtMs: number
}

/**
 * What a read of the row found: no row (off, N54: no seed), a row that doesn't parse (off; `raw` is the row as stored,
 * for the store's repair), or the row.
 */
export type GateRead = { kind: 'absent' } | { kind: 'corrupt'; why: string; raw: Record<string, unknown> } | { kind: 'row'; gate: Gate }

export function parseGate(raw: unknown): GateRead {
  if (raw === null || raw === undefined) return { kind: 'absent' }
  const p = GateRowSchema.safeParse(raw)
  if (!p.success) return { kind: 'corrupt', why: p.error.issues.map(i => i.path.join('.')).join(','), raw: { ...(raw as Record<string, unknown>) } }
  const r = p.data
  return {
    kind: 'row',
    gate: {
      enabled: r.enabled === 1, epoch: r.epoch, budgetMicro: r.budget_micro, budgetSetBy: r.budget_set_by, quietFrom: r.quiet_from,
      quietTo: r.quiet_to, briefAt: r.brief_at, rev: r.rev, updatedBy: r.updated_by, updatedAtMs: r.updated_at_ms,
    },
  }
}

export const GATE_COLUMNS = 'id, enabled, epoch, budget_micro, budget_set_by, quiet_from, quiet_to, brief_at, rev, updated_by, updated_at_ms, stamp'

/** One read of the row, every time it's called. Never cached: a start reads it in the same section it acts in (failure 1). */
export async function readGateRow(db: D1Database): Promise<GateRead> {
  return parseGate(await first<GateDbRow>(db, stmt(`SELECT ${GATE_COLUMNS} FROM proactive_gate WHERE id = 1`)))
}

/** A budget an Admin set (Q12): the row's CHECK holds the pair whenever it's on; the parse holds the amount's bounds. */
export const adminBudgetSet = (g: Gate): boolean => g.budgetMicro !== null && g.budgetMicro > 0 && g.budgetSetBy !== null

/** The switch as the row and the build say it, BrandAgent's pause aside: every one must hold (failures 2 to 4). */
export const switchedOn = (buildOn: boolean, read: GateRead): read is { kind: 'row'; gate: Gate } =>
  buildOn && read.kind === 'row' && read.gate.enabled && adminBudgetSet(read.gate)

/**
 * N54's `proactiveOn`: true only when the build switch is on, the row exists and parses, it's enabled with a budget an
 * Admin set, and BrandAgent isn't paused. Reads the row now; anything else, a read error included, is off (logged, so a
 * broken read is seen, never taken for on). `paused` is BrandAgent's own flag, read by the caller in the same section.
 */
export async function proactiveOn(d: { db: D1Database; env: object; paused: boolean; build?: ProactiveBuild }): Promise<boolean> {
  const buildOn = proactiveBuildOn(d.build ?? compiledProactiveBuild(), d.env)
  if (!buildOn || d.paused) return false
  let read: GateRead
  try {
    read = await readGateRow(d.db)
  } catch (e) {
    console.error({ event: 'proactive_gate_read_failed', error: e instanceof Error ? e.name : 'unknown' })
    return false
  }
  if (read.kind === 'corrupt') console.error({ event: 'proactive_gate_corrupt', fields: read.why })
  return switchedOn(buildOn, read)
}

// ---------- money (N58's pace, judged here; the ledger holds it in SQL) ----------

/** The pool's month row (N58): an ordinary `usage_months` row keyed by the brand-local month. */
export const poolMonthKey = (nowMs: number, zone: string): string => `${monthOf(nowMs, zone)}:proactive`

/** The pool's cap: the budget, at most the code maximum (N58's cap expression while on). */
export const capOf = (g: Gate): number => Math.min(g.budgetMicro ?? 0, PROACTIVE_BUDGET_MICRO.max)

/** A day's share in micro-USD, rounded down (display only; the rules below compare without dividing). */
export const dayShareOf = (capMicro: number, month: string): number => Math.floor(capMicro / daysIn(month))

/**
 * Where a day stands against its share, exactly (no division): `stop` past 3 times the share, `urgent` past 80% of it.
 * `usedMicro` is the day's reserved plus spent, plus any new hold.
 */
function dayPace(usedMicro: number, capMicro: number, days: number): 'stop' | 'urgent' | 'ok' {
  const { dayStopTimes, urgentOnlyShare } = PROACTIVE_QUOTAS
  if (dayStopTimes !== 3 || urgentOnlyShare !== 0.8) throw new Error('gate: the pace quotas changed; update dayPace')
  if (usedMicro * days > 3 * capMicro) return 'stop'
  if (usedMicro * days * 5 > 4 * capMicro) return 'urgent'
  return 'ok'
}

/** What the pool has used: the month's row and today's row, each reserved plus spent, in micro-USD. */
export interface PoolUse { monthMicro: number; dayMicro: number }

/** Route 180's and route 42's pool state (no new hold, no pause): the same rules as `gateOf`, as a person reads them. */
export function poolStateOf(d: { buildOn: boolean; read: GateRead; nowMs: number; zone: string; use: PoolUse }): PoolState {
  if (!switchedOn(d.buildOn, d.read)) return 'off'
  let month: string
  try {
    month = monthOf(d.nowMs, d.zone)
  } catch (e) {
    if (e instanceof RangeError) return 'off'
    throw e
  }
  const cap = capOf(d.read.gate)
  if (d.use.monthMicro >= cap) return 'month_spent'
  const pace = dayPace(d.use.dayMicro, cap, daysIn(month))
  return pace === 'stop' ? 'day_stopped' : pace === 'urgent' ? 'urgent_only' : 'ok'
}

// ---------- N57: the gate ----------

export interface GateInput {
  op: GateOp
  /** The row, read fresh by the caller in the section it starts in (`readGateRow`). */
  gate: GateRead
  /** The build switch (`proactiveBuildOn`). */
  buildOn: boolean
  /** BrandAgent's pause flag. */
  paused: boolean
  nowMs: number
  /** The brand's zone (`g:tz`). One the runtime doesn't know stops everything: `tz_invalid` (N55; the caller raises it). */
  zone: string
  /** What the pool has used, and the hold this start would add (0 for a start that books nothing). */
  pool: PoolUse & { holdMicro: number }
  /** The check the work is for, when there is one: an urgent check's work still starts past 80% of the day's share. */
  check?: { urgent: boolean }
  /** `turn_start` only: false for a later turn of a run that started before quiet hours, which finishes (N55). */
  newRun?: boolean
}

/** The starts quiet hours hold back (N55): polls and triage run in quiet hours; the brief has its own time. */
const QUIET_OPS: ReadonlySet<GateOp> = new Set(['run_start', 'grant_send', 'slack_line'])

/**
 * N57. No I/O. Order: off, then paused; then a zone the runtime doesn't know (`tz_invalid`: the caller raises N55's
 * alert); then the month's budget spent
 * (everything but the brief, which is free); then quiet hours for a run start, a new run's turn start, a grant-backed
 * send and a Slack line; then the day, with the new hold: past 3 times the share `budget_day`, past 80% `urgent_only`
 * unless the check is urgent (everything but the brief).
 */
export function gateOf(i: GateInput): GateAnswer {
  if (!switchedOn(i.buildOn, i.gate)) return 'off'
  if (i.paused) return 'paused'
  const g = i.gate.gate
  let month: string
  try {
    month = monthOf(i.nowMs, i.zone)
  } catch (e) {
    if (e instanceof RangeError) return 'tz_invalid'
    throw e
  }
  const q = quietAt({ nowMs: i.nowMs, zone: i.zone, from: g.quietFrom, to: g.quietTo })
  if ('tzInvalid' in q) return 'tz_invalid'
  if (i.op === 'brief') return 'go'
  const cap = capOf(g)
  if (i.pool.monthMicro >= cap) return 'budget_month'
  const quietOp = QUIET_OPS.has(i.op) || (i.op === 'turn_start' && i.newRun !== false)
  if (quietOp && q.quiet) return 'wait_quiet'
  const pace = dayPace(i.pool.dayMicro + i.pool.holdMicro, cap, daysIn(month))
  if (pace === 'stop') return 'budget_day'
  if (pace === 'urgent' && i.check?.urgent !== true) return 'urgent_only'
  return 'go'
}
