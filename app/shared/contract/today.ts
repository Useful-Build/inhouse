// Today's contracts (p4-w3.md sections 2 and 5): what the morning check's run returns, what Today stores and serves, the
// reduced wire schema the SDK is given, and the two routes' shapes. The model returns `MorningCheckResult` (checked in
// full by zod on the server); Today never parses prose.
import { z } from 'zod'
import { SetAsideReasonSchema } from './state.ts'
import { InstantSchema, MoneySchema } from './common.ts'
import { ProblemSchema } from './problem.ts'

/** The sample data's severity and area values (src/agent/sample-data/problems.json): the only values a card draws. */
export const SEVERITIES = ['#b97a14', '#b23c22'] as const
export const AREAS = ['Orders', 'Stock', 'Money'] as const
/** The store's areas a read can fail on (what `gaps` names). */
export const GAP_AREAS = ['orders', 'products', 'inventory', 'refunds', 'returns'] as const
/** The server-only gap: more than 10 items came back and 10 are shown. Never in the wire schema. */
export const TOO_MANY = 'too_many'
export const ITEMS_MAX = 10

type GapArea = (typeof GAP_AREAS)[number]
type Severity = (typeof SEVERITIES)[number]
type Area = (typeof AREAS)[number]

/** The store check's eight problem kinds (prompt v1, the p4-w3 addendum's list): a card's `key` is its kind. */
export const PROBLEM_KEYS = ['late-orders', 'unpaid-orders', 'open-returns', 'returns-not-restocked', 'refund-spike', 'low-stock', 'out-of-stock', 'oversold'] as const
export type ProblemKey = (typeof PROBLEM_KEYS)[number]

/**
 * Each kind's card area, the severities it may take (the first is the one a wrong value becomes) and the store areas
 * it is read from (a later check that couldn't read one of them keeps the earlier card: Today build 2, dedupe rule 4).
 */
export const PROBLEM_KINDS: Readonly<Record<ProblemKey, { area: Area; sevs: readonly Severity[]; reads: readonly GapArea[] }>> = {
  'late-orders': { area: 'Orders', sevs: ['#b97a14', '#b23c22'], reads: ['orders'] },
  'unpaid-orders': { area: 'Money', sevs: ['#b97a14'], reads: ['orders'] },
  'open-returns': { area: 'Orders', sevs: ['#b97a14'], reads: ['returns', 'orders'] },
  'returns-not-restocked': { area: 'Stock', sevs: ['#b97a14'], reads: ['returns', 'inventory'] },
  'refund-spike': { area: 'Money', sevs: ['#b23c22'], reads: ['refunds'] },
  'low-stock': { area: 'Stock', sevs: ['#b97a14'], reads: ['orders', 'products', 'inventory'] },
  'out-of-stock': { area: 'Stock', sevs: ['#b23c22'], reads: ['orders', 'products', 'inventory'] },
  oversold: { area: 'Stock', sevs: ['#b23c22'], reads: ['products', 'inventory'] },
}

/** A stored item's key: a kind, or (on rows saved before the kinds were enforced) any slug the old schema took. */
const STORED_KEY = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+){0,5}$/).max(48)

export const MorningCheckItemSchema = z.strictObject({
  key: z.enum(PROBLEM_KEYS),
  sev: z.enum(SEVERITIES),
  area: z.enum(AREAS),
  title: z.string().min(1).max(120),
  sub: z.string().max(200),
  cost: MoneySchema.nullable(),
  costNote: z.string().max(100),
  next: z.string().min(1).max(140),
  found: z.array(z.array(z.string().max(160)).length(2)).max(6),
  sources: z.array(z.strictObject({ n: z.string().min(1).max(40), text: z.string().max(160) })).max(10),
  since: z.string().max(40).nullable(),
})
export type MorningCheckItem = z.infer<typeof MorningCheckItemSchema>

export const MorningCheckResultSchema = z.strictObject({
  coverage: z.enum(['complete', 'incomplete']),
  gaps: z.array(z.enum(GAP_AREAS)).max(5),
  items: z.array(MorningCheckItemSchema).max(ITEMS_MAX),
})
export type MorningCheckResult = z.infer<typeof MorningCheckResultSchema>

/** What Today stores and serves: instants as { iso, ms } (C1), built by the server, never by the model. */
export const TodayItemSchema = MorningCheckItemSchema.omit({ since: true }).extend({
  key: STORED_KEY, id: z.string(), since: InstantSchema.nullable(), foundAt: InstantSchema, routineRun: z.string(),
})
export type TodayItem = z.infer<typeof TodayItemSchema>

/** A set-aside record as Today serves it: `reason` null is an Undo (the row stays, so its `rev` guards the next write). */
export const TodayAsideSchema = z.strictObject({
  reason: SetAsideReasonSchema.nullable(),
  at: InstantSchema,
  by: z.string(),
  loggedAt: InstantSchema,
  rev: z.number().int().min(1),
})
export type TodayAside = z.infer<typeof TodayAsideSchema>

/**
 * Today's numbers on a quiet day (Today redesign, build 1): what the store looked like at the last full check. The demo
 * fills it from its sample data; the product's comes from the server, which reads the store's figures after each check
 * (Today build 2, PR 3: server/today/figures-task.ts), never from the model, and serves it on `GET /api/today`. Never
 * zeros for a missing number: a figure the check couldn't read is null.
 */
