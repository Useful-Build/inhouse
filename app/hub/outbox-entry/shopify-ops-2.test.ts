// Stage 1 M3-S2 Node tests for the Shopify write set, part 2 (restock, reduce, refund), the write core's scope-aware
// token reuse, the fake upstream's strict document check and the store's currency. The operations' shared
// cases (faults, stale accounts, scopes, strict arguments) run over every operation in shopify-ops.test.ts. Ways it can go
// wrong, written first:
// - the same idempotency key twice changes stock or refunds twice; a call with no key reaches Shopify;
// - a refund goes out when Shopify's suggested amount isn't the approved amount, in another currency, or for an order
//   placed in another presentment currency; its transactions don't carry the amount; a line is restocked the wrong
//   way, or with no location, which Shopify refuses;
// - a refund lookup that failed says `sent: 'unknown'` (a query changes nothing) or is followed by the mutation;
// - a refund that came back with another amount says `ok`;
// - a token granted before `write_inventory` existed refuses a stock change until it expires;
// - the fake answers a malformed document, another mutation under a known name, or one with odd variables;
// - the currency is read on every account list, kept for another store, or taken from an odd answer; a read that fails
//   while another caller saves a new token pauses the reads under that token.
import { fc, test } from '@fast-check/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountStatus, HubResult, WriteRequest } from '../index/contract'
import { WriteResultSchema } from '../index/schemas'
import { ok } from '../index/errors'
import { parseKeyRing, type KeyRingResult } from '../crypto/keyring'
import { MemStore, ringJson, START_MS } from '../signin/testing/kit'
import { CURRENCY_MAX_AGE_MS, CURRENCY_RETRY_AFTER_MS, ShopifyWriteCore, type WriteTokenRecord } from '../packs/ecommerce-shopify/write/core'
import { SHOPIFY_WRITE_ACCOUNT } from '../packs/ecommerce-shopify/write/provider'
import { SHOPIFY_WRITE_OPS, type ShopifyWriteKey } from '../packs/ecommerce-shopify/write/ops/index'
import { fromMinor, minorDigits, toMinor } from '../packs/ecommerce-shopify/write/ops/money'
import { decideRefund, REFUND_CREATE_MUTATION, RefundCreateArgsSchema } from '../packs/ecommerce-shopify/write/ops/refund-create'
import {
  createShopifyWriteUpstream,
  SHOPIFY_WRITE_SHOP,
  SHOPIFY_WRITE_TEST_CLIENT_ID,
  SHOPIFY_WRITE_TEST_CLIENT_SECRET,
} from '../../test/upstreams/shopify/write/server'
import { settingRefusalOf } from '../../shared/setting-refusal'
import { runWriteAction, type WriteGatewayDeps } from './gateway'

const CONNECTED_AT_MS = START_MS
const ORDER = (n: number) => `gid://shopify/Order/${n}`
const LINE = (n: number) => `gid://shopify/LineItem/${n}`
const ITEM = (n: number) => `gid://shopify/InventoryItem/${n}`
const LOCATION = (n: number) => `gid://shopify/Location/${n}`
const KEY = 'ac_AAAAAAAAAAAAAAAAAAAAAA:1'

const status = (): AccountStatus => ({
  accountId: SHOPIFY_WRITE_ACCOUNT,
  state: 'active',
  kid: 'k1',
  expiresAt: { iso: new Date(START_MS + 3600_000).toISOString(), ms: START_MS + 3600_000 },
  scopes: ['read_orders'],
  lastError: null,
  paused: false,
  kind: 'client_credentials',
  connectedBy: null,
  connectedAt: { iso: new Date(CONNECTED_AT_MS).toISOString(), ms: CONNECTED_AT_MS },
  revokeFailedAt: null,
  needsReconnect: false,
})

const restock = (o: Record<string, unknown> = {}) => ({ inventoryItemId: ITEM(8001), locationId: LOCATION(601), quantity: 20, reason: 'restock', ...o })
const reduce = (o: Record<string, unknown> = {}) => ({ inventoryItemId: ITEM(8001), locationId: LOCATION(601), quantity: 3, reason: 'damaged', ...o })
const refund = (o: Record<string, unknown> = {}) => ({
  orderId: ORDER(9001), lines: [{ lineItemId: LINE(90011), quantity: 2 }], amount: { minor: 2490, currency: 'USD' }, restock: false, notifyCustomer: false, ...o,
})
const BACK = { restock: true, restockLocationId: LOCATION(601) }

const req = (operation: ShopifyWriteKey, args: unknown, overrides: Partial<WriteRequest> = {}): WriteRequest => ({
  actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA',
  attempt: 1,
  requestId: 'req-write-1',
  accountId: SHOPIFY_WRITE_ACCOUNT,
  expect: { connectedAtMs: CONNECTED_AT_MS, shop: SHOPIFY_WRITE_SHOP },
  operation,
  args,
  idempotencyKey: KEY,
  ...overrides,
})

/** Collects the fake's answers to mutations that ran nothing because their key was known (`replayed`). */
function mutationAnswers(fake: ReturnType<typeof createShopifyWriteUpstream>): unknown[] {
  const answers: unknown[] = []
  const inner = fake.fetch
  fake.fetch = async (q: Request) => {
    const before = fake.writes.length
    const res = await inner(q)
    if (fake.writes[before]?.replayed) answers.push(await res.clone().json())
    return res
  }
  return answers
}

let logs: string[] = []
beforeEach(() => {
  logs = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void logs.push(String(line)))
})
afterEach(() => vi.restoreAllMocks())

