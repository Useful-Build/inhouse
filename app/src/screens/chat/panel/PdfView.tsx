// A PDF in the side panel: its pages, drawn by PDF.js (react-pdf) at the panel's width, with their text selectable. Its
// own chunk, with PDF.js's worker beside it, so neither touches the chat. Locked down: the file's bytes are handed over
// (no address for PDF.js to fetch), no links or form fields (the annotation layer is off), and PDF.js set up as pdfjs.ts
// says (no WebAssembly, fonts and character maps from the app's own origin). A page is drawn when it comes near the view; past PDF_PAGES_SHOWN the panel stops.
// Under the pages, a footer steps through them. A deck (`preview`) shows the PDF the runner made of it (route 174), in this same view.
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Document, Page } from 'react-pdf'
import 'react-pdf/dist/Page/TextLayer.css'
import { agent } from '../../../agent'
import { logFailure } from '../../../state/store-helpers'
import { PDF_OPTIONS } from './pdfjs'
import { cn } from '@/lib/utils'
import { IconButton } from '../../../ui'
import { prefersReducedMotion } from '../reveal'
import { Centered, Failed, PanelNote } from './parts'
import { pageInView } from './page-in-view'
import { useRead } from './use-read'
import { panelDownload } from './download'
import type { PanelSource } from './download'
import { withDeadline } from './early-read'
import { PDF_PAGES_SHOWN } from './limits'
import { PreviewLoading } from '../../library/Previews'

/** Pages are drawn at the panel's width in steps, so a drag of the panel's edge redraws them a few times, not every frame. */
const WIDTH_STEP = 40

/** The file as a Blob: PDF.js reads a fresh copy each time it loads (an ArrayBuffer handed to its worker is gone after). */
async function readPdf(fileId: string, _signal: AbortSignal, source: PanelSource): Promise<Blob> {
  return (await panelDownload(fileId, source)).blob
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
function LazyPage({ n, width, ratio, name, framed }: { n: number; width: number; ratio: number; name: string; /** A deck's slide: it stands apart in its own frame. */ framed: boolean }) {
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
    <div ref={ref} role="group" aria-label={`Page ${n} of ${name}`} data-pdf-page={n} className={cn('mx-auto w-fit', framed && 'overflow-hidden rounded-lg ring-1 ring-border')}>
      {near
        ? <Page pageNumber={n} width={width} renderAnnotationLayer={false} renderTextLayer loading={<Blank width={width} ratio={ratio} />} />
        : <Blank width={width} ratio={ratio} />}
    </div>
  )
}

function Blank({ width, ratio }: { width: number; ratio: number }) {
  return <svg aria-hidden="true" width={width} height={Math.round(width * ratio)} className="block" />
}

/** Previous and next through the pages, with the one in view. At either end its button stays focusable, so a keyboard user keeps their place. */
function PageStepper({ page, pages, last, onStep }: { page: number; pages: number; /** The last page shown. */ last: number; onStep: (n: number) => void }) {
  const step = (to: number, icon: string, label: string) => {
    const end = to < 1 || to > last
    return <IconButton icon={icon} label={label} size={18} aria-disabled={end || undefined} onClick={end ? undefined : () => onStep(to)}
      className="text-foreground-3 aria-disabled:text-faint aria-disabled:hover:bg-transparent" />
  }
  return (
    <div role="group" aria-label="Pages" className="flex flex-none items-center justify-center gap-1 border-t border-divider py-1.5 text-xs">
      {step(page - 1, 'chevron_left', 'Previous page')}
      <span data-pdf-at aria-live="polite" className="px-1.5 text-muted-foreground tabular-nums"><span className="text-foreground">Page {page}</span> of {pages}</span>
      {step(page + 1, 'chevron_right', 'Next page')}
    </div>
  )
}

