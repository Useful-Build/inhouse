// A routine's schedule as people and the agent write it (p4-w2.md section 8) and back in words (section 9's `freq`,
// `day`): days as a mask, bit 0 Monday ... bit 6 Sunday. Stage 2 S-44 adds up to 6 times a day (`hour`/`minute` is the
// earliest, `more_times` the rest) and "monthly on day N" (`month_day`, 1 to 28 or -1 for the last day). Both columns are
// NULL on every routine made before, which reads exactly as it did: one time, the weekday mask.
import { z } from 'zod'

export const DAY_CODES = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const
export const DAILY = 0b1111111
export const WEEKDAYS = 0b0011111

/** `days`: a list of day codes (each once), `'daily'` or `'weekdays'`. */
export const DaysSchema = z.union([
  z.literal('daily'), z.literal('weekdays'),
  z.array(z.enum(DAY_CODES)).min(1).max(7).refine(d => new Set(d).size === d.length, 'Each day once'),
])
export type Days = z.infer<typeof DaysSchema>

/** `HH:MM`, 24-hour. */
export const TimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)

export function daysMask(days: Days): number {
  if (days === 'daily') return DAILY
  if (days === 'weekdays') return WEEKDAYS
  return days.reduce((m, d) => m | (1 << DAY_CODES.indexOf(d)), 0)
}

/** A day of the month: 1 to 28 (every month has them) or `'last'`. */
export const DayOfMonthSchema = z.union([z.number().int().min(1).max(28), z.literal('last')])
export type DayOfMonth = z.infer<typeof DayOfMonthSchema>
/** `month_day`'s stored form for "the last day of the month". */
export const LAST_DAY = -1
export const monthDayCode = (d: DayOfMonth): number => (d === 'last' ? LAST_DAY : d)

/** The most times one day may have, and the least gap between two of them (also across midnight), in minutes. */
export const MAX_TIMES_PER_DAY = 6
export const MIN_GAP_MIN = 60
/**
 * `days_mask` of a monthly routine: Monday only, and never read while `month_day` is set. A build from before the column
 * would run such a row weekly, not daily, so a rollback can't turn a monthly report into thirty runs a month.
 */
export const MONTHLY_MASK = 0b0000001

export const parseTime = (time: string): { hour: number; minute: number } => ({ hour: Number(time.slice(0, 2)), minute: Number(time.slice(3, 5)) })

const minutesOf = (time: string) => { const t = parseTime(time); return t.hour * 60 + t.minute }

/**
 * The times of a day as stored: sorted, each once, at most 6 and at least an hour apart (also from the last one to the
 * first of the next day). The error is a sentence for the agent or the person.
 */
export function normalizeTimes(times: readonly string[]): { ok: string[] } | { error: string } {
  if (times.length === 0) return { error: 'Give at least one time of day.' }
  if (times.length > MAX_TIMES_PER_DAY) return { error: `A routine can run at most ${MAX_TIMES_PER_DAY} times a day.` }
  const sorted = [...new Set(times)].sort()
  if (sorted.length !== times.length) return { error: 'Each time can be listed once.' }
  const mins = sorted.map(minutesOf)
  for (let i = 0; i < mins.length; i++) {
    const gap = i + 1 < mins.length ? mins[i + 1] - mins[i] : mins[0] + 1440 - mins[i]
    if (mins.length > 1 && gap < MIN_GAP_MIN) return { error: `Times need to be at least ${MIN_GAP_MIN} minutes apart, but ${sorted[i]} and ${sorted[(i + 1) % sorted.length]} are not.` }
  }
  return { ok: sorted }
}

/** What a routine row stores for a schedule. */
export interface StoredSchedule { days_mask: number; hour: number; minute: number; more_times: string | null; month_day: number | null }
export type StoredTimes = Pick<StoredSchedule, 'hour' | 'minute' | 'more_times'>

/** The columns for sorted, checked times (`normalizeTimes`): the earliest in `hour` and `minute`, the rest listed. */
export function storedTimes(sorted: readonly string[]): StoredTimes {
  const { hour, minute } = parseTime(sorted[0])
  return { hour, minute, more_times: sorted.length > 1 ? sorted.slice(1).join(',') : null }
}

const dayNames = (mask: number) => DAY_NAMES.filter((_, i) => (mask & (1 << i)) !== 0)

/** 1 -> "1st", 2 -> "2nd", 11 -> "11th", 22 -> "22nd". */
export const ordinal = (n: number): string => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10 > 3 ? 0 : n % 10]}`
const monthDayWords = (monthDay: number) => (monthDay === LAST_DAY ? 'last day' : ordinal(monthDay))

/** The Routines page's `freq` and `day` (p4-w2.md section 9): Daily, Weekdays, Weekly with day names, or Monthly with "5th" or "last day". */
export function freqAndDay(mask: number, monthDay: number | null = null): { freq: string; day: string } {
  if (monthDay !== null) return { freq: 'Monthly', day: monthDayWords(monthDay) }
  if (mask === DAILY) return { freq: 'Daily', day: '' }
  if (mask === WEEKDAYS) return { freq: 'Weekdays', day: '' }
  return { freq: 'Weekly', day: dayNames(mask).join(', ') }
}

const list = (items: readonly string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`)

/**
 * The schedule in words for the agent: "Every day at 06:00", "Weekdays at 06:00 and 14:00", "Mondays and Thursdays at
 * 06:00", "On the 5th of every month at 06:00". With `moreDaysMask` (0900) the later times name their own days: "Every
 * day at 06:00, and weekdays also at 13:00 and 18:00".
 */
export function scheduleWords(mask: number, time: string | readonly string[], monthDay: number | null = null, moreDaysMask: number | null = null): string {
  if (moreDaysMask !== null && typeof time !== 'string' && time.length > 1) {
    const later = moreDaysMask === DAILY ? 'every day' : moreDaysMask === WEEKDAYS ? 'weekdays' : list(dayNames(moreDaysMask).map(n => `${n}s`))
    return `${scheduleWords(mask, time[0], monthDay)}, and ${later} also at ${list(time.slice(1))}`
  }
  const at = typeof time === 'string' ? time : list(time)
  if (monthDay !== null) return `On the ${monthDayWords(monthDay)} of every month at ${at}`
  if (mask === DAILY) return `Every day at ${at}`
  if (mask === WEEKDAYS) return `Weekdays at ${at}`
  return `${list(dayNames(mask).map(n => `${n}s`))} at ${at}`
}
