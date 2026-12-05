// Which run Today shows, and which status cards it adds (p4-w3.md section 5). Pure: the slots and the clock come in, so
// the literal timelines in the tests are the whole oracle. "Newer" is `(local_date, claimed_at_ms)` as a pair, never the
// slot key's text; Today shows the shown run's items only, so a late older result can't bring a resolved problem back.
import { ON_TIME_MS } from '../routines/limits.ts'
import { NEXT_WITHIN_MS, instantOf, intlZone, nextSlot, prevDate, runsOn, timesOn } from '../routines/slots.ts'
import { gapsOfSummary } from './words.ts'
import type { CardCause } from './ids.ts'

export interface SlotFacts {
  slot_key: string
  local_date: string
  local_time: string | null
  state: 'claimed' | 'started' | 'ended' | 'lost' | 'missed' | 'skipped' | 'refused'
  reason: string | null
  failure: string | null
  result_text: string | null
  claimed_at_ms: number
  ended_at_ms: number | null
}

export interface RoutineFacts {
  id: string
  enabled: boolean
  deleted: boolean
  days_mask: number
  hour: number
  minute: number
  /** The day of the month (0885), when the routine runs monthly: then `days_mask` isn't read. */
  month_day?: number | null
  /** The day's later times (0885) and the weekdays they run on (0900). */
  more_times?: string | null
  more_days_mask?: number | null
  /**
   * When the routine row last changed (`updated_at_ms`): a later time is owed only once it fell due after it, so a deploy
   * or an edit at 15:00 doesn't call the 13:00 missed (an edit moves the tick's cursor, so no slot is made for it).
   */
  updatedAtMs: number
}

export interface Card {
  cause: CardCause
  localDate: string
  /** What the id hashes: the slot's key, or `<routineId>|<local date>` for `not_run` and `off`. */
  hashed: string
  /** The clock the card names ("6:00 AM"), when it names one. */
  clock: string | null
  /** The instant shown as the card's time. */
  atMs: number
  /** `incomplete` only: the areas the run couldn't read, and whether it found more than the cap. */
  areas: string[]
  tooMany: boolean
}

export interface View {
  shown: SlotFacts | null
  /** The key of today's first valid run when the shown run is today's (an item another run found first is a later find), else null. */
  firstOfDay: string | null
  cards: Card[]
}

/** Newest first by (local_date, claimed_at_ms). */
export const byNewest = (a: SlotFacts, b: SlotFacts): number => (a.local_date === b.local_date ? b.claimed_at_ms - a.claimed_at_ms : a.local_date < b.local_date ? 1 : -1)

const pad = (n: number) => String(n).padStart(2, '0')
/** `06:00` as "6:00 AM". */
export function clockWords(time: string): string {
  const h = Number(time.slice(0, 2))
  return `${h % 12 === 0 ? 12 : h % 12}:${time.slice(3, 5)} ${h < 12 ? 'AM' : 'PM'}`
}

function slotStatus(s: SlotFacts): 'failed' | 'not_connected' | 'off' | null {
  if (s.state === 'ended') {
    if (s.failure === 'not_connected') return 'not_connected'
    return s.failure !== null && s.failure !== 'incomplete' ? 'failed' : null
  }
  if (s.state === 'lost' || s.state === 'missed' || s.state === 'refused') return 'failed'
  if (s.state === 'skipped') return s.reason === 'disabled' || s.reason === 'deleted' ? 'off' : 'failed'
  return null
}

