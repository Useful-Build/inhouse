// Today's fixed tables as plain values (no schema): the severities and areas a card draws, the tools the store check
// reads and the parts of each it reads (its read units), and the check's problem kinds with their fixed words. The
// client's first load takes these without zod (build-support/entry-without-zod.test.ts); shared/contract/today.ts builds
// its schemas from them.

/** The sample data's severity and area values (src/agent/sample-data/problems.json), and the areas other tools add. */
export const SEVERITIES = ['#b97a14', '#b23c22'] as const
/** The areas of Shopify's eight kinds: all a card drew before the check read other tools. */
export const SHOPIFY_AREAS = ['Orders', 'Stock', 'Money'] as const
export const AREAS = [...SHOPIFY_AREAS, 'Marketing', 'Support'] as const
/**
 * The gap a run's summary named for an overflow before a result named its extra kinds (`found more than 15 things;
 * showing 15`, and the run marked incomplete): read back from those rows only. Never in the wire schema, never written now.
 */
export const TOO_MANY = 'too_many'
export const ITEMS_MAX = 15

export type Severity = (typeof SEVERITIES)[number]
export type Area = (typeof AREAS)[number]

/**
 * The tools the store check may read, by the vendor key a connection's verified address earns (its logo,
 * shared/known-logo.ts): a card's logos and a lead's tool come from this list, never from the model.
 * Kept with no runtime imports (pinned equal to shared/logo-keys.ts CHECK_TOOLS by today-kinds.test.ts).
 */
export const CHECK_TOOLS = ['shopify', 'stripe', 'klaviyo', 'gorgias', 'shipbob', 'loopreturns', 'triplewhale', 'slack'] as const
export type CheckTool = (typeof CHECK_TOOLS)[number]
export const CHECK_TOOL_NAMES: Readonly<Record<CheckTool, string>> = {
  shopify: 'Shopify', stripe: 'Stripe', klaviyo: 'Klaviyo', gorgias: 'Gorgias', shipbob: 'ShipBob', loopreturns: 'Loop', triplewhale: 'Triple Whale', slack: 'Slack',
}

/**
 * One part of one tool the check reads, as `<tool>:<area>`: what a run can fail to read, what a kind is read from, and
 * what keeps an earlier card when a later run couldn't read it.
 */
export const READ_UNITS = [
  'shopify:orders', 'shopify:products', 'shopify:inventory', 'shopify:refunds', 'shopify:returns',
  'stripe:disputes', 'stripe:payouts', 'stripe:charges', 'stripe:fraud',
  'klaviyo:flows', 'klaviyo:campaigns',
  'gorgias:tickets',
  'shipbob:shipments',
  'loopreturns:returns',
  'triplewhale:metrics',
  'slack:messages',
] as const
/**
 * The store's sales and stock by variant, read by the server's own task beside the check (server/stock/task.ts), never by
 * its turn: no gap the model may name, and no part of the tools a turn reads.
 */
export const STOCK_UNIT = 'shopify:stock'
export type UnitKey = (typeof READ_UNITS)[number] | typeof STOCK_UNIT
/** A read unit as its parts. */
export interface ReadUnit { tool: CheckTool; area: string }
export const unitParts = (u: UnitKey): ReadUnit => {
  const at = u.indexOf(':')
  return { tool: u.slice(0, at) as CheckTool, area: u.slice(at + 1) }
}

/**
 * Shopify's areas by their bare names: how results, summaries and cards named a gap before other tools were read, and
 * how a Shopify gap is still stored and worded, so a Shopify-only brand's words never change.
 */
export const GAP_AREAS = ['orders', 'products', 'inventory', 'refunds', 'returns'] as const
export type GapArea = (typeof GAP_AREAS)[number]
/** What a result's `gaps` may name: a Shopify area by its bare name, or any read unit. */
export const GAPS = [...GAP_AREAS, ...READ_UNITS] as const
export type Gap = (typeof GAPS)[number]
/** A gap as it is stored and worded: a Shopify area bare, any other tool's unit as `<tool>:<area>`. */
export type StoredGap = GapArea | 'stock' | Exclude<UnitKey, `shopify:${string}`>

