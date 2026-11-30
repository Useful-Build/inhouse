// Stage 1 M5-L (N58): the proactive pool's names and its pace, as plain numbers and as SQL. The pool is a second
// `usage_months` row per brand-local month, keyed `<YYYY-MM>:proactive`, so chat's row never sees it. Its day rule: a
// day's share is the month's pool cap over the month's days; a hold is refused `budget_day` when the day's held and spent
// plus the hold passes 3 times the share, and, for work that isn't urgent, `pace` when it passes 80% of the share. Both
// are compared in whole micro-USD multiplied out (never a divided share), so the SQL and the numbers here agree exactly.
import { PROACTIVE_QUOTAS } from '../../shared/contract/proactive.ts'

/** The pool row's key suffix: `2026-11:proactive`. */
export const POOL_KEY_SUFFIX = ':proactive'
export const poolKeyOf = (month: string): string => `${month}${POOL_KEY_SUFFIX}`

/** True for a calendar month key (`YYYY-MM`), false for a pool row's: as SQL over a `usage_months.month` column. */
export const isCalendarMonthSql = (col: string): string => `${col} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'`

/** Past this multiple of the day's share nothing is admitted that day. */
export const DAY_STOP_TIMES = PROACTIVE_QUOTAS.dayStopTimes
/** Past this percent of the day's share only urgent work is admitted. */
export const PACE_PCT = Math.round(PROACTIVE_QUOTAS.urgentOnlyShare * 100)

/** A held call older than this is charged at its bound (N58; the proactive tick runs the sweep). */
export const HELD_CALL_STALE_MS = 10 * 60_000

export type DayRefusal = 'budget_day' | 'pace'

/**
 * N58's day rule over numbers: whether `holdMicro` more on a day that already counts `dayMicro` (held plus spent) is
 * refused, under a month cap of `capMicro` over `days` days. Null: admitted.
 */
export function dayRefusal(o: { dayMicro: number; holdMicro: number; capMicro: number; days: number; urgent: boolean }): DayRefusal | null {
  const total = (o.dayMicro + o.holdMicro) * o.days
  if (total > o.capMicro * DAY_STOP_TIMES) return 'budget_day'
  if (!o.urgent && total * 100 > o.capMicro * PACE_PCT) return 'pace'
  return null
}

/** How many days the month a `usage_months.month` column names has (a pool key's first 7 characters are its month). */
export const daysInSql = (col: string): string =>
  `CAST(strftime('%d', substr(${col}, 1, 7) || '-01', '+1 month', '-1 day') AS INTEGER)`

