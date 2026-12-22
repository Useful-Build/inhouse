// The ring's maths. Ways it could fail, written first:
//  - a card's offset isn't its shortest way round, so earlier cards sit on the right, two cards share a place, or the
//    front card isn't at 0;
//  - a card that wraps round sweeps across the front (its new angle more than half a turn from its last one) or lands
//    on the wrong place (not equal to its target mod 360);
//  - a side card's veil is darker than the board's 0.6, isn't clear at the front, or gets lighter further round;
//  - a drag snaps to the wrong card, or to -0;
//  - the money at stake adds an unpriced card or money no card shows, mixes currencies, or miscounts the cards it covers;
//  - a card leads with a placeholder instead of its number, its money or nothing.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { runs } from '../../../shared/testing/prop-runs'
import { fmtMoney, type Display } from '../../lib/format'
import { nearestAngle, offsetOf, snapOf, STEP, headerStake, leadOf, stakeOf, veilOf, VEIL_MAX, wrap } from './ring'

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

describe('leadOf', () => {
  const d: Display = { locale: 'en-US', timeZone: 'UTC' }
  const cost = { minor: 123594, currency: 'USD' }
  const none = { minor: 0, currency: 'USD' }
  test('the number the check counted, else the money, else nothing: never a placeholder', () => {
    expect(leadOf({ headline: { figure: '4', words: 'units short' }, cost }, d)).toEqual({ figure: '4', words: 'units short' })
    expect(leadOf({ headline: { figure: '4', words: 'units short' }, cost: none }, d)).toEqual({ figure: '4', words: 'units short' })
    expect(leadOf({ headline: { words: 'refunded in 24 hours' }, cost }, d)).toEqual({ figure: '$1,235.94', words: 'refunded in 24 hours' })
    expect(leadOf({ headline: { words: 'refunded in 24 hours' }, cost: none }, d)).toBeNull()
  })
  test('a card from before the check gave a number: its money at stake, or nothing', () => {
    expect(leadOf({ cost }, d)).toEqual({ figure: '$1,235.94', words: 'at stake' })
    expect(leadOf({ cost: none }, d)).toBeNull()
  })
  test('a counted kind this check gave no number leads with nothing, whatever its money', () => {
    expect(leadOf({ headline: null, cost }, d)).toBeNull()
    expect(leadOf({ headline: null, cost: none }, d)).toBeNull()
  })
})

describe('stakeOf', () => {
  const money = fc.record({ minor: fc.integer({ min: 0, max: 10_000_000 }), currency: fc.constantFrom('USD', 'EUR') })
  test.prop([fc.array(money, { maxLength: 8 })], params)('adds only priced cards in one currency, and counts the rest', costs => {
    const s = stakeOf(costs.map(cost => ({ cost })))
    const priced = costs.filter(m => m.minor > 0)
    if (priced.length === 0) {
      expect(s).toBeNull()
      return
    }
    const same = priced.filter(m => m.currency === priced[0]!.currency)
    expect(s!.total).toEqual({ minor: same.reduce((t, m) => t + m.minor, 0), currency: priced[0]!.currency })
    const other = priced.length - same.length
    expect(s!.note).toBe(`at stake${same.length === costs.length ? '' : ` in ${same.length} of ${costs.length}`}${other > 0 ? `, plus ${other} in another currency` : ''}`)
  })

  const headline = fc.constantFrom(undefined, null, { words: 'refunded in 24 hours' }, { figure: '4', words: 'units short' })
  test.prop([fc.array(fc.record({ cost: money, headline }), { maxLength: 8 })], params)('is the money the cards show, and nothing else', cards => {
    const d: Display = { locale: 'en-US', timeZone: 'UTC' }
    const s = stakeOf(cards)
    const shown = cards.filter(c => leadOf(c, d)?.figure === fmtMoney(c.cost, d, { cents: 'always' }))
    expect(s === null).toBe(shown.length === 0)
    if (s === null) return
    const same = shown.filter(c => c.cost.currency === shown[0]!.cost.currency)
    expect(s.total).toEqual({ minor: same.reduce((t, c) => t + c.cost.minor, 0), currency: shown[0]!.cost.currency })
  })

  test('the note says what the sum leaves out', () => {
    const usd = { cost: { minor: 100, currency: 'USD' } }
    const none = { cost: { minor: 0, currency: 'USD' } }
    const eur = { cost: { minor: 100, currency: 'EUR' } }
    const counted = { ...eur, headline: { figure: '4', words: 'units short' } }
    expect(stakeOf([usd, usd])).toEqual({ total: { minor: 200, currency: 'USD' }, note: 'at stake' })
    expect(stakeOf([usd, usd, none])?.note).toBe('at stake in 2 of 3')
    expect(stakeOf([usd, eur, usd])).toEqual({ total: { minor: 200, currency: 'USD' }, note: 'at stake in 2 of 3, plus 1 in another currency' })
    // Money on a card that leads with a count isn't added, sets no currency and isn't "in another currency".
    expect(stakeOf([counted, usd, { ...usd, headline: null }])).toEqual({ total: { minor: 100, currency: 'USD' }, note: 'at stake in 1 of 3' })
    expect(stakeOf([counted, counted])).toBeNull()
    // No card has money: no sum, and nothing in its place.
    expect(stakeOf([none, none])).toBeNull()
    expect(stakeOf([])).toBeNull()
  })
})

describe('headerStake', () => {
  const usd = { cost: { minor: 100, currency: 'USD' } }
  const eur = { cost: { minor: 100, currency: 'EUR' } }
  const none = { cost: { minor: 0, currency: 'USD' } }
  test('handling the last card leaves "nothing left" only where a card had an amount', () => {
    expect(headerStake([usd], [none])).toEqual({ total: usd.cost, note: 'at stake' })
    // The cards still to do have no money: the handled ones' doesn't stand in for it.
    expect(headerStake([none], [usd])).toBeNull()
    expect(headerStake([], [none, eur])).toEqual({ total: { minor: 0, currency: 'EUR' }, note: 'nothing left at stake' })
    expect(headerStake([], [none, none])).toBeNull()
    expect(headerStake([], [{ ...usd, headline: { figure: '4', words: 'units short' } }, { ...usd, headline: null }])).toBeNull()
  })
})
