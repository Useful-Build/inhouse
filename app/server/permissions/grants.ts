// Grants: "Always allow", the person's list and remove, and the lapses written in the same batch as the change
// that causes them (a member removed or their role lowered, an account disconnected or reconnected), so nothing old
// comes back to life. Every write stamps the rows it changed (`stamp`) and its audit lines are inserted only where that
// stamp is, so a line is written exactly when its change applied. Lines hold ids, the operation, the scope key, counts
// and closed codes; never an argument.
import type { AuditArgs } from '../../shared/contract/audit.ts'
import { isCeilingOperation, operationData } from '../../shared/packs/installed.ts'
import type { Permission } from '../../shared/contract/permissions.ts'
import type { MemberRole } from '../../shared/contract/members.ts'
import { auditInsert } from '../db/audit.ts'
import type { AuditHook } from '../db/audit.ts'
import { writeStamp } from '../db/ids.ts'
import type { At } from '../db/members.ts'
import { all, first, runBatch, stmt } from '../db/sql.ts'
import type { SqlValue, Stmt } from '../db/sql.ts'
import { OPERATIONS } from '../outbox/operations/index.ts'
import type { OperationEntry } from '../outbox/operations/types.ts'
import { memberHolder } from './decide.ts'
import { ANY_SCOPE, POLICY_REV } from './policy.ts'
import type { RevokeReason } from './policy.ts'
import type { Resolved, RoutineRef, WriteOperationKey } from './types.ts'

const base64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
/**
 * A routine's instruction digest, the SHA-256 of its UTF-8 text in lower-case hex. A routine grant holds
 * the one its routine had when the grant was made, and covers only calls made under the same.
 */
export async function instructionShaOf(instruction: string): Promise<string> {
  const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(instruction)))
  return Array.from(sum, b => b.toString(16).padStart(2, '0')).join('')
}

/** A permission's id: `pg_` + 128 random bits. */
export const newPermissionId = (): string => `pg_${base64url(crypto.getRandomValues(new Uint8Array(16)))}`

/** A condition other statements in the batch left: SQL for `EXISTS (...)` and its parameters. */
export interface Exists { sql: string; params: readonly SqlValue[] }

const COLUMNS = 'INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id)'

/** One audit line, checked against the schema like every line (db/audit.ts), inserted only where `exists` holds. */
export function lineWhere(line: { atMs: number; actorId: string; args: AuditArgs; targetId: string; requestId: string }, exists: Exists): Stmt {
  const plain = auditInsert({ ...line, target: { kind: 'member', id: line.targetId } }, null)
  // `auditInsert` parsed the arguments; its values are the line's columns in order. The target kind is ours.
  const values = [...plain.params]
  values[3] = 'permission'
  return stmt(`${COLUMNS} SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (${exists.sql})`, ...values, ...exists.params)
}

/** `permission_grants` as D1 returns it. */
export interface GrantRow {
  id: string
  holder: string
  holder_member: string | null
  account_id: string
  account_gen: number
  operation: WriteOperationKey
  scope_json: string
  scope_key: string
  per_day: number
  /** Stage 1 M3-L (0760): the largest single call this grant lets run. */
  units_max: number
  policy_rev: number
  granted_by: string
  granted_role: MemberRole
  ceiling_rev: number
  source_action: string | null
  /** Stage 2 S-41 (0895): a routine grant's routine and that routine's instruction digest when it was made; null otherwise. */
  routine_id: string | null
  instruction_sha: string | null
  granted_at_ms: number
  revoked_at_ms: number | null
  revoked_by: string | null
  revoke_reason: string | null
  rev: number
  stamp: string | null
}

// ---------- "Always allow" (the outbox composes it into the winning answer's batch, N11) ----------

