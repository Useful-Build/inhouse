// Stage 1 M3-S1 Node tests for the Shopify write set, part 1, through `runWriteAction` and the shared write
// core against the fake write upstream. Ways it can go wrong, written first:
// - an argument outside the strict shape reaches Shopify (a sixth order, a duplicate, a customer on a draft);
// - an operation's fault maps to the wrong answer: a refusal that says `unknown`, an unclear one that says `no`, a
//   throttle that isn't `rate_limited` with `sent: 'no'` or names no wait;
// - a multi-order call that went out in part says `ok` or `sent: 'no'`, or doesn't name which orders went out;
// - one hub call makes more than one upstream write request (or a retry);
// - a stale account generation, another store or a missing scope still sends;
// - a draft sends a field Shopify's input would act on beyond lines, note and tags.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountStatus, HubResult, WriteOperationKey, WriteRequest } from '../index/contract'
import { WriteResultSchema } from '../index/schemas'
import { ok } from '../index/errors'
import { START_MS } from '../signin/testing/kit'
import { SHOPIFY_WRITE_ACCOUNT, throttleWaitMs } from '../packs/ecommerce-shopify/write/provider'
import { SHOPIFY_WRITE_OPS } from '../packs/ecommerce-shopify/write/ops/index'
import { writeAccountStatus, writeConfig, writeCore } from '../packs/ecommerce-shopify/write/testing/kit'
import {
  createShopifyWriteUpstream,
  FAKE_THROTTLE,
  SHOPIFY_WRITE_SHOP,
} from '../../test/upstreams/shopify/write/server'
import { runWriteAction, type WriteGatewayDeps } from './gateway'

const CONNECTED_AT_MS = START_MS
const ORDER = (n: number) => `gid://shopify/Order/${n}`
const VARIANT = (n: number) => `gid://shopify/ProductVariant/${n}`
const PRODUCT = (n: number) => `gid://shopify/Product/${n}`

type ShopifyKey = Extract<WriteOperationKey, `shopify.${string}`>

/** A valid call of each operation, on orders and variants the fake knows. */
const ARGS: Record<ShopifyKey, unknown> = {
  'shopify.order.tag_add': { orderIds: [ORDER(9001)], tags: ['priority'] },
  'shopify.order.tag_remove': { orderIds: [ORDER(9003)], tags: ['vip'] },
  'shopify.draft_order.create': { lines: [{ variantId: VARIANT(7001), quantity: 2 }] },
  // Stage 1 M3-S2
  'shopify.inventory.restock': { inventoryItemId: 'gid://shopify/InventoryItem/8001', locationId: 'gid://shopify/Location/601', quantity: 20, reason: 'restock' },
  'shopify.inventory.reduce': { inventoryItemId: 'gid://shopify/InventoryItem/8001', locationId: 'gid://shopify/Location/601', quantity: 3, reason: 'damaged' },
  'shopify.refund.create': {
    orderId: ORDER(9001), lines: [{ lineItemId: 'gid://shopify/LineItem/90011', quantity: 2 }], shippingMinor: 0,
    amount: { minor: 2490, currency: 'USD' }, restock: false, notifyCustomer: false,
  },
  'shopify.product.stop_overselling': { variantId: VARIANT(7001) },
  'shopify.product.allow_overselling': { variantId: VARIANT(7002) },
  'shopify.product.pause_selling': { productId: PRODUCT(5001), status: 'ACTIVE' },
  'shopify.product.resume_selling': { productId: PRODUCT(5003), status: 'ACTIVE' },
  'shopify.order.hold': { orderId: ORDER(9001), reason: 'bad_batch' },
  'shopify.order.release_hold': { orderId: ORDER(9005) },
  'shopify.order.cancel': { orderId: ORDER(9002), reason: 'customer', restock: false },
  'shopify.discount.create': { code: 'WINTER20', percentOff: 20, endsAt: '2027-01-31T22:59:00Z', usageLimit: 500 },
  'shopify.discount.end': { code: 'WELCOME10' },
  'shopify.product.change_prices': { currency: 'USD', products: [{ productId: PRODUCT(5001), variants: [{ variantId: VARIANT(7001), price: { from: 4000, to: 3200 } }] }] },
  'shopify.product.edit_text': { productId: PRODUCT(5001), title: { from: 'Linen shirt', to: 'Relaxed linen shirt' } },
  'shopify.collection.add_products': { collectionId: 'gid://shopify/Collection/301', productIds: [PRODUCT(5003)] },
  'shopify.collection.remove_products': { collectionId: 'gid://shopify/Collection/301', productIds: [PRODUCT(5001)] },
  'shopify.return.approve': { orderId: ORDER(9002), returnName: '#9002-R1' },
  'shopify.return.decline': { orderId: ORDER(9002), returnName: '#9002-R1', reason: 'final_sale' },
  'shopify.return.process': { orderId: ORDER(9001), returnName: '#9001-R1', locationId: 'gid://shopify/Location/601', units: 3 },
  'shopify.fulfillment.create': { orderId: ORDER(9001) },
  // `replaces` keeps its shape apart from marking shipped, which takes an order and a tracking number too.
  'shopify.fulfillment.update_tracking': { orderId: ORDER(9003), tracking: { number: 'TRK-NEW-2' }, replaces: 'TRK-OLD-1' },
}
const KEYS = Object.keys(ARGS) as ShopifyKey[]
/**
 * A refund, a product setting, an order's hold and a discount code send their lookup query first, so each makes two GraphQL requests (one
 * write). A cancel also reads the order back after its write, which Shopify only queues: three.
 */
