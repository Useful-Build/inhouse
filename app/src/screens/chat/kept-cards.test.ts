// Each chat question's last read, kept whole for the tab (an action's card is card-fold.ts's). Ways it could break,
// written first:
//  - a question drawn again has nothing to start from (it shows its loading line again);
//  - a question its card couldn't find isn't kept as such (drawn again, it loads instead of saying it isn't waiting);
//  - a long session's tab keeps every question it ever read, or drops the one just read instead of the least recent.
import { describe, expect, it, vi } from 'vitest'
import type { Question } from '../../agent/types'

vi.mock('../../state/store', () => ({ useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] } }), useUi: { getState: () => ({ scenario: 'Normal' }) } }))

const Q = 'qs_AAAAAAAAAAAAAAAAAAAAAA'
const question = (state: Question['state'], id = Q) => ({ id, state, question: 'Which warehouse?' }) as unknown as Question

async function load() {
  vi.resetModules()
  return import('./kept-cards')
}

describe('kept questions', () => {
  it('keeps each question as last read, and one its card couldn\'t find as null', async () => {
    const { keepQuestion, lastQuestion } = await load()
    expect(lastQuestion(Q)).toBeUndefined()
    keepQuestion(Q, null)
    expect(lastQuestion(Q)).toBeNull()
    keepQuestion(Q, question('answered'))
    expect(lastQuestion(Q)).toEqual(question('answered'))
  })

  it('keeps at most CARDS_KEPT questions, the least recently read going first', async () => {
    const { keepQuestion, lastQuestion, CARDS_KEPT } = await load()
    const id = (n: number) => `qs_${String(n).padStart(22, '0')}`
    for (let n = 0; n <= CARDS_KEPT; n++) keepQuestion(id(n), question('open', id(n)))
    expect(lastQuestion(id(0))).toBeUndefined()
    expect(lastQuestion(id(1))).toBeDefined()
    // Read again, the oldest is the newest kept.
    keepQuestion(id(1), question('answered', id(1)))
    keepQuestion(id(CARDS_KEPT + 1), question('open', id(CARDS_KEPT + 1)))
    expect(lastQuestion(id(1))).toBeDefined()
    expect(lastQuestion(id(2))).toBeUndefined()
  })
})
