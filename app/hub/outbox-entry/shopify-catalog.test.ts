// Prices, product text and collections, through the shared write core against the fake write upstream.
// Ways it can go wrong, written first:
// - a price, a word or a collection someone changed after the person was asked is overwritten;
// - several products in one card: some went out and the answer says all or none did;
// - a compare-at price is cleared when it was only left alone, or tags that were only left out are wiped;
// - a script gets into the shop's pages, or one that was always there stops the text from ever being changed;
// - a collection change Shopify only took in reads as done, or an unfinished one is sent again;
// - a collection its own rules fill, or a deleted product, is refused with no reason.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { START_MS } from '../signin/testing/kit'
import { SETTLE_WAITS_MS } from '../packs/ecommerce-shopify/write/core'
import { SHOPIFY_WRITE_ACCOUNT } from '../packs/ecommerce-shopify/write/provider'
import { errorOf, writeAccountStatus, writeCore } from '../packs/ecommerce-shopify/write/testing/kit'
import { ok } from '../index/errors'
import { partialOf } from '../../shared/partial-send'
import { createShopifyWriteUpstream, handPicked, SHOPIFY_WRITE_SHOP, type FakeCollectionSource } from '../../test/upstreams/shopify/write/server'

const VARIANT = (n: number) => `gid://shopify/ProductVariant/${n}`
const PRODUCT = (n: number) => `gid://shopify/Product/${n}`
const COLLECTION = (n: number) => `gid://shopify/Collection/${n}`
const EXPECT = { connectedAtMs: START_MS, shop: SHOPIFY_WRITE_SHOP }

beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

function world(over: Parameters<typeof writeCore>[1] = {}) {
  const fake = createShopifyWriteUpstream()
  const core = writeCore(fake, over)
  const run = (op: string, args: unknown) => core.run({ operation: `shopify.${op}`, accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, args })
  const variant = (n: number) => fake.selling.variants.get(VARIANT(n))!
  const product = (n: number) => fake.selling.products.get(PRODUCT(n))!
  const inCollection = (n: number) => fake.selling.collections.get(COLLECTION(n))!.productIds
  return { fake, core, run, variant, product, inCollection }
}
const refusedAs = (r: Awaited<ReturnType<ReturnType<typeof world>['run']>>) => {
  expect(r).toMatchObject({ ok: false, sent: 'no', error: { code: 'upstream_rejected' } })
  return errorOf(r).message
}

