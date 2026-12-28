// The helpers a turn started, worked out from its helper frames (view.ts `helperFrames`), and in words: the status line's
// once any started, each helper row's second line, and the steps row's once the answer starts. A helper's name is the main agent's own words for it (the server cleans and cuts them);
// everything else here is ours. Pure, so it's tested without a page. Loaded with the helper rows, outside Today's first
// load: it imports only what the lazy chat parts already share, so no new shared chunk joins the first load.
import type { HelperWork } from '../../../shared/contract/runs'
import type { StepsSummary, Trace } from '../../../shared/contract/trace'
import { isFailedStep, plainStepWords } from './step-data'
import { elapsedText } from '../../lib/format'
import type { FrameClock } from '../../state/frame-clock'
import type { HelperFrame } from './view'

/** One step a helper made: the server's words for it and the call it made (its character, "Using one of your tools" naming its tool). */
export interface HelperStep { id: string; label: string; tool?: string; failed?: boolean }
export type HelperState = 'working' | 'done' | 'failed' | 'stopped'
/**
 * A helper the turn started: its name and what it does, its steps in order (none when a saved trace
 * doesn't say which helper made a step), and its life by the frames' times: working from
 * its start, then done or failed by its `Agent` call's result, or stopped (failed, on a failed turn) when the turn ended
 * first.
 */
export type HelperInfo = {
  id: string; name: string; work: HelperWork; startMs: number; steps: readonly HelperStep[]
  summary?: string; stepCount?: number; reason?: string
} & ({ state: 'working'; endMs: null } | { state: Exclude<HelperState, 'working'>; endMs: number })

/** The status line's word before a helper's first step (status.ts `THINKING`, not imported: it stays in Today's chunk). */
export const HELPER_THINKING = 'Thinking'

const counted = (n: number) => `${n} ${n === 1 ? 'helper' : 'helpers'}`
const stepsText = (n: number) => `${n} ${n === 1 ? 'step' : 'steps'}`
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
      if (!hs.some(h => h.id === ev.helperId)) hs.push({ id: ev.helperId, name: ev.name, work: ev.work, startMs: ms, steps: [], state: 'working', endMs: null })
      continue
    }
    if (ev.type === 'step.failed') {
      hs.forEach((h, i) => { hs[i] = { ...h, steps: h.steps.map(x => (x.id === ev.stepId ? { ...x, failed: true } : x)) } })
      continue
    }
    const i = hs.findIndex(h => isWorking(h) && h.id === (ev.type === 'step' ? ev.helper : ev.helperId))
    if (i < 0) continue
    const h = hs[i]!
    if (ev.type === 'helper.progress') {
      if (ev.steps > 0) hs[i] = { ...h, stepCount: Math.max(h.stepCount ?? 0, ev.steps) }
      continue
    }
    if (ev.type !== 'step') {
      const stepCount = ev.steps === undefined ? h.stepCount : Math.max(h.stepCount ?? 0, ev.steps)
      hs[i] = {
        ...end(h, ev.outcome, ms),
        ...(ev.summary === undefined ? {} : { summary: ev.summary }),
        ...(stepCount !== undefined && stepCount > 0 ? { stepCount } : {}),
        ...(ev.reason === undefined ? {} : { reason: ev.reason }),
      }
      continue
    }
    const step = { id: ev.stepId, label: ev.label, ...(ev.tool !== undefined ? { tool: ev.tool } : {}) }
    hs[i] = { ...h, steps: h.steps.some(x => x.id === step.id) ? h.steps.map(x => (x.id === step.id ? step : x)) : [...h.steps, step] }
  }
  return hs
}

/**
 * A reopened turn's helpers, from its saved trace (no frames: the turn ended before this tab saw it), in start order:
 * done or failed as its `Agent` call's result said, else stopped (the turn ended first). Times are the trace's, ms from
 * the run's start: only how long each took is shown.
 */
