// Values every resource shares: the stages, the demo scenarios, a model's effort and the error codes.
import { z } from 'zod'
import { CONNECT_REASON_CODES } from '../connect-reasons.ts'
import { RESOURCE_KEYS } from './keys.ts'

export const StageSchema = z.enum(['Watch', 'Act', 'Run'])
export type Stage = z.infer<typeof StageSchema>

/** 0 Watch, 1 Act, 2 Run. `need` fields in the sample data use the same index. */
export const StageIndexSchema = z.union([z.literal(0), z.literal(1), z.literal(2)])
export type StageIndex = z.infer<typeof StageIndexSchema>

export const ScenarioSchema = z.enum([
  'Normal', 'First day', 'Setup hidden', 'Quiet day', 'Check failed', 'Busy morning', 'Partly checked', 'Checking now', 'All handled', 'Store disconnected', "Couldn't load",
  'First check due', 'Shopify only', 'Tools unreadable', 'Loading', 'Tool disconnected', 'Cap reached',
])
export type Scenario = z.infer<typeof ScenarioSchema>

/** How hard a model thinks, as the engine names it. */
export const EffortSchema = z.enum(['low', 'medium', 'high', 'xhigh', 'max'])
export type Effort = z.infer<typeof EffortSchema>

export const AgentErrorCodeSchema = z.enum([
  'offline', 'forbidden', 'conflict', 'not_found', 'unavailable', 'unknown',
  // A missing or bad sign-in, too many requests, a spending cap hit and a body or value that fails its schema.
  'unauthorized', 'rate_limited', 'cap_reached', 'invalid',
  // A connected tool's server answered, but in a form the hub can't read (hub code upstream_malformed). A 502.
  'bad_answer',
])
export type AgentErrorCode = z.infer<typeof AgentErrorCodeSchema>

/** Why a request was refused, when the code alone doesn't say. The UI reads `not_invited` and `removed` as "You're not on this team". */
export const ErrorReasonSchema = z.enum([
  'not_invited', 'removed', 'bad_origin', 'not_owner', 'wrong_scope', 'last_admin',
  'already_member', 'bad_type', 'too_large',
  // Chat refusals.
  'paused', 'draining', 'model_off', 'turn_ended', 'provider_changed', 'queue_full', 'key_reused', 'session_damaged',
  'waiting_answer', 'pool_full', 'budget_busy', 'too_many', 'bad_name',
  // A task in a Slack thread is asked there, where others may read it.
  'in_slack',
  // A monthly cap above its ceiling (route 10, 400 `invalid`).
  'over_ceiling',
  // Route 39's refusals (the server sends them as `invalid`; the client tells them apart).
  'type_not_allowed', 'length_required', 'length_mismatch', 'hash',
  // Route 54: a Run now while another is open; a team routine below its stage.
  'run_open', 'stage',
  // A team routine past the brand's cap (the routine_create tool); an empty Library upload (row 63).
  'routine_limit', 'empty',
  // The Tools routes' refusals.
  'not_configured', 'not_disconnectable', 'not_connected',
  // The notice channel list's refusals (route 75 conflicts, route 74 while Slack can't be used).
  'shared_channel', 'archived', 'not_public', 'not_member', 'not_found', 'name_taken', 'slack_not_connected',
  // Route 87: taking a team skill back to Just me when its maker's data is deleted (it would load for nobody).
  'no_owner',
  // Route 87: sharing or taking back a skill past a cap (25 shared, 10 private each, 384 KiB for a run's skills).
  'team_skill_limit', 'private_skill_limit', 'skills_run_limit', 'skills_too_large',
  // An answer past the largest call the ceiling allows now (a ceiling lowered since the card was made); a batch
  // answer whose totals aren't those of its items 1 to `upTo` (409, with the card as `current`).
  'over_limit', 'totals_changed',
  // Route 192: the store check already follows as many rules as it can.
  'check_rules_full',
  // A route landed before the package that fills it (503).
  'not_built',
  // A warm-up (route 48) refused: a runner's container didn't start, failed its /health read, or shared no protocol version.
  'runner_start', 'runner_health', 'runner_protocol',
  // A connection route's hub refusal, named by the hub's own code when no plain reason below says it (kit.ts `connectionFailure`).
  'scope_mismatch', 'key_unavailable', 'write_refused', 'state_invalid', 'workspace_mismatch', 'needs_key', 'definition_changed',
  'needs_input', 'leak', 'client_fault',
  // Why detect, the check or a credential refused, one of the fixed plain reasons (400 `invalid`).
  ...CONNECT_REASON_CODES,
])
export type ErrorReason = z.infer<typeof ErrorReasonSchema>

/** A refused request can include the current record on a stale `ifRev`, or null if the record is gone. */
export const ErrorBodySchema = z.object({
  error: z.object({
    code: AgentErrorCodeSchema,
    // A reason this build doesn't know (a newer server's) is dropped, and the error keeps its code.
    reason: ErrorReasonSchema.optional().catch(undefined),
    /** The refusal in the server's own words, for a reason whose words need a value (the limit an approval is past). */
    detail: z.string().max(300).optional().catch(undefined),
    current: z.record(z.string(), z.unknown()).nullable().optional(),
  }),
})
export type ErrorBody = z.infer<typeof ErrorBodySchema>

/** One entry per list in `AgentData`, so a failed read names what failed (C3). `members` and `audit` also page. */
export const ResourceKeySchema = z.enum(RESOURCE_KEYS)
export type ResourceKey = z.infer<typeof ResourceKeySchema>

/** Where one resource stands: loading, ready, or failed with the error's code (and its reason: `not_invited` and `removed` show "You're not on this team"). */
export const ResourceStatusSchema = z.object({ status: z.enum(['loading', 'ready', 'error']), error: AgentErrorCodeSchema.optional(), reason: ErrorReasonSchema.optional() })
export type ResourceStatus = z.infer<typeof ResourceStatusSchema>

/** Two strings shown side by side: a label and its value, or a text and its source number. */
export const PairSchema = z.tuple([z.string(), z.string()])

/** One moment: an ISO 8601 date and time with its offset, and the same moment as epoch ms. Both always agree. */
export const InstantSchema = z.object({ iso: z.iso.datetime({ offset: true }), ms: z.number().int() })
  .refine(v => Date.parse(v.iso) === v.ms, { message: 'iso and ms name different moments' })
export type Instant = z.infer<typeof InstantSchema>

/** An amount in the currency's minor unit (cents for USD) and its ISO 4217 code. */
export const MoneySchema = z.object({ minor: z.number().int(), currency: z.string().regex(/^[A-Z]{3}$/) })
export type Money = z.infer<typeof MoneySchema>

/** A wall-clock time in the brand's time zone, for a schedule ("6:00 AM" every weekday). */
export const ClockTimeSchema = z.object({ hour: z.number().int().min(0).max(23), minute: z.number().int().min(0).max(59) })
export type ClockTime = z.infer<typeof ClockTimeSchema>

/**
 * A sentence with times in it: `text` names each time as `{key:time}` ("6:04 AM") or `{key:weekday}` ("Thu, Nov 19"),
 * and `times` holds each key's instant. The UI writes the sentence through format.ts (`fmtProse`), so every time in it
 * shows in the same zone as the rest of the screen.
 */
export const ProseSchema = z.object({ text: z.string(), times: z.record(z.string(), InstantSchema) })
export type Prose = z.infer<typeof ProseSchema>

/** A length of time in ms. */
export const DurationMsSchema = z.number().nonnegative()
