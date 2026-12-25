// A removed connection withdraws its actions: every `waiting` or `approved` action on its account moves to `withdrawn`
// (`lapsed_reason = 'account_changed'`, the words a card already has for a connection that changed under it), in the
// same D1 batch as the copy's tombstone, so a card for a tool that's gone can't be approved and an approval in its hold
// can't be claimed. The hub would refuse the send anyway (the tombstone moved its generation); this ends the card when
// the tool goes, not when someone answers it. An approved row's use goes back. A `sending` row is already in flight and
// keeps its course (the hub stops it at its next check); a final one is left as it is. A whole fix with one such step goes
// with it, the steps on other connections too: a step that can't run ends the fix, and one yes never covers part of it.
import { writeStamp } from '../db/ids.ts'
import { stmt } from '../db/sql.ts'
import type { Exists } from '../permissions/grants.ts'
import type { Stmt } from '../db/sql.ts'
import { linesForStamped } from './sql.ts'

/** The statements for the remove's batch and their stamp, acting only where `when` holds (the tombstone landed), or always when null. */
export function withdrawForRemovedConnection(accountId: string, at: { nowMs: number; requestId: string; actorId: string }, when: Exists | null): { stmts: Stmt[]; stamp: string } {
  const stamp = writeStamp(at.requestId)
  const guard = when === null ? '' : ` AND EXISTS (${when.sql})`
  return {
    stamp,
    stmts: [
      stmt(
        `UPDATE outbox_actions SET state = 'withdrawn', rev = rev + 1, lapsed_reason = 'account_changed', final_at_ms = ?, updated_at_ms = ?, stamp = ?
         WHERE state IN ('waiting', 'approved') AND (account_id = ? OR group_id IN (
           SELECT gs.group_id FROM outbox_actions gs WHERE gs.account_id = ? AND gs.group_id IS NOT NULL AND gs.state IN ('waiting', 'approved')))${guard}`,
        at.nowMs, at.nowMs, stamp, accountId, accountId, ...(when?.params ?? []),
      ),
      // Each line says whether a use went back, read before the release below (an approved row's use, at its approved revision).
      linesForStamped('action.lapsed', `json_object('actionId', a.id, 'reason', 'account_changed', 'released', json(CASE WHEN EXISTS (
          SELECT 1 FROM permission_uses u WHERE u.id = a.id || '#' || a.approved_rev AND u.released_at_ms IS NULL) THEN 'true' ELSE 'false' END))`,
        [], { atMs: at.nowMs, actorId: at.actorId, requestId: at.requestId }, stamp),
      stmt(
        `UPDATE permission_uses SET released_at_ms = ?, release_reason = 'lapsed'
         WHERE released_at_ms IS NULL AND id IN (SELECT a.id || '#' || a.approved_rev FROM outbox_actions a WHERE a.stamp = ? AND a.approved_rev IS NOT NULL)`,
        at.nowMs, stamp,
      ),
    ],
  }
}
