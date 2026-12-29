// What came of an action, in the words both of the agent's notes about one use (actions.ts, steps.ts).
import type { ActionState } from '../../shared/contract/actions.ts'
import { failedWhy } from '../../shared/audit-text.ts'
import { DAY_PASSED } from '../outbox/words.ts'

/** What's left once a purchase order is made: Inhouse never contacts a supplier, so the person sends it. */
export const ORDER_NEXT = 'Now write the message to the supplier in this task, in a fenced code block marked `message`, for the person to copy and send with the file, and say that nothing was sent'

/** A purchase order that wasn't made because its day had passed while it waited: the one failure to ask for again, with a new day. */
export const needsNewDay = (state: ActionState, failCode: string | null, order = false): boolean => order && state === 'failed' && failCode === DAY_PASSED

/**
 * What an action's final state means, for the resume turn. Server words only: never the app's own output. A connected
 * tool that answered with an error of its own went out and isn't done, as the waiting turn is told (egress/actions.ts
 * `ACTION_WORDS.sentError`). A failed send with no stored reason says why in the words Activity uses for its closed code, never the tool's.
 * `byAdmin`: an admin answers the card, so a No is theirs and not the asker's. `order`: a purchase order, which is made in Inhouse and never goes out.
 */
export function outcome(state: ActionState, result: string | null, toolError: boolean, failCode: string | null, order = false, byAdmin = false): string {
  if (order && state === 'sent') return `was made (${result ?? 'its file is in this task'}). ${ORDER_NEXT}`
  if (order && state === 'failed') {
    return `wasn't made, and nothing was saved${needsNewDay(state, failCode, order) ? ', because the day it should arrive had passed: ask the person for a new day' : ''}`
  }
  switch (state) {
    case 'sent':
      if (toolError) return `went out, but it didn't succeed (${result ?? 'the tool answered with an error'}). Don't tell the person it's done`
      return result ? `went out (${result})` : 'went out'
    case 'denied': return `was declined: ${byAdmin ? 'an admin' : 'the person'} said no`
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

/** Words for a line of a turn (turn-context.ts). It holds no square bracket or line break: a card's title holds words the agent chose, and could otherwise end its line and open another. */
export const inLine = (words: string): string => words.replace(/\s+/g, ' ').replaceAll('[', '(').replaceAll(']', ')')

/** A card the person's question, asked again, took back: the agent's session still holds it as waiting. */
export const takenBackWords = (title: string): string => inLine(
  `Your earlier card "${title}" was taken back, so nothing went out and it no longer waits for an answer. Ask for that change again only if the person's message still calls for it.`)