export interface AlwaysAllowInput {
  /** The member who said "Always allow": their own grant (`member:<id>`). A brand grant has no route in M2 (D4). */
  holderMemberId: string
  grantedRole: MemberRole
  resolved: Pick<Resolved, 'accountId' | 'accountGen' | 'operation' | 'scope' | 'scopeKey' | 'policyRev'>
  perDay: number
  /** The largest single call it lets run, the operation's grant default. */
  unitsMax: number
  sourceAction: string
  /** The answer's own condition: only the winning answer may create a grant (its row stamped by this batch). */
  onlyIf: Exists
  /**
   * "Always allow for this routine": the routine and its instruction digest the card was made under, and
   * the instruction text the caller read and hashed to that digest. The grant is made only while the routine is a live
   * team routine whose instruction is still exactly that text (checked in the insert's own statement).
   */
  routine?: RoutineRef & { instruction: string }
  at: At
}

/**
 * The grant's insert and its line. First, under `onlyIf`, any unrevoked grant on the same key that no longer covers
 * anything (made under another ceiling revision, policy revision or account generation) is revoked as `superseded`
 * with its line: a dead grant must not keep its slot in the live index, or the new grant would never be made. The
 * insert takes the ceiling's current `lowered_rev` in the same statement, and adds nothing while the operation is off,
 * the action was resolved under another policy or account generation, the holder isn't an active person whose role is
 * at least `grantedRole`, a Slack channel is no longer listed, `onlyIf` fails, or a still-current grant holds the key
 * (`ON CONFLICT DO NOTHING` on the live index). Read the live grant back with `liveGrant` after the batch.
 */
export function alwaysAllowStmts(input: AlwaysAllowInput): { id: string; stamp: string; stmts: Stmt[] } {
  for (const [k, n] of [['perDay', input.perDay], ['unitsMax', input.unitsMax]] as const) {
    if (!Number.isSafeInteger(n) || n < 1) throw new Error(`alwaysAllowStmts: ${k} must be a whole number, at least 1`)
  }
  const id = newPermissionId()
  const stamp = writeStamp(input.at.requestId)
  const r = input.resolved
  const holder = memberHolder(input.holderMemberId)
  // What makes this answer eligible to make a grant, beyond the enabled ceiling row the insert reads: the current
  // policy, the account still on the action's generation and connected, an active holder at or above the granted role,
  // for Slack the channel still listed, and the answer's own condition. The superseding revoke runs under the same
  // predicate, so a dead grant is ended as `superseded` only when the new one is really made.
  const channelId = OPERATIONS[r.operation].connector === 'slack' ? r.scope.channelId : null
  if (OPERATIONS[r.operation].connector === 'slack' && !channelId) throw new Error('alwaysAllowStmts: a Slack operation with no channel in its scope')
  const routine = input.routine ?? null
  if (routine && !/^[0-9a-f]{64}$/.test(routine.instructionSha)) throw new Error('alwaysAllowStmts: a routine grant needs its instruction digest')
  const eligible: Exists = {
    sql: `? = ?
      AND EXISTS (SELECT 1 FROM connector_accounts ca WHERE ca.account_id = ? AND ca.connected_at_ms = ?
        AND (ca.disconnected_at_ms IS NULL OR ca.disconnected_at_ms < ca.connected_at_ms))
      AND EXISTS (SELECT 1 FROM members m WHERE m.id = ? AND m.kind = 'person' AND m.status = 'active' AND (m.role = 'admin' OR ? = 'member'))
      AND (? IS NULL OR EXISTS (SELECT 1 FROM notify_channels nc WHERE nc.channel_id = ? AND nc.removed_at_ms IS NULL))
      AND (? IS NULL OR EXISTS (SELECT 1 FROM routines rt WHERE rt.id = ? AND rt.origin = 'team' AND rt.deleted_at_ms IS NULL AND rt.instruction = ?))
      AND EXISTS (${input.onlyIf.sql})`,
    params: [
      r.policyRev, POLICY_REV, r.accountId, r.accountGen, input.holderMemberId, input.grantedRole, channelId, channelId,
      routine?.id ?? null, routine?.id ?? null, routine?.instruction ?? null, ...input.onlyIf.params,
    ],
  }
  return {
    id,
    stamp,
    stmts: [
      ...revokeWhere(
        `holder = ? AND account_id = ? AND operation = ? AND scope_key = ? AND IFNULL(routine_id, '') = ? AND (policy_rev <> ?
           OR ceiling_rev IS NOT (SELECT lowered_rev FROM permission_ceiling WHERE operation = permission_grants.operation)
           OR account_gen IS NOT (SELECT connected_at_ms FROM connector_accounts WHERE account_id = permission_grants.account_id)
           OR IFNULL(instruction_sha, '') <> ?)`,
        [holder, r.accountId, r.operation, r.scopeKey, routine?.id ?? '', POLICY_REV, routine?.instructionSha ?? ''], 'superseded', input.at,
        { sql: `SELECT 1 FROM permission_ceiling c WHERE c.operation = ? AND c.enabled = 1 AND ${eligible.sql}`, params: [r.operation, ...eligible.params] },
      ),
      stmt(
        `INSERT INTO permission_grants (id, holder, holder_member, account_id, account_gen, operation, scope_json, scope_key, per_day,
           units_max, policy_rev, granted_by, granted_role, ceiling_rev, source_action, granted_at_ms, stamp, routine_id, instruction_sha)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, c.lowered_rev, ?, ?, ?, ?, ?
         FROM permission_ceiling c WHERE c.operation = ? AND c.enabled = 1 AND ${eligible.sql}
         ON CONFLICT DO NOTHING`,
        id, holder, input.holderMemberId, r.accountId, r.accountGen, r.operation, JSON.stringify(r.scope), r.scopeKey, input.perDay,
        input.unitsMax, r.policyRev, input.at.actorId, input.grantedRole, input.sourceAction, input.at.nowMs, stamp, routine?.id ?? null, routine?.instructionSha ?? null,
        r.operation, ...eligible.params,
      ),
      lineWhere(
        {
          atMs: input.at.nowMs, actorId: input.at.actorId, targetId: id, requestId: input.at.requestId,
          args: {
            action: 'permission.granted', permissionId: id, operation: r.operation, accountId: r.accountId, scopeKey: r.scopeKey, holder: 'member', perDay: input.perDay, actionId: input.sourceAction,
            ...(routine ? { routineId: routine.id } : {}),
          },
        },
        { sql: 'SELECT 1 FROM permission_grants WHERE id = ? AND stamp = ?', params: [id, stamp] },
      ),
    ],
  }
}

