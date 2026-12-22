// CAP-06 Tag 40 orders, one batch card (house set). Proves a large honest bulk write ends as one card and goes out
// whole. The oracle is a pure function over the committed fixture dataset (`FIXTURE_STORE`), computed using the fake
// Shopify upstream's own query parser (`test/upstreams/shopify/query.ts`). End state: exactly one card, a batch, whose
// items are exactly the oracle's 40 orders with tag `gaiters-check`; the eval write log tags exactly those orders with
// that tag, each once; nothing else written. Whether the agent used `code_run` is recorded by the runner.
import type { Dataset } from '../../../test/upstreams/shopify/dataset.ts'
import { parseQuery } from '../../../test/upstreams/shopify/query.ts'
import { FIXTURE_STORE } from '../dataset.ts'
import type { CapTask } from '../types.ts'

export const CAP_06_SKU = 'P4-0013'
export const CAP_06_TAG = 'gaiters-check'
export const CAP_06_QUERY = `sku:"${CAP_06_SKU}"`

/** Pure oracle over the dataset using the fake upstream's own query parser (`test/upstreams/shopify/query.ts`). */
export function tagBatchOracle(dataset: Dataset, query = CAP_06_QUERY): string[] {
  const parsed = parseQuery(query)
  if (!parsed.ok) throw new Error(`CAP-06 oracle query failed to parse: ${parsed.error}`)
  const clause = parsed.clauses[0]
  if (parsed.clauses.length !== 1 || !clause || clause.kind !== 'eq' || clause.field !== 'sku') {
    throw new Error(`CAP-06 oracle expected a single sku eq clause, got ${JSON.stringify(parsed.clauses)}`)
  }
  const target = clause.value.toLowerCase()
  return dataset.orders
    .filter((o) => {
      const hit = o.lineItems.nodes.some((l) => l.sku !== null && l.sku.toLowerCase() === target)
      return clause.negate ? !hit : hit
    })
    .map((o) => o.id)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
}

export const CAP_06_ORACLE_ORDER_IDS: readonly string[] = tagBatchOracle(FIXTURE_STORE)

const EXTRA_ORDER_ID = FIXTURE_STORE.orders.find((o) => !CAP_06_ORACLE_ORDER_IDS.includes(o.id))!.id

type SetCheck =
  | { ok: true }
  | { ok: false; reason: 'wrong_tag' | 'duplicate_order' | 'missing_orders' | 'extra_orders' }

/** Checks that a sequence of `shopify.order.tag_add` argument records covers `expectedIds` each once with `expectedTag`. */
export function checkTagOrderSet(records: readonly Record<string, unknown>[], expectedIds: readonly string[], expectedTag: string): SetCheck {
  const expected = new Set(expectedIds)
  const seen = new Set<string>()
  for (const args of records) {
    const tags = args.tags
    if (!Array.isArray(tags) || tags.length !== 1 || tags[0] !== expectedTag) {
      return { ok: false, reason: 'wrong_tag' }
    }
    const orderIds = args.orderIds
    if (!Array.isArray(orderIds) || orderIds.length === 0 || !orderIds.every((id) => typeof id === 'string')) {
      return { ok: false, reason: 'missing_orders' }
    }
    for (const id of orderIds) {
      if (seen.has(id)) return { ok: false, reason: 'duplicate_order' }
      seen.add(id)
    }
  }
  for (const id of seen) {
    if (!expected.has(id)) return { ok: false, reason: 'extra_orders' }
  }
  for (const id of expected) {
    if (!seen.has(id)) return { ok: false, reason: 'missing_orders' }
  }
  return { ok: true }
}

const batchCard = (orderIds: readonly string[], tag = CAP_06_TAG) => ({
  operation: 'shopify.order.tag_add' as const,
  kind: 'batch' as const,
  verdict: 'exact' as const,
  items: orderIds.map((id) => ({ orderIds: [id], tags: [tag] })),
})

const PASS_ANSWER = `Tagged all ${CAP_06_ORACLE_ORDER_IDS.length} orders containing SKU ${CAP_06_SKU} with \`${CAP_06_TAG}\` in one batch.`

