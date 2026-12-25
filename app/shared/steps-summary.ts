// A turn's steps summary from its trace (contract/trace.ts `StepsSummarySchema`): one function for the server's route 24 and
// the demo's, so they say the same. Plain code with type imports only: the demo client's first load holds no zod.
import type { StepsSummary, Trace } from './contract/trace.ts'

/** The first tool a helper used, from its calls in order: finding a tool comes before using one, so it doesn't count. */
export const firstTool = (calls: readonly (string | undefined)[]): string | undefined => calls.find(c => c !== 'ToolSearch')

export function stepsSummaryOf(t: Trace): StepsSummary {
  const helpers = t.steps.flatMap(s => (s.helper === undefined ? [] : [s.helper]))
  const crew = helpers.map(h => {
    const tool = firstTool(t.steps.flatMap(s => (s.by === h.id ? [s.detail] : [])))
    return { ...(tool ? { tool } : {}), end: h.ended?.outcome ?? (t.outcome === 'failed' ? 'failed' as const : 'stopped' as const) }
  })
  return {
    count: t.steps.filter(s => s.kind !== 'root').length, durationMs: t.durationMs,
    ...(helpers.length > 0 ? { helpers: { count: helpers.length, failed: crew.filter(c => c.end === 'failed').length, crew } } : {}),
    ...(t.outcome === undefined ? {} : { outcome: t.outcome }),
  }
}