export default function PdfView({ fileId, name, preview = false, source }: { fileId: string; name: string; preview?: boolean; source: PanelSource }) {
  const file = useRead(fileId, preview ? readPreview : readPdf, source)
  const [ref, width] = useWidth()
  const [doc, setDoc] = useState<{ pages: number; ratio: number } | null>(null)
  const [locked, setLocked] = useState(false)
  const [damaged, setDamaged] = useState(false)
  const [page, setPage] = useState(1)
  // A step names its page until the reader scrolls: the last pages can share one screen, where the scroll alone can't
  // tell them apart and Next would never reach the end.
  const stepped = useRef(false)
  const readerScrolls = () => { stepped.current = false }
  const pagesIn = () => [...ref.current?.querySelectorAll<HTMLElement>('[data-pdf-page]') ?? []]
  const follow = () => {
    const view = ref.current, pages = pagesIn()
    if (!view || stepped.current || pages.length === 0) return
    const top = view.getBoundingClientRect().top
    setPage(pageInView(pages.map(p => p.getBoundingClientRect().top - top), view))
  }
  const showPage = (n: number, behavior: ScrollBehavior) => pagesIn()[n - 1]?.scrollIntoView({ block: 'start', behavior })
  const stepTo = (n: number) => {
    stepped.current = true
    setPage(n)
    showPage(n, prefersReducedMotion() ? 'auto' : 'smooth')
  }
  // Pages redrawn at another width (full screen, a drag of the panel's edge) move under a scroll that stays put: the page
  // stepped to comes back into view, and otherwise the footer reads the page again.
  const resized = useEffectEvent(() => { if (stepped.current) showPage(page, 'auto'); else follow() })
  useEffect(() => { resized() }, [width])
  if (file.state === 'failed') return <Failed what={preview ? 'slides' : 'PDF'} onRetry={file.retry} />
  if (damaged) return <Failed what={preview ? 'slides' : 'PDF'} />
  if (locked) return <Centered>This PDF has a password. Download it to open it.</Centered>
  const shown = doc ? Math.min(doc.pages, PDF_PAGES_SHOWN) : 0
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* A PDF's white pages run on as one sheet, a hairline between two; a deck's slides stand apart, each in its frame. */}
      <div ref={ref} data-pdf-view onScroll={follow} onWheel={readerScrolls} onPointerDown={readerScrolls} onTouchMove={readerScrolls} onKeyDown={readerScrolls}
        className={cn('min-h-0 flex-1 overflow-auto', preview && 'px-4.5 pt-1 pb-4.5')}>
        {file.state === 'loading' || width === 0 ? <PreviewLoading /> : (
          // Not through Suspense (react-pdf's default): a PDF that won't open would be thrown to the chat's error boundary
          // and take the whole chat down, where it should only say so here (`error`). Its pages take the same setting.
          <Document file={file.value} options={PDF_OPTIONS} suspense={false} className={cn('flex flex-col', preview ? 'gap-4' : 'divide-y divide-divider')}
            loading={<PreviewLoading />}
            error={<Failed what={preview ? 'slides' : 'PDF'} />}
            onPassword={() => setLocked(true)}
            onLoadError={e => console.warn('Inhouse: could not open a PDF in the side panel.', e)}
            onLoadSuccess={pdf => {
              // A damaged PDF can open and still have no first page to read: said, or the panel would stay blank.
              pdf.getPage(1).then(page => {
                const first = page.getViewport({ scale: 1 })
                setDoc({ pages: pdf.numPages, ratio: first.height / first.width })
              }).catch((e: unknown) => { logFailure('could not read a PDF in the side panel')(e); setDamaged(true) })
            }}>
            {doc && Array.from({ length: shown }, (_, i) => <LazyPage key={i + 1} n={i + 1} width={width} ratio={doc.ratio} name={name} framed={preview} />)}
          </Document>
        )}
      </div>
      {doc && doc.pages > shown && <PanelNote>{`Showing the first ${shown} of ${doc.pages} pages. Download to see all.`}</PanelNote>}
      {doc && (doc.pages === 1 ? <PanelNote>1 page</PanelNote> : <PageStepper page={page} pages={doc.pages} last={shown} onStep={stepTo} />)}
    </div>
  )
}
