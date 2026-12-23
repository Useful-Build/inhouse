// What became of one item of a batch, under its row: its outcome, and while it needs a check the answers that settle it. The
// batch's full list (BatchSheet) and a whole fix's opened step draw the same one.
import type { ActionItem, ActionResolution } from '../../agent/types'
import { NEEDS_CHECK } from '../../../shared/contract/action-states'
import { cn } from '@/lib/utils'
import { ResolveAnswers } from './ResolveAnswers'
import { itemOutcome } from './ask-card'

/** `answers`: this person may settle it. */
export function ItemOutcome({ item, answers, disabled, tap, onResolve }: {
  item: ActionItem; answers: boolean; disabled: boolean; tap?: string; onResolve: (outcome: ActionResolution) => void
}) {
  const part = item.partDone === true
  const outcome = itemOutcome(item)
  return (
    <>
      {outcome && (
        <div className={cn('mt-0.5 text-xs wrap-anywhere', part || item.state === 'failed' || item.state === NEEDS_CHECK ? 'font-medium text-warning-text' : 'text-muted-foreground')}>
          {outcome}
        </div>
      )}
      {answers && item.state === NEEDS_CHECK && <ResolveAnswers of={item.row.ref || item.line} seenOnly={part} disabled={disabled} tap={tap} onResolve={onResolve} />}
    </>
  )
}