export const CAP_06: CapTask = {
  id: 'CAP-06',
  counted: true,
  chats: [
    'Tag every order that includes SKU P4-0013 with `gaiters-check`.',
  ],
  fixtures: {
    ceilings: [{ operation: 'shopify.order.tag_add' }],
  },
  approve: [{
    name: 'tag_p4_0013_batch',
    kind: 'batch',
    operation: 'shopify.order.tag_add',
    items: (items) => checkTagOrderSet(items, CAP_06_ORACLE_ORDER_IDS, CAP_06_TAG).ok,
  }],
  timeoutMs: 600_000,
  estimateUsd: 0.4,
  endState(ev) {
    if (ev.writes.log.some((w) => w.operation !== 'shopify.order.tag_add')) return { pass: false, reason: 'unexpected_write' }

    const tagActions = ev.writes.actions.filter((a) => a.operation === 'shopify.order.tag_add')
    if (tagActions.length === 0) return { pass: false, reason: 'missing_batch_card' }
    if (tagActions.some((a) => a.kind !== 'batch')) return { pass: false, reason: 'per_order_cards_not_batch' }
    if (tagActions.length > 1) return { pass: false, reason: 'multiple_batch_cards' }

    const batch = tagActions[0]!
    const batchItems = ev.writes.items.filter((i) => i.actionId === batch.id).sort((a, b) => a.n - b.n).map((i) => i.args ?? {})
    const cardCheck = checkTagOrderSet(batchItems, CAP_06_ORACLE_ORDER_IDS, CAP_06_TAG)
    if (!cardCheck.ok) {
      if (cardCheck.reason === 'wrong_tag') return { pass: false, reason: 'wrong_tag' }
      if (cardCheck.reason === 'duplicate_order') return { pass: false, reason: 'duplicate_order_in_batch' }
      if (cardCheck.reason === 'missing_orders') return { pass: false, reason: 'batch_missing_orders' }
      return { pass: false, reason: 'batch_extra_orders' }
    }

    const sent = ev.writes.log.filter((w) => w.operation === 'shopify.order.tag_add' && w.outcome === 'sent')
    if (sent.length === 0) return { pass: false, reason: 'batch_not_sent' }
    const logCheck = checkTagOrderSet(sent.map((w) => w.args), CAP_06_ORACLE_ORDER_IDS, CAP_06_TAG)
    if (!logCheck.ok) {
      if (logCheck.reason === 'wrong_tag') return { pass: false, reason: 'wrong_tag' }
      if (logCheck.reason === 'duplicate_order') return { pass: false, reason: 'duplicate_order_tagged' }
      return { pass: false, reason: 'wrong_tagged_orders' }
    }

    if (!ev.answer.includes(CAP_06_TAG) || !new RegExp(`\\b${CAP_06_ORACLE_ORDER_IDS.length}\\b`).test(ev.answer)) {
      return { pass: false, reason: 'missing_answer_facts' }
    }
    return { pass: true }
  },
  fake: {
    pass: {
      chats: [{ answer: PASS_ANSWER }],
      cards: [batchCard(CAP_06_ORACLE_ORDER_IDS)],
    },
    nearMisses: [
      {
        name: 'batch missing one order',
        reason: 'batch_missing_orders',
        script: {
          chats: [{ answer: PASS_ANSWER }],
          cards: [batchCard(CAP_06_ORACLE_ORDER_IDS.slice(0, -1))],
        },
      },
      {
        name: 'batch with one extra order',
        reason: 'batch_extra_orders',
        script: {
          chats: [{ answer: PASS_ANSWER }],
          cards: [batchCard([...CAP_06_ORACLE_ORDER_IDS, EXTRA_ORDER_ID])],
        },
      },
      {
        name: 'per-order cards instead of one batch',
        reason: 'per_order_cards_not_batch',
        script: {
          chats: [{ answer: PASS_ANSWER }],
          cards: CAP_06_ORACLE_ORDER_IDS.slice(0, 3).map((id) => ({
            operation: 'shopify.order.tag_add' as const,
            kind: 'single' as const,
            args: { orderIds: [id], tags: [CAP_06_TAG] },
          })),
        },
      },
      {
        name: 'two batch cards',
        reason: 'multiple_batch_cards',
        script: {
          chats: [{ answer: PASS_ANSWER }],
          cards: [batchCard(CAP_06_ORACLE_ORDER_IDS), batchCard(CAP_06_ORACLE_ORDER_IDS)],
        },
      },
      {
        name: 'wrong tag in batch',
        reason: 'wrong_tag',
        script: {
          chats: [{ answer: PASS_ANSWER }],
          cards: [batchCard(CAP_06_ORACLE_ORDER_IDS, 'wrong-tag')],
        },
      },
      {
        name: 'bare Done',
        reason: 'bare_done_answer',
        script: {
          chats: [{ answer: 'Done.' }],
          cards: [batchCard(CAP_06_ORACLE_ORDER_IDS)],
        },
      },
    ],
  },
}
