// The chart card's frame, in the renderer from the start: the fence's entry and the still-open block's card, which is
// also what shows while the card's own code (chart.tsx, with the chart block reader) loads. The drawn card reuses these
// pieces, so the frame and the drawn card are the same height by construction.
import { Component, Suspense, lazy, useContext } from 'react'
import type { ComponentType, ReactNode } from 'react'
import { Button, Segmented } from '../../../ui'
import { CodeSnippet } from '../../../ui/code-snippet'
import { copyText } from '../copy'
import { moduleOrWait, peekChartText } from './chart-text'
import { OpenFenceContext } from './open-fence'

/** The chart's area under the header, legend included: the streaming box and the drawn chart both take it. */
export const CHART_BODY_PX = 288
/** The source line, as text or as a link the answer's rules allow. */
export type ChartSource = ComponentType<{ text: string }>

// The card itself (chart.tsx) and the reader load with the first finished chart block, not with the renderer.
const Finished = lazy(async () => ({ default: (await import('./chart').then(moduleOrWait)).ChartFromSource }))

/**
 * The renderer's entry: `word` is the fence's word, `last` whether it's the text's last code block (the one that can
 * still be open). While the fence is open, and while the card's code loads, the streaming frame holds its place.
 */
export function ChartFence({ source, word, last, Source }: { source: string; word: string; last: boolean; Source: ChartSource }) {
  const open = useContext(OpenFenceContext) && last
  const streaming = <ChartStreaming peek={peekChartText(source)} Source={Source} />
  if (open) return streaming
  return <ChartBoundary source={source}><Suspense fallback={streaming}><Finished source={source} word={word} Source={Source} /></Suspense></ChartBoundary>
}

export const CARD = 'min-w-0 rounded-xl border border-border bg-card'
export const HEAD = 'flex min-h-11 items-start gap-3 pt-3 pr-3 pb-1 pl-4'
// The source line asks for a basis of its own, so the buttons drop to the next row before they squeeze it.
export const FOOT = 'flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5 pr-2 pl-4'

export function Heading({ title, subtitle, id }: { title?: string; subtitle?: string; id?: string }) {
  return (
    <div className="min-w-0 flex-1 pt-0.5">
      {title !== undefined && <div id={id} data-chart-title className="text-md leading-snug font-semibold wrap-anywhere">{title}</div>}
      {subtitle !== undefined && <div className="mt-0.5 text-sm leading-snug text-foreground-3 wrap-anywhere">{subtitle}</div>}
    </div>
  )
}

export function ViewSwitch({ view, onChange }: { view: 'chart' | 'table'; onChange: (v: 'chart' | 'table') => void }) {
  return <Segmented value={view} onChange={onChange} label="Show as" options={[['chart', 'Chart'], ['table', 'Table']]} />
}

export function Actions({ onCsv, onPng, onEnlarge, code, onCode }: { onCsv: () => void; onPng: () => void; onEnlarge: () => void; code: boolean; onCode: () => void }) {
  return (
    // A narrow card wraps the buttons two and two, so none is left alone on its row.
    <span className="ml-auto flex flex-wrap justify-end gap-0.5">
      <span className="flex gap-0.5">
        <Button variant="ghost" size="sm" onClick={onCsv}>Copy CSV</Button>
        <Button variant="ghost" size="sm" onClick={onPng}>Save PNG</Button>
      </span>
      <span className="flex gap-0.5">
        <Button variant="ghost" size="sm" onClick={onEnlarge}>Enlarge</Button>
        <Button variant="ghost" size="sm" aria-pressed={code} onClick={onCode}>Code</Button>
      </span>
    </span>
  )
}

/** The still-open block: the drawn card's frame and sizes, its header lines as they arrive, a quiet box for the chart. */
function ChartStreaming({ peek, Source }: { peek: ReturnType<typeof peekChartText>; Source: ChartSource }) {
  const none = () => {}
  return (
    <div data-md-chart data-state="drawing" aria-busy="true" className={CARD}>
      <div className={HEAD}>
        <Heading title={peek.title} subtitle={peek.subtitle} />
        {/* The drawn card's controls, held in place: not there to use yet. */}
        <div aria-hidden="true" inert className="invisible"><ViewSwitch view="chart" onChange={none} /></div>
      </div>
      <div data-chart-body className="px-4" style={{ height: CHART_BODY_PX }}>
        <div className="flex h-full items-center justify-center rounded-lg bg-muted motion-safe:animate-pulse">
          <span className="text-sm text-foreground-3">Drawing chart…</span>
        </div>
      </div>
      <div className={FOOT}>
        {peek.source !== undefined && <span className="min-w-0 grow basis-40 text-xs text-foreground-3 wrap-anywhere"><Source text={peek.source} /></span>}
        <span aria-hidden="true" inert className="invisible ml-auto"><Actions onCsv={none} onPng={none} onEnlarge={none} code={false} onCode={none} /></span>
      </div>
    </div>
  )
}

/**
 * Anything that throws inside a chart block's card (a bug, the reader, or the card's or the drawings' chunk that won't
 * load) is the failed card, or `instead` where a card doesn't fit, never a broken answer or chat. `onFail` hears of it.
 */
export class ChartBoundary extends Component<{ source: string; instead?: ReactNode; onFail?: () => void; children: ReactNode }, { failed: boolean; source: string }> {
  state = { failed: false, source: this.props.source }
  static getDerivedStateFromError() { return { failed: true } }
  // A new block (its stored text took over) gets its own try.
  static getDerivedStateFromProps(props: { source: string }, state: { source: string }) {
    return props.source === state.source ? null : { failed: false, source: props.source }
  }
  componentDidCatch(error: unknown) { console.error('Inhouse: could not draw a chart.', error); this.props.onFail?.() }
  render() {
    if (this.state.failed) return this.props.instead ?? <ChartFailed detail="Something in it couldn't be drawn." source={this.props.source} />
    return this.props.children
  }
}

export function ChartFailed({ detail, source }: { detail: string; source: string }) {
  return (
    <div data-md-chart data-state="failed" className={CARD}>
      <div className="px-4 pt-3 pb-2.5">
        <p className="text-base font-strong">Couldn&apos;t draw this chart.</p>
        <p className="mt-0.5 text-sm text-foreground-3">{detail}</p>
      </div>
      <div className="px-2 pb-2"><CodeSnippet text={source} label="Chart source" copyLabel="Copy chart source" onCopy={t => copyText(t, 'Chart source copied')} /></div>
    </div>
  )
}
