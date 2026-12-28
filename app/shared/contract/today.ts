// Today's contracts (p4-w3.md sections 2 and 5): what the morning check's run returns, what Today stores and serves, the
// reduced wire schema the SDK is given, and the two routes' shapes. The model returns `MorningCheckResult` (checked in
// full by zod on the server); Today never parses prose.
import { z } from 'zod'
import { SetAsideReasonSchema } from './state.ts'
import { InstantSchema, MoneySchema } from './common.ts'
import { ProblemSchema } from './problem.ts'
import { ReorderSchema, StoredReorderSchema } from './reorder.ts'
import { LEAD_KINDS, PicksSchema } from './picks.ts'
import { ChatIdSchema } from './chat-ids.ts'
import { MemberIdSchema } from './members.ts'
import { ModelIdSchema } from './runs.ts'
import { CheckRuleIdSchema, LeftOutSchema, RuleWordsSchema } from './check-rules.ts'
import { CHECK_RULES_MAX } from './today-reasons.ts'
import { AREAS, CHECK_TOOLS, GAPS, ITEMS_MAX, KIND_KEYS, LEAD_VALUE, MEASURES, SEVERITIES } from './today-kinds.ts'

export { AREAS, CHECK_TOOLS, GAP_AREAS, GAPS, ITEMS_MAX, KIND_KEYS, PROBLEM_KEYS, PROBLEM_KINDS, READ_UNITS, SEVERITIES } from './today-kinds.ts'
export type { CheckTool, DueStyle, ProblemKey, StoredGap, UnitKey } from './today-kinds.ts'

/** A stored item's key: a kind, or (on rows saved before the kinds were enforced) any slug the old schema took. */
const STORED_KEY = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+){0,5}$/).max(48)

/** The most `found` rows and sources one item holds, on the wire and stored. */
const FOUND_MAX = 6
export const SOURCES_MAX = 10
const SourceShape = z.strictObject({ n: z.string().min(1).max(40), text: z.string().max(160) })

export const MorningCheckItemSchema = z.strictObject({
  key: z.enum(KIND_KEYS),
  sev: z.enum(SEVERITIES),
  area: z.enum(AREAS),
  title: z.string().min(1).max(120),
  sub: z.string().max(200),
  /**
   * The card's big number, for a kind that doesn't lead with money (`PROBLEM_KINDS[k].headline`); null when the check
   * can't give it. Absent from an item written before the wire asked for it.
   */
  number: z.number().nullable().optional(),
  /** What `number` measures, for a kind whose rule has more than one measure; null for every other. Absent like `number`. */
  measure: z.enum(MEASURES).nullable().optional(),
  cost: MoneySchema.nullable(),
  costNote: z.string().max(100),
  next: z.string().min(1).max(140),
  found: z.array(z.array(z.string().max(160)).length(2)).max(FOUND_MAX),
  sources: z.array(SourceShape).max(SOURCES_MAX),
  since: z.string().max(40).nullable(),
})

/** The most leads a result keeps: enough for a day's set and a Shuffle or two, few enough to stay cheap to write. */
export const LEADS_MAX = 8

/**
 * Something worth a look that needs no person today (New Task's picks, the clear day's "Worth a look"). The model
 * names only the kind, its tool (which must be the kind's own, shared/picks.ts `LEADS`), the short figure it read and
 * the sales change's percent (`LEAD_VALUE`); the question itself is fixed in shared/picks.ts.
 */
const LeadShape = z.strictObject({
  kind: z.enum(LEAD_KINDS),
  tool: z.enum(CHECK_TOOLS),
  fact: z.string().min(1).max(100),
  value: z.string().regex(LEAD_VALUE)
    .describe('sales-change only: the size of the change as a percent with one decimal and no sign, like 12.4%; null for every other kind').nullable(),
})
export const MorningCheckLeadSchema = LeadShape.refine(l => l.kind === 'sales-change' || l.value === null, 'only sales-change takes a value')
export type MorningCheckLead = z.infer<typeof MorningCheckLeadSchema>

/**
 * The kinds that also hold when more than `ITEMS_MAX` do, by key alone: every kind that holds is either a card or named
 * here, so one past the cap never reads as clear, and the result stays far under its size cap (a full card for each of
 * them would not fit).
 */
const MoreSchema = z.array(z.enum(KIND_KEYS)).max(KIND_KEYS.length)
  .describe(`the key of every kind that also holds but has no item because ${ITEMS_MAX} items came first; empty when every kind that holds is an item`)

