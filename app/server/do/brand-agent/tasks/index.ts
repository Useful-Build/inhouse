// The due-task handler registry (p3-design section 6): every P3 kind (twelve) and its owner's handler, each in the
// owner's own file. This file is orchestrator-only: a new kind is a line here plus its handler.
import type { TaskHandler } from '../scheduler.ts'
import { withSeed } from '../scheduler.ts'
import { authoritySweep } from './authority-sweep.ts'
import { callLease } from './call-lease.ts'
import { flushTurn } from './flush-turn.ts'
import { runAdvance } from './run-advance.ts'
import { turnWatch } from './turn-watch.ts'
import { deferredHook } from './deferred-hook.ts'
import { deferredResume } from './deferred-resume.ts'
import { jobDeadline, jobEnd, jobStep } from '../jobs/tasks.ts'
import { auditCopy } from '../../../audit-copy.ts'
import { createUsageSweep } from '../../../usage/sweep.ts'
import { turnCalls } from '../turn-calls.ts'
import { poolRetry } from '../../runner/pool-retry.ts'
import { chatFileSweep } from '../../../files-io/orphan-sweep.ts'
import { routineTick } from '../../../routines/tick.ts'
import { routineEnd } from '../../../routines/end.ts'
import { stockReads } from '../../../stock/task.ts'
import { todayFigures } from '../../../today/figures-task.ts'
import { todaySummary } from '../../../today/summary.ts'
import { fixSettle } from '../../../today/fix-close.ts'
import { backupTask } from '../../../ops/backup-handlers.ts'
import { retentionTask } from '../../../ops/retention-handlers.ts'
import { outboxSend } from '../../../outbox/dispatch.ts'
import { outboxSweep } from '../../../outbox/sweep.ts'
import { actionDeliver, askTurnEnd, asksSweep, withDelivery } from '../asks.ts'
import { checkBackDue } from '../check-back.ts'
import { EVAL_TASKS } from '@eval-trace'
import { questionExpiry } from '../../../questions/expiry.ts'
import { langfuseRetentionTask } from '../../../trace/retention.ts'
import { slackCard } from '../../../slack/cards.ts'
import { slackSummary } from '../../../slack/summary-redraw.ts'
import { slackInbox } from '../../../slack/inbox-task.ts'
import { slackAnswer, withSlackAnswer } from '../../../slack/turn-end.ts'

declare const __INHOUSE_EVAL_BUILD__: boolean

/**
 * The registry for a build: `evalBuild` adds the eval build's own tasks (server/eval-trace/on.ts, the kept inputs'
 * 7-day TTL). A function so a test can pin the eval build's registry (vitest compiles the product build's).
 */
export function buildTaskHandlers(evalBuild: boolean): Readonly<Record<string, TaskHandler>> {
  return {
    // W1
    'authority-sweep': authoritySweep,
    'turn-watch': turnWatch,
    'run-advance': runAdvance,
    'call-lease': callLease,
    'flush-turn': flushTurn,
    // W1 PR 6 (the P6 seams, A2's brief): P6's `onDeferred` and a resume waiting out a pause.
    'deferred-hook': deferredHook,
    'deferred-resume': deferredResume,
    // A job's steps, its 8-hour cap, and its ledger close and bell notice.
    'job-step': jobStep,
    'job-deadline': jobDeadline,
    'job-end': withSlackAnswer(jobEnd),
    // W4
    'audit-copy': auditCopy,
    // W1 PR 2b gives the sweep the BrandAgent's reader over `model_calls` (A4-approved line).
    'usage-sweep': createUsageSweep(turnCalls),
    // W2
    'pool-retry': poolRetry,
    // W3 follow-up: the chat file orphan sweep (a seed: ensured due now on every start).
    'chat-file-sweep': chatFileSweep,
    // P4 W2
    'routine-tick': withSeed(routineTick, { id: 'routine-tick' }),
    'routine-end': routineEnd,
    // Today build 2, PR 3: the store's figures, scheduled by the store check's end.
    'today-figures': todayFigures,
    // The units each variant sold and its stock, read beside the store check's turn, scheduled when the turn is submitted.
    'stock-reads': stockReads,
    // The morning summary in Slack (`today-summary:<date>`), scheduled by the day's first store check's end.
    'today-summary': todaySummary,
    // A turn's end in a task that fixes a Today problem: the fix closes once nothing is left to change.
    'fix-settle': fixSettle,
    // P8 C1 (its named exception in this file; line A pinged): the nightly backup at 01:30 UTC and the daily retention at
    // 03:30 UTC, each seeded (ensure semantics).
    backup: backupTask,
    retention: retentionTask,
    // One send per approved action (`outbox-send:<id>`), and the outbox's sweep, seeded, every 60 s.
    // Each send's result reaches the chat and the agent at once (`withDelivery`).
    'outbox-send': withDelivery(outboxSend),
    'outbox-sweep': outboxSweep,
    // An action's `action.updated` and its report, a turn's end for its asks, and the asks' sweep (seeded, every 60 s).
    'action-deliver': actionDeliver,
    'ask-turn-end': askTurnEnd,
    'asks-sweep': asksSweep,
    // A chat's check-back (`check-back:<chatId>`): the turn the agent asked to be opened later, to read a job's status.
    'check-back': checkBackDue,
    // A question's 7-day expiry, and the backstop for an answer whose resume never landed.
    'question-expiry': questionExpiry,
    // Deletes this brand's Langfuse traces older than 90 days, once a day (seeded; no key, no work).
    'langfuse-retention': langfuseRetentionTask,
    // Slack: a finished turn's answer in its thread, and the deliveries nobody finished (seeded, every 60 s).
    'slack-answer': slackAnswer,
    'slack-card': slackCard,
    'slack-inbox': slackInbox,
    // The day's morning summary in Slack, edited as its cards are handled, and once more when the day is over.
    'slack-summary': slackSummary,
    // The eval build only (p3-eval-observability rev 2 rec 5): the kept inputs' 7-day TTL (server/eval-trace/on.ts).
    ...(evalBuild ? EVAL_TASKS : {}),
  }
}

export const taskHandlers: Readonly<Record<string, TaskHandler>> = buildTaskHandlers(__INHOUSE_EVAL_BUILD__)