/**
 * A grant that still means something: unrevoked, made under the current policy, under the ceiling as it is now
 * (enabled, at the same `lowered_rev`), and on the account's current generation, not disconnected since; Stage 2 S-41: a
 * routine grant's routine not deleted. As SQL on `permission_grants` aliased `g`, with its one parameter.
 */
const CURRENT = `g.revoked_at_ms IS NULL AND g.policy_rev = ?
  AND EXISTS (SELECT 1 FROM permission_ceiling gc WHERE gc.operation = g.operation AND gc.enabled = 1 AND gc.lowered_rev = g.ceiling_rev)
  AND EXISTS (SELECT 1 FROM connector_accounts ga WHERE ga.account_id = g.account_id AND ga.connected_at_ms = g.account_gen
    AND (ga.disconnected_at_ms IS NULL OR ga.disconnected_at_ms < ga.connected_at_ms))
  AND (g.routine_id IS NULL OR EXISTS (SELECT 1 FROM routines gr WHERE gr.id = g.routine_id AND gr.deleted_at_ms IS NULL))`

/**
 * The current grant for this holder, account, operation, scope and routine (null: a person's grant), or
 * null (a dead one isn't returned).
 */
export function liveGrant(db: D1Database, key: { holder: string; accountId: string | null; operation: WriteOperationKey; scopeKey: string; routineId?: string | null }): Promise<GrantRow | null> {
  // `accountId` null: on any account (a current grant's account is connected on the grant's generation, CURRENT).
  return first<GrantRow>(db, stmt(
    `SELECT g.* FROM permission_grants g WHERE g.holder = ? AND (? IS NULL OR g.account_id = ?) AND g.operation = ? AND g.scope_key = ? AND IFNULL(g.routine_id, '') = ? AND ${CURRENT}
     ORDER BY g.granted_at_ms DESC, g.id`,
    key.holder, key.accountId, key.accountId, key.operation, key.scopeKey, key.routineId ?? '', POLICY_REV,
  ))
}

