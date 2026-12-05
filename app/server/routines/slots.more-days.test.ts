// Today build 2 (0900): a routine's later times on their own weekdays (`more_days_mask`). Ways it can fail, written first:
//  - a routine without the mask (null or absent, every routine made before) reads differently: compared with the mask
//    left out and with a mask of every day;
//  - a later time lands on a day outside the mask, or the first time drops off a day the mask leaves out;
//  - `nextSlot` answers another slot than the first of `slotsDue`;
//  - a spring-forward or fall-back day loses or doubles a run (zones with DST, one at midnight and one with a 30-minute shift).
// The oracle is the brute-force minute walk (test-oracle.ts), each later time under `days_mask & more_days_mask`.
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { normalizeTimes, scheduleWords, storedTimes } from './schedule.ts'
import { NEXT_WITHIN_MS, nextSlot, slotsDue, timesOn, weekdayBit } from './slots.ts'
import type { Schedule } from './slots.ts'
import { DAY, MIN, oracle } from './test-oracle.ts'

const ID = 'rt_AAAAAAAAAAAAAAAAAAAAAA'
const Z = (iso: string) => Date.parse(iso)
const ZONES = ['America/New_York', 'Europe/London', 'Asia/Kolkata', 'Australia/Lord_Howe', 'America/Havana', 'America/Santiago', 'UTC']
const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`
const timeSets = fc.uniqueArray(fc.integer({ min: 0, max: 1439 }), { minLength: 1, maxLength: 6 }).map(m => m.map(hhmm).sort()).filter(t => 'ok' in normalizeTimes(t))
const rowOf = (mask: number, times: string[], moreDays: number | null | undefined): Schedule & { id: string } =>
  ({ id: ID, days_mask: mask, ...storedTimes(times), ...(moreDays === undefined ? {} : { more_days_mask: moreDays }), month_day: null })
const onePerInstant = (slots: { key: string; dueAtMs: number }[]) => {
  const sorted = [...slots].sort((a, b) => a.dueAtMs - b.dueAtMs || (a.key < b.key ? -1 : 1))
  return sorted.filter((s, i) => i === 0 || s.dueAtMs !== sorted[i - 1].dueAtMs)
}
const window = fc.record({
  zone: fc.constantFrom(...ZONES),
  mask: fc.integer({ min: 1, max: 127 }),
  moreDays: fc.integer({ min: 1, max: 127 }),
  times: timeSets,
  startMin: fc.integer({ min: 0, max: 2 * 365 * 1440 }),
  lengthMin: fc.integer({ min: 1, max: 9 * 1440 }),
})
const span = (w: { startMin: number; lengthMin: number }) => {
  const from = Z('2026-01-01T00:00:00Z') + w.startMin * MIN
  return { from, to: from + w.lengthMin * MIN }
}

describe('no mask reads as before (differential)', () => {
  it('null, absent and every day give the same slots and the same next slot', () => {
    fc.assert(fc.property(window, w => {
      const { from, to } = span(w)
      const none = slotsDue(rowOf(w.mask, w.times, null), w.zone, from, to)
      expect(slotsDue(rowOf(w.mask, w.times, undefined), w.zone, from, to)).toEqual(none)
      expect(slotsDue(rowOf(w.mask, w.times, 127), w.zone, from, to)).toEqual(none)
      expect(nextSlot(rowOf(w.mask, w.times, 127), w.zone, from, NEXT_WITHIN_MS)).toEqual(nextSlot(rowOf(w.mask, w.times, null), w.zone, from, NEXT_WITHIN_MS))
    }), { numRuns: 60 })
  })
})

describe('the later times on their own days', () => {
  it('equals the oracle: the first time on every routine day, the later ones only on mask days, one run per instant', () => {
    // The oracle walks every minute: windows up to 3 days, as slots.times.test.ts does.
    fc.assert(fc.property(window.map(w => ({ ...w, lengthMin: 1 + (w.lengthMin % (3 * 1440)) })), w => {
      const { from, to } = span(w)
      const [first, ...later] = w.times
      const want = onePerInstant([...oracle(w.zone, w.mask, first, from, to), ...later.flatMap(t => oracle(w.zone, w.mask & w.moreDays, t, from, to))])
      const got = slotsDue(rowOf(w.mask, w.times, w.moreDays), w.zone, from, to)
      expect(got.map(s => ({ key: s.key, dueAtMs: s.dueAtMs }))).toEqual(want)
      for (const s of got) {
        expect(w.mask & (1 << weekdayBit(s.localDate)), s.key).not.toBe(0)
        if (s.localTime !== first) expect(w.moreDays & (1 << weekdayBit(s.localDate)), s.key).not.toBe(0)
      }
    }), { numRuns: 30 })
  })

  it('nextSlot is the first of slotsDue over the same look', () => {
    fc.assert(fc.property(window, w => {
      const { from } = span(w)
      const row = rowOf(w.mask, w.times, w.moreDays)
      expect(nextSlot(row, w.zone, from, 8 * DAY)).toEqual(slotsDue(row, w.zone, from, from + 8 * DAY)[0] ?? null)
    }), { numRuns: 60 })
  })

  it('literal: the store check, daily 06:00 and weekdays 13:00 and 18:00 in New York, from Friday 18:05 to Monday', () => {
    const row = { id: 'routine-morning-check', days_mask: 127, hour: 6, minute: 0, more_times: '13:00,18:00', more_days_mask: 31, month_day: null }
    const fri1805 = Z('2026-06-05T22:05:00Z')
    expect(slotsDue(row, 'America/New_York', fri1805, Z('2026-06-08T23:00:00Z')).map(s => `${s.localDate} ${s.localTime}`)).toEqual([
      '2026-06-06 06:00', '2026-06-07 06:00', '2026-06-08 06:00', '2026-06-08 13:00', '2026-06-08 18:00',
    ])
    expect(new Date(nextSlot(row, 'America/New_York', fri1805, NEXT_WITHIN_MS)!.dueAtMs).toISOString()).toBe('2026-06-06T10:00:00.000Z')
    expect(timesOn(row, '2026-06-06')).toEqual(['06:00'])
    expect(timesOn(row, '2026-06-05')).toEqual(['06:00', '13:00', '18:00'])
  })

  it('literal: the schedule in words names the later days', () => {
    expect(scheduleWords(127, ['06:00', '13:00', '18:00'], null, 31)).toBe('Every day at 06:00, and weekdays also at 13:00 and 18:00')
    expect(scheduleWords(127, ['06:00', '13:00'], null, 1 | 8)).toBe('Every day at 06:00, and Mondays and Thursdays also at 13:00')
    expect(scheduleWords(127, ['06:00', '13:00'], null, null)).toBe('Every day at 06:00 and 13:00')
    expect(scheduleWords(31, ['06:00'], null, 31)).toBe('Weekdays at 06:00')
  })
})
