// A PDF in the side panel: its pages, drawn by PDF.js (react-pdf) at the panel's width, with their text selectable. Its
// own chunk, with PDF.js's worker beside it, so neither touches the chat. Locked down: the file's bytes are handed over
// (no address for PDF.js to fetch), no WebAssembly (the app's CSP allows none; PDF.js 6 has no eval path), no links or
// form fields (the annotation layer is off), and the character maps and standard fonts come from the app's own origin
// (shared/files/pdfjs-data.ts). A page is drawn when it comes near the view; past PDF_PAGES_SHOWN the panel stops.
// A deck (`preview`) shows the PDF the runner made of it (route 174), in this same view.
import { useEffect, useRef, useState } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import type { DocumentProps } from 'react-pdf'
import 'react-pdf/dist/Page/TextLayer.css'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { agent } from '../../../agent'
import { PDFJS_DATA_DIRS } from '../../../../shared/files/pdfjs-data'
import { Centered, Failed, PanelNote } from './parts'
import { useRead } from './use-read'
import { panelDownload } from './download'
import { withDeadline } from './early-read'
import { PDF_PAGES_SHOWN } from './limits'
import { PreviewLoading } from '../../library/Previews'

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc

const OPTIONS: NonNullable<DocumentProps['options']> = {
  cMapUrl: PDFJS_DATA_DIRS.cmaps,
  standardFontDataUrl: PDFJS_DATA_DIRS.standard_fonts,
  useWasm: false,
  enableXfa: false,
}

/** Pages are drawn at the panel's width in steps, so a drag of the panel's edge redraws them a few times, not every frame. */
const WIDTH_STEP = 40

/** The file as a Blob: PDF.js reads a fresh copy each time it loads (an ArrayBuffer handed to its worker is gone after). */
async function readPdf(fileId: string): Promise<Blob> {
  return (await panelDownload(fileId)).blob
}

/** A deck's PDF preview (route 174), as a Blob for the same reason. */
async function readPreview(fileId: string): Promise<Blob> {
  return (await withDeadline(agent.downloadFile(fileId, { preview: true }))).blob
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(WIDTH_STEP, Math.floor(e.contentRect.width / WIDTH_STEP) * WIDTH_STEP)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width] as const
}

/** One page, drawn once it comes within a screen of the view; until then a blank of the first page's shape. */
function LazyPage({ n, width, ratio, name }: { n: number; width: number; ratio: number; name: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(n === 1)
  useEffect(() => {
    const el = ref.current
    if (near || !el) return
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) setNear(true) }, { rootMargin: '100% 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [near])
  return (
    <div ref={ref} role="group" aria-label={`Page ${n} of ${name}`} data-pdf-page={n} className="mx-auto w-fit shadow-sm">
      {near
        ? <Page pageNumber={n} width={width} renderAnnotationLayer={false} renderTextLayer loading={<Blank width={width} ratio={ratio} />} />
        : <Blank width={width} ratio={ratio} />}
    </div>
  )
}

function Blank({ width, ratio }: { width: number; ratio: number }) {
  return <svg aria-hidden="true" width={width} height={Math.round(width * ratio)} className="block" />
}

export default function PdfView({ fileId, name, preview = false }: { fileId: string; name: string; preview?: boolean }) {
  const file = useRead(fileId, preview ? readPreview : readPdf)
  const [ref, width] = useWidth()
  const [doc, setDoc] = useState<{ pages: number; ratio: number } | null>(null)
  const [locked, setLocked] = useState(false)
  if (file.state === 'failed') return <Failed what={preview ? 'slides' : 'PDF'} onRetry={file.retry} />
  if (locked) return <Centered>This PDF has a password. Download it to open it.</Centered>
  const shown = doc ? Math.min(doc.pages, PDF_PAGES_SHOWN) : 0
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={ref} data-pdf-view className="min-h-0 flex-1 overflow-auto bg-muted px-4 py-4">
        {file.state === 'loading' || width === 0 ? <PreviewLoading /> : (
          // Not through Suspense (react-pdf's default): a PDF that won't open would be thrown to the chat's error boundary
          // and take the whole chat down, where it should only say so here (`error`). Its pages take the same setting.
          <Document file={file.value} options={OPTIONS} suspense={false} className="flex flex-col gap-4"
            loading={<PreviewLoading />}
            error={<Failed what={preview ? 'slides' : 'PDF'} />}
            onPassword={() => setLocked(true)}
            onLoadError={e => console.warn('Inhouse: could not open a PDF in the side panel.', e)}
            onLoadSuccess={async pdf => {
              const first = (await pdf.getPage(1)).getViewport({ scale: 1 })
              setDoc({ pages: pdf.numPages, ratio: first.height / first.width })
            }}>
            {doc && Array.from({ length: shown }, (_, i) => <LazyPage key={i + 1} n={i + 1} width={width} ratio={doc.ratio} name={name} />)}
          </Document>
        )}
      </div>
      {doc && <PanelNote>{doc.pages > shown ? `Showing the first ${shown} of ${doc.pages} pages. Download to see all.` : `${doc.pages} ${doc.pages === 1 ? 'page' : 'pages'}`}</PanelNote>}
    </div>
  )
}
