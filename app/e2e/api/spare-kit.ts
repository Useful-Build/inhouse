// What the speed bench's S2 scenarios share: waiting out the server's window for a person's signals, seeing the page's own
// `prepare` go out, and counting what became of each run's signal. No fixed waits: the window is waited on by the clock
// the server counts it by, and the page's signal by a condition.
import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { PRESTART_NOTES, TurnTimingSchema } from '../../shared/contract/runs.ts'
import { SPARE_WHYS } from '../../shared/protocol/index.ts'

/** S2-spare's runs: each waits 30 s so its signal has come back, so they are few. */
export const SPARE_RUNS = 8
/** A person typing: a key every this many ms (S2-spare), so the message isn't there all at once. */
export const KEY_EVERY_MS = 60
/** The server gives a person one `prepare` back per this long, after a burst (server/do/brand-agent/prestart-hold.ts), and the margin kept past it for the clocks. */
const SIGNAL_EVERY_MS = 30_000
const SIGNAL_MARGIN_MS = 2_000

/** When a page of the bench last opened (wall clock): a new chat's page signals on open, which spends one of the server's. */
let lastPageAt = 0
export const pageOpened = (): void => { lastPageAt = Date.now() }

/**
 * Waits until the signal the last page the bench opened may have spent is back (one per 30 s on the server's clock, so
 * there is no state to poll instead). Runs that don't wait go through the person's burst and then have their signals
 * dropped, which is S2-fresh's case, not S2-spare's.
 */
export const untilSignalCounts = () => expect.poll(() => Date.now() - lastPageAt, { timeout: 2 * SIGNAL_EVERY_MS, intervals: [1000], message: "the last page's signal is back" }).toBeGreaterThan(SIGNAL_EVERY_MS + SIGNAL_MARGIN_MS)

/** The page has sent its `prepare` on the socket (it opens after the app's first reads), by the bench's tap on `WebSocket.send`. */
export const signalSent = (page: Page) => page.waitForFunction(() => ((window as unknown as { __speed: { prepares: number[] } }).__speed.prepares.length > 0), undefined, { timeout: 60_000 })

/** What became of each run's `prepare` and why it took no spare, counted by code (a code no run had isn't listed), and how many took one. */
export function spareTally(runs: Record<string, number>[]) {
  const n = (f: (r: Record<string, number>) => boolean) => runs.filter(f).length
  const tally = (key: 'prestart' | 'spare_why', names: readonly string[]) => Object.fromEntries(names.flatMap((w, i) => (n(r => r[key] === i) > 0 ? [[w, n(r => r[key] === i)]] : [])))
  return runs.some(r => r.prestart !== undefined || r.spare_why !== undefined)
    ? { spare: { prestart: tally('prestart', PRESTART_NOTES), spare_why: tally('spare_why', SPARE_WHYS), spare_taken: n(r => r.spare_taken === 1) } }
    : {}
}

/** The fields that differed between a spare's launch and the start that came, counted by the set of names the record gave. */
export const countedDiffs = (list: string[]) => ({ launch_differs: Object.fromEntries([...new Set(list)].map(d => [d, list.filter(x => x === d).length])) })

/** A turn record's two words on a chat's first turn, as their places in `PRESTART_NOTES` and `SPARE_WHYS` (numbers, so a run's line keeps them). */
export function spareCodes(timing: ReturnType<typeof TurnTimingSchema.parse> | undefined): Record<string, number> {
  return {
    ...(timing?.prestart === undefined ? {} : { prestart: PRESTART_NOTES.indexOf(timing.prestart) }),
    ...(timing?.container?.spare_why === undefined ? {} : { spare_why: SPARE_WHYS.indexOf(timing.container.spare_why) }),
  }
}

/** The start fields the record says a spare's launch differed in (none, or one list). */
export const launchDiffers = (raw: unknown): string[] => {
  const d = TurnTimingSchema.optional().parse(raw)?.container?.launch_differs
  return d === undefined ? [] : [d]
}
