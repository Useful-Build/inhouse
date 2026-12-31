// The claim (N11): one conditional update from `approved` to `sending`, and what happens when it's refused. The claim
// checks again, in SQL, everything the approval rested on: the row's own state, revision and hold; the gate open, at the
// epoch the approval was given in and at the dispatcher's own pause generation (N12); and permissions/claim-guard.ts
// (the ceiling, the policy, the account, the asker, the channel, and the grant and its use or the approver). A row in
// `sending` is never claimed again: nothing moves a row back to `approved`.
// A refused claim sends nothing. The dispatcher reads why, and moves the row back to `waiting` (the approval cleared,
// the use released, `lapsed_reason` set, the card saying why) or, when the asker left the team or the action can never
// pass again (its account generation or policy revision is gone), to `withdrawn`. An approval not claimed within 10
// minutes of being given lapses (the approval age cap).
// Stage 1 M3-X (N25): an admins card's member asker passes the claim (claimGuardSql), and its approving admin must still
// be an active admin: an admin demoted or removed during the hold sends it back to waiting for any admin's OK.
// A switch row (switch.ts) is never sent back to waiting: whatever stops its claim withdraws it (`lapseStmts`), since
// no one ever asked for a card.
// A step of a whole fix (group/) also needs every step before it to have done what was approved, and its approval's age
// counts from the end of the one before it. A lapse takes the group's other queued steps with it (group/stop.ts).
import { all, first, stmt } from '../db/sql.ts'
import type { SqlValue, Stmt } from '../db/sql.ts'
import { claimGuardSql } from '../permissions/claim-guard.ts'
import { handedOverLines, markCovers, membersApproveMark, REROUTE_TO_ADMINS_SET } from '../permissions/members-approve.ts'
import { POLICY_REV, SWITCH_APPROVER } from '../permissions/policy.ts'
import { APPROVAL_AGE_FROM, EARLIER_STEPS_DONE } from './group/sql.ts'
import { lapseStepsStmts } from './group/stop.ts'
import { withdrawLapsed } from './fix-set-aside.ts'
import { operationEntry } from './operations/index.ts'
import { onCeiling } from './operations/types.ts'
import { actionLine, both, butNot, discountKept, dropKept, releaseUseWhere, stamped, unreleasedUse } from './sql.ts'
import type { LapseReason } from './sql.ts'
import { isSwitchRow, lapseTo } from './switch.ts'
import { timing } from './timing.ts'
import type { OutboxActionRow, OutboxGateRow } from './types.ts'

/** M2-D (N11): the action's chat isn't in the trash (a deleted chat withdraws its actions). */
export const CHAT_KEPT = 'NOT EXISTS (SELECT 1 FROM chats ch WHERE ch.id = outbox_actions.chat_id AND ch.deleted_at_ms IS NOT NULL)'
/**
 * M2-D (N9): a Shopify action's scope names the store its account writes to now (`connector_accounts.shop`, the hub's
 * word): a store change with the same connection date can't send an action approved for the old store.
 */
export const SHOP_KEPT = `(json_extract(outbox_actions.scope_json, '$.shop') IS NULL OR EXISTS (SELECT 1 FROM connector_accounts cs
  WHERE cs.account_id = outbox_actions.account_id AND cs.shop = json_extract(outbox_actions.scope_json, '$.shop')))`

export function claimStmt(p: { actionId: string; nowMs: number; pauseGen: number; stamp: string }): Stmt {
  const guard = claimGuardSql('outbox_actions')
  return stmt(
    `UPDATE outbox_actions SET state = 'sending', rev = rev + 1, attempt = attempt + 1, claimed_at_ms = ?, updated_at_ms = ?, stamp = ?
     WHERE id = ? AND state = 'approved' AND approved_rev = rev AND send_at_ms <= ? AND ? < ${APPROVAL_AGE_FROM}
       AND EXISTS (SELECT 1 FROM outbox_gate gt WHERE gt.id = 1 AND gt.paused = 0 AND gt.restore_hold = 0
         AND gt.epoch = outbox_actions.approved_epoch AND gt.do_gen = ?)
       AND ${CHAT_KEPT} AND ${SHOP_KEPT} AND ${dropKept('outbox_actions')} AND ${discountKept('outbox_actions')} AND ${EARLIER_STEPS_DONE}
       AND ${guard.sql}`,
    p.nowMs, p.nowMs, p.stamp, p.actionId, p.nowMs, p.nowMs - timing().approvalMaxAgeMs, p.pauseGen, p.nowMs, ...(guard.params as SqlValue[]),
  )
}

