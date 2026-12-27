// One turn as Langfuse spans, from what the BrandAgent keeps of it (do/brand-agent/trace-export.ts reads the facts):
// the turn root (`agent`: the person's message in, the final answer out, the outcome and the ledger's amounts), a `tool`
// span per tool call with its arguments, result or error text, outcome and real length, nested under the subagent call that made it, an `approval` span
// per write that waited for a person, and an `event` per hook that deferred a call to a person. Model calls are not
// here: the egress sends each one as a generation at its close (generation.ts), into the same trace.
//
// Pure and synchronous: no clock, no storage. Every span id is derived from the turn id and a key, so sending a turn
// twice (a second settle) or a step again later (a deferred call's outcome, from its resume turn) lands on the same
// observation instead of adding one.
import { ROOT_KEY } from './langfuse.ts'
import type { AttributeValue, TraceSpan } from './langfuse.ts'
import type { TurnTiming } from '../../shared/contract/runs.ts'

export interface StepFact {
  atMs: number
  tool: string
  label: string
  toolUseId?: string
  /** The subagent call (its `Agent` tool_use id) this call was made inside. */
  parentToolUseId?: string
  outcome?: 'ok' | 'error'
  errorText?: string
  /** The call's input as JSON text, and its result's text when it succeeded: scrubbed and capped (tool-io.ts). */
  args?: string
  result?: string
  /** The call's real length, from its tool_use to its result in the SDK's stream (the runner's timing, v10 on). */
  ms?: number
  /** How long the call's audit entries waited for the runner's root. */
  auditMs?: number
}

export interface HookFact {
  atMs: number
  tool: string
  hook: string
  decision: string
  toolUseId?: string
}

export interface ApprovalFact {
  actionId: string
  toolUseId?: string
  /** `run` went out under the tool's switch, with no person asked; `ask` and `exact` waited for one. */
  verdict: string
  state: string
  createdAtMs: number
  decidedAtMs?: number
  /** When the row reached a final state (sent, failed, denied, expired...): the span ends there. */
  finalAtMs?: number
  errorCode?: string
}

export interface TurnFacts {
  turnId: string
  runId: string
  chatId: string
  memberId: string
  memberName?: string
  requestId?: string
  /** The person's message. */
  text: string
  /** The final answer's text parts, joined. */
  answer?: string
  structuredOutput?: unknown
  model: string
  outcome: string | null
  failure: string | null
  cancelWhy: string | null
  createdAtMs: number
  startedAtMs: number | null
  endedAtMs: number | null
  promptVersion: number | null
  jobId: string | null
  source: string | null
  /** The usage ledger: the start hold, what settle booked, and how the turn's money was closed. */
  ledger: { reservedMicro: number; settledMicro: number; how: 'settled' | 'released' }
  steps: StepFact[]
  hooks: HookFact[]
  approvals: ApprovalFact[]
  /**
   * A resume turn's deferred call: the call was recorded in the parked turn and its result came in this one, so its
   * step is sent again, now with its outcome, into the parked turn's trace (same span id, so Langfuse updates it).
   */
  resumed?: { parkedTurnId: string; step: StepFact }
  /** The turn's timing record (its `turn.finished`), when the runner sent its half. */
  timing?: TurnTiming
}

/**
 * The timing record as the root span's attributes, numbers and fixed codes only: `inhouse.t.<name>` for the turn, its
 * start steps and the SDK's numbers, `inhouse.t.mark.<mark>` for the runner's marks, counts for the tool and model calls,
 * `inhouse.t.exit.<field>` for how a session process ended without its end event, `inhouse.t.mcp_down.<server>` (its status)
 * and `inhouse.t.mcp_down_ms` for a run whose tools didn't connect, `inhouse.t.sdk_end.*` for how the SDK ended the query
 * (its result's kind, API status and turn count, its API retries and errors as counts and the last one's code),
 * `inhouse.t.store.*` for its session store calls (each op's count and slowest, failures, the SDK's mirror errors and
 * the checkpoint's end), and
 * `inhouse.ended_by` for a turn the server ended itself.
 */
