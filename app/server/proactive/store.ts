// Proactive mode's switch, budget, quiet hours and brief time (Stage 1 M5-S, N54, N55, Q12): the `proactive` store slot
// that routes 180 and 181 read and change (api/proactive/settings.ts). Its own module with no HTTP imports, so the
// stores load anywhere they do. Ways it can fail, written down first:
//  1. on in a build whose switch is off (`proactive_off_build`), without a budget an Admin set, or with the brief in
//     quiet hours; a budget under $10 or over the maximum (the contract's bounds, checked again by the row's parse);
//  2. the Inhouse team raises the budget, sets the first one, or changes anything but "off" without an Admin-set budget
//     (Q12); a Member reaches it at all (the matrix refuses first; the store refuses any role it doesn't know);
//  3. an off that leaves the epoch where it was, or an on that reuses an epoch a row was made under: after a restore the
//     gate's epoch is ahead of BrandAgent's generation (ops/backup/reconcile/proactive.ts), so every switch takes the
//     epoch past both (`gen.raise(epoch + 1)`, which BrandAgent answers with `max(its generation + 1, that)`, E2);
//  4. an off whose withdrawal (outbox/proactive-lapse.ts), lines or Activity line land without the switch, or the
//     switch without them: one batch, every statement after the first hanging on its stamp;
//  5. a stale `ifRev` that writes anything: 409 with the state as it is.
// Between BrandAgent's generation and the D1 batch a failure leaves BrandAgent ahead of the row: its final permit then
// refuses every background send at the row's epoch (the safe side) until the next switch, which takes the epoch past it.
import { PROACTIVE_DEFAULTS, ProactiveStateSchema } from '../../shared/contract/proactive.ts'
import type { ProactiveState, ProactiveUpdate } from '../../shared/contract/proactive.ts'
import type { AuditArgs } from '../../shared/contract/audit.ts'
import { recordActivity } from '../activity/store.ts'
import { auditInsert } from '../db/audit.ts'
import type { AuditHook } from '../db/audit.ts'
import { writeStamp } from '../db/ids.ts'
import type { At } from '../db/members.ts'
import { first, stmt, storage } from '../db/sql.ts'
import type { Stmt } from '../db/sql.ts'
import { withdrawBackgroundStmts } from '../outbox/proactive-lapse.ts'
import { brandFacts } from '../routines/brand.ts'
import { intlZone } from '../routines/slots.ts'
import { capOf, dayShareOf, poolMonthKey, poolStateOf, readGateRow, adminBudgetSet } from './gate.ts'
import type { Gate, GateRead, PoolUse } from './gate.ts'
import { inWindow } from './quiet.ts'
import { compiledProactiveBuild, proactiveBuildOn } from './switch.ts'
import type { ProactiveBuild } from './switch.ts'

/**
 * BrandAgent's side of the switch (N54, M5-E2 wires it): raises its `proactive_gen` to `max(gen + 1, atLeast)`,
 * synchronously in the object, and answers the new value. The switch's epoch is that value, so the final permit (which
 * compares a row's epoch with the generation) serialises with every switch as Pause does.
 */
export interface ProactiveGen { raise(atLeast: number): Promise<number> }

/** Who changes it: an Admin, or the Inhouse team (Q12). Members never reach route 181. */
export type ProactiveActor = { kind: 'admin' | 'inhouse'; memberId: string }

export type ProactiveUpdateResult =
  | { ok: ProactiveState }
  | { conflict: ProactiveState }
  /** 403: `proactive_off_build` (on in a build whose switch is off), or `forbidden` (Q12's limits on the Inhouse team). */
  | { refused: 'proactive_off_build' | 'forbidden' }
  /** 400: on without a budget an Admin set, or with the brief time in quiet hours. */
  | { invalid: 'budget_required' | 'brief_in_quiet' }

const AUDIT_COLUMNS = 'INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id)'
/** The gate took this batch's stamp. */
const STAMPED = 'EXISTS (SELECT 1 FROM proactive_gate WHERE id = 1 AND stamp = ?)'

/** The values a write leaves on the row (what a person sees and changes). */
interface Values { enabled: boolean; budgetMicro: number | null; budgetSetBy: string | null; quietFrom: string; quietTo: string; briefAt: string }

const valuesOf = (g: Gate | null): Values => g
  ? { enabled: g.enabled, budgetMicro: g.budgetMicro, budgetSetBy: g.budgetSetBy, quietFrom: g.quietFrom, quietTo: g.quietTo, briefAt: g.briefAt }
  : { enabled: false, budgetMicro: null, budgetSetBy: null, ...PROACTIVE_DEFAULTS }

