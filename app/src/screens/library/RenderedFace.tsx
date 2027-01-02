// A gallery card's preview that has to be drawn from the file itself: a PDF's first page, a deck's first slide (from the
// PDF the runner made of it, route 174) or a workbook's first rows. Its own chunk, loaded only when such a card comes near
// the view, so PDF.js and the workbook reader never load with the Library. Two files are read at a time, whatever the
// page holds, and a file drawn once is kept for the visit, so scrolling back or switching views costs nothing. A file
// that can't be read (too large, a password, no deck preview, refused, no answer in time) shows its type's icon instead.
import { useEffect, useState } from 'react'
import type { LibraryFile } from '../../agent'
import { agent } from '../../agent'
import { AgentError } from '../../agent/types'
import { NOT_FOUND } from '../../../shared/contract/error-codes'
import { sizeBytes } from '../../lib/file-meta'
import { PANEL_READ_DEADLINE_MS } from '../chat/panel/limits'
import { pdfjs, PDF_OPTIONS } from '../chat/panel/pdfjs'
import { readWorkbookBlob, startXlsxReader } from '../chat/panel/xlsx-run'
import { checkRead } from './check-read'
import { BlankFace, IconFace, PageFace, SlideFace, TableFace } from './Previews'
import { turns } from './in-turn'

export type RenderedKind = 'pdf' | 'slides' | 'sheet'

type Drawn =
  | { kind: 'pdf' | 'slides'; src: string; pages: number }
  | { kind: 'sheet'; head: string[]; rows: string[][]; sheets: number }
  | { kind: 'none' }

/** The largest PDF a card reads (8 MiB); a workbook's cap is the side panel's (xlsx-run.ts). */
const CARD_PDF_BYTES = 8 * 1024 * 1024
/** How wide a page or slide is drawn, in pixels: sharp on a tile at twice the pixel density. */
const DRAW_WIDTH = 640
/** Files read at once, across every card on the page. */
const AT_ONCE = 2

// A preview gets as long as the side panel gives a file: a read that hangs past it gives its place back.
const inTurn = turns(AT_ONCE, PANEL_READ_DEADLINE_MS)

/** Drawn files, by id, revision and kind, for the visit. */
const drawn = new Map<string, Drawn>()

/** What drawing a card reads of its file: its id and size, nothing that changes when the Library list is read again. */
type CardFile = Pick<LibraryFile, 'id' | 'size'>

async function fetchFile(file: CardFile, signal: AbortSignal): Promise<Blob | null> {
  const url = agent.fileDownloadUrl(file.id)
  if (url === null) return null
  const res = await fetch(url, { credentials: 'same-origin', signal })
  if (!res.ok) { void res.body?.cancel(); throw new Error(`The Library answered ${res.status} for a card's file.`) }
  return res.blob()
}

async function firstPage(blob: Blob): Promise<{ src: string; pages: number }> {
  const task = pdfjs.getDocument({ ...PDF_OPTIONS, data: new Uint8Array(await blob.arrayBuffer()) })
  try {
    const doc = await task.promise
    const page = await doc.getPage(1)
    const viewport = page.getViewport({ scale: DRAW_WIDTH / page.getViewport({ scale: 1 }).width })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    await page.render({ canvas, viewport }).promise
    // A data: picture is allowed by the app's img-src 'self' data: CSP; a blob: URL is blocked and leaves the card blank.
    return { src: canvas.toDataURL('image/png'), pages: doc.numPages }
  } finally {
    void task.destroy()
  }
}

async function draw(file: CardFile, kind: RenderedKind, signal: AbortSignal): Promise<Drawn> {
  if (kind === 'slides') {
    // Only a deck a task saved has a preview; an uploaded one (or one the runner couldn't convert) is refused, as 404.
    const { blob } = await agent.downloadFile(file.id, { preview: true })
    return { kind, ...(await firstPage(blob)) }
  }
  if (kind === 'pdf' && sizeBytes(file.size) > CARD_PDF_BYTES) return { kind: 'none' }
  const blob = await fetchFile(file, signal)
  if (blob === null) return { kind: 'none' }
  if (kind === 'pdf') return { kind, ...(await firstPage(blob)) }
  const sheets = await readWorkbookBlob(blob, startXlsxReader, signal, { keep: 10, columns: 6 })
  if (sheets === 'too-large' || sheets.length === 0 || sheets[0].table.total === 0) return { kind: 'none' }
  const [head = [], ...rows] = sheets[0].table.rows
  return { kind, head, rows: rows.slice(0, 9), sheets: sheets.length }
}

export default function RenderedFace({ file, kind }: { file: LibraryFile; kind: RenderedKind }) {
  const key = `${kind}:${file.id}:${file.rev}`
  const [got, setGot] = useState<{ key: string; face: Drawn } | null>(null)
  // Each read of the Library list hands the card a new file object: the draw depends on what names the file (its id,
  // revision and size), so a list read again never cuts a preview on its way and starts it over.
  const { id, size } = file
  useEffect(() => {
    if (drawn.has(key)) return
    const ctl = new AbortController()
    inTurn(() => draw({ id, size }, kind, ctl.signal), ctl.signal).then(
      face => { drawn.set(key, face); if (!ctl.signal.aborted) setGot({ key, face }) },
      (e: unknown) => {
        if (ctl.signal.aborted) return
        const face: Drawn = { kind: 'none' }
        // A deck with no preview (an upload, or one the runner couldn't convert) is expected: kept, and not a fault. Anything
        // else isn't kept: a file that couldn't be had now (offline, signed out) is tried again the next time its card shows.
        if (e instanceof AgentError && e.code === NOT_FOUND) drawn.set(key, face)
        else {
          console.warn(`Inhouse: could not draw a gallery card's ${kind} preview.`, e)
          checkRead(id)
        }
        setGot({ key, face })
      },
    )
    return () => ctl.abort()
  }, [key, id, size, kind])
  const face = got?.key === key ? got.face : drawn.get(key) ?? null
  if (face === null) return <BlankFace />
  if (face.kind === 'none') return <IconFace type={file.type} />
  if (face.kind === 'sheet') return <TableFace head={face.head} rows={face.rows} total={`${face.sheets} ${face.sheets === 1 ? 'sheet' : 'sheets'}`} />
  const pill = `${face.pages} ${kind === 'slides' ? (face.pages === 1 ? 'slide' : 'slides') : face.pages === 1 ? 'page' : 'pages'}`
  return face.kind === 'slides'
    ? <SlideFace src={face.src} pill={pill} />
    : <PageFace pill={pill}><img src={face.src} alt="" className="block w-full" /></PageFace>
}
