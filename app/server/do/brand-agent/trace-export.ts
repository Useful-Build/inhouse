// What a turn's Langfuse trace is built from (trace/turn-spans.ts), read once its money is settled (gate.ts `settled`):
// by then the answer was sent, every model call closed (the egress sent each one's generation), and every tool step
// that will get its result here has it.
//
// The rule that gates it: only a turn whose start hold landed (`turns.reserved = 2`) is exported. That turn has a
// `usage_turns` row in D1, which is how the delete job (trace/retention.ts) finds its trace after 90 days; a refused
// reserve (`cap_reached`, `job_budget`, `budget_busy`) writes no row, so a trace sent for it could never be deleted.
//
// The BrandAgent's own rows are read in the caller's synchronous step; D1 (the person's name, the write approvals) after.
// A D1 read that fails leaves its part out and logs once, so the rest of the trace still goes.
import { approvalParentKey, approvalSpan } from '../../trace/turn-spans.ts'
import type { ApprovalFact, HookFact, StepFact, TurnFacts } from '../../trace/turn-spans.ts'
import type { TraceSpan } from '../../trace/langfuse.ts'
import { safeError } from '../../safe-error.ts'
import { CUSTOMER_DETAILS_LEFT_OUT, READ_CUSTOMER_DETAILS } from '../../db/customer-reads.ts'
import { parkedTurnIdOf } from './core-shared.ts'
import type { Resume } from './core-shared.ts'
import type { TurnTiming } from '../../../shared/contract/runs.ts'

interface TurnRead {
  [k: string]: SqlStorageValue
  turn_id: string; run_id: string; chat_id: string; owner_id: string; text: string; model: string
  outcome: string | null; failure: string | null; cancel_why: string | null
  created_at_ms: number; started_at_ms: number | null; ended_at_ms: number | null
  prompt_version: number | null; job_id: string | null; source: string | null; request_id: string | null
  resume_json: string | null; structured_output_json: string | null; reserved: number; start_hold_micro: number
}

interface TraceRow { [k: string]: SqlStorageValue; at_ms: number; json: string; outcome: string | null; error_text: string | null }

/** Most write approvals one turn's trace lists (a turn that asks more is a runaway, and its first ones tell the story). */
const MAX_APPROVALS = 200

export type SettleFacts = Omit<TurnFacts['ledger'], 'reservedMicro'>

/** The outbox row's columns an approval span reads. */
export interface ApprovalRow {
  id: string; turn_id: string | null; tool_use_id: string | null; verdict: string; state: string
  created_at_ms: number; approved_at_ms: number | null; resolved_at_ms: number | null; final_at_ms: number | null; error_code: string | null
}

function approvalOf(a: ApprovalRow): ApprovalFact {
  // Who decided and when: an approval, a person's resolve, or a denial (which only stamps its final time).
  const decided = a.approved_at_ms ?? a.resolved_at_ms ?? (a.state === 'denied' ? a.final_at_ms : null)
  return {
    actionId: a.id, verdict: a.verdict, state: a.state, createdAtMs: a.created_at_ms,
    ...(a.tool_use_id !== null ? { toolUseId: a.tool_use_id } : {}),
    ...(decided !== null ? { decidedAtMs: decided } : {}),
    ...(a.final_at_ms !== null ? { finalAtMs: a.final_at_ms } : {}),
    ...(a.error_code !== null ? { errorCode: a.error_code } : {}),
  }
}

function stepOf(r: TraceRow): StepFact | null {
  const rec = JSON.parse(r.json) as Record<string, unknown>
  if (typeof rec.step !== 'string') return null
  return {
    atMs: r.at_ms, label: rec.step, tool: typeof rec.tool === 'string' ? rec.tool : '',
    ...(typeof rec.id === 'string' ? { toolUseId: rec.id } : {}),
    ...(typeof rec.parent === 'string' ? { parentToolUseId: rec.parent } : {}),
    // The call's real length and its audit's wait, from the runner's timing (core-ingest.ts `toolTimes`).
    ...(typeof rec.ms === 'number' ? { ms: rec.ms } : {}),
    ...(typeof rec.audit_ms === 'number' ? { auditMs: rec.audit_ms } : {}),
    ...(typeof rec.args === 'string' ? { args: rec.args } : {}),
    ...(typeof rec.result === 'string' ? { result: rec.result } : {}),
    ...(r.outcome === 'ok' || r.outcome === 'error' ? { outcome: r.outcome } : {}),
    ...(r.outcome === 'error' && r.error_text !== null && r.error_text !== '' ? { errorText: r.error_text } : {}),
  }
}