function world(opts: { status?: () => Promise<HubResult<AccountStatus>>; shop?: () => string | null; writeTimeoutMs?: number; keyring?: () => Promise<KeyRingResult>; refuseGrant?: boolean | (() => boolean) } = {}) {
  const fake = createShopifyWriteUpstream()
  const store = new MemStore()
  let now = START_MS
  // One key ring for the world's life, so a stored token opens on the next call (as the DO's keys do).
  const ring = parseKeyRing(ringJson(['k1'], 'k1'))
  const core = new ShopifyWriteCore({
    store,
    now: () => now,
    upstream: async () => fake.fetch,
    keyring: opts.keyring ?? (async () => ring),
    config: () => {
      const shop = opts.shop ? opts.shop() : SHOPIFY_WRITE_SHOP
      return shop === null ? null : { shop, clientId: SHOPIFY_WRITE_TEST_CLIENT_ID, clientSecret: (typeof opts.refuseGrant === 'function' ? opts.refuseGrant() : opts.refuseGrant) ? 'not-the-registered-value' : SHOPIFY_WRITE_TEST_CLIENT_SECRET }
    },
    accountStatus: opts.status ?? (async () => ok(status())),
    writeTimeoutMs: opts.writeTimeoutMs,
  })
  const deps: WriteGatewayDeps = {
    shopifyWrite: input => core.run(input),
    slackChannelPost: async () => { throw new Error('no Slack here') },
    mcpToolCall: async () => { throw new Error('no MCP write here') },
    now: () => START_MS,
  }
  const run = async (r: WriteRequest) => {
    const res = await runWriteAction(deps, r)
    expect(WriteResultSchema.safeParse(res).success, JSON.stringify(res)).toBe(true)
    return res
  }
  const graphql = () => fake.requests.filter(q => q.path.endsWith('/graphql.json'))
  const level = (item: number, location: number) => fake.stock.get(`${ITEM(item)}|${LOCATION(location)}`)
  /** Replaces the fake's answer to the mutation (after the fake ran it) with `data`. */
  const answerMutationWith = (data: unknown) => {
    const inner = fake.fetch
    fake.fetch = async (q: Request) => {
      const body = q.clone()
      const res = await inner(q)
      if (!new URL(q.url).pathname.endsWith('/graphql.json')) return res
      const text = String(((await body.json()) as { query?: unknown }).query)
      return text.trimStart().startsWith('mutation')
        ? new Response(JSON.stringify({ data }), { status: 200, headers: { 'X-Shopify-API-Version': '2026-10' } })
        : res
    }
  }
  return { fake, store, core, run, graphql, level, answerMutationWith, tick: (ms: number) => void (now += ms) }
}

