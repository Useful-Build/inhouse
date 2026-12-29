// A question asked again in place of an earlier one (an edited question, Regenerate, Try again) takes back the cards the
// earlier one still has waiting, before the new one starts: its new card would wait beside the old, and both could be
// approved. A card is one decision, so it goes whole: every step of a fix, every item of a shared list. One a person has
// approved, or that is going out, keeps its course. Nobody is told to go on (`report = 'none'`): the new question does that,
// and a turn about the old card would race it.
// A list's row names the turn that opened it, and so does the card its later items moved to when it was answered in part.
// So a card of moved items is judged by the calls that put them there (`tool_calls`), never by that turn: it goes when one of
// them is this question's, and stays when they are all another's.
import { writeStamp } from '../db/ids.ts'
import { all, runBatch, stmt } from '../db/sql.ts'
import { linesForStamped } from './sql.ts'
import type { OutboxActionRow } from './types.ts'

/** The call an item came from: a script's `n`th proposal is keyed `<the script's call>#n` (store.ts `proposalKey`). */
const ITS_CALL = "substr(i.tool_use_id, 1, instr(i.tool_use_id || '#', '#') - 1)"

/** A card nobody was told is withdrawn: in a task still on, `withdrawReplaced` took it back. */
export const takenBack = (row: Pick<OutboxActionRow, 'state' | 'report'>): boolean => row.state === 'withdrawn' && row.report === 'none'

/**
 * Withdraws what waits in this chat of what these turns asked for, for the person who asked: the cards the turns made and the
 * ones they asked about (`asked`: a list an earlier turn opened and one of these added to, a card asked for again),
 * wherever a list's items have moved since. Answers the cards it took back.
 */
export async function withdrawReplaced(
  db: D1Database, of: { chatId: string; memberId: string; turnIds: readonly string[]; asked: readonly string[] }, at: { nowMs: number; requestId: string },
): Promise<string[]> {
  const stamp = writeStamp(at.requestId)
  await runBatch(db, [
    stmt(
      `UPDATE outbox_actions SET state = 'withdrawn', rev = rev + 1, lapsed_reason = NULL, report = 'none', final_at_ms = ?, updated_at_ms = ?, stamp = ?
       WHERE state = 'waiting' AND chat_id = ? AND asked_by = ?
         AND (COALESCE(group_id, id) IN (SELECT value FROM json_each(?))
           OR (turn_id IN (SELECT value FROM json_each(?))
             AND NOT EXISTS (SELECT 1 FROM outbox_items i WHERE i.action_id = outbox_actions.id AND i.moved_from IS NOT NULL AND i.tool_use_id IS NOT NULL))
           OR EXISTS (SELECT 1 FROM outbox_items i WHERE i.action_id = outbox_actions.id
             AND ${ITS_CALL} IN (SELECT tool_use_id FROM tool_calls WHERE turn_id IN (SELECT value FROM json_each(?)))))
         AND NOT EXISTS (SELECT 1 FROM outbox_actions s WHERE s.group_id = outbox_actions.group_id AND s.state <> 'waiting')`,
      at.nowMs, at.nowMs, stamp, of.chatId, of.memberId, JSON.stringify(of.asked), JSON.stringify(of.turnIds), JSON.stringify(of.turnIds),
    ),
    linesForStamped('action.withdrawn', "json_object('actionId', a.id, 'by', 'member')", [], { atMs: at.nowMs, actorId: of.memberId, requestId: at.requestId }, stamp),
  ])
  return (await all<{ id: string }>(db, stmt('SELECT DISTINCT COALESCE(group_id, id) AS id FROM outbox_actions WHERE stamp = ?', stamp))).map(r => r.id)
}
