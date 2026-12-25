// A Library file as a gallery card: a soft tile holding a real preview of the file (Previews.tsx), its coloured type tag
// in the corner, then its name on one line and when and where it came from. Hover lifts the sheet and shows the file's
// menu in the tile's corner; Select mode rings the tile and shows a check. A name or line cut short shows whole in a
// tooltip, the way a chat title does.
import { lazy, Suspense, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { LibraryFile } from '../../agent'
import { agent } from '../../agent'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { cn } from '@/lib/utils'
import { useNear } from '@/lib/use-near'
import { pictureOf } from '@/lib/file-meta'
import { listedAt } from './card-text'
import { Icon } from '../../ui'
import { daysBefore, fmtDay } from '../../lib/format'
import type { At } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import { BlankFace, CodeFace, CsvFace, DocPage, IconFace, MarkdownFace, MediaFace, PageFace, PageMini, PictureFace, TableFace, TextFace, TypeChip } from './Previews'
import type { RenderedKind } from './RenderedFace'

/** PDF.js and the workbook reader: their own chunk, loaded when the first such card comes near the view. */
const RenderedFace = lazy(() => import('./RenderedFace'))
const RENDERED: Readonly<Record<string, RenderedKind>> = { PDF: 'pdf', PPTX: 'slides', XLSX: 'sheet' }


/** When a file was made (`gone`: deleted), on its card: "Today", "Yesterday", else its date ("Dec 11"). */
function cardDay(at: At, gone: boolean): string {
  const n = daysBefore(at, nowOf(), display())
  const day = n === 0 ? 'Today' : n === 1 ? 'Yesterday' : fmtDay(at, display())
  return gone ? `Deleted ${n === 0 || n === 1 ? day.toLowerCase() : day}` : day
}

/** The files' scroller (`data-files-scroll`), or the window where the page itself scrolls. */
const filesScroller = (el: HTMLElement) => el.closest('[data-files-scroll]')

/** A picture that sits whole on a white card rather than filling the tile: a drawing, or a chart saved as a picture. */
const sitsWhole = (f: LibraryFile) => f.type === 'SVG' || f.ratio === '8/5'

/** The tile's preview. A preview drawn from the file itself (an iframe, PDF.js, the workbook reader) waits until the card is near. */
function Face({ file: f, near, gone }: { file: LibraryFile; near: boolean; gone: boolean }) {
  // A deleted file's bytes and preview answer 404, so its tile is the type's icon.
  if (gone) return <IconFace type={f.type} />
  const picture = pictureOf(f)
  if (picture) return <PictureFace src={picture} contain={sitsWhole(f)} />
  if (f.media) return <div aria-hidden="true" className="absolute inset-0 preview-dim"><MediaFace file={f} ratio="16 / 11" /></div>
  if (f.doc) return <PageFace><DocPage doc={f.doc} /></PageFace>
  if (f.table) return <TableFace head={f.table.head} rows={f.table.rows} />
  if (f.frame) return near ? <PageMini src={f.frame} name={f.name} type={f.type} /> : <BlankFace />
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

/** `onClick` absent: a card that can't be opened or picked (a deleted file outside Select). `gone`: a deleted file. */
export function GalleryCard({ file: f, selecting, gone = false, on, onClick, menu }: { file: LibraryFile; selecting: boolean; gone?: boolean; on: boolean; onClick?: () => void; menu: ReactNode }) {
  const tile = useRef<HTMLDivElement>(null)
  const near = useNear(tile, filesScroller)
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
  const day = cardDay(listedAt(f, gone), gone)
  const Body = onClick ? 'button' : 'div'
  return (
    // The card is the list item; the button opens (or, in Select mode, picks) the file, and the menu sits over the tile.
    <div role="listitem" className="group relative min-w-0">
      <Tooltip open={tip !== null} onOpenChange={openTip}>
        <TooltipTrigger asChild>
          <Body data-file data-file-id={f.id} {...(onClick ? { type: 'button' as const, onClick, 'aria-pressed': selecting ? on : undefined } : {})}
            className="group/card block w-full rounded-2xl text-left focus-visible:outline-none">
            {/* The tile draws the focus ring and the Select ring: the rounded clip would cut the button's own. */}
            <div ref={tile} data-tile className={cn('relative aspect-16/11 overflow-hidden rounded-2xl bg-tile outline-offset-2 transition-colors group-hover:bg-tile-hover motion-reduce:transition-none',
              on && 'outline-2 outline-foreground', 'group-focus-visible/card:outline-2 group-focus-visible/card:outline-ring')}>
              <span className="absolute top-2.5 left-2.5 z-10 flex"><TypeChip type={f.type} plain={!gone && !!pictureOf(f) && !sitsWhole(f)} /></span>
              <Face file={f} near={near} gone={gone} />
              {selecting && <Check on={on} />}
            </div>
            <span ref={nameEl} className="mx-0.5 mt-2.5 block truncate text-sm leading-card font-strong">{f.name}</span>
            <span ref={lineEl} className="mx-0.5 mt-0.5 block truncate text-xs text-muted-foreground">{day} · <span>{f.from}</span></span>
          </Body>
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
