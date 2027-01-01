// The ask flow's object side: BrandAgent's part in a write the agent proposes.
//  - Admission (invocations.ts): a proposal is bound to an unused call of this turn by the main agent.
//  - The chat: the asking turn gets an `ask` part (`{ type: 'ask', actionId }`) once per action, and the chat an
//    `action.updated` event on every change of the row (the `action-deliver` task, run on each change and by the sweep).
//  - The waits: the egress polls D1 for the answer (egress/actions.ts). A turn holds at most 3 waits at once; each is
//    recorded here with its deadline, so a waiter that dies is noticed.
//  - Who tells the agent the result (`outbox_actions.report`, the functions below): `tool` (the waiter returned it inline),
//    `later` (it couldn't, so a resume turn will), `resume` (a resume turn was claimed and is submitted with the key
//    `act_<id>`) or `none` (no one to tell: the chat deleted, the asker removed, the asking turn stopped by its person, the
//    job cancelled). A doubled report is harmless; a missing one is not. The rules:
//     * the waiter claims `tool` only from NULL and only while the asking turn is live, and checks again after the write:
//       a turn that died in between flips the row to `later`;
//     * a waiter that returns without a final state writes `later`;
//     * a turn that ends any way but `done` flips its `tool` rows to `later` (its answer may never have reached the model),
//       but the ones delivered to a turn that ended at its own limit with its session saved: that session holds them;
//     * when an action is final, `action-deliver:<id>` claims `resume` when the report is `later`, or NULL with the asking
//       turn gone, or `tool` whose waiter died without returning the result; and submits one turn into the chat. A
//       refused submit is tried again later with the same key; one refused for a damaged session waits for Start fresh.
//  The resume turn's text comes from the action texts port (`ActionTexts`).
//  M2-G (from #444's review): a resume turn goes in whenever the chat and its owner are there, even when the asking
//  turn's row is gone (the chat's owner asks) or its model is off (the brand's default model); a turn's end flips every
//  action that turn asked about or waited on, not only the ones it first made.
import { sweepToolConnections } from './connections-sync.ts'
import type { ActionState } from '../../../shared/contract/actions.ts'
import { composeTurnPrompt } from '../../../shared/contract/runs.ts'
import type { SendTurnResult } from '../../../shared/contract/runs.ts'
import { PROMPT_MAX_CHARS } from '../../../shared/protocol/index.ts'
import { isCeilingOperation, OWN_OPERATION } from '../../../shared/packs/installed.ts'
import { ORDERS_ON } from '../../stock/on-order.ts'
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { all, first, stmt } from '../../db/sql.ts'
import type { StoredCard } from '../../outbox/card.ts'
import { batchMissed, laterItemsWait } from '../../outbox/batch/answer.ts'
import { stepsTitle, storedTitle } from '../../outbox/group/card.ts'
import { cardRow, cardRows, stepsOfOne } from '../../outbox/group/read.ts'
import type { StepRow } from '../../outbox/group/read.ts'
import { takenBack } from '../../outbox/replaced.ts'
import { FINAL_STATES } from '../../outbox/sql.ts'
import { MEMBERS_APPROVE_OPERATION } from '../../permissions/members-approve.ts'
import type { OutboxActionRow, OutboxReport } from '../../outbox/types.ts'
import { failedForAgent, mayCallAgain, nowReadsForAgent, partForAgent, shortfallForAgent, withoutCallAgain } from '../../outbox/words.ts'
import { changeAskedWords } from '../../prompt/change-asked.ts'
import { JOB_NOTE_PREFIX } from '../../prompt/job.ts'
import { inLine, ORDER_NEXT, outcome, takenBackWords } from '../../prompt/outcome.ts'
import { stepsWords } from '../../prompt/steps.ts'
import { fixResumeNote } from '../../today/fix-close.ts'
import { settleActionNotices } from '../../notices/settle.ts'
import { safeError } from '../../safe-error.ts'
import { SLACK_CARD_KIND, slackCardTask } from '../../slack/cards.ts'
import { followSummary } from '../../slack/summary-redraw.ts'
import { SUMMARY_CHAT } from '../../today/ids.ts'
import { inSlack } from '../../slack/shared.ts'
import type { AgentCore, TurnRow } from './core.ts'
import { admitAction, pruneInvocations, turnProposed } from './invocations.ts'
import { actionOff, askersOf, calledOffAt, createOwedTable, fitOwed, markTold, owe, owedIn, pruneOwed, resumeKey, resumeKeyParts, toldBy, turnOff, unowe } from './called-off.ts'
export { resumeKey, resumeKeyParts } from './called-off.ts'
import { asStarted, connectionsOffFrom } from './run-start.ts'
import type { AdmitRefusal, Admitted } from './invocations.ts'
import type { StoredAttachment } from './run-start.ts'
import type { JobTurnSettings } from './jobs/types.ts'
import type { AskWaitAnswer, Refusal, SubmitTurn } from './ports.ts'
import { bookNext, withSeed, type DueTask, type Scheduler, type TaskContext, type TaskHandler, type TaskResult } from './scheduler.ts'
import { asksDeps } from './compose.ts'

// ---------- numbers ----------

/** The egress reads the action row this often while a person decides, and at most this far apart once it's going out. */
export const WAIT_POLL_MS = 2_000
/** The longest wait for a person's answer. */
export const WAIT_MAX_MS = 120_000
/** Once approved, how much longer the waiter waits for a final state (the claim and the hub's 15 s). */
export const WAIT_AFTER_APPROVAL_MS = 30_000
/** A wait's record outlives the longest wait by this much before the object takes its waiter for dead. */
export const WAIT_MARGIN_MS = 15_000
/** Waits one turn may hold at once; the next ask answers "waiting" at once. */
export const MAX_WAITS_PER_TURN = 3
/** A refused resume submit is tried again this much later (the same key). */
export const RESUME_RETRY_MS = 60_000
/** The sweep's period. */
export const ASKS_SWEEP_EVERY_MS = 60_000
/** The most actions one sweep pass reads, and how far behind its last row a short page leaves the sweep's cursor. */
export const ASKS_SWEEP_PAGE = 200
export const ASKS_SWEEP_OVERLAP_MS = 2_000
/** Finished waits and seen revisions are kept this long. */
export const ASKS_KEEP_MS = 8 * 24 * 60 * 60_000

export const DELIVER_KIND = 'action-deliver'
export const TURN_END_KIND = 'ask-turn-end'
export const ASKS_SWEEP_KIND = 'asks-sweep'
export const deliverTaskId = (actionId: string): string => `${DELIVER_KIND}:${actionId}`
export const turnEndTaskId = (turnId: string): string => `${TURN_END_KIND}:${turnId}`
/**
 * Why a resume turn may be cancelled before it starts and still be owed: the brand was paused, the pool was full, or the
 * chat began waiting on a question while it was queued (`session_unusable`, as a job's continuation, jobs/rules.ts). Any
 * other cancel (the chat deleted, the member removed, the spending cap) is final. From #444's re-check (Fable, Neon).
 */