/** A step as its timing and outcome only: no arguments, no result, no error text. */
function withoutContent(s: StepFact): StepFact {
  const { args: _args, result: _result, errorText: _errorText, ...rest } = s
  return rest
}

function hookOf(r: TraceRow): HookFact | null {
  const rec = JSON.parse(r.json) as Record<string, unknown>
  if (typeof rec.audit !== 'string' || typeof rec.decision !== 'string') return null
  return {
    atMs: r.at_ms, tool: rec.audit, hook: typeof rec.hook === 'string' ? rec.hook : '', decision: rec.decision,
    ...(typeof rec.id === 'string' ? { toolUseId: rec.id } : {}),
  }
}

const traceRows = (sql: SqlStorage, turnId: string) =>
  sql.exec<TraceRow>('SELECT at_ms, json, outcome, error_text FROM turn_trace WHERE turn_id = ? ORDER BY n', turnId).toArray()

/**
 * The answer's text, as the chat shows it: the turn's own `part` events (a subagent's text is never one); and the
 * timing record its `turn.finished` carries, when it has one.
 */
function answerOf(sql: SqlStorage, runId: string, turnId: string): { answer: string; timing?: TurnTiming } {
  const texts: string[] = []
  let timing: TurnTiming | undefined
  // By the primary key's `run_id` first, as the projection reads it: `turn_id` alone has no index.
  for (const r of sql.exec<{ json: string }>('SELECT json FROM events WHERE run_id = ? AND turn_id = ? ORDER BY seq', runId, turnId).toArray()) {
    const e = JSON.parse(r.json) as { type?: unknown; part?: { type?: unknown; text?: unknown }; timing?: TurnTiming }
    if (e.type === 'part' && e.part?.type === 'text' && typeof e.part.text === 'string') texts.push(e.part.text)
    if (e.type === 'turn.finished' && e.timing !== undefined) timing = e.timing
  }
  return { answer: texts.join('\n\n'), ...(timing === undefined ? {} : { timing }) }
}

/**
 * The turn's facts, or null when it has no trace to send (unknown, or its start hold never landed). Everything from the
 * object's SQLite is read before the first await.
 */
