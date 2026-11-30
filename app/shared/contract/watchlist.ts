// Stage 1 M5 (M5-A, N56 and N60): the watchlist. A check is a saved script the agent suggested and an Admin accepted; a
// poll runs it through code mode and the server judges what it returns. Shapes only: routes 183 to 187 answer `not_built`
// until M5-W, and `watchlist_suggest` is listed only while `PROACTIVE_ON` is on. A script and its tool list are never the
// model's to change after the Admin accepted them (the hash and `tools` are pinned).
import { z } from 'zod'
import { InstantSchema } from './common.ts'
import { MemberIdSchema } from './members.ts'
import { RowIfRevSchema } from './permissions.ts'

const RANDOM = '[A-Za-z0-9_-]{22}'

/** A check's id: `wc_` + 128 random bits (N56). */
export const WatchCheckIdSchema = z.string().regex(new RegExp(`^wc_${RANDOM}$`))
export type WatchCheckId = z.infer<typeof WatchCheckIdSchema>

/** N56's caps and bounds, in one place. The quotas in `PROACTIVE_QUOTAS` (proactive.ts) hold the counts. */
export const WATCH_LIMITS = { nameMax: 140, scriptMax: 8000, fieldMax: 64, watchFieldsMax: 8, valueMax: 200, toolsMax: 100, toolNameMax: 200, itemsMax: 200, entityMax: 200 } as const

/** `suggested` waits for an Admin; `declined` and `removed` are kept (a removed check 30 days) so a decision is never silent. */
export const WATCH_STATES = ['suggested', 'active', 'declined', 'removed'] as const
export const WatchStateSchema = z.enum(WATCH_STATES)
export type WatchState = z.infer<typeof WatchStateSchema>

/** `threshold`: the rule alone decides, every candidate is a finding. `triage`: a candidate also goes to the triage call (N61). */
export const WATCH_MODES = ['threshold', 'triage'] as const
export const WatchModeSchema = z.enum(WATCH_MODES)
export type WatchMode = z.infer<typeof WatchModeSchema>

/** How the last poll ended (N60): `paused` is Shopify paused or missing, shown as "couldn't check", never silence. */
export const WATCH_STATUSES = ['complete', 'incomplete', 'failed', 'paused'] as const
export const WatchStatusSchema = z.enum(WATCH_STATUSES)
export type WatchStatus = z.infer<typeof WatchStatusSchema>

/** The rule's comparisons (N60). `changed` is deferred. */
export const WATCH_OPS = ['<', '<=', '>', '>=', '=', '!='] as const
export const WatchOpSchema = z.enum(WATCH_OPS)
export type WatchOp = z.infer<typeof WatchOpSchema>

/** A field name in an item the script returns: an identifier, never a path or an expression. */
export const WatchFieldSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/)

/** The rule (`rule_json`, N60): a field, a comparison and a value, evaluated by the server on the script's items. */
export const WatchRuleSchema = z.strictObject({
  field: WatchFieldSchema,
  op: WatchOpSchema,
  value: z.union([z.number().finite(), z.string().max(WATCH_LIMITS.valueMax)]),
})
export type WatchRule = z.infer<typeof WatchRuleSchema>

/** A check's poll interval in minutes: 30 to 1,440 (N56). */
export const WatchEverySchema = z.number().int().min(30).max(1440)

/** A check's name (our name shape, 1 to 140 characters). */
export const WatchNameSchema = z.string().min(1).max(WATCH_LIMITS.nameMax)

/** A tool the check may call, by its name as the hub lists it (`tools_json`). */
export const WatchToolSchema = z.string().min(1).max(WATCH_LIMITS.toolNameMax)

/** The SHA-256 of the script, hex: what an Admin accepts and what a poll checks before it runs anything. */
export const ScriptHashSchema = z.string().regex(/^[0-9a-f]{64}$/)

/**
 * `watchlist_suggest`'s input (N56): what the agent proposes. The server dry-runs `script` in the calling chat's own run
 * scope, records the tools it called as `tools`, and writes a `suggested` row. `entity` names the item field that
 * identifies one thing; `watch` names the fields besides the rule's that move a finding's fingerprint (N62).
 */