export const RESUME_AGAIN = new Set(['paused', 'pool_full', 'session_unusable'])
/**
 * Tries of one action's resume turn before the report is given up (`none`, logged loud). A try cancelled because the
 * pool was full doesn't count (as a job's continuation, jobs/rules.ts): it's only tried again, `RESUME_RETRY_MS` later.
 */
export const MAX_RESUME_TRIES = 5

const isFinal = (state: ActionState): boolean => (FINAL_STATES as readonly string[]).includes(state)

// ---------- the report column (shared with the egress's waiter) ----------

/** What the report rules read of an action. */
export interface ReportRow {
  id: string
  state: ActionState
  report: OutboxReport | null
  turnId: string | null
  chatId: string
  askedBy: string
  jobId: string | null
  /** When its approver sent it back for a change ("Change something"); absent for any other answer. */
  changeAtMs?: number
}

/** The report column's store: D1's `outbox_actions` in the product (`d1Reports`), a map in the property test. */
export interface ReportStore {
  read(actionId: string): Promise<ReportRow | null>
  /** Sets `report` to `to` only where it is one of `from` now; true when it changed. Nothing else on the row moves. */
  set(actionId: string, to: OutboxReport, from: readonly (OutboxReport | null)[]): Promise<boolean>
}

const changeAt = (r: Pick<OutboxActionRow, 'state' | 'change_note' | 'final_at_ms'>): Pick<ReportRow, 'changeAtMs'> =>
  r.state === 'denied' && r.change_note !== null && r.final_at_ms !== null ? { changeAtMs: r.final_at_ms } : {}

export function d1Reports(db: D1Database): ReportStore {
  return {
    async read(actionId) {
      // A whole fix is reported once, by its card, when its last step ends.
      const r = await cardRow(db, actionId)
      return r && { id: r.id, state: r.state, report: r.report, turnId: r.turn_id, chatId: r.chat_id, askedBy: r.asked_by, jobId: r.job_id, ...changeAt(r) }
    },
    async set(actionId, to, from) {
      const nullable = from.includes(null)
      const named = from.filter((x): x is OutboxReport => x !== null)
      const where = [...(nullable ? ['report IS NULL'] : []), ...(named.length > 0 ? [`report IN (${named.map(() => '?').join(', ')})`] : [])]
      if (where.length === 0) return false
      const r = await db.prepare(`UPDATE outbox_actions SET report = ? WHERE id = ? AND (${where.join(' OR ')})`).bind(to, actionId, ...named).run()
      return r.meta.changes > 0
    },
  }
}

/**
 * The waiter's claim: `tool`, only from NULL and only while the asking turn is live, checked again after the
 * write. A turn that died in between flips the row to `later` here. True: this waiter now owns the report.
 */
export async function claimTool(store: ReportStore, actionId: string, live: () => Promise<boolean>): Promise<boolean> {
  if (!(await live())) return false
  if (!(await store.set(actionId, 'tool', [null]))) return false
  if (await live()) return true
  await store.set(actionId, 'later', ['tool'])
  return false
}

/** A waiter that returns without the result: `later`, from its own `tool` (or from NULL when it never claimed). */
export async function waiterGaveUp(store: ReportStore, actionId: string, claimed: boolean): Promise<void> {
  await store.set(actionId, 'later', claimed ? ['tool'] : [null])
}

/** A recorded wait, as the object keeps it. */
export interface WaitRecord { untilMs: number; finished: boolean; delivered: boolean }

/** What `deliverReport` needs besides the store. */
export interface DeliverFacts {
  store: ReportStore
  nowMs: number
  turnLive(turnId: string): boolean
  wait(actionId: string): WaitRecord | null
  /** No one to tell: the chat deleted or missing, the asker removed, the asking turn stopped or its job cancelled. */
  gone(row: ReportRow): Promise<boolean>
  /**
   * Submits the resume turn with the key `act_<id>`. `retry`: refused for now, try again with the same key. `parked`:
   * refused until the person starts the chat fresh, which delivers it again (`onSessionReset`).
   */
  submitResume(row: ReportRow): Promise<'submitted' | 'retry' | 'parked' | 'gone'>
}

export type DeliverOutcome = 'not_final' | 'reported' | 'waiting_turn' | 'waiting_waiter' | 'none' | 'submitted' | 'retry' | 'parked'

/**
 * One delivery pass for one action (the `action-deliver` task). Safe to run any number of times: every change is a
 * conditional update of the report column, and the resume submit is keyed.
 */
export async function deliverReport(f: DeliverFacts, actionId: string): Promise<{ outcome: DeliverOutcome; retryAtMs?: number }> {
  let row = await f.store.read(actionId)
  if (!row || !isFinal(row.state)) return { outcome: 'not_final' }
  if (row.report === 'tool') {
    const w = f.wait(actionId)
    if (w && !w.finished && f.nowMs < w.untilMs) return { outcome: 'waiting_waiter', retryAtMs: w.untilMs }
    if (w && w.finished && w.delivered) return { outcome: 'reported' }
    // The waiter died, or returned without the result: someone else tells the agent.
    await f.store.set(actionId, 'later', ['tool'])
    row = await f.store.read(actionId)
    if (!row) return { outcome: 'not_final' }
  }
  if (row.report === 'none') return { outcome: 'none' }
  if (row.report === null && row.turnId !== null && f.turnLive(row.turnId)) return { outcome: 'waiting_turn' }
  if (row.report === null || row.report === 'later') {
    if (await f.gone(row)) {
      await f.store.set(actionId, 'none', [null, 'later'])
      return { outcome: 'none' }
    }
    await f.store.set(actionId, 'resume', [null, 'later'])
    row = await f.store.read(actionId)
    if (!row || row.report !== 'resume') return { outcome: row?.report === 'none' ? 'none' : 'reported' }
  }
  if (row.report !== 'resume') return { outcome: 'reported' }
  const r = await f.submitResume(row)
  if (r === 'retry') return { outcome: 'retry', retryAtMs: f.nowMs + RESUME_RETRY_MS }
  if (r === 'gone') {
    await f.store.set(actionId, 'none', ['resume'])
    return { outcome: 'none' }
  }
  return { outcome: r }
}

/** A turn's end: its `tool` rows flip to `later` unless it ended `done`, or its saved session holds the result (`kept`). */
export async function turnEndedReports(store: ReportStore, actionIds: readonly string[], outcome: string | null, kept: (actionId: string) => boolean): Promise<void> {
  if (outcome === 'done') return
  for (const id of actionIds) if (!kept(id)) await store.set(id, 'later', ['tool'])
}

