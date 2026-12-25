// The fixed texts behind the day's picked questions, one table for the server and the client: each lead kind's
// question (with the lead's figure, and a plain one without it), the starter questions per tool (what each reads, no
// number: before the first check, and to fill a set the leads don't), the routines, and the sets for no tools and for
// tools that can't be read. No text here comes from the model, so every card is one the agent can answer; a tool
// connected by address that none of these name gets one plain question built from its saved name and about line.
import type { LeadKind, PickCard, PickIcon } from './contract/picks.ts'
import { CHECK_TOOLS, CHECK_TOOL_NAMES, LEAD_VALUE } from './contract/today-kinds.ts'
import type { Area, CheckTool, UnitKey } from './contract/today-kinds.ts'
import { ROUTINE_TOOLS } from './routine-tools.ts'

/** The tools with starter questions, strongest first: the store sits in the middle of a set. */
export const STARTER_TOOLS = CHECK_TOOLS
export type StarterTool = CheckTool
export const TOOL_NAMES: Readonly<Record<StarterTool, string>> = CHECK_TOOL_NAMES

interface Question {
  /** The topic a card shows when one tool's logo would be on every card ("Stock"). */
  topic: string
  icon: PickIcon
  question: string
  fact: string
  minutes: number
}

interface LeadDef {
  tool: StarterTool
  area: Area | null
  reads: readonly UnitKey[]
  topic: string
  icon: PickIcon
  minutes: number
  plain: string
  withValue: string | null
  thresholdNote: string
}

/**
 * Each lead kind: the one tool it is read from (a lead naming another is dropped), its Today area, the units it is
 * read from (a lead whose units a run couldn't read in full is dropped, as `PROBLEM_KINDS[k].reads` decides for
 * problems), its topic, the fixed question and the fixed words for what makes it worth a look. `withValue` puts the
 * lead's value at `{value}`: only the sales change takes one (`LEAD_VALUE`); null when the plain question says it all.
 */
export const LEADS: Readonly<Record<LeadKind, LeadDef>> = {
  'sales-change': { tool: 'shopify', area: 'Money', reads: ['shopify:orders'], topic: 'Sales', icon: 'trend', minutes: 1, plain: 'What changed in sales this week, and what drove it?', withValue: 'What drove the {value} change in sales this week?', thresholdNote: 'A clear move from last week' },
  'sell-out-soon': { tool: 'shopify', area: 'Stock', reads: ['shopify:orders', 'shopify:products', 'shopify:inventory'], topic: 'Stock', icon: 'box', minutes: 1, plain: 'Which products will sell out in the next 14 days?', withValue: null, thresholdNote: 'Out within 14 days' },
  'orders-waiting': { tool: 'shopify', area: 'Orders', reads: ['shopify:orders'], topic: 'Orders', icon: 'truck', minutes: 0, plain: 'Which paid orders have waited longest to ship?', withValue: null, thresholdNote: 'Not yet 3 days' },
  'refunds-rising': { tool: 'shopify', area: 'Money', reads: ['shopify:refunds', 'shopify:orders'], topic: 'Refunds', icon: 'return', minutes: 1, plain: 'Which products are being refunded more than usual?', withValue: null, thresholdNote: 'Up, not yet a spike' },
  'slow-stock': { tool: 'shopify', area: 'Stock', reads: ['shopify:orders', 'shopify:products', 'shopify:inventory'], topic: 'Stock', icon: 'box', minutes: 1, plain: "Which products haven't sold in 30 days?", withValue: null, thresholdNote: 'No sales in 30 days' },
  'late-deliveries': { tool: 'shopify', area: 'Orders', reads: ['shopify:orders'], topic: 'Orders', icon: 'truck', minutes: 1, plain: 'Which orders took more than 3 days to ship in the last two weeks?', withValue: null, thresholdNote: 'Shipped after 3 days' },
  'order-value': { tool: 'shopify', area: 'Money', reads: ['shopify:orders'], topic: 'Sales', icon: 'trend', minutes: 2, plain: 'How has average order value moved over the last eight weeks?', withValue: null, thresholdNote: 'A clear move from last week' },
  'repeat-customers': { tool: 'shopify', area: null, reads: ['shopify:orders'], topic: 'Customers', icon: 'people', minutes: 2, plain: 'Who are my best repeat customers this month?', withValue: null, thresholdNote: 'Ordered before' },
  'disputes-open': { tool: 'stripe', area: 'Money', reads: ['stripe:disputes'], topic: 'Disputes', icon: 'return', minutes: 0, plain: 'Which disputes need a reply this week?', withValue: null, thresholdNote: 'Due in over 7 days' },
  'payout-next': { tool: 'stripe', area: 'Money', reads: ['stripe:payouts'], topic: 'Payouts', icon: 'trend', minutes: 0, plain: "When is the next Stripe payout, and what's in it?", withValue: null, thresholdNote: 'Next payout' },
  'flow-revenue': { tool: 'klaviyo', area: 'Marketing', reads: ['klaviyo:flows'], topic: 'Email', icon: 'trend', minutes: 1, plain: 'Which Klaviyo flows bring in the most revenue?', withValue: null, thresholdNote: 'Top flows last month' },
  'campaign-results': { tool: 'klaviyo', area: 'Marketing', reads: ['klaviyo:campaigns'], topic: 'Email', icon: 'trend', minutes: 1, plain: "How did last week's campaign sends perform?", withValue: null, thresholdNote: "Last week's sends" },
  'ticket-themes': { tool: 'gorgias', area: 'Support', reads: ['gorgias:tickets'], topic: 'Support', icon: 'people', minutes: 1, plain: 'What are customers writing in about most this week?', withValue: null, thresholdNote: 'Most asked this week' },
  'ship-times': { tool: 'shipbob', area: 'Orders', reads: ['shipbob:shipments'], topic: 'Shipping', icon: 'truck', minutes: 1, plain: 'How long is the warehouse taking to ship orders this week?', withValue: null, thresholdNote: 'Under 2 days late' },
  'return-reasons': { tool: 'loopreturns', area: 'Orders', reads: ['loopreturns:returns'], topic: 'Returns', icon: 'return', minutes: 1, plain: 'What are the top return reasons this month, and for which products?', withValue: null, thresholdNote: 'Rising, not yet a spike' },
  'channel-roas': { tool: 'triplewhale', area: 'Marketing', reads: ['triplewhale:metrics'], topic: 'Ads', icon: 'trend', minutes: 1, plain: 'Which ad channel returned the most per dollar this week?', withValue: null, thresholdNote: 'This week by channel' },
  'team-unanswered': { tool: 'slack', area: null, reads: ['slack:messages'], topic: 'Team', icon: 'people', minutes: 0, plain: 'What did the team ask in Slack that nobody answered?', withValue: null, thresholdNote: 'Unanswered this week' },
}