export function proactiveStore({ db, hook = s => s, env, build = compiledProactiveBuild() }: {
  db: D1Database; hook?: AuditHook; env: object; build?: ProactiveBuild
}) {
  const buildOn = () => proactiveBuildOn(build, env)

  /** The row, or a fail-loud error for one that doesn't parse (the gate reads it as off; a person is shown nothing wrong). */
  async function rowOrThrow(): Promise<Gate | null> {
    const read = await readGateRow(db)
    if (read.kind === 'corrupt') throw new Error(`proactive: the gate row doesn't parse (${read.why})`)
    return read.kind === 'row' ? read.gate : null
  }

  /** The pool's use now: its month row and today's row, each reserved plus spent (N58; M5-L writes them). */
  async function poolUse(nowMs: number, zone: string): Promise<PoolUse> {
    const month = await first<{ n: number }>(db, stmt('SELECT reserved_micro + spent_micro AS n FROM usage_months WHERE month = ?', poolMonthKey(nowMs, zone)))
    const day = await first<{ n: number }>(db, stmt('SELECT reserved_micro + spent_micro AS n FROM usage_pool_days WHERE day = ?', intlZone(zone)(nowMs).date))
    return { monthMicro: month?.n ?? 0, dayMicro: day?.n ?? 0 }
  }

  async function stateOf(g: Gate | null, nowMs: number): Promise<ProactiveState> {
    const facts = await brandFacts(db)
    const read: GateRead = g ? { kind: 'row', gate: g } : { kind: 'absent' }
    const on = buildOn()
    let pool: ProactiveState['pool']
    if (typeof facts.tz !== 'string') {
      // A zone the runtime doesn't know stops background work (N55): the pool shows off, never a guessed day.
      pool = { capMicro: 0, spentMicro: 0, todayMicro: 0, dayShareMicro: 0, state: 'off' }
    } else {
      const use = await poolUse(nowMs, facts.tz)
      const state = poolStateOf({ buildOn: on, read, nowMs, zone: facts.tz, use })
      const cap = g && state !== 'off' ? capOf(g) : 0
      pool = { capMicro: cap, spentMicro: use.monthMicro, todayMicro: use.dayMicro, dayShareMicro: dayShareOf(cap, poolMonthKey(nowMs, facts.tz).slice(0, 7)), state }
    }
    const v = valuesOf(g)
    return ProactiveStateSchema.parse({
      available: on,
      enabled: v.enabled,
      budgetMicro: v.budgetMicro,
      budgetSetBy: v.budgetSetBy,
      adminBudgetSet: g !== null && adminBudgetSet(g),
      quietFrom: v.quietFrom,
      quietTo: v.quietTo,
      briefAt: v.briefAt,
      epoch: g?.epoch ?? 0,
      rev: g?.rev ?? 0,
      updatedBy: g?.updatedBy ?? null,
      updatedAt: g ? { iso: new Date(g.updatedAtMs).toISOString(), ms: g.updatedAtMs } : null,
      pool,
    })
  }

  /** A guarded audit line: written only where the gate took this batch's stamp. */
  const line = (args: AuditArgs, at: At, stamp: string): Stmt => {
    const plain = auditInsert({ atMs: at.nowMs, actorId: at.actorId, requestId: at.requestId, target: null, args }, null)
    return hook(stmt(`${AUDIT_COLUMNS} SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${STAMPED}`, ...plain.params, stamp))
  }

  /** The gate's write: the first row (rev 1) only where none exists, else the row at `ifRev`. */
  function writeGate(prev: Gate | null, v: Values, epoch: number, at: At, stamp: string): Stmt {
    const cols = [v.enabled ? 1 : 0, epoch, v.budgetMicro, v.budgetSetBy, v.quietFrom, v.quietTo, v.briefAt, at.actorId, at.nowMs, stamp]
    if (!prev) {
      return stmt(
        `INSERT INTO proactive_gate (id, enabled, epoch, budget_micro, budget_set_by, quiet_from, quiet_to, brief_at, rev, updated_by, updated_at_ms, stamp)
         SELECT 1, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM proactive_gate WHERE id = 1)`,
        ...cols,
      )
    }
    return stmt(
      `UPDATE proactive_gate SET enabled = ?, epoch = ?, budget_micro = ?, budget_set_by = ?, quiet_from = ?, quiet_to = ?, brief_at = ?,
         rev = rev + 1, updated_by = ?, updated_at_ms = ?, stamp = ?
       WHERE id = 1 AND rev = ?`,
      ...cols, prev.rev,
    )
  }

  return {
    /** Whether this build may turn it on (`PROACTIVE_ON`, or the test and eval builds). */
    buildOn,

    /** Route 180: the settings and the pool now. */
    async state(nowMs: number): Promise<ProactiveState> {
      return stateOf(await rowOrThrow(), nowMs)
    },

    /**
     * Route 181: the change at `ifRev`, under Q12's rules. A change that leaves every value as it is writes nothing and
     * answers the state. A switch raises BrandAgent's generation through `gen` first (N54), then writes one batch.
     */
    async update(change: ProactiveUpdate, by: ProactiveActor, at: At, gen: ProactiveGen): Promise<ProactiveUpdateResult> {
      if (by.kind !== 'admin' && by.kind !== 'inhouse') throw new Error('proactive: only an Admin or the Inhouse team changes it')
      const prev = await rowOrThrow()
      if (change.ifRev !== (prev?.rev ?? 0)) return { conflict: await stateOf(prev, at.nowMs) }
      const was = valuesOf(prev)
      const next: Values = {
        enabled: change.enabled ?? was.enabled,
        budgetMicro: change.budgetMicro ?? was.budgetMicro,
        budgetSetBy: was.budgetSetBy,
        quietFrom: change.quietFrom ?? was.quietFrom,
        quietTo: change.quietTo ?? was.quietTo,
        briefAt: change.briefAt ?? was.briefAt,
      }
      const budgetChanged = next.budgetMicro !== was.budgetMicro
      const quietChanged = next.quietFrom !== was.quietFrom || next.quietTo !== was.quietTo
      const briefChanged = next.briefAt !== was.briefAt
      const switched = next.enabled !== was.enabled
      // A change that leaves every value as it is (a retry) writes nothing, whoever sends it.
      if (!switched && !budgetChanged && !quietChanged && !briefChanged) return { ok: await stateOf(prev, at.nowMs) }

      // Q12. The Inhouse team acts only within a budget an Admin set, never raising it; it may always turn it off.
      if (by.kind === 'inhouse') {
        const offOnly = switched && !next.enabled && !budgetChanged && !quietChanged && !briefChanged
        if (!offOnly && (prev === null || !adminBudgetSet(prev))) return { refused: 'forbidden' }
        if (budgetChanged && (was.budgetMicro === null || (next.budgetMicro as number) > was.budgetMicro)) return { refused: 'forbidden' }
      } else if (budgetChanged) {
        next.budgetSetBy = by.memberId
      }
      if (switched && next.enabled && !buildOn()) return { refused: 'proactive_off_build' }
      if (next.enabled) {
        if (next.budgetMicro === null || next.budgetSetBy === null) return { invalid: 'budget_required' }
        if (inWindow(next.briefAt, next.quietFrom, next.quietTo)) return { invalid: 'brief_in_quiet' }
      }

      const from = prev?.epoch ?? 0
      const epoch = switched ? await gen.raise(from + 1) : from
      if (!Number.isSafeInteger(epoch) || (switched && epoch <= from)) throw new Error(`proactive: BrandAgent answered generation ${epoch} for at least ${from + 1}`)

      const stamp = writeStamp(at.requestId)
      const stmts: Stmt[] = [writeGate(prev, next, epoch, at, stamp)]
      if (switched && !next.enabled) stmts.push(...withdrawBackgroundStmts(stamp, at))
      if (switched) stmts.push(line({ action: 'proactive.switched', enabled: next.enabled, epoch }, at, stamp))
      const changed = [...(budgetChanged ? ['budget' as const] : []), ...(quietChanged ? ['quiet_hours' as const] : []), ...(briefChanged ? ['brief_at' as const] : [])]
      if (changed.length > 0) {
        stmts.push(line({ action: 'proactive.settings_changed', changed, ...(budgetChanged ? { budgetMicro: next.budgetMicro as number } : {}) }, at, stamp))
      }
      const prepared = stmts.map(s => db.prepare(s.sql).bind(...s.params))
      if (switched) {
        prepared.push(recordActivity(db,
          { template: 'proactive_switched', fields: { state: next.enabled ? 'on' : 'off' }, kind: 'change', actorId: at.actorId, atMs: at.nowMs },
          { source: 'proactive', key: `switched|${stamp}` },
          { sql: STAMPED, params: [stamp] }))
      }
      const results = await storage('D1', () => db.batch(prepared))
      const after = await rowOrThrow()
      if (results[0]!.meta.changes !== 1) return { conflict: await stateOf(after, at.nowMs) }
      if (!after) throw new Error('proactive: no gate row after its write')
      return { ok: await stateOf(after, at.nowMs) }
    },
  }
}
export type ProactiveStore = ReturnType<typeof proactiveStore>