// ---------- the action texts port ----------

/**
 * The resume turn's text: the card's title and the outcome in server words, never connector output. `toolError`: a
 * connected tool's call that went out and answered with an error of its own. `answerId`: the approval whose
 * `approval_get` carries that tool's own answer, framed as its data, for the turn to read (null when there is none).
 * `failCode`: a failed send's closed code (never the tool's text). `failReason`: what we stored beyond it, as the waiting
 * turn reads it (outbox/words.ts `failedForAgent`). `part`: what was done when only part of it was (`partForAgent`). `readable`: the resume runs as the person who asked, the only one `approval_get` reads the action for; a routine's run (`m_system`) never is. `changeNote`: on a declined
 * action, the change its approver asked for (their words, credited to them, never to the chat's owner).
 * `laterWait`: that card's later items still wait on a card of their own (outbox/batch/answer.ts `laterItemsWait`).
 */
export interface ActionTexts {
  /** A whole fix's one resume turn, once any step of it ran: every step's outcome. `cardId`: null when the resume can't read the card (`readable`). */
  steps(p: { title: string; steps: readonly StepRow[]; cardId: string | null }): string
  result(p: { title: string; lines: string[]; state: ActionState; result: string | null; toolError: boolean; answerId: string | null; failCode: string | null; failReason: string | null; part: string | null; readable: boolean; changeNote: string | null; byAdmin?: boolean; laterWait: boolean; order?: boolean }): string
}

/**
 * What the resume turn says of a final row: its safe ref, whether its tool answered with an error, why a send failed (its
 * closed code), and where the tool's own answer can be read. That answer is outside data, so it never rides in the
 * resume's text (the turn's own words): `approval_get` returns it framed and captured as that connection's
 * (egress/actions.ts `sentResult`, the waiter's envelope), to the person who asked only, so the resume points there only
 * when it runs as them, and otherwise says it can't be read. `byAdmin`: an admin answers the card, not the person who asked.
 */
export function resumeFacts(row: Pick<OutboxActionRow, 'id' | 'state' | 'operation' | 'result_json' | 'asked_by' | 'error_code' | 'change_note' | 'approver_kind' | 'kind'>, owner: string, missed: string | null = null): { result: string | null; toolError: boolean; answerId: string | null; failCode: string | null; failReason: string | null; part: string | null; readable: boolean; changeNote: string | null; byAdmin: boolean } {
  const readable = owner === row.asked_by
  const byAdmin = row.approver_kind === 'admins'
  const failed = { failCode: row.state === 'failed' ? row.error_code : null, failReason: row.state === 'failed' ? failedForAgent(row.result_json) : row.state === 'needs_check' ? missed : null }
  const part = row.state === 'needs_check' ? null : shortfallForAgent(row, missed) ?? partForAgent(row.state, row.result_json)
  if (row.state !== 'sent' || row.result_json === null) return { result: null, toolError: false, answerId: null, ...failed, part, readable, changeNote: row.change_note, byAdmin }
  const sent = JSON.parse(row.result_json) as { ref?: string; result?: unknown; toolError?: unknown }
  const answered = row.operation === MEMBERS_APPROVE_OPERATION && typeof sent.result === 'string' && readable
  return { result: sent.ref ?? null, toolError: sent.toolError === true, answerId: answered ? row.id : null, ...failed, part, readable, changeNote: row.change_note, byAdmin }
}

/**
 * What came of a called-off action, in the sentence the resume turn's note opens with (prompt/actions.ts `ACTION_TEXTS`),
 * without what follows it there: the note says to carry on with the task, which the person ended. `steps`: a whole fix's.
 * One still waiting names its approval, so the agent can look at it before it asks again. A change its approver asked for
 * is said with it (`laterWait`: as `changeAskedWords`').
 */
function cameOf(row: OutboxActionRow, steps: readonly StepRow[] | null, owner: string, laterWait: boolean, missed: string | null = null): string {
  const { result, toolError, failCode, failReason, part, readable, changeNote, byAdmin } = resumeFacts(row, owner, missed)
  const title = storedTitle(row, steps)
  const came = part !== null ? 'was only partly done'
    : outcome(row.state, result, toolError, failReason === null ? failCode : null, row.operation === OWN_OPERATION, byAdmin).replace(`. ${ORDER_NEXT}`, '')
      + (row.state === 'waiting' && readable ? ` (approval_id: ${row.id})` : '')
  return steps !== null && (row.state === 'sent' || row.state === 'failed')
    ? `A fix you asked for as one card has a result: "${title}". ${stepsWords(steps, readable ? row.id : null)}`
    : [`An action you asked for earlier has a result: "${title}" ${came}.`, failReason, nowReadsForAgent(row, steps), part, changeNote === null ? null : changeAskedWords(changeNote, laterWait)].filter(w => w !== null).join(' ')
}

export const owedWords = (...of: Parameters<typeof cameOf>): string => inLine(withoutCallAgain(cameOf(...of)))

export interface AsksDeps {
  texts: ActionTexts
  /** Route 29's settings for the asking turn's picker id, read now (as a job's continuation, compose.ts `jobDeps`). */
  settings(pickerId: string): Promise<JobTurnSettings | { refused: 'model_off' | 'invalid' }>
  /**
   * The settings a routine's turn in this chat would run on (a system routine's floor included), else the brand's
   * default (its Default model), for a resume whose asking turn is gone or whose model is off now. Refused: no model is
   * usable at all.
   */
  defaultSettings(chatId: string): Promise<JobTurnSettings | { refused: unknown }>
}

/**
 * Whether any write operation on the ceiling is enabled for the brand, or its stock was read, so a purchase order can be
 * made: the turn's start then carries `actions: true`. A stale row for the connected tools' write (it has none) doesn't count.
 */
export async function actionsOn(db: D1Database): Promise<boolean> {
  const rows = await all<{ operation: string }>(db, stmt(`SELECT operation FROM permission_ceiling WHERE enabled = 1 UNION ALL SELECT '${OWN_OPERATION}' WHERE ${ORDERS_ON}`))
  return rows.some(r => r.operation === OWN_OPERATION || isCeilingOperation(r.operation))
}

// ---------- the object's tables ----------

