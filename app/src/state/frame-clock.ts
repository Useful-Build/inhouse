// The run frames' clock as this browser sees it. A frame carries the server's time (the demo clock's, in the demo), and
// the browser's clock may run ahead of it or behind. A frame that arrives live is stamped just before it lands, so the
// browser's time then, less the frame's, is the gap between the clocks (plus its trip). A frame replayed later (a reload,
// a chat opened mid-run) is older than that, so its gap is bigger: the least gap seen is a live frame's. A working
// helper's seconds read the frames' clock through it, so a helper seen starting live counts from when it was seen, and
// one replayed counts from its frame's time, on either side of a wrong browser clock.

export interface FrameClock {
  /** A frame stamped `at` (the server's ms) arrived at `now` (the browser's ms). */
  arrived(at: number, now: number): void
  /** The frames' clock at the browser's `now`. Throws before any frame arrived: what reads it is drawn from frames. */
  at(now: number): number
}

export function frameClock(): FrameClock {
  let gap: number | null = null
  return {
    arrived(at, now) { gap = gap === null ? now - at : Math.min(gap, now - at) },
    at(now) {
      if (gap === null) throw new Error('frameClock: no run frame has arrived, so the frames\' clock is unknown.')
      return now - gap
    },
  }
}

/** The page's frame clock: every run frame the store takes goes through it. */
export const frames = frameClock()
