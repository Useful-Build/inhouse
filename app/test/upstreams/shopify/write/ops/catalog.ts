// The fake's catalogue writes: prices, a product's words, and a collection's products with the job Shopify finishes them
// in, each under the operation name the hub sends. A collection's change is only taken in by its mutation: it applies when
// the job is next read (`jobsStall`: not until `finishJobs`). No npm packages (bundled into the hub's test build).
import type { FakeCollectionSource, FakeShopifyWriteUpstream } from '../server.js'
import { numberedIds, obj, userError, type FakeWriteOp } from './types.js'

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const roots = (variables: Record<string, unknown>): number[] => {
  const out: number[] = []
  for (let i = 0; typeof variables[`product${i}`] === 'string'; i++) out.push(i)
  return out
}
const MONEY = /^\d+(?:\.\d{1,2})?$/

export const fakeVariantPrices: FakeWriteOp<'shopify.product.variant_prices'> = {
  key: 'shopify.product.variant_prices',
  kind: 'query',
  name: 'VariantPrices',
  document: () => 'query VariantPrices($ids: [ID!]!) { shop { currencyCode } nodes(ids: $ids) { ... on ProductVariant { id price compareAtPrice product { id } } } }',
  root: 'nodes',
  cost: v => 1 + strings(v.ids).length,
  needs: 'read_products',
  run: (fake, v) => ({
    shop: { currencyCode: fake.currency },
    nodes: strings(v.ids).map(id => {
      const s = fake.selling.variants.get(id)
      return s ? { id, price: s.price, compareAtPrice: s.compareAtPrice, product: { id: s.productId } } : null
    }),
  }),
}

/** One product's update, all or nothing, as Shopify's `allowPartialUpdates: false`. */
function setPrices(fake: FakeShopifyWriteUpstream, productId: unknown, input: unknown): Record<string, unknown> {
  const refused = (field: string[], message: string) => ({ productVariants: null, userErrors: [userError(field, message)] })
  const variants = Array.isArray(input) ? input.map(obj) : []
  if (variants.length === 0) return refused(['variants'], 'Not accepted by the fake')
  for (const [i, v] of variants.entries()) {
    if (fake.selling.variants.get(String(v.id))?.productId !== productId) return refused(['variants', String(i), 'id'], 'Product variant does not exist')
    if (Object.keys(v).some(k => k !== 'id' && k !== 'price' && k !== 'compareAtPrice')) return refused(['variants', String(i)], 'Not accepted by the fake')
    if ('price' in v && !(typeof v.price === 'string' && MONEY.test(v.price))) return refused(['variants', String(i), 'price'], 'Price is not valid')
    if ('compareAtPrice' in v && v.compareAtPrice !== null && !(typeof v.compareAtPrice === 'string' && MONEY.test(v.compareAtPrice))) return refused(['variants', String(i), 'compareAtPrice'], 'Compare at price is not valid')
  }
  return {
    productVariants: variants.map(v => {
      const s = fake.selling.variants.get(String(v.id))!
      if (typeof v.price === 'string') s.price = v.price
      if ('compareAtPrice' in v) s.compareAtPrice = v.compareAtPrice as string | null
      return { id: v.id, price: s.price, compareAtPrice: s.compareAtPrice }
    }),
    userErrors: [],
  }
}

export const fakeChangePrices: FakeWriteOp<'shopify.product.change_prices'> = {
  key: 'shopify.product.change_prices',
  kind: 'mutation',
  name: 'ProductChangePrices',
  document: v => `mutation ProductChangePrices(${roots(v).map(i => `$product${i}: ID!, $variants${i}: [ProductVariantsBulkInput!]!`).join(', ')}) {
    ${roots(v).map(i => `p${i}: productVariantsBulkUpdate(productId: $product${i}, variants: $variants${i}) { productVariants { id price compareAtPrice } userErrors { field message } }`).join(' ')}
  }`,
  root: 'p0',
  cost: v => 10 * roots(v).length,
  needs: 'write_products',
  run: (fake, v, refuse) => Object.fromEntries(roots(v).map(i => [`p${i}`, refuse
    ? { productVariants: null, userErrors: [userError(['variants'], 'Refused by fake write upstream (productVariantsBulkUpdate)')] }
    : setPrices(fake, v[`product${i}`], v[`variants${i}`])])),
}

