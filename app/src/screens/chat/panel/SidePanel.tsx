// The chat's side panel (desktop): a page the agent saved in the Library's sandboxed frame (PageFrame, route 172: the
// same address, sandbox and no-network CSP the Library's viewer shows it with, nothing more), or a sheet as a table.
// What opens and closes it is the store's (state/side-panel.ts). It loads with the first file it shows, outside
// Today's and the chat's first load.
// It is the right half of a split: edge to edge beside the page's column (App's slot), one hairline between them, and a
// handle on that line resizes it (the width is kept in this browser, and the chat always keeps CHAT_MIN_WIDTH). Full
// screen covers the column, up to the sidebar; Escape outside the frame, or the same button, brings the chat back.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { cn } from '@/lib/utils'
import { agent } from '../../../agent'
import { Skeleton } from '@/components/ui/skeleton'
import { useUi } from '../../../state/store'
import { panelKind } from '../../../state/side-panel'
import type { PanelFile } from '../../../state/side-panel'
import { Icon, IconButton, ResizeHandle } from '../../../ui'
import { CHAT_MIN_WIDTH, SIDE_PANEL_WIDTH, clampWidth, readWidth, saveWidth } from '../../../state/pane-width'
import { PageFrame } from '../../library/Previews'
import { downloadSaved } from '../FileChip'
import { parseCsv, sheetView } from './csv'
import type { SheetView } from './csv'
import { loadsFromOutside } from './outside'

/** The most rows a sheet shows, its header included: past it, the panel says how many there are and points to Download. */
export const SHEET_ROWS_SHOWN = 501
/** The most columns a sheet shows: past it, the panel says how many there are. */
export const SHEET_COLUMNS_SHOWN = 50
/** The most of a sheet's file the panel reads (2 MiB): a larger one shows its first rows and points to Download. */
export const SHEET_BYTES_READ = 2 * 1024 * 1024

export const OUTSIDE_NOTE = 'This page tried to load something from the internet, which Inhouse blocks.'

type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'failed' }

/** Reads `read(key)` once per key; a read that settles after the panel moved on is dropped. `read` is a module function. */
function useRead<T>(key: string, read: (key: string, signal: AbortSignal) => Promise<T>): Load<T> {
  const [got, setGot] = useState<{ key: string; load: Load<T> }>({ key, load: { state: 'loading' } })
  useEffect(() => {
    const ctl = new AbortController()
    read(key, ctl.signal).then(
      value => { if (!ctl.signal.aborted) setGot({ key, load: { state: 'ready', value } }) },
      e => {
        if (ctl.signal.aborted) return
        console.warn('Inhouse: could not read a file for the side panel.', e)
        setGot({ key, load: { state: 'failed' } })
      },
    )
    return () => ctl.abort()
  }, [key, read])
  return got.key === key ? got.load : { state: 'loading' }
}

/** The page's saved text, read for the note only: whether it names an outside address it would load. */
async function readOutside(src: string, signal: AbortSignal): Promise<boolean> {
  const res = await fetch(src, { credentials: 'same-origin', signal })
  if (!res.ok) throw new Error(`The page answered ${res.status}.`)
  return loadsFromOutside(await res.text())
}

async function readSheet(fileId: string): Promise<SheetView> {
  const { blob } = await agent.downloadFile(fileId)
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

function Sheet({ file }: { file: PanelFile }) {
  const table = useRead(file.fileId, readSheet)
  if (table.state === 'loading') return <Skeleton aria-hidden="true" className="h-full w-full rounded-none" />
  if (table.state === 'failed') return <Failed what="sheet" />
  const { head, rows, note } = table.value
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-sm">
          <thead className="sticky top-0">
            <tr>{head.map((h, i) => <th key={i} scope="col" className="mono-label border-b border-divider bg-muted px-3.5 py-2.5 text-left font-medium whitespace-nowrap">{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r, i) => <tr key={i}>{r.map((c, k) => <td key={k} className="border-b border-divider px-3.5 py-2.25 whitespace-nowrap tabular-nums">{c}</td>)}</tr>)}
          </tbody>
        </table>
      </div>
      <p className="m-0 flex-none border-t border-divider px-4.5 py-2.5 text-xs text-muted-foreground">{note}</p>
    </div>
  )
}

