// Which of the agent's changes nobody waits on any more: the person stopped the task they were asked in, or cancelled its
// job. One rule, read by the job engine (which queued result turns go with a Stop) and by the asks (whether a result may
// start a turn, and what the chat's next turn is still to be told).
//
// A task can run through more than one turn: an action's result, an answered question and a check-back each carry on, in a
// turn of their own, what an earlier turn began, and so does a long job. So a Stop on any of them ends the whole task
// (`taskOf`, the engine's `endTask`): it is written once, on every turn the task has then (`person_stop`) and on its job
// (`cancelled`).
// A turn is off when what it carries on is. One made later isn't marked itself, so an answer given or a change asked for
// since the Stop still counts (`answerOff`, asks.ts `sentBackSince`) and what that answer's turn asks for is followed up,
// though nothing else of the stopped task starts.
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

/**
 * A check-back turn's key: the turn that started the chain, its place in it (check-back.ts `CHECK_BACK_CHAIN_MAX`) and,
 * after a try that was cancelled before it started, which try this is. A turn id holds no dot, so the parts can't run together.
 */
export const checkBackKey = (rootTurnId: string, n: number, attempt = 0): string =>
  `cb_${rootTurnId}.${n}${attempt === 0 ? '' : `.${attempt}`}`
/** The chain, place and try a check-back key names, or null. */
export function checkBackKeyParts(key: string): { rootTurnId: string; n: number; attempt: number } | null {
  const m = /^cb_(t_[A-Za-z0-9_-]{22})\.([1-9])(?:\.([1-9]))?$/.exec(key)
  return m ? { rootTurnId: m[1]!, n: Number(m[2]), attempt: m[3] === undefined ? 0 : Number(m[3]) } : null
}

/** What the rule reads of a turn. */
export interface TaskTurn {
  [k: string]: SqlStorageValue
  turn_id: string; client_key: string; source: string | null; person_stop: number; resume_json: string | null
  job_id: string | null; asked_job_id: string | null
}
/** The turn and the job an action's own row names: its asker even when no `ask` part of it was kept. */
export interface Made { turnId: string | null; jobId: string | null }

export const createOwedTable = (sql: SqlStorage): void => {
  // A called-off action, or one whose card was taken back, the chat's agent is still to be told of. `told_in`: the turn whose start carried it once it had
  // settled, '' when the agent had heard of it another way.
  sql.exec('CREATE TABLE IF NOT EXISTS ask_owed (action_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, at_ms INTEGER NOT NULL, told_in TEXT)')
  sql.exec('CREATE INDEX IF NOT EXISTS ask_owed_chat ON ask_owed(chat_id)')
}

const TASK_TURN = 'turn_id, client_key, source, person_stop, resume_json, job_id, asked_job_id'
const turnsOf = (sql: SqlStorage, ids: readonly string[]): TaskTurn[] => ids.flatMap(id => sql.exec<TaskTurn>(
  `SELECT ${TASK_TURN} FROM turns WHERE turn_id = ?`, id).toArray())

/** Every turn that asked for the action, the newest first: a later turn may ask for a card that still waits. */
export function askersOf(sql: SqlStorage, actionId: string, made?: Made): TaskTurn[] {
  const ids = sql.exec<{ turn_id: string }>('SELECT turn_id FROM ask_parts WHERE action_id = ? ORDER BY at_ms DESC, rowid DESC', actionId).toArray().map(r => r.turn_id)
  if (made !== undefined && made.turnId !== null && !ids.includes(made.turnId)) ids.push(made.turnId)
  return turnsOf(sql, ids)
}

/** The turns whose task this one carries on: those that asked for the action it brings the result of, the question's, or the one its chain of check-backs began with. */
function carriedOn(sql: SqlStorage, t: TaskTurn): TaskTurn[] {
  if (t.resume_json !== null) return turnsOf(sql, [parkedTurnIdOf((JSON.parse(t.resume_json) as Resume).questionId)])
  if (t.source === 'check_back') return turnsOf(sql, [checkBackKeyParts(t.client_key)?.rootTurnId ?? ''])
  const key = t.source === 'action' ? resumeKeyParts(t.client_key) : null
  return key === null ? [] : askersOf(sql, key.actionId)
}

/**
 * The whole task the turns in `of` belong to: the turns they carry on, the turns that carry them on and every turn of its
 * long job. A turn that brings a result another task still waits on is in this one only when it was asked for itself. An
 * answer given after the Stop of the turn that asked begins a task of its own, so neither one's end reaches the other: that
 * turn is marked and the answer's isn't. Only that same turn stopped once more, as it lets go, takes the answer with it.
 */