/** The model's value as a lead keeps it: the sales change's percent without its sign; null for anything else. */
export function leadValueOf(kind: LeadKind, raw: unknown): string | null {
  if (LEADS[kind].withValue === null || typeof raw !== 'string') return null
  const unsigned = raw.trim().replace(/^[+-]/, '')
  return LEAD_VALUE.test(unsigned) ? unsigned : null
}

/** A lead's question: with its value when the kind names one and the value is one (`LEAD_VALUE`), else the plain question. */
export function leadQuestion(kind: LeadKind, value: string | null): string {
  const l = LEADS[kind]
  return l.withValue !== null && value !== null && LEAD_VALUE.test(value) ? l.withValue.replace('{value}', () => value) : l.plain
}

/** A lead as a card: the tool's question with the fact the check read. */
export function leadCard(lead: { kind: LeadKind; tool: StarterTool; fact: string; value: string | null }): PickCard {
  const l = LEADS[lead.kind]
  return {
    id: `lead:${lead.kind}`, kind: 'lead', tool: lead.tool, tag: TOOL_NAMES[lead.tool], question: leadQuestion(lead.kind, lead.value), fact: lead.fact,
    minutes: l.minutes, icon: null, schedule: null, thresholdNote: l.thresholdNote,
  }
}

/** Each tool's starter questions, in the order a set takes them; the fact says what the question reads. */
export const STARTERS: Readonly<Record<StarterTool, readonly Question[]>> = {
  shopify: [
    { topic: 'Sales', icon: 'trend', question: 'What changed in sales this week, and what drove it?', fact: 'Compares this week with last, day by day.', minutes: 1 },
    { topic: 'Orders', icon: 'truck', question: 'Which paid orders have waited longest to ship?', fact: 'Reads your open paid orders.', minutes: 0 },
    { topic: 'Stock', icon: 'box', question: 'Which products will sell out in the next 14 days?', fact: 'Reads stock and the last 14 days of sales.', minutes: 1 },
    { topic: 'Refunds', icon: 'return', question: 'Which products were refunded most this month?', fact: "Reads this month's refunds and their reasons.", minutes: 1 },
  ],
  stripe: [
    { topic: 'Disputes', icon: 'return', question: 'Which disputes need a reply this week?', fact: 'Reads your open Stripe disputes.', minutes: 0 },
    { topic: 'Payouts', icon: 'trend', question: "When is the next Stripe payout, and what's in it?", fact: 'Reads your upcoming payouts.', minutes: 0 },
    { topic: 'Fees', icon: 'trend', question: 'How much did refunds and fees cost me this month?', fact: "Reads this month's refunds and fees.", minutes: 1 },
  ],
  klaviyo: [
    { topic: 'Email', icon: 'trend', question: 'Which Klaviyo flows bring in the most revenue?', fact: "Reads each flow's revenue for last month.", minutes: 1 },
    { topic: 'Email', icon: 'trend', question: "How did last week's campaign sends perform?", fact: "Reads last week's sends and opens.", minutes: 1 },
    { topic: 'Email', icon: 'trend', question: 'Which email drove the most orders this month?', fact: "Reads this month's sends and the orders they led to.", minutes: 0 },
  ],
  gorgias: [
    { topic: 'Support', icon: 'people', question: 'What are customers writing in about most this week?', fact: "Reads this week's tickets.", minutes: 1 },
    { topic: 'Support', icon: 'people', question: 'Which tickets have waited longest for a reply?', fact: 'Reads your open tickets.', minutes: 0 },
    { topic: 'Support', icon: 'people', question: 'Which products do customers complain about most this month?', fact: "Reads this month's tickets.", minutes: 1 },
  ],
  shipbob: [
    { topic: 'Shipping', icon: 'truck', question: 'How long is the warehouse taking to ship orders this week?', fact: "Reads this week's shipments.", minutes: 1 },
    { topic: 'Shipping', icon: 'truck', question: 'Which shipments are on hold or stuck right now?', fact: 'Reads your open shipments.', minutes: 0 },
    { topic: 'Stock', icon: 'box', question: 'Which products are running low at the warehouse?', fact: 'Reads warehouse stock.', minutes: 1 },
  ],
  loopreturns: [
    { topic: 'Returns', icon: 'return', question: 'What are the top return reasons this month, and for which products?', fact: "Reads this month's returns.", minutes: 1 },
    { topic: 'Returns', icon: 'return', question: 'How many returns became exchanges instead of refunds this month?', fact: "Reads this month's returns.", minutes: 1 },
    { topic: 'Returns', icon: 'return', question: 'Which returns are still waiting to be processed?', fact: 'Reads your open returns.', minutes: 0 },
  ],
  triplewhale: [
    { topic: 'Ads', icon: 'trend', question: 'Which ad channel returned the most per dollar this week?', fact: "Reads this week's spend and revenue by channel.", minutes: 1 },
    { topic: 'Ads', icon: 'trend', question: 'How did blended ROAS move over the last 30 days?', fact: 'Reads the last 30 days of spend and revenue.', minutes: 1 },
    { topic: 'Ads', icon: 'trend', question: 'What did each new customer cost me this month?', fact: "Reads this month's spend and new customers.", minutes: 1 },
  ],
  slack: [
    { topic: 'Team', icon: 'people', question: 'What shipping problems did the team raise in Slack?', fact: "Searches this week's channels.", minutes: 1 },
    { topic: 'Team', icon: 'people', question: 'What did the team ask in Slack that nobody answered?', fact: "Reads this week's threads.", minutes: 0 },
    { topic: 'Team', icon: 'people', question: 'What did the team decide in Slack this week?', fact: "Reads this week's channels.", minutes: 1 },
  ],
}

