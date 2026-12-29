// A helper's character in its row and in the steps row: one round head, coloured by its job (crew.ts `crewOf`), its
// pose saying how it's going. Four states, all a helper can have: thinking (before its first step), working, done and
// stopped. All the motion is in src/index.css ("The helper crew"), so nothing here runs a timer. Loaded with the helper
// rows, outside Today's first load. Drawn in its own units (768 wide), with room around it for the hop and the bubble.
import type { CrewKind } from './crew'
import { useChanges } from './WorkDots'

export type FaceState = 'thinking' | 'working' | 'done' | 'stopped'

const GLASSES = 'M225.024 363.52c18.432-1.536 26.88-13.056 49.92-23.04 27.648-10.752 56.064-13.056 81.408-13.056 58.368-.768 92.16 9.216 112.128 31.488 9.216 10.752 10.752 19.2 17.664 21.504 7.68 2.304 14.592-.768 26.112-.768s18.432 3.072 26.112.768c6.912-2.304 8.448-10.752 17.664-21.504 19.968-22.272 53.76-32.256 112.128-31.488 25.344 0 53.76 2.304 81.408 13.056 23.04 9.984 31.488 21.504 49.92 23.04 6.144 1.536 6.144 6.912 6.144 16.128 0 10.752-1.536 12.288-9.984 15.36-11.52 4.608-11.52 13.824-13.824 29.952-3.84 41.472-11.52 72.96-31.488 91.392-16.896 16.128-46.08 23.04-81.408 23.04-46.848 0-80.64-9.984-99.072-30.72-19.2-19.968-25.344-49.92-29.952-79.104-2.304-16.128-6.912-25.344-27.648-25.344s-25.344 9.216-27.648 25.344c-4.608 29.184-10.752 59.136-29.952 79.104-18.432 20.736-52.224 30.72-99.072 30.72-35.328 0-64.512-6.912-81.408-23.04-19.968-18.432-27.648-49.92-31.488-91.392-2.304-16.128-2.304-25.344-13.824-29.952-8.448-3.072-9.984-4.608-9.984-15.36 0-9.216 0-14.592 6.144-16.128m131.328-14.592c-42.24 0-69.888 6.144-84.48 23.808-16.896 19.968-13.824 49.152-9.216 79.104 3.84 27.648 11.52 46.848 28.416 57.6 15.36 9.984 36.864 13.824 64.512 13.824 40.704 0 67.584-8.448 84.48-26.88 14.592-16.128 22.272-41.472 26.112-68.352 3.072-24.576-.768-43.776-12.288-56.832-16.896-17.664-48.384-22.272-97.536-22.272m311.808 0c-49.152 0-80.64 4.608-97.536 22.272-11.52 13.056-15.36 32.256-12.288 56.832 3.84 26.88 11.52 52.224 26.112 68.352 16.896 18.432 43.776 26.88 84.48 26.88 27.648 0 49.152-3.84 64.512-13.824 16.896-10.752 24.576-29.952 28.416-57.6 4.608-29.952 7.68-59.136-9.216-79.104-14.592-17.664-42.24-23.808-84.48-23.808'
const STARS = [[206, 128, 46], [850, 196, 36], [900, 420, 28]] as const
/** A four-point sparkle of radius `r` around (x, y). */
const star = (x: number, y: number, r: number) => {
  const k = r * .18
  return `M${x} ${y - r}Q${x + k} ${y - k} ${x + r} ${y}Q${x + k} ${y + k} ${x} ${y + r}Q${x - k} ${y + k} ${x - r} ${y}Q${x - k} ${y - k} ${x} ${y - r}Z`
}

/** One eye with its highlight, `dx` right of the left one. */
const Eye = ({ dx }: { dx: number }) => (
  <g className="hf-eye">
    <ellipse cx={371 + dx} cy="441" rx="50.7" ry="70.7" fill="var(--app-crew-ink)" />
    <path d={`M${365.6 + dx} 404.2c-10 2.3-17.7 10.8-21.5 23.8`} fill="none" stroke="var(--app-crew-shine)" strokeWidth="15.4" strokeLinecap="round" />
  </g>
)

/**
 * `size`: its width in px. A change of state eases into the new pose; done and stopped play once and hold, and one already
 * ended when it was drawn (a list opened later, a turn from history) only holds. `still`: never moves (the steps row).
 */
export function HelperFace({ kind, state, size, still = false }: { kind: CrewKind | undefined; state: FaceState; size: number; still?: boolean }) {
  const moved = useChanges(state).n > 0
  const held = still || (!moved && (state === 'done' || state === 'stopped'))
  return (
    <svg viewBox="62 -96 900 900" width={size} height={size} aria-hidden="true" data-face={kind ?? 'waiting'} data-state={state} data-moved={moved || undefined} data-still={held || undefined}
      className="helper-face flex-none">
      <ellipse className="hf-shadow" cx="512" cy="790" rx="250" ry="22" fill="var(--app-crew-shadow)" />
      <g className="hf-body">
        <circle cx="512" cy="420" r="352" fill={kind === undefined ? 'var(--muted)' : `var(--app-crew-${kind})`} stroke="var(--app-crew-edge)" strokeWidth="8" />
        <path d={GLASSES} fill="var(--app-crew-ink)" fillRule="evenodd" />
        <g className="hf-smile">
          <path d="M436 596Q512 626 588 596C586 646 552 672 512 672C472 672 438 646 436 596Z" fill="var(--app-crew-ink)" stroke="var(--app-crew-ink)" strokeWidth="22" strokeLinejoin="round" />
          <path d="M474 656C490 636 534 636 550 656C540 668 527 672 512 672C497 672 484 668 474 656Z" fill="var(--app-crew-tongue)" />
        </g>
        {state === 'stopped' && <path className="hf-wobble" d="M454 630Q483 610 512 626Q541 642 570 622" fill="none" stroke="var(--app-crew-ink)" strokeWidth="22" strokeLinecap="round" />}
        {state === 'done'
          ? <path d="M322 466Q371 400 420 466M605 466Q654 400 703 466" fill="none" stroke="var(--app-crew-ink)" strokeWidth="30" strokeLinecap="round" />
          : <g className="hf-eyes"><Eye dx={0} /><Eye dx={282.6} /></g>}
        {state === 'done' && STARS.map(([x, y, r]) => <path key={x} className="hf-star" style={{ transformOrigin: `${x}px ${y}px` }} d={star(x, y, r)} fill="var(--app-crew-spark)" />)}
        {state === 'stopped' && <path className="hf-sweat" d="M770 214C770 214 742 252 742 272A28 28 0 0 0 798 272C798 252 770 214 770 214Z" fill="var(--app-crew-sweat)" stroke="var(--app-crew-ink)" strokeOpacity=".35" strokeWidth="6" />}
      </g>
      {state === 'thinking' && (
        <g className="hf-bubble">
          <g fill="var(--app-crew-bubble)" stroke="var(--app-crew-bubble-edge)" strokeWidth="6">
            <circle cx="738" cy="124" r="15" />
            <circle cx="768" cy="82" r="25" />
            <rect x="738" y="-88" width="216" height="136" rx="68" />
          </g>
          {[794, 846, 898].map(x => <circle key={x} className="hf-dot" cx={x} cy="-20" r="19" fill="var(--foreground-3)" />)}
        </g>
      )}
    </svg>
  )
}