export function taskOf(sql: SqlStorage, chatId: string, of: readonly TaskTurn[]): TaskTurn[] {
  const turns = sql.exec<TaskTurn>(`SELECT ${TASK_TURN} FROM turns WHERE chat_id = ? ORDER BY rowid`, chatId).toArray()
    .map(t => {
      const before = carriedOn(sql, t)
      const since = t.resume_json !== null && t.person_stop === 0 && before.some(b => b.person_stop === 1 && !of.some(o => o.turn_id === b.turn_id))
      return { t, before, since }
    })
  const task = new Map(of.map(t => [t.turn_id, t]))
  const jobs = new Set<string>()
  const follows = ({ t, before, since }: (typeof turns)[number]): boolean => !since && (before.length === 0
    ? t.asked_job_id !== null && jobs.has(t.asked_job_id)
    : before.some(b => task.has(b.turn_id)) && before.every(b => task.has(b.turn_id) || turnOff(sql, b)))
  for (let size = -1; size !== task.size + jobs.size;) {
    size = task.size + jobs.size
    for (const u of turns) {
      if (!task.has(u.t.turn_id) && !(u.t.job_id !== null && jobs.has(u.t.job_id)) && !follows(u)) continue
      for (const x of u.since ? [u.t] : [u.t, ...u.before]) task.set(x.turn_id, x)
      if (u.t.job_id !== null) jobs.add(u.t.job_id)
    }
  }
  return [...task.values()]
}

/** The job was cancelled (a Pause cancels it too). */
export const jobOff = (sql: SqlStorage, jobId: string | null): boolean =>
  jobId !== null && sql.exec("SELECT 1 FROM jobs WHERE job_id = ? AND outcome = 'cancelled'", jobId).toArray().length > 0

/**
 * The person ended this turn's task: they stopped the turn, its job was cancelled, or every turn it carries on is off. Not an
 * answer's turn that has no mark of its own: they answered after that Stop, so what this turn asks for is wanted.
 */
export function turnOff(sql: SqlStorage, t: TaskTurn, seen: Set<string> = new Set()): boolean {
  if (t.person_stop === 1 || jobOff(sql, t.job_id)) return true
  if (t.resume_json !== null) return false
  // A card asked for again in its own result's turn: that turn is off exactly when the others are.
  if (seen.has(t.turn_id)) return true
  seen.add(t.turn_id)
  const before = carriedOn(sql, t)
  return before.length > 0 ? before.every(b => turnOff(sql, b, seen)) : jobOff(sql, t.asked_job_id)
}

/**
 * The person ended the task of an answered question since they answered it. The answer's turn is made as the answer comes in,
 * so a Stop after it marked that turn and one before it didn't, and a job it is a turn of was still going then.
 */
export const answerOff = (sql: SqlStorage, answer: Pick<TaskTurn, 'person_stop' | 'job_id'>): boolean =>
  answer.person_stop === 1 || jobOff(sql, answer.job_id)

/** Nobody waits on the action: every turn that asked for it is off. One of them still on is owed its result. */
export function actionOff(sql: SqlStorage, actionId: string, made?: Made): boolean {
  const askers = askersOf(sql, actionId, made)
  if (askers.length === 0) return made !== undefined && jobOff(sql, made.jobId)
  return askers.every(a => (a.turn_id === made?.turnId && jobOff(sql, made.jobId)) || turnOff(sql, a))
}

/**
 * For the turn that brings an action's result: something else in its chat was stopped since that action was asked for. The
 * session still holds that request, so a note to carry on would have the agent do it too. Only one whose query ran is there.
 * A stopped task that asked for the same card is another task while one that asked for it is still on: a Stop marks every
 * turn of its task, so nothing of that one's own is off. A Stop before it asked (then a Retry, say) is not since.
 */
export function stoppedBeside(sql: SqlStorage, t: TaskTurn & { chat_id: string }): boolean {
  const key = t.source === 'action' ? resumeKeyParts(t.client_key) : null
  if (key === null) return false
  const askers = askersOf(sql, key.actionId)
  const on = askers.filter(a => !turnOff(sql, a))
  const mine = new Set(on.length > 0 ? [] : taskOf(sql, t.chat_id, [t]).map(u => u.turn_id))
  return sql.exec<TaskTurn>(
    `SELECT ${TASK_TURN} FROM turns WHERE chat_id = ? AND query_ran = 1
       AND rowid > (SELECT MIN(rowid) FROM turns WHERE turn_id IN (SELECT value FROM json_each(?)))`,
    t.chat_id, JSON.stringify((on.length > 0 ? on : askers).map(a => a.turn_id))).toArray()
    .some(u => !mine.has(u.turn_id) && turnOff(sql, u))
}

/** The action is called off, or its card was taken back: what came of it waits for the chat's next turn. */
export function owe(sql: SqlStorage, chatId: string, actionId: string, nowMs: number): void {
  sql.exec('INSERT INTO ask_owed (action_id, chat_id, at_ms) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', actionId, chatId, nowMs)
}

