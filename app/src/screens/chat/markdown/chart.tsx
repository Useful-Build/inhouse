// A chart block in an answer (a ```chart fence, or one opened with its type word, like ```bar), drawn as a card: title
// and subtitle, a Chart / Table switch, the chart, and a foot with the source line and Copy CSV, Save PNG, Enlarge and
// Code. The block is untrusted text: shared/chart-block.ts reads it, every label is React text, and a source line that
// is a web address goes through the answer's own link rules (components.tsx passes them in as `Source`).
//
// States, each in the same frame so the answer never jumps: while the fence is still open, the card with what its
// header lines have said so far and a quiet box where the chart goes, at the drawn chart's height; once it closes, the
// chart (its code loads with the first one, src/charts/, one lazy chunk). A block that can't be read, or a drawing that
// throws, is a card saying so with the reason, over the block's source.
import { Component, Suspense, lazy, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ComponentType, ReactNode } from 'react'
import { chartBlockCsv, readChartBlock } from '../../../../shared/chart-block'
import type { ChartBlock } from '../../../../shared/chart-block'
import { cn } from '@/lib/utils'
import { fmtChartValue } from '@/lib/format'
import { saveBlob } from '@/lib/save-file'
import { display } from '../../../state/display'
import { Button, Segmented, Window, WindowHeader } from '../../../ui'
import { CodeSnippet } from '../../../ui/code-snippet'
import { copyText } from '../copy'
import { chartFileName, chartPng } from './chart-export'
import { chartXText, peekChartText } from './chart-text'
import { OpenFenceContext } from './open-fence'

/** The chart's area under the header, legend included: the streaming box and the drawn chart both take it. */
export const CHART_BODY_PX = 288
/** The enlarged window's chart area. */
const WINDOW_BODY_PX = 480
/** One row of a legend (its buttons at the area's 16px line height, and the gap under it). */
const LEGEND_PX = 28

const Drawing = lazy(async () => {
  const charts = await import('../../../charts')
  function BlockDrawing({ block, height, drawn }: { block: ChartBlock; height: number; drawn: boolean }) {
    const model = useMemo(() => {
      const d = display()
      return charts.modelOfBlock(block, n => fmtChartValue(n, block.unit, d))
    }, [block])
    return <charts.default model={model} height={height} drawn={drawn} />
  }
  return { default: BlockDrawing }
})

// The blocks drawn in this page, so an answer mounted again (a chat opened again, its notes folded into the steps row)
// shows its chart in place: the entrance plays once, when a finished chart first draws. Oldest out first.
const drawnBlocks = new Set<string>()
const DRAWN_KEPT = 200
function rememberDrawn(source: string) {
  drawnBlocks.delete(source)
  drawnBlocks.add(source)
  if (drawnBlocks.size > DRAWN_KEPT) drawnBlocks.delete(drawnBlocks.values().next().value!)
}

/** The source line, as text or as a link the answer's rules allow. */
export type ChartSource = ComponentType<{ text: string }>

/** The renderer's entry: `word` is the fence's word, `last` whether it's the text's last code block (the one that can still be open). */
export function ChartFence({ source, word, last, Source }: { source: string; word: string; last: boolean; Source: ChartSource }) {
  const open = useContext(OpenFenceContext) && last
  if (open) return <ChartStreaming peek={peekChartText(source)} Source={Source} />
  return <ChartFromSource source={source} word={word} Source={Source} />
}

function ChartFromSource({ source, word, Source }: { source: string; word: string; Source: ChartSource }) {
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

const CARD = 'min-w-0 rounded-xl border border-border bg-card'
const HEAD = 'flex min-h-11 items-start gap-3 pt-3 pr-3 pb-1 pl-4'
const FOOT = 'flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5 pr-2 pl-4'

function Heading({ title, subtitle, id }: { title?: string; subtitle?: string; id?: string }) {
  return (
    <div className="min-w-0 flex-1 pt-0.5">
      {title !== undefined && <div id={id} data-chart-title className="text-md leading-snug font-semibold wrap-anywhere">{title}</div>}
      {subtitle !== undefined && <div className="mt-0.5 text-sm leading-snug text-foreground-3 wrap-anywhere">{subtitle}</div>}
    </div>
  )
}

function ViewSwitch({ view, onChange }: { view: 'chart' | 'table'; onChange: (v: 'chart' | 'table') => void }) {
  return <Segmented value={view} onChange={onChange} label="Show as" options={[['chart', 'Chart'], ['table', 'Table']]} />
}

function Actions({ onCsv, onPng, onEnlarge, code, onCode }: { onCsv: () => void; onPng: () => void; onEnlarge: () => void; code: boolean; onCode: () => void }) {
  return (
    <span className="ml-auto flex gap-0.5">
      <Button variant="ghost" size="sm" onClick={onCsv}>Copy CSV</Button>
      <Button variant="ghost" size="sm" onClick={onPng}>Save PNG</Button>
      <Button variant="ghost" size="sm" onClick={onEnlarge}>Enlarge</Button>
      <Button variant="ghost" size="sm" aria-pressed={code} onClick={onCode}>Code</Button>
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
        {peek.source !== undefined && <span className="min-w-0 flex-1 text-xs text-foreground-3 wrap-anywhere"><Source text={peek.source} /></span>}
        <span aria-hidden="true" inert className="invisible ml-auto"><Actions onCsv={none} onPng={none} onEnlarge={none} code={false} onCode={none} /></span>
      </div>
    </div>
  )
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

function ChartTable({ block, label }: { block: ChartBlock; label: string }) {
  const format = useMemo(() => {
    const d = display()
    return (n: number) => fmtChartValue(n, block.unit, d)
  }, [block.unit])
  return (
    // Focusable so a keyboard can scroll a long or wide table.
    <div role="region" aria-label={label} tabIndex={0} data-chart-table className="absolute inset-0 overflow-auto rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <table className="w-full border-collapse text-sm tabular-nums">
        <thead className="sticky top-0 bg-card">
          <tr className="border-b border-divider">
            {[block.xColumn, ...block.columns].map((h, i) => (
              <th key={i} scope="col" className={cn('px-3 py-2 font-medium whitespace-nowrap text-foreground-3', i === 0 ? 'text-left' : 'text-right')}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, r) => (
            <tr key={r} className="border-b border-divider last:border-b-0">
              <th scope="row" className="px-3 py-1.5 text-left font-normal wrap-anywhere">{chartXText(block.xKind, row.x)}</th>
              {row.values.map((v, c) => (
                <td key={c} className={cn('px-3 py-1.5 text-right whitespace-nowrap', v === null && 'text-foreground-3')}>{v === null ? 'No data' : format(v)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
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
        {view === 'table' && <div data-chart-skip className="absolute inset-x-4 inset-y-0"><ChartTable block={block} label={`${name}, table`} /></div>}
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
