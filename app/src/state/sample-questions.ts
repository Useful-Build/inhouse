// The sample questions (Today redesign, build 1): one table for the product and the demo, shown on blank New chat, the
// empty list of chats and Today when it has no cards. Which set shows follows the tools the agent reads now: none,
// Shopify, or Shopify with Slack. A helpdesk or a 3PL adds nothing until their reads are verified (Gorgias and ShipBob
// aren't built-in connectors yet). The Shopify set turns within its pool by the brand's local date, never on a refresh,
// and leaves out a topic that already has a card on Today. Every question here is one the agent can answer from the
// tools it names (Shopify's orders of the last 60 days, products, inventory, refunds and returns; Slack's channel
// history).

/** A card's area on Today (shared/contract/today.ts `AREAS`). */
export type FindingArea = 'Orders' | 'Stock' | 'Money'

export interface SampleQuestion {
  text: string
  /** The small label under it ("Sales", "Setup"). */
  label: string
  /** The Today area a card about the same thing has: a question on a topic that already has a card today is left out. */
  area: FindingArea | null
}

/** Before any tool is connected: what Inhouse does, how to start, and something it can learn today. */
export const NO_TOOLS: readonly SampleQuestion[] = [
  { text: 'What can you do for my brand once Shopify is connected?', label: 'About Inhouse', area: null },
  { text: 'What do you need from me to get set up?', label: 'Setup', area: null },
  { text: 'Ask me five questions about how we run the brand, and remember the answers', label: 'Your brand', area: null },
]

/**
 * Shopify's pool, in turn order: the first three are the default set. Money, Stock and Orders take turns, so any three in
 * a row ask about three different things.
 */
export const SHOPIFY_POOL: readonly SampleQuestion[] = [
  { text: 'What changed in sales this week against last week, and which products drove it?', label: 'Sales', area: 'Money' },
  { text: 'Which products will sell out in the next 14 days at the current pace?', label: 'Stock', area: 'Stock' },
  { text: 'Which paid orders have waited longest to ship, and what are they worth?', label: 'Fulfillment', area: 'Orders' },
  { text: 'How has average order value moved week by week over the last eight weeks?', label: 'Sales', area: 'Money' },
  { text: "Which products haven't sold in the last 60 days, and how much stock do they hold?", label: 'Stock', area: 'Stock' },
  { text: 'Which products were refunded most in the last 30 days, and what reasons did customers give?', label: 'Returns', area: 'Orders' },
]

/** With Slack too, this takes the last of the three places. */
export const SLACK_QUESTION: SampleQuestion = {
  text: 'What shipping or stock problems did the team raise in Slack this week, and where does each stand now?', label: 'Slack', area: null,
}

/**
 * The one routine beyond the daily checks: every brand reviews last week on Monday, it reads only Shopify and repeats
 * none of the daily checks. It opens as an editable draft in a new chat, never as a scheduled job.
 */
export const WEEKLY_ROUTINE = "Every Monday at 8, send me last week's sales, best sellers and refunds against the week before."

/** The quiet day's figures, each beside the question that explains it (option B). */
export const FIGURE_QUESTIONS = {
  sales: SHOPIFY_POOL[0]!.text,
  waiting: SHOPIFY_POOL[2]!.text,
  refunds: SHOPIFY_POOL[5]!.text,
} as const

export interface SampleSet {
  questions: SampleQuestion[]
  /** The routine card, or null when the agent has no store to read. */
  routine: string | null
}

const SHOWN = 3

/**
 * The questions to show. `tools`: the tools the agent reads now (keys). `dayIndex`: the brand's local date as whole days
 * since 1970-01-01, so the set turns once a day. `findingAreas`: the areas of today's cards. With no Shopify, the
 * no-tools set (whatever else is connected: those questions all lead to setting the store up).
 */
export function sampleQuestions(input: { tools: readonly string[]; dayIndex: number; findingAreas?: readonly FindingArea[] }): SampleSet {
  if (!Number.isInteger(input.dayIndex)) throw new Error(`sampleQuestions: dayIndex must be a whole number, got ${input.dayIndex}`)
  if (!input.tools.includes('shopify')) return { questions: [...NO_TOOLS], routine: null }
  const skip = new Set(input.findingAreas ?? [])
  const open = SHOPIFY_POOL.filter(q => q.area === null || !skip.has(q.area))
  // Every topic has a card today: the pool as it is, rather than no questions.
  const pool = open.length >= SHOWN ? open : SHOPIFY_POOL
  const start = ((input.dayIndex % pool.length) + pool.length) % pool.length
  const picked = Array.from({ length: SHOWN }, (_, i) => pool[(start + i) % pool.length]!)
  if (input.tools.includes('slack')) picked[SHOWN - 1] = SLACK_QUESTION
  return { questions: picked, routine: WEEKLY_ROUTINE }
}

/** A calendar date (month 1 to 12) as whole days since 1970-01-01: the same number all day, one more the next. */
export const dayIndexOf = (c: { year: number; month: number; day: number }): number => Math.round(Date.UTC(c.year, c.month - 1, c.day) / 86_400_000)
