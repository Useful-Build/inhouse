// Brand-local days and exact sums for the hub figure reads (Today build 2, PR 2). Pure functions: the three tools
// (tools/figures-*.ts) and their property tests share them. A "day" is a calendar date in the brand's IANA zone (`g:tz`),
// so a day is 23, 24 or 25 hours long across a daylight saving change, and every instant belongs to exactly one day.
import { z } from 'zod'
import type { HubResult } from '../../index/contract'
import { err, ok } from '../../index/errors'
import { fail, MapError } from './shape'

/** The most days one figure read may span: two weeks of figures plus slack, and a result that stays small. */
export const MAX_RANGE_DAYS = 31

const DATE = /^\d{4}-\d{2}-\d{2}$/

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz)
  if (f === undefined) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, calendar: 'iso8601', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit' })
    formatters.set(tz, f)
  }
  return f
}

/** Whether `tz` names an IANA zone this runtime knows. */
export function isZone(tz: string): boolean {
  try {
    formatter(tz)
    return true
  } catch {
    return false
  }
}

/** The local calendar date (`YYYY-MM-DD`) of the instant `ms` in `tz`. */
export function localDate(ms: number, tz: string): string {
  let y = ''
  let m = ''
  let d = ''
  for (const p of formatter(tz).formatToParts(ms)) {
    if (p.type === 'year') y = p.value
    else if (p.type === 'month') m = p.value
    else if (p.type === 'day') d = p.value
  }
  return `${y.padStart(4, '0')}-${m}-${d}`
}

function utcOf(date: string): number {
  if (!DATE.test(date)) fail('date')
  const ms = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date) fail('date')
  return ms
}

/** `date` plus `days` calendar days. */
export function addDays(date: string, days: number): string {
  return new Date(utcOf(date) + days * 86_400_000).toISOString().slice(0, 10)
}

/** Whole calendar days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((utcOf(to) - utcOf(from)) / 86_400_000)
}

/**
 * The first instant of local date `date` in `tz`, in ms. The earliest whole second whose local date is `date` or later:
 * at midnight, or at the end of a gap where a zone skips its midnight. Zone offsets run from UTC-12 to UTC+14, so the
 * instant lies within [UTC midnight - 15 h, UTC midnight + 13 h] and the search needs about 17 steps.
 */
export function dayStartMs(date: string, tz: string): number {
  const base = utcOf(date)
  let lo = Math.floor(base / 1000) - 15 * 3600 // local date here is earlier than `date`
  let hi = Math.floor(base / 1000) + 13 * 3600 // local date here is `date` or later
  if (localDate(lo * 1000, tz) >= date || localDate(hi * 1000, tz) < date) fail('zone offset')
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2)
    if (localDate(mid * 1000, tz) >= date) hi = mid
    else lo = mid
  }
  return hi * 1000
}

/** Shapes the tools share: a zone and a half-open range of local dates, `from` inclusive to `to` exclusive. */
export const zZone = z.string().min(1).max(64).refine(isZone, 'not an IANA time zone')
export const zLocalDate = z.string().regex(DATE).refine(s => {
  const ms = Date.parse(`${s}T00:00:00Z`)
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s && s >= '1971-01-01' && s <= '9000-01-01'
}, 'not a calendar date')

export type DayRange = { from: string; to: string; tz: string }

/** The instants a range covers, or a MapError when it is empty, longer than MAX_RANGE_DAYS or its zone has no such day. */
export function rangeInstants(r: DayRange): { startMs: number; endMs: number } {
  const n = daysBetween(r.from, r.to)
  if (n < 1 || n > MAX_RANGE_DAYS) fail('range')
  return { startMs: dayStartMs(r.from, r.tz), endMs: dayStartMs(r.to, r.tz) }
}

/** Per-day totals in exact integer arithmetic. `minor` is null for every day of a page whose money is in two currencies. */
export class DayTotals {
  readonly #days = new Map<string, { minor: bigint; count: number }>()
  readonly #currencies = new Set<string>()

  /** Adds one record on `date`; `money` is omitted for a count with no amount. */
  add(date: string, money?: { minor: number; currency: string }): void {
    let d = this.#days.get(date)
    if (d === undefined) {
      d = { minor: 0n, count: 0 }
      this.#days.set(date, d)
    }
    d.count++
    if (money === undefined) return
    this.#currencies.add(money.currency)
    d.minor += BigInt(money.minor)
  }

  /** One currency for the whole page, or null when it held none or more than one. */
  get currency(): string | null {
    return this.#currencies.size === 1 ? [...this.#currencies][0]! : null
  }

  get mixedCurrency(): boolean {
    return this.#currencies.size > 1
  }

  /** The days in date order. A day's `minor` is null when the page's money is in several currencies. */
  days(): { date: string; minor: number | null; count: number }[] {
    const mixed = this.mixedCurrency
    return [...this.#days.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([date, d]) => {
        if (mixed) return { date, minor: null, count: d.count }
        if (d.minor > BigInt(Number.MAX_SAFE_INTEGER) || d.minor < -BigInt(Number.MAX_SAFE_INTEGER)) fail('sum range')
        return { date, minor: Number(d.minor), count: d.count }
      })
  }
}

/**
 * A tool's variables, or `invalid_args` when its range is empty, past MAX_RANGE_DAYS or has no such day in the zone: the
 * answer comes before any request leaves, and a caller's mistake is never an upstream fault.
 */
export function rangeVariables(build: () => Record<string, unknown>): HubResult<Record<string, unknown>> {
  try {
    return ok(build())
  } catch (e) {
    if (e instanceof MapError) return err('invalid_args', 'range')
    throw e
  }
}