const TEXT = 'id title descriptionHtml tags seo { title description }'
const wordsOf = (fake: FakeShopifyWriteUpstream, id: string) => {
  const p = fake.selling.products.get(id)
  return p ? { id, title: p.title, descriptionHtml: p.descriptionHtml, tags: p.tags, seo: p.seo } : null
}

export const fakeProductText: FakeWriteOp<'shopify.product.text'> = {
  key: 'shopify.product.text',
  kind: 'query',
  name: 'ProductText',
  document: () => `query ProductText($id: ID!) { product(id: $id) { ${TEXT} } }`,
  root: 'product',
  cost: () => 2,
  needs: 'read_products',
  run: (fake, v) => ({ product: wordsOf(fake, String(v.id)) }),
}

export const fakeEditText: FakeWriteOp<'shopify.product.edit_text'> = {
  key: 'shopify.product.edit_text',
  kind: 'mutation',
  name: 'ProductEditText',
  document: () => `mutation ProductEditText($product: ProductUpdateInput!) { productUpdate(product: $product) { product { ${TEXT} } userErrors { field message } } }`,
  root: 'productUpdate',
  cost: () => 10,
  needs: 'write_products',
  run(fake, variables, refuse) {
    const refused = (field: string[], message: string) => ({ productUpdate: { product: null, userErrors: [userError(field, message)] } })
    if (refuse) return refused(['product'], 'Refused by fake write upstream (productUpdate)')
    const input = obj(variables.product)
    const p = fake.selling.products.get(String(input.id))
    if (!p) return refused(['id'], 'Product does not exist')
    if (Object.keys(input).some(k => !['id', 'title', 'descriptionHtml', 'tags', 'seo'].includes(k))) return refused(['product'], 'Not accepted by the fake')
    if (typeof input.title === 'string') p.title = input.title
    // Shopify writes the HTML out its own way; the fake lays the white space out anew.
    if (typeof input.descriptionHtml === 'string') p.descriptionHtml = input.descriptionHtml.replace(/>\s*</g, '>\n<')
    if (Array.isArray(input.tags)) p.tags = strings(input.tags).sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1))
    const seo = obj(input.seo)
    if (typeof seo.title === 'string') p.seo.title = seo.title === '' ? null : seo.title
    if (typeof seo.description === 'string') p.seo.description = seo.description === '' ? null : seo.description
    return { productUpdate: { product: wordsOf(fake, String(input.id)), userErrors: [] } }
  },
}

const declared = (v: Record<string, unknown>) => numberedIds(v).map((_, i) => `$id${i}: ID!`).join(', ')
const members = (v: Record<string, unknown>) => numberedIds(v).map((_, i) => `p${i}: hasProduct(id: $id${i})`).join(' ')
const membership = (fake: FakeShopifyWriteUpstream, v: Record<string, unknown>) => {
  const c = fake.selling.collections.get(String(v.collection))
  return c ? { c, has: Object.fromEntries(numberedIds(v).map((id, i) => [`p${i}`, c.productIds.includes(id)])) } : null
}

const SOURCES = `sources { id ... on CollectionConditionsSource { shareable targetType inclusion { conditions { id } } exclusion { conditions { id } selections(first: $one) { nodes { product { id } } } } } }`
const sourceNode = (s: FakeCollectionSource) => ('collections' in s ? { id: s.id } : {
  id: s.id, shareable: s.shareable, targetType: s.targetType, inclusion: { conditions: s.conditions.map(id => ({ id })) },
  exclusion: s.leavesOut.length === 0 ? null : { conditions: [], selections: { nodes: s.leavesOut.slice(0, 1).map(id => ({ product: { id } })) } },
})