/**
 * What the team's rules left out (check-rules.ts), one entry a rule. `rule` is its number in the turn's text, and `kind`
 * says which kind it was used on, so a rule used on another kind than its own is seen and refused.
 */
const IgnoredSchema = z.array(z.strictObject({
  rule: z.number().int().min(1).describe("the rule's number, as the team's rules in this message list it"),
  kind: z.enum(KIND_KEYS),
  count: z.number().int().min(1).describe('how many records the rule left out, at least 1'),
  sev: z.enum(SEVERITIES).describe('the severity the item of only those records would have had'),
})).max(CHECK_RULES_MAX)
  .describe("one entry for each of the team's rules that left a record out; empty when none did or the message lists no rules")
export type MorningCheckIgnored = z.infer<typeof IgnoredSchema>[number]

export const MorningCheckResultSchema = z.strictObject({
  coverage: z.enum(['complete', 'incomplete']),
  /** What the run couldn't read in full: a Shopify area by its bare name (as before other tools), or a `<tool>:<area>` unit. */
  gaps: z.array(z.enum(GAPS)).max(GAPS.length),
  items: z.array(MorningCheckItemSchema).max(ITEMS_MAX),
  leads: z.array(MorningCheckLeadSchema).max(LEADS_MAX),
  /** Absent from a result written before the wire asked for it: none. */
  more: MoreSchema.optional(),
  /** Absent from a result written before the wire asked for it: none. */
  ignored: IgnoredSchema.optional(),
})
export type MorningCheckResult = z.infer<typeof MorningCheckResultSchema>

/** What Today stores and serves: instants as { iso, ms } (C1), built by the server, never by the model. */
export const TodayItemSchema = MorningCheckItemSchema.omit({ since: true }).extend({
  key: STORED_KEY, id: z.string(), since: InstantSchema.nullable(), foundAt: InstantSchema, routineRun: z.string(),
  /** Set by the store when a later run of the same day found the card red after an earlier one found it amber. */
  escalated: z.literal(true).optional(),
  /** When it turned red that day, or when a product became late on an already-red low-stock card, by a later run or a saved supply fact: one set aside before then comes back (server/today/store.ts `hides`). */
  redAtMs: z.number().optional(),
  /** The low stock card's sum (server/stock/card.ts); absent from every other kind, and from a card the model once made. */
  reorder: ReorderSchema.optional(),
})
export type TodayItem = z.infer<typeof TodayItemSchema>

/**
 * A stored item as this build reads it back. A newer build may store a kind, area or severity this one doesn't know, or
 * add a field, and a rollback reads those rows: the values read as plain text and unknown keys are dropped, so Today
 * still answers. Such a card has no kind's rule or question and draws its area as given. Writes stay strict (the
 * morning check's result is parsed with `MorningCheckResultSchema` before any row is stored).
 */
export const StoredTodayItemSchema = z.object({
  ...TodayItemSchema.shape,
  key: z.string().min(1),
  area: z.string().min(1),
  sev: z.string().min(1),
  measure: z.string().nullable().optional(),
  sources: z.array(z.object(TodayItemSchema.shape.sources.element.shape)),
  reorder: StoredReorderSchema,
})
export type StoredTodayItem = z.infer<typeof StoredTodayItemSchema>

