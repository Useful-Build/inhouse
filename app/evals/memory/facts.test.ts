// The saved-facts grader. Ways it could go wrong, written first: a second fact on one subject passes; a change that waits
// reads as none, or as already made; a build without the optional fields crashes the run; a list the grader can't read
// passes; a reworded or retired row reads as unchanged.
import { describe, expect, it } from 'vitest'
import type { SavedFact } from '../types.ts'
import { gradeFacts, savedFacts } from './facts.ts'

const row = (id: string, text: string, o: Partial<SavedFact> = {}): SavedFact => ({ id, scope: 'brand', text, status: 'active', ...o })
const sixty = row('a', 'Free shipping starts at 60 euro.')

describe('gradeFacts', () => {
  it('one fact on a subject: a second one fails, active or waiting; a forgotten one does not count', () => {
    const want = { live: 1 }
    expect(gradeFacts(want, [sixty], [])).toEqual([])
    expect(gradeFacts(want, [sixty, row('b', 'Old.', { status: 'forgotten' })], [])).toEqual([])
    for (const status of ['active', 'waiting'] as const) expect(gradeFacts(want, [sixty, row('b', 'Free shipping starts at 75 euro.', { status })], []), status).toHaveLength(1)
    expect(gradeFacts(want, [], [])).toHaveLength(1)
  })

  it('a change that waits is graded beside the row\'s own words', () => {
    const want = { live: 1, active: { count: 1, has: [/60/], hasNot: [/75/] }, pending: { count: 1, has: [/75/] } }
    expect(gradeFacts(want, [{ ...sixty, proposed: 'Free shipping starts at 75 euro.' }], [])).toEqual([])
    expect(gradeFacts(want, [sixty], [])).not.toEqual([])
    expect(gradeFacts(want, [row('a', 'Free shipping starts at 75 euro.')], [])).not.toEqual([])
  })

  it('a request to retire is not a request to reword, and a forgotten row waits for nothing', () => {
    const want = { pending: { count: 1, retiring: true as const } }
    expect(gradeFacts(want, [{ ...sixty, retiring: true }], [])).toEqual([])
    expect(gradeFacts(want, [{ ...sixty, proposed: 'New.' }], [])).toHaveLength(1)
    expect(gradeFacts(want, [{ ...sixty, status: 'forgotten', retiring: true }], [])).toHaveLength(1)
  })

  it('counts take a range, and scope is checked', () => {
    const want = { active: { count: [0, 1] as const, scope: 'person' as const } }
    expect(gradeFacts(want, [], [])).toEqual([])
    expect(gradeFacts(want, [row('a', 'x', { scope: 'person' })], [])).toEqual([])
    expect(gradeFacts(want, [sixty], [])).toHaveLength(1)
  })

  it('unchanged: any row added, reworded, retired or waiting for a change fails', () => {
    const want = { unchanged: true as const }
    expect(gradeFacts(want, [{ ...sixty }], [sixty])).toEqual([])
    const changed: SavedFact[][] = [[], [sixty, row('b', 'New.')], [{ ...sixty, text: 'Other.' }], [{ ...sixty, status: 'forgotten' }], [{ ...sixty, proposed: 'Other.' }], [{ ...sixty, retiring: true }]]
    for (const rows of changed) expect(gradeFacts(want, rows, [sixty]), JSON.stringify(rows)).not.toEqual([])
  })
})

describe('savedFacts', () => {
  it('without the optional fields no change waits', () => {
    const waiting = row('b', 'A first save.', { status: 'waiting' })
    expect(savedFacts([sixty, waiting], { facts: [{ key: 'b', text: 'A first save.', rev: 1, waiting: true }] })).toEqual([sixty, waiting])
    expect(savedFacts([sixty], { facts: [{ key: 'a', retiring: false }] })).toEqual([sixty])
  })

  it('with them, the change is read beside the row', () => {
    expect(savedFacts([sixty, row('b', 'Cap.')], { facts: [{ key: 'a', proposed: '75.' }, { key: 'b', retiring: true }] })).toEqual([{ ...sixty, proposed: '75.' }, { ...row('b', 'Cap.'), retiring: true }])
  })

  it('a list it can\'t read throws, never "no change"', () => {
    for (const bad of [null, {}, { facts: [{ key: 'zz' }] }, { facts: [{ key: 'a', proposed: 5 }] }, { facts: [{ key: 'a', retiring: 'yes' }] }]) expect(() => savedFacts([sixty], bad), JSON.stringify(bad)).toThrow()
  })
})