export function todayView(input: { nowMs: number; tz: string; routine: RoutineFacts | null; slots: readonly SlotFacts[] }): View {
  const zone = intlZone(input.tz)
  const today = zone(input.nowMs).date
  const slots = [...input.slots].sort(byNewest)
  const valid = (s: SlotFacts) => s.state === 'ended' && (s.failure === null || s.failure === 'incomplete')
  const shown = slots.find(valid) ?? null
  // Today's first find is the valid run of today that ended first (a Run now beside a scheduled check can end before or
  // after it, whichever was claimed first).
  const firstOfDay = shown !== null && shown.local_date === today
    ? slots.filter(s => s.local_date === today && valid(s)).reduce((a, b) => (endOf(b) < endOf(a) ? b : a)).slot_key
    : null
  const clockOf = (s: SlotFacts) => clockWords(s.local_time ?? zone(s.ended_at_ms ?? s.claimed_at_ms).time)
  const atOf = (s: SlotFacts) => s.ended_at_ms ?? s.claimed_at_ms
  const cards: Card[] = []
  const slotCard = (cause: CardCause, s: SlotFacts, extra: Partial<Card> = {}): Card =>
    ({ cause, localDate: s.local_date, hashed: s.slot_key, clock: clockOf(s), atMs: atOf(s), areas: [], tooMany: false, ...extra })

  if (shown !== null && shown.failure === 'incomplete') {
    const g = gapsOfSummary(shown.result_text)
    cards.push(slotCard('incomplete', shown, { areas: g.areas, tooMany: g.tooMany }))
  }
  // The latest of today's times past its deadline: when it has no slot and no run (a Run now) began after it was due, the
  // check hasn't run (or is off). A later time's "hasn't run" card names its clock and has an id of its own, so
  // dismissing the 6:00 card never hides the 1:00 PM one. The day's first time keeps the card's old id and words, and so
  // does every "is off" card: one dismissal holds for the day. A time a spring-forward gap moved onto an earlier time's
  // instant is that slot.
  const r = input.routine
  const late = r === null || !runsOn(r, today) ? undefined : latestPastDeadline(r, today, input.nowMs, zone)
  if (r !== null && late !== undefined && !slots.some(s => s.local_date === today && (s.local_time === late.time || s.claimed_at_ms >= late.due))) {
    const off = !r.enabled || r.deleted
    const own = late.time !== firstTime(r) && !off
    cards.push({
      cause: off ? 'off' : 'not_run', localDate: today, hashed: own ? `${r.id}|${today}|${late.time}` : `${r.id}|${today}`,
      clock: own ? clockWords(late.time) : null, atMs: late.due + ON_TIME_MS, areas: [], tooMany: false,
    })
    return { shown, firstOfDay, cards }
  }
  const newest = slots.find(s => s.local_date === today)
  if (newest) {
    const status = slotStatus(newest)
    if (status === 'off') cards.push(slotCard('off', newest, { hashed: `${input.routine?.id ?? ''}|${today}` }))
    else if (status !== null) cards.push(slotCard(status, newest))
    return { shown, firstOfDay, cards }
  }
  // No slot today and none late. A deleted routine has nothing to carry. The previous local date's latest failure stays
  // visible: before the deadline on a due day, all day on a day off, and never from two days back.
  if (r === null) return { shown, firstOfDay, cards }
  const previous = slots.find(s => s.local_date === prevDate(today))
  if (previous && slotStatus(previous) === 'failed') cards.push(slotCard('failed', previous))
  return { shown, firstOfDay, cards }
}

const firstTime = (r: RoutineFacts) => `${pad(r.hour)}:${pad(r.minute)}`
/** A valid (ended) run's end; a valid run without one is a broken row. */
function endOf(s: SlotFacts): number {
  if (s.ended_at_ms === null) throw new Error(`todayView: the ended run ${s.slot_key} has no end time`)
  return s.ended_at_ms
}

/**
 * The latest of a date's times whose deadline (due plus `ON_TIME_MS`) has passed, skipping a time due at an earlier time's
 * instant, and a later time due before the routine last changed (`updatedAtMs`: the tick made no slot for it).
 */
function latestPastDeadline(r: RoutineFacts, date: string, nowMs: number, zone: ReturnType<typeof intlZone>): { time: string; due: number } | undefined {
  const seen = new Set<number>()
  let latest: { time: string; due: number } | undefined
  for (const time of timesOn(r, date)) {
    const due = instantOf(zone, date, time)
    if (seen.has(due)) continue
    seen.add(due)
    if (time !== firstTime(r) && due < r.updatedAtMs) continue
    if (nowMs > due + ON_TIME_MS) latest = { time, due }
  }
  return latest
}

/**
 * The check's next scheduled time: null when it's off (no row, switched off or deleted). A check that is on and has no
 * time in the next 32 days is a broken schedule: it throws, naming why, instead of guessing one.
 */
export function nextCheckMs(r: (RoutineFacts & { id: string }) | null, tz: string, nowMs: number): number | null {
  if (r === null || !r.enabled || r.deleted) return null
  const next = nextSlot(r, tz, nowMs, NEXT_WITHIN_MS)
  if (next === null) throw new Error(`nextCheckMs: ${r.id} is on but has no scheduled time in the next 32 days`)
  return next.dueAtMs
}
