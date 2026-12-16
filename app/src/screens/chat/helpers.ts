// The helpers a turn started, worked out from its helper frames (view.ts `helperFrames`), and in words: the status line's
// while any of them works, each helper row's second line, and the steps row's once the turn ends (Wasim's pick
// 2026-12-13, version A). A helper's name is the main agent's own words for it (the server cleans and cuts them);
// everything else here is ours. Pure, so it's tested without a page. Loaded with the helper rows, outside Today's first
// load: it imports only what the lazy chat parts already share, so no new shared chunk joins the first load.
import type { HelperWork } from '../../../shared/contract/runs'
import type { StepsSummary, Trace } from '../../../shared/contract/trace'
import { plainStepWords } from '../../../shared/step-words'
import { elapsedText } from '../../lib/format'
import type { FrameClock } from '../../state/frame-clock'
import type { HelperFrame } from './view'

/** A helper's newest step: the server's words for it and the call it made (its logo, "Using one of your tools" naming its tool). */
export interface HelperStep { label: string; tool?: string }
export type HelperState = 'working' | 'done' | 'failed' | 'stopped'
/**
 * A helper the turn started: its name and what it does, its newest step, and its life by the frames' times: working from
 * its start, then done or failed by its `Agent` call's result, or stopped (failed, on a failed turn) when the turn ended
 * first.
 */
export type HelperInfo = { id: string; name: string; work: HelperWork; startMs: number; step: HelperStep | null; summary?: string }
  & ({ state: 'working'; endMs: null } | { state: Exclude<HelperState, 'working'>; endMs: number })

/** The status line's word before a helper's first step (status.ts `THINKING`, not imported: it stays in Today's chunk). */
export const HELPER_THINKING = 'Thinking'

/** The kind word after a helper's name: what it does, never its internal name. */
export const WORK_WORDS: Readonly<Record<HelperWork, string>> = { reading: 'reading', files: 'working on files' }

const counted = (n: number) => `${n} ${n === 1 ? 'helper' : 'helpers'}`
export const isWorking = (h: HelperInfo): boolean => h.state === 'working'

/**
 * The turn's helpers in start order, as its frames tell it: a start seen twice counts once; a step or an end changes
 * only a helper still working; the turn's end stops (or, failed, fails) every helper still working, and nothing after it
 * counts. An end never comes before its helper's start.
 */
export function helpersOf(frames: readonly HelperFrame[]): HelperInfo[] {
  const hs: HelperInfo[] = []
  const end = (h: HelperInfo, state: Exclude<HelperState, 'working'>, ms: number): HelperInfo => ({ ...h, state, endMs: Math.max(h.startMs, ms) })
  for (const { ev, ms } of frames) {
    if (ev.type === 'turn.finished' || ev.type === 'turn.cancelled') {
      const state = ev.type === 'turn.finished' && ev.outcome === 'failed' ? 'failed' : 'stopped'
      return hs.map(h => (isWorking(h) ? end(h, state, ms) : h))
    }
    if (ev.type === 'helper.started') {
      if (!hs.some(h => h.id === ev.helperId)) hs.push({ id: ev.helperId, name: ev.name, work: ev.work, startMs: ms, step: null, state: 'working', endMs: null })
      continue
    }
    const i = hs.findIndex(h => isWorking(h) && h.id === (ev.type === 'step' ? ev.helper : ev.helperId))
    if (i < 0) continue
    const h = hs[i]!
    hs[i] = ev.type === 'step'
      ? { ...h, step: { label: ev.label, ...(ev.tool !== undefined ? { tool: ev.tool } : {}) } }
      : { ...end(h, ev.outcome, ms), ...(ev.summary === undefined ? {} : { summary: ev.summary }) }
  }
  return hs
}

/**
 * A reopened turn's helpers, from its saved trace (no frames: the turn ended before this tab saw it), in start order:
 * done or failed as its `Agent` call's result said, else stopped (the turn ended first). Times are the trace's, ms from
 * the run's start: only how long each took is shown.
 */
