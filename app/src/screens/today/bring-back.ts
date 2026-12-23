// Brings a handled card back to To do, from any of Today's ways to: the Undo line and its keys, the list's rows, and
// Handled today. The rule saved with it on this visit goes too, or the next check would leave out the card just brought back.
import { agent } from '../../agent'
import { useUi } from '../../state/store'
import { logFailure } from '../../state/store-helpers'
import type { HandledCard } from '../../state/today-day'
import { bringCardBack, useTodayVisit } from '../../state/today-visit'

/** `onList`: from the list of the day's handled cards, which stays. */
export function bringBackWithRule(card: HandledCard, onList: boolean): void {
  // A rule that was already there (`added` false) is a teammate's: it stays.
  const saved = useTodayVisit.getState().rules[card.item.id]
  if (saved?.added) agent.checkRules.remove(saved.id).catch((e: unknown) => {
    logFailure('could not take the rule back')(e)
    useUi.getState().showToast("The card is back, but its rule couldn't be removed. You can remove it from the check's rules.", { icon: 'error', tier: 'error' })
  })
  bringCardBack(card, onList)
}
