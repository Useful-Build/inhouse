// A person's one answer to a whole fix: Approve or No for every step, against exactly what the card showed. `ifRev` is the
// card's revision (the sum of its steps', group/read.ts), so a step changed or withdrawn since makes it a conflict; `steps` is
// how many the card showed, which only a client that shows them knows to send. Step 1's row is stamped first, where every rule holds
// for all the steps, and the rest of the batch acts only behind that stamp: the group is answered whole or not at all.
import type { ActionChoice } from '../../../shared/contract/actions.ts'
import type { AuditHook } from '../../db/audit.ts'
import { writeStamp } from '../../db/ids.ts'
import { runBatch, stmt } from '../../db/sql.ts'
import type { SqlValue, Stmt } from '../../db/sql.ts'
import { MEMBERS_APPROVE_OPERATION, membersApproveSql } from '../../permissions/members-approve.ts'
import { changeNoteParams } from '../batch/answer.ts'
import { existsNow, refusal } from '../exists.ts'
import { operationEntry } from '../operations/index.ts'
import { ANSWERER, CHAT_NOT_DELETED, discountKept, dropKept, GATE_OPEN, largestCall, linesForStamped, mayDo } from '../sql.ts'
import { timing } from '../timing.ts'
import type { OutboxActionRow, OutboxActor, OutboxChange, OutboxPort } from '../types.ts'
import { cardRow, stepsOfOne } from './read.ts'

/** Steps no single card could be sent for now: their operation off, one call of them over the largest allowed, or a price drop or a discount code past the brand's limits. Two parameters, the group's id and the time. */
const OVER_LIMIT = `SELECT 1 FROM outbox_actions s LEFT JOIN permission_ceiling lim ON lim.operation = s.operation AND lim.enabled = 1
  WHERE s.group_id = ? AND s.operation <> '${MEMBERS_APPROVE_OPERATION}' AND (lim.operation IS NULL
    OR (CASE WHEN s.kind = 'batch' THEN ${largestCall('units', 's.id')} ELSE s.units END) > lim.units_max OR NOT ${dropKept('s')} OR NOT ${discountKept('s')})`

/** Whether the actor's role covers every step: one an Admin alone may approve makes the whole card theirs. */
function mayDoAll(steps: readonly Pick<OutboxActionRow, 'operation'>[]): string {
  const entries = steps.map(s => {
    const e = operationEntry(s.operation)
    if (!e) throw new Error(`outbox: a step names no operation (${s.operation})`)
    return e
  })
  const ours = entries.filter(e => e.connector !== 'mcp').every(e => e.memberMay)
  if (!ours || entries.every(e => e.connector !== 'mcp')) return mayDo('?', ours)
  return mayDo('?', false, `NOT EXISTS (SELECT 1 FROM outbox_actions s WHERE s.group_id = outbox_actions.group_id AND s.operation = '${MEMBERS_APPROVE_OPERATION}' AND NOT ${membersApproveSql('s')})`)
}

function answerStepsStmts(p: {
  groupId: string; steps: readonly Pick<OutboxActionRow, 'operation'>[]; actorId: string; choice: Extract<ActionChoice, 'approve' | 'deny'>; ifRev: number; shown: number
  changeNote: string | null; nowMs: number; holdMs: number; stamp: string; requestId: string
}, hook: AuditHook): Stmt[] {
  const { groupId, actorId, nowMs, stamp } = p
  const approving = p.choice === 'approve'
  const asShown = `(SELECT COUNT(*) = ? AND SUM(s.rev) = ? AND SUM(s.state <> 'waiting') = 0 AND MIN(s.expires_at_ms) > ? FROM outbox_actions s WHERE s.group_id = ?)`
  const may = approving
    ? { sql: `${mayDoAll(p.steps)} AND EXISTS (${GATE_OPEN}) AND NOT EXISTS (${OVER_LIMIT})`, params: [actorId, groupId, nowMs] as SqlValue[] }
    : { sql: "EXISTS (SELECT 1 FROM members m WHERE m.id = ? AND m.kind = 'person' AND m.status = 'active')", params: [actorId] as SqlValue[] }
  const mine = 'group_id = ? AND EXISTS (SELECT 1 FROM outbox_actions st WHERE st.id = ? AND st.stamp = ?)'
  return [
    stmt(
      `UPDATE outbox_actions SET stamp = ? WHERE id = ? AND group_id = id AND ${asShown} AND ${ANSWERER} AND ${CHAT_NOT_DELETED} AND ${may.sql}`,
      stamp, groupId, p.shown, p.ifRev, nowMs, groupId, actorId, actorId, ...may.params,
    ),
    approving
      ? stmt(
        `UPDATE outbox_actions SET state = 'approved', rev = rev + 1, approved_by = ?, approved_rev = rev + 1, approved_at_ms = ?,
           approved_epoch = (SELECT epoch FROM outbox_gate WHERE id = 1), send_at_ms = ?, lapsed_reason = NULL,
           approved_upto = CASE WHEN kind = 'batch' THEN items_n END, updated_at_ms = ?, stamp = ? WHERE ${mine}`,
        actorId, nowMs, nowMs + p.holdMs, nowMs, stamp, groupId, groupId, stamp,
      )
      : stmt(
        // The change asked for is one note for the whole fix, on the step the card goes by.
        `UPDATE outbox_actions SET state = 'denied', rev = rev + 1, change_note = CASE WHEN id = group_id THEN ? END, change_note_by = CASE WHEN id = group_id THEN ? END,
           final_at_ms = ?, updated_at_ms = ?, stamp = ? WHERE ${mine}`,
        ...changeNoteParams(p.changeNote, actorId), nowMs, nowMs, stamp, groupId, groupId, stamp,
      ),
    // A line a step: each names what was answered, and a restore reads each action's own (restore-hold.ts).
    hook(linesForStamped(
      'action.answered', "json_object('actionId', a.id, 'choice', ?, 'approverKind', a.approver_kind)", [p.choice], { atMs: nowMs, actorId, requestId: p.requestId }, stamp,
    )),
  ]
}