export function helpersOfTrace(trace: Pick<Trace, 'steps' | 'durationMs' | 'outcome'>): HelperInfo[] {
  return trace.steps.flatMap((s): HelperInfo[] => {
    const h = s.helper
    if (h === undefined) return []
    const base = {
      id: h.id, name: h.name, work: h.work, startMs: s.startMs, step: null,
      ...(h.ended?.summary === undefined ? {} : { summary: h.ended.summary }),
    }
    if (h.ended === undefined) {
      return [{ ...base, state: trace.outcome === 'failed' ? 'failed' : 'stopped', endMs: trace.durationMs }]
    }
    return [{ ...base, state: h.ended.outcome, endMs: Math.max(s.startMs, h.ended.ms) }]
  })
}

/** Whether the turn the frames tell was stopped (or interrupted, or cancelled) while it ran. */
export const stoppedTurn = (frames: readonly HelperFrame[]): boolean =>
  frames.some(({ ev }) => (ev.type === 'turn.finished' && (ev.outcome === 'stopped' || ev.outcome === 'interrupted')) || ev.type === 'turn.cancelled')

/** The status line, closed: "3 helpers: Read refund reasons, Pull Klaviyo flows, Compare last 4 weeks", in start order. */
export function helpersNamed(hs: readonly HelperInfo[]): string {
  return `${counted(hs.length)}: ${hs.map(h => h.name).join(', ')}`
}

/** The status line, open: "3 helpers working", then "2 of 3 helpers working" as they finish; one alone, "1 helper working". */
export function helpersWorking(hs: readonly HelperInfo[]): string {
  const n = hs.filter(isWorking).length
  return n === hs.length ? `${counted(n)} working` : `${n} of ${counted(hs.length)} working`
}

/**
 * The steps row once the turn ended: `worked` ("Worked for 46s"), then "· 3 helpers" and ", 1 didn't finish" when any
 * failed; a stopped turn says "Stopped · 3 helpers". With no helper, `worked` alone.
 */
export function helpersSettled(worked: string, hs: readonly HelperInfo[], stopped: boolean): string {
  if (hs.length === 0) return worked
  if (stopped) return `Stopped · ${counted(hs.length)}`
  return helpersCounted(worked, { count: hs.length, failed: hs.filter(h => h.state === 'failed').length })
}

/** The steps row of a turn from history, from its summary's helper counts (or none): the same words as `helpersSettled`. */
export function helpersCounted(worked: string, c: StepsSummary['helpers'], stopped = false): string {
  if (c === undefined) return worked
  if (stopped) return `Stopped · ${counted(c.count)}`
  return `${worked} · ${counted(c.count)}${c.failed > 0 ? `, ${c.failed} didn't finish` : ''}`
}

/**
 * A helper row's second line: a working helper's newest step (the server's words, "Thinking" before its first) and its
 * seconds so far (none in its first second); "Done" with how long it took; "Didn't finish"; "Stopped". The one step
 * timing the chat shows (DESIGN_APP.md), from the frames' times: a working helper's seconds read the browser's `now` on
 * the frames' clock (`clock`), so a browser clock ahead of the server's or behind it counts the same. `words` says a step
 * as the status line does (step-data.ts `stepWords`: "Using one of your tools" names its tool).
 */
export function helperLine(h: HelperInfo, now: number, clock: FrameClock, words: (s: HelperStep) => string = s => plainStepWords(s.label)): { text: string; secs: string | null } {
  switch (h.state) {
    case 'working': {
      const ms = clock.at(now) - h.startMs
      return { text: h.step === null ? HELPER_THINKING : words(h.step), secs: ms < 1000 ? null : elapsedText(ms) }
    }
    case 'done': return { text: h.summary ?? 'Done', secs: elapsedText(Math.max(1000, h.endMs - h.startMs)) }
    case 'failed': return { text: "Didn't finish", secs: null }
    case 'stopped': return { text: 'Stopped', secs: null }
  }
}
