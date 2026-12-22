// Stop and allow overselling, pause and resume selling, through the shared write core against the fake write upstream.
// Ways it can go wrong, written first:
// - a value someone changed after the person was asked is overwritten, or one already set that way is reported as changed;
// - stopping one variant changes another, or a pause's undo publishes an unlisted product as active;
// - a store without the products permission loses more than these four, or isn't told which permission is missing;
// - an answer that doesn't show the new value reads as done;
// - the card can't name a product asked for as a whole.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountStatus, WriteResult } from '../index/contract'
import { ok } from '../index/errors'
import { CardFactsRequestSchema, CardFactsSchema } from '../index/schemas'
import { parseKeyRing } from '../crypto/keyring'
import { MemStore, ringJson, START_MS } from '../signin/testing/kit'
import { readVariants } from '../packs/ecommerce-shopify/write/card-facts'
import { ShopifyWriteCore } from '../packs/ecommerce-shopify/write/core'
import { SHOPIFY_WRITE_ACCOUNT, SHOPIFY_WRITE_SCOPES } from '../packs/ecommerce-shopify/write/provider'
import { createShopifyWriteUpstream, SHOPIFY_WRITE_SHOP, SHOPIFY_WRITE_TEST_CLIENT_ID, SHOPIFY_WRITE_TEST_CLIENT_SECRET } from '../../test/upstreams/shopify/write/server'
import { settingRefusalOf } from '../../shared/setting-refusal'
import { missingScopeOf } from '../../shared/missing-scope'

const VARIANT = (n: number) => `gid://shopify/ProductVariant/${n}`
const PRODUCT = (n: number) => `gid://shopify/Product/${n}`
const EXPECT = { connectedAtMs: START_MS, shop: SHOPIFY_WRITE_SHOP }

beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

function world() {
  const fake = createShopifyWriteUpstream()
  const ring = parseKeyRing(ringJson(['k1'], 'k1'))
  const at = { iso: new Date(START_MS).toISOString(), ms: START_MS }
  const status: AccountStatus = {
    accountId: SHOPIFY_WRITE_ACCOUNT, state: 'active', kid: 'k1', expiresAt: at, scopes: ['read_orders'], lastError: null, paused: false,
    kind: 'client_credentials', connectedBy: null, connectedAt: at, revokeFailedAt: null, needsReconnect: false,
  }
  const core = new ShopifyWriteCore({
    store: new MemStore(), now: () => START_MS, upstream: async () => fake.fetch, keyring: async () => ring,
    config: () => ({ shop: SHOPIFY_WRITE_SHOP, clientId: SHOPIFY_WRITE_TEST_CLIENT_ID, clientSecret: SHOPIFY_WRITE_TEST_CLIENT_SECRET }),
    accountStatus: async () => ok(status),
  })
  const run = (op: string, args: unknown) => core.run({ operation: `shopify.product.${op}`, accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, args })
  const policies = () => [7001, 7002, 7003].map(n => fake.selling.variants.get(VARIANT(n))!.policy)
  const statusOf = (n: number) => fake.selling.products.get(PRODUCT(n))!.status
  return { fake, core, run, policies, statusOf }
}
const errorOf = (r: WriteResult) => {
  if (r.ok) throw new Error('expected a refusal')
  return r.error
}

describe('overselling', () => {
  it('stops one variant and its undo allows it again; the product\'s other variant is untouched', async () => {
    const w = world()
    expect(await w.run('stop_overselling', { variantId: VARIANT(7001) })).toEqual({ ok: true, value: { ref: 'overselling stopped (variant 7001)' } })
    expect(w.policies()).toEqual(['DENY', 'DENY', 'CONTINUE'])
    expect(await w.run('allow_overselling', { variantId: VARIANT(7001) })).toEqual({ ok: true, value: { ref: 'overselling allowed (variant 7001)' } })
    expect(w.policies()).toEqual(['CONTINUE', 'DENY', 'CONTINUE'])
  })
})

describe('selling', () => {
  it.each([[5001, 'ACTIVE', 'active'], [5002, 'UNLISTED', 'unlisted']] as const)('product %i (%s) is paused, and its undo restores the status it had', async (n, status, word) => {
    const w = world()
    expect(await w.run('pause_selling', { productId: PRODUCT(n), status })).toEqual({ ok: true, value: { ref: `selling paused, was ${word} (product ${n})` } })
    expect(w.statusOf(n)).toBe('DRAFT')
    expect(await w.run('resume_selling', { productId: PRODUCT(n), status })).toEqual({ ok: true, value: { ref: `selling again, ${word} (product ${n})` } })
    expect(w.statusOf(n)).toBe(status)
  })
})

