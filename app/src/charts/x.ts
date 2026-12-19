// The x values as positions and words: where each sits on a line or area chart, what the axis says under it and what a
// tooltip calls it. Dates are calendar days, shown in UTC so "2026-11-17" reads "Nov 17" in every time zone.
import { fmtDay, fmtMonth, fmtWeekday } from '@/lib/format'
import { display } from '../state/display'
import { type ChartModel, xTime } from './model'

/** Roughly what a character of the axis text (text-xs, Geist) takes, for spacing labels before they're drawn. */
export const CHAR_W = 6.6
/** The longest a category label runs on an axis before it's cut (the tooltip and table give it whole). */
const AXIS_LABEL_CHARS = 18

export interface XWords {
  /** A position per x value: epoch ms on a date or month axis (so a missing day leaves its gap), else the index. */
  at: number[]
  /** Under the axis: "Nov 17", "Nov", "Jan 2027", a category cut to fit. */
  axis: string[]
  /** A tooltip's title: "Mon, Nov 17", "Nov 2026", the whole category. */
  title: string[]
}

export function xWords(model: ChartModel): XWords {
  const { kind, values } = model.x
  if (kind === 'category') {
    return { at: values.map((_, i) => i), axis: values.map(v => (v.length > AXIS_LABEL_CHARS ? `${v.slice(0, AXIS_LABEL_CHARS - 1)}…` : v)), title: values }
  }
  const d = { timeZone: 'UTC', locale: display().locale }
  const at = values.map(v => xTime(kind, v))
  if (kind === 'date') return { at, axis: at.map(ms => fmtDay(ms, d)), title: at.map(ms => fmtWeekday(ms, d)) }
  // A month axis names the year where it starts and where it turns over.
  const year = (ms: number) => new Date(ms).getUTCFullYear()
  return {
    at,
    axis: at.map((ms, i) => fmtMonth(ms, d, i === 0 || year(ms) !== year(at[i - 1]))),
    title: at.map(ms => fmtMonth(ms, d, true)),
  }
}

/**
 * Which labels fit along an axis without touching: walks from the first and keeps a label when it starts clear of the
 * last kept one. `xs` are the labels' centres in pixels, in order.
 */
export function spacedLabels(xs: number[], labels: string[], gap = 12): number[] {
  const kept: number[] = []
  let right = -Infinity
  xs.forEach((x, i) => {
    const half = (labels[i].length * CHAR_W) / 2
    if (x - half >= right + gap) { kept.push(i); right = x + half }
  })
  return kept
}
