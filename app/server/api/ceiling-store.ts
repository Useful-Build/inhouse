// The ceiling's store: routes 150 and 151 read and change it through `Stores.ceiling`
// (api/ceiling.ts has the handlers). Its own module, with no HTTP imports, so the stores load anywhere they do (the
// sandbox seed imports them in plain Node).
//
// One change is one batch: the `ceiling.changed` audit line, then the row, both under the same "still as read"
// condition (permissions/ceiling.ts `ceilingAtRev`) and only while the writer is still an active Admin
// (`BRAND_WRITER`, as settings writes read it), so a stale change, or one whose writer lost the role on the way,
// writes neither. The row goes through the
// ceiling's one writer (`setCeilingStmt`): lowering any value raises `lowered_rev` there, and disabling an operation
// lapses its approved actions at their next claim (the claim's guard reads the row). server/ceiling-boundary.test.ts
// checks nothing else writes the table, and that only the route calls `set`. Who may change it (an Admin) is the
// route's check, where the caller is known.
import { CeilingRowSchema } from '../../shared/contract/ceiling.ts'
import type { CeilingRow, CeilingValues } from '../../shared/contract/ceiling.ts'
import type { Guardrail } from '../../shared/contract/permissions.ts'
import { CEILING_OPERATIONS, operationData } from '../../shared/packs/installed.ts'
import type { CeilingOperationKey } from '../../shared/packs/installed.ts'
import { auditInsert } from '../db/audit.ts'
import type { AuditHook } from '../db/audit.ts'
import type { At } from '../db/members.ts'
import { BRAND_WRITER } from '../db/settings.ts'
import { all, first, runBatch, stmt } from '../db/sql.ts'
import { ACCOUNT_IDS } from '../outbox/facts.ts'
import { ceilingEntry } from '../outbox/operations/index.ts'
import type { AccountConnector } from '../outbox/operations/types.ts'
import { CEILING_LIMIT_DEFAULTS, ceilingAtRev, setCeilingStmt } from '../permissions/ceiling.ts'

/** The tool each operation on the ceiling writes to (every one writes to an account connector). */
export const TOOL: Readonly<Record<AccountConnector, string>> = { shopify: 'Shopify', slack: 'Slack' }
/** The guardrails an operation's effects always apply, each an `Effects` flag (contract-coverage.test.ts checks every one is). */
export const EFFECT_GUARDRAILS = ['money', 'customer', 'destructive', 'access', 'unreviewed'] as const satisfies readonly Guardrail[]

interface CeilingDbRow {
  operation: string
  enabled: number
  per_day_max: number
  units_max: number
  bulk_threshold: number
  batch_max: number
  rev: number
  updated_at_ms: number
  updated_by: string
}

const AUDIT_COLUMNS = 'INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id)'
const COLUMNS = 'operation, enabled, per_day_max, units_max, bulk_threshold, batch_max, rev, updated_at_ms, updated_by'
const valuesOf = (r: CeilingDbRow): CeilingValues =>
  ({ enabled: r.enabled === 1, perDayMax: r.per_day_max, unitsMax: r.units_max, bulkThreshold: r.bulk_threshold, batchMax: r.batch_max })

/**
 * One operation as the page lists it: its row, or off with the suggested values while it has none. `currency`: the
 * connected Shopify store's (0790), what a money operation's limits are in; null while no store names one.
 */
function rowOf(key: CeilingOperationKey, r: CeilingDbRow | undefined, currency: string | null): CeilingRow {
  const e = ceilingEntry(key)
  // The title and which limits apply come from the operation's data (shared/packs), its line on
  // this page from its entry (`pageLine`).
  const { title, limits } = operationData(key)
  const suggested = e.defaults.ceiling
  const values: CeilingValues = r
    ? valuesOf(r)
    : { enabled: false, ...suggested, bulkThreshold: CEILING_LIMIT_DEFAULTS.bulkThreshold, batchMax: CEILING_LIMIT_DEFAULTS.batchMax }
  return CeilingRowSchema.parse({
    ...values,
    operation: key,
    title,
    description: e.pageLine,
    tool: TOOL[e.connector],
    // A money operation's units are the shop's minor currency units: the page shows them as money in its currency.
    measure: limits.money ? { kind: 'money', currency } : { kind: 'count', label: e.unitsLabel },
    applies: { perDay: limits.perDay, batch: limits.batch },
    guardrails: EFFECT_GUARDRAILS.filter(g => e.effects[g]),
    ...(e.customerNotTold ? { customerNotTold: true } : {}),
    approverKind: e.memberMay ? 'person' : 'admins',
    suggested,
    rev: r ? r.rev : null,
    updatedAt: r ? { iso: new Date(r.updated_at_ms).toISOString(), ms: r.updated_at_ms } : null,
    updatedBy: r ? r.updated_by : null,
  })
}