/** When the action was last called off (the latest Stop or Cancel of its task, or when it was filed after one), or null. */
export const calledOffAt = (sql: SqlStorage, actionId: string): number | null =>
  sql.exec<{ at_ms: number }>('SELECT at_ms FROM ask_owed WHERE action_id = ?', actionId).toArray()[0]?.at_ms ?? null

/** A turn that asked for it again wants its result: it is owed to that turn, not to the chat's next one. */
export const unowe = (sql: SqlStorage, actionId: string): void => void sql.exec('DELETE FROM ask_owed WHERE action_id = ?', actionId)

/**
 * A Stop or a Cancel, in its own step: each of the chat's actions it called off, one on its way out now too. One that an
 * `ended` turn asked for is called off from now, though an earlier Stop had called it off: what was asked to change between
 * the two goes with this one.
 */
export function oweCalledOff(sql: SqlStorage, chatId: string, nowMs: number, ended: ReadonlySet<string>): void {
  const ids = sql.exec<{ action_id: string }>(
    'SELECT DISTINCT p.action_id FROM ask_parts p JOIN turns t ON t.turn_id = p.turn_id WHERE t.chat_id = ?', chatId).toArray()
  for (const { action_id: id } of ids) {
    if (!actionOff(sql, id)) continue
    owe(sql, chatId, id, nowMs)
    if (askersOf(sql, id).some(a => ended.has(a.turn_id))) sql.exec('UPDATE ask_owed SET at_ms = ? WHERE action_id = ?', nowMs, id)
  }
}

/** `told` (the turn `ask_owed.told_in` names) kept nothing of what its start said: it never got that far, or its session wasn't saved. */
const UNSAVED = '(told.held_prompt = 0 OR told.mirror_error = 1)'

/** The chat's called-off actions its agent hasn't been told the end of, the oldest first. */
export const owedIn = (sql: SqlStorage, chatId: string): string[] => sql.exec<{ action_id: string }>(
  `SELECT o.action_id FROM ask_owed o LEFT JOIN turns told ON told.turn_id = o.told_in
   WHERE o.chat_id = ? AND (o.told_in IS NULL OR ${UNSAVED}) ORDER BY o.at_ms, o.rowid`, chatId).toArray().map(r => r.action_id)

/**
 * The turn whose start was to tell of the action: `running` while it may still come to hold that, `held` once it ended
 * with its session holding it. Null: no turn, or one that kept nothing.
 */
export function toldBy(sql: SqlStorage, actionId: string): 'running' | 'held' | null {
  const t = sql.exec<{ state: string; unsaved: number }>(
    `SELECT told.state, ${UNSAVED} AS unsaved FROM ask_owed o JOIN turns told ON told.turn_id = o.told_in WHERE o.action_id = ?`, actionId).toArray()[0]
  if (t === undefined) return null
  if (t.state !== 'ended' && t.state !== 'cancelled') return 'running'
  return t.unsaved === 1 ? null : 'held'
}

export function markTold(sql: SqlStorage, actionId: string, turnId: string): void {
  sql.exec('UPDATE ask_owed SET told_in = ? WHERE action_id = ?', turnId, actionId)
}

/** How much one start says of called-off changes; the first is said whatever its length. */
const OWED_MAX_CHARS = 2_000
const stillWaiting = (n: number): string => `And ${n} more ${n === 1 ? 'action still waits' : 'actions still wait'}.`

/**
 * The line a turn's start carries, within `room` characters of its prompt, and the settled actions it tells. The settled
 * ones are said first; one that doesn't fit waits for the next turn, and those still open are counted. '' when none is due.
 */
export function fitOwed(due: readonly { id: string; words: string; settled: boolean }[], room: number): { line: string; told: string[] } {
  // Kept back for the count, at its longest.
  const kept = due.some(d => !d.settled) ? stillWaiting(due.length).length + 1 : 0
  let left = room - '\n[Inhouse: ]'.length - kept
  const said: string[] = []
  const told: string[] = []
  let open = 0
  for (const d of [...due].sort((a, b) => Number(b.settled) - Number(a.settled))) {
    if (d.words.length + 1 > left || (said.length > 0 && said.join(' ').length + d.words.length > OWED_MAX_CHARS - kept)) {
      if (!d.settled) open++
      continue
    }
    left -= d.words.length + 1
    said.push(d.words)
    if (d.settled) told.push(d.id)
  }
  if (open > 0 && left + kept >= stillWaiting(open).length + 1) said.push(stillWaiting(open))
  return { line: said.length === 0 ? '' : `\n[Inhouse: ${said.join(' ')}]`, told }
}

/** Those told of before `beforeMs` go; one still owed is kept until a turn tells it. */
export function pruneOwed(sql: SqlStorage, beforeMs: number): void {
  sql.exec(`DELETE FROM ask_owed WHERE at_ms < ? AND told_in IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM turns told WHERE told.turn_id = ask_owed.told_in AND ${UNSAVED})`, beforeMs)
}