export const TodaySummarySchema = z.strictObject({
  /** The tool the figures come from: Shopify only, until another tool's reads are verified. */
  tool: z.literal('shopify'),
  /** When the figures were read. Over a day old, Today says so in amber. */
  asOf: InstantSchema,
  /** Sales in the last 7 days, with the 7 days before for the comparison when known. */
  sales: z.strictObject({ total: MoneySchema, previous: MoneySchema.nullable() }).nullable(),
  /** Paid orders not yet shipped, and when the oldest of them was paid. */
  waiting: z.strictObject({ count: z.number().int().nonnegative(), oldestPaidAt: InstantSchema.nullable() }).nullable(),
  /** Refunds in the last 7 days, and their share of the same days' sales (a fraction, 0.021 is 2.1%) when known. */
  refunds: z.strictObject({ total: MoneySchema, shareOfSales: z.number().nonnegative().nullable() }).nullable(),
})
export type TodaySummary = z.infer<typeof TodaySummarySchema>

/** Route 57 `GET /api/today`: the cards to show (set aside ones left out), the records for every card of the shown run, the later finds and the check's times. */
export const TodayAnswerSchema = z.strictObject({
  items: z.array(ProblemSchema),
  aside: z.record(z.string(), TodayAsideSchema),
  /** Today build 2: the shown items a later check of today found first (not the day's first valid check), and when. */
  newAt: z.record(z.string(), InstantSchema),
  /** Today build 2: the shown run's end (null: none shown) and the check's next scheduled time (null: the check is off). */
  check: z.strictObject({ lastAt: InstantSchema.nullable(), nextAt: InstantSchema.nullable() }),
  /** Today build 2, PR 3: the store's figures from the newest check that read them, up to 7 days old; null when there are none. */
  summary: TodaySummarySchema.nullable(),
})
export type TodayAnswer = z.infer<typeof TodayAnswerSchema>

/** Route 58 `PUT /api/today/:id/aside`: `declined` is P6's, so Today takes only a snooze, a dismissal or an Undo (null). */
export const SetAsideBodySchema = z.strictObject({
  reason: z.enum(['snoozed', 'dismissed']).nullable(),
  ifRev: z.number().int().min(0),
})
export type SetAsideBody = z.infer<typeof SetAsideBodySchema>

/** The wire limits that go into a field's description, because the model can't be held to them (p4-w3.md section 2). */
type Json = Record<string, unknown>
const KEEP = new Set(['type', 'enum', 'required', 'additionalProperties', 'properties', 'items', 'description'])

/**
 * The reduced draft-07 schema the SDK gets as `outputFormat.schema`: types, `enum`, `required`, `additionalProperties:
 * false`, nothing else (the API's constrained decoding refuses `maxLength`, `maxItems` over 1, complex patterns and
 * `format`). A limit it drops goes into the field's `description`. A nullable becomes an `anyOf` with `{ type: 'null' }`. Built from the zod
 * schema, never copied by hand.
 */
export function reduceSchema(node: Json): Json {
  const out: Json = {}
  const notes: string[] = []
  for (const k of ['oneOf', 'allOf', 'not', '$ref']) if (k in node) throw new Error(`reduceSchema: ${k} is not supported`)
  const alt = node.anyOf
  if (Array.isArray(alt)) {
    const nulls = alt.filter(a => (a as Json).type === 'null')
    const rest = alt.filter(a => (a as Json).type !== 'null')
    if (rest.length !== 1 || nulls.length !== 1) throw new Error('reduceSchema: only a nullable union is supported')
    // The documented route for a nullable: `anyOf` the schema and `{ type: 'null' }` (a type list isn't mentioned).
    const { description, ...inner } = reduceSchema(rest[0] as Json)
    return { anyOf: [inner, { type: 'null' }], ...(description ? { description } : {}) }
  }
  if (typeof node.maxLength === 'number') notes.push(`at most ${node.maxLength} characters`)
  if (typeof node.minLength === 'number' && node.minLength > 0) notes.push(`at least ${node.minLength} character${node.minLength === 1 ? '' : 's'}`)
  if (typeof node.maxItems === 'number') notes.push(node.minItems === node.maxItems ? `exactly ${node.maxItems} items` : `at most ${node.maxItems} items`)
  else if (typeof node.minItems === 'number' && node.minItems > 0) notes.push(`at least ${node.minItems} items`)
  if (typeof node.pattern === 'string') notes.push(`matches ${node.pattern}`)
  for (const [k, v] of Object.entries(node)) {
    if (!KEEP.has(k)) continue
    if (k === 'properties') out.properties = Object.fromEntries(Object.entries(v as Json).map(([p, s]) => [p, reduceSchema(s as Json)]))
    else if (k === 'items') out.items = reduceSchema(v as Json)
    else if (k !== 'description') out[k] = v
  }
  // Every object is closed (the structured-outputs docs require `additionalProperties: false` on each).
  if (out.type === 'object') out.additionalProperties = false
  const description = [typeof node.description === 'string' ? node.description : null, ...notes].filter(Boolean).join('; ')
  if (description) out.description = description
  return out
}

/** The wire schema of the morning check's result (`outputFormat.schema`). */
export const morningCheckWireSchema = (): Json => reduceSchema(z.toJSONSchema(MorningCheckResultSchema, { target: 'draft-7', io: 'input' }) as Json)
