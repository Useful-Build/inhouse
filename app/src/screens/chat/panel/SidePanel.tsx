// The chat's side panel (desktop): a page the agent saved in the Library's sandboxed frame (PageFrame, route 172: the
// same address, sandbox and no-network CSP the Library's viewer shows it with, nothing more), or a sheet as a table.
// What opens and closes it is the store's (state/side-panel.ts). It loads with the first file it shows, outside
// Today's and the chat's first load.
import { useEffect, useState } from 'react'
import { agent } from '../../../agent'
import { Skeleton } from '@/components/ui/skeleton'
import { useUi } from '../../../state/store'
import { panelKind } from '../../../state/side-panel'
import type { PanelFile } from '../../../state/side-panel'
import { Icon, IconButton } from '../../../ui'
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
    <div role="note" data-outside-note className="flex items-center gap-2 rounded-xl bg-accent px-3 py-2 text-sm text-foreground-3">
      <Icon name="block" size={16} className="flex-none" />
      <span className="min-w-0 flex-1">{OUTSIDE_NOTE}</span>
    </div>
  )
}

function Page({ file }: { file: PanelFile }) {
  const src = agent.filePreviewUrl(file.fileId)
  if (src === null) return <Failed what="page" />
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      <OutsideNote src={src} />
      {/* Keyed by its address: the next file's page starts from its own placeholder. */}
      <div className="min-h-0 flex-1"><PageFrame key={src} src={src} title={`Preview of ${file.name}`} phone={false} fill /></div>
    </div>
  )
}

function Sheet({ file }: { file: PanelFile }) {
  const table = useRead(file.fileId, readSheet)
  if (table.state === 'loading') return <Skeleton aria-hidden="true" className="h-full w-full rounded-lg" />
  if (table.state === 'failed') return <Failed what="sheet" />
  const { head, rows, note } = table.value
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-card">
        <table className="w-full border-collapse text-sm">
          <thead className="sticky top-0">
            <tr>{head.map((h, i) => <th key={i} scope="col" className="mono-label border-b border-divider bg-muted px-3.5 py-2.5 text-left font-medium whitespace-nowrap">{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r, i) => <tr key={i}>{r.map((c, k) => <td key={k} className="border-b border-divider px-3.5 py-2.25 whitespace-nowrap tabular-nums">{c}</td>)}</tr>)}
          </tbody>
        </table>
      </div>
      <p className="m-0 text-xs text-muted-foreground">{note}</p>
    </div>
  )
}

function Failed({ what }: { what: 'page' | 'sheet' }) {
  return (
    <div role="status" className="flex h-full w-full items-center justify-center rounded-lg border border-border bg-card px-6 text-center text-sm text-muted-foreground">
      Couldn&apos;t load the {what}. Download it instead.
    </div>
  )
}

export function SidePanel({ file }: { file: PanelFile }) {
  const [busy, setBusy] = useState(false)
  const kind = panelKind(file.contentType)
  const download = async () => {
    setBusy(true)
    try { await downloadSaved(file.fileId, file.name) } finally { setBusy(false) }
  }
  return (
    <section aria-label={`File: ${file.name}`} data-side-panel data-surface="window"
      className="my-2.5 mr-2.5 flex w-2/5 max-w-problem-panel min-w-96 flex-none flex-col overflow-hidden rounded-2xl border border-border bg-window-surface">
      <div className="flex items-center gap-1 border-b border-divider py-2.5 pr-2.5 pl-4.5">
        <span className="min-w-0 flex-1 truncate text-md font-semibold">{file.name}</span>
        <IconButton icon="download" label={`Download ${file.name}`} disabled={busy} aria-busy={busy || undefined} onClick={() => { void download() }} />
        <IconButton icon="close" label="Close" onClick={() => useUi.getState().closeSidePanel()} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col p-3.5">
        {kind === 'page' ? <Page key={file.fileId} file={file} /> : <Sheet key={file.fileId} file={file} />}
      </div>
    </section>
  )
}
