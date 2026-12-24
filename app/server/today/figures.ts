// Today's figures (Today build 2, PR 3; plan section 2, "Definitions" and "Compute and storage"). Pure: the hub's figure
// pages, the stored day rows and the clock come in, and the scans, the rows to write and the summary come out, so the
// property tests are the whole oracle. Days are brand-local (`g:tz`): the last 7 days are D-7 to D-1 and the 7 before
// are D-14 to D-8 (complete days only, D is today). Money is the shop currency's minor unit, summed exactly. A day not
// read is null and never 0; a figure with any unread day of its 7 is null; mixed currencies give null.
import type { TodaySummary } from '../../shared/contract/today.ts'

/** The days the figures cover: D-14 to D-1. */
export const FIGURE_DAYS = 14
export const WEEK = 7

/** A stored `today_figure_days` row. */
export interface DayRow {
  local_date: string
  tz: string
  currency: string | null
  sales_minor: number | null
  sales_orders: number | null
  refunds_minor: number | null
  refunds_count: number | null
  read_at_ms: number
}

export type Figure = 'sales' | 'refunds'

const DATE = /^\d{4}-\d{2}-\d{2}$/
/** `date` plus `days` calendar days (`YYYY-MM-DD`; throws on anything else). */
export function addDays(date: string, days: number): string {
  if (!DATE.test(date)) throw new Error(`figures: ${date} is not a date`)
  const ms = Date.parse(`${date}T00:00:00Z`)
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== date) throw new Error(`figures: ${date} is not a calendar date`)
  return new Date(ms + days * 86_400_000).toISOString().slice(0, 10)
}

/** D-14 to D-1, oldest first. */
export const windowDays = (today: string): string[] => Array.from({ length: FIGURE_DAYS }, (_, i) => addDays(today, i - FIGURE_DAYS))

const sumOf = (r: DayRow, f: Figure) => (f === 'sales' ? r.sales_minor : r.refunds_minor)

/** The window's days a figure must read: no row in this zone (a row of another zone is ignored), or that figure null. */
export function unreadDays(today: string, rows: readonly DayRow[], tz: string, figure: Figure): string[] {
  const byDate = new Map(rows.filter(r => r.tz === tz).map(r => [r.local_date, r]))
  return windowDays(today).filter(d => {
    const r = byDate.get(d)
    return r === undefined || sumOf(r, figure) === null
  })
}

/** Local days, `to` not included. */
export interface DayRange { from: string; to: string }
/**
 * The days before the figure's first unread one that were last read on an earlier day than `today`: an order cancelled
 * since then still counts in them. `dayOf` maps an instant to the brand's local date.
 */
export function staleRange(today: string, rows: readonly DayRow[], tz: string, figure: Figure, dayOf: (ms: number) => string): DayRange | null {
  const end = unreadDays(today, rows, tz, figure)[0] ?? today
  const old = rows.filter(r => r.tz === tz && r.local_date >= windowDays(today)[0]! && r.local_date < end && dayOf(r.read_at_ms) < today).map(r => r.local_date).sort()
  return old.length === 0 ? null : { from: old[0]!, to: addDays(old.at(-1)!, 1) }
}

/** One figure page's sums as the hub returns them (figures_sales_page, figures_refunds_page). */
export interface PageDays {
  days: { date: string; minor: number | null; count: number }[]
  currency: string | null
  mixedCurrency: boolean
  /** Refunds only: orders with more refunds than were read, from this instant on (days from its local date may be short). */
  overCapFromMs?: number | null
  /** Refunds only: refunds with no creation time, which no day can hold. */
  undatedRefunds?: number
}

/**
 * A scan over `[from, to)` in progress, carried in the task's payload between runs (JSON only). `sums[date]` is
 * `[minor, count]` so far; `currencies` every currency seen; `overCapFromMs` and `undated` are refunds' shortfalls.
 */
export interface Scan {
  from: string
  to: string
  after: string | null
  sums: Record<string, [number, number]>
  currencies: string[]
  mixed: boolean
  overCapFromMs: number | null
  undated: number
}

export const newScan = (from: string, to: string): Scan => ({ from, to, after: null, sums: {}, currencies: [], mixed: false, overCapFromMs: null, undated: 0 })

