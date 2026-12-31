// The write app's grant when Shopify's permissions differ per store, through the shared write core against the fake write
// upstream. Ways it can go wrong, written first:
// - a store connected before a new permission existed loses the operations it had;
// - a permission Inhouse never asked for passes the grant, or one a store may add ends the connection;
// - an order too old for the grant reads as one that doesn't exist, or the permission added since isn't seen until the token runs out;
// - a grant that lists `write_products` alone (Shopify leaves out the read it includes) loses the product names on cards;
// - a permission added in Shopify is not seen for a day, or a store that lacks one is asked on every list;
// - the account list waits for Shopify, or a store that can run everything, is paused or is disconnected is asked again;
// - a permission taken back in Shopify stays listed until the token runs out;
// - Today's cards name another permission than the one the write needs;
// - the server can't read which permission is missing from the hub's real answer, or reads anything else as one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountStatus, WriteResult } from '../index/contract'
import { hubError, ok } from '../index/errors'
import { MemStore, START_MS } from '../signin/testing/kit'
import { SCOPES_ASK_AGAIN_MS, type WriteTokenRecord } from '../packs/ecommerce-shopify/write/core'
import { holdsScope, SHOPIFY_WRITE_ACCOUNT, SHOPIFY_WRITE_OPTIONAL_READS, SHOPIFY_WRITE_OPTIONAL_SCOPES, SHOPIFY_WRITE_SCOPES } from '../packs/ecommerce-shopify/write/provider'
import { writeAccountStatus, writeConfig, writeCore } from '../packs/ecommerce-shopify/write/testing/kit'
import { createShopifyWriteUpstream, SHOPIFY_WRITE_SHOP } from '../../test/upstreams/shopify/write/server'
import { missingScopeOf } from '../../shared/missing-scope'
import { settingRefusalOf } from '../../shared/setting-refusal'
import { HOLD_ORDERS, KIND_ACTIONS } from '../../shared/contract/today-actions'
import { SHOPIFY_WRITE_OPS } from '../packs/ecommerce-shopify/write/ops/index'

const ORDER = 'gid://shopify/Order/9001'
const VARIANT = 'gid://shopify/ProductVariant/7001'
const STOCK = { inventoryItemId: 'gid://shopify/InventoryItem/8001', locationId: 'gid://shopify/Location/601', quantity: 1 }
const EXPECT = { connectedAtMs: START_MS, shop: SHOPIFY_WRITE_SHOP }

/** The six operations every connected store has, one valid call each. */
const REQUIRED_OPS: [string, unknown][] = [
  ['shopify.order.tag_add', { orderIds: [ORDER], tags: ['priority'] }],
  ['shopify.order.tag_remove', { orderIds: [ORDER], tags: ['priority'] }],
  ['shopify.draft_order.create', { lines: [{ variantId: VARIANT, quantity: 1 }] }],
  ['shopify.inventory.restock', { ...STOCK, reason: 'restock' }],
  ['shopify.inventory.reduce', { ...STOCK, reason: 'damaged' }],
  ['shopify.refund.create', {
    orderId: ORDER, lines: [{ lineItemId: 'gid://shopify/LineItem/90011', quantity: 2 }], shippingMinor: 0,
    amount: { minor: 2490, currency: 'USD' }, restock: false, notifyCustomer: false,
  }],
]

beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

function world(scope: readonly string[]) {
  const store = new MemStore()
  let shop = SHOPIFY_WRITE_SHOP
  const fake = createShopifyWriteUpstream()
  fake.scope = [...scope]
  const status = writeAccountStatus()
  let now = START_MS
  let gate = Promise.resolve()
  const core = writeCore(fake, {
    store,
    config: () => writeConfig({ shop }),
    now: () => now,
    upstream: async () => async (req: Request) => { await gate; return fake.fetch(req) },
    accountStatus: async () => ok(status),
  })
  const run = (operation: string, args: unknown): Promise<WriteResult> =>
    core.run({ operation, accountId: SHOPIFY_WRITE_ACCOUNT, expect: { ...EXPECT, shop }, args, idempotencyKey: `${operation}:1` })
  /** Holds every request to Shopify until the returned function is called. */
  const hold = (): (() => void) => { let open = () => {}; gate = new Promise<void>(done => { open = done }); return open }
  return { fake, core, store, run, status, hold, connect: (handle: string) => { shop = handle }, tick: (ms: number) => { now += ms } }
}

