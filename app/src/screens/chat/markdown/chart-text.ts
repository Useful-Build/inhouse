// The chart card's words that need no React: what a still-open block's header lines have said, and an x value as the
// chart's tooltip names it (the table's first column).
import { CHART_MAX_TEXT_LENGTH } from '../../../../shared/chart-block'
import type { ChartXKind } from '../../../../shared/chart-block'
import { fmtMonth, fmtWeekday } from '@/lib/format'
import { display } from '../../../state/display'

/**
 * The header lines a still-open block has finished so far: its title, subtitle and source show while it streams. Only
 * whole lines (the last may still be coming), and only up to the first line that isn't `key: value` (the CSV).
 */
export function peekChartText(source: string): { title?: string; subtitle?: string; source?: string } {
  const out: { title?: string; subtitle?: string; source?: string } = {}
  let i = 0
  for (let end = source.indexOf('\n'); end >= 0; i = end + 1, end = source.indexOf('\n', i)) {
    const line = source.slice(i, end).trim()
    if (line === '') continue
    const colon = line.indexOf(':')
    const key = colon < 0 ? '' : line.slice(0, colon).trimEnd().toLowerCase()
    if (!/^[a-z][a-z0-9_-]*$/.test(key)) break
    const value = line.slice(colon + 1).trim().slice(0, CHART_MAX_TEXT_LENGTH)
    if (key === 'title' || key === 'subtitle' || key === 'source') out[key] = value
  }
  return out
}

/** An x value as the chart's tooltip names it: "Mon, Nov 17", "Nov 2026", or the category as written. */
export function chartXText(kind: ChartXKind, x: string): string {
  if (kind === 'category') return x
  const [year, month, day] = x.split('-').map(Number)
  const ms = Date.UTC(year!, month! - 1, day ?? 1)
  const d = { timeZone: 'UTC', locale: display().locale }
  return kind === 'date' ? fmtWeekday(ms, d) : fmtMonth(ms, d, true)
}
