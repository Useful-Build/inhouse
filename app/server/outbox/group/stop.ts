// How a whole fix stops. Two ways, both one D1 batch with whatever stopped it, so no crash can leave a step queued behind
// one that didn't do what was approved:
//  - a step ended failed, unclear or with its tool's own error: the ones behind it are withdrawn (`stopRestStmts`);
//  - a step can't go now (paused, the approver gone, its operation off, too late): before any step went the whole group goes
//    back to wait for a new answer, as a single card would; after that what's left is withdrawn (`lapseStepsStmts`).
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { all, first, stmt } from '../../db/sql.ts'
import type { SqlValue, Stmt } from '../../db/sql.ts'
import { handedOverLines, REROUTE_TO_ADMINS_SET } from '../../permissions/members-approve.ts'
import { withdrawLapsed } from '../fix-set-aside.ts'
import { notifyAll } from '../notify.ts'
import type { OutboxNotice, OutboxNotifier } from '../notify.ts'
import { linesForStamped, type LapseReason } from '../sql.ts'
import { isSwitchRow } from '../switch.ts'
import type { OutboxActionRow } from '../types.ts'
import { LAPSE_TEXT, restNotRunText, stepNotRunText, SWITCH_WITHDRAWN_TEXT, WITHDRAWN_TEXT } from '../words.ts'
import { cardRow } from './read.ts'
import { cardIdOf, HALFWAY, STEP_STOPPED } from './sql.ts'

interface At { nowMs: number; requestId: string }

const lapsedLines = (reason: LapseReason, at: { atMs: number; actorId: string; requestId: string }, stamp: string): Stmt =>
  linesForStamped('action.lapsed', "json_object('actionId', a.id, 'reason', ?, 'released', json('false'))", [reason], at, stamp)

/**
 * Withdraws every step queued behind one that stopped, in the batch of the write that ended that step (after it), or for
 * every group at once (`groupId` null, the sweep's). Changes nothing where no step stopped. `stamp` is this stop's own.
 */
export function stopRestStmts(groupId: string | null, at: At, stamp: string): Stmt[] {
  return [
    stmt(
      `UPDATE outbox_actions SET state = 'withdrawn', rev = rev + 1, lapsed_reason = 'step_stopped', final_at_ms = ?, updated_at_ms = ?, stamp = ?
       WHERE state = 'approved' AND group_id ${groupId === null ? 'IS NOT NULL' : '= ?'} AND ${STEP_STOPPED}`,
      at.nowMs, at.nowMs, stamp, ...(groupId === null ? [] : [groupId]),
    ),
    lapsedLines('step_stopped', { atMs: at.nowMs, actorId: SYSTEM_MEMBER_ID, requestId: at.requestId }, stamp),
  ]
}

/** `lapseStmts` (claim.ts) for a step: the step from `fromState`, and with it every other step still queued. No grant ever backs one, so there is no use to release. */
export function lapseStepsStmts(p: {
  row: Pick<OutboxActionRow, 'id' | 'rev'>; groupId: string; fromState: 'approved' | 'sending'; attempt?: number
  to: 'waiting' | 'withdrawn'; reason: LapseReason; nowMs: number; stamp: string; requestId: string; actorId: string
}): Stmt[] {
  const who = { atMs: p.nowMs, actorId: p.actorId, requestId: p.requestId }
  const to = p.to === 'withdrawn' ? "'withdrawn'" : `CASE WHEN ${HALFWAY} THEN 'withdrawn' ELSE 'waiting' END`
  const move = (where: string, params: SqlValue[]): Stmt[] => [
    ...(p.to === 'waiting' ? [handedOverLines(where, params, who)] : []),
    stmt(
      `UPDATE outbox_actions SET ${p.to === 'waiting' ? REROUTE_TO_ADMINS_SET : ''}state = ${to}, final_at_ms = CASE WHEN ${to} = 'withdrawn' THEN ? END,
         rev = rev + 1, approved_by = NULL, approved_rev = NULL, approved_at_ms = NULL, approved_epoch = NULL, send_at_ms = NULL,
         lapsed_reason = ?, updated_at_ms = ?, stamp = ?
       WHERE ${where}`,
      p.nowMs, p.reason, p.nowMs, p.stamp, ...params,
    ),
  ]
  return [
    ...move(`id = ? AND state = ? AND rev = ?${p.fromState === 'sending' ? ' AND attempt = ?' : ''}`,
      [p.row.id, p.fromState, p.row.rev, ...(p.fromState === 'sending' ? [p.attempt ?? -1] : [])]),
    ...move("group_id = ? AND id <> ? AND state IN ('waiting', 'approved') AND EXISTS (SELECT 1 FROM outbox_actions st WHERE st.id = ? AND st.stamp = ?)",
      [p.groupId, p.row.id, p.row.id, p.stamp]),
    lapsedLines(p.reason, who, p.stamp),
    withdrawLapsed(p.stamp, p.nowMs),
  ]
}