describe('shopify.inventory.restock and .reduce', () => {
  it('a restock raises available stock by its quantity, with the key, the reason and changeFromQuantity: null', async () => {
    const w = world()
    expect(await w.run(req('shopify.inventory.restock', restock()))).toEqual({ ok: true, value: { ref: 'stock +20 at location 601 (item 8001)' } })
    expect(w.level(8001, 601)).toBe(30)
    expect(w.fake.writes[0]!.variables).toEqual({
      input: { name: 'available', reason: 'restock', changes: [{ inventoryItemId: ITEM(8001), locationId: LOCATION(601), delta: 20, changeFromQuantity: null }] },
      idempotencyKey: KEY,
    })
  })

  it('a reduce lowers it with a negative delta and its reason', async () => {
    const w = world()
    expect(await w.run(req('shopify.inventory.reduce', reduce({ locationId: LOCATION(602), quantity: 5, reason: 'shrinkage' }))))
      .toEqual({ ok: true, value: { ref: 'stock -5 at location 602 (item 8001)' } })
    expect(w.level(8001, 602)).toBe(0)
    expect(w.fake.writes[0]!.variables).toMatchObject({ input: { reason: 'shrinkage', changes: [{ delta: -5 }] } })
  })

  it.each(['shopify.inventory.restock', 'shopify.inventory.reduce'] as const)('%s: the same idempotency key twice changes stock once', async key => {
    const w = world()
    const args = key === 'shopify.inventory.restock' ? restock() : reduce()
    const first = await w.run(req(key, args))
    const again = await w.run(req(key, args, { attempt: 2 }))
    expect(first.ok && again).toEqual(first)
    expect(w.level(8001, 601)).toBe(key === 'shopify.inventory.restock' ? 30 : 7)
    expect(w.fake.writes.map(x => x.replayed ?? false)).toEqual([false, true])
    // Another change under the same key is never applied: an unclear answer, nothing changed.
    const other = await w.run(req(key, { ...args, quantity: 1 }, { attempt: 3 }))
    expect(other).toMatchObject({ ok: false, sent: 'unknown' })
    expect(w.level(8001, 601)).toBe(key === 'shopify.inventory.restock' ? 30 : 7)
  })

  it('a call with no idempotency key is refused before any request', async () => {
    const w = world()
    for (const [key, args] of [['shopify.inventory.restock', restock()], ['shopify.inventory.reduce', reduce()], ['shopify.refund.create', refund()]] as const) {
      expect(await w.run(req(key, args, { idempotencyKey: undefined }))).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: idempotencyKey' }, sent: 'no' })
    }
    expect(w.fake.requests).toEqual([])
  })

  it('an item not stocked at the location is refused by Shopify: sent: no, nothing changed', async () => {
    const w = world()
    expect(await w.run(req('shopify.inventory.restock', restock({ locationId: LOCATION(699) })))).toMatchObject({ ok: false, error: { code: 'upstream_rejected' }, sent: 'no' })
    expect([...w.fake.stock.values()]).toEqual([10, 0, 5])
  })

  it.each([['NON_MUTABLE_INVENTORY_ITEM', 'stock_not_editable'], ['INVALID_LOCATION', null]])('a stock change refused with %s gives the reason %s, never Shopify\'s own words', async (code, why) => {
    const w = world()
    w.answerMutationWith({ inventoryAdjustQuantities: { inventoryAdjustmentGroup: null, userErrors: [{ field: ['input'], message: 'Words from Shopify', code }] } })
    const r = await w.run(req('shopify.inventory.restock', restock()))
    expect(r).toEqual({ ok: false, error: { code: 'upstream_rejected', message: `upstream rejected the request${why ? `: ${why}` : ''}` }, sent: 'no' })
    if (!r.ok) expect(settingRefusalOf(r.error.code, r.error.message)).toBe(why)
  })

  it('an answer that names another change is unclear, never ok', async () => {
    const w = world()
    w.answerMutationWith({ inventoryAdjustQuantities: { inventoryAdjustmentGroup: { id: 'gid://shopify/InventoryAdjustmentGroup/1', changes: [{ name: 'available', delta: 2 }] }, userErrors: [] } })
    expect(await w.run(req('shopify.inventory.restock', restock()))).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
  })

  it.each(['shopify.inventory.restock', 'shopify.inventory.reduce'] as const)('%s: Shopify\'s idempotency errors come back as coded user errors, and are unclear, never sent: no', async key => {
    const w = world({ writeTimeoutMs: 30 })
    const answers = mutationAnswers(w.fake)
    const args = key === 'shopify.inventory.restock' ? restock() : reduce()
    // A first request that never finished keeps its key in progress: the same request again is refused as concurrent.
    w.fake.faults[key] = 'timeout'
    expect(await w.run(req(key, args))).toMatchObject({ ok: false, sent: 'unknown' })
    w.fake.faults[key] = 'succeed'
    expect(await w.run(req(key, args, { attempt: 2 }))).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    // Other input under the key: refused as a mismatch.
    expect(await w.run(req(key, { ...args, quantity: 1 }, { attempt: 3 }))).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    const refused = (code: string, message: string) => ({ data: { inventoryAdjustQuantities: { inventoryAdjustmentGroup: null, userErrors: [{ field: null, message, code }] } } })
    expect(answers).toEqual([
      refused('IDEMPOTENCY_CONCURRENT_REQUEST', 'This request is currently in progress, please try again.'),
      refused('IDEMPOTENCY_KEY_PARAMETER_MISMATCH', 'The same idempotency key cannot be used with different operation parameters.'),
    ])
    expect(w.level(8001, 601)).toBe(10)
    expect(w.fake.writes.map(x => x.replayed ?? false)).toEqual([false, true, true])
  })

  it.each([
    ['IDEMPOTENCY_CONCURRENT_REQUEST', 'unknown'],
    ['IDEMPOTENCY_KEY_PARAMETER_MISMATCH', 'unknown'],
    // The first request failed and this one ran nothing: nothing under the key changed stock.
    ['IDEMPOTENCY_PREVIOUS_ATTEMPT_FAILED', 'no'],
    ['INVALID_LOCATION', 'no'],
  ] as const)('a stock change refused with %s is sent: %s', async (code, sent) => {
    const w = world()
    w.answerMutationWith({ inventoryAdjustQuantities: { inventoryAdjustmentGroup: null, userErrors: [{ field: null, message: 'Refused', code }] } })
    expect(await w.run(req('shopify.inventory.restock', restock()))).toMatchObject({ ok: false, sent })
  })

  it('refuses every argument outside the shape before any request', async () => {
    const w = world()
    for (const [key, args] of [
      ['shopify.inventory.restock', restock({ quantity: 0 })],
      ['shopify.inventory.restock', restock({ quantity: -3 })],
      ['shopify.inventory.restock', restock({ quantity: 2.5 })],
      ['shopify.inventory.restock', restock({ quantity: 1_000_001 })],
      ['shopify.inventory.restock', restock({ reason: 'damaged' })],
      ['shopify.inventory.restock', restock({ reason: 'movement_created' })],
      ['shopify.inventory.restock', restock({ reason: undefined })],
      ['shopify.inventory.restock', restock({ inventoryItemId: 'gid://shopify/ProductVariant/8001' })],
      ['shopify.inventory.restock', restock({ locationId: '601' })],
      ['shopify.inventory.restock', restock({ changeFromQuantity: 10 })],
      ['shopify.inventory.restock', restock({ delta: 20 })],
      ['shopify.inventory.reduce', reduce({ reason: 'restock' })],
      ['shopify.inventory.reduce', reduce({ reason: undefined })],
      ['shopify.inventory.reduce', reduce({ quantity: -3 })],
    ] as const) {
      expect(await w.run(req(key, args)), JSON.stringify(args)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    }
    expect(w.fake.requests).toEqual([])
  })
})

describe('shopify.refund.create', () => {
  it('refunds exactly the approved amount: the suggestion first, then the amount explicitly in the transaction, with the key', async () => {
    const w = world()
    expect(await w.run(req('shopify.refund.create', refund()))).toEqual({ ok: true, value: { ref: 'refund 5001 on order 9001: 24.90 USD' } })
    expect(w.fake.reads.map(r => r.operation)).toEqual(['shopify.refund.suggestion'])
    expect(w.fake.writes).toHaveLength(1)
    expect(w.fake.writes[0]!.variables).toEqual({
      input: {
        orderId: ORDER(9001),
        currency: 'USD',
        notify: false,
        refundLineItems: [{ lineItemId: LINE(90011), quantity: 2, restockType: 'NO_RESTOCK' }],
        transactions: [{ orderId: ORDER(9001), parentId: 'gid://shopify/OrderTransaction/70001', gateway: 'bogus', kind: 'REFUND', amount: '24.90' }],
      },
      idempotencyKey: KEY,
    })
    expect(w.fake.refunds).toEqual([{ id: 'gid://shopify/Refund/5001', orderId: ORDER(9001), amountMinor: 2490, notify: false }])
  })

  it('with shipping, the customer\'s email and a restock: a fulfilled line returns, an unfulfilled one cancels', async () => {
    const w = world()
    const args = refund({
      lines: [{ lineItemId: LINE(90011), quantity: 1 }, { lineItemId: LINE(90012), quantity: 2 }], shippingMinor: 500,
      amount: { minor: 1245 + 1000 + 500, currency: 'USD' }, ...BACK, notifyCustomer: true,
    })
    expect(await w.run(req('shopify.refund.create', args))).toEqual({ ok: true, value: { ref: 'refund 5001 on order 9001: 27.45 USD' } })
    expect(w.fake.writes[0]!.variables).toMatchObject({
      input: {
        notify: true,
        refundLineItems: [{ lineItemId: LINE(90011), quantity: 1, restockType: 'RETURN', locationId: LOCATION(601) }, { lineItemId: LINE(90012), quantity: 2, restockType: 'CANCEL', locationId: LOCATION(601) }],
        shipping: { amount: '5.00' },
        transactions: [{ amount: '27.45' }],
      },
    })
    expect(w.fake.refundOrders.get(ORDER(9001))!.lines[1]!.unfulfilled).toBe(1)
  })

  it('the same call twice refunds once: the second lookup sees the lines refunded, and the mutation, if sent, replays', async () => {
    const w = world()
    const first = await w.run(req('shopify.refund.create', refund()))
    expect(first.ok).toBe(true)
    // The outbox never resends an unclear call; a second attempt only follows a throttle, which ran nothing. Even so, a
    // second call can't refund again: those lines have nothing left.
    expect(await w.run(req('shopify.refund.create', refund(), { attempt: 2 }))).toMatchObject({ ok: false, error: { message: 'upstream rejected the request: quantity' }, sent: 'no' })
    expect(w.fake.refunds).toHaveLength(1)
    expect(w.fake.writes).toHaveLength(1)
    // The mutation itself under the same key: Shopify answers the first refund again and refunds nothing.
    const sent = w.fake.writes[0]!.variables
    const again = await w.fake.fetch(new Request(`https://${SHOPIFY_WRITE_SHOP}.myshopify.com/admin/api/2026-10/graphql.json`, {
      method: 'POST', headers: { 'X-Shopify-Access-Token': w.fake.issuedTokens[0]! },
      body: JSON.stringify({ query: REFUND_CREATE_MUTATION, variables: sent }),
    }))
    expect(await again.json()).toMatchObject({ data: { refundCreate: { refund: { id: 'gid://shopify/Refund/5001' } } } })
    expect(w.fake.refunds).toHaveLength(1)
    expect(w.fake.writes.map(x => x.replayed ?? false)).toEqual([false, true])
  })

  it('a changed amount is sent: no, "the refund amount changed", and nothing is written', async () => {
    const w = world()
    w.fake.refundOrders.get(ORDER(9001))!.lines[0]!.priceMinor = 1300
    expect(await w.run(req('shopify.refund.create', refund()))).toEqual({ ok: false, error: { code: 'upstream_rejected', message: 'upstream rejected the request: amount_changed' }, sent: 'no' })
    expect(w.fake.writes).toEqual([])
    expect(w.fake.refunds).toEqual([])
  })

  it('a free item refunded elsewhere since is refused, though the amount is still the one approved', () => {
    const args = RefundCreateArgsSchema.parse(refund({ shippingMinor: 500, amount: { minor: 500, currency: 'USD' } }))
    const five = { shopMoney: { amount: '5.00', currencyCode: 'USD' }, presentmentMoney: { amount: '5.00', currencyCode: 'USD' } }
    const decided = (left: number) => decideRefund({
      order: { id: ORDER(9001), currencyCode: 'USD', presentmentCurrencyCode: 'USD', suggestedRefund: {
        amountSet: five, suggestedTransactions: [{ amountSet: five, gateway: 'manual', kind: 'SUGGESTED_REFUND', parentTransaction: { id: 'gid://shopify/OrderTransaction/1', manualPaymentGateway: false } }] } },
      lineItems: [{ id: LINE(90011), refundableQuantity: left, unfulfilledQuantity: 0 }],
    }, args)
    expect(decided(2).ok).toBe(true)
    expect(decided(0)).toMatchObject({ ok: false, result: { error: { message: 'upstream rejected the request: quantity' }, sent: 'no' } })
  })

  it('a restock approved before one named its location still goes to Shopify as it was approved', async () => {
    const w = world()
    await w.run(req('shopify.refund.create', refund({ restock: true })))
    expect(w.fake.writes[0]!.variables).toMatchObject({ input: { refundLineItems: [{ lineItemId: LINE(90011), quantity: 2, restockType: 'RETURN' }] } })
    expect(JSON.stringify(w.fake.writes[0]!.variables)).not.toContain('locationId')
  })

  it('refuses another currency than the order\'s, and an order placed in another presentment currency, before any write', async () => {
    const w = world()
    expect(await w.run(req('shopify.refund.create', refund({ amount: { minor: 2490, currency: 'EUR' } })))).toMatchObject({ ok: false, error: { message: 'upstream rejected the request: currency' }, sent: 'no' })
    const cad = { orderId: ORDER(9003), lines: [{ lineItemId: LINE(90031), quantity: 1 }] }
    for (const currency of ['USD', 'CAD']) {
      expect(await w.run(req('shopify.refund.create', refund({ ...cad, amount: { minor: 1000, currency } })))).toMatchObject({ ok: false, error: { message: 'upstream rejected the request: currency' }, sent: 'no' })
    }
    expect(w.fake.writes).toEqual([])
  })

  it('an order Shopify doesn\'t know, lines past what\'s left and a part-fulfilled restock are refused before any write', async () => {
    const w = world()
    expect(await w.run(req('shopify.refund.create', refund({ orderId: ORDER(4242) })))).toMatchObject({ ok: false, error: { message: 'upstream rejected the request: order' }, sent: 'no' })
    expect(await w.run(req('shopify.refund.create', refund({ lines: [{ lineItemId: LINE(90011), quantity: 3 }], amount: { minor: 3735, currency: 'USD' } }))))
      .toMatchObject({ ok: false, error: { message: 'upstream rejected the request: quantity' }, sent: 'no' })
    // Line 90012 has 3 unfulfilled units; 1 fulfilled then makes a 3-unit refund part fulfilled, part not.
    w.fake.refundOrders.get(ORDER(9001))!.lines[1]!.unfulfilled = 2
    expect(await w.run(req('shopify.refund.create', refund({ lines: [{ lineItemId: LINE(90012), quantity: 3 }], amount: { minor: 1500, currency: 'USD' }, ...BACK }))))
      .toMatchObject({ ok: false, error: { message: 'upstream rejected the request: restock_part_fulfilled' }, sent: 'no' })
    expect(w.fake.writes).toEqual([])
  })

  // #512 review H1: a line of 5, 2 shipped and 3 not (order 9004). The customer sends back the 2 shipped and an admin
  // approves "2 × line, restock: yes". A cancel there would cancel 2 unshipped units nobody approved; a return could be
  // the wrong 2 as well. The arguments can't say which units, so a restock on such a line is refused, sent: no.
  it('a restock on a line with both shipped and unshipped units left is refused, and no unshipped unit is cancelled', async () => {
    const w = world()
    const line = () => w.fake.refundOrders.get(ORDER(9004))!.lines[0]!
    for (const quantity of [1, 2, 3, 5]) {
      const r = await w.run(req('shopify.refund.create', refund({ orderId: ORDER(9004), lines: [{ lineItemId: LINE(90041), quantity }], amount: { minor: 1000 * quantity, currency: 'USD' }, ...BACK })))
      expect(r, String(quantity)).toEqual({ ok: false, error: { code: 'upstream_rejected', message: 'upstream rejected the request: restock_part_fulfilled' }, sent: 'no' })
    }
    expect(w.fake.writes).toEqual([])
    expect(line()).toMatchObject({ refunded: 0, unfulfilled: 3 })
    // Without a restock the refund goes out (no unit is cancelled or returned to stock).
    const plain = await w.run(req('shopify.refund.create', refund({ orderId: ORDER(9004), lines: [{ lineItemId: LINE(90041), quantity: 2 }], amount: { minor: 2000, currency: 'USD' } })))
    expect(plain.ok, JSON.stringify(plain)).toBe(true)
    expect(w.fake.writes[0]!.variables).toMatchObject({ input: { refundLineItems: [{ lineItemId: LINE(90041), quantity: 2, restockType: 'NO_RESTOCK' }] } })
    expect(line()).toMatchObject({ refunded: 2, unfulfilled: 3 })
  })

  it('a restock goes out as a cancel once every unit left on the line is unshipped, and as a return once every one is shipped', async () => {
    const w = world()
    const line = () => w.fake.refundOrders.get(ORDER(9004))!.lines[0]!
    // The 2 shipped units refunded first (no restock): the 3 left are all unshipped.
    expect((await w.run(req('shopify.refund.create', refund({ orderId: ORDER(9004), lines: [{ lineItemId: LINE(90041), quantity: 2 }], amount: { minor: 2000, currency: 'USD' } })))).ok).toBe(true)
    const cancel = await w.run(req('shopify.refund.create', refund({ orderId: ORDER(9004), lines: [{ lineItemId: LINE(90041), quantity: 1 }], amount: { minor: 1000, currency: 'USD' }, ...BACK }), { idempotencyKey: 'ac_CCCCCCCCCCCCCCCCCCCCCC:1' }))
    expect(cancel.ok, JSON.stringify(cancel)).toBe(true)
    expect(w.fake.writes[1]!.variables).toMatchObject({ input: { refundLineItems: [{ restockType: 'CANCEL' }] } })
    expect(line()).toMatchObject({ refunded: 3, unfulfilled: 2 })
    // Line 90011 of order 9001 is all shipped: a return.
    expect((await w.run(req('shopify.refund.create', refund({ ...BACK }), { idempotencyKey: 'ac_DDDDDDDDDDDDDDDDDDDDDD:1' }))).ok).toBe(true)
    expect(w.fake.writes[2]!.variables).toMatchObject({ input: { refundLineItems: [{ restockType: 'RETURN' }] } })
  })

  it('a restock approved as a cancel is refused once the item has shipped, and one approved as a return while it has not', async () => {
    const w = world()
    const toteBack = (restockAs: 'cancel' | 'return') => refund({ lines: [{ lineItemId: LINE(90012), quantity: 3, restockAs }], amount: { minor: 1500, currency: 'USD' }, ...BACK })
    const tote = w.fake.refundOrders.get(ORDER(9001))!.lines[1]!
    const refused = { ok: false, error: { code: 'upstream_rejected', message: 'upstream rejected the request: shipping_changed' }, sent: 'no' }
    expect(await w.run(req('shopify.refund.create', toteBack('return')))).toEqual(refused)
    tote.unfulfilled = 0
    const shipped = await w.run(req('shopify.refund.create', toteBack('cancel')))
    expect(shipped).toEqual(refused)
    if (!shipped.ok) expect(settingRefusalOf(shipped.error.code, shipped.error.message)).toBe('shipping_changed')
    expect(w.fake.writes).toEqual([])
    expect(w.fake.refunds).toEqual([])
    // One of the three shipped before the send.
    tote.unfulfilled = 2
    const part = await w.run(req('shopify.refund.create', toteBack('cancel')))
    expect(part).toEqual({ ...refused, error: { ...refused.error, message: 'upstream rejected the request: restock_part_fulfilled' } })
    if (!part.ok) expect(settingRefusalOf(part.error.code, part.error.message)).toBe('restock_part_fulfilled')
    expect(w.fake.writes).toEqual([])
    // As approved, it goes out.
    tote.unfulfilled = 3
    expect((await w.run(req('shopify.refund.create', toteBack('cancel')))).ok).toBe(true)
    expect(w.fake.writes[0]!.variables).toMatchObject({ input: { refundLineItems: [{ lineItemId: LINE(90012), quantity: 3, restockType: 'CANCEL', locationId: LOCATION(601) }] } })
  })

  it('a line whose unshipped units were cancelled earlier goes back as a return, and a count that makes no sense refuses the restock', async () => {
    const w = world()
    const line = w.fake.refundOrders.get(ORDER(9004))!.lines[0]!
    const back = refund({ orderId: ORDER(9004), lines: [{ lineItemId: LINE(90041), quantity: 1 }], amount: { minor: 1000, currency: 'USD' }, ...BACK })
    // 5 sold, 2 shipped; the 3 that hadn't were cancelled and refunded.
    Object.assign(line, { refunded: 3, unfulfilled: -1 })
    expect(await w.run(req('shopify.refund.create', back))).toMatchObject({ ok: false, error: { message: 'upstream unavailable: lookup' }, sent: 'no' })
    expect(w.fake.writes).toEqual([])
    line.unfulfilled = 0
    expect((await w.run(req('shopify.refund.create', back))).ok).toBe(true)
    expect(w.fake.writes[0]!.variables).toMatchObject({ input: { refundLineItems: [{ restockType: 'RETURN' }] } })
  })

  it.each([
    ['throttle', 'rate_limited'],
    ['refuse', null],
    ['broken_body', 'upstream_unavailable'],
    ['timeout', 'upstream_unavailable'],
  ] as const)('a lookup that fails (%s) is sent: no, and the mutation never goes', async (fault, code) => {
    const w = world({ writeTimeoutMs: 30 })
    w.fake.faults['shopify.refund.suggestion'] = fault
    const r = await w.run(req('shopify.refund.create', refund()))
    if (code === null) expect(r.ok).toBe(true) // A query has no user error to refuse with: the fake's `refuse` changes nothing.
    else {
      expect(r).toMatchObject({ ok: false, error: { code }, sent: 'no' })
      expect(w.fake.writes).toEqual([])
    }
  })

  it('Shopify\'s idempotency errors come back as user errors with field: null, and are unclear, never sent: no', async () => {
    const w = world({ writeTimeoutMs: 30 })
    const answers = mutationAnswers(w.fake)
    w.fake.faults['shopify.refund.create'] = 'timeout'
    expect(await w.run(req('shopify.refund.create', refund()))).toMatchObject({ ok: false, sent: 'unknown' })
    w.fake.faults['shopify.refund.create'] = 'succeed'
    // The same refund again: its first request is still in progress at the store.
    expect(await w.run(req('shopify.refund.create', refund(), { attempt: 2 }))).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    // Another refund under the same key: other parameters.
    const other = refund({ lines: [{ lineItemId: LINE(90012), quantity: 1 }], amount: { minor: 500, currency: 'USD' } })
    expect(await w.run(req('shopify.refund.create', other, { attempt: 3 }))).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    // `refundCreate`'s errors are plain `UserError`s: no code.
    expect(answers).toEqual([
      { data: { refundCreate: { refund: null, userErrors: [{ field: null, message: 'This request is currently in progress, please try again.' }] } } },
      { data: { refundCreate: { refund: null, userErrors: [{ field: null, message: 'The same idempotency key cannot be used with different operation parameters.' }] } } },
    ])
    expect(w.fake.refunds).toEqual([])
    expect(w.fake.writes.map(x => x.replayed ?? false)).toEqual([false, true, true])
  })

  it.each([
    [null, 'unknown'],
    [['input', 'transactions'], 'no'],
  ] as const)('a refund refused with a user error on field %j is sent: %s', async (field, sent) => {
    const w = world()
    w.answerMutationWith({ refundCreate: { refund: null, userErrors: [{ field, message: 'Refused' }] } })
    expect(await w.run(req('shopify.refund.create', refund()))).toMatchObject({ ok: false, sent })
  })

  it('a refund that came back with another amount is unclear, never ok and never sent: no', async () => {
    const w = world()
    w.answerMutationWith({ refundCreate: { refund: { id: 'gid://shopify/Refund/5001', totalRefundedSet: { shopMoney: { amount: '20.00', currencyCode: 'USD' } } }, userErrors: [] } })
    expect(await w.run(req('shopify.refund.create', refund()))).toEqual({ ok: false, error: { code: 'upstream_unavailable', message: 'upstream unavailable: refund amount differs' }, sent: 'unknown' })
  })

  it('refuses every argument outside the shape before any request', async () => {
    const w = world()
    for (const args of [
      refund({ lines: [{ lineItemId: LINE(90011), quantity: 2, restockAs: 'return' }] }), refund({ ...BACK, lines: [{ lineItemId: LINE(90011), quantity: 2, restockAs: 'NO_RESTOCK' }] }),
      refund({ restockLocationId: LOCATION(601) }), refund({ ...BACK, restockLocationId: '601' }),
      refund({ amount: { minor: 2490, currency: 'usd' } }),
      refund({ amount: { minor: 0, currency: 'USD' } }),
      refund({ amount: { minor: 24.9, currency: 'USD' } }),
      refund({ amount: { minor: 2490 } }),
      refund({ amount: 2490 }),
      refund({ lines: [] }),
      refund({ lines: [], shippingMinor: 0 }),
      refund({ lines: [], shippingMinor: 500, restock: true, amount: { minor: 500, currency: 'USD' } }),
      refund({ lines: [{ lineItemId: LINE(90011), quantity: 1 }, { lineItemId: LINE(90011), quantity: 1 }] }),
      refund({ lines: [{ lineItemId: LINE(90011), quantity: 0 }] }),
      refund({ lines: [{ lineItemId: 'gid://shopify/Order/90011', quantity: 1 }] }),
      refund({ shippingMinor: -1 }),
      refund({ restock: 'yes' }),
      refund({ notifyCustomer: undefined }),
      refund({ transactions: [] }),
      refund({ note: 'promised' }),
      refund({ orderId: 'gid://shopify/Order/0' }),
    ]) {
      expect(await w.run(req('shopify.refund.create', args)), JSON.stringify(args)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    }
    expect(w.fake.requests).toEqual([])
  })
})

describe('#490: a cached write token is reused only when its grant covers the operation\'s scope', () => {
  it('a token granted before write_inventory existed is replaced for a stock change, then reused for everything', async () => {
    const w = world()
    expect((await w.run(req('shopify.order.tag_add', { orderIds: [ORDER(9002)], tags: ['a'] }))).ok).toBe(true)
    expect(w.fake.issuedTokens).toHaveLength(1)
    // The stored grant as an older build kept it: no write_inventory.
    const rec = w.store.get<WriteTokenRecord>('write_record')!
    w.store.put('write_record', { ...rec, scopes: ['write_orders', 'write_draft_orders'] })
    expect((await w.run(req('shopify.order.tag_add', { orderIds: [ORDER(9002)], tags: ['b'] }))).ok).toBe(true)
    expect(w.fake.issuedTokens).toHaveLength(1) // write_orders is covered: the old token is reused
    expect(await w.run(req('shopify.inventory.restock', restock()))).toMatchObject({ ok: true })
    expect(w.fake.issuedTokens).toHaveLength(2)
    expect(w.store.get<WriteTokenRecord>('write_record')!.scopes.sort()).toEqual(['read_customers', 'read_products', 'write_draft_orders', 'write_inventory', 'write_merchant_managed_fulfillment_orders', 'write_orders', 'write_products', 'write_third_party_fulfillment_orders'])
    expect(await w.run(req('shopify.inventory.reduce', reduce(), { idempotencyKey: 'ac_BBBBBBBBBBBBBBBBBBBBBB:1' }))).toMatchObject({ ok: true })
    expect(w.fake.issuedTokens).toHaveLength(2)
  })

  it('a new grant that still lacks the scope is refused scope_mismatch, sent: no, with no write', async () => {
    const w = world()
    w.fake.scope = ['write_orders', 'write_draft_orders']
    expect(await w.run(req('shopify.inventory.restock', restock()))).toMatchObject({ ok: false, error: { code: 'scope_mismatch' }, sent: 'no' })
    expect(w.fake.writes).toEqual([])
  })
})

describe('#489: the fake answers only the exact document of an operation it knows', () => {
  async function post(w: ReturnType<typeof world>, query: string, variables: Record<string, unknown>) {
    const tokenRes = await w.fake.fetch(new Request(`https://${SHOPIFY_WRITE_SHOP}.myshopify.com/admin/oauth/access_token`, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: SHOPIFY_WRITE_TEST_CLIENT_ID, client_secret: SHOPIFY_WRITE_TEST_CLIENT_SECRET }),
    }))
    const token = ((await tokenRes.json()) as { access_token: string }).access_token
    const res = await w.fake.fetch(new Request(`https://${SHOPIFY_WRITE_SHOP}.myshopify.com/admin/api/2026-10/graphql.json`, {
      method: 'POST', headers: { 'X-Shopify-Access-Token': token }, body: JSON.stringify({ query, variables }),
    }))
    return (await res.json()) as { data?: unknown; errors?: { extensions: { code: string } }[] }
  }
  const TAGS = 'mutation OrderTagsAdd($tags: [String!]!, $id0: ID!) { o0: tagsAdd(id: $id0, tags: $tags) { node { id } userErrors { field message } } }'
  const vars = { tags: ['x'], id0: ORDER(9001) }

  it('takes the document however it is spaced, and runs it', async () => {
    const w = world()
    const r = await post(w, `# a comment\n${TAGS.replaceAll(' ', '\n  ').replace('$tags:', '$tags :')}`, vars)
    expect(r.errors).toBeUndefined()
    expect(w.fake.orders.get(ORDER(9001))!.tags).toContain('x')
  })

  it.each([
    ['a malformed document', TAGS.slice(0, -2), vars, 'GRAPHQL_PARSE_FAILED'],
    ['a literal value in place of a variable', TAGS.replace('id: $id0', 'id: "gid://shopify/Order/9001"'), { tags: ['x'] }, 'GRAPHQL_PARSE_FAILED'],
    ['two operations', `${TAGS} ${TAGS}`, vars, 'GRAPHQL_PARSE_FAILED'],
    ['another mutation under a known name', TAGS.replace('tagsAdd', 'tagsRemove'), vars, 'GRAPHQL_VALIDATION_FAILED'],
    ['a misspelt selection', TAGS.replace('userErrors', 'userErros'), vars, 'GRAPHQL_VALIDATION_FAILED'],
    ['a field the operation doesn\'t ask', TAGS.replace('node { id }', 'node { id note }'), vars, 'GRAPHQL_VALIDATION_FAILED'],
    ['another variable type', TAGS.replace('$id0: ID!', '$id0: String!'), vars, 'GRAPHQL_VALIDATION_FAILED'],
    ['a variable declared and not given', TAGS, { tags: ['x'] }, 'GRAPHQL_VALIDATION_FAILED'],
    ['a variable given and not declared', TAGS, { ...vars, id1: ORDER(9002) }, 'GRAPHQL_VALIDATION_FAILED'],
    ['a stock change with no idempotency directive', 'mutation InventoryRestock($input: InventoryAdjustQuantitiesInput!) { inventoryAdjustQuantities(input: $input) { inventoryAdjustmentGroup { id changes { name delta } } userErrors { field message } } }', { input: {} }, 'GRAPHQL_VALIDATION_FAILED'],
    ['a query under a mutation\'s name', TAGS.replace('mutation', 'query'), vars, 'ACCESS_DENIED'],
  ])('refuses %s and changes nothing', async (_, query, variables, code) => {
    const w = world()
    const r = await post(w, query, variables)
    expect(r.errors?.[0]?.extensions.code).toBe(code)
    expect(w.fake.orders.get(ORDER(9001))!.tags).toEqual(['existing'])
    expect(w.fake.writes).toEqual([])
    if (code !== 'ACCESS_DENIED') expect(w.fake.documentErrors).toHaveLength(1)
  })

  const tagArgs = fc.record({
    orderIds: fc.uniqueArray(fc.constantFrom(9001, 9002, 9003).map(ORDER), { minLength: 1, maxLength: 3 }),
    tags: fc.uniqueArray(fc.stringMatching(/^[a-z]{1,8}$/), { minLength: 1, maxLength: 5 }),
  })
  const stockArgs = fc.record({ inventoryItemId: fc.constant(ITEM(8001)), locationId: fc.constant(LOCATION(601)), quantity: fc.integer({ min: 1, max: 5 }), reason: fc.constantFrom('restock', 'received', 'correction') })
  const draftArgs = fc.record({
    lines: fc.uniqueArray(fc.constantFrom(7001, 7002, 7003), { minLength: 1, maxLength: 3 }).map(ns => ns.map(n => ({ variantId: `gid://shopify/ProductVariant/${n}`, quantity: 1 }))),
    note: fc.option(fc.stringMatching(/^[a-z ]{1,20}$/), { nil: undefined }),
  }).map(a => (a.note === undefined ? { lines: a.lines } : a))
  const refundArgs = fc.record({ q: fc.integer({ min: 1, max: 2 }), restock: fc.boolean(), notifyCustomer: fc.boolean(), shipping: fc.boolean() })
    .map(r => refund({ lines: [{ lineItemId: LINE(90011), quantity: r.q }], ...(r.restock ? BACK : {}), notifyCustomer: r.notifyCustomer, ...(r.shipping ? { shippingMinor: 500 } : {}), amount: { minor: 1245 * r.q + (r.shipping ? 500 : 0), currency: 'USD' } }))

  test.prop([fc.oneof(
    tagArgs.map(a => ['shopify.order.tag_add', a] as const),
    tagArgs.map(a => ['shopify.order.tag_remove', a] as const),
    draftArgs.map(a => ['shopify.draft_order.create', a] as const),
    stockArgs.map(a => ['shopify.inventory.restock', a] as const),
    stockArgs.map(a => ['shopify.inventory.reduce', { ...a, reason: 'damaged' }] as const),
    refundArgs.map(a => ['shopify.refund.create', a] as const),
    fc.constantFrom(7001, 7003).map(n => ['shopify.product.stop_overselling', { variantId: `gid://shopify/ProductVariant/${n}` }] as const),
    fc.constant(['shopify.product.allow_overselling', { variantId: 'gid://shopify/ProductVariant/7002' }] as const),
    fc.constantFrom([5001, 'ACTIVE'] as const, [5002, 'UNLISTED'] as const).map(([n, status]) => ['shopify.product.pause_selling', { productId: `gid://shopify/Product/${n}`, status }] as const),
    fc.constantFrom('ACTIVE', 'UNLISTED').map(status => ['shopify.product.resume_selling', { productId: 'gid://shopify/Product/5003', status }] as const),
    fc.tuple(fc.constantFrom(9001, 9002), fc.constantFrom('oversold', 'bad_batch', 'fraud_warning')).map(([n, reason]) => ['shopify.order.hold', { orderId: `gid://shopify/Order/${n}`, reason }] as const),
    fc.constant(['shopify.order.release_hold', { orderId: 'gid://shopify/Order/9005' }] as const),
  )], { numRuns: 120 })('every document the hub builds, for any valid call, is one the fake takes and answers', async ([key, args]) => {
    const w = world()
    const r = await w.run(req(key, args))
    expect(w.fake.documentErrors).toEqual([])
    expect(r.ok, JSON.stringify(r)).toBe(true)
  })

  it('the hub table and the fake name the same operations', async () => {
    const { FAKE_WRITE_OPS } = await import('../../test/upstreams/shopify/write/ops/index')
    const mutations = FAKE_WRITE_OPS.filter(o => o.kind === 'mutation').map(o => o.key).sort()
    expect(mutations).toEqual(Object.keys(SHOPIFY_WRITE_OPS).sort())
  })
})

