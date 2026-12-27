// The history projection to D1 (p3-design 4.8). Owner: W1. At a turn's end its rows are fixed in the object first, in
// the same synchronous step that stores the turn as final (core.ts `storeFinal`): positions `pos_from..pos_to` from the
// chat's `next_pos`, and each row's values (the user message `<turnId>.u` with its quote and attachments, then the
// turn's parts `<turnId>.<n>` with their model and `at` and a trace reference, its file notes among them (`noteRow`), then the end row
// `<turnId>.f`/`.x` of a failed, stopped or never-run turn; a message taken out of the queue has no rows). Then one D1 batch inserts them
// `ON CONFLICT(id) DO NOTHING` and moves `chats.last_at_ms` forward. A failed batch is replayed by the
// `flush-turn:<turnId>` task with the SAME fixed rows: positions are never computed twice.
import type { ChatEvent } from '../../../shared/contract/runs.ts'
import type { FileNote } from '../../../shared/contract/chats.ts'
import { CANCEL, FAIL, NOTICE } from '../../../shared/contract/chat-codes.ts'
import { cheaperMode } from './cheaper-mode.ts'
import type { StoredAttachment } from './run-start.ts'
import { JOB_TURN_FAILURES_SHOWN, isServerTurnSource, type ServerTurnSource } from '../../../shared/server-turn-text.ts'

/** The flush's durable retry runs this long after the turn's end when the immediate flush didn't land. */
export const FLUSH_RETRY_MS = 30_000
export const FLUSH_TURN_PREFIX = 'flush-turn:'

/** One `chat_messages` row as D1 gets it (0100); `n` is D1's own. */
export interface ProjectedRow {
  id: string
  chat_id: string
  run_id: string
  turn_id: string
  pos: number
  role: 'user' | 'agent' | 'event'
  author_id: string | null
  text: string
  part_json: string | null
  extra_json: string | null
  model: string | null
  at_ms: number
}

/** The fixed rows of one turn and the time `chats.last_at_ms` moves to. */
export interface Projection { chatId: string; atMs: number; rows: ProjectedRow[] }

/**
 * The `turn_rows` table: one row per final turn, its projection as JSON. Created with the BrandAgent's other tables
 * (schema.ts); kept here beside the code that writes it.
 */
export const TURN_ROWS_TABLE = `CREATE TABLE IF NOT EXISTS turn_rows (turn_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL,
  at_ms INTEGER NOT NULL, json TEXT NOT NULL)`

interface TurnForRows {
  [k: string]: SqlStorageValue
  turn_id: string; run_id: string; chat_id: string; owner_id: string; text: string; quote: string | null
  attachments_json: string; created_at_ms: number; claimed_at_ms: number | null; pos_from: number | null
  outcome: string | null; failure: string | null; cancel_why: string | null; started_at_ms: number | null; ended_at_ms: number | null
  source: string | null; job_id: string | null; job_n: number | null; cut_cause: string | null; person_stop: number
  picker_id: string; cheaper_on: number
}

/**
 * Cancels the chat says nothing about, live or after a reload: the person's membership was removed (`onMemberRemoved`)
 * or the chat was deleted, or they stopped another turn of the same task, whose own end says so. No end row.
 */
export const SILENT_CANCELS: readonly string[] = [CANCEL.removed, CANCEL.deleted, CANCEL.stopped]

/**
 * An action's result turn the person's Stop or Cancel ended while it waited: it never ran, so the chat shows nothing of it,
 * live (src/screens/chat/view.ts), after a reload or in Slack (slack/turn-end.ts).
 */
export const resultNeverRan = (t: { source: string | null; outcome: string | null; started_at_ms: number | null }): boolean =>
  t.source === 'action' && t.started_at_ms === null && (t.outcome === 'stopped' || t.outcome === 'interrupted')

const RANK = { now: 0, next: 1, later: 2 } as const

