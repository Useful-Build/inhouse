// The days of stock Today's low stock card draws: the levels recorded for its lead variant on the days before the card's
// own, then the units the card itself counts. Pure, so the server and the demo share it.
import type { StockDay } from './contract/problem.ts'
import type { Reorder } from './contract/reorder.ts'
import { SOLD_DAYS, plusDays } from './reorder.ts'

/** The days before the card's own a line needs at least: fewer say nothing of how the stock has gone. */
export const STOCK_DAYS_MIN = 3
/** The first day a card counted on `today` can draw: the days its pace is read from. */
export const stockDaysFrom = (today: string): string => plusDays(today, -SOLD_DAYS)

/** Undefined with too few days, so the card has no chart. An oversold day had none left. */
export function stockDaysOf({ today, lines }: Reorder, levels: readonly { date: string; available: number }[]): StockDay[] | undefined {
  const before = levels.filter(l => l.date >= stockDaysFrom(today) && l.date < today).sort((a, b) => a.date.localeCompare(b.date))
  if (before.length < STOCK_DAYS_MIN) return undefined
  return [...before, { date: today, available: lines[0]!.available }].map(({ date, available }) => ({ date, left: Math.max(0, available) }))
}
