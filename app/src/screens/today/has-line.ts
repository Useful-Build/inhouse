// Whether a card draws its stock. In Today's first load, so the card holds the line's room from the start: what the line says
// and draws loads after (StockLine.tsx), which is why nothing here needs shared/reorder.ts.
import type { Problem } from '../../agent'

/**
 * A card whose days of stock add up to a line: in order, up to the day the card counts from, which isn't still to come, with
 * its run-out day no earlier. `today`: the brand's local date.
 */
export function hasLine<P extends Pick<Problem, 'stockDays' | 'reorder'>>(p: P, today: string): p is P & Required<Pick<Problem, 'stockDays' | 'reorder'>> {
  const { stockDays, reorder } = p
  const last = stockDays?.at(-1)?.date
  return reorder !== undefined && stockDays !== undefined && stockDays.length > 1 && last === reorder.today && last <= today && last <= reorder.lines[0]!.runOut
    && stockDays.every((d, i) => i === 0 || d.date > stockDays[i - 1]!.date)
}