export const WatchDefinitionSchema = z.strictObject({
  name: WatchNameSchema,
  script: z.string().min(1).max(WATCH_LIMITS.scriptMax),
  mode: WatchModeSchema,
  rule: WatchRuleSchema,
  entity: WatchFieldSchema,
  watch: z.array(WatchFieldSchema).max(WATCH_LIMITS.watchFieldsMax).refine(w => new Set(w).size === w.length, 'Each field once'),
  every: WatchEverySchema,
  urgent: z.boolean(),
})
export type WatchDefinition = z.infer<typeof WatchDefinitionSchema>

/**
 * One check as route 183 serves it. `script` only for an Admin or the Inhouse team under a live grant (a Member never
 * sees it); `scriptHash` and `tools` always, so a Member sees what it reads. `lastPolled`, `nextDue` and `lastStatus` are
 * null until the first poll.
 */
export const WatchCheckSchema = z.strictObject({
  id: WatchCheckIdSchema,
  rev: RowIfRevSchema,
  state: WatchStateSchema,
  name: WatchNameSchema,
  mode: WatchModeSchema,
  rule: WatchRuleSchema,
  entity: WatchFieldSchema,
  watch: z.array(WatchFieldSchema).max(WATCH_LIMITS.watchFieldsMax),
  every: WatchEverySchema,
  urgent: z.boolean(),
  mayAct: z.boolean(),
  enabled: z.boolean(),
  /** The tools the suggestion's dry run called: the only tools a poll may call. */
  tools: z.array(WatchToolSchema).max(WATCH_LIMITS.toolsMax),
  scriptHash: ScriptHashSchema,
  script: z.string().max(WATCH_LIMITS.scriptMax).optional(),
  suggestedBy: MemberIdSchema.nullable(),
  acceptedBy: MemberIdSchema.nullable(),
  acceptedAt: InstantSchema.nullable(),
  lastPolled: InstantSchema.nullable(),
  nextDue: InstantSchema.nullable(),
  lastStatus: WatchStatusSchema.nullable(),
})
export type WatchCheck = z.infer<typeof WatchCheckSchema>

/** Route 183 `GET /api/watchlist`: the checks (suggested and active first, then the rest) and what the active ones plan a day. */
export const WatchlistAnswerSchema = z.strictObject({
  checks: z.array(WatchCheckSchema).max(200),
  plannedPollsPerDay: z.number().int().min(0),
})
export type WatchlistAnswer = z.infer<typeof WatchlistAnswerSchema>

/** What an Admin may change on a check (N56): never the script or its tools. */
const editable = {
  name: WatchNameSchema.optional(),
  every: WatchEverySchema.optional(),
  urgent: z.boolean().optional(),
  mayAct: z.boolean().optional(),
  enabled: z.boolean().optional(),
}
const anyEditable = (b: { name?: unknown; every?: unknown; urgent?: unknown; mayAct?: unknown; enabled?: unknown }) =>
  b.name !== undefined || b.every !== undefined || b.urgent !== undefined || b.mayAct !== undefined || b.enabled !== undefined

/** Route 184 `POST /api/watchlist/:id/accept`: by the script's hash and the rev read; the Admin may also set what N56 allows. */
export const AcceptWatchBodySchema = z.strictObject({ scriptHash: ScriptHashSchema, ifRev: RowIfRevSchema, ...editable })
export type AcceptWatchBody = z.infer<typeof AcceptWatchBodySchema>

/** Route 185 `POST /api/watchlist/:id/decline`, and route 187 `DELETE /api/watchlist/:id` (a soft removal). */
export const WatchRevBodySchema = z.strictObject({ ifRev: RowIfRevSchema })
export type WatchRevBody = z.infer<typeof WatchRevBodySchema>

/** Route 186 `PUT /api/watchlist/:id`: any of the editable fields, at the rev read. */
export const UpdateWatchBodySchema = z.strictObject({ ifRev: RowIfRevSchema, ...editable }).refine(anyEditable, { message: 'Say what to change', path: ['name'] })
export type UpdateWatchBody = z.infer<typeof UpdateWatchBodySchema>

/**
 * What a poll's script returns (N60): `complete` only when it looked at everything, and at most 200 items, each an object.
 * An item's `entity` and its fields are judged by the server one item at a time (a missing or over-long entity drops the
 * item and makes the poll `incomplete`), so the items stay loose here: anything that isn't this shape fails the poll.
 */
export const PollResultSchema = z.strictObject({
  complete: z.boolean(),
  items: z.array(z.record(z.string(), z.unknown())).max(WATCH_LIMITS.itemsMax),
})
export type PollResult = z.infer<typeof PollResultSchema>
