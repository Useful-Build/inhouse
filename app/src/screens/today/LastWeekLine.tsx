// Monday's line on Today, with the way to Results (last-week.ts reads it).
import { useUi } from '../../state/store'
import { Icon } from '../../ui'
import { cn } from '@/lib/utils'
import type { LastWeek } from './last-week'

/** The line, or its room while it's read, so the cards don't move when it lands. */
export function LastWeekLine({ week, className }: { week: LastWeek | null | undefined; className?: string }) {
  const { go, patch } = useUi.getState()
  if (week === null) return null
  if (week === undefined) return <div aria-hidden="true" className={cn('h-7', className)} />
  return (
    <div data-last-week className={cn('flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground', className)}>
      <Icon name="summarize" size={16} className="flex-none" />
      <span>{week.text}</span>
      <button type="button" onClick={() => { patch({ resultsPeriod: week.period }); go('results') }}
        className="rounded-sm font-semibold whitespace-nowrap text-foreground underline decoration-border-strong underline-offset-3 transition-colors hover:decoration-current">Open Results</button>
    </div>
  )
}
