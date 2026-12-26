// How a fix closes by itself: when its task's agent has finished and nothing is left to change, or when a later check
// read the problem's area and no longer finds it. The words are counts and check times only (fix-result.ts).
import { KIND_KEYS, PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import type { CheckTool, ProblemKey } from '../../shared/contract/today-kinds.ts'
import type { FixVerdict } from '../../shared/contract/today.ts'
import { OWN_OPERATION } from '../../shared/packs/installed.ts'
import { all, first, runBatch, stmt } from '../db/sql.ts'
import type { Stmt } from '../db/sql.ts'
import type { DueTask, TaskContext, TaskResult } from '../do/brand-agent/scheduler.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import { fixCountedText } from '../prompt/fix.ts'
import type { OutboxActionRow } from '../outbox/types.ts'
import { FIXED_SHOWN_MS, busyOf, isFixTask, openFixes, stillStopped } from './fixes.ts'
import type { FixTasks } from './fixes.ts'
import { fixResult, fixSteps } from './fix-result.ts'

export const FIX_SETTLE_KIND = 'fix-settle'

/** How a turn of a fix's task ended: well or not, and when. */
export interface TurnEnd { finished: boolean; endedAtMs: number }

/**
 * `storeFinal`'s hook (core.ts `addFinalHook`): every turn that ends in a fix's task may be its last. The task's own first
 * turn says it's a fix, so an ordinary task costs nothing here. `schedule`, not `ensure`: a turn ending while the last
 * one's settle still runs gets its own. `endedAtMs`: the settle may run after the fix was started again.
 */
export function fixTurnFinal(sql: SqlStorage, scheduler: TaskContext['scheduler'], t: { chat_id: string; outcome?: string | null }, nowMs: number): void {
  if (sql.exec("SELECT 1 FROM turns WHERE chat_id = ? AND source = 'fix' LIMIT 1", t.chat_id).toArray().length === 0) return
  scheduler.schedule({ id: `${FIX_SETTLE_KIND}:${t.chat_id}`, kind: FIX_SETTLE_KIND, dueAtMs: nowMs, payload: { finished: t.outcome === 'done', endedAtMs: nowMs } satisfies TurnEnd })
}

/**
 * When the fix `f` was first finished, for Results: kept once written. Held orders still wait on the shelf and a purchase
 * order's stock is on its way, so neither is finished, though every change went through.
 */
const FIXED_AT = `COALESCE(f.fixed_at_ms, CASE WHEN ? AND NOT EXISTS (SELECT 1 FROM outbox_actions a
  WHERE a.chat_id = f.chat_id AND a.operation = '${OWN_OPERATION}' AND a.state = 'sent') THEN ? END)`
const allDone = (r: ReturnType<typeof fixResult>) => (r?.verdict === 'done' && r.held === 0 ? 1 : 0)

/**
 * Of the fixes that closed since `sinceMs`, those that may be called fixed now, as `closedKey`: finished (`FIXED_AT`), and
 * with no order their task has put on hold since.
 */
export async function finishedFixes(db: D1Database, sinceMs: number, nowMs: number): Promise<Set<string>> {
  const rows = await all<{ kind: string; chat_id: string; closed_at_ms: number }>(db, stmt(
    "SELECT kind, chat_id, closed_at_ms FROM today_fixes WHERE closed_at_ms > ? AND outcome = 'done' AND fixed_at_ms IS NOT NULL", sinceMs))
  const steps = await fixSteps(db, rows.map(r => r.chat_id), nowMs)
  return new Set(rows.filter(r => (fixResult(steps.get(r.chat_id) ?? [])?.held ?? 0) === 0).map(r => closedKey(r.kind, r.closed_at_ms)))
}
export const closedKey = (kind: string, closedAtMs: number): string => `${kind}:${closedAtMs}`

interface TaskFix { id: string; started_at_ms: number; closed_at_ms: number | null; line: string | null }

/**
 * A fix whose task's agent just finished: it closes once nothing is left to change. One that did only part stays open and
 * stopped, its line worked out at each read. One that has proposed nothing stays open too, so a change its task proposes
 * later is still the fix's. How that start ended is written once, at the agent's first end since it, an answer
 * (`answered_at_ms`) or not (`stopped_at_ms`), and only starting again clears it: what the person asks in the task later
 * never changes what the card says or takes its button away, whether that turn answers, fails or asks something nobody
 * answers. A turn that ended before the fix was started again says nothing of the new start. One that closed by its result and then changed more in the same task has its line moved on, so it never keeps saying done.
 * Returns whether anything changed.
 */
export async function settleFix(db: D1Database, chatId: string, { finished, endedAtMs }: TurnEnd, tasks: FixTasks, nowMs: number): Promise<boolean> {
  const f = await first<TaskFix>(db, stmt('SELECT id, started_at_ms, closed_at_ms, line FROM today_fixes WHERE chat_id = ? AND (closed_at_ms IS NULL OR line IS NOT NULL)', chatId))
  if (f === null || (f.closed_at_ms === null && f.started_at_ms > endedAtMs)) return false
  const result = fixResult((await fixSteps(db, [chatId], nowMs)).get(chatId) ?? [])
  const stopped = stillStopped(f, nowMs)
  if (result === null) {
    if (f.closed_at_ms !== null || (await tasks.busyChats([chatId])).length > 0) return false
    const [r] = await runBatch(db, [stmt(`UPDATE today_fixes AS f SET ${finished ? 'answered_at_ms' : 'stopped_at_ms'} = ? WHERE f.answered_at_ms IS NULL AND f.stopped_at_ms IS NULL AND ${stopped.sql}`, endedAtMs, ...stopped.params)])
    return r!.meta.changes > 0
  }
  if (f.closed_at_ms !== null) {
    // What a check added after the counts stays while the counts do.
    if (f.line!.startsWith(result.line)) return false
    const [r] = await runBatch(db, [stmt(`UPDATE today_fixes AS f SET outcome = ?, line = ?, fixed_at_ms = ${FIXED_AT} WHERE f.id = ? AND f.line = ?`, result.verdict, result.line, allDone(result), nowMs, f.id, f.line)])
    return r!.meta.changes > 0
  }
  if (!finished || (result.verdict !== 'done' && result.verdict !== 'cleared') || (await tasks.busyChats([chatId])).length > 0) return false
  const [r] = await runBatch(db, [stmt(`UPDATE today_fixes AS f SET closed_at_ms = ?, outcome = ?, line = ?, fixed_at_ms = ${FIXED_AT} WHERE ${stopped.sql}`, nowMs, result.verdict, result.line, allDone(result), nowMs, ...stopped.params)])
  return r!.meta.changes > 0
}

export async function fixSettle(task: DueTask, ctx: Pick<TaskContext, 'env' | 'nowMs'> & { agent: Pick<TaskContext['agent'], 'changed'> }): Promise<TaskResult> {
  if (await settleFix(ctx.env.DB, task.id.slice(FIX_SETTLE_KIND.length + 1), task.payload as TurnEnd, brandAgent(ctx.env), ctx.nowMs)) ctx.agent.changed(['problems'], null)
  return { done: true }
}

/**
 * What the resume note of a fix's action adds once nothing else of the fix waits or is on its way: the counts, and to
 * read the records again. Empty in an ordinary task, and while nothing in the fix can have changed a record.
 */
export async function fixResumeNote(db: D1Database, row: Pick<OutboxActionRow, 'chat_id' | 'state'>, nowMs: number): Promise<string> {
  if (!await isFixTask(db, row.chat_id)) return ''
  const result = fixResult((await fixSteps(db, [row.chat_id], nowMs)).get(row.chat_id) ?? [])
  if (result === null || result.verdict === 'unfinished' || (result.verdict === 'nothing' && row.state !== 'sent')) return ''
  return ` ${fixCountedText(result.line)}`
}

/** The kinds a run read in full and didn't find: every tool of the kind read, no unit of it unread, and not among its finds. */
export const clearKinds = (p: { read: ReadonlySet<CheckTool>; unread: ReadonlySet<string | null>; found: ReadonlySet<string> }): ProblemKey[] =>
  KIND_KEYS.filter(k => !p.found.has(k) && PROBLEM_KINDS[k].tools.every(t => p.read.has(t)) && !PROBLEM_KINDS[k].reads.some(u => p.unread.has(u)))

/**
 * What a check says about the fixes of the kinds it read and didn't find, for its end's own batch. A stopped fix that was
 * started, and changed things, only before the run began closes: `done` when its counts say so, else `cleared` (its task may
 * have proposed nothing). The kind's newest closed fix is confirmed, once, where the kind's rule makes clear mean fixed
 * and no check in between still found it. `clock`: the check's time in the brand's zone.
 */
export async function checkedFixes(db: D1Database, p: { clear: readonly ProblemKey[]; claimedAtMs: number; clock: string; nowMs: number; tasks: FixTasks | undefined }): Promise<Stmt[]> {
  const confirmed = ` Confirmed at the ${p.clock} check.`
  const before = (await openFixes(db, p.nowMs)).filter(f => (p.clear as readonly string[]).includes(f.kind) && f.started_at_ms < p.claimedAtMs)
  const busy = await busyOf(before, p.tasks)
  const steps = await fixSteps(db, before.map(f => f.chat_id), p.nowMs)
  const closes = before.filter(f => !busy.includes(f.chat_id)).map(f => {
    const result = fixResult(steps.get(f.chat_id) ?? [])
    const done = result?.verdict === 'done'
    const line = `${result?.line ?? 'Nothing was changed.'}${done && result.held === 0 && PROBLEM_KINDS[f.kind as ProblemKey].clearMeansFixed ? confirmed : ` The ${p.clock} check didn’t find it any more.`}`
    const stopped = stillStopped(f, p.nowMs)
    return stmt(
      `UPDATE today_fixes AS f SET closed_at_ms = ?, outcome = ?, line = ?, fixed_at_ms = ${FIXED_AT} WHERE ${stopped.sql}
         AND NOT EXISTS (SELECT 1 FROM outbox_actions a WHERE a.chat_id = f.chat_id AND a.updated_at_ms >= ?)`,
      p.nowMs, (done ? 'done' : 'cleared') satisfies FixVerdict, line, allDone(result), p.nowMs, ...stopped.params, p.claimedAtMs)
  })
  const confirms = p.clear.filter(k => PROBLEM_KINDS[k].clearMeansFixed)
  if (confirms.length === 0) return closes
  return [stmt(
    `UPDATE today_fixes AS f SET line = f.line || ? WHERE f.kind IN (SELECT value FROM json_each(?)) AND f.outcome IN ('done', 'cleared')
       AND f.closed_at_ms < ? AND f.closed_at_ms > ? AND f.line NOT LIKE '% check%' AND f.line NOT LIKE '%on hold, not shipped.%' AND f.line NOT LIKE '%What’s left won’t ship%'
       AND NOT EXISTS (SELECT 1 FROM today_fixes o WHERE o.kind = f.kind AND (o.closed_at_ms IS NULL OR o.closed_at_ms > f.closed_at_ms))
       AND NOT EXISTS (SELECT 1 FROM today_items i WHERE i.key = f.kind AND i.found_claimed_at_ms > f.closed_at_ms)`,
    confirmed, JSON.stringify(confirms), p.claimedAtMs, p.nowMs - FIXED_SHOWN_MS), ...closes]
}