export async function turnTraceFacts(sql: SqlStorage, db: D1Database, turnId: string, ledger: SettleFacts): Promise<TurnFacts | null> {
  const t = sql.exec<TurnRead>('SELECT * FROM turns WHERE turn_id = ?', turnId).toArray()[0]
  if (!t || t.reserved !== 2) return null
  const rows = traceRows(sql, turnId)
  const steps = rows.map(stepOf).filter((s): s is StepFact => s !== null)
  const hooks = rows.map(hookOf).filter((h): h is HookFact => h !== null)
  let resumed: TurnFacts['resumed']
  if (t.resume_json !== null) {
    const resume = JSON.parse(t.resume_json) as Resume
    const parkedTurnId = parkedTurnIdOf(resume.questionId)
    const step = traceRows(sql, parkedTurnId).map(stepOf).find(s => s?.toolUseId === resume.toolUseId)
    if (step) resumed = { parkedTurnId, step }
  }
  const { answer, timing } = answerOf(sql, t.run_id, turnId)

  let memberName: string | undefined
  let approvals: ApprovalFact[] = []
  // A task that read customer details sends its trace without content (the access log says which, db/customer-reads.ts).
  // So does one whose D1 read failed: nothing then says it didn't.
  let bare = true
  try {
    const [member, actions, read] = await db.batch([
      db.prepare('SELECT name FROM members WHERE id = ?').bind(t.owner_id),
      db.prepare(`SELECT id, turn_id, tool_use_id, verdict, state, created_at_ms, approved_at_ms, resolved_at_ms, final_at_ms, error_code
        FROM outbox_actions WHERE turn_id = ? ORDER BY created_at_ms, id LIMIT ?`).bind(turnId, MAX_APPROVALS),
      db.prepare(`SELECT ${READ_CUSTOMER_DETAILS} AS one`).bind(t.chat_id),
    ])
    const name = (member.results[0] as { name: string | null } | undefined)?.name
    if (typeof name === 'string' && name !== '') memberName = name
    approvals = (actions.results as ApprovalRow[]).map(approvalOf)
    bare = (read.results[0] as { one: number } | undefined)?.one !== 0
  } catch (err) {
    console.warn({ event: 'trace_export_partial', turnId, part: 'd1', error: safeError(err) })
  }

  let structuredOutput: unknown
  if (t.structured_output_json !== null) {
    try {
      structuredOutput = JSON.parse(t.structured_output_json)
    } catch {
      structuredOutput = t.structured_output_json
    }
  }
  return {
    turnId, runId: t.run_id, chatId: t.chat_id, memberId: t.owner_id, ...(memberName !== undefined ? { memberName } : {}),
    ...(t.request_id !== null ? { requestId: t.request_id } : {}),
    text: bare ? CUSTOMER_DETAILS_LEFT_OUT : t.text, ...(!bare && answer !== '' ? { answer } : {}), ...(!bare && structuredOutput !== undefined ? { structuredOutput } : {}),
    model: t.model, outcome: t.outcome, failure: t.failure, cancelWhy: t.cancel_why,
    createdAtMs: t.created_at_ms, startedAtMs: t.started_at_ms, endedAtMs: t.ended_at_ms,
    promptVersion: t.prompt_version, jobId: t.job_id, source: t.source,
    ledger: { ...ledger, reservedMicro: t.start_hold_micro },
    steps: bare ? steps.map(withoutContent) : steps, hooks, approvals,
    ...(resumed !== undefined ? { resumed: bare ? { ...resumed, step: withoutContent(resumed.step) } : resumed } : {}), ...(timing !== undefined ? { timing } : {}),
  }
}

/**
 * A write's approval span again, after a change to its row (asks.ts `deliver`, which every change reaches): an answer,
 * a lapse or a send result that came after the turn's own trace was sent. Null while that trace isn't sent yet (the
 * settle's read will carry the change), or when the turn has none (no landed hold, or not this object's turn), or the
 * write needed no person. Same key and parent as in the turn's trace, so Langfuse updates the one observation.
 */
export function approvalResend(sql: SqlStorage, row: ApprovalRow): TraceSpan | null {
  if (row.turn_id === null || row.verdict === 'run') return null
  const t = sql.exec<{ chat_id: string; owner_id: string; reserved: number; settled: number; created_at_ms: number; ended_at_ms: number | null }>(
    'SELECT chat_id, owner_id, reserved, settled, created_at_ms, ended_at_ms FROM turns WHERE turn_id = ?', row.turn_id).toArray()[0]
  if (!t || t.reserved !== 2 || t.settled !== 1) return null
  // A settle the ledger dropped sent no trace for the turn (gate.ts), so nothing goes for its approvals either.
  if (sql.exec("SELECT 1 FROM ledger_queue WHERE turn_id = ? AND op = 'settle' AND answer_json = ?", row.turn_id, JSON.stringify({ dropped: true })).toArray().length > 0) return null
  const steps = traceRows(sql, row.turn_id).map(stepOf).filter((s): s is StepFact => s !== null)
  const a = approvalOf(row)
  const turnEndMs = Math.max(t.created_at_ms, t.ended_at_ms ?? t.created_at_ms)
  return approvalSpan(row.turn_id, a, approvalParentKey(steps, a.toolUseId), turnEndMs, { chatId: t.chat_id, memberId: t.owner_id })
}
