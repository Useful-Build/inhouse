// What a Library file looks like: the type badge, a document's first page, code, a media poster, a sheet.
// Everything is drawn from the file's own data (see LibraryFile in agent/types.ts), so phase 2 only has to fill the same fields.
// Colors in the drawn contents of a thumbnail (paper, poster, waveform) are content art and stay literal. Type chips use the tag tokens.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DocPreview, LibraryFile } from '../../agent'
import { cn } from '@/lib/utils'
import { useAgentData } from '../../state/store'
import { fmtCount, fmtMediaLength } from '../../lib/format'
import { GREY, typeIcon, typeTone } from '../../lib/file-meta'
import { prettyJson } from '../chat/panel/json'
import { PANEL_READ_DEADLINE_MS } from '../chat/panel/limits'
import { cardLines, columnWidths, csvHead, jsonTokens, mdBlocks } from './card-text'
import { display } from '../../state/display'
import { Icon, InhouseMark } from '../../ui'
import { PAGE_SANDBOX } from '../../../shared/files/safe-markup'
import { checkRead } from './check-read'


export function TypeBadge({ type, size = 40 }: { type: string; size?: number }) {
  return (
    <span aria-hidden="true" className={`inline-flex flex-none items-center justify-center font-mono font-semibold tracking-[0.02em] ${typeTone(type)}`}
      style={{ width: size, height: size, borderRadius: size * 0.28, fontSize: size * 0.27 }}>{type}</span>
  )
}

/** A small type chip beside a file name, or on a gallery tile; `plain` on a photo, where a tint wouldn't read. */
export function TypeChip({ type, plain = false }: { type: string; plain?: boolean }) {
  const tone = typeTone(type)
  // The grey is the tile's own colour, so on a tile it takes a step more.
  return <span aria-hidden="true" className={cn('inline-flex h-5 flex-none items-center rounded-sm px-2 text-2xs font-semibold', plain ? 'bg-card text-foreground shadow-xs' : tone, !plain && tone === GREY && 'bg-fill-hover')}>{type}</span>
}

/** First page of a document Inhouse agent made. Sizes use the page's own width, so it reads the same small or large. */
export function DocPage({ doc }: { doc: DocPreview }) {
  // content art: a white sheet of paper, drawn the same in light and dark
  const brand = useAgentData().meta.brand.name
  const label = 'text-[2.3cqw] text-[#6b6b6b]'
  const total = doc.table?.total
  const col = (i: number) => (i === 0 ? 'flex-3 text-left' : 'flex-1 text-right')
  return (
    <div aria-hidden="true" className="@container relative aspect-[3/4] w-full overflow-hidden bg-[#fff] text-[#171717]">
      <div className="px-[7.5cqw] py-[7cqw] text-[3cqw] leading-[1.4]">
        <div className={label}>{[brand, doc.tag].filter(Boolean).join(', ')}</div>
        <div className="mt-[3.2cqw] mb-[4cqw] text-[6.2cqw] leading-[1.12] font-strong tracking-[-0.03em]">{doc.title}</div>
        <div className="grid grid-cols-[auto_1fr] gap-x-[3cqw] gap-y-[.8cqw] text-[#3d3d3d]">
          {doc.meta.map(([k, v]) => <span key={k} className="contents"><span className="text-[#6b6b6b]">{k}</span><span>{v}</span></span>)}
        </div>
        {doc.table && (
          <div className="mt-[4cqw]">
            <div className={`flex gap-[2cqw] border-b border-[#d9d9d9] py-[1.4cqw] text-[2.1cqw] ${label}`}>
              {doc.table.head.map((h, i) => <span key={h} className={col(i)}>{h}</span>)}
            </div>
            {doc.table.rows.map(r => (
              <div key={r[0]} className="flex min-h-[7.6cqw] items-center gap-[2cqw] border-b border-[#ececec]">
                {r.map((c, i) => <span key={i} className={`tabular-nums ${col(i)}`}>{c}</span>)}
              </div>
            ))}
            {total && (
              <div className="flex min-h-[8cqw] items-center gap-[2cqw] font-semibold">
                {(Array.isArray(total) ? total : [total]).map((c, i) => <span key={i} className={`tabular-nums ${col(i)}`}>{c}</span>)}
              </div>
            )}
          </div>
        )}
        {doc.note && <div className="mt-[4cqw] text-[#5c5c5c]">{doc.note}</div>}
      </div>
    </div>
  )
}

