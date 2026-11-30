// Proactive mode's switch, budget, quiet hours and brief time (Stage 1 M5-S, N54, N55, Q12): the `proactive` store slot
// that routes 180 and 181 read and change (api/proactive/settings.ts). Its own module with no HTTP imports, so the
// stores load anywhere they do. Ways it can fail, written down first:
//  1. on in a build whose switch is off (`proactive_off_build`), without a budget an Admin set (`budget_required`), in
//     a zone the runtime doesn't know (`tz_invalid`); the brief time saved in quiet hours (`brief_in_quiet`, checked on
//     every save but an off, so a later plain "on" isn't refused for a time saved earlier); a budget under $10 or over
//     the maximum (the contract's bounds);
//  2. the Inhouse team raises the budget or sets the first one (`admin_only_budget`), or changes anything but "off"
//     without an Admin-set budget (`admin_budget_required`) (Q12); a Member reaches it at all (the matrix refuses
//     first; the store refuses any role it doesn't know);
//  3. an off that leaves the epoch where it was, or an on that reuses an epoch a row was made under: after a restore the
//     gate's epoch is ahead of BrandAgent's generation (ops/backup/reconcile/proactive.ts), so every switch takes the
//     epoch past both (`gen.raise(epoch + 1)`, which BrandAgent answers with `max(its generation + 1, that)`, E2);
//  4. an off whose withdrawal (outbox/proactive-lapse.ts), lines or Activity line land without the switch, or the
//     switch without them: one batch, every statement after the first hanging on its stamp;
//  5. a stale `ifRev` that writes anything: 409 with the state as it is;
//  6. a corrupt row (one that doesn't parse) shown as anything but off, or left unrepairable: route 180 answers
//     `unreadable` with the fields that still parse, an Admin's save rewrites the row (at its stored `rev`), the Inhouse
//     team may only turn it off, and every repair takes the epoch past the stored one and, when off, withdraws.
// Between BrandAgent's generation and the D1 batch a failure leaves BrandAgent ahead of the row: its final permit then
// refuses every background send at the row's epoch (the safe side) until the next switch, which takes the epoch past it.
import { LocalTimeSchema, PROACTIVE_BUDGET_MICRO, PROACTIVE_DEFAULTS, ProactiveStateSchema } from '../../shared/contract/proactive.ts'
import { MemberIdSchema } from '../../shared/contract/members.ts'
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
import { capOf, dayShareOf, poolMonthKey, poolStateOf, readGateRow } from './gate.ts'
import type { GateRead, PoolUse } from './gate.ts'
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

/** 403 reasons: the build's switch is off, or Q12's limits on the Inhouse team. */
export type ProactiveRefusal = 'proactive_off_build' | 'admin_budget_required' | 'admin_only_budget'
/** 400 reasons. */
export type ProactiveInvalid = 'budget_required' | 'brief_in_quiet' | 'tz_invalid'

export type ProactiveUpdateResult =
  | { ok: ProactiveState }
  | { conflict: ProactiveState }
  | { refused: ProactiveRefusal }
  | { invalid: ProactiveInvalid }

const AUDIT_COLUMNS = 'INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id)'
/** The gate took this batch's stamp. */
const STAMPED = 'EXISTS (SELECT 1 FROM proactive_gate WHERE id = 1 AND stamp = ?)'

/** The values a write leaves on the row (what a person sees and changes). */
interface Values { enabled: boolean; budgetMicro: number | null; budgetSetBy: string | null; quietFrom: string; quietTo: string; briefAt: string }

const DEFAULTS: Values = { enabled: false, budgetMicro: null, budgetSetBy: null, ...PROACTIVE_DEFAULTS }

/** The stored row as the store works with it: parsed, or (`unreadable`) what still parses of a corrupt one. */
interface Current {
  values: Values
  epoch: number
  rev: number
  updatedBy: string | null
  updatedAtMs: number | null
  unreadable: boolean
}

const safeInt = (v: unknown, min: number): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= min ? v : null)

/**
 * A corrupt row's fields that still parse, each on its own; the default for the rest. Off whatever it stores (the gate
 * reads it as off). A budget without its Admin, or an Admin without a budget, is no budget.
 */
function salvage(raw: Record<string, unknown>): Current {
  const time = (v: unknown, d: string) => (LocalTimeSchema.safeParse(v).success ? (v as string) : d)
  const budget = safeInt(raw.budget_micro, PROACTIVE_BUDGET_MICRO.min)
  const by = MemberIdSchema.safeParse(raw.budget_set_by).success ? (raw.budget_set_by as string) : null
  const rev = safeInt(raw.rev, 1)
  if (rev === null) throw new Error('proactive: the gate row has no revision a save can name')
  return {
    values: {
      enabled: false,
      budgetMicro: budget !== null && by !== null ? budget : null,
      budgetSetBy: budget !== null && by !== null ? by : null,
      quietFrom: time(raw.quiet_from, DEFAULTS.quietFrom),
      quietTo: time(raw.quiet_to, DEFAULTS.quietTo),
      briefAt: time(raw.brief_at, DEFAULTS.briefAt),
    },
    epoch: safeInt(raw.epoch, 0) ?? 0,
    rev,
    updatedBy: MemberIdSchema.safeParse(raw.updated_by).success ? (raw.updated_by as string) : null,
    updatedAtMs: safeInt(raw.updated_at_ms, 0),
    unreadable: true,
  }
}

