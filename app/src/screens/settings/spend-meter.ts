// The spend bar on the Spending cap page: this month's spend against the monthly cap. Pure, so a test holds the arithmetic.

export interface SpendMeter {
  /** How much of the bar is filled, 0 to 100. */
  fill: number
  /** The cap is reached: what is spent is at or past it, or the server says so (its start hold can pause runs a little before). */
  reached: boolean
}

/**
 * `cap` is what limits spend (as `usageCap` says). `capReached` is the usage read's own `capReached`, only when that read
 * was against this same cap (the server holds a run's start cost, so it can pause runs before the spend alone reaches the cap).
 */
export function spendMeter(spent: number, cap: number, capReached = false): SpendMeter {
  return {
    fill: cap <= 0 ? (spent > 0 ? 100 : 0) : Math.min(100, Math.max(0, (spent / cap) * 100)),
    reached: capReached || spent >= cap,
  }
}
