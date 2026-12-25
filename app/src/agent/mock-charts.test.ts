// The demo's chart answers against the real chart block reader. The one-of-each answer: the E2E specs rely on every block
// but the last drawing, in the order below, and the last one failing with the reader's reason (its failed card). The
// plain chart answer: any chart ask in the demo shows the chart card, never a Mermaid chart.
import { describe, expect, it } from 'vitest'
import { CHART_ANSWER, CHART_TYPES_ANSWER, CHART_TYPES_NOTE, LONG_LEGEND_ANSWER } from './mock-script'
import { readChartBlock } from '../../shared/chart-block'

const blocks = (text: string) => [...text.matchAll(/```(\w+)\n([\s\S]*?)\n```/g)].map(m => readChartBlock(m[2]!, m[1]!))

const shape = (b: ReturnType<typeof readChartBlock>) => ('error' in b ? b.detail : `${b.type}${b.stacked ? ' stacked' : ''}${b.horizontal ? ' horizontal' : ''}${b.lineSeries.length ? ' with a line' : ''}`)

describe("the demo's chart answer", () => {
  it('answers a chart ask with chart blocks that read cleanly, bars with a line then a donut, each with a source', () => {
    expect(CHART_ANSWER).not.toMatch(/```mermaid/)
    const read = blocks(CHART_ANSWER)
    expect(read.map(shape)).toEqual(['bar with a line', 'pie'])
    for (const b of read) expect('error' in b ? b : b.source).toBeTypeOf('string')
  })

  it('draws a line in its note, then area, stacked bars with a line, sideways bars, a donut and a funnel, then fails once', () => {
    const [line, ...rest] = [...blocks(CHART_TYPES_NOTE), ...blocks(CHART_TYPES_ANSWER)]
    expect([line!, ...rest].map(shape)).toEqual([
      'line', 'area', 'bar stacked with a line', 'bar horizontal', 'pie', 'funnel', 'Row 2, refunds: "n/a" isn\'t a number.',
    ])
  })

  it('draws a long-legend answer with eight long series names and a source', () => {
    const read = blocks(LONG_LEGEND_ANSWER)
    expect(read).toHaveLength(1)
    const block = read[0]!
    expect('error' in block ? block : [block.type, block.columns.length, block.source]).toEqual(['line', 8, 'Shopify, Nov 16 to Dec 7'])
  })
})
