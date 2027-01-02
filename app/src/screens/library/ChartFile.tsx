// A chart kept as a file (shared/chart-file.ts), drawn from its own text with the chart a task draws: small on its tile,
// and as the whole card in its window, whose buttons sit under the file's facts. Its own chunk: the chart reader and the
// drawings load with the first chart. A text with no chart in it, or one that can't be drawn, says so in the same place.
import { Suspense, useMemo, useState } from 'react'
import type { RefObject } from 'react'
import { chartBlockCsv } from '../../../shared/chart-block'
import type { ChartBlock } from '../../../shared/chart-block'
import { chartsIn } from '../../../shared/chart-file'
import { Button, Icon } from '../../ui'
import { copyText } from '../chat/copy'
import { ChartCard, Drawing, readChart, saveChartPng } from '../chat/markdown/chart'
import { ChartBoundary, ChartFailed } from '../chat/markdown/chart-frame'
import { ChartSheet, NoChartFace } from './Previews'

/** The chart's area on a tile: what the sheet shows under its title. */
const TILE_PX = 120
/** What an axis would take under a plot: on a tile it runs on below the tile's foot, so the marks stand on the foot. */
const AXIS_PX = 26
const CANT_DRAW = "Couldn't draw this chart."
const KIND: Readonly<Record<ChartBlock['type'], string>> = { line: 'Line chart', area: 'Area chart', bar: 'Bar chart', pie: 'Pie chart', funnel: 'Funnel' }

type ChartOfFile = { block: ChartBlock; source: string } | { detail: string; source: string }
function chartOfFile(text: string): ChartOfFile {
  const [chart] = chartsIn(text)
  if (chart === undefined) return { detail: "There's no chart in this file.", source: text }
  return { ...readChart(chart.source, chart.word), source: chart.source }
}

/** The tile: the chart's title over its marks. The sheet is a picture, so a screen reader gets what it shows in words. */
export function ChartFace({ name, text }: { name: string; text: string }) {
  const chart = useMemo(() => chartOfFile(text), [text])
  const broken = <NoChartFace words={CANT_DRAW} />
  if ('detail' in chart) return broken
  const { block } = chart
  const whole = block.type === 'pie' || block.type === 'funnel'
  return (
    <ChartBoundary source={text} instead={broken}>
      <span className="sr-only">{[...(block.title !== undefined && block.title !== name ? [block.title] : []), `${KIND[block.type]}: ${block.columns.join(', ')}`].join('. ')}</span>
      <ChartSheet title={block.title}>
        <div inert className="pointer-events-none">
          <Suspense fallback={null}><Drawing block={block} height={whole ? TILE_PX - AXIS_PX / 2 : TILE_PX + AXIS_PX} drawn bare /></Suspense>
        </div>
      </ChartSheet>
    </ChartBoundary>
  )
}

const SourceWords = ({ text }: { text: string }) => <>{text}</>

/** The window's preview: the card a task draws, without the buttons in its foot. */
export function ChartFileCard({ text }: { text: string }) {
  const chart = useMemo(() => chartOfFile(text), [text])
  if ('detail' in chart) return <ChartFailed detail={chart.detail} source={chart.source} />
  return <ChartBoundary source={chart.source}><ChartCard block={chart.block} source={chart.source} Source={SourceWords} plain /></ChartBoundary>
}

/** The window's buttons. A chart that can't be drawn has its file to download instead. `card`: what holds the drawn card. */
export function ChartFileActions({ text, card, download }: { text: string; card: RefObject<HTMLElement | null>; download: React.ReactNode }) {
  const chart = useMemo(() => chartOfFile(text), [text])
  const [failed, setFailed] = useState(false)
  if ('detail' in chart) return download
  const { block } = chart
  const save = async () => {
    try {
      const drawn = card.current?.querySelector<HTMLElement>('[data-md-chart][data-state="ready"]')
      if (!drawn) throw new Error('the chart is not drawn')
      await saveChartPng(drawn, block.title)
      setFailed(false)
    } catch (e) {
      console.error('Inhouse: could not save a chart as a PNG.', e)
      setFailed(true)
    }
  }
  return (
    <div className="flex flex-col gap-2">
      {failed && <p role="alert" className="m-0 text-sm text-foreground-3">Couldn&apos;t save this chart as a PNG. Copy the numbers still works.</p>}
      <Button variant="outline" size="lg" className="w-full" onClick={() => copyText(chartBlockCsv(block), 'Numbers copied')}>Copy the numbers</Button>
      <Button size="lg" className="w-full" onClick={() => { void save() }}><Icon name="download" size={16} />Save as PNG</Button>
    </div>
  )
}
