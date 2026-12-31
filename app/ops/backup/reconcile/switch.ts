// The check the runbook runs right before it points the deployment at the restored database (P8a R, review M2). The
// live database keeps running until that switch, so anything it did after the reconcile read it would be lost: a
// deletion logged after the replay read the log, or an audit line written after the pre-restore snapshot. Read only:
// it writes nothing anywhere. The runbook pauses the brand, the person-deletion job and the retention job from the
// snapshot until the switch (P8a O), so this should always pass; it refuses by name when it doesn't, and the restore is
// run again from a new snapshot.
// With the live database lost there's no live log to compare, and no write to it that could still be missed. What it held
// after the last copied line is gone; what that could hide is dealt with instead: the members by the review the confirm
// recorded, the approvals and permissions by the outbox hold (every waiting card held, every permission revoked). So
// `live: 'unreadable'` passes only a restore made that way, and not when the daily copy has grown since the reconcile: the
// live database made that copy, so it isn't lost.
import { first, stmt } from '../../../server/db/sql.ts'
import { listDeletionLog } from '../../delete/log.ts'
import { RestoreRefusal } from '../errors.ts'
import { lastCopiedId } from './audit.ts'
import { readRecord } from './record.ts'
import { watermarkStart } from './replay.ts'
import type { ReplayDeps } from './replay.ts'

export type SwitchDeps = Pick<ReplayDeps, 'bucket'> & { restoreId: string; /** The database in use now; `unreadable` when it's lost. */ live: D1Database | 'unreadable' }

export async function checkBeforeSwitch(deps: SwitchDeps): Promise<{ ok: true } | { refused: string }> {
  let record, copied
  try {
    ({ record } = await readRecord(deps.bucket, deps.restoreId))
    copied = deps.live === 'unreadable' ? await lastCopiedId(deps.bucket) : 0
  } catch (err) {
    if (err instanceof RestoreRefusal) return { refused: err.reason }
    throw err
  }
  if (record.status !== 'restored') return { refused: `not_restored: ${record.status}` }
  const { replay, audit, confirm } = record.reconcile as NonNullable<typeof record.reconcile>
  if (replay === null || audit === null) return { refused: 'not_restored: reconcile' }
  const after = replay.throughKey ?? watermarkStart(replay.watermarkMs)
  const late = await listDeletionLog(deps.bucket, { after, limit: 1 })
  if (late.length > 0) return { refused: `deletion_after_replay: ${late[0].key}` }
  if (deps.live === 'unreadable') {
    if (audit.gap === null || confirm?.review === undefined) return { refused: 'live_not_lost: this restore read the live database, so check against it' }
    if (copied > audit.throughId) return { refused: `audit_copied_after_reconcile: line ${copied}, the restore saw up to ${audit.throughId}` }
    return { ok: true }
  }
  // The live audit log's last line must be one the re-append saw: the snapshot's last, or (read from the daily copy) the last copied.
  const seen = record.snapshot !== null && 'auditMaxId' in record.snapshot ? record.snapshot.auditMaxId : audit.throughId
  const liveMax = (await first<{ max: number }>(deps.live, stmt('SELECT COALESCE(MAX(id), 0) AS max FROM audit_log')))?.max ?? 0
  if (liveMax > seen) return { refused: `audit_after_snapshot: live line ${liveMax}, the restore saw up to ${seen}` }
  return { ok: true }
}
