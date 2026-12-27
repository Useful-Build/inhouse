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
  return {
    arrived(at, now) {
      const mono = monotonic()
      if (gap === null) gap = now - at
      else {
        // A frame older than the newest one seen is a replay: its gap is bigger, so it moves nothing.
        if (at <= lastAt) return
        const monoElapsed = mono - lastMono
        const serverElapsed = at - lastAt
        const step = (now - lastNow) - monoElapsed
        // During sleep the monotonic clock pauses while wall and server clocks keep moving, so a
        // replayed frame from early in the sleep would otherwise look like a large forward step.
        const slept = step >= CLOCK_STEP_MS && (monoElapsed <= 0 || serverElapsed - monoElapsed >= CLOCK_STEP_MS)
        if (Math.abs(step) >= CLOCK_STEP_MS && !slept) gap += step
        const seen = now - at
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
