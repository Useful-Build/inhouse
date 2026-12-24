// Who may read a routine run's chat, in one place: route 175 reads only such a chat, and routes 52 and 86 show a run's
// chat id and its summary, and an approval card its run, only to such a viewer. Imports nothing but the member ids, so
// the outbox's cards and the routine routes share it without pulling in each other.
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'

/**
 * Whether slot `s`'s creator holds a personal connection (or one the copy isn't told the owner of yet, read as theirs).
 * A routine may act with its creator's personal connections (acting.ts), so such a run's report can quote their own mail
 * or files: only the creator reads it. Removed rows count too, since an older report may quote them. A system routine
 * never acts with a personal connection (acting.ts), so its runs are always the team's. SQL over a slot aliased `s`.
 */
export const CREATOR_PERSONAL = `(s.creator_id <> '${SYSTEM_MEMBER_ID}' AND EXISTS (SELECT 1 FROM tool_connections t WHERE t.owner = s.creator_id OR t.owner_known = 0))`

/**
 * The chats of the runs a member may read, as `mayReadRunChat` decides, for a read across many: a subquery of chat ids
 * with one `?`, the member's id. NULL (no one) reads only the runs of creators who hold no personal connection.
 */
export const READABLE_RUN_CHATS = `(SELECT s.chat_id FROM routine_slots s WHERE s.turn_id IS NOT NULL AND (s.creator_id = ? OR NOT ${CREATOR_PERSONAL}))`

/** A run as the check reads it: whether it started, its creator, and `CREATOR_PERSONAL` for it. */
export interface RunAccess { turn_id: string | null; creator_id: string; creator_personal: 0 | 1 }

/**
 * Whether `viewerId` may read the run's chat (route 175's `runOfChat`, in code): a run that started, of a creator who
 * holds no personal connection, or the creator's own. Admins are no exception.
 */
export const mayReadRunChat = (s: RunAccess, viewerId: string): boolean =>
  s.turn_id !== null && (s.creator_id === viewerId || s.creator_personal === 0)

/** A run found by its chat: its routine, that routine's name now, when it started (else was due), and what `mayReadRunChat` reads. */
export type RunOfChat = RunAccess & { chat_id: string; routine_id: string; routine_name: string; run_at_ms: number }

/**
 * The chats of every run of the routine whose run's chat this is, this one among them: each run has a chat of its own, so
 * what one of them asked for is found across them. SQL with two parameters, `chatId` twice; any other chat is only itself.
 */
export const ROUTINE_CHATS = 'SELECT ? UNION SELECT every.chat_id FROM routine_slots own JOIN routine_slots every ON every.routine_id = own.routine_id WHERE own.chat_id = ?'

/**
 * The runs whose chats are `chatIds`, with their routine's name and what `mayReadRunChat` reads: an approval card names
 * the run it came from (a routine's card sits in its run's chat). A chat no run owns has no row.
 */
export async function runsOfChats(db: D1Database, chatIds: readonly string[]): Promise<Map<string, RunOfChat>> {
  if (chatIds.length === 0) return new Map()
  const rows = (await db.prepare(
    `SELECT s.chat_id, s.routine_id, r.name AS routine_name, COALESCE(s.started_at_ms, s.due_at_ms) AS run_at_ms, s.turn_id, s.creator_id,
        ${CREATOR_PERSONAL} AS creator_personal
      FROM routine_slots s JOIN routines r ON r.id = s.routine_id WHERE s.chat_id IN (SELECT value FROM json_each(?))`,
  ).bind(JSON.stringify([...new Set(chatIds)])).all<RunOfChat>()).results
  return new Map(rows.map(r => [r.chat_id, r]))
}
