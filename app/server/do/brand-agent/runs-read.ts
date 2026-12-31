// Reads over the BrandAgent's SQLite: route 32's active runs, route 33's trace and the runs signal (p3-design 3, 4.1;
// p3-w1.md "Runs signal"). Synchronous, no writes. Scope: always one principal's own runs (`owner`); route 24's
// `running` reads the chats the route already resolved as the caller's (`chatRuns`).
//
// CHOICES (the design names the sources, not the shapes):
// - Route 32 lists live runs and ended runs with a turn not yet in D1 (`d1_flushed = 0`; PR 3's projection flushes
//   them), oldest first. Route 24's `runs` (and every chat summary's `running`) is the same read narrowed to its chats.
// - Route 33's trace: the root (the run's or the turn's span), one `tool` step per tool call (from `turn_trace`'s step
//   records), a `fail` step for a hook that denied a call (an `approval` step for one deferred to a person; an allowed
//   hook adds nothing beside its step), one `model` step per model call that was granted (its grant to its close).
//   `cost` and `tokens` from the calls (closed at their price, open at their worst case, as the usage sweep reads them).
//   `usage`: the split, summed over the closed calls only.
// - The runs signal: `runs_failed` is red when 3 turns of the last hour failed, or over 20% of them once at least 5 ended
//   (#159 rounds 1 and 2: a total outage at low volume still shows), counting failures other than the caps and the
//   brand's own choices (`cap_reached`, `no_limit`, `turn_budget`, `budget_busy`, `model_off`; stop and interrupt aren't failures);
//   `runs_stuck` counts turns
//   the watchdog should have ended (a `starting` turn 5 minutes past its deadline; a running one 5 minutes past the
//   45-minute turn life); `session_damaged` counts chats damaged in the last 24 hours; `scheduler` counts quarantined
//   due tasks. Counts only.
import type { ActiveRun } from '../../../shared/contract/runs.ts'
import { capUtf8 } from '../../../shared/cap-utf8.ts'
import { CallImagesSchema, type CallImages } from '../../../shared/contract/images.ts'
import { stepsSummaryOf } from '../../../shared/steps-summary.ts'
import { TraceHelperSchema, type StepsSummary, type TraceHelper, type Trace, type TraceStep, type TraceUsage, type TraceOutcome } from '../../../shared/contract/trace.ts'
import type { ModelCallUsage, RunScope, RunsHealth } from './ports.ts'
import { imageModelName } from '../../model/image-models.ts'
import { callsMicro } from './turn-calls.ts'
import { ioFrom } from '@eval-trace'
import { safeError } from '../../safe-error.ts'
import { HIDDEN_TURN_SOURCES, isServerTurnSource, serverTurnTitle } from '../../../shared/server-turn-text.ts'
import { scrubSecrets } from '../../trace/scrub.ts'
import { helperReason, helperSummary, TOOL_ERROR_MAX_BYTES } from './map-events.ts'

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
/** The turn's whole life (the token's 45 minutes, core.ts `TURN_MAX_MS`) and the slack past which it's stuck. */
const TURN_LIFE_MS = 45 * 60_000
const STUCK_SLACK_MS = 5 * 60_000
const FAILED_SHARE_MAX = 0.2
/** Fewer turns than this in the hour: the share isn't judged (one failure of two isn't an outage). */
const FAILED_SAMPLE_MIN = 5
/** This many failures in the hour are red whatever the volume. */
const FAILED_COUNT_MAX = 3

interface RunRow { [k: string]: SqlStorageValue; run_id: string; chat_id: string; owner_id: string; state: string; last_seq: number; started_at_ms: number; ended_at_ms: number | null }
interface TurnRead {
  [k: string]: SqlStorageValue
  turn_id: string; run_id: string; owner_id: string; text: string; state: string; outcome: string | null; failure: string | null
  cancel_why: string | null; source: string | null
  created_at_ms: number; started_at_ms: number | null; ended_at_ms: number | null; prompt_version: number | null; prompt_apps: string | null
}