export function createAskTables(sql: SqlStorage): void {
  // No person key: actions, turns and chats by id. Pruned by the sweep after `ASKS_KEEP_MS`.
  sql.exec(`CREATE TABLE IF NOT EXISTS ask_waits (action_id TEXT PRIMARY KEY, turn_id TEXT NOT NULL, started_at_ms INTEGER NOT NULL,
    until_ms INTEGER NOT NULL, finished INTEGER NOT NULL DEFAULT 0, delivered INTEGER NOT NULL DEFAULT 0)`)
  sql.exec('CREATE INDEX IF NOT EXISTS ask_waits_turn ON ask_waits(turn_id, finished)')
  sql.exec(`CREATE TABLE IF NOT EXISTS ask_parts (turn_id TEXT NOT NULL, action_id TEXT NOT NULL, at_ms INTEGER NOT NULL,
    PRIMARY KEY (turn_id, action_id))`)
  sql.exec('CREATE TABLE IF NOT EXISTS ask_seen (action_id TEXT PRIMARY KEY, rev INTEGER NOT NULL, at_ms INTEGER NOT NULL)')
  createOwedTable(sql)
}

/** The core's parts the asks use (core.ts). */
export type AsksCore = Pick<AgentCore, 'turn' | 'isPaused' | 'chatEvent' | 'askPart' | 'submitTurn' | 'changed' | 'approvalChanged'>

export interface AsksParts {
  sql: SqlStorage
  scheduler: Scheduler
  db: D1Database
  core: AsksCore
  deps: AsksDeps
  now: () => number
}

/** The refusals of a submit that pass by themselves: the turn is sent again later (a check-back's too, check-back.ts). */
export const RETRY_REFUSALS: ReadonlySet<string> = new Set(['paused', 'draining', 'queue_full', 'budget_busy', 'waiting_answer'])

/** BrandAgent's side of N14. Stateless: everything lives in the object's SQLite and in D1, so one is built per call. */
export class Asks {
  private readonly p: AsksParts
  constructor(p: AsksParts) { this.p = p }

  turnLive(turnId: string): boolean {
    const t = this.p.core.turn(turnId)
    return t !== null && t.fenced === 0 && (t.state === 'live' || t.state === 'starting')
  }

  /** Live, and not stopped by its person: a stopped turn stays live until its runner lets go (as invocations.ts `admitAction`). */
  turnWanted(turnId: string): boolean {
    return this.turnLive(turnId) && this.p.core.turn(turnId)!.person_stop === 0
  }

  /** N14's `admitAction`, one synchronous step (invocations.ts). */
  admit(turnId: string, tool: string, inputSha256: string): Admitted | { refused: AdmitRefusal } {
    const { sql, core } = this.p
    return admitAction(sql, {
      turn: core.turn(turnId), paused: core.isPaused(),
      removed: id => sql.exec("SELECT 1 FROM authority WHERE kind = 'member' AND id = ?", id).toArray().length > 0,
    }, tool, inputSha256)
  }

  /**
   * A request made or found an action for this turn: the turn's `ask` part (once per action) and the chat's
   * `action.updated` (the deliver task, now). Answers whether the part was added.
   */
  noted(turnId: string, actionId: string): boolean {
    const { sql } = this.p
    const now = this.p.now()
    let added = false
    const fresh = sql.exec('INSERT INTO ask_parts (turn_id, action_id, at_ms) VALUES (?, ?, ?) ON CONFLICT DO NOTHING RETURNING action_id', turnId, actionId, now).toArray()
    if (fresh.length > 0) {
      added = this.p.core.askPart(turnId, actionId)
      if (!added) sql.exec('DELETE FROM ask_parts WHERE turn_id = ? AND action_id = ?', turnId, actionId)
    }
    // Filed just after a Stop: owed from now, so a turn that starts before it settles hears of it.
    const t = this.p.core.turn(turnId)
    if (t !== null && actionOff(sql, actionId, { turnId, jobId: t.job_id })) owe(sql, t.chat_id, actionId, now)
    this.changed(actionId)
    return added
  }

  /**
   * When a run (`r_…`) or a turn (`t_…`) asked a person: each card and each question once, by its first part in the stream
   * (kept as long as the run's steps are). A change that needed nobody (Always allow) has a part too, so the actions' own
   * verdicts tell them apart.
   */
  async askedIn(id: string): Promise<number[]> {
    const { sql, db } = this.p
    const of = id.startsWith('r_') ? { runId: id, turnId: null } : { runId: this.p.core.turn(id)?.run_id ?? null, turnId: id }
    if (of.runId === null) return []
    const parts = sql.exec<{ action_id: string | null; at_ms: number }>(
      `SELECT json_extract(json, '$.part.actionId') AS action_id, MIN(at_ms) AS at_ms FROM events
       WHERE run_id = ?1 AND json_extract(json, '$.type') = 'part' AND json_extract(json, '$.part.type') IN ('ask', 'question') AND (?2 IS NULL OR json_extract(json, '$.turnId') = ?2)
       GROUP BY json_extract(json, '$.part.actionId'), json_extract(json, '$.part.questionId')`, of.runId, of.turnId).toArray()
    const actions = parts.flatMap(p => (p.action_id === null ? [] : [p.action_id]))
    const asked = actions.length === 0 ? [] : await all<{ id: string }>(db, stmt("SELECT id FROM outbox_actions WHERE verdict <> 'run' AND id IN (SELECT value FROM json_each(?))", JSON.stringify(actions)))
    const ids = new Set(asked.map(a => a.id))
    return parts.filter(p => p.action_id === null || ids.has(p.action_id)).map(p => p.at_ms).sort((a, b) => a - b)
  }

  /** An action may have changed (a route, the egress, the dispatcher, the sweep): its deliver task, due now. */
  changed(actionId: string): void {
    this.p.scheduler.schedule({ id: deliverTaskId(actionId), kind: DELIVER_KIND, dueAtMs: this.p.now() })
  }

  /** A waiter starts. Refused when the turn isn't live, or already holds `MAX_WAITS_PER_TURN` live waits. */
  beginWait(turnId: string, actionId: string): AskWaitAnswer {
    const { sql } = this.p
    const now = this.p.now()
    // One live waiter per action: a second (a replay of the same call) doesn't wait, and leaves the report to the first.
    const live = sql.exec<{ action_id: string }>('SELECT action_id FROM ask_waits WHERE action_id = ? AND finished = 0 AND until_ms > ?', actionId, now).toArray()
    if (live.length > 0) return { wait: false, why: 'already_waiting' }
    if (!this.turnLive(turnId)) return { wait: false, why: 'turn_not_live' }
    const held = sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM ask_waits WHERE turn_id = ? AND finished = 0 AND until_ms > ?', turnId, now).one().n
    if (held >= MAX_WAITS_PER_TURN) return { wait: false, why: 'busy' }
    const untilMs = now + WAIT_MAX_MS + WAIT_AFTER_APPROVAL_MS + WAIT_MARGIN_MS
    sql.exec(
      `INSERT INTO ask_waits (action_id, turn_id, started_at_ms, until_ms) VALUES (?, ?, ?, ?)
       ON CONFLICT (action_id) DO UPDATE SET turn_id = excluded.turn_id, started_at_ms = excluded.started_at_ms, until_ms = excluded.until_ms,
         finished = 0, delivered = 0`,
      actionId, turnId, now, untilMs,
    )
    return { wait: true, untilMs }
  }

