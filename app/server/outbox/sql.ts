// The outbox's SQL pieces (N11): ids, the stamp pattern, audit lines on `action` targets and the guarded use writes. A
// zero-row statement doesn't fail a D1 batch, so every later statement in a batch acts only where the winning
// statement left its stamp (the ledger's pattern, server/usage/ledger.ts).
import type { AuditArgs } from '../../shared/contract/audit.ts'
import type { LapseReasonSchema } from '../../shared/contract/audit.ts'
import type { z } from 'zod'
import { DISCOUNT_DAYS, DISCOUNT_DAYS_SETTING, DISCOUNT_USES, DISCOUNT_USES_SETTING, discountLimits, PRICE_DROP_SETTING, priceDropLimit } from '../../shared/contract/settings-table.ts'
import { auditInsert } from '../db/audit.ts'
import { all, first, stmt } from '../db/sql.ts'
import type { SqlValue, Stmt } from '../db/sql.ts'
import type { Exists } from '../permissions/grants.ts'
import type { ReleaseReason } from '../permissions/policy.ts'
import { reserveUseSql } from '../permissions/uses.ts'
import type { UseReservation } from '../permissions/uses.ts'
import type { ResolveFacts } from '../permissions/types.ts'
import { ROUTINE_CHATS } from '../routines/run-access.ts'

export type { Exists }
export type LapseReason = z.infer<typeof LapseReasonSchema>

const base64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
/** An action's id: `ac_` + 128 random bits (shared/contract/actions.ts `ActionIdSchema`). */
export const newActionId = (): string => `ac_${base64url(crypto.getRandomValues(new Uint8Array(16)))}`

/** The states an action never leaves (a resolved `needs_check` is `sent` or `failed`). */
export const FINAL_STATES = ['sent', 'failed', 'undone', 'denied', 'withdrawn', 'expired'] as const

/** The row this batch stamped: the condition its later statements and lines hang on. */
export const stamped = (actionId: string, stamp: string): Exists => ({ sql: 'SELECT 1 FROM outbox_actions WHERE id = ? AND stamp = ?', params: [actionId, stamp] })

/** An active brand person whose role may do this operation (the answer's and the claim's check). */
export const mayDo = (memberParam: string, memberMay: boolean, orMember?: string): string =>
  `EXISTS (SELECT 1 FROM members m WHERE m.id = ${memberParam} AND m.kind = 'person' AND m.status = 'active' AND (m.role = 'admin' OR ${memberMay ? 1 : 0} = 1${orMember === undefined ? '' : ` OR ${orMember}`}))`

/** The row's chat isn't in the trash (M2-D, N11): an answer never approves a card of a deleted chat. */
export const CHAT_NOT_DELETED = 'NOT EXISTS (SELECT 1 FROM chats c WHERE c.id = outbox_actions.chat_id AND c.deleted_at_ms IS NOT NULL)'

/** The task of a fix a person set aside or marked done on Today: that work is over, so nothing in it may wait for an answer again. `chat`: SQL for the chat's id. */
export const FIX_SET_ASIDE = (chat: string): string => `EXISTS (SELECT 1 FROM today_fixes fx WHERE fx.chat_id = ${chat} AND fx.outcome = 'set_aside')`

/**
 * The chat takes a new action: it isn't in the trash and isn't a set-aside fix's task. Read in the insert itself, since
 * either may land after any read. One parameter, the chat's id.
 */
export const CHAT_TAKES_ACTIONS = `EXISTS (SELECT 1 FROM (SELECT ? AS id) tc WHERE NOT EXISTS (SELECT 1 FROM chats WHERE id = tc.id AND deleted_at_ms IS NOT NULL) AND NOT ${FIX_SET_ASIDE('tc.id')})`

