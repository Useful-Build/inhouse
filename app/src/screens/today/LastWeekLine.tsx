// Monday's line on Today, with the way to Results (last-week.ts reads it). It sits in the date's row, which has the room, so
// it takes none from the cards and nothing moves when it lands.
import { useUi } from '../../state/store'
import type { LastWeek } from './last-week'

export function LastWeekLine({ week }: { week: LastWeek }) {
  const { go, patch } = useUi.getState()
  return (
    <div data-last-week className="flex flex-wrap items-baseline gap-x-2 text-sm text-muted-foreground">
      <span>{week.text}</span>
      <button type="button" onClick={() => { patch({ resultsPeriod: week.period }); go('results') }}
        className="rounded-sm font-semibold whitespace-nowrap text-foreground underline decoration-border-strong underline-offset-3 transition-colors hover:decoration-current">Open Results</button>
    </div>
  )
}