/** A tool's `n`th starter question as a card. */
export function starterCard(tool: StarterTool, n: number): PickCard {
  const q = STARTERS[tool][n]
  if (q === undefined) throw new Error(`starterCard: ${tool} has no starter question ${n}`)
  return { id: `starter:${tool}:${n}`, kind: 'lead', tool, tag: TOOL_NAMES[tool], question: q.question, fact: q.fact, minutes: q.minutes, icon: null, schedule: null }
}

/**
 * A tool connected by address that no table here names: its key as New Task reads it (the vendor logo its address
 * earns, else `mcp:<slug>`), its saved name and its about line.
 */
export interface CustomTool { tool: string; name: string; about: string }
const CUSTOM_KEY = /^(mcp:[a-z][a-z0-9]{1,23}|[a-z][a-z0-9-]{1,23})$/
const isCustom = (tool: string): boolean => CUSTOM_KEY.test(tool) && !(STARTER_TOOLS as readonly string[]).includes(tool)
const NAME_MAX = 40
const ABOUT_MAX = 100

/** Saved text as one line of a card: control characters and runs of space as one space, cut to `max` ending `…`. */
function oneLine(s: string, max: number): string {
  const chars = [...s.replace(/[\p{Cc}\s]+/gu, ' ').trim()]
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('').trimEnd()}…`
}

/**
 * A tool connected by address as one plain question: its saved name in a fixed question and its about line as the
 * fact (both typed by an admin, never the tool's own descriptions). Null for a key that isn't one, a tool the tables
 * name, or a name with nothing in it.
 */
export function customCard(c: CustomTool): PickCard | null {
  const name = oneLine(c.name, NAME_MAX)
  if (!isCustom(c.tool) || name === '') return null
  const about = oneLine(c.about, ABOUT_MAX)
  return {
    id: `starter:${c.tool}`, kind: 'lead', tool: c.tool, tag: name, question: `What's new in ${name} this week that I should know about?`,
    fact: about === '' ? `Reads ${name}.` : about, minutes: 1, icon: null, schedule: null,
  }
}

