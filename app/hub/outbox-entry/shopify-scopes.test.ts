// The write app's grant when Shopify's permissions differ per store, through the shared write core against the fake write
// upstream. Ways it can go wrong, written first:
// - a store connected before a new permission existed loses the operations it had;
// - a permission Inhouse never asked for passes the grant;
// - a grant that lists `write_products` alone (Shopify leaves out the read it includes) loses the product names on cards;
// - the server can't read which permission is missing from the hub's real answer, or reads anything else as one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountStatus, HubResult, WriteResult } from '../index/contract'
import { hubError, ok } from '../index/errors'
import { parseKeyRing } from '../crypto/keyring'
import { MemStore, ringJson, START_MS } from '../signin/testing/kit'
import { ShopifyWriteCore } from '../packs/ecommerce-shopify/write/core'
import { holdsScope, SHOPIFY_WRITE_ACCOUNT, SHOPIFY_WRITE_OPTIONAL_READS, SHOPIFY_WRITE_OPTIONAL_SCOPES, SHOPIFY_WRITE_SCOPES } from '../packs/ecommerce-shopify/write/provider'
import { createShopifyWriteUpstream, SHOPIFY_WRITE_SHOP, SHOPIFY_WRITE_TEST_CLIENT_ID, SHOPIFY_WRITE_TEST_CLIENT_SECRET } from '../../test/upstreams/shopify/write/server'
import { missingScopeOf } from '../../shared/missing-scope'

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
  const fake = createShopifyWriteUpstream()
  fake.scope = [...scope]
  const ring = parseKeyRing(ringJson(['k1'], 'k1'))
  const at = { iso: new Date(START_MS).toISOString(), ms: START_MS }
  const status: AccountStatus = {
    accountId: SHOPIFY_WRITE_ACCOUNT, state: 'active', kid: 'k1', expiresAt: at, scopes: ['read_orders'], lastError: null, paused: false,
    kind: 'client_credentials', connectedBy: null, connectedAt: at, revokeFailedAt: null, needsReconnect: false,
  }
  const core = new ShopifyWriteCore({
    store: new MemStore(), now: () => START_MS, upstream: async () => fake.fetch, keyring: async () => ring,
    config: () => ({ shop: SHOPIFY_WRITE_SHOP, clientId: SHOPIFY_WRITE_TEST_CLIENT_ID, clientSecret: SHOPIFY_WRITE_TEST_CLIENT_SECRET }),
    accountStatus: async (): Promise<HubResult<AccountStatus>> => ok(status),
  })
  const run = (operation: string, args: unknown): Promise<WriteResult> =>
    core.run({ operation, accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, args, idempotencyKey: `${operation}:1` })
  return { fake, core, run }
}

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