/** Lets a renewal that was going to be asked for go out and finish. */
const settle = () => new Promise(done => setTimeout(done, 20))

const missingIn = (r: WriteResult): string | null => {
  if (r.ok) throw new Error('expected a refusal')
  return missingScopeOf(r.error.code, r.error.message)
}

describe('the write app\'s grant', () => {
  it.each([
    ['only the required permissions (a store connected before)', SHOPIFY_WRITE_SCOPES],
    ['every optional permission too', [...SHOPIFY_WRITE_SCOPES, ...SHOPIFY_WRITE_OPTIONAL_SCOPES]],
    ['the optional permissions\' reads only', [...SHOPIFY_WRITE_SCOPES, ...SHOPIFY_WRITE_OPTIONAL_READS]],
  ])('a store with %s runs all six operations on one token', async (_, scope) => {
    const w = world(scope)
    for (const [operation, args] of REQUIRED_OPS) expect(await w.run(operation, args), operation).toMatchObject({ ok: true })
    expect(w.fake.writes).toHaveLength(REQUIRED_OPS.length)
    expect(w.fake.issuedTokens).toHaveLength(1)
  })

  it.each([...SHOPIFY_WRITE_OPTIONAL_SCOPES, ...SHOPIFY_WRITE_OPTIONAL_READS])('a connected store given %s keeps writing after its next grant', async scope => {
    const w = world(SHOPIFY_WRITE_SCOPES)
    await w.run(...REQUIRED_OPS[0]!)
    w.fake.scope = [...SHOPIFY_WRITE_SCOPES, scope]
    w.tick(25 * 3600_000)
    expect(await w.run(...REQUIRED_OPS[1]!)).toMatchObject({ ok: true })
    expect(w.fake.issuedTokens).toHaveLength(2)
    expect(w.core.grantedScopes()).toContain(scope)
  })

  it('takes the order, return, discount and shipping permissions a store may add', () => {
    expect([...SHOPIFY_WRITE_OPTIONAL_SCOPES, ...SHOPIFY_WRITE_OPTIONAL_READS]).toEqual(expect.arrayContaining([
      'read_all_orders', 'read_returns', 'write_returns', 'read_discounts', 'write_discounts', 'write_merchant_managed_fulfillment_orders',
    ]))
  })

  it('a permission Inhouse never asked for still fails the grant', async () => {
    const w = world([...SHOPIFY_WRITE_SCOPES, 'write_customers'])
    const r = await w.run(...REQUIRED_OPS[0]!)
    expect(r).toMatchObject({ ok: false, error: { code: 'scope_mismatch' }, sent: 'no' })
    expect(missingIn(r)).toBeNull()
    expect(w.fake.writes).toEqual([])
  })

  it('product names are read with write_products alone', async () => {
    const w = world([...SHOPIFY_WRITE_SCOPES, 'write_products'])
    expect(await w.core.cardFacts({ accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, orderIds: [], variantIds: [VARIANT] }))
      .toMatchObject({ ok: true, value: { variants: [{ id: VARIANT, found: true, product: 'Linen shirt' }] } })
    expect(holdsScope(['read_products'], 'write_products')).toBe(false)
  })
})

