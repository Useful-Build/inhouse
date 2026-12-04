// Stage 2 S-44: up to 6 times a day and "monthly on day N" in the slot math. Ways it can fail, written down first:
//  - a routine made before (no extra times, no day of the month) reads differently from how it did: the differential test
//    keeps the pre-S-44 `slotsDue` and `nextSlot` (copied from main, ac3ce830) and compares them with the new ones;
//  - a day's second or later time gets no slot, or a slot at the wrong instant, or two slots under one key;
//  - a monthly routine runs on the wrong day: day 28 or the last day in February (28 and 29 days), the 1st after a month
//    end, or a weekday mask leaking into it;
//  - `nextSlot`'s early exit answers a slot other than the first one `slotsDue` finds, or none inside a month's look.
// The oracle (test-oracle.ts) walks every UTC minute and shares no code with slots.ts; the monthly day rule is written
// again here by looking at the next local date.
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { normalizeTimes, storedTimes } from './schedule.ts'
import { NEXT_WITHIN_MS, nextSlot, scheduledTime, slotsDue, timesOf } from './slots.ts'
import type { Schedule } from './slots.ts'
import { oldNextSlot, oldSlotsDue, nextDay } from './slots-before-s44.ts'
import { DAY, MIN, oracle } from './test-oracle.ts'

const ID = 'rt_AAAAAAAAAAAAAAAAAAAAAA'
const Z = (iso: string) => Date.parse(iso)
const ZONES = ['America/New_York', 'Europe/London', 'Asia/Kolkata', 'Asia/Dubai', 'Australia/Lord_Howe', 'America/Havana', 'Pacific/Auckland', 'UTC']

// ---------- the old reading: slots-before-s44.ts ----------

describe('old routines read as before (differential, old reading against new)', () => {
  const old = fc.record({
    zone: fc.constantFrom(...ZONES),
    mask: fc.integer({ min: 1, max: 127 }),
    hour: fc.integer({ min: 0, max: 23 }),
    minute: fc.integer({ min: 0, max: 59 }),
    startMin: fc.integer({ min: 0, max: 2 * 365 * 1440 }),
    lengthMin: fc.integer({ min: 1, max: 20 * 1440 }),
    form: fc.constantFrom('absent', 'null'),
  })

  it('slotsDue: the same slots for any zone, schedule and window up to 20 days', () => {
    fc.assert(fc.property(old, w => {
      const base = { id: ID, days_mask: w.mask, hour: w.hour, minute: w.minute }
      // A row read from the migrated table has both new columns null; one built in code before S-44 has neither.
      const row: Schedule & { id: string } = w.form === 'null' ? { ...base, more_times: null, month_day: null } : base
      const from = Z('2026-01-01T00:00:00Z') + w.startMin * MIN
      const to = from + w.lengthMin * MIN
      expect(slotsDue(row, w.zone, from, to)).toEqual(oldSlotsDue(base, w.zone, from, to))
    }), { numRuns: 150 })
  })

  it('nextSlot: the same first slot, in the old 8-day look and the new 32-day one', () => {
    fc.assert(fc.property(old, w => {
      const base = { id: ID, days_mask: w.mask, hour: w.hour, minute: w.minute }
      const from = Z('2026-01-01T00:00:00Z') + w.startMin * MIN
      expect(nextSlot({ ...base, more_times: null, month_day: null }, w.zone, from, 8 * DAY)).toEqual(oldNextSlot(base, w.zone, from, 8 * DAY))
      // A weekly mask always has a slot within 8 days, so the longer look finds the same one.
      expect(nextSlot({ ...base, more_times: null, month_day: null }, w.zone, from, NEXT_WITHIN_MS)).toEqual(oldNextSlot(base, w.zone, from, 8 * DAY))
    }), { numRuns: 150 })
  })
})

// ---------- several times a day ----------

