// A bell notice for something that waited on a person (a question, an approval) turns read for everyone it reached once
// that thing no longer waits, wherever it was dealt with (its chat, Approvals, an expiry). It stays in the bell as what
// happened, like every other notice: notices are never taken back, only read. The rule per kind: docs/features/shell-and-states.md (Notifications).
import { runBatch, stmt } from '../db/sql.ts'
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
 * An action's bell notices that said it waited, read by each member they reached once it no longer waits that way:
 * "Approval waiting" (`approval-waiting:<id>`, notify-slack/alerts-notices.ts) and "Approval sent back"
 * (`lapsed:<id>:<rev>`, outbox) once it isn't `waiting`; "A send needs a check" (`needs_check:<id>:<attempt>`) once it
 * isn't `needs_check`. Their rows are the server's own sends (notify_sends: the notice's id and the member it reached).
 * True when it marked any, so the open bells read their list again.
 */
export async function settleActionNotices(db: D1Database, action: { id: string; state: string }, atMs: number): Promise<boolean> {
  const exact: string[] = []
  const ranges: [string, string][] = []
  if (action.state !== 'waiting') { exact.push(`approval-waiting:${action.id}`); ranges.push(prefixRange(`lapsed:${action.id}:`)) }
  if (action.state !== 'needs_check') ranges.push(prefixRange(`needs_check:${action.id}:`))
  const keys = [...exact.map(() => 's.system_key = ?'), ...ranges.map(() => '(s.system_key >= ? AND s.system_key < ?)')].join(' OR ')
  const [r] = await runBatch(db, [stmt(
    `INSERT OR IGNORE INTO notice_reads (member_id, notice_id, at_ms)
     SELECT m.id, n.id, ? FROM notify_sends s JOIN notices n ON n.id = s.id JOIN members m ON m.id = s.target
     WHERE s.source = 'approvals' AND s.kind = 'bell' AND (${keys})`,
    atMs, ...exact, ...ranges.flat(),
  )])
  return (r?.meta.changes ?? 0) > 0
}
