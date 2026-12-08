// An Excel workbook in the side panel: a tab per sheet (hidden sheets left out), each a table of the cells as Excel
// shows them. SheetJS reads it in a worker (xlsx.worker.ts), its own chunk, so neither the parse nor the library touches
// the chat; the worker ends with the file.
import { useState } from 'react'
import { agent } from '../../../agent'
import { Skeleton } from '@/components/ui/skeleton'
import { Segmented } from '../../../ui'
import { sheetView } from './csv'
import { Centered, Failed, SheetTable } from './parts'
import { useRead } from './use-read'
import type { WorkbookSheet } from './xlsx-read'
import type { XlsxReply, XlsxRequest } from './xlsx.worker'
import { SHEET_COLUMNS_SHOWN, SHEET_ROWS_SHOWN } from './limits'

/** The largest workbook the panel reads (8 MiB, zipped): past it, the panel points to Download. */
export const WORKBOOK_BYTES_READ = 8 * 1024 * 1024

async function readWorkbookFile(fileId: string, signal: AbortSignal): Promise<WorkbookSheet[] | 'too-large'> {
  const { blob } = await agent.downloadFile(fileId)
  if (blob.size > WORKBOOK_BYTES_READ) return 'too-large'
  const data = await blob.arrayBuffer()
  const worker = new Worker(new URL('./xlsx.worker.ts', import.meta.url), { type: 'module', name: 'xlsx' })
  try {
    return await new Promise<WorkbookSheet[]>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      worker.onerror = e => reject(new Error(`The workbook reader stopped: ${e.message}`))
      worker.onmessage = (e: MessageEvent<XlsxReply>) => (e.data.ok ? resolve(e.data.sheets) : reject(new Error(e.data.error)))
      worker.postMessage({ data, keep: SHEET_ROWS_SHOWN, columns: SHEET_COLUMNS_SHOWN } satisfies XlsxRequest, [data])
    })
  } finally {
    worker.terminate()
  }
}

export default function Workbook({ fileId }: { fileId: string }) {
  const book = useRead(fileId, readWorkbookFile)
  const [picked, setPicked] = useState(0)
  if (book.state === 'loading') return <Skeleton aria-hidden="true" className="h-full w-full rounded-none" />
  if (book.state === 'failed') return <Failed what="sheet" />
  if (book.value === 'too-large') return <Centered>This workbook is too large to show here. Download it to open it.</Centered>
  const sheets = book.value
  if (sheets.length === 0) return <Centered>This workbook has no sheets to show.</Centered>
  const at = Math.min(picked, sheets.length - 1)
  const sheet = sheets[at]
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {sheets.length > 1 && (
        <div className="flex-none border-b border-divider px-3.5 py-2">
          <Segmented label="Sheet" value={String(at)} onChange={v => setPicked(Number(v))}
            options={sheets.map((s, i) => [String(i), s.name])} className="w-fit max-w-full" />
        </div>
      )}
      {sheet.table.total === 0
        ? <Centered>This sheet is empty.</Centered>
        : <SheetTable view={sheetView(sheet.table, { cut: false, columns: SHEET_COLUMNS_SHOWN })} />}
    </div>
  )
}
