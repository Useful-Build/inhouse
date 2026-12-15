// The ring's maths. Ways it could fail, written first:
//  - a card's offset isn't its shortest way round, so earlier cards sit on the right, two cards share a place, or the
//    front card isn't at 0;
//  - a card that wraps round sweeps across the front (its new angle more than half a turn from its last one) or lands
//    on the wrong place (not equal to its target mod 360);
//  - a side card's veil is darker than the board's 0.6, isn't clear at the front, or gets lighter further round;
//  - a drag snaps to the wrong card, or to -0;
//  - the money at stake adds an unpriced card, mixes currencies, or loses count of either.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { runs } from '../../../shared/testing/prop-runs'
import { nearestAngle, offsetOf, snapOf, STEP, stakeNote, stakeOf, veilOf, VEIL_MAX, wrap } from './ring'

const params = { numRuns: runs('default') }
const ring = fc.integer({ min: 1, max: 12 }).chain(n => fc.record({ n: fc.constant(n), front: fc.integer({ min: 0, max: n - 1 }) }))

describe('offsetOf', () => {
  test.prop([ring], params)('every card gets its own place, its shortest way round, and the front card is at 0', ({ n, front }) => {
    const offsets = Array.from({ length: n }, (_, i) => offsetOf(i, front, n))
    expect(new Set(offsets).size).toBe(n)
    expect(offsets[front]).toBe(0)
    offsets.forEach((d, i) => {
      expect(wrap(front + d, n)).toBe(i)
      expect(d).toBeGreaterThan(-n / 2 - 0.5)
      expect(d).toBeLessThanOrEqual(n / 2)
    })
  })

  test('six cards from the first: three to the right, two to the left (the board)', () => {
    expect(Array.from({ length: 6 }, (_, i) => offsetOf(i, 0, 6))).toEqual([0, 1, 2, 3, -2, -1])
  })
})

describe('nearestAngle', () => {
  test.prop([fc.integer({ min: -40, max: 40 }).map(k => k * STEP), fc.option(fc.integer({ min: -3600, max: 3600 }), { nil: undefined })], params)(
    'lands on the target mod 360, at most half a turn from where the card stood', (target, last) => {
      const a = nearestAngle(target, last)
      expect(wrap(a - target, 360)).toBe(0)
      if (last === undefined) expect(a).toBe(target)
      else expect(Math.abs(a - last)).toBeLessThanOrEqual(180)
    })

  test('a card wrapping from the far left to the far right goes round the back', () => {
    // Six cards, the ring turned on by one: the card at -80 (two to the left) becomes the one at +160 (three to the right) the long way, -200.
    expect(nearestAngle(160, -80)).toBe(-200)
  })
})

describe('veilOf', () => {
  test.prop([fc.double({ min: -720, max: 720, noNaN: true }), fc.double({ min: 0, max: 720, noNaN: true })], params)('clear at the front, never past 0.6, darker further round', (a, more) => {
    expect(veilOf(0)).toBe(0)
    expect(veilOf(a)).toBeGreaterThanOrEqual(0)
    expect(veilOf(a)).toBeLessThanOrEqual(VEIL_MAX)
    expect(veilOf(Math.abs(a) + more)).toBeGreaterThanOrEqual(veilOf(a))
  })
})

describe('snapOf', () => {
  test.prop([fc.double({ min: -400, max: 400, noNaN: true })], params)('turns to the nearest whole card, the opposite way to the drag', drag => {
    const shift = snapOf(drag)
    expect(Number.isInteger(shift)).toBe(true)
    expect(Object.is(shift, -0)).toBe(false)
    expect(Math.abs(-drag / STEP - shift)).toBeLessThanOrEqual(0.5)
  })
})

describe('stakeOf', () => {
  const money = fc.record({ minor: fc.integer({ min: 0, max: 10_000_000 }), currency: fc.constantFrom('USD', 'EUR') })
  test.prop([fc.array(money, { maxLength: 8 })], params)('adds only priced cards in one currency, and counts the rest', costs => {
    const s = stakeOf(costs)
    const priced = costs.filter(m => m.minor > 0)
    expect(s.unpriced).toBe(costs.length - priced.length)
    if (priced.length === 0) {
      expect(s.total).toBeNull()
      return
    }
    const same = priced.filter(m => m.currency === priced[0]!.currency)
    expect(s.total).toEqual({ minor: same.reduce((t, m) => t + m.minor, 0), currency: priced[0]!.currency })
    expect(s.otherCurrency).toBe(priced.length - same.length)
  })

  test('the note says what the sum leaves out', () => {
    const total = { minor: 100, currency: 'USD' }
    expect(stakeNote({ total, unpriced: 0, otherCurrency: 0 })).toBe('at stake')
    expect(stakeNote({ total, unpriced: 1, otherCurrency: 0 })).toBe('at stake, plus 1 not priced')
    expect(stakeNote({ total, unpriced: 2, otherCurrency: 1 })).toBe('at stake, plus 2 not priced, plus 1 in another currency')
    // Nothing priced: the money reads "Not priced", so the note never says "at stake".
    expect(stakeNote({ total: null, unpriced: 1, otherCurrency: 0 })).toBe('1 card with no amount')
    expect(stakeNote({ total: null, unpriced: 3, otherCurrency: 0 })).toBe('3 cards with no amount')
  })
})