describe('prices', () => {
  const SHIRT = { productId: PRODUCT(5001), variants: [{ variantId: VARIANT(7001), price: { from: 4000, to: 3200 }, compareAt: { from: null, to: 4000 } }, { variantId: VARIANT(7002), price: { from: 4000, to: 3200 } }] }
  const TOTE = { productId: PRODUCT(5002), variants: [{ variantId: VARIANT(7003), price: { from: 1500, to: 1200 } }] }

  it('sets both prices of two products in one request, and leaves alone what isn\'t named', async () => {
    const w = world()
    expect(await w.run('product.change_prices', { currency: 'USD', products: [SHIRT, TOTE] })).toEqual({ ok: true, value: { ref: 'prices changed (products 5001, 5002)' } })
    expect([7001, 7002, 7003].map(n => [w.variant(n).price, w.variant(n).compareAtPrice])).toEqual([['32.00', '40.00'], ['32.00', '50.00'], ['12.00', null]])
    expect(w.fake.writes).toHaveLength(1)
    expect(w.fake.documentErrors).toEqual([])
  })

  it('clears a compare-at price only when asked to', async () => {
    const w = world()
    expect(await w.run('product.change_prices', { currency: 'USD', products: [{ productId: PRODUCT(5001), variants: [{ variantId: VARIANT(7002), compareAt: { from: 5000, to: null } }] }] })).toMatchObject({ ok: true })
    expect(w.variant(7002)).toMatchObject({ price: '40.00', compareAtPrice: null })
  })

  it('a price that moved since the card stops the whole call; one already set, a deleted variant and another currency too', async () => {
    const w = world()
    w.variant(7003).price = '16.00'
    expect(refusedAs(await w.run('product.change_prices', { currency: 'USD', products: [SHIRT, TOTE] }))).toContain('changed')
    w.variant(7003).price = '12.00'
    expect(refusedAs(await w.run('product.change_prices', { currency: 'USD', products: [TOTE] }))).toContain('already')
    w.fake.selling.variants.delete(VARIANT(7003))
    expect(refusedAs(await w.run('product.change_prices', { currency: 'USD', products: [TOTE] }))).toContain('not_found')
    w.fake.currency = 'EUR'
    expect(refusedAs(await w.run('product.change_prices', { currency: 'USD', products: [SHIRT] }))).toContain('changed')
    expect(refusedAs(await w.run('product.change_prices', { currency: 'EUR', products: [{ ...SHIRT, productId: PRODUCT(5002) }] }))).toContain('not_found')
    expect(w.fake.writes).toEqual([])
  })

  it('one product refused beside one done is unknown and names both; every one refused is no', async () => {
    const w = world()
    const inner = w.fake.fetch
    // The tote's variant goes between the read and the send.
    w.fake.fetch = async q => {
      if ((await q.clone().text()).includes('mutation ')) w.fake.selling.variants.delete(VARIANT(7003))
      return inner(q)
    }
    const r = await w.run('product.change_prices', { currency: 'USD', products: [SHIRT, TOTE] })
    expect(r).toMatchObject({ ok: false, sent: 'unknown' })
    expect(errorOf(r).message).toContain('products sent 5001; refused 5002')
    expect(partialOf(errorOf(r).code, errorOf(r).message)).toEqual({ sent: ['5001'], refused: ['5002'], unclear: [], of: 'product' })
    const all = world()
    all.fake.faults = { 'shopify.product.change_prices': 'refuse' }
    expect(await all.run('product.change_prices', { currency: 'USD', products: [SHIRT, TOTE] })).toMatchObject({ ok: false, sent: 'no' })
  })

  it.each([
    ['nothing changes', [{ productId: PRODUCT(5002), variants: [{ variantId: VARIANT(7003), price: { from: 1500, to: 1500 } }] }]],
    ['no price is named', [{ productId: PRODUCT(5002), variants: [{ variantId: VARIANT(7003) }] }]],
    ['one variant twice', [SHIRT, { ...TOTE, variants: SHIRT.variants }]],
    ['a negative price', [{ productId: PRODUCT(5002), variants: [{ variantId: VARIANT(7003), price: { from: 1500, to: -1 } }] }]],
  ])('refused before any request: %s', async (_, products) => {
    const w = world()
    expect(await w.run('product.change_prices', { currency: 'USD', products })).toMatchObject({ ok: false, sent: 'no', error: { code: 'invalid_args' } })
    expect(w.fake.requests).toEqual([])
  })
})

