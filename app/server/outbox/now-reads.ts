// A connected tool that became a read runs without asking (an Admin's Always allow on a tool that only reads), so an
// approval for it is over: the hub takes no change through a read, and a card approved after that could only fail. Every
// waiting card for that tool is withdrawn in the same D1 batch as the tool's new level (db/tool-connections.ts), whoever
// asked and wherever the card shows. A card is one decision, so a whole fix with such a step goes whole. One a person has
// approved, or that is going out, keeps its course: if the hub then refuses it, the row says why (dispatch.ts).
// The row keeps `permission_removed`: no card of a connected tool is ever withdrawn for it otherwise (no grant backs one, and
// a switch's own row is told apart by its verdict), so the words can be this case's own (words.ts `nowReads`), and every
// version of the server reads it. Activity's line says the rules changed.
import { SYSTEM_MEMBER_ID, writeStamp } from '../db/ids.ts'
import { stmt } from '../db/sql.ts'
import type { Stmt } from '../db/sql.ts'
import { MEMBERS_APPROVE_OPERATION } from '../permissions/members-approve.ts'
import type { Exists } from '../permissions/grants.ts'
import { linesForStamped } from './sql.ts'

/** `a`, an action, is a call to one of this connection's tools that the brand's copy holds as a read in use. One parameter, the account. */
const FOR_A_READ = (a: string): string => `(${a}.operation = '${MEMBERS_APPROVE_OPERATION}' AND ${a}.account_id = ?
  AND EXISTS (SELECT 1 FROM tool_connection_tools t WHERE t.account_id = ${a}.account_id AND t.name = json_extract(${a}.scope_json, '$.tool') AND t.mode = 'read' AND t.hidden IS NULL))`

/** The tools waiting cards ask for, as `<account>|<tool>`: a sync that finds one of them a read has cards to withdraw. */
export const WAITING_TOOLS = stmt(
  `SELECT DISTINCT account_id || '|' || json_extract(scope_json, '$.tool') AS tool FROM outbox_actions WHERE state = 'waiting' AND operation = '${MEMBERS_APPROVE_OPERATION}'`)

/** The withdrawal, after the tools' own writes in the batch and only where `when` holds. The last statement answers the cards it took. */
export function withdrawNowReads(accountId: string, at: { nowMs: number; requestId: string }, when: Exists): Stmt[] {
  const stamp = writeStamp(at.requestId)
  return [
    stmt(
      `UPDATE outbox_actions SET state = 'withdrawn', rev = rev + 1, final_at_ms = ?, updated_at_ms = ?, stamp = ?,
         lapsed_reason = CASE WHEN ${FOR_A_READ('outbox_actions')} THEN 'permission_removed' ELSE 'policy_changed' END
       WHERE state = 'waiting'
         AND COALESCE(group_id, id) IN (SELECT COALESCE(w.group_id, w.id) FROM outbox_actions w WHERE w.state = 'waiting' AND ${FOR_A_READ('w')})
         AND NOT EXISTS (SELECT 1 FROM outbox_actions s WHERE s.group_id = outbox_actions.group_id AND s.state <> 'waiting')
         AND EXISTS (${when.sql})`,
      at.nowMs, at.nowMs, stamp, accountId, accountId, ...when.params,
    ),
    linesForStamped('action.lapsed', "json_object('actionId', a.id, 'reason', 'policy_changed', 'released', json('false'))", [], { atMs: at.nowMs, actorId: SYSTEM_MEMBER_ID, requestId: at.requestId }, stamp),
    stmt('SELECT DISTINCT COALESCE(group_id, id) AS id FROM outbox_actions WHERE stamp = ? ORDER BY 1', stamp),
  ]
}
