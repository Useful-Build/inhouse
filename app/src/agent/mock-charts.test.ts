// The demo's one-of-each chart answer against the real chart block reader: the E2E specs rely on every block but the
// last drawing, in the order below, and the last one failing with the reader's reason (its failed card).
import { describe, expect, it } from 'vitest'
import { CHART_TYPES_ANSWER, CHART_TYPES_NOTE } from './mock-script'
import { readChartBlock } from '../../shared/chart-block'

const blocks = (text: string) => [...text.matchAll(/```(\w+)\n([\s\S]*?)\n```/g)].map(m => readChartBlock(m[2]!, m[1]!))

describe("the demo's chart answer", () => {
  it('draws a line in its note, then area, stacked bars with a line, sideways bars, a donut and a funnel, then fails once', () => {
    const [line, ...rest] = [...blocks(CHART_TYPES_NOTE), ...blocks(CHART_TYPES_ANSWER)]
    const shape = (b: ReturnType<typeof readChartBlock>) => ('error' in b ? b.detail : `${b.type}${b.stacked ? ' stacked' : ''}${b.horizontal ? ' horizontal' : ''}${b.lineSeries.length ? ' with a line' : ''}`)
    expect([line!, ...rest].map(shape)).toEqual([
      'line', 'area', 'bar stacked with a line', 'bar horizontal', 'pie', 'funnel', 'Row 2, refunds: "n/a" isn\'t a number.',
    ])
  })
})
