// The logo's house on a mode's card, its pose saying how the mode works: leaning into a run with its eyes narrowed (Fast), at
// ease (Smart), eyes wide (Expert). Grey while the mode is off. The poses are in src/index.css ("A mode's house").
import { MARK } from '../../shell/mark-shapes'

/** The two windows, which are its eyes: each on its own, as a blink closes each about its own middle. */
const EYES = MARK.windows.split(/(?<=Z)/)

/** `mode`: the mode's id. One the styles don't know stands as the logo does. */
export function ModeFace({ mode, off }: { mode: string; off: boolean }) {
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true" data-mode-face={mode} data-off={off || undefined} className="mode-face size-9.5 flex-none">
      <rect className="mf-tile" width="100" height="100" rx={MARK.tileRadius} />
      <g className="mf-house">
        <g transform={MARK.place}>
          <path className="mf-wall" d={MARK.house} />
          <g className="mf-gaze">{EYES.map(d => <path key={d} className="mf-eye" d={d} />)}</g>
        </g>
      </g>
    </svg>
  )
}