/** How a turn ended, from its row: its outcome, or cancelled when it was cancelled before it finished. */
function turnOutcome(t: TurnRead): TraceOutcome | undefined {
  if (t.outcome === 'done' || t.outcome === 'interrupted' || t.outcome === 'stopped' || t.outcome === 'failed' || t.outcome === 'cancelled') return t.outcome
  return t.state === 'cancelled' || t.cancel_why !== null ? 'cancelled' : undefined
}

const inScope = (owner: string, scope: RunScope) => owner === scope.owner

/** Live runs and ended ones with a turn not yet in D1; `chatIds`: only these chats' (route 24), omitted, every chat's. */
function openRuns(sql: SqlStorage, chatIds?: string[]): RunRow[] {
  if (chatIds?.length === 0) return []
  const chats = chatIds === undefined ? '' : `r.chat_id IN (${chatIds.map(() => '?').join(', ')}) AND `
  return sql.exec<RunRow>(
    `SELECT * FROM runs r WHERE ${chats}(r.state = 'live'
      OR EXISTS (SELECT 1 FROM turns t WHERE t.run_id = r.run_id AND t.d1_flushed = 0))
      ORDER BY r.started_at_ms, r.rowid`, ...(chatIds ?? [])).toArray()
}

const asActive = (r: RunRow): ActiveRun => ({ runId: r.run_id, chatId: r.chat_id, lastSeq: r.last_seq, live: r.state === 'live' })

/** Route 32: the scope's open runs. */
export function activeRuns(sql: SqlStorage, scope: RunScope): ActiveRun[] {
  return openRuns(sql).filter(r => inScope(r.owner_id, scope)).map(asActive)
}

/**
 * The tools a turn called without one answer, for a reader that must not take the model's word that a read worked. A
 * step whose outcome never came (its result was too long to keep) isn't known to have failed, so its tool isn't named.
 */
export function failedTools(sql: SqlStorage, turnId: string): string[] {
  return sql.exec<{ tool: string }>(
    `SELECT json_extract(json, '$.tool') AS tool FROM turn_trace
      WHERE turn_id = ? AND json_extract(json, '$.step') IS NOT NULL AND json_extract(json, '$.tool') IS NOT NULL
      GROUP BY tool HAVING MIN(outcome IS 'error') = 1 ORDER BY tool`, turnId,
  ).toArray().map(r => r.tool)
}

/** Route 24's `running`: the open runs of chats the route already resolved as the caller's. */
export function chatRuns(sql: SqlStorage, chatIds: string[]): ActiveRun[] {
  return openRuns(sql, chatIds).map(asActive)
}

const HIDDEN_SOURCES: ReadonlySet<string> = new Set(HIDDEN_TURN_SOURCES)

/**
 * Route 24's steps summaries, read in the same call as its runs: the runs must be read before the page (a turn flushed in
 * between is then in one or both), so the page's ids aren't known yet. Instead: each turn of the chat in the scope whose
 * rows are in D1 (`d1_flushed`; one that isn't is on no page yet), newest first, whose stored rows start below `before`
 * (the page's cursor; null for the newest page), until the turns taken hold at least `rows` positions (the page's own
 * size: only its turns; a question's resume row, which no page shows, holds none). A page turn past that reach has no
 * summary, and the client reads its trace. From `traceOf` itself, so a summary can't
 * disagree with the trace the row opens to. A turn whose records can't be read (a corrupt row) has none either, and is
 * logged: one turn never fails the chat's open.
 */
