// The job engine's rules as pure functions over stored rows: which turn becomes a job, what a job turn's
// end means for its job, which crashed turn keeps its session (spike variant A), and what a person's message does
// to a running job (Wasim's Q4 = B: the agent answers, the job carries on). No storage here: engine.ts applies them.
import type { JobOutcome } from '../../../../shared/contract/jobs.ts'
import { JOB_DONE_LINE, endsWithDoneLine } from '../../../../shared/job-done-line.ts'
import type { CutCause } from './types.ts'

export { JOB_DONE_LINE, endsWithDoneLine }

/** The turn's end as stored, what the rules read. */
export interface TurnEnd {
  outcome: string | null
  failure: string | null
  cancel_why: string | null
  cut_cause: string | null
  person_stop: number
  abandoned: string | null
  steps_n: number
  parts_n: number
}

/**
 * A job turn's end, for its job (N3's table):
 * - `done`: the job ends `done`;
 * - `unfinished`: the turn ended `done` on text that isn't the job's answer (a progress note or an offer): it carries on,
 *   at most `MAX_UNFINISHED` times in a row;
 * - `carry`: it carries on (a per-turn limit, or the server's cut), counted by the no-progress guard;
 * - `retry`: an infrastructure end, retried from the last checkpoint, at most 3 in a row;
 * - `again`: the turn never ran for a passing reason (`pool_full`): tried again, not counted;
 * - `busy`: other turns hold the rest of the month's money (`budget_busy`): refused at its start, or mid-run by the
 *   gate. Tried again after a wait, at most `MAX_BUSY` times in a row;
 * - `{ end }`: the job ends with that outcome.
 */
export type Verdict = 'done' | 'unfinished' | 'carry' | 'retry' | 'again' | 'busy' | { end: JobOutcome; cause?: EndCause }

/** Why a job ended `budget`: the brand's monthly cap, not the job's own budget (the notice says which to raise). */
export type EndCause = 'month_cap'

const CARRY = new Set(['max_turns', 'turn_budget'])
const RETRY = new Set(['session_crashed', 'protocol', 'store', 'unknown'])
const BUDGET = new Set(['cap_reached', 'job_budget'])
/** The server's interrupts that carry the job on (a deadline cut ended the job before it asked). */
const CARRYING_CUTS = new Set<string>(['job_cut', 'message'] satisfies CutCause[])

const budgetEnd = (code: string): Verdict => (code === 'cap_reached' ? { end: 'budget', cause: 'month_cap' } : { end: 'budget' })

/**
 * The done line and its matcher live in shared/job-done-line.ts, re-exported above: the chat and exports strip
 * with the same match the engine judges by, so a change to one is a change to both. A turn that ends in text
 * without it is taken for a progress note, not the answer: the model's own word that the task is finished is
 * the one signal that doesn't depend on how it phrases a note about what comes next.
 */

/** Turns in a row that ended on text without the done line before the job ends `done` anyway (as it did before the line). */
export const MAX_UNFINISHED = 4

/** `open`: the turn's last output is text without the done line (engine.ts reads it from the turn's events). */
export function judge(t: TurnEnd, open = false): Verdict {
  // A person's stop or interrupt cancels the job, whatever the turn's own end (it may race the server's cut).
  if (t.person_stop === 1) return { end: 'cancelled' }
  // A deferred turn whose wait was given up: its result is never delivered.
  if (t.abandoned !== null) return { end: 'cancelled' }
  // A turn cancelled before it ran is stored with no outcome, only its `cancel_why` (core.ts `storeFinal`).
  switch (t.outcome ?? 'cancelled') {
    case 'done': return open ? 'unfinished' : 'done'
    case 'interrupted':
      if (t.cut_cause === 'job_deadline') return { end: 'time' }
      return t.cut_cause !== null && CARRYING_CUTS.has(t.cut_cause) ? 'carry' : { end: 'cancelled' }
    case 'stopped': return { end: 'cancelled' }
    case 'failed': {
      const f = t.failure ?? 'unknown'
      if (CARRY.has(f)) return 'carry'
      // The runner's 30-minute hard stop or the 45-minute backstop after a cut: retried. Inactivity (no cut): failed.
      if (f === 'timeout') return t.cut_cause !== null ? 'retry' : { end: 'failed' }
      if (RETRY.has(f)) return 'retry'
      if (BUDGET.has(f)) return budgetEnd(f)
      if (f === 'budget_busy') return 'busy'
      if (f === 'pool_full') return 'again'
      return { end: 'failed' }
    }
    case 'cancelled': {
      const why = t.cancel_why
      if (why !== null && BUDGET.has(why)) return budgetEnd(why)
      if (why === 'pool_full') return 'again'
      // A continuation queued before the chat began waiting on a person's question starts into the waiting
      // session and is cancelled `session_unusable`. The same text again: it waits out the question (`waiting_answer`)
      // and a damaged session refuses it at once (`session_damaged`), so this never loops.
      if (why === 'session_unusable') return 'again'
      return { end: 'cancelled' }
    }
    default: return { end: 'failed' }
  }
}

