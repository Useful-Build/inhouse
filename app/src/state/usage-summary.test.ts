import { describe, expect, test } from 'vitest'
import { moneyOf } from '../lib/format'
import { usageSummary } from './derive'

const usd = (major: number) => moneyOf(major, 'USD')

describe('usageSummary', () => {
  test('guards empty daily arrays and zero caps without NaN or Infinity', () => {
    const emptyThisMonth = usageSummary({ monthKey: '2026-11', total: usd(0), cap: usd(500), alertAt: 80, daily: [] }, true, false)
    expect(emptyThisMonth.hint).toBe('Nothing spent yet this month')
    expect(emptyThisMonth.hint).not.toContain('NaN')

    const zeroCapClosed = usageSummary({ monthKey: '2026-10', total: usd(0), cap: usd(0), alertAt: 80, daily: [] }, false, false)
    expect(zeroCapClosed.hint).toBe('Finished under your $0 limit')
    expect(zeroCapClosed.capNote).toBe('Closed at 0% of the limit.')
  })

  test('this month with no limit set says so, not that a limit was reached', () => {
    expect(usageSummary({ monthKey: '2026-11', total: usd(0), cap: usd(0), alertAt: 80, daily: [usd(0)] }, true, true)).toEqual({
      hint: 'No monthly limit is set',
      capNote: 'No monthly limit is set. Tasks, routines and jobs are paused until an admin sets one.',
    })
  })

  test('a finished month that stopped at its limit says so, and none claims that nothing was paused', () => {
    const closed = (total: number, reached: boolean) => usageSummary({ monthKey: '2026-10', total: usd(total), cap: usd(150), alertAt: 80, daily: Array(31).fill(usd(1)) }, false, reached)
    // The ledger refuses new work once less than its start hold is left, so a capped month closes just under the cap.
    expect(closed(149.9, true)).toEqual({ hint: 'Reached your $150 limit', capNote: 'Closed at 100% of the limit.' })
    expect(closed(150, true).hint).toBe('Reached your $150 limit')
    expect(closed(160, true)).toEqual({ hint: 'Went over your $150 limit', capNote: 'Closed at 107% of the limit.' })
    // Under the cap it closed with, though the cap may have been raised part way: no claim about a pause.
    expect(closed(90, false)).toEqual({ hint: 'Finished under your $150 limit', capNote: 'Closed at 60% of the limit.' })
  })

  test('the note at the limit holds on any later day of the month', () => {
    const { capNote } = usageSummary({ monthKey: '2026-11', total: usd(500), cap: usd(500), alertAt: 80, daily: [usd(500)] }, true, true)
    expect(capNote).toBe('Spending limit reached. Tasks, routines and jobs are paused until next month or until an admin raises the spending limit.')
  })

  test('uses real month lengths from monthKey and defaults to 30 when absent', () => {
    // Avg $10/day: Feb (28) -> $280, leap Feb (29) -> $290, Nov (30) -> $300, Dec (31) -> $310, missing key -> $300.
    const janOrFeb = (monthKey?: string) => usageSummary({ monthKey, total: usd(100), cap: usd(500), alertAt: 80, daily: Array(10).fill(usd(10)) }, true, false).hint
    expect(janOrFeb('2026-02')).toContain('$280')
    expect(janOrFeb('2024-02')).toContain('$290')
    expect(janOrFeb('2026-11')).toContain('$300')
    expect(janOrFeb('2026-12')).toContain('$310')
    expect(janOrFeb(undefined)).toContain('$300')
  })

  test('a malformed month key throws instead of guessing 30 days', () => {
    const run = (monthKey: string) => () => usageSummary({ monthKey, total: usd(1), cap: usd(500), alertAt: 80, daily: [usd(1)] }, true, false)
    for (const bad of ['2026-13', '2026-00', '2026-1', 'November', '']) expect(run(bad)).toThrow(/malformed month key/)
  })

  test('the alert level names the bell and the alerts channel, never an email', () => {
    const { capNote } = usageSummary({ monthKey: '2026-11', total: usd(1), cap: usd(500), alertAt: 80, daily: [usd(1)], alertsChannel: true }, true, false)
    expect(capNote).toContain('80%')
    expect(capNote).toMatch(/notification.*alerts channel/)
  })

  test('with no alerts channel set, the alert level names the bell alone', () => {
    for (const alertsChannel of [false, undefined]) {
      const { capNote } = usageSummary({ monthKey: '2026-11', total: usd(1), cap: usd(500), alertAt: 80, daily: [usd(1)], alertsChannel }, true, false)
      expect(capNote).toContain('Admins get a notification at 80%.')
      expect(capNote).not.toContain('channel')
    }
  })

  test('never reports negative days left when cap is reached on day 31', () => {
    const dec31 = usageSummary({ monthKey: '2026-12', total: usd(500), cap: usd(500), alertAt: 80, daily: Array(31).fill(usd(16)) }, true, true)
    expect(dec31.hint).toBe('Spending limit reached with 0 days of the month left')
  })
})
