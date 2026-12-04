// The schedule's words and its checks (Stage 2 S-44). Ways it can fail, written down first: a list of times that is too
// long, repeated, too close (also across midnight) or unsorted is stored; the earliest time isn't the one in `hour` and
// `minute`; an old call (one time, a weekday mask) is worded differently; a day of the month reads as "1th" or "22th".
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { DayOfMonthSchema, LAST_DAY, MAX_TIMES_PER_DAY, MIN_GAP_MIN, freqAndDay, normalizeTimes, ordinal, parseTime, scheduleWords, storedTimes } from './schedule.ts'

describe('normalizeTimes', () => {
  it('sorts a good list and keeps it', () => {
    expect(normalizeTimes(['14:00', '08:00'])).toEqual({ ok: ['08:00', '14:00'] })
    expect(normalizeTimes(['06:00'])).toEqual({ ok: ['06:00'] })
    expect(normalizeTimes(['00:00', '04:00', '08:00', '12:00', '16:00', '20:00'])).toEqual({ ok: ['00:00', '04:00', '08:00', '12:00', '16:00', '20:00'] })
  })

  it('refuses none, seven, a repeat, and times closer than an hour (across midnight too), with a sentence', () => {
    expect(normalizeTimes([])).toEqual({ error: 'Give at least one time of day.' })
    expect(normalizeTimes(['00:00', '03:00', '06:00', '09:00', '12:00', '15:00', '18:00'])).toEqual({ error: 'A routine can run at most 6 times a day.' })
    expect(normalizeTimes(['08:00', '08:00'])).toEqual({ error: 'Each time can be listed once.' })
    expect(normalizeTimes(['08:00', '08:59'])).toEqual({ error: 'Times need to be at least 60 minutes apart, but 08:00 and 08:59 are not.' })
    expect(normalizeTimes(['23:30', '00:15'])).toEqual({ error: 'Times need to be at least 60 minutes apart, but 23:30 and 00:15 are not.' })
    expect(normalizeTimes(['08:00', '09:00'])).toEqual({ ok: ['08:00', '09:00'] })
    expect(normalizeTimes(['23:00', '00:00'])).toEqual({ ok: ['00:00', '23:00'] })
  })

  it('property: what it accepts is at most 6, ascending, and at least an hour apart round the clock', () => {
    const t = fc.array(fc.integer({ min: 0, max: 1439 }).map(m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`), { maxLength: 8 })
    fc.assert(fc.property(t, times => {
      const r = normalizeTimes(times)
      if ('error' in r) return
      expect(r.ok.length).toBeLessThanOrEqual(MAX_TIMES_PER_DAY)
      expect([...r.ok].sort()).toEqual(r.ok)
      const mins = r.ok.map(x => parseTime(x).hour * 60 + parseTime(x).minute)
      if (mins.length > 1) {
        for (let i = 0; i < mins.length; i++) expect((i + 1 < mins.length ? mins[i + 1] : mins[0] + 1440) - mins[i]).toBeGreaterThanOrEqual(MIN_GAP_MIN)
      }
    }), { numRuns: 500 })
  })
})

describe('storedTimes', () => {
  it('puts the earliest in hour and minute and the rest in more_times, none for one time', () => {
    expect(storedTimes(['06:05'])).toEqual({ hour: 6, minute: 5, more_times: null })
    expect(storedTimes(['06:05', '09:00', '13:30'])).toEqual({ hour: 6, minute: 5, more_times: '09:00,13:30' })
  })
})

describe('the words', () => {
  it('worded as before for one time and a weekday mask', () => {
    expect(scheduleWords(127, '06:00')).toBe('Every day at 06:00')
    expect(scheduleWords(31, '06:00')).toBe('Weekdays at 06:00')
    expect(scheduleWords(1 | 8, '06:00')).toBe('Mondays and Thursdays at 06:00')
    expect(freqAndDay(127)).toEqual({ freq: 'Daily', day: '' })
    expect(freqAndDay(31)).toEqual({ freq: 'Weekdays', day: '' })
    expect(freqAndDay(1 | 8)).toEqual({ freq: 'Weekly', day: 'Monday, Thursday' })
  })

  it('several times and a day of the month, without an Oxford comma', () => {
    expect(scheduleWords(127, ['08:00', '14:00'])).toBe('Every day at 08:00 and 14:00')
    expect(scheduleWords(31, ['06:00', '10:00', '14:00'])).toBe('Weekdays at 06:00, 10:00 and 14:00')
    expect(scheduleWords(1, '09:00', 5)).toBe('On the 5th of every month at 09:00')
    expect(scheduleWords(1, ['09:00', '15:00'], LAST_DAY)).toBe('On the last day of every month at 09:00 and 15:00')
    expect(freqAndDay(1, 1)).toEqual({ freq: 'Monthly', day: '1st' })
    expect(freqAndDay(1, LAST_DAY)).toEqual({ freq: 'Monthly', day: 'last day' })
  })

  it('ordinals for 1 to 28', () => {
    expect(Array.from({ length: 28 }, (_, i) => ordinal(i + 1))).toEqual([
      '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th', '11th', '12th', '13th', '14th', '15th', '16th', '17th', '18th', '19th', '20th',
      '21st', '22nd', '23rd', '24th', '25th', '26th', '27th', '28th',
    ])
  })
})

describe('DayOfMonthSchema', () => {
  it('takes 1 to 28 and "last", nothing else', () => {
    for (const ok of [1, 15, 28, 'last']) expect(DayOfMonthSchema.safeParse(ok).success, String(ok)).toBe(true)
    for (const bad of [0, 29, 31, -1, 1.5, '5', 'first', null]) expect(DayOfMonthSchema.safeParse(bad).success, String(bad)).toBe(false)
  })
})
