// Brings a handled card back to To do, from any of Today's ways to: the Undo line and its keys, the list's rows, and
// Handled today. The rule saved with it on this visit goes too, or the next check would leave out the card just brought
// back; the list's Redo saves it again.
import { agent } from '../../agent'
import { useUi } from '../../state/store'
import { logFailure } from '../../state/store-helpers'
import type { HandledCard } from '../../state/today-day'
import { bringCardBack, setCardAside, useTodayVisit, type AsideState } from '../../state/today-visit'

/** Each card's rule on its way out. A Redo waits for it: saved before that, the rule would go right after. */
const leaving = new Map<string, Promise<void>>()
/** The cards whose Redo is on its way: a second press does nothing. */
const redoing = new Set<string>()

/** `onList`: from the list of the day's handled cards, which stays. */
export function bringBackWithRule(card: HandledCard, onList: boolean): void {
  const { id } = card.item
  // A rule that was already there (`added` false) is a teammate's: it stays.
  const saved = useTodayVisit.getState().rules[id]
  if (!saved?.added) return bringCardBack(card, onList)
  leaving.set(id, agent.checkRules.remove(saved.id).catch((e: unknown) => {
    logFailure('could not take the rule back')(e)
    useUi.getState().showToast("The card is back, but its rule couldn't be removed. You can remove it from the check's rules.", { icon: 'error', tier: 'error' })
  }))
  bringCardBack({ ...card, rule: saved }, onList)
}

/** The list's Redo: the card is handled as it was, with the rule its Undo took back. */
export async function redoWithRule(card: HandledCard, state: AsideState): Promise<void> {
  const { rule, chatId, by } = card
  const { id } = card.item
  const asked = chatId === null ? undefined : { chatId, by }
  if (!rule) return setCardAside(id, state, { asked, onList: true })
  if (redoing.has(id)) return
  redoing.add(id)
  try {
    await leaving.get(id)
    const { rule: again, added } = await agent.checkRules.add(rule.said)
    // The same id: its removal was refused, so it's still the rule this person made.
    setCardAside(id, state, { onList: true, rule: { ...rule, id: again.id, added: added || again.id === rule.id } })
  } catch (e) {
    logFailure('could not save the rule again')(e)
    useUi.getState().showToast("The rule couldn't be saved again, so the card is still on Today. Try again.", { icon: 'error', tier: 'error' })
  } finally {
    redoing.delete(id)
  }
}
