// A helper, in its row and in the steps row: the logo's house on its own (never in the logo's tile), its pose saying how it's
// going. Four states, all a helper can have: thinking (before its first step), working, done (the light is on) and stopped
// (grey). All the motion is in src/index.css ("A helper's house"), so nothing here runs a timer. Loaded with the helper
// rows, outside Today's first load.
import { MARK } from '../../shell/mark-shapes'
import type { HelperPose } from './helpers'
import { useChanges } from './WorkDots'

/** The two windows, which are its eyes: each on its own, as a blink closes each about its own middle. */
const EYES = MARK.windows.split(/(?<=Z)/)

/**
 * A change of state eases into the new pose, and the finish plays once; one already ended when it was drawn (a list opened
 * later, a turn from history) only holds. `still`: never moves (the steps row). `id`: its helper, for the row it leaves (line-up.ts).
 */
export function HelperFace({ state, id, still = false }: { state: HelperPose; id?: string; still?: boolean }) {
  const moved = useChanges(state).n > 0
  const held = still || (!moved && (state === 'done' || state === 'stopped'))
  return (
    <svg viewBox="0 -1 64 64" aria-hidden="true" data-face={id ?? ''} data-state={state} data-still={held || undefined} className="helper-face size-5 flex-none">
      <g className="hf-house">
        <path className="hf-wall" d={MARK.house} />
        <path className="hf-lit" d={MARK.house} />
        <path className="hf-line" d={MARK.house} />
        <g className="hf-gaze">{EYES.map(d => <path key={d} className="hf-eye" d={d} />)}</g>
      </g>
    </svg>
  )
}
