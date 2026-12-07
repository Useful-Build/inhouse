// The spend bar's arithmetic. Ways it could mislead, written first:
//  - the fill runs past the bar, or shows a spend past the cap as "room left";
//  - the bar reads as empty when a cap of nothing has been passed;
//  - runs are paused (the server's capReached, from its start hold) but the bar shows room left.
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { spendMeter } from './spend-meter'

describe('spendMeter', () => {
  it('the bar is the cap', () => {
    expect(spendMeter(100, 400)).toEqual({ fill: 25, reached: false })
    expect(spendMeter(400, 400)).toEqual({ fill: 100, reached: true })
    expect(spendMeter(450, 400)).toEqual({ fill: 100, reached: true })
  })

  it('a cap of nothing reads as full once anything is spent, and empty before', () => {
    expect(spendMeter(0, 0)).toEqual({ fill: 0, reached: true })
    expect(spendMeter(5, 0)).toEqual({ fill: 100, reached: true })
  })

  it("the server's capReached shows the reached state before the spend alone reaches the cap", () => {
    expect(spendMeter(390, 400, true)).toEqual({ reached: true, fill: 97.5 })
    expect(spendMeter(390, 400, false).reached).toBe(false)
    expect(spendMeter(400, 400, false).reached).toBe(true)
  })

  it('stays inside the bar, for any spend and cap', () => {
    const money = fc.integer({ min: 0, max: 200_000 }).map(c => c / 100)
    fc.assert(fc.property(money, money, (spent, cap) => {
      const m = spendMeter(spent, cap)
      expect(m.fill).toBeGreaterThanOrEqual(0)
      expect(m.fill).toBeLessThanOrEqual(100)
      expect(m.reached).toBe(spent >= cap)
    }))
  })
})
