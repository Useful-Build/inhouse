// Results (route 190): what the agent found, what people approved, what was done and whether it held, for one week or one
// month. Every number is counted by the server from stored records, and every row names the record that proves it. Never
// an estimate. The objects aren't strict: a tab open across a deploy that adds a key goes on reading.
import { z } from 'zod'
import { ActionIdSchema } from './actions.ts'
import { ChatIdSchema } from './chat-ids.ts'
import { InstantSchema, MoneySchema } from './common.ts'
import { MemberIdSchema } from './members.ts'
import { LocalDateSchema } from './reorder.ts'
import { SEVERITIES } from './today-kinds.ts'

/** `2026-12` for a month, or `week-2026-12-14` for the week that starts on that Monday. */
export const RESULTS_PERIOD = /^(\d{4}-(0[1-9]|1[0-2])|week-\d{4}-\d{2}-\d{2})$/
export const ResultsPeriodSchema = z.string().regex(RESULTS_PERIOD)

/** A routine run's report (route 175) to open as the proof, only for a viewer who may read it. */
const RunRefSchema = z.object({ routineId: z.string().min(1), chatId: z.string().min(1) })

/**
 * One problem: its kind, from the first day a check found it to the last. A later check that read everything the kind needs
 * and didn't find it ends the problem; found again after that, it's another one.
 */
export const ResultsFoundSchema = z.object({
  id: z.string(),
  kind: z.string(),
  name: z.string(),
  /** The title of its first card, as Today showed it to the team. */
  title: z.string(),
  sev: z.enum(SEVERITIES),
  first: LocalDateSchema,
  last: LocalDateSchema,
  /** No check has found it gone yet. */
  open: z.boolean(),
  run: RunRefSchema.optional(),
})

/** Money on real records, by what it was for and its currency. Never an estimate. A purchase order's is what the brand agreed to buy: Inhouse pays nobody. */
export const RESULTS_MONEY = ['refunds', 'purchase_orders'] as const
export type ResultsMoney = (typeof RESULTS_MONEY)[number]

/** What became of the changes one yes covered, record by record. They add up to `approved`. */
const ChangeCounts = {
  approved: z.number().int().nonnegative(),
  done: z.number().int().nonnegative(),
  /** It didn't happen: refused, failed, only partly done, or taken back before it went out. */
  notDone: z.number().int().nonnegative(),
  /** A person still has to say whether it went out. */
  unclear: z.number().int().nonnegative(),
  /** On its way. */
  open: z.number().int().nonnegative(),
}
export const ResultsChangeSchema = z.object({
  id: ActionIdSchema,
  /** The change in our own words: its card's title for a viewer who may open the card, else what kind of change it is. */
  what: z.string(),
  at: InstantSchema,
  by: MemberIdSchema,
  ...ChangeCounts,
  /** Money it moved or committed: what for, how many times, and the amount for a viewer who may open the card. */
  money: z.array(z.object({ what: z.enum(RESULTS_MONEY), currency: z.string(), count: z.number().int().positive(), total: MoneySchema.optional() })),
  /** The task it was asked in: the asker's own only. */
  taskId: ChatIdSchema.nullable(),
})

/**
 * Whether a finished fix held for 7 days. `held`: checks went on reading its area and none found those records again.
 * `back`: one did. `soon`: its 7 days aren't over, or no check has looked since. `unknown`: the checks can't tell (none read the area in the days after, or a card
 * named only some of its records).
 */
export const HELD_STATES = ['held', 'back', 'soon', 'unknown'] as const
export type HeldState = (typeof HELD_STATES)[number]
export const ResultsFixSchema = z.object({
  id: z.string(),
  kind: z.string(),
  name: z.string(),
  /** The title of the card it was started from; null once that card is past its retention. */
  title: z.string().nullable(),
  state: z.enum(HELD_STATES),
  /**
   * On an `unknown`: a team's rule left records of the kind out of the checks that would have told, and none of them found
   * it, so there is no fix to judge. Beside the state, not one of its own: a tab open across the deploy refuses a state it doesn't know.
   */
  leftOut: z.boolean().optional(),
  closedAt: InstantSchema,
  /** When its 7 days are over. */
  dueAt: InstantSchema,
  /** The fix's counted line ("All 7 changes done."). */
  line: z.string(),
  by: MemberIdSchema,
  /** The starter's own task only. */
  taskId: ChatIdSchema.nullable(),
  /** The check that found it again, or the last one that says it held. */
  run: RunRefSchema.optional(),
})

export const ResultsAnswerSchema = z.object({
  period: ResultsPeriodSchema,
  /** The first day of the period and the day after its last, in the brand's zone. */
  from: LocalDateSchema,
  to: LocalDateSchema,
  /** The first month there is anything to show for, for the picker; null with no check yet. */
  firstMonth: z.string().regex(/^\d{4}-\d{2}$/).nullable(),
  /** The checks of the period that gave a result. */
  checks: z.number().int().nonnegative(),
  found: z.array(ResultsFoundSchema),
  changes: z.object({ ...ChangeCounts, rows: z.array(ResultsChangeSchema) }),
  fixes: z.array(ResultsFixSchema),
  money: z.array(z.object({ what: z.enum(RESULTS_MONEY), total: MoneySchema, count: z.number().int().positive() })),
})
export type ResultsAnswer = z.infer<typeof ResultsAnswerSchema>
export type ResultsFound = z.infer<typeof ResultsFoundSchema>
export type ResultsChange = z.infer<typeof ResultsChangeSchema>
export type ResultsFix = z.infer<typeof ResultsFixSchema>
