// The spend bar's arithmetic (Stage 2 A3, mockup 3C). Ways it could mislead, written first:
//  - the fill runs past the bar, or shows a spend past the cap as "room left";
//  - the cap's marker sits at the wrong place when the ceiling is the bar's end, or shows when there is no ceiling;
//  - the bar reads as empty when a cap of nothing (a closed ceiling) has been passed;
//  - an unset or invalid ceiling counts as a limit;
//  - runs are paused (the server's capReached, from its start hold) but the bar shows room left.
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { ceilingDollars, spendMeter } from './spend-meter'

describe('spendMeter', () => {
  it('no ceiling: the bar is the cap, no marker', () => {
    expect(spendMeter(100, 400, null)).toEqual({ fill: 25, capAt: null, reached: false, ceilingHolds: false })
    expect(spendMeter(400, 400, null)).toMatchObject({ fill: 100, reached: true })
    expect(spendMeter(450, 400, null)).toMatchObject({ fill: 100, reached: true })
  })

  it('a ceiling above the cap: the bar is the ceiling and the cap has a marker (the mockup: $146.20 of $250, limit $500)', () => {
    const m = spendMeter(146.2, 250, 500)
    expect(m.fill).toBeCloseTo(29.24, 2)
    expect(m.capAt).toBe(50)
    expect(m.reached).toBe(false)
  })

  it('a cap at the ceiling has no marker; a cap typed above a ceiling lowered since is held to it', () => {
    expect(spendMeter(10, 500, 500, 500).capAt).toBeNull()
    expect(spendMeter(10, 300, 300, 800)).toMatchObject({ ceilingHolds: true, capAt: null })
  })

  it('a cap of nothing (a closed ceiling) reads as full once anything is spent, and empty before', () => {
    expect(spendMeter(0, 0, null)).toMatchObject({ fill: 0, reached: true })
    expect(spendMeter(5, 0, null)).toMatchObject({ fill: 100, reached: true })
  })

  it("the server's capReached shows the reached state before the spend alone reaches the cap", () => {
    expect(spendMeter(390, 400, null, 400, true)).toMatchObject({ reached: true, fill: 97.5 })
    expect(spendMeter(390, 400, null, 400, false).reached).toBe(false)
    expect(spendMeter(400, 400, null, 400, false).reached).toBe(true)
  })

  it('stays inside the bar and the marker stays inside it, for any spend, cap and ceiling', () => {
    const money = fc.integer({ min: 0, max: 200_000 }).map(c => c / 100)
    fc.assert(fc.property(money, money, fc.option(money, { nil: null }), (spent, cap, ceiling) => {
      const m = spendMeter(spent, Math.min(cap, ceiling ?? cap), ceiling)
      expect(m.fill).toBeGreaterThanOrEqual(0)
      expect(m.fill).toBeLessThanOrEqual(100)
      if (m.capAt !== null) { expect(m.capAt).toBeGreaterThan(0); expect(m.capAt).toBeLessThan(100) }
      expect(m.reached).toBe(spent >= Math.min(cap, ceiling ?? cap))
    }))
  })
})

describe('ceilingDollars', () => {
  it('reads valid money, and nothing else counts as a limit', () => {
    expect(ceilingDollars('$500')).toBe(500)
    expect(ceilingDollars('$300.50')).toBe(300.5)
    for (const v of [undefined, '', '$0', '500', '$1,000', 'lots']) expect(ceilingDollars(v), String(v)).toBeNull()
  })
})
