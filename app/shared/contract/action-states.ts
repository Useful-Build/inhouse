// The action states and step states with an underscore, spelled once for the client. scripts/check-icons.mjs reads any
// underscored string in src/ as an icon name, so src/ names it through these constants (as it names `not_found` through
// error-codes.ts). Type-only import: no zod reaches the screens that use it.
import type { ActionCard, ActionState, ActionStepState } from './actions.ts'

export const NEEDS_CHECK = 'needs_check' satisfies ActionState
/** A step of a whole fix that never ran. */
export const NOT_RUN = 'not_run' satisfies ActionStepState

/** How the server's result starts for a change that went out and one that didn't; what it knows beyond that follows. */
export const SENT_TEXT = 'Sent.'
export const FAILED_TEXT = 'It didn’t go out.'

/**
 * Not all of a card that went out was done: part of its one change, or some of a batch's (they failed, or it was stopped before they ran).
 * Here, not with the card's words (ask-card.ts): the thread's fold asks it in Today's first load, which must not carry the card.
 */
export const partOnly = (card: Pick<ActionCard, 'partDone' | 'batch'>): boolean =>
  card.partDone === true || card.batch?.failedCount !== undefined || card.batch?.notRunCount !== undefined