type NextEvent = Extract<ChatEvent, { type: 'turn.queued' | 'turn.started' | 'turn.finished' | 'turn.cancelled' | 'job.started' | 'notice' }>

/**
 * Whether the turn was ever the chat's next one, as the run's events told an open tab (src/screens/chat/view.ts
 * `starting`): from then on its message stands in the thread. The claim comes later, once the runner of the answer before
 * it lets go, so the turn's row alone can't say. A message that was next stays so when a newer one goes first.
 */
function wasNext(sql: SqlStorage, t: TurnForRows): boolean {
  const ofJob = new Set(sql.exec<{ turn_id: string }>('SELECT turn_id FROM turns WHERE run_id = ? AND job_id IS NOT NULL AND job_n <> 0', t.run_id).toArray().map(r => r.turn_id))
  const sources = new Map<string, string | undefined>()
  const queued = new Map<string, number>()
  const first = () => [...queued].sort(([, a], [, b]) => a - b)[0]?.[0]
  /** The turn being answered or about to be; the one whose end the tab holds (`pendingEnd`): nothing is next until that is settled. */
  let next: string | null = null
  let held: string | null = null
  /** The chat waits for the person's answer; a start was put off for the budget. */
  let waits = false
  let budget = false
  const pick = () => {
    const head = first()
    if (next === null && held === null && !waits && head !== undefined && sources.get(head) === undefined) next = head
    return next === t.turn_id
  }
  const events = sql.exec<{ json: string }>(
    `SELECT json FROM events WHERE run_id = ? AND json_extract(json, '$.type') IN ('turn.queued', 'turn.started', 'turn.finished', 'turn.cancelled', 'job.started', 'notice') ORDER BY seq`, t.run_id)
  for (const { json } of events) {
    const ev = JSON.parse(json) as NextEvent
    if (ev.type === 'notice') budget ||= ev.code === NOTICE.budgetBusy
    else if (ev.type === 'job.started') held = null
    else if (ev.type === 'turn.queued') {
      // An answer's turn has no source in its event, and no words: a person's message always has some.
      const answer = ev.source === undefined && ev.text === '' && ev.attachments.length === 0
      sources.set(ev.turnId, answer ? 'question' : ev.source)
      queued.set(ev.turnId, RANK[ev.priority])
      if (answer || (ev.source === 'fix' && next === null && held === null && first() === ev.turnId)) [next, waits] = [ev.turnId, false]
      if (pick()) return true
    } else if (ev.type === 'turn.started') {
      queued.delete(ev.turnId)
      ;[next, held, waits, budget] = [ev.turnId, null, false, false]
      if (next === t.turn_id) return true
    } else {
      const finished = ev.type === 'turn.finished'
      // Another turn's end settles the held one first, unless it is only a waiting message taken back.
      if (held !== null && held !== ev.turnId && (!finished || budget || ev.outcome === 'failed')) {
        held = null
        if (pick()) return true
      }
      const ran = !queued.delete(ev.turnId)
      if (finished) {
        waits = ev.waits === true || (!ran && waits)
        const carries = ev.outcome === 'interrupted' || (ev.outcome === 'failed' && (ev.reason === FAIL.maxTurns || ev.reason === FAIL.turnBudget))
        if (ran && carries && sources.get(ev.turnId) !== 'check_back' && !ofJob.has(ev.turnId) && ![...queued.keys()].some(q => sources.get(q) === undefined)) held = ev.turnId
      }
      if (next === ev.turnId) next = null
      budget = false
      if (pick()) return true
    }
  }
  return false
}

const cutMessage = (t: { source: string | null; outcome: string | null }): boolean => t.source === 'person' && (t.outcome === 'stopped' || t.outcome === 'interrupted')

/**
 * A message the person took out of the queue: it was never in the thread (src/screens/chat/view.ts agrees live). A tab isn't
 * told of a claim, so one removed just after it leaves nothing either. One `interrupted` after its claim wasn't removed: a
 * newer message took its place, and it says so.
 */
