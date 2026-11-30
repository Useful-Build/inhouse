// Stage 1 M5 (M5-A, N54 to N59): Proactive mode's shared shapes: the brand's switch and budget (routes 180 and 181), the
// pool and its pace, the gate every background start asks, the Slack channels background work may read (routes 189 and 190),
// and the quotas every package counts against. Types and constants only: no route answers with these until M5-S, M5-L and
// M5-K fill them, and the product build keeps `PROACTIVE_ON` off through M5 (Q11). Money is in micro-USD, as the ledger's is.
import { z } from 'zod'
import { InstantSchema } from './common.ts'
import { MemberIdSchema } from './members.ts'
import { SlackChannelIdSchema } from './audit.ts'

/** The ledger's unit: micro-USD (server/usage/ledger.ts). */
export const MICRO_PER_USD = 1_000_000

/**
 * Q1: what an Admin may set. The field suggests $100 (a placeholder, not a forecast); at least $10 so a day's share covers
 * a start hold; at most $1,000 a brand (`MAX_PROACTIVE_BUDGET_USD`, a code constant, pending Wasim).
 */
export const PROACTIVE_BUDGET_USD = { min: 10, max: 1000, suggested: 100 } as const
export const PROACTIVE_BUDGET_MICRO = {
  min: PROACTIVE_BUDGET_USD.min * MICRO_PER_USD, max: PROACTIVE_BUDGET_USD.max * MICRO_PER_USD, suggested: PROACTIVE_BUDGET_USD.suggested * MICRO_PER_USD,
} as const

/**
 * N59: every quota in one place. The package that enforces each is named beside it; none is enforced by this file.
 * `dayStopTimes` and `urgentOnlyShare` are N58's pace: past 80% of a day's share only urgent checks admit, past 3 times it
 * nothing does.
 */
export const PROACTIVE_QUOTAS = {
  /** The hub's counter of proactive scripts a UTC day, every attempt counted, inside the existing 300 (P1b). */
  scriptsPerUtcDay: 150,
  /** The planned polls a day the watchlist may add up to (W, at save). */
  plannedPollsPerDay: 150,
  /** Triage calls a day (T). */
  triageCallsPerDay: 200,
  /** Candidates in one triage call, and calls in one poll; the rest are `tell` (T). */
  triageCandidatesPerCall: 10,
  triageCallsPerPoll: 2,
  /** Background runs a day, at once (E1, R's unique open row). */
  runsPerDay: 6,
  runsAtOnce: 1,
  /** One background run: its ceiling in micro-USD, steps and minutes (E2). */
  runCeilingMicro: 1 * MICRO_PER_USD,
  runSteps: 25,
  runMinutes: 45,
  /** Background cards waiting, then `too_many_waiting` (G1b). */
  cardsWaiting: 10,
  /** Urgent Slack lines a day, then the bell only (N). */
  urgentLinesPerDay: 5,
  /** Open findings, then one coverage line (D). */
  openFindings: 200,
  /** Active and suggested checks (W). */
  activeChecks: 10,
  suggestedChecks: 20,
  /** A check's poll interval in minutes (W). */
  everyMin: 30,
  everyMax: 1440,
  /** A background grant's life in days (G1b). */
  grantDays: 90,
  /** At most this many orders in one background action (G1a). */
  ordersPerAction: 5,
  /** The pace: a day's share is the budget over the month's days; these are multiples and fractions of it (N58). */
  urgentOnlyShare: 0.8,
  dayStopTimes: 3,
} as const

/** A local wall-clock time, `HH:MM` in the brand's zone (`g:tz`): quiet hours and the brief's time. */
export const LocalTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
/** N55's defaults (Q2, option A): quiet from 20:00 to 07:00, the brief at 07:30. */
export const PROACTIVE_DEFAULTS = { quietFrom: '20:00', quietTo: '07:00', briefAt: '07:30' } as const

/** N54: the row's revision, as every `ifRev` (up to 9 digits). */
const RevSchema = z.number().int().min(0).max(999_999_999)
/** N54: the epoch bumps on every off (and on a restore); a background action carries the epoch it was made under. */
export const ProactiveEpochSchema = z.number().int().min(0).max(999_999_999)

// ---------- N57: the gate ----------

/** Every kind of background start the gate answers for (N57's `op`). */
export const GATE_OPS = ['poll', 'triage', 'run_start', 'turn_start', 'grant_send', 'slack_line', 'brief'] as const
export const GateOpSchema = z.enum(GATE_OPS)
export type GateOp = z.infer<typeof GateOpSchema>

/**
 * The gate's answer (N57). `go`: start. `urgent_only`: start only an urgent check's work. `wait_quiet`: not in quiet hours.
 * `off` and `paused` win first; `budget_month` and `budget_day` are the money stops. `tz_invalid` (M5-S, #836 review): the
 * brand's zone is one the runtime doesn't know, so nothing starts and the caller raises N55's alert.
 */
export const GATE_ANSWERS = ['go', 'urgent_only', 'wait_quiet', 'off', 'paused', 'budget_month', 'budget_day', 'tz_invalid'] as const
export const GateAnswerSchema = z.enum(GATE_ANSWERS)
export type GateAnswer = z.infer<typeof GateAnswerSchema>