// ---------- an Admin's Always allow for a built-in change (route 151) ----------

/** The workspace's Always allow, as SQL on `permission_grants` aliased `g` (decide.ts `holdsForAll`). */
const FOR_ALL = `g.holder = 'brand' AND g.scope_key = '${ANY_SCOPE}' AND g.routine_id IS NULL`

/** The operations the workspace always allows now. */
export async function alwaysAllowed(db: D1Database): Promise<ReadonlySet<string>> {
  return new Set((await all<{ operation: string }>(db, stmt(`SELECT g.operation FROM permission_grants g WHERE ${FOR_ALL} AND ${CURRENT}`, POLICY_REV))).map(r => r.operation))
}

/** What a ceiling change does to the workspace's Always allow: `end` it, `move` the standing one's limits, or `start` one for a connection. */
export type AlwaysChange = { do: 'end' } | { do: 'move' } | { do: 'start'; accountId: string; accountGen: number; perDay: number }

/**
 * The workspace's Always allow for one operation, in the batch of the ceiling change it goes with and after it. Its limits
 * are always the ceiling's as they are now: a change of limits moves the standing one's rather than making another, so an
 * action already going out under it isn't sent back to wait. `when`: that ceiling change was applied.
 */
export function workspaceAlwaysStmts(operation: WriteOperationKey, change: AlwaysChange, when: Exists, at: At): Stmt[] {
  if (change.do === 'move') {
    return [stmt(
      `UPDATE permission_grants SET (per_day, units_max, ceiling_rev) = (SELECT per_day_max, units_max, lowered_rev FROM permission_ceiling WHERE operation = permission_grants.operation), rev = rev + 1
       WHERE holder = 'brand' AND operation = ? AND scope_key = ? AND routine_id IS NULL AND revoked_at_ms IS NULL AND EXISTS (${when.sql})`,
      operation, ANY_SCOPE, ...when.params,
    )]
  }
  const ended = revokeWhere(`holder = 'brand' AND operation = ? AND scope_key = ? AND routine_id IS NULL`, [operation, ANY_SCOPE], change.do === 'end' ? 'removed' : 'superseded', at, when)
  if (change.do === 'end') return ended
  const id = newPermissionId()
  const stamp = writeStamp(at.requestId)
  return [
    ...ended,
    stmt(
      `INSERT INTO permission_grants (id, holder, holder_member, account_id, account_gen, operation, scope_json, scope_key, per_day,
         units_max, policy_rev, granted_by, granted_role, ceiling_rev, source_action, granted_at_ms, stamp)
       SELECT ?, 'brand', NULL, ca.account_id, ca.connected_at_ms, c.operation, '{}', ?, c.per_day_max, c.units_max, ?, ?, 'admin', c.lowered_rev, NULL, ?, ?
       FROM permission_ceiling c JOIN connector_accounts ca ON ca.account_id = ? AND ca.connected_at_ms = ?
         AND (ca.disconnected_at_ms IS NULL OR ca.disconnected_at_ms < ca.connected_at_ms)
       WHERE c.operation = ? AND c.enabled = 1 AND EXISTS (${when.sql})`,
      id, ANY_SCOPE, POLICY_REV, at.actorId, at.nowMs, stamp, change.accountId, change.accountGen, operation, ...when.params,
    ),
    lineWhere(
      {
        atMs: at.nowMs, actorId: at.actorId, targetId: id, requestId: at.requestId,
        args: { action: 'permission.granted', permissionId: id, operation, accountId: change.accountId, scopeKey: ANY_SCOPE, holder: 'brand', perDay: change.perDay },
      },
      { sql: 'SELECT 1 FROM permission_grants WHERE id = ? AND stamp = ?', params: [id, stamp] },
    ),
  ]
}

// ---------- lapses, written in the batch of the change that causes them ----------