  /** A waiter returned: `delivered` when it returned the action's final result inline. Its deliver task runs now. */
  endWait(actionId: string, delivered: boolean): void {
    this.p.sql.exec('UPDATE ask_waits SET finished = 1, delivered = ? WHERE action_id = ?', delivered ? 1 : 0, actionId)
    this.changed(actionId)
  }

  private wait(actionId: string): WaitRecord | null {
    const w = this.p.sql.exec<{ until_ms: number; finished: number; delivered: number }>(
      'SELECT until_ms, finished, delivered FROM ask_waits WHERE action_id = ?', actionId).toArray()[0]
    return w ? { untilMs: w.until_ms, finished: w.finished === 1, delivered: w.delivered === 1 } : null
  }

  /**
   * `storeFinal`'s hook (core.ts `addFinalHook`): a turn that proposed a write gets its turn-end task. A resume turn
   * cancelled before it started for a passing cause gets its action's deliver task, which sends the next try.
   */
  onTurnFinal(t: { turn_id: string; source?: string | null; state?: string; cancel_why?: string | null; client_key?: string }): void {
    if (t.source === 'action' && t.state === 'cancelled' && t.cancel_why != null && RESUME_AGAIN.has(t.cancel_why)) {
      const k = t.client_key === undefined ? null : resumeKeyParts(t.client_key)
      // The next try waits RESUME_RETRY_MS: a pool that refuses at once must not burn every try in a moment (#454 review).
      if (k) this.p.scheduler.schedule({ id: deliverTaskId(k.actionId), kind: DELIVER_KIND, dueAtMs: this.p.now() + RESUME_RETRY_MS })
    }
    if (!turnProposed(this.p.sql, t.turn_id)) return
    this.p.scheduler.ensure({ id: turnEndTaskId(t.turn_id), kind: TURN_END_KIND, dueAtMs: this.p.now() })
  }

  /**
   * The `ask-turn-end:<turnId>` task: N14's flip for a turn that didn't end `done`, then each of its actions delivered.
   * Its actions are the ones it made (`outbox_actions.turn_id`) and the ones it asked about or waited on (its `ask` parts
   * and waits): a card first made in an earlier turn and asked again in this one is this turn's to report.
   */
  async turnEnded(turnId: string): Promise<void> {
    const t = this.p.core.turn(turnId)
    const made = (await all<{ id: string }>(this.p.db, stmt('SELECT id FROM outbox_actions WHERE turn_id = ?', turnId))).map(r => r.id)
    const asked = this.p.sql.exec<{ action_id: string }>(
      'SELECT action_id FROM ask_parts WHERE turn_id = ? UNION SELECT action_id FROM ask_waits WHERE turn_id = ?', turnId, turnId).toArray().map(r => r.action_id)
    const ids = [...new Set([...made, ...asked])]
    // Never a turn the server cut (`fenced`, the gate's spend limit too): a result on its way in may not have been saved.
    const savedAtLimit = t !== null && t.outcome === 'failed' && (t.failure === 'max_turns' || t.failure === 'turn_budget')
      && t.fenced === 0 && t.saw_checkpoint === 1 && t.mirror_error === 0
    await turnEndedReports(d1Reports(this.p.db), ids, t?.outcome ?? null, id => savedAtLimit && this.wait(id)?.delivered === true)
    for (const id of ids) this.changed(id)
  }

  /**
   * The `action-deliver:<id>` task: for a new revision, the chat's `action.updated` and the sockets' notice, then the
   * report. Every change to an action reaches this task (a route or a tool through `changed`, the send task through
   * `withDelivery`, anything else through the sweep), so their routes and tools declare none of their own, and a pass
   * that finds the revision already seen sends nothing.
   */
  async deliver(actionId: string): Promise<TaskResult> {
    const { sql, db } = this.p
    const now = this.p.now()
    const row = await cardRow(db, actionId)
    if (!row) return { done: true }
    if (row.id !== actionId) {
      // A step of a whole fix: its card is what changed.
      this.changed(row.id)
      return { done: true }
    }
    const seen = sql.exec<{ rev: number }>('SELECT rev FROM ask_seen WHERE action_id = ?', actionId).toArray()[0]
    if (!seen || seen.rev < row.rev) {
      // What an answer or a stop left over waits on a new card, which nothing else says is there. Read before this revision
      // counts as seen, so a read that fails is made again.
      const left = row.kind === 'batch' ? await all<{ id: string }>(db, stmt('SELECT DISTINCT action_id AS id FROM outbox_items WHERE moved_from = ?', row.id)) : []
      this.p.core.chatEvent(row.chat_id, { type: 'action.updated', actionId: row.id, rev: row.rev, state: row.state })
      sql.exec('INSERT INTO ask_seen (action_id, rev, at_ms) VALUES (?, ?, ?) ON CONFLICT (action_id) DO UPDATE SET rev = excluded.rev, at_ms = excluded.at_ms', actionId, row.rev, now)
      // `permissions`: an answer may have granted "Always allow", and a pause or a limit may have revoked one.
      // `notifications`: the outbox's bell notices (a lapsed card, a send that needs a check) are written with a card's change.
      this.p.core.changed(['approvals', 'problems', 'activity', 'permissions', 'notifications'], null, row.chat_id)
      this.p.core.approvalChanged(row)
      // From here on the day's summary follows its cards. What was handled while it was being sent is shown at once.
      if (row.chat_id === SUMMARY_CHAT && row.state === 'sent' && row.tool_use_id !== null) followSummary(this.p.scheduler, row.tool_use_id, now)
      for (const r of left) this.changed(r.id)
    }
    // A list that gains an item keeps its revision, and its card in Slack has to show the item before a yes can cover it.
    if ((!seen || seen.rev < row.rev || (row.kind === 'batch' && row.state === 'waiting')) && inSlack(sql, row.chat_id)) {
      this.p.scheduler.schedule({ id: slackCardTask(row.id), kind: SLACK_CARD_KIND, dueAtMs: now, payload: { tries: 0 } })
    }
    // The bell's notices that said this card waited turn read once it doesn't: every pass, so a retry finishes one that failed.
    if (await settleActionNotices(db, row, now)) this.p.core.changed(['notifications'], null)
    // The same for one its asker never noted. Once final, `gone` says so.
    if (!isFinal(row.state)) this.calledOff({ id: row.id, state: row.state, report: row.report, turnId: row.turn_id, chatId: row.chat_id, askedBy: row.asked_by, jobId: row.job_id })
    const r = await deliverReport({
      store: d1Reports(db), nowMs: now,
      turnLive: id => this.turnLive(id),
      wait: id => this.wait(id),
      gone: rr => this.gone(rr),
      submitResume: rr => this.submitResume(rr, row),
    }, actionId)
    if (r.outcome !== 'not_final' && r.outcome !== 'waiting_turn') console.log({ event: 'action_report', actionId, outcome: r.outcome })
    if (r.retryAtMs !== undefined) this.p.scheduler.schedule({ id: deliverTaskId(actionId), kind: DELIVER_KIND, dueAtMs: r.retryAtMs })
    return { done: true }
  }