/**
 * An HTML page, run in a sandbox (PAGE_SANDBOX: its own script and forms, links to a new tab and downloads,
 * never `allow-same-origin`), so the person can use it as they would any page, but it has no cookie, storage or sign-in
 * of the app's, and the preview's CSP (PAGE_CSP) stops every fetch. The app's loading look holds its
 * place until the page has loaded. The frame's own answer can't be read (its origin is opaque), so a fetch of the same
 * address reads only the status: a page that can't be had (deleted, signed out) says so and points to the viewer's
 * Download, never the server's answer shown in the frame. On a phone the frame is a square, so the viewer around it
 * keeps room to scroll past it. Content art: a page's white paper, the same in light and dark (a page that sets no
 * background expects white; no token is white in both themes).
 */
export function PageFrame({ src, title, phone, fill, fileId, sandbox = PAGE_SANDBOX, checkStatus = true, onLoad, onError }: {
  src: string; title: string; phone: boolean
  /** Fills the box it's in: edge to edge (the chat's side panel), or as a framed sheet (the Library's file window). */ fill?: boolean | 'framed'
  /** The Library file this is, so a page that can't be had asks whether the sign-in ended. */ fileId?: string
  /** Narrower than PAGE_SANDBOX for a page nobody opened (the gallery's miniature); the route's CSP sandbox still applies. */ sandbox?: string
  /** Read the page's status before showing it, to say when it can't be loaded. The gallery's miniature turns this off:
   *  the status read downloads the page only to cancel its body (a failed request in the browser's log), and the frame
   *  asks for the page once. */
  checkStatus?: boolean
  /** Tells the miniature when its frame settled, so it can give up waiting without a status read of its own. */
  onLoad?: () => void
  onError?: () => void
}) {
  const [answer, setAnswer] = useState<'waiting' | 'ok' | 'failed'>('waiting')
  const [loaded, setLoaded] = useState(false)
  const frameEl = useRef<HTMLIFrameElement>(null)
  // A frame's error reaches a native listener on the frame itself; React traps its load but not its error.
  useEffect(() => {
    const el = frameEl.current
    if (!el) return
    const fail = () => { setAnswer('failed'); onError?.() }
    el.addEventListener('error', fail)
    return () => el.removeEventListener('error', fail)
  }, [onError])
  useEffect(() => {
    if (!checkStatus) return
    const ctl = new AbortController()
    fetch(src, { credentials: 'same-origin', signal: ctl.signal }).then(
      res => {
        void res.body?.cancel()
        // A frame that failed before this answer came stays failed.
        setAnswer(was => (was !== 'failed' && res.ok ? 'ok' : 'failed'))
      },
      // Unreachable (offline, or a sign-in that redirects away): the person is told below. A fetch cut short because the
      // viewer moved on has no one left to tell.
      () => { if (!ctl.signal.aborted) setAnswer('failed') },
    )
    return () => ctl.abort()
  }, [src, checkStatus])
  // A page whose address answered but whose frame never loads says so too. The miniature keeps its own deadline.
  useEffect(() => {
    if (!checkStatus || answer !== 'ok' || loaded) return
    const timer = setTimeout(() => setAnswer('failed'), PANEL_READ_DEADLINE_MS)
    return () => clearTimeout(timer)
  }, [checkStatus, answer, loaded])
  useEffect(() => { if (answer === 'failed' && fileId !== undefined) checkRead(fileId) }, [answer, fileId])
  const box = fill ? 'h-full' : phone ? 'aspect-square' : 'h-viewer-image'
  const frame = fill === true ? '' : 'rounded-lg border border-border'
  if (checkStatus && answer === 'failed') {
    return (
      <div role="status" className={cn('flex w-full items-center justify-center bg-card px-6 text-center text-sm text-muted-foreground', box, frame)}>
        Couldn&apos;t load the preview. Download it instead.
      </div>
    )
  }
  const ready = loaded && (!checkStatus || answer === 'ok')
  return (
    <div className={`relative ${box} w-full`} aria-busy={!ready}>
      <iframe ref={frameEl} src={src} title={title} sandbox={sandbox} referrerPolicy="no-referrer" onLoad={() => { setLoaded(true); onLoad?.() }}
        className={cn('block size-full bg-[#fff]', frame, !ready && 'invisible')} />
      {!ready && <PreviewLoading className={cn('absolute inset-0', frame)} />}
    </div>
  )
}