const takenOut = (sql: SqlStorage, t: TurnForRows): boolean => cutMessage(t) && (t.outcome === 'stopped' || t.claimed_at_ms === null) && !wasNext(sql, t)

/** The chat shows nothing of the turn, live or after a reload: it never ran, and any Stop it went with is said elsewhere. */
const unsaid = (sql: SqlStorage, t: TurnForRows): boolean => resultNeverRan(t) || takenOut(sql, t) || t.cancel_why === CANCEL.stopped

/**
 * The end row: what the live stream shows at a turn's end beside its parts, kept so a reload shows it too. An `event`
 * row (never in the agent's own history or search, which read `user` and `agent` rows only) with the code, not the words:
 * the client renders it with the same text and id as the live message, so the two show once.
 * - `<turnId>.f` `{ failure, retryQuestion, cheaper? }`: a failed turn (`turn.finished` failed; `cheaper` as its event's, S-45). `retryQuestion` is the turn's text,
 *   or for a job's continuation the person's own question that started the job: never the server's job text;
 * - `<turnId>.x` `{ outcome }`: a stopped or interrupted one (`turn.finished` stopped/interrupted, the stopped note);
 * - `<turnId>.x` `{ why }`: a turn cancelled (`turn.cancelled`) for a reason that has words, whether it was still waiting or had
 *   gone live (a pause stops an answer being written), whatever state the cancel left it in (a pause during a placement
 *   fences it to `ended`). The client words both live, so a reload agrees.
 * A long job's own turn ends keep no row: the job's progress row and result card speak for them, and the
 * next continuation's row says the agent carried on. That is a promoted root (it became the job, `job_n = 0`), and a
 * continuation that failed in a way the job carries on from, retries or ends for its budget (all but
 * JOB_TURN_FAILURES_SHOWN, shared/server-turn-text.ts) or that the server cut (`job_cut`, `job_deadline`). A person's Stop, Cancel or interrupt, or their new message taking the turn's place, keeps the
 * stopped note. The live view (src/screens/chat/view.ts) shows the same.
 */
function endRow(t: TurnForRows, retryQuestion: string): { id: string; extra: Record<string, string> } | null {
  if (t.job_id !== null && t.job_n === 0) return null
  if (t.job_id !== null && t.outcome === 'failed' && !JOB_TURN_FAILURES_SHOWN.has(t.failure ?? 'unknown')) return null
  if (t.job_id !== null && t.outcome === 'interrupted' && t.person_stop === 0 && t.cut_cause !== 'message') return null
  if (t.outcome === 'failed') {
    const cheaper = t.failure === FAIL.capReached ? cheaperMode(t) : null
    return { id: `${t.turn_id}.f`, extra: { failure: t.failure ?? 'unknown', retryQuestion, ...(cheaper === null ? {} : { cheaper }) } }
  }
  if (t.outcome === 'stopped' || t.outcome === 'interrupted') return { id: `${t.turn_id}.x`, extra: { outcome: t.outcome } }
  // A turn that was answered and then fenced (a pause in the grace window) keeps its outcome and still writes a reason: not a cancel.
  if (t.cancel_why !== null && (t.outcome === null || t.outcome === 'cancelled') && !SILENT_CANCELS.includes(t.cancel_why)) return { id: `${t.turn_id}.x`, extra: { why: t.cancel_why } }
  return null
}

/**
 * A file note's row (shared/contract/chats.ts `FileNote`), where its event came among the turn's parts: the live stream
 * shows it there, under the same id (src/screens/chat/view.ts), so a reload shows it too and the two show once. A
 * `files.restored` that left nothing out says nothing, live or stored.
 */
function noteRow(ev: ChatEvent): { id: string; extra: FileNote } | null {
  if (ev.type === 'file.refused') return { id: `${ev.turnId}.r.${ev.name}`, extra: { refused: { name: ev.name, reason: ev.reason } } }
  if (ev.type === 'files.restored' && ev.leftOut.length > 0) return { id: `${ev.turnId}.l`, extra: { leftOut: ev.leftOut } }
  return null
}

