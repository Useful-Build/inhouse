// Proactive mode turned off withdraws background actions (Stage 1 M5-S, N54). Ways it can fail, written down first:
//  1. an unclaimed background row (`waiting` or `approved`, `proactive_epoch` set) stays answerable or claimable after
//     the off, so a card answer after an off sends;
//  2. the off touches a chat's, a job's or a team routine's row (no `proactive_epoch`), or a row already in flight
//     (`sending`) or final;
//  3. an approved row's use isn't released, or a line is missing or carries more than ids;
//  4. the withdrawal runs without the switch's own write, or the switch's write without it (they're one batch).
//
// The statements go in the off's own D1 batch (proactive/store.ts), after the gate's update, and act only where that
// update left its stamp: a stale off (another write won the row's `rev`) withdraws nothing. A `sending` row keeps its
// course (the final permit, E2, refuses it at a stale epoch). A withdrawn row never comes back: the run asks again.
import { stmt } from '../db/sql.ts'
import type { Stmt } from '../db/sql.ts'
import { linesForStamped, UNRELEASED_USE } from './sql.ts'

/** The gate row took this batch's stamp: the condition every statement below hangs on. */
const GATE_STAMPED = 'EXISTS (SELECT 1 FROM proactive_gate WHERE id = 1 AND stamp = ? AND enabled = 0)'

/**
 * The withdrawal's statements: mark every unclaimed background row with the stamp, one `action.lapsed` line each (reason
 * `proactive_off`, whether its use was released), release the uses of the approved ones (at the revision they were
 * approved at, before the state's own `rev` moves), then withdraw them, clearing the approval as every lapse does
 * (claim.ts, gate.ts, sweep.ts), so a withdrawn card names no approval, send time or permission.
 */
export function withdrawBackgroundStmts(stamp: string, at: { nowMs: number; actorId: string; requestId: string }): Stmt[] {
  const who = { atMs: at.nowMs, actorId: at.actorId, requestId: at.requestId }
  return [
    stmt(
      `UPDATE outbox_actions SET stamp = ?
       WHERE proactive_epoch IS NOT NULL AND state IN ('waiting', 'approved') AND ${GATE_STAMPED}`,
      stamp, stamp,
    ),
    linesForStamped(
      'action.lapsed',
      `json_object('actionId', a.id, 'reason', 'proactive_off', 'released', json(CASE WHEN ${UNRELEASED_USE} THEN 'true' ELSE 'false' END))`,
      [], who, stamp,
    ),
    stmt(
      `UPDATE permission_uses SET released_at_ms = ?, release_reason = 'lapsed'
       WHERE released_at_ms IS NULL AND id IN (SELECT id || '#' || rev FROM outbox_actions WHERE stamp = ? AND state = 'approved')`,
      at.nowMs, stamp,
    ),
    stmt(
      `UPDATE outbox_actions SET state = 'withdrawn', rev = rev + 1, approved_by = NULL, approved_rev = NULL, approved_at_ms = NULL,
         approved_epoch = NULL, send_at_ms = NULL, grant_id = NULL, lapsed_reason = 'proactive_off', final_at_ms = ?, updated_at_ms = ?
       WHERE stamp = ? AND state IN ('waiting', 'approved')`,
      at.nowMs, at.nowMs, stamp,
    ),
  ]
}
