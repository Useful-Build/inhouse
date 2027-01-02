// The low stock card's chart: the same chart a task's answer draws (src/charts), in its small form. Its code loads with the
// first such card, outside Today's first load; until then the card holds its room.
import { Component, lazy, Suspense, type ReactNode } from 'react'
import type { Problem } from '../../agent'
import { cardWords, dateOn } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import { moduleOrWait } from '../chat/markdown/chart-text'
import { stockChartOf, type StockChartData } from './stock-chart'

/** The chart's height, in step with the `h-12.5` that holds its room: what the card has under a one-line title and two lines of detail. */
const HEIGHT = 50

const Drawing = lazy(async () => {
  const { default: Chart } = await import('../../charts').then(moduleOrWait)
  function Stock({ data: { days, left, note, label } }: { data: StockChartData }) {
    const model = { type: 'area' as const, x: { kind: 'date' as const, values: days }, series: [{ name: 'Stock', values: left, color: 'var(--chart-1)' }], format: String }
    return <Chart model={model} height={HEIGHT} small={{ label, note }} />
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

/** The room between a card's facts and its number: spare, or the stock's line. On a full card the line goes first (card-lines.ts). */
export function CardRoom({ p }: { p: Problem }) {
  const d = display()
  const data = stockChartOf(p, dateOn(nowOf(), d), cardWords(d))
  const spare = <div data-card-room className="min-h-2 flex-1" />
  if (data === null) return spare
  return (
    <NoChartOnError room={spare}>
      <div data-card-room className="relative flex min-h-min flex-1 flex-col justify-center pt-1.5">
        <div data-card-chart className="h-12.5 flex-none"><Suspense fallback={null}><Drawing data={data} /></Suspense></div>
      </div>
    </NoChartOnError>
  )
}