function withdrawStepsStmts(p: {
  groupId: string; ifRev: number; by: 'member' | 'agent'; who: Stmt; actorId: string; nowMs: number; stamp: string; requestId: string
}, hook: AuditHook): Stmt[] {
  return [
    stmt(
      `UPDATE outbox_actions SET stamp = ?${p.by === 'agent' ? ", report = 'none'" : ''} WHERE id = ? AND group_id = id AND ${p.who.sql}
         AND (SELECT SUM(s.rev) = ? AND SUM(s.state <> 'waiting') = 0 FROM outbox_actions s WHERE s.group_id = ?)`,
      p.stamp, p.groupId, ...p.who.params, p.ifRev, p.groupId,
    ),
    stmt(
      `UPDATE outbox_actions SET state = 'withdrawn', rev = rev + 1, final_at_ms = ?, updated_at_ms = ?, stamp = ?
       WHERE group_id = ? AND EXISTS (SELECT 1 FROM outbox_actions st WHERE st.id = ? AND st.stamp = ?)`,
      p.nowMs, p.nowMs, p.stamp, p.groupId, p.groupId, p.stamp,
    ),
    hook(linesForStamped('action.withdrawn', "json_object('actionId', a.id, 'by', ?)", [p.by], { atMs: p.nowMs, actorId: p.actorId, requestId: p.requestId }, p.stamp)),
  ]
}

interface Deps { db: D1Database; requestId: string; hook: AuditHook; nowMs: number }

/** The one answer to the fix `before` is a step of; only its first step's id, the card's, takes one. */
export async function answerSteps(d: Deps & { schedule: (actionId: string, atMs: number) => Promise<void> }, actor: OutboxActor, before: OutboxActionRow, input: Parameters<OutboxPort['answer']>[2]): Promise<OutboxChange> {
  const { db, nowMs } = d
  const { choice, steps: shown } = input
  if (before.group_id !== before.id) return refusal('not_found')
  if ((choice !== 'approve' && choice !== 'deny') || shown === undefined || input.upTo !== undefined || input.totals !== undefined) return refusal('invalid')
  const steps = await stepsOfOne(db, before.id)
  const stamp = writeStamp(d.requestId)
  await runBatch(db, answerStepsStmts({
    groupId: before.id, steps, actorId: actor.memberId, choice, ifRev: input.ifRev, shown, changeNote: input.changeNote ?? null, nowMs, holdMs: timing().holdMs, stamp, requestId: d.requestId,
  }, d.hook))
  const after = await cardRow(db, before.id)
  if (after && after.stamp === stamp) {
    if (after.state === 'approved') await d.schedule(after.id, after.send_at_ms as number)
    return { action: after }
  }
  const left = await stepsOfOne(db, before.id)
  if (!after || after.rev !== input.ifRev || left.length !== shown || left.some(s => s.state !== 'waiting') || after.expires_at_ms <= nowMs) return refusal('conflict')
  if (!(await existsNow(db, { sql: `SELECT 1 FROM outbox_actions WHERE id = ? AND ${CHAT_NOT_DELETED}`, params: [before.id] }))) return refusal('conflict')
  if (choice === 'approve' && !(await existsNow(db, { sql: GATE_OPEN, params: [] }))) return refusal('conflict', 'paused')
  if (choice === 'approve' && await existsNow(db, { sql: OVER_LIMIT, params: [before.id, nowMs] })) return refusal('conflict', 'over_limit')
  return refusal('forbidden')
}

/** The asker (a person, or the agent for its own task) takes the whole card back, only while it waits and is as they saw it. */
export async function withdrawSteps(d: Deps, by: Parameters<OutboxPort['withdraw']>[0], before: OutboxActionRow, ifRev: number): Promise<OutboxChange> {
  if (before.group_id !== before.id) return refusal('not_found')
  const stamp = writeStamp(d.requestId)
  await runBatch(d.db, withdrawStepsStmts({
    groupId: before.id, ifRev, by: by.kind, who: by.kind === 'member' ? stmt('asked_by = ?', by.actor.memberId) : stmt('chat_id = ?', by.chatId),
    actorId: by.kind === 'member' ? by.actor.memberId : before.asked_by, nowMs: d.nowMs, stamp, requestId: d.requestId,
  }, d.hook))
  const after = await cardRow(d.db, before.id)
  return after && after.stamp === stamp ? { action: after } : refusal('conflict')
}
