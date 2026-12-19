// The chat's side panel (desktop): a file the agent saved, beside the conversation. A page in the Library's sandboxed
// frame (PageFrame, route 172: the same address, sandbox and no-network CSP the Library's viewer shows it with), a sheet
// as a table (a CSV here; an Excel workbook in Workbook.tsx), a PDF's pages (PdfView.tsx), or a Markdown, code, JSON or
// text file (TextView.tsx). Each of those three views is its own chunk, loaded with the first file of its kind. What
// opens and closes the panel is the store's (state/side-panel.ts); the panel itself loads with the first file it shows,
// outside Today's and the chat's first load.
// It is the right pane of the app's split (shell/split.tsx): edge to edge beside the page's column, one hairline between
// them, and a handle on that line resizes it (the width is kept in this browser, and the chat always keeps CHAT_MIN_WIDTH).
// Full screen covers the column, up to the sidebar; Escape outside the frame, or the same button, brings the chat back.
import { Suspense, lazy, useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { agent } from '../../../agent'
import { useUi } from '../../../state/store'
import { usePanelFull } from '../../../shell/panel-full'
import { XLSX_TYPE, panelKindOf } from '../../../state/side-panel'
import type { PanelFile } from '../../../state/side-panel'
import { Icon, IconButton } from '../../../ui'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { PageFrame, PreviewLoading } from '../../library/Previews'
import { downloadSaved, pdfName } from '../FileChip'
import { fileIcon, fileLine, fileType, typeTone } from '@/lib/file-meta'
import { parseCsv, sheetView } from './csv'
import type { SheetView } from './csv'
import { loadsFromOutside } from './outside'
import { Centered, Failed, SheetTable } from './parts'
import { useRead } from './use-read'
import { panelDownload } from './download'
import type { PanelSource } from './download'
import { PDF_BYTES_READ, SHEET_BYTES_READ, SHEET_COLUMNS_SHOWN, SHEET_ROWS_SHOWN } from './limits'

export const OUTSIDE_NOTE = 'This page tried to load something from the internet that Inhouse blocks.'

/** The page's saved text, read for the note only: whether it names an outside address it would load. */
async function readOutside(src: string, signal: AbortSignal): Promise<boolean> {
  const res = await fetch(src, { credentials: 'same-origin', signal })
  if (!res.ok) throw new Error(`The page answered ${res.status}.`)
  return loadsFromOutside(await res.text())
}

async function readSheet(fileId: string, _signal: AbortSignal, source: PanelSource): Promise<SheetView> {
  const { blob } = await panelDownload(fileId, source)
  const table = parseCsv(await blob.slice(0, SHEET_BYTES_READ).text(), SHEET_ROWS_SHOWN)
  return sheetView(table, { cut: blob.size > SHEET_BYTES_READ, columns: SHEET_COLUMNS_SHOWN })
}

function OutsideNote({ src }: { src: string }) {
  const outside = useRead(src, readOutside)
  if (outside.state !== 'ready' || !outside.value) return null
  return (
    <div role="note" data-outside-note className="flex flex-none items-center gap-2 border-b border-divider bg-accent px-4.5 py-2 text-sm text-foreground-3">
      <Icon name="block" size={16} className="flex-none" />
      <span className="min-w-0 flex-1">{OUTSIDE_NOTE}</span>
    </div>
  )
}

function Page({ file }: { file: PanelFile }) {
  const src = agent.filePreviewUrl(file.fileId)
  if (src === null) return <Failed what="page" />
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <OutsideNote src={src} />
      {/* Keyed by its address: the next file's page starts from its own placeholder. */}
      <div className="min-h-0 flex-1"><PageFrame key={src} src={src} title={`Preview of ${file.name}`} phone={false} fill /></div>
    </div>
  )
}

function Sheet({ file, source }: { file: PanelFile; source: PanelSource }) {
  const table = useRead(file.fileId, readSheet, source)
  if (table.state === 'loading') return <PreviewLoading />
  if (table.state === 'failed') return <Failed what="sheet" onRetry={table.retry} />
  return <div className="flex min-h-0 flex-1 flex-col"><SheetTable view={table.value} /></div>
}

const Workbook = lazy(() => import('./Workbook'))
const PdfView = lazy(() => import('./PdfView'))
const MarkdownView = lazy(() => import('./TextView').then(m => ({ default: m.MarkdownView })))
const CodeView = lazy(() => import('./TextView').then(m => ({ default: m.CodeView })))

/**
 * The view for the file's kind, keyed by the file so the next one starts from its own placeholder. A PDF past
 * PDF_BYTES_READ points to Download without being fetched.
 */
export function PanelView({ file, source = 'chat' }: { file: PanelFile; source?: PanelSource }) {
  const { fileId, name } = file
  switch (panelKindOf(file)) {
    case 'page': return <Page key={fileId} file={file} />
    case 'sheet': return file.contentType === XLSX_TYPE ? <Workbook key={fileId} fileId={fileId} source={source} /> : <Sheet key={fileId} file={file} source={source} />
    case 'pdf': return file.bytes > PDF_BYTES_READ
      ? <Centered>This PDF is too large to show here. Download it to open it.</Centered>
      : <PdfView key={fileId} fileId={fileId} name={name} source={source} />
    case 'slides': return <PdfView key={fileId} fileId={fileId} name={name} preview source={source} />
    case 'markdown': return <MarkdownView key={fileId} fileId={fileId} name={name} source={source} />
    case 'code': return <CodeView key={fileId} fileId={fileId} name={name} json={file.contentType === 'application/json'} source={source} />
    case null: return <Failed what="file" />
  }
}