/**
 * Revokes every live grant `where` names, stamped, and one `permission.revoked` line per grant this statement revoked.
 * The lines are built in SQL from the revoked rows (their id and operation, both ours), so a grant made between a read
 * and this batch is still revoked and still gets its line. `when` is the triggering change's own condition.
 */
function revokeWhere(where: string, params: readonly SqlValue[], reason: RevokeReason, at: At, when: Exists | null): Stmt[] {
  const stamp = writeStamp(at.requestId)
  const guard = when ? ` AND EXISTS (${when.sql})` : ''
  return [
    stmt(
      `UPDATE permission_grants SET revoked_at_ms = ?, revoked_by = ?, revoke_reason = ?, rev = rev + 1, stamp = ?
       WHERE revoked_at_ms IS NULL AND ${where}${guard}`,
      at.nowMs, at.actorId, reason, stamp, ...params, ...(when?.params ?? []),
    ),
    stmt(
      `${COLUMNS} SELECT ?, ?, 'permission.revoked', 'permission', id,
         json_object('permissionId', id, 'operation', operation, 'reason', ?), ?
       FROM permission_grants WHERE stamp = ? ORDER BY id`,
      at.nowMs, at.actorId, reason, at.requestId, stamp,
    ),
  ]
}

/** A member removed (`member_removed`) or their role lowered (`role_lowered`): their own grants end. */
export const revokeMemberGrantsStmts = (memberId: string, reason: 'member_removed' | 'role_lowered', at: At, when: Exists): Stmt[] =>
  revokeWhere('holder_member = ?', [memberId], reason, at, when)

/**
 * An account disconnected (every grant on it ends) or reconnected (`keepGen`: the grants on any other generation end).
 * A disconnect or reconnect revokes grants on the old generation.
 */
export const revokeAccountGrantsStmts = (accountId: string, keepGen: number | null, at: At, when: Exists): Stmt[] =>
  keepGen === null
    ? revokeWhere('account_id = ?', [accountId], 'account_disconnected', at, when)
    : revokeWhere('account_id = ? AND account_gen <> ?', [accountId, keepGen], 'account_reconnected', at, when)

/**
 * A Slack channel taken off the list (`channel_unlisted`): every grant to post there ends, so listing it again never
 * brings an old grant back. `when`: the channel's row was stamped removed by this write.
 */
export const revokeChannelGrantsStmts = (channelId: string, at: At, when: Exists): Stmt[] =>
  revokeWhere("json_extract(scope_json, '$.channelId') = ?", [channelId], 'channel_unlisted', at, when)

/**
 * A routine's instruction changed (`routine_changed`) or the routine was deleted (`routine_deleted`): every
 * grant made for it ends, in the routine write's own batch, so a rewritten routine (decision 4 lets the agent rewrite
 * one) never runs under an approval given for the old one, and restoring a deleted routine brings none back. `when`: the
 * routine's row was stamped by this write (for a change, only when its instruction changed).
 */
export const revokeRoutineGrantsStmts = (routineId: string, reason: 'routine_changed' | 'routine_deleted', at: At, when: Exists): Stmt[] =>
  revokeWhere('routine_id = ?', [routineId], reason, at, when)

// ---------- the person's list and remove (routes in server/api/permissions.ts) ----------

/** Who reads or removes: a brand person. Admins see and remove any grant; a member only their own. */
export interface Viewer { memberId: string; role: MemberRole }

/**
 * `ceiling_per_day_max` and `ceiling_units_max`: the operation's ceiling (the list shows only current grants, so its row
 * exists and is on).
 */
type ListRow = GrantRow & {
  channel_name: string | null; ceiling_per_day_max: number; ceiling_units_max: number
  /**
   * The card that made the grant (`source_action`): its operation, arguments and scope key, null when it has
   * none (an eval-seeded grant) or it is gone (outbox rows age out under the steps retention; grants don't).
   */
  source_operation: string | null; source_args: string | null; source_scope_key: string | null
  /** A routine grant's routine name (the list shows only grants whose routine is live). */
  routine_name: string | null
}

/** Stage 2 A4 (review round 1): a tag grant whose card can't name its tags says so, and stays listed and removable. */
export const TAGS_NOT_KNOWN = 'tags not known'