  /** Route 49's reset (core.ts `addSessionResetHook`): the results its damaged session held back (`parked`) are delivered now. */
  onSessionReset(chatId: string): void {
    for (const r of this.p.sql.exec<{ action_id: string }>(
      'SELECT DISTINCT p.action_id FROM ask_parts p JOIN turns t ON t.turn_id = p.turn_id WHERE t.chat_id = ?', chatId).toArray()) this.changed(r.action_id)
  }

  /**
   * The job whose task the result carries on: the newest asking turn's that isn't called off. The action's own job is the
   * one its first asking turn was in; a job's root turn asks before it becomes the job, so its actions name none, and the
   * turn's own job stands in, or the job that turn was itself a resume of.
   */
  private jobOf(row: ReportRow): string | null {
    const asking = askersOf(this.p.sql, row.id, row).find(t => !turnOff(this.p.sql, t))
    if (asking === undefined) return row.jobId
    return (asking.turn_id === row.turnId ? row.jobId : null) ?? asking.job_id ?? asking.asked_job_id
  }

  /**
   * Whether the person ended the task the action was asked in: then no turn is started, and the chat's next one is told.
   * "Change something" pressed since is a new request, with a new card promised, so it does start its turn (`resumeText`).
   */
  private calledOff(row: ReportRow): boolean {
    if (!actionOff(this.p.sql, row.id, row)) {
      unowe(this.p.sql, row.id)
      return false
    }
    owe(this.p.sql, row.chatId, row.id, this.p.now())
    return !this.sentBackSince(row)
  }

  private sentBackSince(row: ReportRow): boolean {
    const at = calledOffAt(this.p.sql, row.id)
    return row.changeAtMs !== undefined && at !== null && row.changeAtMs > at
  }

  /** No one to tell: the chat deleted or not there, the asker no longer an active member, or the task called off. */
  private async gone(row: ReportRow): Promise<boolean> {
    const chat = await first<{ deleted_at_ms: number | null }>(this.p.db, stmt('SELECT deleted_at_ms FROM chats WHERE id = ?', row.chatId))
    if (!chat || chat.deleted_at_ms !== null) return true
    const asker = await first<{ status: string; kind: string }>(this.p.db, stmt('SELECT status, kind FROM members WHERE id = ?', row.askedBy))
    if (!asker || asker.status !== 'active' || asker.kind !== 'person') return true
    return this.calledOff(row)
  }

  /**
   * The resume turn: by the chat's owner, priority `next`, key `act_<id>`, `source: 'action'`, the asking turn's model and effort.
   * The asking turn's row gone (pruned, or never in this object): the chat's owner and the brand's default model. Its
   * model off now: the brand's default model. A chat this object never ran has no owner here: gone. No usable model at
   * all: tried again later.
   */
  private async submitResume(row: ReportRow, full: OutboxActionRow): Promise<'submitted' | 'retry' | 'parked' | 'gone'> {
    const asking = row.turnId === null ? null : this.p.core.turn(row.turnId)
    const owner = asking?.owner_id
      ?? this.p.sql.exec<{ owner_id: string }>('SELECT owner_id FROM chat_state WHERE chat_id = ?', row.chatId).toArray()[0]?.owner_id
    if (owner === undefined) return 'gone'
    let settings = asking ? await this.p.deps.settings(asking.picker_id) : null
    if (settings === null || 'refused' in settings) {
      const fallback = await this.p.deps.defaultSettings(row.chatId)
      if ('refused' in fallback) {
        console.error({ event: 'action_resume_no_model', actionId: row.id })
        return 'retry'
      }
      settings = fallback
    } else settings = asStarted(settings, asking!)
    const next = this.resumeTry(row)
    if ('done' in next) return next.done
    // Called off since the resume was claimed (a try held back by a pause or a damaged session).
    if (this.calledOff(row)) return 'gone'
    // A message's turn was told of the change this would draft: it is drafted once, there or here.
    const elsewhere = toldBy(this.p.sql, row.id)
    if (elsewhere !== null) return elsewhere === 'held' ? 'gone' : 'retry'
    const n = next.n
    const text = await this.resumeText(full, owner, actionOff(this.p.sql, row.id, row))
    const turn: SubmitTurn = {
      chatId: row.chatId, by: { kind: owner === SYSTEM_MEMBER_ID ? 'service' : 'person', memberId: owner },
      model: settings.model, pickerId: settings.pickerId, effort: settings.effort, sideModel: settings.sideModel,
      maxTurns: settings.maxTurns, webFetchDomains: settings.webFetchDomains, webSearch: settings.webSearch,
      ...(settings.webFetchOn === undefined ? {} : { webFetchOn: settings.webFetchOn }),
      // The resume carries on the asking turn's request, so its calls join the same trace.
      ...(asking?.request_id ? { requestId: asking.request_id } : {}),
      // The connections the person switched off for the asking message stay off for its resume.
      input: {
        clientTurnKey: resumeKey(row.id, n), text, priority: 'next',
        model: settings.pickerId, attachments: [], ...connectionsOffFrom(asking?.connections_off_json ?? null),
      },
    }
    let answer: SendTurnResult | Refusal
    try {
      // The job it is the tail of (jobs/rules.ts: a spent job's tail starts no job, however many resumes it runs through).
      answer = await this.p.core.submitTurn(turn, { source: 'action', askedJobId: this.jobOf(row), admitIf: () => !this.calledOff(row) && toldBy(this.p.sql, row.id) === null })
    } catch (err) {
      console.error({ event: 'action_resume_failed', actionId: row.id, error: safeError(err) })
      return 'retry'
    }
    if (!('refused' in answer)) return 'submitted'
    // A Stop or a Cancel landed while it was being submitted.
    if (this.calledOff(row)) return 'gone'
    if (toldBy(this.p.sql, row.id) !== null) return 'retry'
    const { code, reason } = answer.refused
    if (reason !== undefined && RETRY_REFUSALS.has(reason)) return 'retry'
    if (reason === 'session_damaged') return 'parked'
    if (code === 'not_found' || code === 'forbidden') return 'gone'
    console.error({ event: 'action_resume_refused', actionId: row.id, code, reason: reason ?? null })
    return 'gone'
  }

