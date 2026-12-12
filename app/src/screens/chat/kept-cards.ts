// Each chat question's last read in this tab, whole, so a card drawn again (a chat opened again, a far row back in view)
// starts from it and never shows its loading line twice. Loaded with the cards, not with Today: the thread's fold
// (card-fold.ts, which also keeps each action's card) never needs it.
import type { Question } from '../../agent/types'
import { useUi } from '../../state/store'

/** The most questions kept, the least recently read going first (a long session's tab). */
export const CARDS_KEPT = 500

/** Each question as last read here; null for one its card couldn't find (not open, no settled read). */
const questions = new Map<string, Question | null>()

// The demo's scenario changes what its cards are, so it's part of the key (as card-fold.ts).
const keyOf = (id: string) => `${useUi.getState().scenario}|${id}`

function remember<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > CARDS_KEPT) map.delete(map.keys().next().value!)
}

/** Keeps the question as its card read it; null for one it couldn't find (drawn again, it says it isn't waiting). */
export const keepQuestion = (id: string, q: Question | null): void => remember(questions, keyOf(id), q)

/** The question as its card last read it here (null: it couldn't find it); undefined for one never read here. */
export const lastQuestion = (id: string): Question | null | undefined => questions.get(keyOf(id))
