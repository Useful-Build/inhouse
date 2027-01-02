// The low stock card's line: the same chart a task's answer draws (src/charts), in its small form, with its words. Loaded with
// the first card that has one (StockChart.tsx).
import { Component, type ReactNode } from 'react'
import type { Problem } from '../../agent'
import { cardWords, dateOn } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import { stockChartOf } from './stock-chart'

/** A line that can't be drawn leaves the card without one: the card says it all in words. */
class NoLineOnError extends Component<{ onFail: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: unknown) { console.error("Inhouse: could not draw a card's chart.", error); this.props.onFail() }
  render() { return this.state.failed ? null : this.props.children }
}

export interface StockLineProps { p: Required<Pick<Problem, 'stockDays' | 'reorder'>>; onFail: () => void }

/** The line, drawn by `Chart`: the charts are a chunk of their own, loaded beside this file. */
export const lineWith = (Chart: typeof import('../../charts').default) => function StockLine({ p, onFail }: StockLineProps): ReactNode {
  const d = display()
  const { days, left, note, label } = stockChartOf(p, dateOn(nowOf(), d), cardWords(d))
  const model = { type: 'area' as const, x: { kind: 'date' as const, values: days }, series: [{ name: 'Stock', values: left, color: 'var(--chart-1)' }], format: String }
  return <NoLineOnError onFail={onFail}><Chart model={model} small={{ label, note }} /></NoLineOnError>
}
