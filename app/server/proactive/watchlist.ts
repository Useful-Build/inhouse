// The watchlist's store (Stage 1 M5-W, N56): `watch_checks`. A check is a script the agent suggested and an Admin accepted;
// the script, its hash and the tools its dry run called are written once, at the suggestion, and no write here ever
// changes them. The agent only ever makes a `suggested` row (never active, never enabled); an Admin (or the Inhouse team
// under a live grant, as the access matrix has it) accepts, declines, edits the five editable fields or removes it.
//
// Every write is one `DB.batch` (one transaction): the row's statement carries every rule that can race in its own WHERE
// (the `rev` read, the state, the script's hash, the caps), and each line that goes with it (the audit line, the Activity
// line, the Admins' notice, the revoked grants, the resolved findings) is guarded on the row this very write stamped, so a
// write that matched nothing leaves nothing behind and a line that fails takes the change with it.
//
// Caps (N56, PROACTIVE_QUOTAS): 20 suggested, 10 active (a turned-off check still counts: turning it off is the only
// mute, and it stays on the list), and the planned polls of the active, enabled checks at most 150 a day, each check
// counting `ceil(1440 / every_min)`. The SQL holds them; the reasons are worked out from the rows after a refusal.
//
// Removal (route 187) is soft (`state = 'removed'`, kept 30 days by retention) and, in the same batch, revokes the check's
// live background grants (`runs_in = 'background'`, scope names the check: N63) and resolves the check's open findings
// (otherwise retention keeps a removed check and its findings forever: ops/retention/rules.ts). The finding statement is
// the one D's store uses (`UPDATE findings SET state = 'resolved', rev = rev + 1, last_changed_ms = ?` on the check's open
// rows), written here as one guarded statement so this package doesn't wait on D's merge.
import { z } from 'zod'
import type { WatchChangeSchema } from '../../shared/contract/audit.ts'
import type { AuditArgs } from '../../shared/contract/audit.ts'
import { WatchCheckIdSchema, WatchRuleSchema, WatchToolSchema, WatchFieldSchema, WATCH_LIMITS, ScriptHashSchema } from '../../shared/contract/watchlist.ts'
import type { UpdateWatchBody, WatchCheck, WatchDefinition, WatchlistAnswer } from '../../shared/contract/watchlist.ts'
import { PROACTIVE_QUOTAS } from '../../shared/contract/proactive.ts'
import { auditInsert } from '../db/audit.ts'
import type { AuditHook } from '../db/audit.ts'
import { writeStamp } from '../db/ids.ts'
import { storage } from '../db/sql.ts'
import { stmt } from '../db/sql-statement.ts'
import type { SqlValue, Stmt } from '../db/sql-statement.ts'
import { checkActivity, guardedInsertSql } from '../activity/store.ts'
import { NOTICE_INSERT_SQL, checkNotice } from '../notices/store.ts'
import type { NoticeInput } from '../notices/store.ts'
import { NOTICE_TEMPLATES } from '../notices/templates.ts'

export interface At { actorId: string; requestId: string; nowMs: number }
type WatchChange = z.infer<typeof WatchChangeSchema>

/** The key a background grant's scope names its check by (`{ shop, tags, check }`, N63: G1a builds it, G1b makes the grant). */
export const BACKGROUND_SCOPE_CHECK_KEY = 'check'

/** Why a write was refused after the row was found (the 409's reason). `removed` is the existing reason of a check already removed. */
export type WatchRefusal = 'not_suggested' | 'not_active' | 'removed' | 'script_changed' | 'too_many_active' | 'too_many_polls'
export type WriteOutcome =
  | { ok: WatchCheck }
  | { notFound: true }
  /** `current` is the check as it is; `reason` is absent for a stale `ifRev`. */
  | { conflict: WatchCheck; reason?: WatchRefusal }

export type SuggestOutcome = { ok: WatchCheck } | { refused: 'inactive' | 'too_many_suggested' }

