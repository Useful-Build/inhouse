// What the side panel's views share: the table a sheet shows, the line under a view, and the message when a file can't
// be shown. Reading a file is use-read.ts.
import type { ReactNode } from 'react'
import { Button } from '../../../ui'
import type { SheetView } from './csv'

/** A file the panel couldn't show. `onRetry`, for a read that failed: Try again reads it again (a file that can't be opened has none). */
export function Failed({ what, onRetry }: { what: 'page' | 'sheet' | 'PDF' | 'file' | 'slides'; onRetry?: () => void }) {
  const download = what === 'slides' ? 'the deck' : 'it'
  if (!onRetry) return <Centered>Couldn&apos;t load the {what}. Download {download} instead.</Centered>
  return (
    <Centered>
      <span className="flex flex-col items-center gap-3">
        <span>Couldn&apos;t load the {what}. Try again, or download {download} instead.</span>
        <Button variant="outline" size="sm" onClick={onRetry}>Try again</Button>
      </span>
    </Centered>
  )
}

/** A short message in the middle of the panel (a file that can't be shown, an empty sheet). */
export function Centered({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex h-full w-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  )
}

/** The quiet line under a view: a row count, or what was left out and that Download has it all. */
export function PanelNote({ children }: { children: ReactNode }) {
  return <p data-panel-note className="m-0 flex-none border-t border-divider px-4.5 py-3 text-center text-xs text-muted-foreground">{children}</p>
}

export function SheetTable({ view }: { view: SheetView }) {
  const { head, rows, note } = view
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col px-4.5 pt-1 pb-4.5">
        <div className="min-h-0 overflow-auto rounded-xl border border-border">
          <table className="w-full border-collapse text-sm">
            <thead className="sticky top-0">
              <tr>{head.map((h, i) => <th key={i} scope="col" className="bg-paper-head px-3.5 py-2.5 text-left font-medium whitespace-nowrap text-foreground-3">{h}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r, i) => <tr key={i}>{r.map((c, k) => <td key={k} className="border-t border-divider px-3.5 py-2.25 whitespace-nowrap tabular-nums">{c}</td>)}</tr>)}
            </tbody>
          </table>
        </div>
      </div>
      <PanelNote>{note}</PanelNote>
    </>
  )
}
