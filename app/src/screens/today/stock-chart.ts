// What the low stock card's chart draws and says, from the days of stock the server sent and the day the card says it runs
// out. Pure: StockChart.tsx draws it.
import type { Problem } from '../../agent'
import { count, type CardWords } from '../../../shared/reorder'

export interface StockChartData {
  /** The days drawn, the run-out day last, and the units on each. */
  days: string[]
  left: number[]
  /** The words on the last day read, and the chart as a sentence for a screen reader. */
  note: string
  label: string
}

/** Null when the card has no days of stock or they don't add up to a line: the card then says nothing of it. `today`: the brand's local date. */
export function stockChartOf({ stockDays, reorder }: Pick<Problem, 'stockDays' | 'reorder'>, today: string, say: CardWords): StockChartData | null {
  const out = reorder?.lines[0]?.runOut
  const first = stockDays?.[0], last = stockDays?.at(-1)
  if (!stockDays || !first || !last || first === last || out === undefined || out < last.date) return null
  if (stockDays.some((d, i) => i > 0 && d.date <= stockDays[i - 1]!.date)) return null
  const moved = last.left === first.left ? `stayed at ${count(last.left)}` : `${last.left < first.left ? 'fell' : 'rose'} from ${count(first.left)} to ${count(last.left)}`
  const ends = out < today ? `was due to reach zero on ${say.day(out)}` : `reaches zero ${out === today ? 'today' : `on ${say.day(out)}`}`
  return {
    days: [...stockDays.map(d => d.date), out], left: [...stockDays.map(d => d.left), 0],
    note: `${count(last.left)} left ${last.date === today ? 'today' : `on ${say.day(last.date)}`}`,
    label: `Stock ${moved} since ${say.day(first.date)}${last.date === today ? '' : `, as read on ${say.day(last.date)},`} and ${ends}.`,
  }
}
