// Slot math (p4-w2.md section 3): which scheduled occurrences of a routine fall in a window, in the brand's zone. Pure:
// the zone arrives as a function from an instant to its wall time (`intlZone`, Intl's formatToParts with `hourCycle:
// 'h23'`). No hand-written offsets or zone tables: an instant for a wall time is found by trying the offsets the zone
// itself reports around that day, then a binary search across a spring-forward gap.
// Intl.DateTimeFormat `timeZone`: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/DateTimeFormat/DateTimeFormat
// Workers support Intl (https://developers.cloudflare.com/workers/runtime-apis/web-standards/); both read 2026-11-21. The
// workerd fixture test (slots.workers.test.ts) proves the runtime has the zone data.

export interface Schedule {
  /** Bit 0 Monday ... bit 6 Sunday (ISO weekdays). Not read while `month_day` is set. */
  days_mask: number
  /** The earliest time of the day. */
  hour: number
  minute: number
  /** The day's other times, `HH:MM` comma-separated and ascending (S-44). Null or absent: one time a day, as before. */
  more_times?: string | null
  /** The day of the month, 1 to 28 or -1 for the last (S-44). Null or absent: the weekday mask rules, as before. */
  month_day?: number | null
  /** The weekdays the later times (`more_times`) run on, bits as `days_mask` (0900). Null or absent: every day the routine runs. */
  more_days_mask?: number | null
}

export interface Slot {
  key: string
  /** The brand's local date the slot belongs to, `YYYY-MM-DD`. */
  localDate: string
  /** The scheduled local time, `HH:MM` (kept for a skipped time: the key never names the instant). */
  localTime: string
  dueAtMs: number
}

/** A wall time: the local date and time of an instant in a zone, to the minute. */
export interface Wall {
  date: string
  time: string
}

/** An instant's wall time in one zone. */
export type ZoneFn = (ms: number) => Wall

const MINUTE = 60_000
const DAY = 86_400_000
const pad = (n: number, w = 2) => String(n).padStart(w, '0')

/** The zone as a wall-time function. Throws `RangeError` for a zone the runtime doesn't know (fail loud). */
export function intlZone(tz: string): ZoneFn {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  })
  return ms => {
    const p: Record<string, string> = {}
    for (const part of f.formatToParts(new Date(ms))) p[part.type] = part.value
    return { date: `${pad(Number(p.year), 4)}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` }
  }
}

const wallText = (w: Wall) => `${w.date} ${w.time}`
const floorMinute = (ms: number) => Math.floor(ms / MINUTE) * MINUTE
/** The UTC instant whose UTC wall time is this local one (the "guess" before any offset). */
const asUtc = (date: string, time: string) => Date.parse(`${date}T${time}:00Z`)
/** The zone's offset at an instant, in ms (local wall minus UTC), to the minute. */
const offsetAt = (zone: ZoneFn, ms: number) => {
  const w = zone(ms)
  return asUtc(w.date, w.time) - floorMinute(ms)
}

/**
 * The instant a slot is due: the first instant whose wall time is `date time`; if none has it (spring forward), the
 * first instant whose wall time is later than it. Two instants with it (fall back): the first.
 */
export function instantOf(zone: ZoneFn, date: string, time: string): number {
  const target = `${date} ${time}`
  const guess = asUtc(date, time)
  const offsets = new Set([offsetAt(zone, guess - DAY), offsetAt(zone, guess), offsetAt(zone, guess + DAY)])
  const candidates = [...offsets].map(o => guess - o).sort((a, b) => a - b)
  const exact = candidates.find(t => wallText(zone(t)) === target)
  if (exact !== undefined) return exact
  // A gap: the wall time jumps over the target between the earliest and latest candidate. Find the first minute past it.
  let lo = candidates[0]
  let hi = candidates[candidates.length - 1]
  if (!(wallText(zone(lo)) < target && wallText(zone(hi)) > target)) throw new Error(`instantOf: no instant for ${target}`)
  while (hi - lo > MINUTE) {
    const mid = lo + Math.floor((hi - lo) / MINUTE / 2) * MINUTE
    if (wallText(zone(mid)) > target) hi = mid
    else lo = mid
  }
  return hi
}

/** The ISO weekday bit (0 Monday ... 6 Sunday) of a `YYYY-MM-DD` date. */
export const weekdayBit = (date: string): number => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7

