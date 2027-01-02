// What the low stock card's chart draws and says, from the days of stock the server sent and the day it runs out. The line is
// the units on hand, and the card's run-out day counts what's on its way too: with some on its way, the line ends on the day
// the units on hand are gone at the card's pace, and its words say "on hand". Pure: StockChart.tsx draws it.
import type { Problem } from '../../agent'
import { count, daysAtPace, plusDays, SOLD_DAYS, type CardWords } from '../../../shared/reorder'

export interface StockChartData {
  /** The days drawn, the day none is left last, and the units on each. */
  days: string[]
  left: number[]
  /** The words on the last day read, and the chart as a sentence for a screen reader. */
  note: string
  label: string
}

/** Null when the card has no days of stock or they don't add up to a line: the card then says nothing of it. `today`: the brand's local date. */
export function stockChartOf({ stockDays, reorder }: Pick<Problem, 'stockDays' | 'reorder'>, today: string, say: CardWords): StockChartData | null {
  const lead = reorder?.lines[0]
  const first = stockDays?.[0], last = stockDays?.at(-1)
  if (!reorder || !lead || !stockDays || !first || !last || first === last) return null
  const coming = lead.onWay > 0
  const out = coming ? plusDays(reorder.today, daysAtPace(lead.available, lead.sold, lead.days ?? SOLD_DAYS)) : lead.runOut
  // The last day is the one the card counts from, and no day is still to come.
  if (last.date !== reorder.today || last.date > today || out < last.date) return null
  if (stockDays.some((d, i) => i > 0 && d.date <= stockDays[i - 1]!.date)) return null
  const moved = last.left === first.left ? `stayed at ${count(last.left)}` : `${last.left < first.left ? 'fell' : 'rose'} from ${count(first.left)} to ${count(last.left)}`
  const read = last.date === today ? '' : `, as read on ${say.day(last.date)}`
  // With none left there is no zero to come.
  const ends = last.left === 0 ? '' : `${read && ','} and ${out < today ? `was due to reach zero on ${say.day(out)}` : `reaches zero ${out === today ? 'today' : `on ${say.day(out)}`}`}`
  return {
    days: [...stockDays.map(d => d.date), out], left: [...stockDays.map(d => d.left), 0],
    // The card's title counts what's on its way, so a line that ends sooner says why on its face too.
    note: `${count(last.left)} ${coming ? 'on hand' : 'left'} ${last.date === today ? 'today' : `on ${say.day(last.date)}`}${coming ? `, ${count(lead.onWay)} on the way` : ''}`,
    label: `Stock ${coming ? 'on hand ' : ''}${moved} since ${say.day(first.date)}${read}${ends}${coming ? `, not counting ${count(lead.onWay)} on the way` : ''}.`,
  }
}