/** A set-aside record as Today serves it: `reason` null is an Undo (the row stays, so its `rev` guards the next write). */
export const TodayAsideSchema = z.strictObject({
  reason: SetAsideReasonSchema.nullable(),
  asked: z.boolean().optional(),
  /** Why it isn't a problem, in the person's own or the picked reason's words; only on a dismissal that gave one. */
  why: z.string().optional(),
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

const SUMMARY = TodaySummarySchema.shape
/**
 * A summary as any build reads it (the stored row, and route 57's answer in the client): unknown keys dropped at every
 * level, and the figures of a tool this build can't describe read as none. A newer build may store or serve another
 * tool's figures; this one draws them as the Shopify store's, so it shows none rather than mislabel them.
 */
export const TodaySummaryReadSchema = z.object({
  ...SUMMARY,
  tool: z.string(),
  sales: z.object(SUMMARY.sales.unwrap().shape).nullable(),
  waiting: z.object(SUMMARY.waiting.unwrap().shape).nullable(),
  refunds: z.object(SUMMARY.refunds.unwrap().shape).nullable(),
}).transform((s): TodaySummary | null => (s.tool === 'shopify' ? { ...s, tool: 'shopify' } : null))

/** One source the running check reads, as the "Checking now" card lists it: Orders on Shopify, read, being read or next. */
export const TodayProgressSourceSchema = z.strictObject({
  /** The tool's key (`shopify`): its logo and name. */
  tool: z.string(),
  /** What part of the tool it is ("Orders", "Stock"). */
  label: z.string(),
  /** What was read, once it's done ("214 orders since Nov 1"); null while it's being read or waiting, or when unknown. */
  reads: z.string().nullable(),
  state: z.enum(['done', 'reading', 'waiting']),
})
export type TodayProgressSource = z.infer<typeof TodayProgressSourceSchema>

/** Tools an Admin had switched off for one run of the check (the routine sheet's "Reads" list), by key and name, in `CHECK_TOOLS` order. */
const OffToolsSchema = z.array(z.strictObject({ tool: z.string(), name: z.string() }))

/**
 * The check that is running now: when it started, its sources in reading order, and how many problems it found so far
 * (null when the check can't say until it ends: the store check returns its finds all at once).
 */
export const TodayProgressSchema = z.strictObject({
  startedAt: InstantSchema,
  sources: z.array(TodayProgressSourceSchema),
  found: z.number().int().nonnegative().nullable(),
  /** The tools the running check was made to leave out; absent from an older server. */
  offTools: OffToolsSchema.optional(),
})
export type TodayProgress = z.infer<typeof TodayProgressSchema>

/**
 * One row of the clear day's receipt: a problem kind the check covers and where it stands. `clear`: read and nothing
 * found; `found`: it has a card; `notRead`: the run couldn't read what it needs, or the team's rules left out all it
 * found (the scene's `leftOut` names the kind then; never `clear`, in a tab from before rules too). `note` is a short
 * figure when there is one ("3, none over 3 days").
 */
export const TodayReceiptRowSchema = z.strictObject({
  key: z.enum(KIND_KEYS),
  label: z.string(),
  state: z.enum(['clear', 'found', 'notRead']),
  note: z.string().nullable(),
  /** The line that makes a card of this kind, in the kinds table's fixed words ("Over 3 days"). */
  thresholdNote: z.string().optional(),
})
export type TodayReceiptRow = z.infer<typeof TodayReceiptRowSchema>

/**
 * A tool the shown run couldn't read at all, named with its `incomplete` status card: its key and name, why
 * (`not_read`: every area it reads was a gap; the other reasons come from the hub's word on the connection), which
 * areas that covers in fixed words, and when the run ended. Derived from the run's gaps and the hub, never the model's claims.
 */
export const TodaySkippedToolSchema = z.strictObject({
  tool: z.string(),
  name: z.string(),
  reason: z.enum(['not_read', 'login_expired', 'paused', 'unavailable']),
  areaNote: z.string(),
  at: InstantSchema,
})
export type TodaySkippedTool = z.infer<typeof TodaySkippedToolSchema>

/** A card of the shown run set aside today, with its record (for the "All handled" scene's list and its Undo). */
export const TodayHandledSchema = z.strictObject({ item: ProblemSchema, aside: TodayAsideSchema })
export type TodayHandled = z.infer<typeof TodayHandledSchema>

/** What Today's scenes read beside the cards (Today and New Task redesign): see each field on `TodayAnswerSchema`. */
export const TodaySceneSchema = z.strictObject({
  /** The shown run's items set aside today, in the run's order. */
  handled: z.array(TodayHandledSchema),
  /** When today's check failed or hasn't run: the previous valid run's items still open (the right column), else empty. */
  previous: z.array(ProblemSchema),
  /** Null unless a check is running now. */
  progress: TodayProgressSchema.nullable(),
  /**
   * Null, or one row per problem kind of the tools the shown run checked, in `KIND_KEYS` order (a Shopify-only brand's
   * are Shopify's eight).
   */
  receipt: z.array(TodayReceiptRowSchema).nullable(),
  /** With the `incomplete` status card: the first tool the run couldn't read at all (`shopify`). Null otherwise. */
  skippedTool: z.string().nullable(),
  /** Every tool the run couldn't read at all, in `CHECK_TOOLS` order; `skippedTool` is the first, for older tabs. */
  skippedTools: z.array(TodaySkippedToolSchema).optional(),
  /**
   * The tools an Admin had switched off for the shown run: it never tried to read them, so they are no gap and no
   * skipped tool. A running or stopped check carries its own (`progress`, `stoppedMeta`).
   */
  offTools: OffToolsSchema.optional(),
  /** What the team's rules left out of the shown run, never without a word on Today; absent from an older server. */
  leftOut: z.array(LeftOutSchema).optional(),
  /** How long the shown run took, from its claim to its end; null with no shown run. */
  durationMs: z.number().int().nonnegative().nullable().optional(),
  /**
   * With a `failed` status card: the step that failed and the areas read before it, once the run records them, and the
   * tools that run was made to leave out (absent from an older server).
   */
  stoppedMeta: z.strictObject({ failedStep: z.string().nullable(), readAreas: z.array(z.string()), offTools: OffToolsSchema.optional() }).nullable().optional(),
  /** The day's picked questions (New Task, the clear day's "Worth a look"), built after the check; null until built. */
  picks: PicksSchema.nullable(),
})
export type TodayScene = z.infer<typeof TodaySceneSchema>

/**
 * What a fix's changes came to, counted item by item. `done`: every one succeeded, the only one that may be shown as
 * done or fixed. `cleared`: nothing is left to change, and not all of it was the fix's work (it was already that way, or
 * a later check no longer found the problem). `partly`, `nothing`: some or none went through and the rest won't by
 * itself. `needs_check`: a person must say whether one went out. `unfinished`: one still waits or is on its way.
 */
export const FIX_VERDICTS = ['done', 'cleared', 'partly', 'nothing', 'needs_check', 'unfinished'] as const
export type FixVerdict = (typeof FIX_VERDICTS)[number]
/** `line` is server words with counts only ("38 of 40 done. 2 were declined."): never a title, a record or the agent's words. */
export const FixResultSchema = z.strictObject({ verdict: z.enum(FIX_VERDICTS), line: z.string() })

/**
 * The open fix of a card's problem (at most one per kind). `working`: the agent is at it; `waiting`: a card or a question
 * in its task needs a person; `answered`: its last turn ended well and nothing was ever proposed, which is no failure: the
 * person reads it in the task and says what the problem is now, and the kind is free again from the next check that finds
 * it; `stopped`: none of these, so anyone may start it again (the starter in the same task). Read from the task each time.
 */
export const TodayFixSchema = z.strictObject({
  state: z.enum(['working', 'waiting', 'answered', 'stopped']),
  /**
   * Only while `waiting`: who can answer what it waits on. `starter` wherever they can answer any of it, `admin` when only
   * an Admin can. Absent from an older server.
   */
  waitingFor: z.enum(['starter', 'admin']).optional(),
  /** The member who started it. */
  by: MemberIdSchema,
  /** When they started it, or last started it again. */
  startedAt: InstantSchema,
  /** The task it runs in, for the person who started it; null for everyone else (a task is private), and once it's deleted. */
  taskId: ChatIdSchema.nullable(),
  /** What its changes came to so far, for everyone; absent while the task has proposed none (and from a refused start). */
  result: FixResultSchema.optional(),
})
export type TodayFix = z.infer<typeof TodayFixSchema>

/** A fix that closed by its counted result in the last day: Today's line about it. */
export const TodayFixedSchema = z.strictObject({
  /** The problem's kind and its fixed name. */
  kind: z.string(),
  name: z.string(),
  /**
   * The card of `items` it takes out of To do: its kind's now, whichever day's it was started from. Null once a check that
   * began after it closed found the problem again (that card is to do again, with its button), and with no such card listed.
   */
  cardId: z.string().nullable(),
  result: FixResultSchema,
  by: MemberIdSchema,
  closedAt: InstantSchema,
  /** As `TodayFix.taskId`: the starter's only. */
  taskId: ChatIdSchema.nullable(),
})
export type TodayFixed = z.infer<typeof TodayFixedSchema>

/**
 * What the button on a card can do for this viewer now. `agent`: the agent can do it, each change still waiting for its
 * OK. `needs_setup`: it could after one step, by the viewer or an Admin. `guide`: only a person can; the agent prepares
 * everything and walks them through it. `label` is the kind's fixed action, `text` server words ("Ask Sam to reconnect Shopify.").
 */
export const TodayCanSchema = z.discriminatedUnion('mode', [
  // `text`: said instead of the card's next step, when part of that is done already or can't be done yet.
  z.strictObject({ mode: z.literal('agent'), label: z.string(), text: z.string().optional() }),
  z.strictObject({
    mode: z.literal('needs_setup'), label: z.string(),
    step: z.strictObject({
      key: z.enum(['connect', 'reconnect', 'resume', 'tools', 'trust', 'allow', 'write_app', 'permission']),
      tool: z.enum(CHECK_TOOLS), by: z.enum(['you', 'admin']), text: z.string(),
    }),
  }),
  z.strictObject({ mode: z.literal('guide'), label: z.string() }),
])
export type TodayCan = z.infer<typeof TodayCanSchema>

/** Route 179 `POST /api/today/:id/fix`: the model the task runs on, by its picker id. */
export const StartFixBodySchema = z.strictObject({ model: ModelIdSchema })
/** Its answer: the caller's task, new or already open. Someone else on it is a `conflict` with their `TodayFix` as `current`. */
export const StartFixResultSchema = z.strictObject({ taskId: ChatIdSchema })
export type StartFixResult = z.infer<typeof StartFixResultSchema>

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
  /** The listed items a later check of today found red after an earlier one found them amber. */
  escalatedIds: z.array(z.string()).optional(),
  /**
   * The open fixes, by the id of the card in `items` each is on. A card with one is always in `items`, whatever the
   * newest check found and however it was set aside before. One set aside closes its fix and stays in `handled` for that
   * day, and an Undo lists it again with no fix. Absent from an older server.
   */
  fixes: z.record(z.string(), TodayFixSchema).optional(),
  /** The fixes that closed by their counted result in the last day, newest first. Absent from an older server. */
  fixed: z.array(TodayFixedSchema).optional(),
  /**
   * What each problem card's button can do for this viewer (`items`, `previous`), by card id. A card left out: something
   * it turns on isn't known (the hub can't answer), or it's no problem's. Absent from an older server.
   */
  can: z.record(z.string(), TodayCanSchema).optional(),
  ...TodaySceneSchema.shape,
})
export type TodayAnswer = z.infer<typeof TodayAnswerSchema>

