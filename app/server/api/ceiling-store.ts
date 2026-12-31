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
//
// An Admin's Always allow for the whole workspace goes in the same batch (permissions/grants.ts `workspaceAlwaysStmts`):
// a grant the brand holds on every scope of the operation, so the claim, the daily count and the lapse on a new
// connection are the ones every grant has. What always asks never takes one: refused here, and `decideCore` puts an
// operation's effects before any grant.
import { CeilingRowSchema } from '../../shared/contract/ceiling.ts'
import type { CeilingRow, CeilingValues } from '../../shared/contract/ceiling.ts'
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
import { EFFECT_GUARDRAILS } from '../permissions/decide.ts'
import { alwaysAllowed, workspaceAlwaysStmts } from '../permissions/grants.ts'
import type { AlwaysChange } from '../permissions/grants.ts'

/** The tool each operation on the ceiling writes to (every one writes to an account connector). */
export const TOOL: Readonly<Record<AccountConnector, string>> = { shopify: 'Shopify', slack: 'Slack' }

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
function rowOf(key: CeilingOperationKey, r: CeilingDbRow | undefined, currency: string | null, always: ReadonlySet<string>): CeilingRow {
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
    always: always.has(key),
    rev: r ? r.rev : null,
    updatedAt: r ? { iso: new Date(r.updated_at_ms).toISOString(), ms: r.updated_at_ms } : null,
    updatedBy: r ? r.updated_by : null,
  })
}

export type CeilingChange = { operation: CeilingOperationKey; ifRev: number | null; always?: boolean | undefined } & CeilingValues

/**
 * Whether an Admin may set it to Always allow: a change in Shopify that has no effect flag and that a member may approve.
 * Posting to Slack has its own setting on Slack's page, one channel at a time.
 */
function takesAlways(key: CeilingOperationKey): boolean {
  const e = ceilingEntry(key)
  return e.connector === 'shopify' && e.memberMay && EFFECT_GUARDRAILS.every(g => !e.effects[g])
}

/** The store over `db`. */
export function ceilingStore({ db, hook = s => s }: { db: D1Database; hook?: AuditHook }) {
  const read = async (key: CeilingOperationKey): Promise<CeilingDbRow | null> =>
    first<CeilingDbRow>(db, stmt(`SELECT ${COLUMNS} FROM permission_ceiling WHERE operation = ?`, key))
  /** The connected Shopify store's connection date and currency (copied from the hub, as the outbox's facts read it), or null. */
  const shop = () => first<{ gen: number; currency: string | null }>(db, stmt(
    `SELECT connected_at_ms AS gen, currency FROM connector_accounts WHERE account_id = ? AND connected_at_ms IS NOT NULL
       AND (disconnected_at_ms IS NULL OR disconnected_at_ms < connected_at_ms)`, ACCOUNT_IDS.shopify))

  return {
    /** Every operation in the table, in its order, each with its row or the suggested values. */
    async list(): Promise<CeilingRow[]> {
      const [rows, store, always] = await Promise.all([all<CeilingDbRow>(db, stmt(`SELECT ${COLUMNS} FROM permission_ceiling`)), shop(), alwaysAllowed(db)])
      const by = new Map(rows.map(r => [r.operation, r]))
      // Every operation on the ceiling. Not `mcp.tool.call`: each tool's own mode and an OK for each call govern it.
      return CEILING_OPERATIONS.map(k => rowOf(k, by.get(k), store?.currency ?? null, always))
    },
    /**
     * The operation's row after the change, `conflict` with it as it is now (null `ifRev` and a row exists, or a stale
     * `rev`), `refused` (nothing written: Always allow for one that always asks, or with no store connected), or `notWriter`
     * (nothing written, no row shown) once the caller is no longer an active Admin: a demotion or removal that commits
     * after the route let the request through stops the change, read in the change's own statements as settings do.
     */
    async set(change: CeilingChange, at: At): Promise<{ ok: CeilingRow } | { conflict: CeilingRow } | { refused: 'always_asks' | 'not_connected' } | { notWriter: true }> {
      const { operation, ifRev, always, ...values } = change
      const writer = { sql: `EXISTS (SELECT 1 FROM members bw WHERE bw.id = ? AND ${BRAND_WRITER})`, params: [at.actorId] }
      const stillWriter = async () => (await first<{ one: number }>(db, stmt(`SELECT ${writer.sql} AS one`, ...writer.params)))?.one === 1
      const [before, store, held, writes] = await Promise.all([read(operation), shop(), alwaysAllowed(db), stillWriter()])
      const currency = store?.currency ?? null
      if (!writes) return { notWriter: true }
      const stale = ifRev === null ? before !== null : before === null || before.rev !== ifRev
      if (stale) return { conflict: rowOf(operation, before ?? undefined, currency, held) }
      if (always === true && !takesAlways(operation)) return { refused: 'always_asks' }
      if (always === true && !store) return { refused: 'not_connected' }
      const rev = ceilingAtRev(operation, ifRev)
      // Setting Always allow also needs the store still on the connection just read, or nothing is written at all.
      const also = always === true && store ? {
        sql: `${writer.sql} AND EXISTS (SELECT 1 FROM connector_accounts aa WHERE aa.account_id = ? AND aa.connected_at_ms = ?
          AND (aa.disconnected_at_ms IS NULL OR aa.disconnected_at_ms < aa.connected_at_ms))`,
        params: [...writer.params, ACCOUNT_IDS.shopify, store.gen],
      } : writer
      const guard = { sql: `${rev.sql} AND ${also.sql}`, params: [...rev.params, ...also.params] }
      // The line first, under the same condition as the row's write: both in one batch, so both apply or neither.
      // `auditInsert` checks the line against the audit schema; its values are the line's columns in order.
      const plain = auditInsert({
        atMs: at.nowMs, actorId: at.actorId, requestId: at.requestId, target: null,
        args: { action: 'ceiling.changed', operation, old: before ? valuesOf(before) : null, new: values },
      }, null)
      const line = hook(stmt(`${AUDIT_COLUMNS} SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}`, ...plain.params, ...guard.params))
      // This change's own line, which lands only with its row: a stale one, even in the same millisecond, moves no level.
      const applied = {
        sql: "SELECT 1 FROM audit_log WHERE action = 'ceiling.changed' AND target_kind IS NULL AND target_id IS NULL AND req_id = ?",
        params: [at.requestId],
      }
      // Left out, the level stays as it is.
      const level: AlwaysChange | null = !values.enabled || always === false ? { do: 'end' }
        : held.has(operation) ? { do: 'move' }
          : always && store ? { do: 'start', accountId: ACCOUNT_IDS.shopify, accountGen: store.gen, perDay: values.perDayMax } : null
      const results = await runBatch(db, [
        line, setCeilingStmt({ operation, ...values, ifRev, actorId: at.actorId, nowMs: at.nowMs, also }),
        ...(level ? workspaceAlwaysStmts(operation, level, applied, at).map(hook) : []),
      ])
      if (results[1]!.meta.changes !== 1 && !(await stillWriter())) return { notWriter: true }
      if (results[1]!.meta.changes !== 1 && always === true && !(await shop())) return { refused: 'not_connected' }
      const [after, now] = await Promise.all([read(operation), alwaysAllowed(db)])
      if (results[1]!.meta.changes !== 1) return { conflict: rowOf(operation, after ?? undefined, currency, now) }
      if (!after) throw new Error(`ceiling: ${operation} has no row after its change`)
      return { ok: rowOf(operation, after, currency, now) }
    },
  }
}
export type CeilingStore = ReturnType<typeof ceilingStore>
