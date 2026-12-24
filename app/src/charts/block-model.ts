// A chart block (shared/chart-block.ts, already read and checked) as what the drawings and the table take. Pie and
// funnel draw one series per slice or stage, so each row becomes a series of one value; the others draw one series per
// column. Colours come from the block's palette and named colours, and a slice called "Other" is always the grey a
// remainder takes. The words live here, in the charts' own chunk, so the answer's first load never carries them.
import { CHART_PIE_OTHER_LABEL, type ChartBlock, type ChartUnit, type ChartXKind } from '../../shared/chart-block'
import { fmtCount, fmtMonth, fmtMoney, fmtWeekday, moneyOf } from '@/lib/format'
import { display } from '../state/display'
import { type ChartModel, type ChartSeries, xTime } from './model'
import { CHART_OTHER_COLOR, seriesColors } from './palette'

/**
 * A value as the axis, tooltip, labels and table show it: money in its currency ("$1,190", "$12.50"), a share ("12.5%")
 * or a number ("1,314"). A unit word ("orders") isn't repeated on every value: the title says it.
 */
export function valueFormat(unit: ChartUnit | undefined): (n: number) => string {
  const d = display()
  if (unit?.kind === 'currency') return n => fmtMoney(moneyOf(n, unit.code), d)
  if (unit?.kind === 'percent') return n => `${fmtCount(n, d)}%`
  return n => fmtCount(n, d)
}

/**
 * `part` as a share of `whole`: "48%", with one decimal under 10% ("0.4%") and "<0.1%" for a share too small for that, so
 * something never reads as nothing. Null when there's no share to give: either has no value, or `whole` is nothing.
 */
export function shareText(part: number | null, whole: number | null): string | null {
  if (part === null || whole === null || whole <= 0) return null
  const share = (part / whole) * 100
  const shown = share < 10 ? Math.round(share * 10) / 10 : Math.round(share)
  const d = display()
  return shown === 0 && part > 0 ? `<${fmtCount(0.1, d)}%` : `${fmtCount(shown, d)}%`
}

/** An x value as the tooltip names it: "Mon, Nov 17" (its year too when `withYear`), "Nov 2026", or the category as written. */
export function xText(kind: ChartXKind, x: string, withYear = false): string {
  if (kind === 'category') return x
  const d = { timeZone: 'UTC', locale: display().locale }
  const ms = xTime(kind, x)
  return kind === 'date' ? fmtWeekday(ms, d, withYear) : fmtMonth(ms, d, true)
}

export function modelOfBlock(block: ChartBlock): ChartModel {
  const format = valueFormat(block.unit)
  if (block.type === 'pie' || block.type === 'funnel') {
    const isOther = (name: string) => block.type === 'pie' && name === CHART_PIE_OTHER_LABEL
    // The palette's slots go to the named slices in order, so "Other" never takes a colour a real slice could have.
    const colors = seriesColors(block.palette, block.rows.map(r => r.x).filter(name => !isOther(name)))
    return {
      type: block.type,
      x: { kind: 'category', values: [block.columns[0]!] },
      series: block.rows.map(r => ({ name: r.x, values: [r.values[0] ?? null], color: isOther(r.x) ? CHART_OTHER_COLOR : colors[r.x]! })),
      format,
    }
  }
  const colors = seriesColors(block.palette, block.columns, block.colors)
  const lines = new Set(block.lineSeries)
  const series: ChartSeries[] = block.columns.map((name, c) => ({
    name,
    values: block.rows.map(r => r.values[c] ?? null),
    color: colors[name]!,
    ...(lines.has(name) ? { as: 'line' as const } : {}),
  }))
  return {
    type: block.type,
    x: { kind: block.xKind, values: block.rows.map(r => r.x) },
    series,
    ...(block.stacked ? { stacked: true } : {}),
    ...(block.horizontal ? { horizontal: true } : {}),
    format,
  }
}
