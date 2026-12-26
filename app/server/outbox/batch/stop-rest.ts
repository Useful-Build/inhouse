// "Stop the rest": a person stops a batch that is going out. The items still pending are withdrawn, the ones that went out
// stay as they are, and one on its way keeps its result: the item's claim and this stop each move the item from `pending`
// in one conditional update, so an item goes one way or the other, never both. Who may, and that something is left to stop,
// sit in the stop's own update (send.ts `stopBatch`), never only in the read before it.
import type { AuditHook } from '../../db/audit.ts'
import { first, stmt } from '../../db/sql.ts'
import { mayStopRest } from '../card.ts'
import { refusal } from '../exists.ts'
import { cardIdOf } from '../group/sql.ts'
import { cardOfRow } from '../group/read.ts'
import type { OutboxNotice, OutboxNotifier } from '../notify.ts'
import { actionLine } from '../sql.ts'
import { mayView } from '../store.ts'
import type { OutboxActionRow, OutboxActor, OutboxChange } from '../types.ts'
import { restStoppedText } from '../words.ts'
import { endBatch, stopBatch } from './send.ts'

export interface StopRestDeps { db: D1Database; requestId: string; nowMs: number; notify: OutboxNotifier; hook?: AuditHook }

/** `actionId` is the batch's own row: its card's, or a whole fix's step by the step's own id and revision. The answer is its card. */
export async function stopRest(d: StopRestDeps, actor: OutboxActor, actionId: string, input: { ifRev: number }): Promise<OutboxChange> {
  const { db, nowMs } = d
  const read = () => first<OutboxActionRow>(db, stmt('SELECT * FROM outbox_actions WHERE id = ?', actionId))
  const before = await read()
  if (!before || !mayView(before, actor)) return refusal('not_found')
  if (!mayStopRest(before, actor.memberId)) return refusal('forbidden', 'not_owner')
  if (before.kind !== 'batch') return refusal('invalid')
  if (before.state !== 'sending' || before.rev !== input.ifRev) return refusal('conflict')
  const hook = d.hook ?? (s => s)
  const byAsker = before.asked_by === actor.memberId
  // Only the other person: whoever pressed knows. A permission's approval is no person's, so nobody is told.
  const other = byAsker ? before.approved_by : before.asked_by
  const stopped = await stopBatch(d, before, 'withdraw', 'stopped', nowMs, {
    onlyIf: {
      sql: `rev = ? AND ? IN (asked_by, approved_by)
        AND EXISTS (SELECT 1 FROM members m WHERE m.id = ? AND m.kind = 'person' AND m.status = 'active')
        AND EXISTS (SELECT 1 FROM outbox_items i WHERE i.action_id = outbox_actions.id AND i.state = 'pending')`,
      params: [input.ifRev, actor.memberId, actor.memberId],
    },
    line: onlyIf => hook(actionLine({ atMs: nowMs, actorId: actor.memberId, requestId: d.requestId, args: { action: 'action.lapsed', actionId, reason: 'stopped', released: false } }, onlyIf)),
    notices: c => (other === null || other === actor.memberId || !other.startsWith('m_') ? [] : [{
      kind: 'approval_failed', to: other, actionId: cardIdOf(before), key: `stopped_rest:${actionId}`, body: restStoppedText({ byAsker, ...c }),
    } satisfies OutboxNotice]),
  })
  if (!stopped) return refusal('conflict')
  const after = await read()
  if (!after) throw new Error(`outbox: batch ${actionId} was stopped and is gone`)
  // It ends here when nothing is on its way; else the pass sending that item ends it.
  const ended = await endBatch(d, after, nowMs)
  if (!ended) throw new Error(`outbox: batch ${actionId} was stopped and is gone`)
  return { action: await cardOfRow(db, ended) }
}
