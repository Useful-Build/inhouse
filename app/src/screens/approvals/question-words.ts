// What a question's card says once it is no longer open. QuestionCard.tsx draws it.
import type { Question } from '../../agent/types'

/** What a question that is no longer open says. */
export function questionOutcome(q: Question, mine: boolean): string | null {
  switch (q.state) {
    case 'open': return null
    // An answer made elsewhere reaches a card as the state alone (`question.updated`): no option to name.
    // A connect card says what was chosen: Connect, or Not now (its connected line is the card's own, ConnectBody.tsx).
    case 'answered': if (q.connect !== undefined) return mine && q.answer === 'Connect' ? null : q.answer === 'Connect' ? 'An Admin chose Connect.' : q.answer === 'Not now' ? 'Not connected: Not now was chosen.' : 'This card was answered.'
      return mine ? `You answered: ${q.answer ?? ''}` : q.answer === null ? 'This question was answered.' : `Someone answered first: ${q.answer}`
    case 'expired': return 'No one answered in 7 days, so your Inhouse agent stopped waiting.'
    case 'closed': return 'Your Inhouse agent stopped waiting for this answer.'
  }
}
