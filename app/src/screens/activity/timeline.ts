// Activity's one timeline: the day's lines and the agent's actions together, as one list per day.
import type { ActionCard } from '../../agent/types'
import type { ActivityRow } from '../../state/derive'

/** One entry of a day: a day's line, or one of the agent's actions. `at`: its time in ms. */
export type Entry = { at: number; line: ActivityRow; action?: undefined } | { at: number; action: ActionCard; line?: undefined }
export interface Day { label: string; entries: Entry[] }

/**
 * The page's one timeline: each entry under its day, the days newest first and each day's entries newest first. Entries
 * come in their own order within a time (a day's lines keep `groupByDay`'s order), so a tie never reorders them.
 */
export function timeline(entries: readonly { day: string; entry: Entry }[]): Day[] {
  const days = new Map<string, Entry[]>()
  for (const { day, entry } of entries) {
    const list = days.get(day)
    if (list) list.push(entry)
    else days.set(day, [entry])
  }
  const newest = (es: Entry[]) => Math.max(...es.map(e => e.at))
  return [...days].map(([label, es]) => ({ label, entries: es.map((e, i) => [e, i] as const).sort((a, b) => b[0].at - a[0].at || a[1] - b[1]).map(x => x[0]) }))
    .sort((a, b) => newest(b.entries) - newest(a.entries))
}