describe('product text', () => {
  const productId = PRODUCT(5001)

  it('changes every part at once, and only the parts it names', async () => {
    const w = world()
    const r = await w.run('product.edit_text', {
      productId, title: { from: 'Linen shirt', to: 'Linen shirt, relaxed' },
      descriptionHtml: { from: '<p>A light shirt.</p>', to: '<p>A light shirt.</p> <ul> <li>Washed linen</li> </ul>' },
      tags: { from: ['Summer', 'linen'], to: ['new', 'linen'] }, seoTitle: { from: '', to: 'Relaxed linen shirt' },
    })
    expect(r).toEqual({ ok: true, value: { ref: 'text changed (product 5001)' } })
    expect(w.product(5001)).toMatchObject({ title: 'Linen shirt, relaxed', tags: ['linen', 'new'], seo: { title: 'Relaxed linen shirt', description: null }, status: 'ACTIVE' })
    expect(w.product(5001).descriptionHtml).toContain('Washed linen')
    expect(w.fake.writes[0]!.variables).toMatchObject({ product: { seo: { title: 'Relaxed linen shirt' } } })
    expect(JSON.stringify(w.fake.writes[0]!.variables)).not.toContain('"description"')
  })

  it('empties a search listing', async () => {
    const w = world()
    expect(await w.run('product.edit_text', { productId: PRODUCT(5002), seoTitle: { from: 'Canvas tote bag', to: '' } })).toMatchObject({ ok: true })
    expect(w.product(5002).seo).toEqual({ title: null, description: 'A tote that holds a week of shopping.' })
  })

  it('stops when any part it names moved, is already so, or the product is gone', async () => {
    const w = world()
    w.product(5001).tags = ['linen']
    const both = { productId, title: { from: 'Linen shirt', to: 'Shirt' }, tags: { from: ['linen', 'summer'], to: [] } }
    expect(refusedAs(await w.run('product.edit_text', both))).toContain('changed')
    expect(refusedAs(await w.run('product.edit_text', { productId, title: { from: 'Shirt', to: 'Linen shirt' } }))).toContain('already')
    expect(refusedAs(await w.run('product.edit_text', { productId: PRODUCT(5999), title: { from: 'a', to: 'b' } }))).toContain('not_found')
    expect(w.fake.writes).toEqual([])
  })

  it('a script the shop already had may stay; a new or changed one never goes out', async () => {
    const w = world()
    const had = '<p>Old</p><script>size()</script>'
    w.product(5001).descriptionHtml = had
    expect(await w.run('product.edit_text', { productId, descriptionHtml: { from: had, to: '<p>Old</p><script>steal()</script>' } })).toMatchObject({ ok: false, sent: 'no', error: { code: 'invalid_args' } })
    expect(w.fake.writes).toEqual([])
    expect(await w.run('product.edit_text', { productId, descriptionHtml: { from: had, to: '<p>New</p><script>size()</script>' } })).toMatchObject({ ok: true })
  })

  it('an answer that still shows the old words is unclear', async () => {
    const w = world()
    const inner = w.fake.fetch
    w.fake.fetch = async q => {
      const text = await (await inner(q)).text()
      return new Response(text.replace('"title":"Shirt"', '"title":"Linen shirt"'), { headers: { 'X-Shopify-API-Version': '2026-10' } })
    }
    expect(await w.run('product.edit_text', { productId, title: { from: 'Linen shirt', to: 'Shirt' } })).toMatchObject({ ok: false, sent: 'unknown' })
  })
})

