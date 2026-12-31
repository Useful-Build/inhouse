// The sweep (N11): the task `outbox-sweep`, seeded, every 60 s. One pass:
//  1. repairs the gate when it and the object disagree (gate.ts: the sync that lapses every approved row);
//  2. schedules the send of an approved row still unclaimed 30 s past its hold (its task was lost); the send task claims
//     it with the same conditional update as always;
//  3. moves a row `sending` for more than 150 s (timing.ts `staleSendingMs`) to `needs_check` (compare on its attempt), never back to `approved`.
//     Stage 1 M3-B (N22): item-aware. A batch row is exempt (its items take minutes); an item `sending` for more than
//     150 s is `needs_check` instead (compare on its attempt), and a batch still sending whose task hasn't run for 30 s
//     (it was lost, or an item just went stale) is scheduled again, so it carries on or ends;
//  4. expires a waiting card past its 7 days;
//  5. lapses an approval not claimed within 10 minutes of being given (the approval age cap; the claim checks it too).
import { OWN_OPERATION } from '../../shared/packs/installed.ts'
import { SYSTEM_MEMBER_ID, writeStamp } from '../db/ids.ts'
import { all, runBatch, stmt } from '../db/sql.ts'
import type { DueTask, Scheduler, TaskContext, TaskHandler, TaskResult } from '../do/brand-agent/scheduler.ts'
import { bookNext, withSeed } from '../do/brand-agent/scheduler.ts'
import { SEND_KIND, sendTaskId } from './send-task.ts'
import { approverBefore, approversOf, clearLag, noteLag, outOfStep, readGate, resultOf, syncGate } from './gate.ts'
import type { PauseState } from './gate.ts'
import { notifyAll, outboxNotifier } from './notify.ts'
import type { OutboxNotifier } from './notify.ts'
import { handedOverLines, REROUTE_TO_ADMINS_SET } from '../permissions/members-approve.ts'
import { APPROVAL_AGE_FROM, cardIdOf, STEP_SENDING } from './group/sql.ts'
import { lapsedBy, lapseNotices, stopRestStmts } from './group/stop.ts'
import { withdrawLapsed } from './fix-set-aside.ts'
import { linesForStamped, UNRELEASED_USE } from './sql.ts'
import { timing } from './timing.ts'
import { LAPSE_WITHDRAWS_SQL } from './switch.ts'
import { LAPSE_TEXT, NEEDS_CHECK_TEXT, ORDER_NEEDS_CHECK_TEXT } from './words.ts'
import { setAttrs, withSpan } from '../trace/span.ts'

export const SWEEP_ID = 'outbox-sweep'

export interface SweepDeps {
  db: D1Database
  nowMs: number
  /** The object's pause state, read when the sweep compares and syncs (never a value from before an await). */
  state: () => PauseState
  /** BrandAgent's record of a gate left behind (the health signal): noted when found behind, cleared once synced. */
  lag?: { note(gen: number, nowMs: number): void; clear(): void }
  scheduler: Pick<Scheduler, 'ensure'>
  notify: OutboxNotifier
  requestId: string
}

export interface SweepResult { synced: boolean; rescheduled: number; stale: number; expired: number; tooOld: number }

/** One sweep in a span with what it did (counts only). */
export function sweepOutbox(d: SweepDeps): Promise<SweepResult> {
  return withSpan('outbox.sweep', { 'inhouse.request_id': d.requestId }, async span => {
    const r = await sweepOnce(d)
    setAttrs(span, { 'inhouse.synced': r.synced, 'inhouse.rescheduled': r.rescheduled, 'inhouse.stale': r.stale, 'inhouse.expired': r.expired, 'inhouse.too_old': r.tooOld })
    return r
  })
}