/**
 * Stage 2 A4 (Neon 5): where a grant applies, in plain words. A Slack grant names its channel; an operation whose scope
 * key names nothing a person can read (a tag set's digest) takes the words from the card that made the grant, never
 * from the key, and only from a card of the same operation on the grant's own key. Review round 1: when there is no
 * such card (aged out, never there, or another key) the row says the tags aren't known and the mismatch is logged, so
 * the list never fails and the grant can still be removed. Else the shop, or the account.
 */
function whereOf(r: ListRow): string {
  const scope = JSON.parse(r.scope_json) as Record<string, string>
  if (r.operation === 'slack.channel.post') return r.channel_name === null ? 'a channel no longer listed' : `#${r.channel_name}`
  const shop = typeof scope.shop === 'string' ? scope.shop : r.account_id
  const entry = OPERATIONS[r.operation] as OperationEntry<unknown>
  if (!entry.grantWhere) return shop
  const why = r.source_args === null ? 'no_card'
    : r.source_operation !== r.operation || r.source_scope_key !== r.scope_key ? 'other_scope' : null
  const parsed = why === null ? entry.args.safeParse(JSON.parse(r.source_args as string)) : null
  if (parsed?.success) return entry.grantWhere(shop, parsed.data)
  // Ids and a closed code only: never an argument.
  console.error({ event: 'permission_where_unknown', permissionId: r.id, operation: r.operation, why: why ?? 'bad_args' })
  return `${shop}, ${TAGS_NOT_KNOWN}`
}

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
/** A grant as the list shows it: server words only (the operation's title, the tool, the scope in plain words). */
export function permissionOf(r: ListRow, viewer: Viewer): Permission {
  // The operation's title and tool label from its data (shared/packs). No grant ever covers a connected tool's write
  // (`unreviewed`, and no ceiling row): a row naming it is a bug, so it fails loud.
  if (!isCeilingOperation(r.operation)) throw new Error(`permissions: grant ${r.id} names ${r.operation}, which no grant covers`)
  const { title, toolLabel: tool } = operationData(r.operation)
  const where = whereOf(r)
  return {
    id: r.id,
    rev: r.rev,
    holder: r.holder === 'brand' ? { kind: 'brand' } : { kind: 'member', memberId: r.holder_member as string },
    operation: r.operation,
    title,
    tool: { accountId: r.account_id, label: tool },
    scope: where,
    perDay: r.per_day,
    // The grant's own daily count; the day's real allowance is at most the smaller of the grant's
    // count and the ceiling's (Stage 2 A5-L2: the ceiling's is the brand's for the operation, shared by every grant). #492: the largest single call it lets through is never more than the
    // ceiling's largest call (every request checks that first), so a grant made at 5 under a ceiling of 1 says 1.
    limits: {
      perDay: r.per_day,
      unitsMax: Math.min(r.units_max, r.ceiling_units_max),
      unitsLabel: OPERATIONS[r.operation].unitsLabel,
      effectivePerDay: Math.min(r.per_day, r.ceiling_per_day_max),
    },
    // A routine grant names its routine ("Always allow for this routine").
    ...(r.routine_id !== null ? { routine: { id: r.routine_id, name: r.routine_name ?? '' } } : {}),
    grantedBy: r.granted_by,
    grantedAt: instant(r.granted_at_ms),
    can: { remove: viewer.role === 'admin' || r.holder === memberHolder(viewer.memberId) },
  }
}

// The workspace's Always allow isn't listed: it's a level, shown and changed on the connector's page, as a tool server's is.
const LIST = `SELECT g.*, nc.name AS channel_name, lc.per_day_max AS ceiling_per_day_max, lc.units_max AS ceiling_units_max,
    sa.operation AS source_operation, sa.args_json AS source_args, sa.scope_key AS source_scope_key, rt.name AS routine_name FROM permission_grants g
  JOIN permission_ceiling lc ON lc.operation = g.operation
  LEFT JOIN routines rt ON rt.id = g.routine_id
  LEFT JOIN outbox_actions sa ON sa.id = g.source_action
  LEFT JOIN notify_channels nc ON nc.channel_id = json_extract(g.scope_json, '$.channelId') AND nc.removed_at_ms IS NULL
  WHERE NOT (${FOR_ALL}) AND ${CURRENT}`

