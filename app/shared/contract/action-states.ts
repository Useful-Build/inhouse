// The action states and step states with an underscore, spelled once for the client. scripts/check-icons.mjs reads any
// underscored string in src/ as an icon name, so src/ names it through these constants (as it names `not_found` through
// error-codes.ts). Type-only import: no zod reaches the screens that use it.
import type { ActionState, ActionStepState } from './actions.ts'

export const NEEDS_CHECK = 'needs_check' satisfies ActionState
/** A step of a whole fix that never ran. */
export const NOT_RUN = 'not_run' satisfies ActionStepState
