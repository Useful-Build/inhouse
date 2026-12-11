// A run's recorded steps (`getTrace`).
import { z } from 'zod'
import { DurationMsSchema, MoneySchema } from './common.ts'

export const TraceStepKindSchema = z.enum(['root', 'model', 'tool', 'agent', 'wait', 'handoff', 'approval', 'answer', 'fail'])
export type TraceStepKind = z.infer<typeof TraceStepKindSchema>

export const StepOutcomeSchema = z.enum(['ok', 'error'])
export type StepOutcome = z.infer<typeof StepOutcomeSchema>

/**
 * The eval build's kept input of one tool call (p3-eval-observability rev 2, rec 5): its JSON text, `cut` when the trace's
 * 256 KB of inputs ran out on it (or none was kept: `input` is then empty). `denied`: a hook denied this call (rec 6, the
 * harness's WebFetch refusal). Only the eval build keeps one, and only the run's owner reads it.
 */
export const StepIoSchema = z.strictObject({ input: z.string(), cut: z.literal(true).optional(), denied: z.literal(true).optional() })
export type StepIo = z.infer<typeof StepIoSchema>

/**
 * `startMs` and `endMs` are ms from the start of the run. `costUpTo`: a model call still open, counted in the trace's cost
 * at its admitted worst case until it closes (so the cost is an upper bound while one is set). `io`: a `tool` step's
 * kept input (eval build, owner only). `outcome` and `errorText`: paired from the SDK `tool_result` (`errorText` capped
 * to 2 KiB and present only when `outcome` is `'error'`). Optional so rows written before outcomes existed still parse.
 *
 * Not strict, as `TraceUsageSchema`: a client built before a step gains a field must still read the trace.
 */
export const TraceStepSchema = z.object({
  label: z.string(), kind: TraceStepKindSchema, startMs: DurationMsSchema, endMs: DurationMsSchema, depth: z.number(), detail: z.string(),
  costUpTo: z.boolean().optional(), io: StepIoSchema.optional(),
  outcome: StepOutcomeSchema.optional(), errorText: z.string().max(2048).optional(),
}).refine(s => s.errorText === undefined || s.outcome === 'error', { message: 'errorText requires outcome: "error"' })
export type TraceStep = z.infer<typeof TraceStepSchema>

/**
 * The turn's token counts summed over its closed model calls (an open call is left out; its running counts are in `tokens`
 * only). `inputTokens` is the uncached input; the cache read and the cache writes (5 minute and 1 hour TTL) are apart, as
 * the model service reports them (`cache_read_input_tokens`, `cache_creation.ephemeral_5m_input_tokens` and
 * `ephemeral_1h_input_tokens`). `cacheWrite1hTokens` also holds any cache-write tokens the response did not split by TTL
 * (server/model/tally.ts prices those at the 1-hour rate), so it is an upper bound on true 1-hour writes. Additive and optional:
 * absent when no model call has closed. The screen reads `tokens`.
 *
 * Not strict, unlike `StepIoSchema`: a client built before `usage` gains a field must still read the trace.
 */
export const TraceUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative(), cacheReadTokens: z.number().int().nonnegative(),
  cacheWrite5mTokens: z.number().int().nonnegative(), cacheWrite1hTokens: z.number().int().nonnegative(),
})
export type TraceUsage = z.infer<typeof TraceUsageSchema>

/**
 * `id` is whatever the agent calls the run: a recorded key or a run id in the mock, a run id in phase 2. `promptVersions`:
 * the system prompt version each of its turns was sent, in order (3 the built prompt, 2 the static fallback,
 * null a turn with none recorded); absent when no turn recorded one. `promptApps`, beside it: the apps each
 * built prompt named as connected (null for a fallback or none recorded). The eval runners read both to know which prompt ran.
 */
export const TraceSchema = z.object({
  id: z.string(), title: z.string(), durationMs: DurationMsSchema, cost: MoneySchema, tokens: z.string(), steps: z.array(TraceStepSchema),
  promptVersions: z.array(z.number().int().nullable()).optional(),
  promptApps: z.array(z.array(z.string()).nullable()).optional(),
  usage: TraceUsageSchema.optional(),
})
export type Trace = z.infer<typeof TraceSchema>

/**
 * A turn's steps at a glance, on each of its stored answers (route 24), so the steps row shows its final words in the
 * chat's first frame and the full trace is read only when the row opens. `count`: the steps the trace lists, its root left
 * out (what the opened row lists); `durationMs`: the trace's. Read from the trace itself (shared/steps-summary.ts), on the
 * server and in the demo alike, so the two never disagree.
 */
export const StepsSummarySchema = z.object({ count: z.number().int().nonnegative(), durationMs: DurationMsSchema })
export type StepsSummary = z.infer<typeof StepsSummarySchema>
