// A chart block (shared/chart-block.ts, already read and checked) as what the drawings take. Pie and funnel draw one
// series per slice or stage, so each row becomes a series of one value; the others draw one series per column. Colours
// come from the block's palette and named colours, and a slice called "Other" is always the grey a remainder takes.
import { CHART_PIE_OTHER_LABEL, type ChartBlock } from '../../shared/chart-block'
import type { ChartModel, ChartSeries } from './model'
import { CHART_OTHER_COLOR, seriesColors } from './palette'

export function modelOfBlock(block: ChartBlock, format: (n: number) => string): ChartModel {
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