/** The scan with one more page added (a new object; the page's days must lie in the scan's range). */
export function addPage(scan: Scan, page: PageDays, nextCursor: string | null): Scan {
  const sums = { ...scan.sums }
  const currencies = new Set(scan.currencies)
  if (page.currency !== null) currencies.add(page.currency)
  let mixed = scan.mixed || page.mixedCurrency || currencies.size > 1
  for (const d of page.days) {
    if (d.date < scan.from || d.date >= scan.to) throw new Error(`figures: the hub returned ${d.date} outside ${scan.from}..${scan.to}`)
    if (d.minor === null) {
      mixed = true
      continue
    }
    const [m, c] = sums[d.date] ?? [0, 0]
    const minor = m + d.minor
    if (!Number.isSafeInteger(minor)) throw new Error('figures: a day\'s sum is past the safe integer range')
    sums[d.date] = [minor, c + d.count]
  }
  const over = page.overCapFromMs ?? null
  return {
    ...scan,
    after: nextCursor,
    sums,
    currencies: [...currencies].sort(),
    mixed,
    overCapFromMs: over === null ? scan.overCapFromMs : scan.overCapFromMs === null ? over : Math.min(scan.overCapFromMs, over),
    undated: scan.undated + (page.undatedRefunds ?? 0),
  }
}

/** One day a finished scan read: its sum and count, or null for each when the day can't be known. */
export interface DayResult {
  date: string
  minor: number | null
  count: number | null
  currency: string | null
}

/**
 * The days a finished scan read, every date of `[from, to)` (a day with nothing is a read zero). Null for every day when
 * the money came in mixed currencies or a refund had no date; null from the local date of `overCapFromMs` on (an order
 * with more refunds than were read). `localDate` maps an instant to the brand's local date.
 */
export function scanDays(scan: Scan, localDate: (ms: number) => string): DayResult[] {
  const out: DayResult[] = []
  const shortFrom = scan.overCapFromMs === null ? null : localDate(scan.overCapFromMs)
  const currency = scan.currencies.length === 1 ? scan.currencies[0]! : null
  for (let d = scan.from; d < scan.to; d = addDays(d, 1)) {
    const unknown = scan.mixed || scan.undated > 0 || (shortFrom !== null && d >= shortFrom)
    const [minor, count] = scan.sums[d] ?? [0, 0]
    out.push(unknown ? { date: d, minor: null, count: null, currency: null } : { date: d, minor, count, currency: count > 0 ? currency : null })
  }
  return out
}

/** The waiting orders read at a check. */
export interface WaitingRead {
  count: number
  oldestMs: number | null
}

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })

/**
 * The summary Today serves, from the stored days (this zone's only) and the check's waiting read, or null when every
 * figure is null. `fallbackCurrency` (the brand's) names the money only when no day in the window had any.
 */
export function summarise(input: { today: string; tz: string; rows: readonly DayRow[]; waiting: WaitingRead | null; nowMs: number; fallbackCurrency: string }): TodaySummary | null {
  const days = windowDays(input.today)
  const byDate = new Map(input.rows.filter(r => r.tz === input.tz && days.includes(r.local_date)).map(r => [r.local_date, r]))
  const currencies = new Set([...byDate.values()].flatMap(r => (r.currency === null ? [] : [r.currency])))
  const mixed = currencies.size > 1
  const currency = currencies.size === 1 ? [...currencies][0]! : input.fallbackCurrency
  const total = (dates: string[], f: Figure): number | null => {
    if (mixed) return null
    let sum = 0
    for (const d of dates) {
      const r = byDate.get(d)
      const v = r === undefined ? null : sumOf(r, f)
      if (v === null) return null
      sum += v
    }
    if (!Number.isSafeInteger(sum)) throw new Error('figures: a week\'s sum is past the safe integer range')
    return sum
  }
  const last = days.slice(WEEK)
  const before = days.slice(0, WEEK)
  const money = (minor: number) => ({ minor, currency })
  const salesTotal = total(last, 'sales')
  const salesBefore = total(before, 'sales')
  const refundsTotal = total(last, 'refunds')
  const sales = salesTotal === null ? null : { total: money(salesTotal), previous: salesBefore === null ? null : money(salesBefore) }
  const refunds = refundsTotal === null ? null : {
    total: money(refundsTotal),
    shareOfSales: salesTotal === null || salesTotal <= 0 ? null : refundsTotal / salesTotal,
  }
  const waiting = input.waiting === null ? null : { count: input.waiting.count, oldestPaidAt: input.waiting.oldestMs === null ? null : instant(input.waiting.oldestMs) }
  if (sales === null && refunds === null && waiting === null) return null
  return { tool: 'shopify', asOf: instant(input.nowMs), sales, waiting, refunds }
}

/** How long a summary is served: 7 days from when it was read, then Today shows none. */
export const SUMMARY_SERVED_MS = 7 * 86_400_000