async function sweepOnce(d: SweepDeps): Promise<SweepResult> {
  const t = timing()
  const who = { atMs: d.nowMs, actorId: SYSTEM_MEMBER_ID, requestId: d.requestId }
  const gate = await readGate(d.db)
  const synced = outOfStep(gate, d.state())
  if (synced) {
    d.lag?.note(d.state().pauseGen, d.nowMs)
    await syncGate({ db: d.db, state: d.state, nowMs: d.nowMs, requestId: d.requestId, notify: d.notify })
    if (!outOfStep(await readGate(d.db), d.state())) d.lag?.clear()
  } else {
    d.lag?.clear()
  }

  // The approval age cap: an approval not claimed within `approvalMaxAgeMs` lapses back to waiting, its use released.
  const oldStamp = writeStamp(d.requestId)
  // Each row's approver before any hand-over below: the lapse notice still goes to the person who approved it.
  // A step waiting behind one being sent isn't late: its age counts from that one's end (group/sql.ts).
  const returning = stmt(
    `UPDATE outbox_actions SET stamp = ? WHERE state = 'approved' AND ${APPROVAL_AGE_FROM} <= ? AND NOT ${STEP_SENDING} RETURNING id, approver`,
    oldStamp, d.nowMs - t.approvalMaxAgeMs,
  )
  const agedStmts = [
    returning,
    linesForStamped(
      'action.lapsed',
      `json_object('actionId', a.id, 'reason', 'stale_approval', 'released', json(CASE WHEN ${UNRELEASED_USE} THEN 'true' ELSE 'false' END))`,
      [], who, oldStamp,
    ),
    stmt(
      `UPDATE permission_uses SET released_at_ms = ?, release_reason = 'lapsed'
       WHERE released_at_ms IS NULL AND id IN (SELECT id || '#' || rev FROM outbox_actions WHERE state = 'approved' AND stamp = ?)`,
      d.nowMs, oldStamp,
    ),
    // Stage 2 S-40 (PR #915 round 2): a member's card the mark no longer covers goes back to waiting as the admins', each
    // with its `action.handed_over` line.
    handedOverLines("state = 'approved' AND stamp = ?", [oldStamp], who),
    // A switch row (switch.ts) and what's left of a fix under way (group/sql.ts) are withdrawn rather than sent back to
    // wait; the CASE reads `approved_by` before it's cleared.
    stmt(
      `UPDATE outbox_actions SET ${REROUTE_TO_ADMINS_SET}state = CASE WHEN ${LAPSE_WITHDRAWS_SQL} THEN 'withdrawn' ELSE 'waiting' END,
         final_at_ms = CASE WHEN ${LAPSE_WITHDRAWS_SQL} THEN ? ELSE final_at_ms END,
         rev = rev + 1, approved_by = NULL, approved_rev = NULL, approved_at_ms = NULL,
         approved_epoch = NULL, send_at_ms = NULL, grant_id = NULL, lapsed_reason = 'stale_approval', updated_at_ms = ?
       WHERE state = 'approved' AND stamp = ?`,
      d.nowMs, d.nowMs, oldStamp,
    ),
    withdrawLapsed(oldStamp, d.nowMs),
  ]
  const agedApprover = approversOf(resultOf(agedStmts, await runBatch(d.db, agedStmts), returning))
  const tooOld = (await lapsedBy(d.db, oldStamp, 'stale_approval')).map(r => ({ ...r, to: approverBefore(agedApprover, r.id) }))

  const staleStamp = writeStamp(d.requestId)
  await runBatch(d.db, [
    stmt(
      `UPDATE outbox_actions SET state = 'needs_check', rev = rev + 1, updated_at_ms = ?, stamp = ?
       WHERE state = 'sending' AND kind = 'single' AND claimed_at_ms <= ?`,
      d.nowMs, staleStamp, d.nowMs - t.staleSendingMs,
    ),
    linesForStamped('action.needs_check', "json_object('actionId', a.id, 'attempt', a.attempt, 'why', 'stale')", [], who, staleStamp),
    // Stage 1 M3-B: a batch item past its deadline, the same way; its batch ends (or carries on) at its next pass.
    stmt(
      `UPDATE outbox_items SET state = 'needs_check', updated_at_ms = ?, stamp = ?
       WHERE state = 'sending' AND claimed_at_ms <= ?`,
      d.nowMs, staleStamp, d.nowMs - t.staleSendingMs,
    ),
    stmt(
      `INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id)
       SELECT ?, ?, 'action.needs_check', 'action', i.action_id, json_object('actionId', i.action_id, 'attempt', i.attempt, 'why', 'stale', 'item', i.n), ?
       FROM outbox_items i WHERE i.stamp = ? ORDER BY i.action_id, i.n`,
      who.atMs, who.actorId, who.requestId, staleStamp,
    ),
    // The steps queued behind one that is unclear now never go, in this same batch.
    ...stopRestStmts(null, d, writeStamp(d.requestId)),
  ])
  const stale = await all<{ id: string; group_id: string | null; attempt: number; approver: string; operation: string }>(d.db, stmt('SELECT id, group_id, attempt, approver, operation FROM outbox_actions WHERE stamp = ?', staleStamp))

  // One send task a card: a fix's steps go out under its first one's.
  const lost = await all<{ id: string }>(d.db, stmt(
    `SELECT COALESCE(group_id, id) AS id FROM outbox_actions WHERE state = 'approved' AND send_at_ms <= ? AND NOT ${STEP_SENDING}
     UNION SELECT COALESCE(group_id, id) AS id FROM outbox_actions WHERE state = 'sending' AND kind = 'batch' AND updated_at_ms <= ?
     LIMIT 100`,
    d.nowMs - t.lostTaskMs, d.nowMs - t.lostTaskMs,
  ))
  // A send the scheduler gave up on (a long database outage) gets another run too. It can't send twice: a run only sends what
  // it claims, `approved` to `sending` or an item `pending` to `sending`, and nothing already sent or unclear is either.
  // Nor on an old approval: the claim checks a card's, and the run checks what's left of a batch (`restTooOld`).
  for (const r of lost) d.scheduler.ensure({ id: sendTaskId(r.id), kind: SEND_KIND, dueAtMs: d.nowMs }, true)

  const expiredStamp = writeStamp(d.requestId)
  await runBatch(d.db, [
    stmt(
      `UPDATE outbox_actions SET state = 'expired', rev = rev + 1, lapsed_reason = 'expired', final_at_ms = ?, updated_at_ms = ?, stamp = ?
       WHERE state = 'waiting' AND expires_at_ms <= ?`,
      d.nowMs, d.nowMs, expiredStamp, d.nowMs,
    ),
    linesForStamped('action.lapsed', "json_object('actionId', a.id, 'reason', 'expired', 'released', json('false'))", [], who, expiredStamp),
  ])
  // A fix's steps were made together, so they expire together: its first step tells of it.
  const expired = await all<{ id: string; approver: string }>(d.db, stmt('SELECT id, approver FROM outbox_actions WHERE stamp = ? AND COALESCE(group_id, id) = id', expiredStamp))

  await notifyAll(d.notify, [
    ...await lapseNotices(d.db, tooOld, 'stale_approval'),
    ...stale.map(r => ({ kind: 'needs_check' as const, to: r.approver, actionId: cardIdOf(r), key: `needs_check:${cardIdOf(r)}:${r.attempt}`, body: r.operation === OWN_OPERATION ? ORDER_NEEDS_CHECK_TEXT : NEEDS_CHECK_TEXT })),
    ...expired.map(r => ({ kind: 'approval_expired' as const, to: r.approver, actionId: r.id, key: `expired:${r.id}`, body: LAPSE_TEXT.expired })),
  ])
  const result = { synced, rescheduled: lost.length, stale: stale.length, expired: expired.length, tooOld: tooOld.length }
  if (synced || lost.length > 0 || stale.length > 0 || expired.length > 0 || tooOld.length > 0) console.log({ event: 'outbox_sweep', ...result })
  return result
}

const run: TaskHandler = async (task: DueTask, ctx: TaskContext): Promise<TaskResult> => {
  bookNext(ctx.scheduler, task, ctx.nowMs + timing().sweepEveryMs)
  await sweepOutbox({
    db: ctx.env.DB, nowMs: ctx.nowMs, state: () => ({ paused: ctx.paused, pauseGen: ctx.pauseGen }), scheduler: ctx.scheduler,
    lag: { note: (gen, atMs) => noteLag(ctx.sql, gen, atMs), clear: () => clearLag(ctx.sql) },
    notify: outboxNotifier(ctx.env), requestId: `outbox-sweep-${crypto.randomUUID()}`,
  })
  ctx.scheduler.schedule({ id: SWEEP_ID, kind: SWEEP_ID, dueAtMs: ctx.nowMs + timing().sweepEveryMs })
  return { done: true }
}

/** The registered handler (tasks/index.ts): seeded due now on every start, then every 60 s. */
export const outboxSweep: TaskHandler = withSeed(run, { id: SWEEP_ID })