export const fakeCollectionProducts: FakeWriteOp<'shopify.collection.products'> = {
  key: 'shopify.collection.products',
  kind: 'query',
  name: 'CollectionProducts',
  document: v => `query CollectionProducts($collection: ID!, $products: [ID!]!, $one: Int!, ${declared(v)}) {
    collection(id: $collection) { id ${SOURCES} ${members(v)} }
    nodes(ids: $products) { id }
  }`,
  root: 'collection',
  cost: v => 2 + strings(v.products).length,
  needs: 'read_products',
  run(fake, v) {
    const m = membership(fake, v)
    return {
      collection: m ? { id: v.collection, sources: m.c.sources.map(sourceNode), ...m.has } : null,
      nodes: strings(v.products).map(id => (fake.selling.products.has(id) ? { id } : null)),
    }
  },
}

export const fakeCollectionJob: FakeWriteOp<'shopify.collection.job'> = {
  key: 'shopify.collection.job',
  kind: 'query',
  name: 'CollectionJob',
  document: v => `query CollectionJob($collection: ID!, ${'job' in v ? '$job: ID!, ' : ''}${declared(v)}) {
    ${'job' in v ? 'job(id: $job) { id done }' : ''}
    collection(id: $collection) { id ${members(v)} }
  }`,
  root: 'collection',
  cost: () => 2,
  needs: 'read_products',
  run(fake, v) {
    if (!fake.selling.jobsStall) fake.finishJobs()
    const m = membership(fake, v)
    return {
      ...('job' in v ? { job: { id: v.job, done: !fake.selling.jobs.some(j => j.id === v.job) } } : {}),
      collection: m ? { id: v.collection, ...m.has } : null,
    }
  },
}

function collectionOp<K extends string>(key: K, name: string, picks: 'selectionsToAdd' | 'selectionsToRemove'): FakeWriteOp<K> {
  return {
    key,
    kind: 'mutation',
    name,
    document: () => `mutation ${name}($collection: CollectionUpdateInput!) { collectionUpdate(collection: $collection) { collection { id } job { id done } userErrors { field message } } }`,
    root: 'collectionUpdate',
    cost: () => 10,
    needs: 'write_products',
    run(fake, v, refuse) {
      const refused = (path: string[], message: string) => ({ collectionUpdate: { collection: null, job: null, userErrors: [userError(path, message)] } })
      if (refuse) return refused(['collection'], 'Refused by fake write upstream (collectionUpdate)')
      const input = obj(v.collection)
      const collectionId = String(input.id)
      const c = fake.selling.collections.get(collectionId)
      if (!c) return refused(['collection', 'id'], 'Collection does not exist')
      const update = obj(obj((Array.isArray(input.sourcesToUpdate) ? input.sourcesToUpdate : [])[0]).condition)
      if (!c.sources.some(s => s.id === update.id && !('collections' in s))) return refused(['collection', 'sourcesToUpdate', '0'], 'Source does not exist')
      const picked = obj(update.inclusion)[picks]
      if (Object.keys(input).length !== 2 || !Array.isArray(picked)) return refused(['collection'], 'Not accepted by the fake')
      const productIds = picked.map(p => String(obj(p).productId))
      const id = `gid://shopify/Job/job-${++fake.selling.jobsTaken}`
      fake.selling.jobs.push({ id, collectionId, productIds, adds: picks === 'selectionsToAdd' })
      if (fake.selling.answersAtOnce) fake.finishJobs()
      return { collectionUpdate: { collection: { id: collectionId }, job: fake.selling.answersAtOnce ? null : { id, done: false }, userErrors: [] } }
    },
  }
}

export const fakeAddToCollection = collectionOp('shopify.collection.add_products', 'CollectionAddProducts', 'selectionsToAdd')
export const fakeRemoveFromCollection = collectionOp('shopify.collection.remove_products', 'CollectionRemoveProducts', 'selectionsToRemove')