/** The custom tools' cards, one per key (two connections of one vendor ask one question). */
export function customCards(custom: readonly CustomTool[]): PickCard[] {
  const cards: PickCard[] = []
  for (const c of custom) {
    const card = customCard(c)
    if (card !== null && !cards.some(k => k.tool === card.tool)) cards.push(card)
  }
  return cards
}

/** The routines a set offers: the first whose tools are all readable takes a set's last place. It opens as a draft. */
export const ROUTINES: readonly { id: string; tools: readonly StarterTool[]; question: string; schedule: string }[] = [
  { id: 'monday-review', tools: ROUTINE_TOOLS['monday-review'], question: "Every Monday at 8, send me last week's sales and refunds.", schedule: 'Every Monday, 8:00 AM' },
  { id: 'sell-out-daily', tools: ROUTINE_TOOLS['sell-out-daily'], question: 'Every morning at 9, tell me what will sell out soon.', schedule: 'Every day, 9:00 AM' },
  { id: 'friday-refunds', tools: ROUTINE_TOOLS['friday-refunds'], question: "Every Friday at 5, sum up the week's refunds and disputes.", schedule: 'Every Friday, 5:00 PM' },
  { id: 'support-morning', tools: ROUTINE_TOOLS['support-morning'], question: 'Every morning at 9, tell me which tickets have waited longest.', schedule: 'Every day, 9:00 AM' },
  { id: 'warehouse-daily', tools: ROUTINE_TOOLS['warehouse-daily'], question: 'Every afternoon at 2, list the shipments on hold or late.', schedule: 'Every day, 2:00 PM' },
  { id: 'returns-weekly', tools: ROUTINE_TOOLS['returns-weekly'], question: "Every Friday at 4, sum up the week's returns and their reasons.", schedule: 'Every Friday, 4:00 PM' },
  { id: 'ads-monday', tools: ROUTINE_TOOLS['ads-monday'], question: "Every Monday at 9, send me last week's ad spend and return by channel.", schedule: 'Every Monday, 9:00 AM' },
]
/** What a routine card says under its question. */
export const ROUTINE_FACT = 'Runs on its own. Pause it any time.'

export function routineCard(r: (typeof ROUTINES)[number]): PickCard {
  return { id: `routine:${r.id}`, kind: 'routine', tool: null, tag: 'Routine', question: r.question, fact: ROUTINE_FACT, minutes: null, icon: null, schedule: r.schedule }
}

/** The questions that need no tool, by name. */
export const TOPICS = {
  brand: { id: 'topic:brand', kind: 'topic', tool: null, tag: 'Your brand', question: 'Ask me 5 questions about the brand, then remember them.', fact: 'I keep what you tell me for every task.', minutes: 3, icon: 'user', schedule: null },
  setup: { id: 'topic:setup', kind: 'topic', tool: null, tag: 'Setup', question: 'What do you need from me to get set up?', fact: 'A short list, in the order to do it.', minutes: 0, icon: 'list', schedule: null },
  about: { id: 'topic:about', kind: 'topic', tool: null, tag: 'About Inhouse', question: 'What can you do for my brand once Shopify is connected?', fact: 'Examples from sales, stock and orders.', minutes: 0, icon: 'spark', schedule: null },
  returnsPolicy: { id: 'topic:returns-policy', kind: 'topic', tool: null, tag: 'Writing', question: 'Draft a returns policy for a small online brand.', fact: 'Works now. No tools needed.', minutes: 1, icon: 'pen', schedule: null },
  description: { id: 'topic:description', kind: 'topic', tool: null, tag: 'Writing', question: 'Write a product description from my notes.', fact: 'Paste your notes and I shape them.', minutes: 1, icon: 'pen', schedule: null },
} as const satisfies Record<string, PickCard>

