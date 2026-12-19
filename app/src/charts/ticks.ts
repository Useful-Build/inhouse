// The value axis: a domain that ends on round ticks and the ticks on it. Adapted from bklit-ui's y-axis-ticks.ts (MIT,
// see LICENSE-bklit-ui), which hands d3 a tick-count hint; here the hint is tried until the axis has 3 to 7 ticks, so a
// short chart never gets a crowded axis and a tall one never a bare one. d3's steps are 1, 2 or 5 times a power of ten,
// so a tick is never 187.5.
import { scaleLinear } from 'd3-scale'

export const MIN_TICKS = 3
export const MAX_TICKS = 7
// Five first (bklit's default), then the counts around it.
const HINTS = [5, 4, 6, 3, 7, 2]

export interface ValueAxis {
  domain: [number, number]
  ticks: number[]
}

/**
 * Round ticks covering `lo` to `hi` (finite, `lo <= hi`), from the first tick to the last. `zero` keeps 0 in the domain:
 * bars and areas grow from it, so an axis that starts anywhere else would misstate them. `integer` (every value is a
 * whole number, like a count of orders) keeps every tick whole: "2.5 orders" was never in the data.
 */
export function valueAxis(lo: number, hi: number, zero: boolean, integer = false): ValueAxis {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) throw new Error(`valueAxis: no axis from ${lo} to ${hi}.`)
  if (zero) { lo = Math.min(0, lo); hi = Math.max(0, hi) }
  // One value has no range to divide: give it one around itself (or up from 0), so it sits on a tick inside the axis.
  if (lo === hi) {
    if (lo === 0) hi = 1
    else if (zero) { if (lo > 0) lo = 0; else hi = 0 }
    else { const pad = Math.abs(lo) / 2; lo -= pad; hi += pad }
  }
  // Whole steps need a range of at least two to make three ticks; grow it away from 0 when 0 is an end.
  if (integer && hi - lo < MIN_TICKS - 1) {
    if (hi <= 0 && lo < 0) lo = hi - (MIN_TICKS - 1)
    else hi = lo + MIN_TICKS - 1
  }
  for (const hint of HINTS) {
    const scale = scaleLinear().domain([lo, hi]).nice(hint)
    const ticks = scale.ticks(hint)
    const [d0, d1] = scale.domain() as [number, number]
    if (integer && ticks.length > 1 && ticks[1] - ticks[0] < 1) continue
    if (ticks.length >= MIN_TICKS && ticks.length <= MAX_TICKS && ticks[0] === d0 && ticks[ticks.length - 1] === d1) return { domain: [ticks[0], ticks[ticks.length - 1]], ticks } // the ticks, not the domain: d3 can end a domain on -0
  }
  throw new Error(`valueAxis: no round axis with ${MIN_TICKS} to ${MAX_TICKS} ticks from ${lo} to ${hi}.`)
}
