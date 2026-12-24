// The x values as positions and words: where each sits on a line or area chart, what the axis says under it and what a
// tooltip calls it. Dates are calendar days, shown in UTC so "2026-11-17" reads "Nov 17" in every time zone.
import { fmtDay, fmtMonth, fmtWeekday } from '@/lib/format'
import { display } from '../state/display'
import { type ChartModel, spansYears, xTime } from './model'

/** Roughly what a character of the axis text (text-xs, Geist) takes, for spacing labels before they're drawn. */
export const CHAR_W = 6.6
/** The longest a category label runs on an axis before it's cut (the tooltip and table give it whole). */
const AXIS_LABEL_CHARS = 18

/** `s` cut with "…" to what `px` of text-xs holds (one character at least). Words only: a number is never cut. */
export function fit(s: string, px: number): string {
  const chars = Math.max(1, Math.floor(px / CHAR_W))
  return s.length > chars ? `${s.slice(0, Math.max(1, chars - 1))}…` : s
}

export interface XWords {
  /** A position per x value: epoch ms on a date or month axis (so a missing day leaves its gap), else the index. */
  at: number[]
  /** Under the axis: "Nov 17" ("Nov 17, 2026" when the days fall in two years), "Nov", "Jan 2027", a category cut to fit. */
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
  if (kind === 'date') {
    // On every label: the axis drops the ones that don't fit, so a year said only at the turnover could be the one dropped.
    const withYear = spansYears(kind, values)
    return { at, axis: at.map(ms => fmtDay(ms, d, withYear)), title: at.map(ms => fmtWeekday(ms, d, withYear)) }
  }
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

/** Rows a label needs down a sideways axis, for text-xs. */
const ROW_PX = 14

/**
 * Which labels fit down an axis of rows `step` px apart: every k-th, from the first, so the kept ones stay evenly spaced
 * and never overlap.
 */
export function spacedRows(count: number, step: number): number[] {
  const k = Math.max(1, Math.ceil(ROW_PX / step))
  return Array.from({ length: Math.ceil(count / k) }, (_, j) => j * k)
}
