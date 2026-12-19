// fmtShortAgo, the age at the end of a palette task row. Ways it could break: an hour-old task reads "60m", a task from
// late last night reads "Yesterday" by the clock but hours by the calendar (or the other way round), a week-old one reads
// "7d" instead of its day, or a time a little ahead of the clock reads negative. fmtAskedAgo, the age on an approval card,
// keeps the same day rule in longer words.
import { describe, expect, test } from 'vitest'
import { fmtAskedAgo, fmtShortAgo } from './format'

const d = { timeZone: 'America/New_York', locale: 'en-US' }
// 3:00 PM on Thu, Nov 19 2026 in New York.
const now = Date.parse('2026-11-19T15:00:00-05:00')
const at = (iso: string) => Date.parse(iso)

describe('fmtShortAgo', () => {
  test('under a minute, or ahead of the clock, is "now"', () => {
    expect(fmtShortAgo(now - 59_000, now, d)).toBe('now')
    expect(fmtShortAgo(now + 120_000, now, d)).toBe('now')
  })
  test('minutes within the hour, then hours the same day', () => {
    expect(fmtShortAgo(now - 60_000, now, d)).toBe('1m')
    expect(fmtShortAgo(now - 59 * 60_000, now, d)).toBe('59m')
    expect(fmtShortAgo(now - 60 * 60_000, now, d)).toBe('1h')
    expect(fmtShortAgo(at('2026-11-19T00:05:00-05:00'), now, d)).toBe('14h')
  })
  test('the calendar day decides Yesterday, in the display zone', () => {
    expect(fmtShortAgo(at('2026-11-18T23:30:00-05:00'), now, d)).toBe('Yesterday')
    // 11:30 PM on the 18th in New York is already the 19th in UTC: there it is the same day.
    expect(fmtShortAgo(at('2026-11-18T23:30:00-05:00'), now, { ...d, timeZone: 'UTC' })).toBe('15h')
  })
  test('days within six, else the day', () => {
    expect(fmtShortAgo(at('2026-11-17T09:00:00-05:00'), now, d)).toBe('2d')
    expect(fmtShortAgo(at('2026-11-13T09:00:00-05:00'), now, d)).toBe('6d')
    expect(fmtShortAgo(at('2026-11-12T09:00:00-05:00'), now, d)).toBe('Nov 12')
  })
})

describe('fmtAskedAgo', () => {
  test('now, then minutes and hours ago the same day, then the day', () => {
    expect(fmtAskedAgo(now - 59_000, now, d)).toBe('now')
    expect(fmtAskedAgo(now + 120_000, now, d)).toBe('now')
    expect(fmtAskedAgo(now - 4 * 60_000, now, d)).toBe('4 min ago')
    expect(fmtAskedAgo(now - 59 * 60_000, now, d)).toBe('59 min ago')
    expect(fmtAskedAgo(now - 3 * 3_600_000, now, d)).toBe('3 h ago')
    expect(fmtAskedAgo(at('2026-11-18T23:30:00-05:00'), now, d)).toBe('Nov 18')
  })
})