  /**
   * What a turn's start says of the changes the person's Stop or Cancel called off, and of the cards taken back, after its own
   * lines (`context`): no turn was started for them, so the agent hears here that one went out, was declined, failed or needs a check. Each
   * is told once it has settled, by the first turn whose session keeps it; one that still waits, is on its way out or needs
   * a check is told as that at every start until then, so a Retry doesn't make it again. Settled ones are said first; one
   * that doesn't fit waits for the next turn, and those still open are counted. '' when nothing is owed.
   */
  async owedLine(t: TurnRow, context: string): Promise<string> {
    const { sql, db } = this.p
    // One whose result never reached its turn goes first: the agent may have read the others before it was stopped.
    const read = (id: string) => (this.wait(id)?.delivered === true ? 1 : 0)
    const owed = owedIn(sql, t.chat_id).sort((a, b) => read(a) - read(b))
    if (owed.length === 0) return ''
    const off = (row: OutboxActionRow) => actionOff(sql, row.id, { turnId: row.turn_id, jobId: row.job_id })
    const found: { row: OutboxActionRow; words: string }[] = []
    try {
      const rows = new Map((await cardRows(db, ['c.id IN (SELECT value FROM json_each(?))'], [JSON.stringify(owed)], owed.length)).map(r => [r.id, r]))
      for (const id of owed) {
        const row = rows.get(id)
        if (row === undefined || this.heard(row)) { markTold(sql, id, ''); continue }
        const of = await this.owedOf(row, t.owner_id)
        found.push({ row, words: takenBack(row) && !off(row) ? takenBackWords(storedTitle(row, of[1])) : owedWords(...of) })
      }
    } catch (err) {
      // Still owed: the next turn's start reads them again.
      console.error({ event: 'turn_owed_unread', turnId: t.turn_id, error: safeError(err) })
      return ''
    }
    // Stopped, paused or claimed again during the reads: nothing was told.
    const now = this.p.core.turn(t.turn_id)
    if (now === null || now.gen !== t.gen || now.state !== 'starting') return ''
    // One step from here to the marks, so no draft's turn is admitted between. Left out: one asked for again since by a turn
    // that will get its result, or sent back for a change that a turn of its own drafts.
    const due = found.filter(({ row }) => (takenBack(row) || off(row))
      && !this.triesOf(row.chat_id, row.id).some(x => x.state !== 'ended' && x.state !== 'cancelled'))
      .map(({ row, words }) => ({ id: row.id, words, settled: isFinal(row.state) }))
    const prompt = composeTurnPrompt({ text: t.text, quote: t.quote ?? undefined, attachments: JSON.parse(t.attachments_json) as StoredAttachment[], context })
    const { line, told } = fitOwed(due, PROMPT_MAX_CHARS - prompt.length)
    for (const id of told) markTold(sql, id, t.turn_id)
    return line
  }

  /** The agent has the called-off action's end already: a turn that finished read it, or a turn of its own told it and kept it. */
  private heard(row: OutboxActionRow): boolean {
    if (row.report === 'resume') return this.triesOf(row.chat_id, row.id).some(t => t.held_prompt === 1 && t.mirror_error === 0)
    if (row.report !== 'tool') return false
    const w = this.p.sql.exec<{ turn_id: string }>('SELECT turn_id FROM ask_waits WHERE action_id = ?', row.id).toArray()[0]
    const outcome = w === undefined ? null : this.p.core.turn(w.turn_id)?.outcome
    return outcome === 'done' || outcome === 'failed'
  }

  /** What came of the action, as a turn is told it when the note's own text, which carries the task on, doesn't fit. */
  private async owedOf(row: OutboxActionRow, owner: string): Promise<Parameters<typeof cameOf>> {
    return [row, row.group_id === null ? null : await stepsOfOne(this.p.db, row.group_id), owner, row.change_note !== null && await laterItemsWait(this.p.db, row, this.p.now()), await batchMissed(this.p.db, row)]
  }

  /** The resume turn's words: `off`, only the change asked for since the person ended the task. Else the action's outcome, or once any step of a whole fix ran, every step's; then, once, what its fix came to. */
  private async resumeText(row: OutboxActionRow, owner: string, off: boolean): Promise<string> {
    const { db, deps: { texts } } = this.p
    if (off) return `${JOB_NOTE_PREFIX} ${withoutCallAgain(cameOf(...await this.owedOf(row, owner)))}`
    const facts = resumeFacts(row, owner, await batchMissed(db, row))
    const card = JSON.parse(row.card_json) as StoredCard
    const now = this.p.now()
    const owed = await this.owedOf(row, owner)
    if (mayCallAgain(row, owed[1])) return `${JOB_NOTE_PREFIX} ${cameOf(...owed)} If the task it was part of isn't finished, carry on with it now, without asking: nobody may be watching this chat. Then tell the person in a sentence or two what happened, in plain words.${await fixResumeNote(db, row, now)}`
    if (row.group_id === null) return texts.result({ title: card.title, lines: card.lines, state: row.state, ...facts, laterWait: await laterItemsWait(db, row, now), order: row.operation === OWN_OPERATION }) + await fixResumeNote(db, row, now)
    const steps = await stepsOfOne(db, row.group_id)
    const cards = steps.map(s => JSON.parse(s.card_json) as StoredCard)
    const title = stepsTitle(steps.length, cards.map(c => c.label))
    const words = row.state === 'sent' || row.state === 'failed' ? texts.steps({ title, steps, cardId: facts.readable ? row.id : null })
      : texts.result({ title, lines: cards.map(c => c.title), state: row.state, ...facts, laterWait: false })
    // A step that went out may have changed a record, whatever its card came to.
    return words + await fixResumeNote(db, { chat_id: row.chat_id, state: steps.some(s => s.state === 'sent') ? 'sent' : row.state }, now)
  }

  /** Every try of the action's resume turn. */
  private triesOf(chatId: string, actionId: string) {
    return this.p.sql.exec<{ client_key: string; state: string; cancel_why: string | null; held_prompt: number; mirror_error: number }>(
      'SELECT client_key, state, cancel_why, held_prompt, mirror_error FROM turns WHERE chat_id = ? AND (client_key = ? OR client_key LIKE ?)',
      chatId, resumeKey(actionId), `${resumeKey(actionId)}-%`).toArray()
      .flatMap(t => { const k = resumeKeyParts(t.client_key); return k && k.actionId === actionId ? [{ ...t, n: k.n }] : [] })
  }

