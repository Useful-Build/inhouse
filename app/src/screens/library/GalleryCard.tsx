// A Library file as a gallery card: a soft tile holding a real preview of the file (Previews.tsx), its coloured type tag
// in the corner, then its name on one line and when and where it came from. Hover lifts the sheet and shows the file's
// menu in the tile's corner; Select mode rings the tile and shows a check. A name or line cut short shows whole in a
// tooltip, the way a chat title does.
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import type { LibraryFile } from '../../agent'
import { agent } from '../../agent'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { Icon } from '../../ui'
import { daysBefore, fmtDay } from '../../lib/format'
import type { At } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import { BlankFace, CodeFace, CsvFace, DocPage, IconFace, MarkdownFace, MediaFace, PageFace, PageMini, PictureFace, TableFace, TextFace, TypeChip } from './Previews'
import type { RenderedKind } from './RenderedFace'

/** PDF.js and the workbook reader: their own chunk, loaded when the first such card comes near the view. */
const RenderedFace = lazy(() => import('./RenderedFace'))
const RENDERED: Readonly<Record<string, RenderedKind>> = { PDF: 'pdf', PPTX: 'slides', XLSX: 'sheet' }


/** When a file was made, on its card: "Today", "Yesterday", else its date ("Dec 11"). */
function cardDay(at: At): string {
  const n = daysBefore(at, nowOf(), display())
  return n === 0 ? 'Today' : n === 1 ? 'Yesterday' : fmtDay(at, display())
}

/** Whether `ref` has come within a screen's height of the files' scroller (`data-files-scroll`, or the window). Once near, it stays near. */
function useNear(ref: RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (near || !el) return
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) setNear(true) }, { root: el.closest('[data-files-scroll]'), rootMargin: '100% 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [ref, near])
  return near
}

/** A picture that sits whole on a white card rather than filling the tile: a drawing, or a chart saved as a picture. */
const sitsWhole = (f: LibraryFile) => f.type === 'SVG' || f.ratio === '8/5'

/** The tile's preview. A preview drawn from the file itself (an iframe, PDF.js, the workbook reader) waits until the card is near. */
function Face({ file: f, near }: { file: LibraryFile; near: boolean }) {
  if (f.src) return <PictureFace src={f.src} contain={sitsWhole(f)} />
  if (f.media) return <div aria-hidden="true" className="absolute inset-0 preview-dim"><MediaFace file={f} ratio="16 / 11" /></div>
  if (f.doc) return <PageFace><DocPage doc={f.doc} /></PageFace>
  if (f.table) return <TableFace head={f.table.head} rows={f.table.rows} />
  if (f.frame) return near ? <PageMini src={f.frame} name={f.name} /> : <BlankFace />
  if (f.text !== undefined) {
    if (f.type === 'MD') return <MarkdownFace text={f.text} />
    if (f.type === 'CSV') return <CsvFace text={f.text} cut={f.textCut === true} />
    if (f.type === 'TXT') return <TextFace text={f.text} />
    return <CodeFace text={f.text} json={f.type === 'JSON'} />
  }
  if (f.lines) return <TextFace text={f.lines.map(([day, what]) => `${day}  ${what}`).join('\n')} />
  const rendered = RENDERED[f.type]
  // The demo keeps no bytes for its Library's files, so they have no download to draw from.
  if (rendered && agent.fileDownloadUrl(f.id) !== null) {
    const blank = <BlankFace portrait={rendered === 'pdf'} />
    return near ? <Suspense fallback={blank}><RenderedFace file={f} kind={rendered} /></Suspense> : blank
  }
  return <IconFace type={f.type} />
}

function Check({ on }: { on: boolean }) {
  return (
    <span aria-hidden="true" className={cn('absolute top-2.5 right-2.5 z-10 box-border flex size-6 items-center justify-center rounded-full text-primary-foreground shadow-xs', on ? 'border-2 border-card bg-primary' : 'border-hairline border-border-strong bg-card')}>
      {on && <Icon name="check" size={15} weight={500} />}
    </span>
  )
}

export function GalleryCard({ file: f, selecting, on, onClick, menu }: { file: LibraryFile; selecting: boolean; on: boolean; onClick: () => void; menu: ReactNode }) {
  const tile = useRef<HTMLDivElement>(null)
  const near = useNear(tile)
  const nameEl = useRef<HTMLSpanElement>(null)
  const lineEl = useRef<HTMLSpanElement>(null)
  // The tooltip opens only over a name or line cut short, and says the line too when it's the one cut.
  const [tip, setTip] = useState<{ line: boolean } | null>(null)
  const cut = (el: HTMLElement | null) => !!el && el.scrollWidth > el.clientWidth + 1
  const openTip = (o: boolean) => {
    const name = cut(nameEl.current)
    const lineCut = cut(lineEl.current)
    setTip(o && (name || lineCut) ? { line: lineCut } : null)
  }
  const day = cardDay(f.at)
  return (
    // The card is the list item; the button opens (or, in Select mode, picks) the file, and the menu sits over the tile.
    <div role="listitem" className="group relative min-w-0">
      <Tooltip open={tip !== null} onOpenChange={openTip}>
        <TooltipTrigger asChild>
          <button type="button" data-file data-file-id={f.id} aria-pressed={selecting ? on : undefined} onClick={onClick}
            className="group/card block w-full rounded-2xl text-left focus-visible:outline-none">
            {/* The tile draws the focus ring and the Select ring: the rounded clip would cut the button's own. */}
            <div ref={tile} data-tile className={cn('relative aspect-16/11 overflow-hidden rounded-2xl bg-tile outline-offset-2 transition-colors group-hover:bg-tile-hover motion-reduce:transition-none',
              on && 'outline-2 outline-foreground', 'group-focus-visible/card:outline-2 group-focus-visible/card:outline-ring')}>
              <span className="absolute top-2.5 left-2.5 z-10 flex"><TypeChip type={f.type} plain={!!f.src && !sitsWhole(f)} /></span>
              <Face file={f} near={near} />
              {selecting && <Check on={on} />}
            </div>
            <span ref={nameEl} className="mx-0.5 mt-2.5 block truncate text-sm leading-card font-strong">{f.name}</span>
            <span ref={lineEl} className="mx-0.5 mt-0.5 block truncate text-xs text-muted-foreground">{day} · <span>{f.from}</span></span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-72">
          <span className="block wrap-anywhere">{f.name}</span>
          {tip?.line && <span className="block text-primary-foreground/70">{day} · {f.from}</span>}
        </TooltipContent>
      </Tooltip>
      {menu && <div className="absolute top-2 right-2 z-20">{menu}</div>}
    </div>
  )
}
