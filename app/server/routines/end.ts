// A routine run's end: the `routine-end` due task the BrandAgent schedules when the slot's turn is final (across a
// question, once, at the true end). It is one D1 batch and every
// delivery runs all of it; each statement is idempotent, so a retry or a revive (route 51) re-runs it safely and
// nothing doubles. A throw before the batch commits leaves nothing written. The report's charts are kept as files
// after it, and change nothing it says. Never `poke` an end id: `poke` schedules with
// no payload, and the outcome lives only in it.
import { addNotice } from '../notices/store.ts'
import type { DueTask, TaskContext, TaskResult } from '../do/brand-agent/scheduler.ts'
import type { ReadGatewayLike } from '../egress/hub.ts'
import type { ConnectGateway } from '../../hub/index/contract.ts'
import { OWN_LIMITS } from '../../shared/protocol/index.ts'
import type { TurnEndPayload } from '../do/brand-agent/ports.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import { readCustomerDetails } from '../db/customer-reads.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { chartFileIds, hashId, slotKeyOfEndTask } from './keys.ts'
import { toolsOffOf } from './tools-off.ts'
import { rulesOf } from '../today/rules.ts'
import { RESULT_HANDLERS } from './results.ts'
import type { EndSlot, ResultOutput } from './results.ts'
import { slotLine } from './rows.ts'
import { alertRoutineFailed } from '../notify-slack/alerts-notices.ts'
import { FIGURES_TASK } from '../today/figures-task.ts'
import { MORNING_CHECK_ROUTINE } from '../today/ids.ts'
import { SUMMARY_TASK, summaryTaskId } from '../today/summary.ts'
import { fileStore } from '../files-io/store.ts'
import { safeError } from '../safe-error.ts'
import { runBellLink } from '../../shared/notify/links.ts'
import { chartsOfRun, keepCharts } from './report-charts.ts'
import { CREATOR_PERSONAL } from './run-access.ts'
import { COULD_NOT_READ, isQuiet, runFacts, summaryOf } from './summary.ts'

export type EndContext = Pick<TaskContext, 'nowMs' | 'env' | 'scheduler'> & { agent: Pick<TaskContext['agent'], 'changed' | 'flushTurn'> }

const OUTCOMES = new Set(['done', 'failed', 'stopped', 'interrupted', 'cancelled'])
/** A failure code as Activity and the bell store it: a fixed code (fields.ts), else `unknown`. */
const CODE = /^[a-z0-9][a-z0-9_.:|-]{0,63}$/
const asCode = (failure: string) => (CODE.test(failure) && !failure.startsWith('m_') ? failure : 'unknown')

function parsePayload(p: unknown): TurnEndPayload {
  const v = p as Partial<TurnEndPayload> | null
  if (!v || typeof v.turnId !== 'string' || typeof v.runId !== 'string' || typeof v.chatId !== 'string'
    || typeof v.outcome !== 'string' || !OUTCOMES.has(v.outcome) || !(v.failure === null || typeof v.failure === 'string')
    || !(v.apiStatus === undefined || typeof v.apiStatus === 'number')
    || !(v.ownLimit === undefined || OWN_LIMITS.includes(v.ownLimit))
    || !(v.failedReads === undefined || (Number.isSafeInteger(v.failedReads) && v.failedReads >= 0))
    || !(v.askedActions === undefined || (Array.isArray(v.askedActions) && v.askedActions.every(id => typeof id === 'string')))) {
    throw new Error('routine-end: the payload is not a turn end')
  }
  return { turnId: v.turnId, runId: v.runId, chatId: v.chatId, outcome: v.outcome, failure: v.failure, structuredOutput: v.structuredOutput ?? null, ...(v.apiStatus === undefined ? {} : { apiStatus: v.apiStatus }), ...(v.ownLimit === undefined ? {} : { ownLimit: v.ownLimit }), ...(v.failedReads === undefined ? {} : { failedReads: v.failedReads }), ...(v.askedActions === undefined ? {} : { askedActions: v.askedActions }) }
}

/**
 * Keeps the charts of the run's report as files; whether the Library may have a new one. None of a run that read a customer's
 * details: what it makes is kept apart, so nobody could open one. The turn's words reach D1 beside this task, so they are
 * written first. A failure is logged, not tried again: the run has ended, and its report draws its charts from its own words.
 */
async function keepReportCharts(ctx: EndContext, slotKey: string, chatId: string, turnId: string): Promise<boolean> {
  let some = false
  try {
    if (await readCustomerDetails(ctx.env.DB, chatId)) return false
    if (!await ctx.agent.flushTurn(turnId)) throw new Error("the turn's words aren't in yet")
    const charts = await chartsOfRun(ctx.env.DB, chatId)
    some = charts.length > 0
    await keepCharts(fileStore({ db: ctx.env.DB, bucket: ctx.env.FILES }), { slotKey, chatId }, charts, ctx.nowMs)
  } catch (err) {
    console.error({ event: 'report_charts_not_kept', slotKey, error: safeError(err) })
  }
  return some
}

