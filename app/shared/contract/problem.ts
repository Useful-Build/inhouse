// A problem the agent found, and the fix it drafted.
import { z } from 'zod'
import { InstantSchema, MoneySchema, PairSchema, ProseSchema } from './common.ts'
import { ReorderSchema } from './reorder.ts'

/**
 * How soon a Today card needs a person: now, today or this week. Derived in code from the card's kind and severity
 * (shared/today-cards.ts `bandOf`), never model text.
 */
export const BANDS = ['now', 'today', 'week'] as const
export const BandSchema = z.enum(BANDS)
export type Band = z.infer<typeof BandSchema>

export const ProblemSourceSchema = z.object({ n: z.string(), logo: z.string().optional(), icon: z.string().optional(), name: z.string(), text: z.string() })
export type ProblemSource = z.infer<typeof ProblemSourceSchema>

/** One line of a structured purchase order: the panel draws these as its item table. */
export const DraftItemSchema = z.object({ name: z.string(), qty: z.number().int().positive(), each: MoneySchema })
export type DraftItem = z.infer<typeof DraftItemSchema>

/**
 * One fact in the panel's facts strip ("Stock left · 9 days · 190 at 21 a day", source 1). `bad` marks the bad news.
 * `shortLabel` and `shortNote` are what a phone shows, where three columns are narrow ("Delivery", "6 past orders").
 */
export const ProblemFactSchema = z.object({
  label: z.string(), value: z.string(), note: z.string(), source: z.string().optional(), tone: z.enum(['bad']).optional(),
  shortLabel: z.string().optional(), shortNote: z.string().optional(),
})
export type ProblemFact = z.infer<typeof ProblemFactSchema>

export const DraftSchema = z.object({
  title: z.string(),
  lines: z.array(PairSchema),
  bodyLabel: z.string().optional(),
  body: z.string().optional(),
  money: z.boolean().optional(),
  customer: z.boolean().optional(),
  /** Reversible: the change can be put back later. */
  rev: z.boolean().optional(),
  memory: z.string().optional(),
  cta: z.string(),
  approver: z.string().optional(),
  ask: z.string().optional(),
  runTitle: z.string().optional(),
  runLines: z.array(PairSchema).optional(),
  /** Run, a partial draft: what the agent already did ("…paused the variant at {at:time}…"). */
  doneNote: ProseSchema.optional(),
  /** What the draft is ("Purchase order", "Email", "Amazon case"). Missing: "Email" when it has a body, else "Draft". */
  kind: z.string().optional(),
  /** One sentence for the Today card's draft sheet. Missing: the first line as "key: value". */
  summary: z.string().optional(),
  /** The money approving it moves, and which way: a spend goes out, a claim asks for money back. */
  amount: z.object({ money: MoneySchema, direction: z.enum(['spend', 'claim']) }).optional(),
  /** A short name for where it goes, for the panel's progress line ("Kestrel", "5 customers"). Missing: "Sent". */
  destination: z.string().optional(),
  /** Who the document goes to, for the panel's From and To ("Kestrel Supply", "Mei Chen, as a PDF"). */
  to: z.object({ name: z.string(), note: z.string().optional() }).optional(),
  /** A purchase order's lines. Missing: the panel shows `lines` as key and value rows. */
  items: z.array(DraftItemSchema).min(1).optional(),
})
export type Draft = z.infer<typeof DraftSchema>

export const ProblemSchema = z.object({
  id: z.string(),
  sev: z.string(),
  area: z.string(),
  title: z.string(),
  sub: z.string(),
  logos: z.array(z.string()),
  /** The money at stake, shown on the card ("$1,190"). */
  cost: MoneySchema,
  costNote: z.string(),
  /**
   * What Today's card leads with, from the kinds table's fixed words (`PROBLEM_KINDS[k].headline`): `figure` before
   * `words` ("4" "units short"), or with no figure the card's `cost` before them. Missing (an item from before
   * the check gave numbers, or an older server): the card's `cost` "at stake", or nothing when it has none. Null (the
   * check gave a counted kind no number): nothing, and never the `cost`, which isn't what the card is about.
   */
  headline: z.object({ figure: z.string().optional(), words: z.string() }).nullable().optional(),
  /** Today's band (see `BANDS`). Today's items carry it; Approvals and the demo's drafts don't need it. */
  band: BandSchema.optional(),
  /** The card back's "The rule": the fixed definition of the card's kind (shared/contract/today.ts `PROBLEM_KINDS`). */
  rule: z.string().optional(),
  /**
   * The short question Ask Inhouse puts in Today's composer: the card's kind's fixed question (`PROBLEM_KINDS[k].ask`),
   * never model text. Missing: a question for the card's area.
   */
  question: z.string().optional(),
  /** A fixed next step for the card's back (`PROBLEM_KINDS[k].fix`), never model text. */
  fix: z.string().optional(),
  /**
   * What a rule made from this card leaves records out of: its kind (today-kinds.ts), and the SKUs it lists for a kind
   * that goes by product. Missing: no rule can be made from it (a status card, a kind of a newer build, a product card
   * that names no SKU), so Not a problem sets it aside with no question.
   */
  leaveOut: z.object({ kind: z.string(), skus: z.array(z.string()) }).optional(),
  /** What the card's action opens: a task in the chat, or the tool's page to reconnect it. Missing: a task. */
  actionKind: z.enum(['chat', 'reconnect']).optional(),
  /** The chat of the routine run that found it, for a viewer who may open that run. */
  runChatId: z.string().optional(),
  /** The card's clock note, a short time phrase ("Waiting 5 days"), or null when the check gave no start time. */
  due: z.string().nullable().optional(),
  next: z.string(),
  review: z.string().optional(),
  /**
   * Run: what Inhouse agent did by itself ("Paused the variant at {at:time}. Customer emails wait in Approvals"). Present
   * means handled in Run. `times.at` is when it did it: what Activity lists it by.
   */
  done: ProseSchema.refine(p => Object.hasOwn(p.times, 'at'), { message: 'done needs times.at, when the agent did it' }).optional(),
  doneText: z.string(),
  /** What waits for a person in Run. */
  wait: z.string().optional(),
  partial: z.boolean().optional(),
  partialShort: z.string().optional(),
  runDoneText: z.string().optional(),
  isDraft: z.boolean().optional(),
  /** Trace id of the run that drafted or handled this problem. Missing means no steps to show. */
  trace: z.string().optional(),
  found: z.array(PairSchema),
  sources: z.array(ProblemSourceSchema),
  /** Up to three facts for the panel's facts strip. Missing: the panel shows the "What your Inhouse agent found" card. */
  facts: z.array(ProblemFactSchema).min(1).max(3).optional(),
  /** What to reorder, for Today's low stock card: the dates, the quantity, the cost and the sum behind them. */
  reorder: ReorderSchema.optional(),
  /**
   * `reorder`, sent under this name when a line has `days`. A tab opened before lines had it holds a line to its exact
   * keys, so one more fails its whole Today read, while a key it doesn't know here is dropped. The client's reader moves
   * it back to `reorder`.
   */
  reorderShort: ReorderSchema.optional(),
  draft: DraftSchema,
  /** When the agent made this problem's draft (Activity, Approvals): what Approvals sorts by. */
  draftedAt: InstantSchema,
  /** Why an approval of this problem's draft went back to waiting, in the outbox's words (the demo's Slack posts; the server sets none yet). */
  lapsed: z.string().optional(),
})
export type Problem = z.infer<typeof ProblemSchema>