/** Escape leaves full screen: the label says so. */
const EXIT_KEY = { label: 'Esc', aria: 'Escape' }

/** A deck's download choice: the format's tile, its name and when to pick it. */
function DownloadKind({ ext, name, hint }: { ext: string; name: string; hint: string }) {
  return (
    <span className="flex items-center gap-2.5">
      <span aria-hidden="true" className={cn('flex size-7 flex-none items-center justify-center rounded-md', typeTone(ext))}>
        <Icon name={ext === 'PDF' ? 'picture_as_pdf' : 'description'} size={16} />
      </span>
      <span className="flex flex-col">
        <span>{name}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </span>
    </span>
  )
}

export function SidePanel({ file }: { file: PanelFile }) {
  const [busy, setBusy] = useState<'file' | 'preview' | null>(null)
  // At full screen by choice, or because the window has no room for the split (`forced`: no way back but Close).
  const { full, forced } = usePanelFull()
  const { setPanelFull, closeSidePanel } = useUi.getState()
  // A deck shows its PDF preview, and offers it as a download beside the deck itself.
  const deck = panelKindOf(file) === 'slides'
  const download = async (what: 'file' | 'preview') => {
    setBusy(what)
    try { await (what === 'preview' ? downloadSaved(file.fileId, pdfName(file.name), { preview: true }) : downloadSaved(file.fileId, file.name)) } finally { setBusy(null) }
  }
  // Escape leaves full screen, unless a window or a menu over it takes its own Escape. A key pressed inside the page's
  // frame stays in the frame, so the page keeps Escape for itself.
  useEffect(() => {
    if (!full || forced) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (e.target instanceof Element && e.target.closest('[role=dialog],[role=alertdialog],[role=menu],[role=listbox]')) return
      setPanelFull(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [full, forced, setPanelFull])
  // It fills its pane; at full screen it spans from the sidebar to the window's edge.
  return (
    <section aria-label={`File: ${file.name}`} data-side-panel data-full={full || undefined} data-surface="window"
      className={cn('flex h-full min-h-0 w-full flex-col bg-card pt-2', full && 'fixed inset-y-0 w-auto right-0 left-(--app-side-offset) z-panel border-l border-divider')}>
      {/* The file as its card in the chat shows it (the type's tile, the name, its kind and size), then its actions as
          soft keys. Close stands a hairline apart from the two that act on the file. */}
      <div data-panel-header className="flex h-14.5 flex-none items-center gap-2.5 border-b border-divider pr-3 pl-4">
        <span aria-hidden="true" className={cn('flex size-8 flex-none items-center justify-center rounded-lg', typeTone(fileType(file.name)))}>
          <Icon name={fileIcon(file.name)} size={18} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm leading-tight font-semibold">{file.name}</span>
          <span data-panel-file-line className="truncate text-xs leading-tight text-muted-foreground">{fileLine(file.name, file.contentType, file.bytes, deck ? { previewPages: file.previewPages, live: false } : undefined)}</span>
        </div>
        <div className="flex flex-none items-center gap-1.5">
          {!forced && (
            <IconButton icon={full ? 'corners_in' : 'corners_out'} label={full ? 'Exit full screen' : 'Full screen'} variant="key" size={18}
              shortcut={full ? EXIT_KEY : undefined} onClick={() => setPanelFull(!full)} />
          )}
          {/* One download key in the row: a deck's two formats (the deck and its PDF) sit in its menu. */}
          {deck ? (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                {/* Never disabled: a menu closing after a pick gives focus back to its button, and a disabled one can't take
                    it, so focus would fall to the page. The items wait instead. */}
                <IconButton icon="download_tray" label="Download" variant="key" size={18} aria-busy={busy !== null || undefined} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" collisionPadding={16} aria-label="Download" className="min-w-60 border-input">
                <DropdownMenuItem aria-label="Download PowerPoint" disabled={busy !== null} onSelect={() => { void download('file') }}><DownloadKind ext="PPTX" name="PowerPoint" hint="Edit in PowerPoint or Keynote" /></DropdownMenuItem>
                <DropdownMenuItem aria-label="Download PDF" disabled={busy !== null} onSelect={() => { void download('preview') }}><DownloadKind ext="PDF" name="PDF" hint="Read or print anywhere" /></DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <IconButton icon="download_tray" label={`Download ${file.name}`} tip="Download" variant="key" size={18} disabled={busy !== null}
              aria-busy={busy === 'file' || undefined} onClick={() => { void download('file') }} />
          )}
          <span aria-hidden="true" className="mx-0.5 h-4.5 w-px bg-divider" />
          <IconButton icon="close_x" label="Close" tip={false} variant="key" size={18} onClick={closeSidePanel} />
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        <Suspense fallback={<PreviewLoading />}><PanelView file={file} /></Suspense>
      </div>
    </section>
  )
}
