// The demo agent's reading of a request for a routine, with S-44's schedules (several times a day, monthly on a day), and
// the sentence the pages show for them. Ways it can fail, written down first:
//  1. a request for two or more times makes a routine with only the first, or a list the product would refuse (7 times,
//     a repeat, under an hour apart) is accepted, so the demo allows what the product won't;
//  2. a monthly routine is made for a day the product refuses (29 to 31, none), or with the wrong next run (the 28th in
//     February, "last day" in a 30-day month, the 1st after this month's);
//  3. the routine's name keeps the schedule words ("and 2pm", "on the 1st of every month");
//  4. the sentence reads "Every  at ..." for Weekdays, joins days with a comma, or has an Oxford comma;
//  5. requests that worked before (one time, one weekday) read differently.
import { describe, expect, test } from 'vitest'
import { askFor, isScheduleRequest, routineFromRequest } from './mock-script'
import { whenOf } from '../state/derive'

const NB = ' '
/** The demo's Monday morning, in the device's own zone like the demo clock. */
const NOW = new Date(2026, 10, 16, 8, 0, 0, 0)
const local = (month: number, day: number, hour: number, minute = 0) => new Date(2026, month, day, hour, minute).getTime()
const ask = (q: string, now = NOW) => routineFromRequest(q, 'routine-chat-1', now)

describe('several times a day', () => {
  test('"at 8am and 2pm" makes one routine with both, earliest first, and the next run is the first still to come', () => {
    const r = ask('Every day at 2pm and 8am check the stock levels')!
    expect([r.freq, r.day, r.time, r.times]).toEqual(['Daily', 'Every day', { hour: 8, minute: 0 }, [{ hour: 8, minute: 0 }, { hour: 14, minute: 0 }]])
    // 8:00 AM is not after now (8:00 AM): the next is 2:00 PM today.
    expect(r.next.ms).toBe(local(10, 16, 14))
    expect(whenOf(r)).toBe(`Every day at 8:00${NB}AM and 2:00${NB}PM`)
  })

  test('commas, "and", 24-hour times and noon; the name is what is left', () => {
    const r = ask('every weekday at 6am, noon, 3:30pm and 21:00 summarize refunds')!
    expect(r.times).toEqual([{ hour: 6, minute: 0 }, { hour: 12, minute: 0 }, { hour: 15, minute: 30 }, { hour: 21, minute: 0 }])
    expect(r.name).toBe('Summarize refunds')
    expect(whenOf(r)).toBe(`Every weekday at 6:00${NB}AM, 12:00${NB}PM, 3:30${NB}PM and 9:00${NB}PM`)
  })

  test('noon and midnight chain like any time, first or later', () => {
    expect(ask('Every day at noon and 6pm check stock')!.times).toEqual([{ hour: 12, minute: 0 }, { hour: 18, minute: 0 }])
    expect(ask('Every day at 6pm and noon check stock')!.times).toEqual([{ hour: 12, minute: 0 }, { hour: 18, minute: 0 }])
    expect(ask('Every day at noon and midnight check stock')!.times).toEqual([{ hour: 0, minute: 0 }, { hour: 12, minute: 0 }])
    expect(ask('Every day at 6am, noon and midnight check stock')!.times).toEqual([{ hour: 0, minute: 0 }, { hour: 6, minute: 0 }, { hour: 12, minute: 0 }])
    expect(ask('Every day at noon check stock')).toMatchObject({ time: { hour: 12, minute: 0 } })
  })

  test('one time makes no `times`, as before', () => {
    const r = ask('every Monday at 9 send the numbers')!
    expect(r).not.toHaveProperty('times')
    expect([r.freq, r.day, r.time, r.name]).toEqual(['Weekly', 'Monday', { hour: 9, minute: 0 }, 'Send the numbers'])
    // The demo's Monday at 8:00 AM: 9:00 AM today is still to come.
    expect(r.next.ms).toBe(local(10, 16, 9))
    expect(ask('every day at 9am and send the report')!).not.toHaveProperty('times')
  })

  test('the agent asks instead when the list is one the product refuses: 7 times, a repeat, under an hour apart', () => {
    expect(ask('every day at 1am, 3am, 5am, 7am, 9am, 11am and 1pm check stock')).toBeNull()
    expect(ask('every day at 8am and 8:00am check stock')).toBeNull()
    expect(ask('every day at 8am and 8:30am check stock')).toBeNull()
    expect(ask('every day at 11:30pm and 12:15am check stock')).toBeNull()
    expect(ask('every day at 8am and 9am check stock')!.times).toHaveLength(2)
    expect(ask('every day at 1am, 3am, 5am, 7am, 9am and 11am check stock')!.times).toHaveLength(6)
  })
})