/** The read unit a gap names (`orders` is `shopify:orders`), or null when it names none. */
export function unitOf(gap: string): UnitKey | null {
  if (gap === 'stock' || gap === STOCK_UNIT) return STOCK_UNIT
  if ((GAP_AREAS as readonly string[]).includes(gap)) return `shopify:${gap}` as UnitKey
  return (READ_UNITS as readonly string[]).includes(gap) ? gap as UnitKey : null
}
/** A unit as a stored gap: Shopify's by its bare area. */
export const gapOf = (u: UnitKey): StoredGap => (u.startsWith('shopify:') ? u.slice('shopify:'.length) as StoredGap : u as StoredGap)
/** A stored gap in a person's words: Shopify's bare area as it always read ("refunds"), another tool's "Stripe disputes". */
export function gapWords(g: string): string {
  const u = unitOf(g)
  if (u === STOCK_UNIT) return 'stock levels'
  if (u === null || (GAP_AREAS as readonly string[]).includes(g)) return g
  const { tool, area } = unitParts(u)
  return `${CHECK_TOOL_NAMES[tool]} ${area}`
}
/** The units of one tool, in table order. */
export const unitsOf = (tool: CheckTool): UnitKey[] => READ_UNITS.filter(u => unitParts(u).tool === tool)

/** Shopify's eight problem kinds (prompt v1): the store check's own, unchanged since it read only the store. */
export const PROBLEM_KEYS = ['late-orders', 'unpaid-orders', 'open-returns', 'returns-not-restocked', 'refund-spike', 'low-stock', 'out-of-stock', 'oversold'] as const
/**
 * The kinds read from the brand's other tools, then the cross-tool kinds. A cross-tool kind joins independent reads
 * inside the check (counts and times, or a product the store's own catalog names), never one tool's text passed to another.
 */
export const TOOL_KIND_KEYS = [
  'dispute-deadline', 'payout-failed', 'payment-decline-spike', 'fraud-warning',
  'flow-stopped', 'deliverability-drop',
  'support-backlog', 'defect-ticket-cluster',
  'fulfillment-exceptions', 'warehouse-lag',
  'sku-return-spike',
  'mer-drop',
  'defect-batch-cluster', 'fulfillment-wismo-risk', 'klaviyo-flow-break',
] as const
/** Every kind a card's `key` may name: Shopify's eight first, in their order. */
export const KIND_KEYS = [...PROBLEM_KEYS, ...TOOL_KIND_KEYS] as const
export type ProblemKey = (typeof KIND_KEYS)[number]

/** How a kind's clock note reads: how long something has waited ("Waiting 5 days"), or when it started ("Started 2 days ago"). */
export type DueStyle = 'waiting' | 'started'
/** What a card's action opens: a task in the chat, or the tool's page to reconnect it. */
export type ActionKind = 'chat' | 'reconnect'

/** Which part of a kind's rule caught it, for a kind whose rule measures more than one thing. */
export const MEASURES = ['bounces', 'complaints', 'opens'] as const
export type Measure = (typeof MEASURES)[number]

/**
 * What a kind's card leads with, in fixed words after the number: the card's money (its `cost`), or the number the check
 * counted. `min` and `max` are what the kind's own rule allows, so a number the rule can't give is never shown;
 * `decimals` is how finely a percent can be known from what its tool answers. `or`: the other measures a kind's rule can
 * catch, each with its `measure`, which the check names beside the number (an item from before it did is read by the
 * first range its number fits).
 */
export interface PercentHeadline { words: string; min: number; max: number; decimals: 0 | 1 | 2; measure?: Measure }
export type KindHeadline =
  | { of: 'money'; words: string }
  | { of: 'count'; words: readonly [one: string, many: string]; min: number; max?: number }
  | ({ of: 'percent'; or?: readonly PercentHeadline[] } & PercentHeadline)

