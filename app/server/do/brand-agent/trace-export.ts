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
import type { ApprovalFact, HookFact, StepFact, TurnFacts } from '../../trace/turn-spans.ts'
import { safeError } from '../../safe-error.ts'
import { parkedTurnIdOf } from './core-shared.ts'
import type { Resume } from './core-shared.ts'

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

function stepOf(r: TraceRow): StepFact | null {
  const rec = JSON.parse(r.json) as Record<string, unknown>
  if (typeof rec.step !== 'string') return null
  return {
    atMs: r.at_ms, label: rec.step, tool: typeof rec.tool === 'string' ? rec.tool : '',
    ...(typeof rec.id === 'string' ? { toolUseId: rec.id } : {}),
    ...(typeof rec.parent === 'string' ? { parentToolUseId: rec.parent } : {}),
    ...(r.outcome === 'ok' || r.outcome === 'error' ? { outcome: r.outcome } : {}),
    ...(r.outcome === 'error' && r.error_text !== null && r.error_text !== '' ? { errorText: r.error_text } : {}),
  }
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

/** The answer's text, as the chat shows it: the turn's own `part` events (a subagent's text is never one). */
function answerOf(sql: SqlStorage, turnId: string): string {
  const texts: string[] = []
  for (const r of sql.exec<{ json: string }>('SELECT json FROM events WHERE turn_id = ? ORDER BY run_id, seq', turnId).toArray()) {
    const e = JSON.parse(r.json) as { type?: unknown; part?: { type?: unknown; text?: unknown } }
    if (e.type === 'part' && e.part?.type === 'text' && typeof e.part.text === 'string') texts.push(e.part.text)
  }
  return texts.join('\n\n')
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
  const answer = answerOf(sql, turnId)

  let memberName: string | undefined
  let approvals: ApprovalFact[] = []
  try {
    const [member, actions] = await db.batch([
      db.prepare('SELECT name FROM members WHERE id = ?').bind(t.owner_id),
      db.prepare(`SELECT id, tool_use_id, verdict, state, created_at_ms, approved_at_ms, resolved_at_ms, error_code
        FROM outbox_actions WHERE turn_id = ? ORDER BY created_at_ms, id LIMIT ?`).bind(turnId, MAX_APPROVALS),
    ])
    const name = (member.results[0] as { name: string | null } | undefined)?.name
    if (typeof name === 'string' && name !== '') memberName = name
    approvals = (actions.results as { id: string; tool_use_id: string | null; verdict: string; state: string; created_at_ms: number; approved_at_ms: number | null; resolved_at_ms: number | null; error_code: string | null }[])
      .map(a => {
        const decided = a.approved_at_ms ?? a.resolved_at_ms
        return {
          actionId: a.id, verdict: a.verdict, state: a.state, createdAtMs: a.created_at_ms,
          ...(a.tool_use_id !== null ? { toolUseId: a.tool_use_id } : {}),
          ...(decided !== null ? { decidedAtMs: decided } : {}),
          ...(a.error_code !== null ? { errorCode: a.error_code } : {}),
        }
      })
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
    text: t.text, ...(answer !== '' ? { answer } : {}), ...(structuredOutput !== undefined ? { structuredOutput } : {}),
    model: t.model, outcome: t.outcome, failure: t.failure, cancelWhy: t.cancel_why,
    createdAtMs: t.created_at_ms, startedAtMs: t.started_at_ms, endedAtMs: t.ended_at_ms,
    promptVersion: t.prompt_version, jobId: t.job_id, source: t.source,
    ledger: { ...ledger, reservedMicro: t.start_hold_micro },
    steps, hooks, approvals, ...(resumed !== undefined ? { resumed } : {}),
  }
}