/** The brand's largest price drop in percent (`t:price_drop`). */
export async function largestPriceDrop(db: D1Database): Promise<number> {
  const row = await first<{ value_json: string }>(db, stmt("SELECT value_json FROM settings WHERE owner = 'brand' AND key = ?", PRICE_DROP_SETTING))
  return priceDropLimit(row === null ? null : JSON.parse(row.value_json))
}
/** The same in SQL. */
const DROP_LIMIT = `COALESCE((SELECT CAST(json_extract(ps.value_json, '$') AS INTEGER) FROM settings ps WHERE ps.owner = 'brand' AND ps.key = '${PRICE_DROP_SETTING}'), ${priceDropLimit(null)})`
/**
 * No price of the action drops by more than the brand allows now (its scope's `drop`, the deepest; an action with none
 * passes). The limit was read when the card was made, and an Admin may have lowered it since.
 */
export const dropKept = (a: string): string =>
  `COALESCE(CAST(json_extract(${a}.scope_json, '$.drop') AS INTEGER) <= ${DROP_LIMIT}, 1)`

/** The brand's limits on a new discount code now. With no ceiling row the operation is off, and refused for that. */
export async function discountLimitsNow(db: D1Database): Promise<ResolveFacts['discounts']> {
  const [ceiling, rows] = await Promise.all([
    first<{ units_max: number }>(db, stmt("SELECT units_max FROM permission_ceiling WHERE operation = 'shopify.discount.create'")),
    all<{ key: string; value_json: string }>(db, stmt("SELECT key, value_json FROM settings WHERE owner = 'brand' AND key IN (?, ?)", DISCOUNT_USES_SETTING, DISCOUNT_DAYS_SETTING)),
  ])
  return { percentMax: ceiling?.units_max ?? 100, ...discountLimits(Object.fromEntries(rows.map(r => [r.key, JSON.parse(r.value_json) as unknown]))) }
}
/** A discount setting's number in SQL, as `discountLimits` reads it: the listed choice's ("1,000" is 1000), else the default. */
const discountLimit = (key: string, choices: readonly string[], otherwise: number): string =>
  `COALESCE((SELECT CAST(REPLACE(json_extract(ds.value_json, '$'), ',', '') AS INTEGER) FROM settings ds WHERE ds.owner = 'brand' AND ds.key = '${key}'
    AND json_extract(ds.value_json, '$') IN (${choices.map(c => `'${c}'`).join(', ')})), ${otherwise})`
/**
 * A new discount code's uses and end are within the brand's limits now; any other action passes. One parameter, the time.
 * Read from the arguments, since the scope is part of what a repeat of the call is matched by. An end that has passed is
 * within them: the hub refuses it for what it is. An end SQL can't read is not.
 */
export const discountKept = (a: string): string =>
  `(${a}.operation <> 'shopify.discount.create' OR COALESCE(json_extract(${a}.args_json, '$.usageLimit') <= ${discountLimit(DISCOUNT_USES_SETTING, DISCOUNT_USES, discountLimits({}).usesMax)}
    AND ROUND(unixepoch(json_extract(${a}.args_json, '$.endsAt'), 'subsec') * 1000) - ? <= ${discountLimit(DISCOUNT_DAYS_SETTING, DISCOUNT_DAYS, discountLimits({}).daysMax)} * 86400000, 0))`

/**
 * The most units (or records) one call holds on the batch `id` (SQL for its id), over its items `where` picks (over `ci`):
 * what a limit on one call is read against. A call split into items is their sum, and a call that joined the card is an
 * item of its own. An item keeps its call's `tool_use_id` wherever it moves; a split call's items have none, and no card
 * holds items of two split calls.
 */
export const largestCall = (col: 'units' | 'records', id: string, where = '1'): string =>
  `(SELECT SUM(ci.${col}) AS total FROM outbox_items ci WHERE ci.action_id = ${id} AND ${where} GROUP BY ci.tool_use_id ORDER BY total DESC LIMIT 1)`

/** The gate is open: not paused and not held for a restore (N12). */
export const GATE_OPEN = 'SELECT 1 FROM outbox_gate WHERE id = 1 AND paused = 0 AND restore_hold = 0'

/**
 * The waiting cards in a call's chat (a routine's: in any of its runs' chats) that already hold one of these payloads: as the card's own call or a whole fix's step, or as an
 * item on a card many calls or records share. The look before an insert and the insert itself read this one condition, so
 * the same change never waits, or runs, beside itself.
 */