export interface KindDef {
  area: Area
  sevs: readonly Severity[]
  /** Every tool the kind needs read: a card is kept only when the run read each of them, and they are its logos. */
  tools: readonly CheckTool[]
  reads: readonly UnitKey[]
  rule: string
  label: string
  name: string
  due: DueStyle
  headline: KindHeadline
  ask: string
  /** A fixed next step for the card's back, when one fits every card of the kind. */
  fix?: string
  actionKind: ActionKind
  /**
   * True when the kind's rule reads what is so now, so a check that no longer finds it confirms the fix. Absent for a
   * rule over a time window, a pace, a threshold or a deadline: it stops matching by itself.
   */
  clearMeansFixed?: true
  /** The line that makes a card, in a few words, for the clear day's receipt row ("Over 3 days"). */
  thresholdNote?: string
}

const AMBER = '#b97a14'
const RED = '#b23c22'

/**
 * Each kind's card area, the severities it may take (the first is the one a wrong value becomes), the tools it needs
 * and the units it is read from (a later check that couldn't read one of them keeps the earlier card: Today build 2,
 * dedupe rule 4). `rule` is the card back's "The rule:" (the prompt's definition in plain words, never model text),
 * `label` its row on the clear day's receipt, `name` its short name in day one's list, `due` how its clock note reads,
 * `headline` the card's big number (the prompt's "Each item" paragraph says what to count for each kind),
 * `ask` the one short question Ask Inhouse puts in Today's composer (the card's own facts go with it as its quote), and
 * `fix` and `thresholdNote` fixed words for the card's back and the receipt. No field takes the model's words.
 */