/** No tools connected: questions that need none, and connecting Shopify in the middle. No routine. */
export function noToolsSet(): PickCard[] {
  const connect: PickCard = {
    id: 'connect:shopify', kind: 'connect', tool: 'shopify', tag: 'Connect', question: 'Connect Shopify to get questions about your own store.',
    fact: 'Takes about 2 minutes.', minutes: null, icon: null, schedule: null,
  }
  return [TOPICS.brand, TOPICS.setup, connect, TOPICS.about, TOPICS.returnsPolicy]
}

/**
 * Tools connected and none readable: the fix for the first of them (reconnect it, or resume it when it is paused),
 * then what still works. `fact` says why it can't be read ("The login expired on Dec 12."). No routine.
 */
export function unreadableSet(fix: { tool: string; name: string; paused: boolean; fact: string }): PickCard[] {
  const card: PickCard = {
    id: `fix:${fix.tool}`, kind: 'fix', tool: fix.tool, tag: fix.name,
    question: fix.paused ? `${fix.name} is paused. Resume it to ask about your store.` : `${fix.name} stopped connecting. Reconnect it to ask about your store.`,
    fact: fix.fact, minutes: null, icon: null, schedule: null,
  }
  return [TOPICS.brand, card, TOPICS.returnsPolicy, TOPICS.description]
}

/**
 * Questions in strength order laid out as a fan: the strongest in the middle, the next ones leftward from it, the
 * rest to its right; then the routine, last.
 */
export function arrange(questions: readonly PickCard[], routine: PickCard | null): PickCard[] {
  const out: PickCard[] = new Array<PickCard>(questions.length)
  const centre = Math.floor(questions.length / 2)
  const order = [...Array.from({ length: centre + 1 }, (_, i) => centre - i), ...Array.from({ length: questions.length - centre - 1 }, (_, i) => centre + 1 + i)]
  questions.forEach((q, i) => { out[order[i]!] = q })
  return routine === null ? out : [...out, routine]
}

/**
 * One tool's logo on every question card says nothing: such a set shows each question's topic instead (Shopify alone
 * shows Stock, Orders, Sales and Refunds). `topicOf` gives a card's topic and icon.
 */
export function withTopics(set: readonly PickCard[], topicOf: (c: PickCard) => { topic: string; icon: PickIcon }): PickCard[] {
  const tools = new Set(set.filter(c => c.kind === 'lead').map(c => c.tool))
  if (tools.size !== 1 || set.filter(c => c.kind === 'lead').length < 2) return [...set]
  return set.map(c => (c.kind === 'lead' ? { ...c, kind: 'topic', tag: topicOf(c).topic, icon: topicOf(c).icon } : c))
}

/** A starter or lead card's topic and icon, from the tables above. */
export function topicOf(c: PickCard): { topic: string; icon: PickIcon } {
  if (c.tool !== null && isCustom(c.tool) && c.id === `starter:${c.tool}`) return { topic: c.tag, icon: 'spark' }
  const lead = /^lead:(.+)$/.exec(c.id)
  if (lead && Object.hasOwn(LEADS, lead[1]!)) { const l = LEADS[lead[1] as LeadKind]; return { topic: l.topic, icon: l.icon } }
  const starter = /^starter:([a-z-]+):(\d+)$/.exec(c.id)
  const q = starter && Object.hasOwn(STARTERS, starter[1]!) ? STARTERS[starter[1] as StarterTool][Number(starter[2])] : undefined
  if (q === undefined) throw new Error(`topicOf: ${c.id} is not a lead or starter card`)
  return { topic: q.topic, icon: q.icon }
}

/**
 * Before the first check (no picks yet): the starter questions of the readable tools, taking one per tool in turn
 * until there are 4 (a tool connected by address that no table names has its one plain question, after the named
 * tools'), laid out with the store in the middle, and the first routine they can all run. Null when no tool with
 * questions can be read (the no-tools and unreadable sets cover those).
 */
export function starterSet(readable: readonly string[], custom: readonly CustomTool[] = []): PickCard[] | null {
  const tools = STARTER_TOOLS.filter(t => readable.includes(t))
  const queues: PickCard[][] = [
    ...tools.map(t => STARTERS[t].map((_, n) => starterCard(t, n))),
    ...customCards(custom).map(card => [card]),
  ]
  if (queues.length === 0) return null
  const questions: PickCard[] = []
  while (questions.length < 4 && queues.some(q => q.length > 0)) {
    for (const q of queues) if (questions.length < 4 && q.length > 0) questions.push(q.shift()!)
  }
  const routine = ROUTINES.find(r => r.tools.every(t => tools.includes(t)))
  return withTopics(arrange(questions, routine ? routineCard(routine) : null), topicOf)
}