/** An active brand person of this role, as a statement condition (the actor checked inside the write). */
const ACTIVE_PERSON = "SELECT 1 FROM members WHERE id = ? AND kind = 'person' AND status = 'active' AND role = ?"

export type RemoveOutcome = { ok: Permission[] } | { conflict: Permission } | { refused: 'not_found' }

export function permissionStore({ db, hook = s => s }: { db: D1Database; hook?: AuditHook }) {
  // An admin's wider view is checked against the members row, not the principal: a role lowered since sign-in sees only
  // its own grants.
  const visible = async (viewer: Viewer): Promise<ListRow[]> => (viewer.role === 'admin'
    ? all<ListRow>(db, stmt(`${LIST} AND (g.holder = ? OR EXISTS (${ACTIVE_PERSON})) ORDER BY g.granted_at_ms DESC, g.id DESC`, POLICY_REV, memberHolder(viewer.memberId), viewer.memberId, 'admin'))
    : all<ListRow>(db, stmt(`${LIST} AND g.holder = ? ORDER BY g.granted_at_ms DESC, g.id DESC`, POLICY_REV, memberHolder(viewer.memberId))))

  return {
    /**
     * The operations enabled for the brand (N2: none in a deployable build in M1 and M2), for the Tools page. Only the
     * ceiling's own: a row left over for the connected tools' write (one-door slice 4: it has none) never comes back.
     */
    async enabledOperations(): Promise<string[]> {
      return (await all<{ operation: string }>(db, stmt('SELECT operation FROM permission_ceiling WHERE enabled = 1 ORDER BY operation'))).map(r => r.operation).filter(isCeilingOperation)
    },

    /** This person's live grants; for an admin, every live grant of the brand. Newest first. */
    async list(viewer: Viewer): Promise<Permission[]> {
      return (await visible(viewer)).map(r => permissionOf(r, viewer))
    },

    /**
     * Removes a live grant at `ifRev`: its holder, or an active admin (checked in the statement, so a role lowered in
     * between refuses), never the workspace's level (route 151's alone). One batch with its `permission.revoked` line. A grant the viewer may not see is `not_found`.
     */
    async remove(input: { id: string; ifRev: number }, viewer: Viewer, at: At): Promise<RemoveOutcome> {
      const stamp = writeStamp(at.requestId)
      // Only picks the line's operation (it never changes); every rule is in the update's own WHERE.
      const row = await first<GrantRow>(db, stmt('SELECT * FROM permission_grants WHERE id = ?', input.id))
      if (!row) return { refused: 'not_found' }
      const [change] = await runBatch(db, [
        stmt(
          `UPDATE permission_grants SET revoked_at_ms = ?, revoked_by = ?, revoke_reason = 'removed', rev = rev + 1, stamp = ?
           WHERE id = ? AND rev = ? AND revoked_at_ms IS NULL AND scope_key <> '${ANY_SCOPE}'
             AND (holder = ? OR EXISTS (${ACTIVE_PERSON}))`,
          at.nowMs, at.actorId, stamp, input.id, input.ifRev, memberHolder(viewer.memberId), viewer.memberId, 'admin',
        ),
        hook(lineWhere(
          { atMs: at.nowMs, actorId: at.actorId, targetId: input.id, requestId: at.requestId, args: { action: 'permission.revoked', permissionId: input.id, operation: row.operation, reason: 'removed' } },
          { sql: 'SELECT 1 FROM permission_grants WHERE id = ? AND stamp = ?', params: [input.id, stamp] },
        )),
      ])
      if (change.meta.changes > 0) return { ok: await this.list(viewer) }
      const now = (await visible(viewer)).find(r => r.id === input.id)
      return now ? { conflict: permissionOf(now, viewer) } : { refused: 'not_found' }
    },
  }
}

export type PermissionStore = ReturnType<typeof permissionStore>
