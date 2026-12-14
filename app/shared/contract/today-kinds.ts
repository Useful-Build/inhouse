// Today's fixed tables as plain values (no schema): the severities and areas a card draws, the store areas a read can
// fail on, and the store check's problem kinds with their fixed words. The client's first load takes these without zod
// (build-support/entry-without-zod.test.ts); shared/contract/today.ts builds its schemas from them.

/** The sample data's severity and area values (src/agent/sample-data/problems.json): the only values a card draws. */
export const SEVERITIES = ['#b97a14', '#b23c22'] as const
export const AREAS = ['Orders', 'Stock', 'Money'] as const
/** The store's areas a read can fail on (what `gaps` names). */
export const GAP_AREAS = ['orders', 'products', 'inventory', 'refunds', 'returns'] as const
/** The server-only gap: more than 10 items came back and 10 are shown. Never in the wire schema. */
export const TOO_MANY = 'too_many'
export const ITEMS_MAX = 10

export type GapArea = (typeof GAP_AREAS)[number]
export type Severity = (typeof SEVERITIES)[number]
export type Area = (typeof AREAS)[number]

/** The store check's eight problem kinds (prompt v1, the p4-w3 addendum's list): a card's `key` is its kind. */
export const PROBLEM_KEYS = ['late-orders', 'unpaid-orders', 'open-returns', 'returns-not-restocked', 'refund-spike', 'low-stock', 'out-of-stock', 'oversold'] as const
export type ProblemKey = (typeof PROBLEM_KEYS)[number]

/** How a kind's clock note reads: how long something has waited ("Waiting 5 days"), or when it started ("Started 2 days ago"). */
export type DueStyle = 'waiting' | 'started'

/**
 * Each kind's card area, the severities it may take (the first is the one a wrong value becomes) and the store areas
 * it is read from (a later check that couldn't read one of them keeps the earlier card: Today build 2, dedupe rule 4).
 * `rule` is the card back's "The rule:" (the prompt's definition in plain words, never model text), `label` its row on
 * the clear day's receipt, `name` its short name in day one's list, `due` how its clock note reads, and `ask` the one
 * short question Ask Inhouse puts in Today's composer (the card's own facts go with it as its quote).
 */
export const PROBLEM_KINDS: Readonly<Record<ProblemKey, {
  area: Area; sevs: readonly Severity[]; reads: readonly GapArea[]; rule: string; label: string; name: string; due: DueStyle; ask: string
}>> = {
  'late-orders': {
    area: 'Orders', sevs: ['#b97a14', '#b23c22'], reads: ['orders'], due: 'waiting', label: 'Paid orders waiting to ship', name: 'Unshipped orders',
    ask: 'Which of these orders should ship first, and what do I tell those customers?',
    rule: 'paid, not shipped, not cancelled and placed more than 3 days ago. Over 7 days makes it urgent.',
  },
  'unpaid-orders': {
    area: 'Money', sevs: ['#b97a14'], reads: ['orders'], due: 'waiting', label: 'Orders not fully paid', name: 'Unpaid orders',
    ask: 'Which of these orders should I follow up on first, and how?',
    rule: 'open orders whose payment has been pending, authorized but not captured or partly paid for more than 2 days.',
  },
  'open-returns': {
    area: 'Orders', sevs: ['#b97a14'], reads: ['returns', 'orders'], due: 'waiting', label: 'Returns with no progress', name: 'Stuck returns',
    ask: 'Walk me through these open returns, oldest first.',
    rule: 'returns requested or open with no progress for more than 3 days.',
  },
  'returns-not-restocked': {
    area: 'Stock', sevs: ['#b97a14'], reads: ['returns', 'inventory'], due: 'waiting', label: 'Returns not restocked', name: 'Returns not restocked',
    ask: 'Which of these returned items should go back into stock first?',
    rule: 'returns received and closed whose items were not restocked within 2 days.',
  },
  'refund-spike': {
    area: 'Money', sevs: ['#b23c22'], reads: ['refunds'], due: 'started', label: 'Refund spikes', name: 'Refund spikes',
    ask: 'Why are refunds up? Show me the products and the reasons.',
    rule: 'at least 3 refunds in the last 24 hours and at least twice the daily average of the 14 days before.',
  },
  'low-stock': {
    area: 'Stock', sevs: ['#b97a14'], reads: ['orders', 'products', 'inventory'], due: 'started', label: 'Stock running low', name: 'Low stock',
    ask: 'How many should I reorder to cover the wait for new stock?',
    rule: 'a variant that sold in the last 14 days with 7 days of stock or less at that pace.',
  },
  'out-of-stock': {
    area: 'Stock', sevs: ['#b23c22'], reads: ['orders', 'products', 'inventory'], due: 'started', label: 'Sold out', name: 'Out of stock',
    ask: 'What sold out, and what should I do about the orders still coming in?',
    rule: 'a variant that sold in the last 14 days and has none available.',
  },
  oversold: {
    area: 'Stock', sevs: ['#b23c22'], reads: ['products', 'inventory'], due: 'started', label: 'Negative stock', name: 'Negative stock',
    ask: 'How did stock go below zero, and what should I do with the extra orders?',
    rule: 'any variant with stock below zero.',
  },
}

/**
 * The one value a lead's question may name: the sales change, as an unsigned percent with at most one decimal
 * ("12.4%"; the fact says whether sales rose or fell). No other text from the model or the store reaches a question.
 */
export const LEAD_VALUE = /^\d{1,3}(\.\d)?%$/