export async function routineEnd(task: DueTask, ctx: EndContext): Promise<TaskResult> {
  const slotKey = slotKeyOfEndTask(task.id)
  if (slotKey === null) throw new Error('routine-end: not an end task id')
  const end = parsePayload(task.payload)
  const db = ctx.env.DB
  const now = ctx.nowMs
  const slot = await db.prepare(
    `SELECT s.slot_key, s.routine_id, s.run_id, s.chat_id, s.kind, s.local_date, s.local_time, s.claimed_at_ms, s.state, s.creator_id, s.requested_by,
        s.submit_json, r.kind AS routine_kind, ${CREATOR_PERSONAL} AS creator_personal
      FROM routine_slots s JOIN routines r ON r.id = s.routine_id WHERE s.slot_key = ?`,
  ).bind(slotKey).first<EndSlot & { run_id: string | null; chat_id: string; routine_kind: string; submit_json: string; creator_personal: 0 | 1 }>()
  if (!slot) {
    // Gone to retention, or never made: nothing to land on. Logged loud; the task ends.
    console.error({ event: 'routine_end_no_slot' })
    return { done: true }
  }
  const handler = Object.hasOwn(RESULT_HANDLERS, slot.routine_kind) ? RESULT_HANDLERS[slot.routine_kind] : undefined
  const out: ResultOutput = handler
    ? await handler.run({ ...slot, toolsOff: toolsOffOf(slot.submit_json), rules: rulesOf(slot.submit_json) }, end, { db, nowMs: now, hub: ctx.env.HUB as unknown as ReadGatewayLike, connections: ctx.env.HUB_CONNECT as unknown as Pick<ConnectGateway, 'listConnections' | 'listAccounts'>, turnId: end.turnId, runId: end.runId, ...(ctx.env.BRAND_AGENT ? { tasks: brandAgent(ctx.env), outcomes: brandAgent(ctx.env) } : {}) })
    : { statements: [], summary: null }
  // The BrandAgent sets `failure` only for failed and cancelled ends; every other end takes the handler's, or none. A
  // handler that can say more exactly why the turn failed has the last word.
  const failure = out.turnFailure ?? end.failure ?? out.failure ?? null
  // Who hears of a failure beyond its slot and Activity line: never of the quiet `not_connected`, nor of one the handler
  // shows only where its result is.
  const alerts = failure !== null && failure !== 'not_connected' && out.noAlert !== true
  // The line links the run the slot started (the trace route 33 admits by the slot's ids). A resumed turn ends
  // on a run of its own, which the slot doesn't name; the first end's run stays the slot's (statement 1's COALESCE).
  const traceRun = slot.run_id ?? end.runId
  // A team routine's run that finished: what it did, in fixed words (summary.ts), and whether it did nothing at all. The
  // words go to `summary_text`, never to `result_text`, so only a viewer who may read the run's chat is ever shown them.
  const teamDone = slot.routine_kind === 'agent' && slot.creator_id !== SYSTEM_MEMBER_ID && failure === null && end.outcome === 'done'
  const facts = teamDone ? await runFacts(db, slot.chat_id, [traceRun, end.runId], end.askedActions ?? [], await chartFileIds(slotKey), now) : null
  // It did nothing, and a tool it called couldn't be read: that is no all-clear, so it is never quiet and never "ready".
  const couldNotRead = facts !== null && isQuiet(facts) && (end.failedReads ?? 0) > 0
  const quiet = facts !== null && isQuiet(facts) && !couldNotRead

  const statements: D1PreparedStatement[] = [
    // 1. The slot, matched by key from any state but `ended` (an end that lands on `claimed`, `lost` or `missed` wins).
    db.prepare(
      `UPDATE routine_slots SET state = 'ended', run_id = COALESCE(run_id, ?), turn_id = COALESCE(turn_id, ?), outcome = ?,
          failure = ?, result_text = ?, ended_at_ms = COALESCE(ended_at_ms, ?),
          duration_ms = COALESCE(duration_ms, MAX(0, ? - COALESCE(started_at_ms, claimed_at_ms))), summary_text = ?, quiet = ?,
          failed_step = ?, read_areas_json = ?, skipped_tools_json = ?, report_text = ?, left_out_json = ?
        WHERE slot_key = ? AND state <> 'ended'`,
    ).bind(
      end.runId, end.turnId, end.outcome, failure, out.summary, now, now, facts === null ? null : couldNotRead ? COULD_NOT_READ : summaryOf(facts), quiet ? 1 : 0,
      out.meta?.failedStep ?? null, out.meta?.readAreas ? JSON.stringify(out.meta.readAreas) : null, out.meta ? JSON.stringify(out.meta.skippedTools) : null, out.report ?? null, out.leftOut === undefined ? null : JSON.stringify(out.leftOut), slotKey,
    ),
    // 2. The result handler's own statements.
    ...out.statements,
    // 3. The routine's newest ended slot, by (local_date, claimed_at_ms) as a pair; a last slot gone to retention is older.
    db.prepare(
      `UPDATE routines SET last_slot_key = ? WHERE id = ? AND (last_slot_key IS NULL
          OR NOT EXISTS (SELECT 1 FROM routine_slots WHERE slot_key = routines.last_slot_key)
          OR (SELECT local_date, claimed_at_ms FROM routine_slots WHERE slot_key = routines.last_slot_key) < (?, ?))`,
    ).bind(slotKey, slot.routine_id, slot.local_date, slot.claimed_at_ms),
    // 4. Activity (keyed by the slot), and the bell on a failure anyone is to hear of (`alerts`).
    failure !== null
      ? slotLine(db, { template: 'routine_failed', fields: { code: asCode(failure) }, key: slotKey, runId: traceRun, atMs: now })
      : slotLine(db, { template: out.activity?.template ?? 'routine_ran', fields: out.activity?.fields ?? {}, key: slotKey, runId: traceRun, atMs: now }),
  ]
  // A run that asked for its picks dealt again with the sales change keeps those inputs on its slot too: an end that
  // replaces the figures task without them (a failed turn, a re-delivered end) must not lose the re-pick.
  if (out.figuresRepick !== undefined) {
    statements.push(db.prepare("UPDATE routine_slots SET submit_json = json_set(submit_json, '$.figuresRepick', json(?)) WHERE slot_key = ? AND json_type(submit_json, '$.figuresRepick') IS NULL")
      .bind(JSON.stringify(out.figuresRepick), slotKey))
  }
  if (alerts) {
    const base = { template: 'routine_failed', fields: { code: asCode(failure) }, icon: 'error', link: { to: 'page' as const, page: 'routines' as const }, atMs: now }
    statements.push(addNotice(db, { ...base, id: await hashId('rf_', `${slotKey}|admins`), audience: 'admins' }))
    if (slot.creator_id !== SYSTEM_MEMBER_ID) {
      statements.push(addNotice(db, { ...base, id: await hashId('rf_', `${slotKey}|${slot.creator_id}`), audience: 'member', audienceMemberId: slot.creator_id }))
    }
  }
  // A team routine's run that finished with its report: the bell tells the routine's maker, and opens the run (its maker
  // may always read it). One that did nothing because it couldn't read its tools says that instead. A quiet run (nothing
  // sent, drafted, still waiting, asked or saved, and every read worked) rings nothing. This bell is the run's own, once per
  // slot: a card an earlier run left waiting has its own notice, keyed by the card, which isn't sent again. The store check and the
  // other system routines send their own notices.
  if (facts !== null && !quiet) {
    statements.push(addNotice(db, {
      id: await hashId('rr_', `${slotKey}|${slot.creator_id}`), audience: 'member', audienceMemberId: slot.creator_id, template: couldNotRead ? 'routine_incomplete' : 'routine_ready',
      fields: { routine: slot.routine_id }, icon: couldNotRead ? 'error' : 'event_repeat', link: runBellLink({ kind: 'run', routineId: slot.routine_id, chatId: slot.chat_id }), atMs: now,
    }))
  }
  await db.batch(statements)
  // Never of a run only its maker may read (run-access.ts): the Library is the whole team's.
  const charts = teamDone && slot.creator_personal === 0 && await keepReportCharts(ctx, slotKey, slot.chat_id, end.turnId)
  // The routine's last run, its Activity line, a failure's bell and a check's Today cards, for every open page.
  ctx.agent.changed(['routines', 'activity', 'notifications', 'problems', ...(charts ? ['library' as const] : [])], null)
  // The same failure's fixed notice to the alerts channel, after the end committed. Keyed on the
  // slot, so a re-run end posts once. A throw retries the end, whose every statement is idempotent.
  if (alerts) await alertRoutineFailed(ctx.env, { slotKey, routineId: slot.routine_id, runId: traceRun }, { nowMs: now })
  // Every store check's end, however it ended, runs the morning summary's task: it holds the post to one a day, and waits
  // while a second try is still to come.
  if (slot.routine_id === MORNING_CHECK_ROUTINE) ctx.scheduler.schedule({ id: summaryTaskId(slot.local_date), kind: SUMMARY_TASK, dueAtMs: now })
  // After the store check, whatever its turn's outcome, the figures are read while Shopify is
  // connected (the check's own `not_connected` or `noFigures` says it isn't; a failed turn's own failure takes
  // `failure`'s place, so the handler's is asked too). One task id: a newer check's end restarts it.
  if (slot.routine_id === MORNING_CHECK_ROUTINE && failure !== 'not_connected' && out.failure !== 'not_connected' && out.noFigures !== true) {
    ctx.scheduler.schedule({ id: FIGURES_TASK, kind: FIGURES_TASK, dueAtMs: now, payload: { slotKey, ...(out.figuresRepick ? { repick: out.figuresRepick } : {}) } })
  }
  return { done: true }
}