/** Route 58 `PUT /api/today/:id/aside`: `declined` isn't Today's, so Today takes a snooze, a dismissal, a done or an Undo (null). */
export const TODAY_ASIDE_REASONS = ['snoozed', 'dismissed', 'done'] as const
export type TodayAsideReason = (typeof TODAY_ASIDE_REASONS)[number]
export const SetAsideBodySchema = z.strictObject({
  reason: z.enum(TODAY_ASIDE_REASONS).nullable(),
  asked: z.literal(true).optional(),
  why: RuleWordsSchema.optional(),
  /** The rule this dismissal's press made: an Undo of the dismissal removes it too. Never one that was already there. */
  rule: CheckRuleIdSchema.optional(),
  ifRev: z.number().int().min(0),
}).refine(body => !body.asked || body.reason === 'done').refine(body => (body.why === undefined && body.rule === undefined) || body.reason === 'dismissed')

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
  // zod writes a nullable with no limit of its own (a plain number) as a type list: the same union, so it takes the same route.
  const { type, ...untyped } = node
  if (Array.isArray(type)) return reduceSchema({ ...untyped, anyOf: type.map(t => ({ type: t })) })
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

/**
 * The text limits the model is told, tighter than the ones the server takes (`MorningCheckItemSchema`, which still reads
 * what earlier results stored): a result of `ITEMS_MAX` items at every limit below must stay under the run's
 * structured-output cap (STRUCTURED_OUTPUT_MAX_BYTES), and at the server's limits it is over it. A card shows a `found`
 * row as a short label and value and a source's text as one line, and the longest the house's checks wrote were 29 and
 * 49 characters, so neither limit cuts anything a card shows.
 */
