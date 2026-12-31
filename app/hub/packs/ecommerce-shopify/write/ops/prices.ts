// Change the prices and compare-at prices of 1 to 5 products (`write_products`), as one mutation document with one aliased
// `productVariantsBulkUpdate` per product (`p0` to `p4`), which Shopify runs in order. A call over the bulk threshold never
// reaches the hub whole: the server splits it into one item per product.
//
// Every price is read first and the write is refused, `sent: 'no'`, unless each is still the old one the card showed
// (`changed`; `already` when they all have the new one; `not_found` when a variant is gone). Shopify takes no
// compare-and-swap here, so a change in the moment between the two requests isn't seen. One product's update is all or
// nothing (`allowPartialUpdates` is false by default); a call of several answers each on its own and says which went out, as ops/tags.ts
// does for orders (shared/partial-send.ts reads both).
//
// Docs read 2026-12-31 (Admin GraphQL 2026-10):
// - https://shopify.dev/docs/api/admin-graphql/latest/mutations/productVariantsBulkUpdate
// - https://shopify.dev/docs/api/admin-graphql/latest/input-objects/ProductVariantsBulkInput (`price`, `compareAtPrice`)
import { z } from 'zod'
import type { WriteResult } from '../../../../index/contract'
import { writeErr } from '../provider'
import { CURRENCY_CODE, fromMinor, isKnownCurrency, toMinor } from './money'
import { noVariants, obj, PRODUCT_GID, refuse, unread, VARIANT_GID } from './product'
import { rootOutcome, type ShopifyWriteOp } from './types'

/** The most products one hub call takes: the ceiling's largest `bulk_threshold` (shared/contract/ceiling.ts `BULK_THRESHOLD_MAX`). */
export const PRODUCTS_PER_CALL_MAX = 5
export const PRICE_VARIANTS_MAX = 100
/** The most one price may be, in minor units (the refund's own bound). */
const MINOR_MAX = 1_000_000_000

const Minor = z.int().min(0).max(MINOR_MAX)
const VariantPrices = z.strictObject({
  variantId: z.string().regex(VARIANT_GID),
  price: z.strictObject({ from: Minor, to: Minor }).refine(c => c.from !== c.to, 'Nothing changes').optional(),
  // Null: no compare-at price.
  compareAt: z.strictObject({ from: Minor.nullable(), to: Minor.nullable() }).refine(c => c.from !== c.to, 'Nothing changes').optional(),
}).refine(v => v.price !== undefined || v.compareAt !== undefined, 'Name a price to change')