/** Why an approved row can't be claimed now. `wait`: its hold isn't over. `gone`: it isn't approved any more. */
export type ClaimRefusal = { kind: 'wait'; atMs: number } | { kind: 'gone' } | { kind: 'lapse'; reason: LapseReason } | { kind: 'withdraw'; reason: LapseReason }

const exists = async (db: D1Database, sql: string, ...params: (string | number | null)[]) =>
  (await first<{ one: number }>(db, stmt(`SELECT 1 AS one WHERE EXISTS (${sql})`, ...params))) !== null

/**
 * Reads why the claim was refused, in the claim's own order. Throws when nothing explains it: a claim refused for a
 * reason this can't name is a bug, and the task's retries and quarantine make it loud (nothing is sent meanwhile).
 */
export async function whyRefused(db: D1Database, row: OutboxActionRow, nowMs: number, pauseGen: number): Promise<ClaimRefusal> {
  if (row.state !== 'approved' || row.approved_rev !== row.rev) return { kind: 'gone' }
  if (row.send_at_ms === null || row.send_at_ms > nowMs) return { kind: 'wait', atMs: row.send_at_ms ?? nowMs }
  // M2-D: a deleted chat's action can never be sent: withdrawn, whatever else holds.
  if (await exists(db, 'SELECT 1 FROM chats WHERE id = ? AND deleted_at_ms IS NOT NULL', row.chat_id)) return { kind: 'withdraw', reason: 'chat_deleted' }
  // The dispatcher only ever tries the first step still queued (group/read.ts `rowToSend`), so one refused here is behind a step that stopped.
  if (row.group_id !== null && !(await exists(db, `SELECT 1 FROM outbox_actions WHERE id = ? AND ${EARLIER_STEPS_DONE}`, row.id))) return { kind: 'withdraw', reason: 'step_stopped' }
  const cutoff = nowMs - timing().approvalMaxAgeMs
  if (row.approved_at_ms === null || (row.approved_at_ms <= cutoff && !(await exists(db, `SELECT 1 FROM outbox_actions WHERE id = ? AND ${APPROVAL_AGE_FROM} > ?`, row.id, cutoff)))) return { kind: 'lapse', reason: 'stale_approval' }
  const gate = await first<OutboxGateRow>(db, stmt('SELECT * FROM outbox_gate WHERE id = 1'))
  if (!gate) throw new Error('outbox: the gate row is missing')
  if (gate.restore_hold === 1) return { kind: 'lapse', reason: 'restore_hold' }
  if (gate.paused === 1 || gate.epoch !== row.approved_epoch || gate.do_gen !== pauseGen) return { kind: 'lapse', reason: 'paused' }
  const entry = operationEntry(row.operation)
  // A stored action made under another policy, or on another account generation, can never pass again: withdrawn, so
  // a person isn't asked to approve something that can only lapse again.
  if (!entry || row.policy_rev !== POLICY_REV) return { kind: 'withdraw', reason: 'policy_changed' }
  // A connection's write: its account, its tool's mode and its pause are the hub's to check at the send, never D1's.
  const mcp = entry.connector === 'mcp'
  const ceiled = onCeiling(entry)
  if (ceiled && !(await exists(db,
    'SELECT 1 FROM connector_accounts WHERE account_id = ? AND connected_at_ms = ? AND (disconnected_at_ms IS NULL OR disconnected_at_ms < connected_at_ms)',
    row.account_id, row.account_gen))) return { kind: 'withdraw', reason: 'account_changed' }
  // M2-D: the Shopify store the account writes to changed (the same connection date): the scope can never pass again.
  const shop = (JSON.parse(row.scope_json) as { shop?: string }).shop
  if (shop !== undefined && !(await exists(db, 'SELECT 1 FROM connector_accounts WHERE account_id = ? AND shop = ?', row.account_id, shop))) {
    return { kind: 'withdraw', reason: 'account_changed' }
  }
  const people = await all<{ id: string; role: string; kind: string; status: string }>(db, stmt(
    'SELECT id, role, kind, status FROM members WHERE id IN (?, ?)', row.asked_by, row.approved_by ?? row.asked_by,
  ))
  // Stage 2 S-40: for a connected tool's write, a member may also while the mark covers the row: it names the row's tool
  // at the revision the row was made under (claim-guard.ts reads it too). A mark removed at the claim and put back before
  // this read is a new revision, so it still names `approver_not_allowed` below (PR #915 round 2).
  const marked = mcp && markCovers(await membersApproveMark(db), row)
  const may = (id: string | null) => {
    const m = people.find(p => p.id === id)
    return m !== undefined && m.kind === 'person' && m.status === 'active' && (m.role === 'admin' || entry.memberMay || marked)
  }
  const asker = people.find(p => p.id === row.asked_by)
  if (!asker || asker.kind !== 'person' || asker.status !== 'active') return { kind: 'withdraw', reason: 'asker_removed' }
  // After every withdraw-class reason (Fable, #484): a row that can never pass again is withdrawn, not sent back to wait
  // until it expires behind a lowered or disabled ceiling. A connection's write and Inhouse's own have no ceiling row (null here).
  const ceiling = !ceiled ? null : await first<{ units_max: number; bulk_threshold: number }>(db, stmt(
    'SELECT units_max, bulk_threshold FROM permission_ceiling WHERE operation = ? AND enabled = 1', row.operation,
  ))
  if (ceiled && !ceiling) return { kind: 'lapse', reason: 'over_ceiling' }
  // Stage 1 M3-L (N23): the largest single call was lowered below this one's since it was approved.
  if (ceiling && row.units > ceiling.units_max) return { kind: 'lapse', reason: 'over_limit' }
  if (!(await exists(db, `SELECT 1 FROM outbox_actions WHERE id = ? AND ${dropKept('outbox_actions')} AND ${discountKept('outbox_actions')}`, row.id, nowMs))) return { kind: 'lapse', reason: 'over_limit' }
  // Stage 1 M3-X (N25): an admins card's asker is a member whose role can't approve it; only its approver is checked.
  const admins = row.approver_kind === 'admins' && row.grant_id === null
  if (!admins && !may(row.asked_by)) return { kind: 'lapse', reason: 'approver_not_allowed' }
  if (entry.connector === 'slack') {
    const channelId = (JSON.parse(row.scope_json) as { channelId?: string }).channelId ?? ''
    if (!(await exists(db, 'SELECT 1 FROM notify_channels WHERE channel_id = ? AND removed_at_ms IS NULL', channelId))) return { kind: 'lapse', reason: 'channel_not_listed' }
  }
  if (row.grant_id !== null) {
    // Stage 2 S-41: a routine's row may run under its own routine's grant; a changed or deleted routine revoked it, so
    // it reads as a removed permission below.
    if (row.approver_kind === 'admins' || !ceiling || row.records > ceiling.bulk_threshold || Object.values(entry.effects).some(Boolean)) return { kind: 'lapse', reason: 'permission_removed' }
    if (!(await exists(db, 'SELECT 1 FROM permission_uses WHERE id = ? AND grant_id = ? AND released_at_ms IS NULL', `${row.id}#${row.rev}`, row.grant_id))) {
      return { kind: 'lapse', reason: 'count' }
    }
    // Revoked, made under another ceiling or policy, no longer covering the asker, or its `units_max` below these units.
    return { kind: 'lapse', reason: 'permission_removed' }
  }
  // A switch row has no approver to read: the asker check above was the whole of it (claim-guard.ts branch c).
  if (isSwitchRow(row) && row.approved_by === SWITCH_APPROVER && row.approver_kind === 'person') {
    throw new Error(`outbox: the claim of switch row ${row.id} was refused for a reason the dispatcher can't name`)
  }
  const approver = people.find(p => p.id === row.approved_by)
  if (admins ? !(approver && approver.kind === 'person' && approver.status === 'active' && approver.role === 'admin') : !may(row.approved_by)) {
    return { kind: 'lapse', reason: 'approver_not_allowed' }
  }
  throw new Error(`outbox: the claim of ${row.id} was refused for a reason the dispatcher can't name`)
}