export const waitingWith = (from: { chatId: string; origin: string }, payloads: readonly string[], nowMs: number): Exists => {
  const list = JSON.stringify(payloads)
  const chats = from.origin === 'routine' ? { sql: ROUTINE_CHATS, params: [from.chatId, from.chatId] } : { sql: '?', params: [from.chatId] }
  return {
    sql: `SELECT w.id FROM outbox_actions w WHERE w.chat_id IN (${chats.sql}) AND w.state = 'waiting' AND w.expires_at_ms > ?
      AND (w.payload_hash IN (SELECT value FROM json_each(?)) OR EXISTS (SELECT 1 FROM outbox_items wi
        WHERE wi.action_id = w.id AND wi.state = 'pending' AND wi.payload_hash IN (SELECT value FROM json_each(?))))`,
    params: [...chats.params, nowMs, list, list],
  }
}

/** A use's key in `permission_uses` (0720_permissions.sql: `id = action_id || '#' || action_rev`). */
export const permissionUseKey = (actionId: string, rev: number): string => `${actionId}#${rev}`

const COLUMNS = 'INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id)'

/**
 * One audit line about an action, checked against the schema like every line (db/audit.ts), its target the action.
 * Inserted only where `exists` holds; `exists` null writes it unconditionally (a line nothing else in the batch decides).
 */
export function actionLine(line: { atMs: number; actorId: string; args: AuditArgs & { actionId: string }; requestId: string }, exists: Exists | null): Stmt {
  const plain = auditInsert({ atMs: line.atMs, actorId: line.actorId, args: line.args, target: null, requestId: line.requestId }, null)
  const values = [...plain.params]
  values[3] = 'action'
  values[4] = line.args.actionId
  if (exists === null) return stmt(`${COLUMNS} VALUES (?, ?, ?, ?, ?, ?, ?)`, ...values)
  return stmt(`${COLUMNS} SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (${exists.sql})`, ...values, ...exists.params)
}

/** `released` as a JSON boolean, for a line built in SQL: whether this revision's use is unreleased now. */
export const UNRELEASED_USE = "EXISTS (SELECT 1 FROM permission_uses u WHERE u.id = a.id || '#' || a.rev AND u.released_at_ms IS NULL)"

/**
 * One line per action row a batch stamped, built in SQL from the rows (their id and attempt, both ours): for a write
 * that changes many rows at once (the pause sync, the sweep). `argsSql` is a `json_object(...)` over alias `a` with no
 * `action` key; `params` are its bound values.
 */
export function linesForStamped(action: AuditArgs['action'], argsSql: string, params: readonly SqlValue[], at: { atMs: number; actorId: string; requestId: string }, stamp: string): Stmt {
  return stmt(
    `${COLUMNS} SELECT ?, ?, ?, 'action', a.id, ${argsSql}, ? FROM outbox_actions a WHERE a.stamp = ? ORDER BY a.id`,
    at.atMs, at.actorId, action, ...params, at.requestId, stamp,
  )
}

/**
 * Reserves a use (permissions/uses.ts `reserveUseSql`), only where `onlyIf` also holds: a use is reserved only by the
 * answer or the request that won, so a losing batch can't take a unit (or collide with the winner's key). The guard is
 * one more condition on the same statement's WHERE.
 */
export function reserveUseWhere(r: UseReservation, onlyIf: Exists): Stmt {
  const base = reserveUseSql(r)
  // The reservation's last two conditions are its daily counts, the grant's and then the brand's for the operation
  // (Stage 2 A5-L2), ending on the ceiling; anything else means its SQL changed shape, so fail loud.
  if (!/\+ \? <= g\.per_day\s+AND [\s\S]*\+ \? <= c\.per_day_max\s*$/.test(base.sql)) throw new Error('reserveUseWhere: reserveUseSql changed shape')
  return stmt(`${base.sql.trimEnd()} AND EXISTS (${onlyIf.sql})`, ...base.params, ...onlyIf.params)
}