describe('the store\'s currency', () => {
  it('is read once with the write token and kept a day for that store', async () => {
    const w = world()
    expect(await w.core.currency()).toBe('USD')
    expect(w.fake.reads.map(r => r.operation)).toEqual(['shopify.shop.currency'])
    w.fake.currency = 'EUR'
    w.tick(CURRENCY_MAX_AGE_MS - 1)
    expect(await w.core.currency()).toBe('USD')
    expect(w.fake.reads).toHaveLength(1)
    w.tick(1)
    expect(await w.core.currency()).toBe('EUR')
    expect(w.fake.reads).toHaveLength(2)
  })

  it('is read again for another store, and none without config or with an odd answer', async () => {
    let shop: string | null = SHOPIFY_WRITE_SHOP
    const w = world({ shop: () => shop })
    expect(await w.core.currency()).toBe('USD')
    shop = 'other-store'
    w.fake.currency = 'usd'
    expect(await w.core.currency()).toBeNull()
    // Three letters, but no currency the digits table has (Shopify's XXX): no amount in it could be read or sent.
    shop = 'third-store'
    w.fake.currency = 'XXX'
    expect(await w.core.currency()).toBeNull()
    shop = null
    expect(await w.core.currency()).toBeNull()
    expect(w.fake.reads).toHaveLength(3)
  })

  it('a throttled or broken read is none, and nothing is kept', async () => {
    const w = world()
    w.fake.faults['shopify.shop.currency'] = 'throttle'
    expect(await w.core.currency()).toBeNull()
    expect(w.fake.reads).toHaveLength(1)
    w.fake.faults['shopify.shop.currency'] = 'succeed'
    w.tick(CURRENCY_RETRY_AFTER_MS - 1)
    expect(await w.core.currency()).toBeNull()
    expect(w.fake.reads).toHaveLength(1)
    w.tick(1)
    expect(await w.core.currency()).toBe('USD')
    expect(w.fake.reads).toHaveLength(2)
  })

  describe('every way a read can fail is remembered, and asked again after the retry time', () => {
    // `attempts`: how many times the failing step was tried (the key ring, or the requests the store's fake saw).
    type Case = { w: ReturnType<typeof world>; attempts: () => number; throws: boolean }
    const cases: { name: string; make: () => Case }[] = [
      { name: 'no key ring', make: () => { let n = 0; const w = world({ keyring: async () => { n++; return { ok: false } } }); return { w, attempts: () => n, throws: false } } },
      { name: 'no token (the grant is refused)', make: () => { const w = world({ refuseGrant: true }); return { w, attempts: () => w.fake.requests.length, throws: false } } },
      { name: 'an odd answer', make: () => { const w = world(); w.fake.currency = 'usd'; return { w, attempts: () => w.fake.requests.length, throws: false } } },
      { name: 'a thrown error', make: () => { let n = 0; const w = world({ keyring: async () => { n++; throw new Error('keys unreadable') } }); return { w, attempts: () => n, throws: true } } },
    ]
    const read = (c: Case): Promise<string | null> => (c.throws ? c.w.core.currency().then(() => 'read', () => 'threw') : c.w.core.currency())
    for (const k of cases) {
      it(k.name, async () => {
        const c = k.make()
        expect(await read(c)).toBe(c.throws ? 'threw' : null)
        const first = c.attempts()
        expect(first).toBeGreaterThan(0)
        c.w.tick(CURRENCY_RETRY_AFTER_MS - 1)
        expect(await read(c)).toBe(c.throws ? 'read' : null)
        expect(c.attempts()).toBe(first)
        c.w.tick(1)
        await read(c)
        expect(c.attempts()).toBeGreaterThan(first)
      })
    }

    it('a clock that moved back doesn\'t extend the pause: the store is asked again at once', async () => {
      const w = world()
      w.fake.faults['shopify.shop.currency'] = 'throttle'
      expect(await w.core.currency()).toBeNull()
      expect(w.fake.reads).toHaveLength(1)
      w.fake.faults['shopify.shop.currency'] = 'succeed'
      w.tick(-60_000)
      expect(await w.core.currency()).toBe('USD')
      expect(w.fake.reads).toHaveLength(2)
    })
  })

  it('replaced credentials are tried at once after a failed read, and a new token forgets it too', async () => {
    let refuse = true
    const replaced = world({ refuseGrant: () => refuse })
    expect(await replaced.core.currency()).toBeNull()
    refuse = false
    expect(await replaced.core.currency()).toBe('USD')

    const ring = parseKeyRing(ringJson(['k1'], 'k1'))
    let keys = false
    const granted = world({ keyring: async () => (keys ? ring : { ok: false }) })
    expect(await granted.core.currency()).toBeNull()
    keys = true
    expect(await granted.core.currency()).toBeNull()
    expect((await granted.run(req('shopify.inventory.restock', restock()))).ok).toBe(true)
    expect(await granted.core.currency()).toBe('USD')
    expect(granted.fake.reads.map(r => r.operation)).toEqual(['shopify.shop.currency'])
  })

  it('a read that fails while another caller saves a new token leaves no pause under that token', async () => {
    const ring = parseKeyRing(ringJson(['k1'], 'k1'))
    let answer!: (r: KeyRingResult) => void
    let asked!: () => void
    const reached = new Promise<void>(r => (asked = r))
    let first = true
    const w = world({
      keyring: () => {
        if (!first) return Promise.resolve(ring)
        first = false
        asked()
        return new Promise<KeyRingResult>(r => (answer = r))
      },
    })
    const read = w.core.currency()
    await reached
    expect((await w.run(req('shopify.inventory.restock', restock()))).ok).toBe(true)
    answer({ ok: false })
    expect(await read).toBeNull()
    expect(await w.core.currency()).toBe('USD')
    expect(w.fake.reads.map(r => r.operation)).toEqual(['shopify.shop.currency'])
  })

  it('a pause that can\'t be saved is logged and never hides the read\'s own error', async () => {
    const w = world({ keyring: async () => { throw new Error('keys unreadable') } })
    vi.spyOn(w.store, 'put').mockImplementation(() => { throw new Error('storage down') })
    await expect(w.core.currency()).rejects.toThrow('keys unreadable')
    expect(logs.some(l => l.includes('shop_currency_pause_unsaved'))).toBe(true)
  })

  it('a failed read is remembered for its own store only', async () => {
    let shop: string | null = SHOPIFY_WRITE_SHOP
    const w = world({ shop: () => shop })
    w.fake.faults['shopify.shop.currency'] = 'throttle'
    expect(await w.core.currency()).toBeNull()
    shop = 'other-store'
    w.fake.faults['shopify.shop.currency'] = 'succeed'
    expect(await w.core.currency()).toBe('USD')
    expect(w.fake.reads).toHaveLength(2)
  })
})

