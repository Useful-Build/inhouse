// Stage 1 M5 (N71): Proactive mode after a restore. Part of the reconcile's step 4, beside the outbox hold (M2-R,
// server/outbox/restore-hold.ts), on the restored database: the backup's switch may say on, and its epoch may be one
// the live brand's background rows still carry. One statement, safe to repeat: the switch off and the epoch raised, so
// no background row made before the restore can be claimed (the claim needs the switch on at the row's own epoch,
// N65) and nothing starts until an Admin turns it on again. No row is created (a missing row is off, N54), and the
// confirm doesn't turn it back on. Like the hold, it acts only while this restore has no `restore.confirmed` line.
import { first, runBatch, stmt } from '../../../server/db/sql.ts'

export interface ProactiveHoldInput { restoreId: string; nowMs: number; actorId: string }

/** What the gate says after the step: `absent` (no row: off), or the row's switch and epoch. */
export type ProactiveHoldResult = { gate: 'absent' } | { gate: 'off' | 'on'; epoch: number }

const UNCONFIRMED = "NOT EXISTS (SELECT 1 FROM audit_log WHERE action = 'restore.confirmed' AND json_extract(args_json, '$.restoreId') = ?)"

/** The step's statement: the switch off and the epoch raised on the gate's one row, before this restore's confirm. */
export const proactiveHoldStmt = (input: ProactiveHoldInput) => stmt(
  `UPDATE proactive_gate SET enabled = 0, epoch = epoch + 1, rev = rev + 1, updated_by = ?, updated_at_ms = ?, stamp = NULL
   WHERE id = 1 AND ${UNCONFIRMED}`,
  input.actorId, input.nowMs, input.restoreId,
)

/**
 * Runs the step, then reads the gate back. Throws when the row still says on before this restore's confirm. After the
 * confirm the statement changes nothing (an Admin may have turned it on again), and the gate is read as it is.
 */
export async function holdProactive(db: D1Database, input: ProactiveHoldInput): Promise<ProactiveHoldResult> {
  await runBatch(db, [proactiveHoldStmt(input)])
  const gate = await first<{ enabled: number; epoch: number }>(db, stmt('SELECT enabled, epoch FROM proactive_gate WHERE id = 1'))
  if (!gate) return { gate: 'absent' }
  if (gate.enabled === 0) return { gate: 'off', epoch: gate.epoch }
  const confirmed = await first<{ one: number }>(db, stmt(`SELECT 1 AS one WHERE NOT (${UNCONFIRMED})`, input.restoreId))
  if (!confirmed) throw new Error('restore: the proactive switch is still on')
  return { gate: 'on', epoch: gate.epoch }
}
