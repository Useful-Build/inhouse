// A sample run's report as route 175 would serve it: its own words, or, for a morning check, the report the product
// writes for a real check from the same facts (shared/check-report.ts), so the demo's reads as the product's does.
import { checkReport } from '../../shared/check-report'
import type { CheckReportCard } from '../../shared/check-report'
import type { LeadKind } from '../../shared/contract/picks'
import { CHECK_TOOL_NAMES } from '../../shared/contract/today-kinds'
import type { CheckTool } from '../../shared/contract/today-kinds'
import { LEADS, leadQuestion } from '../../shared/picks'
import type { RunReport } from './data'

/**
 * `cardOf`: a sample problem's card by its id (a check's report names the cards Today shows for it). `off`: the tools
 * an Admin switched off for the check, by key, which a report of this run leaves out of what it checked and names as
 * switched off, as the product's does for a run made with them off. Bad sample data throws.
 */
export function runReportText(what: string, r: RunReport, cardOf: (id: string) => CheckReportCard, off: readonly CheckTool[] = []): string {
  const offNames = off.map(t => CHECK_TOOL_NAMES[t])
  const c = r.check
  if (c === undefined) {
    if (r.text === undefined) throw new Error(`Sample data: ${what} has no report.`)
    return r.text
  }
  if (c.running === true) return checkReport({ state: 'running' })
  if (c.stopped !== undefined) return checkReport({ state: 'stopped', why: c.stopped, reading: c.reading ?? null })
  return checkReport({
    state: 'result',
    cards: (c.cards ?? []).map(x => { const { title, sub, next } = typeof x === 'string' ? cardOf(x) : x; return { title, sub, next } }),
    checked: (c.checked ?? []).filter(n => !offNames.includes(n)), unread: c.unread ?? [], skipped: (c.skipped ?? []).filter(t => !offNames.includes(t.name)),
    // A tool the run checked or couldn't read: with it off, the run never tried it, so it is named off and nowhere else.
    off: offNames.filter(n => (c.checked ?? []).includes(n) || (c.skipped ?? []).some(t => t.name === n)),
    leads: (c.leads ?? []).map(l => {
      if (!Object.hasOwn(LEADS, l.kind)) throw new Error(`Sample data: ${what} has a lead of the kind "${l.kind}", which isn't one.`)
      return { question: leadQuestion(l.kind as LeadKind, l.value), fact: l.fact }
    }),
  })
}
