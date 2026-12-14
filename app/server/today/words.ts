// The fixed words of a morning-check slot's summary (`routine_slots.result_text`), and how Today reads them back. Today
// has no column for the run's gaps, and a result with no items has no row to hold them, so the summary carries them in
// words from a closed list; the reader parses only those words (never a model's text: no model word reaches the summary).
import { GAP_AREAS, ITEMS_MAX } from '../../shared/contract/today.ts'

export const thingsWords = (n: number): string => `found ${n === 0 ? '0 things' : n === 1 ? '1 thing' : `${n} things`}`

/** `found 3 things; couldn't read refunds, returns`, or `found more than 10 things; showing 10` for an overflow. */
export function incompleteSummary(items: number, gaps: readonly string[]): string {
  const tooMany = gaps.includes('too_many')
  const areas = GAP_AREAS.filter(a => gaps.includes(a))
  return [
    tooMany ? `found more than ${ITEMS_MAX} things; showing ${ITEMS_MAX}` : thingsWords(items),
    ...(areas.length > 0 ? [`couldn't read ${areas.join(', ')}`] : []),
  ].join('; ')
}

/** The areas and the overflow an `incompleteSummary` names. */
export function gapsOfSummary(text: string | null): { areas: (typeof GAP_AREAS)[number][]; tooMany: boolean } {
  const t = text ?? ''
  const read = /couldn't read ([a-z, ]+)/.exec(t)?.[1] ?? ''
  const named = read.trim().split(', ')
  return { areas: GAP_AREAS.filter(a => named.includes(a)), tooMany: t.includes(`more than ${ITEMS_MAX} things`) }
}

/** A summary without its tail of fixed counts: the product's own words (the counts stay in the stored text for the runner). */
export const stripFixed = (text: string): string => text.replace(/ \(fixed: [^)]*\)$/, '')

/** What the normaliser fixed, in fixed words, for the summary's tail (empty when it fixed nothing): ` (fixed: 1 cut, 2 dropped, 1 cost removed, 1 lead dropped)`. */
export function fixedWords(c: { truncated: number; dropped: number; deduped: number; overflow: number; costsRemoved: number; rekeyed: number; corrected: number; leadsDropped: number }): string {
  const parts = [[c.truncated, 'cut'], [c.dropped, 'dropped'], [c.deduped, 'repeated'], [c.overflow, 'over the cap'], [c.costsRemoved, c.costsRemoved === 1 ? 'cost removed' : 'costs removed'], [c.rekeyed, 'rekeyed'], [c.corrected, 'corrected'], [c.leadsDropped, c.leadsDropped === 1 ? 'lead dropped' : 'leads dropped']].filter(([n]) => (n as number) > 0).map(([n, w]) => `${n} ${w}`)
  return parts.length > 0 ? ` (fixed: ${parts.join(', ')})` : ''
}
