// Monday's line on Today, read: what last week came to and how the week before's fixes held. Its words load with it
// (results/words.ts), so Today's first load on any other day carries neither.
import { useEffect, useState } from 'react'
import { agent } from '../../agent'
import { calendarOf } from '../../lib/format'
import type { Display } from '../../lib/format'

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