// ---------- N58: the pool, as route 180 and route 42 show it ----------

/**
 * Where the pool stands for a person: `off` (the switch is off, so its cap is 0), `ok`, `urgent_only` (past 80% of the
 * day's share), `day_stopped` (past 3 times the share), `month_spent` (the month's budget is used).
 */
export const POOL_STATES = ['off', 'ok', 'urgent_only', 'day_stopped', 'month_spent'] as const
export const PoolStateSchema = z.enum(POOL_STATES)
export type PoolState = z.infer<typeof PoolStateSchema>

/** Route 42's `pool` and route 180's: money in micro-USD, never a model or check name. */
export const ProactivePoolSchema = z.strictObject({
  capMicro: z.number().int().min(0),
  spentMicro: z.number().int().min(0),
  todayMicro: z.number().int().min(0),
  dayShareMicro: z.number().int().min(0),
  state: PoolStateSchema,
})
export type ProactivePool = z.infer<typeof ProactivePoolSchema>

// ---------- routes 180 and 181 ----------

/**
 * Route 180 `GET /api/proactive`: the settings and the pool, for every role. `available` is the build switch
 * (`PROACTIVE_ON`): false means the screen says "Not available yet" and 181 refuses to turn it on. `budgetMicro` null:
 * none set. `adminBudgetSet`: an Admin set the budget (Q12), so the Inhouse team may switch and lower. `rev` 0: never saved.
 */
export const ProactiveStateSchema = z.strictObject({
  available: z.boolean(),
  enabled: z.boolean(),
  budgetMicro: z.number().int().min(0).nullable(),
  budgetSetBy: MemberIdSchema.nullable(),
  adminBudgetSet: z.boolean(),
  quietFrom: LocalTimeSchema,
  quietTo: LocalTimeSchema,
  briefAt: LocalTimeSchema,
  epoch: ProactiveEpochSchema,
  rev: RevSchema,
  updatedBy: MemberIdSchema.nullable(),
  updatedAt: InstantSchema.nullable(),
  pool: ProactivePoolSchema,
  /**
   * M5-S (#836 review): the stored row doesn't parse. The gate reads it as off; the values shown are the ones that still
   * parse (the rest are the defaults), and an Admin's save rewrites the row (the Inhouse team may only turn it off).
   */
  unreadable: z.boolean(),
})
export type ProactiveState = z.infer<typeof ProactiveStateSchema>

/**
 * Route 181 `PUT /api/proactive`: any of the fields, at the `rev` read. Q12's rules are the handler's (an Admin sets or
 * raises the budget; the Inhouse team switches, lowers and edits quiet hours within an Admin-set budget); the shape holds
 * only what is true for everyone: a budget inside the bounds, times as `HH:MM`, and at least one thing to change.
 */
export const ProactiveUpdateSchema = z.strictObject({
  ifRev: RevSchema,
  enabled: z.boolean().optional(),
  budgetMicro: z.number().int().min(PROACTIVE_BUDGET_MICRO.min).max(PROACTIVE_BUDGET_MICRO.max).optional(),
  quietFrom: LocalTimeSchema.optional(),
  quietTo: LocalTimeSchema.optional(),
  briefAt: LocalTimeSchema.optional(),
}).refine(b => b.enabled !== undefined || b.budgetMicro !== undefined || b.quietFrom !== undefined || b.quietTo !== undefined || b.briefAt !== undefined,
  { message: 'Say what to change', path: ['enabled'] })
export type ProactiveUpdate = z.infer<typeof ProactiveUpdateSchema>

// ---------- routes 189 and 190: the Slack channels background work may read (N64) ----------

/** A listed channel: public only (checked at Slack on save), with the name as Slack showed it (display only). */
export const ProactiveSlackChannelSchema = z.strictObject({ channelId: SlackChannelIdSchema, name: z.string().min(1).max(80) })
export type ProactiveSlackChannel = z.infer<typeof ProactiveSlackChannelSchema>

/** Most channels the list holds (the notices list's bound). */
export const PROACTIVE_SLACK_CHANNELS_MAX = 50

/** Route 189's answer, and 190's. `rev` 0: never saved. Separate from the notices list, so listing a channel to read never lets the agent post there. */
export const ProactiveSlackChannelsSchema = z.strictObject({ rev: RevSchema, channels: z.array(ProactiveSlackChannelSchema).max(PROACTIVE_SLACK_CHANNELS_MAX) })
export type ProactiveSlackChannels = z.infer<typeof ProactiveSlackChannelsSchema>

/** Route 190's body: the whole list and the rev it was read at. */
export const PutProactiveSlackChannelsSchema = z.strictObject({
  channelIds: z.array(SlackChannelIdSchema).max(PROACTIVE_SLACK_CHANNELS_MAX).refine(ids => new Set(ids).size === ids.length, 'Each channel once'),
  ifRev: RevSchema,
})
export type PutProactiveSlackChannels = z.infer<typeof PutProactiveSlackChannelsSchema>
