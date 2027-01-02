// The low stock card's chart: the same chart a task's answer draws (src/charts), in its small form. Its code loads with the
// first such card, outside Today's first load; until then the card holds its room.
import { Component, lazy, Suspense, type ReactNode } from 'react'
import type { Problem } from '../../agent'
import { cardWords, dateOn } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import { moduleOrWait } from '../chat/markdown/chart-text'
import { stockChartOf, type StockChartData } from './stock-chart'

const Drawing = lazy(async () => {
  const { default: Chart } = await import('../../charts').then(moduleOrWait)
  function Stock({ data: { days, left, note, label } }: { data: StockChartData }) {
    const model = { type: 'area' as const, x: { kind: 'date' as const, values: days }, series: [{ name: 'Stock', values: left, color: 'var(--chart-1)' }], format: String }
    return <Chart model={model} small={{ label, note }} />
  }
  return { default: Stock }
})

/** A chart that can't be drawn, or whose code won't load, leaves the card without one: the card says it all in words. */
class NoChartOnError extends Component<{ room: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: unknown) { console.error("Inhouse: could not draw a card's chart.", error) }
  render() { return this.state.failed ? this.props.room : this.props.children }
}

/**
 * The room between a card's facts and its number: spare, or the stock's line, as tall as the room is. 46px is the least a
 * line reads in; a card with less to spare has none (card-lines.ts).
 */
export function CardRoom({ p }: { p: Problem }) {
  const d = display()
  const data = stockChartOf(p, dateOn(nowOf(), d), cardWords(d))
  const spare = <div data-card-room className="min-h-2 flex-1" />
  if (data === null) return spare
  return (
    <NoChartOnError room={spare}>
      <div data-card-room className="relative flex min-h-2 flex-1 flex-col card-chart:min-h-11.5">
        <div data-card-chart className="min-h-0 flex-1"><Suspense fallback={null}><Drawing data={data} /></Suspense></div>
      </div>
    </NoChartOnError>
  )
}
