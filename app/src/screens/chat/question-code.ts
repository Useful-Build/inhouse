// The question card's code (ChatQuestion.tsx): outside Today's first load, loaded at idle, where a question shows
// (question-part.tsx), or before a chat's page that asks one shows (card-code.ts), so that card draws in its first frame.
import { chunk } from '../../lib/lazy-route'

export const questionCode = chunk(() => import('./ChatQuestion'))
