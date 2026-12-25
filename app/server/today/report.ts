// The store check's run report (shared/check-report.ts): the facts a run's end writes it from, and the words an
// older run (ended before its report was kept), a running one and a lost one get when they are read. Pure.
import { checkReport } from '../../shared/check-report.ts'
import type { CheckReportCard } from '../../shared/check-report.ts'
import { CHECK_TOOLS, CHECK_TOOL_NAMES, PROBLEM_KINDS, gapWords, unitOf, unitParts } from '../../shared/contract/today-kinds.ts'
import type { CheckTool, ProblemKey } from '../../shared/contract/today-kinds.ts'
import type { LeadKind } from '../../shared/contract/picks.ts'
import { leadQuestion } from '../../shared/picks.ts'
import { isModelStop } from '../../shared/today-cards.ts'
import type { ModelStop } from '../../shared/today-cards.ts'
import type { SlotRow } from '../routines/rows.ts'
import type { SkippedTool } from './coverage.ts'
import { gapsOfSummary, toolsOfSummary } from './words.ts'

/** Why the hub couldn't read a skipped tool, in fixed words; a tool the turn just never read has none. */
const SKIP_NOTES: Readonly<Record<SkippedTool['reason'], string | null>> = {
  not_read: null, login_expired: 'Needs someone to sign in again', paused: 'Paused in Tools', unavailable: "Wasn't answering",
}

const toolNames = (tools: readonly CheckTool[]): string[] => tools.map(t => CHECK_TOOL_NAMES[t])

/** The report of a run that gave a valid result, from what it stored. */
export function resultReport(r: {
  cards: readonly CheckReportCard[]
  /** The kinds it also found past the cap, with no card of their own from this run. */
  more: readonly ProblemKey[]
  /** The tools the run checked; one it couldn't read at all (`skipped`) is named there instead. */
  checked: readonly CheckTool[]
  /** The gaps the run named (stored form) and the tools it couldn't read at all. */
  gaps: readonly string[]
  skipped: readonly SkippedTool[]
  /** The connected tools switched off for the check. */
  off?: readonly CheckTool[]
  leads: readonly { kind: LeadKind; fact: string; value: string | null }[]
  /** What the team's rules left out, in words (`leftOutLine`); null or absent for nothing. */
  leftOut?: string | null
  overtaken: boolean
}): string {
  const skippedTools = new Set(r.skipped.map(s => s.tool))
  // A gap of a tool that went wholly unread is named by its tool, once.
  const partial = [...new Set(r.gaps.filter(g => { const u = unitOf(g); return u === null || !skippedTools.has(unitParts(u).tool) }).map(gapWords))]
  return checkReport({
    state: 'result', cards: r.cards, more: r.more.map(k => PROBLEM_KINDS[k].label), checked: toolNames(r.checked.filter(t => !skippedTools.has(t))), unread: partial,
    skipped: r.skipped.map(s => ({ name: CHECK_TOOL_NAMES[s.tool], note: SKIP_NOTES[s.reason] })),
    off: toolNames(r.off ?? []), leads: r.leads.map(l => ({ question: leadQuestion(l.kind, l.value), fact: l.fact })), leftOut: r.leftOut ?? null, overtaken: r.overtaken,
  })
}

/** The report of a run that saved nothing. `failedStep`: the source it was on when it stopped (view.ts `stoppedStepsOf`). */
export function stoppedReport(why: 'not_connected' | 'didnt_finish' | 'invalid' | ModelStop, failedStep: string | null = null): string {
  return checkReport({ state: 'stopped', why, reading: failedStep === null ? null : stepWords(failedStep) })
}

/** A stopped run's step in words: a tool read as one source by its name, else the area ("returns", "Stripe disputes"). */
const stepWords = (step: string): string => ((CHECK_TOOLS as readonly string[]).includes(step) ? CHECK_TOOL_NAMES[step as CheckTool] : gapWords(step))

export type ReportSlot = Pick<SlotRow, 'state' | 'report_text' | 'result_text' | 'failure' | 'failed_step'>

/**
 * A check run's report as route 175 serves it: the one its end wrote; for a run that ended before reports were kept, the
 * same fixed words from its summary, failure and step (its cards weren't kept with it, so they aren't listed); for a
 * run still going or lost, what that means. Null for a slot that never ran.
 */
export function checkRunReport(s: ReportSlot): string | null {
  if (s.state === 'claimed' || s.state === 'started') return checkReport({ state: 'running' })
  if (s.state === 'lost') return stoppedReport('didnt_finish')
  if (s.state !== 'ended') return null
  if (s.report_text !== null) return s.report_text
  if (s.failure === 'not_connected') return stoppedReport('not_connected')
  if (s.failure === 'invalid_result') return stoppedReport('invalid')
  if (isModelStop(s.failure)) return stoppedReport(s.failure)
  if (s.failure !== null && s.failure !== 'incomplete') return stoppedReport('didnt_finish', s.failed_step)
  const text = s.result_text ?? ''
  const { areas, tooMany } = gapsOfSummary(text)
  const found = /^found (?:more than \d+ things; showing )?(\d+)/.exec(text)?.[1]
  return checkReport({
    state: 'result', cards: null, found: found === undefined ? null : Number(found), tooMany,
    checked: toolNames(toolsOfSummary(text)), unread: areas.map(gapWords),
  })
}