function Failed({ what }: { what: 'page' | 'sheet' }) {
  return (
    <div role="status" className="flex h-full w-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
      Couldn&apos;t load the {what}. Download it instead.
    </div>
  )
}

const PANEL_ID = 'side-panel'

/**
 * The room the split has: the page's column and the panel together. Measured as they change (a window resize, the
 * sidebar's width, a drag); not while the panel is at full screen, where it covers the column. Null before the first.
 */
function useRoom(panel: RefObject<HTMLElement | null>): number | null {
  const [room, setRoom] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = panel.current
    const column = document.querySelector<HTMLElement>('[data-page-column]')
    if (!el || !column) throw new Error('The side panel shows beside the page column, which is missing.')
    const measure = () => { if (el.dataset.full === undefined) setRoom(column.offsetWidth + el.offsetWidth) }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(column)
    ro.observe(el)
    return () => ro.disconnect()
  }, [panel])
  return room
}

export function SidePanel({ file }: { file: PanelFile }) {
  const [busy, setBusy] = useState(false)
  const full = useUi(s => s.panelFull)
  const { setPanelFull, closeSidePanel } = useUi.getState()
  const [width, setWidth] = useState(() => readWidth(SIDE_PANEL_WIDTH))
  const panel = useRef<HTMLElement>(null)
  const room = useRoom(panel)
  // The chat keeps its room first; in a window too narrow for both, the panel keeps its own least width.
  const max = Math.max(SIDE_PANEL_WIDTH.min, Math.min(SIDE_PANEL_WIDTH.max, (room ?? Infinity) - CHAT_MIN_WIDTH))
  const shown = clampWidth(width, SIDE_PANEL_WIDTH.min, max)
  const kind = panelKind(file.contentType)
  const download = async () => {
    setBusy(true)
    try { await downloadSaved(file.fileId, file.name) } finally { setBusy(false) }
  }
  // Escape leaves full screen, unless a window or a menu over it takes its own Escape. A key pressed inside the page's
  // frame stays in the frame, so the page keeps Escape for itself.
  useEffect(() => {
    if (!full) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (e.target instanceof Element && e.target.closest('[role=dialog],[role=alertdialog],[role=menu],[role=listbox]')) return
      setPanelFull(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [full, setPanelFull])
  return (
    <>
      {!full && (
        <ResizeHandle label="Resize panel" controls={PANEL_ID} width={shown} min={SIDE_PANEL_WIDTH.min} max={max} side="right"
          onResize={setWidth} onDone={w => saveWidth(SIDE_PANEL_WIDTH, w)} className="z-raised" />
      )}
      {/* Its width is the person's (data, so an inline style); at full screen it spans from the sidebar to the window's edge. */}
      <section ref={panel} id={PANEL_ID} aria-label={`File: ${file.name}`} data-side-panel data-full={full || undefined} data-surface="window"
        style={full ? undefined : { width: shown }}
        className={cn('flex min-h-0 flex-none flex-col border-l border-divider bg-card pt-2', full && 'fixed inset-y-0 right-0 left-(--app-side-offset) z-panel')}>
        <div className="flex h-14.5 flex-none items-center gap-1 border-b border-divider pr-3 pl-4.5">
          <span className="min-w-0 flex-1 truncate text-md font-semibold">{file.name}</span>
          <IconButton icon={full ? 'close_fullscreen' : 'open_in_full'} label={full ? 'Exit full screen' : 'Full screen'} size={18}
            onClick={() => setPanelFull(!full)} />
          <IconButton icon="download" label={`Download ${file.name}`} disabled={busy} aria-busy={busy || undefined} onClick={() => { void download() }} />
          <IconButton icon="close" label="Close" onClick={closeSidePanel} />
        </div>
        <div className="flex min-h-0 flex-1 flex-col">
          {kind === 'page' ? <Page key={file.fileId} file={file} /> : <Sheet key={file.fileId} file={file} />}
        </div>
      </section>
    </>
  )
}
