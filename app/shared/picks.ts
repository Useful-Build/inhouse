// The fixed texts behind the day's picked questions, one table for the server and the client: each lead kind's
// question (with the lead's figure, and a plain one without it), the starter questions per tool (what each reads, no
// number: before the first check, and to fill a set the leads don't), the routines, and the sets for no tools and for
// tools that can't be read. No text here comes from the model, so every card is one the agent can answer.
import type { LeadKind, PickCard, PickIcon } from './contract/picks.ts'
import { LEAD_VALUE } from './contract/today-kinds.ts'
import { ROUTINE_TOOLS } from './routine-tools.ts'
import type { GapArea } from './contract/today-kinds.ts'

/** The tools with starter questions, strongest first: the store sits in the middle of a set. */
export const STARTER_TOOLS = ['shopify', 'stripe', 'klaviyo', 'slack'] as const
export type StarterTool = (typeof STARTER_TOOLS)[number]
export const TOOL_NAMES: Readonly<Record<StarterTool, string>> = { shopify: 'Shopify', stripe: 'Stripe', klaviyo: 'Klaviyo', slack: 'Slack' }

/** A Today area (shared/contract/today.ts `AREAS`): a lead whose area has a card on Today is left out of the day's set. */
type Area = 'Orders' | 'Stock' | 'Money'

interface Question {
  /** The topic a card shows when one tool's logo would be on every card ("Stock"). */
  topic: string
  icon: PickIcon
  question: string
  fact: string
  minutes: number
}

/**
 * Each lead kind: its Today area, the store areas it is read from (a lead whose areas a run couldn't read in full is
 * dropped, as `PROBLEM_KINDS[k].reads` decides for problems), its topic and the fixed question. `withValue` puts the
 * lead's value at `{value}`: only the sales change takes one (`LEAD_VALUE`); null when the plain question says it all.
 */
export const LEADS: Readonly<Record<LeadKind, { area: Area | null; reads: readonly GapArea[]; topic: string; icon: PickIcon; minutes: number; plain: string; withValue: string | null }>> = {
  'sales-change': { area: 'Money', reads: ['orders'], topic: 'Sales', icon: 'trend', minutes: 1, plain: 'What changed in sales this week, and what drove it?', withValue: 'What drove the {value} change in sales this week?' },
  'sell-out-soon': { area: 'Stock', reads: ['orders', 'products', 'inventory'], topic: 'Stock', icon: 'box', minutes: 1, plain: 'Which products will sell out in the next 14 days?', withValue: null },
  'orders-waiting': { area: 'Orders', reads: ['orders'], topic: 'Orders', icon: 'truck', minutes: 0, plain: 'Which paid orders have waited longest to ship?', withValue: null },
  'refunds-rising': { area: 'Money', reads: ['refunds', 'orders'], topic: 'Refunds', icon: 'return', minutes: 1, plain: 'Which products are being refunded more than usual?', withValue: null },
  'slow-stock': { area: 'Stock', reads: ['orders', 'products', 'inventory'], topic: 'Stock', icon: 'box', minutes: 1, plain: "Which products haven't sold in 30 days?", withValue: null },
  'late-deliveries': { area: 'Orders', reads: ['orders'], topic: 'Orders', icon: 'truck', minutes: 1, plain: 'Which orders took more than 3 days to ship in the last two weeks?', withValue: null },
  'order-value': { area: 'Money', reads: ['orders'], topic: 'Sales', icon: 'trend', minutes: 2, plain: 'How has average order value moved over six months?', withValue: null },
  'repeat-customers': { area: null, reads: ['orders'], topic: 'Customers', icon: 'people', minutes: 2, plain: 'Who are my best repeat customers this quarter?', withValue: null },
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
    minutes: l.minutes, icon: null, schedule: null,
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

/** The routines a set offers: the first whose tools are all readable takes a set's last place. It opens as a draft. */
export const ROUTINES: readonly { id: string; tools: readonly StarterTool[]; question: string; schedule: string }[] = [
  { id: 'monday-review', tools: ROUTINE_TOOLS['monday-review'], question: "Every Monday at 8, send me last week's sales and refunds.", schedule: 'Every Monday, 8:00 AM' },
  { id: 'sell-out-daily', tools: ROUTINE_TOOLS['sell-out-daily'], question: 'Every morning at 9, tell me what will sell out soon.', schedule: 'Every day, 9:00 AM' },
  { id: 'friday-refunds', tools: ROUTINE_TOOLS['friday-refunds'], question: "Every Friday at 5, sum up the week's refunds and disputes.", schedule: 'Every Friday, 5:00 PM' },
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
  const lead = /^lead:(.+)$/.exec(c.id)
  if (lead && Object.hasOwn(LEADS, lead[1]!)) { const l = LEADS[lead[1] as LeadKind]; return { topic: l.topic, icon: l.icon } }
  const starter = /^starter:([a-z]+):(\d+)$/.exec(c.id)
  const q = starter && Object.hasOwn(STARTERS, starter[1]!) ? STARTERS[starter[1] as StarterTool][Number(starter[2])] : undefined
  if (q === undefined) throw new Error(`topicOf: ${c.id} is not a lead or starter card`)
  return { topic: q.topic, icon: q.icon }
}

/**
 * Before the first check (no picks yet): the starter questions of the readable tools, taking one per tool in turn
 * until there are 4, laid out with the store in the middle, and the first routine they can all run. Null when no tool
 * with starter questions can be read (the no-tools and unreadable sets cover those).
 */
export function starterSet(readable: readonly string[]): PickCard[] | null {
  const tools = STARTER_TOOLS.filter(t => readable.includes(t))
  if (tools.length === 0) return null
  const questions: PickCard[] = []
  for (let n = 0; questions.length < 4 && tools.some(t => n < STARTERS[t].length); n++) {
    for (const t of tools) if (questions.length < 4 && n < STARTERS[t].length) questions.push(starterCard(t, n))
  }
  const routine = ROUTINES.find(r => r.tools.every(t => tools.includes(t)))
  return withTopics(arrange(questions, routine ? routineCard(routine) : null), topicOf)
}