const REQUESTS: Partial<Record<ShopifyKey, number>> = {
  'shopify.refund.create': 2, 'shopify.product.stop_overselling': 2, 'shopify.product.allow_overselling': 2, 'shopify.product.pause_selling': 2, 'shopify.product.resume_selling': 2,
  'shopify.order.hold': 2, 'shopify.order.release_hold': 2, 'shopify.order.cancel': 3, 'shopify.discount.create': 2, 'shopify.discount.end': 2,
  'shopify.product.change_prices': 2, 'shopify.product.edit_text': 2,
  // A collection's change is read back once more after the send.
  'shopify.collection.add_products': 3, 'shopify.collection.remove_products': 3,
  'shopify.return.approve': 2, 'shopify.return.decline': 2, 'shopify.return.process': 2, 'shopify.fulfillment.create': 2, 'shopify.fulfillment.update_tracking': 2,
}

const req = (operation: ShopifyKey, args: unknown = ARGS[operation], overrides: Partial<WriteRequest> = {}): WriteRequest => ({
  actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA',
  attempt: 1,
  requestId: 'req-write-1',
  accountId: SHOPIFY_WRITE_ACCOUNT,
  expect: { connectedAtMs: CONNECTED_AT_MS, shop: SHOPIFY_WRITE_SHOP },
  operation,
  args,
  // The dispatcher sends one on every request; only stock and refunds use it.
  idempotencyKey: 'ac_AAAAAAAAAAAAAAAAAAAAAA:1',
  ...overrides,
})

let logs: string[] = []
beforeEach(() => {
  logs = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void logs.push(String(line)))
})
afterEach(() => vi.restoreAllMocks())