describe('money', () => {
  it('converts exactly between decimal strings and minor units, per currency', () => {
    expect(minorDigits('USD')).toBe(2)
    expect(minorDigits('JPY')).toBe(0)
    expect(minorDigits('KWD')).toBe(3)
    expect(toMinor('24.90', 'USD')).toBe(2490)
    expect(toMinor('24.9', 'USD')).toBe(2490)
    expect(toMinor('24.900', 'USD')).toBe(2490)
    expect(toMinor('24', 'USD')).toBe(2400)
    expect(toMinor('2490', 'JPY')).toBe(2490)
    expect(toMinor('2490.00', 'JPY')).toBe(2490)
    expect(toMinor('1.234', 'KWD')).toBe(1234)
    for (const bad of ['24.901', '-1.00', '1e3', ' 1.00', '01.00', '1.', '.5', '', 24.9, null, '2490.5']) {
      expect(toMinor(bad, bad === '2490.5' ? 'JPY' : 'USD'), String(bad)).toBeNull()
    }
    expect(fromMinor(2490, 'USD')).toBe('24.90')
    expect(fromMinor(5, 'USD')).toBe('0.05')
    expect(fromMinor(0, 'USD')).toBe('0.00')
    expect(fromMinor(2490, 'JPY')).toBe('2490')
    expect(fromMinor(1234, 'KWD')).toBe('1.234')
  })

  it('takes a currency\'s digits from ISO 4217, not the runtime\'s Intl data (which has HUF, IQD and MMK at 0)', () => {
    expect(['HUF', 'IQD', 'MMK', 'LBP', 'AFN', 'ALL', 'RSD', 'CLF'].map(minorDigits)).toEqual([2, 3, 2, 2, 2, 2, 2, 4])
    expect(toMinor('4990.50', 'HUF')).toBe(499050)
    expect(fromMinor(499050, 'HUF')).toBe('4990.50')
    expect(toMinor('12.345', 'IQD')).toBe(12345)
    // A three-letter code that isn't a currency has no digits: a refund in it is refused before any request.
    expect(() => minorDigits('ABC')).toThrow()
    expect(RefundCreateArgsSchema.safeParse(refund({ amount: { minor: 100, currency: 'ABC' } })).success).toBe(false)
  })

  test.prop([fc.integer({ min: 0, max: 1_000_000_000 }), fc.constantFrom('USD', 'JPY', 'KWD', 'EUR', 'CAD')])('round-trips every whole amount', (minor, currency) => {
    expect(toMinor(fromMinor(minor, currency), currency)).toBe(minor)
  })
})
