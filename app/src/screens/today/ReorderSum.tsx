// The back of a card to reorder: the sum behind it, a line each in the order it's worked out (shared/reorder.ts gives the
// lines and words). Loaded with the first such card, outside Today's first load.
import type { Problem } from '../../agent'
import { reorderSteps } from '../../../shared/reorder'
import { calendarOf, cardWords, daysBefore, fmtNearDay, fmtTime } from '../../lib/format'
import { display, nowOf } from '../../state/display'
import { cn } from '@/lib/utils'

/** The brand's local date (YYYY-MM-DD) at `at`. */
const dateOn = (at: number, d: ReturnType<typeof display>): string => {
  const { year, month, day } = calendarOf(at, d)
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function ReorderSum({ reorder }: { reorder: NonNullable<Problem['reorder']> }) {
  const d = display()
  const { rows, stop, lasts, also, more } = reorderSteps(reorder, cardWords(d), dateOn(nowOf(), d))
  const { readAt } = reorder
  const day = daysBefore(readAt, nowOf(), d) === 0 ? '' : `, ${fmtNearDay(readAt, nowOf(), d)}`
  return (
    <div data-reorder-sum>
      <dl className="m-0">
        {rows.map(r => (
          <div key={r.label} className={cn('flex items-baseline justify-between gap-3 py-1 text-sm', r.rule && 'mt-1 border-t border-border pt-2')}>
            <dt className={r.strong ? 'font-semibold text-foreground' : 'text-foreground-2'}>{r.label}{r.note && <span className="font-normal text-muted-foreground"> {r.note}</span>}</dt>
            <dd className={cn('m-0 flex-none tracking-stat whitespace-nowrap tabular-nums', r.strong ? 'font-semibold' : 'font-medium', r.warn && 'text-warning-text')}>{r.value}</dd>
          </div>
        ))}
      </dl>
      {stop !== null && <p className="m-0 mt-2.5 text-sm leading-body text-foreground-2">{stop}</p>}
      {also.length > 0 && (
        <dl className="m-0 mt-2.5 border-t border-border pt-2">
          {also.map(([title, value]) => (
            <div key={title} className="flex items-baseline justify-between gap-3 py-1 text-sm">
              <dt className="min-w-0 text-foreground-2">{title}</dt><dd className="m-0 flex-none font-medium whitespace-nowrap tabular-nums">{value}</dd>
            </div>
          ))}
          {more > 0 && <div className="py-1 text-sm text-muted-foreground">And {more} more</div>}
        </dl>
      )}
      <p className="m-0 mt-2.5 text-note leading-body text-muted-foreground">{lasts} Read from Shopify at {fmtTime(readAt, d)}{day}.</p>
    </div>
  )
}