export function chatSteps(sql: SqlStorage, chatId: string, scope: RunScope, before: number | null, rows: number, nowMs: number): Record<string, StepsSummary> {
  // A turn with no rows (`pos_to` one below `pos_from`, projection.ts) is on no page, so it's skipped: no trace read for
  // it. Each turn taken holds a position (a question's resume turn may hold only its hidden row), so twice the reach,
  // plus one, bounds the read.
  const turns = sql.exec<{ turn_id: string; pos_from: number; pos_to: number; source: string | null }>(
    `SELECT turn_id, pos_from, pos_to, source FROM turns WHERE run_id IN (SELECT run_id FROM runs WHERE chat_id = ?) AND owner_id = ?
      AND d1_flushed = 1 AND pos_from IS NOT NULL AND pos_to >= pos_from AND pos_from < ? ORDER BY pos_from DESC LIMIT ?`,
    chatId, scope.owner, before ?? Number.MAX_SAFE_INTEGER, 2 * rows + 1).toArray()
  const out: Record<string, StepsSummary> = {}
  let held = 0
  for (const t of turns) {
    if (held >= rows) break
    // Only its rows below the cursor are on this page (a turn can run past it). A question's resume turn or a check-back
    // starts with its own row, which no page shows (db/chats.ts `SHOWN`): it holds one less.
    held += Math.min(t.pos_to, (before ?? Number.MAX_SAFE_INTEGER) - 1) - t.pos_from + 1 - (HIDDEN_SOURCES.has(t.source ?? '') ? 1 : 0)
    try {
      const trace = traceOf(sql, t.turn_id, scope, nowMs)
      const images = imageCalls(sql, t.turn_id)
      if (trace) out[t.turn_id] = { ...stepsSummaryOf(trace), ...(images.length === 0 ? {} : { images }) }
    } catch (err) {
      console.error({ event: 'chat_steps_unreadable', chatId, turnId: t.turn_id, error: safeError(err) })
    }
  }
  return out
}

/** The turn's image calls as they last stood, in the order they were made. */
function imageCalls(sql: SqlStorage, turnId: string): CallImages[] {
  const calls = new Map<string, CallImages>()
  for (const r of sql.exec<{ images: string }>("SELECT json_extract(json, '$.images') AS images FROM turn_trace WHERE turn_id = ? AND json_extract(json, '$.images') IS NOT NULL ORDER BY n", turnId).toArray()) {
    const c = CallImagesSchema.parse(JSON.parse(r.images))
    calls.set(c.call, c)
  }
  return [...calls.values()]
}

/**
 * A step's helper from its record, or null for a step that started none. The record holds what `helper.started` sent
 * (map-events.ts cleaned and cut the name), read back through the same schema, so a row that doesn't fit is left out
 * (logged) rather than failing the whole trace.
 */
function helperOf(id: string, name: string | undefined, work: string | undefined): TraceHelper | null {
  if (name === undefined && work === undefined) return null
  const parsed = TraceHelperSchema.safeParse({ id, name, work })
  if (parsed.success) return parsed.data
  console.error({ event: 'trace_helper_unreadable', helperId: id.slice(0, 64) })
  return null
}

const fmtTokens = (n: number) => (n < 1000 ? String(n) : n < 1_000_000 ? `${(n / 1000).toFixed(1)}k` : `${(n / 1_000_000).toFixed(1)}M`)

/**
 * A run's (`r_…`) or a turn's (`t_…`) trace, or null when it isn't there or isn't in the scope. `evalIo`: the eval build
 * (core.ts passes it), where a `tool` step carries its call's kept input (`io`) for the run's owner (the only scope;
 * BD7, BD11; p3-eval-observability rev 2 rec 5), and `io.denied` when a hook denied that call
 * (rec 6: the eval harness's WebFetch refusal, matched by tool_use id, not by name). `asked`: when the run asked a person
 * (asks.ts `askedIn`).
 */