export function timingAttrs(timing: TurnTiming | undefined): Record<string, number | string | undefined> {
  if (timing === undefined) return {}
  const out: Record<string, number | string | undefined> = {
    'inhouse.t.turn_ms': timing.turn_ms, 'inhouse.t.start_ms': timing.start_ms, 'inhouse.t.unaccounted_ms': timing.unaccounted_ms,
    'inhouse.t.model_calls': timing.model_calls.length,
  }
  for (const [k, v] of Object.entries(timing.start)) out[`inhouse.t.${k}`] = v
  // Whether a session was ready for the turn, and when not, why: codes, and the names of start fields.
  out['inhouse.t.ready'] = timing.ready
  out['inhouse.t.prestart'] = timing.prestart
  out['inhouse.t.cold_why'] = timing.container?.cold_why
  out['inhouse.t.tools_removed'] = timing.container?.tools_removed
  out['inhouse.t.launch_differs'] = timing.container?.launch_differs
  if (timing.container !== undefined) {
    for (const [k, v] of Object.entries(timing.container.marks)) out[`inhouse.t.mark.${k}`] = v
    for (const [k, v] of Object.entries(timing.container.sdk)) out[`inhouse.t.${k}`] = v
    out['inhouse.t.tools'] = timing.container.tools.length
    for (const [k, v] of Object.entries(timing.container.exit ?? {})) out[`inhouse.t.exit.${k}`] = v ?? undefined
    const down = timing.container.mcp_down
    if (down !== undefined) {
      out['inhouse.t.mcp_down_ms'] = down.at
      for (const s of down.servers) out[`inhouse.t.mcp_down.${s.server}`] = s.status
    }
    const end = timing.container.sdk_end
    if (end !== undefined) {
      out['inhouse.t.sdk_end.result'] = end.result
      out['inhouse.t.sdk_end.api_status'] = end.api_status ?? undefined
      out['inhouse.t.sdk_end.own_limit'] = end.own_limit
      out['inhouse.t.sdk_end.num_turns'] = end.num_turns
      out['inhouse.t.sdk_end.retries'] = end.retries_n
      out['inhouse.t.sdk_end.errors'] = end.errors_n
      const last = end.errors.at(-1) ?? end.retries.at(-1)
      if (last !== undefined) out['inhouse.t.sdk_end.last_error'] = last.error
    }
    const store = timing.container.store
    if (store !== undefined) {
      for (const [op, n] of Object.entries(store.n)) out[`inhouse.t.store.${op}`] = n
      for (const [op, ms] of Object.entries(store.slowest_ms)) out[`inhouse.t.store.${op}_slowest_ms`] = ms
      out['inhouse.t.store.failed'] = store.failed_n
      out['inhouse.t.store.mirror_errors'] = store.mirror_errors
      out['inhouse.t.store.checkpoint'] = store.checkpoint
      const lastFail = store.failed.at(-1)
      if (lastFail !== undefined) out['inhouse.t.store.last_failed_status'] = lastFail.status ?? 0
    }
  }
  out['inhouse.ended_by'] = timing.ended_by
  return out
}

const NOT_DONE = new Set(['failed', 'needs_check'])

/** Undefined values left out: an OTLP attribute has a value or isn't there. */
function attrs(o: Record<string, AttributeValue | null | undefined>): Record<string, AttributeValue> {
  const out: Record<string, AttributeValue> = {}
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null) out[k] = v
  return out
}

const toolKey = (toolUseId: string) => `tool:${toolUseId}`