/** One action a write lapsed, as its approver is told. `to`: its approver before the lapse. */
export interface Lapsed { id: string; rev: number; group_id: string | null; state: OutboxActionRow['state']; operation: string; verdict: string; to: string; lapsed_reason: string | null }

/** The notices of lapsed actions: one for each card, whichever of a fix's steps lapsed with it. */
export async function lapseNotices(db: D1Database, lapsed: readonly Lapsed[], lapsedFor: LapseReason): Promise<OutboxNotice[]> {
  const out: OutboxNotice[] = []
  const told = new Set<string>()
  for (const r of lapsed) {
    // A set-aside fix's was withdrawn for that, whatever stopped it (`withdrawLapsed`).
    const reason = r.lapsed_reason === 'set_aside' ? 'set_aside' : lapsedFor
    const actionId = cardIdOf(r)
    if (told.has(actionId)) continue
    told.add(actionId)
    const base = { kind: 'approval_lapsed' as const, to: r.to, actionId }
    const card = r.group_id === null ? r : await cardRow(db, r.id)
    if (!card) throw new Error(`outbox: ${r.id} lapsed on no card`)
    if (r.group_id !== null && card.state === 'withdrawn') {
      // It never waits again, so it never asks for an OK. The end of the card, told once: its other steps may have been stopped first.
      out.push({ ...base, key: `stopped:${actionId}`, body: WITHDRAWN_TEXT[reason] ?? stepNotRunText(reason) })
    } else if (card.state === 'waiting' || card.state === 'withdrawn') {
      const body = isSwitchRow(r) ? SWITCH_WITHDRAWN_TEXT[reason] : (card.state === 'withdrawn' ? WITHDRAWN_TEXT[reason] : undefined) ?? LAPSE_TEXT[reason]
      out.push({ ...base, key: `lapsed:${actionId}:${card.rev}`, body })
    } else {
      // Part of the fix went out, or is going out: news that stands however the rest ends.
      out.push({ ...base, key: `stopped:${actionId}`, body: restNotRunText(reason) })
    }
  }
  return out
}

/** The rows a lapse stamped, for `lapseNotices`. */
export const lapsedBy = (db: D1Database, stamp: string, reason: LapseReason): Promise<Omit<Lapsed, 'to'>[]> => all(db, stmt(
  "SELECT id, rev, group_id, state, operation, verdict, lapsed_reason FROM outbox_actions WHERE stamp = ? AND state IN ('waiting', 'withdrawn') AND lapsed_reason IN (?, 'set_aside') ORDER BY id", stamp, reason))

/** Tells a lapsed row's approver, when the lapse stamped `stamp` was this one. A deleted chat's actions are its owner's own doing: no one is told, as its deletion tells no one. */
export async function notifyLapsed(d: { db: D1Database; notify: OutboxNotifier }, before: OutboxActionRow, stamp: string, reason: LapseReason): Promise<void> {
  if (reason === 'chat_deleted') return
  const after = await first<OutboxActionRow>(d.db, stmt('SELECT * FROM outbox_actions WHERE id = ? AND stamp = ?', before.id, stamp))
  if (after) await notifyAll(d.notify, await lapseNotices(d.db, [{ ...after, to: before.approver }], reason))
}