const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`
/** A valid set of times: sorted, each once, at least an hour apart (across midnight too), 1 to 6 of them. */
const timeSetsOf = (maxLength: number) => fc.uniqueArray(fc.integer({ min: 0, max: 1439 }), { minLength: 1, maxLength })
  .map(m => m.map(hhmm).sort())
  .filter(t => 'ok' in normalizeTimes(t))
const timeSets = timeSetsOf(6)
/** Oldest first; two times a spring-forward gap moves onto one instant are one run, under the earlier key. */
const onePerInstant = (slots: { key: string; dueAtMs: number }[]) => {
  const sorted = [...slots].sort((a, b) => a.dueAtMs - b.dueAtMs || (a.key < b.key ? -1 : 1))
  return sorted.filter((s, i) => i === 0 || s.dueAtMs !== sorted[i - 1].dueAtMs)
}
const rowOf = (mask: number, times: string[], extra: Partial<Schedule> = {}): Schedule & { id: string } => ({ id: ID, days_mask: mask, ...storedTimes(times), ...extra })

describe('several times a day', () => {
  it('equals the oracle: every time of every scheduled day, oldest first, one key each', () => {
    const w = fc.record({
      zone: fc.constantFrom(...ZONES),
      mask: fc.integer({ min: 1, max: 127 }),
      times: timeSets,
      startMin: fc.integer({ min: 0, max: 2 * 365 * 1440 }),
      lengthMin: fc.integer({ min: 1, max: 3 * 1440 }),
    })
    fc.assert(fc.property(w, p => {
      const from = Z('2026-01-01T00:00:00Z') + p.startMin * MIN
      const to = from + p.lengthMin * MIN
      const want = onePerInstant(p.times.flatMap(t => oracle(p.zone, p.mask, t, from, to)))
      const got = slotsDue(rowOf(p.mask, p.times), p.zone, from, to).map(s => ({ key: s.key, dueAtMs: s.dueAtMs }))
      expect(got).toEqual(want)
      expect(new Set(got.map(s => s.key)).size).toBe(got.length)
    }), { numRuns: 30 })
  })

  it('literal: 08:00 and 14:00 in New York give two slots a day, each at its own instant', () => {
    const got = slotsDue(rowOf(127, ['08:00', '14:00']), 'America/New_York', Z('2026-06-01T00:00:00Z'), Z('2026-06-03T00:00:00Z'))
    expect(got.map(s => [s.key, new Date(s.dueAtMs).toISOString()])).toEqual([
      [`${ID}|2026-06-01|08:00`, '2026-06-01T12:00:00.000Z'],
      [`${ID}|2026-06-01|14:00`, '2026-06-01T18:00:00.000Z'],
      [`${ID}|2026-06-02|08:00`, '2026-06-02T12:00:00.000Z'],
      [`${ID}|2026-06-02|14:00`, '2026-06-02T18:00:00.000Z'],
    ])
  })

  it('literal: a skipped time and the next time stay two slots on the spring-forward day', () => {
    // 2026-03-08 in New York: 02:00 to 03:00 doesn't exist. 02:30 is due at 03:00 EDT; 04:00 is 04:00 EDT.
    const got = slotsDue(rowOf(127, ['02:30', '04:00']), 'America/New_York', Z('2026-03-08T00:00:00Z'), Z('2026-03-09T00:00:00Z'))
    expect(got.map(s => [s.localTime, new Date(s.dueAtMs).toISOString()])).toEqual([['02:30', '2026-03-08T07:00:00.000Z'], ['04:00', '2026-03-08T08:00:00.000Z']])
  })

  it('literal: two times that a spring-forward gap moves onto one instant are one run, under the earlier key', () => {
    // New York, 2027-03-14: 02:00 doesn't exist, so it is due 03:00 EDT (07:00Z), the same instant as the listed 03:00.
    const ny = slotsDue(rowOf(127, ['02:00', '03:00']), 'America/New_York', Z('2027-03-14T00:00:00Z'), Z('2027-03-15T00:00:00Z'))
    expect(ny.map(s => [s.key, new Date(s.dueAtMs).toISOString()])).toEqual([[`${ID}|2027-03-14|02:00`, '2027-03-14T07:00:00.000Z']])
    // London, 2027-03-28: 01:00 doesn't exist, so it is due 02:00 BST (01:00Z), the same instant as the listed 02:00.
    const london = slotsDue(rowOf(127, ['01:00', '02:00']), 'Europe/London', Z('2027-03-28T00:00:00Z'), Z('2027-03-28T23:00:00Z'))
    expect(london.map(s => [s.key, new Date(s.dueAtMs).toISOString()])).toEqual([[`${ID}|2027-03-28|01:00`, '2027-03-28T01:00:00.000Z']])
    // 01:00 and 03:00 in London don't meet (02:00 BST and 03:00 BST): both stay.
    expect(slotsDue(rowOf(127, ['01:00', '03:00']), 'Europe/London', Z('2027-03-28T00:00:00Z'), Z('2027-03-28T23:00:00Z')).map(s => s.localTime)).toEqual(['01:00', '03:00'])
    // The day before and the day after keep both times.
    expect(slotsDue(rowOf(127, ['02:00', '03:00']), 'America/New_York', Z('2027-03-15T00:00:00Z'), Z('2027-03-16T00:00:00Z'))).toHaveLength(2)
    // nextSlot agrees with slotsDue (the first of them, and then the next day's).
    const row = rowOf(127, ['02:00', '03:00'])
    expect(nextSlot(row, 'America/New_York', Z('2027-03-14T00:00:00Z'), DAY)?.key).toBe(`${ID}|2027-03-14|02:00`)
    expect(nextSlot(row, 'America/New_York', Z('2027-03-14T07:00:00Z'), DAY)?.key).toBe(`${ID}|2027-03-15|02:00`)
  })

  it('literal: a repeated hour on the fall-back day gives each time one slot, at its first instant', () => {
    const got = slotsDue(rowOf(127, ['01:30', '03:30']), 'America/New_York', Z('2026-11-01T00:00:00Z'), Z('2026-11-02T00:00:00Z'))
    expect(got.map(s => [s.localTime, new Date(s.dueAtMs).toISOString()])).toEqual([['01:30', '2026-11-01T05:30:00.000Z'], ['03:30', '2026-11-01T08:30:00.000Z']])
  })

  it('timesOf lists the earliest then the rest, whatever order the column was written in', () => {
    expect(timesOf({ days_mask: 127, hour: 6, minute: 5, more_times: null })).toEqual(['06:05'])
    expect(timesOf({ days_mask: 127, hour: 6, minute: 5, more_times: '09:00,13:30,23:00' })).toEqual(['06:05', '09:00', '13:30', '23:00'])
    expect(timesOf({ days_mask: 127, hour: 6, minute: 5, more_times: '13:30,09:00' })).toEqual(['06:05', '09:00', '13:30'])
    expect(scheduledTime({ days_mask: 127, hour: 6, minute: 5 })).toBe('06:05')
  })
})

// ---------- monthly ----------

/** The monthly rule again: day N, or for `-1` the date whose next local date is the 1st. */
const monthlyHit = (date: string, monthDay: number) => (monthDay === -1 ? nextDay(date).endsWith('-01') : Number(date.slice(8)) === monthDay)

describe('monthly on a day', () => {
  it('equals the oracle: only the chosen day of the month, at every time, whatever the weekday mask says', () => {
    const w = fc.record({
      zone: fc.constantFrom(...ZONES),
      times: timeSetsOf(2),
      year: fc.constantFrom(2026, 2027, 2028),
      month: fc.integer({ min: 0, max: 11 }),
      offsetDays: fc.integer({ min: -4, max: 30 }),
      lengthMin: fc.integer({ min: 1, max: 4 * 1440 }),
      // Half of them aim at a day inside the window, so the hits aren't rare.
      aim: fc.boolean(),
      pick: fc.integer({ min: 1, max: 28 }),
      last: fc.boolean(),
      mask: fc.integer({ min: 1, max: 127 }),
    })
    fc.assert(fc.property(w, p => {
      const from = Date.UTC(p.year, p.month, 1) + p.offsetDays * DAY
      const to = from + p.lengthMin * MIN
      const target = new Date(from + 12 * 60 * MIN + (p.pick % 4) * DAY).toISOString().slice(0, 10)
      const monthDay = p.aim ? (nextDay(target).endsWith('-01') ? -1 : Math.min(Number(target.slice(8)), 28)) : p.last ? -1 : p.pick
      const want = onePerInstant(p.times.flatMap(t => oracle(p.zone, 127, t, from, to).filter(s => monthlyHit(s.key.split('|')[1], monthDay))))
      const got = slotsDue(rowOf(p.mask, p.times, { month_day: monthDay }), p.zone, from, to).map(s => ({ key: s.key, dueAtMs: s.dueAtMs }))
      expect(got).toEqual(want)
    }), { numRuns: 40 })
  })

  const dates = (monthDay: number, fromIso: string, toIso: string) =>
    slotsDue(rowOf(1, ['09:00'], { month_day: monthDay }), 'UTC', Z(fromIso), Z(toIso)).map(s => s.localDate)

  it('literal: the last day is the 28th, 29th, 30th or 31st of its month', () => {
    expect(dates(-1, '2027-01-01T00:00:00Z', '2027-06-01T00:00:00Z')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31'])
    expect(dates(-1, '2028-02-01T00:00:00Z', '2028-03-01T00:00:00Z')).toEqual(['2028-02-29'])
  })

  it('literal: day 28 is in every month, February included; day 1 follows a month end', () => {
    expect(dates(28, '2027-01-01T00:00:00Z', '2027-04-01T00:00:00Z')).toEqual(['2027-01-28', '2027-02-28', '2027-03-28'])
    expect(dates(1, '2026-12-30T00:00:00Z', '2027-02-02T00:00:00Z')).toEqual(['2027-01-01', '2027-02-01'])
  })

  it('literal: the time is the brand zone’s, so the 1st at 09:00 in Auckland is the day before in UTC', () => {
    const [s] = slotsDue(rowOf(1, ['09:00'], { month_day: 1 }), 'Pacific/Auckland', Z('2027-03-01T00:00:00Z') - DAY, Z('2027-03-02T00:00:00Z'))
    expect([s.localDate, new Date(s.dueAtMs).toISOString()]).toEqual(['2027-03-01', '2027-02-28T20:00:00.000Z'])
  })

  it('a monthly routine with a weekday mask of 127 or 1 reads the same: the mask is not read', () => {
    const from = Z('2026-01-01T00:00:00Z')
    const to = Z('2027-01-01T00:00:00Z')
    for (const md of [1, 15, 28, -1]) {
      expect(slotsDue(rowOf(1, ['09:00'], { month_day: md }), 'Asia/Dubai', from, to)).toEqual(slotsDue(rowOf(127, ['09:00'], { month_day: md }), 'Asia/Dubai', from, to))
      expect(slotsDue(rowOf(1, ['09:00'], { month_day: md }), 'Asia/Dubai', from, to)).toHaveLength(12)
    }
  })
})

// ---------- the next run ----------

describe('nextSlot (the early exit)', () => {
  it('is the first of slotsDue for any schedule, in a look of up to a month', () => {
    const w = fc.record({
      zone: fc.constantFrom(...ZONES),
      mask: fc.integer({ min: 1, max: 127 }),
      times: timeSets,
      monthDay: fc.option(fc.oneof(fc.integer({ min: 1, max: 28 }), fc.constant(-1)), { nil: null }),
      startMin: fc.integer({ min: 0, max: 2 * 365 * 1440 }),
      withinDays: fc.integer({ min: 0, max: 32 }),
    })
    fc.assert(fc.property(w, p => {
      const row = rowOf(p.mask, p.times, { month_day: p.monthDay })
      const from = Z('2026-01-01T00:00:00Z') + p.startMin * MIN
      expect(nextSlot(row, p.zone, from, p.withinDays * DAY)).toEqual(slotsDue(row, p.zone, from, from + p.withinDays * DAY)[0] ?? null)
    }), { numRuns: 100 })
  })

  it('a monthly routine always has a next run inside NEXT_WITHIN_MS, from any minute of two years', () => {
    const w = fc.record({
      zone: fc.constantFrom(...ZONES),
      monthDay: fc.oneof(fc.integer({ min: 1, max: 28 }), fc.constant(-1)),
      startMin: fc.integer({ min: 0, max: 2 * 365 * 1440 }),
      hour: fc.integer({ min: 0, max: 23 }),
    })
    fc.assert(fc.property(w, p => {
      const row: Schedule & { id: string } = { id: ID, days_mask: 1, hour: p.hour, minute: 0, month_day: p.monthDay }
      expect(nextSlot(row, p.zone, Z('2026-01-01T00:00:00Z') + p.startMin * MIN, NEXT_WITHIN_MS)).not.toBeNull()
    }), { numRuns: 100 })
  })
})
