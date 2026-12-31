// The confirm (P8a R; plan "A restore, step by step", end of step 5): the only way a restore becomes `restored`. It
// refuses unless every reconcile step is done with no refusal (the outbox hold included: a record from before the hold
// existed says `p8b_pending` and is refused) and nothing was logged in the deletion log since the replay read it. When audit
// lines were lost with the live database, it needs the brand's own review of the members and applies it in the same batch
// (review.ts); when none were, it refuses one. It is also the only thing that clears the outbox's restore hold, in the batch of its audit line. Who: the actor and
// `approvedBy` are each an active Admin in the restored database, the same person or two; the runbook has the
// approval in writing before the confirm runs. Only when the restored database has no active Admin at all (the restore
// removed or demoted the last one, which would otherwise deadlock it) are both the service row `m_system`, and ops sends
// an Admin invite after. It writes one `restore.confirmed` line
// (`approvedBy` in its arguments; found again by its restore id on a re-run, never written twice), then the record,
// with the derived indexes marked rebuilt. A refusal is returned, never thrown.
// An ops step, not a route: the record lives in R2 and the target isn't the live database until the runbook points
// the deployment at it, after the confirm and `checkBeforeSwitch` (switch.ts).
import { auditInsert } from '../../../server/db/audit.ts'
import { SYSTEM_MEMBER_ID } from '../../../server/db/ids.ts'
import { first, runBatch, stmt } from '../../../server/db/sql.ts'
import { releaseHoldStmts } from '../../../server/outbox/restore-hold.ts'
import { listDeletionLog } from '../../delete/log.ts'
import { RestoreRefusal } from '../errors.ts'
import type { RestoreRecord } from '../manifest.ts'
import { readRecord, writeRecord } from './record.ts'
import { watermarkStart } from './replay.ts'
import type { ReplayDeps } from './replay.ts'
import { openMembers, planReview, reviewed, reviewStmts } from './review.ts'

/**
 * `at.actorId` and `approvedBy`: active Admins' member ids in the restored database (`target`), or both `m_system` when it
 * has none. With a review, it's the Admins the review leaves.
 */
export type ConfirmDeps = Pick<ReplayDeps, 'bucket' | 'target' | 'at'> & {
  restoreId: string
  approvedBy: string
  /** Only when audit lines are lost: everyone who stays, `<member id>:<admin or member>`, as the brand's owner confirmed them. */
  reviewedMembers?: readonly string[]
}

export type ConfirmResult = { ok: RestoreRecord } | { refused: string; record: RestoreRecord | null }

const confirmedLine = (db: D1Database, restoreId: string) =>
  first<{ id: number }>(db, stmt("SELECT id FROM audit_log WHERE action = 'restore.confirmed' AND json_extract(args_json, '$.restoreId') = ? ORDER BY id LIMIT 1", restoreId))

export async function confirmRestore(deps: ConfirmDeps): Promise<ConfirmResult> {
  let record: RestoreRecord
  let etag: string
  try {
    ({ record, etag } = await readRecord(deps.bucket, deps.restoreId))
  } catch (err) {
    if (err instanceof RestoreRefusal) return { refused: err.reason, record: null }
    throw err
  }
  if (record.status === 'restored') return { ok: record }
  if (record.status !== 'restored_unreconciled') return { refused: `not_reconcilable: ${record.status}`, record }
  const r = record.reconcile
  if (r === null || r.refusal !== null) return { refused: 'not_reconciled: audit', record }
  for (const step of ['fts', 'audit', 'members', 'outbox', 'replay'] as const) if (r[step] === null || r[step] === 'p8b_pending') return { refused: `not_reconciled: ${step}`, record }
  const gap = r.audit?.gap ?? null
  if (gap !== null && deps.reviewedMembers === undefined) return { refused: `members_unreviewed: the audit lines after ${gap.afterId} are lost, and removals and role changes with them. Pass the member list the brand's owner confirmed ("When the live database is lost" in the runbook)`, record }
  if (gap === null && deps.reviewedMembers !== undefined) return { refused: 'member_review_unexpected: no audit line is lost, so the restored member list is already right', record }
  const replay = r.replay as NonNullable<typeof r.replay>
  // A deletion logged after the replay read the log would be lost: the reconcile must run again first.
  const after = replay.throughKey ?? watermarkStart(replay.watermarkMs)
  if ((await listDeletionLog(deps.bucket, { after, limit: 1 })).length > 0) return { refused: 'replay_stale', record }
  const open = await openMembers(deps.target)
  const plan = deps.reviewedMembers === undefined ? { after: open, removed: [], demoted: [] } : planReview(open, deps.reviewedMembers)
  if ('refused' in plan) return { refused: plan.refused, record }
  const admins = new Set(plan.after.filter(m => m.role === 'admin' && m.status === 'active').map(m => m.id))
  const allowed = [deps.at.actorId, deps.approvedBy].every(id => (admins.size === 0 ? id === SYSTEM_MEMBER_ID : admins.has(id)))
  if (!allowed) return { refused: 'not_admin', record }

  // The line, then the hold's release only where this restore's line is (a re-run after a failed record write finds
  // the line and releases the hold if it's still set).
  let line = await confirmedLine(deps.target, record.restoreId)
  // The line's batch applied the review it was made with, so a different list now is a different approval.
  if (line && plan.removed.length + plan.demoted.length > 0) return { refused: 'member_review_changed: this restore was confirmed with another list', record }
  await runBatch(deps.target, [
    // Before the confirm's own line, so every line after that one is the brand's.
    ...reviewStmts(plan, record.restoreId, deps.at),
    ...(line ? [] : [auditInsert({
      atMs: deps.at.nowMs, actorId: deps.at.actorId,
      args: { action: 'restore.confirmed', restoreId: record.restoreId, backupId: record.backup.backupId, approvedBy: deps.approvedBy, ...(deps.reviewedMembers ? { membersReviewed: true as const } : {}) },
      target: null, requestId: deps.at.requestId,
    }, null)]),
    ...releaseHoldStmts({ restoreId: record.restoreId, nowMs: deps.at.nowMs }),
  ])
  line ??= await confirmedLine(deps.target, record.restoreId)
  if (!line) throw new Error('confirm: the audit line was not written')
  const held = await first<{ restore_hold: number }>(deps.target, stmt('SELECT restore_hold FROM outbox_gate WHERE id = 1'))
  if (held?.restore_hold !== 0) throw new Error('confirm: the outbox restore hold was not released')
  return {
    ok: await writeRecord(deps.bucket, {
      ...record, status: 'restored', reconciled: true,
      d1: { ...record.d1, derived: record.d1.derived.map(d => ({ ...d, state: 'rebuilt' as const })) },
      reconcile: { ...r, confirm: { actorId: deps.at.actorId, approvedBy: deps.approvedBy, atMs: deps.at.nowMs, auditId: line.id, ...(deps.reviewedMembers ? { review: await reviewed(deps.target, record.restoreId, deps.reviewedMembers) } : {}) } },
    }, etag),
  }
}
