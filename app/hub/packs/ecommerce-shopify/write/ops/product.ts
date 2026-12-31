// The four product writes, two settings and their undos (`write_products`, an optional scope):
// - stop and allow overselling: one variant's `inventoryPolicy`, CONTINUE to DENY and back (`productVariantsBulkUpdate`).
//   DENY still sells what is in stock;
// - pause and resume selling: one product's `status`, from ACTIVE or UNLISTED to DRAFT, which hides every variant of it on
//   every sales channel, and back to the status it had (`productUpdate`).
// Each reads the current value first and is refused, `sent: 'no'`, when it already has the value asked for (`already`), when
// it is neither that nor the one the write starts from (`changed`) or when the product is gone (`not_found`). Neither mutation takes a compare-and-swap, so a change in the moment between the
// two requests isn't seen. Setting a value twice changes nothing more, so neither takes an idempotency key.
//
// Docs read 2026-12-22 (Admin GraphQL 2026-10):
// - https://shopify.dev/docs/api/admin-graphql/latest/mutations/productVariantsBulkUpdate (`allowPartialUpdates` is false by default)
// - https://shopify.dev/docs/api/admin-graphql/latest/input-objects/ProductVariantsBulkInput (`inventoryPolicy`)
// - https://shopify.dev/docs/api/admin-graphql/latest/enums/ProductVariantInventoryPolicy
// - https://shopify.dev/docs/api/admin-graphql/latest/mutations/productUpdate and .../enums/ProductStatus
import { z } from 'zod'
import type { WriteResult } from '../../../../index/contract'
import { hubError, lookupError } from '../../../../index/errors'
import { writeErr } from '../provider'
import { rootOutcome, type LookupVerdict, type ShopifyWriteKey, type ShopifyWriteOp } from './types'

export const PRODUCT_GID = /^gid:\/\/shopify\/Product\/([1-9]\d{0,19})$/
export const VARIANT_GID = /^gid:\/\/shopify\/ProductVariant\/([1-9]\d{0,19})$/

export const OversellingArgsSchema = z.strictObject({ variantId: z.string().regex(VARIANT_GID) })
export type OversellingArgs = z.infer<typeof OversellingArgsSchema>
/** `status`: the one the product has while it sells, before a pause and again after its undo. */
export const SellingArgsSchema = z.strictObject({ productId: z.string().regex(PRODUCT_GID), status: z.enum(['ACTIVE', 'UNLISTED']) })
export type SellingArgs = z.infer<typeof SellingArgsSchema>

export const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : null)
export const refuse = (detail: string): LookupVerdict<never> => ({ ok: false, result: { ok: false, error: hubError('upstream_rejected', detail), sent: 'no' } })
export const unread: LookupVerdict<never> = { ok: false, result: { ok: false, error: lookupError('upstream_unavailable'), sent: 'no' } }
export const finish = (outcome: ReturnType<typeof rootOutcome>, ref: string): WriteResult =>
  outcome === 'done' ? { ok: true, value: { ref } } : outcome === 'refused' ? writeErr('upstream_rejected', 'no') : writeErr('upstream_unavailable', 'unknown')

/** The node a lookup asked for with `field` at `from`, or why the write to `to` isn't sent. */
function startsFrom(node: unknown, id: string, field: 'inventoryPolicy' | 'status', from: string, to: string): LookupVerdict<Record<string, unknown>> {
  if (node === null) return refuse('not_found')
  const n = obj(node)
  if (n?.id !== id || typeof n[field] !== 'string') return unread
  return n[field] === from ? { ok: true, value: n } : refuse(n[field] === to ? 'already' : 'changed')
}

export const VARIANT_POLICY_QUERY = `query VariantInventoryPolicy($id: ID!) {
  productVariant(id: $id) {
    id
    inventoryPolicy
    product {
      id
    }
  }
}`

/**
 * The payload with an empty `productVariants` read as no result. The update is all or nothing (`allowPartialUpdates` is
 * false), so user errors beside an empty list are a refusal, as beside null; a list that names a variant stays as it is.
 */