export interface WatchlistStore {
  /** Route 183: suggested and active checks first, then the rest, newest first; scripts only when `scripts`. */
  list(opts: { scripts: boolean }): Promise<WatchlistAnswer>
  get(id: string): Promise<WatchCheck | null>
  /** `watchlist_suggest`: one `suggested` row, one audit line and one Admins notice, or nothing. */
  suggest(def: WatchDefinition, tools: readonly string[], at: At & { chatId: string }): Promise<SuggestOutcome>
  /** Route 184. */
  accept(id: string, body: { scriptHash: string; ifRev: number } & Omit<UpdateWatchBody, 'ifRev'>, at: At): Promise<WriteOutcome>
  /** Route 185. */
  decline(id: string, ifRev: number, at: At): Promise<WriteOutcome>
  /** Route 186. */
  update(id: string, body: UpdateWatchBody, at: At): Promise<WriteOutcome>
  /** Route 187. */
  remove(id: string, ifRev: number, at: At): Promise<WriteOutcome>
}

interface Row {
  id: string
  state: 'suggested' | 'active' | 'declined' | 'removed'
  name: string
  mode: 'threshold' | 'triage'
  script: string
  script_hash: string
  tools_json: string
  rule_json: string
  entity: string
  watch_json: string
  every_min: number
  urgent: number
  may_act: number
  enabled: number
  suggested_by: string | null
  suggested_chat: string | null
  accepted_by: string | null
  accepted_at_ms: number | null
  rev: number
  next_due_ms: number | null
  last_poll_ms: number | null
  last_status: 'complete' | 'incomplete' | 'failed' | 'paused' | null
  created_at_ms: number
  removed_at_ms: number | null
}

const ToolsSchema = z.array(WatchToolSchema).max(WATCH_LIMITS.toolsMax)
const WatchFieldsSchema = z.array(WatchFieldSchema).max(WATCH_LIMITS.watchFieldsMax)
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })

/** The polls a day one check plans at `everyMin` minutes. */
export const plannedPolls = (everyMin: number): number => Math.ceil(1440 / everyMin)

/** The same sum in SQL, over the active, enabled checks (an `every_min` of 30 to 1,440: the table's CHECK). */
const PLANNED_SQL = '(1440 + every_min - 1) / every_min'

const ACTIVE_PERSON = "EXISTS (SELECT 1 FROM members WHERE id = ? AND kind = 'person' AND status = 'active' AND pseudonymised_at_ms IS NULL)"
const AUDIT_COLUMNS = 'INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id)'
const STAMPED = 'EXISTS (SELECT 1 FROM watch_checks WHERE id = ? AND stamp = ?)'
const COLUMNS = 'id, state, name, mode, script, script_hash, tools_json, rule_json, entity, watch_json, every_min, urgent, may_act, enabled, suggested_by, suggested_chat, accepted_by, accepted_at_ms, rev, next_due_ms, last_poll_ms, last_status, created_at_ms, removed_at_ms'

/** The stored row as route 183 serves it. A corrupt column fails loud (never a guessed value). */
export function checkOf(r: Row, scripts: boolean): WatchCheck {
  return {
    id: WatchCheckIdSchema.parse(r.id),
    rev: r.rev,
    state: r.state,
    name: r.name,
    mode: r.mode,
    rule: WatchRuleSchema.parse(JSON.parse(r.rule_json)),
    entity: r.entity,
    watch: WatchFieldsSchema.parse(JSON.parse(r.watch_json)),
    every: r.every_min,
    urgent: r.urgent === 1,
    mayAct: r.may_act === 1,
    enabled: r.enabled === 1,
    tools: ToolsSchema.parse(JSON.parse(r.tools_json)),
    scriptHash: ScriptHashSchema.parse(r.script_hash),
    ...(scripts ? { script: r.script } : {}),
    suggestedBy: r.suggested_by,
    acceptedBy: r.accepted_by,
    acceptedAt: r.accepted_at_ms === null ? null : instant(r.accepted_at_ms),
    lastPolled: r.last_poll_ms === null ? null : instant(r.last_poll_ms),
    nextDue: r.next_due_ms === null ? null : instant(r.next_due_ms),
    lastStatus: r.last_status,
  }
}

const base64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
/** `wc_` + 128 random bits (25 characters: the table's CHECK and `WatchCheckIdSchema`). */
export const newCheckId = (): string => `wc_${base64url(crypto.getRandomValues(new Uint8Array(16)))}`

