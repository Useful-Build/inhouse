// A bell notice for something that waited on a person (a question, an approval) turns read for everyone it reached once
// that thing no longer waits, wherever it was dealt with (its chat, Approvals, an expiry). It stays in the bell as what
// happened, like every other notice: notices are never taken back, only read. The rule per kind: docs/features/shell-and-states.md (Notifications).
import { all, runBatch, stmt } from '../db/sql.ts'
import type { Stmt } from '../db/sql.ts'

/**
 * A question's "A question is waiting" (`qw_<id>`, questions/store.ts), once the question isn't open: it no longer
 * waits, and it is read for the member it reached, or every admin for a question asked of the admins. For the question's
 * own batch, after the statement that settles it; while the question is still open (that statement changed nothing,
 * or a retry) they change nothing.
 */
export function questionNoticeSettled(questionId: string, atMs: number): Stmt[] {
  const id = `qw_${questionId}`
  const notOpen = "NOT EXISTS (SELECT 1 FROM questions WHERE id = ? AND state = 'open')"
  return [
    stmt(`UPDATE notices SET waiting = 0 WHERE id = ? AND waiting = 1 AND ${notOpen}`, id, questionId),
    stmt(
      `INSERT OR IGNORE INTO notice_reads (member_id, notice_id, at_ms)
       SELECT m.id, n.id, ? FROM notices n
         JOIN members m ON (n.audience = 'member' AND m.id = n.audience_member_id) OR (n.audience = 'admins' AND m.kind = 'person' AND m.role = 'admin')
       WHERE n.id = ? AND ${notOpen}`,
      atMs, id, questionId,
    ),
  ]
}

/** The keys from `prefix` up to, not including, the next key that doesn't start with it (`;` follows `:`), as a range the dedupe index reads. */
const prefixRange = (prefix: string): [string, string] => [prefix, prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)]

/**
 * An action's bell notices that said it waited, no longer waiting and read by each member they reached once it no longer
 * waits that way: "Approval waiting" (`approval-waiting:<id>`, notify-slack/alerts-notices.ts) and "Approval sent back"
 * (`lapsed:<id>:<rev>`, outbox) once it isn't `waiting`; "A change needs a check" (`needs_check:<id>:<attempt>`) once it
 * isn't `needs_check`. A batch stopped part way names the card its items moved to but is keyed to itself
 * (`stopped:<old id>:<attempt>`), so it settles with that new card. A card withdrawn after it was approved (its
 * connection or rules changed, a pause) sends its own "Approval sent back" at its current revision: that one is news, so
 * it stays unread. Their rows are the server's own sends (notify_sends: the notice's id and the member it reached). Each
 * key or range has its own statements, each with `source <> 'agent'` (and `+s.kind`, so the planner doesn't pick the day
 * index), so they read the partial dedupe index instead of every send. True when it changed any, so the open bells read
 * their list again.
 */
export async function settleActionNotices(db: D1Database, action: { id: string; state: string; rev: number }, atMs: number): Promise<boolean> {
  const sends = "FROM notify_sends s WHERE s.source <> 'agent' AND s.source = 'approvals' AND +s.kind = 'bell' AND "
  const settle = (where: string, ...binds: string[]): Stmt[] => [
    stmt(`UPDATE notices SET waiting = 0 WHERE waiting = 1 AND id IN (SELECT s.id ${sends}${where})`, ...binds),
    stmt(
      `INSERT OR IGNORE INTO notice_reads (member_id, notice_id, at_ms)
       SELECT m.id, n.id, ? FROM notify_sends s JOIN notices n ON n.id = s.id JOIN members m ON m.id = s.target
       WHERE s.source <> 'agent' AND s.source = 'approvals' AND +s.kind = 'bell' AND ${where}`,
      atMs, ...binds,
    ),
  ]
  const range = (prefix: string) => settle('s.system_key >= ? AND s.system_key < ?', ...prefixRange(prefix))
  const stmts: Stmt[] = []
  if (action.state !== 'waiting') {
    stmts.push(...settle('s.system_key = ?', `approval-waiting:${action.id}`))
    stmts.push(...(action.state === 'withdrawn'
      ? settle('s.system_key >= ? AND s.system_key < ? AND s.system_key <> ?', ...prefixRange(`lapsed:${action.id}:`), `lapsed:${action.id}:${action.rev}`)
      : range(`lapsed:${action.id}:`)))
    const from = await all<{ id: string }>(db, stmt('SELECT DISTINCT moved_from AS id FROM outbox_items WHERE action_id = ? AND moved_from IS NOT NULL', action.id))
    for (const old of from) stmts.push(...range(`stopped:${old.id}:`))
  }
  if (action.state !== 'needs_check') stmts.push(...range(`needs_check:${action.id}:`))
  const results = await runBatch(db, stmts)
  return results.some(r => (r?.meta.changes ?? 0) > 0)
}