export function noVariants(payload: unknown): unknown {
  const p = obj(payload)
  return p !== null && Array.isArray(p.productVariants) && p.productVariants.length === 0 ? { ...p, productVariants: null } : payload
}

type Policy = 'DENY' | 'CONTINUE'

function overselling<K extends ShopifyWriteKey>(key: K, name: string, from: Policy, to: Policy, done: string): ShopifyWriteOp<OversellingArgs, { productId: string }> & { key: K } {
  return {
    key,
    scope: 'write_products',
    idempotent: false,
    args: OversellingArgsSchema,
    lookup: {
      document: a => ({ query: VARIANT_POLICY_QUERY, variables: { id: a.variantId } }),
      decide: (data, a) => {
        const v = startsFrom(data.productVariant, a.variantId, 'inventoryPolicy', from, to)
        if (!v.ok) return v
        const productId = obj(v.value.product)?.id
        return typeof productId === 'string' && PRODUCT_GID.test(productId) ? { ok: true, value: { productId } } : unread
      },
    },
    document: (a, { looked }) => ({
      query: `mutation ${name}($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
  productVariantsBulkUpdate(productId: $productId, variants: $variants) {
    productVariants {
      id
      inventoryPolicy
    }
    userErrors {
      field
      message
    }
  }
}`,
      variables: { productId: looked.productId, variants: [{ id: a.variantId, inventoryPolicy: to }] },
    }),
    read: (data, a) => finish(
      rootOutcome(noVariants(data.productVariantsBulkUpdate), 'productVariants', vs => Array.isArray(vs) && vs.some(v => obj(v)?.id === a.variantId && obj(v)?.inventoryPolicy === to)),
      `${done} (variant ${VARIANT_GID.exec(a.variantId)![1]})`,
    ),
  }
}

export const stopOverselling = overselling('shopify.product.stop_overselling', 'ProductStopOverselling', 'CONTINUE', 'DENY', 'overselling stopped')
export const allowOverselling = overselling('shopify.product.allow_overselling', 'ProductAllowOverselling', 'DENY', 'CONTINUE', 'overselling allowed')

export const PRODUCT_STATUS_QUERY = `query ProductSellingStatus($id: ID!) {
  product(id: $id) {
    id
    status
  }
}`

function selling<K extends ShopifyWriteKey>(key: K, name: string, change: (a: SellingArgs) => { from: string; to: string; done: string }): ShopifyWriteOp<SellingArgs, null> & { key: K } {
  return {
    key,
    scope: 'write_products',
    idempotent: false,
    args: SellingArgsSchema,
    lookup: {
      document: a => ({ query: PRODUCT_STATUS_QUERY, variables: { id: a.productId } }),
      decide: (data, a) => {
        const v = startsFrom(data.product, a.productId, 'status', change(a).from, change(a).to)
        return v.ok ? { ok: true, value: null } : v
      },
    },
    document: a => ({
      query: `mutation ${name}($product: ProductUpdateInput!) {
  productUpdate(product: $product) {
    product {
      id
      status
    }
    userErrors {
      field
      message
    }
  }
}`,
      variables: { product: { id: a.productId, status: change(a).to } },
    }),
    read: (data, a) => finish(
      rootOutcome(data.productUpdate, 'product', p => obj(p)?.id === a.productId && obj(p)?.status === change(a).to),
      `${change(a).done} (product ${PRODUCT_GID.exec(a.productId)![1]})`,
    ),
  }
}

export const pauseSelling = selling('shopify.product.pause_selling', 'ProductPauseSelling', a => ({ from: a.status, to: 'DRAFT', done: `selling paused, was ${a.status.toLowerCase()}` }))
export const resumeSelling = selling('shopify.product.resume_selling', 'ProductResumeSelling', a => ({ from: 'DRAFT', to: a.status, done: `selling again, ${a.status.toLowerCase()}` }))
