// The reads a change to a product's text, prices or collections starts from, on the hand dataset. Failure modes: a value
// that was cut reads as whole (an edit would then send it back short), a price or tag that isn't the product's, a filter
// Shopify ignored answering with another product, an automatic collection shown as one a person fills.
import { describe, expect, it } from 'vitest'
import { CAPS, LIMITS } from './documents'
import { call, dataClient, fakeClient, handDataset, MAXIMAL, value } from './test-kit'
import type { Dataset } from '../../../test/upstreams/shopify/dataset'

const STOVE = 'gid://shopify/Product/7770000001001'
const MUG = 'gid://shopify/Product/7770000001003'
const KITCHEN = 'gid://shopify/Collection/3330000001001'

describe('product_get', () => {
  it('answers the whole text, the pictures that are ready and both prices', async () => {
    expect(await value('product_get', { productId: STOVE })).toEqual({
      product: {
        id: STOVE, title: 'Camp stove, two burner', status: 'ACTIVE',
        descriptionHtml: '<p>Boils a litre in <strong>four minutes</strong>.</p>', descriptionCut: false,
        tags: ['camp', 'cooking'], moreTags: false, seoTitle: 'Two burner camp stove', seoDescription: '',
        images: [{ url: 'https://cdn.example/stove.jpg', alt: 'The stove, lid open' }], moreImages: false,
        variants: [{ id: 'gid://shopify/ProductVariant/8880000001001', sku: 'HX-0062', title: 'Default Title', price: { minor: 12900, currency: 'USD' }, compareAtPrice: { minor: 14900, currency: 'USD' } }],
        moreVariants: false, truncated: false,
      },
      nextCursor: null,
    })
  })

  it('says when the description or the tags are too long to be whole, and never cuts a tag short', async () => {
    const d = structuredClone(handDataset) as Dataset
    d.products[0]!.descriptionHtml = 'x'.repeat(CAPS.description + 1)
    d.products[0]!.tags = Array.from({ length: LIMITS.productGet.tags }, (_, i) => `${i}-${'t'.repeat(60)}`)
    const { product } = await value<{ product: { descriptionCut: boolean; moreTags: boolean; tags: string[]; truncated: boolean } }>('product_get', { productId: STOVE }, fakeClient(d))
    expect(product).toMatchObject({ descriptionCut: true, moreTags: true, truncated: false })
    expect(product.tags.length).toBeGreaterThan(20)
    expect(d.products[0]!.tags).toEqual(expect.arrayContaining(product.tags))
  })

  it('pages the variants, answers null for no product and refuses another product', async () => {
    const d = structuredClone(handDataset) as Dataset
    const [one] = d.products[0]!.variants.nodes
    d.products[0]!.variants.nodes = Array.from({ length: LIMITS.productGet.variants + 2 }, (_, i) => ({ ...one!, id: `gid://shopify/ProductVariant/${9000 + i}` }))
    type Page = { product: { variants: { id: string }[]; moreVariants: boolean }; nextCursor: string | null }
    const first = await value<Page>('product_get', { productId: STOVE }, fakeClient(d))
    expect(first.product).toMatchObject({ moreVariants: true })
    const second = await value<Page>('product_get', { productId: STOVE, after: first.nextCursor }, fakeClient(d))
    expect([...first.product.variants, ...second.product.variants].map(v => v.id)).toEqual(d.products[0]!.variants.nodes.map(v => v.id))
    expect(second.nextCursor).toBeNull()
    expect(await value('product_get', { productId: 'gid://shopify/Product/1' })).toEqual({ product: null, nextCursor: null })
    const other = await call('product_get', { productId: MUG }, dataClient(MAXIMAL.product_get!.data))
    expect(other).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' } })
  })
})

describe('collections', () => {
  it('finds by words in the title and marks the ones rules fill', async () => {
    const all = await value<{ items: { title: string; automatic: boolean; productCount: number }[] }>('collections_search', {})
    expect(all.items.map(c => [c.title, c.automatic, c.productCount])).toEqual([['Camp kitchen', false, 2], ['Under 25 dollars', true, 2]])
    expect((await value<{ items: unknown[] }>('collections_search', { text: 'kitchen' })).items).toHaveLength(1)
    expect((await value<{ items: unknown[] }>('collections_search', { text: 'sale' })).items).toHaveLength(0)
  })

  it('opens one with the products in it, null for none', async () => {
    expect(await value('collection_get', { collectionId: KITCHEN })).toEqual({
      collection: {
        id: KITCHEN, title: 'Camp kitchen', handle: 'camp-kitchen', productCount: 2, automatic: false, truncated: false,
        products: [{ id: STOVE, title: 'Camp stove, two burner', status: 'ACTIVE' }, { id: MUG, title: 'Insulated mug', status: 'ACTIVE' }],
      },
      nextCursor: null,
    })
    expect(await value('collection_get', { collectionId: 'gid://shopify/Collection/1' })).toEqual({ collection: null, nextCursor: null })
  })
})
