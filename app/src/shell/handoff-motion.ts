// The startup logo's motion as numbers, with no DOM: how it draws itself on the loading screen and where it
// is on its way to the sidebar (Handoff.tsx). The reference is brand/relay/handoff/handoff.js: the curves and
// timings are the approved ones, so a change here is a design change.

/** How long the logo takes to draw itself, and to reach the sidebar. */
export const DRAW_MS = 840
export const DOCK_MS = 420
/** The logo's size on the loading screen, in px. */
export const START_SIZE = 88
/** The artwork's middle is 1.5 units left of its 32-unit artboard's, so the logo sits this much right to look centred. */
export const OPTICAL_SHIFT = START_SIZE * 1.5 / 32

const clamp = (x: number) => Math.min(1, Math.max(0, x))
const smooth = (x: number) => x * x * (3 - 2 * x)

/** Where the moving dot is at `t`: up the arm, then over in an arc to the head's place. */
function dotAt(t: number): { x: number; y: number } {
  const back = clamp((t - 485) / 250)
  if (back > 0) return { x: 25.5 - 19.5 * smooth(back) + 1.2 * Math.sin(Math.PI * 2 * back), y: 6 - 9 * Math.sin(Math.PI * back) }
  const up = smooth(clamp((t - 90) / 395))
  return { x: 6.5 + 19 * up * up, y: 27 - 21 * up - 4.3 * Math.sin(Math.PI * up) }
}

/** One moment of the drawing, in artboard units. */
export interface DrawFrame {
  dot: { x: number; y: number; r: number }
  /** How much of the dot is still the brand color. */
  signal: number
  /** The arm shows below the line y = x + cut. */
  cut: number
  foot: { drop: number; opacity: number }
  trail: { x: number; y: number; r: number; opacity: number }[]
  ring: { r: number; opacity: number }
}

/** The drawing `t` ms in. From DRAW_MS on it is the finished mark. */
export function drawFrame(t: number): DrawFrame {
  const part = (a: number, b: number) => clamp((t - a) / (b - a))
  const ease = (a: number, b: number) => smooth(part(a, b))
  const out = (a: number, b: number) => 1 - (1 - part(a, b)) ** 3
  const { x, y } = dotAt(t)
  const r = 3.25 * out(0, 125) + .75 * ease(585, 730)
  const foot = out(320, 615)
  return {
    dot: { x, y, r },
    signal: 1 - ease(710, 840),
    cut: t >= 485 ? -26 : y - x + 2 + 10 * (1 - ease(88, 190)) - 10 * ease(405, 485),
    foot: { drop: 9 * (1 - foot), opacity: foot },
    trail: [6, 5, 4, 3, 2, 1].map(n => ({ ...dotAt(t - 11 * n), r: r * (1 - n / 7), opacity: .23 * ease(110, 260) * (1 - ease(600, 735)) })),
    ring: { r: 3 + 9 * out(710, 840), opacity: .45 * ease(700, 727) * (1 - ease(727, 840)) },
  }
}

export type Box = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>

/** The middle and size of the logo `elapsed` ms into its way from the window's middle to `target`. */
export function dock(elapsed: number, view: { width: number; height: number }, target: Box): { x: number; y: number; size: number } {
  const p = smooth(clamp(elapsed / DOCK_MS))
  const between = (from: number, to: number) => from * (1 - p) + to * p
  return {
    x: between(view.width / 2 + OPTICAL_SHIFT, target.left + target.width / 2),
    y: between(view.height / 2, target.top + target.height / 2),
    size: between(START_SIZE, target.width),
  }
}
