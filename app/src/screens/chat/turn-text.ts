// The words the chat says about a turn's end and about a refused send. Loads with the first send (run.ts); the notes and
// notices that show without a run are in notes.ts. House voice: contractions, no dashes, plain.
import type { TurnFailure } from '../../../shared/contract/runs'
import type { FileRefusalReason } from '../../../shared/contract/attachments'
import type { StoredMessage } from '../../agent/types'
import type { ChatMessage } from '../../agent/types'
import { CANCEL, FAIL, NOTICE } from '../../../shared/contract/chat-codes'
import { RETIRED } from '../../../shared/modes'
import { SEND_FORBIDDEN, MODEL_OFF_FAILED, MODEL_OFF_REFUSED, NOTICE_TEXT, RUN_FAILED, STOPPED_NOTE } from './notes'
import { FILE_REFUSAL, RATE_LIMITED, REASON } from '../../../shared/contract/error-codes'
import { keptTypesText } from '../../../shared/files/kept-types'
import { badNameWhy } from '../../lib/file-name-words'
export { badNameWhy }

/** Why a failed turn failed, in the person's words. */
export const FAILURE_TEXT: Record<TurnFailure, string> = {
  [FAIL.sessionCrashed]: RUN_FAILED,
  [FAIL.protocol]: RUN_FAILED,
  [FAIL.store]: RUN_FAILED,
  [FAIL.files]: "Your Inhouse agent couldn't save a file it made, so it stopped.",
  [FAIL.timeout]: 'This answer took too long, so your Inhouse agent stopped it.',
  [FAIL.sdkError]: RUN_FAILED,
  // U-20: the step limit is an admin's setting (`t:max_turns`).
  [FAIL.maxTurns]: 'This answer needed more steps than one answer may take, so it stopped. Ask again to carry on, or ask an admin to raise the limit.',
  [FAIL.turnBudget]: 'This answer reached the spending limit for one answer, so it stopped.',
  // Only the model gate fails a turn for the cap (S-45): its next step's worst case didn't fit what's left this month, or
  // the answer was cut short at it. These words name no model: `failureText` adds the cheaper mode when the server named
  // one. A turn refused at the cap itself is cancelled instead (CANCELLED_TEXT).
  [FAIL.capReached]: "There isn't enough left of this month's spending limit, so this answer stopped. An admin can raise the monthly spending limit in Settings.",
  [FAIL.noLimit]: 'No monthly spending limit is set, so this answer stopped. An admin can set one in Settings > Spending.',
  [FAIL.budgetBusy]: "This answer waited for others to finish and didn't get its turn. Try again in a minute.",
  [FAIL.poolFull]: 'Your Inhouse agent is busy right now. Try again in a moment.',
  [FAIL.unknown]: RUN_FAILED,
  [FAIL.modelOff]: MODEL_OFF_FAILED,
  // Only a routine's run asks for structured output (P4), and no person's chat shows one: the generic words.
  [FAIL.structuredOutput]: RUN_FAILED,
  // Only a job's turn fails for its job budget (Stage 1, N5), and jobs are off until M1-P: the generic words. M1-D words it.
  [FAIL.jobBudget]: RUN_FAILED,
}

/**
 * A failed turn's words. `cheaper`: the cheaper mode the server named for a turn stopped at the cap (a person's chat turn on a
 * model with something cheaper below it); absent, nothing is suggested: never a model that isn't there. The name is kept with
 * the turn, so an old one may name the mode that is gone: that counts as absent.
 */
export function failureText(reason: TurnFailure, cheaper: string | undefined): string {
  if (reason === FAIL.capReached && cheaper !== undefined && cheaper !== RETIRED.label) {
    return `There isn't enough left of this month's spending limit for this model, so this answer stopped. Pick a cheaper model, like ${cheaper}, and ask again, or an admin can raise the monthly spending limit in Settings.`
  }
  return FAILURE_TEXT[reason] ?? RUN_FAILED
}

/** A file the agent made that wasn't saved (the `file.refused` event), with its name. */
export function fileRefusedText(name: string, reason: FileRefusalReason): string {
  const made = `Your Inhouse agent made ${name}, but`
  switch (reason) {
    case FILE_REFUSAL.tooLarge: return `${made} it wasn't saved because it's too big (the limits are 20 MB for a text file, 50 MB for any other file and 200 MB for the whole answer).`
    case FILE_REFUSAL.tooMany: return `${made} it wasn't saved because this answer made too many files.`
    // U-20 (W10): a product rule, not a team setting. The list is the server's own (shared/files/kept-types.ts).
    case FILE_REFUSAL.typeNotAllowed: return `${made} Inhouse can't keep that type of file. It can keep ${keptTypesText()}.`
    case FILE_REFUSAL.saveFailed: return `${made} it couldn't be saved. Ask again to try once more.`
    case FILE_REFUSAL.badName: return `${made} it wasn't saved because ${badNameWhy(name)}.`
  }
}

/** The most left-out files a note names; the rest are counted. */
const LEFT_OUT_NAMED = 5

/** The runner's last `leftOut` entry past its cap (runner files.ts `capLeftOut`): how many more there were. A path never looks like it (it starts with its folder). */
const MORE_TAIL = /^and (\d+) more$/

