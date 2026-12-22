// What came of an action, in the words both of the agent's notes about one use (actions.ts, steps.ts).
import type { ActionState } from '../../shared/contract/actions.ts'
import { failedWhy } from '../../shared/audit-text.ts'

/**
 * What an action's final state means, for the resume turn. Server words only: never the app's own output. A connected
 * tool that answered with an error of its own went out and isn't done, as the waiting turn is told (egress/actions.ts
 * `ACTION_WORDS.sentError`). A failed send with no stored reason says why in the words Activity uses for its closed code, never the tool's.
 */
export function outcome(state: ActionState, result: string | null, toolError: boolean, failCode: string | null): string {
  switch (state) {
    case 'sent':
      if (toolError) return `went out, but it didn't succeed (${result ?? 'the tool answered with an error'}). Don't tell the person it's done`
      return result ? `went out (${result})` : 'went out'
    case 'denied': return 'was declined: the person said no'
    case 'failed': return failCode === null ? "didn't go out, and nothing was changed" : `didn't go out (${failedWhy(failCode)}), and nothing was changed`
    case 'undone': return 'was undone before it went out, so nothing was changed'
    case 'withdrawn': return 'was withdrawn, so nothing went out'
    case 'expired': return 'expired: no one answered in 7 days, so nothing went out'
    case 'needs_check': return "may or may not have gone out, so a person was asked to check it; don't try it again"
    case 'waiting': return 'is still waiting for an answer'
    case 'approved':
    case 'sending': return 'was approved and is being sent'
  }
}
