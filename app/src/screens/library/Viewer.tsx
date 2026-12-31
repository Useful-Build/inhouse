// The file viewer: a preview on the left, what it is and where it came from on the right.
import { Suspense, lazy, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { LibraryFile, LibraryLink, LibraryPlace } from '../../agent'
import { agent } from '../../agent'
import { memberFor, userName } from '../../state/derive'
import { fmtWeekdayTime } from '../../lib/format'
import { display } from '../../state/display'
import { panelFileOf } from '../../state/side-panel'
import { useAgentData, useAgentState, useUi } from '../../state/store'
import { Avatar, Button, DetailList, Icon, IconButton, Window } from '../../ui'
import { TAP } from '../../ui/fields'
import { cn } from '@/lib/utils'
import { CodeBlock, DocPage, MediaFace, PageFrame, PreviewLoading, Sheet } from './Previews'
import { OPEN, openSource } from './source'
import type { LargeMedia } from '../chat/ImageWindow'

/** The chat side panel's views: their own chunks, loaded with the first real file the viewer opens. */
const PanelView = lazy(() => import('../chat/panel/SidePanel').then(m => ({ default: m.PanelView })))

const TYPE_LABEL: Record<string, string> = {
  PDF: 'PDF document', CSV: 'CSV spreadsheet', XLSX: 'Excel workbook', MD: 'Markdown note', JSON: 'JSON file', SQL: 'SQL query', PY: 'Python script',
  PNG: 'PNG image', JPG: 'JPG image', SVG: 'SVG image', HTML: 'HTML page', M4A: 'Audio recording', MP4: 'Video', ZIP: 'ZIP archive', ICS: 'Calendar file',
  DOCX: 'Word document', PPTX: 'PowerPoint deck', TXT: 'Text file', WEBP: 'WebP image', GIF: 'GIF image', WEBM: 'Video',
}


export function Preview({ file, phone }: { file: LibraryFile; phone: boolean }) {
  // A video or a recording plays here with the browser's own controls, from the file's own address (the file routes
  // answer byte ranges, so it starts and seeks without the whole file). One with no bytes to play shows its still face.
  if (file.media) {
    const face = <MediaFace file={file} big />
    const card = 'overflow-hidden rounded-xl border border-border bg-card'
    if (!file.src) return <div className={`${card} preview-dim`}>{face}</div>
    if (file.media === 'video') return <video key={file.src} src={file.src} poster={file.poster} aria-label={file.name} controls playsInline preload="metadata" className="block max-h-viewer-image w-full rounded-lg bg-card" />
    // A recording keeps its waveform face, with the player under it.
    return <div className={card}><div className="preview-dim">{face}</div><audio key={file.src} src={file.src} aria-label={file.name} controls preload="metadata" className="block w-full" /></div>
  }
  if (file.src) return <img src={file.src} alt={file.name} className="block max-h-viewer-image w-full rounded-lg object-contain preview-dim" />
  // Keyed by its address: the next file's page starts from its own placeholder.
  if (file.frame) return <PageFrame key={file.frame} src={file.frame} title={`Preview of ${file.name}`} phone={phone} />
  if (file.doc) return <div className={`mx-auto overflow-hidden rounded-sm shadow-float preview-dim ${phone ? 'w-62.5 max-w-full' : 'w-100 max-w-full'}`}><DocPage doc={file.doc} /></div>
  if (file.table) return <Sheet table={file.table} />
  // The demo keeps no bytes for its Library files, so only a real file opens in the chat side panel's views.
  const panel = agent.fileDownloadUrl(file.id) === null ? null : panelFileOf(file)
  if (panel) {
    return (
      <div className="flex h-viewer-image min-h-0 w-full flex-col">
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

export function Viewer({ file, place, onClose, onLeave, onDownload, onPrev, onNext }: {
  file: LibraryFile; place: LibraryPlace; onClose: () => void; onDownload: () => void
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
  const enlarge = () => {
    // A video carries on in the viewer from where its player here had got to, and this one stops.
    const v = preview.current?.querySelector('video')
    v?.pause()
    setShown({ id: file.id, ...(v ? { from: { width: v.videoWidth, height: v.videoHeight, at: v.currentTime } } : {}) })
  }
  const rows: [string, string][] = [
    ['Type', TYPE_LABEL[file.type] ?? file.type], ['Size', file.size], // A details field gives the day too, today's included (a list shows today's as a time only).
    ['Date', fmtWeekdayTime(file.at, display())],
    [file.madeByAgent ? 'Made by' : 'Uploaded by', file.by],
  ]
  const details: [string, ReactNode][] = rows.map(([k, v]): [string, ReactNode] => [k, k === 'Uploaded by' ? <span key={k} className="inline-flex items-center gap-1.5">{memberFor(data, v, me) && <Avatar who={v} size={20} fontSize={9} />}{v}</span> : v])
  return (
    <Window onClose={onClose} label={`File: ${file.name}`} size="lg">
      <div className="flex items-center gap-2.5 border-b border-divider pt-3.5 pr-3.5 pb-3 pl-5.5">
        {/* The whole name, on as many lines as it needs: a phone has no room for it on one. */}
        <span className="min-w-0 flex-1 text-md font-semibold wrap-anywhere">{file.name}</span>
        {large && <IconButton icon="open_in_full" label={`Enlarge ${file.name}`} tip="Enlarge" onClick={enlarge} className={cn(phone && TAP)} />}
        <IconButton icon="chevron_left" label="Previous file" tip={false} disabled={!onPrev} onClick={onPrev} className={cn(phone && TAP)} />
        <IconButton icon="chevron_right" label="Next file" tip={false} disabled={!onNext} onClick={onNext} className={cn(phone && TAP)} />
        <IconButton icon="close" label="Close" tip={false} onClick={onClose} className={cn(phone && TAP)} />
      </div>
      <div className={`flex min-h-0 flex-1 overflow-auto ${phone ? 'flex-col' : 'flex-row'}`}>
        <div ref={preview} className={`min-w-0 grow basis-0 bg-muted ${phone ? 'p-4' : 'p-5.5'}`}><Preview file={file} phone={phone} /></div>
        <div className={`box-border flex flex-col gap-4.5 px-5.5 pt-5.5 pb-6 ${phone ? 'flex-none' : 'shrink-0 basis-73 border-l border-divider'}`}>
          {phone ? (
            <>
              <DetailList strong className="text-sm" items={[
                ...details,
                ['From', <span key="from">
                  <span className="inline-flex items-center gap-1.5"><Icon name={place.icon} size={15} />{file.link ? file.from : place.name}</span>
                  {file.link && <div><Button variant="link" className="mt-1.5 text-sm" onClick={open}>{OPEN[file.link.to]} →</Button></div>}
                </span>],
              ]} />
              <Button size="lg" onClick={onDownload}><Icon name="download" size={18} />Download</Button>
            </>
          ) : (
            <>
              <DetailList className="text-sm" items={details} />
              <div className="border-t border-divider pt-4">
                <div className="mb-2 text-xs text-muted-foreground">From</div>
                {file.link ? (
                  <button type="button" onClick={open}
                    className="flex w-full items-start gap-2.5 rounded-xl border border-border bg-card px-3 py-2.5 text-left transition-colors hover:bg-accent">
                    <Icon name={place.icon} size={18} className="mt-px flex-none text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 text-sm font-medium">{file.from}</span>
                      <span className="mt-1 flex items-center gap-0.5 text-xs text-muted-foreground">{OPEN[file.link.to]}<Icon name="chevron_right" size={14} /></span>
                    </span>
                  </button>
                ) : <div className="text-sm">{place.name}</div>}
              </div>
              <div className="mt-auto border-t border-divider pt-4">
                <Button className="w-full" onClick={onDownload}><Icon name="download" size={16} />Download</Button>
              </div>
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