export type CeilingChange = { operation: CeilingOperationKey; ifRev: number | null } & CeilingValues

/** The store over `db`. */
export function ceilingStore({ db, hook = s => s }: { db: D1Database; hook?: AuditHook }) {
  const read = async (key: CeilingOperationKey): Promise<CeilingDbRow | null> =>
    first<CeilingDbRow>(db, stmt(`SELECT ${COLUMNS} FROM permission_ceiling WHERE operation = ?`, key))
  /** The connected Shopify store's currency (copied from the hub, as the outbox's facts read it), or null. */
  const shopCurrency = async (): Promise<string | null> => (await first<{ currency: string | null }>(db, stmt(
    `SELECT currency FROM connector_accounts WHERE account_id = ? AND connected_at_ms IS NOT NULL
       AND (disconnected_at_ms IS NULL OR disconnected_at_ms < connected_at_ms)`, ACCOUNT_IDS.shopify)))?.currency ?? null

  return {
    /** Every operation in the table, in its order, each with its row or the suggested values. */
    async list(): Promise<CeilingRow[]> {
      const [rows, currency] = await Promise.all([all<CeilingDbRow>(db, stmt(`SELECT ${COLUMNS} FROM permission_ceiling`)), shopCurrency()])
      const by = new Map(rows.map(r => [r.operation, r]))
      // Every operation on the ceiling. Not `mcp.tool.call`: each tool's own mode and an OK for each call govern it.
      return CEILING_OPERATIONS.map(k => rowOf(k, by.get(k), currency))
    },
    /**
     * The operation's row after the change, `conflict` with it as it is now (null `ifRev` and a row exists, or a stale
     * `rev`), or `notWriter` (nothing written,
     * no row shown) once the caller is no longer an active Admin: a demotion or removal that commits
     * after the route let the request through stops the change, read in the change's own statements as settings do.
     */
    async set(change: CeilingChange, at: At): Promise<{ ok: CeilingRow } | { conflict: CeilingRow } | { notWriter: true }> {
      const { operation, ifRev, ...values } = change
      const writer = { sql: `EXISTS (SELECT 1 FROM members bw WHERE bw.id = ? AND ${BRAND_WRITER})`, params: [at.actorId] }
      const stillWriter = async () => (await first<{ one: number }>(db, stmt(`SELECT ${writer.sql} AS one`, ...writer.params)))?.one === 1
      const [before, currency, writes] = await Promise.all([read(operation), shopCurrency(), stillWriter()])
      if (!writes) return { notWriter: true }
      const stale = ifRev === null ? before !== null : before === null || before.rev !== ifRev
      if (stale) return { conflict: rowOf(operation, before ?? undefined, currency) }
      const rev = ceilingAtRev(operation, ifRev)
      const guard = { sql: `${rev.sql} AND ${writer.sql}`, params: [...rev.params, ...writer.params] }
      // The line first, under the same condition as the row's write: both in one batch, so both apply or neither.
      // `auditInsert` checks the line against the audit schema; its values are the line's columns in order.
      const plain = auditInsert({
        atMs: at.nowMs, actorId: at.actorId, requestId: at.requestId, target: null,
        args: { action: 'ceiling.changed', operation, old: before ? valuesOf(before) : null, new: values },
      }, null)
      const line = hook(stmt(`${AUDIT_COLUMNS} SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}`, ...plain.params, ...guard.params))
      const results = await runBatch(db, [line, setCeilingStmt({ operation, ...values, ifRev, actorId: at.actorId, nowMs: at.nowMs, also: writer })])
      if (results[1]!.meta.changes !== 1 && !(await stillWriter())) return { notWriter: true }
      const after = await read(operation)
      if (results[1]!.meta.changes !== 1) return { conflict: rowOf(operation, after ?? undefined, currency) }
      if (!after) throw new Error(`ceiling: ${operation} has no row after its change`)
      return { ok: rowOf(operation, after, currency) }
    },
  }
}
export type CeilingStore = ReturnType<typeof ceilingStore>
