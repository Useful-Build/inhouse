// The alerts channel's brand grant (Stage 1 M2-N; Wasim, Q3 = A: "an admin marking a channel for alerts is the brand's
// grant for that channel"). When a brand admin moves the alerts mark onto a channel, the same batch that saves the list
// creates a grant held by the brand (`holder = 'brand'`, granted as `admin`) to post there as `slack.channel.post`, with
// the operation's default daily limit, so the agent's posts to that channel (notification_send, or the write tool) go
// after the hold without a card. When the mark moves off the channel, the same batch revokes it (`removed`: the admin
// took it back); taking the channel off the list revokes it as `channel_unlisted` (channels.ts, M2-A).
//
// Fail closed, all of it inside the statements: the grant is made only where the operation is enabled in the
// ceiling (N2: never in a deployable build, so there the mark makes no grant), the Slack account is connected (the
// grant takes its generation; the account is the brand's Slack connection as the hub names it now, `mcp:<slug>`), the actor is an active brand admin (D4), and this very write marked the channel (its row carries this write's stamp).
// It takes the ceiling's `lowered_rev`, the current policy and the account's generation, so a later change to any of
// them makes it cover nothing, like every grant. A re-save that neither moves the mark nor asks for the
// grant (`post`) never makes one: a grant an admin removed in Permissions stays removed until then.
// The morning summary's channel works the same way, with a grant of its own: it is tied to the store check's routine and
// a digest only the summary's own call carries (`SUMMARY_ROUTINE`), so the agent can't post under it, and each mark's
// grant comes and goes without touching the other's.
import type { NotifyPosting } from '../../shared/contract/notify-slack.ts'
import { auditInsert } from '../db/audit.ts'
import { writeStamp } from '../db/ids.ts'
import type { At } from '../db/members.ts'
import { first, stmt } from '../db/sql.ts'
import type { Stmt } from '../db/sql.ts'
import { grantDefaults } from '../outbox/operations/index.ts'
import { instructionShaOf, liveGrant, newPermissionId } from '../permissions/grants.ts'
import type { Exists } from '../permissions/grants.ts'
import { POLICY_REV } from '../permissions/policy.ts'
import { scopeKeyOf } from '../permissions/resolve.ts'
import type { RoutineRef } from '../permissions/types.ts'
import { MORNING_CHECK_ROUTINE } from '../today/ids.ts'

const OPERATION = 'slack.channel.post' as const
const COLUMNS = 'INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id)'

/** The scope a channel's grant holds, and its key (the same `scopeKeyOf` the outbox's `resolve` uses). */
export const channelScope = (channelId: string) => {
  const scope = { channelId }
  return { scope, scopeKey: scopeKeyOf(scope) }
}

/** A brand grant's `per_day`: the operation's default (the ceiling's daily maximum caps it at each use, N10). */
export const ALERTS_PER_DAY = grantDefaults(OPERATION).perDay
/** Its largest single call, the operation's default (one post). */
const ALERTS_UNITS_MAX = grantDefaults(OPERATION).unitsMax

/**
 * What the summary's grant and its posts name as their routine: the store check, whose end sends it. The digest is of
 * these fixed words, not of the routine's instruction, so a run of the check never matches the grant.
 */
export const summaryRoutine = async (): Promise<RoutineRef> => ({ id: MORNING_CHECK_ROUTINE, instructionSha: await instructionShaOf('the morning summary, once a day') })

/** What a mark's grant is for: every post of the agent's to the channel (alerts), or the summary's one a day. */
export interface MarkGrant { routine: RoutineRef | null; perDay: number }
export const ALERTS_GRANT: MarkGrant = { routine: null, perDay: ALERTS_PER_DAY }
export const summaryGrant = async (): Promise<MarkGrant> => ({ routine: await summaryRoutine(), perDay: 1 })

