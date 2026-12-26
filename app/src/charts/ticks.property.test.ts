// The value axis (ticks.ts). Ways it could fail, written first:
//  - a value falls outside the first or last tick, so a bar or point is drawn off the axis;
//  - a tick isn't round (187.5, 0.30000000000000004 shown as is), or the steps between ticks differ;
//  - too few ticks to read a value off (2) or too many to fit a short chart (8 or more);
//  - a bar or area axis leaves out 0, so the marks grow from somewhere else;
//  - one value, or all zeros, throws or draws an axis with no range;
//  - counts (whole numbers only) get a tick like 2.5, or one that rounds to a repeat of its neighbour.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { runs } from '../../shared/testing/prop-runs'
import { MAX_TICKS, MIN_TICKS, valueAxis } from './ticks'

const params = { numRuns: runs('default') }
// A brand's numbers: up to billions, with up to six decimals. (A range finer than the float can hold, like one value of
// 5e-324, has no round axis and throws, which the card shows as a chart it couldn't draw.)
const value = fc.tuple(fc.integer({ min: -2_000_000_000, max: 2_000_000_000 }), fc.integer({ min: 0, max: 6 })).map(([n, k]) => n / 10 ** k)
// Counts: mostly small (a handful of orders, where a half tick shows), sometimes a brand's billions.
const count = fc.oneof({ arbitrary: fc.integer({ min: -12, max: 12 }), weight: 4 }, { arbitrary: fc.integer({ min: -2_000_000_000, max: 2_000_000_000 }), weight: 1 })

/**
 * The step between ticks is 1, 2 or 5 times a power of ten, and the ticks are whole numbers of that step, one apart. Each
 * tick is held to the exact step, not to one tick minus another: that difference carries the ticks' float error, which
 * grows past any fixed limit when the ticks are many steps from 0 (0.05 apart at 16,205).
 */
const round = (ticks: number[]) => {
  const rough = (ticks[ticks.length - 1] - ticks[0]) / (ticks.length - 1)
  const power = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 5, 10].map(m => m * power).reduce((a, b) => (Math.abs(b - rough) < Math.abs(a - rough) ? b : a))
  const first = Math.round(ticks[0] / step)
  ticks.forEach((t, i) => {
    const exact = (first + i) * step
    expect(Math.abs(t - exact)).toBeLessThanOrEqual(4 * Number.EPSILON * Math.abs(exact))
  })
}

describe('valueAxis', () => {
  test.prop([fc.array(value, { minLength: 1, maxLength: 40 }), fc.boolean()], params)('ticks cover the data, are round and number 3 to 7', (values, zero) => {
    const lo = Math.min(...values), hi = Math.max(...values)
    const { domain, ticks } = valueAxis(lo, hi, zero)
    expect(ticks.length).toBeGreaterThanOrEqual(MIN_TICKS)
    expect(ticks.length).toBeLessThanOrEqual(MAX_TICKS)
    expect(ticks[0]).toBe(domain[0])
    expect(ticks.at(-1)).toBe(domain[1])
    expect(domain[0]).toBeLessThanOrEqual(lo)
    expect(domain[1]).toBeGreaterThanOrEqual(hi)
    expect(domain[0]).toBeLessThan(domain[1])
    if (zero) expect(ticks).toContain(0)
    round(ticks)
  })

  test.prop([fc.array(count, { minLength: 1, maxLength: 40 }), fc.boolean()], params)('whole-number data gets whole-number ticks, still covering it, round and 3 to 7', (values, zero) => {
    const lo = Math.min(...values), hi = Math.max(...values)
    const { domain, ticks } = valueAxis(lo, hi, zero, true)
    expect(ticks.length).toBeGreaterThanOrEqual(MIN_TICKS)
    expect(ticks.length).toBeLessThanOrEqual(MAX_TICKS)
    expect(domain[0]).toBeLessThanOrEqual(lo)
    expect(domain[1]).toBeGreaterThanOrEqual(hi)
    if (zero) expect(ticks).toContain(0)
    for (const t of ticks) expect(Number.isInteger(t)).toBe(true)
    expect(ticks[1] - ticks[0]).toBeGreaterThanOrEqual(1)
    round(ticks)
  })

  test('small counts read 0, 1, 2 and 3, never halves', () => {
    expect(valueAxis(0, 3, true, true).ticks).toEqual([0, 1, 2, 3])
    expect(valueAxis(0, 2, true, true).ticks).toEqual([0, 1, 2])
    expect(valueAxis(0, 0, true, true).ticks).toEqual([0, 1, 2])
    expect(valueAxis(-1, 0, true, true).ticks).toEqual([-2, -1, 0])
    expect(valueAxis(5, 5, false, true).ticks.every(Number.isInteger)).toBe(true)
  })

  test('a narrow range far from 0 has round ticks', () => {
    const { ticks } = valueAxis(16204.95, 16205.19511, false)
    expect(ticks).toEqual([16204.95, 16205, 16205.05, 16205.1, 16205.15, 16205.2])
    round(ticks)
    expect(() => round([0, 187.5, 375])).toThrow()
    expect(() => round([16204.95, 16205, 16205.06])).toThrow()
  })

  test('the usual cases read the way a person would draw them', () => {
    expect(valueAxis(0, 187.5, true).ticks).toEqual([0, 50, 100, 150, 200])
    expect(valueAxis(0, 0, true).ticks).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1])
    expect(valueAxis(22, 34, false).ticks).toEqual([22, 24, 26, 28, 30, 32, 34])
    expect(valueAxis(-40, 120, true).ticks).toEqual([-50, 0, 50, 100, 150])
    expect(() => valueAxis(1, 0, true)).toThrow()
    expect(() => valueAxis(Number.NaN, 0, true)).toThrow()
  })
})