export const PROBLEM_KINDS: Readonly<Record<ProblemKey, KindDef>> = {
  'late-orders': {
    area: 'Orders', sevs: [AMBER, RED], tools: ['shopify'], reads: ['shopify:orders'], due: 'waiting', label: 'Paid orders waiting to ship', name: 'Unshipped orders',
    headline: { of: 'money', words: 'at stake' },
    ask: 'Which of these orders should ship first, and what do I tell those customers?',
    rule: 'paid, not shipped, not cancelled and placed more than 3 days ago. Over 7 days makes it urgent.',
    actionKind: 'chat', clearMeansFixed: true, thresholdNote: 'Over 3 days',
  },
  'unpaid-orders': {
    area: 'Money', sevs: [AMBER], tools: ['shopify'], reads: ['shopify:orders'], due: 'waiting', label: 'Orders not fully paid', name: 'Unpaid orders',
    headline: { of: 'money', words: 'at stake' },
    ask: 'Which of these orders should I follow up on first, and how?',
    rule: 'open orders whose payment has been pending, authorized but not captured or partly paid for more than 2 days.',
    actionKind: 'chat', clearMeansFixed: true, thresholdNote: 'Pending over 2 days',
  },
  'open-returns': {
    area: 'Orders', sevs: [AMBER], tools: ['shopify'], reads: ['shopify:returns', 'shopify:orders'], due: 'waiting', label: 'Returns with no progress', name: 'Stuck returns',
    headline: { of: 'count', words: ['return waiting', 'returns waiting'], min: 1 },
    ask: 'Walk me through these open returns, oldest first.',
    rule: 'returns requested or open with no progress for more than 3 days.',
    actionKind: 'chat', clearMeansFixed: true, thresholdNote: 'No progress in 3 days',
  },
  'returns-not-restocked': {
    area: 'Stock', sevs: [AMBER], tools: ['shopify'], reads: ['shopify:returns', 'shopify:inventory'], due: 'waiting', label: 'Returns not restocked', name: 'Returns not restocked',
    headline: { of: 'count', words: ['item to restock', 'items to restock'], min: 1 },
    ask: 'Which of these returned items should go back into stock first?',
    rule: 'returns received and closed whose items were not restocked within 2 days.',
    actionKind: 'chat', clearMeansFixed: true, thresholdNote: 'Not restocked in 2 days',
  },
  'refund-spike': {
    area: 'Money', sevs: [RED], tools: ['shopify'], reads: ['shopify:refunds'], due: 'started', label: 'Refund spikes', name: 'Refund spikes',
    headline: { of: 'money', words: 'refunded in 24 hours' },
    ask: 'Why are refunds up? Show me the products and the reasons.',
    rule: 'at least 3 refunds in the last 24 hours and at least twice the daily average of the 14 days before.',
    actionKind: 'chat', thresholdNote: '3 or more, twice the usual',
  },
  'low-stock': {
    area: 'Stock', sevs: [AMBER, RED], tools: ['shopify'], reads: [STOCK_UNIT], due: 'started', label: 'Stock running low', name: 'Low stock',
    headline: { of: 'count', words: ['day of stock left', 'days of stock left'], min: 0 },
    ask: 'How many of these should I order, from whom and by when?',
    rule: "at the last 14 days' pace, stock and what's on its way run out before a new delivery could land. With no delivery time saved, 7 days of stock or less.",
    actionKind: 'chat', thresholdNote: 'Runs out before a delivery could land',
  },
  'out-of-stock': {
    area: 'Stock', sevs: [RED], tools: ['shopify'], reads: ['shopify:orders', 'shopify:products', 'shopify:inventory'], due: 'started', label: 'Sold out', name: 'Out of stock',
    headline: { of: 'count', words: ['product sold out', 'products sold out'], min: 1 },
    ask: 'What sold out, and what should I do about the orders still coming in?',
    rule: 'a variant that sold in the last 14 days and has none available.',
    actionKind: 'chat', thresholdNote: 'None available',
  },
  oversold: {
    area: 'Stock', sevs: [RED], tools: ['shopify'], reads: ['shopify:products', 'shopify:inventory'], due: 'started', label: 'Negative stock', name: 'Negative stock',
    headline: { of: 'count', words: ['unit short', 'units short'], min: 1 },
    ask: 'How did stock go below zero, and what should I do with the extra orders?',
    rule: 'any variant with stock below zero.',
    actionKind: 'chat', clearMeansFixed: true, thresholdNote: 'Below zero',
  },
  'dispute-deadline': {
    area: 'Money', sevs: [AMBER, RED], tools: ['stripe'], reads: ['stripe:disputes'], due: 'waiting', label: 'Disputes near their deadline', name: 'Dispute deadlines',
    headline: { of: 'money', words: 'at stake' },
    ask: 'Which of these disputes should I answer first, and what evidence do I need?',
    rule: 'an open dispute whose evidence is due within 7 days. Within 3 days makes it urgent.',
    fix: 'Send the evidence in Stripe before the deadline.', actionKind: 'chat', thresholdNote: 'Evidence due within 7 days',
  },
  'payout-failed': {
    area: 'Money', sevs: [RED], tools: ['stripe'], reads: ['stripe:payouts'], due: 'started', label: 'Failed payouts', name: 'Failed payouts',
    headline: { of: 'money', words: 'at stake' },
    ask: 'Why did this payout fail, and what do I need to change in Stripe?',
    rule: 'a payout that failed or was canceled in the last 7 days.',
    fix: 'Check the bank account Stripe pays out to.', actionKind: 'chat', thresholdNote: 'Any in 7 days',
  },
  'payment-decline-spike': {
    area: 'Money', sevs: [AMBER, RED], tools: ['stripe'], reads: ['stripe:charges'], due: 'started', label: 'Payment declines up', name: 'Decline spikes',
    headline: { of: 'money', words: 'declined in 24 hours' },
    ask: 'Why are more payments being declined, and which reasons lead?',
    rule: 'at least 10 declined payments in the last 24 hours and at least twice the daily average of the 14 days before.',
    actionKind: 'chat', thresholdNote: '10 or more, twice the usual',
  },
  'fraud-warning': {
    area: 'Money', sevs: [RED], tools: ['stripe'], reads: ['stripe:fraud'], due: 'started', label: 'Early fraud warnings', name: 'Fraud warnings',
    headline: { of: 'money', words: 'at stake' },
    ask: 'Which of these payments should I refund before they turn into disputes?',
    rule: "an early fraud warning from the card network on a payment that hasn't been refunded or disputed.",
    fix: 'Refunding the payment in Stripe heads off a dispute.', actionKind: 'chat', thresholdNote: 'Any open warning',
  },
  'flow-stopped': {
    area: 'Marketing', sevs: [AMBER, RED], tools: ['klaviyo'], reads: ['klaviyo:flows'], due: 'started', label: 'Flows that stopped sending', name: 'Stopped flows',
    headline: { of: 'count', words: ['day without a send', 'days without a send'], min: 1 },
    ask: 'Why did this flow stop sending, and how do I turn it back on?',
    rule: 'a live flow that sent in the 14 days before and has sent nothing in the last 3 days, or was set to draft or manual.',
    actionKind: 'chat', thresholdNote: 'No sends in 3 days',
  },
  'deliverability-drop': {
    area: 'Marketing', sevs: [AMBER], tools: ['klaviyo'], reads: ['klaviyo:campaigns'], due: 'started', label: 'Email delivery worse', name: 'Email delivery',
    headline: {
      of: 'percent', words: 'bounced', min: 2, max: 100, decimals: 1, measure: 'bounces',
      or: [{ words: 'marked as spam', min: 0.1, max: 100, decimals: 2, measure: 'complaints' }, { words: 'open rate', min: -100, max: -50, decimals: 0, measure: 'opens' }],
    },
    ask: 'What is hurting email delivery, and what should I fix first?',
    rule: 'in the last 7 days, bounces over 2% of sends, spam complaints over 0.1%, or opens at half the 30-day average or less.',
    actionKind: 'chat', thresholdNote: 'Bounces over 2% or complaints over 0.1%',
  },
  'support-backlog': {
    area: 'Support', sevs: [AMBER, RED], tools: ['gorgias'], reads: ['gorgias:tickets'], due: 'waiting', label: 'Tickets waiting on a reply', name: 'Support backlog',
    headline: { of: 'count', words: ['customer waiting', 'customers waiting'], min: 1 },
    ask: 'Which of these tickets should the team answer first?',
    rule: 'at least 10 open tickets with no reply for more than 24 hours. Any over 72 hours makes it urgent.',
    actionKind: 'chat', thresholdNote: '10 or more unanswered over a day',
  },
  'defect-ticket-cluster': {
    area: 'Support', sevs: [AMBER], tools: ['gorgias'], reads: ['gorgias:tickets'], due: 'started', label: 'Complaints about one product', name: 'Product complaints',
    headline: { of: 'count', words: ['complaint this week', 'complaints this week'], min: 5 },
    ask: 'What are customers saying is wrong with this product, and what should I do?',
    rule: 'at least 5 tickets in the last 7 days that describe the same problem with the same product.',
    actionKind: 'chat', thresholdNote: '5 or more on one product in 7 days',
  },
  'fulfillment-exceptions': {
    area: 'Orders', sevs: [AMBER, RED], tools: ['shipbob'], reads: ['shipbob:shipments'], due: 'waiting', label: 'Shipments with exceptions', name: 'Shipping exceptions',
    headline: { of: 'count', words: ['shipment stuck', 'shipments stuck'], min: 1 },
    ask: 'Which of these shipments need me, and what do I tell those customers?',
    rule: 'shipments on hold, out of stock at the warehouse, with an address problem or lost in transit. Over 3 days makes it urgent.',
    actionKind: 'chat', clearMeansFixed: true, thresholdNote: 'Any exception',
  },
  'warehouse-lag': {
    area: 'Orders', sevs: [AMBER], tools: ['shipbob'], reads: ['shipbob:shipments'], due: 'waiting', label: 'Warehouse running behind', name: 'Warehouse lag',
    headline: { of: 'count', words: ['order not shipped', 'orders not shipped'], min: 1 },
    ask: 'Why is the warehouse behind, and which orders are late?',
    rule: "orders that reached the warehouse more than 2 days ago and haven't shipped.",
    actionKind: 'chat', clearMeansFixed: true, thresholdNote: 'Unshipped 2 days after arriving',
  },
  'sku-return-spike': {
    area: 'Orders', sevs: [AMBER], tools: ['loopreturns'], reads: ['loopreturns:returns'], due: 'started', label: 'Returns up on one product', name: 'Return spikes',
    headline: { of: 'count', words: ['item returned in 14 days', 'items returned in 14 days'], min: 5 },
    ask: 'Why is this product being returned, and should I stop selling it for now?',
    rule: 'a product with at least 5 items returned in the last 14 days and at least twice as many as in the 14 days before.',
    actionKind: 'chat', thresholdNote: '5 or more, twice the usual',
  },
  'mer-drop': {
    area: 'Marketing', sevs: [AMBER], tools: ['triplewhale'], reads: ['triplewhale:metrics'], due: 'started', label: 'Marketing efficiency down', name: 'MER drop',
    headline: { of: 'percent', words: 'revenue per ad dollar', min: -100, max: -20, decimals: 0 },
    ask: 'Why did revenue per ad dollar drop, and which channel moved?',
    rule: "the last 7 days' revenue over ad spend at least 20% below the 7 days before.",
    actionKind: 'chat', thresholdNote: '20% below the week before',
  },
  'defect-batch-cluster': {
    area: 'Stock', sevs: [AMBER, RED], tools: ['gorgias', 'shopify'], reads: ['gorgias:tickets', 'shopify:products'], due: 'started', label: 'Possible bad batch', name: 'Bad batch',
    headline: { of: 'count', words: ['complaint this week', 'complaints this week'], min: 5 },
    ask: 'Is this a bad batch, and should I stop selling it?',
    rule: "at least 5 tickets in 7 days that describe the same defect on one product from the store's own catalog. 10 or more makes it urgent.",
    actionKind: 'chat', thresholdNote: '5 or more on one product in 7 days',
  },
  'fulfillment-wismo-risk': {
    area: 'Orders', sevs: [AMBER, RED], tools: ['shipbob', 'shopify', 'gorgias'], reads: ['shipbob:shipments', 'shopify:orders', 'gorgias:tickets'], due: 'waiting',
    label: 'Late orders customers ask about', name: 'Where is my order',
    headline: { of: 'count', words: ['late order', 'late orders'], min: 3 },
    ask: 'Which late orders should I update the customers on first?',
    rule: 'at least 3 paid orders unshipped 2 days after reaching the warehouse, while at least 3 tickets in the same days ask where an order is.',
    actionKind: 'chat', thresholdNote: '3 or more late, 3 or more asking',
  },
  'klaviyo-flow-break': {
    area: 'Marketing', sevs: [AMBER, RED], tools: ['klaviyo', 'shopify'], reads: ['klaviyo:flows', 'shopify:orders'], due: 'started', label: 'Store events not reaching Klaviyo', name: 'Flow break',
    headline: { of: 'count', words: ['order without a flow email', 'orders without a flow email'], min: 1 },
    ask: 'Why are my Klaviyo flows not getting store events, and how do I fix it?',
    rule: "the store took orders in the last 24 hours while Klaviyo's order and checkout flows sent nothing in that time.",
    fix: 'Check the Shopify integration in Klaviyo.', actionKind: 'chat', thresholdNote: 'Orders in a day, no flow sends',
  },
}

/** The kinds whose every tool is in `tools`, in the kinds' order (a Shopify-only brand's are Shopify's eight). */
export const kindsOfTools = (tools: readonly string[]): ProblemKey[] => KIND_KEYS.filter(k => PROBLEM_KINDS[k].tools.every(t => tools.includes(t)))

/**
 * The one value a lead's question may name: the sales change, as an unsigned percent with at most one decimal
 * ("12.4%"; the fact says whether sales rose or fell). No other text from the model or the store reaches a question.
 */
export const LEAD_VALUE = /^\d{1,3}(\.\d)?%$/
