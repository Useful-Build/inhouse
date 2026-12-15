// The day's picked questions (New Task's card fan, and the clear day's "Worth a look"): the card shape the server
// serves on `GET /api/today` and the client draws, and the fixed kinds a morning check's lead may take. The question
// text never comes from the model: each lead kind's question is fixed in shared/picks.ts.
import { z } from 'zod'

/**
 * A card's kind: a question about one tool (`lead`, its logo and the tool's name as the tag), a question on a topic
 * (`topic`: its icon, the topic as the tag; also Shopify's questions when Shopify is the only tool, so one logo isn't on
 * every card), a routine to set up, a tool to connect, or a tool to reconnect or resume (`fix`).
 */
export const PICK_KINDS = ['lead', 'topic', 'routine', 'connect', 'fix'] as const
export type PickKind = (typeof PICK_KINDS)[number]

/**
 * A topic card's glyph: stock, orders, sales, refunds, customers, your brand, setup, about Inhouse, writing. These name
 * the design's own line drawings for the card tile, not Material Symbols icons.
 */
export const PICK_ICONS = ['box', 'truck', 'trend', 'return', 'people', 'user', 'list', 'spark', 'pen'] as const
export type PickIcon = (typeof PICK_ICONS)[number]

/** Shopify's lead kinds: all the check's leads before it read other tools. */
export const SHOPIFY_LEAD_KINDS = ['sales-change', 'sell-out-soon', 'orders-waiting', 'refunds-rising', 'slow-stock', 'late-deliveries', 'order-value', 'repeat-customers'] as const
/**
 * What a morning check may find worth a look: Shopify's eight, then one or two per other tool (each kind belongs to one
 * tool, shared/picks.ts `LEADS`). Its kinds are fixed, as the problem kinds are, so every card is a question the agent
 * can answer.
 */
export const LEAD_KINDS = [
  ...SHOPIFY_LEAD_KINDS,
  'disputes-open', 'payout-next', 'flow-revenue', 'campaign-results', 'ticket-themes', 'ship-times', 'return-reasons', 'channel-roas', 'team-unanswered',
] as const
export type LeadKind = (typeof LEAD_KINDS)[number]

export const PickCardSchema = z.strictObject({
  /** Stable for the card's text: `lead:<kind>`, `starter:<tool>:<n>`, `topic:<name>`, `routine:<name>`, `connect:<tool>`, `fix:<tool>`. */
  id: z.string().min(1),
  kind: z.enum(PICK_KINDS),
  /** The tool it reads, connects or fixes (`shopify`); null for a question that needs no tool. */
  tool: z.string().nullable(),
  /** A lead that joins two tools: the second one it reads (its second logo). The card shows only while both are readable. */
  also: z.string().min(1).optional(),
  /** The small label beside the tile ("Shopify", "Stock", "Routine", "Connect"). */
  tag: z.string().min(1),
  /** What a click puts in the composer (`connect` and `fix` open Tools instead). */
  question: z.string().min(1),
  /** One short line under it: a figure the check read, or what the question reads. */
  fact: z.string(),
  /** About how long the answer takes, in whole minutes (0: under a minute); null for a routine, `connect` and `fix`. */
  minutes: z.number().int().nonnegative().nullable(),
  /** A `topic` card's icon; null for the others (a tool's logo, or the routine's own icon). */
  icon: z.enum(PICK_ICONS).nullable(),
  /** A routine's schedule as its card shows it ("Every Monday, 8:00"); null for the others. */
  schedule: z.string().nullable(),
  /** A lead's line for the clear day's "Worth a look": the fixed words for what makes it worth a look. */
  thresholdNote: z.string().optional(),
})
export type PickCard = z.infer<typeof PickCardSchema>

/**
 * The day's picks: the first set is today's five, the rest are what Shuffle deals in turn. Built once from a run of the
 * morning check (`fromRun`, its slot key), so it changes once a day, never on a refresh.
 */
export const PicksSchema = z.strictObject({
  sets: z.array(z.array(PickCardSchema).min(1).max(5)).min(1),
  fromRun: z.string().min(1),
})
export type Picks = z.infer<typeof PicksSchema>

const isKind = (k: string): k is PickKind => (PICK_KINDS as readonly string[]).includes(k)
const isIcon = (i: string): i is PickIcon => (PICK_ICONS as readonly string[]).includes(i)
const PickCardReadSchema = z.object({ ...PickCardSchema.shape, kind: z.string(), icon: z.string().nullable() })

/**
 * The day's picks as any build reads them (the stored row, and route 57's answer in the client), so a newer build's
 * picks never fail Today: unknown keys are dropped, a card of a kind this build can't draw is left out, and an icon it
 * has no drawing for reads as none (the card's default glyph). A set left empty goes, and picks left with no set are none.
 */
export const PicksReadSchema = z.object({
  ...PicksSchema.shape,
  sets: z.array(z.array(PickCardReadSchema).min(1).max(5)).min(1),
}).transform((p): Picks | null => {
  const sets = p.sets
    .map(set => set.flatMap(({ kind, icon, ...c }): PickCard[] => (isKind(kind) ? [{ ...c, kind, icon: icon !== null && isIcon(icon) ? icon : null }] : [])))
    .filter(set => set.length > 0)
  return sets.length === 0 ? null : { fromRun: p.fromRun, sets }
})
