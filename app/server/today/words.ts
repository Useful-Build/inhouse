// The fixed words of a morning-check slot's summary (`routine_slots.result_text`), and how Today reads them back. Today
// has no column for the run's gaps, and a result with no items has no row to hold them, so the summary carries them in
// words from a closed list; the reader parses only those words (never a model's text: no model word reaches the summary).
// A Shopify gap reads as its bare area and a Shopify-only run names no tools, so those summaries read as they always did.
import { CHECK_TOOLS, CHECK_TOOL_NAMES, GAPS, gapOf, gapWords, unitOf } from '../../shared/contract/today-kinds.ts'
import type { CheckTool, StoredGap } from '../../shared/contract/today-kinds.ts'

export const thingsWords = (n: number): string => `found ${n === 0 ? '0 things' : n === 1 ? '1 thing' : `${n} things`}`

/** Every stored gap in table order, then its words: the closed list a summary's gaps are written from and read back with. */
const STORED_GAPS: readonly StoredGap[] = [...new Set(GAPS.map(g => gapOf(unitOf(g)!))), 'stock']

/**
 * The tools a run checked, in words for its summary: nothing for Shopify alone (every summary before other tools were
 * read), else `checked Shopify, Stripe`.
 */
export function checkedWords(tools: readonly CheckTool[]): string {
  const named = CHECK_TOOLS.filter(t => tools.includes(t))
  return named.length === 0 || (named.length === 1 && named[0] === 'shopify') ? '' : `; checked ${named.map(t => CHECK_TOOL_NAMES[t]).join(', ')}`
}

/** The tools a summary says its run checked: Shopify alone when it names none. */
export function toolsOfSummary(text: string | null): CheckTool[] {
  const named = /(?:^|; )checked ([A-Za-z ,]+)/.exec(text ?? '')?.[1]?.trim().split(', ')
  if (named === undefined) return ['shopify']
  return CHECK_TOOLS.filter(t => named.includes(CHECK_TOOL_NAMES[t]))
}

/** `found 3 things`, or `found 18 things; showing 15` when the run has cards for fewer kinds than it found (the cap). */
export const foundWords = (found: number, shown: number = found): string => (shown < found ? `${thingsWords(found)}; showing ${shown}` : thingsWords(found))

/** `found 3 things; couldn't read refunds, returns` (another tool's gap as `Stripe disputes`), with `foundWords`' count. */
export function incompleteSummary(found: number, gaps: readonly string[], shown: number = found): string {
  const areas = STORED_GAPS.filter(a => gaps.includes(a))
  return [foundWords(found, shown), ...(areas.length > 0 ? [`couldn't read ${areas.map(gapWords).join(', ')}`] : [])].join('; ')
}

/**
 * The gaps (in their stored form) an `incompleteSummary` names, and whether it is an older run's overflow (`found more
 * than 15 things; showing 15`, whatever cap it was written under). A run now names its count instead and is no overflow.
 */
export function gapsOfSummary(text: string | null): { areas: StoredGap[]; tooMany: boolean } {
  const t = text ?? ''
  const read = /couldn't read ([A-Za-z, ]+)/.exec(t)?.[1] ?? ''
  const named = read.trim().split(', ')
  return { areas: STORED_GAPS.filter(a => named.includes(gapWords(a))), tooMany: /more than \d+ things/.test(t) }
}

/** Whether a run found more kinds than it has cards for (`foundWords`). Which ones, the summary doesn't say. */
export const foundPastCap = (text: string | null): boolean => /; showing \d+/.test(text ?? '')

/** A summary without its tail of fixed counts: the product's own words (the counts stay in the stored text for the runner). */
export const stripFixed = (text: string): string => text.replace(/ \(fixed: [^)]*\)$/, '')

/**
 * What the normaliser fixed, in fixed words, for the summary's tail (empty when it fixed nothing): ` (fixed: 1 cut, 2
 * dropped, 1 cost removed, 1 lead dropped)`. `unread` counts the items and leads dropped because the run made no call
 * to a tool their kind needs.
 */
export function fixedWords(c: { truncated: number; dropped: number; deduped: number; overflow: number; costsRemoved: number; numbersRemoved: number; rekeyed: number; corrected: number; leadsDropped: number; unread?: number }): string {
  const parts = [[c.truncated, 'cut'], [c.dropped, 'dropped'], [c.deduped, 'repeated'], [c.overflow, 'over the cap'], [c.costsRemoved, c.costsRemoved === 1 ? 'cost removed' : 'costs removed'], [c.numbersRemoved, c.numbersRemoved === 1 ? 'number removed' : 'numbers removed'], [c.rekeyed, 'rekeyed'], [c.corrected, 'corrected'], [c.leadsDropped, c.leadsDropped === 1 ? 'lead dropped' : 'leads dropped'], [c.unread ?? 0, 'unread']].filter(([n]) => (n as number) > 0).map(([n, w]) => `${n} ${w}`)
  return parts.length > 0 ? ` (fixed: ${parts.join(', ')})` : ''
}
