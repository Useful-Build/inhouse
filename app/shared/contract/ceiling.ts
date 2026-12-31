// The Inhouse ceiling, per write operation, as its tool's page reads and an Admin sets it.
// `GET /api/ceiling` and `PUT /api/ceiling/:operation`: Admins only (members 403).
// Every word a person reads here is the server's own.
import { z } from 'zod'
import { InstantSchema } from './common.ts'
import { BATCH_ITEMS_MAX, ActionApproverKindSchema } from './actions.ts'
import { GuardrailSchema, RowIfRevSchema } from './permissions.ts'

/** The most records one call may touch before it needs an exact approval (`bulk`): the ceiling's `bulk_threshold` is 1 to this. */
export const BULK_THRESHOLD_MAX = 5

/**
 * The largest limit or unit count anywhere (a ceiling value, a grant's count, one action's units): refund units are
 * the shop's minor currency units, so the top is wide. The audit lines use the same bound, except for a purchase order's
 * total, which no ceiling limits.
 */
export const LIMIT_MAX = 1_000_000_000
const LimitSchema = z.number().int().min(1).max(LIMIT_MAX)

/**
 * What an operation's units are: a count of things in the person's words ("orders", "stock units", "posts"), or money in
 * the shop's minor currency units (`currency` is the shop's ISO 4217 code; null while no connected account names one).
 * A money limit is shown as money in that currency, never as a count.
 */
export const CeilingMeasureSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('count'), label: z.string() }),
  z.object({ kind: z.literal('money'), currency: z.string().regex(/^[A-Z]{3}$/).nullable() }),
])
export type CeilingMeasure = z.infer<typeof CeilingMeasureSchema>

/**
 * One operation's ceiling (`permission_ceiling`, 0720 and 0760). `perDayMax`: the most units any one permission may use
 * in a brand day. `unitsMax`: the largest single call (one item), whatever approves it. `bulkThreshold`: more records
 * than this in one call is an exact approval. `batchMax`: the most items one batch card holds.
 */
export const CeilingValuesSchema = z.object({
  enabled: z.boolean(),
  perDayMax: LimitSchema,
  unitsMax: LimitSchema,
  bulkThreshold: z.number().int().min(1).max(BULK_THRESHOLD_MAX),
  batchMax: z.number().int().min(1).max(BATCH_ITEMS_MAX),
}).strict()
export type CeilingValues = z.infer<typeof CeilingValuesSchema>

/**
 * One operation as the page lists it: every operation in the server's table, with its row or, when it has none yet, off
 * with the suggested values (`rev`, `updatedAt` and `updatedBy` null). `operation` is the server's key, opaque to the
 * client. `guardrails`: the ones its effects always apply (`money`, `customer`, `destructive`, `access`); `bulk` and
 * `count` depend on the call and are said through `bulkThreshold` and the limits. `approverKind`: `admins` for an
 * operation a member may not approve.
 */
export const CeilingRowSchema = CeilingValuesSchema.extend({
  operation: z.string(),
  /** What it does, in plain words: "Add tags to orders". */
  title: z.string(),
  /** A sentence more, in plain words, for the technical page. */
  description: z.string(),
  /** The tool it writes to: "Shopify", "Slack". */
  tool: z.string(),
  /** What its limits count. */
  measure: CeilingMeasureSchema,
  /**
   * Which values mean something for it: `perDay` only where a grant can cover it (no effect flag; an exact-only
   * operation has no daily count), `batch` (`bulkThreshold` and `batchMax`) only where its calls can become a batch.
   * The screen says nothing about a value that doesn't apply; the row still holds it.
   */
  applies: z.object({ perDay: z.boolean(), batch: z.boolean() }),
  guardrails: z.array(GuardrailSchema),
  /** Set beside guardrail `customer` on a change that affects a customer without telling them (an order's hold). */
  customerNotTold: z.literal(true).optional(),
  approverKind: ActionApproverKindSchema,
  /** The values suggested for a new row (the operation's entry). */
  suggested: z.object({ perDayMax: LimitSchema, unitsMax: LimitSchema }),
  /**
   * An Admin set it to Always allow for the whole workspace: it runs without a card, within its limits. Always false on one
   * that always asks (`guardrails`, or `approverKind` `admins`), and once the tool is connected anew.
   */
  always: z.boolean(),
  /** `permission_ceiling.rev`: the `ifRev` for the next change; null while the operation has no row. */
  rev: z.number().int().min(1).nullable(),
  updatedAt: InstantSchema.nullable(),
  /** Who made the last change (a member id, or the test build's actor); null while the operation has no row. */
  updatedBy: z.string().nullable(),
})
export type CeilingRow = z.infer<typeof CeilingRowSchema>

/** `GET /api/ceiling`. `can.edit`: this viewer may change it now; display only, the PUT checks again. */
export const CeilingListSchema = z.object({
  items: z.array(CeilingRowSchema),
  can: z.object({ edit: z.boolean() }),
})
export type CeilingList = z.infer<typeof CeilingListSchema>

/**
 * `PUT /api/ceiling/:operation`: the whole row's new values. `ifRev`: the row's `rev` last read, or null to create a row
 * that doesn't exist yet (refused as a conflict when one does). Lowering any value raises `lowered_rev`. Answers
 * with the operation's row as it now is. `always`: Always allow for the whole workspace, on or off; left out, it stays as it
 * is (a change of limits). Refused for an operation that always asks (`invalid`) and while its tool isn't connected
 * (`conflict`, `not_connected`). Switching the operation off ends it.
 */
export const UpdateCeilingInputSchema = CeilingValuesSchema.extend({ ifRev: RowIfRevSchema.nullable(), always: z.boolean().optional() }).strict()
  .refine(v => v.enabled || v.always !== true, 'An operation that is off is never always allowed')
export type UpdateCeilingInput = z.infer<typeof UpdateCeilingInputSchema>