const adminSet = (v: Values): boolean => v.budgetMicro !== null && v.budgetMicro > 0 && v.budgetSetBy !== null

export function proactiveStore({ db, hook = s => s, env, build = compiledProactiveBuild() }: {
  db: D1Database; hook?: AuditHook; env: object; build?: ProactiveBuild
}) {
  const buildOn = () => proactiveBuildOn(build, env)

  /** The row now: absent (null), parsed, or a corrupt one's salvage. Logged when corrupt, so it's seen and repaired. */
  async function current(): Promise<Current | null> {
    const read = await readGateRow(db)
    if (read.kind === 'absent') return null
    if (read.kind === 'corrupt') {
      console.error({ event: 'proactive_gate_corrupt', fields: read.why })
      return salvage(read.raw)
    }
    const g = read.gate
    return {
      values: { enabled: g.enabled, budgetMicro: g.budgetMicro, budgetSetBy: g.budgetSetBy, quietFrom: g.quietFrom, quietTo: g.quietTo, briefAt: g.briefAt },
      epoch: g.epoch, rev: g.rev, updatedBy: g.updatedBy, updatedAtMs: g.updatedAtMs, unreadable: false,
    }
  }

  /** The pool's use now: its month row and today's row, each reserved plus spent (N58; M5-L writes them). */
  async function poolUse(nowMs: number, zone: string): Promise<PoolUse> {
    const month = await first<{ n: number }>(db, stmt('SELECT reserved_micro + spent_micro AS n FROM usage_months WHERE month = ?', poolMonthKey(nowMs, zone)))
    const day = await first<{ n: number }>(db, stmt('SELECT reserved_micro + spent_micro AS n FROM usage_pool_days WHERE day = ?', intlZone(zone)(nowMs).date))
    return { monthMicro: month?.n ?? 0, dayMicro: day?.n ?? 0 }
  }

  async function stateOf(cur: Current | null, nowMs: number): Promise<ProactiveState> {
    const facts = await brandFacts(db)
    const v = cur?.values ?? DEFAULTS
    const read: GateRead = !cur ? { kind: 'absent' } : cur.unreadable ? { kind: 'corrupt', why: 'unreadable', raw: {} } : {
      kind: 'row',
      gate: { ...v, epoch: cur.epoch, rev: cur.rev, updatedBy: cur.updatedBy as string, updatedAtMs: cur.updatedAtMs as number },
    }
    const on = buildOn()
    let pool: ProactiveState['pool']
    if (typeof facts.tz !== 'string') {
      // A zone the runtime doesn't know stops background work (N55): the pool shows off, never a guessed day.
      pool = { capMicro: 0, spentMicro: 0, todayMicro: 0, dayShareMicro: 0, state: 'off' }
    } else {
      const use = await poolUse(nowMs, facts.tz)
      const state = poolStateOf({ buildOn: on, read, nowMs, zone: facts.tz, use })
      const cap = read.kind === 'row' && state !== 'off' ? capOf(read.gate) : 0
      pool = { capMicro: cap, spentMicro: use.monthMicro, todayMicro: use.dayMicro, dayShareMicro: dayShareOf(cap, poolMonthKey(nowMs, facts.tz).slice(0, 7)), state }
    }
    const at = cur?.updatedAtMs ?? null
    return ProactiveStateSchema.parse({
      available: on,
      enabled: v.enabled,
      budgetMicro: v.budgetMicro,
      budgetSetBy: v.budgetSetBy,
      adminBudgetSet: adminSet(v),
      quietFrom: v.quietFrom,
      quietTo: v.quietTo,
      briefAt: v.briefAt,
      epoch: Math.min(cur?.epoch ?? 0, 999_999_999),
      rev: Math.min(cur?.rev ?? 0, 999_999_999),
      updatedBy: cur?.updatedBy ?? null,
      updatedAt: at === null ? null : { iso: new Date(at).toISOString(), ms: at },
      pool,
      unreadable: cur?.unreadable ?? false,
    })
  }

  /** A guarded audit line: written only where the gate took this batch's stamp. */
  const line = (args: AuditArgs, at: At, stamp: string): Stmt => {
    const plain = auditInsert({ atMs: at.nowMs, actorId: at.actorId, requestId: at.requestId, target: null, args }, null)
    return hook(stmt(`${AUDIT_COLUMNS} SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${STAMPED}`, ...plain.params, stamp))
  }

  /** The gate's write: the first row (rev 1) only where none exists, else the row at the `rev` it was read at. */
  function writeGate(prevRev: number | null, v: Values, epoch: number, at: At, stamp: string): Stmt {
    const cols = [v.enabled ? 1 : 0, epoch, v.budgetMicro, v.budgetSetBy, v.quietFrom, v.quietTo, v.briefAt, at.actorId, at.nowMs, stamp]
    if (prevRev === null) {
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
      ...cols, prevRev,
    )
  }

  return {
    /** Whether this build may turn it on (`PROACTIVE_ON`, or the test and eval builds). */
    buildOn,

    /** Route 180: the settings and the pool now (a corrupt row: off and `unreadable`). */
    async state(nowMs: number): Promise<ProactiveState> {
      return stateOf(await current(), nowMs)
    },

    /**
     * Route 181: the change at `ifRev`, under Q12's rules. A change that leaves every value as it is writes nothing and
     * answers the state. A switch (or a repair) raises BrandAgent's generation through `gen` first (N54), then writes
     * one batch.
     */
    async update(change: ProactiveUpdate, by: ProactiveActor, at: At, gen: ProactiveGen): Promise<ProactiveUpdateResult> {
      if (by.kind !== 'admin' && by.kind !== 'inhouse') throw new Error('proactive: only an Admin or the Inhouse team changes it')
      const cur = await current()
      if (change.ifRev !== (cur?.rev ?? 0)) return { conflict: await stateOf(cur, at.nowMs) }
      const was = cur?.values ?? DEFAULTS
      const repair = cur?.unreadable === true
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
      // A change that leaves every value as it is (a retry) writes nothing, whoever sends it. A corrupt row always is.
      if (!repair && !switched && !budgetChanged && !quietChanged && !briefChanged) return { ok: await stateOf(cur, at.nowMs) }

      // Q12. The Inhouse team never sets or raises the budget; it acts only within a budget an Admin set, and may always
      // turn it off (a corrupt row too: off is all it may do there).
      if (by.kind === 'inhouse') {
        const onlyOff = change.enabled === false && change.budgetMicro === undefined && change.quietFrom === undefined
          && change.quietTo === undefined && change.briefAt === undefined
        if (budgetChanged && (was.budgetMicro === null || (next.budgetMicro as number) > was.budgetMicro)) return { refused: 'admin_only_budget' }
        if (!onlyOff && (repair || !adminSet(was))) return { refused: 'admin_budget_required' }
      } else if (budgetChanged) {
        next.budgetSetBy = by.memberId
      }
      const turningOn = switched && next.enabled
      const turningOff = switched && !next.enabled
      if (turningOn && !buildOn()) return { refused: 'proactive_off_build' }
      if (next.enabled && !adminSet(next)) return { invalid: 'budget_required' }
      if (turningOn && typeof (await brandFacts(db)).tz !== 'string') return { invalid: 'tz_invalid' }
      // Every save but an off keeps the brief time out of quiet hours, so a later plain "on" is never refused for it.
      if (!turningOff && (next.enabled || quietChanged || briefChanged) && inWindow(next.briefAt, next.quietFrom, next.quietTo)) {
        return { invalid: 'brief_in_quiet' }
      }

      const from = cur?.epoch ?? 0
      const bump = switched || repair
      const epoch = bump ? await gen.raise(from + 1) : from
      if (!Number.isSafeInteger(epoch) || (bump && epoch <= from)) throw new Error(`proactive: BrandAgent answered generation ${epoch} for at least ${from + 1}`)

      const stamp = writeStamp(at.requestId)
      const stmts: Stmt[] = [writeGate(cur ? cur.rev : null, next, epoch, at, stamp)]
      if (bump && !next.enabled) stmts.push(...withdrawBackgroundStmts(stamp, at))
      if (bump) stmts.push(line({ action: 'proactive.switched', enabled: next.enabled, epoch }, at, stamp))
      const changed = [...(budgetChanged ? ['budget' as const] : []), ...(quietChanged ? ['quiet_hours' as const] : []), ...(briefChanged ? ['brief_at' as const] : [])]
      if (changed.length > 0) {
        stmts.push(line({ action: 'proactive.settings_changed', changed, ...(budgetChanged ? { budgetMicro: next.budgetMicro as number } : {}) }, at, stamp))
      }
      const prepared = stmts.map(s => db.prepare(s.sql).bind(...s.params))
      if (bump) {
        prepared.push(recordActivity(db,
          { template: 'proactive_switched', fields: { state: next.enabled ? 'on' : 'off' }, kind: 'change', actorId: at.actorId, atMs: at.nowMs },
          { source: 'proactive', key: `switched|${stamp}` },
          { sql: STAMPED, params: [stamp] }))
      }
      const results = await storage('D1', () => db.batch(prepared))
      const after = await current()
      if (results[0]!.meta.changes !== 1) return { conflict: await stateOf(after, at.nowMs) }
      if (!after || after.unreadable) throw new Error('proactive: the gate row after its write is missing or unreadable')
      return { ok: await stateOf(after, at.nowMs) }
    },
  }
}
export type ProactiveStore = ReturnType<typeof proactiveStore>
