// Each chat card's last read, kept whole for the tab. Ways it could break, written first:
//  - a card drawn again has nothing to start from (it shows its loading line again);
//  - an older card read late replaces a newer one;
//  - a question its card couldn't find isn't kept as such (drawn again, it loads instead of saying it isn't waiting);
//  - a long session's tab keeps every card it ever read, or drops the one just read instead of the least recent.
import { describe, expect, it, vi } from 'vitest'
import type { ActionCard, Question } from '../../agent/types'

vi.mock('../../state/store', () => ({ useUi: { getState: () => ({ scenario: 'Normal' }) } }))

const A = 'ac_AAAAAAAAAAAAAAAAAAAAAA'
const Q = 'qs_AAAAAAAAAAAAAAAAAAAAAA'
const card = (state: ActionCard['state'], rev: number, id = A) => ({ id, rev, state, title: 'Tag order #1001' }) as ActionCard
const question = (state: Question['state']) => ({ id: Q, state, question: 'Which warehouse?' }) as unknown as Question

async function load() {
  vi.resetModules()
  return import('./kept-cards')
}

describe('kept cards', () => {
  it('keeps each card as last read; an older card never replaces a newer one', async () => {
    const { keepAction, lastAction, keepQuestion, lastQuestion } = await load()
    expect(lastAction(A)).toBeUndefined()
    expect(lastQuestion(Q)).toBeUndefined()
    keepAction(card('waiting', 2))
    expect(lastAction(A)?.card).toMatchObject({ state: 'waiting', rev: 2 })
    keepAction(card('approved', 3))
    keepAction(card('waiting', 1))
    expect(lastAction(A)?.card).toMatchObject({ state: 'approved', rev: 3 })
    expect(lastAction(A)?.at).toBeTypeOf('number')
    keepQuestion(Q, null)
    expect(lastQuestion(Q)).toBeNull()
    keepQuestion(Q, question('answered'))
    expect(lastQuestion(Q)).toEqual(question('answered'))
  })

  it('keeps at most CARDS_KEPT cards of each kind, the least recently read going first', async () => {
    const { keepAction, lastAction, keepQuestion, lastQuestion, CARDS_KEPT } = await load()
    const id = (n: number) => `ac_${String(n).padStart(22, '0')}`
    for (let n = 0; n <= CARDS_KEPT; n++) keepAction(card('waiting', 1, id(n)))
    expect(lastAction(id(0))).toBeUndefined()
    expect(lastAction(id(1))).toBeDefined()
    // Read again, the oldest is the newest kept.
    keepAction(card('waiting', 2, id(1)))
    keepAction(card('waiting', 1, id(CARDS_KEPT + 1)))
    expect(lastAction(id(1))).toBeDefined()
    expect(lastAction(id(2))).toBeUndefined()
    keepQuestion(Q, question('answered'))
    expect(lastQuestion(Q)).toBeDefined()
  })
})
