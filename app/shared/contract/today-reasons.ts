// Why a card isn't a problem: the one-tap reasons a dismissal offers for each kind, the words a reason's rule is made of,
// and how a rule and what it left out are said. Fixed words around a person's own, never a model's. Plain values with no
// runtime imports, and apart from the kinds table, which loads with the client's first screen.
import type { ProblemKey, Severity } from './today-kinds.ts'

/** The most rules open at once, so the check's text stays short whatever the team saves. */
export const CHECK_RULES_MAX = 40
/** The longest words a person may give a rule. */
export const RULE_WORDS_MAX = 80
/** The most SKUs one rule names: as many as a card lists. */
export const RULE_SKUS_MAX = 10

/** `label`: what a person taps. `words`: what its rule leaves out, as the check can tell it from the records it reads. */
export interface KindReason { label: string; words: string }
export interface KindReasons {
  /** The kind inside a rule's sentence: "Ignore preorders in late orders". */
  in: string
  /** One record the kind's rule counts, and more of them: "2 late orders". */
  record: readonly [one: string, many: string]
  reasons: readonly KindReason[]
  /** The kind is about products by SKU: its rules name them, and code holds the check to those SKUs alone. */
  bySku?: true
}

const PREORDERS: KindReason = { label: "They're preorders", words: 'preorders' }
const MADE_TO_ORDER: KindReason = { label: 'We make them to order', words: 'made-to-order products' }
const WHOLESALE: KindReason = { label: "They're wholesale orders", words: 'wholesale orders' }
const TEST_ORDERS: KindReason = { label: "They're test orders", words: 'test orders' }
const TEST_PAYMENTS: KindReason = { label: 'It was a test payment', words: 'test payments' }
const SEASONAL: KindReason = { label: "It's seasonal", words: 'seasonal products' }
const NOT_REORDERED: KindReason = { label: "We won't reorder it", words: "products we won't reorder" }
const COMPLAINTS: readonly KindReason[] = [
  { label: "It's normal wear and tear", words: 'normal wear and tear' },
  { label: "It's about delivery, not the product", words: 'delivery complaints' },
  { label: 'They ordered the wrong size', words: 'wrong sizes ordered' },
]

export const KIND_REASONS: Readonly<Record<ProblemKey, KindReasons>> = {
  'late-orders': { in: 'late orders', record: ['late order', 'late orders'], reasons: [PREORDERS, { label: 'The customer asked us to wait', words: 'orders a customer asked us to hold' }, { label: 'They ship straight from the supplier', words: 'orders the supplier ships' }] },
  'unpaid-orders': { in: 'unpaid orders', record: ['unpaid order', 'unpaid orders'], reasons: [{ label: 'They pay by invoice', words: 'orders with payment terms' }, WHOLESALE, TEST_ORDERS] },
  'open-returns': { in: 'stuck returns', record: ['stuck return', 'stuck returns'], reasons: [{ label: "The customer hasn't sent it back", words: "returns the customer hasn't sent back" }, { label: "They're exchanges", words: 'exchanges' }, { label: 'The customer keeps the item', words: 'returns where the customer keeps the item' }] },
  'returns-not-restocked': { in: 'returns not restocked', record: ['return not restocked', 'returns not restocked'], reasons: [{ label: 'The items came back damaged', words: 'damaged items' }, { label: 'The items were opened', words: 'opened items' }, { label: "We don't sell them any more", words: 'products no longer on sale' }] },
  'refund-spike': { in: 'refund spikes', record: ['refund', 'refunds'], reasons: [{ label: 'We cancelled the orders', words: 'refunds for cancelled orders' }, { label: 'We only refunded shipping', words: 'shipping-only refunds' }, { label: "They're test orders", words: 'refunds for test orders' }] },
  'low-stock': { in: 'low stock', record: ['product low on stock', 'products low on stock'], reasons: [NOT_REORDERED, SEASONAL, MADE_TO_ORDER], bySku: true },
  'out-of-stock': { in: 'sold-out products', record: ['sold-out product', 'sold-out products'], reasons: [NOT_REORDERED, SEASONAL, MADE_TO_ORDER], bySku: true },
  oversold: { in: 'negative stock', record: ['oversold product', 'oversold products'], reasons: [{ label: 'It sells on preorder', words: 'preorder products' }, MADE_TO_ORDER, { label: "We don't track its stock", words: "products we don't track" }], bySku: true },
  'dispute-deadline': { in: 'dispute deadlines', record: ['dispute', 'disputes'], reasons: [{ label: "It's a subscription renewal", words: 'subscription renewals' }, { label: "It's for a gift card", words: 'gift card payments' }, TEST_PAYMENTS] },
  'payout-failed': { in: 'failed payouts', record: ['failed payout', 'failed payouts'], reasons: [{ label: 'We canceled it ourselves', words: 'canceled payouts' }, { label: 'It was a manual payout', words: 'manual payouts' }, { label: 'It was a test payout', words: 'test payouts' }] },
  'payment-decline-spike': { in: 'payment declines', record: ['declined payment', 'declined payments'], reasons: [{ label: "They're subscription retries", words: 'subscription retries' }, { label: 'Stripe blocked them as fraud', words: 'payments blocked as fraud' }, TEST_PAYMENTS] },
  'fraud-warning': { in: 'fraud warnings', record: ['fraud warning', 'fraud warnings'], reasons: [{ label: "They're a repeat customer", words: 'payments from repeat customers' }, { label: "It's a subscription renewal", words: 'subscription renewals' }, TEST_PAYMENTS] },
  'flow-stopped': { in: 'stopped flows', record: ['stopped flow', 'stopped flows'], reasons: [{ label: 'We turned it off on purpose', words: 'flows set to draft or manual' }, { label: "It's seasonal", words: 'seasonal flows' }, { label: "It's a test flow", words: 'test flows' }] },
  'deliverability-drop': { in: 'email delivery', record: ['email campaign', 'email campaigns'], reasons: [{ label: 'It was a test send', words: 'test campaigns' }, { label: 'It went to an old list', words: 'win-back campaigns' }, { label: 'It went to very few people', words: 'campaigns sent to under 100 people' }] },
  'support-backlog': { in: 'the support backlog', record: ['waiting ticket', 'waiting tickets'], reasons: [{ label: "They're spam or sales pitches", words: 'spam and sales pitches' }, { label: "They're automatic messages", words: 'automatic messages' }, { label: "They're about wholesale", words: 'wholesale enquiries' }] },
  'defect-ticket-cluster': { in: 'product complaints', record: ['complaint', 'complaints'], reasons: COMPLAINTS },
  'fulfillment-exceptions': { in: 'shipping exceptions', record: ['stuck shipment', 'stuck shipments'], reasons: [{ label: 'We put them on hold', words: 'shipments on hold' }, PREORDERS, WHOLESALE] },
  'warehouse-lag': { in: 'warehouse delays', record: ['order late at the warehouse', 'orders late at the warehouse'], reasons: [PREORDERS, WHOLESALE, { label: 'We put them on hold', words: 'orders on hold' }] },
  'sku-return-spike': { in: 'return spikes', record: ['return', 'returns'], reasons: [{ label: "They're size exchanges", words: 'size exchanges' }, { label: "They're wholesale returns", words: 'wholesale returns' }, { label: 'The customers changed their minds', words: 'returns for a change of mind' }] },
  'mer-drop': { in: 'marketing efficiency', record: ['ad channel', 'ad channels'], reasons: [{ label: 'We ran brand awareness ads', words: 'brand awareness ads' }, { label: 'We launched something new', words: 'product launch ads' }, { label: 'We tried a new channel', words: 'channels with under 14 days of ads' }] },
  'defect-batch-cluster': { in: 'possible bad batches', record: ['batch complaint', 'batch complaints'], reasons: COMPLAINTS },
  'fulfillment-wismo-risk': { in: 'late orders customers ask about', record: ['late order customers ask about', 'late orders customers ask about'], reasons: [PREORDERS, MADE_TO_ORDER, WHOLESALE] },
  'klaviyo-flow-break': { in: 'flow breaks', record: ['order without a flow email', 'orders without a flow email'], reasons: [WHOLESALE, { label: "They're in-store orders", words: 'in-store orders' }, TEST_ORDERS] },
}

