// The startup logo's motion as numbers, with no DOM: how the lights come on on the loading screen and where the logo
// is on its way to the sidebar (Handoff.tsx). The curves and timings are the approved ones, so a change here is a
// design change.

/** How long the logo takes to draw itself, and to reach the sidebar. */
export const DRAW_MS = 840
export const DOCK_MS = 420
/** The logo's size on the loading screen, in px. */
export const START_SIZE = 88

const clamp = (x: number) => Math.min(1, Math.max(0, x))
const smooth = (x: number) => x * x * (3 - 2 * x)

/** One moment of the drawing: the tile comes in, the house rises into it, the blinds open, the light catches. */
export interface DrawFrame {
  tile: { scale: number; opacity: number }
  /** How far below its place the house still is, in the mark's 100-unit artboard. At 88 it is wholly under the tile. */
  house: { drop: number }
  /** How far the blinds are open, from the sill up: 0 to 1. */
  windows: number
  /** How much of the reflections shows: 0 to 1. */
  glint: number
}

/** The drawing `t` ms in. From DRAW_MS on it is the finished mark. */
export function drawFrame(t: number): DrawFrame {
  const part = (a: number, b: number) => clamp((t - a) / (b - a))
  const ease = (a: number, b: number) => smooth(part(a, b))
  const out = (a: number, b: number) => 1 - (1 - part(a, b)) ** 3
  return {
    tile: { scale: .8 + .2 * out(0, 320), opacity: out(0, 180) },
    house: { drop: 88 * (1 - out(120, 480)) },
    windows: ease(500, 700),
    glint: ease(700, DRAW_MS),
  }
}

export type Box = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>

/** The middle and size of the logo `elapsed` ms into its way from the window's middle to `target`. */
export function dock(elapsed: number, view: { width: number; height: number }, target: Box): { x: number; y: number; size: number } {
  const p = smooth(clamp(elapsed / DOCK_MS))
  const between = (from: number, to: number) => from * (1 - p) + to * p
  return {
    x: between(view.width / 2, target.left + target.width / 2),
    y: between(view.height / 2, target.top + target.height / 2),
    size: between(START_SIZE, target.width),
  }
}
