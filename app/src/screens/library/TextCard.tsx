// A gallery card's preview of a text file (Markdown, CSV, JSON, plain text) or of a chart kept as one, drawn from the
// file's text. The list doesn't carry it, so the card reads it once it is within a screen of the view (use-text-head.ts).
// The sheet has one size blank, drawn or failed, so nothing moves. A file that can't be read shows its type's icon, and a
// chart says so.
import { Suspense, lazy } from 'react'
import type { RefObject } from 'react'
import type { LibraryFile } from '../../agent'
import { useNear } from '@/lib/use-near'
import { ChartBoundary } from '../chat/markdown/chart-frame'
import { moduleOrWait } from '../chat/markdown/chart-text'
import { filesScroller } from './files-scroller'
import { BlankFace, CodeFace, CsvFace, IconFace, MarkdownFace, NoChartFace, TextFace } from './Previews'
import { useTextHead } from './use-text-head'

/** The chart reader and the drawings: their own chunks, loaded with the first chart. */
const ChartFace = lazy(async () => ({ default: (await import('./ChartFile').then(moduleOrWait)).ChartFace }))

/** The type badges whose card shows the file's text (the server's `TEXT_PREVIEW_TYPES`). */
export const TEXT_CARDS: ReadonlySet<string> = new Set(['MD', 'CSV', 'TXT', 'JSON'])

export function TextCard({ file, tile }: { file: LibraryFile; tile: RefObject<HTMLElement | null> }) {
  const near = useNear(tile, filesScroller, true)
  const { type } = file
  const head = useTextHead(file, near)
  if (head === null) return <BlankFace />
  if (file.chart) {
    if (head === 'failed') return <NoChartFace words="Couldn't load this chart." />
    // Outside the lazy part, so its own code failing to load is caught here and not by the page.
    return (
      <ChartBoundary source={head.text} instead={<NoChartFace />}>
        <Suspense fallback={<BlankFace />}><ChartFace name={file.name} text={head.text} /></Suspense>
      </ChartBoundary>
    )
  }
  if (head === 'failed') return <IconFace type={type} />
  if (type === 'MD') return <MarkdownFace text={head.text} />
  if (type === 'CSV') return <CsvFace text={head.text} cut={head.cut} />
  if (type === 'TXT') return <TextFace text={head.text} />
  return <CodeFace text={head.text} json={type === 'JSON'} />
}