function world(opts: { status?: () => Promise<HubResult<AccountStatus>>; shop?: () => string; writeTimeoutMs?: number } = {}) {
  const fake = createShopifyWriteUpstream()
  const core = writeCore(fake, {
    config: () => writeConfig({ shop: opts.shop?.() ?? SHOPIFY_WRITE_SHOP }),
    accountStatus: opts.status,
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
  /** Write requests that reached the GraphQL endpoint (the token grant isn't one). */
  const graphql = () => fake.requests.filter(q => q.path.endsWith('/graphql.json'))
  /** Everything an operation can change in the fake store. */
  const snapshot = () => JSON.stringify({ orders: [...fake.orders.values()], drafts: fake.drafts, stock: [...fake.stock], refunds: fake.refunds, refundOrders: [...fake.refundOrders.values()], products: [...fake.selling.products], variants: [...fake.selling.variants], collections: [...fake.selling.collections], jobs: fake.selling.jobs, parts: fake.parts, returns: fake.returns, shipments: fake.shipments })
  return { fake, run, graphql, snapshot }
}

describe('the table', () => {
  it('has one hub entry per Shopify operation the contract names', () => {
    expect(Object.keys(SHOPIFY_WRITE_OPS).sort()).toEqual([...KEYS].sort())
  })
})

describe.each(KEYS)('%s', key => {
  it('succeeds once: one upstream request, a safe ref, no argument or token in the logs', async () => {
    const w = world()
    const r = await w.run(req(key))
    expect(r.ok).toBe(true)
    expect(w.fake.writes).toHaveLength(1)
    expect(w.fake.writes[0]!.operation).toBe(key)
    expect(w.graphql()).toHaveLength(REQUESTS[key] ?? 1)
    // The fake answered only because the document read exactly as the operation's.
    expect(w.fake.documentErrors).toEqual([])
    expect(logs.join('\n')).not.toMatch(/shpat_|priority|ProductVariant|InventoryItem|LineItem|shopify\/Product|9001|9003/)
  })

  it.each([
    ['refuse', 'upstream_rejected', 'no'],
    ['broken_body', 'upstream_unavailable', 'unknown'],
  ] as const)('the %s fault answers %s, sent: %s, and changes nothing', async (fault, code, sent) => {
    const w = world()
    w.fake.faults[key] = fault
    const before = w.snapshot()
    expect(await w.run(req(key))).toMatchObject({ ok: false, error: { code }, sent })
    expect(w.snapshot()).toBe(before)
    expect(w.fake.writes).toHaveLength(1)
  })

  it('the timeout fault answers upstream_unavailable, sent: unknown, at the deadline, with no retry', async () => {
    const w = world({ writeTimeoutMs: 30 })
    w.fake.faults[key] = 'timeout'
    expect(await w.run(req(key))).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(w.fake.writes).toHaveLength(1)
  })

  it('the throttle fault answers rate_limited, sent: no, with the wait the cost extension names; nothing ran', async () => {
    const w = world()
    w.fake.faults[key] = 'throttle'
    const before = w.snapshot()
    const r = await w.run(req(key))
    expect(r).toMatchObject({ ok: false, error: { code: 'rate_limited', retryAfterMs: 100 }, sent: 'no' })
    expect(w.snapshot()).toBe(before)
  })

  it('refuses a stale account generation, another store, a paused account and no expected store, before any request', async () => {
    const stale = world({ status: async () => ok(writeAccountStatus({ connectedAt: { iso: '', ms: CONNECTED_AT_MS + 1 } })) })
    expect(await stale.run(req(key))).toMatchObject({ ok: false, error: { code: 'connect_stale' }, sent: 'no' })
    const other = world({ shop: () => 'other-store' })
    expect(await other.run(req(key))).toMatchObject({ ok: false, error: { code: 'connect_stale' }, sent: 'no' })
    const paused = world({ status: async () => ok(writeAccountStatus({ paused: true })) })
    expect(await paused.run(req(key))).toMatchObject({ ok: false, error: { code: 'paused' }, sent: 'no' })
    const unnamed = world()
    expect(await unnamed.run(req(key, ARGS[key], { expect: { connectedAtMs: CONNECTED_AT_MS } }))).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    for (const w of [stale, other, paused, unnamed]) expect(w.fake.requests).toEqual([])
  })

  it("refuses when the write app's grant lacks a write scope (sent: no, no write)", async () => {
    const w = world()
    w.fake.scope = ['write_orders']
    expect(await w.run(req(key))).toMatchObject({ ok: false, error: { code: 'scope_mismatch' }, sent: 'no' })
    expect(w.fake.writes).toEqual([])
  })

  it('refuses an unknown key, a missing field and another operation\'s arguments before any request', async () => {
    const w = world()
    const others = KEYS.filter(k => k !== key && JSON.stringify(Object.keys(ARGS[k] as object)) !== JSON.stringify(Object.keys(ARGS[key] as object)))
    for (const args of [{ ...(ARGS[key] as object), extra: 1 }, {}, null, ...others.map(k => ARGS[k])]) {
      expect(await w.run(req(key, args)), JSON.stringify(args)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    }
    expect(w.fake.requests).toEqual([])
  })
})

describe('tags on several orders (one hub call, one document)', () => {
  it('adds to up to 5 orders in one upstream request, with each order a variable, never in the query text', async () => {
    const w = world()
    w.fake.orders.set(ORDER(9004), { id: ORDER(9004), name: '#9004', tags: [] })
    w.fake.orders.set(ORDER(9005), { id: ORDER(9005), name: '#9005', tags: [] })
    const ids = [9001, 9002, 9003, 9004, 9005].map(ORDER)
    const r = await w.run(req('shopify.order.tag_add', { orderIds: ids, tags: ['rush'] }))
    expect(r).toEqual({ ok: true, value: { ref: 'orders 9001, 9002, 9003, 9004, 9005: rush' } })
    expect(w.graphql()).toHaveLength(1)
    expect(w.fake.writes[0]!.variables).toEqual({ tags: ['rush'], id0: ids[0], id1: ids[1], id2: ids[2], id3: ids[3], id4: ids[4] })
    for (const id of ids) expect(w.fake.orders.get(id)!.tags).toContain('rush')
  })

  it('removes from several orders; a tag an order lacks is no error', async () => {
    const w = world()
    const r = await w.run(req('shopify.order.tag_remove', { orderIds: [ORDER(9001), ORDER(9003)], tags: ['vip', 'existing'] }))
    expect(r).toEqual({ ok: true, value: { ref: 'orders 9001, 9003: removed vip, existing' } })
    expect(w.fake.orders.get(ORDER(9001))!.tags).toEqual([])
    expect(w.fake.orders.get(ORDER(9003))!.tags).toEqual([])
  })

  it('a partial outcome is sent: unknown and names which orders went out and which were refused', async () => {
    const w = world()
    const r = await w.run(req('shopify.order.tag_add', { orderIds: [ORDER(9001), ORDER(424242), ORDER(9002)], tags: ['rush'] }))
    expect(r).toEqual({ ok: false, error: { code: 'upstream_rejected', message: 'upstream rejected the request: sent 9001,9002; refused 424242' }, sent: 'unknown' })
    expect(w.fake.orders.get(ORDER(9001))!.tags).toEqual(['existing', 'rush'])
    expect(w.fake.orders.get(ORDER(9002))!.tags).toEqual(['rush'])
    expect(w.graphql()).toHaveLength(1)
  })

  it('every order refused is sent: no and names them', async () => {
    const w = world()
    const r = await w.run(req('shopify.order.tag_remove', { orderIds: [ORDER(424242), ORDER(434343)], tags: ['vip'] }))
    expect(r).toEqual({ ok: false, error: { code: 'upstream_rejected', message: 'upstream rejected the request: refused 424242,434343' }, sent: 'no' })
  })

  it('an order whose answer is missing or odd is unclear: never ok and never sent: no', async () => {
    const args = { orderIds: [ORDER(9001), ORDER(9002)], tags: ['rush'] }
    const done = { node: { id: ORDER(9001) }, userErrors: [] }
    for (const [data, message] of [
      [{ o0: done }, 'sent 9001; unclear 9002'],
      [{ o0: done, o1: { node: { id: ORDER(9001) }, userErrors: [] } }, 'sent 9001; unclear 9002'],
      [{ o0: done, o1: { node: { id: ORDER(9002) }, userErrors: [{ message: 'x' }] } }, 'sent 9001; unclear 9002'],
      [{ o0: null, o1: { node: null, userErrors: [{ message: 'x' }] } }, 'refused 9002; unclear 9001'],
    ] as const) {
      const w = world()
      const inner = w.fake.fetch
      // The core reads the fake's `fetch` on every call: this answer replaces the fake's own after it ran.
      w.fake.fetch = async (q: Request) => new URL(q.url).pathname.endsWith('/graphql.json')
        ? (await inner(q), new Response(JSON.stringify({ data }), { status: 200, headers: { 'X-Shopify-API-Version': '2026-10' } }))
        : inner(q)
      expect(await w.run(req('shopify.order.tag_add', args)), JSON.stringify(data))
        .toEqual({ ok: false, error: { code: 'upstream_unavailable', message: `upstream unavailable: ${message}` }, sent: 'unknown' })
    }
  })

  it('a throttled multi-order call waits for the whole document\'s cost; nothing ran', async () => {
    const w = world()
    w.fake.faults['shopify.order.tag_add'] = 'throttle'
    const r = await w.run(req('shopify.order.tag_add', { orderIds: [ORDER(9001), ORDER(9002), ORDER(9003)], tags: ['rush'] }))
    expect(r).toEqual({ ok: false, error: { code: 'rate_limited', message: 'rate limited by the upstream', retryAfterMs: 300 }, sent: 'no' })
    expect([...w.fake.orders.values()].every(o => !o.tags.includes('rush'))).toBe(true)
  })
})

describe('shopify.draft_order.create', () => {
  it('sends exactly lines, note and tags, and nothing else', async () => {
    const w = world()
    const args = { lines: [{ variantId: VARIANT(7001), quantity: 2 }, { variantId: VARIANT(7003), quantity: 1 }], note: 'For the\nshowroom', tags: ['sample'] }
    const r = await w.run(req('shopify.draft_order.create', args))
    expect(r).toEqual({ ok: true, value: { ref: 'draft order #D1: 3 items' } })
    expect(w.fake.writes[0]!.variables).toEqual({ input: { lineItems: args.lines, note: 'For the\nshowroom', tags: ['sample'] } })
    expect(w.fake.drafts).toEqual([{ id: 'gid://shopify/DraftOrder/1001', ...args }])
  })

  it('a draft that comes back without a name is unclear: never ok and never sent: no', async () => {
    const w = world()
    const inner = w.fake.fetch
    w.fake.fetch = async (q: Request) => new URL(q.url).pathname.endsWith('/graphql.json')
      ? (await inner(q), new Response(JSON.stringify({ data: { draftOrderCreate: { draftOrder: { id: 'gid://shopify/DraftOrder/1001' }, userErrors: [] } } }), { status: 200, headers: { 'X-Shopify-API-Version': '2026-10' } }))
      : inner(q)
    expect(await w.run(req('shopify.draft_order.create', { lines: [{ variantId: VARIANT(7001), quantity: 1 }] })))
      .toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
  })

  it.each([
    ['a newline', '#D1\nrefunded', false],
    ['65 characters', 'D'.repeat(65), false],
    ['a bidi mark', '#D1\u202e', false],
    ['a line separator', '#D1\u2028', false],
    ['64 characters', 'D'.repeat(64), true],
  ])('a draft name with %s is taken only as one short plain line', async (_, name, plain) => {
    const w = world()
    const inner = w.fake.fetch
    w.fake.fetch = async (q: Request) => new URL(q.url).pathname.endsWith('/graphql.json')
      ? (await inner(q), new Response(JSON.stringify({ data: { draftOrderCreate: { draftOrder: { id: 'gid://shopify/DraftOrder/1001', name }, userErrors: [] } } }), { status: 200, headers: { 'X-Shopify-API-Version': '2026-10' } }))
      : inner(q)
    expect(await w.run(req('shopify.draft_order.create'))).toMatchObject(plain ? { ok: true, value: { ref: `draft order ${name}: 2 items` } } : { ok: false, sent: 'unknown' })
  })

  it('an unknown variant is refused by Shopify: sent: no, no draft', async () => {
    const w = world()
    expect(await w.run(req('shopify.draft_order.create', { lines: [{ variantId: VARIANT(8888), quantity: 1 }] }))).toMatchObject({ ok: false, error: { code: 'upstream_rejected' }, sent: 'no' })
    expect(w.fake.drafts).toEqual([])
  })

  it('refuses anything past lines, note and tags, and every bound, before any request', async () => {
    const w = world()
    const line = { variantId: VARIANT(7001), quantity: 1 }
    for (const args of [
      { lines: [] },
      { lines: Array.from({ length: 21 }, (_, i) => ({ variantId: VARIANT(i + 1), quantity: 1 })) },
      { lines: [line, line] },
      { lines: [{ ...line, quantity: 0 }] },
      { lines: [{ ...line, quantity: 101 }] },
      { lines: [{ ...line, quantity: 1.5 }] },
      { lines: [{ ...line, price: '0.00' }] },
      { lines: [{ variantId: 'gid://shopify/Product/7001', quantity: 1 }] },
      { lines: [line], note: '' },
      { lines: [line], note: 'x'.repeat(501) },
      { lines: [line], note: 'bidi ‮ note' },
      { lines: [line], note: 'tab\there' },
      { lines: [line], tags: [] },
      { lines: [line], tags: ['a,b'] },
      { lines: [line], customerId: 'gid://shopify/Customer/1' },
      { lines: [line], email: 'someone@example.com' },
      { lines: [line], reserveInventoryUntil: '2030-01-01T00:00:00Z' },
      { lines: [line], appliedDiscount: { value: 100 } },
    ]) {
      expect(await w.run(req('shopify.draft_order.create', args)), JSON.stringify(args)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    }
    expect(w.fake.requests).toEqual([])
  })
})

describe('throttleWaitMs', () => {
  it('reads the bucket shortfall at the restore rate, bounded to a day; anything odd names no wait', () => {
    const ext = (requestedQueryCost: unknown, currentlyAvailable: unknown, restoreRate: unknown) => ({ cost: { requestedQueryCost, throttleStatus: { currentlyAvailable, restoreRate, maximumAvailable: 2000 } } })
    expect(throttleWaitMs(ext(50, FAKE_THROTTLE.currentlyAvailable, FAKE_THROTTLE.restoreRate))).toBe(500)
    expect(throttleWaitMs(ext(10, 50, 100))).toBe(0)
    expect(throttleWaitMs(ext(1e12, 0, 0.001))).toBe(86_400_000)
    for (const bad of [undefined, null, {}, { cost: null }, ext('10', 0, 100), ext(10, 0, 0), ext(10, 0, -1), ext(Number.NaN, 0, 100), ext(-1, 0, 100)]) {
      expect(throttleWaitMs(bad), JSON.stringify(bad)).toBeUndefined()
    }
  })
})