function toolSpan(turnId: string, key: string, parentKey: string | undefined, step: StepFact, denied: HookFact | undefined, who: Pick<TraceSpan, 'chatId' | 'memberId'>): TraceSpan {
  const outcome = denied ? 'denied' : step.outcome ?? 'unknown'
  const failed = outcome === 'denied' || outcome === 'error'
  const message = denied ? `denied by ${denied.hook}` : outcome === 'error' ? step.errorText ?? 'error' : undefined
  return {
    turnId, key, ...(parentKey === undefined ? {} : { parentKey }), name: step.tool, type: 'tool',
    // Its start is when the Worker got the tool_use; its end that plus the call's real length, when the runner timed it.
    startMs: step.atMs, endMs: step.atMs + (step.ms ?? 0), status: failed ? 'error' : 'ok', ...(message === undefined ? {} : { statusMessage: message }),
    attributes: attrs({
      'inhouse.turn_id': turnId, 'inhouse.tool_use_id': step.toolUseId, 'inhouse.step': step.label, 'inhouse.outcome': outcome,
      'inhouse.t.ms': step.ms, 'inhouse.t.audit_ms': step.auditMs,
    }),
    ...(step.args === undefined ? {} : { input: step.args }),
    ...(step.errorText !== undefined && outcome === 'error' ? { output: { error: step.errorText } } : step.result === undefined ? {} : { output: step.result }),
    ...who,
  }
}

export function buildTurnSpans(f: TurnFacts): TraceSpan[] {
  const who = { chatId: f.chatId, memberId: f.memberId, ...(f.memberName === undefined ? {} : { memberName: f.memberName }) }
  const endMs = Math.max(f.createdAtMs, f.endedAtMs ?? f.createdAtMs)
  const failed = f.outcome === 'failed'
  const output = f.answer !== undefined && f.answer !== '' ? f.answer : f.structuredOutput
  const root: TraceSpan = {
    turnId: f.turnId, key: ROOT_KEY, name: 'turn', type: 'agent', startMs: f.createdAtMs, endMs,
    status: failed ? 'error' : 'ok', ...(failed ? { statusMessage: f.failure ?? 'failed' } : {}),
    attributes: attrs({
      'inhouse.turn_id': f.turnId, 'inhouse.run_id': f.runId, 'inhouse.chat_id': f.chatId, 'inhouse.request_id': f.requestId,
      'inhouse.outcome': f.outcome ?? (f.cancelWhy !== null ? 'cancelled' : undefined), 'inhouse.failure': f.failure, 'inhouse.cancel_why': f.cancelWhy,
      'inhouse.model': f.model, 'inhouse.prompt_version': f.promptVersion, 'inhouse.job_id': f.jobId, 'inhouse.source': f.source,
      'inhouse.queue_wait_ms': f.startedAtMs === null ? undefined : Math.max(0, f.startedAtMs - f.createdAtMs),
      'inhouse.reserved_micro': f.ledger.reservedMicro, 'inhouse.settled_micro': f.ledger.settledMicro, 'inhouse.ledger': f.ledger.how,
      'inhouse.resumes_turn_id': f.resumed?.parkedTurnId,
      ...timingAttrs(f.timing),
    }),
    input: f.text, ...(output === undefined ? {} : { output }),
    ...who,
  }
  const spans: TraceSpan[] = [root]

  // A tool_use id keys its span; a step without one (older rows) keys by its place. A repeated id keeps the first.
  const keyOf = new Map<StepFact, string>()
  const byToolUse = new Set<string>()
  f.steps.forEach((s, i) => {
    const key = s.toolUseId !== undefined && !byToolUse.has(s.toolUseId) ? toolKey(s.toolUseId) : `step:${i}`
    if (s.toolUseId !== undefined) byToolUse.add(s.toolUseId)
    keyOf.set(s, key)
  })
  const denials = new Map<string, HookFact>()
  for (const h of f.hooks) if (h.decision === 'deny' && h.toolUseId !== undefined && !denials.has(h.toolUseId)) denials.set(h.toolUseId, h)
  // A subagent's calls nest under the call that started it, when that call is in this turn.
  const parentOf = (toolUseId: string | undefined) => (toolUseId !== undefined && byToolUse.has(toolUseId) ? toolKey(toolUseId) : undefined)

  for (const s of f.steps) {
    spans.push(toolSpan(f.turnId, keyOf.get(s)!, parentOf(s.parentToolUseId), s, s.toolUseId === undefined ? undefined : denials.get(s.toolUseId), who))
  }
  f.hooks.forEach((h, i) => {
    // An allowed call needs no mark of its own; a denial is on its tool span (and here too, when the call has no step).
    if (h.decision === 'allow') return
    if (h.decision === 'deny' && h.toolUseId !== undefined && byToolUse.has(h.toolUseId)) return
    const parentKey = parentOf(h.toolUseId)
    spans.push({
      turnId: f.turnId, key: `hook:${i}`, ...(parentKey === undefined ? {} : { parentKey }), name: `hook.${h.decision}`, type: 'event',
      startMs: h.atMs, endMs: h.atMs, status: h.decision === 'deny' ? 'error' : 'ok',
      attributes: attrs({ 'inhouse.turn_id': f.turnId, 'inhouse.tool': h.tool, 'inhouse.hook': h.hook, 'inhouse.decision': h.decision, 'inhouse.tool_use_id': h.toolUseId }),
      ...who,
    })
  })
  for (const a of f.approvals) {
    if (a.verdict !== 'run') spans.push(approvalSpan(f.turnId, a, parentOf(a.toolUseId), endMs, who))
  }
  if (f.resumed !== undefined) {
    const { parkedTurnId, step } = f.resumed
    // Its parent is the parked turn's subagent call, when it was made inside one: the same parent it was first sent with.
    const parentKey = step.parentToolUseId === undefined ? undefined : toolKey(step.parentToolUseId)
    spans.push(toolSpan(parkedTurnId, step.toolUseId !== undefined ? toolKey(step.toolUseId) : 'step:resumed', parentKey, step, undefined, who))
  }
  return spans
}

