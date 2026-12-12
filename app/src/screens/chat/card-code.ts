// The action card's code (AskCard.tsx, its rows and words): outside Today's first load (scripts/check-bundle.mjs,
// build-support/entry-graph.test.ts), loaded at idle, where a card shows (ask-part.tsx), or before a chat's page that asks
// for a card shows (store-history.ts), so that card draws in its first frame.
import { chunk } from '../../lib/lazy-route'

export const cardCode = chunk(() => import('./AskCard'))

/** Whether the card's code is in. */
export const cardReady = (): boolean => cardCode.get() !== undefined

/**
 * The card's code, loaded before a chat's page that asks for a card shows. A failed load doesn't keep the page back: the
 * card loads again where it shows, and fails loud there.
 */
export const preloadCard = (): Promise<void> => cardCode.load().then(() => undefined, (e: unknown) => { console.warn('Inhouse: could not load the action card ahead of its chat.', e) })