/**
 * A continuation that made no new step and no new part (the no-progress guard). A turn cut by a person's `now` message
 * (Q4 = B) never counts: two quick messages mustn't end a job `stuck`; `null` leaves the count as it is.
 */
export const idle = (t: Pick<TurnEnd, 'steps_n' | 'parts_n' | 'cut_cause'>): boolean | null =>
  t.cut_cause === 'message' ? null : t.steps_n === 0 && t.parts_n === 0
/** Two idle continuations in a row end the job `stuck`. */
export const MAX_IDLE = 2
/** Infrastructure retries in a row before the job ends `failed`. */
export const MAX_INFRA_RETRIES = 3
/**
 * Waits in a row for money other turns hold before the job ends for the monthly cap. Each wait is twice the one before
 * (engine.ts), so from a minute they add up to 31: longer than another turn runs before the server cuts it.
 */
export const MAX_BUSY = 5

/** What `promotable` reads besides the turn. */
export interface PromoteFacts {
  /** The texts port is wired. */
  textsWired: boolean
  /** The chat's session after this turn's end. */
  session: string | null
  /** A person's turn is queued in the same run. */
  personQueued: boolean
  /** The chat has a job that hasn't ended. */
  jobLive: boolean
  /** The brand is paused now: Pause ends every job, so none starts while it holds. */
  paused: boolean
  /** Route 27 marked the chat deleted. */
  deleted: boolean
  /** The turn's owner is in the object's removed set. */
  ownerRemoved: boolean
  /**
   * A question's or an action's resume: how the job its asking turn was in ended (the parked turn's job, the action's),
   * or null when that turn was in no job or the job hasn't ended.
   */
  askedJobOutcome: JobOutcome | null
}

/**
 * The turns of a person's chat that may become a job: their own message (route 29), a fix they started, and the turn that picks their task
 * up after they answered a question or an action's result came in. A routine's turns are the system member's, which
 * `promoteIfDue` keeps out.
 */
const PROMOTING_SOURCES = new Set(['person', 'question', 'action', 'fix'])
/**
 * The turns that only pick a task up again: when the job their asking turn was in ran out of its budget or its 8 hours,
 * such a turn (an action's late result, an answer to the job's question) is that job's tail, and making it a job would
 * give it a new budget and a new 8 hours nobody asked for. A resume of a task asked outside that job, and a person's own
 * message, still may.
 */
const RESUME_SOURCES = new Set(['question', 'action'])
const SPENT_OUTCOMES = new Set<JobOutcome>(['budget', 'time'])

/**
 * Whether a turn becomes a job, read inside `storeFinal`'s synchronous step: a person's turn (`PROMOTING_SOURCES`; a
 * job's own turns are already in one, routine turns never become jobs) that ended on a per-turn limit or the
 * server's cut, not stopped by its person, not fenced by a pause, a removal or a delete (on an `ending` turn, or one
 * fenced already, the fence keeps the outcome and writes `cancel_why`, core.ts `fence`), the brand not paused, the chat
 * not deleted, its owner not removed, its session resumable after it, no person's turn queued behind it, no other job
 * alive in the chat, and not the resume of a job that ended on its budget or its time (`RESUME_SOURCES`).
 */