describe('the permissions the store gave, for its account row', () => {
  it('are unknown before a grant, then the newest grant\'s; a lacking one is asked for again, at most once per wait', async () => {
    const w = world(SHOPIFY_WRITE_SCOPES)
    expect(w.core.grantedScopes()).toBeNull()
    await w.run(...REQUIRED_OPS[0]!)
    expect(w.core.grantedScopes()?.sort()).toEqual([...SHOPIFY_WRITE_SCOPES].sort())
    w.fake.scope = [...SHOPIFY_WRITE_SCOPES, 'write_products']
    w.tick(SCOPES_ASK_AGAIN_MS - 1)
    expect(w.core.grantedScopes()).not.toContain('write_products')
    expect(w.fake.issuedTokens).toHaveLength(1)
    w.tick(1)
    const answer = w.hold()
    // Shopify hasn't answered: the list has what is known.
    expect(w.core.grantedScopes()).not.toContain('write_products')
    answer()
    await vi.waitFor(() => expect(w.core.grantedScopes()).toContain('write_products'))
    expect(w.fake.issuedTokens).toHaveLength(2)
  })

  it('another store\'s are never shown for the store connected now, nor its token sent there', async () => {
    const w = world([...SHOPIFY_WRITE_SCOPES, 'write_products'])
    await w.run(...REQUIRED_OPS[0]!)
    w.connect('other-store')
    w.fake.scope = [...SHOPIFY_WRITE_SCOPES]
    expect(w.core.grantedScopes()).toBeNull()
    await vi.waitFor(() => expect(w.core.grantedScopes()?.sort()).toEqual([...SHOPIFY_WRITE_SCOPES].sort()))
    w.connect('third-store')
    expect(await w.run(...REQUIRED_OPS[0]!)).toMatchObject({ ok: true })
    expect(w.fake.issuedTokens).toHaveLength(3)
  })

  it('a grant saved without its store still lists its permissions and sends writes on its token', async () => {
    const w = world(SHOPIFY_WRITE_SCOPES)
    await w.run(...REQUIRED_OPS[0]!)
    const { shop: _, ...old } = w.store.get<WriteTokenRecord>('write_record')!
    w.store.put('write_record', old)
    expect(w.core.grantedScopes()?.sort()).toEqual([...SHOPIFY_WRITE_SCOPES].sort())
    expect(await w.run(...REQUIRED_OPS[1]!)).toMatchObject({ ok: true })
    expect(w.fake.issuedTokens).toHaveLength(1)
  })

  it('a grant that fails keeps the last one\'s and isn\'t tried again at once; a store that gave them all is never asked', async () => {
    const w = world(SHOPIFY_WRITE_SCOPES)
    await w.run(...REQUIRED_OPS[0]!)
    w.fake.scope = ['write_orders']
    w.tick(SCOPES_ASK_AGAIN_MS)
    const asked = w.fake.requests.length
    expect(w.core.grantedScopes()).toContain('write_inventory')
    await vi.waitFor(() => expect(w.fake.requests).toHaveLength(asked + 1))
    await settle()
    expect(w.core.grantedScopes()).toContain('write_inventory')
    await settle()
    expect(w.fake.requests).toHaveLength(asked + 1)
    const full = world([...SHOPIFY_WRITE_SCOPES, ...SHOPIFY_WRITE_OPTIONAL_SCOPES])
    await full.run(...REQUIRED_OPS[0]!)
    full.tick(SCOPES_ASK_AGAIN_MS * 3)
    full.core.grantedScopes()
    await settle()
    expect(full.fake.issuedTokens).toHaveLength(1)
  })

  it('a store that can run every operation isn\'t asked again, one that lacks any is, and a paused or disconnected store never', async () => {
    const [products, merchant, thirdParty, returns, discounts] = SHOPIFY_WRITE_OPTIONAL_SCOPES
    const asks = async (scope: readonly string[], state: Partial<AccountStatus> = {}) => {
      const w = world(scope)
      await w.run(...REQUIRED_OPS[0]!)
      Object.assign(w.status, state)
      w.tick(SCOPES_ASK_AGAIN_MS)
      w.core.grantedScopes()
      await settle()
      return w.fake.issuedTokens.length > 1
    }
    expect(await asks([...SHOPIFY_WRITE_SCOPES, products, discounts, merchant, returns])).toBe(false)
    // A hold takes either fulfillment permission; marking shipped takes only the brand's own, and a return its own.
    expect(await asks([...SHOPIFY_WRITE_SCOPES, products, discounts, thirdParty, returns])).toBe(true)
    expect(await asks([...SHOPIFY_WRITE_SCOPES, products, discounts, merchant])).toBe(true)
    expect(await asks([...SHOPIFY_WRITE_SCOPES, products, merchant, returns])).toBe(true)
    expect(await asks([...SHOPIFY_WRITE_SCOPES, products, discounts])).toBe(true)
    expect(await asks(SHOPIFY_WRITE_SCOPES)).toBe(true)
    expect(await asks(SHOPIFY_WRITE_SCOPES, { paused: true })).toBe(false)
    expect(await asks(SHOPIFY_WRITE_SCOPES, { state: 'disconnected' })).toBe(false)
  })

  it('one Shopify takes back is listed until a write is refused for it, then never again', async () => {
    const w = world([...SHOPIFY_WRITE_SCOPES, ...SHOPIFY_WRITE_OPTIONAL_SCOPES])
    const stop = () => w.run('shopify.product.stop_overselling', { variantId: VARIANT })
    await w.run(...REQUIRED_OPS[0]!)
    w.fake.scope = [...SHOPIFY_WRITE_SCOPES]
    w.tick(SCOPES_ASK_AGAIN_MS)
    expect(await stop()).toMatchObject({ ok: false, error: { code: 'upstream_rejected' }, sent: 'no' })
    w.core.grantedScopes()
    await vi.waitFor(() => expect(w.core.grantedScopes()).not.toContain('write_products'))
    expect(missingIn(await stop())).toBe('write_products')
  })

  it('Today\'s cards name the permission each write needs', () => {
    for (const { need } of Object.values(KIND_ACTIONS)) if (need.by === 'operation') expect(SHOPIFY_WRITE_OPS[need.operation as keyof typeof SHOPIFY_WRITE_OPS].scopes, need.operation).toEqual([need.scope])
    expect(SHOPIFY_WRITE_OPS[HOLD_ORDERS.operation].scopes).toEqual(HOLD_ORDERS.scopes)
  })
})

