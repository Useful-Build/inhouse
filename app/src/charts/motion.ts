// The charts' entry motion. Timings adapted from bklit-ui's animation.ts, bar.tsx, pie-slice.tsx and funnel-chart.tsx
// (MIT, see LICENSE-bklit-ui), tuned to the approved mockup: bars grow from the baseline with a short stagger, a line
// draws in, an area reveals left to right, donut slices sweep in one after another, funnel stages grow in turn.
// The entrance plays once, when the chart mounts. Later geometry (a resize, a legend toggle, new data) snaps into place:
// replaying the stagger on every resize tick leaves the marks trailing their own axis. With reduced motion every mark
// starts where it ends and snaps too: nothing moves.
import { animate, type MotionValue, type Transition, useMotionValue, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'

/** bklit's enter ease: slow out of rest, quick through the middle, slow into place. */
const ENTER_EASE = [0.85, 0, 0.15, 1] as const
export const ENTER: Transition = { type: 'tween', duration: 1.1, ease: [...ENTER_EASE] }
/** A bar's grow, from the mockup: quick start, soft landing. */
export const GROW: Transition = { type: 'tween', duration: 0.7, ease: [0.2, 0.8, 0.2, 1] }
/** A line over bars starts drawing once the bars are on their way. */
export const LINE_AFTER_BARS_S = 0.35

/** bklit's bar stagger: the delays spread over 40% of the 1.1 s entry, whatever the bar count. */
export const barDelay = (index: number, count: number): number => (count > 1 ? (index * 0.44) / count : 0)
export const sliceDelay = (index: number): number => 0.1 + index * 0.08
export const stageDelay = (index: number): number => index * 0.12

/** True when the person asked for reduced motion: marks render in place. */
export const useStill = (): boolean => useReducedMotion() === true

/** Straight to the new geometry, in Motion's next frame. */
export const SNAP: Transition = { duration: 0 }

/**
 * Whether the chart's first render has committed. Read during a render, it's false only in the first one, so a mark
 * plays its entrance then, while a later change, or a mark that mounts later (a series turned back on), snaps instead.
 * A ref, not state: flipping it must not re-render every mark.
 */
export function useEntered(): boolean {
  const entered = useRef(false)
  useEffect(() => { entered.current = true }, [])
  return entered.current
}

/**
 * 0 to 1 over the entry, after `delay` seconds, for geometry Motion can't tween itself (an arc's sweep), and whether it
 * has ended. Once it has, the mark draws from its own props again, so later geometry (a neighbour turned off) shows.
 * When still, it has ended from the start.
 */
export function useEnterProgress(delay: number, still: boolean): [MotionValue<number>, boolean] {
  const progress = useMotionValue(still ? 1 : 0)
  const [done, setDone] = useState(still)
  useEffect(() => {
    if (still) { progress.set(1); return }
    const controls = animate(progress, 1, { ...ENTER, delay, onComplete: () => setDone(true) })
    return () => controls.stop()
  }, [delay, still, progress])
  return [progress, done || still]
}