export function promotable(t: TurnEnd & { source: string | null; job_id: string | null }, f: PromoteFacts): boolean {
  if (!f.textsWired || f.paused || f.deleted || f.ownerRemoved || !PROMOTING_SOURCES.has(t.source ?? '') || t.job_id !== null || t.person_stop === 1 || t.cancel_why !== null) return false
  if (RESUME_SOURCES.has(t.source ?? '') && f.askedJobOutcome !== null && SPENT_OUTCOMES.has(f.askedJobOutcome)) return false
  const limit = t.outcome === 'failed' && (t.failure === 'max_turns' || t.failure === 'turn_budget')
  const cut = t.outcome === 'interrupted' && t.cut_cause === 'job_cut'
  return (limit || cut) && f.session === 'resumable' && !f.personQueued && !f.jobLive
}

/** What the recover rule reads (N4, spike variant A). */
export interface RecoverFacts {
  /** The checkpoint the turn's start resumed from (`RunStart.expect`), or null for a fresh session. */
  expect: { mainEntries: number } | null
  /** The chat's stored session now, before this turn's end changes it. */
  session: string | null
  sessionId: string | null
  checkpointMainEntries: number | null
  /** The turn's own run token is fully closed (closed in the same step, before the rule reads it). */
  tokensClosed: boolean
}

/**
 * N4 with the spike's variant A: a turn that crashed after its query ran and before any checkpoint keeps the chat
 * `resumable` at the checkpoint it started from, on either crash path (fenced with the grace over, or ended unfenced
 * through `terminal()`: `endTurn` runs only once the attempt is over on both). A person's turn as much as a job's: the
 * facts below say the checkpoint is still good, whoever's turn came after it, and `damaged` would throw the task's
 * memory away for a container that died. Everything else is `damaged`: a turn with a mirror error (the tail may have a
 * gap), a turn that started a fresh session, a failure outside the retry class.
 */
export function recoverable(
  t: { session_id: string | null; query_ran: number; saw_checkpoint: number; mirror_error: number; outcome: string | null; failure: string | null; cut_cause: string | null },
  f: RecoverFacts,
): boolean {
  if (t.query_ran !== 1 || t.saw_checkpoint !== 0 || t.mirror_error !== 0 || !f.tokensClosed) return false
  if (f.expect === null || f.expect.mainEntries < 1) return false
  if (f.session !== 'resumable' || f.sessionId === null || f.sessionId !== t.session_id) return false
  if (f.checkpointMainEntries !== f.expect.mainEntries) return false
  // An end with no outcome yet is stored `failed protocol` by `endTurn` (a release without a terminal event).
  if (t.outcome !== null && t.outcome !== 'failed') return false
  const failure = t.outcome === null ? 'protocol' : (t.failure ?? 'unknown')
  return RETRY.has(failure) || (failure === 'timeout' && t.cut_cause !== null)
}

/**
 * A task turn (an in-object submit with an end task: a routine's run) whose runner the platform stopped after its query
 * ran: the runner's SIGTERM path, an un-asked `failed stopped`, which is what a rollout replacing its container sends. That
 * is our release, not the agent failing, so the turn is placed once more instead of ending, and its chat keeps the session
 * state it has (never `damaged` for it), as a held stop before anything ran is (A9). Never a person's turn (they see the
 * try-again), a job's (the job retries from its checkpoint), a re-run already, a turn whose mirror failed (its chat is
 * damaged already) or one that made a call that can propose a write (invocations.ts `turnCalledWrite`: a re-run could
 * write twice; a script whose kept result proposed nothing doesn't count). A session that crashed by itself
 * (`session_crashed`) and every other end still end the turn as before.
 */
export function rerunsAfterStop(
  t: { source: string | null; job_id: string | null; requeues: number; mirror_error: number },
  stop: string | undefined,
  calledWrite: boolean,
): boolean {
  return stop === 'stopped' && t.source === 'task' && t.job_id === null && t.requeues === 0 && t.mirror_error === 0 && !calledWrite
}

/**
 * Wasim's Q4 = B (2026-11-26): a person's message in a job's chat never ends the job. The agent answers it in its own
 * turn, then the job carries on; only Cancel stops it. M1-I would change this one line.
 */
export const PERSON_MESSAGE_ENDS_JOB = false
