// The working line's dots: the same three muted grey dots in every state of a turn, each state with its own move. All the
// motion is in src/index.css ("The working line"), keyed on `data-mark`, so nothing here runs a timer. Loaded with Today.
import { useState, type ReactNode } from 'react'
import type { StepMove } from './step-data'

/** The dots' states: the status line's own, a step's move (step-data.ts `moveOf`), and how the turn ended. */
export type DotsState = 'starting' | 'thinking' | StepMove | 'waiting' | 'held' | 'done' | 'stopped'

/** How many times `value` changed since this mounted, and what it was before the newest change (null until the first). */
export function useChanges<T>(value: T): { n: number; was: T | null } {
  const [seen, setSeen] = useState<{ value: T; n: number; was: T | null }>({ value, n: 0, was: null })
  if (seen.value === value) return seen
  const next = { value, n: seen.n + 1, was: seen.value }
  setSeen(next)
  return next
}

const dots = (xs: readonly number[], r: number) => xs.map((x, i) => <circle key={i} cx={x} cy="12" r={r} />)
const row = dots([5, 12, 19], 2)

/** What a state draws when it isn't just the row. */
const DRAWN: Partial<Record<DotsState, ReactNode>> = {
  // `goo` melts the dots where they meet (GooDefs). It sits outside the turning group, so the filter's box stays upright.
  thinking: <g className="goo"><g>{dots([12, 12, 12], 2.4)}</g></g>,
  reading: <>{row}<rect x="3" y="17.2" width="4" height="1.3" rx=".65" /></>,
  searching: <>{dots([9, 15], 1.8)}<circle cx="12" cy="4.6" r="2" /></>,
  writing: <line x1="4.5" y1="12" x2="19.5" y2="12" pathLength="100" />,
  done: <>{row}<path d="M6.6 12.6L10.4 16.2L17.6 8.4" pathLength="100" /></>,
}

/**
 * A change of `state` plays the seam: the row folds into its middle dot and splits into the next move. The first state has
 * none. `still`: the state's last frame, for a turn that ended before this was drawn. `beat`: a count whose change plays the
 * seam too, though the state stays (a helper reported back).
 */
export function WorkDots({ state, still = false, beat = 0 }: { state: DotsState; still?: boolean; beat?: number }) {
  const { n } = useChanges(`${state} ${beat}`)
  return (
    // Keyed by the change, so the seam and the next move start together from their first frame.
    <svg key={n} viewBox="0 0 24 24" aria-hidden="true" data-mark={state} data-seam={n > 0 || undefined} data-still={still || undefined}
      className="work-dots size-6 flex-none text-foreground-3">
      <g className="work-dots-row">{row}</g>
      <g className="work-dots-move">{DRAWN[state] ?? row}</g>
    </svg>
  )
}
