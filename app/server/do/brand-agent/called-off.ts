// Which of the agent's changes nobody waits on any more: the person stopped the task they were asked in, or cancelled its
// job. One rule, read by the job engine (which queued result turns go with a Stop) and by the asks (whether a result may
// start a turn).
//
// A task can run through more than one turn: an action's result and an answered question each carry on, in a turn of their
// own, what an earlier turn began. So a Stop on such a turn ends the whole task, and a turn is off when what it carries on is.
import { parkedTurnIdOf } from './core-shared.ts'
import type { Resume } from './core-shared.ts'

/**
 * A resume turn's key: one per action and try, so a retried submit answers the same turn. The first try is `act_<id>`;
 * a try cancelled before it started is followed by `act_<id>-<n>`.
 */
export const resumeKey = (actionId: string, n = 0): string => (n === 0 ? `act_${actionId}` : `act_${actionId}-${n}`)
/** The action and try a resume key names, or null. */
export function resumeKeyParts(key: string): { actionId: string; n: number } | null {
  const m = /^act_(ac_[A-Za-z0-9_-]{22})(?:-([1-9][0-9]?))?$/.exec(key)
  return m ? { actionId: m[1]!, n: m[2] === undefined ? 0 : Number(m[2]) } : null
}

/** What the rule reads of a turn. */
export interface TaskTurn {
  [k: string]: SqlStorageValue
  turn_id: string; client_key: string; source: string | null; person_stop: number; resume_json: string | null
  job_id: string | null; asked_job_id: string | null
}
/** The turn and the job an action's own row names: its asker even when no `ask` part of it was kept. */
export interface Made { turnId: string | null; jobId: string | null }

const turnsOf = (sql: SqlStorage, ids: readonly string[]): TaskTurn[] => ids.flatMap(id => sql.exec<TaskTurn>(
  'SELECT turn_id, client_key, source, person_stop, resume_json, job_id, asked_job_id FROM turns WHERE turn_id = ?', id).toArray())

/** Every turn that asked for the action, the newest first: a later turn may ask for a card that still waits. */
export function askersOf(sql: SqlStorage, actionId: string, made?: Made): TaskTurn[] {
  const ids = sql.exec<{ turn_id: string }>('SELECT turn_id FROM ask_parts WHERE action_id = ? ORDER BY at_ms DESC, rowid DESC', actionId).toArray().map(r => r.turn_id)
  if (made !== undefined && made.turnId !== null && !ids.includes(made.turnId)) ids.push(made.turnId)
  return turnsOf(sql, ids)
}

/** The turns whose task this one carries on: those that asked for the action it brings the result of, or the question's. */
function carriedOn(sql: SqlStorage, t: TaskTurn): TaskTurn[] {
  if (t.resume_json !== null) return turnsOf(sql, [parkedTurnIdOf((JSON.parse(t.resume_json) as Resume).questionId)])
  const key = t.source === 'action' ? resumeKeyParts(t.client_key) : null
  return key === null ? [] : askersOf(sql, key.actionId)
}

/** The turn and every turn before it in its task. */
export function taskOf(sql: SqlStorage, t: TaskTurn): TaskTurn[] {
  const task = new Map<string, TaskTurn>()
  const next = [t]
  for (let u = next.pop(); u !== undefined; u = next.pop()) {
    if (task.has(u.turn_id)) continue
    task.set(u.turn_id, u)
    next.push(...carriedOn(sql, u))
  }
  return [...task.values()]
}

const jobOff = (sql: SqlStorage, jobId: string | null): boolean =>
  jobId !== null && sql.exec("SELECT 1 FROM jobs WHERE job_id = ? AND outcome = 'cancelled'", jobId).toArray().length > 0

/** The person ended this turn's task: they stopped the turn, its job was cancelled, or every turn it carries on is off. */
export function turnOff(sql: SqlStorage, t: TaskTurn, seen: Set<string> = new Set()): boolean {
  if (t.person_stop === 1 || jobOff(sql, t.job_id)) return true
  // A card asked for again in its own result's turn: that turn is off exactly when the others are.
  if (seen.has(t.turn_id)) return true
  seen.add(t.turn_id)
  const before = carriedOn(sql, t)
  return before.length > 0 ? before.every(b => turnOff(sql, b, seen)) : jobOff(sql, t.asked_job_id)
}

/** Nobody waits on the action: every turn that asked for it is off. One of them still on is owed its result. */
export function actionOff(sql: SqlStorage, actionId: string, made?: Made): boolean {
  const askers = askersOf(sql, actionId, made)
  if (askers.length === 0) return made !== undefined && jobOff(sql, made.jobId)
  return askers.every(a => (a.turn_id === made?.turnId && jobOff(sql, made.jobId)) || turnOff(sql, a))
}