export function helpersOfTrace(trace: Pick<Trace, 'steps' | 'durationMs' | 'outcome'>): HelperInfo[] {
  const stepsBy = (id: string) => trace.steps.flatMap((s, i): HelperStep[] => (s.by === id ? [{ id: `${i}`, label: s.label, ...(s.detail === '' ? {} : { tool: s.detail }), ...(isFailedStep(s) ? { failed: true } : {}) }] : []))
  return trace.steps.flatMap((s): HelperInfo[] => {
    const h = s.helper
    if (h === undefined) return []
    const stepCount = h.ended?.steps ?? h.steps
    const base = {
      id: h.id, name: h.name, work: h.work, startMs: s.startMs, steps: stepsBy(h.id),
      ...(h.ended?.summary === undefined ? {} : { summary: h.ended.summary }),
      ...(stepCount !== undefined && stepCount > 0 ? { stepCount } : {}),
      ...(h.ended?.reason === undefined ? {} : { reason: h.ended.reason }),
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

/** The status line's sentence, from the first helper's start until the answer's words come. */
export function helpersAsked(hs: readonly HelperInfo[]): string {
  const back = hs.filter(h => !isWorking(h)).length
  if (back === 0) return `Inhouse asked ${counted(hs.length)} to look into this`
  return back === hs.length ? 'Everyone reported back. Putting it together' : `${back} of ${counted(hs.length)} have reported back`
}

/**
 * The steps row of a turn with helpers: "4 helpers looked into it", then "· 1 couldn't finish" when any failed; a stopped
 * turn says "Stopped · 4 helpers". With no helper, `worked` ("Worked for 46s") alone.
 */
export function helpersSettled(worked: string, hs: readonly HelperInfo[], stopped: boolean): string {
  return helpersCounted(worked, hs.length === 0 ? undefined : { count: hs.length, failed: hs.filter(h => h.state === 'failed').length }, stopped)
}

/** The steps row of a turn from history, from its summary's helper counts (or none): the same words as `helpersSettled`. */
export function helpersCounted(worked: string, c: StepsSummary['helpers'], stopped = false): string {
  if (c === undefined) return worked
  if (stopped) return `Stopped · ${counted(c.count)}`
  return `${counted(c.count)} looked into it${c.failed > 0 ? ` · ${c.failed} couldn't finish` : ''}`
}

/**
 * A helper row's second line: a working helper's newest step (the server's words, "Thinking" before its first) and its
 * seconds so far (none in its first second); its finding or "Done"; "Didn't finish"; "Stopped". The one step
 * timing the chat shows (DESIGN_APP.md), from the frames' times: a working helper's seconds read the browser's `now` on
 * the frames' clock (`clock`), so a browser clock ahead of the server's or behind it counts the same. `words` says a step
 * as the status line does (step-data.ts `stepWords`: "Using one of your tools" names its tool).
 */
export function helperLine(h: HelperInfo, now: number, clock: FrameClock, words: (s: HelperStep) => string = s => plainStepWords(s.label)): { text: string; secs: string | null } {
  const count = h.stepCount !== undefined && h.stepCount > 0 ? h.stepCount : null
  const withReason = (lead: string) => (h.reason ? `${lead}: ${h.reason}` : lead)
  switch (h.state) {
    case 'working': {
      const ms = clock.at(now) - h.startMs
      const newest = h.steps.at(-1)
      const text = newest === undefined
        ? (count === null ? HELPER_THINKING : stepsText(count))
        : (count === null ? words(newest) : `${words(newest)} · ${stepsText(count)}`)
      return { text, secs: ms < 1000 ? null : elapsedText(ms) }
    }
    case 'done': return { text: h.summary ?? 'Done', secs: null }
    case 'failed': return { text: withReason(count === null ? "Didn't finish" : `Stopped after ${stepsText(count)}`), secs: null }
    case 'stopped': return { text: withReason(count === null ? 'Stopped' : `Stopped after ${stepsText(count)}`), secs: null }
  }
}