/**
 * A write's approval: from its card to its final state (or `openEndMs` while it still waits). Built here for the turn's
 * own trace and again by the BrandAgent when the row changes after the turn's trace was sent (an answer or a send result
 * that came later): same key, so Langfuse updates the one observation. `parentKey` must be the same both times.
 */
export function approvalSpan(turnId: string, a: ApprovalFact, parentKey: string | undefined, openEndMs: number, who: Pick<TraceSpan, 'chatId' | 'memberId' | 'memberName'>): TraceSpan {
  const end = a.finalAtMs ?? a.decidedAtMs ?? openEndMs
  return {
    turnId, key: `approval:${a.actionId}`, ...(parentKey === undefined ? {} : { parentKey }), name: 'approval', type: 'span',
    startMs: a.createdAtMs, endMs: Math.max(a.createdAtMs, end),
    status: NOT_DONE.has(a.state) ? 'error' : 'ok', ...(NOT_DONE.has(a.state) ? { statusMessage: a.errorCode ?? a.state } : {}),
    attributes: attrs({
      'inhouse.turn_id': turnId, 'inhouse.action_id': a.actionId, 'inhouse.tool_use_id': a.toolUseId, 'inhouse.verdict': a.verdict,
      'inhouse.decision': a.state, 'inhouse.wait_ms': a.decidedAtMs === undefined ? undefined : Math.max(0, a.decidedAtMs - a.createdAtMs),
      'inhouse.error_code': a.errorCode,
    }),
    ...who,
  }
}

/** A subagent's calls nest under the call that started it, when that call is among the turn's steps. */
export function approvalParentKey(steps: readonly StepFact[], toolUseId: string | undefined): string | undefined {
  return toolUseId !== undefined && steps.some(s => s.toolUseId === toolUseId) ? toolKey(toolUseId) : undefined
}