/** A preview on its way: the app's loading look (the mark and "Loading…", as on first open), in the middle of its box. */
export function PreviewLoading({ className }: { className?: string }) {
  return (
    <div role="status" data-preview-loading className={cn('flex size-full flex-col items-center justify-center gap-3 text-sm text-foreground-3', className)}>
      <InhouseMark size={28} />
      Loading…
    </div>
  )
}

/** The start of a text or code file, in a quiet mono block. */
export function CodeBlock({ text, className = '' }: { text: string; className?: string }) {
  return (
    <pre className={cn('m-0 overflow-hidden rounded-xl bg-muted px-3.5 py-3 font-mono text-2xs leading-[1.6] wrap-anywhere whitespace-pre-wrap text-foreground-2', className)}>{text}</pre>
  )
}

/** The same bars every time for one file. */
function bars(id: string, n: number): number[] {
  let x = [...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)
  return Array.from({ length: n }, () => { x = (x * 1664525 + 1013904223) >>> 0; return 0.18 + (x / 4294967296) * 0.82 })
}

const DURATION = 'tabular-nums absolute right-2 bottom-2 inline-flex h-5 items-center rounded-sm bg-overlay px-[7px] text-2xs font-strong text-overlay-foreground'

/** Video: its poster frame with a play button. Audio: a waveform. No real media is loaded. */
export function MediaFace({ file, fill, big }: { file: LibraryFile; /** Fills the box it's in (a gallery tile) instead of keeping a video's shape. */ fill?: boolean; big?: boolean }) {
  const shape = fill ? 'h-full' : 'aspect-video'
  const play = big ? 64 : 40
  if (file.media === 'video') {
    return (
      // content art: the poster placeholder behind a video frame
      <div className={cn('relative w-full overflow-hidden bg-[#e5e1d8]', shape)}>
        {file.poster && <img src={file.poster} alt="" className="block h-full w-full object-cover" />}
        <span aria-hidden="true" className="absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-overlay text-overlay-foreground" style={{ width: play, height: play }}>
          <Icon name="play_arrow" size={play * 0.55} fill />
        </span>
        <span className={DURATION}>{file.durationMs === undefined ? undefined : fmtMediaLength(file.durationMs, display())}</span>
      </div>
    )
  }
  const n = big ? 64 : 34
  return (
    // content art: a violet waveform
    <div className={cn('relative box-border flex w-full items-center justify-center bg-[#f1edf9] px-[14%]', big ? 'gap-1' : 'gap-[3px]', shape)}>
      {bars(file.id, n).map((h, i) => <i key={i} className={`max-w-[6px] flex-1 rounded-xs ${i < n * 0.34 ? 'bg-[#5b3aa8]' : 'bg-[#c9b9ec]'}`} style={{ height: `${h * (big ? 62 : 56)}%` }} />)}
      <span className={DURATION}>{file.durationMs === undefined ? undefined : fmtMediaLength(file.durationMs, display())}</span>
    </div>
  )
}

/** A recording on a gallery tile: its waveform and how long it plays, on a drawn sheet. */
export function AudioFace({ file }: { file: LibraryFile }) {
  return (
    <Paper className="px-[4.6cqw] pt-[5cqw]">
      <div className="flex h-[26cqw] items-center gap-[.8cqw]">
        {bars(file.id, 44).map((h, i) => <i key={i} className={cn('flex-1 rounded-full', i < 15 ? 'bg-brand' : 'bg-foreground/25')} style={{ height: `${h * 100}%` }} />)}
      </div>
      {file.durationMs !== undefined && <div className="mt-[2cqw] text-[3.5cqw] text-muted-foreground tabular-nums">{fmtMediaLength(file.durationMs, display())}</div>}
    </Paper>
  )
}