export function traceOf(sql: SqlStorage, id: string, scope: RunScope, nowMs: number, evalIo = false, known: readonly string[] = [], asked: readonly number[] = []): Trace | null {
  let turns: TurnRead[]
  let startMs: number
  let endMs: number
  let running: boolean
  if (id.startsWith('r_')) {
    const run = sql.exec<RunRow>('SELECT * FROM runs WHERE run_id = ?', id).toArray()[0]
    if (!run || !inScope(run.owner_id, scope)) return null
    turns = sql.exec<TurnRead>('SELECT * FROM turns WHERE run_id = ? ORDER BY ord', id).toArray()
    startMs = run.started_at_ms
    endMs = run.ended_at_ms ?? nowMs
    running = run.state === 'live'
  } else {
    turns = sql.exec<TurnRead>('SELECT * FROM turns WHERE turn_id = ?', id).toArray()
    if (turns.length === 0 || !inScope(turns[0].owner_id, scope)) return null
    startMs = turns[0].started_at_ms ?? turns[0].created_at_ms
    endMs = turns[0].ended_at_ms ?? nowMs
    running = turns[0].state !== 'ended' && turns[0].state !== 'cancelled'
  }
  const durationMs = Math.max(0, endMs - startMs)
  const at = (ms: number) => Math.min(Math.max(0, ms - startMs), durationMs)
  let micro = 0
  let tokens = 0
  // Summed over closed calls only: an open call's running usage would make the total move under a reader.
  const sum: TraceUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 }
  let closed = false
  const steps: TraceStep[] = []
  const withIo = evalIo
  for (const t of turns) {
    micro += callsMicro(sql, t.turn_id)
    // A call's kept input may be recorded before or after its step (the audit post and the SDK message race), so the
    // turn's inputs are matched to its steps after the pass.
    const io = new Map<string, NonNullable<TraceStep['io']>>()
    const denied = new Set<string>()
    const toolSteps: [TraceStep, string][] = []
    // The helpers this turn's steps started, by id, for their ends (`helperEnded`) and live progress (`helperProgress`).
    const helpers = new Map<string, TraceStep>()
    const progress = new Map<string, { max: number; bare: number }>()
    for (const r of sql.exec<{ at_ms: number; json: string; outcome: string | null; error_text: string | null }>('SELECT at_ms, json, outcome, error_text FROM turn_trace WHERE turn_id = ? ORDER BY n', t.turn_id).toArray()) {
      const rec = JSON.parse(r.json) as Record<string, string> & { ms?: unknown; ran?: unknown; steps?: unknown }
      if (rec.step !== undefined) {
        const outcome = r.outcome === 'ok' || r.outcome === 'error' ? r.outcome : undefined
        // Scrubbed again here: a row stored before the write scrubbed it may still hold a credential.
        // A marker can be longer than the short credential it replaced, so an old row is cut again after its scrub.
        const errorText = outcome === 'error' && r.error_text !== null && r.error_text !== ''
          ? capUtf8(scrubSecrets(r.error_text, known), TOOL_ERROR_MAX_BYTES)
          : undefined
        // The runner's real length for the call, when its timing record had it (`core-ingest.ts` toolTimes).
        const ms = typeof rec.ms === 'number' && Number.isFinite(rec.ms) && rec.ms >= 0 ? rec.ms : 0
        const step: TraceStep = {
          label: rec.step, kind: 'tool', startMs: at(r.at_ms), endMs: at(r.at_ms + ms), depth: 1, detail: rec.tool ?? '',
          ...(outcome !== undefined ? { outcome } : {}),
          ...(errorText !== undefined ? { errorText } : {}),
          ...(rec.ran === true ? { ran: true as const } : {}),
          // Only a helper this trace names: a call from any other parent stays the turn's own.
          ...(rec.parent !== undefined && helpers.has(rec.parent) ? { by: rec.parent } : {}),
        }
        const helper = rec.id === undefined ? null : helperOf(rec.id, rec.helperName, rec.helperWork)
        if (helper !== null) {
          step.helper = helper
          helpers.set(helper.id, step)
        }
        steps.push(step)
        if (rec.id !== undefined) toolSteps.push([step, rec.id])
      } else if (rec.helperProgress !== undefined) {
        const cur = progress.get(rec.helperProgress) ?? { max: 0, bare: 0 }
        if (typeof rec.steps === 'number' && Number.isInteger(rec.steps) && rec.steps >= 0) cur.max = Math.max(cur.max, rec.steps)
        else cur.bare++
        progress.set(rec.helperProgress, cur)
      } else if (rec.helperEnded !== undefined) {
        const step = helpers.get(rec.helperEnded)
        if (step?.helper !== undefined && step.helper.ended === undefined && (rec.outcome === 'done' || rec.outcome === 'failed')) {
          // Read back through the same cleaning and cap as the write, so an older or edited row stays a safe one-line finding or reason.
          const summary = rec.outcome === 'done' && typeof rec.summary === 'string' ? helperSummary(rec.summary, known) : null
          const reason = rec.outcome === 'failed' && typeof rec.reason === 'string' ? helperReason(rec.reason, known) : null
          const endedSteps = typeof rec.steps === 'number' && Number.isInteger(rec.steps) && rec.steps >= 0 ? rec.steps : undefined
          step.helper = {
            ...step.helper,
            ended: {
              ms: at(r.at_ms), outcome: rec.outcome,
              ...(summary === null ? {} : { summary }),
              ...(endedSteps === undefined ? {} : { steps: endedSteps }),
              ...(reason === null ? {} : { reason }),
            },
          }
        }
      } else if (rec.io !== undefined) {
        const kept = withIo ? ioFrom(rec) : null
        if (kept !== null) io.set(kept[0], kept[1])
      } else if (rec.audit !== undefined && rec.decision !== 'allow') {
        if (rec.decision === 'deny' && rec.id !== undefined) denied.add(rec.id)
        steps.push({ label: rec.audit, kind: rec.decision === 'deny' ? 'fail' : 'approval', startMs: at(r.at_ms), endMs: at(r.at_ms), depth: 1, detail: `${rec.hook} · ${rec.decision}` })
      }
    }
    for (const [id, step] of helpers) {
      const p = progress.get(id)
      const count = p === undefined ? 0 : Math.max(p.max, p.bare)
      if (count > 0 && step.helper !== undefined) step.helper = { ...step.helper, steps: count }
    }
    for (const [step, toolUseId] of toolSteps) {
      if (denied.has(toolUseId)) {
        // The denial's own `fail` step is the one problem: the SDK's error result for the same call would count it twice.
        delete step.outcome
        delete step.errorText
        step.refused = true
      }
      if (!withIo) continue
      const kept = io.get(toolUseId)
      // A denied call with no kept input still says so: an empty input marked cut, never a listed-looking one.
      if (denied.has(toolUseId)) step.io = { ...(kept ?? { input: '', cut: true }), denied: true }
      else if (kept !== undefined) step.io = kept
    }
    const calls = sql.exec<{ model: string; granted_at_ms: number; closed_at_ms: number | null; state: string; usage_json: string | null }>(
      'SELECT model, granted_at_ms, closed_at_ms, state, usage_json FROM model_calls WHERE turn_id = ? AND granted_at_ms IS NOT NULL ORDER BY n', t.turn_id).toArray()
    for (const c of calls) {
      const u = c.usage_json === null ? null : JSON.parse(c.usage_json) as Pick<ModelCallUsage, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWrite5mTokens' | 'cacheWrite1hTokens' | 'refused'>
      const input = u ? u.inputTokens + u.cacheReadTokens + u.cacheWrite5mTokens + u.cacheWrite1hTokens : 0
      const output = u ? u.outputTokens : 0
      tokens += input + output
      if (u && c.closed_at_ms !== null && u.refused !== true) {
        closed = true
        sum.inputTokens += u.inputTokens
        sum.outputTokens += u.outputTokens
        sum.cacheReadTokens += u.cacheReadTokens
        sum.cacheWrite5mTokens += u.cacheWrite5mTokens
        sum.cacheWrite1hTokens += u.cacheWrite1hTokens
      }
      // A refused call never ran (the model service's own error, closed at zero); an open one (no close yet) carries only
      // its last renew's running usage, so neither reads as a finished zero-token step. Both lead with the model, as the
      // trace window's plain view reads a model step's detail after its first ` · `.
      // An image model's call is paid by the picture and has no tokens to count.
      const counts = imageModelName(c.model) === undefined ? `${input} in · ${output} out` : 'images'
      const detail = u?.refused === true ? `${c.model} · refused by the model service`
        : c.closed_at_ms === null ? `${c.model} · in progress${input + output > 0 ? ` · ${counts} so far` : ''}`
        : `${counts}${c.state === 'cut' ? ' · cut' : ''}`
      // Open and not refused: priced at its worst case in the cost below until it closes.
      const upTo = c.closed_at_ms === null && u?.refused !== true
      steps.push({ label: c.model, kind: 'model', startMs: at(c.granted_at_ms), endMs: at(c.closed_at_ms ?? nowMs), depth: 1, detail, ...(upTo ? { costUpTo: true } : {}) })
    }
  }
  // Stable: records of one moment keep their order (steps, then hooks, then calls).
  steps.sort((a, b) => a.startMs - b.startMs)
  const root: TraceStep = { label: 'Inhouse agent', kind: 'root', startMs: 0, endMs: durationMs, depth: 0, detail: `${turns.length} ${turns.length === 1 ? 'question' : 'questions'}` }
  // The prompt version each turn was sent, when any turn recorded one: additive, so older traces read the same.
  const promptVersions = turns.map(t => t.prompt_version ?? null)
  // And the apps each built prompt named as connected, beside it: null where none was recorded.
  const promptApps = turns.map(t => (t.prompt_apps == null ? null : JSON.parse(t.prompt_apps) as string[]))
  // A single turn's end outcome, on its trace and on its run's trace while the run holds one turn; absent on a run of
  // several turns (the stored answers' own traces carry theirs).
  const outcome = turns.length === 1 ? turnOutcome(turns[0]!) : undefined
  // A turn the server wrote is said in its words for a person: its text is the agent's instructions.
  const source = turns[0]?.source
  const title = isServerTurnSource(source) ? serverTurnTitle(source) : (turns[0]?.text ?? '').slice(0, 120)
  return {
    id, title, durationMs, cost: { minor: Math.round(micro / 10_000), currency: 'USD' },
    tokens: fmtTokens(tokens), steps: [root, ...steps], ...(promptVersions.some(v => v !== null) ? { promptVersions, promptApps } : {}),
    ...(closed ? { usage: sum } : {}), ...(outcome === undefined ? {} : { outcome }),
    ...(asked.length > 0 ? { asks: asked.map(at) } : {}),
    ...(running ? { running: true as const } : {}),
  }
}

