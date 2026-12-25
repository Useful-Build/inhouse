// What the chat shows for a turn the server wrote itself: a long job's continuation, an action's
// result coming back, a question's answer resuming the agent, a check-back the agent set for itself, a fix started from a
// Today card. None is the person's own message, so none ever shows in their bubble or as their words: the live view (src/screens/chat/view.ts) and a reloaded chat (server/db/chats.ts)
// both read these, so the two say the same thing with the same id. House voice: contractions, no dashes.
import { FAIL } from './contract/chat-codes.ts'

/** The `turns.source` of a turn the person didn't type (core.ts). A person's own turn is `person`. */
export type ServerTurnSource = 'job' | 'action' | 'question' | 'check_back' | 'fix'

export const SERVER_TURN_SOURCES: readonly ServerTurnSource[] = ['job', 'action', 'question', 'check_back', 'fix']

/** A check-back's source, by name, for code that can't spell it (src/ reads a quoted snake_case word as an icon name). */
export const CHECK_BACK_SOURCE = 'check_back' satisfies ServerTurnSource

/** A long job's continuation: the agent went on by itself (no button, nothing to answer). */
export const JOB_CARRIED_ON_TEXT = 'Your Inhouse agent carried on with this task by itself.'

/** An action's resume turn: the agent picked the chat up again once the action it proposed was settled. */
export const ACTION_CARRIED_ON_TEXT = 'Your Inhouse agent went on once the action was settled.'

/** A fix's first turn: the person pressed a Today card's button, and the server wrote the instruction. */
export const FIX_STARTED_TEXT = 'Your Inhouse agent started on this problem from Today.'

/**
 * What the chat shows in place of a server-written turn's text, or null for nothing at all. A question's resume has
 * no text (the answer shows on the question's own card), so it shows nothing. Nor does a check-back: the agent said
 * when it would look again in its own answer, and the turn's answer is what the person reads next.
 */
export function serverTurnText(source: ServerTurnSource): string | null {
  switch (source) {
    case 'job': return JOB_CARRIED_ON_TEXT
    case 'action': return ACTION_CARRIED_ON_TEXT
    case 'question': return null
    case 'check_back': return null
    case 'fix': return FIX_STARTED_TEXT
  }
}

/** What the steps window says a server-written turn was, in place of its text (the agent's instructions). */
export function serverTurnTitle(source: ServerTurnSource): string {
  switch (source) {
    case 'job': return JOB_CARRIED_ON_TEXT
    case 'action': return ACTION_CARRIED_ON_TEXT
    case 'question': return 'Your Inhouse agent went on once the question was answered.'
    case 'check_back': return 'Your Inhouse agent checked back on this task by itself.'
    case 'fix': return FIX_STARTED_TEXT
  }
}

/** The sources whose turn shows nothing in place of its text: a stored page leaves their rows out (server/db/chats.ts). */
export const HIDDEN_TURN_SOURCES: readonly ServerTurnSource[] = SERVER_TURN_SOURCES.filter(s => serverTurnText(s) === null)

export const isServerTurnSource = (s: unknown): s is ServerTurnSource => SERVER_TURN_SOURCES.includes(s as ServerTurnSource)

/**
 * The failures of a long job's continuation the thread still shows (with Try again asking the person's own question):
 * the ones that end the job `failed` whatever happens next (jobs/rules.ts `judge`). Every other failure is the job's to
 * carry on from, retry or end for its budget, and its progress row and result card say so; a timeout too, since only the
 * server knows whether a cut came first. The live view (view.ts) and the history projection (projection.ts) both read it.
 */
export const JOB_TURN_FAILURES_SHOWN: ReadonlySet<string> = new Set([FAIL.sdkError, FAIL.modelOff, FAIL.structuredOutput, FAIL.files])
