// What a page shows in place of one list that isn't ready (U-03, U-06): a quiet skeleton while it is read, "Couldn't load"
// with Retry when the read failed. A page's own empty words show only once its list is ready and empty: a list being read,
// or one that failed, is never "nothing here".
import type { AgentErrorCode } from '../agent/types'
import { Skeleton } from '@/components/ui/skeleton'
import { LoadError } from './retry'

export type ListGateState = 'loading' | 'error' | 'ready'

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

/**
 * The list's state first: its skeleton or its error; `children` (the page's empty words, or the list)
 * only when it is ready. `what` names the list in the error ("Couldn't load your skills.").
 */
export function ListGate({ state, what, error, onRetry, rows, children }: {
  state: ListGateState; what: string; error?: AgentErrorCode; onRetry: () => void; rows?: number; children?: React.ReactNode
}) {
  if (state === 'loading') return <ListLoading rows={rows} />
  if (state === 'error') return <LoadError what={what} error={error} onRetry={onRetry} />
  return <>{children}</>
}