export function runsHealth(sql: SqlStorage, nowMs: number, quarantined: number): RunsHealth {
  const n = (q: string, ...a: SqlStorageValue[]) => sql.exec<{ n: number }>(q, ...a).one().n
  const ended = n("SELECT COUNT(*) AS n FROM turns WHERE state = 'ended' AND ended_at_ms >= ?", nowMs - HOUR_MS)
  // Known gap: with `budget_busy` left out, a gate that refuses `held` when it shouldn't (the round 1 F1
  // class) shows on no signal here; only the gate's tests cover it. A hold that leaks still shows on W4's
  // `usage_stranded` after about 2 hours.
  const failed = n(
    "SELECT COUNT(*) AS n FROM turns WHERE state = 'ended' AND ended_at_ms >= ? AND outcome = 'failed' AND COALESCE(failure, '') NOT IN ('cap_reached', 'no_limit', 'turn_budget', 'budget_busy', 'model_off')",
    nowMs - HOUR_MS)
  const stuck = n(
    `SELECT COUNT(*) AS n FROM turns WHERE (state = 'starting' AND starting_deadline_ms < ?)
      OR (state IN ('live', 'ending') AND COALESCE(started_at_ms, created_at_ms) < ?)`,
    nowMs - STUCK_SLACK_MS, nowMs - TURN_LIFE_MS - STUCK_SLACK_MS)
  const damaged = n('SELECT COUNT(*) AS n FROM chat_state WHERE damaged_at_ms >= ?', nowMs - DAY_MS)
  return {
    failures: { ok: failed < FAILED_COUNT_MAX && (ended < FAILED_SAMPLE_MIN || failed / ended <= FAILED_SHARE_MAX), detail: `${failed} of ${ended} failed in the last hour` },
    stuck: { ok: stuck === 0, detail: `${stuck} stuck` },
    damaged: { ok: damaged === 0, detail: `${damaged} damaged in 24 h` },
    quarantined: { ok: quarantined === 0, detail: `${quarantined} quarantined` },
  }
}