/**
 * An approval that lapsed: the row from `fromState` at `rev` back to `waiting` (or `withdrawn`), the approval and the
 * grant cleared, this revision's use released, and its `action.lapsed` line. Stage 2 S-40 (PR #915 review rounds 1 and
 * 2): any lapse back to waiting of a member's card the mark no longer covers goes to the admins (`REROUTE_TO_ADMINS_SQL`,
 * read on the row before this update, with its `action.handed_over` line), so it isn't left with an Approve nobody may
 * give. `useRev` is the revision its use was reserved at (the approved one). Every statement after the update acts only
 * under this change's stamp; the line before it takes the update's own conditions.
 */
export function lapseStmts(p: {
  row: Pick<OutboxActionRow, 'id' | 'rev' | 'approved_rev' | 'asked_by' | 'operation' | 'verdict' | 'group_id'>; fromState: 'approved' | 'sending'; attempt?: number
  to: 'waiting' | 'withdrawn'; reason: LapseReason; nowMs: number; stamp: string; requestId: string; actorId: string
}): Stmt[] {
  const { row } = p
  if (row.group_id !== null) return lapseStepsStmts({ ...p, groupId: row.group_id })
  // A switch row is withdrawn, never sent back to wait as a card (switch.ts `lapseTo`).
  const to = lapseTo(row, p.to)
  const mine = stamped(row.id, p.stamp)
  const useRev = row.approved_rev ?? row.rev
  const line = (released: boolean) => ({
    atMs: p.nowMs, actorId: p.actorId, requestId: p.requestId,
    args: { action: 'action.lapsed' as const, actionId: row.id, reason: p.reason, released },
  })
  // PR #915 round 2: on every lapse back to waiting (a pause, a stale approval, a lowered limit or ceiling, the permit's
  // `late`), not only `approver_not_allowed`: the condition itself matches only a card nobody could answer. Each card
  // handed over gets its `action.handed_over` line, written before the update with the update's own conditions.
  const reroute = to === 'waiting' ? REROUTE_TO_ADMINS_SET : ''
  const which = `id = ? AND state = ? AND rev = ?${p.fromState === 'sending' ? ' AND attempt = ?' : ''}`
  const whichParams = [row.id, p.fromState, row.rev, ...(p.fromState === 'sending' ? [p.attempt ?? -1] : [])]
  return [
    ...(to === 'waiting' ? [handedOverLines(which, whichParams, { atMs: p.nowMs, actorId: p.actorId, requestId: p.requestId })] : []),
    stmt(
      `UPDATE outbox_actions SET ${reroute}state = ?, rev = rev + 1, approved_by = NULL, approved_rev = NULL, approved_at_ms = NULL,
         approved_epoch = NULL, send_at_ms = NULL, grant_id = NULL, lapsed_reason = ?, final_at_ms = ?, updated_at_ms = ?, stamp = ?
       WHERE ${which}`,
      to, p.reason, to === 'withdrawn' ? p.nowMs : null, p.nowMs, p.stamp, ...whichParams,
    ),
    actionLine(line(true), both(mine, unreleasedUse(row.id, useRev))),
    actionLine(line(false), butNot(mine, unreleasedUse(row.id, useRev))),
    releaseUseWhere({ actionId: row.id, actionRev: useRev, reason: 'lapsed', atMs: p.nowMs }, mine),
    withdrawLapsed(p.stamp, p.nowMs),
  ]
}
