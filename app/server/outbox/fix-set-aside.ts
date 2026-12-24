// A set-aside on Today that closes a fix withdraws the cards still waiting in the fix's task (`lapsed_reason =
// 'set_aside'`), in the same D1 batch. The close frees the problem for a new fix, and a stock change says only how much
// to add, so an old card approved beside a new one would add it twice. An approved or a `sending` row was a person's yes
// and keeps its course, unless that approval lapses (`withdrawLapsed`): nothing of a fix that's over goes back to wait.
// The task's own requests are refused from then on (sql.ts `CHAT_TAKES_ACTIONS`). Nobody is told to go on (`report = 'none'`): the person ended the work.
import { writeStamp } from '../db/ids.ts'
import { stmt } from '../db/sql.ts'
import type { Stmt } from '../db/sql.ts'
import type { Exists } from '../permissions/grants.ts'
import { FIX_SET_ASIDE, linesForStamped } from './sql.ts'

/** The withdrawal and its audit lines, after the fix's own close in the batch. `chats`: the tasks of the fixes this set-aside closed, and none when it closed none. */
export function withdrawForSetAside(chats: Exists, at: { nowMs: number; requestId: string; actorId: string }): [withdraw: Stmt, lines: Stmt] {
  const stamp = writeStamp(at.requestId)
  return [
    stmt(
      `UPDATE outbox_actions SET state = 'withdrawn', rev = rev + 1, lapsed_reason = 'set_aside', report = 'none', final_at_ms = ?, updated_at_ms = ?, stamp = ?
       WHERE state = 'waiting' AND chat_id IN (${chats.sql})`,
      at.nowMs, at.nowMs, stamp, ...chats.params,
    ),
    linesForStamped('action.withdrawn', "json_object('actionId', a.id, 'by', 'member')", [], { atMs: at.nowMs, actorId: at.actorId, requestId: at.requestId }, stamp),
  ]
}

/**
 * Last in the batch of a lapse that stamped its rows `stamp`: the ones it sent back to wait in a set-aside fix's task are
 * withdrawn instead, so they never wait where anyone can see or answer them.
 */
export const withdrawLapsed = (stamp: string, nowMs: number): Stmt => stmt(
  `UPDATE outbox_actions SET state = 'withdrawn', lapsed_reason = 'set_aside', report = 'none', final_at_ms = ?
   WHERE stamp = ? AND state = 'waiting' AND ${FIX_SET_ASIDE('outbox_actions.chat_id')}`, nowMs, stamp)
