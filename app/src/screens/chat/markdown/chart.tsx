// A chart block in an answer (a ```chart fence, or one opened with its type word, like ```bar), drawn as a card: title
// and subtitle, a Chart / Table switch, the chart, and a foot with the source line and Copy CSV, Save PNG, Enlarge and
// Code. The block is untrusted text: shared/chart-block.ts reads it, every label is React text, and a source line that
// is a web address goes through the answer's own link rules (components.tsx passes them in as `Source`).
//
// States, each in the same frame so the answer never jumps: while the fence is still open, the card with what its
// header lines have said so far and a quiet box where the chart goes, at the drawn chart's height; once it closes, the
// chart (its code loads with the first one, src/charts/, one lazy chunk). A block that can't be read, or a drawing that
// throws, is a card saying so with the reason, over the block's source.
import { Suspense, lazy, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { chartBlockCsv, readDrawableChart } from '../../../../shared/chart-block'
import type { ChartBlock } from '../../../../shared/chart-block'
import { cn } from '@/lib/utils'
import { saveBlob } from '@/lib/save-file'
import { useOwnEscape } from '@/lib/use-own-escape'
import { Window, WindowHeader } from '../../../ui'
import { CodeSnippet } from '../../../ui/code-snippet'
import { copyText } from '../copy'
import { chartFileName, chartPng } from './chart-export'
import { Actions, CARD, CHART_BODY_PX, ChartFailed, FOOT, HEAD, Heading, ViewSwitch } from './chart-frame'
import { moduleOrWait } from './chart-text'
import type { ChartSource } from './chart-frame'

/** The enlarged window's chart area. */
const WINDOW_BODY_PX = 480
/** One row of a legend (its buttons at the area's 16px line height, and the gap under it). */
const LEGEND_PX = 28

// The drawings and the table load together, with the first chart: one chunk, src/charts/.
const charts = () => import('../../../charts').then(moduleOrWait)
/** A block's chart and nothing round it: what the card holds, and (`bare`) a Library tile. */
export const Drawing = lazy(async () => {
  const { default: Chart, modelOfBlock } = await charts()
  function BlockDrawing({ block, height, drawn, bare, onMount }: { block: ChartBlock; height: number; drawn: boolean; bare?: boolean; onMount?: () => void }) {
    const model = useMemo(() => modelOfBlock(block), [block])
    useEffect(() => { onMount?.() }, [onMount])
    return <Chart model={model} height={height} drawn={drawn} bare={bare} />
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

/** Saves a drawn card as its PNG. Throws when the browser can't draw it, or the chart isn't in the card yet: a picture of its words alone would pass for the chart. */
export async function saveChartPng(card: HTMLElement, title: string | undefined): Promise<void> {
  if (!card.querySelector('[data-chart] svg')) throw new Error('the chart is not drawn yet')
  saveBlob(chartFileName(title), await chartPng(card))
}

/** A finished block: its chart card, or the failed card. The eager entry, and the boundary around it, is chart-frame.tsx `ChartFence`. */
export function ChartFromSource({ source, word, Source }: { source: string; word: string; Source: ChartSource }) {
  const chart = useMemo(() => readDrawableChart(source, word), [source, word])
  if ('detail' in chart) return <ChartFailed detail={chart.detail} source={source} />
  return <ChartCard block={chart.block} source={source} Source={Source} />
}

/** The chart drawing in its area: the legend's row comes out of the area, so every chart's area is the same height. */
function ChartArea({ block, height, drawn, onMount }: { block: ChartBlock; height: number; drawn: boolean; onMount?: () => void }) {
  const legend = (block.type === 'line' || block.type === 'area' || block.type === 'bar') && block.columns.length >= 2
  return (
    <Suspense fallback={<div style={{ height }} />}>
      <Drawing block={block} height={legend ? height - LEGEND_PX : height} drawn={drawn} onMount={onMount} />
    </Suspense>
  )
}

/** `plain`: no buttons in its foot, where what holds it has its own (a file's window). */
export function ChartCard({ block, source, Source, plain = false }: { block: ChartBlock; source: string; Source: ChartSource; plain?: boolean }) {
  const [view, setView] = useState<'chart' | 'table'>('chart')
  const [code, setCode] = useState(false)
  const [enlarged, setEnlarged] = useState(false)
  const [pngFailed, setPngFailed] = useState(false)
  /** The drawing is in the card: its code loads after the card's own. */
  const [ready, setReady] = useState(false)
  const onMount = useCallback(() => setReady(true), [])
  // Read once: whether this card's chart plays its entrance can't change while it plays.
  const [drawn] = useState(() => drawnBlocks.has(source))
  useEffect(() => { rememberDrawn(source) }, [source])
  const card = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const name = block.title ?? 'Chart'
  const savePng = () => {
    if (!card.current) return
    saveChartPng(card.current, block.title).then(
      () => setPngFailed(false),
      e => { console.error('Inhouse: could not save a chart as a PNG.', e); setPngFailed(true) },
    )
  }
  return (
    <div ref={card} data-md-chart data-state={ready ? 'ready' : 'drawing'} role="figure" {...(block.title !== undefined ? { 'aria-labelledby': titleId } : { 'aria-label': name })} className={CARD}>
      <div className={HEAD}>
        <Heading title={block.title} subtitle={block.subtitle} id={titleId} />
        <div data-chart-skip><ViewSwitch view={view} onChange={setView} /></div>
      </div>
      <div data-chart-body className="relative px-4 leading-4" style={{ minHeight: CHART_BODY_PX }}>
        {/* The chart stays drawn behind the table: switching back doesn't draw it again, and Save PNG saves the chart. */}
        <div data-chart-area className={cn(view === 'table' && 'invisible')}>
          <ChartArea block={block} height={CHART_BODY_PX} drawn={drawn} onMount={onMount} />
        </div>
        {view === 'table' && <div data-chart-skip className="absolute inset-x-4 inset-y-0"><Suspense fallback={null}><Table block={block} label={`${name}, table`} /></Suspense></div>}
      </div>
      <div className={FOOT}>
        {block.source !== undefined && <span data-chart-source className="min-w-0 grow basis-40 text-xs text-foreground-3 wrap-anywhere"><Source text={block.source} /></span>}
        {!plain && (
          <span data-chart-skip className="ml-auto">
            <Actions
              onCsv={() => copyText(chartBlockCsv(block), 'CSV copied')}
              onPng={savePng}
              onEnlarge={() => setEnlarged(true)}
              code={code}
              onCode={() => setCode(v => !v)}
            />
          </span>
        )}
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
  useOwnEscape(onClose)
  return (
    // The viewer layer, as the media viewer: a routine run's report draws charts inside its sheet, which sits over windows.
    <Window onClose={onClose} label={name} size="xl" layer="viewer" className="flex flex-col">
      <WindowHeader title={name} description={block.subtitle} onClose={onClose} />
      <div data-chart-enlarged className="min-h-0 flex-1 overflow-auto px-6 pb-6 leading-4">
        <ChartArea block={block} height={WINDOW_BODY_PX} drawn />
        {block.source !== undefined && <p className="mt-3 text-sm text-foreground-3 wrap-anywhere"><Source text={block.source} /></p>}
      </div>
    </Window>
  )
}
