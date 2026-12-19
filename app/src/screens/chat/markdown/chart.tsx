// A chart block in an answer (a ```chart fence, or one opened with its type word, like ```bar), drawn as a card: title
// and subtitle, a Chart / Table switch, the chart, and a foot with the source line and Copy CSV, Save PNG, Enlarge and
// Code. The block is untrusted text: shared/chart-block.ts reads it, every label is React text, and a source line that
// is a web address goes through the answer's own link rules (components.tsx passes them in as `Source`).
//
// States, each in the same frame so the answer never jumps: while the fence is still open, the card with what its
// header lines have said so far and a quiet box where the chart goes, at the drawn chart's height; once it closes, the
// chart (its code loads with the first one, src/charts/, one lazy chunk). A block that can't be read, or a drawing that
// throws, is a card saying so with the reason, over the block's source.
import { Component, Suspense, lazy, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { chartBlockCsv, readChartBlock } from '../../../../shared/chart-block'
import type { ChartBlock } from '../../../../shared/chart-block'
import { cn } from '@/lib/utils'
import { saveBlob } from '@/lib/save-file'
import { Window, WindowHeader } from '../../../ui'
import { CodeSnippet } from '../../../ui/code-snippet'
import { copyText } from '../copy'
import { chartFileName, chartPng } from './chart-export'
import { Actions, CARD, CHART_BODY_PX, FOOT, HEAD, Heading, ViewSwitch } from './chart-frame'
import type { ChartSource } from './chart-frame'

/** The enlarged window's chart area. */
const WINDOW_BODY_PX = 480
/** One row of a legend (its buttons at the area's 16px line height, and the gap under it). */
const LEGEND_PX = 28

// The drawings and the table load together, with the first chart: one chunk, src/charts/.
const charts = () => import('../../../charts')
const Drawing = lazy(async () => {
  const { default: Chart, modelOfBlock } = await charts()
  function BlockDrawing({ block, height, drawn }: { block: ChartBlock; height: number; drawn: boolean }) {
    const model = useMemo(() => modelOfBlock(block), [block])
    return <Chart model={model} height={height} drawn={drawn} />
  }
  return { default: BlockDrawing }
})
const Table = lazy(async () => ({ default: (await charts()).ChartTable }))

// The blocks drawn in this page, so an answer mounted again (a chat opened again, its notes folded into the steps row)
// shows its chart in place: the entrance plays once, when a finished chart first draws. Oldest out first.
const drawnBlocks = new Set<string>()
const DRAWN_KEPT = 200
function rememberDrawn(source: string) {
  drawnBlocks.delete(source)
  drawnBlocks.add(source)
  if (drawnBlocks.size > DRAWN_KEPT) drawnBlocks.delete(drawnBlocks.values().next().value!)
}

/** A finished block: its chart card, or the failed card. The eager entry is chart-frame.tsx `ChartFence`. */
export function ChartFromSource({ source, word, Source }: { source: string; word: string; Source: ChartSource }) {
  const block = useMemo(() => readChartBlock(source, word), [source, word])
  if ('error' in block) return <ChartFailed detail={block.detail} source={source} />
  return <ChartBoundary source={source}><ChartCard block={block} source={source} Source={Source} /></ChartBoundary>
}

/** A drawing that throws (a bug, or its chunk that won't load) is the failed card, never a broken answer. */
class ChartBoundary extends Component<{ source: string; children: ReactNode }, { failed: boolean; source: string }> {
  state = { failed: false, source: this.props.source }
  static getDerivedStateFromError() { return { failed: true } }
  // A new block (its stored text took over) gets its own try.
  static getDerivedStateFromProps(props: { source: string }, state: { source: string }) {
    return props.source === state.source ? null : { failed: false, source: props.source }
  }
  componentDidCatch(error: unknown) { console.error('Inhouse: could not draw a chart.', error) }
  render() {
    if (this.state.failed) return <ChartFailed detail="Something in it couldn't be drawn." source={this.props.source} />
    return this.props.children
  }
}

function ChartFailed({ detail, source }: { detail: string; source: string }) {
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

/** The chart drawing in its area: the legend's row comes out of the area, so every chart's area is the same height. */
function ChartArea({ block, height, drawn }: { block: ChartBlock; height: number; drawn: boolean }) {
  const legend = (block.type === 'line' || block.type === 'area' || block.type === 'bar') && block.columns.length >= 2
  return (
    <Suspense fallback={<div style={{ height }} />}>
      <Drawing block={block} height={legend ? height - LEGEND_PX : height} drawn={drawn} />
    </Suspense>
  )
}

function ChartCard({ block, source, Source }: { block: ChartBlock; source: string; Source: ChartSource }) {
  const [view, setView] = useState<'chart' | 'table'>('chart')
  const [code, setCode] = useState(false)
  const [enlarged, setEnlarged] = useState(false)
  const [pngFailed, setPngFailed] = useState(false)
  // Read once: whether this card's chart plays its entrance can't change while it plays.
  const [drawn] = useState(() => drawnBlocks.has(source))
  useEffect(() => { rememberDrawn(source) }, [source])
  const card = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const name = block.title ?? 'Chart'
  const savePng = () => {
    if (!card.current) return
    chartPng(card.current).then(
      blob => { setPngFailed(false); saveBlob(chartFileName(block.title), blob) },
      e => { console.error('Inhouse: could not save a chart as a PNG.', e); setPngFailed(true) },
    )
  }
  return (
    <div ref={card} data-md-chart data-state="ready" role="figure" {...(block.title !== undefined ? { 'aria-labelledby': titleId } : { 'aria-label': name })} className={CARD}>
      <div className={HEAD}>
        <Heading title={block.title} subtitle={block.subtitle} id={titleId} />
        <div data-chart-skip><ViewSwitch view={view} onChange={setView} /></div>
      </div>
      <div data-chart-body className="relative px-4 leading-4" style={{ minHeight: CHART_BODY_PX }}>
        {/* The chart stays drawn behind the table: switching back doesn't draw it again, and Save PNG saves the chart. */}
        <div data-chart-area className={cn(view === 'table' && 'invisible')}>
          <ChartArea block={block} height={CHART_BODY_PX} drawn={drawn} />
        </div>
        {view === 'table' && <div data-chart-skip className="absolute inset-x-4 inset-y-0"><Suspense fallback={null}><Table block={block} label={`${name}, table`} /></Suspense></div>}
      </div>
      <div className={FOOT}>
        {block.source !== undefined && <span data-chart-source className="min-w-0 flex-1 text-xs text-foreground-3 wrap-anywhere"><Source text={block.source} /></span>}
        <span data-chart-skip className="ml-auto">
          <Actions
            onCsv={() => copyText(chartBlockCsv(block), 'CSV copied')}
            onPng={savePng}
            onEnlarge={() => setEnlarged(true)}
            code={code}
            onCode={() => setCode(v => !v)}
          />
        </span>
      </div>
      {pngFailed && <p role="alert" data-chart-skip className="m-0 border-t border-border px-4 py-2 text-sm text-foreground-3">Couldn&apos;t save this chart as a PNG. Copy CSV still works.</p>}
      {code && (
        <div data-chart-skip className="border-t border-border p-2">
          <CodeSnippet text={source} label="Chart source" copyLabel="Copy chart source" onCopy={t => copyText(t, 'Chart source copied')} />
        </div>
      )}
      {enlarged && <ChartWindow block={block} name={name} Source={Source} onClose={() => setEnlarged(false)} />}
    </div>
  )
}

/** The chart, larger, in the app's window. Escape or Close shuts it, and focus goes back to Enlarge. */
function ChartWindow({ block, name, Source, onClose }: { block: ChartBlock; name: string; Source: ChartSource; onClose: () => void }) {
  // The app's windows leave Escape to the screens (ui/index.tsx `Window`); this one is the card's own, so it listens itself.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  return (
    <Window onClose={onClose} label={name} size="xl" className="flex flex-col">
      <WindowHeader title={name} description={block.subtitle} onClose={onClose} />
      <div data-chart-enlarged className="min-h-0 flex-1 overflow-auto px-6 pb-6 leading-4">
        <ChartArea block={block} height={WINDOW_BODY_PX} drawn />
        {block.source !== undefined && <p className="mt-3 text-sm text-foreground-3 wrap-anywhere"><Source text={block.source} /></p>}
      </div>
    </Window>
  )
}
