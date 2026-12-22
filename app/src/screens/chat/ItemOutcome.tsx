// What became of one item of a batch, under its row: its outcome, and while it needs a check the answers that settle it. The
// batch's full list (BatchSheet) and a whole fix's opened step draw the same one.
import type { ActionItem, ActionResolution } from '../../agent/types'
import { NEEDS_CHECK } from '../../../shared/contract/action-states'
import { cn } from '@/lib/utils'
import { ResolveAnswers } from './ResolveAnswers'
import { itemStatus } from './ask-card'

/** `answers`: this person may settle it. `partDone`: all that is unclear of its batch was partly done, so it only waits to be seen. */
export function ItemOutcome({ item, answers, disabled, tap, partDone = false, onResolve }: {
  item: ActionItem; answers: boolean; disabled: boolean; tap?: string; partDone?: boolean; onResolve: (outcome: ActionResolution) => void
}) {
  const part = item.partDone === true || (partDone && item.state === NEEDS_CHECK)
  const status = part ? 'Partly done' : itemStatus(item)
  return (
    <>
      {status && (
        <div className={cn('mt-0.5 text-xs wrap-anywhere', part || item.state === 'failed' || item.state === NEEDS_CHECK ? 'font-medium text-warning-text' : 'text-muted-foreground')}>
          {item.result ? `${status}. ${item.result}` : status}
        </div>
      )}
      {answers && item.state === NEEDS_CHECK && <ResolveAnswers of={item.row.ref || item.line} seenOnly={part} disabled={disabled} tap={tap} onResolve={onResolve} />}
    </>
  )
}