/** The Slack account connected now (no disconnect after the connect), as SQL on `connector_accounts` aliased `ca`. */
const CONNECTED = 'ca.account_id = ? AND ca.connected_at_ms IS NOT NULL AND (ca.disconnected_at_ms IS NULL OR ca.disconnected_at_ms < ca.connected_at_ms)'

/**
 * Revokes every unrevoked brand grant to post to `channelId` that `extraWhere` narrows, stamped, with one
 * `permission.revoked` line per grant this statement revoked (built in SQL from the revoked rows, as grants.ts does).
 */
function revokeBrand(channelId: string, routineId: string | null, extraWhere: string, extraParams: readonly (string | number)[], reason: 'removed' | 'superseded', at: At, when: Exists): Stmt[] {
  const stamp = writeStamp(at.requestId)
  return [
    stmt(
      `UPDATE permission_grants SET revoked_at_ms = ?, revoked_by = ?, revoke_reason = ?, rev = rev + 1, stamp = ?
       WHERE revoked_at_ms IS NULL AND holder = 'brand' AND operation = ? AND json_extract(scope_json, '$.channelId') = ? AND routine_id IS ?
         ${extraWhere} AND EXISTS (${when.sql})`,
      at.nowMs, at.actorId, reason, stamp, OPERATION, channelId, routineId, ...extraParams, ...when.params,
    ),
    stmt(
      `${COLUMNS} SELECT ?, ?, 'permission.revoked', 'permission', id,
         json_object('permissionId', id, 'operation', operation, 'reason', ?), ?
       FROM permission_grants WHERE stamp = ? ORDER BY id`,
      at.nowMs, at.actorId, reason, at.requestId, stamp,
    ),
  ]
}

/**
 * The mark moved onto `channelId`: its brand grant on `slack` (the brand's Slack account the hub named), only where `marked`
 * holds (this write's stamp on the channel's marked row) and the rules above do. A dead brand grant on the same channel
 * (another ceiling revision, policy, account or account generation) is first revoked as `superseded` under the same
 * conditions, so it doesn't hold the live index's slot.
 */
export function markGrantStmts(channelId: string, grant: MarkGrant, marked: Exists, at: At, slack: string): Stmt[] {
  const { routine, perDay } = grant
  const id = newPermissionId()
  const stamp = writeStamp(at.requestId)
  const { scope, scopeKey } = channelScope(channelId)
  const eligible: Exists = {
    sql: `SELECT 1 FROM permission_ceiling c, connector_accounts ca WHERE c.operation = ? AND c.enabled = 1 AND ${CONNECTED}
      AND EXISTS (SELECT 1 FROM members m WHERE m.id = ? AND m.kind = 'person' AND m.status = 'active' AND m.role = 'admin')
      AND EXISTS (${marked.sql})`,
    params: [OPERATION, slack, at.actorId, ...marked.params],
  }
  return [
    ...revokeBrand(channelId, routine?.id ?? null, `AND (policy_rev <> ?
        OR ceiling_rev IS NOT (SELECT lowered_rev FROM permission_ceiling WHERE operation = permission_grants.operation)
        OR account_gen IS NOT (SELECT connected_at_ms FROM connector_accounts WHERE account_id = permission_grants.account_id))`,
    [POLICY_REV], 'superseded', at, eligible),
    stmt(
      `INSERT INTO permission_grants (id, holder, holder_member, account_id, account_gen, operation, scope_json, scope_key, per_day,
         units_max, policy_rev, granted_by, granted_role, ceiling_rev, source_action, granted_at_ms, stamp, routine_id, instruction_sha)
       SELECT ?, 'brand', NULL, ca.account_id, ca.connected_at_ms, ?, ?, ?, ?, ?, ?, ?, 'admin', c.lowered_rev, NULL, ?, ?, ?, ?
       FROM permission_ceiling c, connector_accounts ca
       WHERE c.operation = ? AND c.enabled = 1 AND ${CONNECTED}
         AND EXISTS (SELECT 1 FROM members m WHERE m.id = ? AND m.kind = 'person' AND m.status = 'active' AND m.role = 'admin')
         AND EXISTS (${marked.sql})
       ON CONFLICT DO NOTHING`,
      id, OPERATION, JSON.stringify(scope), scopeKey, perDay, ALERTS_UNITS_MAX, POLICY_REV, at.actorId, at.nowMs, stamp, routine?.id ?? null, routine?.instructionSha ?? null,
      OPERATION, slack, at.actorId, ...marked.params,
    ),
    lineWhereStamped(id, stamp, at, {
      action: 'permission.granted', permissionId: id, operation: OPERATION, accountId: slack, scopeKey, holder: 'brand', perDay, ...(routine ? { routineId: routine.id } : {}),
    }),
  ]
}

