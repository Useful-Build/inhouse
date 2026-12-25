// The recorded traces (sample-data/traces.json), checked once when this chunk loads. A chunk of its own, loaded when the first
// trace opens or the first chat run starts, so the recorded steps aren't in Today's first load (scripts/check-bundle.mjs).
// Only the mock agent imports it, and only with `import()`.
import tracesRaw from '@sample/traces.json'
import { keepTimesTogether } from './clock'
import { moneyIn } from './data'
import type { Trace, TraceStep, TraceStepKind } from './types'

const tracesJson = keepTimesTogether(tracesRaw)
type RawStep = { label: string; kind: string; startSeconds: number; endSeconds: number; depth: number; detail: string; outcome?: string; errorText?: string; ran?: boolean }
type RawTrace = { title: string; durationSeconds: number; cost: unknown; tokens: string; steps: RawStep[] }
const msOfSeconds = (s: number) => Math.round(s * 1000)
const rawTraces = tracesJson.traces as Record<string, RawTrace>
const STEP_KINDS: TraceStepKind[] = ['root', 'model', 'tool', 'agent', 'wait', 'handoff', 'approval', 'answer', 'fail']
const toStep = (id: string) => (s: RawStep): TraceStep => {
  if (!STEP_KINDS.includes(s.kind as TraceStepKind)) throw new Error(`Traces data: "${id}" has a step of unknown kind "${s.kind}".`)
  if (s.outcome !== undefined && s.outcome !== 'ok' && s.outcome !== 'error') throw new Error(`Traces data: "${id}" has a step of unknown outcome "${s.outcome}".`)
  if (s.errorText !== undefined && s.outcome !== 'error') throw new Error(`Traces data: "${id}" has errorText without outcome "error".`)
  return {
    label: s.label, kind: s.kind as TraceStepKind, startMs: msOfSeconds(s.startSeconds), endMs: msOfSeconds(s.endSeconds), depth: s.depth, detail: s.detail,
    ...(s.outcome !== undefined ? { outcome: s.outcome } : {}),
    ...(s.errorText !== undefined ? { errorText: s.errorText } : {}),
    ...(s.ran === true ? { ran: true as const } : {}),
  }
}
/** The recorded traces, checked once at load: the first step is the whole run, so the time an answer shows is its trace's. */
export const traces: Record<string, Trace> = Object.fromEntries(
  Object.keys(rawTraces).map(id => {
    const t = rawTraces[id]
    const steps = t.steps.map(toStep(id))
    const durationMs = msOfSeconds(t.durationSeconds)
    if (steps[0]?.kind !== 'root' || steps[0].endMs !== durationMs) throw new Error(`Traces data: "${id}" must start with a root step as long as the run.`)
    if (steps.some(s => s.startMs < 0 || s.endMs < s.startMs || s.endMs > durationMs)) throw new Error(`Traces data: "${id}" has a step outside the run.`)
    return [id, { id, title: t.title, durationMs, cost: moneyIn(`the trace "${id}"`, t.cost), tokens: t.tokens, steps }]
  }),
)
const v = tracesJson.toolDisconnectedVariant
/** Tool disconnected: the morning check's step that failed, with its end in ms from the start of the run. */
export const traceDisconnectedVariant = { ...v, with: { label: v.with.label, kind: v.with.kind, endMs: msOfSeconds(v.with.endSeconds), detail: v.with.detail } }
