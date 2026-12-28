// The charts' pure geometry: the plot's frame, value bands, and the paths of bars, donut slices and funnel stages. No
// React here, so the drawing files hold components only and these are tested on their own. The shapes are adapted from
// bklit-ui (MIT, see LICENSE-bklit-ui): arc-path.ts, funnel-chart.tsx's segment path, bar.tsx's round cap.
import { arc, type SeriesPoint, stack, stackOffsetDiverging } from 'd3-shape'
import type { ChartSeries } from './model'
import { CHAR_W } from './x'

/** Direct labels (line ends, bar values) up to this many series; past it the legend and tooltip carry the names. */
export const MAX_DIRECT_LABELS = 4

/** Room above the plot for a direct label over the tallest mark and the focus ring outside the svg's edge. */
export const PAD = { top: 22, right: 12, bottom: 26 }
/** Room for the widest value label left of the grid. */
export const leftFor = (labels: string[]): number => Math.ceil(Math.max(2, ...labels.map(l => l.length)) * CHAR_W) + 10

export interface Frame {
  width: number
  height: number
  left: number
  right: number
  innerW: number
  innerH: number
}
export function frameOf(width: number, height: number, left: number, right = PAD.right): Frame {
  return { width, height, left, right, innerW: Math.max(1, width - left - right), innerH: Math.max(1, height - PAD.top - PAD.bottom) }
}

/** "Web, App and 7-day average": names as UI copy lists them (no Oxford comma). */
export function listOf(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** A pixel box in the plot's coordinates: left/top to right/bottom. */
export interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}

/** Whether the closed segment (x1, y1) to (x2, y2) touches `r` (Liang-Barsky clipping). */
export function segmentIntersectsRect(x1: number, y1: number, x2: number, y2: number, r: Rect): boolean {
  const dx = x2 - x1
  const dy = y2 - y1
  let t0 = 0
  let t1 = 1
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0
    const t = q / p
    if (p < 0) {
      if (t > t1) return false
      if (t > t0) t0 = t
    } else {
      if (t < t0) return false
      if (t < t1) t1 = t
    }
    return true
  }
  return clip(-dx, x1 - r.left) && clip(dx, r.right - x1) && clip(-dy, y1 - r.top) && clip(dy, r.bottom - y1) && t0 <= t1
}

/** One legend entry's name and optional line swatch. */
export interface LegendItem { name: string; line?: boolean }

const LEGEND_GAP = 4
/** A legend button's chrome: a 10px swatch (12px for a line), the 6px gap beside it and 12px of padding. */
const legendItemWidth = (e: LegendItem): number => 28 + (e.line ? 2 : 0) + Math.ceil(e.name.length * CHAR_W)
const legendMoreWidth = (count: number): number => 12 + Math.ceil(`+${count} more`.length * CHAR_W)

/**
 * How many legend entries fit on one row of `width` px: all of them when they fit, else as many as leave room for the
 * "+N more" button naming the rest. Text width is estimated with CHAR_W, as the rest of the chart's text layout.
 */
export function legendFit(entries: readonly LegendItem[], width: number): number {
  const total = entries.reduce((sum, e, i) => sum + legendItemWidth(e) + (i > 0 ? LEGEND_GAP : 0), 0)
  if (total <= width) return entries.length
  let used = 0
  for (let count = 0; count < entries.length; count++) {
    const next = used + (count > 0 ? LEGEND_GAP : 0) + legendItemWidth(entries[count]!)
    const hidden = entries.length - (count + 1)
    if (next + (hidden > 0 ? LEGEND_GAP + legendMoreWidth(hidden) : 0) > width) return count
    used = next
  }
  return entries.length
}

/** One series as drawn: its value band at each x, from its base to its data end (`[0, v]` unstacked), or null in a gap. */
export type Bands = ([number, number] | null)[]

/** Each shown series' bands: stacked on the ones before it (a null stacks as nothing and stays a gap), or from 0. */
export function bandsOf(shown: ChartSeries[], n: number, stacked: boolean): Bands[] {
  if (!stacked) return shown.map(s => s.values.map(v => (v === null ? null : [0, v])))
  const layers = stack<number, number>().keys(shown.map((_, k) => k)).value((i, k) => shown[k].values[i] ?? 0).offset(stackOffsetDiverging)(Array.from({ length: n }, (_, i) => i))
  return layers.map((layer, k) => layer.map((p: SeriesPoint<number>, i) => {
    const v = shown[k].values[i]
    // d3 gives a negative part as [low, high]; its base is the end nearer 0.
    return v === null ? null : v < 0 ? [p[1], p[0]] : [p[0], p[1]]
  }))
}

/** Whether every value shown is a whole number (a count), so the value axis keeps whole ticks. */
export const allIntegers = (shown: ChartSeries[]): boolean => shown.every(s => s.values.every(v => v === null || Number.isInteger(v)))

/** The extent of every band end, or 0 to 0 when every value is a gap. */
export function extentOf(bands: Bands[], zero: boolean): [number, number] {
  let lo = Infinity, hi = -Infinity
  for (const b of bands) for (const p of b) if (p) for (const v of zero ? p : [p[1]]) { lo = Math.min(lo, v); hi = Math.max(hi, v) }
  return lo > hi ? [0, 0] : [lo, hi]
}

/**
 * A bar from `base` to `end` along the value axis, `at` to `at + w` across it, its corners at the `end` rounded by `r`.
 * Always the same commands, so Motion can tween one bar's path into another's (a zero bar into a grown one).
 */
export function barPath(base: number, end: number, at: number, w: number, r: number, horizontal: boolean): string {
  r = Math.max(0, Math.min(r, w / 2, Math.abs(end - base)))
  const s = end < base ? 1 : -1
  const p = (along: number, across: number) => (horizontal ? `${along},${across}` : `${across},${along}`)
  return `M${p(base, at)}L${p(end + s * r, at)}Q${p(end, at)} ${p(end, at + r)}L${p(end, at + w - r)}Q${p(end, at + w)} ${p(end + s * r, at + w)}L${p(base, at + w)}Z`
}

/** bklit's segment: from `h0` tall at the left to `h1` at the right, both centred on `my`, the edges eased between. */
export function segmentPath(x0: number, w: number, my: number, h0: number, h1: number): string {
  const c = w * 0.55
  return `M${x0},${my - h0}C${x0 + c},${my - h0} ${x0 + w - c},${my - h1} ${x0 + w},${my - h1}L${x0 + w},${my + h1}C${x0 + w - c},${my + h1} ${x0 + c},${my + h0} ${x0},${my + h0}Z`
}

interface ArcDatum { innerRadius: number; outerRadius: number; startAngle: number; endAngle: number; cornerRadius: number; padAngle: number }
// One generator whose accessors read the datum, so a frame of the sweep makes one small object, not a generator.
export const generator = arc<ArcDatum>()
  .innerRadius(d => d.innerRadius).outerRadius(d => d.outerRadius)
  .startAngle(d => d.startAngle).endAngle(d => d.endAngle)
  .cornerRadius(d => d.cornerRadius).padAngle(d => d.padAngle)

/** An annular sector's path (radians, 0 at 12 o'clock, clockwise); "" when it has no area. */
export const arcPath = (innerRadius: number, outerRadius: number, startAngle: number, endAngle: number, cornerRadius = 0, padAngle = 0): string =>
  generator({ innerRadius, outerRadius, startAngle, endAngle, cornerRadius, padAngle }) ?? ''