describe('an order the store doesn\'t show', () => {
  const GONE = 'gid://shopify/Order/9999'
  const HOLDS = 'write_merchant_managed_fulfillment_orders'
  const refund = { ...(REQUIRED_OPS[5]![1] as Record<string, unknown>), orderId: GONE }
  const CALLS: [string, unknown, string][] = [
    ['shopify.order.tag_add', { orderIds: [GONE], tags: ['priority'] }, 'refused 9999'],
    ['shopify.order.tag_remove', { orderIds: [GONE], tags: ['priority'] }, 'refused 9999'],
    ['shopify.refund.create', refund, 'order'],
    ['shopify.order.hold', { orderId: GONE, reason: 'oversold' }, 'not_found'],
    ['shopify.order.release_hold', { orderId: GONE }, 'not_found'],
    ['shopify.order.cancel', { orderId: GONE, reason: 'customer', restock: false }, 'not_found'],
  ]
  const why = (r: WriteResult) => {
    expect(r).toMatchObject({ ok: false, error: { code: 'upstream_rejected' }, sent: 'no' })
    return r.ok ? null : settingRefusalOf(r.error.code, r.error.message)
  }

  it.each(CALLS)('%s says it may be too old for the write app, and only while the app can\'t reach old orders', async (operation, args, detail) => {
    const limited = world([...SHOPIFY_WRITE_SCOPES, HOLDS])
    expect(why(await limited.run(operation, args))).toBe('order_out_of_reach')
    const whole = world([...SHOPIFY_WRITE_SCOPES, HOLDS, 'read_all_orders'])
    const r = await whole.run(operation, args)
    expect(why(r)).toBeNull()
    expect(r).toMatchObject({ error: { message: hubError('upstream_rejected', detail).message } })
  })

  it('a tag Shopify refuses for anything but the order never reads as an order out of reach', async () => {
    const w = world(SHOPIFY_WRITE_SCOPES)
    w.fake.faults['shopify.order.tag_add'] = 'refuse'
    expect(why(await w.run(...REQUIRED_OPS[0]!))).toBeNull()
  })

  it('a card says the same of it, and never of an order the store shows', async () => {
    const ask = { accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, orderIds: [ORDER, GONE], variantIds: [] }
    expect(await world(SHOPIFY_WRITE_SCOPES).core.cardFacts(ask)).toMatchObject({ ok: true, value: { orders: [{ id: ORDER, found: true }, { id: GONE, found: false, outOfReach: true }] } })
    const whole = await world([...SHOPIFY_WRITE_SCOPES, 'read_all_orders']).core.cardFacts(ask)
    expect(whole.ok && whole.value.orders?.[1]).toEqual({ id: GONE, found: false })
  })

  it.each(['a write', 'a card'])('after %s missed one, a permission added since counts on the next call, and the store isn\'t asked again for each miss', async from => {
    const w = world(SHOPIFY_WRITE_SCOPES)
    const miss = async () => {
      if (from === 'a write') return why(await w.run(...(CALLS[0]!.slice(0, 2) as [string, unknown])))
      const r = await w.core.cardFacts({ accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, orderIds: [GONE], variantIds: [] })
      const o = r.ok ? r.value.orders?.[0] : undefined
      return o?.found === false && o.outOfReach ? 'order_out_of_reach' : null
    }
    expect(await miss()).toBe('order_out_of_reach')
    expect(await miss()).toBe('order_out_of_reach')
    expect(w.fake.issuedTokens).toHaveLength(1)
    w.fake.scope = [...SHOPIFY_WRITE_SCOPES, 'read_all_orders']
    w.tick(SCOPES_ASK_AGAIN_MS)
    expect(await miss()).toBe('order_out_of_reach')
    expect(await miss()).toBeNull()
    expect(w.fake.issuedTokens).toHaveLength(2)
  })
})

