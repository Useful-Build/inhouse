import { expect, test } from 'vitest'
import type { Question } from '../../agent/types'
import { questionOutcome } from './question-words'

const at = { iso: '2026-11-20T10:00:00.000Z', ms: Date.UTC(2026, 10, 20, 10) }
const q = (o: Partial<Question>): Question => ({
  id: 'q_CCCCCCCCCCCCCCCCCCCCCC', state: 'open', question: 'Which?', options: ['A', 'B'], chatId: null, turnId: 't_FFFFFFFFFFFFFFFFFFFFFF',
  askedBy: 'm_a', askedAt: at, expiresAt: at, answer: null, answeredBy: null, answeredAt: null, ...o,
} as Question)

test('what a question says once it is not open', () => {
  expect(questionOutcome(q({}), false)).toBeNull()
  expect(questionOutcome(q({ state: 'answered', answer: 'A' }), true)).toBe('You answered: A')
  expect(questionOutcome(q({ state: 'answered', answer: 'A' }), false)).toBe('Someone answered first: A')
  // Settled elsewhere and seen only as an event: no option to name, and never "You answered: ".
  expect(questionOutcome(q({ state: 'answered', answer: null }), false)).toBe('This question was answered.')
  expect(questionOutcome(q({ state: 'expired' }), false)).toBe('No one answered in 7 days, so your Inhouse agent stopped waiting.')
  expect(questionOutcome(q({ state: 'closed' }), false)).toBe('Your Inhouse agent stopped waiting for this answer.')
})

test("a Library delete card says what was chosen, and leaves whether it worked to the task: a changed file stops the delete after the answer", () => {
  const file = (n: number) => ({ id: `f_${n}`, name: `list-${n}.csv`, type: 'CSV', size: '4 KB' })
  const card = (files: number, o: Partial<Question>) => q({ options: ['Delete', 'Keep'], libraryDelete: { files: Array.from({ length: files }, (_, i) => file(i)) }, state: 'answered', ...o })
  expect(questionOutcome(card(2, { answer: 'Delete' }), true)).toBe('You chose to delete these files. Your Inhouse agent says in this task if it worked.')
  expect(questionOutcome(card(1, { answer: 'Delete' }), true)).toBe('You chose to delete this file. Your Inhouse agent says in this task if it worked.')
  expect(questionOutcome(card(2, { answer: 'Keep' }), true)).toBe('You kept these files.')
  expect(questionOutcome(card(1, { answer: 'Keep' }), true)).toBe('You kept this file.')
  expect(questionOutcome(card(2, { state: 'expired' }), true)).toBe('No one answered in 7 days, so your Inhouse agent stopped waiting.')
})