describe('what stops it', () => {
  it.each([
    ['stop_overselling', { variantId: VARIANT(7002) }, 'already'],
    ['allow_overselling', { variantId: VARIANT(7001) }, 'already'],
    ['pause_selling', { productId: PRODUCT(5003), status: 'ACTIVE' }, 'already'],
    ['resume_selling', { productId: PRODUCT(5001), status: 'ACTIVE' }, 'already'],
    ['pause_selling', { productId: PRODUCT(5001), status: 'UNLISTED' }, 'changed'],
    ['resume_selling', { productId: PRODUCT(5001), status: 'UNLISTED' }, 'changed'],
  ] as const)('%s of %o: refused as %s, nothing sent', async (op, args, why) => {
    const w = world()
    const r = await w.run(op, args)
    expect(r).toMatchObject({ ok: false, sent: 'no' })
    expect(settingRefusalOf(errorOf(r).code, errorOf(r).message)).toBe(why)
    expect(w.fake.writes).toEqual([])
  })

  it('a deleted variant or product is refused, and not as a change', async () => {
    const w = world()
    for (const [op, args] of [['stop_overselling', { variantId: VARIANT(7999) }], ['pause_selling', { productId: PRODUCT(5999), status: 'ACTIVE' }]] as const) {
      const r = await w.run(op, args)
      expect(r).toMatchObject({ ok: false, error: { code: 'upstream_rejected' }, sent: 'no' })
      expect(settingRefusalOf(errorOf(r).code, errorOf(r).message)).toBeNull()
    }
    expect(w.fake.writes).toEqual([])
  })

  it('a store without the products permission: refused by its name, and tags still work', async () => {
    const w = world()
    w.fake.scope = [...SHOPIFY_WRITE_SCOPES]
    const r = await w.run('pause_selling', { productId: PRODUCT(5001), status: 'ACTIVE' })
    expect(r).toMatchObject({ ok: false, sent: 'no' })
    expect(missingScopeOf(errorOf(r).code, errorOf(r).message)).toBe('write_products')
    expect(w.fake.requests.filter(q => q.operation)).toEqual([])
    expect(await w.core.run({ operation: 'shopify.order.tag_add', accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, args: { orderIds: ['gid://shopify/Order/9001'], tags: ['a'] } })).toMatchObject({ ok: true })
    // An Admin adds the permission: the next try goes out, with no wait for the old token to end.
    w.fake.scope = [...SHOPIFY_WRITE_SCOPES, 'write_products']
    expect(await w.run('pause_selling', { productId: PRODUCT(5001), status: 'ACTIVE' })).toMatchObject({ ok: true })
  })

  it.each([
    [[], [{ field: null, message: 'no' }], 'no'],
    [null, [{ field: null, message: 'no' }], 'no'],
    [[{ id: VARIANT(7001), inventoryPolicy: 'CONTINUE' }], [{ field: null, message: 'no' }], 'unknown'],
    [[], [], 'unknown'],
  ])('overselling answered with variants %o and user errors %o: sent %s', async (productVariants, userErrors, sent) => {
    const w = world()
    const inner = w.fake.fetch
    w.fake.fetch = async q => {
      const isWrite = (await q.clone().text()).includes('productVariantsBulkUpdate(')
      const r = await inner(q)
      return isWrite ? Response.json({ data: { productVariantsBulkUpdate: { productVariants, userErrors } } }, { headers: { 'X-Shopify-API-Version': '2026-10' } }) : r
    }
    expect(await w.run('stop_overselling', { variantId: VARIANT(7001) })).toMatchObject({ ok: false, sent })
  })

  it('an answer that still shows the old value is unclear, never done and never sent: no', async () => {
    const w = world()
    const inner = w.fake.fetch
    w.fake.fetch = async q => {
      const text = await (await inner(q)).text()
      return new Response(text.replace('"status":"DRAFT"', '"status":"ACTIVE"'), { status: 200, headers: { 'X-Shopify-API-Version': '2026-10' } })
    }
    expect(await w.run('pause_selling', { productId: PRODUCT(5001), status: 'ACTIVE' })).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
  })
})

it('a card names a product asked for as a whole beside a variant', async () => {
  const w = world()
  const req = { accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, orderIds: [], variantIds: [PRODUCT(5002), VARIANT(7001), PRODUCT(5999)] }
  expect(CardFactsRequestSchema.safeParse(req).success).toBe(true)
  const r = await w.core.cardFacts(req)
  if (!r.ok) throw new Error('expected the facts')
  expect(CardFactsSchema.safeParse(r.value).success).toBe(true)
  expect(r.value.variants).toEqual([
    { id: PRODUCT(5002), found: true, product: 'Canvas tote', variant: '', sku: null },
    { id: VARIANT(7001), found: true, product: 'Linen shirt', variant: 'M', sku: 'LIN-M' },
    { id: PRODUCT(5999), found: false },
  ])
})

it('a variant answered without its product doesn\'t read: its title is never shown as the product\'s', () => {
  expect(readVariants([VARIANT(7001)], { nodes: [{ id: VARIANT(7001), title: 'M', sku: null }] })).toBeNull()
  expect(readVariants([PRODUCT(5001)], { nodes: [{ id: PRODUCT(5001), title: 'Linen shirt' }] })).toMatchObject([{ product: 'Linen shirt' }])
})
