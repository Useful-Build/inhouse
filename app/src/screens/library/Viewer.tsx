// The file viewer: a preview on the left, what it is and where it came from on the right. On a computer the window is one
// size for every file, grows out of the tile it was opened from and slides to the next file.
import { Suspense, lazy, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { LibraryFile, LibraryLink, LibraryPlace } from '../../agent'
import { agent } from '../../agent'
import { memberFor, userName } from '../../state/derive'
import { shownType } from '../../lib/file-meta'
import { fmtWeekdayTime } from '../../lib/format'
import { display } from '../../state/display'
import { panelFileOf } from '../../state/side-panel'
import { useAgentData, useAgentState, useUi } from '../../state/store'
import { Avatar, Button, DetailList, Icon, IconButton, Window } from '../../ui'
import { TAP } from '../../ui/fields'
import { cn } from '@/lib/utils'
import { CodeBlock, DocPage, MediaFace, PageFrame, PreviewLoading, Sheet, TypeChip } from './Previews'
import { checkRead } from './check-read'
import { growFrom } from './file-motion'
import { OPEN, openSource, sourceName, sourceWords } from './source'
import { useTextHead } from './use-text-head'
import type { LargeMedia } from '../chat/ImageWindow'
import { ChartBoundary } from '../chat/markdown/chart-frame'
import { moduleOrWait } from '../chat/markdown/chart-text'

/** The chat side panel's views: their own chunks, loaded with the first real file the viewer opens. */
const PanelView = lazy(() => import('../chat/panel/SidePanel').then(m => ({ default: m.PanelView })))
/** A chart kept as a file: the chart reader and the drawings load with the first one. */
const chartFile = () => import('./ChartFile').then(moduleOrWait)
const ChartFileCard = lazy(async () => ({ default: (await chartFile()).ChartFileCard }))
const ChartFileActions = lazy(async () => ({ default: (await chartFile()).ChartFileActions }))

const TYPE_LABEL: Record<string, string> = {
  PDF: 'PDF document', CSV: 'CSV spreadsheet', XLSX: 'Excel workbook', MD: 'Markdown note', JSON: 'JSON file', SQL: 'SQL query', PY: 'Python script',
  PNG: 'PNG image', JPG: 'JPG image', SVG: 'SVG image', HTML: 'HTML page', M4A: 'Audio recording', MP4: 'Video', ZIP: 'ZIP archive', ICS: 'Calendar file',
  DOCX: 'Word document', PPTX: 'PowerPoint deck', TXT: 'Text file', WEBP: 'WebP image', GIF: 'GIF image', WEBM: 'Video',
}


export function Preview({ file, phone }: { file: LibraryFile; phone: boolean }) {
  const tall = phone ? 'max-h-viewer-image' : 'max-h-full'
  // A video or a recording plays here with the browser's own controls, from the file's own address (the file routes
  // answer byte ranges, so it starts and seeks without the whole file). One with no bytes to play shows its still face.
  if (file.media) {
    const face = <MediaFace file={file} big />
    const card = 'overflow-hidden rounded-xl border border-border bg-card'
    if (!file.src) return <div className={`${card} preview-dim`}>{face}</div>
    if (file.media === 'video') return <video key={file.src} src={file.src} poster={file.poster} aria-label={file.name} controls playsInline preload="metadata" onError={() => checkRead(file.id)} className={cn('block w-full rounded-lg bg-card', tall)} />
    // A recording keeps its waveform face, with the player under it.
    return <div className={card}><div className="preview-dim">{face}</div><audio key={file.src} src={file.src} aria-label={file.name} controls preload="metadata" onError={() => checkRead(file.id)} className="block w-full" /></div>
  }
  if (file.src) return <img src={file.src} alt={file.name} onError={() => checkRead(file.id)} className={cn('block w-full rounded-lg object-contain preview-dim', tall)} />
  // Keyed by its address: the next file's page starts from its own placeholder.
  if (file.frame) return <PageFrame key={file.frame} src={file.frame} title={`Preview of ${file.name}`} phone={phone} fill={phone ? undefined : 'framed'} fileId={file.id} />
  if (file.doc) return <div className={`mx-auto overflow-hidden rounded-sm shadow-float preview-dim ${phone ? 'w-62.5 max-w-full' : 'w-96 max-w-full'}`}><DocPage doc={file.doc} /></div>
  if (file.table) return <Sheet table={file.table} />
  // The demo keeps no bytes for its Library files, so only a real file opens in the chat side panel's views.
  const panel = agent.fileDownloadUrl(file.id) === null ? null : panelFileOf(file)
  if (panel) {
    return (
      <div className={cn('flex min-h-0 w-full flex-col', phone ? 'h-viewer-image' : 'h-full')}>
        <Suspense fallback={<PreviewLoading />}><PanelView file={panel} source="library" /></Suspense>
      </div>
    )
  }
  if (file.entries) {
    return (
      <ul className="m-0 list-none rounded-xl border border-border bg-card px-3.5 py-1">
        {file.entries.map(e => (
          <li key={e} className="flex min-h-10.75 items-center gap-2.5 border-b border-divider text-sm"><Icon name="description" size={18} className="text-muted-foreground" />{e}</li>
        ))}
      </ul>
    )
  }
  if (file.lines) {
    return (
      <div className="rounded-xl border border-border bg-card px-4 py-1">
        {file.lines.map(([d, t]) => (
          <div key={d} className="flex min-h-11.25 items-center gap-3.5 border-b border-divider text-sm"><b className="w-23 flex-none font-strong">{d}</b><span>{t}</span></div>
        ))}
      </div>
    )
  }
  // A phone scrolls code sideways inside its block, so a line keeps its shape.
  if (file.text) {
    return (
      <>
        <CodeBlock text={file.text} className={cn('border border-border bg-card px-4.5 py-4 text-xs', phone && 'overflow-x-auto wrap-normal whitespace-pre')} />
        {file.textCut && <p className="mt-2.5 mb-0 text-xs text-foreground-3">Showing the first 16 KB. Download to see all.</p>}
      </>
    )
  }
  // A Word file, or any other kind nothing here can draw.
  return <p className="m-0 py-10 text-center text-sm text-muted-foreground">No preview for this file. Download it to open it.</p>
}


/** A chart's preview, once its text is in. The boundary is outside the lazy card, so its code failing to load is caught here and not by the page. */
function ChartPreview({ text, onFail }: { text: ReturnType<typeof useTextHead>; onFail: () => void }) {
  if (text === null) return <PreviewLoading />
  if (text === 'failed') return <p role="status" className="m-0 py-10 text-center text-sm text-muted-foreground">Couldn&apos;t load this chart. Download it instead.</p>
  return <ChartBoundary source={text.text} onFail={onFail}><Suspense fallback={<PreviewLoading />}><ChartFileCard text={text.text} /></Suspense></ChartBoundary>
}

/** The media viewer (pictures and videos, large): its own chunk with the lightbox library, loaded with the first enlarge. */
const ImageWindow = lazy(() => import('../chat/ImageWindow'))

/** Where a video's player in the file window had got to when it was enlarged: its own size in pixels and its second. */
type Playing = { width: number; height: number; at: number }

/** What the media viewer shows of a file: a picture, or a video with bytes to play. Null for anything else (a recording plays where it is). */
function largeOf(file: LibraryFile, download: () => void, from: Playing | undefined): LargeMedia | null {
  if (!file.src || file.media === 'audio') return null
  const base = { name: file.name, src: file.src, download }
  // Every video the Library keeps or the demo shows is an MP4 or a WebM, named as one.
  if (file.media === 'video') return { ...base, kind: 'video', contentType: file.type === 'WEBM' ? 'video/webm' : 'video/mp4', ...from }
  // The demo draws its sample photos as SVGs under a photo's name; the viewer sizes those as the SVGs they are.
  return { ...base, kind: file.type === 'SVG' || file.src.endsWith('.svg') ? 'svg' : 'image' }
}

export function Viewer({ file, place, at, step = 0, from, onClose, onLeave, onDownload, onPrev, onNext }: {
  file: LibraryFile; place: LibraryPlace; onClose: () => void; onDownload: () => void
  /** Where the file is in the Library's current list ("1 of 15"); missing when the list leaves it out. */
  at?: { n: number; of: number }
  /** Which way it was stepped to: 1 from the file before it, -1 from the one after, 0 when it was opened. */
  step?: -1 | 0 | 1
  /** What the window grows out of; missing when a link opened the file. */
  from?: HTMLElement | null
  /** The viewer closes because the person went to where the file came from (the chat, Routines or the approval). */
  onLeave: (link: LibraryLink) => void
  /** The file before and after this one in the Library's current list; missing at either end. */
  onPrev?: () => void; onNext?: () => void
}) {
  const phone = useUi(s => s.phone)
  const data = useAgentData()
  const st = useAgentState()
  const me = userName({ agent: st, data })
  const open = () => { if (!file.link) return; if (openSource(file)) onLeave(file.link) }
  // The file shown large, by its id: stepping to another file closes the large view.
  const [shown, setShown] = useState<{ id: string; from?: Playing } | null>(null)
  const large = largeOf(file, onDownload, shown?.id === file.id ? shown.from : undefined)
  const preview = useRef<HTMLDivElement>(null)
  const chartText = useTextHead(file, file.chart === true)
  /** The chart file whose card couldn't be drawn or loaded, by its id: it has Download in place of the chart's buttons. */
  const [undrawn, setUndrawn] = useState<string | null>(null)
  // Once, as the window opens: it's already in its place, so nothing waits for the move.
  const opener = useRef(from)
  useLayoutEffect(() => {
    const win = preview.current?.closest<HTMLElement>('[role="dialog"]')
    if (!phone && win && opener.current) growFrom(win, opener.current)
    opener.current = null
  }, [phone])
  const enlarge = () => {
    // A video carries on in the viewer from where its player here had got to, and this one stops.
    const v = preview.current?.querySelector('video')
    v?.pause()
    setShown({ id: file.id, ...(v ? { from: { width: v.videoWidth, height: v.videoHeight, at: v.currentTime } } : {}) })
  }
  const rows: [string, string][] = [
    ['Type', TYPE_LABEL[shownType(file)] ?? shownType(file)], ['Size', file.size], // A details field gives the day too, today's included (a list shows today's as a time only).
    ['Date', fmtWeekdayTime(file.at, display())],
    [file.madeByAgent ? 'Made by' : 'Uploaded by', file.by],
  ]
  const details: [string, ReactNode][] = rows.map(([k, v]): [string, ReactNode] => [k, k === 'Uploaded by' ? <span key={k} className="inline-flex items-center gap-1.5">{memberFor(data, v, me) && <Avatar who={v} size={20} fontSize={9} />}{v}</span> : v])
  const drawn = (onPhone: boolean) => (file.chart ? <ChartPreview text={chartText} onFail={() => setUndrawn(file.id)} /> : <Preview file={file} phone={onPhone} />)
  const downloadButton = <Button size="lg" className={cn(!phone && 'w-full')} onClick={onDownload}><Icon name="download" size={phone ? 18 : 16} />Download</Button>
  // Download until the chart's own buttons are there, so the window always has a way to the file.
  const actions = !file.chart || chartText === null || chartText === 'failed' || undrawn === file.id ? downloadButton
    : <ChartBoundary source={file.id} instead={downloadButton}><Suspense fallback={downloadButton}><ChartFileActions key={file.id} text={chartText.text} card={preview} download={downloadButton} /></Suspense></ChartBoundary>
  return (
    <Window onClose={onClose} label={`File: ${file.name}`} size={phone ? 'lg' : 'file'}>
      <div className={cn('flex items-center gap-2.5 border-b border-divider pr-3.5 pl-5.5', phone ? 'pt-3.5 pb-3' : 'min-h-14.5 flex-none py-2.5')}>
        {!phone && <TypeChip type={shownType(file)} />}
        {/* The whole name, on as many lines as it needs: a phone has no room for it on one. */}
        <span className="min-w-0 flex-1 text-md font-semibold wrap-anywhere">{file.name}</span>
        {large && <IconButton icon="open_in_full" label={`Enlarge ${file.name}`} tip="Enlarge" onClick={enlarge} className={cn(phone && TAP)} />}
        {!phone && at && <span className="mr-0.5 flex-none text-sm text-muted-foreground tabular-nums">{at.n} of {at.of}</span>}
        <IconButton icon="chevron_left" label="Previous file" tip={false} disabled={!onPrev} onClick={onPrev} className={phone ? TAP : 'disabled:text-faint'} />
        <IconButton icon="chevron_right" label="Next file" tip={false} disabled={!onNext} onClick={onNext} className={phone ? TAP : 'disabled:text-faint'} />
        <IconButton icon="close" label="Close" tip={false} onClick={onClose} className={cn(phone && TAP)} />
      </div>
      <div className={`flex min-h-0 flex-1 overflow-auto ${phone ? 'flex-col' : 'flex-row'}`}>
        {phone
          ? <div ref={preview} className="min-w-0 grow basis-0 bg-muted p-4">{drawn(true)}</div>
          // Keyed by the file, so the next one starts at its top and slides in.
          : (
            <div key={file.id} ref={preview} className="min-w-0 grow basis-0 overflow-auto bg-tile p-7.5">
              <div data-step={step} className="file-step flex h-full flex-col *:my-auto *:flex-none">{drawn(false)}</div>
            </div>
          )}
        <div className={cn('box-border flex flex-col px-5.5', phone ? 'flex-none gap-4.5 pt-5.5 pb-6' : 'shrink-0 basis-70 overflow-y-auto border-l border-divider pt-5.5 pb-4.5')}>
          {phone ? (
            <>
              <DetailList strong className="text-sm" items={[
                ...details,
                ['From', <span key="from">
                  <span className="inline-flex items-center gap-1.5"><Icon name={place.icon} size={15} />{file.link ? sourceWords(file) : place.name}</span>
                  {file.link && <div><Button variant="link" className="mt-1.5 text-sm" onClick={open}>{OPEN[file.link.to]} →</Button></div>}
                </span>],
              ]} />
              {actions}
            </>
          ) : (
            <>
              {/* Narrow keys, so the date and its time stay on one line. */}
              <DetailList className="text-sm [&_dt]:w-19.5" items={details} />
              <h3 className="mt-5 mb-2 border-t border-divider pt-4.5 text-sm font-medium text-muted-foreground">From</h3>
              {file.link ? (
                <button type="button" onClick={open}
                  className="flex w-full items-start gap-2.5 rounded-xl border border-border bg-card px-3 py-2.75 text-left transition-colors hover:bg-accent">
                  <Icon name={place.icon} size={18} className="mt-px flex-none text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-sm font-strong">{sourceName(file)}</span>
                    <span className="mt-0.75 flex items-center gap-0.5 text-xs text-muted-foreground">{OPEN[file.link.to]}<Icon name="chevron_right" size={14} /></span>
                  </span>
                </button>
              ) : <div className="text-sm">{place.name}</div>}
              <div className="mt-auto pt-4">{actions}</div>
            </>
          )}
        </div>
      </div>
      {large && shown?.id === file.id && (
        <Suspense fallback={null}>
          <ImageWindow items={[large]} index={0} onClose={() => setShown(null)} />
        </Suspense>
      )}
    </Window>
  )
}