export const WIRE_CELL_MAX = 80
export const WIRE_SOURCE_TEXT_MAX = 100

const MorningCheckWireItemSchema = MorningCheckItemSchema.extend({
  number: z.number().nullable(),
  measure: z.enum(MEASURES).nullable(),
  found: z.array(z.array(z.string().max(WIRE_CELL_MAX)).length(2)).max(FOUND_MAX),
  sources: z.array(SourceShape.extend({ text: z.string().max(WIRE_SOURCE_TEXT_MAX) })).max(SOURCES_MAX),
})

/**
 * The result as the prompt is told it: every tool's kinds, areas, gaps and leads and the item cap, as the server parses
 * them, with the wire's text limits, and `more`, `ignored` and each item's `number` and `measure` always asked for. A result that fits it always parses as a `MorningCheckResult`.
 */
export const MorningCheckWireResultSchema = MorningCheckResultSchema.extend({ items: z.array(MorningCheckWireItemSchema).max(ITEMS_MAX), more: MoreSchema, ignored: IgnoredSchema })

/** The wire schema of the morning check's result (`outputFormat.schema`). */
export const morningCheckWireSchema = (): Json => reduceSchema(z.toJSONSchema(MorningCheckWireResultSchema, { target: 'draft-7', io: 'input' }) as Json)
