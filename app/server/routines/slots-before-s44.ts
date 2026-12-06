// The slot math as it was before several times a day and monthly days (copied from main at ac3ce830): one time a day, the weekday mask. The
// differential tests (slots.times.test.ts, the 0885 migration test) compare it with the new reading on routines made
// before, which must read exactly as they did. Test code only: never imported by the Worker, never changed.
import { instantOf, intlZone, prevDate, slotKey, weekdayBit } from './slots.ts'
import type { Slot, ZoneFn } from './slots.ts'

export interface OldSchedule { days_mask: number; hour: number; minute: number }
const DAY = 86_400_000
export const nextDay = (date: string): string => new Date(Date.parse(`${date}T00:00:00Z`) + DAY).toISOString().slice(0, 10)

export function oldSlotsDue(r: OldSchedule & { id: string }, tz: string, fromMs: number, toMs: number, zone: ZoneFn = intlZone(tz)): Slot[] {
  if (toMs <= fromMs) return []
  const time = `${String(r.hour).padStart(2, '0')}:${String(r.minute).padStart(2, '0')}`
  const last = zone(toMs).date
  const out: Slot[] = []
  for (let date = prevDate(zone(fromMs).date); date <= last; date = nextDay(date)) {
    if ((r.days_mask & (1 << weekdayBit(date))) === 0) continue
    const dueAtMs = instantOf(zone, date, time)
    if (dueAtMs > fromMs && dueAtMs <= toMs) out.push({ key: slotKey(r.id, date, time), localDate: date, localTime: time, dueAtMs })
  }
  return out.sort((a, b) => a.dueAtMs - b.dueAtMs)
}

export const oldNextSlot = (r: OldSchedule & { id: string }, tz: string, fromMs: number, withinMs: number): Slot | null =>
  oldSlotsDue(r, tz, fromMs, fromMs + withinMs)[0] ?? null
