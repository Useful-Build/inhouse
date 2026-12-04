// What a page shows in place of one list that isn't ready (U-03, U-06): a quiet skeleton while it is read, "Couldn't load"
// with Retry when the read failed, and one plain line when the Inhouse team's client didn't read it. A page's own empty
// words show only once its list is ready and empty: a list being read, or one that failed, is never "nothing here".
import type { AgentErrorCode } from '../agent/types'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from './index'
import { LoadError } from './retry'

export type ListGateState = 'loading' | 'error' | 'ready' | 'not-read'

/** The skeleton of a list being read: `rows` rows, and a hidden status line a screen reader hears once. */
export function ListLoading({ rows = 3, className }: { rows?: number; className?: string }) {
  return (
    <div role="status" data-list-loading className={className ?? 'mt-6 flex flex-col gap-2.5'}>
      <span className="sr-only">Loading</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} aria-hidden="true" className="box-border flex flex-col gap-2 rounded-2xl border border-border bg-card px-5 py-4">
          <Skeleton className="h-3.5 w-2/5 animate-none rounded-sm bg-fill-hover" />
          <Skeleton className="h-2.5 w-3/5 animate-none rounded-sm" />
        </div>
      ))}
    </div>
  )
}

export const NOT_READ_TEXT = 'Not shown. Reading this needs support access from the brand.'

/** The Inhouse team's line for a list it didn't read (U-06). Load reads it when a support grant is live. */
export function NotRead({ onLoad }: { onLoad?: () => void }) {
  return (
    <div data-not-read className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-2xl border border-border bg-card px-5.5 py-4">
      <p className="m-0 min-w-0 grow basis-60 text-base text-foreground-2">{NOT_READ_TEXT}</p>
      {onLoad && <Button variant="outline" size="lg" onClick={onLoad}>Load</Button>}
    </div>
  )
}

/**
 * The list's state first: its skeleton, its error or the not-read line; `children` (the page's empty words, or the list)
 * only when it is ready. `what` names the list in the error ("Couldn't load your skills.").
 */
export function ListGate({ state, what, error, onRetry, onLoad, rows, children }: {
  state: ListGateState; what: string; error?: AgentErrorCode; onRetry: () => void; onLoad?: () => void; rows?: number; children?: React.ReactNode
}) {
  if (state === 'loading') return <ListLoading rows={rows} />
  if (state === 'error') return <LoadError what={what} error={error} onRetry={onRetry} />
  if (state === 'not-read') return <NotRead onLoad={onLoad} />
  return <>{children}</>
}
