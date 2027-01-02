// A team routine's run in fixed words, from what it did rather than from anything the model wrote: the notices it
// sent, the approvals it drafted, the changes it made with nobody asked, the questions it asked and the files it saved. Each is read by the run's chat (a
// slot's chat is its own, across every turn a question resumed), but the notices, which the send log keys by run: those
// of the run the slot started and the run it ended on. A run that resumed after two or more questions may undercount
// its notices; a quiet run asked none, so it is one run and its count is exact. A quiet run rings no bell.
import { IS_RESULT } from '../files-io/store.ts'
import { toolErrorOf, wentUnasked } from '../outbox/card.ts'
import type { OutboxActionRow } from '../outbox/types.ts'

/** What a run did, by its chat. */
export interface RunFacts {
  /** Notices `notification_send` posted (to the bell or Slack), one per notice whatever its targets. */
  notices: number
  /** Approval cards the run made (`outbox_actions` in its chat), whatever became of them. */
  approvals: number
  /** Cards an earlier run of the routine left waiting that this run asked for again, and that still wait. */
  waiting: number
  /** Changes that went ahead with no card (an Always allow, an On tool): done, or on their way out. */
  changes: number
  /** Changes with no card that failed, were held back or need a check. */
  unfinished: number
  /** Questions it asked (`question_ask`). */
  questions: number
  /** Files it saved for people (its turns' saved outputs, one per path however often it rewrote one), less an answer's drafts and the charts kept from its report. */
  files: number
}

/**
 * The run's facts, in two reads: `runIds` are the run the slot started and the one it ended on, `askedActions` the actions
 * its turns were answered with (`TurnEndPayload`): the same change asked for again is the earlier run's card, in that run's chat.
 * `chartIds` are the files its report's charts are kept as: the server's copies, never something the run did.
 */
export async function runFacts(db: D1Database, chatId: string, runIds: readonly string[], askedActions: readonly string[], chartIds: readonly string[], nowMs: number): Promise<RunFacts> {
  const [row, actions] = await Promise.all([db.prepare(
    `SELECT
        (SELECT COUNT(DISTINCT n.turn_id || '|' || n.notice_sha256) FROM notify_sends n
          WHERE n.source = 'agent' AND n.outcome = 'posted' AND n.run_id IN (SELECT value FROM json_each(?))) AS notices,
        (SELECT COUNT(*) FROM questions WHERE chat_id = ?) AS questions,
        (SELECT COUNT(*) FROM chat_files WHERE chat_id = ? AND kind = 'output' AND state = 'saved' AND replaced_at_ms IS NULL AND ${IS_RESULT}
          AND id NOT IN (SELECT value FROM json_each(?))) AS files,
        (SELECT COUNT(*) FROM outbox_actions WHERE id IN (SELECT value FROM json_each(?)) AND chat_id <> ? AND origin = 'routine'
          AND state = 'waiting' AND expires_at_ms > ?) AS waiting`,
  ).bind(JSON.stringify([...new Set(runIds)]), chatId, chatId, JSON.stringify(chartIds), JSON.stringify(askedActions), chatId, nowMs)
    .first<Pick<RunFacts, 'notices' | 'questions' | 'files' | 'waiting'>>(),
  db.prepare("SELECT verdict, state, approved_by, operation, lapsed_reason, result_json FROM outbox_actions WHERE chat_id = ? AND origin = 'routine'").bind(chatId)
    .all<Pick<OutboxActionRow, 'verdict' | 'state' | 'approved_by' | 'operation' | 'lapsed_reason' | 'result_json'>>()])
  if (!row) throw new Error('routine summary: the facts read answered no row')
  const unasked = actions.results.filter(wentUnasked)
  const changes = unasked.filter(a => ['approved', 'sending', 'sent'].includes(a.state) && !toolErrorOf(a)).length
  return { ...row, approvals: actions.results.length - unasked.length, changes, unfinished: unasked.length - changes }
}

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The run's line: "Sent 1 notice, drafted 2 approvals and saved 1 file", or "Nothing to report". */
export function summaryOf(f: RunFacts): string {
  const parts = [
    f.notices > 0 ? `sent ${counted(f.notices, 'notice', 'notices')}` : null,
    f.approvals > 0 ? `drafted ${counted(f.approvals, 'approval', 'approvals')}` : null,
    f.waiting > 0 ? `found ${counted(f.waiting, 'approval', 'approvals')} still waiting` : null,
    f.changes > 0 ? `made ${counted(f.changes, 'change', 'changes')}` : null,
    f.unfinished > 0 ? `couldn't finish ${counted(f.unfinished, 'change', 'changes')}` : null,
    f.questions > 0 ? `asked ${counted(f.questions, 'question', 'questions')}` : null,
    f.files > 0 ? `saved ${counted(f.files, 'file', 'files')}` : null,
  ].filter((p): p is string => p !== null)
  if (parts.length === 0) return 'Nothing to report'
  const line = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)!}`
  return line.charAt(0).toUpperCase() + line.slice(1)
}

/** In place of `summaryOf` for a run that did nothing and had a read that failed: nobody may take it for an all-clear. */
export const COULD_NOT_READ = "Couldn't read everything it needed"

/** Quiet: nothing sent, drafted, still waiting, changed (or tried), asked or saved. */
export const isQuiet = (f: RunFacts): boolean => f.notices === 0 && f.approvals === 0 && f.waiting === 0 && f.changes === 0 && f.unfinished === 0 && f.questions === 0 && f.files === 0
