// A run's recorded steps (`getTrace`).
import { z } from 'zod'
import { DurationMsSchema, MoneySchema } from './common.ts'
import { CallImagesSchema } from './images.ts'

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

/** A helper in the chat: the id of the main agent's `Agent` call that started it (the SDK's own, never model text). */
export const HelperIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
/** What a helper does, as its kind word says it: `reading` (it reads and searches), `files` (it works on files). A field named `work`, never `kind`, the live frames' tag. */
export const HelperWorkSchema = z.enum(['reading', 'files'])
export type HelperWork = z.infer<typeof HelperWorkSchema>
/** The most characters (UTF-16 units, as zod counts) of a helper's name: the main agent's own short description of it, cut. */
export const HELPER_NAME_MAX_CHARS = 80
/** The most characters (UTF-16 units, as zod counts) of a helper's one-line finding: its result's first sentence, cleaned and cut. */
export const HELPER_SUMMARY_MAX_CHARS = 140
/** The most characters (UTF-16 units, as zod counts) of a helper's short failure reason: plain untrusted text, cleaned and cut. */
export const HELPER_REASON_MAX_CHARS = HELPER_SUMMARY_MAX_CHARS

/** How a turn ended: its `turn.finished` outcome, or `cancelled` for a turn cancelled before it finished. */
export const TraceOutcomeSchema = z.enum(['done', 'interrupted', 'stopped', 'failed', 'cancelled'])
export type TraceOutcome = z.infer<typeof TraceOutcomeSchema>

/**
 * The helper an `Agent` step started, as the chat's `helper.started` named it (`name` is the main agent's own words,
 * untrusted text the browser only shows as text), its done-so-far step count (`steps`, never an estimated total), and
 * how it ended (`ended`: ms from the run's start, done or failed by its call's result; `summary`: its one-line finding on
 * done; `steps`: steps done when it ended; `reason`: short plain untrusted text on failure). No `ended`: the turn ended
 * first. A reopened task draws its helper rows from these.
 */
export const TraceHelperSchema = z.object({
  id: HelperIdSchema, name: z.string().min(1).max(HELPER_NAME_MAX_CHARS), work: HelperWorkSchema,
  steps: z.number().int().min(0).optional(),
  ended: z.object({
    ms: DurationMsSchema, outcome: z.enum(['done', 'failed']),
    summary: z.string().min(1).max(HELPER_SUMMARY_MAX_CHARS).optional(),
    steps: z.number().int().min(0).optional(),
    reason: z.string().min(1).max(HELPER_REASON_MAX_CHARS).optional(),
  }).optional(),
})
export type TraceHelper = z.infer<typeof TraceHelperSchema>

/**
 * `startMs` and `endMs` are ms from the start of the run. `costUpTo`: a model call still open, counted in the trace's cost
 * at its admitted worst case until it closes (so the cost is an upper bound while one is set). `io`: a `tool` step's
 * kept input (eval build, owner only). `outcome` and `errorText`: paired from the SDK `tool_result` (`errorText` capped
 * to 2 KiB and present only when `outcome` is `'error'`). Optional so rows written before outcomes existed still parse.
 * `helper`: on the step that started a helper, the helper (absent on a trace saved before helpers were kept). `by`: on a
 * step a helper made, that helper's id; absent on the main agent's own, and on every step from a server that didn't send it.
 * `ran`: the change this call asked for went out (Always allow, or an OK while the call waited). `refused`: a hook refused
 * the call, so it never ran; the denial's own `fail` step is the one problem counted.
 *
 * Not strict, as `TraceUsageSchema`: a client built before a step gains a field must still read the trace.
 */
export const TraceStepSchema = z.object({
  label: z.string(), kind: TraceStepKindSchema, startMs: DurationMsSchema, endMs: DurationMsSchema, depth: z.number(), detail: z.string(),
  costUpTo: z.boolean().optional(), io: StepIoSchema.optional(),
  outcome: StepOutcomeSchema.optional(), errorText: z.string().max(2048).optional(), helper: TraceHelperSchema.optional(), by: HelperIdSchema.optional(),
  ran: z.literal(true).optional(), refused: z.literal(true).optional(),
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
  /** A routine run's start: its `title` is then the routine's name, and the screen says the two together. */
  ranAtMs: z.number().int().optional(),
  promptVersions: z.array(z.number().int().nullable()).optional(),
  promptApps: z.array(z.array(z.string()).nullable()).optional(),
  usage: TraceUsageSchema.optional(),
  /** How the turn ended; absent on traces saved before it, or on a run's trace of more than one turn. */
  outcome: TraceOutcomeSchema.optional(),
  /** When the run asked a person, a card or a question each once, in ms from its start; absent when it asked nobody. A change that needed no one isn't here. */
  asks: z.array(DurationMsSchema).optional(),
  /** Still going when it was read: its length, cost and steps aren't final, so the page reads it again. */
  running: z.literal(true).optional(),
})
export type Trace = z.infer<typeof TraceSchema>

/**
 * A turn's steps at a glance, on each of its stored answers (route 24), so the steps row shows its final words in the
 * chat's first frame and the full trace is read only when the row opens. `count`: the steps the trace lists, its root left
 * out (what the opened row lists); `durationMs`: the trace's; `helpers`: the helpers it started and how many of them
 * failed, absent with none (the row says "Worked for 46s · 3 helpers, 1 didn't finish"). Read from the trace itself (shared/steps-summary.ts), on the
 * server and in the demo alike, so the two never disagree.
 */
export const StepsSummarySchema = z.object({
  count: z.number().int().nonnegative(), durationMs: DurationMsSchema,
  /** `crew`: each helper in start order, the first tool it used and how it ended, so its character shows before the trace is read. */
  helpers: z.object({
    count: z.number().int().min(1), failed: z.number().int().nonnegative(),
    crew: z.array(z.object({ tool: z.string().optional(), end: z.enum(['done', 'failed', 'stopped']) })).optional(),
  }).optional(),
  /** How the turn ended, so a reopened stopped or failed turn says so in its first frame. */
  outcome: TraceOutcomeSchema.optional(),
  /** The turn's image calls in order (`CallImagesSchema`), so a reopened task shows their pictures where they were, and says which didn't come and why. */
  images: z.array(CallImagesSchema).optional(),
})
export type StepsSummary = z.infer<typeof StepsSummarySchema>
