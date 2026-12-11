// A turn's steps summary from its trace (contract/trace.ts `StepsSummarySchema`): one function for the server's route 24 and
// the demo's, so they say the same. Plain code with type imports only: the demo client's first load holds no zod.
import type { StepsSummary, Trace } from './contract/trace.ts'

export const stepsSummaryOf = (t: Trace): StepsSummary => ({ count: t.steps.filter(s => s.kind !== 'root').length, durationMs: t.durationMs })