/** The SHA-256 of the script as UTF-8, hex: what an Admin accepts and a poll compares before it runs anything. */
export async function scriptHashOf(script: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script))
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** The next time a poll is due after an edit (N60): now when it was never polled or the new interval has passed; null while off. */
export function nextDueAfter(enabled: boolean, lastPollMs: number | null, everyMin: number, nowMs: number): number | null {
  if (!enabled) return null
  return lastPollMs === null ? nowMs : Math.max(nowMs, lastPollMs + everyMin * 60_000)
}

export interface WatchlistDeps {
  db: D1Database
  /** Tests only: swaps every audit statement (an invalid one proves the batch rolls back with it). */
  hook?: AuditHook
  /** Tests only: runs between a refused batch and the re-read that works out why (a cap may free up in that gap). */
  beforeReread?: () => Promise<void>
}

export function watchlistStore({ db, hook, beforeReread }: WatchlistDeps): WatchlistStore {
  const swap = hook ?? ((s: Stmt) => s)
  const prepare = (s: Stmt): D1PreparedStatement => db.prepare(s.sql).bind(...s.params)
  const batch = (stmts: readonly Stmt[]): Promise<D1Result[]> => storage('D1', () => db.batch(stmts.map(prepare)))

  const readRow = (id: string): Promise<Row | null> => storage('D1', () => db.prepare(`SELECT ${COLUMNS} FROM watch_checks WHERE id = ?`).bind(id).first<Row>())
  const must = async (id: string): Promise<WatchCheck> => {
    const r = await readRow(id)
    if (!r) throw new Error(`watchlist: ${id} vanished after its write`)
    return checkOf(r, true)
  }

  /** An audit line, validated by the contract, written only where this batch's stamp is on the check. */
  const line = (args: AuditArgs, id: string, at: At, stamp: string): Stmt => {
    const plain = auditInsert({ atMs: at.nowMs, actorId: at.actorId, requestId: at.requestId, target: null, args }, null)
    return swap(stmt(`${AUDIT_COLUMNS} SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${STAMPED}`, ...plain.params, id, stamp))
  }

  /** The Activity line, guarded the same way (the writer's own statement and binding order, activity/store.ts `recordActivity`). */
  const activity = (template: 'watch_accepted' | 'watch_removed', id: string, at: At, stamp: string): Stmt => {
    const input = { template, fields: {}, kind: 'change', actorId: at.actorId, atMs: at.nowMs } as const
    const key = { source: 'watchlist', key: `${id}:${template}` }
    checkActivity(input, key)
    return stmt(
      guardedInsertSql(STAMPED),
      `a_${crypto.randomUUID().replaceAll('-', '')}`, at.nowMs, 'change', null, template, '{}', at.actorId, null, null, key.source, key.key, id, stamp,
    )
  }

  return {
    async list({ scripts }) {
      const rows = (await storage('D1', () => db.prepare(
        `SELECT ${COLUMNS} FROM watch_checks
         ORDER BY CASE state WHEN 'suggested' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, created_at_ms DESC, id LIMIT 200`,
      ).all<Row>())).results
      const planned = await storage('D1', () => db.prepare(`SELECT COALESCE(SUM(${PLANNED_SQL}), 0) AS n FROM watch_checks WHERE state = 'active' AND enabled = 1`).first<number>('n'))
      return { checks: rows.map(r => checkOf(r, scripts)), plannedPollsPerDay: planned ?? 0 }
    },

    async get(id) {
      const r = await readRow(id)
      return r ? checkOf(r, true) : null
    },

    async suggest(def, tools, at) {
      const id = newCheckId()
      const stamp = writeStamp(at.requestId)
      const hash = await scriptHashOf(def.script)
      const notice: NoticeInput = { id: `ws_${id}`, audience: 'admins', template: 'watch_suggested', fields: {}, icon: 'visibility', link: { to: 'page', page: 'routines' }, atMs: at.nowMs }
      const { t, link } = checkNotice(NOTICE_TEMPLATES, notice)
      const noticeSql = NOTICE_INSERT_SQL.replace(/ VALUES \(([?, ]+)\) ON CONFLICT/, (_m, marks: string) => ` SELECT ${marks} WHERE ${STAMPED} ON CONFLICT`)
      if (noticeSql === NOTICE_INSERT_SQL) throw new Error('watchlist: the notice insert has no VALUES list')
      const results = await batch([
        stmt(
          `INSERT INTO watch_checks (id, state, name, mode, script, script_hash, tools_json, rule_json, entity, watch_json, every_min, urgent, may_act, enabled,
             suggested_by, suggested_chat, rev, created_at_ms, stamp)
           SELECT ?, 'suggested', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, 1, ?, ?
           WHERE (SELECT count(*) FROM watch_checks WHERE state = 'suggested') < ? AND ${ACTIVE_PERSON}`,
          id, def.name, def.mode, def.script, hash, JSON.stringify(tools), JSON.stringify(def.rule), def.entity, JSON.stringify(def.watch), def.every, def.urgent ? 1 : 0,
          at.actorId, at.chatId, at.nowMs, stamp, PROACTIVE_QUOTAS.suggestedChecks, at.actorId,
        ),
        line({ action: 'watch.suggested', checkId: id, mode: def.mode }, id, at, stamp),
        stmt(
          noticeSql, notice.id, notice.audience, null, notice.template, JSON.stringify(notice.fields), null, notice.icon, null, notice.atMs, 0, JSON.stringify(link), t.source, id, stamp,
        ),
      ])
      if (results[0]!.meta.changes === 1) return { ok: await must(id) }
      const active = await storage('D1', () => db.prepare(`SELECT 1 AS n WHERE ${ACTIVE_PERSON}`).bind(at.actorId).first())
      return { refused: active === null ? 'inactive' : 'too_many_suggested' }
    },

    async accept(id, body, at) {
      const row = await readRow(id)
      if (!row) return { notFound: true }
      const cur = checkOf(row, true)
      if (row.rev !== body.ifRev) return { conflict: cur }
      if (row.state !== 'suggested') return { conflict: cur, reason: row.state === 'removed' ? 'removed' : 'not_suggested' }
      if (row.script_hash !== body.scriptHash) return { conflict: cur, reason: 'script_changed' }
      const next = {
        name: body.name?.trim() ?? row.name, every: body.every ?? row.every_min, urgent: body.urgent ?? row.urgent === 1,
        mayAct: body.mayAct ?? false, enabled: body.enabled ?? true,
      }
      // Against what the suggestion offered: an accept turns it on, so only an explicit "off" or "may act" counts as a change.
      const changed = changesOf({ ...row, enabled: 1 }, next)
      const stamp = writeStamp(at.requestId)
      const results = await batch([
        stmt(
          `UPDATE watch_checks SET state = 'active', name = ?, every_min = ?, urgent = ?, may_act = ?, enabled = ?, accepted_by = ?, accepted_at_ms = ?,
             next_due_ms = ?, rev = rev + 1, stamp = ?
           WHERE id = ? AND rev = ? AND state = 'suggested' AND script_hash = ?
             AND (SELECT count(*) FROM watch_checks WHERE state = 'active') < ?
             AND (? = 0 OR (SELECT COALESCE(SUM(${PLANNED_SQL}), 0) FROM watch_checks WHERE state = 'active' AND enabled = 1) + ? <= ?)`,
          next.name, next.every, next.urgent ? 1 : 0, next.mayAct ? 1 : 0, next.enabled ? 1 : 0, at.actorId, at.nowMs,
          nextDueAfter(next.enabled, null, next.every, at.nowMs), stamp,
          id, body.ifRev, body.scriptHash, PROACTIVE_QUOTAS.activeChecks, next.enabled ? 1 : 0, plannedPolls(next.every), PROACTIVE_QUOTAS.plannedPollsPerDay,
        ),
        line({ action: 'watch.accepted', checkId: id, scriptHash: body.scriptHash }, id, at, stamp),
        ...(changed.length > 0 ? [line({ action: 'watch.changed', checkId: id, changed }, id, at, stamp)] : []),
        activity('watch_accepted', id, at, stamp),
      ])
      if (results[0]!.meta.changes === 1) return { ok: await must(id) }
      return refusedAfter(id, body.ifRev, 'accept', next.enabled, next.every)
    },

    async decline(id, ifRev, at) {
      const row = await readRow(id)
      if (!row) return { notFound: true }
      if (row.rev !== ifRev) return { conflict: checkOf(row, true) }
      if (row.state !== 'suggested') return { conflict: checkOf(row, true), reason: row.state === 'removed' ? 'removed' : 'not_suggested' }
      const stamp = writeStamp(at.requestId)
      const results = await batch([
        stmt("UPDATE watch_checks SET state = 'declined', rev = rev + 1, stamp = ? WHERE id = ? AND rev = ? AND state = 'suggested'", stamp, id, ifRev),
        line({ action: 'watch.declined', checkId: id }, id, at, stamp),
      ])
      if (results[0]!.meta.changes === 1) return { ok: await must(id) }
      return refusedAfter(id, ifRev, 'decline', false, 0)
    },

    async update(id, body, at) {
      const row = await readRow(id)
      if (!row) return { notFound: true }
      const cur = checkOf(row, true)
      if (row.rev !== body.ifRev) return { conflict: cur }
      if (row.state !== 'active') return { conflict: cur, reason: row.state === 'removed' ? 'removed' : 'not_active' }
      const next = {
        name: body.name?.trim() ?? row.name, every: body.every ?? row.every_min, urgent: body.urgent ?? row.urgent === 1,
        mayAct: body.mayAct ?? row.may_act === 1, enabled: body.enabled ?? row.enabled === 1,
      }
      const changed = changesOf(row, next)
      // Nothing to change (a retry): nothing is written, whoever sends it.
      if (changed.length === 0) return { ok: cur }
      const due = row.enabled === 1 && next.enabled && next.every === row.every_min && row.next_due_ms !== null
        ? row.next_due_ms
        : nextDueAfter(next.enabled, row.last_poll_ms, next.every, at.nowMs)
      const stamp = writeStamp(at.requestId)
      const results = await batch([
        stmt(
          `UPDATE watch_checks SET name = ?, every_min = ?, urgent = ?, may_act = ?, enabled = ?, next_due_ms = ?, rev = rev + 1, stamp = ?
           WHERE id = ? AND rev = ? AND state = 'active'
             AND (? = 0 OR (SELECT COALESCE(SUM(${PLANNED_SQL}), 0) FROM watch_checks WHERE state = 'active' AND enabled = 1 AND id <> ?) + ? <= ?)`,
          next.name, next.every, next.urgent ? 1 : 0, next.mayAct ? 1 : 0, next.enabled ? 1 : 0, due, stamp,
          id, body.ifRev, next.enabled ? 1 : 0, id, plannedPolls(next.every), PROACTIVE_QUOTAS.plannedPollsPerDay,
        ),
        line({ action: 'watch.changed', checkId: id, changed }, id, at, stamp),
      ])
      if (results[0]!.meta.changes === 1) return { ok: await must(id) }
      return refusedAfter(id, body.ifRev, 'update', next.enabled, next.every)
    },

    async remove(id, ifRev, at) {
      const row = await readRow(id)
      if (!row) return { notFound: true }
      const cur = checkOf(row, true)
      if (row.rev !== ifRev) return { conflict: cur }
      if (row.state === 'removed') return { conflict: cur, reason: 'removed' }
      const stamp = writeStamp(at.requestId)
      const grantStamp = writeStamp(at.requestId)
      const removed = STAMPED
      const results = await batch([
        stmt(
          "UPDATE watch_checks SET state = 'removed', removed_at_ms = ?, enabled = 0, next_due_ms = NULL, rev = rev + 1, stamp = ? WHERE id = ? AND rev = ? AND state <> 'removed'",
          at.nowMs, stamp, id, ifRev,
        ),
        // The check's live background grants (N63): revoked, and one `permission.revoked` line for each (built in SQL from the
        // revoked rows, as permissions/grants.ts does), only where this write removed the check.
        stmt(
          `UPDATE permission_grants SET revoked_at_ms = ?, revoked_by = ?, revoke_reason = 'check_removed', rev = rev + 1, stamp = ?
           WHERE revoked_at_ms IS NULL AND runs_in = 'background' AND json_extract(scope_json, '$.${BACKGROUND_SCOPE_CHECK_KEY}') = ? AND ${removed}`,
          at.nowMs, at.actorId, grantStamp, id, id, stamp,
        ),
        stmt(
          `${AUDIT_COLUMNS} SELECT ?, ?, 'permission.revoked', 'permission', id,
             json_object('permissionId', id, 'operation', operation, 'reason', 'check_removed'), ?
           FROM permission_grants WHERE stamp = ? ORDER BY id`,
          at.nowMs, at.actorId, at.requestId, grantStamp,
        ),
        // The check's open findings (N62): resolved, so retention can let a removed check go.
        stmt(
          `UPDATE findings SET state = 'resolved', rev = rev + 1, last_changed_ms = ? WHERE check_id = ? AND state = 'open' AND ${removed}`,
          at.nowMs, id, id, stamp,
        ),
        removedLine(id, at, stamp, grantStamp),
        activity('watch_removed', id, at, stamp),
      ])
      if (results[0]!.meta.changes === 1) return { ok: await must(id) }
      return refusedAfter(id, ifRev, 'remove', false, 0)
    },
  }

  /** Route 187's audit line: the count of grants it revoked comes from the grants this write stamped. */
  function removedLine(id: string, at: At, stamp: string, grantStamp: string): Stmt {
    // Validated as the contract has it (the count is 0 here); the stored count is the SQL's.
    const [atMs, actor, action, kind, target] = auditInsert({ atMs: at.nowMs, actorId: at.actorId, requestId: at.requestId, target: null, args: { action: 'watch.removed', checkId: id, grantsRevoked: 0 } }, null).params as SqlValue[]
    return swap(stmt(
      `${AUDIT_COLUMNS} SELECT ?, ?, ?, ?, ?, json_object('checkId', ?, 'grantsRevoked', (SELECT count(*) FROM permission_grants WHERE stamp = ?)), ? WHERE ${STAMPED}`,
      atMs!, actor!, action!, kind!, target!, id, grantStamp, at.requestId, id, stamp,
    ))
  }

  /** Why a write that changed nothing did, worked out from the rows as they are now (a race may have moved them). */
  async function refusedAfter(id: string, ifRev: number, op: 'accept' | 'decline' | 'update' | 'remove', enabled: boolean, every: number): Promise<WriteOutcome> {
    await beforeReread?.()
    const row = await readRow(id)
    if (!row) return { notFound: true }
    const cur = checkOf(row, true)
    if (row.rev !== ifRev) return { conflict: cur }
    if (row.state === 'removed') return { conflict: cur, reason: 'removed' }
    if ((op === 'accept' || op === 'decline') && row.state !== 'suggested') return { conflict: cur, reason: 'not_suggested' }
    if (op === 'update' && row.state !== 'active') return { conflict: cur, reason: 'not_active' }
    if (op === 'accept' || op === 'update') {
      if (op === 'accept') {
        const n = await storage('D1', () => db.prepare("SELECT count(*) AS n FROM watch_checks WHERE state = 'active'").first<number>('n'))
        if ((n ?? 0) >= PROACTIVE_QUOTAS.activeChecks) return { conflict: cur, reason: 'too_many_active' }
      }
      if (enabled) {
        const sum = await storage('D1', () => db.prepare(`SELECT COALESCE(SUM(${PLANNED_SQL}), 0) AS n FROM watch_checks WHERE state = 'active' AND enabled = 1 AND id <> ?`).bind(id).first<number>('n'))
        if ((sum ?? 0) + plannedPolls(every) > PROACTIVE_QUOTAS.plannedPollsPerDay) return { conflict: cur, reason: 'too_many_polls' }
      }
    }
    // A cap that refused the batch had freed up by the re-read (another write moved the rows between the two): the check is as it
    // was, so this is a plain conflict (409, no reason) and the caller reads it again. Never a 500 for a lost race.
    if (op === 'accept' || op === 'update') return { conflict: cur }
    // Decline and remove have no cap: a write that matched this row's `rev` and state and still changed nothing is a bug. Fail loud.
    throw new Error(`watchlist: ${op} of ${id} changed nothing and no rule explains it`)
  }
}


/** The editable fields that differ from the row (the audit line's `changed`, each once, in the contract's order). */
function changesOf(row: Row, next: { name: string; every: number; urgent: boolean; mayAct: boolean; enabled: boolean }): WatchChange[] {
  const out: WatchChange[] = []
  if (next.name !== row.name) out.push('name')
  if (next.every !== row.every_min) out.push('every')
  if (next.urgent !== (row.urgent === 1)) out.push('urgent')
  if (next.mayAct !== (row.may_act === 1)) out.push('may_act')
  if (next.enabled !== (row.enabled === 1)) out.push('enabled')
  return out
}