/**
 * The one live grant's key (the live index `permission_grants_live_by_routine`, 0895: at most one unrevoked grant per
 * key). `routineId` and `instructionSha` (Stage 2 S-41): a routine grant's routine and the digest of the instruction it was
 * made under; null for a person's grant. The digest is part of the match (not of the live index): a grant made for a
 * newer instruction while a card made under an older one waited is never the one that card's answer reserves from.
 */
export interface GrantKey { holder: string; accountId: string; operation: string; scopeKey: string; routineId: string | null; instructionSha: string | null }

/**
 * Stage 2 S-41: an action's `routine_id` and `instruction_sha` (0895), from its request: a routine's call's routine and
 * instruction digest, null for every other call (a routine's ref is ignored for another origin, as decide ignores it).
 */
export const routineColumns = (ctx: { origin: string; routine?: { id: string; instructionSha: string } | null }): [string | null, string | null] =>
  ctx.origin === 'routine' && ctx.routine ? [ctx.routine.id, ctx.routine.instructionSha] : [null, null]

/**
 * `reserveUseWhere` for whichever grant is live on `key` when the batch runs, found in SQL rather than read before it:
 * a grant revoked, or made by a racing answer, between a read and the batch can't leave the use on the wrong grant.
 * Every rule of `reserveUseSql` holds unchanged; only its `g.id = ?` becomes the key's live grant.
 */
export function reserveUseByKeyWhere(key: GrantKey, r: Omit<UseReservation, 'grantId'>, onlyIf: Exists): Stmt {
  const SENTINEL = '\u0000grant-by-key'
  const base = reserveUseWhere({ ...r, grantId: SENTINEL }, onlyIf)
  const at = base.params.indexOf(SENTINEL)
  if (at < 0 || base.params.lastIndexOf(SENTINEL) !== at || base.sql.split('WHERE g.id = ? AND').length !== 2) {
    throw new Error('reserveUseByKeyWhere: reserveUseSql changed shape')
  }
  return stmt(
    base.sql.replace('WHERE g.id = ? AND', "WHERE g.holder = ? AND g.account_id = ? AND g.operation = ? AND g.scope_key = ? AND IFNULL(g.routine_id, '') = ? AND IFNULL(g.instruction_sha, '') = ? AND"),
    ...base.params.slice(0, at), key.holder, key.accountId, key.operation, key.scopeKey, key.routineId ?? '', key.instructionSha ?? '', ...base.params.slice(at + 1),
  )
}

/** Releases this revision's use once (a released use stays released), only where `onlyIf` holds. */
export function releaseUseWhere(r: { actionId: string; actionRev: number; reason: ReleaseReason; atMs: number }, onlyIf: Exists): Stmt {
  return stmt(
    `UPDATE permission_uses SET released_at_ms = ?, release_reason = ? WHERE id = ? AND released_at_ms IS NULL AND EXISTS (${onlyIf.sql})`,
    r.atMs, r.reason, permissionUseKey(r.actionId, r.actionRev), ...onlyIf.params,
  )
}

/** Whether this revision's use exists and is unreleased (a line's `released` decided in SQL, before the release). */
export const unreleasedUse = (actionId: string, rev: number): Exists =>
  ({ sql: 'SELECT 1 FROM permission_uses WHERE id = ? AND released_at_ms IS NULL', params: [permissionUseKey(actionId, rev)] })

/** `a AND b` as one condition. */
export const both = (a: Exists, b: Exists): Exists => ({ sql: `${a.sql} AND EXISTS (${b.sql})`, params: [...a.params, ...b.params] })
/** `a AND NOT b`. */
export const butNot = (a: Exists, b: Exists): Exists => ({ sql: `${a.sql} AND NOT EXISTS (${b.sql})`, params: [...a.params, ...b.params] })

/**
 * Stage 1 M3-X (N25): who may answer the row, in its answering update: its approver, or for an admins card any active
 * admin (first answer wins: the update's `state = 'waiting'` and `rev`). Two parameters, the actor's id twice.
 */
export const ANSWERER = `(CASE WHEN approver_kind = 'admins'
  THEN EXISTS (SELECT 1 FROM members aa WHERE aa.id = ? AND aa.kind = 'person' AND aa.status = 'active' AND aa.role = 'admin')
  ELSE approver = ? END)`
