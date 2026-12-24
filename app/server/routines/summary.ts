// A team routine's run in fixed words, from what it did rather than from anything the model wrote: the notices it
// sent, the approvals it drafted, the questions it asked and the files it saved. Each is read by the run's chat (a
// slot's chat is its own, across every turn a question resumed), but the notices, which the send log keys by run: those
// of the run the slot started and the run it ended on. A run that resumed after two or more questions may undercount
// its notices; a quiet run asked none, so it is one run and its count is exact. A quiet run rings no bell.

/** What a run did, by its chat. */
export interface RunFacts {
  /** Notices `notification_send` posted (to the bell or Slack), one per notice whatever its targets. */
  notices: number
  /** Approval cards the run made (`outbox_actions` in its chat), whatever became of them. */
  approvals: number
  /** Questions it asked (`question_ask`). */
  questions: number
  /** Files it saved for people (its turns' saved outputs, one per path however often it rewrote one). */
  files: number
}

/** The run's facts, read in one statement: `runIds` are the run the slot started and the one it ended on. */
export async function runFacts(db: D1Database, chatId: string, runIds: readonly string[]): Promise<RunFacts> {
  const row = await db.prepare(
    `SELECT
        (SELECT COUNT(DISTINCT n.turn_id || '|' || n.notice_sha256) FROM notify_sends n
          WHERE n.source = 'agent' AND n.outcome = 'posted' AND n.run_id IN (SELECT value FROM json_each(?))) AS notices,
        (SELECT COUNT(*) FROM outbox_actions WHERE chat_id = ? AND origin = 'routine') AS approvals,
        (SELECT COUNT(*) FROM questions WHERE chat_id = ?) AS questions,
        (SELECT COUNT(*) FROM chat_files WHERE chat_id = ? AND kind = 'output' AND state = 'saved' AND replaced_at_ms IS NULL) AS files`,
  ).bind(JSON.stringify([...new Set(runIds)]), chatId, chatId, chatId).first<RunFacts>()
  if (!row) throw new Error('routine summary: the facts read answered no row')
  return row
}

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The run's line: "Sent 1 notice, drafted 2 approvals and saved 1 file", or "Nothing to report". */
export function summaryOf(f: RunFacts): string {
  const parts = [
    f.notices > 0 ? `sent ${counted(f.notices, 'notice', 'notices')}` : null,
    f.approvals > 0 ? `drafted ${counted(f.approvals, 'approval', 'approvals')}` : null,
    f.questions > 0 ? `asked ${counted(f.questions, 'question', 'questions')}` : null,
    f.files > 0 ? `saved ${counted(f.files, 'file', 'files')}` : null,
  ].filter((p): p is string => p !== null)
  if (parts.length === 0) return 'Nothing to report'
  const line = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)!}`
  return line.charAt(0).toUpperCase() + line.slice(1)
}

/** In place of `summaryOf` for a run that did nothing and had a read that failed: nobody may take it for an all-clear. */
export const COULD_NOT_READ = "Couldn't read everything it needed"

/** Quiet: nothing sent, drafted, asked or saved. */
export const isQuiet = (f: RunFacts): boolean => f.notices === 0 && f.approvals === 0 && f.questions === 0 && f.files === 0