/**
 * Fixes the rows that are due once `t` is final, and answers whose. A message stopped while the answer before it only waits
 * for its runner to let go stands under that answer in the thread, so its rows wait for that answer's and take their
 * positions after them, in the answer's own final step.
 */
export function fixDueRows(sql: SqlStorage, t: { turn_id: string; run_id: string; source: string | null; claimed_at_ms: number | null; outcome: string | null }, atMs: number): string[] {
  const ending = sql.exec("SELECT 1 FROM turns WHERE run_id = ? AND state = 'ending' AND outcome IS NOT NULL LIMIT 1", t.run_id).toArray().length > 0
  if (ending && cutMessage(t) && t.claimed_at_ms === null) return []
  fixTurnRows(sql, t.turn_id, atMs)
  if (ending) return [t.turn_id]
  const held = sql.exec<{ turn_id: string; ended_at_ms: number }>(
    "SELECT turn_id, ended_at_ms FROM turns WHERE run_id = ? AND state = 'ended' AND pos_from IS NULL ORDER BY ended_at_ms, ord", t.run_id).toArray()
  for (const w of held) fixTurnRows(sql, w.turn_id, w.ended_at_ms)
  return [t.turn_id, ...held.map(w => w.turn_id)]
}

/**
 * Fixes the turn's rows (synchronous; call inside the final-state step). Idempotent: a turn that already has its
 * positions keeps them and its stored rows. Returns the projection.
 */
export function fixTurnRows(sql: SqlStorage, turnId: string, atMs: number): Projection {
  const t = sql.exec<TurnForRows>(
    `SELECT turn_id, run_id, chat_id, owner_id, text, quote, attachments_json, created_at_ms, pos_from, outcome, failure,
      cancel_why, claimed_at_ms, started_at_ms, ended_at_ms, source, job_id, job_n, cut_cause, person_stop, picker_id, cheaper_on FROM turns WHERE turn_id = ?`, turnId).one()
  if (t.pos_from !== null) return storedProjection(sql, turnId)!
  const from = sql.exec<{ p: number }>('SELECT next_pos AS p FROM chat_state WHERE chat_id = ?', t.chat_id).one().p
  const atts = JSON.parse(t.attachments_json) as StoredAttachment[]
  const extra: { quote?: string; attachments?: { fileId: string; name: string }[]; source?: ServerTurnSource } = {}
  if (t.quote !== null) extra.quote = t.quote
  // A turn the server wrote (M1-P's job continuation; M1-D: an action's or a question's resume too): its text is never
  // the person's. Its `.u` row says so, so a reload and an export show the server's note (db/chats.ts) and the agent's
  // history tools leave it out, never as something the person typed.
  if (isServerTurnSource(t.source)) extra.source = t.source
  if (atts.length > 0) extra.attachments = atts.map(a => ({ fileId: a.fileId, name: a.name }))
  const base = { chat_id: t.chat_id, run_id: t.run_id, turn_id: t.turn_id }
  const silent = unsaid(sql, t)
  const rows: ProjectedRow[] = silent ? [] : [{
    ...base, id: `${turnId}.u`, pos: from, role: 'user', author_id: t.owner_id, text: t.text, part_json: null,
    extra_json: Object.keys(extra).length > 0 ? JSON.stringify(extra) : null, model: null, at_ms: t.created_at_ms,
  }]
  const parts = sql.exec<{ json: string }>('SELECT json FROM events WHERE run_id = ? AND turn_id = ? ORDER BY seq', t.run_id, turnId).toArray()
  for (const e of parts) {
    const ev = JSON.parse(e.json) as ChatEvent
    const note = noteRow(ev)
    if (note) {
      // The same note twice (a name refused twice) is one message live (upserted by id): one row.
      if (rows.some(r => r.id === note.id)) continue
      rows.push({ ...base, id: note.id, pos: from + rows.length, role: 'event', author_id: null, text: '', part_json: null, extra_json: JSON.stringify(note.extra), model: null, at_ms: atMs })
      continue
    }
    if (ev.type !== 'part') continue
    rows.push({
      ...base, id: ev.messageId, pos: from + rows.length, role: 'agent', author_id: null,
      text: ev.part.type === 'text' ? ev.part.text : '', part_json: JSON.stringify(ev.part),
      extra_json: JSON.stringify({ trace: turnId }), model: ev.model, at_ms: ev.at.ms,
    })
  }
  // Try again asks the person's own question: a job's root's for its continuation, none for an action's or question's resume.
  // A question's resume inside a job is the job's turn too (`job_id` set by jobs/engine.ts `resumed`): the root's question.
  const ofJob = t.job_id !== null && t.job_n !== 0
  const end = silent ? null : endRow(t, ofJob ? jobQuestion(sql, t) : isServerTurnSource(t.source) ? '' : t.text)
  if (end) {
    rows.push({
      ...base, id: end.id, pos: from + rows.length, role: 'event', author_id: null, text: '', part_json: null,
      extra_json: JSON.stringify(end.extra), model: null, at_ms: t.ended_at_ms ?? atMs,
    })
  }
  const to = from + rows.length - 1
  sql.exec('UPDATE turns SET pos_from = ?, pos_to = ? WHERE turn_id = ?', from, to, turnId)
  sql.exec('UPDATE chat_state SET next_pos = ? WHERE chat_id = ?', to + 1, t.chat_id)
  sql.exec('INSERT INTO turn_rows (turn_id, chat_id, at_ms, json) VALUES (?, ?, ?, ?)', turnId, t.chat_id, atMs, JSON.stringify(rows))
  return { chatId: t.chat_id, atMs, rows }
}

