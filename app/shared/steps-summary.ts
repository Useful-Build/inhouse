// A turn's steps summary from its trace (contract/trace.ts `StepsSummarySchema`): one function for the server's route 24 and
// the demo's, so they say the same. Plain code with type imports only: the demo client's first load holds no zod.
import type { StepsSummary, Trace } from './contract/trace.ts'

export function stepsSummaryOf(t: Trace): StepsSummary {
  const helpers = t.steps.flatMap(s => (s.helper === undefined ? [] : [s.helper]))
  const failed = helpers.filter(h => h.ended?.outcome === 'failed' || (h.ended === undefined && t.outcome === 'failed')).length
  return {
    count: t.steps.filter(s => s.kind !== 'root').length, durationMs: t.durationMs,
    ...(helpers.length > 0 ? { helpers: { count: helpers.length, failed } } : {}),
    ...(t.outcome === undefined ? {} : { outcome: t.outcome }),
  }
}