/** The grant's `permission.granted` line, inserted only where the grant row carries this write's stamp. */
function lineWhereStamped(id: string, stamp: string, at: At, args: Extract<Parameters<typeof auditInsert>[0]['args'], { action: 'permission.granted' }>): Stmt {
  // `auditInsert` checks the line against the audit schema (db/audit.ts); its values are the line's columns in order.
  const plain = auditInsert({ atMs: at.nowMs, actorId: at.actorId, args, target: { kind: 'member', id }, requestId: at.requestId }, null)
  const values = [...plain.params]
  values[3] = 'permission'
  return stmt(`${COLUMNS} SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM permission_grants WHERE id = ? AND stamp = ?)`, ...values, id, stamp)
}

/** The mark moved off `channelId`: its brand grant ends (`removed`), only where `when` holds (this write changed that row). */
export const unmarkGrantStmts = (channelId: string, grant: MarkGrant, at: At, when: Exists): Stmt[] => revokeBrand(channelId, grant.routine?.id ?? null, '', [], 'removed', at, when)

/**
 * Whether posting is switched on in the ceiling now and, while it is, the daily limit an admin's
 * mark would give: the smaller of the grant's own and the ceiling's daily maximum (as `alertsGrantOf` reads a live one).
 */
export async function alertsPosting(db: D1Database): Promise<NotifyPosting> {
  const c = await first<{ per_day_max: number }>(db, stmt('SELECT per_day_max FROM permission_ceiling WHERE operation = ? AND enabled = 1', OPERATION))
  return c ? { on: true, perDay: Math.min(ALERTS_PER_DAY, c.per_day_max) } : { on: false }
}

/** The alerts channel's live brand grant as the channel list shows it: its id, its scope in plain words and its daily limit. */
export interface AlertsGrantView { id: string; scope: string; perDay: number }

/**
 * The live, current brand grant to post to this channel (grants.ts `liveGrant`: unrevoked, current policy, ceiling and
 * account generation), on whichever Slack account it was made, with the daily limit a post meets now: the smaller of
 * the grant's and the ceiling's.
 */
export async function alertsGrantOf(db: D1Database, channel: { channelId: string; name: string }): Promise<AlertsGrantView | null> {
  const g = await liveGrant(db, { holder: 'brand', accountId: null, operation: OPERATION, scopeKey: channelScope(channel.channelId).scopeKey })
  if (!g) return null
  const c = await first<{ per_day_max: number }>(db, stmt('SELECT per_day_max FROM permission_ceiling WHERE operation = ? AND enabled = 1', OPERATION))
  if (!c) return null
  return { id: g.id, scope: `#${channel.name}`, perDay: Math.min(g.per_day, c.per_day_max) }
}

/** The summary's live grant for this channel (`alertsGrantOf`'s rules), with who gave it; null: it may not post there now. */
export const summaryGrantOf = async (db: D1Database, channelId: string): Promise<{ grantedBy: string } | null> => {
  const g = await liveGrant(db, { holder: 'brand', accountId: null, operation: OPERATION, scopeKey: channelScope(channelId).scopeKey, routineId: MORNING_CHECK_ROUTINE })
  return g && { grantedBy: g.granted_by }
}
