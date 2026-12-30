// What a question's card says once it is no longer open. QuestionCard.tsx draws it.
import type { Question } from '../../agent/types'
import { LIBRARY_DELETE } from '../../../shared/library-delete-card'

/** What a question that is no longer open says. */
export function questionOutcome(q: Question, mine: boolean): string | null {
  switch (q.state) {
    case 'open': return null
    // An answer made elsewhere reaches a card as the state alone (`question.updated`): no option to name.
    // A connect card says what was chosen: Connect, or Not now (its connected line is the card's own, ConnectBody.tsx).
    case 'answered': if (q.connect !== undefined) return mine && q.answer === 'Connect' ? null : q.answer === 'Connect' ? 'An Admin chose Connect.' : q.answer === 'Not now' ? 'Not connected: Not now was chosen.' : 'This card was answered.'
      // A Library delete card says the choice, never that the files are gone: the delete can still be refused after it (a
      // file changed since the card was made), and only the agent's own words in the task say how it went. Nor does it
      // promise those words: a Stop after the choice ends the task without them.
      if (q.libraryDelete !== undefined && mine && q.answer !== null) {
        const files = q.libraryDelete.files.length === 1 ? 'this file' : 'these files'
        return q.answer === LIBRARY_DELETE ? `You chose to delete ${files}.` : `You kept ${files}.`
      }
      return mine ? `You answered: ${answerWords(q) ?? ''}` : q.answer === null ? 'This question was answered.' : `Someone answered first: ${answerWords(q)}`
    case 'expired': return 'No one answered in 7 days, so your Inhouse agent stopped waiting.'
    case 'closed': return 'Your Inhouse agent stopped waiting for this answer.'
  }
}

/** The answer in words: the one answer, or a card's answers numbered in the order asked ("1. Every store · 2. Four weeks"). */
export function answerWords(q: Pick<Question, 'answer' | 'answers'>): string | null {
  if (q.answer === null) return null
  return q.answers === undefined ? q.answer : q.answers.map((a, i) => `${i + 1}. ${a}`).join(' · ')
}