describe('monthly on a day', () => {
  test('"on the 1st of every month": the next run is the 1st of next month, the day shown as "1st"', () => {
    const r = ask('On the 1st of every month at 9am send last month\'s report')!
    expect([r.freq, r.day, r.time, r.name]).toEqual(['Monthly', '1st', { hour: 9, minute: 0 }, 'Send last month\'s report'])
    expect(r.next.ms).toBe(local(11, 1, 9))
    expect(whenOf(r)).toBe(`On the 1st of every month at 9:00${NB}AM`)
  })

  test('a day later this month runs this month; the 22nd and 3rd read right', () => {
    expect(ask('monthly on the 22nd at 7am check payouts')!.next.ms).toBe(local(10, 22, 7))
    expect(ask('every month on the 3rd at 7am check payouts')!.day).toBe('3rd')
    expect(whenOf(ask('every month on the 28th at 5pm check payouts')!)).toBe(`On the 28th of every month at 5:00${NB}PM`)
  })

  test('"the last day": 30 days in November, 28 in February 2027, 29 in February 2028', () => {
    const r = ask('on the last day of every month at 5pm close the books')!
    expect([r.freq, r.day]).toEqual(['Monthly', 'last day'])
    expect(r.next.ms).toBe(local(10, 30, 17))
    expect(ask('on the last day of every month at 5pm close the books', new Date(2027, 1, 10))!.next.ms).toBe(new Date(2027, 1, 28, 17).getTime())
    expect(ask('on the last day of every month at 5pm close the books', new Date(2028, 1, 10))!.next.ms).toBe(new Date(2028, 1, 29, 17).getTime())
    expect(whenOf(r)).toBe(`On the last day of every month at 5:00${NB}PM`)
  })

  test('monthly and several times: both times on the day', () => {
    const r = ask('monthly on the 5th at 9am and 4pm check invoices')!
    expect(r.times).toEqual([{ hour: 9, minute: 0 }, { hour: 16, minute: 0 }])
    expect(whenOf(r)).toBe(`On the 5th of every month at 9:00${NB}AM and 4:00${NB}PM`)
  })

  test('a bare "monthly" in the task is not a schedule: weekly and daily requests keep their own', () => {
    const w = ask('Every Monday at 9am send the monthly report')!
    expect([w.freq, w.day, w.name]).toEqual(['Weekly', 'Monday', 'Send the monthly report'])
    const d = ask('every day at 9am check the 3rd monthly invoice')!
    expect([d.freq, d.day]).toEqual(['Daily', 'Every day'])
    // The word "weekday" in the task doesn't turn a monthly request into a daily one.
    expect(ask('every month on the 5th at 9am check weekday sales')!.day).toBe('5th')
  })

  test('the agent asks instead for no day, two days, or a day the product refuses (29 to 31, 0)', () => {
    for (const q of ['every month at 9am send the report', 'monthly on the 29th at 9am send the report', 'monthly on the 31st at 9am send the report', 'monthly on the 0th at 9am send the report', 'monthly on the 1st and the last day at 9am send the report']) {
      expect(ask(q), q).toBeNull()
    }
  })
})

describe('what is a request for a schedule', () => {
  test('"monthly" alone is not one (a report, a cap), but monthly on a day and every month are', () => {
    for (const q of ['Show me the monthly report', 'Set the monthly cap to 300', 'Send the monthly numbers']) expect(isScheduleRequest(q), q).toBe(false)
    for (const q of ['monthly on the 5th at 9am check payouts', 'every month on the last day at 5pm close the books', 'Check payouts on the 5th of each month at 9am']) expect(isScheduleRequest(q), q).toBe(true)
  })
})

describe('what the agent asks when it makes nothing', () => {
  test('a day of the month the product refuses is asked about as a day, not a time', () => {
    for (const q of ['Monthly on the 29th at 9am send the numbers', 'every month at 9am send the numbers', 'monthly on the 1st and the last day at 9am send the numbers']) {
      expect(askFor(q), q).toContain('Which day of the month should it run? It can be any day from 1 to 28, or the last day.')
    }
  })

  test('a list of times the product refuses is asked about as times', () => {
    for (const q of ['every day at 8am and 8:30am check stock', 'every day at 1am, 3am, 5am, 7am, 9am, 11am and 1pm check stock']) {
      expect(askFor(q), q).toContain('A routine can run up to 6 times a day, at least an hour apart.')
    }
  })

  test('no time, or no day for a weekly one, asks for the time as before', () => {
    expect(askFor('Remind me every Friday to check the refund totals')).toContain('What time should it run?')
    expect(askFor('Every Monday at 25, check stock')).toContain('What time should it run?')
    expect(askFor('monthly on the 5th check payouts')).toContain('What time should it run?')
  })
})

describe('the sentence', () => {
  test('is as it was for Daily, Weekdays and one weekday', () => {
    const time = { hour: 6, minute: 0 }
    expect(whenOf({ freq: 'Daily', day: 'Every day', time })).toBe(`Every day at 6:00${NB}AM`)
    expect(whenOf({ freq: 'Daily', day: 'Weekdays', time })).toBe(`Every weekday at 6:00${NB}AM`)
    expect(whenOf({ freq: 'Weekly', day: 'Monday', time })).toBe(`Every Monday at 6:00${NB}AM`)
    expect(whenOf({ freq: 'Daily', day: '' })).toBe('')
  })

  test('reads what the product sends: Weekdays, a list of days, a day of the month', () => {
    const time = { hour: 6, minute: 0 }
    expect(whenOf({ freq: 'Daily', day: '', time })).toBe(`Every day at 6:00${NB}AM`)
    expect(whenOf({ freq: 'Weekdays', day: '', time })).toBe(`Every weekday at 6:00${NB}AM`)
    expect(whenOf({ freq: 'Weekly', day: 'Monday, Thursday', time })).toBe(`Every Monday and Thursday at 6:00${NB}AM`)
    expect(whenOf({ freq: 'Weekly', day: 'Monday, Wednesday, Friday', time, times: [time, { hour: 18, minute: 30 }] })).toBe(`Every Monday, Wednesday and Friday at 6:00${NB}AM and 6:30${NB}PM`)
    expect(whenOf({ freq: 'Monthly', day: 'last day', time })).toBe(`On the last day of every month at 6:00${NB}AM`)
  })
})
