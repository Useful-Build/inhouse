// The spend bar on the Spending cap page (Stage 2 A3, mockup 3C): this month's spend against the monthly cap, with the
// Inhouse ceiling when one is set. Pure, so a test holds the arithmetic. The bar's full width is the ceiling when there is
// one (the most any cap can be), else the cap; a marker shows the cap when it sits below the ceiling.
import { capOk } from '../../../shared/contract/settings-table'
import { dollarsIn } from '../../state/derive'

export interface SpendMeter {
  /** How much of the bar is filled, 0 to 100. */
  fill: number
  /** Where the cap's marker sits, 0 to 100: only when the Inhouse ceiling is the bar's end and the cap is below it. */
  capAt: number | null
  /** The cap is reached: what is spent is at or past it, or the server says so (its start hold can pause runs a little before). */
  reached: boolean
  /** The ceiling is what limits the cap (a cap typed above a ceiling lowered since): "Your cap" is the ceiling. */
  ceilingHolds: boolean
}

/** The Inhouse ceiling in dollars, or null for none (unset, or not valid money: the server closes the cap then, `capUnderCeiling`). */
export const ceilingDollars = (ceiling: string | undefined): number | null => (ceiling !== undefined && capOk(ceiling) ? dollarsIn(ceiling) : null)

/**
 * `cap` is what limits spend (the cap under the ceiling, as `usageCap` says), `ceiling` the Inhouse ceiling or null, `typed`
 * the cap an Admin typed (what "your cap" would be without the ceiling). `capReached` is the usage read's own `capReached`,
 * only when that read was against this same cap (the server holds a run's start cost, so it can pause runs before the spend
 * alone reaches the cap).
 */
export function spendMeter(spent: number, cap: number, ceiling: number | null, typed: number | null = cap, capReached = false): SpendMeter {
  const scale = ceiling !== null && ceiling > 0 ? Math.max(ceiling, cap) : cap
  const share = (v: number) => (scale > 0 ? Math.min(100, Math.max(0, (v / scale) * 100)) : 0)
  const reached = capReached || spent >= cap
  return {
    fill: cap <= 0 ? (spent > 0 ? 100 : 0) : share(spent),
    capAt: ceiling !== null && ceiling > 0 && cap > 0 && cap < scale ? share(cap) : null,
    reached,
    ceilingHolds: ceiling !== null && typed !== null && typed > ceiling,
  }
}