const nextDate = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + DAY).toISOString().slice(0, 10)
export const prevDate = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - DAY).toISOString().slice(0, 10)

/** The number of days in a `YYYY-MM-DD` date's month. */
const daysInMonth = (date: string): number => new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).getUTCDate()

/** Whether a routine has slots on a local date: its day of the month when it has one, else its weekday mask. */
export function runsOn(r: Schedule, date: string): boolean {
  if (r.month_day !== undefined && r.month_day !== null) return Number(date.slice(8, 10)) === (r.month_day === -1 ? daysInMonth(date) : r.month_day)
  return (r.days_mask & (1 << weekdayBit(date))) !== 0
}

export const slotKey = (routineId: string, date: string, time: string): string => `${routineId}|${date}|${time}`
export const scheduledTime = (r: Schedule): string => `${pad(r.hour)}:${pad(r.minute)}`
/** Every time of a scheduled day, ascending (the earliest is `hour:minute`). */
export const timesOf = (r: Schedule): string[] => {
  const first = scheduledTime(r)
  return r.more_times ? [first, ...r.more_times.split(',')].sort() : [first]
}
/** The times of one local date the routine runs on: the later ones only on a `more_days_mask` day (all of them when it's null). */
export const timesOn = (r: Schedule, date: string): string[] =>
  r.more_days_mask === undefined || r.more_days_mask === null || (r.more_days_mask & (1 << weekdayBit(date))) !== 0 ? timesOf(r) : [scheduledTime(r)]
/** How far ahead a "next run" looks: the longest gap between two runs is a month (day 28 or the last day), plus a day's slack. */
export const NEXT_WITHIN_MS = 32 * DAY

/**
 * Every slot of `r` whose due instant is in `(fromMs, toMs]`, oldest first. One per local date and scheduled time: the
 * key keeps the scheduled `HH:MM`, so a skipped time keeps its key and a repeated one has one key.
 */
export function slotsDue(r: Schedule & { id: string }, tz: string, fromMs: number, toMs: number, zone: ZoneFn = intlZone(tz)): Slot[] {
  if (toMs <= fromMs) return []
  const last = zone(toMs).date
  const out: Slot[] = []
  // Instants already taken: two times that a spring-forward gap moves onto one instant (02:00 and 03:00 both due 03:00)
  // are one run, under the earlier time's key.
  const taken = new Set<number>()
  // From the day before `fromMs`'s local date: a skipped time can carry a slot's instant past its own date.
  for (let date = prevDate(zone(fromMs).date); date <= last; date = nextDate(date)) {
    if (!runsOn(r, date)) continue
    for (const time of timesOn(r, date)) {
      const dueAtMs = instantOf(zone, date, time)
      if (taken.has(dueAtMs)) continue
      taken.add(dueAtMs)
      if (dueAtMs > fromMs && dueAtMs <= toMs) out.push({ key: slotKey(r.id, date, time), localDate: date, localTime: time, dueAtMs })
    }
  }
  return out.sort((a, b) => a.dueAtMs - b.dueAtMs)
}

/**
 * The first slot due after `fromMs`, looking `withinMs` ahead (null if none). The same slot as `slotsDue(...)[0]` but it
 * stops at the first one: a month-wide look for a monthly routine costs a day or two of work, not a month's.
 */
export function nextSlot(r: Schedule & { id: string }, tz: string, fromMs: number, withinMs: number, zone: ZoneFn = intlZone(tz)): Slot | null {
  const toMs = fromMs + withinMs
  if (toMs <= fromMs) return null
  const last = zone(toMs).date
  // A date's slots come in time order and an instant never runs backwards with its wall time, so the first hit is the earliest.
  // An instant already seen (a gap moved two times onto it) belongs to the earlier time's key, as in `slotsDue`.
  const taken = new Set<number>()
  for (let date = prevDate(zone(fromMs).date); date <= last; date = nextDate(date)) {
    if (!runsOn(r, date)) continue
    for (const time of timesOn(r, date)) {
      const dueAtMs = instantOf(zone, date, time)
      if (taken.has(dueAtMs)) continue
      taken.add(dueAtMs)
      if (dueAtMs > fromMs && dueAtMs <= toMs) return { key: slotKey(r.id, date, time), localDate: date, localTime: time, dueAtMs }
    }
  }
  return null
}
