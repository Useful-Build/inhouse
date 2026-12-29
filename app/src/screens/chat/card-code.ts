// The action card's code (AskCard.tsx, its rows and words): outside Today's first load (scripts/check-bundle.mjs,
// build-support/entry-graph.test.ts), loaded at idle, where a card shows (ask-part.tsx), or before a chat's page that asks
// for a card shows (store-history.ts), so that card draws in its first frame.
import { chunk } from '../../lib/lazy-route'
import { questionCode } from './question-code'

export const cardCode = chunk(() => import('./AskCard'))
/** The cards an answer carries (MadeCards.tsx): a draft, a table, the skill or routine it made. */
export const madeCode = chunk(() => import('./MadeCards'))

/** Whether the cards' code is in: an action's, a question's and the ones an answer carries. */
export const cardReady = (): boolean => cardCode.get() !== undefined && questionCode.get() !== undefined && madeCode.get() !== undefined

/**
 * The cards' code, loaded before a chat's page that asks for one shows. A failed load doesn't keep the page back: the
 * card loads again where it shows, and fails loud there.
 */
export const preloadCard = (): Promise<void> => Promise.all([cardCode.load(), questionCode.load(), madeCode.load()])
  .then(() => undefined, (e: unknown) => { console.warn('Inhouse: could not load a card ahead of its chat.', e) })