/** A table file, as rows. */
export function Sheet({ table }: { table: NonNullable<LibraryFile['table']> }) {
  return (
    <div className="w-full overflow-auto rounded-xl bg-paper px-6.5 py-5 shadow-sheet">
      <table className="w-full border-collapse text-base">
        <thead>
          <tr>{table.head.map(h => <th key={h} className="border-b border-paper-rule py-1.5 pr-4 text-left font-semibold whitespace-nowrap">{h}</th>)}</tr>
        </thead>
        <tbody>
          {table.rows.map((r, i) => (
            <tr key={i}>{r.map((c, k) => <td key={k} className="border-b border-paper-rule py-1.5 pr-4 whitespace-nowrap tabular-nums">{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
      <div className="pt-2.5 text-base text-muted-foreground">{table.total}</div>
    </div>
  )
}

// ---------- a gallery tile's preview ----------
// What sits in a gallery card's tile. A document is a sheet of paper cut off at the tile's foot, a picture fills the tile.
// Sheets the app draws a file's text on (Markdown, CSV, JSON, text, Excel, the fallback) take the paper tokens, so they
// go dark with light text in dark mode; a page, a PDF, a slide or a picture keeps its own colours, a step dimmer in dark
// (preview-dim). Sizes inside a sheet read off the sheet's own width (cqw), so a wider tile shows the same
// lines larger; a table stops growing at the size it has in the narrowest of three tiles, so its count always fits under it.

/** The sheet lifts a little when the card is hovered; never with reduced motion. */
const LIFT = 'transition duration-200 group-hover:-translate-y-1 group-hover:shadow-sheet-lift motion-reduce:transition-none motion-reduce:group-hover:translate-y-0'
/** Every tile's sheet: one size whatever the file is, its foot a little under the tile's, so a lifted sheet leaves no gap. */
const SHEET = 'absolute inset-x-7.5 top-9.5 -bottom-1 overflow-hidden rounded-t-lg shadow-sheet'

/** The paper the app draws a file's text on. `className` sets the inside (its padding), which reads off the sheet's width. */
function Paper({ className, children }: { className?: string; children?: React.ReactNode }) {
  return (
    <div aria-hidden="true" data-sheet="drawn" className={cn('@container bg-paper text-foreground', SHEET, LIFT)}>
      <div className={className}>{children}</div>
    </div>
  )
}

/** A count on the tile's corner: "4 pages", "12 slides". */
export function TilePill({ children }: { children: React.ReactNode }) {
  return <span className="absolute right-2.5 bottom-2.5 z-10 rounded-full bg-card px-2 py-1 text-2xs leading-none font-medium text-foreground-2 tabular-nums shadow-xs">{children}</span>
}
const count = (n: number, one: string, many: string) => `${fmtCount(n, display())} ${n === 1 ? one : many}`

/** A Markdown note, typeset: its top heading, smaller headings, paragraphs and list items. */
export function MarkdownFace({ text }: { text: string }) {
  const blocks = useMemo(() => mdBlocks(text, 12), [text])
  return (
    <Paper className="px-[4.6cqw] pt-[4cqw]">
      {blocks.map((b, i) => b.kind === 'h1'
        ? <div key={i} className="mb-[2cqw] text-[4.6cqw] leading-[1.4] font-semibold tracking-[-0.01em]">{b.text}</div>
        : b.kind === 'h2'
          ? <div key={i} className="mt-[2.5cqw] mb-[1cqw] text-[4cqw] leading-[1.3] font-semibold">{b.text}</div>
          : <div key={i} className={cn('text-[3.5cqw] leading-[1.45] text-muted-foreground', b.kind === 'li' ? 'relative ml-[3.2cqw] before:absolute before:top-[0.65em] before:-left-[2.4cqw] before:size-[1cqw] before:rounded-full before:bg-current' : 'mb-[1.6cqw]')}>{b.text}</div>)}
    </Paper>
  )
}

/** The most rows that leave room for the count under them. */
const ROWS_OVER_TOTAL = 4

/** A table's first rows under its header, and how much there is of it. Only the columns whose headers and numbers fit whole. */
export function TableFace({ head, rows, total }: { head: string[]; rows: string[][]; total?: string }) {
  const widths = useMemo(() => columnWidths(head, rows), [head, rows])
  const shown = head.slice(0, widths.length)
  const drawn = total === undefined ? rows : rows.slice(0, ROWS_OVER_TOTAL)
  // The rules end where the words do, so the outer cells have no padding on that side.
  const cell = 'truncate border-b border-paper-rule p-[min(1.3cqw,4px)] text-left tabular-nums first:pl-0 last:pr-0'
  return (
    <Paper className="px-[4.6cqw] pt-[min(3cqw,9px)]">
      <table className="w-full table-fixed border-collapse text-[min(3.3cqw,10px)] leading-[1.45]">
        <colgroup>{widths.map((w, c) => <col key={c} style={{ width: `${w}%` }} />)}</colgroup>
        <thead><tr>{shown.map((h, c) => <th key={c} className={cn(cell, 'font-semibold')}>{h}</th>)}</tr></thead>
        <tbody>{drawn.map((r, i) => <tr key={i}>{shown.map((_, c) => <td key={c} className={cell}>{r[c] ?? ''}</td>)}</tr>)}</tbody>
      </table>
      {total !== undefined && <div className="mt-[min(2.3cqw,7px)] text-[min(3.3cqw,10px)] text-muted-foreground">{total}</div>}
    </Paper>
  )
}

/** A CSV file's header and first rows, read from its text, with the file's row count when the whole file was read. */
export function CsvFace({ text, cut }: { text: string; cut: boolean }) {
  const t = useMemo(() => csvHead(text, cut, 9, 6), [text, cut])
  return <TableFace head={t.head} rows={t.rows} total={t.total === null ? undefined : count(t.total, 'row', 'rows')} />
}

/** JSON laid out and coloured (keys, strings, numbers), or any other code as written, in mono. */
export function CodeFace({ text, json }: { text: string; json: boolean }) {
  const shown = useMemo(() => cardLines(json ? prettyJson(text) : text, 16), [text, json])
  return (
    <Paper className="px-[4.6cqw] pt-[4cqw]">
      <pre className="m-0 font-mono text-[3.15cqw] leading-[1.6] whitespace-pre text-foreground">
        {json ? jsonTokens(shown).map((t, i) => t.kind === 'plain' ? t.text : <span key={i} data-tok={JSON_TOK[t.kind]}>{t.text}</span>) : shown}
      </pre>
    </Paper>
  )
}
const JSON_TOK = { key: 'function', string: 'string', literal: 'constant' } as const

/** Plain text on its paper, wrapped. */
export function TextFace({ text }: { text: string }) {
  return (
    <Paper className="px-[4.6cqw] pt-[4cqw]">
      <div className="text-[3.5cqw] leading-[1.5] wrap-anywhere whitespace-pre-wrap text-muted-foreground">{cardLines(text, 14)}</div>
    </Paper>
  )
}

/** A file with no preview of its own (Word, ZIP, any other type): its type's icon on a narrow sheet. */
export function IconFace({ type }: { type: string }) {
  return (
    <div aria-hidden="true" className={cn('absolute inset-x-[29%] top-[22%] -bottom-3 flex items-center justify-center rounded-t-lg bg-paper text-foreground-3 shadow-sheet', LIFT)}>
      <Icon name={typeIcon(type)} size={48} />
    </div>
  )
}

/** A chart's sheet: its title over its marks. */
export function ChartSheet({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <Paper className="px-[4.6cqw] pt-[4cqw]">
      {title !== undefined && <div className="truncate text-[3.8cqw] leading-[1.4] font-semibold">{title}</div>}
      {children}
    </Paper>
  )
}

/** A chart that can't be drawn, or whose file can't be read, says so on its sheet. */
export function NoChartFace({ words = "Couldn't draw this chart." }: { words?: string }) {
  return (
    <>
      <span className="sr-only">{words}</span>
      <Paper className="flex flex-col items-center gap-[2cqw] px-[4.6cqw] pt-[13cqw] text-center text-[3.5cqw] text-muted-foreground"><Icon name="monitoring" size={28} />{words}</Paper>
    </>
  )
}

/** A blank sheet while a preview is on its way (or before the card comes near the view). */
export function BlankFace() {
  return <div aria-hidden="true" className={cn('bg-paper', SHEET)} />
}

/** A picture on a card or a row: its small copy when it has one, else (or when that can't be had) the picture itself. */
export function SmallPicture({ file, ...img }: { file: LibraryFile; className: string; 'aria-hidden'?: 'true' }) {
  const [failed, setFailed] = useState<string>()
  const small = file.small !== undefined && file.small !== failed
  return <img src={small ? file.small : file.src} alt="" loading="lazy" onError={() => { if (small) setFailed(file.small); else checkRead(file.id) }} {...img} />
}

/** A picture filling the tile. Content art: a picture keeps its own colours, a step dimmer in dark. */
export function PictureFace({ file, contain }: { file: LibraryFile; contain: boolean }) {
  // A chart or drawing sits whole on its own white sheet; a photo fills the tile.
  if (contain) {
    return (
      <div aria-hidden="true" className={cn('flex items-center justify-center bg-[#fff] px-3.5 pt-3 pb-4 preview-dim', SHEET, LIFT)}>
        <SmallPicture file={file} className="block max-h-full max-w-full object-contain" />
      </div>
    )
  }
  return <SmallPicture file={file} aria-hidden="true" className="absolute inset-0 block size-full object-cover preview-dim" />
}

/** A page of its own (a PDF the app drew, or a document's first page): white paper, its own colours, dimmed in dark. */
export function PageFace({ children, pill }: { children: React.ReactNode; pill?: string }) {
  return (
    <>
      <div aria-hidden="true" data-sheet="own" className={cn('bg-[#fff] preview-dim', SHEET, LIFT)}>{children}</div>
      {pill && <TilePill>{pill}</TilePill>}
    </>
  )
}

/** A deck's first slide, the rest of the deck as a sheet behind it. */
export function SlideFace({ src, pill }: { src: string; pill?: string }) {
  return (
    <>
      <div aria-hidden="true" className="absolute inset-x-[21%] top-[15%] aspect-video scale-95 rounded-md bg-paper shadow-sheet" />
      <div aria-hidden="true" className={cn('absolute inset-x-[18%] top-[20%] aspect-video overflow-hidden rounded-md bg-[#fff] shadow-sheet preview-dim', LIFT)}>
        <img src={src} alt="" className="block size-full object-cover" />
      </div>
      {pill && <TilePill>{pill}</TilePill>}
    </>
  )
}

/** The width an HTML page is laid out at before it's drawn small: a desktop window. */
const PAGE_WIDTH = 1280
/** A miniature's sandbox: its own script only (see PageMini). */
export const MINI_SANDBOX = 'allow-scripts'

/**
 * An HTML page in miniature: the viewer's own frame and route (PageFrame), laid out at a desktop width and scaled down to
 * the sheet. It runs as soon as the card comes near the view, before anyone opened the file, so its sandbox is
 * `allow-scripts` alone: the page draws itself, but can't start a download, open a tab or send a form from a card nobody
 * clicked. It can't be used from the card either: no pointer reaches it, `inert` keeps it and everything in it out of the
 * tab order, and screen readers skip it (the card's name says what it is). With no status read to say the page can't be
 * had, a frame that errors or hasn't loaded by the deadline the other previews use gives up to the type's icon face
 * instead of keeping the loading look forever; the frame leaves then, so a page loading after the deadline stays on
 * the icon, the same giving its place up the drawn previews do.
 */
export function PageMini({ src, name, type }: { src: string; name: string; type: string }) {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // Keyed by its page, so a list read again with a new file object keeps this card's one frame and its wait.
  const [page, setPage] = useState<{ src: string; state: 'waiting' | 'loaded' | 'failed' }>({ src, state: 'waiting' })
  const state = page.src === src ? page.state : 'waiting'
  useEffect(() => {
    const timer = setTimeout(
      () => setPage(p => (p.src === src ? p.state : 'waiting') === 'waiting' ? { src, state: 'failed' } : p),
      PANEL_READ_DEADLINE_MS,
    )
    return () => clearTimeout(timer)
  }, [src])
  if (state === 'failed') return <IconFace type={type} />
  const settled = (next: 'loaded' | 'failed') => () =>
    setPage(p => (p.src === src ? p.state : 'waiting') === 'waiting' ? { src, state: next } : p)
  const k = size && size.w > 0 ? size.w / PAGE_WIDTH : 0
  return (
    <div ref={box} aria-hidden="true" inert className={cn('pointer-events-none bg-[#fff] preview-dim', SHEET, LIFT)}>
      {k > 0 && size && (
        <div className="origin-top-left" style={{ width: PAGE_WIDTH, height: size.h / k, transform: `scale(${k})` }}>
          <PageFrame src={src} title={`Miniature of ${name}`} phone={false} fill sandbox={MINI_SANDBOX} checkStatus={false} onLoad={settled('loaded')} onError={settled('failed')} />
        </div>
      )}
    </div>
  )
}
