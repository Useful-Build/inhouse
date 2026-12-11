// How a motion scenario checks its frame budgets (the Smooth UI audit's section 5, Budgets). Every line is a number (a
// count of frames, px or a layout-shift score) that must be at most the budget's. A line its flow misses today has a
// ceiling in its scenario's `MISSED_TODAY` instead: the worst value measured today, which the flow must stay at or under,
// so a flow that gets worse still fails while the fix is pending. The item that fixes the flow sets the entry to null in
// the same PR, and the budget holds from then on. Every line is soft, so one run shows them all.
// Each scenario also prints one `MOTION` JSON line (numbers and names only) and writes its frames next to its video.
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

/** A scenario's budgets: null for a line the flow meets, else today's ceiling for a line it misses. */
export type MissedToday = Record<string, number | null>

/** One budget line: `value` at most `max`, or at most `today` (its MISSED_TODAY ceiling) while the flow misses it. */
export function budget(name: string, today: number | null, value: number, max: number, detail: string): void {
  if (today !== null) test.info().annotations.push({ type: 'missed today', description: `${name}: ${detail} (budget ${max}, today's ceiling ${today})` })
  expect.soft(value, `${name}: ${detail}${today === null ? '' : ` (missed today: at most ${today} until fixed, budget ${max})`}`).toBeLessThanOrEqual(today ?? max)
}

/** The scenario's numbers, as one line in the log: what the fixing items compare against. */
export function report(scenario: string, measured: Record<string, unknown>, missedToday: MissedToday): void {
  console.log(`MOTION ${JSON.stringify({ scenario, ...measured, missed_today: Object.keys(missedToday).filter(k => missedToday[k] !== null) })}`)
}

/**
 * Has the app watch for the `chat-settled` mark on every load of the page (src/lib/marks.ts `settled`): it does so only
 * when a page sets this before the app starts, so a person's page never runs the watcher.
 */
export const settleMarks = (page: Page) => page.addInitScript(() => { (window as unknown as { __ihSettle: boolean }).__ihSettle = true })

/** `ih:` speed marks (src/lib/marks.ts) by name, in ms from navigation start. */
export const MARKS_JS = () => Object.fromEntries(performance.getEntriesByType('mark').filter(m => m.name.startsWith('ih:')).map(m => [m.name.slice(3), m.startTime]))

/** Px rounded to a tenth, ms to a whole number: enough for a baseline. */
export const px = (n: number) => Math.round(n * 10) / 10
export const ms = (n: number | undefined) => (n === undefined ? null : Math.round(n))