/** What a rule's words can't hold: control characters, line breaks and characters that don't show. */
export const UNSHOWN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u
/** Typed or pasted words as the one plain line a rule can keep, so the sentence a person confirms is the one the check reads. */
export const plainLine = (s: string): string => s.replace(new RegExp(UNSHOWN.source, 'gu'), ' ').replace(/\s+/g, ' ').trim()

/** The answer that makes no rule. */
export const JUST_THIS_ONCE = 'Just this once'

export interface RuleWords { kind: ProblemKey; words: string; skus: readonly string[] }

/** "A", "A and B", "A, B and C". */
const listed = (words: readonly string[]): string => (words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`)

/**
 * A rule as a person confirms it and reads it later: "Ignore preorders in late orders". A person's own words needn't read
 * on from ours, so they're quoted: "Ignore late orders like this: “the customer is a friend”". A rule for a product kind is
 * about its SKUs, each of them named, and its words say why.
 */
export function ruleSentence(r: RuleWords): string {
  const kind = KIND_REASONS[r.kind]
  const fixed = kind.reasons.some(x => x.words === r.words)
  if (r.skus.length > 0) return `Ignore ${listed(r.skus)} in ${kind.in}: ${fixed ? r.words : `“${r.words}”`}`
  return fixed ? `Ignore ${r.words} in ${kind.in}` : `Ignore ${kind.record[1]} like this: “${r.words}”`
}

/** "2 late orders": how many of a kind's records. */
export const recordWords = (kind: ProblemKey, count: number): string => `${count} ${KIND_REASONS[kind].record[count === 1 ? 0 : 1]}`

/** What one rule left out of one check: how many of the kind's records, and the severity their card would have had. */
export interface LeftOutCount { rule: string; kind: ProblemKey; count: number; sev: Severity }

const RED = '#b23c22' satisfies Severity

/**
 * What the shown check's rules left out, as Today says it: "Left out by your rule: 2 late orders". What would have been a
 * red card comes first and is called urgent. Null when nothing was left out.
 */
export function leftOutLine(all: readonly LeftOutCount[]): { text: string; urgent: boolean } | null {
  if (all.length === 0) return null
  return { text: `Left out by your ${new Set(all.map(l => l.rule)).size === 1 ? 'rule' : 'rules'}: ${leftOutWords(all)}`, urgent: all.some(l => l.sev === RED) }
}

/** "1 urgent dispute and 2 late orders": what was left out, urgent first. */
export function leftOutWords(all: readonly LeftOutCount[]): string {
  const parts = new Map<string, LeftOutCount>()
  for (const l of [...all].sort((a, b) => Number(b.sev === RED) - Number(a.sev === RED))) {
    const key = `${l.kind} ${l.sev}`
    parts.set(key, { ...l, count: l.count + (parts.get(key)?.count ?? 0) })
  }
  return listed([...parts.values()].map(l => (l.sev === RED ? recordWords(l.kind, l.count).replace(' ', ' urgent ') : recordWords(l.kind, l.count))))
}
