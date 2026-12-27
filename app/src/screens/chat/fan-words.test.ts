// The card fan's words around its cards (fan-words.ts). Ways they could break, written first:
//  - Shuffle's counter skips a set, runs past the last ("4 of 3") or shows beside one set with no Shuffle;
//  - the hint keeps saying a card is in the composer after the composer is cleared, or after the person clears it and
//    types their own words;
//  - a held-back fan's reason gives way to a card's hint.
import { fc, it as prop } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { HINT, filledAfter, hintOf, setCount } from './fan-words'

describe("Shuffle's counter", () => {
  it('counts each set in turn and wraps to 1 after the last', () => {
    expect([0, 1, 2, 3, 4].map(d => setCount(d, 3))).toEqual(['1 of 3', '2 of 3', '3 of 3', '1 of 3', '2 of 3'])
  })
  it('is not there with one set (no Shuffle) or none', () => {
    expect(setCount(0, 1)).toBeNull()
    expect(setCount(5, 0)).toBeNull()
  })
  prop.prop([fc.nat(10_000), fc.integer({ min: 2, max: 40 })])('always names a set that exists', (deal, sets) => {
    const [at, of] = setCount(deal, sets)!.split(' of ').map(Number)
    expect(of).toBe(sets)
    expect(at! >= 1 && at! <= sets).toBe(true)
  })
})

describe('the hint line', () => {
  const card = { question: 'Which orders are stuck at ShipBob?', routine: false }
  const routine = { question: 'Every morning at 9, tell me what will sell out soon.', routine: true }

  it('says what a card in the composer does, the routine its own words', () => {
    expect(hintOf(null, null)).toBe(HINT.idle)
    expect(hintOf(null, card)).toBe(HINT.filled)
    expect(hintOf(null, routine)).toBe(HINT.routine)
  })

  it('goes back to its first words when the composer is cleared, and stays there as the person types their own', () => {
    const edited = filledAfter(card, `${card.question} Since Friday.`)
    expect(hintOf(null, edited)).toBe(HINT.filled)
    const cleared = filledAfter(edited, '  \n')
    expect(cleared).toBeNull()
    expect(hintOf(null, cleared)).toBe(HINT.idle)
    expect(hintOf(null, filledAfter(cleared, 'My own words'))).toBe(HINT.idle)
  })

  it("a held-back fan says why, whatever card is in the composer", () => {
    expect(hintOf('paused', card)).toBe(HINT.paused)
    expect(hintOf('link', null)).toBe(HINT.link)
    expect(hintOf('notice', routine)).toBe(HINT.notice)
  })
})
