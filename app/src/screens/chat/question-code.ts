// The question card's code (ChatQuestion.tsx): outside Today's first load, loaded at idle, where a question shows
// (question-part.tsx), or before a chat's page that asks one shows (store-history.ts), so that card draws in its first frame.
import { chunk } from '../../lib/lazy-route'

export const questionCode = chunk(() => import('./ChatQuestion'))

export const questionReady = (): boolean => questionCode.get() !== undefined

/** A failed load doesn't keep the page back: the card loads again where it shows, and fails loud there. */
export const preloadQuestion = (): Promise<void> => questionCode.load().then(() => undefined, (e: unknown) => { console.warn('Inhouse: could not load the question card ahead of its chat.', e) })