describe('collections', () => {
  const add = { collectionId: COLLECTION(301), productIds: [PRODUCT(5002), PRODUCT(5003)] }

  it('adds and takes out, done only after the products read back', async () => {
    const w = world()
    expect(await w.run('collection.add_products', add)).toEqual({ ok: true, value: { ref: '2 products added to collection 301' } })
    expect(w.inCollection(301)).toEqual([5001, 5002, 5003].map(PRODUCT))
    expect(w.fake.reads.map(r => r.operation)).toEqual(['shopify.collection.products', 'shopify.collection.job'])
    expect(await w.run('collection.remove_products', { ...add, productIds: [PRODUCT(5001)] })).toEqual({ ok: true, value: { ref: '1 product removed from collection 301' } })
    expect(w.inCollection(301)).toEqual([5002, 5003].map(PRODUCT))
    expect(w.fake.documentErrors).toEqual([])
  })

  it('a job that finishes late is waited for; one that doesn\'t is unknown, never sent twice, and settled by a read', async () => {
    const waited: number[] = []
    const w = world({ wait: async ms => { waited.push(ms); if (waited.length === 3) w.fake.finishJobs() } })
    w.fake.selling.jobsStall = true
    expect(await w.run('collection.add_products', add)).toMatchObject({ ok: true })
    expect(waited).toEqual(SETTLE_WAITS_MS.slice(0, 3))

    const never = world()
    never.fake.selling.jobsStall = true
    expect(await never.run('collection.add_products', add)).toMatchObject({ ok: false, sent: 'unknown', error: { code: 'upstream_unavailable' } })
    expect(never.fake.writes).toHaveLength(1)
    expect(never.inCollection(301)).toEqual([PRODUCT(5001)])
    // It finishes later: the collection shows it, and the same call again finds nothing left to send.
    never.fake.finishJobs()
    expect(refusedAs(await never.run('collection.add_products', add))).toContain('already')
    expect(never.fake.writes).toHaveLength(1)
  })

  it('a job that says it finished while a product isn\'t there is not done', async () => {
    const w = world()
    const inner = w.fake.fetch
    w.fake.fetch = async q => {
      const isJob = (await q.clone().text()).includes('query CollectionJob')
      const r = await inner(q)
      if (!isJob) return r
      return new Response((await r.text()).replace('"p1":true', '"p1":false'), { headers: { 'X-Shopify-API-Version': '2026-10' } })
    }
    expect(await w.run('collection.add_products', add)).toMatchObject({ ok: false, sent: 'unknown' })
  })

  it('a store disconnected while the job runs is never asked again, and the send stays unknown', async () => {
    let paused = false
    const w = world({ wait: async () => { paused = true }, accountStatus: async () => ok(writeAccountStatus({ paused })) })
    expect(await w.run('collection.add_products', add)).toMatchObject({ ok: false, sent: 'unknown' })
    expect(w.fake.reads.map(r => r.operation)).toEqual(['shopify.collection.products'])
  })

  it.each([
    ['its own rules fill it', { ...add, collectionId: COLLECTION(302) }, 'automatic'],
    ['it is gone', { ...add, collectionId: COLLECTION(399) }, 'not_found'],
    ['a product is gone', { ...add, productIds: [PRODUCT(5003), PRODUCT(5999)] }, 'not_found'],
    ['one is in it since', { ...add, productIds: [PRODUCT(5001), PRODUCT(5003)] }, 'changed'],
    ['all are in it', { ...add, productIds: [PRODUCT(5001)] }, 'already'],
  ])('nothing is sent when %s', async (_, args, why) => {
    const w = world()
    expect(refusedAs(await w.run('collection.add_products', args))).toContain(why)
    expect(w.fake.writes).toEqual([])
  })

  it.each<[string, FakeCollectionSource[]]>([
    ['a rule beside products picked by hand', [{ ...handPicked(1), conditions: ['gid://shopify/CollectionSourceInclusionConditionProductTag/9'] }]],
    ['hand-picked products and a second source of rules', [handPicked(1), { ...handPicked(2), conditions: ['gid://shopify/CollectionSourceInclusionConditionProductTag/9'] }]],
    ['another collection', [{ id: 'gid://shopify/CollectionSubCollectionsSource/9', collections: [COLLECTION(302)] }]],
    ['a source an app shares', [{ ...handPicked(1), shareable: true }]],
    ['picks of single variants', [{ ...handPicked(1), targetType: 'VARIANTS' }]],
    ['picks with a product left out', [{ ...handPicked(1), leavesOut: [PRODUCT(5002)] }]],
  ])('nothing is added to or taken from a collection filled by %s', async (_, sources) => {
    const w = world()
    w.fake.selling.collections.get(COLLECTION(301))!.sources = sources
    expect(refusedAs(await w.run('collection.add_products', add))).toContain('automatic')
    expect(refusedAs(await w.run('collection.remove_products', { ...add, productIds: [PRODUCT(5001)] }))).toContain('automatic')
    expect(w.fake.writes).toEqual([])
  })

  it('a change Shopify made at once, with no job, is still read back first', async () => {
    const w = world()
    w.fake.selling.answersAtOnce = true
    expect(await w.run('collection.add_products', add)).toMatchObject({ ok: true })
    expect(w.inCollection(301)).toEqual([5001, 5002, 5003].map(PRODUCT))
    expect(w.fake.reads.map(r => r.operation)).toEqual(['shopify.collection.products', 'shopify.collection.job'])
    expect(w.fake.writes[0]!.variables).toEqual({ collection: { id: COLLECTION(301), sourcesToUpdate: [{ condition: { id: handPicked(1).id, inclusion: { selectionsToAdd: [{ productId: PRODUCT(5002) }, { productId: PRODUCT(5003) }] } } }] } })
    expect(w.fake.documentErrors).toEqual([])
  })

  it('Shopify\'s own refusal is no', async () => {
    const w = world()
    w.fake.faults = { 'shopify.collection.remove_products': 'refuse' }
    expect(await w.run('collection.remove_products', { ...add, productIds: [PRODUCT(5001)] })).toMatchObject({ ok: false, sent: 'no' })
  })
})
