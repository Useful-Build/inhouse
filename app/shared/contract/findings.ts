// Stage 1 M5 (M5-A, N61, N62, N69, N70): what a poll finds and what happens to it: a finding, the triage call's answer, the
// morning brief and a background run's result. Shapes only; nothing writes them until M5-D, M5-T, M5-B and M5-E2. Every
// word a team surface shows from these is the server's own, with counts, accepted check names and the rule's field
// values: never a tool's raw result, a script or a model's text (N64).
import { z } from 'zod'
import { InstantSchema } from './common.ts'
import { PoolStateSchema } from './proactive.ts'
import { RowIfRevSchema } from './permissions.ts'
import { WatchCheckIdSchema, WatchNameSchema, WatchFieldSchema, WATCH_LIMITS } from './watchlist.ts'

const RANDOM = '[A-Za-z0-9_-]{22}'
const SHA256 = /^[0-9a-f]{64}$/

/** A finding's row id: `fd_` + 128 random bits. Today shows it under its own `p_` id (N62). */
export const FindingIdSchema = z.string().regex(new RegExp(`^fd_${RANDOM}$`))
export type FindingId = z.infer<typeof FindingIdSchema>

/** `dedupe_key` (N62): the SHA-256 of `<check_id>|<entity_key>`, hex, from the server's rows, never model text. */
export const DedupeKeySchema = z.string().regex(SHA256)
/** The fingerprint (N62): the SHA-256 of the canonical JSON of the rule's field and the `watch` fields only, hex. */
export const FingerprintSchema = z.string().regex(SHA256)

export const FINDING_STATES = ['open', 'resolved'] as const
export const FindingStateSchema = z.enum(FINDING_STATES)
export type FindingState = z.infer<typeof FindingStateSchema>

/**
 * What triage decided (N61): `tell` a finding, `ask` a finding marked "Needs a decision" (no run), `act` a finding and a
 * run when the check has `may_act`. A finding's row never holds `nothing`: that writes no finding.
 */
export const FINDING_VERDICTS = ['tell', 'ask', 'act'] as const
export const FindingVerdictSchema = z.enum(FINDING_VERDICTS)
export type FindingVerdict = z.infer<typeof FindingVerdictSchema>

/** Where a finding's run stands, from the outbox's end state of the run's actions, never from the run's words (N62). */
export const FINDING_STATUSES = ['none', 'run_waiting', 'run_started', 'handled', 'needs_decision', 'not_handled'] as const
export const FindingStatusSchema = z.enum(FINDING_STATUSES)
export type FindingStatus = z.infer<typeof FindingStatusSchema>

/** A field value a finding keeps (the rule's field and the `watch` fields): a short scalar. */
export const FindingFieldValueSchema = z.union([z.string().max(WATCH_LIMITS.valueMax), z.number().finite(), z.boolean(), z.null()])
/** `fields_json`: the rule's field and the `watch` fields, at most 9 (the rule's plus 8), 2 KB once serialised (D checks the bytes). */
export const FINDING_FIELDS_MAX = 9
export const FindingFieldsSchema = z.record(WatchFieldSchema, FindingFieldValueSchema)
  .refine(f => Object.keys(f).length <= FINDING_FIELDS_MAX, `At most ${FINDING_FIELDS_MAX} fields`)

/** A finding as the server holds it (N62's table), served to Today and the brief with the check's accepted name. */
export const FindingSchema = z.strictObject({
  id: FindingIdSchema,
  dedupeKey: DedupeKeySchema,
  checkId: WatchCheckIdSchema,
  checkName: WatchNameSchema,
  /** The item's `entity` string as given, never lower-cased or cut (N60); at most 200 characters. */
  entityKey: z.string().min(1).max(WATCH_LIMITS.entityMax),
  episode: z.number().int().min(1),
  state: FindingStateSchema,
  urgent: z.boolean(),
  fields: FindingFieldsSchema,
  prevFields: FindingFieldsSchema.nullable(),
  fingerprint: FingerprintSchema,
  verdict: FindingVerdictSchema,
  status: FindingStatusSchema,
  firstSeen: InstantSchema,
  lastSeen: InstantSchema,
  lastChanged: InstantSchema,
  rev: RowIfRevSchema,
})
export type Finding = z.infer<typeof FindingSchema>

// ---------- N61: the triage call ----------

/** What triage answers per candidate: `nothing` (no finding), or a finding's verdict. */
export const TRIAGE_VERDICTS = ['nothing', 'tell', 'ask', 'act'] as const
export const TriageVerdictSchema = z.enum(TRIAGE_VERDICTS)
export type TriageVerdict = z.infer<typeof TriageVerdictSchema>

/** A candidate's id in a triage call: the server's own, `c1` to `c10`, never an entity key or model text. */
export const TriageCandidateIdSchema = z.string().regex(/^c(?:[1-9]|10)$/)

/**
 * The triage call's whole answer (N61): one verdict per candidate id, nothing else (no free text is kept). A missing,
 * doubled or unknown id, or anything that doesn't parse, is `tell` for the affected candidates, decided by the caller.
 */
export const TriageAnswerSchema = z.strictObject({
  verdicts: z.array(z.strictObject({ id: TriageCandidateIdSchema, verdict: TriageVerdictSchema })).max(10),
})
export type TriageAnswer = z.infer<typeof TriageAnswerSchema>

// ---------- N69: the brief ----------

/**
 * The morning brief's body (`proactive_briefs.body_json`), counted from rows by the server with no model. A brief with
 * nothing to say is never built, so every count being 0 never happens. `coverage` names the accepted checks with a coverage
 * problem; `morningCheckItems` is the morning check's latest item count (null: it hasn't run or is off).
 */
export const ProactiveBriefSchema = z.strictObject({
  localDate: z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/),
  builtAt: InstantSchema,
  opened: z.number().int().min(0),
  changed: z.number().int().min(0),
  resolved: z.number().int().min(0),
  sent: z.number().int().min(0),
  undone: z.number().int().min(0),
  failed: z.number().int().min(0),
  waiting: z.number().int().min(0),
  coverage: z.array(WatchNameSchema).max(10),
  pool: PoolStateSchema,
  morningCheckItems: z.number().int().min(0).nullable(),
})
export type ProactiveBrief = z.infer<typeof ProactiveBriefSchema>

// ---------- N70: a background run ----------

/** `proactive_runs.state`: `lost` is a started run not ended after 45 minutes; `refused` a submit that didn't take. */
export const PROACTIVE_RUN_STATES = ['claimed', 'started', 'ended', 'lost', 'refused'] as const
export const ProactiveRunStateSchema = z.enum(PROACTIVE_RUN_STATES)
export type ProactiveRunState = z.infer<typeof ProactiveRunStateSchema>

/**
 * The run's structured result (N70), the whole of what `proactive-end` reads: the handler never parses prose, and sets the
 * finding's `status` from the outbox's end state of the run's actions. `handled`: it says it did what it could;
 * `needs_decision`: a person has to; `nothing`: there was nothing to do.
 */
export const PROACTIVE_RUN_OUTCOMES = ['handled', 'needs_decision', 'nothing'] as const
export const ProactiveRunResultSchema = z.strictObject({ outcome: z.enum(PROACTIVE_RUN_OUTCOMES) })
export type ProactiveRunResult = z.infer<typeof ProactiveRunResultSchema>
