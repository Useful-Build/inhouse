// Add products to a collection and take them out (`write_products`): one collection a call. The collection is read first
// and the write is refused, `sent: 'no'`, when it is gone or a product to add is (`not_found`), when its own rules fill it
// (`automatic`), when every product is already as asked (`already`) or when some are (`changed`).
//
// Shopify only takes the change in as a job (`Job`), so its answer never means done: `settle` reads the job and the products
// back until the job has finished and each is as asked. A job that hasn't by then is `sent: 'unknown'`; collection_get shows
// what became of it, and a repeat of the same call is refused as `already` once it went through, so nothing is sent twice.
//
// Docs read 2026-12-31 (Admin GraphQL 2026-10):
// - https://shopify.dev/docs/api/admin-graphql/latest/mutations/collectionAddProductsV2 and .../collectionRemoveProducts
// - https://shopify.dev/docs/api/admin-graphql/latest/objects/Collection (`hasProduct`, `ruleSet`) and .../queries/job
import { z } from 'zod'
import { obj, PRODUCT_GID, refuse, unread } from './product'
import { writeErr, type LookupDoc } from '../provider'
import { rootOutcome, type ShopifyWriteKey, type ShopifyWriteOp } from './types'

const COLLECTION_GID = /^gid:\/\/shopify\/Collection\/([1-9]\d{0,19})$/
const JOB_ID = /^gid:\/\/shopify\/Job\/[A-Za-z0-9-]{1,64}$/
export const COLLECTION_PRODUCTS_MAX = 99

export const CollectionProductsArgsSchema = z.strictObject({
  collectionId: z.string().regex(COLLECTION_GID),
  productIds: z.array(z.string().regex(PRODUCT_GID)).min(1).max(COLLECTION_PRODUCTS_MAX).refine(ids => new Set(ids).size === ids.length, 'Each product once'),
})
export type CollectionProductsArgs = z.infer<typeof CollectionProductsArgsSchema>

/** One `hasProduct` for each product (`p0`, `p1`, ...): the collection answers for each, however many it holds. */
const members = (a: CollectionProductsArgs) => a.productIds.map((_, i) => `    p${i}: hasProduct(id: $id${i})`).join('\n')
const declared = (a: CollectionProductsArgs) => a.productIds.map((_, i) => `$id${i}: ID!`).join(', ')
const idsOf = (a: CollectionProductsArgs): Record<string, unknown> => Object.fromEntries(a.productIds.map((id, i) => [`id${i}`, id]))

/** Whether each product is in the collection the answer holds, in order; null when it doesn't read. */
function membership(collection: Record<string, unknown>, a: CollectionProductsArgs): boolean[] | null {
  const has = a.productIds.map((_, i) => collection[`p${i}`])
  return has.every((h): h is boolean => typeof h === 'boolean') ? has : null
}

function change<K extends ShopifyWriteKey>(key: K, adds: boolean): ShopifyWriteOp<CollectionProductsArgs, null> & { key: K } {
  const [name, field] = adds ? ['CollectionAddProducts', 'collectionAddProductsV2'] : ['CollectionRemoveProducts', 'collectionRemoveProducts']
  return {
    key,
    scope: 'write_products',
    idempotent: false,
    args: CollectionProductsArgsSchema,
    lookup: {
      document: a => ({
        query: `query CollectionProducts($collection: ID!, $products: [ID!]!, ${declared(a)}) {
  collection(id: $collection) {
    id
    ruleSet {
      appliedDisjunctively
    }
${members(a)}
  }
  nodes(ids: $products) {
    id
  }
}`,
        variables: { collection: a.collectionId, products: a.productIds, ...idsOf(a) },
      }),
      decide: (data, a) => {
        if (data.collection === null) return refuse('not_found')
        const c = obj(data.collection)
        const has = c?.id === a.collectionId ? membership(c, a) : null
        if (c === null || has === null || c.ruleSet === undefined || !Array.isArray(data.nodes) || data.nodes.length !== a.productIds.length) return unread
        if (c.ruleSet !== null) return refuse('automatic')
        if (has.every(h => h === adds)) return refuse('already')
        if (adds && data.nodes.some(n => n === null)) return refuse('not_found')
        return has.some(h => h === adds) ? refuse('changed') : { ok: true, value: null }
      },
    },
    document: a => ({
      query: `mutation ${name}($collection: ID!, $products: [ID!]!) {
  ${field}(id: $collection, productIds: $products) {
    job {
      id
      done
    }
    userErrors {
      field
      message
    }
  }
}`,
      variables: { collection: a.collectionId, products: a.productIds },
    }),
    read: (data, a) => {
      const outcome = rootOutcome(data[field!], 'job', j => typeof obj(j)?.id === 'string' && JOB_ID.test(obj(j)!.id as string))
      if (outcome !== 'done') return outcome === 'refused' ? writeErr('upstream_rejected', 'no') : writeErr('upstream_unavailable', 'unknown')
      const n = a.productIds.length
      return { ok: true, value: { ref: `${n} ${n === 1 ? 'product' : 'products'} ${adds ? 'added to' : 'removed from'} collection ${COLLECTION_GID.exec(a.collectionId)![1]}` } }
    },
    settle: {
      document: (data, a): LookupDoc => ({
        query: `query CollectionJob($job: ID!, $collection: ID!, ${declared(a)}) {
  job(id: $job) {
    id
    done
  }
  collection(id: $collection) {
    id
${members(a)}
  }
}`,
        variables: { job: obj(obj(data[field!])?.job)?.id, collection: a.collectionId, ...idsOf(a) },
      }),
      done: (data, a) => {
        const c = obj(data.collection)
        return obj(data.job)?.done === true && c?.id === a.collectionId && membership(c, a)?.every(h => h === adds) === true
      },
    },
  }
}

export const addToCollection = change('shopify.collection.add_products', true)
export const removeFromCollection = change('shopify.collection.remove_products', false)