/**
 * The question that started a continuation's job: its root turn's text (the person's), none for a server-written root. A job or root row that's gone is
 * a bug, logged loudly; the end row is still stored, with no question (so no Try again), since throwing here would
 * break the turn's final step.
 */
function jobQuestion(sql: SqlStorage, t: TurnForRows): string {
  const r = sql.exec<{ text: string; source: string | null }>(
    'SELECT r.text AS text, r.source AS source FROM jobs j JOIN turns r ON r.turn_id = j.root_turn_id WHERE j.job_id = ?', t.job_id).toArray()[0]
  if (r === undefined) {
    console.error({ event: 'projection_job_question_missing', turnId: t.turn_id, jobId: t.job_id })
    return ''
  }
  // A root that was a question's or an action's resume holds the server's note, never the person's words.
  return isServerTurnSource(r.source) ? '' : r.text
}

/** The turn's fixed rows, or null when it has none (not final yet). */
export function storedProjection(sql: SqlStorage, turnId: string): Projection | null {
  const r = sql.exec<{ chat_id: string; at_ms: number; json: string }>('SELECT chat_id, at_ms, json FROM turn_rows WHERE turn_id = ?', turnId).toArray()[0]
  return r ? { chatId: r.chat_id, atMs: r.at_ms, rows: JSON.parse(r.json) as ProjectedRow[] } : null
}

const COLUMNS = ['id', 'chat_id', 'run_id', 'turn_id', 'pos', 'role', 'author_id', 'text', 'part_json', 'extra_json', 'model', 'at_ms'] as const

/** The one D1 batch: every row `ON CONFLICT(id) DO NOTHING`, then `chats.last_at_ms = MAX(last_at_ms, :at)`. */
export async function writeProjection(db: D1Database, p: Projection): Promise<void> {
  const insert = `INSERT INTO chat_messages (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(() => '?').join(', ')}) ON CONFLICT(id) DO NOTHING`
  await db.batch([
    ...p.rows.map(r => db.prepare(insert).bind(...COLUMNS.map(c => r[c]))),
    db.prepare('UPDATE chats SET last_at_ms = MAX(last_at_ms, ?) WHERE id = ?').bind(p.atMs, p.chatId),
  ])
}
