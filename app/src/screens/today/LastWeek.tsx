// Monday's line on Today: what last week came to, and how the week before's fixes held, with the way to Results. Its words
// load with it (results/words.ts), so Today's first load on any other day carries neither.
import { useEffect, useState } from 'react'
import { agent } from '../../agent'
import { calendarOf } from '../../lib/format'
import type { Display } from '../../lib/format'
import { useUi } from '../../state/store'
import { Icon } from '../../ui'
import { cn } from '@/lib/utils'

export interface LastWeek { period: string; text: string }
/** Read once a Monday: leaving Today and coming back shows the line at once. */
let kept: { day: string; me: string; line: LastWeek | null } | null = null

/** Undefined while it's read; null on any other day, before the lists are in (`ready`), or with nothing to say. */
export function useLastWeek(ready: boolean, me: string, now: number, d: Display): LastWeek | null | undefined {
  const { year, month, day, weekday } = calendarOf(now, d)
  const today = ready && weekday === 1 ? new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) : null
  const [, setRead] = useState<string | null>(null)
  const has = kept !== null && kept.day === today && kept.me === me
  useEffect(() => {
    if (today === null || has) return
    let live = true
    const read = async () => {
      const { mondayLine, weekBefore } = await import('../results/words')
      const [last, before] = [weekBefore(today, 1), weekBefore(today, 2)]
      const text = mondayLine(...await Promise.all([agent.results(last), agent.results(before)]), me, d)
      return text === null ? null : { period: last, text }
    }
    read().catch((e: unknown) => {
      // Today stands without it, and Results says its own error.
      console.warn("Inhouse: could not read last week's results.", e)
      return null
    }).then(line => {
      if (!live) return
      kept = { day: today, me, line }
      setRead(today)
    })
    return () => { live = false }
  }, [today, me, d, has])
  return today === null ? null : has ? kept!.line : undefined
}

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