export const PricesArgsSchema = z.strictObject({
  currency: z.string().regex(CURRENCY_CODE).refine(isKnownCurrency),
  products: z.array(z.strictObject({ productId: z.string().regex(PRODUCT_GID), variants: z.array(VariantPrices).min(1).max(PRICE_VARIANTS_MAX) })).min(1).max(PRODUCTS_PER_CALL_MAX),
}).superRefine((a, ctx) => {
  const ids = a.products.flatMap(p => p.variants.map(v => v.variantId))
  if (new Set(a.products.map(p => p.productId)).size !== a.products.length || new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', path: ['products'], message: 'Each product and variant once' })
  if (ids.length > PRICE_VARIANTS_MAX) ctx.addIssue({ code: 'custom', path: ['products'], message: `At most ${PRICE_VARIANTS_MAX} variants` })
})
export type PricesArgs = z.infer<typeof PricesArgsSchema>
type VariantChange = PricesArgs['products'][number]['variants'][number]

export const VARIANT_PRICES_QUERY = `query VariantPrices($ids: [ID!]!) {
  shop {
    currencyCode
  }
  nodes(ids: $ids) {
    ... on ProductVariant {
      id
      price
      compareAtPrice
      product {
        id
      }
    }
  }
}`

/** A variant's two prices in minor units; null when either doesn't read. */
function pricesOf(node: Record<string, unknown>, currency: string): { price: number; compareAt: number | null } | null {
  const price = toMinor(node.price, currency)
  const compareAt = node.compareAtPrice === null ? null : toMinor(node.compareAtPrice, currency)
  return price === null || (compareAt === null && node.compareAtPrice !== null) ? null : { price, compareAt }
}

const at = (now: { price: number; compareAt: number | null }, v: VariantChange, side: 'from' | 'to'): boolean =>
  (v.price === undefined || v.price[side] === now.price) && (v.compareAt === undefined || v.compareAt[side] === now.compareAt)

const productNumber = (id: string) => PRODUCT_GID.exec(id)![1]!

export const changePrices: ShopifyWriteOp<PricesArgs, null> = {
  key: 'shopify.product.change_prices',
  scope: 'write_products',
  idempotent: false,
  args: PricesArgsSchema,
  lookup: {
    document: a => ({ query: VARIANT_PRICES_QUERY, variables: { ids: a.products.flatMap(p => p.variants.map(v => v.variantId)) } }),
    decide: (data, a) => {
      // The amounts were approved in this currency: another one now means other prices.
      if (obj(data.shop)?.currencyCode !== a.currency) return obj(data.shop) === null ? unread : refuse('changed')
      const asked = a.products.flatMap(p => p.variants.map(v => ({ v, productId: p.productId })))
      const nodes = data.nodes
      if (!Array.isArray(nodes) || nodes.length !== asked.length) return unread
      const read = []
      for (const [i, { v, productId }] of asked.entries()) {
        const n = obj(nodes[i])
        // A node of another type answers `{}`: nothing that can have a price has that id.
        if (nodes[i] === null || (n !== null && Object.keys(n).length === 0)) return refuse('not_found')
        const now = n?.id === v.variantId ? pricesOf(n, a.currency) : null
        if (n === null || now === null) return unread
        if (obj(n.product)?.id !== productId) return refuse('not_found')
        read.push({ v, now })
      }
      if (read.every(r => at(r.now, r.v, 'from'))) return { ok: true, value: null }
      return refuse(read.every(r => at(r.now, r.v, 'to')) ? 'already' : 'changed')
    },
  },
  document: a => {
    const declared = a.products.map((_, i) => `$product${i}: ID!, $variants${i}: [ProductVariantsBulkInput!]!`).join(', ')
    const roots = a.products.map((_, i) => `  p${i}: productVariantsBulkUpdate(productId: $product${i}, variants: $variants${i}) {
    productVariants {
      id
      price
      compareAtPrice
    }
    userErrors {
      field
      message
    }
  }`)
    const variables: Record<string, unknown> = {}
    a.products.forEach((p, i) => {
      variables[`product${i}`] = p.productId
      variables[`variants${i}`] = p.variants.map(v => ({
        id: v.variantId,
        ...(v.price === undefined ? {} : { price: fromMinor(v.price.to, a.currency) }),
        ...(v.compareAt === undefined ? {} : { compareAtPrice: v.compareAt.to === null ? null : fromMinor(v.compareAt.to, a.currency) }),
      }))
    })
    return { query: `mutation ProductChangePrices(${declared}) {\n${roots.join('\n')}\n}`, variables }
  },
  read: (data, a): WriteResult => {
    const outcomes = a.products.map((p, i) => rootOutcome(noVariants(data[`p${i}`]), 'productVariants', list => {
      if (!Array.isArray(list)) return false
      return p.variants.every(v => {
        const n = obj(list.find(x => obj(x)?.id === v.variantId))
        const now = n === null ? null : pricesOf(n, a.currency)
        return now !== null && at(now, v, 'to')
      })
    }))
    const group = (o: (typeof outcomes)[number]) => a.products.filter((_, i) => outcomes[i] === o).map(p => productNumber(p.productId))
    if (outcomes.every(o => o === 'done')) {
      return { ok: true, value: { ref: `prices changed (${a.products.length === 1 ? 'product' : 'products'} ${group('done').join(', ')})` } }
    }
    if (outcomes.every(o => o === 'refused')) return writeErr('upstream_rejected', 'no', `products refused ${group('refused').join(',')}`)
    const parts = ([['sent', 'done'], ['refused', 'refused'], ['unclear', 'unclear']] as const)
      .flatMap(([word, o]) => (group(o).length > 0 ? [`${word} ${group(o).join(',')}`] : []))
    return writeErr(outcomes.includes('unclear') ? 'upstream_unavailable' : 'upstream_rejected', 'unknown', `products ${parts.join('; ')}`)
  },
}