  /**
   * Which try of the resume turn to submit: the first, or the next once the last was cancelled before it started for a
   * passing cause. A last try that is queued, ran or ended is never submitted again (`submitted`: its key could meet a
   * changed text and be refused `key_reused`, #454 review); one cancelled for a final cause, or `MAX_RESUME_TRIES` used up
   * (logged loud), is `gone`. A try cancelled because the pool was full doesn't count toward the limit.
   */
  private resumeTry(row: ReportRow): { n: number } | { done: 'submitted' | 'gone' } {
    const tries = this.triesOf(row.chatId, row.id)
    const last = tries.reduce<(typeof tries)[number] | null>((a, t) => (a === null || t.n > a.n ? t : a), null)
    if (last === null) return { n: 0 }
    if (last.state !== 'cancelled') return { done: 'submitted' }
    if (last.cancel_why === null || !RESUME_AGAIN.has(last.cancel_why)) return { done: 'gone' }
    const counted = tries.filter(t => !(t.state === 'cancelled' && t.cancel_why === 'pool_full')).length
    if (counted >= MAX_RESUME_TRIES) {
      console.error({ event: 'action_resume_given_up', actionId: row.id, tries: counted })
      return { done: 'gone' }
    }
    return { n: last.n + 1 }
  }

  /**
   * The asks sweep (seeded, every minute): every action changed since the last pass gets its deliver task (a change
   * made outside this object, by a route or the outbox's sweep, that no one told the object about), and old records go.
   */
  async sweep(): Promise<void> {
    const { sql, db } = this.p
    const now = this.p.now()
    // The cursor is (updated_at_ms, id). A full page moves it exactly past its last row; a short page leaves it
    // `ASKS_SWEEP_OVERLAP_MS` behind that row's time, so a row written later in the same millisecond (with a smaller id)
    // is read on the next pass. A row read twice gets its (idempotent) deliver task twice.
    const flag = (key: string) => sql.exec<{ value: number | string }>('SELECT value FROM flags WHERE key = ?', key).toArray()[0]?.value
    const atMs = Number(flag('asks_cursor_ms') ?? 0)
    const afterId = String(flag('asks_cursor_id') ?? '')
    const rows = await all<{ id: string; updated_at_ms: number }>(db, stmt(
      'SELECT id, updated_at_ms FROM outbox_actions WHERE (updated_at_ms, id) > (?, ?) ORDER BY updated_at_ms, id LIMIT ?',
      atMs, afterId, ASKS_SWEEP_PAGE))
    for (const r of rows) this.changed(r.id)
    const last = rows.at(-1)
    if (last) {
      // The overlap only while the last row is recent: once it is `ASKS_SWEEP_OVERLAP_MS` old nothing can still be written
      // at its time, so the cursor moves exactly past it and the last rows aren't scheduled again every pass.
      const exact = rows.length === ASKS_SWEEP_PAGE || last.updated_at_ms <= now - ASKS_SWEEP_OVERLAP_MS
      const nextMs = exact ? last.updated_at_ms : Math.max(atMs, last.updated_at_ms - ASKS_SWEEP_OVERLAP_MS)
      const nextId = exact ? last.id : nextMs === atMs ? afterId : ''
      sql.exec("INSERT INTO flags (key, value) VALUES ('asks_cursor_ms', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", nextMs)
      sql.exec("INSERT INTO flags (key, value) VALUES ('asks_cursor_id', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", nextId)
    }
    // Final actions nobody has reported yet (`later`, or NULL): each pass gives them their deliver task again, so a row
    // whose task was lost is still reported. Each
    // delivery moves the row on (`resume` or `none`), or waits on its live turn, so the set drains. A whole fix whose
    // first step ended is none of these while another of its steps is open: it has nothing to report yet. The first line of
    // the WHERE is word for word the index's (0950): `state IN` the final ones would read every finished row instead.
    const unreported = await all<{ id: string }>(db, stmt(
      `SELECT id FROM outbox_actions WHERE state NOT IN ('waiting', 'approved', 'sending', 'needs_check') AND (report IS NULL OR report = 'later')
         AND NOT EXISTS (SELECT 1 FROM outbox_actions gs WHERE gs.group_id = outbox_actions.id AND gs.final_at_ms IS NULL)
       ORDER BY updated_at_ms, id LIMIT ?`, ASKS_SWEEP_PAGE))
    for (const r of unreported) this.changed(r.id)
    pruneInvocations(sql, now)
    sql.exec('DELETE FROM ask_waits WHERE until_ms < ?', now - ASKS_KEEP_MS)
    sql.exec('DELETE FROM ask_parts WHERE at_ms < ?', now - ASKS_KEEP_MS)
    sql.exec('DELETE FROM ask_seen WHERE at_ms < ?', now - ASKS_KEEP_MS)
    pruneOwed(sql, now - ASKS_KEEP_MS)
  }
}

// ---------- the tasks (tasks/index.ts) ----------

/** The asks of a task's object: the context's core (task-ops.ts sets `agent` to the AgentCore) and compose.ts's deps. */
function asksOf(ctx: TaskContext): Asks {
  return new Asks({ sql: ctx.sql, scheduler: ctx.scheduler, db: ctx.env.DB, core: ctx.agent as unknown as AsksCore, deps: asksDeps(ctx.env), now: () => ctx.nowMs })
}

export const actionDeliver: TaskHandler = async (task: DueTask, ctx: TaskContext) =>
  asksOf(ctx).deliver(task.id.slice(DELIVER_KIND.length + 1))

export const askTurnEnd: TaskHandler = async (task: DueTask, ctx: TaskContext) => {
  await asksOf(ctx).turnEnded(task.id.slice(TURN_END_KIND.length + 1))
  return { done: true }
}

export const asksSweep: TaskHandler = withSeed(async (task: DueTask, ctx: TaskContext) => {
  bookNext(ctx.scheduler, task, ctx.nowMs + ASKS_SWEEP_EVERY_MS)
  await asksOf(ctx).sweep()
  ctx.scheduler.schedule({ id: task.id, kind: ASKS_SWEEP_KIND, dueAtMs: ctx.nowMs + ASKS_SWEEP_EVERY_MS })
  // The connections' copy on the sweep, at most every 5 minutes; it never fails the sweep.
  await sweepToolConnections(ctx.sql, ctx.env, ctx.nowMs, lists => ctx.agent.changed(lists, null))
  return { done: true }
}, { id: ASKS_SWEEP_KIND })

/** The outbox's send task, then its action's delivery (the result reaches the chat and the agent without the sweep's wait). */
export const withDelivery = (send: (task: DueTask, ctx: TaskContext, delivered: () => void) => Promise<TaskResult>): TaskHandler => async (task, ctx) => {
  const actionId = task.id.slice(task.id.indexOf(':') + 1)
  const deliver = () => ctx.scheduler.schedule({ id: deliverTaskId(actionId), kind: DELIVER_KIND, dueAtMs: ctx.nowMs })
  const r = await send(task, ctx, deliver)
  deliver()
  return r
}
