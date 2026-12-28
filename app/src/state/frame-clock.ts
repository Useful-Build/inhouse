// The run frames' clock as this browser sees it. A frame carries the server's time (the demo clock's, in the demo), and
// the browser's clock may run ahead of it or behind. A frame that arrives live is stamped just before it lands, so the
// browser's time then, less the frame's, is the gap between the clocks (plus its trip). A frame replayed later (a reload,
// a chat opened mid-run) is older than the newest frame seen, so it never moves the gap: only a frame with a later server
// time does. The browser's clock can also be corrected mid-session; its step against the monotonic clock moves the gap
// with it, so a corrected clock doesn't leave the frames' clock offset until a reload. A working helper's seconds and
// the task's clock read the frames' clock through it, so they count the same on either side of a wrong browser clock.

export interface FrameClock {
  /** A frame stamped `at` (the server's ms) arrived at `now` (the browser's ms). */
  arrived(at: number, now: number): void
  /** The frames' clock at the browser's `now`. Throws before any frame arrived: what reads it is drawn from frames. */
  at(now: number): number
  /** Whether any frame has arrived, so `at` can answer. */
  known(): boolean
}

/** A browser clock correction smaller than this is left to the least-gap rule (about the weight of a frame's trip). */
const CLOCK_STEP_MS = 250

/**
 * `monotonic`: milliseconds that never step with the browser's wall clock (performance.now by default), so a clock
 * correction between two frames shows as the difference between the wall and monotonic intervals.
 */
export function frameClock(monotonic: () => number = () => performance.now()): FrameClock {
  let gap: number | null = null
  let lastAt = -Infinity
  let lastNow = 0
  let lastMono = 0
  let owed = 0
  return {
    arrived(at, now) {
      const mono = monotonic()
      if (gap === null) gap = now - at
      else {
        // A frame older than the newest one seen is a replay: its gap is bigger, so it moves nothing.
        if (at <= lastAt) return
        const step = (now - lastNow) - (mono - lastMono)
        if (step <= -CLOCK_STEP_MS) {
          // Spend any unconfirmed forward step first so a forward-then-back swing never drags gap below reality.
          const taken = Math.min(owed, -step)
          owed -= taken
          gap += step + taken
        }
        // Forward: a corrected clock, or a sleep (the monotonic clock pauses). Only a live frame that lands at the
        // stepped gap proves a correction; one near the old gap proves a sleep.
        else if (step >= CLOCK_STEP_MS) owed += step
        const seen = now - at
        if (owed > 0 && Math.abs(seen - (gap + owed)) < CLOCK_STEP_MS) { gap += owed; owed = 0 }
        else if (seen < gap + CLOCK_STEP_MS) owed = 0
        if (seen < gap) gap = seen
      }
      lastAt = at
      lastNow = now
      lastMono = mono
    },
    at(now) {
      if (gap === null) throw new Error('frameClock: no run frame has arrived, so the frames\' clock is unknown.')
      return now - gap
    },
    known() { return gap !== null },
  }
}

/** The page's frame clock: every run frame the store takes goes through it. */
export const frames = frameClock()
