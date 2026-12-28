// This visit's Undo. Ways it could fail, written first:
//  1. Undo walks back in the wrong order, or brings back a card someone else has since handled again;
//  2. a refused write leaves the page saying a card was handled;
//  3. a slow refusal of an old click undoes a newer one;
//  4. an asked card loses its task on Done, or keeps it after being brought back and marked done;
//  5. the server isn't told which rule a dismissal made, so its Undo after a reload leaves the rule, or is told a teammate's.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { Problem } from '../agent/types'
import type { HandledCard } from './today-day'

const setAside = vi.hoisted(() => vi.fn<(id: string, reason: string | null) => Promise<void>>())
vi.mock('../agent', () => ({ agent: { setAside } }))
vi.mock('./store-helpers', () => ({ logFailure: () => () => {} }))
const { bringCardBack, leaveList, setCardAside, undoable, useTodayVisit } = await import('./today-visit')

const card = (id: string, over: Partial<HandledCard> = {}): HandledCard => ({ item: { id } as Problem, reason: 'done', state: 'done', at: { iso: '', ms: 1 }, by: 'm_Sam', chatId: null, ...over })
const visit = () => useTodayVisit.getState()
const settle = () => new Promise(resolve => setTimeout(resolve))

beforeEach(() => {
  setAside.mockReset().mockResolvedValue(undefined)
  useTodayVisit.setState({ acts: [], back: {}, stay: false, asked: {} })
})

describe("this visit's Undo", () => {
  test('walks back newest first, over the cards still handled (failure 1)', () => {
    for (const id of ['a', 'b', 'c']) setCardAside(id, 'done')
    const handled = [card('a'), card('c'), card('z')]
    expect(undoable(visit().acts, handled).map(h => h.item.id)).toEqual(['c', 'a'])
    bringCardBack(handled[1]!, false)
    expect(undoable(visit().acts, [card('a'), card('b')]).map(h => h.item.id)).toEqual(['b', 'a'])
    expect(setAside).toHaveBeenLastCalledWith('c', null)
  })

  test('a refused write takes the card off the history, or puts it back on (failure 2)', async () => {
    setAside.mockRejectedValueOnce(new Error('no'))
    setCardAside('a', 'snoozed')
    expect(visit().acts).toEqual(['a'])
    await settle()
    expect(visit().acts).toEqual([])
    setCardAside('b', 'done')
    setAside.mockRejectedValueOnce(new Error('no'))
    bringCardBack(card('b'), true)
    expect(visit()).toMatchObject({ acts: [], stay: true })
    expect(Object.keys(visit().back)).toEqual(['b'])
    await settle()
    expect(visit()).toMatchObject({ acts: ['b'], back: {} })
  })

  test("a slow refusal can't undo a newer click on the same card (failure 3)", async () => {
    let refuse: (e: Error) => void = () => {}
    setAside.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject }))
    setCardAside('a', 'done')
    bringCardBack(card('a'), false)
    setCardAside('a', 'dismissed')
    refuse(new Error('late'))
    await settle()
    expect(visit().acts).toEqual(['a'])
  })

  test('an asked card is saved as done with its task, and loses the task once it is marked another way (failure 4)', () => {
    setCardAside('a', 'asked', { asked: { chatId: 'c_1', by: 'm_Sam' } })
    expect(setAside).toHaveBeenLastCalledWith('a', 'done', true)
    expect(visit().asked.a).toMatchObject({ chatId: 'c_1', by: 'm_Sam' })
    bringCardBack(card('a', { state: 'asked', chatId: 'c_1' }), false)
    expect(visit().asked).toEqual({})
    setCardAside('a', 'done')
    expect(visit().asked).toEqual({})
  })

  test("a dismissal names the rule its press made, never one that was already there (failure 5)", () => {
    const said = { kind: 'late-orders', words: 'preorders', skus: [] } as const
    setCardAside('a', 'dismissed', { why: 'Preorders', rule: { id: 'cr_mine', added: true, said: { ...said, skus: [] } } })
    expect(setAside).toHaveBeenLastCalledWith('a', 'dismissed', false, 'Preorders', 'cr_mine')
    setCardAside('b', 'dismissed', { why: 'Preorders', rule: { id: 'cr_theirs', added: false, said: { ...said, skus: [] } } })
    expect(setAside).toHaveBeenLastCalledWith('b', 'dismissed', false, 'Preorders', undefined)
  })

  test('the list stays through Undo and Redo, until "Show it" or a new card handled from the ring', () => {
    bringCardBack(card('a'), true)
    setCardAside('b', 'done', { onList: true })
    expect(visit().stay).toBe(true)
    leaveList()
    expect(visit().stay).toBe(false)
    bringCardBack(card('a'), true)
    setCardAside('c', 'done')
    expect(visit().stay).toBe(false)
  })
})
