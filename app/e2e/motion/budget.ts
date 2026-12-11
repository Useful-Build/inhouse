// How a motion scenario checks its frame budgets (the Smooth UI audit's section 5, issue #1528). Each budget line is
// checked unless its scenario's `MISSED_TODAY` says the flow misses it today: then its number is recorded, never checked,
// as the baseline the item that fixes the flow starts from. That item sets the line to `false` in the same PR, and the
// check holds from then on. Every line is soft, so one run shows them all.
// Each scenario also prints one `MOTION` JSON line (numbers and names only) and writes its frames next to its video.
import { expect, test } from '@playwright/test'

export function budget(name: string, missedToday: boolean, ok: boolean, measured: string): void {
  if (missedToday) {
    test.info().annotations.push({ type: 'missed today', description: `${name}: ${measured}` })
    return
  }
  expect.soft(ok, `${name}: ${measured}`).toBe(true)
}

/** The scenario's numbers, as one line in the log: what the fixing items compare against. */
export function report(scenario: string, measured: Record<string, unknown>, missedToday: Record<string, boolean>): void {
  console.log(`MOTION ${JSON.stringify({ scenario, ...measured, missed_today: Object.keys(missedToday).filter(k => missedToday[k]) })}`)
}

/** `ih:` speed marks (src/lib/marks.ts) by name, in ms from navigation start. */
export interface MarkTimes { [name: string]: number }
export const MARKS_JS = () => Object.fromEntries(performance.getEntriesByType('mark').filter(m => m.name.startsWith('ih:')).map(m => [m.name.slice(3), m.startTime]))

/** Px rounded to a tenth, ms to a whole number: enough for a baseline. */
export const px = (n: number) => Math.round(n * 10) / 10
export const ms = (n: number | undefined) => (n === undefined ? null : Math.round(n))