/** The task's earlier files a run couldn't bring back (the `files.restored` event's `leftOut`), named without their folder. */
export function filesLeftOutText(leftOut: readonly string[]): string {
  const tail = MORE_TAIL.exec(leftOut.at(-1) ?? '')
  const paths = tail ? leftOut.slice(0, -1) : leftOut
  const names = paths.slice(0, LEFT_OUT_NAMED).map(p => p.replace(/^(inputs|outputs)\//, ''))
  const more = paths.length - names.length + (tail ? Number(tail[1]) : 0)
  const list = more > 0 ? `${names.join(', ')} and ${more} more` : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]
  // U-20: the runner leaves a file out for the restore's size cap or for holding too many emails, ids or order numbers to
  // track; its event doesn't say which, so the words name both rather than claim one.
  return `Some of this task's earlier files couldn't be brought back into this answer (too big together, or holding more emails, ids or order numbers than Inhouse can track in one file), so your Inhouse agent can't use these: ${list}.`
}

/** Why a turn that was waiting never ran. Null: nothing to say (the person removed or deleted it, or the turn they stopped says it). */
export const CANCELLED_TEXT: Record<(typeof CANCEL)[keyof typeof CANCEL], string | null> = {
  [CANCEL.paused]: 'Your Inhouse agent was paused, so this question was not asked.',
  [CANCEL.removed]: null,
  [CANCEL.deleted]: null,
  [CANCEL.capReached]: "Your team has reached its spending limit, so this answer didn't run.",
  [CANCEL.noLimit]: "No monthly spending limit is set, so this answer didn't run. An admin can set one in Settings > Spending.",
  [CANCEL.poolFull]: FAILURE_TEXT[FAIL.poolFull],
  [CANCEL.sessionUnusable]: "This task's memory couldn't be saved, so this question was not asked.",
  // Only a job's turn is cancelled for its job budget (Stage 1, N5); the job's own end says why. Jobs are off until M1-P.
  [CANCEL.jobBudget]: null,
  [CANCEL.stopped]: null,
}

/**
 * What a cancel says. A turn that had already streamed part of its answer when the pause stopped it says the answer stopped; one
 * that never produced anything says the question was not asked. The live view and a reload both ask this with the same fact
 * (the turn has an agent message), so they read alike and, with the same id, show once.
 */
export const cancelledText = (why: keyof typeof CANCELLED_TEXT, streamed: boolean): string | null =>
  why === CANCEL.paused && streamed ? 'Your Inhouse agent was paused, so this answer stopped.' : CANCELLED_TEXT[why]

/**
 * A stored history page in the words the live stream used. A file note's row becomes the note `file.refused` or
 * `files.restored` showed live (view.ts), with the same id. A turn's end row (the server's projection.ts) becomes the
 * message its live `turn.finished` or `turn.cancelled` showed (view.ts: the failure, the stopped note or the cancel note), with the same id, so the two show once; one with
 * nothing to say is left out. Every other message is kept as it is.
 */
export function historyMessages(page: readonly StoredMessage[]): ChatMessage[] {
  const out: ChatMessage[] = []
  for (const m of page) {
    if (m.role === 'event' && m.note !== undefined) {
      out.push({ id: m.id, role: 'event', text: 'refused' in m.note ? fileRefusedText(m.note.refused.name, m.note.refused.reason) : filesLeftOutText(m.note.leftOut) })
    } else if (m.role !== 'event' || m.end === undefined) {
      out.push(m)
    } else if ('failure' in m.end) {
      out.push({ id: m.id, role: 'agent', trace: m.turnId, at: m.at, part: { type: 'error', text: failureText(m.end.failure, m.end.cheaper), retryQuestion: m.end.retryQuestion } })
    } else if ('outcome' in m.end) {
      out.push({ id: m.id, role: 'event', text: STOPPED_NOTE })
    } else {
      const text = cancelledText(m.end.why, page.some(x => x.role === 'agent' && x.turnId === m.turnId))
      if (text != null) out.push({ id: m.id, role: 'event', text })
    }
  }
  return out
}

/** Whether Try again could ever work for this refusal: a plain refusal for the role never can. */
export const sendRetryable = (e: { code: string; reason?: string }): boolean => !(e.code === 'forbidden' && e.reason === undefined)

/** A send refused for a file's name, when the name isn't known here: both rules. */
const BAD_NAME_TEXT = "A file's name can't be used. Keep it under 200 letters or numbers, with no # or \\. Rename it and try again."

/** Why the agent refused a send, in the person's words (the reason when there is one, else the code). */
export function sendFailureText(e: { code: string; reason?: string }): string {
  switch (e.reason) {
    case REASON.paused: return NOTICE_TEXT[NOTICE.paused]
    case REASON.modelOff: return MODEL_OFF_REFUSED
    case REASON.sessionDamaged: return NOTICE_TEXT[NOTICE.sessionDamaged]
    case REASON.inSlack: return 'This task is from Slack. Reply in its thread there, or start a new task.'
    case REASON.waitingAnswer: return 'This task is waiting for an answer from you first.'
    case REASON.providerChanged: return "This task was started with a different AI provider, so it can't go on here. Start a new task to keep asking."
    case REASON.queueFull: return 'Too many messages are waiting in this task. Ask again when some have been answered.'
    case REASON.draining: return 'Inhouse is restarting. Ask again in a minute.'
    case REASON.removed: return "You're no longer on this team."
    case REASON.badName: return BAD_NAME_TEXT
    default: return e.code === RATE_LIMITED ? 'Too many messages at once. Ask again in a minute.' : !sendRetryable(e) ? SEND_FORBIDDEN : RUN_FAILED
  }
}