describe('a currency read that gives up', () => {
  it('is remembered when the tokens it failed on were its own new grants', async () => {
    const w = world(SHOPIFY_WRITE_SCOPES)
    // Every granted token is past its expiry at once, so the read grants, looks again, grants and gives up.
    const put = w.store.put.bind(w.store)
    w.store.put = (key: string, value: unknown) => put(key, key === 'write_record' ? { ...(value as WriteTokenRecord), expiresAtMs: 0 } : value)
    expect(await w.core.currency()).toBeNull()
    const asked = w.fake.requests.length
    expect(asked).toBe(2)
    expect(await w.core.currency()).toBeNull()
    expect(w.fake.requests).toHaveLength(asked)
  })
})

describe('the server reads the missing permission from the hub\'s answer', () => {
  it('names it from a real refusal', async () => {
    const w = world(['write_orders', 'write_draft_orders'])
    expect(missingIn(await w.run(...REQUIRED_OPS[3]!))).toBe('write_inventory')
  })

  it('reads nothing else', () => {
    const real = hubError('scope_mismatch', 'missing write_products').message
    expect(missingScopeOf('scope_mismatch', real)).toBe('write_products')
    for (const [code, message] of [
      ['upstream_rejected', real], ['scope_mismatch', undefined], ['scope_mismatch', hubError('scope_mismatch').message], ['scope_mismatch', `${real} <b>x</b>`],
      ['scope_mismatch', hubError('scope_mismatch', 'extra write_themes').message], ['scope_mismatch', hubError('scope_mismatch', 'missing write_orders,write_inventory').message],
    ] as const) expect(missingScopeOf(code, message), message).toBeNull()
  })
})
