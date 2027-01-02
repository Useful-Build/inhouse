// The helpers' houses leave their rows and line up in the steps row. The rows go and the steps row comes in one commit, so
// the rows leave where each house stood as they go, and the steps row moves its houses from there.
import { prefersReducedMotion } from './reveal'

const MS = 560
const STAGGER_MS = 45
const EASING = 'cubic-bezier(.3, 1.25, .45, 1)'

const housesIn = (el: Element) => [...el.querySelectorAll<SVGElement>('svg[data-face]')]
let left: ReadonlyMap<string, DOMRect> = new Map()

/** The rows are going: where each house stands. Forgotten after this commit, so a row that comes later starts from nowhere old. */
export function leaveRows(rows: Element): void {
  left = new Map(housesIn(rows).map(h => [h.dataset.face!, h.getBoundingClientRect()]))
  queueMicrotask(() => { left = new Map() })
}

/** The steps row is in: each of its houses that just left a row moves here from it. */
export function lineUp(stack: Element): void {
  if (left.size === 0 || prefersReducedMotion()) return
  housesIn(stack).forEach((h, i) => {
    const from = left.get(h.dataset.face!)
    if (from === undefined) return
    const to = h.getBoundingClientRect()
    h.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: 'none' }], { duration: MS, delay: i * STAGGER_MS, easing: EASING, fill: 'backwards' })
  })
}
